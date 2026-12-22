import crypto from 'crypto';
import Order from '@/models/order-model';
import { ProviderEvent } from '@/models/provider-event-model';
import { ProviderWebhookEvent } from '@/models/nuvion-webhook-event-model';
import { INuvionJob, NuvionJob } from '@/models/nuvion-job-model';
import {
  NuvionError,
  fromMinorUnits,
  getAccountDetails,
  getNuvionEntity,
  getTransfer,
  listTransfers,
  nuvionEnvironment,
} from '@/services/nuvion.service';
import {
  applyInflowToOrder,
  findOrderForInflow,
  flagOrder,
  releaseOrderToSeller,
} from '@/services/payment-sync.service';
import { User } from '@/models/user-model';
import { isAutoReleasable } from '@/services/release-schedule.service';
import { applyFlutterwavePayment } from '@/services/flutterwave-payment.service';
import { flutterwaveEnvironment } from '@/services/flutterwave.service';
import { AccountDetails } from '@/models/account-details-model';
import { Wallet } from '@/models/wallet-model';
import { WalletOnboarding } from '@/models/wallet-onboarding-model';
import { WalletProfile } from '@/models/wallet-profile-model';
import { submitEntityStatusFromWebhook } from '@/services/wallet-onboarding.service';
import {
  syncCompanyEntityStatus,
  syncMerchantContextForProviderEntity,
} from '@/services/merchant-financial-context.service';
import { Commission } from '@/models/commission-model';
import { Withdrawal } from '@/models/withdrawal-model';
import { InternationalTransfer } from '@/models/international-transfer-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { PaymentAttempt } from '@/models/payment-attempt-model';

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
    eventId &&
    accountId &&
    entityId &&
    String(transfer.id || '') === eventId &&
    String(transfer.account_id || '') === accountId &&
    String(transfer.entity_id || '') === entityId &&
    transfer.status === 'successful' &&
    transfer.type === 'inflow' &&
    transfer.currency === 'NGN' &&
    Number.isSafeInteger(amount) &&
    amount > 0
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
    detailId &&
    accountId &&
    entityId &&
    String(details.id || '') === detailId &&
    String(details.account_id || '') === accountId &&
    String(details.entity_id || '') === entityId &&
    details.status === 'active' &&
    details.asset_type === 'fiat' &&
    details.currency === 'NGN' &&
    typeof details.account_number === 'string' &&
    details.account_number.length > 0
  );
}

export const retryDelayMs = (attempt: number) =>
  Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, attempt - 1));

class Skip extends Error {}

let lastFinancialReconcileAt = 0;
let lastInboxRepairAt = 0;
const FINANCIAL_RECONCILE_MS = 5 * 60_000;

/** Read provider state for uncertain outflows; never repeats a financial POST. */
async function repairWebhookJobs(): Promise<void> {
  if (Date.now() - lastInboxRepairAt < FINANCIAL_RECONCILE_MS) return;
  lastInboxRepairAt = Date.now();
  const events = await ProviderWebhookEvent.find({
    receivedAt: { $gte: new Date(Date.now() - 24 * 60 * 60_000) },
  })
    .sort({ receivedAt: -1 })
    .limit(100)
    .lean();
  for (const event of events) {
    const jobKey = event.provider === 'nuvion' ? `webhook:${event.key}` : event.key;
    const now = new Date();
    await NuvionJob.updateOne(
      { key: jobKey },
      {
        $setOnInsert: {
          key: jobKey,
          type: 'webhook',
          status: 'pending',
          runAt: now,
          expiresAt: new Date(now.getTime() + 24 * 60 * 60_000),
          payload: {
            provider: event.provider,
            event: event.event,
            data: {
              ...(event.resourceId ? { id: event.resourceId } : {}),
              ...(event.accountId ? { account_id: event.accountId } : {}),
              ...(event.entityId ? { entity_id: event.entityId } : {}),
              ...(event.reference
                ? { unique_reference: event.reference, tx_ref: event.reference }
                : {}),
            },
          },
        },
      },
      { upsert: true }
    );
  }
}

