import {
  effectivePlatformFeeBps,
  isFinancialFeatureEnabled,
} from '@/services/financial-flags.service';

describe('financial feature flags', () => {
  const original = { ...process.env };
  afterEach(() => {
    for (const name of [
      'ENABLE_WALLET_ONBOARDING',
      'ENABLE_PERSONAL_MERCHANT_SALES',
      'ENABLE_NUVION_COLLECTIONS',
      'ENABLE_AUTOMATIC_COMMISSION',
      'ENABLE_WITHDRAWALS',
      'ENABLE_INTERNATIONAL_TRANSFERS',
      'ENABLE_FLUTTERWAVE_COLLECTIONS',
    ]) {
      if (original[name] === undefined) delete process.env[name];
      else process.env[name] = original[name];
    }
  });

  it('fails closed and evaluates each capability independently', () => {
    for (const key of [
      'ENABLE_WALLET_ONBOARDING',
      'ENABLE_PERSONAL_MERCHANT_SALES',
      'ENABLE_NUVION_COLLECTIONS',
      'ENABLE_AUTOMATIC_COMMISSION',
      'ENABLE_WITHDRAWALS',
      'ENABLE_INTERNATIONAL_TRANSFERS',
      'ENABLE_FLUTTERWAVE_COLLECTIONS',
    ])
      delete process.env[key];
    expect(isFinancialFeatureEnabled('walletOnboarding')).toBe(false);
    process.env.ENABLE_WITHDRAWALS = 'true';
    expect(isFinancialFeatureEnabled('withdrawals')).toBe(true);
    expect(isFinancialFeatureEnabled('walletOnboarding')).toBe(false);
  });

  it('keeps commission at zero until automatic commission is enabled', () => {
    process.env.ENABLE_AUTOMATIC_COMMISSION = 'false';
    expect(effectivePlatformFeeBps(150)).toBe(0);
    process.env.ENABLE_AUTOMATIC_COMMISSION = 'true';
    expect(effectivePlatformFeeBps(150)).toBe(150);
  });
});
