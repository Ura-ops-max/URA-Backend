import Order, { IOrder, OrderStatus } from '@/models/order-model';
import { Product } from '@/models/product-model';
import { User } from '@/models/user-model';
import { Business } from '@/models/business-model';
import { NuvionJob } from '@/models/nuvion-job-model';
import { markOrderPaid, notifyOrderEvent } from '@/services/order-events.service';
import {
  NuvionError,
  NuvionTransfer,
  createBookTransfer,
  fromMinorUnits,
  getNuvionAccount,
  getOrCreateAccountDetails,
  getPlatformEscrowAccount,
  listAccountDetails,
  nuvionEnvironment,
  toMinorUnits,
} from '@/services/nuvion.service';
import { scheduleRelease } from '@/services/release-schedule.service';
import { cancelCourierBooking } from '@/services/courier.service';
import { invalidateWalletCache } from '@/services/wallet.service';
import { PaymentAttempt } from '@/models/payment-attempt-model';
import { buildVerifiedNuvionCommission } from '@/services/commission.service';
import { Commission } from '@/models/commission-model';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PersistentBankDetails {
  accountId: string;
  nuvionBan: string;
  name: string;
  accountNumber: string | null;
  bankName: string | null;
  accountName: string | null;
}

export async function enqueueRelease(
  orderId: unknown,
  { auto = false }: { auto?: boolean } = {}
): Promise<void> {
  const now = new Date();
  await NuvionJob.updateOne(
    { key: `release:${String(orderId)}` },
    {
      $setOnInsert: {
        type: 'release',
        status: 'pending',
        payload: { orderId: String(orderId), ...(auto ? { auto: true } : {}) },
        attempts: 0,
        runAt: now,
        expiresAt: new Date(now.getTime() + DAY_MS),
      },
    },
    { upsert: true }
  );
}

export async function flagOrder(orderId: unknown, reason: string): Promise<void> {
  console.error(`🚩 [payments] order ${String(orderId)} flagged: ${reason}`);
  await Order.updateOne({ _id: orderId }, { $set: { adminFlag: { reason, at: new Date() } } });
}

export async function ensureUserNuvionAccount(
  userId: unknown
): Promise<{ accountId: string; nuvionBan: string; name: string } | null> {
  const u = await User.findById(userId)
    .select('firstName lastName nuvionAccountId nuvionBan')
    .lean();
  if (!u) return null;
  const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || 'URA User';

  if (u.nuvionAccountId && u.nuvionBan) {
    return { accountId: u.nuvionAccountId, nuvionBan: u.nuvionBan, name };
  }

  // User/customer activity must never provision a financial account. A mapping
  // is written only by an approved, explicit merchant or wallet setup flow.
  return null;
}

/**
 * Ensure the user has a persistent NGN checking account AND permanent virtual
 * bank account coordinates (stored on the User record so they are reused).
 */
export async function ensureUserBankDetails(
  userId: unknown
): Promise<PersistentBankDetails | null> {
  const u = await User.findById(userId)
    .select(
      'firstName lastName nuvionAccountId nuvionBan nuvionAccountNumber nuvionBankName nuvionAccountName'
    )
    .lean();
  if (!u) return null;

  const base = await ensureUserNuvionAccount(userId);
  if (!base) return null;

  let accountNumber = u.nuvionAccountNumber || null;
  let bankName = u.nuvionBankName || null;
  let accountName = u.nuvionAccountName || null;

  if (!accountNumber) {
    let details = await getOrCreateAccountDetails(base.accountId);
    if (details.status !== 'active' || !details.account_number) {
      for (let i = 0; i < 2; i++) {
        await new Promise(r => setTimeout(r, 600));
        const list = await listAccountDetails({ accountId: base.accountId });
        const active = list.find(d => d.status === 'active' && d.account_number);
        if (active) {
          details = active;
          break;
        }
      }
    }

    if (details.account_number) {
      accountNumber = details.account_number;
      bankName = details.issuer?.name || details.issuer?.short_name || 'Nuvion Bank';
      accountName = details.beneficiary_name || details.name || base.name;
      await User.updateOne(
        { _id: userId },
        {
          $set: {
            nuvionAccountNumber: accountNumber,
            nuvionBankName: bankName,
            nuvionAccountName: accountName,
          },
        }
      );
    }
  }

  return {
    ...base,
    accountNumber,
    bankName,
    accountName,
  };
}

