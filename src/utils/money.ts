const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'VND', 'XAF', 'XOF', 'CLP']);

export function minorUnitScale(currency: string): number {
  return ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase()) ? 1 : 100;
}

export function toMinorUnits(amountMajor: number, currency = 'NGN'): number {
  const value = Number(amountMajor);
  if (!Number.isFinite(value) || value < 0)
    throw new Error('Money amount must be a finite non-negative number.');
  const minor = Math.round(value * minorUnitScale(currency));
  if (!Number.isSafeInteger(minor)) throw new Error('Money amount exceeds the safe integer range.');
  return minor;
}

export function fromMinorUnits(amountMinor: number, currency = 'NGN'): number {
  if (!Number.isSafeInteger(amountMinor))
    throw new Error('Minor-unit amount must be a safe integer.');
  return amountMinor / minorUnitScale(currency);
}

export function calculateFeeMinor(amountMinor: number, feeBps: number): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0)
    throw new Error('Amount must be a non-negative integer in minor units.');
  if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 10000)
    throw new Error('Fee basis points are invalid.');
  return Math.round((amountMinor * feeBps) / 10000);
}

/** Commission rounding defined by URA in integer kobo. */
export function calculateCommercialCommissionKobo(grossAmountKobo: number, feeBps = 150): number {
  if (!Number.isSafeInteger(grossAmountKobo) || grossAmountKobo <= 0)
    throw new Error('Gross sale must be a safe positive integer in kobo.');
  if (!Number.isSafeInteger(feeBps) || feeBps <= 0 || feeBps > 10000)
    throw new Error('Commission basis points must be a safe positive integer from 1 to 10000.');
  const fee = Number((BigInt(grossAmountKobo) * BigInt(feeBps) + 5000n) / 10000n);
  if (!Number.isSafeInteger(fee) || fee < 0 || fee > grossAmountKobo)
    throw new Error('Calculated commission is outside the safe sale range.');
  return fee;
}

export function configuredPlatformFeeBps(): number {
  const configuredBps = Number(process.env.URA_PLATFORM_FEE_BPS);
  if (
    process.env.URA_PLATFORM_FEE_BPS !== undefined &&
    process.env.URA_PLATFORM_FEE_BPS.trim() !== ''
  ) {
    return Number.isSafeInteger(configuredBps) && configuredBps >= 0 && configuredBps <= 10000
      ? configuredBps
      : 150;
  }
  const legacyPercent = Number(process.env.PLATFORM_FEE_PERCENT);
  return Number.isFinite(legacyPercent) && legacyPercent >= 0 && legacyPercent <= 100
    ? Math.round(legacyPercent * 100)
    : 150;
}
