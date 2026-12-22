import { Document, model, Schema, Types } from 'mongoose';

export type MerchantCommercialStatus =
  | 'not_configured'
  | 'pending_review'
  | 'eligible'
  | 'action_required'
  | 'suspended';
export type CompanyOnboardingStatus =
  | 'not_started'
  | 'incomplete'
  | 'pending_verification'
  | 'approved'
  | 'action_required'
  | 'failed'
  | 'blocked';

export interface IMerchantFinancialContext extends Document {
  businessId: Types.ObjectId;
  owner: Types.ObjectId;
  individualFinancialEntityId?: Types.ObjectId;
  individualWalletId?: Types.ObjectId;
  individualProviderEntityId?: string;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  merchantConsentAt?: Date;
  merchantConsentBy?: Types.ObjectId;
  commissionConsentAt?: Date;
  commissionConsentBy?: Types.ObjectId;
  commissionConsentVersion?: string;
  commissionConsentBps?: number;
  commissionTreasuryAccountId?: string;
  tradingName?: string;
  description?: string;
  categoryCode?: string;
  subcategoryCode?: string;
  storefrontUrl?: string;
  commercialStatus: MerchantCommercialStatus;
  commercialEligibilityReference?: string;
  commercialReviewedAt?: Date;
  commercialReviewedBy?: Types.ObjectId;
  companyOnboardingStatus: CompanyOnboardingStatus;
  companyProviderEntityId?: string;
  companyCreateState: 'idle' | 'creating' | 'unknown' | 'complete';
  companyCreateLeaseUntil?: Date;
  companyDocumentKeys: string[];
  companyIdentityDocumentsUploaded: number;
  companyRegistrationDocumentsUploaded: number;
  createdAt: Date;
  updatedAt: Date;
}

const merchantFinancialContextSchema = new Schema<IMerchantFinancialContext>(
  {
    businessId: { type: Schema.Types.ObjectId, ref: 'Business', required: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    individualFinancialEntityId: { type: Schema.Types.ObjectId, ref: 'FinancialEntity' },
    individualWalletId: { type: Schema.Types.ObjectId, ref: 'Wallet' },
    individualProviderEntityId: { type: String, trim: true, select: false },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    merchantConsentAt: Date,
    merchantConsentBy: { type: Schema.Types.ObjectId, ref: 'User' },
    commissionConsentAt: Date,
    commissionConsentBy: { type: Schema.Types.ObjectId, ref: 'User' },
    commissionConsentVersion: { type: String, trim: true, maxlength: 80 },
    commissionConsentBps: { type: Number, min: 0, max: 10000, validate: Number.isSafeInteger },
    commissionTreasuryAccountId: { type: String, trim: true, select: false },
    tradingName: { type: String, trim: true, maxlength: 180 },
    description: { type: String, trim: true, maxlength: 1000 },
    categoryCode: { type: String, trim: true, maxlength: 100 },
    subcategoryCode: { type: String, trim: true, maxlength: 100 },
    storefrontUrl: { type: String, trim: true, maxlength: 500 },
    commercialStatus: {
      type: String,
      enum: ['not_configured', 'pending_review', 'eligible', 'action_required', 'suspended'],
      default: 'not_configured',
      required: true,
    },
    commercialEligibilityReference: { type: String, trim: true, maxlength: 500, select: false },
    commercialReviewedAt: Date,
    commercialReviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    companyOnboardingStatus: {
      type: String,
      enum: [
        'not_started',
        'incomplete',
        'pending_verification',
        'approved',
        'action_required',
        'failed',
        'blocked',
      ],
      default: 'not_started',
      required: true,
    },
    companyProviderEntityId: { type: String, trim: true, select: false },
    companyCreateState: {
      type: String,
      enum: ['idle', 'creating', 'unknown', 'complete'],
      default: 'idle',
      required: true,
    },
    companyCreateLeaseUntil: Date,
    companyDocumentKeys: [{ type: String, trim: true }],
    companyIdentityDocumentsUploaded: { type: Number, default: 0, min: 0 },
    companyRegistrationDocumentsUploaded: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

merchantFinancialContextSchema.index(
  { businessId: 1, provider: 1, environment: 1 },
  { unique: true }
);
merchantFinancialContextSchema.index(
  { provider: 1, environment: 1, individualProviderEntityId: 1 },
  { unique: true, partialFilterExpression: { individualProviderEntityId: { $type: 'string' } } }
);
merchantFinancialContextSchema.index(
  { provider: 1, environment: 1, companyProviderEntityId: 1 },
  { unique: true, partialFilterExpression: { companyProviderEntityId: { $type: 'string' } } }
);

export const MerchantFinancialContext = model<IMerchantFinancialContext>(
  'MerchantFinancialContext',
  merchantFinancialContextSchema
);