let cachedEscrowBankDetails: PersistentBankDetails | null = null;

/**
 * Ensure URA's persistent platform escrow account has permanent NGN bank details.
 */
export async function ensurePlatformEscrowBankDetails(): Promise<PersistentBankDetails> {
  if (cachedEscrowBankDetails?.accountNumber) return cachedEscrowBankDetails;

  const escrow = await getPlatformEscrowAccount();
  let details = await getOrCreateAccountDetails(escrow.id);
  if (details.status !== 'active' || !details.account_number) {
    for (let i = 0; i < 2; i++) {
      await new Promise(r => setTimeout(r, 600));
      const list = await listAccountDetails({ accountId: escrow.id });
      const active = list.find(d => d.status === 'active' && d.account_number);
      if (active) {
        details = active;
        break;
      }
    }
  }

  const info: PersistentBankDetails = {
    accountId: escrow.id,
    nuvionBan: escrow.nuvionBan,
    name: 'URA Platform Escrow',
    accountNumber: details.account_number || null,
    bankName: details.issuer?.name || details.issuer?.short_name || 'Nuvion Bank',
    accountName: details.beneficiary_name || details.name || 'URA Platform Escrow',
  };
  if (info.accountNumber) cachedEscrowBankDetails = info;
  return info;
}

export async function sellerNuvionAccount(
  order: IOrder
): Promise<{ accountId: string; nuvionBan: string; name: string } | null> {
  const biz = await Business.findById(order.business).select('owner businessName').lean();
  if (!biz) return null;
  const acc = await ensureUserNuvionAccount((biz as any).owner);
  if (!acc) return null;
  return { ...acc, name: (biz as any).businessName || acc.name };
}

export async function sellerNuvionBankDetails(
  order: IOrder
): Promise<PersistentBankDetails | null> {
  const biz = await Business.findById(order.business).select('owner businessName').lean();
  if (!biz) return null;
  const details = await ensureUserBankDetails((biz as any).owner);
  if (!details) return null;
  return { ...details, name: (biz as any).businessName || details.name };
}

export const orderItemsTotal = (order: IOrder): number =>
  order.itemsTotal ?? order.items.reduce((s, i) => s + i.price * i.quantity, 0);

export const orderFeeTotal = (order: IOrder): number => {
  const delivery = order.deliveryFeeCharged ?? order.deliveryFee ?? 0;
  const platform = order.platformFee ?? 0;
  return Math.max(0, Math.round((delivery + platform) * 100) / 100);
};

/**
 * Apply a verified Nuvion inflow transfer to an order:
 * - Normal Payment (settled into seller's persistent account):
 *   1. Marks order paid once (linking nuvionInflowTransferId).
 *   2. Instantly splits delivery + platform fee back to URA's platform escrow account
 *      via free internal `book-transfer`.
 *   3. Marks payoutReleasedAt because the seller already holds their goods subtotal.
 * - Buyer-Protected Payment (settled into URA's platform escrow account):
 *   1. Marks order paid once.
 *   2. Schedules auto-release (funds stay in escrow until confirmation/auto-release/claim).
 */
