import { createPublicOrder, publicOrderStatus } from '@/controllers/public-checkout.controller';

const response = () => {
  const res: any = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
};

describe('public checkout rollout gate', () => {
  const original = process.env.PUBLIC_CHECKOUT_ENABLED;

  afterEach(() => {
    if (original === undefined) delete process.env.PUBLIC_CHECKOUT_ENABLED;
    else process.env.PUBLIC_CHECKOUT_ENABLED = original;
  });

  it('rejects order creation by default without touching the order store', async () => {
    delete process.env.PUBLIC_CHECKOUT_ENABLED;
    const res = response();
    await createPublicOrder({ params: { slug: 'store' }, body: {} } as any, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, code: 'PUBLIC_CHECKOUT_DISABLED' });
  });

  it('does not expose guest order state while the rollout is disabled', async () => {
    delete process.env.PUBLIC_CHECKOUT_ENABLED;
    const res = response();
    await publicOrderStatus({ params: { id: '507f1f77bcf86cd799439011' }, header: () => 'token' } as any, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, code: 'PUBLIC_CHECKOUT_DISABLED' });
  });
});
