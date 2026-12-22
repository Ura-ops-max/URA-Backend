import { Schema, model, Types, Document } from 'mongoose';

export interface ICommission extends Document {
  orderId: Types.ObjectId;
  paymentAttemptId: Types.ObjectId;
  merchantId: Types.ObjectId;
  reference: string;
  amountMinor: number;
  grossAmountMinor: number;
  expectedNetMinor: number;
  currency: string;
  feeBps: number;
  consentVersion: string;
  consentOwner: Types.ObjectId;
  consentAt: Date;
  treasuryAccountId: string;
  merchantAccountId: string;
  merchantEntityId: string;
  grossReference: string;
  refundAdjustmentMinor: number;
  providerSubmissionStartedAt?: Date;
  provider: 'nuvion' | 'flutterwave';
  environment: 'sandbox' | 'production';
  status:
    | 'awaiting_payment'
    | 'queued'
    | 'sending'
    | 'pending'
    | 'collected'
    | 'held'
    | 'failed'
    | 'review'
    | 'refund_review';
  providerTransactionId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const commissionSchema = new Schema<ICommission>(
  {
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    paymentAttemptId: { type: Schema.Types.ObjectId, ref: 'PaymentAttempt', required: true },
    merchantId: { type: Schema.Types.ObjectId, ref: 'LegalMerchant', required: true, index: true },
    reference: { type: String, required: true, trim: true },
    amountMinor: { type: Number, min: 1, required: true, validate: Number.isSafeInteger },
    grossAmountMinor: { type: Number, min: 1, required: true, validate: Number.isSafeInteger },
    expectedNetMinor: { type: Number, min: 0, required: true, validate: Number.isSafeInteger },
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    feeBps: { type: Number, min: 1, max: 10000, required: true, validate: Number.isSafeInteger },
    consentVersion: { type: String, required: true, trim: true, maxlength: 80 },
    consentOwner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    consentAt: { type: Date, required: true },
    treasuryAccountId: { type: String, required: true, trim: true, select: false },
    merchantAccountId: { type: String, required: true, trim: true, select: false },
    merchantEntityId: { type: String, required: true, trim: true, select: false },
    grossReference: { type: String, required: true, trim: true, maxlength: 120 },
    refundAdjustmentMinor: { type: Number, min: 0, default: 0, validate: Number.isSafeInteger },
    providerSubmissionStartedAt: Date,
    provider: { type: String, enum: ['nuvion', 'flutterwave'], required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    status: {
      type: String,
      enum: [
        'awaiting_payment',
        'queued',
        'sending',
        'pending',
        'collected',
        'held',
        'failed',
        'review',
        'refund_review',
      ],
      default: 'awaiting_payment',
      required: true,
    },
    providerTransactionId: { type: String, trim: true, select: false },
  },
  { timestamps: true }
);

commissionSchema.index({ reference: 1 }, { unique: true });
commissionSchema.index({ orderId: 1, paymentAttemptId: 1 }, { unique: true });
commissionSchema.index({ status: 1, createdAt: 1 });
commissionSchema.index(
  { provider: 1, environment: 1, providerTransactionId: 1 },
  { unique: true, partialFilterExpression: { providerTransactionId: { $type: 'string' } } }
);

export const Commission = model<ICommission>('Commission', commissionSchema);
