import { Router, Request, Response, NextFunction } from 'express';
import { requireAuth } from '@/middleware/passport-auth';
import Order from '@/models/order-model';
import { ProviderEvent } from '@/models/provider-event-model';
import { readinessReport } from '@/seo/report';
import { isAdminUser } from '@/utils/admin.utils';
import { approveFlutterwaveMerchantRoute } from '@/controllers/merchant-payment.controller';
import { fromMinorUnits, getTransfer } from '@/services/nuvion.service';
import { applyInflowToOrder } from '@/services/payment-sync.service';

/**
 * Admin-only reports. URA has no admin role yet, so admins are the signed-in
 * users whose email is in ADMIN_EMAILS (comma-separated).
 */
const router = Router();

router.post('/merchants/:businessId/flutterwave-route/approve', requireAuth, approveFlutterwaveMerchantRoute);

async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!(await isAdminUser((req as any).user?._id))) {
    res.status(403).json({ success: false, message: 'Admins only' });
    return;
  }
  next();
}

const nuvionEnvironment = () => {
  const baseUrl = process.env.NUVION_BASE_URL || (process.env.NODE_ENV === 'production' ? 'https://api.nuvion.co' : 'https://api.nuvion.dev');
  return new URL(baseUrl).hostname === 'api.nuvion.co' ? 'production' : 'sandbox';
};

/** List verified Nuvion credits that could not be safely linked to an order. */
router.get('/payments/unallocated-nuvion', requireAuth, requireAdmin, async (_req: Request, res: Response) => {
  const events = await ProviderEvent.find({ provider: 'nuvion', environment: nuvionEnvironment(), eventType: 'inflows.completed', state: 'review', orderId: { $exists: false } })
    .select('financialTransactionId providerReference providerEntityId receivedAt')
    .sort({ receivedAt: 1 }).limit(100).lean();
  return res.status(200).json({ success: true, events: events.map(event => ({ transferId: event.financialTransactionId, providerReference: event.providerReference, entityId: event.providerEntityId, receivedAt: event.receivedAt })) });
});

/** Explicit, audited allocation after an operator verifies the provider transfer and evidence. */
router.post('/payments/unallocated-nuvion/:transferId/match', requireAuth, requireAdmin, async (req: Request, res: Response) => {
  const transferId = String(req.params.transferId || '').trim();
  const orderId = String(req.body?.orderId || '').trim();
  const reviewNote = String(req.body?.reviewNote || '').trim().slice(0, 500);
  if (!orderId || reviewNote.length < 8) return res.status(400).json({ success: false, message: 'Order ID and an audit note of at least 8 characters are required.' });
  const event = await ProviderEvent.findOne({ provider: 'nuvion', environment: nuvionEnvironment(), financialTransactionId: transferId, eventType: 'inflows.completed', state: 'review', orderId: { $exists: false } });
  if (!event) return res.status(404).json({ success: false, message: 'Unallocated transfer not found.' });
  const order = await Order.findById(orderId).select('paymentStatus totalAmount nuvionCollectionAccountId');
  if (!order || order.paymentStatus !== 'pending') return res.status(409).json({ success: false, message: 'Order is not pending payment.' });

  const transfer = await getTransfer(transferId, event.providerEntityId);
  const amountNaira = fromMinorUnits(transfer.amount);
  if (transfer.status !== 'successful' || transfer.type !== 'inflow' || transfer.currency !== 'NGN' || transfer.account_id !== order.nuvionCollectionAccountId || Math.round(amountNaira * 100) !== Math.round(Number(order.totalAmount) * 100)) {
    return res.status(409).json({ success: false, message: 'Provider transfer does not exactly match this order. It remains unallocated.' });
  }
  const claimed = await ProviderEvent.findOneAndUpdate(
    { _id: event._id, state: 'review', orderId: { $exists: false } },
    { $set: { state: 'processing', orderId, reviewedBy: String((req as any).user?._id || ''), reviewedAt: new Date(), reviewNote } },
    { new: true }
  );
  if (!claimed) return res.status(409).json({ success: false, message: 'Transfer was already matched.' });
  try {
    const allocated = await applyInflowToOrder(order as any, transfer);
    if (allocated.paymentStatus !== 'paid' || allocated.nuvionInflowTransferId !== transferId) {
      throw new Error('Verified transfer was not allocated to the order.');
    }
    await ProviderEvent.updateOne({ _id: claimed._id, state: 'processing', orderId }, { $set: { state: 'processed', processedAt: new Date() } });
    return res.status(200).json({ success: true, orderId, transferId, paymentStatus: 'paid' });
  } catch {
    await ProviderEvent.updateOne({ _id: claimed._id, state: 'processing', orderId }, { $set: { state: 'review' }, $unset: { orderId: 1, reviewedBy: 1, reviewedAt: 1, reviewNote: 1 } });
    return res.status(503).json({ success: false, message: 'Matching failed safely. Transfer remains in review.' });
  }
});

