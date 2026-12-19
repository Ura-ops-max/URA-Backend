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
  getOrCreateUserNuvionAccount,
  getPlatformEscrowAccount,
  toMinorUnits,
} from '@/services/nuvion.service';
import { scheduleRelease } from '@/services/release-schedule.service';
import { cancelCourierBooking } from '@/services/courier.service';
import { invalidateWalletCache } from '@/services/wallet.service';

const DAY_MS = 24 * 60 * 60 * 1000;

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

  const acc = await getOrCreateUserNuvionAccount(String(userId));
  await User.updateOne(
    { _id: userId },
    { $set: { nuvionAccountId: acc.id, nuvionBan: acc.nuvion_ban } }
  );
  return { accountId: acc.id, nuvionBan: acc.nuvion_ban, name };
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

export const orderItemsTotal = (order: IOrder): number =>
  order.itemsTotal ?? order.items.reduce((s, i) => s + i.price * i.quantity, 0);

/**
 * Apply a verified Nuvion inflow transfer to an order:
 * 1. Marks the order paid once.
 * 2. Sweeps the collection account balance into URA's Platform Escrow Account.
 * 3. Schedules auto-release (protected) or queues immediate release (normal).
 */
export async function applyInflowToOrder(
  order: IOrder,
  transfer: NuvionTransfer
): Promise<IOrder> {
  if (transfer.status !== 'successful') return order;

  const receivedNaira = fromMinorUnits(transfer.amount);
  const expectedNaira = order.totalAmount;
  if (receivedNaira + 0.01 < expectedNaira) {
    await flagOrder(
      order._id,
      `Underpayment received: got ₦${receivedNaira}, expected ₦${expectedNaira} (transfer ${transfer.id})`
    );
    return order;
  }

  if (order.paymentStatus === 'pending') {
    await Order.updateOne(
      { _id: order._id, nuvionInflowTransferId: { $exists: false } },
      { $set: { nuvionInflowTransferId: transfer.id } }
    );
    await markOrderPaid(order._id, transfer.id, {
      provider: 'nuvion',
      accountId: transfer.account_id,
      transferId: transfer.id,
      amount: receivedNaira,
    });
  }

  // Sweep funds from the per-order collection account into the Platform Escrow Account.
  if (order.nuvionCollectionAccountId && transfer.account_id === order.nuvionCollectionAccountId) {
    try {
      const escrowAcc = await getPlatformEscrowAccount();
      if (order.nuvionCollectionAccountId !== escrowAcc.id) {
        const colAcc = await getNuvionAccount(order.nuvionCollectionAccountId);
        const sweepMinor = Math.min(colAcc.balance?.available ?? 0, transfer.amount);
        if (sweepMinor > 0) {
          await createBookTransfer({
            sourceAccountId: order.nuvionCollectionAccountId,
            recipientNuvionBan: escrowAcc.nuvionBan,
            recipientName: 'URA Platform Escrow',
            amountMinor: sweepMinor,
            currency: 'NGN',
            narration: `Escrow sweep for order ${order.orderNumber}`,
            uniqueReference: `sweep-${String(order._id)}-${transfer.id}`,
            meta: { orderId: String(order._id), type: 'escrow-sweep' },
          });
        }
      }
    } catch (e: any) {
      // If sweep already happened (409 duplicate unique_reference), ignore.
      if (!(e instanceof NuvionError && e.code === 'CONFLICT')) {
        console.warn(`[payment-sync] sweep failed for order ${order._id}:`, e?.message);
      }
    }
  }

  let current = (await Order.findById(order._id)) ?? order;

  if (
    current.paymentStatus === 'paid' &&
    current.paymentType !== 'normal' &&
    (!current.autoReleaseAt || !current.claimableAt)
  ) {
    await scheduleRelease(order._id);
    current = (await Order.findById(order._id)) ?? current;
  }

  if (
    current.paymentType === 'normal' &&
    current.paymentStatus === 'paid' &&
    !current.payoutReleasedAt
  ) {
    await enqueueRelease(order._id);
  }

  return current;
}

/**
 * Release the order's goods subtotal from URA's Platform Escrow Account to the
 * seller's Nuvion account via instant book-transfer.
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
      // 409 means the transfer with `release-${orderId}` already succeeded earlier.
      if (!(e instanceof NuvionError && e.code === 'CONFLICT')) throw e;
    }
  }

  const set: Record<string, unknown> = {
    payoutReleasedAt: new Date(),
    releasedBy,
    ...(transferId ? { nuvionReleaseTransferId: transferId } : {}),
  };
  if (order.paymentType !== 'normal') set.status = OrderStatus.DELIVERED;

  const done = await Order.findOneAndUpdate(
    { _id: order._id, payoutReleasedAt: { $exists: false } },
    { $set: set },
    { new: true }
  );

  if (done) {
    invalidateWalletCache(seller.accountId);
    notifyOrderEvent(done, done.paymentType === 'normal' ? 'PAYOUT_RELEASED' : 'DELIVERED').catch(() => {});
    return done;
  }
  return (await Order.findById(order._id)) ?? order;
}

/**
 * Refund the order's totalAmount from URA's Platform Escrow Account back to
 * the buyer's Nuvion account via instant book-transfer.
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

export async function findOrderForAccount(accountId?: string): Promise<IOrder | null> {
  if (!accountId) return null;
  return Order.findOne({ nuvionCollectionAccountId: accountId });
}
