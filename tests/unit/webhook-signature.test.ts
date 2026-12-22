import crypto from 'crypto';
import { isFreshNuvionTimestamp, verifyNuvionSignature } from '@/routes/webhook.route';

describe('Nuvion webhook authentication', () => {
  const secret = 'sandbox-webhook-secret-fixture';
  const raw = Buffer.from('{ "event" : "inflows.completed", "data": {"id":"credit-1"} }');
  const timestamp = '2026-12-22T10:00:00.000Z';
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${raw.toString('utf8')}`)
    .digest('hex');
  it('validates the exact raw body and timestamp text', () => {
    expect(verifyNuvionSignature(raw, timestamp, signature, secret)).toBe(true);
    expect(
      verifyNuvionSignature(
        Buffer.from(raw.toString().replace(/ /g, '')),
        timestamp,
        signature,
        secret
      )
    ).toBe(false);
    expect(verifyNuvionSignature(raw, `${timestamp} `, signature, secret)).toBe(false);
    expect(verifyNuvionSignature(raw, timestamp, signature.slice(1), secret)).toBe(false);
  });
  it('rejects absent secrets, malformed signature, and stale/future timestamps', () => {
    expect(verifyNuvionSignature(undefined, timestamp, signature, secret)).toBe(false);
    expect(verifyNuvionSignature(raw, timestamp, signature, '')).toBe(false);
    expect(verifyNuvionSignature(raw, timestamp, 'not-hex', secret)).toBe(false);
    expect(isFreshNuvionTimestamp(timestamp, Date.parse(timestamp) + 9 * 60_000)).toBe(true);
    expect(isFreshNuvionTimestamp(timestamp, Date.parse(timestamp) + 11 * 60_000)).toBe(false);
    expect(isFreshNuvionTimestamp(timestamp, Date.parse(timestamp) - 11 * 60_000)).toBe(false);
    expect(isFreshNuvionTimestamp('not-a-date', Date.parse(timestamp))).toBe(false);
    expect(isFreshNuvionTimestamp('2026-12-22T10:00:00+00:00', Date.parse(timestamp))).toBe(false);
  });
});
