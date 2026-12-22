import { Router, Request, Response, NextFunction } from 'express';
import { requireAuth } from '@/middleware/passport-auth';
import Order from '@/models/order-model';
import { ProviderEvent } from '@/models/provider-event-model';
import { readinessReport } from '@/seo/report';
import { isAdminUser } from '@/utils/admin.utils';
import {
  approveFlutterwaveMerchantRoute,
  suspendFlutterwaveMerchantRoute,
} from '@/controllers/merchant-payment.controller';
import { approveIndividualMerchantRoute } from '@/controllers/merchant-financial-context.controller';
import { fromMinorUnits, getTransfer, nuvionEnvironment } from '@/services/nuvion.service';
import { applyInflowToOrder } from '@/services/payment-sync.service';
import { Commission } from '@/models/commission-model';
import { FinancialAuditLog } from '@/models/financial-audit-log-model';
import { NuvionJob } from '@/models/nuvion-job-model';
import { Settlement } from '@/models/settlement-model';
import { Wallet } from '@/models/wallet-model';
import { WalletOnboarding } from '@/models/wallet-onboarding-model';
import { ProviderWebhookEvent } from '@/models/nuvion-webhook-event-model';
import { Withdrawal } from '@/models/withdrawal-model';
import { InternationalTransfer } from '@/models/international-transfer-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { LegalMerchant } from '@/models/legal-merchant-model';
import { MerchantPaymentDestination } from '@/models/merchant-payment-destination-model';

/**
 * Admin-only reports. URA has no admin role yet, so admins are the signed-in
 * users whose email is in ADMIN_EMAILS (comma-separated).
 */
const router = Router();

router.post(
  '/merchants/:businessId/flutterwave-route/approve',
  requireAuth,
  approveFlutterwaveMerchantRoute
);
router.post(
  '/merchants/:businessId/flutterwave-route/suspend',
  requireAuth,
  suspendFlutterwaveMerchantRoute
);
router.post(
  '/merchants/:businessId/nuvion-individual-route/approve',
  requireAuth,
  approveIndividualMerchantRoute
);

async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!(await isAdminUser((req as any).user?._id))) {
    res.status(403).json({ success: false, message: 'Admins only' });
    return;
  }
  next();
}

/** Read-only financial operations dashboard; all rows are redacted and admin-gated. */
router.get(
  '/financial/overview',
  requireAuth,
  requireAdmin,
  async (_req: Request, res: Response) => {
    const [
      wallets,
      walletByStatus,
      onboarding,
      entityByStatus,
      legalMerchantByStatus,
      destinationByStatus,
      pendingCommissions,
      failedCommissions,
      collected,
      failedSettlements,
      pendingSettlements,
      unmatched,
      failedWithdrawals,
      pendingInternational,
      queuedJobs,
    ] = await Promise.all([
      Wallet.countDocuments({}),
      Wallet.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      WalletOnboarding.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      FinancialEntity.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      LegalMerchant.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      MerchantPaymentDestination.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Commission.countDocuments({
        status: { $in: ['queued', 'sending', 'pending', 'held', 'review'] },
      }),
      Commission.countDocuments({ status: { $in: ['failed', 'review', 'refund_review'] } }),
      Commission.aggregate([
        { $match: { status: 'collected' } },
        { $group: { _id: '$currency', amountMinor: { $sum: '$amountMinor' }, count: { $sum: 1 } } },
      ]),
      Settlement.countDocuments({ status: { $in: ['failed', 'review'] } }),
      Settlement.countDocuments({ status: 'pending' }),
      ProviderEvent.countDocuments({ state: 'review' }),
      Withdrawal.countDocuments({ status: { $in: ['failed', 'review', 'unknown'] } }),
      InternationalTransfer.countDocuments({ status: { $in: ['pending', 'unknown', 'review'] } }),
      NuvionJob.countDocuments({ status: { $in: ['pending', 'running', 'flagged'] } }),
    ]);
    const [recentEvents, recentSettlementIssues, recentWithdrawals, recentAudit, recentUnmatched] =
      await Promise.all([
        ProviderWebhookEvent.find({})
          .select('provider environment event resourceId reference status receivedAt')
          .sort({ receivedAt: -1 })
          .limit(25)
          .lean(),
        Settlement.find({ status: { $in: ['failed', 'review', 'pending'] } })
          .select('provider environment reference amountMinor feeMinor currency status createdAt')
          .sort({ updatedAt: -1 })
          .limit(25)
          .lean(),
        Withdrawal.find({ status: { $in: ['failed', 'review', 'unknown'] } })
          .select('environment reference amountMinor feeMinor currency status createdAt')
          .sort({ updatedAt: -1 })
          .limit(25)
          .lean(),
        FinancialAuditLog.find({})
          .select('actorType action subjectType subjectId provider environment createdAt')
          .sort({ createdAt: -1 })
          .limit(50)
          .lean(),
        ProviderEvent.find({ state: 'review' })
          .select(
            'provider environment financialTransactionId providerReference eventType receivedAt'
          )
          .sort({ receivedAt: -1 })
          .limit(50)
          .lean(),
      ]);
    return res.json({
      success: true,
      generatedAt: new Date().toISOString(),
      summary: {
        walletCount: wallets,
        walletByStatus: Object.fromEntries(walletByStatus.map((row: any) => [row._id, row.count])),
        onboardingByStatus: Object.fromEntries(onboarding.map((row: any) => [row._id, row.count])),
        financialEntityByStatus: Object.fromEntries(
          entityByStatus.map((row: any) => [row._id, row.count])
        ),
        legalMerchantByStatus: Object.fromEntries(
          legalMerchantByStatus.map((row: any) => [row._id, row.count])
        ),
        destinationByStatus: Object.fromEntries(
          destinationByStatus.map((row: any) => [row._id, row.count])
        ),
        pendingCommissions,
        failedCommissions,
        collectedCommissions: collected,
        failedSettlements,
        pendingSettlements,
        unmatchedTransactions: unmatched,
        failedWithdrawals,
        pendingInternationalTransfers: pendingInternational,
        queuedFinancialJobs: queuedJobs,
      },
      recentEvents,
      recentSettlementIssues,
      recentWithdrawals,
      recentAudit,
      recentUnmatched,
    });
  }
);

