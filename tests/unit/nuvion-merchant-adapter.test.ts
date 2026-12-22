describe('Nuvion merchant business adapters', () => {
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };

  afterEach(() => {
    jest.resetModules();
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
  });

  it('uses Nuvion category, individual business-context, and company entity endpoints', async () => {
    process.env.NUVION_ENV = 'sandbox';
    process.env.NUVION_SANDBOX_SECRET_KEY = 'sandbox-fixture';
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'success',
            data: { categories: [{ code: 'food', name: 'Food' }] },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'success',
            data: {
              entity: { id: 'individual-1', type: 'individual', status: 'approved', name: 'Aisha' },
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'success',
            data: {
              entity: {
                id: 'company-1',
                type: 'business',
                status: 'incomplete',
                name: 'Aisha Foods Ltd',
              },
            },
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'success',
            data: {
              entity: {
                id: 'company-1',
                type: 'business',
                status: 'incomplete',
                name: 'Aisha Foods Ltd',
              },
            },
          }),
          { status: 200 }
        )
      );
    global.fetch = fetcher as any;
    jest.resetModules();
    const nuvion = require('@/services/nuvion.service');

    await expect(nuvion.listNuvionBusinessCategories()).resolves.toEqual([
      { code: 'food', name: 'Food' },
    ]);
    await nuvion.updateNuvionIndividualEntity('individual-1', {
      business: {
        name: 'Aisha Shawarma',
        description: 'Food and refreshments',
        category_code: 'food',
        website: 'https://ura.com.ng/aisha',
      },
    });
    await nuvion.createNuvionBusinessEntity({ name: 'Aisha Foods Ltd' });
    await nuvion.updateNuvionBusinessEntity('company-1', { name: 'Aisha Foods Limited' });

    expect(String(fetcher.mock.calls[0][0])).toBe('https://api.nuvion.dev/business-categories');
    expect(fetcher.mock.calls[1][1].method).toBe('PATCH');
    expect(String(fetcher.mock.calls[1][0])).toBe(
      'https://api.nuvion.dev/individual-entities/individual-1'
    );
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      business: {
        name: 'Aisha Shawarma',
        description: 'Food and refreshments',
        category_code: 'food',
        website: 'https://ura.com.ng/aisha',
      },
    });
    expect(String(fetcher.mock.calls[2][0])).toBe('https://api.nuvion.dev/business-entities');
    expect(fetcher.mock.calls[3][1].method).toBe('PATCH');
    expect(String(fetcher.mock.calls[3][0])).toBe(
      'https://api.nuvion.dev/business-entities/company-1'
    );
  });

  it('accepts Nuvion business categories returned as a top-level data array', async () => {
    process.env.NUVION_ENV = 'production';
    process.env.NUVION_LIVE_SECRET_KEY = 'live-fixture';
    global.fetch = (async () =>
      new Response(
        JSON.stringify({
          status: 'success',
          message: 'Business categories retrieved successfully',
          data: [{ code: 'food_and_beverage', name: 'Food and Beverage' }],
        }),
        { status: 200 }
      )) as any;
    jest.resetModules();
    const nuvion = require('@/services/nuvion.service');

    await expect(nuvion.listNuvionBusinessCategories()).resolves.toEqual([
      { code: 'food_and_beverage', name: 'Food and Beverage' },
    ]);
  });

  it('sends one child-entity book-transfer commission request with the saved unique reference', async () => {
    process.env.NUVION_ENV = 'sandbox';
    process.env.NUVION_SANDBOX_SECRET_KEY = 'sandbox-fixture';
    let sent: any;
    const transfer = {
      id: 'commission-tx',
      account_id: 'merchant-account',
      entity_id: 'merchant-entity',
      amount: 15000,
      currency: 'NGN',
      status: 'pending',
      type: 'outflow',
      payment_type: 'book-transfer',
      unique_reference: 'ura-fee-order-1',
    };
    global.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ status: 'success', data: transfer }), { status: 201 });
    }) as any;
    jest.resetModules();
    const nuvion = require('@/services/nuvion.service');
    await expect(
      nuvion.createMerchantCommissionTransfer({
        entityId: 'merchant-entity',
        accountId: 'merchant-account',
        counterpartyId: 'ura-cp',
        paymentDetailId: 'ura-pd',
        amountKobo: 15000,
        reference: 'ura-fee-order-1',
      })
    ).resolves.toMatchObject(transfer);
    expect(sent).toEqual({
      entity_id: 'merchant-entity',
      account_id: 'merchant-account',
      counterparty_id: 'ura-cp',
      payment_detail_id: 'ura-pd',
      payment_type: 'book-transfer',
      currency: 'NGN',
      amount: 15000,
      unique_reference: 'ura-fee-order-1',
      narration: 'URA sales commission',
    });
  });

  it('requests a source-unit FX quote and attaches its ID to a source-currency transfer', async () => {
    process.env.NUVION_ENV = 'sandbox';
    process.env.NUVION_SANDBOX_SECRET_KEY = 'sandbox-fixture';
    const calls: Array<{ url: string; body: any }> = [];
    global.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const requestUrl = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url: requestUrl, body });
      if (requestUrl.endsWith('/fx-quotes'))
        return new Response(
          JSON.stringify({
            status: 'success',
            data: {
              id: 'fx1',
              from: 'NGN',
              to: 'GBP',
              amount_from: 100000,
              amount_to: 5200,
              rate: 0.052,
              quote: {
                status: 'active',
                expires_at: Date.now() + 120000,
                valid_for: 120,
                used_at: null,
                used_in_payment_id: null,
              },
            },
          }),
          { status: 201 }
        );
      return new Response(
        JSON.stringify({
          status: 'success',
          data: {
            id: 'tx1',
            entity_id: 'entity1',
            account_id: 'account1',
            counterparty_id: 'cp1',
            payment_detail_id: 'pd1',
            amount: 100000,
            currency: 'NGN',
            status: 'pending',
            type: 'outflow',
            payment_type: 'bank-transfer',
            unique_reference: 'ura-intl-1',
            applicable_fee: 100,
          },
        }),
        { status: 201 }
      );
    }) as any;
    jest.resetModules();
    const nuvion = require('@/services/nuvion.service');
    const quote = await nuvion.createNuvionFXQuote({
      entityId: 'entity1',
      accountId: 'account1',
      fromCurrency: 'NGN',
      toCurrency: 'GBP',
      amountFrom: 100000,
    });
    await nuvion.createBankTransfer({
      sourceAccountId: 'account1',
      entityId: 'entity1',
      counterpartyId: 'cp1',
      paymentDetailId: 'pd1',
      amountMinor: quote.amount_from,
      currency: quote.from,
      narration: 'URA international transfer',
      uniqueReference: 'ura-intl-1',
      fxQuoteId: quote.id,
    });
    expect(calls[0]).toMatchObject({
      url: 'https://api.nuvion.dev/fx-quotes',
      body: {
        entity_id: 'entity1',
        account_id: 'account1',
        from_currency: 'NGN',
        to_currency: 'GBP',
        amount_from: 100000,
      },
    });
    expect(calls[1]).toMatchObject({
      url: 'https://api.nuvion.dev/transfers',
      body: {
        entity_id: 'entity1',
        account_id: 'account1',
        counterparty_id: 'cp1',
        payment_detail_id: 'pd1',
        amount: 100000,
        currency: 'NGN',
        fx_quote_id: 'fx1',
        unique_reference: 'ura-intl-1',
        payment_type: 'bank-transfer',
      },
    });
  });
});
