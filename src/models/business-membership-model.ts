import { Schema, model, Types, Document } from 'mongoose';

export interface IBusinessMembership extends Document {
  business: Types.ObjectId;
  user: Types.ObjectId;
  role: 'owner' | 'manager' | 'order_staff';
  status: 'invited' | 'active' | 'suspended' | 'revoked';
  createdAt: Date;
  updatedAt: Date;
}

const businessMembershipSchema = new Schema<IBusinessMembership>({
  business: { type: Schema.Types.ObjectId, ref: 'Business', required: true },
  user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  role: { type: String, enum: ['owner', 'manager', 'order_staff'], required: true },
  status: { type: String, enum: ['invited', 'active', 'suspended', 'revoked'], default: 'invited', required: true },
}, { timestamps: true });

businessMembershipSchema.index({ business: 1, user: 1 }, { unique: true });
export const BusinessMembership = model<IBusinessMembership>('BusinessMembership', businessMembershipSchema);
