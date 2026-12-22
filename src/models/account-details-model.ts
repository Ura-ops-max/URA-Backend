import { Schema, model, Types, Document } from 'mongoose';

export interface IAccountDetails extends Document {
  walletId: Types.ObjectId;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  providerDetailsId: string;
  providerAccountId: string;
  assetType: 'fiat' | 'stablecoin';
  currency: string;
  status: 'pending' | 'active' | 'inactive' | 'failed' | 'disabled';
  issuerName?: string;
  beneficiaryName?: string;
  accountNumberLast4?: string;
  chain?: string;
  activatedAt?: Date;
  retiredAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const accountDetailsSchema = new Schema<IAccountDetails>(
  {
    walletId: { type: Schema.Types.ObjectId, ref: 'Wallet', required: true, index: true },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    providerDetailsId: { type: String, required: true, trim: true },
    providerAccountId: { type: String, required: true, trim: true, select: false },
    assetType: { type: String, enum: ['fiat', 'stablecoin'], required: true },
    currency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    status: {
      type: String,
      enum: ['pending', 'active', 'inactive', 'failed', 'disabled'],
      default: 'pending',
      required: true,
    },
    issuerName: { type: String, maxlength: 160 },
    beneficiaryName: { type: String, maxlength: 180 },
    accountNumberLast4: { type: String, minlength: 4, maxlength: 4 },
    chain: { type: String, maxlength: 40 },
    activatedAt: Date,
    retiredAt: Date,
  },
  { timestamps: true }
);

accountDetailsSchema.index({ provider: 1, environment: 1, providerDetailsId: 1 }, { unique: true });
accountDetailsSchema.index(
  { provider: 1, environment: 1, providerAccountId: 1, currency: 1, assetType: 1, chain: 1 },
  { unique: true }
);

export const AccountDetails = model<IAccountDetails>('AccountDetails', accountDetailsSchema);
