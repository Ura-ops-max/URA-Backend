/**
 * Nuvion webhook: POST /api/v1/webhooks/nuvion
 *
 * Docs (Webhooks Overview): Nuvion signs `{timestamp}.{rawBody}` with
 * HMAC-SHA256 keyed with the webhook secret (`nv_wsk_...`), lowercase hex in
 * `x-nuvion-event-signature`, using `x-nuvion-event-timestamp` and
 * `x-nuvion-event-id`.
 *
 * This route verifies the signature, records the event once (de-duplicated),
 * queues a background job, and returns 200 immediately.
 */
import express from 'express';
import crypto from 'crypto';
import { NuvionWebhookEvent } from '@/models/nuvion-webhook-event-model';
import { NuvionJob } from '@/models/nuvion-job-model';
import { applyChowdeckEvent, verifyChowdeckSignature } from '@/services/chowdeck-webhook.service';
import { parseChowdeckEvent } from '@/services/courier.service';
import { getNuvionWebhookSecret, nuvionEnvironment } from '@/services/nuvion.service';

const router = express.Router();

const DAY_MS = 24 * 60 * 60 * 1000;

function safeEqualText(received: string, expected: string): boolean {
  if (!received || !expected) return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Flutterwave uses the configured secret hash in `verif-hash` (not HMAC). */
router.post('/flutterwave', async (req, res) => {
  const secret = (process.env.FLUTTERWAVE_WEBHOOK_SECRET_HASH || '').trim();
  const signature = String(req.headers['verif-hash'] || '');
  if (!secret || !safeEqualText(signature, secret)) {
    return res.status(401).json({ ok: false, message: 'Invalid signature' });
  }

  const event = String(req.body?.event || '');
  const data = req.body?.data || {};
  const transactionId = data?.id == null ? '' : String(data.id);
  const txRef = typeof data?.tx_ref === 'string' ? data.tx_ref : '';
  const environment = process.env.FLUTTERWAVE_ENVIRONMENT === 'production' ? 'production' : 'sandbox';
  const key = transactionId
    ? `flutterwave:${environment}:${transactionId}`
    : `flutterwave:${crypto.createHash('sha256').update(JSON.stringify(req.body)).digest('hex')}`;

  try {
    await NuvionJob.create({
      key,
      type: 'webhook',
      status: 'pending',
      payload: {
        provider: 'flutterwave',
        event,
        data: {
          ...(transactionId ? { id: transactionId } : {}),
          ...(txRef ? { tx_ref: txRef } : {}),
          ...(typeof data?.meta?.order_id === 'string' ? { order_id: data.meta.order_id } : {}),
        },
      },
      runAt: new Date(),
      expiresAt: new Date(Date.now() + DAY_MS),
    });
  } catch (error: any) {
    if (error?.code === 11000) return res.status(200).json({ ok: true, duplicate: true });
    console.error('[webhook] could not persist Flutterwave event');
    return res.status(500).json({ ok: false });
  }
  return res.status(200).json({ ok: true });
});

/** Constant-time check of x-nuvion-event-signature against `{timestamp}.{rawBody}`. */
export function verifyNuvionSignature(
  rawBody: Buffer | undefined,
  timestamp: string,
  signature: string,
  secret: string
): boolean {
  if (!rawBody || !timestamp || !secret || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody.toString('utf8')}`)
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature.toLowerCase(), 'hex'));
}

const HANDLED_NUVION_EVENTS = /^(inflows\.completed|outflows\.(completed|failed|cancelled)|funding_sessions\.updated|account_details\.updated)$/;

router.post('/nuvion', async (req, res) => {
  const secret = getNuvionWebhookSecret();
  if (!secret) {
    console.error(`[webhook] NUVION_${nuvionEnvironment().toUpperCase()}_WEBHOOK_SECRET is not set; cannot verify Nuvion webhooks`);
    return res.status(500).json({ ok: false });
  }

  const eventId = String(req.headers['x-nuvion-event-id'] || '');
  const timestamp = String(req.headers['x-nuvion-event-timestamp'] || '');
  const signature = String(req.headers['x-nuvion-event-signature'] || '');

  if (!verifyNuvionSignature((req as any).rawBody, timestamp, signature, secret)) {
    console.warn('[webhook] rejected: missing or invalid x-nuvion-event-signature');
    return res.status(401).json({ ok: false, message: 'Invalid signature' });
  }

  const event = String(req.body?.event || '');
  const data = (req.body?.data || {}) as Record<string, any>;
  const resourceId = data.id ? String(data.id) : undefined;
  const key = eventId || (resourceId ? `${event}:${resourceId}` : '');

  console.log(
    `[webhook] nuvion ${event} id=${resourceId ?? '-'} account=${data.account_id ?? '-'} ref=${data.unique_reference ?? '-'} status=${data.status ?? '-'}`
  );

  if (!key || !HANDLED_NUVION_EVENTS.test(event)) {
    return res.status(200).json({ ok: true, ignored: true });
  }

  try {
    await NuvionWebhookEvent.create({
      key,
      event,
      eventId: eventId || undefined,
      resourceId,
      accountId: data.account_id ? String(data.account_id) : undefined,
      reference: data.unique_reference ? String(data.unique_reference) : undefined,
      status: data.status ? String(data.status) : undefined,
    });
  } catch (e: any) {
    if (e?.code === 11000) return res.status(200).json({ ok: true, duplicate: true });
    console.error('[webhook] could not record Nuvion event:', e?.message);
    return res.status(500).json({ ok: false });
  }

  try {
    const now = new Date();
    await NuvionJob.create({
      key: `webhook:${key}`,
      type: 'webhook',
      status: 'pending',
      payload: { event, data },
      runAt: now,
      expiresAt: new Date(now.getTime() + DAY_MS),
    });
  } catch (e: any) {
    if (e?.code !== 11000) console.error('[webhook] could not queue Nuvion event:', e?.message);
  }

  return res.status(200).json({ ok: true });
});

/**
 * Chowdeck Relay delivery events: POST /api/v1/webhooks/chowdeck
 */
router.post('/chowdeck', async (req, res) => {
  const secret = process.env.CHOWDECK_WEBHOOK_SECRET || '';
  if (!secret) {
    console.error('[webhook] CHOWDECK_WEBHOOK_SECRET is not set; cannot verify Chowdeck webhooks');
    return res.status(500).json({ ok: false });
  }
  const signature = String(req.headers['x-chowdeck-signature'] || '');
  if (!verifyChowdeckSignature((req as any).rawBody, signature, secret)) {
    console.warn('[webhook] rejected: missing or invalid x-chowdeck-signature');
    return res.status(401).json({ ok: false, message: 'Invalid signature' });
  }

  try {
    const event = parseChowdeckEvent(req.body);
    const result = await applyChowdeckEvent(event);
    console.log(
      `[webhook] chowdeck ref=${event.reference ?? '-'} status=${event.status ?? '-'} → ${result}`
    );
  } catch (e: any) {
    console.error('[webhook] chowdeck event failed:', e?.message);
  }
  return res.status(200).json({ ok: true });
});

export default router;