router.get('/commissions', requireAuth, requireAdmin, async (req: Request, res: Response) => {
  const status = String(req.query.status || '').trim();
  const allowed = [
    'awaiting_payment',
    'queued',
    'sending',
    'pending',
    'collected',
    'held',
    'failed',
    'review',
    'refund_review',
  ];
  if (status && !allowed.includes(status))
    return res.status(400).json({ success: false, message: 'Unknown commission status.' });
  const rows = await Commission.find(
    status
      ? { status }
      : { status: { $in: ['held', 'failed', 'review', 'refund_review', 'pending'] } }
  )
    .select(
      'orderId merchantId reference grossAmountMinor amountMinor expectedNetMinor feeBps currency environment status providerTransactionId createdAt'
    )
    .sort({ createdAt: 1 })
    .limit(200)
    .lean();
  return res.status(200).json({
    success: true,
    commissions: rows.map(row => ({
      id: String(row._id),
      orderId: String(row.orderId),
      merchantId: String(row.merchantId),
      reference: row.reference,
      grossAmountKobo: row.grossAmountMinor,
      commissionKobo: row.amountMinor,
      expectedNetKobo: row.expectedNetMinor,
      feeBps: row.feeBps,
      currency: row.currency,
      environment: row.environment,
      status: row.status,
      providerTransactionId: row.providerTransactionId,
      createdAt: row.createdAt,
    })),
  });
});

router.post(
  '/commissions/:commissionId/requeue',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const reviewNote = String(req.body?.reviewNote || '')
      .trim()
      .slice(0, 500);
    if (reviewNote.length < 8)
      return res
        .status(400)
        .json({ success: false, message: 'An audit note of at least 8 characters is required.' });
    const commission = await Commission.findOneAndUpdate(
      {
        _id: req.params.commissionId,
        provider: 'nuvion',
        status: 'held',
        providerSubmissionStartedAt: { $exists: false },
      },
      { $set: { status: 'queued' } },
      { new: true }
    );
    if (!commission)
      return res.status(409).json({
        success: false,
        message:
          'Only held commissions with no submitted transfer can be requeued. Uncertain transfers must be reconciled first.',
      });
    await NuvionJob.updateOne(
      { type: 'commission', 'payload.commissionId': String(commission._id) },
      {
        $set: { status: 'pending', runAt: new Date(), lastError: undefined },
        $unset: { lockedUntil: 1 },
      }
    );
    await FinancialAuditLog.create({
      actorType: 'user',
      actorId: (req as any).user?._id,
      action: 'commission_requeued',
      subjectType: 'commission',
      subjectId: String(commission._id),
      provider: 'nuvion',
      environment: commission.environment,
      safeMetadata: { reviewNote },
    });
    return res.status(202).json({ success: true, status: 'queued' });
  }
);

