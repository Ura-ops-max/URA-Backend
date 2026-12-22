import crypto from 'crypto';
import Order from '@/models/order-model';
import { ProviderEvent } from '@/models/provider-event-model';
import { INuvionJob, NuvionJob } from '@/models/nuvion-job-model';
import { NuvionError, fromMinorUnits, getAccountDetails, getTransfer, nuvionEnvironment } from '@/services/nuvion.service';
import {
  applyInflowToOrder,
  findOrderForInflow,
  flagOrder,
  releaseOrderToSeller,
} from '@/services/payment-sync.service';
import { User } from '@/models/user-model';
import { isAutoReleasable } from '@/services/release-schedule.service';
import { applyFlutterwavePayment } from '@/services/flutterwave-payment.service';

const POLL_MS = 3_000;
const LOCK_MS = 5 * 60_000;
const MAX_JOBS_PER_TICK = 5;

/** An authenticated event is a lookup hint; only a matching authoritative transfer is payable. */
export function isVerifiedNuvionInflow(
  event: { id?: unknown; account_id?: unknown; entity_id?: unknown },
  transfer: {
    id?: unknown;
    account_id?: unknown;
    entity_id?: unknown;
    amount?: unknown;
    currency?: unknown;
    status?: unknown;
    type?: unknown;
  }
): boolean {
  const eventId = String(event.id || '');
  const accountId = String(event.account_id || '');
  const entityId = event.entity_id ? String(event.entity_id) : '';
  const amount = Number(transfer.amount);
  return Boolean(
    eventId && accountId && entityId &&
    String(transfer.id || '') === eventId &&
    String(transfer.account_id || '') === accountId &&
    String(transfer.entity_id || '') === entityId &&
    transfer.status === 'successful' &&
    transfer.type === 'inflow' &&
    transfer.currency === 'NGN' &&
    Number.isSafeInteger(amount) && amount > 0
  );
}

export function isShareableNuvionNgnDetails(
  event: { id?: unknown; account_id?: unknown; entity_id?: unknown },
  details: {
    id?: unknown;
    account_id?: unknown;
    entity_id?: unknown;
    status?: unknown;
    asset_type?: unknown;
    currency?: unknown;
    account_number?: unknown;
  }
): boolean {
  const detailId = String(event.id || '');
  const accountId = String(event.account_id || '');
  const entityId = String(event.entity_id || '');
  return Boolean(
    detailId && accountId && entityId &&
    String(details.id || '') === detailId &&
    String(details.account_id || '') === accountId &&
    String(details.entity_id || '') === entityId &&
    details.status === 'active' &&
    details.asset_type === 'fiat' &&
    details.currency === 'NGN' &&
    typeof details.account_number === 'string' && details.account_number.length > 0
  );
}

export const retryDelayMs = (attempt: number) =>
  Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, attempt - 1));

class Skip extends Error {}

export async function runRelease(job: INuvionJob): Promise<void> {
  const orderId = String(job.payload.orderId);
  const auto = job.payload.auto === true;
  const order = await Order.findById(orderId);
  if (!order) throw new Skip(`order ${orderId} not found`);
  if (order.payoutReleasedAt) throw new Skip('already released');
  if (order.paymentStatus !== 'paid') throw new Skip('order not paid');

  if (order.paymentType !== 'normal') {
    if (!auto) throw new Skip('not a Normal Payment order');
    if (!isAutoReleasable(order)) throw new Skip('auto-release no longer allowed');
  }

  await Order.updateOne(
    { _id: order._id },
    { $set: { releaseRequestedAt: new Date(), releaseRequestedBy: 'auto' } }
  );
  await releaseOrderToSeller(order, 'auto');
}