export async function applyInflowToOrder(order: IOrder, transfer: NuvionTransfer): Promise<IOrder> {
  if (transfer.status !== 'successful') return order;

  const receivedNaira = fromMinorUnits(transfer.amount);
  const expectedNaira = order.totalAmount;
  if (Math.abs(receivedNaira - expectedNaira) > 0.01) {
    const label = receivedNaira < expectedNaira ? 'Underpayment' : 'Excess payment';
    await flagOrder(
      order._id,
      `${label} received: got ₦${receivedNaira}, expected ₦${expectedNaira} (transfer ${transfer.id})`
    );
    return order;
  }

  // Claim this inflow transfer ID atomically so one payment can never pay two orders.
  let claimed = await Order.findOneAndUpdate(
    {
      _id: order._id,
      paymentStatus: 'pending',
      nuvionInflowTransferId: { $exists: false },
    },
    { $set: { nuvionInflowTransferId: transfer.id } },
    { new: true }
  );
  if (!claimed) {
    const current = await Order.findById(order._id);
    // If the payment+commission transaction previously failed, its transfer
    // claim remains and this exact verified transfer may safely complete it.
    if (current?.nuvionInflowTransferId === transfer.id && current.paymentStatus === 'pending')
      claimed = current;
    else if (current?.nuvionInflowTransferId === transfer.id) return current;
    else {
      // Another route may already have paid this order, or another transfer may
      // have claimed it. Preserve the verified credit for reconciliation and do
      // not run seller fee transfers or fulfillment a second time.
      await flagOrder(
        order._id,
        `Additional Nuvion inflow ${transfer.id} needs review; order already has a payment allocation`
      );
      return current ?? order;
    }
  }

  if (claimed.paymentStatus === 'pending') {
    const commission = await buildVerifiedNuvionCommission(claimed, transfer);
    await markOrderPaid(
      order._id,
      transfer.id,
      {
        provider: 'nuvion',
        accountId: transfer.account_id,
        transferId: transfer.id,
        amount: receivedNaira,
      },
      'nuvion',
      commission || undefined
    );
    await PaymentAttempt.updateOne(
      {
        orderId: order._id,
        provider: 'nuvion',
        environment: nuvionEnvironment(),
        reference: transfer.unique_reference,
        status: { $in: ['pending', 'confirmed'] },
      },
      { $set: { status: 'confirmed', providerTransactionId: transfer.id, verifiedAt: new Date() } }
    );
  }

  let current = (await Order.findById(order._id)) ?? claimed;
  const escrowAcc = await getPlatformEscrowAccount();

  if (current.paymentType === 'normal') {
    // New public commercial sales are direct to the merchant. Their commission
    // obligation is committed with payment and collected by the isolated worker.
    if (current.publicCheckout) {
      const done = await Order.findOneAndUpdate(
        { _id: current._id, payoutReleasedAt: { $exists: false } },
        { $set: { payoutReleasedAt: new Date(), releasedBy: 'auto' } },
        { new: true }
      );
      invalidateWalletCache(transfer.account_id);
      if (done) notifyOrderEvent(done, 'PAYOUT_RELEASED').catch(() => {});
      return done ?? current;
    }
    // If paid directly into the seller's persistent account, instantly split URA's fee.
    if (transfer.account_id !== escrowAcc.id) {
      const feeNaira = orderFeeTotal(current);
      const feeMinor = toMinorUnits(feeNaira);
      let feeTransferId = current.nuvionFeeSplitTransferId;

      if (!feeTransferId && feeMinor > 0) {
        try {
          const tx = await createBookTransfer({
            sourceAccountId: transfer.account_id,
            recipientNuvionBan: escrowAcc.nuvionBan,
            recipientName: 'URA Platform Escrow',
            amountMinor: feeMinor,
            currency: 'NGN',
            narration: `URA fee split for order ${current.orderNumber}`,
            uniqueReference: `fee-split-${String(current._id)}-${transfer.id}`,
            meta: { orderId: String(current._id), type: 'fee-split' },
          });
          feeTransferId = tx.id;
        } catch (e: any) {
          if (!(e instanceof NuvionError && e.code === 'CONFLICT')) {
            await flagOrder(
              current._id,
              `Instant fee split failed (₦${feeNaira}): ${e?.message}`.slice(0, 300)
            );
          }
        }
      }

      const done = await Order.findOneAndUpdate(
        { _id: current._id, payoutReleasedAt: { $exists: false } },
        {
          $set: {
            payoutReleasedAt: new Date(),
            releasedBy: 'auto',
            ...(feeTransferId ? { nuvionFeeSplitTransferId: feeTransferId } : {}),
          },
        },
        { new: true }
      );
      if (done) {
        invalidateWalletCache(transfer.account_id);
        notifyOrderEvent(done, 'PAYOUT_RELEASED').catch(() => {});
        return done;
      }
      return (await Order.findById(current._id)) ?? current;
    }

    // Legacy path (if an older order used a disposable account or escrow account)
    if (current.paymentStatus === 'paid' && !current.payoutReleasedAt) {
      await enqueueRelease(order._id);
    }
    return current;
  }

  // Buyer-Protected: funds stay in escrow; schedule auto-release window.
  if (current.paymentStatus === 'paid' && (!current.autoReleaseAt || !current.claimableAt)) {
    await scheduleRelease(order._id);
    current = (await Order.findById(order._id)) ?? current;
  }

  // If a legacy disposable account received the protected payment, sweep it to escrow.
  if (
    current.nuvionCollectionAccountId &&
    transfer.account_id === current.nuvionCollectionAccountId &&
    transfer.account_id !== escrowAcc.id
  ) {
    try {
      const colAcc = await getNuvionAccount(current.nuvionCollectionAccountId);
      const sweepMinor = Math.min(colAcc.balance?.available ?? 0, transfer.amount);
      if (sweepMinor > 0) {
        await createBookTransfer({
          sourceAccountId: current.nuvionCollectionAccountId,
          recipientNuvionBan: escrowAcc.nuvionBan,
          recipientName: 'URA Platform Escrow',
          amountMinor: sweepMinor,
          currency: 'NGN',
          narration: `Escrow sweep for order ${current.orderNumber}`,
          uniqueReference: `sweep-${String(current._id)}-${transfer.id}`,
          meta: { orderId: String(current._id), type: 'escrow-sweep' },
        });
      }
    } catch (e: any) {
      if (!(e instanceof NuvionError && e.code === 'CONFLICT')) {
        console.warn(`[payment-sync] sweep failed for order ${current._id}:`, e?.message);
      }
    }
  }

  return current;
}

