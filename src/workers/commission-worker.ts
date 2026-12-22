import 'dotenv/config';
import { connectDatabase } from '@/config/database.config';
import { NuvionJob } from '@/models/nuvion-job-model';
import { runCommissionJob, scheduleCommissionRecheck } from '@/services/commission.service';

const POLL_MS = 2_000;
const LOCK_MS = 5 * 60_000;
const BATCH_SIZE = 5;
let busy = false;

async function tick() {
  if (busy) return;
  busy = true;
  try {
    for (let count = 0; count < BATCH_SIZE; count += 1) {
      const job = await NuvionJob.findOneAndUpdate(
        {
          type: 'commission',
          status: { $in: ['pending', 'running'] },
          runAt: { $lte: new Date() },
          expiresAt: { $gt: new Date() },
          $or: [{ lockedUntil: { $exists: false } }, { lockedUntil: { $lte: new Date() } }],
        },
        {
          $set: { status: 'running', lockedUntil: new Date(Date.now() + LOCK_MS) },
          $inc: { attempts: 1 },
        },
        { sort: { runAt: 1 }, new: true }
      );
      if (!job) break;
      const commissionId = String(job.payload?.commissionId || '');
      try {
        if (!commissionId) throw new Error('Commission job has no commission id.');
        const result = await runCommissionJob(commissionId);
        if (result === 'pending' || result === 'review') {
          await scheduleCommissionRecheck(commissionId);
        } else {
          await NuvionJob.updateOne(
            { _id: job._id },
            {
              $set: { status: result === 'held' ? 'flagged' : 'done' },
              $unset: { lockedUntil: 1, lastError: 1 },
            }
          );
        }
      } catch (error: any) {
        const message = String(error?.message || 'Commission processing failed').slice(0, 220);
        await NuvionJob.updateOne(
          { _id: job._id },
          {
            $set: { status: 'pending', lastError: message, runAt: new Date(Date.now() + 120_000) },
            $unset: { lockedUntil: 1 },
          }
        );
        console.error('[commission-worker] job deferred for read-only reconciliation:', message);
      }
    }
  } finally {
    busy = false;
  }
}

async function main() {
  await connectDatabase();
  await tick();
  setInterval(
    () =>
      void tick().catch(error => console.error('[commission-worker] tick failed:', error?.message)),
    POLL_MS
  );
  console.info('[commission-worker] started');
}

main().catch(error => {
  console.error('[commission-worker] startup failed:', error?.message);
  process.exitCode = 1;
});
