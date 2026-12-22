import { Request, Response } from 'express';
import { Business } from '@/models/business-model';
import { BusinessMembership } from '@/models/business-membership-model';
import Order from '@/models/order-model';
import { WalletProfile } from '@/models/wallet-profile-model';
import { User } from '@/models/user-model';
import { markOrderPaid } from '@/services/order-events.service';
import { isAdminUser } from '@/utils/admin.utils';
import {
  createFlutterwaveSubaccount,
  findFlutterwaveSubaccount,
  isFlutterwaveMerchantSetupEnabled,
  listFlutterwaveBanks,
  resolveFlutterwaveBankAccount,
} from '@/services/flutterwave.service';

const actorId = (req: Request) => String((req as any).user?._id || '');

export async function getMerchantPaymentSetup(req: Request, res: Response) {
  const userId = actorId(req);
  const [wallet, businesses] = await Promise.all([
    WalletProfile.findOne({ owner: userId }).select('currency status').lean(),
    Business.find({ owner: userId })
      .select(
        'businessName slug contact checkout.pickupReservationEnabled checkout.flutterwave.status checkout.flutterwave.bankName checkout.flutterwave.accountNumberLast4 checkout.nuvion.status'
      )
      .lean(),
  ]);
  return res.status(200).json({
    success: true,
    wallet: wallet
      ? { currency: wallet.currency, status: wallet.status }
      : { currency: 'NGN', status: 'setup_required' },
    stores: businesses.map(store => ({
      id: String(store._id),
      name: store.businessName,
      slug: store.slug,
      pickupReservationEnabled: Boolean(store.checkout?.pickupReservationEnabled),
      flutterwave: {
        status: store.checkout?.flutterwave?.status || 'setup_required',
        bankName: store.checkout?.flutterwave?.bankName || null,
        accountNumberLast4: store.checkout?.flutterwave?.accountNumberLast4 || null,
        nextAction:
          store.checkout?.flutterwave?.status === 'under_review'
            ? 'URA is reviewing this bank destination before enabling split payments.'
            : 'Connect a bank account to receive sales directly.',
      },
      nuvion: {
        status: store.checkout?.nuvion?.status || 'setup_required',
        nextAction: 'Complete legal merchant verification and confirm commercial NGN inflows.',
      },
    })),
  });
}

const normalized = (value: unknown) =>
  String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

export async function getFlutterwaveBanks(_req: Request, res: Response) {
  try {
    const banks = await listFlutterwaveBanks();
    return res.status(200).json({ success: true, banks });
  } catch {
    return res.status(503).json({
      success: false,
      code: 'FLUTTERWAVE_SETUP_UNAVAILABLE',
      message: 'Bank setup is temporarily unavailable.',
    });
  }
}

