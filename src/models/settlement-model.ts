import { Schema, model, Types, Document } from 'mongoose';

export interface ISettlement extends Document {
  orderId?: Types.ObjectId;
  paymentAttemptId?: Types.ObjectId;
  destinationId?: Types.ObjectId;
  provider: 'nuvion' | 'flutterwave';
  environment: 'sandbox' | 'production';
  providerTransactionId: string;
  reference: string;
  amountMinor: number;
  feeMinor: number;
  currency: string;
  status: 'pending' | 'settled' | 'failed' | 'review';
  settledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const settlementSchema = new Schema<ISettlement>(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', index: true },
    paymentAttemptId: { type: Schema.Types.ObjectId, ref: 'PaymentAttempt', index: true },
    destinationId: { type: Schema.Types.ObjectId, ref: 'MerchantPaymentDestination' },
    provider: { type: String, enum: ['nuvion', 'flutterwave'], required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    providerTransactionId: { type: String, required: true, trim: true },
    reference: { type: String, required: true, trim: true },
    amountMinor: { type: Number, min: 0, required: true, validate: Number.isSafeInteger },
    feeMinor: { type: Number, min: 0, default: 0, required: true, validate: Number.isSafeInteger },
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    status: {
      type: String,
      enum: ['pending', 'settled', 'failed', 'review'],
      default: 'pending',
      required: true,
    },
    settledAt: Date,
  },
  { timestamps: true }
);

settlementSchema.index({ provider: 1, environment: 1, providerTransactionId: 1 }, { unique: true });
settlementSchema.index({ provider: 1, environment: 1, reference: 1 }, { unique: true });

export const Settlement = model<ISettlement>('Settlement', settlementSchema);
