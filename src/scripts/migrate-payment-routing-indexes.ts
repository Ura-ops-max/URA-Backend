/**
 * Dry-run by default. Checks the unique keys used for one-wallet-per-user and
 * one-provider-transaction-per-environment before creating their indexes.
 * Run with --apply only against the reviewed target database.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { ProviderEvent } from '@/models/provider-event-model';
import { WalletProfile } from '@/models/wallet-profile-model';

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set.');
  await mongoose.connect(process.env.MONGODB_URI, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : {});
  const [duplicateProviderEvents, duplicateWalletOwners] = await Promise.all([
    ProviderEvent.aggregate([
      { $group: { _id: { provider: '$provider', environment: '$environment', transactionId: '$financialTransactionId' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 20 },
    ]),
    WalletProfile.aggregate([
      { $group: { _id: '$owner', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 20 },
    ]),
  ]);
  const apply = process.argv.includes('--apply');
  const report: {
    mode: 'apply' | 'dry-run';
    duplicateProviderEventKeys: number;
    duplicateWalletOwnerCount: number;
    duplicateProviderEvents: unknown[];
    duplicateWalletOwners: unknown[];
    indexesCreated: boolean;
  } = {
    mode: apply ? 'apply' : 'dry-run',
    duplicateProviderEventKeys: duplicateProviderEvents.length,
    duplicateWalletOwnerCount: duplicateWalletOwners.length,
    duplicateProviderEvents,
    duplicateWalletOwners,
    indexesCreated: false,
  };
  if (duplicateProviderEvents.length || duplicateWalletOwners.length) {
    console.log(JSON.stringify(report, null, 2));
    throw new Error('Resolve duplicate payment keys before creating unique indexes. No indexes were changed.');
  }
  if (apply) {
    await Promise.all([ProviderEvent.createIndexes(), WalletProfile.createIndexes()]);
    report.indexesCreated = true;
  }
  console.log(JSON.stringify(report, null, 2));
  await mongoose.disconnect();
}

main().catch(async error => {
  console.error(error.message || error);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
