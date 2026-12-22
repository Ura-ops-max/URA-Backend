import { Schema, model, Types, Document } from 'mongoose';

export interface IInternationalTransfer extends Document {
  owner: Types.ObjectId;
  walletId: Types.ObjectId;
  beneficiaryId: Types.ObjectId;
  fxQuoteId: Types.ObjectId;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  reference: string;
  requestKey: string;
  providerQuoteId: string;
  providerTransactionId?: string;
  sourceAmountMinor: number;
  targetAmountMinor: number;
  feeMinor?: number;
  expectedFeeMinor?: number;
  sourceCurrency: string;
  targetCurrency: string;
  exchangeRate: number;
  status: 'submitting' | 'unknown' | 'pending' | 'successful' | 'failed' | 'review';
  correlationId: string;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<IInternationalTransfer>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    walletId: { type: Schema.Types.ObjectId, ref: 'Wallet', required: true, index: true },
    beneficiaryId: { type: Schema.Types.ObjectId, ref: 'Beneficiary', required: true },
    fxQuoteId: { type: Schema.Types.ObjectId, ref: 'FXQuote', required: true },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    reference: { type: String, required: true, trim: true },
    requestKey: { type: String, required: true, trim: true, select: false },
    providerQuoteId: { type: String, required: true, trim: true },
    providerTransactionId: { type: String, trim: true, select: false },
    sourceAmountMinor: { type: Number, min: 1, required: true, validate: Number.isSafeInteger },
    targetAmountMinor: { type: Number, min: 1, required: true, validate: Number.isSafeInteger },
    feeMinor: { type: Number, min: 0, validate: Number.isSafeInteger },
    expectedFeeMinor: { type: Number, min: 0, validate: Number.isSafeInteger },
    sourceCurrency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    targetCurrency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    exchangeRate: { type: Number, min: 0, required: true },
    status: {
      type: String,
      enum: ['submitting', 'unknown', 'pending', 'successful', 'failed', 'review'],
      required: true,
    },
    correlationId: { type: String, required: true },
    completedAt: Date,
  },
  { timestamps: true }
);

schema.index({ reference: 1 }, { unique: true });
schema.index(
  { walletId: 1, requestKey: 1 },
  { unique: true, partialFilterExpression: { requestKey: { $type: 'string' } } }
);
schema.index(
  { provider: 1, environment: 1, providerTransactionId: 1 },
  { unique: true, partialFilterExpression: { providerTransactionId: { $type: 'string' } } }
);
schema.index({ owner: 1, createdAt: -1 });

export const InternationalTransfer = model<IInternationalTransfer>('InternationalTransfer', schema);