/**
 * GET /admin/reports/delivery?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Per day (by payment date): delivery fees charged to buyers, delivery fees
 * Payluk has paid into URA's merchant wallet, and Fez and Chowdeck costs for
 * booked riders.
 */
router.get('/reports/delivery', requireAuth, requireAdmin, async (req: Request, res: Response) => {
  const to = req.query.to ? new Date(String(req.query.to)) : new Date();
  const from = req.query.from
    ? new Date(String(req.query.from))
    : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    res.status(400).json({ success: false, message: 'from/to must be dates (YYYY-MM-DD)' });
    return;
  }
  const end = new Date(to);
  end.setUTCHours(23, 59, 59, 999);

  const days = await Order.aggregate([
    {
      $match: {
        deliveryMethod: 'delivery',
        paymentStatus: 'paid',
        paidAt: { $gte: from, $lte: end },
      },
    },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$paidAt', timezone: 'Africa/Lagos' } },
        orders: { $sum: 1 },
        deliveryFeesCharged: { $sum: { $ifNull: ['$deliveryFeeCharged', '$deliveryFee'] } },
        deliveryFeesReceived: { $sum: { $ifNull: ['$deliveryFeeReceived', 0] } },
        deliveryFeesPending: {
          $sum: {
            $cond: [
              { $ifNull: ['$deliveryFeeReceivedAt', false] },
              0,
              { $ifNull: ['$deliveryFeeCharged', '$deliveryFee'] },
            ],
          },
        },
        ridersBooked: { $sum: { $cond: [{ $ifNull: ['$riderBookedAt', false] }, 1, 0] } },
        fezCostsPaid: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $ifNull: ['$riderBookedAt', false] },
                  { $ne: ['$fulfilment', 'chowdeck'] },
                ],
              },
              { $ifNull: ['$fezCost', 0] },
              0,
            ],
          },
        },
        // Chowdeck Relay deliveries, paid from URA's Relay wallet.
        chowdeckCostsPaid: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $ifNull: ['$riderBookedAt', false] },
                  { $eq: ['$fulfilment', 'chowdeck'] },
                ],
              },
              { $ifNull: ['$chowdeckCost', 0] },
              0,
            ],
          },
        },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  const totals = days.reduce(
    (t, d) => {
      for (const k of [
        'orders',
        'deliveryFeesCharged',
        'deliveryFeesReceived',
        'deliveryFeesPending',
        'ridersBooked',
        'fezCostsPaid',
        'chowdeckCostsPaid',
      ])
        t[k] = (t[k] || 0) + (d[k] || 0);
      return t;
    },
    {} as Record<string, number>
  );

  res.json({
    success: true,
    from: from.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
    days: days.map(d => ({ date: d._id, ...d, _id: undefined })),
    totals: {
      ...totals,
      net:
        (totals.deliveryFeesReceived || 0) -
        (totals.fezCostsPaid || 0) -
        (totals.chowdeckCostsPaid || 0),
    },
  });
});

/** GET /admin/reports/seo: shops ready for Google, and top reasons for the rest. Read-only. */
router.get('/reports/seo', requireAuth, requireAdmin, async (_req: Request, res: Response) => {
  res.json({ success: true, ...(await readinessReport()) });
});

export default router;