async function reconcilePendingPaymentsAndInflows(): Promise<void> {
  const environment = nuvionEnvironment();
  const pendingFlutterwave = await PaymentAttempt.find({
    provider: 'flutterwave',
    environment,
    status: { $in: ['pending', 'unknown'] },
    providerTransactionId: { $type: 'string' },
  })
    .select('+providerTransactionId')
    .sort({ updatedAt: 1 })
    .limit(10)
    .lean();
  for (const attempt of pendingFlutterwave) {
    if (!attempt.providerTransactionId) continue;
    try {
      await applyFlutterwavePayment(
        String(attempt.orderId),
        attempt.reference,
        attempt.providerTransactionId
      );
    } catch {
      /* Keep unknown outcomes pending; the next pass verifies again. */
    }
  }
  const unmatched = await ProviderEvent.find({
    provider: 'nuvion',
    environment,
    eventType: 'inflows.completed',
    state: 'review',
    orderId: { $exists: false },
  })
    .sort({ receivedAt: 1 })
    .limit(10)
    .lean();
  for (const row of unmatched) {
    try {
      const transfer = await getTransfer(row.financialTransactionId, row.providerEntityId);
      await runWebhook({
        payload: {
          provider: 'nuvion',
          event: 'inflows.completed',
          data: { id: transfer.id, entity_id: transfer.entity_id, account_id: transfer.account_id },
        },
      } as unknown as INuvionJob);
    } catch {
      /* Remain unallocated until exact provider metadata/order evidence is available. */
    }
  }
}