export async function resolveMerchantBank(req: Request, res: Response) {
  const userId = actorId(req);
  const businessId = String(req.params.businessId || '');
  const business = await Business.findOne({ _id: businessId, owner: userId }).select('_id').lean();
  if (!business) return res.status(404).json({ success: false, message: 'Store not found.' });
  const bankCode = String(req.body?.bankCode || '').trim();
  const accountNumber = String(req.body?.accountNumber || '').trim();
  if (!/^\d{10}$/.test(accountNumber) || !/^[A-Za-z0-9_-]{2,10}$/.test(bankCode)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid Nigerian bank and 10 digit account number.',
    });
  }
  try {
    const account = await resolveFlutterwaveBankAccount(bankCode, accountNumber);
    return res.status(200).json({
      success: true,
      accountName: account.accountName,
      accountNumberLast4: accountNumber.slice(-4),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const invalid = /valid Nigerian bank|could not resolve/i.test(message);
    return res.status(invalid ? 400 : 503).json({
      success: false,
      message: invalid
        ? 'Could not verify those bank details. Check the bank and account number.'
        : 'Account lookup is temporarily unavailable. Please retry.',
    });
  }
}

/**
 * The full account number is forwarded to Flutterwave and is never stored or logged.
 * A resolved name is not proof of ownership, so a successful provider response is
 * saved as under_review and cannot receive checkout traffic until an admin approves it.
 */
export async function connectMerchantBank(req: Request, res: Response) {
  const userId = actorId(req);
  const businessId = String(req.params.businessId || '');
  const bankCode = String(req.body?.bankCode || '').trim();
  const accountNumber = String(req.body?.accountNumber || '').trim();
  const accountNameConfirmation = String(req.body?.accountNameConfirmation || '').trim();
  const confirmDestinationChange = req.body?.confirmDestinationChange === true;
  if (req.body?.confirmAuthorized !== true) {
    return res.status(400).json({
      success: false,
      message: 'Confirm that you are authorised to connect this bank account.',
    });
  }
  if (!/^\d{10}$/.test(accountNumber) || !/^[A-Za-z0-9_-]{2,10}$/.test(bankCode)) {
    return res.status(400).json({
      success: false,
      message: 'Enter a valid Nigerian bank and 10 digit account number.',
    });
  }
  const business = await Business.findOne({ _id: businessId, owner: userId }).select(
    'businessName contact checkout.flutterwave.status checkout.flutterwave.subaccountId checkout.flutterwave.bankCode checkout.flutterwave.accountNumberLast4'
  );
  if (!business) return res.status(404).json({ success: false, message: 'Store not found.' });
  if (!isFlutterwaveMerchantSetupEnabled()) {
    return res.status(503).json({
      success: false,
      code: 'FLUTTERWAVE_SETUP_UNAVAILABLE',
      message: 'Bank setup is not enabled for this environment.',
    });
  }
  const current = business.checkout?.flutterwave;
  if (current?.status === 'under_review' || current?.status === 'setup_in_progress') {
    return res.status(409).json({
      success: false,
      message: 'A bank setup request is already being reviewed. Contact support to change it.',
    });
  }
  if (current?.status === 'active' && !confirmDestinationChange)
    return res.status(409).json({
      success: false,
      code: 'DESTINATION_CHANGE_CONFIRMATION_REQUIRED',
      message: 'Confirm that you want to change this store’s bank destination.',
    });
  const claimed = await Business.findOneAndUpdate(
    {
      _id: businessId,
      owner: userId,
      'checkout.flutterwave.status': current?.status || {
        $in: [null, 'setup_required', 'action_needed', 'suspended'],
      },
    },
    { $set: { 'checkout.flutterwave.status': 'setup_in_progress' } },
    { new: true }
  );
  if (!claimed)
    return res
      .status(409)
      .json({ success: false, message: 'Bank setup is already being processed.' });

  try {
    const resolved = await resolveFlutterwaveBankAccount(bankCode, accountNumber);
    if (normalized(resolved.accountName) !== normalized(accountNameConfirmation)) {
      await Business.updateOne(
        { _id: businessId, owner: userId, 'checkout.flutterwave.status': 'setup_in_progress' },
        { $set: { 'checkout.flutterwave.status': 'action_needed' } }
      );
      return res.status(409).json({
        success: false,
        code: 'ACCOUNT_NAME_CHANGED',
        message: 'The resolved account name changed. Resolve the account again before confirming.',
      });
    }
    const owner = await User.findById(userId).select('email phone').lean();
    const email = String(business.contact?.email || owner?.email || '').trim();
    const phone = String(business.contact?.phone || owner?.phone || '').trim();
    if (!email || !phone) {
      await Business.updateOne(
        { _id: businessId, owner: userId, 'checkout.flutterwave.status': 'setup_in_progress' },
        { $set: { 'checkout.flutterwave.status': 'action_needed' } }
      );
      return res.status(400).json({
        success: false,
        code: 'STORE_CONTACT_REQUIRED',
        message: 'Add a store email and phone number before connecting a bank account.',
      });
    }
    const existing = await findFlutterwaveSubaccount(
      bankCode,
      accountNumber,
      business.businessName
    );
    const subaccount =
      existing ||
      (await createFlutterwaveSubaccount({
        accountBank: bankCode,
        accountNumber,
        businessName: business.businessName,
        businessEmail: email,
        businessMobile: phone,
      }));
    await Business.updateOne(
      { _id: businessId, owner: userId, 'checkout.flutterwave.status': 'setup_in_progress' },
      {
        $set: {
          'checkout.flutterwave.status': 'under_review',
          'checkout.flutterwave.subaccountId': subaccount.id,
          'checkout.flutterwave.bankCode': bankCode,
          'checkout.flutterwave.bankName': subaccount.bankName,
          'checkout.flutterwave.accountNumberLast4': accountNumber.slice(-4),
        },
      }
    );
    return res.status(202).json({
      success: true,
      status: 'under_review',
      bankName: subaccount.bankName,
      accountNumberLast4: accountNumber.slice(-4),
    });
  } catch {
    await Business.updateOne(
      { _id: businessId, owner: userId, 'checkout.flutterwave.status': 'setup_in_progress' },
      { $set: { 'checkout.flutterwave.status': 'action_needed' } }
    );
    return res.status(503).json({
      success: false,
      message: 'Could not connect this account. You can retry safely or contact support.',
    });
  }
}

export async function suspendFlutterwaveMerchantRoute(req: Request, res: Response) {
  const userId = actorId(req);
  if (!(await isAdminUser(userId)))
    return res.status(403).json({ success: false, message: 'Admins only.' });
  const businessId = String(req.params.businessId || '');
  const store = await Business.findOneAndUpdate(
    {
      _id: businessId,
      'checkout.flutterwave.status': { $in: ['active', 'under_review', 'action_needed'] },
    },
    {
      $set: { 'checkout.flutterwave.status': 'suspended' },
      $unset: {
        'checkout.flutterwave.approvedAt': '',
        'checkout.flutterwave.termsVersion': '',
        'checkout.flutterwave.approvedBy': '',
      },
    },
    { new: true }
  ).select('_id checkout.flutterwave.status');
  if (!store)
    return res
      .status(409)
      .json({ success: false, message: 'No active or pending bank destination was found.' });
  return res.status(200).json({ success: true, status: 'suspended' });
}

export async function approveFlutterwaveMerchantRoute(req: Request, res: Response) {
  const userId = actorId(req);
  if (!(await isAdminUser(userId)))
    return res.status(403).json({ success: false, message: 'Admins only.' });
  const businessId = String(req.params.businessId || '');
  const termsVersion = String(process.env.FLUTTERWAVE_SPLIT_TERMS_VERSION || '').trim();
  if (process.env.FLUTTERWAVE_SETTLEMENT_APPROVED !== 'true' || !termsVersion) {
    return res.status(503).json({
      success: false,
      message: 'Flutterwave marketplace settlement and terms must be approved first.',
    });
  }
  const store = await Business.findOneAndUpdate(
    {
      _id: businessId,
      'checkout.flutterwave.status': 'under_review',
      'checkout.flutterwave.subaccountId': { $exists: true },
    },
    {
      $set: {
        'checkout.flutterwave.status': 'active',
        'checkout.flutterwave.approvedAt': new Date(),
        'checkout.flutterwave.termsVersion': termsVersion,
        'checkout.flutterwave.approvedBy': userId,
      },
    },
    { new: true }
  ).select('_id checkout.flutterwave.status');
  if (!store)
    return res
      .status(409)
      .json({ success: false, message: 'No pending bank setup was found for this store.' });
  return res.status(200).json({ success: true, status: 'active' });
}

export async function setPickupReservationAvailability(req: Request, res: Response) {
  const userId = actorId(req);
  const businessId = String(req.params.businessId || '');
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean')
    return res.status(400).json({ success: false, message: 'enabled must be true or false.' });
  const store = await Business.findOneAndUpdate(
    { _id: businessId, owner: userId },
    { $set: { 'checkout.pickupReservationEnabled': enabled } },
    { new: true }
  ).select('_id checkout.pickupReservationEnabled');
  if (!store) return res.status(404).json({ success: false, message: 'Store not found.' });
  return res.status(200).json({
    success: true,
    pickupReservationEnabled: Boolean(store.checkout?.pickupReservationEnabled),
  });
}

/** Staff can record an in-store payment only for a live unpaid pickup reservation. */
export async function recordPickupCollection(req: Request, res: Response) {
  const userId = actorId(req);
  const orderId = String(req.params.orderId || '');
  const method = req.body?.method;
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 300) : undefined;
  if (!['cash', 'pos', 'other'].includes(method))
    return res.status(400).json({ success: false, message: 'Choose cash, pos or other.' });

  const order = await Order.findById(orderId).select(
    'business paymentMethod paymentStatus payment pickupReservationStatus pickupReservationExpiresAt pickupPaymentAudit totalAmount orderNumber'
  );
  if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
  const business = await Business.findById(order.business).select('owner').lean();
  if (!business) return res.status(404).json({ success: false, message: 'Store not found.' });
  const isOwner = String(business.owner) === userId;
  const staff = !isOwner
    ? await BusinessMembership.findOne({
        business: order.business,
        user: userId,
        status: 'active',
        role: { $in: ['manager', 'order_staff'] },
      })
        .select('_id')
        .lean()
    : true;
  if (!isOwner && !staff)
    return res
      .status(403)
      .json({ success: false, message: 'You cannot record pickup payments for this store.' });
  if (order.paymentStatus === 'paid' && order.payment?.provider === 'manual') {
    return res.status(200).json({
      success: true,
      paymentStatus: 'paid',
      collectionStatus: 'collected',
      orderNumber: order.orderNumber,
      duplicate: true,
    });
  }
  if (
    order.paymentMethod !== 'reservation' ||
    order.paymentStatus !== 'pending' ||
    !['reserved', 'collected'].includes(order.pickupReservationStatus || '')
  ) {
    return res.status(409).json({
      success: false,
      code: 'RESERVATION_NOT_PAYABLE',
      message: 'This order is not an unpaid pickup reservation.',
    });
  }
  if (
    order.pickupReservationStatus === 'reserved' &&
    order.pickupReservationExpiresAt &&
    order.pickupReservationExpiresAt.getTime() <= Date.now()
  ) {
    return res.status(409).json({ success: false, code: 'RESERVATION_EXPIRED' });
  }
  const amountKobo = Math.round(Number(order.totalAmount) * 100);
  if (!Number.isSafeInteger(amountKobo) || Number(req.body?.amountKobo) !== amountKobo) {
    return res.status(400).json({
      success: false,
      code: 'AMOUNT_MISMATCH',
      message: 'Record the exact reserved order amount.',
    });
  }
  if (order.pickupReservationStatus === 'reserved') {
    const claimed = await Order.findOneAndUpdate(
      {
        _id: order._id,
        paymentMethod: 'reservation',
        paymentStatus: 'pending',
        pickupReservationStatus: 'reserved',
      },
      {
        $set: { pickupReservationStatus: 'collected' },
        $push: {
          pickupPaymentAudit: {
            actor: userId,
            method,
            amountKobo,
            recordedAt: new Date(),
            ...(note ? { note } : {}),
          },
        },
      },
      { new: true }
    );
    if (!claimed) {
      const latest = await Order.findById(order._id).select(
        'paymentStatus pickupReservationStatus pickupPaymentAudit'
      );
      const prior = latest?.pickupPaymentAudit?.some(
        entry =>
          String(entry.actor) === userId &&
          entry.method === method &&
          entry.amountKobo === amountKobo
      );
      if (
        latest?.paymentStatus !== 'pending' ||
        latest.pickupReservationStatus !== 'collected' ||
        !prior
      ) {
        return res.status(409).json({ success: false, code: 'ALREADY_RECORDED' });
      }
    }
  } else if (
    !order.pickupPaymentAudit?.some(
      entry =>
        String(entry.actor) === userId && entry.method === method && entry.amountKobo === amountKobo
    )
  ) {
    return res.status(409).json({ success: false, code: 'ALREADY_RECORDED' });
  }
  const paid = await markOrderPaid(
    order._id,
    `IN_STORE-${order.orderNumber}`,
    { method, amountKobo, actor: userId },
    'manual'
  );
  if (!paid)
    return res.status(202).json({
      success: true,
      paymentStatus: 'pending',
      collectionStatus: 'collected',
      message: 'Payment record saved and order confirmation is retrying.',
    });
  return res.status(200).json({
    success: true,
    paymentStatus: 'paid',
    collectionStatus: 'collected',
    orderNumber: order.orderNumber,
  });
}
