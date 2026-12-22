import crypto from 'crypto';
import Order from '@/models/order-model';
import { ProviderEvent } from '@/models/provider-event-model';
import { flagOrder } from '@/services/payment-sync.service';
import { markOrderPaid } from '@/services/order-events.service';
import {
  flutterwaveEnvironment,
  verifyFlutterwaveTransaction,
} from '@/services/flutterwave.service';
import { PaymentAttempt } from '@/models/payment-attempt-model';
import { Settlement } from '@/models/settlement-model';

export type FlutterwaveApplyResult = 'paid' | 'failed' | 'review' | 'ignored';

/** Verify an attempt with Flutterwave and allocate the transaction at most once. */
export async function applyFlutterwavePayment(
  orderId: string | undefined,
  txRef: string,
  transactionId: string
): Promise<FlutterwaveApplyResult> {
  const order = await Order.findOne({
    ...(orderId ? { _id: orderId } : {}),
    paymentAttempts: { $elemMatch: { provider: 'flutterwave', reference: txRef } },
  });
  if (!order) return 'ignored';
  const attempt = order.paymentAttempts?.find(
    a => a.provider === 'flutterwave' && a.reference === txRef
  );
  if (!attempt) return 'ignored';
  if (attempt.status === 'paid' && attempt.providerTransactionId === transactionId) return 'paid';

  const verified = await verifyFlutterwaveTransaction({
    transactionId,
    txRef,
    expectedAmountKobo: attempt.amountKobo,
    currency: 'NGN',
    expectedAccountId: String(
      attempt.providerAccountId || process.env.FLUTTERWAVE_ACCOUNT_ID || ''
    ),
    environment: attempt.providerEnvironment || flutterwaveEnvironment(),
  });
  if (verified.result === 'failed') {
    await Order.updateOne(
      {
        _id: order._id,
        'paymentAttempts.reference': txRef,
        'paymentAttempts.status': { $in: ['pending', 'unknown'] },
      },
      { $set: { 'paymentAttempts.$.status': 'failed' } }
    );
    return 'failed';
  }
  if (verified.result === 'review') {
    await Order.updateOne(
      { _id: order._id, 'paymentAttempts.reference': txRef },
      { $set: { 'paymentAttempts.$.status': 'review' } }
    );
    await flagOrder(order._id, `Flutterwave payment requires review: ${verified.reason}`);
    const environment = attempt.providerEnvironment || flutterwaveEnvironment();
    await ProviderEvent.updateOne(
      { provider: 'flutterwave', environment, financialTransactionId: transactionId },
      {
        $setOnInsert: {
          provider: 'flutterwave',
          environment,
          financialTransactionId: transactionId,
          providerReference: txRef,
          orderId: String(order._id),
          attemptReference: txRef,
          eventType: 'charge.completed',
          state: 'review',
          payloadDigest: crypto
            .createHash('sha256')
            .update(`${transactionId}:${txRef}`)
            .digest('hex'),
        },
      },
      { upsert: true }
    );
    return 'review';
  }

  const environment = attempt.providerEnvironment || flutterwaveEnvironment();
  // A successful charge is not proof that the seller settlement has landed.
  // Persist a separate pending settlement record for later provider-report
  // reconciliation, including the exact attempt and destination snapshot.
  let settlement = await Settlement.findOne({
    provider: 'flutterwave',
    environment,
    providerTransactionId: verified.transactionId,
  });
  if (!settlement) {
    try {
      settlement = await Settlement.create({
        orderId: order._id,
        paymentAttemptId: (
          await PaymentAttempt.findOne({ provider: 'flutterwave', environment, reference: txRef })
            .select('_id')
            .lean()
        )?._id,
        provider: 'flutterwave',
        environment,
        providerTransactionId: verified.transactionId,
        reference: txRef,
        amountMinor: verified.amountKobo,
        feeMinor: attempt.platformChargeKobo || 0,
        currency: 'NGN',
        status: 'pending',
      });
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      settlement = await Settlement.findOne({
        provider: 'flutterwave',
        environment,
        providerTransactionId: verified.transactionId,
      });
    }
  }
  if (
    !settlement ||
    String(settlement.orderId || '') !== String(order._id) ||
    settlement.reference !== txRef
  ) {
    await Order.updateOne(
      { _id: order._id, 'paymentAttempts.reference': txRef },
      { $set: { 'paymentAttempts.$.status': 'review' } }
    );
    await flagOrder(
      order._id,
      'Flutterwave settlement transaction was already linked to another order or attempt'
    );
    return 'review';
  }
  try {
    await ProviderEvent.create({
      provider: 'flutterwave',
      environment,
      financialTransactionId: verified.transactionId,
      providerReference: txRef,
      orderId: String(order._id),
      attemptReference: txRef,
      eventType: 'charge.completed',
      state: 'processing',
      payloadDigest: crypto
        .createHash('sha256')
        .update(`${verified.transactionId}:${txRef}`)
        .digest('hex'),
    });
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    const allocation = await ProviderEvent.findOne({
      provider: 'flutterwave',
      environment,
      financialTransactionId: verified.transactionId,
    });
    if (
      !allocation ||
      allocation.orderId !== String(order._id) ||
      allocation.attemptReference !== txRef
    ) {
      await Order.updateOne(
        { _id: order._id, 'paymentAttempts.reference': txRef },
        { $set: { 'paymentAttempts.$.status': 'review' } }
      );
      await flagOrder(
        order._id,
        'Flutterwave transaction was already allocated to another order or attempt'
      );
      return 'review';
    }
    if (allocation.state === 'processed') return 'paid';
  }

  if (order.paymentStatus !== 'pending') {
    await Settlement.updateOne({ _id: settlement._id }, { $set: { status: 'review' } });
    await Order.updateOne(
      { _id: order._id, 'paymentAttempts.reference': txRef },
      { $set: { 'paymentAttempts.$.status': 'review' } }
    );
    await flagOrder(order._id, 'Additional verified payment attempt requires review');
    return 'review';
  }

  try {
    const claimed = await Order.findOneAndUpdate(
      {
        _id: order._id,
        paymentStatus: 'pending',
        paymentAttempts: {
          $elemMatch: {
            provider: 'flutterwave',
            reference: txRef,
            status: { $in: ['pending', 'unknown'] },
          },
        },
      },
      {
        $set: {
          'paymentAttempts.$.status': 'paid',
          'paymentAttempts.$.providerTransactionId': verified.transactionId,
          'paymentAttempts.$.verifiedAt': new Date(),
        },
      },
      { new: true }
    );
    if (!claimed) {
      const latest = await Order.findById(order._id).select('paymentStatus paymentAttempts');
      const latestAttempt = latest?.paymentAttempts?.find(
        a => a.provider === 'flutterwave' && a.reference === txRef
      );
      if (
        latest?.paymentStatus === 'paid' &&
        latestAttempt?.providerTransactionId === verified.transactionId
      ) {
        await ProviderEvent.updateOne(
          { provider: 'flutterwave', environment, financialTransactionId: verified.transactionId },
          { $set: { state: 'processed', processedAt: new Date() } }
        );
        return 'paid';
      }
      await Order.updateOne(
        { _id: order._id, 'paymentAttempts.reference': txRef },
        { $set: { 'paymentAttempts.$.status': 'review' } }
      );
      await Settlement.updateOne({ _id: settlement._id }, { $set: { status: 'review' } });
      await flagOrder(order._id, 'Additional verified payment attempt requires review');
      return 'review';
    }
    await PaymentAttempt.updateOne(
      {
        provider: 'flutterwave',
        environment,
        reference: txRef,
        orderId: order._id,
        status: { $in: ['pending', 'unknown'] },
      },
      {
        $set: {
          status: 'confirmed',
          providerTransactionId: verified.transactionId,
          verifiedAt: new Date(),
        },
      }
    );
    const paid = await markOrderPaid(
      order._id,
      verified.transactionId,
      { provider: 'flutterwave', reference: txRef, amountKobo: verified.amountKobo },
      'flutterwave'
    );
    if (paid) {
      await ProviderEvent.updateOne(
        {
          provider: 'flutterwave',
          environment,
          financialTransactionId: verified.transactionId,
          orderId: String(order._id),
        },
        { $set: { state: 'processed', processedAt: new Date() } }
      );
      return 'paid';
    }
    const latest = await Order.findById(order._id).select('paymentStatus payment');
    if (
      latest?.paymentStatus === 'paid' &&
      latest.payment?.transactionRef === verified.transactionId
    ) {
      await ProviderEvent.updateOne(
        { provider: 'flutterwave', environment, financialTransactionId: verified.transactionId },
        { $set: { state: 'processed', processedAt: new Date() } }
      );
      return 'paid';
    }
    await ProviderEvent.updateOne(
      { provider: 'flutterwave', environment, financialTransactionId: verified.transactionId },
      { $set: { state: 'review' } }
    );
    return 'review';
  } catch (error: any) {
    if (error?.code === 11000) {
      await Order.updateOne(
        { _id: order._id, 'paymentAttempts.reference': txRef },
        { $set: { 'paymentAttempts.$.status': 'review' } }
      );
      await flagOrder(order._id, 'Flutterwave transaction ID was already used');
      return 'review';
    }
    throw error;
  }
}
