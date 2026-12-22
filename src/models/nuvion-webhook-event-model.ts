import mongoose, { Schema, Document } from 'mongoose';

/**
 * Every Nuvion webhook we accepted, keyed for de-duplication (`x-nuvion-event-id`
 * or `<event>:<resourceId>`). Stores only what is needed to trace an order/transfer.
 */
export interface INuvionWebhookEvent extends Document {
  provider: 'nuvion' | 'flutterwave';
  environment: 'sandbox' | 'production';
  key: string;
  event: string;
  eventId?: string;
  resourceId?: string;
  accountId?: string;
  entityId?: string;
  reference?: string;
  status?: string;
  receivedAt: Date;
}

const NuvionWebhookEventSchema = new Schema<INuvionWebhookEvent>({
  provider: { type: String, enum: ['nuvion', 'flutterwave'], default: 'nuvion', required: true },
  environment: {
    type: String,
    enum: ['sandbox', 'production'],
    default: 'production',
    required: true,
  },
  key: { type: String, required: true },
  event: { type: String, required: true },
  eventId: { type: String, index: true },
  resourceId: { type: String, index: true },
  accountId: { type: String, index: true },
  entityId: { type: String, index: true },
  reference: { type: String },
  status: { type: String },
  receivedAt: { type: Date, default: () => new Date() },
});

NuvionWebhookEventSchema.index({ provider: 1, environment: 1, key: 1 }, { unique: true });
NuvionWebhookEventSchema.index(
  { provider: 1, environment: 1, eventId: 1 },
  { unique: true, partialFilterExpression: { eventId: { $type: 'string' } } }
);

export const ProviderWebhookEvent = mongoose.model<INuvionWebhookEvent>(
  'NuvionWebhookEvent',
  NuvionWebhookEventSchema
);
export const NuvionWebhookEvent = ProviderWebhookEvent;
