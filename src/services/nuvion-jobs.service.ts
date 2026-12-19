import Order from '@/models/order-model';
import { INuvionJob, NuvionJob } from '@/models/nuvion-job-model';
import { NuvionError, getTransfer } from '@/services/nuvion.service';
import {
  applyInflowToOrder,
  findOrderForAccount,
  flagOrder,
  releaseOrderToSeller,
} from '@/services/payment-sync.service';
import { isAutoReleasable } from '@/services/release-schedule.service';

const POLL_MS = 3_000;
const LOCK_MS = 5 * 60_000;
const MAX_JOBS_PER_TICK = 5;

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

  if (event === 'inflows.completed') {
    const transferId = data.id ? String(data.id) : '';
    const accountId = data.account_id ? String(data.account_id) : '';
    if (!transferId || !accountId) throw new Skip('inflow missing id or account_id');

    const order = await findOrderForAccount(accountId);
    if (!order) {
      // Could be a direct wallet top-up into a user's personal Nuvion account; no order action needed.
      throw new Skip(`no order for collection account ${accountId}`);
    }

    // Confirm state directly with Nuvion per webhook best practices.
    const verified = await getTransfer(transferId);
    await applyInflowToOrder(order, verified);
    return;
  }

  if (event === 'account_details.updated') {
    const accountId = data.account_id ? String(data.account_id) : '';
    if (!accountId || data.status !== 'active' || !data.account_number) {
      throw new Skip('account_details not active');
    }
    await Order.updateOne(
      { nuvionCollectionAccountId: accountId },
      {
        $set: {
          nuvionAccountNumber: String(data.account_number),
          nuvionBankName: String(data.issuer?.name || data.issuer?.short_name || 'Nuvion Bank'),
          nuvionAccountName: String(data.beneficiary_name || data.name || 'URA Marketplace'),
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
