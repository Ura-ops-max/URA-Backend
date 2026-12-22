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
import { MerchantFinancialContext } from '@/models/merchant-financial-context-model';

const uniqueKeys = (schema: any) =>
  schema
    .indexes()
    .filter(([, options]: any) => options.unique)
    .map(([keys]: any) => keys);
const hasKeys = (schema: any, keys: Record<string, number>) =>
  uniqueKeys(schema).some((index: any) => JSON.stringify(index) === JSON.stringify(keys));

describe('financial record uniqueness constraints', () => {
  it('scopes provider entity and account IDs by provider environment', () => {
    expect(
      hasKeys(FinancialEntity.schema, { provider: 1, environment: 1, providerEntityId: 1 })
    ).toBe(true);
    expect(hasKeys(Wallet.schema, { provider: 1, environment: 1, providerAccountId: 1 })).toBe(
      true
    );
  });

  it('enforces one primary wallet for a legal entity, currency and purpose', () => {
    expect(hasKeys(Wallet.schema, { legalMerchantId: 1, currency: 1, purpose: 1 })).toBe(true);
  });

  it('uniquely scopes payment, transaction, commission, withdrawal and settlement references', () => {
    expect(hasKeys(PaymentAttempt.schema, { provider: 1, environment: 1, reference: 1 })).toBe(
      true
    );
    expect(
      hasKeys(PaymentAttempt.schema, { provider: 1, environment: 1, providerTransactionId: 1 })
    ).toBe(true);
    expect(
      hasKeys(WalletTransaction.schema, { provider: 1, environment: 1, providerTransactionId: 1 })
    ).toBe(true);
    expect(hasKeys(Commission.schema, { reference: 1 })).toBe(true);
    expect(hasKeys(Withdrawal.schema, { reference: 1 })).toBe(true);
    expect(
      hasKeys(Settlement.schema, { provider: 1, environment: 1, providerTransactionId: 1 })
    ).toBe(true);
    expect(PaymentAttempt.schema.path('providerDestinationId')?.options.select).toBe(false);
  });

  it('uniquely scopes details, destinations, beneficiaries, FX quotes and webhook identifiers', () => {
    expect(
      hasKeys(AccountDetails.schema, { provider: 1, environment: 1, providerDetailsId: 1 })
    ).toBe(true);
    expect(
      hasKeys(MerchantPaymentDestination.schema, {
        provider: 1,
        environment: 1,
        providerDestinationId: 1,
      })
    ).toBe(true);
    expect(
      hasKeys(Beneficiary.schema, { provider: 1, environment: 1, providerCounterpartyId: 1 })
    ).toBe(true);
    expect(hasKeys(FXQuote.schema, { provider: 1, environment: 1, providerQuoteId: 1 })).toBe(true);
    expect(hasKeys(InternationalTransfer.schema, { reference: 1 })).toBe(true);
    expect(hasKeys(InternationalTransfer.schema, { walletId: 1, requestKey: 1 })).toBe(true);
    expect(
      hasKeys(InternationalTransfer.schema, {
        provider: 1,
        environment: 1,
        providerTransactionId: 1,
      })
    ).toBe(true);
    expect(hasKeys(ProviderWebhookEvent.schema, { provider: 1, environment: 1, key: 1 })).toBe(
      true
    );
    expect(hasKeys(ProviderWebhookEvent.schema, { provider: 1, environment: 1, eventId: 1 })).toBe(
      true
    );
  });

  it('keeps store financial context and provider entity mappings unique per environment', () => {
    expect(
      hasKeys(MerchantFinancialContext.schema, { businessId: 1, provider: 1, environment: 1 })
    ).toBe(true);
    expect(
      hasKeys(MerchantFinancialContext.schema, {
        provider: 1,
        environment: 1,
        individualProviderEntityId: 1,
      })
    ).toBe(true);
    expect(
      hasKeys(MerchantFinancialContext.schema, {
        provider: 1,
        environment: 1,
        companyProviderEntityId: 1,
      })
    ).toBe(true);
  });
});
