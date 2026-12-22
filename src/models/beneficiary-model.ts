import { Schema, model, Types, Document } from 'mongoose';

export interface IBeneficiary extends Document {
  owner: Types.ObjectId;
  financialEntityId: Types.ObjectId;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  providerCounterpartyId: string;
  providerPaymentDetailId?: string;
  recipientName: string;
  country: string;
  currency: string;
  rail: 'bank-transfer' | 'book-transfer' | 'momo-transfer' | 'stablecoin-transfer';
  bankName?: string;
  accountNumberLast4?: string;
  status: 'pending' | 'active' | 'action_needed' | 'disabled';
  createdAt: Date;
  updatedAt: Date;
}

const beneficiarySchema = new Schema<IBeneficiary>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    financialEntityId: {
      type: Schema.Types.ObjectId,
      ref: 'FinancialEntity',
      required: true,
      index: true,
    },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    providerCounterpartyId: { type: String, required: true, trim: true, select: false },
    providerPaymentDetailId: { type: String, trim: true, select: false },
    recipientName: { type: String, required: true, trim: true, maxlength: 180 },
    country: { type: String, uppercase: true, minlength: 2, maxlength: 2, required: true },
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    rail: {
      type: String,
      enum: ['bank-transfer', 'book-transfer', 'momo-transfer', 'stablecoin-transfer'],
      required: true,
    },
    bankName: { type: String, maxlength: 160 },
    accountNumberLast4: { type: String, minlength: 4, maxlength: 4 },
    status: {
      type: String,
      enum: ['pending', 'active', 'action_needed', 'disabled'],
      default: 'pending',
      required: true,
    },
  },
  { timestamps: true }
);

beneficiarySchema.index(
  { provider: 1, environment: 1, providerCounterpartyId: 1 },
  { unique: true }
);
beneficiarySchema.index(
  { provider: 1, environment: 1, providerPaymentDetailId: 1 },
  { unique: true, partialFilterExpression: { providerPaymentDetailId: { $type: 'string' } } }
);

export const Beneficiary = model<IBeneficiary>('Beneficiary', beneficiarySchema);