export async function runWebhook(job: INuvionJob): Promise<void> {
  const event = String(job.payload.event || '');
  const data = (job.payload.data || {}) as Record<string, any>;

  if (job.payload.provider === 'flutterwave') {
    if (event !== 'charge.completed') throw new Skip(`ignored Flutterwave event ${event}`);
    const transactionId = data.id == null ? '' : String(data.id);
    const txRef = typeof data.tx_ref === 'string' ? data.tx_ref : '';
    if (!transactionId || !txRef) throw new Skip('Flutterwave event missing transaction id or reference');
    await applyFlutterwavePayment(data.order_id ? String(data.order_id) : undefined, txRef, transactionId);
    return;
  }

  if (event === 'inflows.completed') {
    const transferId = data.id ? String(data.id) : '';
    const accountId = data.account_id ? String(data.account_id) : '';
    if (!transferId || !accountId) throw new Skip('inflow missing id or account_id');

    // Confirm state directly with Nuvion per webhook best practices.
    const eventEntityId = data.entity_id ? String(data.entity_id) : undefined;
    const verified = await getTransfer(transferId, eventEntityId);
    if (!isVerifiedNuvionInflow(data, verified)) {
      const environment = nuvionEnvironment();
      await ProviderEvent.updateOne(
        { provider: 'nuvion', environment, financialTransactionId: transferId },
        { $setOnInsert: {
          provider: 'nuvion', environment, financialTransactionId: transferId,
          providerReference: typeof verified.unique_reference === 'string' ? verified.unique_reference : undefined,
          providerEntityId: typeof verified.entity_id === 'string' ? verified.entity_id : undefined,
          eventType: 'inflows.completed', state: 'review',
          payloadDigest: crypto.createHash('sha256').update(`${transferId}:${verified.account_id}:${verified.amount}:${verified.currency}:${verified.status}:${verified.type}`).digest('hex'),
        } },
        { upsert: true }
      );
      throw new Skip(`Nuvion inflow ${transferId} does not match the authoritative successful NGN account credit`);
    }
    const amountNaira = fromMinorUnits(verified.amount);
    const providerOrderId = typeof verified.meta?.orderId === 'string' ? verified.meta.orderId : undefined;
    const order = await findOrderForInflow(accountId, transferId, amountNaira, providerOrderId);
    if (!order) {
      // Keep the verified credit visible for review. Never pick a public order
      // by amount or timestamp when a merchant account is reused by shoppers.
      const environment = nuvionEnvironment();
      await ProviderEvent.updateOne(
        { provider: 'nuvion', environment, financialTransactionId: transferId },
        { $setOnInsert: {
          provider: 'nuvion', environment, financialTransactionId: transferId,
          providerReference: verified.unique_reference, providerEntityId: verified.entity_id, eventType: 'inflows.completed', state: 'review',
          payloadDigest: crypto.createHash('sha256').update(`${transferId}:${accountId}:${verified.amount}:${verified.currency}`).digest('hex'),
        } },
        { upsert: true }
      );
      throw new Skip(`verified Nuvion inflow ${transferId} has no safe order reference; queued for review`);
    }

    await applyInflowToOrder(order, verified);
    return;
  }

  if (event === 'account_details.updated') {
    const detailId = data.id ? String(data.id) : '';
    const accountId = data.account_id ? String(data.account_id) : '';
    const eventEntityId = data.entity_id ? String(data.entity_id) : undefined;
    if (!detailId || !accountId || data.status !== 'active') {
      throw new Skip('account_details not active');
    }
    const details = await getAccountDetails(detailId, eventEntityId);
    if (!isShareableNuvionNgnDetails(data, details)) {
      throw new Skip(`Nuvion account details ${detailId} are not ready for NGN collection`);
    }
    const accountNumber = details.account_number;
    const bankName = String(details.issuer?.name || details.issuer?.short_name || 'Nuvion Bank');
    const accountName = String(details.beneficiary_name || details.name || 'URA Marketplace');

    // Update persistent user record if this account belongs to a user.
    await User.updateOne(
      { nuvionAccountId: accountId },
      {
        $set: {
          nuvionAccountNumber: accountNumber,
          nuvionBankName: bankName,
          nuvionAccountName: accountName,
        },
      }
    );

    // Also update any pending orders waiting on this account's bank details.
    await Order.updateMany(
      { nuvionCollectionAccountId: accountId, paymentStatus: 'pending' },
      {
        $set: {
          nuvionAccountNumber: accountNumber,
          nuvionBankName: bankName,
          nuvionAccountName: accountName,
        },
      }
    );
    return;
  }

  if (event === 'outflows.failed' || event === 'outflows.cancelled') {
    const ref = String(data.unique_reference || '');
    if (ref.startsWith('release-')) {
      const orderId = ref.slice('release-'.length);
      await flagOrder(orderId, `Nuvion payout ${event}: ${data.status_reason || data.id}`);
    }
    return;
  }

  throw new Skip(`event ${event} needs no action`);
}

async function runJob(job: INuvionJob): Promise<void> {
  try {
    if (job.type === 'webhook') await runWebhook(job);
    else if (job.type === 'release') await runRelease(job);
    else throw new Skip(`unknown job type ${job.type}`);

    await NuvionJob.updateOne(
      { _id: job._id },
      { $set: { status: 'done', lastError: undefined }, $unset: { lockedUntil: 1 } }
    );
  } catch (e: any) {
    if (e instanceof Skip) {
      await NuvionJob.updateOne(
        { _id: job._id },
        { $set: { status: 'done', lastError: e.message }, $unset: { lockedUntil: 1 } }
      );
      return;
    }
    const attempts = (job.attempts ?? 0) + 1;
    const message = String(e?.message || 'Job failed').slice(0, 300);
    const permanent =
      e instanceof NuvionError &&
      ['BAD_REQUEST', 'UNAUTHORIZED', 'NOT_FOUND'].includes(e.code);
    const expired = Date.now() >= new Date(job.expiresAt).getTime();

    if (permanent || expired) {
      await NuvionJob.updateOne(
        { _id: job._id },
        {
          $set: { status: 'flagged', attempts, lastError: message },
          $unset: { lockedUntil: 1 },
        }
      );
      if (job.type === 'release' && job.payload?.orderId) {
        await flagOrder(job.payload.orderId, `Auto-release stopped: ${message}`);
      }
      return;
    }

    await NuvionJob.updateOne(
      { _id: job._id },
      {
        $set: {
          status: 'pending',
          attempts,
          lastError: message,
          runAt: new Date(Date.now() + retryDelayMs(attempts)),
        },
        $unset: { lockedUntil: 1 },
      }
    );
  }
}

async function tick(): Promise<void> {
  const now = new Date();
  for (let i = 0; i < MAX_JOBS_PER_TICK; i++) {
    const job = await NuvionJob.findOneAndUpdate(
      {
        status: { $in: ['pending', 'running'] },
        runAt: { $lte: now },
        $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lte: now } }],
      },
      { $set: { status: 'running', lockedUntil: new Date(Date.now() + LOCK_MS) } },
      { sort: { runAt: 1 }, new: true }
    );
    if (!job) break;
    await runJob(job);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

export function startNuvionWorker(): void {
  if (timer) return;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    tick()
      .catch(e => console.error('[nuvion-worker]', e?.message))
      .finally(() => {
        running = false;
      });
  }, POLL_MS);
}