/**
 * Release the order's goods subtotal from URA's Platform Escrow Account to the
 * seller's persistent Nuvion account via instant book-transfer.
 */
export async function releaseOrderToSeller(
  order: IOrder,
  releasedBy: 'buyer' | 'auto' | 'admin'
): Promise<IOrder> {
  if (order.payoutReleasedAt) return order;

  const seller = await sellerNuvionAccount(order);
  if (!seller) {
    await flagOrder(order._id, 'Seller has no Nuvion account for payout release');
    throw new NuvionError('Seller has no Nuvion account', 422, 'BAD_REQUEST');
  }

  const escrowAcc = await getPlatformEscrowAccount();
  const payoutNaira = orderItemsTotal(order);
  const payoutMinor = toMinorUnits(payoutNaira);

  let transferId = order.nuvionReleaseTransferId;
  if (!transferId && payoutMinor > 0) {
    try {
      const tx = await createBookTransfer({
        sourceAccountId: escrowAcc.id,
        recipientNuvionBan: seller.nuvionBan,
        recipientName: seller.name,
        amountMinor: payoutMinor,
        currency: 'NGN',
        narration: `Payout for URA order ${order.orderNumber}`,
        uniqueReference: `release-${String(order._id)}`,
        meta: { orderId: String(order._id), orderNumber: order.orderNumber, releasedBy },
      });
      transferId = tx.id;
    } catch (e) {
      if (!(e instanceof NuvionError && e.code === 'CONFLICT')) throw e;
    }
  }

  const set: Record<string, unknown> = {
    payoutReleasedAt: new Date(),
    releasedBy,
    ...(transferId ? { nuvionReleaseTransferId: transferId } : {}),
  };
  if (order.paymentType !== 'normal') set.status = OrderStatus.DELIVERED;
  set.fulfilmentStatus = 'delivered';

  const done = await Order.findOneAndUpdate(
    { _id: order._id, payoutReleasedAt: { $exists: false } },
    { $set: set },
    { new: true }
  );

  if (done) {
    invalidateWalletCache(seller.accountId);
    notifyOrderEvent(done, done.paymentType === 'normal' ? 'PAYOUT_RELEASED' : 'DELIVERED').catch(
      () => {}
    );
    return done;
  }
  return (await Order.findById(order._id)) ?? order;
}

/**
 * Refund the order's totalAmount from URA's Platform Escrow Account back to
 * the buyer's persistent Nuvion account via instant book-transfer.
 */
