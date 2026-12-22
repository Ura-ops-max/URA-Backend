import { Schema, model, Types, Document } from 'mongoose';

export interface IFXQuote extends Document {
  owner: Types.ObjectId;
  walletId: Types.ObjectId;
  beneficiaryId?: Types.ObjectId;
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  providerQuoteId: string;
  reference: string;
  sourceCurrency: string;
  targetCurrency: string;
  sourceAmountMinor: number;
  targetAmountMinor: number;
  rate: number;
  feeMinor?: number;
  status: 'quoted' | 'used' | 'expired' | 'cancelled';
  expiresAt: Date;
  usedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const fxQuoteSchema = new Schema<IFXQuote>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    walletId: { type: Schema.Types.ObjectId, ref: 'Wallet', required: true, index: true },
    beneficiaryId: { type: Schema.Types.ObjectId, ref: 'Beneficiary', index: true },
    provider: { type: String, enum: ['nuvion'], default: 'nuvion', required: true },
    environment: { type: String, enum: ['sandbox', 'production'], required: true },
    providerQuoteId: { type: String, required: true, trim: true },
    reference: { type: String, required: true, trim: true },
    sourceCurrency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    targetCurrency: { type: String, uppercase: true, minlength: 3, maxlength: 3, required: true },
    sourceAmountMinor: { type: Number, min: 1, required: true, validate: Number.isSafeInteger },
    targetAmountMinor: { type: Number, min: 1, required: true, validate: Number.isSafeInteger },
    rate: { type: Number, min: 0, required: true },
    feeMinor: { type: Number, min: 0, validate: Number.isSafeInteger },
    status: {
      type: String,
      enum: ['quoted', 'used', 'expired', 'cancelled'],
      default: 'quoted',
      required: true,
    },
    expiresAt: { type: Date, required: true },
    usedAt: Date,
  },
  { timestamps: true }
);

fxQuoteSchema.index({ provider: 1, environment: 1, providerQuoteId: 1 }, { unique: true });
fxQuoteSchema.index({ reference: 1 }, { unique: true });
fxQuoteSchema.index({ owner: 1, status: 1, expiresAt: 1 });

export const FXQuote = model<IFXQuote>('FXQuote', fxQuoteSchema);
