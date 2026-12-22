import { Schema, model, Types, Document } from 'mongoose';

export interface IWalletTransaction extends Document {
  walletId: Types.ObjectId;
  provider: 'nuvion' | 'flutterwave' | 'ura';
  environment: 'sandbox' | 'production';
  providerTransactionId?: string;
  reference: string;
  kind: 'inflow' | 'outflow' | 'commission' | 'refund' | 'reversal' | 'settlement';
  direction: 'credit' | 'debit';
  amountMinor: number;
  feeMinor: number;
  currency: string;
  status: 'pending' | 'confirmed' | 'failed' | 'review' | 'reversed';
  orderId?: Types.ObjectId;
  paymentAttemptId?: Types.ObjectId;
  occurredAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const walletTransactionSchema = new Schema<IWalletTransaction>(
  {
    walletId: { type: Schema.Types.ObjectId, ref: 'Wallet', required: true, index: true },
    provider: { type: String, enum: ['nuvion', 'flutterwave', 'ura'], required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    providerTransactionId: { type: String, trim: true, select: false },
    reference: { type: String, required: true, trim: true },
    kind: {
      type: String,
      enum: ['inflow', 'outflow', 'commission', 'refund', 'reversal', 'settlement'],
      required: true,
    },
    direction: { type: String, enum: ['credit', 'debit'], required: true },
    amountMinor: { type: Number, min: 0, required: true, validate: Number.isSafeInteger },
    feeMinor: { type: Number, min: 0, default: 0, required: true, validate: Number.isSafeInteger },
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'failed', 'review', 'reversed'],
      default: 'pending',
      required: true,
    },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', index: true },
    paymentAttemptId: { type: Schema.Types.ObjectId, ref: 'PaymentAttempt' },
    occurredAt: Date,
  },
  { timestamps: true }
);

walletTransactionSchema.index(
  { provider: 1, environment: 1, providerTransactionId: 1 },
  { unique: true, partialFilterExpression: { providerTransactionId: { $type: 'string' } } }
);
walletTransactionSchema.index(
  { provider: 1, environment: 1, reference: 1, kind: 1 },
  { unique: true }
);
walletTransactionSchema.index({ walletId: 1, createdAt: -1 });

export const WalletTransaction = model<IWalletTransaction>(
  'WalletTransaction',
  walletTransactionSchema
);