export async function refundOrderToBuyer(
  order: IOrder,
  disputeStatus: 'refunded' | 'resolved' = 'refunded'
): Promise<IOrder> {
  if (order.status === OrderStatus.REFUNDED) return order;

  const buyer = await ensureUserNuvionAccount(order.user);
  if (!buyer) {
    await flagOrder(order._id, 'Buyer has no Nuvion account for refund');
    throw new NuvionError('Buyer has no Nuvion account', 422, 'BAD_REQUEST');
  }

  const escrowAcc = await getPlatformEscrowAccount();
  const refundMinor = toMinorUnits(order.totalAmount);

  let transferId = order.nuvionRefundTransferId;
  if (!transferId && refundMinor > 0) {
    try {
      const tx = await createBookTransfer({
        sourceAccountId: escrowAcc.id,
        recipientNuvionBan: buyer.nuvionBan,
        recipientName: buyer.name,
        amountMinor: refundMinor,
        currency: 'NGN',
        narration: `Refund for URA order ${order.orderNumber}`,
        uniqueReference: `refund-${String(order._id)}`,
        meta: { orderId: String(order._id), orderNumber: order.orderNumber },
      });
      transferId = tx.id;
    } catch (e) {
      if (!(e instanceof NuvionError && e.code === 'CONFLICT')) throw e;
    }
  }

  const done = await Order.findOneAndUpdate(
    { _id: order._id, status: { $ne: OrderStatus.REFUNDED } },
    {
      $set: {
        status: OrderStatus.REFUNDED,
        disputeStatus,
        ...(transferId ? { nuvionRefundTransferId: transferId } : {}),
      },
    },
    { new: true }
  );

  if (done) {
    const commission = await Commission.findOne({ orderId: done._id, provider: 'nuvion' }).select(
      'amountMinor'
    );
    if (commission)
      await Commission.updateOne(
        { _id: commission._id, status: { $nin: ['refund_review'] } },
        { $set: { status: 'refund_review', refundAdjustmentMinor: commission.amountMinor } }
      );
    invalidateWalletCache(buyer.accountId);
    const stockClaimed = await Order.updateOne(
      { _id: order._id, stockRestoredAt: { $exists: false } },
      { $set: { stockRestoredAt: new Date() } }
    );
    if (stockClaimed.modifiedCount) {
      for (const item of done.items) {
        await Product.updateOne({ _id: item.product }, { $inc: { stock: item.quantity } });
      }
    }
    if (done.deliveryProvider === 'chowdeck' && done.trackingNumber) {
      cancelCourierBooking(done.trackingNumber, 'Order refunded').catch(() => {});
    }
    notifyOrderEvent(done, 'REFUNDED').catch(() => {});
    return done;
  }

  return (await Order.findById(order._id)) ?? order;
}

/**
 * Find an order only when provider-confirmed metadata contains the exact URA
 * order ID. Amount and time are never sufficient evidence on reusable accounts.
 */
export async function findOrderForInflow(
  accountId: string,
  transferId: string,
  amountNaira: number,
  providerOrderId?: string
): Promise<IOrder | null> {
  if (!accountId) return null;

  // Already linked to this exact transfer (idempotent retry)
  const linked = await Order.findOne({ nuvionInflowTransferId: transferId });
  if (linked) return linked;

  if (process.env.NUVION_ORDER_REFERENCE_MATCHING_ENABLED !== 'true' || !providerOrderId)
    return null;

  // unique_reference is generated by Nuvion and is not the URA checkout
  // reference. Only a provider-confirmed meta.orderId is eligible for matching.
  const candidates = await Order.find({
    nuvionCollectionAccountId: accountId,
    paymentStatus: 'pending',
    status: { $nin: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
    nuvionInflowTransferId: { $exists: false },
    _id: providerOrderId,
  }).limit(1);

  const candidate = candidates[0];
  return candidate && Math.abs(candidate.totalAmount - amountNaira) <= 0.01 ? candidate : null;
}

export async function findOrderForAccount(accountId?: string): Promise<IOrder | null> {
  if (!accountId) return null;
  return Order.findOne({ nuvionCollectionAccountId: accountId });
}
