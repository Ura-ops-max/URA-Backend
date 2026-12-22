import Order from '@/models/order-model';
import { isShareableNuvionNgnDetails, isVerifiedNuvionInflow } from '@/services/nuvion-jobs.service';
import { findOrderForInflow } from '@/services/payment-sync.service';
import { getNuvionWebhookSecret, nuvionEnvironment } from '@/services/nuvion.service';

describe('Nuvion incoming transfer matching', () => {
  const originalReferenceGate = process.env.NUVION_ORDER_REFERENCE_MATCHING_ENABLED;
  const originalEnvironment = process.env.NUVION_ENVIRONMENT;
  const originalBaseUrl = process.env.NUVION_BASE_URL;
  const originalSandboxSecret = process.env.NUVION_SANDBOX_WEBHOOK_SECRET;
  const originalProductionSecret = process.env.NUVION_PRODUCTION_WEBHOOK_SECRET;
  afterEach(() => {
    jest.restoreAllMocks();
    if (originalReferenceGate === undefined) delete process.env.NUVION_ORDER_REFERENCE_MATCHING_ENABLED;
    else process.env.NUVION_ORDER_REFERENCE_MATCHING_ENABLED = originalReferenceGate;
    for (const [key, value] of Object.entries({
      NUVION_ENVIRONMENT: originalEnvironment,
      NUVION_BASE_URL: originalBaseUrl,
      NUVION_SANDBOX_WEBHOOK_SECRET: originalSandboxSecret,
      NUVION_PRODUCTION_WEBHOOK_SECRET: originalProductionSecret,
    })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });

  it('selects the explicitly configured environment webhook secret', () => {
    process.env.NUVION_ENVIRONMENT = 'sandbox';
    process.env.NUVION_BASE_URL = 'https://api.nuvion.dev';
    process.env.NUVION_SANDBOX_WEBHOOK_SECRET = 'sandbox-secret-fixture';
    process.env.NUVION_PRODUCTION_WEBHOOK_SECRET = 'production-secret-fixture';
    expect(nuvionEnvironment()).toBe('sandbox');
    expect(getNuvionWebhookSecret()).toBe('sandbox-secret-fixture');
  });

  it('never matches an inflow by amount or recency', async () => {
    const findOne = jest.spyOn(Order, 'findOne').mockResolvedValue(null as any);
    const find = jest.spyOn(Order, 'find');

    await expect(findOrderForInflow('merchant-account', 'provider-transfer', 5000)).resolves.toBeNull();
    expect(findOne).toHaveBeenCalledWith({ nuvionInflowTransferId: 'provider-transfer' });
    expect(find).not.toHaveBeenCalled();
  });

  it('requires the reference matching gate and provider metadata order ID', async () => {
    process.env.NUVION_ORDER_REFERENCE_MATCHING_ENABLED = 'false';
    jest.spyOn(Order, 'findOne').mockResolvedValue(null as any);
    const find = jest.spyOn(Order, 'find');
    await expect(findOrderForInflow('merchant-account', 'provider-transfer', 5000, 'order-id')).resolves.toBeNull();
    expect(find).not.toHaveBeenCalled();

    process.env.NUVION_ORDER_REFERENCE_MATCHING_ENABLED = 'true';
    const matched = { _id: 'order-id', totalAmount: 5000 };
    const query = { limit: jest.fn().mockResolvedValue([matched]) };
    find.mockReturnValue(query as any);
    await expect(findOrderForInflow('merchant-account', 'provider-transfer', 5000, 'order-id')).resolves.toBe(matched);
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ _id: 'order-id', nuvionCollectionAccountId: 'merchant-account' }));

  });

  it('requires the authoritative transfer to match a successful NGN inflow and child entity', () => {
    const event = { id: 'transfer-1', account_id: 'merchant-account', entity_id: 'child-entity' };
    const transfer = {
      id: 'transfer-1', account_id: 'merchant-account', entity_id: 'child-entity',
      amount: 500000, currency: 'NGN', status: 'successful', type: 'inflow',
    };
    expect(isVerifiedNuvionInflow(event, transfer)).toBe(true);
    expect(isVerifiedNuvionInflow(event, { ...transfer, entity_id: 'other-entity' })).toBe(false);
    expect(isVerifiedNuvionInflow(event, { ...transfer, account_id: 'other-account' })).toBe(false);
    expect(isVerifiedNuvionInflow(event, { ...transfer, status: 'pending' })).toBe(false);
    expect(isVerifiedNuvionInflow(event, { ...transfer, type: 'outflow' })).toBe(false);
    expect(isVerifiedNuvionInflow(event, { ...transfer, currency: 'USD' })).toBe(false);
  });

  it('shares only authoritative active NGN fiat details matching the child account', () => {
    const event = { id: 'detail-1', account_id: 'merchant-account', entity_id: 'child-entity' };
    const details = {
      id: 'detail-1', account_id: 'merchant-account', entity_id: 'child-entity',
      status: 'active', asset_type: 'fiat', currency: 'NGN', account_number: '0123456789',
    };
    expect(isShareableNuvionNgnDetails(event, details)).toBe(true);
    expect(isShareableNuvionNgnDetails(event, { ...details, status: 'pending' })).toBe(false);
    expect(isShareableNuvionNgnDetails(event, { ...details, entity_id: 'other-entity' })).toBe(false);
    expect(isShareableNuvionNgnDetails(event, { ...details, currency: 'USD' })).toBe(false);
  });
});