/** List verified Nuvion credits that could not be safely linked to an order. */
router.get(
  '/payments/unallocated-nuvion',
  requireAuth,
  requireAdmin,
  async (_req: Request, res: Response) => {
    const events = await ProviderEvent.find({
      provider: 'nuvion',
      environment: nuvionEnvironment(),
      eventType: 'inflows.completed',
      state: 'review',
      orderId: { $exists: false },
    })
      .select('financialTransactionId providerReference providerEntityId receivedAt')
      .sort({ receivedAt: 1 })
      .limit(100)
      .lean();
    return res.status(200).json({
      success: true,
      events: events.map(event => ({
        transferId: event.financialTransactionId,
        providerReference: event.providerReference,
        entityId: event.providerEntityId,
        receivedAt: event.receivedAt,
      })),
    });
  }
);

/** Explicit, audited allocation after an operator verifies the provider transfer and evidence. */
router.post(
  '/payments/unallocated-nuvion/:transferId/match',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response) => {
    const transferId = String(req.params.transferId || '').trim();
    const orderId = String(req.body?.orderId || '').trim();
    const reviewNote = String(req.body?.reviewNote || '')
      .trim()
      .slice(0, 500);
    if (!orderId || reviewNote.length < 8)
      return res.status(400).json({
        success: false,
        message: 'Order ID and an audit note of at least 8 characters are required.',
      });
    const event = await ProviderEvent.findOne({
      provider: 'nuvion',
      environment: nuvionEnvironment(),
      financialTransactionId: transferId,
      eventType: 'inflows.completed',
      state: 'review',
      orderId: { $exists: false },
    });
    if (!event)
      return res.status(404).json({ success: false, message: 'Unallocated transfer not found.' });
    const order = await Order.findById(orderId).select(
      'paymentStatus totalAmount nuvionCollectionAccountId'
    );
    if (!order || order.paymentStatus !== 'pending')
      return res.status(409).json({ success: false, message: 'Order is not pending payment.' });

    const transfer = await getTransfer(transferId, event.providerEntityId);
    const amountNaira = fromMinorUnits(transfer.amount);
    if (
      transfer.status !== 'successful' ||
      transfer.type !== 'inflow' ||
      transfer.currency !== 'NGN' ||
      transfer.account_id !== order.nuvionCollectionAccountId ||
      Math.round(amountNaira * 100) !== Math.round(Number(order.totalAmount) * 100)
    ) {
      return res.status(409).json({
        success: false,
        message: 'Provider transfer does not exactly match this order. It remains unallocated.',
      });
    }
    const claimed = await ProviderEvent.findOneAndUpdate(
      { _id: event._id, state: 'review', orderId: { $exists: false } },
      {
        $set: {
          state: 'processing',
          orderId,
          reviewedBy: String((req as any).user?._id || ''),
          reviewedAt: new Date(),
          reviewNote,
        },
      },
      { new: true }
    );
    if (!claimed)
      return res.status(409).json({ success: false, message: 'Transfer was already matched.' });
    try {
      const allocated = await applyInflowToOrder(order as any, transfer);
      if (allocated.paymentStatus !== 'paid' || allocated.nuvionInflowTransferId !== transferId) {
        throw new Error('Verified transfer was not allocated to the order.');
      }
      await ProviderEvent.updateOne(
        { _id: claimed._id, state: 'processing', orderId },
        { $set: { state: 'processed', processedAt: new Date() } }
      );
      return res.status(200).json({ success: true, orderId, transferId, paymentStatus: 'paid' });
    } catch {
      await ProviderEvent.updateOne(
        { _id: claimed._id, state: 'processing', orderId },
        {
          $set: { state: 'review' },
          $unset: { orderId: 1, reviewedBy: 1, reviewedAt: 1, reviewNote: 1 },
        }
      );
      return res
        .status(503)
        .json({ success: false, message: 'Matching failed safely. Transfer remains in review.' });
    }
  }
);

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
