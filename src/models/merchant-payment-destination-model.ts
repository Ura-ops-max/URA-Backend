import { Schema, model, Types, Document } from 'mongoose';

export interface IMerchantPaymentDestination extends Document {
  businessId: Types.ObjectId;
  legalMerchantId: Types.ObjectId;
  provider: 'nuvion' | 'flutterwave';
  environment: 'sandbox' | 'production';
  destinationType: 'wallet_account' | 'flutterwave_subaccount';
  providerDestinationId: string;
  status: 'pending' | 'active' | 'action_needed' | 'suspended' | 'retired';
  version: number;
  isPrimary: boolean;
  bankName?: string;
  accountNumberLast4?: string;
  approvedAt?: Date;
  retiredAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const merchantPaymentDestinationSchema = new Schema<IMerchantPaymentDestination>(
  {
    businessId: { type: Schema.Types.ObjectId, ref: 'Business', required: true, index: true },
    legalMerchantId: {
      type: Schema.Types.ObjectId,
      ref: 'LegalMerchant',
      required: true,
      index: true,
    },
    provider: { type: String, enum: ['nuvion', 'flutterwave'], required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    destinationType: {
      type: String,
      enum: ['wallet_account', 'flutterwave_subaccount'],
      required: true,
    },
    providerDestinationId: { type: String, required: true, trim: true, select: false },
    status: {
      type: String,
      enum: ['pending', 'active', 'action_needed', 'suspended', 'retired'],
      default: 'pending',
      required: true,
    },
    version: { type: Number, min: 1, default: 1, required: true },
    isPrimary: { type: Boolean, default: false, required: true },
    bankName: { type: String, maxlength: 160 },
    accountNumberLast4: { type: String, minlength: 4, maxlength: 4 },
    approvedAt: Date,
    retiredAt: Date,
  },
  { timestamps: true }
);

merchantPaymentDestinationSchema.index(
  { provider: 1, environment: 1, providerDestinationId: 1 },
  { unique: true }
);
merchantPaymentDestinationSchema.index(
  { businessId: 1, provider: 1, environment: 1 },
  { unique: true, partialFilterExpression: { status: 'active', isPrimary: true } }
);

export const MerchantPaymentDestination = model<IMerchantPaymentDestination>(
  'MerchantPaymentDestination',
  merchantPaymentDestinationSchema
);
