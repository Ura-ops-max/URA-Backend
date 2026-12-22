import { Schema, model, Types, Document } from 'mongoose';

export type FinancialEntityStatus =
  | 'incomplete'
  | 'pending'
  | 'approved'
  | 'failed'
  | 'blocked'
  | 'restricted';

export interface IFinancialEntity extends Document {
  legalMerchantId: Types.ObjectId;
  owner: Types.ObjectId;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  providerEntityId: string;
  legalType: 'individual' | 'sole_trader' | 'business';
  status: FinancialEntityStatus;
  createdAt: Date;
  updatedAt: Date;
}

const financialEntitySchema = new Schema<IFinancialEntity>(
  {
    legalMerchantId: {
      type: Schema.Types.ObjectId,
      ref: 'LegalMerchant',
      required: true,
      index: true,
    },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    providerEntityId: { type: String, required: true, trim: true },
    legalType: { type: String, enum: ['individual', 'sole_trader', 'business'], required: true },
    status: {
      type: String,
      enum: ['incomplete', 'pending', 'approved', 'failed', 'blocked', 'restricted'],
      default: 'incomplete',
      required: true,
    },
  },
  { timestamps: true }
);

financialEntitySchema.index({ provider: 1, environment: 1, providerEntityId: 1 }, { unique: true });
financialEntitySchema.index({ legalMerchantId: 1, provider: 1, environment: 1 }, { unique: true });

export const FinancialEntity = model<IFinancialEntity>('FinancialEntity', financialEntitySchema);
