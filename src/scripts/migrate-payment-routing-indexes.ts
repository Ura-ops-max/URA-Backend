/**
 * Dry-run by default. Checks the unique keys used for one-wallet-per-user and
 * one-provider-transaction-per-environment before creating their indexes.
 * Run with --apply only against the reviewed target database.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { FinancialEntity } from '@/models/financial-entity-model';
import { Wallet } from '@/models/wallet-model';
import { AccountDetails } from '@/models/account-details-model';
import { MerchantPaymentDestination } from '@/models/merchant-payment-destination-model';
import { PaymentAttempt } from '@/models/payment-attempt-model';
import { WalletTransaction } from '@/models/wallet-transaction-model';
import { Commission } from '@/models/commission-model';
import { Withdrawal } from '@/models/withdrawal-model';
import { Beneficiary } from '@/models/beneficiary-model';
import { FXQuote } from '@/models/fx-quote-model';
import { InternationalTransfer } from '@/models/international-transfer-model';
import { Settlement } from '@/models/settlement-model';
import { ProviderWebhookEvent } from '@/models/nuvion-webhook-event-model';
import { ProviderEvent } from '@/models/provider-event-model';
import { WalletProfile } from '@/models/wallet-profile-model';
import { WalletOnboarding } from '@/models/wallet-onboarding-model';
import { LegalMerchant } from '@/models/legal-merchant-model';
import { MerchantFinancialContext } from '@/models/merchant-financial-context-model';
import { MerchantCommissionDestination } from '@/models/merchant-commission-destination-model';
import { NuvionJob } from '@/models/nuvion-job-model';

const duplicateCheck = async (
  model: mongoose.Model<any>,
  match: Record<string, unknown>,
  fields: Record<string, string>
) =>
  model.aggregate([
    { $match: match },
    { $group: { _id: fields, count: { $sum: 1 }, ids: { $push: '$_id' } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 20 },
  ]);

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set.');
  await mongoose.connect(
    process.env.MONGODB_URI,
    process.env.DB_NAME ? { dbName: process.env.DB_NAME } : {}
  );
  const checks: Array<[string, Promise<any[]>]> = [
    [
      'providerFinancialTransactions',
      duplicateCheck(
        ProviderEvent,
        { financialTransactionId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$financialTransactionId' }
      ),
    ],
    [
      'walletProfileOwners',
      duplicateCheck(WalletProfile, { owner: { $exists: true } }, { owner: '$owner' }),
    ],
    [
      'legalMerchantOwnersByType',
      duplicateCheck(LegalMerchant, {}, { owner: '$owner', legalType: '$legalType' }),
    ],
    [
      'walletOnboardingOwners',
      duplicateCheck(
        WalletOnboarding,
        {},
        { owner: '$owner', provider: '$provider', environment: '$environment' }
      ),
    ],
    [
      'walletOnboardingEntityIds',
      duplicateCheck(
        WalletOnboarding,
        { providerEntityId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$providerEntityId' }
      ),
    ],
    [
      'merchantFinancialContextStores',
      duplicateCheck(
        MerchantFinancialContext,
        {},
        { businessId: '$businessId', provider: '$provider', environment: '$environment' }
      ),
    ],
    [
      'merchantIndividualEntityMappings',
      duplicateCheck(
        MerchantFinancialContext,
        { individualProviderEntityId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$individualProviderEntityId' }
      ),
    ],
    [
      'merchantCompanyEntityMappings',
      duplicateCheck(
        MerchantFinancialContext,
        { companyProviderEntityId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$companyProviderEntityId' }
      ),
    ],
    [
      'financialEntityIds',
      duplicateCheck(
        FinancialEntity,
        {},
        { provider: '$provider', environment: '$environment', id: '$providerEntityId' }
      ),
    ],
    [
      'walletProviderAccounts',
      duplicateCheck(
        Wallet,
        { providerAccountId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$providerAccountId' }
      ),
    ],
    [
      'primaryLegalWallets',
      duplicateCheck(
        Wallet,
        { isPrimary: true },
        { legalMerchantId: '$legalMerchantId', currency: '$currency', purpose: '$purpose' }
      ),
    ],
    [
      'accountDetailsIds',
      duplicateCheck(
        AccountDetails,
        {},
        { provider: '$provider', environment: '$environment', id: '$providerDetailsId' }
      ),
    ],
    [
      'merchantDestinationIds',
      duplicateCheck(
        MerchantPaymentDestination,
        {},
        { provider: '$provider', environment: '$environment', id: '$providerDestinationId' }
      ),
    ],
    [
      'paymentAttemptReferences',
      duplicateCheck(
        PaymentAttempt,
        {},
        { provider: '$provider', environment: '$environment', reference: '$reference' }
      ),
    ],
    [
      'paymentAttemptIdempotency',
      duplicateCheck(
        PaymentAttempt,
        {},
        { orderId: '$orderId', idempotencyKey: '$idempotencyKey' }
      ),
    ],
    [
      'paymentAttemptTransactions',
      duplicateCheck(
        PaymentAttempt,
        { providerTransactionId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$providerTransactionId' }
      ),
    ],
    [
      'walletTransactionIds',
      duplicateCheck(
        WalletTransaction,
        { providerTransactionId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$providerTransactionId' }
      ),
    ],
    ['commissionReferences', duplicateCheck(Commission, {}, { reference: '$reference' })],
    [
      'commissionOrderAttempts',
      duplicateCheck(
        Commission,
        {},
        { orderId: '$orderId', paymentAttemptId: '$paymentAttemptId' }
      ),
    ],
    [
      'commissionDestinations',
      duplicateCheck(
        MerchantCommissionDestination,
        {},
        {
          financialEntityId: '$financialEntityId',
          provider: '$provider',
          environment: '$environment',
          treasuryAccountId: '$treasuryAccountId',
        }
      ),
    ],
    ['withdrawalReferences', duplicateCheck(Withdrawal, {}, { reference: '$reference' })],
    [
      'withdrawalTransactions',
      duplicateCheck(
        Withdrawal,
        { providerTransactionId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$providerTransactionId' }
      ),
    ],
    [
      'beneficiaryCounterparties',
      duplicateCheck(
        Beneficiary,
        {},
        { provider: '$provider', environment: '$environment', id: '$providerCounterpartyId' }
      ),
    ],
    [
      'fxQuoteIds',
      duplicateCheck(
        FXQuote,
        {},
        { provider: '$provider', environment: '$environment', id: '$providerQuoteId' }
      ),
    ],
    [
      'internationalTransferReferences',
      duplicateCheck(InternationalTransfer, {}, { reference: '$reference' }),
    ],
    [
      'internationalTransferIdempotency',
      duplicateCheck(
        InternationalTransfer,
        {},
        { walletId: '$walletId', requestKey: '$requestKey' }
      ),
    ],
    [
      'internationalProviderTransactions',
      duplicateCheck(
        InternationalTransfer,
        { providerTransactionId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$providerTransactionId' }
      ),
    ],
    ['fxQuoteReferences', duplicateCheck(FXQuote, {}, { reference: '$reference' })],
    [
      'settlementTransactions',
      duplicateCheck(
        Settlement,
        {},
        { provider: '$provider', environment: '$environment', id: '$providerTransactionId' }
      ),
    ],
    [
      'settlementReferences',
      duplicateCheck(
        Settlement,
        {},
        { provider: '$provider', environment: '$environment', reference: '$reference' }
      ),
    ],
    [
      'providerWebhookKeys',
      duplicateCheck(
        ProviderWebhookEvent,
        {},
        { provider: '$provider', environment: '$environment', key: '$key' }
      ),
    ],
    [
      'providerWebhookEventIds',
      duplicateCheck(
        ProviderWebhookEvent,
        { eventId: { $type: 'string' } },
        { provider: '$provider', environment: '$environment', id: '$eventId' }
      ),
    ],
  ];
  const duplicateResults = await Promise.all(checks.map(([, query]) => query));
  const duplicates = Object.fromEntries(
    checks.map(([name], index) => [name, duplicateResults[index]])
  );
  const duplicateCounts = Object.fromEntries(
    Object.entries(duplicates).map(([name, rows]) => [name, rows.length])
  );
  const duplicateTotal = Object.values(duplicateCounts).reduce((sum, count) => sum + count, 0);
  const apply = process.argv.includes('--apply');
  const legacyWebhookKeyIndex = (await ProviderWebhookEvent.collection.indexes()).find(
    index => index.name === 'key_1' && index.unique === true
  );
  const report = {
    mode: apply ? 'apply' : 'dry-run',
    duplicateCounts,
    duplicates,
    legacyWebhookKeyIndexWillBeDropped: Boolean(legacyWebhookKeyIndex),
    indexesCreated: false,
  };
  if (duplicateTotal) {
    console.log(JSON.stringify(report, null, 2));
    throw new Error(
      'Resolve duplicate financial keys before creating unique indexes. No indexes were changed.'
    );
  }
  if (apply) {
    // Older installs used a global unique key. Replace it with the provider +
    // environment scoped compound key declared by ProviderWebhookEvent.
    if (legacyWebhookKeyIndex)
      await ProviderWebhookEvent.collection.dropIndex(legacyWebhookKeyIndex.name!);
    await Promise.all([
      ProviderEvent.createIndexes(),
      WalletProfile.createIndexes(),
      FinancialEntity.createIndexes(),
      Wallet.createIndexes(),
      AccountDetails.createIndexes(),
      MerchantPaymentDestination.createIndexes(),
      PaymentAttempt.createIndexes(),
      WalletTransaction.createIndexes(),
      Commission.createIndexes(),
      Withdrawal.createIndexes(),
      Beneficiary.createIndexes(),
      FXQuote.createIndexes(),
      Settlement.createIndexes(),
      ProviderWebhookEvent.createIndexes(),
      InternationalTransfer.createIndexes(),
      WalletOnboarding.createIndexes(),
      LegalMerchant.createIndexes(),
      MerchantFinancialContext.createIndexes(),
      MerchantCommissionDestination.createIndexes(),
      NuvionJob.createIndexes(),
    ]);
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
