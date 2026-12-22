import { Schema, model, Types, Document } from 'mongoose';

export type WalletOnboardingStatus =
  | 'not_activated'
  | 'incomplete'
  | 'pending_verification'
  | 'approved'
  | 'action_required'
  | 'failed'
  | 'blocked'
  | 'active';

export interface IWalletOnboarding extends Document {
  owner: Types.ObjectId;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  status: WalletOnboardingStatus;
  providerEntityId?: string;
  providerPersonId?: string;
  financialEntityId?: Types.ObjectId;
  identityDocumentUploaded: boolean;
  proofOfAddressUploaded: boolean;
  entityCreateState: 'idle' | 'creating' | 'unknown' | 'complete';
  entityCreateLeaseUntil?: Date;
  accountProvisioningState: 'idle' | 'creating' | 'unknown' | 'complete';
  accountProvisioningLeaseUntil?: Date;
  walletId?: Types.ObjectId;
  updatedAt: Date;
  createdAt: Date;
}

const walletOnboardingSchema = new Schema<IWalletOnboarding>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    status: {
      type: String,
      enum: [
        'not_activated',
        'incomplete',
        'pending_verification',
        'approved',
        'action_required',
        'failed',
        'blocked',
        'active',
      ],
      default: 'incomplete',
      required: true,
    },
    providerEntityId: { type: String, trim: true, select: false },
    providerPersonId: { type: String, trim: true, select: false },
    financialEntityId: { type: Schema.Types.ObjectId, ref: 'FinancialEntity' },
    identityDocumentUploaded: { type: Boolean, default: false },
    proofOfAddressUploaded: { type: Boolean, default: false },
    entityCreateState: {
      type: String,
      enum: ['idle', 'creating', 'unknown', 'complete'],
      default: 'idle',
      required: true,
    },
    entityCreateLeaseUntil: Date,
    accountProvisioningState: {
      type: String,
      enum: ['idle', 'creating', 'unknown', 'complete'],
      default: 'idle',
      required: true,
    },
    accountProvisioningLeaseUntil: Date,
    walletId: { type: Schema.Types.ObjectId, ref: 'Wallet' },
  },
  { timestamps: true }
);

walletOnboardingSchema.index({ owner: 1, provider: 1, environment: 1 }, { unique: true });
walletOnboardingSchema.index(
  { provider: 1, environment: 1, providerEntityId: 1 },
  { unique: true, partialFilterExpression: { providerEntityId: { $type: 'string' } } }
);

export const WalletOnboarding = model<IWalletOnboarding>(
  'WalletOnboarding',
  walletOnboardingSchema
);
