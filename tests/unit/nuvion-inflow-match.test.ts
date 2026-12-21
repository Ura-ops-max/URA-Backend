import Order from '@/models/order-model';
import { findOrderForInflow } from '@/services/payment-sync.service';

describe('Nuvion incoming transfer matching', () => {
  const originalReferenceGate = process.env.NUVION_ORDER_REFERENCE_MATCHING_ENABLED;
  afterEach(() => {
    jest.restoreAllMocks();
    if (originalReferenceGate === undefined) delete process.env.NUVION_ORDER_REFERENCE_MATCHING_ENABLED;
    else process.env.NUVION_ORDER_REFERENCE_MATCHING_ENABLED = originalReferenceGate;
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
});
