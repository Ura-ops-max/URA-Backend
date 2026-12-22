import { Request, Response } from 'express';
import mongoose from 'mongoose';
import crypto from 'crypto';
import Order from '@/models/order-model';
import { Business } from '@/models/business-model';
import { Product } from '@/models/product-model';
import {
  getGuestOrderWithAccess,
  guestOrderCredential,
  issueGuestOrderAccess,
} from '@/services/guest-order-access.service';
import { holdExpiry, holdItems, releaseItems } from '@/services/stock-hold.service';
import {
  quoteDelivery,
  anyCourierConfigured,
  type CourierProvider,
} from '@/services/courier.service';
import {
  createFlutterwaveCheckout,
  flutterwaveAccountId,
  flutterwaveEnvironment,
  isFlutterwaveStoreRouteEnabled,
} from '@/services/flutterwave.service';
import { applyFlutterwavePayment } from '@/services/flutterwave-payment.service';
import { notifyOrderEvent } from '@/services/order-events.service';
import { User } from '@/models/user-model';
import { calculateCommercialCommissionKobo, configuredPlatformFeeBps } from '@/utils/money';
import { PaymentAttempt } from '@/models/payment-attempt-model';

const enabled = () =>
  process.env.PUBLIC_CHECKOUT_RELEASE_ENABLED === 'true' &&
  process.env.PUBLIC_CHECKOUT_ENABLED === 'true' &&
  (process.env.GUEST_ORDER_ACCESS_SECRET || '').trim().length >= 32;
const purchaseRequestsEnabled = () =>
  process.env.PUBLIC_PURCHASE_REQUESTS_ENABLED !== 'false' &&
  (process.env.GUEST_ORDER_ACCESS_SECRET || '').trim().length >= 32;
const cents = (amount: number) => Math.round(amount * 100);

export async function publicCheckoutCapabilities(req: Request, res: Response) {
  const slug = String(req.params.slug || '').toLowerCase();
  const business = await Business.findOne({ slug })
    .select(
      '_id checkout.pickupReservationEnabled checkout.flutterwave.status checkout.flutterwave.approvedAt checkout.flutterwave.termsVersion +checkout.flutterwave.subaccountId'
    )
    .lean();
  if (!business) return res.status(404).json({ success: false, message: 'Store not found.' });
  const checkoutEnabled = enabled();
  const card = checkoutEnabled && isFlutterwaveStoreRouteEnabled(business as any);
  const pickupReservation = checkoutEnabled && Boolean(business.checkout?.pickupReservationEnabled);
  const purchaseRequest = purchaseRequestsEnabled() && !card && !pickupReservation;
  return res.status(200).json({
    success: true,
    methods: {
      bankTransfer: false,
      // Nuvion account-detail credits currently expose a provider-generated
      // unique_reference and optional narration. Neither is a documented,
      // reliable URA order reference. Keep auto-allocation disabled until a
      // provider-confirmed exact correlation field is available.
      card,
      pickupReservation,
      canCheckout: card || pickupReservation,
      purchaseRequest,
    },
  });
}

const unavailable = (res: Response) =>
  res.status(404).json({ success: false, code: 'PUBLIC_CHECKOUT_DISABLED' });

