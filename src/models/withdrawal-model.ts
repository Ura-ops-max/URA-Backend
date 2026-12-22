import { Schema, model, Types, Document } from 'mongoose';

export interface IWithdrawal extends Document {
  walletId: Types.ObjectId;
  beneficiaryId: Types.ObjectId;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  reference: string;
  requestKey: string;
  actionType: 'withdrawal' | 'transfer';
  amountMinor: number;
  feeMinor: number;
  expectedFeeMinor: number;
  currency: string;
  status: 'created' | 'pending' | 'successful' | 'failed' | 'unknown' | 'review';
  providerTransactionId?: string;
  correlationId: string;
  requestedBy: Types.ObjectId;
  confirmedAt?: Date;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const withdrawalSchema = new Schema<IWithdrawal>(
  {
    walletId: { type: Schema.Types.ObjectId, ref: 'Wallet', required: true, index: true },
    beneficiaryId: { type: Schema.Types.ObjectId, ref: 'Beneficiary', required: true },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    reference: { type: String, required: true, trim: true },
    requestKey: { type: String, required: true, trim: true, select: false },
    actionType: {
      type: String,
      enum: ['withdrawal', 'transfer'],
      default: 'withdrawal',
      required: true,
    },
    amountMinor: { type: Number, min: 1, required: true, validate: Number.isSafeInteger },
    feeMinor: { type: Number, min: 0, default: 0, required: true, validate: Number.isSafeInteger },
    expectedFeeMinor: {
      type: Number,
      min: 0,
      default: 0,
      required: true,
      validate: Number.isSafeInteger,
    },
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    status: {
      type: String,
      enum: ['created', 'pending', 'successful', 'failed', 'unknown', 'review'],
      default: 'created',
      required: true,
    },
    providerTransactionId: { type: String, trim: true, select: false },
    correlationId: { type: String, required: true, index: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    confirmedAt: Date,
    completedAt: Date,
  },
  { timestamps: true }
);

withdrawalSchema.index({ reference: 1 }, { unique: true });
withdrawalSchema.index(
  { walletId: 1, requestKey: 1 },
  { unique: true, partialFilterExpression: { requestKey: { $type: 'string' } } }
);
withdrawalSchema.index(
  { provider: 1, environment: 1, providerTransactionId: 1 },
  { unique: true, partialFilterExpression: { providerTransactionId: { $type: 'string' } } }
);
withdrawalSchema.index({ walletId: 1, status: 1, createdAt: -1 });

export const Withdrawal = model<IWithdrawal>('Withdrawal', withdrawalSchema);