async function reconcileNuvionOutflows(): Promise<void> {
  const now = Date.now();
  if (now - lastFinancialReconcileAt < FINANCIAL_RECONCILE_MS) return;
  lastFinancialReconcileAt = now;
  const environment = nuvionEnvironment();
  const [commissions, withdrawals, international] = await Promise.all([
    Commission.find({ provider: 'nuvion', environment, status: { $in: ['sending', 'pending'] } })
      .select('+providerTransactionId +merchantEntityId +merchantAccountId')
      .sort({ updatedAt: 1 })
      .limit(10)
      .lean(),
    Withdrawal.find({ provider: 'nuvion', environment, status: { $in: ['pending', 'unknown'] } })
      .select('+providerTransactionId')
      .sort({ updatedAt: 1 })
      .limit(10)
      .lean(),
    InternationalTransfer.find({
      provider: 'nuvion',
      environment,
      status: { $in: ['pending', 'unknown', 'submitting'] },
    })
      .select('+providerTransactionId')
      .sort({ updatedAt: 1 })
      .limit(10)
      .lean(),
  ]);
  const candidates: Array<{
    reference: string;
    id?: string | undefined;
    accountId?: string | undefined;
    entityId?: string | undefined;
  }> = commissions.map(row => ({
    reference: row.reference,
    id: row.providerTransactionId,
    accountId: row.merchantAccountId,
    entityId: row.merchantEntityId,
  }));
  for (const row of [...withdrawals, ...international]) {
    const wallet = await Wallet.findById(row.walletId).select('+providerAccountId').lean();
    const entity = wallet ? await FinancialEntity.findById(wallet.financialEntityId).lean() : null;
    candidates.push({
      reference: row.reference,
      id: row.providerTransactionId,
      accountId: wallet?.providerAccountId,
      entityId: entity?.providerEntityId,
    });
  }
  for (const row of candidates) {
    if (!row.reference || !row.accountId || !row.entityId) continue;
    try {
      let transfer = row.id ? await getTransfer(row.id, row.entityId) : null;
      if (!transfer) {
        const result = await listTransfers({
          accountId: row.accountId,
          entityId: row.entityId,
          type: 'outflow',
          uniqueReference: row.reference,
          limit: 10,
        });
        const matches = result.transfers.filter(
          item =>
            item.unique_reference === row.reference &&
            item.account_id === row.accountId &&
            item.entity_id === row.entityId
        );
        if (matches.length !== 1) continue;
        transfer = await getTransfer(matches[0].id, row.entityId);
      }
      if (
        transfer.unique_reference !== row.reference ||
        transfer.account_id !== row.accountId ||
        transfer.entity_id !== row.entityId ||
        transfer.type !== 'outflow'
      )
        continue;
      const event =
        transfer.status === 'successful'
          ? 'outflows.completed'
          : transfer.status === 'failed'
            ? 'outflows.failed'
            : 'outflows.created';
      await runWebhook({
        payload: {
          provider: 'nuvion',
          event,
          data: {
            id: transfer.id,
            entity_id: transfer.entity_id,
            account_id: transfer.account_id,
            unique_reference: transfer.unique_reference,
          },
        },
      } as unknown as INuvionJob);
    } catch {
      // Provider unavailability or ambiguous results remain pending for the next pass.
    }
  }
}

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
    const transactionId = data.id == null ? '' : String(data.id);
    const txRef = typeof data.tx_ref === 'string' ? data.tx_ref : '';
    if (event === 'charge.completed' || event === 'charge.failed') {
      if (!transactionId || !txRef)
        throw new Skip('Flutterwave event missing transaction id or reference');
      await applyFlutterwavePayment(
        data.order_id ? String(data.order_id) : undefined,
        txRef,
        transactionId
      );
      return;
    }
    // Refund, reversal, payout, and chargeback payloads differ by provider
    // version. Preserve authenticated events for operations review; don't infer
    // a refunded or settled state from an unverified callback body.
    if (transactionId && /refund|reversal|chargeback|transfer/i.test(event)) {
      const environment = flutterwaveEnvironment();
      const reviewId = `flw:${event}:${transactionId}`;
      await ProviderEvent.updateOne(
        { provider: 'flutterwave', environment, financialTransactionId: reviewId },
        {
          $setOnInsert: {
            provider: 'flutterwave',
            environment,
            financialTransactionId: reviewId,
            ...(txRef ? { providerReference: txRef } : {}),
            eventType: event,
            state: 'review',
            payloadDigest: crypto
              .createHash('sha256')
              .update(`${event}:${transactionId}:${txRef}`)
              .digest('hex'),
          },
        },
        { upsert: true }
      );
      return;
    }
    throw new Skip(`ignored Flutterwave event ${event}`);
  }

  if (event === 'entities.updated') {
    const entityId = data.id ? String(data.id) : '';
    if (!entityId) throw new Skip('entity event missing id');
    const current = await getNuvionEntity(entityId);
    await submitEntityStatusFromWebhook(
      entityId,
      String(current.entity.status || data.status || 'incomplete')
    );
    await syncCompanyEntityStatus(
      entityId,
      String(current.entity.status || data.status || 'incomplete')
    );
    await syncMerchantContextForProviderEntity(entityId);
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
        {
          $setOnInsert: {
            provider: 'nuvion',
            environment,
            financialTransactionId: transferId,
            providerReference:
              typeof verified.unique_reference === 'string' ? verified.unique_reference : undefined,
            providerEntityId:
              typeof verified.entity_id === 'string' ? verified.entity_id : undefined,
            eventType: 'inflows.completed',
            state: 'review',
            payloadDigest: crypto
              .createHash('sha256')
              .update(
                `${transferId}:${verified.account_id}:${verified.amount}:${verified.currency}:${verified.status}:${verified.type}`
              )
              .digest('hex'),
          },
        },
        { upsert: true }
      );
      throw new Skip(
        `Nuvion inflow ${transferId} does not match the authoritative successful NGN account credit`
      );
    }
    const amountNaira = fromMinorUnits(verified.amount);
    const providerOrderId =
      typeof verified.meta?.orderId === 'string' ? verified.meta.orderId : undefined;
    const order = await findOrderForInflow(accountId, transferId, amountNaira, providerOrderId);
    if (!order) {
      // Keep the verified credit visible for review. Never pick a public order
      // by amount or timestamp when a merchant account is reused by shoppers.
      const environment = nuvionEnvironment();
      await ProviderEvent.updateOne(
        { provider: 'nuvion', environment, financialTransactionId: transferId },
        {
          $setOnInsert: {
            provider: 'nuvion',
            environment,
            financialTransactionId: transferId,
            providerReference: verified.unique_reference,
            providerEntityId: verified.entity_id,
            eventType: 'inflows.completed',
            state: 'review',
            payloadDigest: crypto
              .createHash('sha256')
              .update(`${transferId}:${accountId}:${verified.amount}:${verified.currency}`)
              .digest('hex'),
          },
        },
        { upsert: true }
      );
      throw new Skip(
        `verified Nuvion inflow ${transferId} has no safe order reference; queued for review`
      );
    }

    await applyInflowToOrder(order, verified);
    return;
  }

  if (event === 'account_details.updated') {
    const detailId = data.id ? String(data.id) : '';
    const accountId = data.account_id ? String(data.account_id) : '';
    const eventEntityId = data.entity_id ? String(data.entity_id) : undefined;
    if (!detailId || !accountId) throw new Skip('account_details missing identifier');
    const details = await getAccountDetails(detailId, eventEntityId);
    const savedDetail = await AccountDetails.findOne({
      provider: 'nuvion',
      environment: nuvionEnvironment(),
      providerDetailsId: detailId,
    });
    if (savedDetail) {
      const status =
        details.status === 'active'
          ? 'active'
          : ['inactive', 'closed', 'dormant'].includes(details.status)
            ? 'inactive'
            : 'pending';
      await savedDetail.updateOne({
        $set: {
          status,
          issuerName: details.issuer?.name || details.issuer?.short_name,
          beneficiaryName: details.beneficiary_name || details.name,
          ...(details.account_number
            ? { accountNumberLast4: details.account_number.slice(-4) }
            : {}),
          ...(status === 'active' ? { activatedAt: new Date() } : {}),
        },
      });
      if (status === 'active' && details.account_number) {
        await Wallet.updateOne({ _id: savedDetail.walletId }, { $set: { status: 'active' } });
        const onboard = await WalletOnboarding.findOne({ walletId: savedDetail.walletId });
        if (onboard) {
          await onboard.updateOne({
            $set: { status: 'active', accountProvisioningState: 'complete' },
          });
          await WalletProfile.updateOne(
            { owner: onboard.owner },
            { $set: { status: 'active', nuvionAccountId: accountId } },
            { upsert: true }
          );
        }
      } else if (status === 'inactive') {
        await Wallet.updateOne(
          { _id: savedDetail.walletId },
          { $set: { status: 'action_needed' } }
        );
        await WalletOnboarding.updateOne(
          { walletId: savedDetail.walletId },
          { $set: { status: 'action_required' } }
        );
        const ownerWallet = await Wallet.findById(savedDetail.walletId).select('owner').lean();
        if (ownerWallet?.owner)
          await WalletProfile.updateOne(
            { owner: ownerWallet.owner },
            { $set: { status: 'action_needed' } }
          );
      }
    }
    if (details.status !== 'active' || !details.account_number)
      throw new Skip('account_details not active');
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

  if (/^outflows\.(created|completed|failed|cancelled)$/.test(event)) {
    const id = data.id ? String(data.id) : '';
    const entityId = data.entity_id ? String(data.entity_id) : '';
    const reference = data.unique_reference ? String(data.unique_reference) : '';
    if (!id || !entityId || !reference)
      throw new Skip('outflow missing transaction reference or entity');
    const transfer = await getTransfer(id, entityId);
    if (
      transfer.id !== id ||
      transfer.entity_id !== entityId ||
      transfer.unique_reference !== reference ||
      transfer.type !== 'outflow'
    )
      throw new Skip(`Nuvion outflow ${id} failed authoritative identity checks`);
    const status =
      transfer.status === 'successful'
        ? 'successful'
        : ['failed', 'cancelled'].includes(String(transfer.status))
          ? 'failed'
          : 'pending';
    const environment = nuvionEnvironment();
    const commission = await Commission.findOne({
      provider: 'nuvion',
      environment,
      reference,
    }).select('+providerTransactionId +merchantEntityId +merchantAccountId');
    if (commission) {
      if (
        commission.merchantEntityId !== transfer.entity_id ||
        commission.merchantAccountId !== transfer.account_id
      ) {
        await Commission.updateOne({ _id: commission._id }, { $set: { status: 'review' } });
        throw new Skip(`Commission ${reference} provider destination mismatch`);
      }
      if (commission.providerTransactionId && commission.providerTransactionId !== id) {
        await Commission.updateOne({ _id: commission._id }, { $set: { status: 'review' } });
        throw new Skip(`Commission ${reference} has conflicting provider IDs`);
      }
      await Commission.updateOne(
        { _id: commission._id, status: { $nin: ['collected', 'refund_review'] } },
        {
          $set: {
            providerTransactionId: id,
            status:
              status === 'successful' ? 'collected' : status === 'failed' ? 'failed' : 'pending',
          },
        }
      );
      return;
    }
    const withdrawal = await Withdrawal.findOne({
      provider: 'nuvion',
      environment,
      reference,
    }).select('+providerTransactionId');
    if (withdrawal) {
      const wallet = await Wallet.findById(withdrawal.walletId).select('+providerAccountId').lean();
      const entity = wallet
        ? await FinancialEntity.findById(wallet.financialEntityId).lean()
        : null;
      if (
        !wallet ||
        wallet.providerAccountId !== transfer.account_id ||
        entity?.providerEntityId !== transfer.entity_id
      ) {
        await Withdrawal.updateOne({ _id: withdrawal._id }, { $set: { status: 'review' } });
        throw new Skip(`Withdrawal ${reference} provider destination mismatch`);
      }
      if (withdrawal.providerTransactionId && withdrawal.providerTransactionId !== id) {
        await Withdrawal.updateOne({ _id: withdrawal._id }, { $set: { status: 'review' } });
        throw new Skip(`Withdrawal ${reference} has conflicting provider IDs`);
      }
      await Withdrawal.updateOne(
        { _id: withdrawal._id, status: { $nin: ['successful', 'review'] } },
        {
          $set: {
            providerTransactionId: id,
            status:
              status === 'successful' ? 'successful' : status === 'failed' ? 'failed' : 'pending',
            ...(status === 'successful' ? { completedAt: new Date() } : {}),
          },
        }
      );
      return;
    }
    const international = await InternationalTransfer.findOne({
      provider: 'nuvion',
      environment,
      reference,
    }).select('+providerTransactionId');
    if (international) {
      const wallet = await Wallet.findById(international.walletId)
        .select('+providerAccountId')
        .lean();
      const entity = wallet
        ? await FinancialEntity.findById(wallet.financialEntityId).lean()
        : null;
      if (
        !wallet ||
        wallet.providerAccountId !== transfer.account_id ||
        entity?.providerEntityId !== transfer.entity_id
      ) {
        await InternationalTransfer.updateOne(
          { _id: international._id },
          { $set: { status: 'review' } }
        );
        throw new Skip(`International transfer ${reference} provider destination mismatch`);
      }
      if (international.providerTransactionId && international.providerTransactionId !== id) {
        await InternationalTransfer.updateOne(
          { _id: international._id },
          { $set: { status: 'review' } }
        );
        throw new Skip(`International transfer ${reference} has conflicting provider IDs`);
      }
      await InternationalTransfer.updateOne(
        { _id: international._id, status: { $nin: ['successful', 'review'] } },
        {
          $set: {
            providerTransactionId: id,
            status:
              status === 'successful' ? 'successful' : status === 'failed' ? 'failed' : 'pending',
            ...(status === 'successful' ? { completedAt: new Date() } : {}),
          },
        }
      );
      return;
    }
    if (reference.startsWith('release-') && status === 'failed')
      await flagOrder(reference.slice('release-'.length), `Nuvion payout ${event}`);
    throw new Skip(`Verified Nuvion outflow ${id} is unmatched and needs operations review`);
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
      e instanceof NuvionError && ['BAD_REQUEST', 'UNAUTHORIZED', 'NOT_FOUND'].includes(e.code);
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
  await repairWebhookJobs();
  await reconcilePendingPaymentsAndInflows();
  await reconcileNuvionOutflows();
  for (let i = 0; i < MAX_JOBS_PER_TICK; i++) {
    const job = await NuvionJob.findOneAndUpdate(
      {
        type: { $in: ['webhook', 'release'] },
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
