import { Document, model, Schema, Types } from 'mongoose';

export interface IMerchantCommissionDestination extends Document {
  financialEntityId: Types.ObjectId;
  owner: Types.ObjectId;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  treasuryAccountId: string;
  counterpartyId?: string;
  paymentDetailId?: string;
  counterpartyCreateAttemptedAt?: Date;
  paymentDetailCreateAttemptedAt?: Date;
  status: 'provisioning' | 'active' | 'review' | 'disabled';
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<IMerchantCommissionDestination>(
  {
    financialEntityId: { type: Schema.Types.ObjectId, ref: 'FinancialEntity', required: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    treasuryAccountId: { type: String, required: true, trim: true, select: false },
    counterpartyId: { type: String, trim: true, select: false },
    paymentDetailId: { type: String, trim: true, select: false },
    counterpartyCreateAttemptedAt: Date,
    paymentDetailCreateAttemptedAt: Date,
    status: {
      type: String,
      enum: ['provisioning', 'active', 'review', 'disabled'],
      default: 'provisioning',
      required: true,
    },
  },
  { timestamps: true }
);

schema.index(
  { financialEntityId: 1, provider: 1, environment: 1, treasuryAccountId: 1 },
  { unique: true }
);
schema.index(
  { provider: 1, environment: 1, counterpartyId: 1 },
  { unique: true, partialFilterExpression: { counterpartyId: { $type: 'string' } } }
);
schema.index(
  { provider: 1, environment: 1, paymentDetailId: 1 },
  { unique: true, partialFilterExpression: { paymentDetailId: { $type: 'string' } } }
);

export const MerchantCommissionDestination = model<IMerchantCommissionDestination>(
  'MerchantCommissionDestination',
  schema
);
