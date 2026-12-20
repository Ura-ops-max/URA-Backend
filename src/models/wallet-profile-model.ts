import { Schema, model, Types, Document } from 'mongoose';

export type WalletProfileStatus = 'inactive' | 'setup_required' | 'under_review' | 'active' | 'action_needed' | 'suspended';

export interface IWalletProfile extends Document {
  owner: Types.ObjectId;
  currency: 'NGN';
  status: WalletProfileStatus;
  nuvionAccountId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const walletProfileSchema = new Schema<IWalletProfile>({
  owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true, index: true },
  currency: { type: String, enum: ['NGN'], default: 'NGN', required: true },
  status: { type: String, enum: ['inactive', 'setup_required', 'under_review', 'active', 'action_needed', 'suspended'], default: 'inactive', required: true },
  nuvionAccountId: { type: String, unique: true, sparse: true, select: false },
}, { timestamps: true });

/** One internal wallet profile per canonical URA user; this does not create a provider account. */
export const WalletProfile = model<IWalletProfile>('WalletProfile', walletProfileSchema);
