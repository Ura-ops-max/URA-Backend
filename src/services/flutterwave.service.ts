import { isFinancialFeatureEnabled } from '@/services/financial-flags.service';

export interface FlutterwaveCheckoutInput {
  txRef: string;
  amountKobo: number;
  email: string;
  name?: string;
  phone?: string;
  redirectUrl: string;
  storeName: string;
  orderId: string;
  subaccountId: string;
  platformChargeKobo: number;
}

export interface FlutterwaveVerificationInput {
  transactionId: string;
  txRef: string;
  expectedAmountKobo: number;
  currency: 'NGN';
  expectedAccountId: string;
  environment?: 'sandbox' | 'production';
}

export type FlutterwaveVerification =
  | { result: 'confirmed'; transactionId: string; amountKobo: number; currency: 'NGN' }
  | {
      result: 'review';
      reason: 'amount_mismatch' | 'reference_mismatch' | 'currency_mismatch' | 'account_mismatch';
    }
  | { result: 'failed' };

type FetchLike = typeof fetch;

const apiUrl = 'https://api.flutterwave.com/v3';
const activeEnvironment = (): 'sandbox' | 'production' =>
  ['production', 'live'].includes(
    String(process.env.FLUTTERWAVE_ENVIRONMENT || process.env.FLW_ENVIRONMENT || '').toLowerCase()
  )
    ? 'production'
    : 'sandbox';
const secret = (environment = activeEnvironment()) => {
  const configured =
    environment === 'sandbox'
      ? process.env.FLW_SANDBOX_SECRET_KEY || process.env.FLUTTERWAVE_SANDBOX_SECRET_KEY
      : process.env.FLW_LIVE_SECRET_KEY ||
        process.env.FLUTTERWAVE_PRODUCTION_SECRET_KEY ||
        process.env.FLUTTERWAVE_LIVE_SECRET_KEY ||
        '';
  const clean = String(configured || '').trim();
  if (clean) return clean;
  return environment === activeEnvironment()
    ? (process.env.FLUTTERWAVE_SECRET_KEY || '').trim()
    : '';
};
export const flutterwaveAccountId = (environment = activeEnvironment()) => {
  const configured =
    environment === 'sandbox'
      ? process.env.FLW_SANDBOX_ACCOUNT_ID || process.env.FLUTTERWAVE_SANDBOX_ACCOUNT_ID
      : process.env.FLW_LIVE_ACCOUNT_ID ||
        process.env.FLUTTERWAVE_PRODUCTION_ACCOUNT_ID ||
        process.env.FLUTTERWAVE_LIVE_ACCOUNT_ID ||
        '';
  if (String(configured || '').trim()) return String(configured).trim();
  return environment === activeEnvironment()
    ? (process.env.FLUTTERWAVE_ACCOUNT_ID || '').trim()
    : '';
};
export const flutterwaveEnvironment = activeEnvironment;

export interface FlutterwaveBank {
  code: string;
  name: string;
}
export interface FlutterwaveResolvedAccount {
  accountNumber: string;
  accountName: string;
}
export interface FlutterwaveSubaccount {
  id: string;
  bankName: string;
  fullName: string;
}

export function isFlutterwaveMerchantSetupEnabled(): boolean {
  return process.env.FLUTTERWAVE_MERCHANT_SETUP_ENABLED === 'true' && Boolean(secret());
}

export function isFlutterwaveCheckoutEnabled(): boolean {
  return (
    process.env.PUBLIC_CHECKOUT_ENABLED === 'true' &&
    process.env.PUBLIC_FLUTTERWAVE_ENABLED === 'true' &&
    isFinancialFeatureEnabled('flutterwaveCollections') &&
    process.env.FLUTTERWAVE_SETTLEMENT_APPROVED === 'true' &&
    Boolean(secret()) &&
    Boolean(flutterwaveAccountId())
  );
}

export function isFlutterwaveStoreRouteEnabled(business: {
  checkout?: {
    flutterwave?: {
      status?: string;
      subaccountId?: string;
      approvedAt?: Date;
      termsVersion?: string;
    };
  };
}): boolean {
  const route = business.checkout?.flutterwave;
  return (
    isFlutterwaveCheckoutEnabled() &&
    route?.status === 'active' &&
    Boolean(route.subaccountId && route.approvedAt && route.termsVersion)
  );
}

const FLUTTERWAVE_TIMEOUT_MS = 9_000;

