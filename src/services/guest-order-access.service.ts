import crypto from 'crypto';
import mongoose from 'mongoose';
import Order, { IOrder } from '@/models/order-model';

const ACCESS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const accessSecret = () => (process.env.GUEST_ORDER_ACCESS_SECRET || '').trim();

export function issueGuestOrderAccess(
  orderId: string,
  expiresAt = new Date(Date.now() + ACCESS_TTL_MS)
) {
  const secret = accessSecret();
  if (secret.length < 32) throw new Error('Guest order access is not configured');
  const credential = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}.${expiresAt.getTime()}`)
    .digest('base64url');
  return {
    credential,
    hash: crypto.createHash('sha256').update(credential).digest('hex'),
    expiresAt,
  };
}

export function guestOrderCredential(
  order: Pick<IOrder, '_id' | 'guestAccessExpiresAt'>
): string | null {
  if (!order.guestAccessExpiresAt || order.guestAccessExpiresAt <= new Date()) return null;
  try {
    return issueGuestOrderAccess(String(order._id), order.guestAccessExpiresAt).credential;
  } catch {
    return null;
  }
}

export async function getGuestOrderWithAccess(
  orderId: string,
  credential: string | undefined,
  authenticatedUserId?: string
): Promise<IOrder | null> {
  if (!mongoose.isValidObjectId(orderId)) return null;
  if (authenticatedUserId && mongoose.isValidObjectId(authenticatedUserId)) {
    const owned = await Order.findOne({ _id: orderId, user: authenticatedUserId });
    if (owned) return owned;
  }
  if (!credential) return null;
  const hash = crypto.createHash('sha256').update(credential).digest('hex');
  const order = await Order.findOne({
    _id: orderId,
    guestAccessTokenHash: hash,
    guestAccessExpiresAt: { $gt: new Date() },
  }).select('+guestAccessTokenHash');
  if (!order?.guestAccessTokenHash) return null;

  const expected = Buffer.from(order.guestAccessTokenHash, 'hex');
  const received = Buffer.from(hash, 'hex');
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received))
    return null;
  return order;
}
