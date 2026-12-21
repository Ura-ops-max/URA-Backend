import { Schema, model, Document } from 'mongoose';

export interface IProviderEvent extends Document {
  provider: 'flutterwave' | 'nuvion';
  environment: 'sandbox' | 'production';
  financialTransactionId: string;
  providerReference?: string;
  orderId?: string;
  attemptReference?: string;
  providerEntityId?: string;
  eventType: string;
  state: 'received' | 'processing' | 'processed' | 'review' | 'failed';
  receivedAt: Date;
  processedAt?: Date;
  reviewedBy?: string;
  reviewedAt?: Date;
  reviewNote?: string;
  payloadDigest: string;
}

const providerEventSchema = new Schema<IProviderEvent>({
  provider: { type: String, enum: ['flutterwave', 'nuvion'], required: true },
  environment: { type: String, enum: ['sandbox', 'production'], required: true },
  financialTransactionId: { type: String, required: true },
  providerReference: { type: String },
  orderId: { type: String, index: true },
  attemptReference: { type: String },
  providerEntityId: { type: String },
  eventType: { type: String, required: true },
  state: { type: String, enum: ['received', 'processing', 'processed', 'review', 'failed'], default: 'received', required: true },
  receivedAt: { type: Date, default: Date.now, required: true },
  processedAt: Date,
  reviewedBy: { type: String },
  reviewedAt: Date,
  reviewNote: { type: String, maxlength: 500 },
  payloadDigest: { type: String, required: true, select: false },
}, { timestamps: true });

providerEventSchema.index({ provider: 1, environment: 1, financialTransactionId: 1 }, { unique: true });
export const ProviderEvent = model<IProviderEvent>('ProviderEvent', providerEventSchema);