async function requestJson(url: string, init: RequestInit, fetcher: FetchLike) {
  const maxAttempts = init.method === 'GET' ? 2 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FLUTTERWAVE_TIMEOUT_MS);
    try {
      const response = await fetcher(url, {
        ...init,
        signal: controller.signal,
        headers: { Accept: 'application/json', ...init.headers },
      });
      if (!response.ok) {
        if (init.method === 'GET' && response.status >= 500 && attempt + 1 < maxAttempts) continue;
        throw new Error(
          response.status === 401 || response.status === 403
            ? 'Flutterwave credentials were rejected. Check the selected environment key.'
            : `Flutterwave request failed (${response.status}).`
        );
      }
      const payload = await response.json().catch(() => null);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        throw new Error('Flutterwave returned an invalid response.');
      return payload as Record<string, any>;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('Flutterwave')) throw error;
      if (controller.signal.aborted && attempt + 1 >= maxAttempts)
        throw new Error('Flutterwave request timed out. Please retry.');
      if (init.method === 'GET' && attempt + 1 < maxAttempts) continue;
      if (controller.signal.aborted)
        throw new Error('Flutterwave request timed out. Please retry.');
      throw new Error('Could not reach Flutterwave. Please retry.');
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Could not reach Flutterwave. Please retry.');
}

function requireMerchantSetup() {
  if (!isFlutterwaveMerchantSetupEnabled())
    throw new Error('Flutterwave merchant setup is disabled');
}

export async function listFlutterwaveBanks(fetcher: FetchLike = fetch): Promise<FlutterwaveBank[]> {
  requireMerchantSetup();
  const result = await requestJson(
    `${apiUrl}/banks/NG?include_provider_type=1`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${secret()}` },
    },
    fetcher
  );
  if (result.status !== 'success' || !Array.isArray(result.data))
    throw new Error('Flutterwave bank list is unavailable');
  return result.data
    .filter((bank: any) => typeof bank?.code === 'string' && typeof bank?.name === 'string')
    .map((bank: any) => ({ code: bank.code.trim(), name: bank.name.trim() }))
    .filter((bank: FlutterwaveBank) => bank.code && bank.name);
}

export async function resolveFlutterwaveBankAccount(
  accountBank: string,
  accountNumber: string,
  fetcher: FetchLike = fetch
): Promise<FlutterwaveResolvedAccount> {
  requireMerchantSetup();
  if (!/^\d{10}$/.test(accountNumber) || !/^[A-Za-z0-9_-]{2,10}$/.test(accountBank)) {
    throw new Error('A valid Nigerian bank and 10 digit account number are required');
  }
  const result = await requestJson(
    `${apiUrl}/accounts/resolve`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_number: accountNumber, account_bank: accountBank }),
    },
    fetcher
  );
  const accountName = String(result?.data?.account_name || '').trim();
  if (result.status !== 'success' || !accountName)
    throw new Error('Flutterwave could not resolve this account');
  return { accountNumber, accountName };
}

export async function findFlutterwaveSubaccount(
  accountBank: string,
  accountNumber: string,
  businessName: string,
  fetcher: FetchLike = fetch
): Promise<FlutterwaveSubaccount | null> {
  requireMerchantSetup();
  const params = new URLSearchParams({
    account_bank: accountBank,
    account_number: accountNumber,
    page: '1',
  });
  const result = await requestJson(
    `${apiUrl}/subaccounts?${params}`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${secret()}` },
    },
    fetcher
  );
  const row = Array.isArray(result?.data)
    ? result.data.find(
        (item: any) =>
          String(item?.account_number) === accountNumber &&
          String(item?.account_bank) === accountBank &&
          String(item?.business_name || item?.full_name)
            .trim()
            .toLowerCase() === businessName.trim().toLowerCase()
      )
    : null;
  if (!row) return null;
  const id = String(row.subaccount_id || '');
  if (!id) throw new Error('Existing Flutterwave subaccount has no split ID');
  return {
    id,
    bankName: String(row.bank_name || ''),
    fullName: String(row.full_name || row.business_name || ''),
  };
}

export async function createFlutterwaveSubaccount(
  input: {
    accountBank: string;
    accountNumber: string;
    businessName: string;
    businessEmail: string;
    businessMobile: string;
  },
  fetcher: FetchLike = fetch
): Promise<FlutterwaveSubaccount> {
  requireMerchantSetup();
  const result = await requestJson(
    `${apiUrl}/subaccounts`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account_bank: input.accountBank,
        account_number: input.accountNumber,
        business_name: input.businessName,
        business_email: input.businessEmail,
        business_mobile: input.businessMobile,
        country: 'NG',
        // No default commission: each checkout supplies its reviewed flat URA
        // fee. If that override is absent, the seller should receive the full
        // transaction rather than an undocumented percentage.
        split_type: 'percentage',
        split_value: 0,
      }),
    },
    fetcher
  );
  const row = result?.data;
  const id = String(row?.subaccount_id || '');
  if (result.status !== 'success' || !id)
    throw new Error('Flutterwave did not create a merchant subaccount');
  return {
    id,
    bankName: String(row.bank_name || ''),
    fullName: String(row.full_name || input.businessName),
  };
}

