export type FinancialFeature =
  | 'walletOnboarding'
  | 'companyOnboarding'
  | 'personalMerchantSales'
  | 'nuvionCollections'
  | 'automaticCommission'
  | 'withdrawals'
  | 'internationalTransfers'
  | 'flutterwaveCollections';

const names: Record<FinancialFeature, string> = {
  walletOnboarding: 'ENABLE_WALLET_ONBOARDING',
  companyOnboarding: 'ENABLE_NUVION_COMPANY_ONBOARDING',
  personalMerchantSales: 'ENABLE_PERSONAL_MERCHANT_SALES',
  nuvionCollections: 'ENABLE_NUVION_COLLECTIONS',
  automaticCommission: 'ENABLE_AUTOMATIC_COMMISSION',
  withdrawals: 'ENABLE_WITHDRAWALS',
  internationalTransfers: 'ENABLE_INTERNATIONAL_TRANSFERS',
  flutterwaveCollections: 'ENABLE_FLUTTERWAVE_COLLECTIONS',
};

/** Financial routes fail closed; only the exact string "true" enables them. */
export function isFinancialFeatureEnabled(feature: FinancialFeature): boolean {
  return process.env[names[feature]] === 'true';
}

export function effectivePlatformFeeBps(configuredBps: number): number {
  return isFinancialFeatureEnabled('automaticCommission') ? configuredBps : 0;
}
