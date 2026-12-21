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
  merchantChargeKobo: number;
}

export interface FlutterwaveVerificationInput {
  transactionId: string;
  txRef: string;
  expectedAmountKobo: number;
  currency: 'NGN';
  expectedAccountId: string;
}

export type FlutterwaveVerification =
  | { result: 'confirmed'; transactionId: string; amountKobo: number; currency: 'NGN' }
  | { result: 'review'; reason: 'amount_mismatch' | 'reference_mismatch' | 'currency_mismatch' | 'account_mismatch' }
  | { result: 'failed' };

type FetchLike = typeof fetch;

const apiUrl = 'https://api.flutterwave.com/v3';
const secret = () => (process.env.FLUTTERWAVE_SECRET_KEY || '').trim();

export function isFlutterwaveCheckoutEnabled(): boolean {
  return (
    process.env.PUBLIC_CHECKOUT_ENABLED === 'true' &&
    process.env.PUBLIC_FLUTTERWAVE_ENABLED === 'true' &&
    process.env.FLUTTERWAVE_SETTLEMENT_APPROVED === 'true' &&
    Boolean(secret()) &&
    Boolean((process.env.FLUTTERWAVE_ACCOUNT_ID || '').trim())
  );
}

export function isFlutterwaveStoreRouteEnabled(business: {
  checkout?: { flutterwave?: { status?: string; subaccountId?: string; approvedAt?: Date; termsVersion?: string } };
}): boolean {
  const route = business.checkout?.flutterwave;
  return isFlutterwaveCheckoutEnabled() && route?.status === 'active' &&
    Boolean(route.subaccountId && route.approvedAt && route.termsVersion);
}

async function requestJson(url: string, init: RequestInit, fetcher: FetchLike) {
  const response = await fetcher(url, init);
  if (!response.ok) throw new Error(`Flutterwave request failed (${response.status})`);
  return (await response.json()) as Record<string, any>;
}

export async function createFlutterwaveCheckout(
  input: FlutterwaveCheckoutInput,
  fetcher: FetchLike = fetch
): Promise<{ link: string; txRef: string }> {
  if (!isFlutterwaveCheckoutEnabled()) throw new Error('Flutterwave checkout is disabled');
  if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0) {
    throw new Error('Flutterwave amount must be a positive integer number of kobo');
  }
  if (!input.email || !input.email.includes('@')) throw new Error('A valid customer email is required');
  if (!input.subaccountId || !Number.isSafeInteger(input.merchantChargeKobo) || input.merchantChargeKobo < 0 || input.merchantChargeKobo >= input.amountKobo) {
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
        customer: { email: input.email, ...(input.name ? { name: input.name } : {}), ...(input.phone ? { phonenumber: input.phone } : {}) },
        payment_options: 'card',
        session_duration: 30,
        subaccounts: [{
          id: input.subaccountId,
          transaction_charge_type: 'flat_subaccount',
          transaction_charge: input.merchantChargeKobo / 100,
        }],
        meta: { order_id: input.orderId },
        customizations: { title: input.storeName.slice(0, 35), description: `Order ${input.txRef}` },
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
  if (!secret()) throw new Error('Flutterwave verification is not configured');
  if (!/^\d+$/.test(input.transactionId)) return { result: 'failed' };
  const result = await requestJson(
    `${apiUrl}/transactions/${encodeURIComponent(input.transactionId)}/verify`,
    { method: 'GET', headers: { Authorization: `Bearer ${secret()}` } },
    fetcher
  );
  const tx = result?.data;
  if (result.status !== 'success' || !tx || tx.status !== 'successful') return { result: 'failed' };
  if (String(tx.tx_ref) !== input.txRef) return { result: 'review', reason: 'reference_mismatch' };
  if (String(tx.currency) !== input.currency) return { result: 'review', reason: 'currency_mismatch' };
  if (String(tx.account_id) !== input.expectedAccountId) return { result: 'review', reason: 'account_mismatch' };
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
