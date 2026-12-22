import mongoose, { Schema, Document } from 'mongoose';

export type NuvionJobType = 'webhook' | 'release' | 'commission';
export type NuvionJobStatus = 'pending' | 'running' | 'done' | 'failed' | 'flagged';

export interface INuvionJob extends Document {
  key: string;
  type: NuvionJobType;
  status: NuvionJobStatus;
  payload: Record<string, unknown>;
  attempts: number;
  runAt: Date;
  lockedUntil?: Date;
  lastError?: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const NuvionJobSchema = new Schema<INuvionJob>(
  {
    key: { type: String, required: true, unique: true },
    type: { type: String, enum: ['webhook', 'release', 'commission'], required: true },
    status: {
      type: String,
      enum: ['pending', 'running', 'done', 'failed', 'flagged'],
      default: 'pending',
    },
    payload: { type: Schema.Types.Mixed, default: {} },
    attempts: { type: Number, default: 0 },
    runAt: { type: Date, default: () => new Date() },
    lockedUntil: { type: Date },
    lastError: { type: String },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

NuvionJobSchema.index({ status: 1, runAt: 1 });
NuvionJobSchema.index({ type: 1, status: 1, runAt: 1, lockedUntil: 1 });

export const NuvionJob = mongoose.model<INuvionJob>('NuvionJob', NuvionJobSchema);
