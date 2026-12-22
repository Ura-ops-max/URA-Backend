import { Schema, model, Types, Document } from 'mongoose';

export interface IPaymentAttemptRecord extends Document {
  orderId: Types.ObjectId;
  businessId: Types.ObjectId;
  provider: 'nuvion' | 'flutterwave';
  environment: 'sandbox' | 'production';
  method: 'bank_transfer' | 'card' | 'wallet';
  reference: string;
  idempotencyKey: string;
  providerEntityId?: string;
  providerAccountId?: string;
  destinationId?: Types.ObjectId;
  /** Provider-owned destination snapshot (for example Flutterwave subaccount_id). */
  providerDestinationId?: string;
  amountMinor: number;
  currency: string;
  status: 'created' | 'pending' | 'confirmed' | 'failed' | 'unknown' | 'review';
  providerTransactionId?: string;
  checkoutUrl?: string;
  correlationId: string;
  createdAt: Date;
  updatedAt: Date;
  verifiedAt?: Date;
}

const paymentAttemptSchema = new Schema<IPaymentAttemptRecord>(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    businessId: { type: Schema.Types.ObjectId, ref: 'Business', required: true, index: true },
    provider: { type: String, enum: ['nuvion', 'flutterwave'], required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    method: { type: String, enum: ['bank_transfer', 'card', 'wallet'], required: true },
    reference: { type: String, required: true, trim: true },
    idempotencyKey: { type: String, required: true, trim: true },
    providerEntityId: { type: String, select: false },
    providerAccountId: { type: String, select: false },
    destinationId: { type: Schema.Types.ObjectId, ref: 'MerchantPaymentDestination' },
    providerDestinationId: { type: String, trim: true, select: false },
    amountMinor: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    status: {
      type: String,
      enum: ['created', 'pending', 'confirmed', 'failed', 'unknown', 'review'],
      default: 'created',
      required: true,
    },
    providerTransactionId: { type: String, trim: true, select: false },
    checkoutUrl: { type: String, select: false },
    correlationId: { type: String, required: true, index: true },
    verifiedAt: Date,
  },
  { timestamps: true }
);

paymentAttemptSchema.index({ provider: 1, environment: 1, reference: 1 }, { unique: true });
paymentAttemptSchema.index(
  { provider: 1, environment: 1, providerTransactionId: 1 },
  { unique: true, partialFilterExpression: { providerTransactionId: { $type: 'string' } } }
);
paymentAttemptSchema.index({ orderId: 1, idempotencyKey: 1 }, { unique: true });
paymentAttemptSchema.index({ orderId: 1, status: 1 });

export const PaymentAttempt = model<IPaymentAttemptRecord>('PaymentAttempt', paymentAttemptSchema);
