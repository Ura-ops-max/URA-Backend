import mongoose, { Schema, Document } from 'mongoose';

/**
 * Every Nuvion webhook we accepted, keyed for de-duplication (`x-nuvion-event-id`
 * or `<event>:<resourceId>`). Stores only what is needed to trace an order/transfer.
 */
export interface INuvionWebhookEvent extends Document {
  key: string;
  event: string;
  eventId?: string;
  resourceId?: string;
  accountId?: string;
  reference?: string;
  status?: string;
  receivedAt: Date;
}

const NuvionWebhookEventSchema = new Schema<INuvionWebhookEvent>({
  key: { type: String, required: true, unique: true },
  event: { type: String, required: true },
  eventId: { type: String, index: true },
  resourceId: { type: String, index: true },
  accountId: { type: String, index: true },
  reference: { type: String },
  status: { type: String },
  receivedAt: { type: Date, default: () => new Date() },
});

export const NuvionWebhookEvent = mongoose.model<INuvionWebhookEvent>(
  'NuvionWebhookEvent',
  NuvionWebhookEventSchema
);