export async function createFlutterwaveCheckout(
  input: FlutterwaveCheckoutInput,
  fetcher: FetchLike = fetch
): Promise<{ link: string; txRef: string }> {
  if (!isFlutterwaveCheckoutEnabled()) throw new Error('Flutterwave checkout is disabled');
  if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0) {
    throw new Error('Flutterwave amount must be a positive integer number of kobo');
  }
  if (!input.email || !input.email.includes('@'))
    throw new Error('A valid customer email is required');
  if (
    !Number.isSafeInteger(input.amountKobo) ||
    input.amountKobo <= 0 ||
    !input.subaccountId ||
    !Number.isSafeInteger(input.platformChargeKobo) ||
    input.platformChargeKobo < 0 ||
    input.platformChargeKobo >= input.amountKobo
  ) {
    throw new Error('An approved merchant split is required for Flutterwave checkout');
  }
  const redirect = new URL(input.redirectUrl);
  const frontendOrigin = new URL(process.env.FRONTEND_URL || 'http://localhost:5173').origin;
  if (redirect.origin !== frontendOrigin || redirect.pathname !== '/payments/complete') {
    throw new Error('Flutterwave redirect URL is not an approved URA callback');
  }

  const result = await requestJson(
    `${apiUrl}/payments`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tx_ref: input.txRef,
        amount: (input.amountKobo / 100).toFixed(2),
        currency: 'NGN',
        redirect_url: input.redirectUrl,
        customer: {
          email: input.email,
          ...(input.name ? { name: input.name } : {}),
          ...(input.phone ? { phonenumber: input.phone } : {}),
        },
        payment_options: 'card',
        session_duration: 30,
        subaccounts: [
          {
            id: input.subaccountId,
            // `flat` allocates this commission to URA's main account and sends
            // the remainder to the seller subaccount. `flat_subaccount` reverses
            // that direction and would route the platform fee to the seller.
            transaction_charge_type: 'flat',
            transaction_charge: input.platformChargeKobo / 100,
          },
        ],
        meta: { order_id: input.orderId },
        customizations: {
          title: input.storeName.slice(0, 35),
          description: `Order ${input.txRef}`,
        },
      }),
    },
    fetcher
  );
  const link = result?.data?.link;
  if (result.status !== 'success' || typeof link !== 'string') {
    throw new Error('Flutterwave did not return a hosted checkout link');
  }
  const parsed = new URL(link);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'checkout.flutterwave.com') {
    throw new Error('Flutterwave returned an untrusted checkout link');
  }
  return { link, txRef: input.txRef };
}

export async function verifyFlutterwaveTransaction(
  input: FlutterwaveVerificationInput,
  fetcher: FetchLike = fetch
): Promise<FlutterwaveVerification> {
  const verificationSecret = secret(input.environment);
  if (!verificationSecret)
    throw new Error('Flutterwave verification is not configured for this attempt environment');
  if (!/^\d+$/.test(input.transactionId)) return { result: 'failed' };
  const result = await requestJson(
    `${apiUrl}/transactions/${encodeURIComponent(input.transactionId)}/verify`,
    { method: 'GET', headers: { Authorization: `Bearer ${verificationSecret}` } },
    fetcher
  );
  const tx = result?.data;
  if (result.status !== 'success' || !tx || tx.status !== 'successful') return { result: 'failed' };
  if (String(tx.tx_ref) !== input.txRef) return { result: 'review', reason: 'reference_mismatch' };
  if (String(tx.currency) !== input.currency)
    return { result: 'review', reason: 'currency_mismatch' };
  if (String(tx.account_id) !== input.expectedAccountId)
    return { result: 'review', reason: 'account_mismatch' };
  const chargedKobo = Math.round(Number(tx.amount) * 100);
  if (!Number.isSafeInteger(chargedKobo) || chargedKobo !== input.expectedAmountKobo) {
    return { result: 'review', reason: 'amount_mismatch' };
  }
  return {
    result: 'confirmed',
    transactionId: String(tx.id),
    amountKobo: chargedKobo,
    currency: 'NGN',
  };
}
