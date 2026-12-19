import mongoose from 'mongoose';
import Order, { IOrder, OrderStatus } from '@/models/order-model';
import { User } from '@/models/user-model';
import { Business } from '@/models/business-model';
import { Product } from '@/models/product-model';
import {
  NuvionError,
  createBookTransfer,
  createNuvionAccount,
  fromMinorUnits,
  getNuvionAccount,
  getOrCreateAccountDetails,
  getPlatformEscrowAccount,
  listAccountDetails,
  listNuvionAccounts,
  listTransfers,
  toMinorUnits,
} from '@/services/nuvion.service';
import {
  applyInflowToOrder,
  enqueueRelease,
  ensureUserNuvionAccount,
  refundOrderToBuyer,
  releaseOrderToSeller,
  sellerNuvionAccount,
} from '@/services/payment-sync.service';
import { orderActions } from '@/services/order-view.service';
import { markOrderPaid, notifyOrderEvent } from '@/services/order-events.service';
import { scheduleRelease } from '@/services/release-schedule.service';
import { holdExpiry, holdItems, releaseUnpaidHolds } from '@/services/stock-hold.service';
import { invalidateWalletCache } from '@/services/wallet.service';

const fail = (status: number, message: string, code?: string) => {
  const e: any = new Error(message);
  e.status = status;
  if (code) e.code = code;
  return e;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

async function loadOrder(orderId: string): Promise<IOrder> {
  if (!mongoose.isValidObjectId(orderId)) throw fail(404, 'Order not found');
  const order = await Order.findById(orderId);
  if (!order) throw fail(404, 'Order not found');
  return order;
}

const isBuyer = (order: IOrder, userId: string) => String(order.user) === userId;

async function isSeller(order: IOrder, userId: string): Promise<boolean> {
  return Boolean(await Business.exists({ _id: order.business, owner: userId }));
}

const itemsTotalOf = (order: IOrder) =>
  order.itemsTotal ?? order.items.reduce((s, i) => s + i.price * i.quantity, 0);
const deliveryFeeOf = (order: IOrder) => order.deliveryFeeCharged ?? order.deliveryFee ?? 0;

export interface PaymentBreakdown {
  items: number;
  delivery: number;
  serviceFee: number;
  total: number;
}

const breakdownFor = (order: IOrder): PaymentBreakdown => ({
  items: itemsTotalOf(order),
  delivery: deliveryFeeOf(order),
  serviceFee: round2(order.platformFee ?? 0),
  total: order.totalAmount,
});

export interface BankTransferDetails {
  accountNumber: string | null;
  bankName: string | null;
  accountName: string | null;
  status: 'active' | 'pending';
}

export interface StartPaymentResult {
  reference: string;
  amountToPay: number;
  breakdown: PaymentBreakdown;
  customerId: string;
  paymentType: 'normal' | 'protected';
  bankTransfer: BankTransferDetails;
}

async function getOrCreateOrderCollectionAccount(
  order: IOrder
): Promise<{ accountId: string; nuvionBan: string }> {
  if (order.nuvionCollectionAccountId && order.nuvionCollectionBan) {
    return {
      accountId: order.nuvionCollectionAccountId,
      nuvionBan: order.nuvionCollectionBan,
    };
  }

  const displayName = `ura-order-${String(order._id)}`;
  let acc;
  try {
    acc = await createNuvionAccount({ displayName, currency: 'NGN', type: 'checking' });
  } catch (e) {
    if (e instanceof NuvionError && e.code === 'CONFLICT') {
      const list = await listNuvionAccounts({ displayName, currency: 'NGN' });
      acc = list.find(a => a.display_name === displayName);
    }
    if (!acc) throw e;
  }

  await Order.updateOne(
    { _id: order._id },
    { $set: { nuvionCollectionAccountId: acc.id, nuvionCollectionBan: acc.nuvion_ban } }
  );
  return { accountId: acc.id, nuvionBan: acc.nuvion_ban };
}

// ─── POST /orders/:id/pay ────────────────────────────────────────────────────

export async function startPayment(orderId: string, userId: string): Promise<StartPaymentResult> {
  const order = await loadOrder(orderId);
  if (!isBuyer(order, userId)) throw fail(403, 'This is not your order');
  if (order.paymentStatus === 'paid') throw fail(409, 'This order is already paid', 'ALREADY_PAID');
  if ([OrderStatus.CANCELLED, OrderStatus.REFUNDED].includes(order.status)) {
    throw fail(409, 'This order can no longer be paid');
  }

  const buyer = await ensureUserNuvionAccount(userId);
  if (!buyer) throw fail(422, 'Payment profile required', 'NUVION_PROFILE_REQUIRED');

  const seller = await sellerNuvionAccount(order);
  if (!seller) throw fail(422, 'This shop cannot take payments yet.', 'PRODUCT_NOT_AVAILABLE');

  if (!order.stockReserved) {
    await holdItems(order.items);
    await Order.updateOne(
      { _id: order._id, paymentStatus: 'pending' },
      { $set: { stockReserved: true, reservedUntil: holdExpiry() } }
    );
  }

  const { accountId } = await getOrCreateOrderCollectionAccount(order);

  let accountNumber = order.nuvionAccountNumber || null;
  let bankName = order.nuvionBankName || null;
  let accountName = order.nuvionAccountName || null;

  if (!accountNumber) {
    let details = await getOrCreateAccountDetails(accountId);
    if (details.status !== 'active' || !details.account_number) {
      // Brief poll in case Nuvion activates NGN virtual account within ~1s
      for (let i = 0; i < 2; i++) {
        await new Promise(r => setTimeout(r, 700));
        const list = await listAccountDetails({ accountId });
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
      accountName = details.beneficiary_name || details.name || 'URA Marketplace';
      await Order.updateOne(
        { _id: order._id },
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

  const paymentType = order.paymentType === 'normal' ? 'normal' : 'protected';
  return {
    reference: String(order._id),
    amountToPay: order.totalAmount,
    breakdown: breakdownFor(order),
    customerId: buyer.accountId,
    paymentType,
    bankTransfer: {
      accountNumber,
      bankName,
      accountName,
      status: accountNumber ? 'active' : 'pending',
    },
  };
}

// ─── GET /orders/:id/payment-status ──────────────────────────────────────────

const lastVerified = new Map<string, number>();
const VERIFY_EVERY_MS = 12_000;

export async function getPaymentStatus(orderId: string, userId: string) {
  let order = await loadOrder(orderId);
  if (!isBuyer(order, userId) && !(await isSeller(order, userId))) {
    throw fail(403, 'This is not your order');
  }

  const key = String(order._id);
  const due = Date.now() - (lastVerified.get(key) ?? 0) >= VERIFY_EVERY_MS;

  if (order.paymentStatus === 'pending' && order.nuvionCollectionAccountId && due) {
    lastVerified.set(key, Date.now());
    try {
      // Also refresh virtual account number if it was pending
      if (!order.nuvionAccountNumber) {
        const list = await listAccountDetails({ accountId: order.nuvionCollectionAccountId });
        const active = list.find(d => d.status === 'active' && d.account_number);
        if (active?.account_number) {
          await Order.updateOne(
            { _id: order._id },
            {
              $set: {
                nuvionAccountNumber: active.account_number,
                nuvionBankName: active.issuer?.name || active.issuer?.short_name || 'Nuvion Bank',
                nuvionAccountName: active.beneficiary_name || active.name || 'URA Marketplace',
              },
            }
          );
          order = (await Order.findById(order._id)) ?? order;
        }
      }

      const { transfers } = await listTransfers({
        ...(order.nuvionCollectionAccountId ? { accountId: order.nuvionCollectionAccountId } : {}),
        type: 'inflow',
        limit: 5,
      });
      const paidTx = transfers.find(
        t => t.status === 'successful' && fromMinorUnits(t.amount) + 0.01 >= order.totalAmount
      );
      if (paidTx) {
        order = await applyInflowToOrder(order, paidTx);
      }
    } catch (e) {
      console.warn(`[payment-status] Nuvion check failed for ${key}:`, (e as Error).message);
    }
  }

  return {
    paymentStatus: order.paymentStatus,
    status: order.status,
    paymentType: order.paymentType ?? 'protected',
    payoutReleased: Boolean(order.payoutReleasedAt),
    disputeStatus: order.disputeStatus ?? null,
    bankTransfer: order.nuvionAccountNumber
      ? {
          accountNumber: order.nuvionAccountNumber,
          bankName: order.nuvionBankName ?? null,
          accountName: order.nuvionAccountName ?? null,
          status: 'active' as const,
        }
      : null,
  };
}

// ─── POST /orders/:id/pay-from-wallet ────────────────────────────────────────

export async function payFromWallet(orderId: string, userId: string) {
  let order = await loadOrder(orderId);
  if (!isBuyer(order, userId)) throw fail(403, 'This is not your order');
  if (order.paymentStatus === 'paid') throw fail(409, 'This order is already paid', 'ALREADY_PAID');
  if ([OrderStatus.CANCELLED, OrderStatus.REFUNDED].includes(order.status)) {
    throw fail(409, 'This order can no longer be paid');
  }

  const buyer = await ensureUserNuvionAccount(userId);
  if (!buyer) throw fail(422, 'Payment profile required', 'NUVION_PROFILE_REQUIRED');

  const seller = await sellerNuvionAccount(order);
  if (!seller) throw fail(422, 'This shop cannot take payments yet.', 'PRODUCT_NOT_AVAILABLE');

  const account = await getNuvionAccount(buyer.accountId);
  const availableNaira = fromMinorUnits(account.balance?.available ?? 0);
  if (availableNaira + 0.01 < order.totalAmount) {
    throw fail(400, 'Your wallet balance is not enough for this order.', 'INSUFFICIENT_BALANCE');
  }

  const escrowAcc = await getPlatformEscrowAccount();
  const tx = await createBookTransfer({
    sourceAccountId: buyer.accountId,
    recipientNuvionBan: escrowAcc.nuvionBan,
    recipientName: 'URA Platform Escrow',
    amountMinor: toMinorUnits(order.totalAmount),
    currency: 'NGN',
    narration: `Wallet payment for URA order ${order.orderNumber}`,
    uniqueReference: `wallet-${String(order._id)}-${Date.now()}`,
    meta: { orderId: String(order._id), orderNumber: order.orderNumber },
  });

  invalidateWalletCache(buyer.accountId);

  await markOrderPaid(order._id, tx.id, {
    provider: 'nuvion',
    method: 'wallet',
    transferId: tx.id,
    amount: order.totalAmount,
  });

  order = (await Order.findById(order._id)) ?? order;
  if (order.paymentType === 'normal') {
    await enqueueRelease(order._id);
  } else {
    await scheduleRelease(order._id);
  }

  return getPaymentStatus(orderId, userId);
}

// ─── POST /orders/:id/confirm-received (Buyer-Protected) ─────────────────────

export async function confirmReceived(orderId: string, userId: string) {
  const order = await loadOrder(orderId);
  if (!isBuyer(order, userId)) throw fail(403, 'Only the buyer can confirm this order');
  if (order.paymentType === 'normal') {
    throw fail(400, 'Normal Payment is paid to the seller automatically.', 'NORMAL_PAYMENT');
  }
  if (order.paymentStatus !== 'paid') throw fail(400, 'This order has not been paid yet');
  if (order.payoutReleasedAt)
    throw fail(409, 'This order is already completed', 'ALREADY_RELEASED');
  if (order.rejectedAt) {
    throw fail(400, 'The shop rejected this order. Tap "Get my money back" instead.', 'REJECTED');
  }
  if (['open', 'investigating'].includes(order.disputeStatus ?? '')) {
    throw fail(400, 'A problem was reported on this order. It is on hold until it is resolved.');
  }

  await Order.updateOne(
    { _id: order._id },
    { $set: { releaseRequestedAt: new Date(), releaseRequestedBy: 'buyer' } }
  );
  const updated = await releaseOrderToSeller(order, 'buyer');
  return { status: updated.status, payoutReleased: Boolean(updated.payoutReleasedAt) };
}

// ─── Disputes (Buyer-Protected) ──────────────────────────────────────────────

export async function submitOrderDispute(
  orderId: string,
  userId: string,
  message: string,
  file?: { buffer: Buffer; originalname: string; mimetype: string }
) {
  const order = await loadOrder(orderId);
  const buyer = isBuyer(order, userId);
  const seller = !buyer && (await isSeller(order, userId));
  if (!buyer && !seller) throw fail(403, 'This is not your order');
  if (order.paymentType === 'normal') {
    throw fail(400, 'Normal Payment orders have no buyer protection.', 'NORMAL_PAYMENT');
  }
  const allowed = orderActions(order, buyer ? 'buyer' : 'seller');
  if (buyer && !allowed.reportProblem)
    throw fail(400, 'A problem can no longer be reported on this order.');
  if (seller && !allowed.respondToProblem)
    throw fail(400, 'There is no open problem to respond to.');
  if (!message?.trim()) throw fail(400, 'Please describe the problem.');

  const field = buyer ? 'buyerReportedAt' : 'sellerRespondedAt';
  const claimed = await Order.updateOne(
    { _id: order._id, [field]: { $exists: false } },
    { $set: { [field]: new Date() } }
  );
  if (!claimed.modifiedCount) throw fail(409, 'This was already sent.', 'ALREADY_SENT');

  const sender = await User.findById(userId).select('firstName lastName').lean();
  const senderName = sender
    ? [sender.firstName, sender.lastName].filter(Boolean).join(' ').trim() || null
    : null;
  const proofUrl = file
    ? `data:${file.mimetype};base64,${file.buffer.toString('base64')}`
    : null;

  const updated = await Order.findOneAndUpdate(
    { _id: order._id },
    {
      $set: {
        disputeStatus: buyer ? 'open' : 'investigating',
        ...(buyer && !order.disputedAt ? { disputedAt: new Date() } : {}),
      },
      $push: {
        disputeEntries: {
          from: buyer ? 'buyer' : 'seller',
          name: senderName,
          message: message.trim(),
          proofUrl,
          at: new Date(),
        },
      },
    },
    { new: true }
  );

  if (updated && buyer) {
    notifyOrderEvent(updated, 'DISPUTED').catch(() => {});
  }

  return { disputeStatus: updated?.disputeStatus ?? null };
}

export async function getOrderDispute(orderId: string, userId: string) {
  const order = await loadOrder(orderId);
  if (!isBuyer(order, userId) && !(await isSeller(order, userId))) {
    throw fail(403, 'This is not your order');
  }
  if (!order.disputeStatus) return { dispute: null };
  const entries = Array.isArray(order.disputeEntries) ? order.disputeEntries : [];
  return {
    dispute: {
      status: order.disputeStatus,
      openedAt: order.disputedAt ?? null,
      entries: entries.map(m => ({
        from: m.from,
        name: m.name ?? null,
        message: m.message ?? null,
        proofUrl: m.proofUrl ?? null,
        at: m.at ? new Date(m.at).toISOString() : null,
      })),
    },
  };
}

// ─── POST /orders/:id/claim (seller, Buyer-Protected) ────────────────────────

export async function claimOrderFunds(orderId: string, userId: string) {
  const order = await loadOrder(orderId);
  if (!(await isSeller(order, userId))) throw fail(403, 'Only the seller can claim this order');
  if (order.paymentType === 'normal') {
    throw fail(400, 'Normal Payment is paid to you automatically.', 'NORMAL_PAYMENT');
  }
  if (order.paymentStatus !== 'paid' || order.payoutReleasedAt) throw fail(400, 'Nothing to claim');
  if (['open', 'investigating'].includes(order.disputeStatus ?? '')) {
    throw fail(409, 'This order has an open dispute.');
  }
  if (order.claimableAt && Date.now() < new Date(order.claimableAt).getTime()) {
    throw fail(400, 'You can claim this one day after the delivery window ends.', 'TOO_EARLY');
  }

  const updated = await releaseOrderToSeller(order, 'auto');
  return { payoutReleased: Boolean(updated.payoutReleasedAt) };
}

// ─── Cancel (buyer, unpaid) ──────────────────────────────────────────────────

export async function cancelOrder(orderId: string, userId: string) {
  const order = await loadOrder(orderId);
  if (!isBuyer(order, userId)) throw fail(403, 'This is not your order');
  if (!orderActions(order, 'buyer').cancel)
    throw fail(400, 'This order can no longer be cancelled.');
  await releaseUnpaidHolds({ _id: order._id });
  const done = await Order.findOneAndUpdate(
    { _id: order._id, paymentStatus: 'pending', status: { $nin: ['cancelled', 'refunded'] } },
    { $set: { status: OrderStatus.CANCELLED, cancelledAt: new Date() } },
    { new: true }
  );
  if (!done) throw fail(409, 'This order can no longer be cancelled.');
  return { status: done.status };
}

// ─── Reject (seller, paid Buyer-Protected, not shipped) ──────────────────────

export async function rejectOrder(orderId: string, userId: string, reason?: string) {
  const order = await loadOrder(orderId);
  if (!(await isSeller(order, userId))) throw fail(403, 'Only the shop can reject this order');
  if (order.paymentType === 'normal') {
    throw fail(
      400,
      'Normal Payment is already paid to you. Contact URA support to refund the buyer.',
      'NORMAL_PAYMENT'
    );
  }
  if (!orderActions(order, 'seller').reject)
    throw fail(400, 'This order can no longer be rejected.');

  const done = await Order.findOneAndUpdate(
    {
      _id: order._id,
      rejectedAt: { $exists: false },
      status: OrderStatus.PROCESSING,
      payoutReleasedAt: { $exists: false },
      disputeStatus: { $exists: false },
    },
    {
      $set: {
        rejectedAt: new Date(),
        stockRestoredAt: new Date(),
        ...(reason?.trim() ? { rejectReason: reason.trim().slice(0, 300) } : {}),
      },
    },
    { new: true }
  );
  if (!done) throw fail(409, 'This order can no longer be rejected.');

  for (const item of done.items) {
    await Product.updateOne({ _id: item.product }, { $inc: { stock: item.quantity } });
  }
  notifyOrderEvent(done, 'REJECTED').catch(() => {});
  return { rejected: true };
}

// ─── Get my money back (buyer, after the shop rejected) ─────────────────────

export async function requestRefund(orderId: string, userId: string) {
  const order = await loadOrder(orderId);
  if (!isBuyer(order, userId)) throw fail(403, 'This is not your order');
  if (!orderActions(order, 'buyer').getRefund)
    throw fail(400, 'This order cannot be refunded here.');

  const updated = await refundOrderToBuyer(order, 'refunded');
  return {
    refunded: updated.status === OrderStatus.REFUNDED,
    pending: updated.status !== OrderStatus.REFUNDED,
  };
}
