import {
  createFlutterwaveCheckout,
  createFlutterwaveSubaccount,
  findFlutterwaveSubaccount,
  isFlutterwaveCheckoutEnabled,
  isFlutterwaveMerchantSetupEnabled,
  isFlutterwaveStoreRouteEnabled,
  listFlutterwaveBanks,
  resolveFlutterwaveBankAccount,
  verifyFlutterwaveTransaction,
} from '@/services/flutterwave.service';

const original = { ...process.env };

afterEach(() => {
  for (const key of ['ENABLE_FLUTTERWAVE_COLLECTIONS', 'PUBLIC_CHECKOUT_ENABLED', 'PUBLIC_FLUTTERWAVE_ENABLED', 'FLUTTERWAVE_SETTLEMENT_APPROVED', 'FLUTTERWAVE_SECRET_KEY', 'FLUTTERWAVE_ACCOUNT_ID', 'FLUTTERWAVE_SANDBOX_SECRET_KEY', 'FLUTTERWAVE_PRODUCTION_SECRET_KEY', 'FLUTTERWAVE_SANDBOX_ACCOUNT_ID', 'FLUTTERWAVE_PRODUCTION_ACCOUNT_ID', 'FLW_SANDBOX_SECRET_KEY', 'FLW_LIVE_SECRET_KEY', 'FLW_SANDBOX_ACCOUNT_ID', 'FLW_LIVE_ACCOUNT_ID', 'FLUTTERWAVE_ENVIRONMENT', 'FLW_ENVIRONMENT', 'FLUTTERWAVE_MERCHANT_SETUP_ENABLED', 'FRONTEND_URL']) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

const enableFixture = () => {
  process.env.FLUTTERWAVE_ENVIRONMENT = 'sandbox';
  delete process.env.FLW_ENVIRONMENT;
  delete process.env.FLW_SANDBOX_SECRET_KEY;
  delete process.env.FLUTTERWAVE_SANDBOX_SECRET_KEY;
  process.env.ENABLE_FLUTTERWAVE_COLLECTIONS = 'true';
  process.env.PUBLIC_CHECKOUT_ENABLED = 'true';
  process.env.PUBLIC_FLUTTERWAVE_ENABLED = 'true';
  process.env.FLUTTERWAVE_SETTLEMENT_APPROVED = 'true';
  process.env.FLUTTERWAVE_SECRET_KEY = 'sandbox-fixture-secret';
  process.env.FLUTTERWAVE_ACCOUNT_ID = 'merchant-test';
  process.env.FRONTEND_URL = 'https://ura.example.test';
};

describe('Flutterwave Standard v3 adapter', () => {
  const enableMerchantSetupFixture = () => {
    process.env.FLUTTERWAVE_ENVIRONMENT = 'sandbox';
    delete process.env.FLW_ENVIRONMENT;
    delete process.env.FLW_SANDBOX_SECRET_KEY;
    delete process.env.FLUTTERWAVE_SANDBOX_SECRET_KEY;
    process.env.FLUTTERWAVE_MERCHANT_SETUP_ENABLED = 'true';
    process.env.FLUTTERWAVE_SECRET_KEY = 'sandbox-fixture-secret';
  };

  it('stays disabled unless settlement approval and sandbox configuration are explicit', () => {
    delete process.env.PUBLIC_CHECKOUT_ENABLED;
    delete process.env.PUBLIC_FLUTTERWAVE_ENABLED;
    delete process.env.FLUTTERWAVE_SETTLEMENT_APPROVED;
    delete process.env.ENABLE_FLUTTERWAVE_COLLECTIONS;
    delete process.env.FLUTTERWAVE_SECRET_KEY;
    expect(isFlutterwaveCheckoutEnabled()).toBe(false);
  });

  it('keeps merchant bank setup off unless the separate setup switch and secret exist', () => {
    delete process.env.FLW_SANDBOX_SECRET_KEY;
    delete process.env.FLW_LIVE_SECRET_KEY;
    delete process.env.FLUTTERWAVE_SANDBOX_SECRET_KEY;
    delete process.env.FLUTTERWAVE_PRODUCTION_SECRET_KEY;
    process.env.FLUTTERWAVE_ENVIRONMENT = 'sandbox';
    delete process.env.FLUTTERWAVE_MERCHANT_SETUP_ENABLED;
    process.env.FLUTTERWAVE_SECRET_KEY = 'sandbox-fixture-secret';
    expect(isFlutterwaveMerchantSetupEnabled()).toBe(false);
    process.env.FLUTTERWAVE_MERCHANT_SETUP_ENABLED = 'true';
    expect(isFlutterwaveMerchantSetupEnabled()).toBe(true);
    delete process.env.FLUTTERWAVE_SECRET_KEY;
    expect(isFlutterwaveMerchantSetupEnabled()).toBe(false);
  });

  it('creates a hosted card checkout with an NGN amount converted from integer kobo', async () => {
    enableFixture();
    let sent: any;
    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ status: 'success', data: { link: 'https://checkout.flutterwave.com/v3/hosted/pay/fixture' } }), { status: 200 });
    }) as typeof fetch;
    const checkout = await createFlutterwaveCheckout({
      txRef: 'URA-order-attempt-1', amountKobo: 1000000, email: 'buyer@example.test',
      redirectUrl: 'https://ura.example.test/payments/complete', storeName: 'Test Store', orderId: 'order-id',
      subaccountId: 'approved-seller-test', platformChargeKobo: 15000,
    }, fetcher);

    expect(sent.amount).toBe('10000.00');
    expect(sent.currency).toBe('NGN');
    expect(sent.tx_ref).toBe('URA-order-attempt-1');
    expect(sent.payment_options).toBe('card');
    expect(sent.session_duration).toBe(30);
    expect(sent.subaccounts).toEqual([{ id: 'approved-seller-test', transaction_charge_type: 'flat', transaction_charge: 150 }]);
    expect(checkout.txRef).toBe('URA-order-attempt-1');
  });

  it('requires a store-specific approved subaccount and reviewed terms', () => {
    enableFixture();
    const approvedAt = new Date();
    expect(isFlutterwaveStoreRouteEnabled({ checkout: { flutterwave: { status: 'active', subaccountId: 'seller', approvedAt, termsVersion: 'v1' } } })).toBe(true);
    expect(isFlutterwaveStoreRouteEnabled({ checkout: { flutterwave: { status: 'active', approvedAt, termsVersion: 'v1' } } })).toBe(false);
    expect(isFlutterwaveStoreRouteEnabled({ checkout: { flutterwave: { status: 'under_review', subaccountId: 'seller', approvedAt, termsVersion: 'v1' } } })).toBe(false);
  });

  it('confirms only an exact successful amount, currency, and transaction reference', async () => {
    process.env.FLUTTERWAVE_SECRET_KEY = 'sandbox-fixture-secret';
    const fetcher = (async () => new Response(JSON.stringify({
      status: 'success', data: { id: 731, status: 'successful', tx_ref: 'URA-attempt-1', amount: 11500, currency: 'NGN', account_id: 'merchant-test' },
    }), { status: 200 })) as typeof fetch;
    await expect(verifyFlutterwaveTransaction({ transactionId: '731', txRef: 'URA-attempt-1', expectedAmountKobo: 1150000, currency: 'NGN', expectedAccountId: 'merchant-test' }, fetcher))
      .resolves.toMatchObject({ result: 'confirmed', transactionId: '731', amountKobo: 1150000 });
    await expect(verifyFlutterwaveTransaction({ transactionId: '731', txRef: 'URA-attempt-1', expectedAmountKobo: 1150001, currency: 'NGN', expectedAccountId: 'merchant-test' }, fetcher))
      .resolves.toEqual({ result: 'review', reason: 'amount_mismatch' });
  });

  it('verifies an in-flight sandbox attempt with its sandbox key after production is selected', async () => {
    process.env.FLUTTERWAVE_ENVIRONMENT = 'production';
    process.env.FLUTTERWAVE_SECRET_KEY = 'production-current-key';
    process.env.FLUTTERWAVE_SANDBOX_SECRET_KEY = 'sandbox-attempt-key';
    let authorization = '';
    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      authorization = String((init?.headers as Record<string, string>)?.Authorization || '');
      return new Response(JSON.stringify({ status: 'success', data: { id: 731, status: 'successful', tx_ref: 'URA-old-attempt', amount: 11500, currency: 'NGN', account_id: 'sandbox-account' } }), { status: 200 });
    }) as typeof fetch;
    await expect(verifyFlutterwaveTransaction({ transactionId: '731', txRef: 'URA-old-attempt', expectedAmountKobo: 1150000, currency: 'NGN', expectedAccountId: 'sandbox-account', environment: 'sandbox' }, fetcher))
      .resolves.toMatchObject({ result: 'confirmed' });
    expect(authorization).toBe('Bearer sandbox-attempt-key');
  });

  it('lists Nigerian banks and resolves an account using server credentials', async () => {
    enableMerchantSetupFixture();
    process.env.FLW_SANDBOX_SECRET_KEY = '';
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), ...(init ? { init } : {}) });
      if (String(url).includes('/banks/NG')) {
        return new Response(JSON.stringify({ status: 'success', data: [{ code: '044', name: 'Access Bank' }, { code: 44, name: 'ignored' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: 'success', data: { account_number: '0123456789', account_name: 'Test Seller' } }), { status: 200 });
    }) as typeof fetch;

    await expect(listFlutterwaveBanks(fetcher)).resolves.toEqual([{ code: '044', name: 'Access Bank' }]);
    await expect(resolveFlutterwaveBankAccount('044', '0123456789', fetcher)).resolves.toEqual({ accountNumber: '0123456789', accountName: 'Test Seller' });
    expect(calls[1].url).toBe('https://api.flutterwave.com/v3/accounts/resolve');
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ account_number: '0123456789', account_bank: '044' });
    expect((calls[1].init?.headers as Record<string, string>).Authorization).toBe('Bearer sandbox-fixture-secret');
  });

  it('accepts FLW environment credential aliases while keeping sandbox and live keys separate', async () => {
    enableMerchantSetupFixture();
    process.env.FLW_ENVIRONMENT = 'sandbox';
    process.env.FLW_SANDBOX_SECRET_KEY = 'new-sandbox-key';
    process.env.FLW_LIVE_SECRET_KEY = 'new-live-key';
    process.env.FLW_SANDBOX_ACCOUNT_ID = 'sandbox-account';
    process.env.FLW_LIVE_ACCOUNT_ID = 'live-account';
    process.env.FLUTTERWAVE_SECRET_KEY = '';
    let authorization = '';
    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      authorization = String((init?.headers as Record<string, string>)?.Authorization || '');
      return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 });
    }) as typeof fetch;
    await expect(listFlutterwaveBanks(fetcher)).resolves.toEqual([]);
    expect(authorization).toBe('Bearer new-sandbox-key');
  });

  it('retries a transient idempotent lookup but never retries subaccount creation', async () => {
    enableMerchantSetupFixture();
    let reads = 0;
    const listFetcher = (async () => {
      reads += 1;
      return reads === 1
        ? new Response('{}', { status: 503 })
        : new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200 });
    }) as typeof fetch;
    await expect(listFlutterwaveBanks(listFetcher)).resolves.toEqual([]);
    expect(reads).toBe(2);

    let writes = 0;
    const createFetcher = (async () => {
      writes += 1;
      return new Response('{}', { status: 503 });
    }) as typeof fetch;
    await expect(createFlutterwaveSubaccount({ accountBank: '044', accountNumber: '0123456789', businessName: 'Test Store', businessEmail: 'store@example.test', businessMobile: '08000000000' }, createFetcher)).rejects.toThrow('Flutterwave request failed (503).');
    expect(writes).toBe(1);
  });

  it('reuses a matching subaccount or creates one with no default platform commission', async () => {
    enableMerchantSetupFixture();
    let createBody: any;
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/subaccounts?')) {
        return new Response(JSON.stringify({ status: 'success', data: [{ account_number: '0123456789', account_bank: '044', business_name: 'Test Store', subaccount_id: 'RS-existing', bank_name: 'Access Bank' }] }), { status: 200 });
      }
      createBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ status: 'success', data: { subaccount_id: 'RS-created', bank_name: 'Access Bank', full_name: 'Test Store' } }), { status: 200 });
    }) as typeof fetch;

    await expect(findFlutterwaveSubaccount('044', '0123456789', 'Test Store', fetcher)).resolves.toEqual({ id: 'RS-existing', bankName: 'Access Bank', fullName: 'Test Store' });
    await expect(createFlutterwaveSubaccount({ accountBank: '044', accountNumber: '0123456789', businessName: 'Test Store', businessEmail: 'store@example.test', businessMobile: '08000000000' }, fetcher)).resolves.toMatchObject({ id: 'RS-created' });
    expect(createBody).toMatchObject({ account_bank: '044', account_number: '0123456789', country: 'NG', split_type: 'percentage', split_value: 0 });
  });
});
