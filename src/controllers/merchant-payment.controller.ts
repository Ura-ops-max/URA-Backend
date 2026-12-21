import { Request, Response } from 'express';
import { Business } from '@/models/business-model';
import { BusinessMembership } from '@/models/business-membership-model';
import Order from '@/models/order-model';
import { WalletProfile } from '@/models/wallet-profile-model';
import { markOrderPaid } from '@/services/order-events.service';

const actorId = (req: Request) => String((req as any).user?._id || '');

export async function getMerchantPaymentSetup(req: Request, res: Response) {
  const userId = actorId(req);
  const [wallet, businesses] = await Promise.all([
    WalletProfile.findOne({ owner: userId }).select('currency status').lean(),
    Business.find({ owner: userId }).select('businessName slug checkout.pickupReservationEnabled checkout.flutterwave.status checkout.nuvion.status').lean(),
  ]);
  return res.status(200).json({
    success: true,
    wallet: wallet ? { currency: wallet.currency, status: wallet.status } : { currency: 'NGN', status: 'setup_required' },
    stores: businesses.map(store => ({
      id: String(store._id),
      name: store.businessName,
      slug: store.slug,
      pickupReservationEnabled: Boolean(store.checkout?.pickupReservationEnabled),
      flutterwave: { status: store.checkout?.flutterwave?.status || 'setup_required', nextAction: 'Complete the approved seller bank and marketplace review.' },
      nuvion: { status: store.checkout?.nuvion?.status || 'setup_required', nextAction: 'Complete legal merchant verification and confirm commercial NGN inflows.' },
    })),
  });
}

export async function setPickupReservationAvailability(req: Request, res: Response) {
  const userId = actorId(req);
  const businessId = String(req.params.businessId || '');
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') return res.status(400).json({ success: false, message: 'enabled must be true or false.' });
  const store = await Business.findOneAndUpdate({ _id: businessId, owner: userId }, { $set: { 'checkout.pickupReservationEnabled': enabled } }, { new: true })
    .select('_id checkout.pickupReservationEnabled');
  if (!store) return res.status(404).json({ success: false, message: 'Store not found.' });
  return res.status(200).json({ success: true, pickupReservationEnabled: Boolean(store.checkout?.pickupReservationEnabled) });
}

/** Staff can record an in-store payment only for a live unpaid pickup reservation. */
export async function recordPickupCollection(req: Request, res: Response) {
  const userId = actorId(req);
  const orderId = String(req.params.orderId || '');
  const method = req.body?.method;
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) : undefined;
  if (!['cash', 'pos', 'other'].includes(method)) return res.status(400).json({ success: false, message: 'Choose cash, pos or other.' });

  const order = await Order.findById(orderId).select('business paymentMethod paymentStatus payment pickupReservationStatus pickupReservationExpiresAt pickupPaymentAudit totalAmount orderNumber');
  if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
  const business = await Business.findById(order.business).select('owner').lean();
  if (!business) return res.status(404).json({ success: false, message: 'Store not found.' });
  const isOwner = String(business.owner) === userId;
  const staff = !isOwner ? await BusinessMembership.findOne({ business: order.business, user: userId, status: 'active', role: { $in: ['manager', 'order_staff'] } }).select('_id').lean() : true;
  if (!isOwner && !staff) return res.status(403).json({ success: false, message: 'You cannot record pickup payments for this store.' });
  if (order.paymentStatus === 'paid' && order.payment?.provider === 'manual') {
    return res.status(200).json({ success: true, paymentStatus: 'paid', collectionStatus: 'collected', orderNumber: order.orderNumber, duplicate: true });
  }
  if (order.paymentMethod !== 'reservation' || order.paymentStatus !== 'pending' || !['reserved', 'collected'].includes(order.pickupReservationStatus || '')) {
    return res.status(409).json({ success: false, code: 'RESERVATION_NOT_PAYABLE', message: 'This order is not an unpaid pickup reservation.' });
  }
  if (order.pickupReservationStatus === 'reserved' && order.pickupReservationExpiresAt && order.pickupReservationExpiresAt.getTime() <= Date.now()) {
    return res.status(409).json({ success: false, code: 'RESERVATION_EXPIRED' });
  }
  const amountKobo = Math.round(Number(order.totalAmount) * 100);
  if (!Number.isSafeInteger(amountKobo) || Number(req.body?.amountKobo) !== amountKobo) {
    return res.status(400).json({ success: false, code: 'AMOUNT_MISMATCH', message: 'Record the exact reserved order amount.' });
  }
  if (order.pickupReservationStatus === 'reserved') {
    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, paymentMethod: 'reservation', paymentStatus: 'pending', pickupReservationStatus: 'reserved' },
      {
        $set: { pickupReservationStatus: 'collected' },
        $push: { pickupPaymentAudit: { actor: userId, method, amountKobo, recordedAt: new Date(), ...(note ? { note } : {}) } },
      },
      { new: true }
    );
    if (!claimed) {
      const latest = await Order.findById(order._id).select('paymentStatus pickupReservationStatus pickupPaymentAudit');
      const prior = latest?.pickupPaymentAudit?.some(entry => String(entry.actor) === userId && entry.method === method && entry.amountKobo === amountKobo);
      if (latest?.paymentStatus !== 'pending' || latest.pickupReservationStatus !== 'collected' || !prior) {
        return res.status(409).json({ success: false, code: 'ALREADY_RECORDED' });
      }
    }
  } else if (!order.pickupPaymentAudit?.some(entry => String(entry.actor) === userId && entry.method === method && entry.amountKobo === amountKobo)) {
    return res.status(409).json({ success: false, code: 'ALREADY_RECORDED' });
  }
  const paid = await markOrderPaid(order._id, `IN_STORE-${order.orderNumber}`, { method, amountKobo, actor: userId }, 'manual');
  if (!paid) return res.status(202).json({ success: true, paymentStatus: 'pending', collectionStatus: 'collected', message: 'Payment record saved and order confirmation is retrying.' });
  return res.status(200).json({ success: true, paymentStatus: 'paid', collectionStatus: 'collected', orderNumber: order.orderNumber });
}
