import { Schema, model, Types, Document } from 'mongoose';

export interface IFinancialAuditLog extends Document {
  actorType: 'user' | 'staff' | 'system' | 'provider';
  actorId?: Types.ObjectId;
  action: string;
  subjectType: string;
  subjectId: string;
  environment?: 'sandbox' | 'production';
  provider?: 'nuvion' | 'flutterwave';
  correlationId?: string;
  safeMetadata?: Record<string, unknown>;
  createdAt: Date;
}

const financialAuditLogSchema = new Schema<IFinancialAuditLog>(
  {
    actorType: { type: String, enum: ['user', 'staff', 'system', 'provider'], required: true },
    actorId: { type: Schema.Types.ObjectId, ref: 'User' },
    action: { type: String, required: true, trim: true, maxlength: 100 },
    subjectType: { type: String, required: true, trim: true, maxlength: 80 },
    subjectId: { type: String, required: true, trim: true, maxlength: 180 },
    environment: { type: String, enum: ['sandbox', 'production'] },
    provider: { type: String, enum: ['nuvion', 'flutterwave'] },
    correlationId: { type: String, maxlength: 120 },
    safeMetadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

financialAuditLogSchema.index({ subjectType: 1, subjectId: 1, createdAt: -1 });
financialAuditLogSchema.index({ actorId: 1, createdAt: -1 });
financialAuditLogSchema.index({ correlationId: 1 }, { sparse: true });

export const FinancialAuditLog = model<IFinancialAuditLog>(
  'FinancialAuditLog',
  financialAuditLogSchema
);
