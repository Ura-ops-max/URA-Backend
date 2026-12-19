import Order from '@/models/order-model';
import { Business } from '@/models/business-model';
import { User } from '@/models/user-model';
import {
  createBankTransfer,
  createBankTransferPaymentDetail,
  createCounterparty,
  fromMinorUnits,
  getBankCodes,
  getNuvionAccount,
  listTransfers,
  toMinorUnits,
} from '@/services/nuvion.service';

export const normalizeCurrency = (c: unknown): string => {
  const v = String(c ?? '')
    .trim()
    .toUpperCase();
  if (v === 'NG' || v === 'NAIRA' || v === '₦') return 'NGN';
  return /^[A-Z]{3}$/.test(v) ? v : 'NGN';
};

// ─── Tiny TTL cache ──────────────────────────────────────────────────────────

const cache = new Map<string, { at: number; value: unknown }>();
const WALLET_TTL = 30_000;
const LIST_TTL = 30_000;
const BANKS_TTL = 24 * 60 * 60_000;

async function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function invalidateWalletCache(accountId: string): void {
  for (const key of cache.keys()) if (key.includes(`:${accountId}:`)) cache.delete(key);
}

// ─── Reads ───────────────────────────────────────────────────────────────────

export const walletBalance = async (accountId: string) => {
  const acc = await cached(`wallet:${accountId}:`, WALLET_TTL, () => getNuvionAccount(accountId));
  return {
    mainBalance: fromMinorUnits(acc.balance?.available ?? 0),
    ledgerBalance: fromMinorUnits(acc.balance?.current ?? 0),
    currency: normalizeCurrency(acc.currency),
    nuvionBan: acc.nuvion_ban,
  };
};

// ─── Activity ────────────────────────────────────────────────────────────────

export const shortName = (first?: string | null, last?: string | null): string => {
  const f = String(first ?? '').trim();
  const l = String(last ?? '').trim();
  return [f, l ? `${l[0].toUpperCase()}.` : ''].filter(Boolean).join(' ') || 'A customer';
};

export type ActivityType = 'Payment received' | 'Payment sent' | 'Withdrawal' | 'Refund';
export type ActivityStatus = 'Success' | 'Pending' | 'Failed' | 'Held' | 'Released';

export interface ActivityRow {
  id: string;
  type: ActivityType;
  direction: 'credit' | 'debit';
  details: string;
  amount: number;
  fee: number;
  currency: string;
  status: ActivityStatus;
  date: string | null;
  orderId: string | null;
}

const baseStatus = (s: unknown): ActivityStatus => {
  const v = String(s).toLowerCase();
  if (v === 'failed') return 'Failed';
  if (v === 'pending' || v === 'new') return 'Pending';
  return 'Success';
};

export async function walletActivity(userId: string, accountId: string, page = 1, limit = 20) {
  const { transfers } = await cached(`history:${accountId}:${page}:${limit}:`, LIST_TTL, () =>
    listTransfers({ accountId, limit })
  );

  const orderIds = transfers
    .map(t => t.meta?.orderId)
    .filter((id): id is string => typeof id === 'string' && /^[0-9a-f]{24}$/i.test(id));

  const myShops = (await Business.find({ owner: userId }).select('_id').lean()).map(b => b._id);
  const orders = orderIds.length
    ? await Order.find({
        _id: { $in: orderIds },
        $or: [{ user: userId }, { business: { $in: myShops } }],
      })
        .select('_id user business orderNumber paymentType payoutReleasedAt status')
        .populate('user', 'firstName lastName')
        .populate('business', 'businessName')
        .lean()
    : [];

  const orderMap = new Map<string, any>();
  for (const o of orders) orderMap.set(String(o._id), o);

  const data: ActivityRow[] = transfers.map(t => {
    const order = t.meta?.orderId ? orderMap.get(String(t.meta.orderId)) : null;
    const isCredit = t.type === 'inflow';
    let type: ActivityType = isCredit ? 'Payment received' : 'Payment sent';
    let details = t.narration || (isCredit ? 'Payment received' : 'Transfer');

    if (t.payment_type === 'bank-transfer' && !isCredit) {
      type = 'Withdrawal';
      details = t.narration || 'Bank withdrawal';
    } else if (String(t.unique_reference || '').startsWith('refund-')) {
      type = 'Refund';
      details = order ? `Refund · ${order.orderNumber}` : 'Order refund';
    } else if (order) {
      const buyerSide = String(order.user?._id ?? order.user) === userId;
      if (buyerSide) {
        details = `To ${order.business?.businessName ?? 'Shop'} · ${order.orderNumber}`;
      } else {
        details = `From ${shortName(order.user?.firstName, order.user?.lastName)} · ${order.orderNumber}`;
      }
    }

    return {
      id: t.id,
      type,
      direction: isCredit ? 'credit' : 'debit',
      details,
      amount: fromMinorUnits(t.amount),
      fee: fromMinorUnits(t.applicable_fee),
      currency: normalizeCurrency(t.currency),
      status: baseStatus(t.status),
      date: t.created ? new Date(t.created).toISOString() : null,
      orderId: order ? String(order._id) : null,
    };
  });

  return { pagination: null, data };
}

