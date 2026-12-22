import { Schema, model, Types, Document } from 'mongoose';

export type WalletPurpose = 'personal' | 'business' | 'treasury';
export type WalletStatus =
  | 'setup_required'
  | 'pending'
  | 'active'
  | 'action_needed'
  | 'suspended'
  | 'closed';

export interface IWallet extends Document {
  owner: Types.ObjectId;
  legalMerchantId: Types.ObjectId;
  financialEntityId: Types.ObjectId;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  providerAccountId?: string;
  currency: string;
  purpose: WalletPurpose;
  isPrimary: boolean;
  status: WalletStatus;
  withdrawalLockReference?: string;
  createdAt: Date;
  updatedAt: Date;
}

const walletSchema = new Schema<IWallet>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    legalMerchantId: { type: Schema.Types.ObjectId, ref: 'LegalMerchant', required: true },
    financialEntityId: { type: Schema.Types.ObjectId, ref: 'FinancialEntity', required: true },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    providerAccountId: { type: String, trim: true, select: false },
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    purpose: { type: String, enum: ['personal', 'business', 'treasury'], required: true },
    isPrimary: { type: Boolean, default: true, required: true },
    status: {
      type: String,
      enum: ['setup_required', 'pending', 'active', 'action_needed', 'suspended', 'closed'],
      default: 'setup_required',
      required: true,
    },
    withdrawalLockReference: { type: String, trim: true, select: false },
  },
  { timestamps: true }
);

walletSchema.index(
  { provider: 1, environment: 1, providerAccountId: 1 },
  { unique: true, partialFilterExpression: { providerAccountId: { $type: 'string' } } }
);
walletSchema.index(
  { legalMerchantId: 1, currency: 1, purpose: 1 },
  { unique: true, partialFilterExpression: { isPrimary: true } }
);
walletSchema.index(
  { financialEntityId: 1, currency: 1, purpose: 1, isPrimary: 1 },
  { unique: true, partialFilterExpression: { isPrimary: true } }
);

export const Wallet = model<IWallet>('Wallet', walletSchema);
