/** Resumable idempotent wallet-profile backfill. Default is dry-run; no provider calls. */
import 'dotenv/config';
import mongoose, { Types } from 'mongoose';
import { User } from '@/models/user-model';
import { WalletProfile } from '@/models/wallet-profile-model';

const BATCH_SIZE = 100;

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set.');
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGODB_URI, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : {});
  const before = await Promise.all([User.countDocuments(), WalletProfile.countDocuments()]);
  let cursor: Types.ObjectId | undefined;
  let candidates = 0;
  let inserted = 0;
  while (true) {
    const users = await User.find({ ...(cursor ? { _id: { $gt: cursor } } : {}) }).select('_id nuvionAccountId').sort({ _id: 1 }).limit(BATCH_SIZE).lean();
    if (!users.length) break;
    cursor = users[users.length - 1]._id as Types.ObjectId;
    const ids = users.map(user => user._id);
    const existing = new Set((await WalletProfile.find({ owner: { $in: ids } }).distinct('owner')).map(String));
    const missing = ids.filter(id => !existing.has(String(id)));
    candidates += missing.length;
    if (apply && missing.length) {
      try {
        const byId = new Map(users.map(user => [String(user._id), user]));
        const result = await WalletProfile.insertMany(missing.map(owner => {
          const accountId = byId.get(String(owner))?.nuvionAccountId;
          return { owner, currency: 'NGN', status: accountId ? 'setup_required' : 'inactive', ...(accountId ? { nuvionAccountId: accountId } : {}) };
        }), { ordered: false });
        inserted += result.length;
      } catch (error: any) {
        if (error?.code !== 11000 && !error?.writeErrors?.every((item: any) => item.code === 11000)) throw error;
        inserted += Number(error?.insertedDocs?.length || 0);
      }
    }
  }
  const after = await Promise.all([User.countDocuments(), WalletProfile.countDocuments()]);
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', batchSize: BATCH_SIZE, before: { users: before[0], walletProfiles: before[1] }, candidates, inserted, after: { users: after[0], walletProfiles: after[1] } }, null, 2));
  await mongoose.disconnect();
}

main().catch(async error => { console.error(error.message || error); await mongoose.disconnect().catch(() => {}); process.exitCode = 1; });
