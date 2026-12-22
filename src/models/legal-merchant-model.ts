import { Schema, model, Types, Document } from 'mongoose';

export type LegalMerchantStatus = 'incomplete' | 'pending' | 'approved' | 'failed' | 'restricted';

export interface ILegalMerchant extends Document {
  owner: Types.ObjectId;
  legalType: 'individual' | 'sole_trader' | 'business';
  displayName: string;
  status: LegalMerchantStatus;
  providerEntityIds: {
    provider: 'nuvion';
    environment: 'sandbox' | 'production';
    entityId: string;
  }[];
  createdAt: Date;
  updatedAt: Date;
}

const legalMerchantSchema = new Schema<ILegalMerchant>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    legalType: { type: String, enum: ['individual', 'sole_trader', 'business'], required: true },
    displayName: { type: String, required: true, trim: true, maxlength: 180 },
    status: {
      type: String,
      enum: ['incomplete', 'pending', 'approved', 'failed', 'restricted'],
      default: 'incomplete',
      required: true,
    },
    providerEntityIds: [
      {
        provider: { type: String, enum: ['nuvion'], required: true },
        environment: { type: String, enum: ['sandbox', 'production'], required: true },
        entityId: { type: String, required: true },
      },
    ],
  },
  { timestamps: true }
);

legalMerchantSchema.index({ owner: 1, legalType: 1 }, { unique: true });
export const LegalMerchant = model<ILegalMerchant>('LegalMerchant', legalMerchantSchema);