export async function heldOrders(userId: string) {
  const myShops = (await Business.find({ owner: userId }).select('_id').lean()).map(b => b._id);
  const orders = await Order.find({
    $or: [{ user: userId }, { business: { $in: myShops } }],
    paymentType: { $ne: 'normal' },
    paymentStatus: 'paid',
    payoutReleasedAt: { $exists: false },
    status: { $nin: ['refunded', 'cancelled'] },
  })
    .select('_id user business orderNumber itemsTotal items paidAt autoReleaseAt disputeStatus')
    .populate('user', 'firstName lastName')
    .populate('business', 'businessName')
    .sort({ paidAt: -1 })
    .limit(100)
    .lean();

  return (orders as any[]).map(o => {
    const isBuyer = String(o.user?._id ?? o.user) === userId;
    return {
      orderId: String(o._id),
      orderNumber: o.orderNumber,
      role: isBuyer ? 'buyer' : 'seller',
      name: isBuyer
        ? (o.business?.businessName ?? 'Shop')
        : shortName(o.user?.firstName, o.user?.lastName),
      amount: o.itemsTotal ?? o.items.reduce((s: number, i: any) => s + i.price * i.quantity, 0),
      paidAt: o.paidAt ?? null,
      autoReleaseAt: o.autoReleaseAt ?? null,
      problem: ['open', 'investigating'].includes(o.disputeStatus ?? ''),
    };
  });
}

export async function banks() {
  const rows = await cached('banks:ng:', BANKS_TTL, () => getBankCodes('NG'));
  return rows
    .filter(b => b.bank_code && b.bank_name)
    .map(b => ({ name: b.bank_name, code: String(b.bank_code) }));
}

export async function verifyAccount(
  _accountId: string,
  accountNumber: string,
  bankCode: string
) {
  if (!/^\d{10}$/.test(accountNumber.trim())) {
    const e: any = new Error('Enter a valid 10-digit Nigerian account number');
    e.status = 400;
    throw e;
  }
  const allBanks = await banks();
  const bank = allBanks.find(b => b.code === bankCode);
  if (!bank) {
    const e: any = new Error('Selected bank was not found');
    e.status = 400;
    throw e;
  }
  return {
    accountName: null,
    accountNumber: accountNumber.trim(),
    bankCode,
    bankName: bank.name,
  };
}

// ─── Withdrawals (NIP Bank Transfer via Nuvion) ───────────────────────────────

interface PendingWithdrawal {
  userId: string;
  accountId: string;
  amount: number;
  accountName: string;
  accountNumber: string;
  bankName: string;
  bankCode: string;
  narration?: string;
  createdAt: number;
}

const pendingWithdrawals = new Map<string, PendingWithdrawal>();

export async function startWithdrawal(
  userId: string,
  accountId: string,
  input: {
    amount: number;
    accountName: string;
    accountNumber: string;
    bankName: string;
    bankCode: string;
    narration?: string;
  }
) {
  const acc = await getNuvionAccount(accountId);
  const available = fromMinorUnits(acc.balance?.available ?? 0);
  if (input.amount <= 0) {
    const e: any = new Error('Withdrawal amount must be greater than zero');
    e.status = 400;
    throw e;
  }
  if (available + 0.01 < input.amount) {
    const e: any = new Error('Insufficient wallet balance');
    e.status = 400;
    throw e;
  }

  const reference = `wd-${userId}-${Date.now()}`;
  pendingWithdrawals.set(reference, {
    userId,
    accountId,
    amount: input.amount,
    accountName: input.accountName,
    accountNumber: input.accountNumber,
    bankName: input.bankName,
    bankCode: input.bankCode,
    ...(input.narration !== undefined ? { narration: input.narration } : {}),
    createdAt: Date.now(),
  });

  return {
    reference,
    amount: input.amount,
    fee: 0,
    status: 'pending',
  };
}

export async function confirmWithdrawal(accountId: string, reference: string, _otp?: string) {
  const pending = pendingWithdrawals.get(reference);
  if (!pending || pending.accountId !== accountId) {
    const e: any = new Error('Withdrawal session expired or not found. Please start again.');
    e.status = 404;
    throw e;
  }
  pendingWithdrawals.delete(reference);

  const user = await User.findById(pending.userId).select('email firstName lastName').lean();
  const cp = await createCounterparty({
    type: 'individual',
    nickname: `${pending.accountName}-${pending.accountNumber}`.slice(0, 80),
    legalName: pending.accountName,
    ...(user?.email ? { email: user.email } : {}),
    relationship: 'self',
  });

  const pd = await createBankTransferPaymentDetail({
    counterpartyId: cp.id,
    currency: 'NGN',
    country: 'NG',
    scheme: 'nip',
    accountHolderName: pending.accountName,
    accountNumber: pending.accountNumber,
    bankCode: pending.bankCode,
  });

  const tx = await createBankTransfer({
    sourceAccountId: accountId,
    counterpartyId: cp.id,
    paymentDetailId: pd.id,
    amountMinor: toMinorUnits(pending.amount),
    currency: 'NGN',
    narration: pending.narration || `URA withdrawal to ${pending.bankName}`,
    uniqueReference: reference,
  });

  invalidateWalletCache(accountId);
  return {
    reference,
    transferId: tx.id,
    status: tx.status,
    amount: fromMinorUnits(tx.amount),
    fee: fromMinorUnits(tx.applicable_fee),
  };
}