export async function createPublicOrder(req: Request, res: Response) {
  if (!enabled() && !purchaseRequestsEnabled()) return unavailable(res);
  try {
    const idempotencyKey = String(req.header('idempotency-key') || '').trim();
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
      return res
        .status(400)
        .json({ success: false, message: 'A valid idempotency key is required.' });
    }
    const slug = String(req.params.slug || '').toLowerCase();
    const { items, customer, fulfilment } = req.body ?? {};
    if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
      return res.status(400).json({ success: false, message: 'Choose at least one item.' });
    }
    const phone = typeof customer?.phone === 'string' ? customer.phone.trim() : '';
    if (!/^\+?[0-9]{10,15}$/.test(phone)) {
      return res.status(400).json({ success: false, message: 'Enter a valid phone number.' });
    }
    if (
      customer?.email &&
      (typeof customer.email !== 'string' ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email.trim()))
    ) {
      return res.status(400).json({ success: false, message: 'Enter a valid email address.' });
    }
    const existing = await Order.findOne({ guestCheckoutIdempotencyKey: idempotencyKey }).select(
      '+guestAccessTokenHash +guestCheckoutIdempotencyKey'
    );
    if (existing) {
      const credential = guestOrderCredential(existing);
      if (!credential)
        return res.status(410).json({ success: false, message: 'This checkout has expired.' });
      return res.status(200).json({
        success: true,
        order: {
          id: String(existing._id),
          orderNumber: existing.orderNumber,
          totalKobo: cents(existing.totalAmount),
          currency: 'NGN',
          itemsTotalKobo: cents(existing.itemsTotal ?? 0),
          deliveryKobo: cents(existing.deliveryFeeCharged ?? existing.deliveryFee ?? 0),
          deliveryMethod: existing.deliveryMethod,
          ...(existing.paymentMethod === 'reservation'
            ? {
                pickupReservationExpiresAt: existing.pickupReservationExpiresAt?.toISOString(),
                pickupReservationStatus: existing.pickupReservationStatus,
              }
            : {}),
        },
        accessCredential: credential,
        accessExpiresAt: existing.guestAccessExpiresAt?.toISOString(),
        checkoutType:
          existing.paymentMethod === 'request'
            ? 'purchase_request'
            : existing.paymentMethod === 'reservation'
              ? 'pickup_reservation'
              : 'online_payment',
        ...(existing.paymentMethod === 'request'
          ? { purchaseRequestStatus: existing.purchaseRequestStatus || 'waiting_for_payment_setup' }
          : {}),
        paymentStatus: existing.paymentStatus,
      });
    }
    const deliveryMethod = fulfilment?.method === 'delivery' ? 'delivery' : 'pickup';
    const address = {
      phone,
      city: String(fulfilment?.address?.city || '').trim(),
      state: String(fulfilment?.address?.state || '').trim(),
      fullAddress: String(fulfilment?.address?.fullAddress || '').trim(),
    };
    if (
      deliveryMethod === 'delivery' &&
      (!address.city || !address.state || !address.fullAddress)
    ) {
      return res.status(400).json({ success: false, message: 'Enter the delivery address.' });
    }

    const business = await Business.findOne({ slug })
      .select(
        '_id businessName slug address location locationSource checkout.pickupReservationEnabled checkout.flutterwave.status checkout.flutterwave.approvedAt checkout.flutterwave.termsVersion +checkout.flutterwave.subaccountId'
      )
      .lean();
    if (!business) return res.status(404).json({ success: false, message: 'Store not found.' });
    const cardAvailable = enabled() && isFlutterwaveStoreRouteEnabled(business as any);
    const pickupReservation = enabled() && Boolean(business.checkout?.pickupReservationEnabled);
    const purchaseRequestOnly = !cardAvailable && !pickupReservation;
    const reservationOnly = !cardAvailable && pickupReservation;
    if (purchaseRequestOnly && !purchaseRequestsEnabled()) {
      return res.status(503).json({
        success: false,
        code: 'NO_CHECKOUT_ROUTE',
        message: 'Online payment is currently unavailable at this store.',
      });
    }
    if (reservationOnly && deliveryMethod !== 'pickup') {
      return res.status(503).json({
        success: false,
        code: 'NO_CHECKOUT_ROUTE',
        message: 'This store only accepts reservations for pickup.',
      });
    }
    const quantities = new Map<string, number>();
    for (const item of items) {
      const id = String(item?.productId || '');
      const quantity = Number(item?.quantity);
      if (
        !mongoose.isValidObjectId(id) ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > 99
      ) {
        return res.status(400).json({ success: false, message: 'An item quantity is invalid.' });
      }
      const nextQuantity = (quantities.get(id) || 0) + quantity;
      if (nextQuantity > 99) {
        return res.status(400).json({ success: false, message: 'Item quantity is too large.' });
      }
      quantities.set(id, nextQuantity);
    }
    const products = await Product.find({
      _id: { $in: [...quantities.keys()] },
      business: business._id,
      isHidden: { $ne: true },
    }).select('name price stock media business');
    if (products.length !== quantities.size) {
      return res.status(409).json({ success: false, message: 'A product is no longer available.' });
    }

    const orderItems = products.map(product => ({
      product: product._id,
      name: product.name,
      price: product.price,
      quantity: quantities.get(String(product._id))!,
      image: product.media?.[0] ?? '',
    }));
    const itemsTotalKobo = orderItems.reduce(
      (sum, item) => sum + cents(item.price) * item.quantity,
      0
    );
    if (!Number.isSafeInteger(itemsTotalKobo) || itemsTotalKobo <= 0) {
      return res.status(400).json({
        success: false,
        message: 'The order total is outside the supported payment range.',
      });
    }
    if (
      orderItems.some(item => {
        const product = products.find(p => String(p._id) === String(item.product));
        return !product || product.stock < item.quantity;
      })
    ) {
      return res.status(409).json({
        success: false,
        code: 'STOCK_UNAVAILABLE',
        message: 'Stock changed. Review your cart.',
      });
    }

    let deliveryKobo = 0;
    let deliveryProvider: CourierProvider | undefined;
    if (deliveryMethod === 'delivery') {
      if (!anyCourierConfigured())
        return res
          .status(503)
          .json({ success: false, message: 'Delivery is unavailable right now.' });
      const quote = await quoteDelivery({
        shop: business as any,
        dropoff: {
          state: address.state,
          city: address.city,
          fullAddress: address.fullAddress,
          latitude: null,
          longitude: null,
        },
        orderValueNaira: itemsTotalKobo / 100,
      });
      deliveryKobo = cents(quote.totalCost);
      deliveryProvider = quote.provider;
    }

    const platformFeeKobo = cardAvailable
      ? calculateCommercialCommissionKobo(itemsTotalKobo, configuredPlatformFeeBps())
      : 0;
    // URA's fee is merchant-funded through the Flutterwave split.
    const totalKobo = itemsTotalKobo + deliveryKobo;
    if (
      !Number.isSafeInteger(deliveryKobo) ||
      deliveryKobo < 0 ||
      !Number.isSafeInteger(totalKobo) ||
      totalKobo <= 0
    ) {
      return res.status(400).json({
        success: false,
        message: 'The order total is outside the supported payment range.',
      });
    }

    const orderId = new mongoose.Types.ObjectId();
    const access = issueGuestOrderAccess(String(orderId));
    const orderNumber = `ORD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const order = new Order({
      _id: orderId,
      publicCheckout: true,
      business: business._id,
      orderNumber,
      items: orderItems,
      itemsTotal: itemsTotalKobo / 100,
      totalAmount: totalKobo / 100,
      deliveryFee: deliveryKobo / 100,
      deliveryFeeCharged: deliveryKobo / 100,
      platformFee: platformFeeKobo / 100,
      deliveryMethod,
      ...(deliveryProvider ? { deliveryProvider } : {}),
      shippingAddress: address,
      paymentMethod: purchaseRequestOnly ? 'request' : reservationOnly ? 'reservation' : 'card',
      paymentType: 'normal',
      status: 'pending',
      paymentStatus: 'pending',
      settlementStatus: reservationOnly || purchaseRequestOnly ? 'not_applicable' : 'pending',
      ...(purchaseRequestOnly
        ? {
            fulfilmentStatus: 'payment_setup_required' as const,
            purchaseRequestStatus: 'waiting_for_payment_setup' as const,
          }
        : {}),
      ...(reservationOnly ? { fulfilmentStatus: 'unpaid_reservation' as const } : {}),
      guest: {
        phone,
        ...(typeof customer.email === 'string' && customer.email.includes('@')
          ? { email: customer.email.trim().toLowerCase() }
          : {}),
      },
      ...((req as any).user?._id ? { user: (req as any).user._id, guest: undefined } : {}),
      guestAccessTokenHash: access.hash,
      guestAccessExpiresAt: access.expiresAt,
      guestCheckoutIdempotencyKey: idempotencyKey,
      ...(reservationOnly
        ? {
            pickupReservationStatus: 'reserved',
            pickupReservationExpiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
          }
        : {}),
    });

    if (!purchaseRequestOnly) {
      await holdItems(orderItems);
      order.stockReserved = true;
      order.reservedUntil =
        reservationOnly && order.pickupReservationExpiresAt
          ? order.pickupReservationExpiresAt
          : holdExpiry();
    }
    try {
      await order.save();
    } catch (error) {
      if (!purchaseRequestOnly) await releaseItems(orderItems).catch(() => undefined);
      if ((error as any)?.code === 11000) {
        const duplicate = await Order.findOne({ guestCheckoutIdempotencyKey: idempotencyKey });
        const credential = duplicate ? guestOrderCredential(duplicate) : null;
        if (duplicate && credential) {
          return res.status(200).json({
            success: true,
            order: {
              id: String(duplicate._id),
              orderNumber: duplicate.orderNumber,
              totalKobo: cents(duplicate.totalAmount),
              currency: 'NGN',
              itemsTotalKobo: cents(duplicate.itemsTotal ?? 0),
              deliveryKobo: cents(duplicate.deliveryFeeCharged ?? duplicate.deliveryFee ?? 0),
              deliveryMethod: duplicate.deliveryMethod,
            },
            accessCredential: credential,
            accessExpiresAt: duplicate.guestAccessExpiresAt?.toISOString(),
            checkoutType:
              duplicate.paymentMethod === 'request'
                ? 'purchase_request'
                : duplicate.paymentMethod === 'reservation'
                  ? 'pickup_reservation'
                  : 'online_payment',
            ...(duplicate.paymentMethod === 'request'
              ? {
                  purchaseRequestStatus:
                    duplicate.purchaseRequestStatus || 'waiting_for_payment_setup',
                }
              : {}),
            paymentStatus: duplicate.paymentStatus,
          });
        }
      }
      throw error;
    }

    if (reservationOnly) notifyOrderEvent(order, 'RESERVED').catch(() => {});
    if (purchaseRequestOnly) notifyOrderEvent(order, 'PURCHASE_REQUESTED').catch(() => {});
    return res.status(201).json({
      success: true,
      order: {
        id: String(order._id),
        orderNumber: order.orderNumber,
        totalKobo: cents(order.totalAmount),
        currency: 'NGN',
        itemsTotalKobo: cents(order.itemsTotal ?? 0),
        deliveryKobo: cents(order.deliveryFeeCharged ?? order.deliveryFee ?? 0),
        deliveryMethod: order.deliveryMethod,
        ...(reservationOnly
          ? {
              pickupReservationExpiresAt: order.pickupReservationExpiresAt?.toISOString(),
              pickupReservationStatus: order.pickupReservationStatus,
            }
          : {}),
      },
      accessCredential: access.credential,
      accessExpiresAt: access.expiresAt.toISOString(),
      checkoutType: purchaseRequestOnly
        ? 'purchase_request'
        : reservationOnly
          ? 'pickup_reservation'
          : 'online_payment',
      ...(purchaseRequestOnly ? { purchaseRequestStatus: 'waiting_for_payment_setup' } : {}),
      paymentStatus: 'pending',
    });
  } catch (error: any) {
    console.error('[public-checkout] order create failed');
    return res.status(503).json({ success: false, message: 'Could not start checkout.' });
  }
}

export async function cancelPublicReservation(req: Request, res: Response) {
  if (!enabled()) return unavailable(res);
  const credential = String(req.header('x-ura-order-access') || '');
  const order = await getGuestOrderWithAccess(
    String(req.params.id),
    credential,
    String((req as any).user?._id || '')
  );
  if (
    !order ||
    order.paymentMethod !== 'reservation' ||
    order.paymentStatus !== 'pending' ||
    order.pickupReservationStatus !== 'reserved'
  ) {
    return res.status(404).json({ success: false, message: 'Reservation not found.' });
  }
  const cancelled = await Order.findOneAndUpdate(
    {
      _id: order._id,
      paymentMethod: 'reservation',
      paymentStatus: 'pending',
      pickupReservationStatus: 'reserved',
      stockReserved: true,
    },
    {
      $set: {
        pickupReservationStatus: 'cancelled',
        fulfilmentStatus: 'cancelled',
        stockReserved: false,
      },
    },
    { new: true }
  );
  if (!cancelled)
    return res
      .status(409)
      .json({ success: false, message: 'Reservation can no longer be cancelled.' });
  await releaseItems(cancelled.items);
  return res.status(200).json({ success: true, pickupReservationStatus: 'cancelled' });
}

export async function publicOrderStatus(req: Request, res: Response) {
  if (!enabled() && !purchaseRequestsEnabled()) return unavailable(res);
  const credential = String(req.header('x-ura-order-access') || '');
  let order = await getGuestOrderWithAccess(
    String(req.params.id),
    credential,
    String((req as any).user?._id || '')
  );
  if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
  const transactionId =
    typeof req.query.transaction_id === 'string' ? req.query.transaction_id : '';
  const txRef = typeof req.query.tx_ref === 'string' ? req.query.tx_ref : '';
  if (transactionId && txRef) {
    await applyFlutterwavePayment(String(order._id), txRef, transactionId);
    order =
      (await getGuestOrderWithAccess(
        String(req.params.id),
        credential,
        String((req as any).user?._id || '')
      )) || order;
  }
  const business = await Business.findById(order.business)
    .select(
      'businessName slug checkout.pickupReservationEnabled checkout.flutterwave.status checkout.flutterwave.approvedAt checkout.flutterwave.termsVersion +checkout.flutterwave.subaccountId'
    )
    .lean();
  const latestCardAttempt = [...(order.paymentAttempts || [])]
    .reverse()
    .find(attempt => attempt.provider === 'flutterwave');
  const paymentStatus =
    order.paymentStatus === 'pending' && latestCardAttempt?.status === 'failed'
      ? 'failed'
      : order.paymentStatus;
  return res.status(200).json({
    success: true,
    order: {
      id: String(order._id),
      orderNumber: order.orderNumber,
      totalKobo: cents(order.totalAmount),
      currency: 'NGN',
      paymentStatus,
      settlementStatus: order.settlementStatus || 'not_applicable',
      fulfilmentStatus: order.fulfilmentStatus || order.status,
      shopName: business?.businessName || 'Store',
      storeSlug: business?.slug || '',
      itemsTotalKobo: cents(
        order.itemsTotal ?? order.items.reduce((sum, item) => sum + item.price * item.quantity, 0)
      ),
      deliveryKobo: cents(order.deliveryFeeCharged ?? order.deliveryFee ?? 0),
      items: order.items.map(item => ({
        name: item.name,
        quantity: item.quantity,
        priceKobo: cents(item.price),
      })),
      deliveryMethod: order.deliveryMethod,
      checkoutType:
        order.paymentMethod === 'request'
          ? 'purchase_request'
          : order.paymentMethod === 'reservation'
            ? 'pickup_reservation'
            : 'online_payment',
      ...(order.paymentMethod === 'request'
        ? {
            purchaseRequestStatus:
              isFlutterwaveStoreRouteEnabled(business as any) ||
              (enabled() && Boolean(business?.checkout?.pickupReservationEnabled))
                ? 'ready_to_pay'
                : order.purchaseRequestStatus || 'waiting_for_payment_setup',
          }
        : {}),
      pickupReservationStatus: order.pickupReservationStatus || null,
      pickupReservationExpiresAt: order.pickupReservationExpiresAt?.toISOString() || null,
    },
  });
}

/** Start one hosted card attempt. Attempts are pinned to one tx_ref and reused by idempotency key. */
export async function createPublicPaymentAttempt(req: Request, res: Response) {
  if (!enabled()) return unavailable(res);
  const credential = String(req.header('x-ura-order-access') || '');
  const order = await getGuestOrderWithAccess(
    String(req.params.id),
    credential,
    String((req as any).user?._id || '')
  );
  if (!order) return res.status(404).json({ success: false, message: 'Order not found.' });
  if (order.paymentStatus === 'paid')
    return res.status(409).json({ success: false, code: 'ALREADY_PAID' });

  const method = req.body?.method;
  if (method === 'bank_transfer') {
    return res.status(503).json({
      success: false,
      code: 'METHOD_DISABLED',
      message:
        'Nuvion order transfers are unavailable until payments can be matched to an exact provider-confirmed order reference.',
    });
  }
  if (method !== 'card')
    return res.status(400).json({ success: false, message: 'Choose a supported payment method.' });
  const business = await Business.findById(order.business)
    .select(
      '+checkout.flutterwave.subaccountId checkout.flutterwave.status checkout.flutterwave.approvedAt checkout.flutterwave.termsVersion'
    )
    .lean();
  if (!business || !isFlutterwaveStoreRouteEnabled(business as any)) {
    return res.status(503).json({
      success: false,
      code: 'METHOD_DISABLED',
      message: 'Card checkout is not enabled for this store.',
    });
  }
  if (order.paymentMethod === 'reservation') {
    return res.status(409).json({
      success: false,
      code: 'RESERVATION_ONLY',
      message: 'This order is reserved for pickup and cannot be paid online.',
    });
  }
  const signedInBuyer = order.user
    ? await User.findById(order.user).select('email firstName lastName phone').lean()
    : null;
  const checkoutEmail = order.guest?.email || signedInBuyer?.email;
  if (!checkoutEmail) {
    return res.status(400).json({
      success: false,
      code: 'EMAIL_REQUIRED',
      message: 'Enter an email address for hosted card checkout.',
    });
  }

  const idempotencyKey = String(req.header('idempotency-key') || '').trim();
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
    return res
      .status(400)
      .json({ success: false, message: 'A valid idempotency key is required.' });
  }
  const previous = order.paymentAttempts?.find(
    a => a.provider === 'flutterwave' && a.idempotencyKey === idempotencyKey
  );
  if (previous) {
    return res.status(200).json({
      success: true,
      attempt: {
        reference: previous.reference,
        status: previous.status,
        checkoutUrl: previous.checkoutUrl || null,
      },
    });
  }

  const txRef = `URA-${order.orderNumber}-${crypto.randomBytes(8).toString('hex')}`;
  const amountKobo = cents(order.totalAmount);
  const environment = flutterwaveEnvironment();
  const providerAccountId = flutterwaveAccountId(environment);
  const settlementDestinationId = String(business.checkout!.flutterwave!.subaccountId!);
  const platformChargeKobo = cents(order.deliveryFeeCharged || 0) + cents(order.platformFee || 0);
  const attempt = {
    provider: 'flutterwave' as const,
    method: 'card' as const,
    reference: txRef,
    idempotencyKey,
    status: 'pending' as const,
    amountKobo,
    currency: 'NGN' as const,
    providerEnvironment: environment,
    providerAccountId,
    settlementDestinationId,
    platformChargeKobo,
    providerApiVersion: 'v3',
    createdAt: new Date(),
  };
  const reserved = await Order.findOneAndUpdate(
    {
      _id: order._id,
      paymentStatus: 'pending',
      paymentAttempts: { $not: { $elemMatch: { idempotencyKey } } },
      $and: [
        {
          paymentAttempts: {
            $not: { $elemMatch: { status: { $in: ['pending', 'unknown', 'review'] } } },
          },
        },
      ],
    },
    { $push: { paymentAttempts: attempt } },
    { new: true }
  );
  if (!reserved) {
    const latest = await Order.findById(order._id);
    const duplicate = latest?.paymentAttempts?.find(
      a => a.provider === 'flutterwave' && a.idempotencyKey === idempotencyKey
    );
    if (duplicate) {
      return res.status(200).json({
        success: true,
        attempt: {
          reference: duplicate.reference,
          status: duplicate.status,
          checkoutUrl: duplicate.checkoutUrl || null,
        },
      });
    }
    return res.status(409).json({
      success: false,
      code: 'PAYMENT_ATTEMPT_ACTIVE',
      message: 'A payment attempt is still active. Check its status before retrying.',
    });
  }

  // Keep an independently indexed financial attempt as the immutable snapshot
  // used by provider verification and settlement reconciliation. The embedded
  // copy remains for existing order readers and older in-flight attempts.
  let financialAttempt = await PaymentAttempt.findOne({
    orderId: order._id,
    provider: 'flutterwave',
    environment,
    idempotencyKey,
  });
  if (!financialAttempt) {
    try {
      financialAttempt = await PaymentAttempt.create({
        orderId: order._id,
        businessId: order.business,
        provider: 'flutterwave',
        environment,
        method: 'card',
        reference: txRef,
        idempotencyKey,
        providerAccountId,
        providerDestinationId: settlementDestinationId,
        amountMinor: amountKobo,
        currency: 'NGN',
        status: 'pending',
        correlationId: crypto.randomUUID(),
      });
    } catch {
      financialAttempt = await PaymentAttempt.findOne({
        orderId: order._id,
        provider: 'flutterwave',
        environment,
        idempotencyKey,
      });
    }
  }
  if (!financialAttempt) {
    await Order.updateOne(
      { _id: order._id, 'paymentAttempts.reference': txRef },
      { $set: { 'paymentAttempts.$.status': 'failed' } }
    );
    return res.status(503).json({
      success: false,
      message: 'Could not safely record this payment attempt. Please retry.',
    });
  }

  // A purchase request doesn't hold stock. Reserve it only once a confirmed
  // payment route exists and immediately before the provider attempt begins.
  if (order.paymentMethod === 'request' && !order.stockReserved) {
    try {
      await holdItems(order.items);
      await Order.updateOne(
        { _id: order._id, paymentStatus: 'pending', 'paymentAttempts.reference': txRef },
        {
          $set: {
            stockReserved: true,
            reservedUntil: holdExpiry(),
            fulfilmentStatus: 'payment_setup_required',
          },
        }
      );
    } catch {
      await Order.updateOne(
        { _id: order._id, 'paymentAttempts.reference': txRef },
        { $set: { 'paymentAttempts.$.status': 'failed' } }
      );
      await PaymentAttempt.updateOne(
        { _id: financialAttempt._id, status: 'pending' },
        { $set: { status: 'failed' } }
      );
      return res.status(409).json({
        success: false,
        code: 'STOCK_UNAVAILABLE',
        message: 'The requested items are no longer available. Please contact the store.',
      });
    }
  }

  try {
    const redirect = new URL(
      '/payments/complete',
      process.env.FRONTEND_URL || 'http://localhost:5173'
    );
    redirect.searchParams.set('orderId', String(order._id));
    const buyerPhone = order.guest?.phone || signedInBuyer?.phone;
    const checkout = await createFlutterwaveCheckout({
      txRef,
      amountKobo,
      email: checkoutEmail,
      ...(buyerPhone ? { phone: buyerPhone } : {}),
      ...(signedInBuyer
        ? { name: `${signedInBuyer.firstName} ${signedInBuyer.lastName}`.trim() }
        : {}),
      redirectUrl: redirect.toString(),
      storeName: String(
        (await Business.findById(order.business).select('businessName').lean())?.businessName ||
          'URA store'
      ),
      orderId: String(order._id),
      subaccountId: settlementDestinationId,
      platformChargeKobo,
    });
    await Order.updateOne(
      { _id: order._id, 'paymentAttempts.reference': txRef },
      { $set: { 'paymentAttempts.$.checkoutUrl': checkout.link } }
    );
    await PaymentAttempt.updateOne(
      { _id: financialAttempt._id },
      { $set: { checkoutUrl: checkout.link } }
    );
    return res.status(201).json({
      success: true,
      attempt: { reference: txRef, status: 'pending', checkoutUrl: checkout.link },
    });
  } catch {
    await Order.updateOne(
      { _id: order._id, 'paymentAttempts.reference': txRef, 'paymentAttempts.status': 'pending' },
      { $set: { 'paymentAttempts.$.status': 'unknown' } }
    );
    await PaymentAttempt.updateOne(
      { _id: financialAttempt._id, status: 'pending' },
      { $set: { status: 'unknown' } }
    );
    return res.status(503).json({
      success: false,
      code: 'PAYMENT_OUTCOME_UNKNOWN',
      message:
        'We could not confirm whether checkout started. Please don’t pay again; contact support while we check this attempt.',
    });
  }
}
