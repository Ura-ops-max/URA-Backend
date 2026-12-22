import { getGuestOrderWithAccess, guestOrderCredential, issueGuestOrderAccess } from '@/services/guest-order-access.service';
import { Types } from 'mongoose';
import Order from '@/models/order-model';

describe('guest order access credential', () => {
  const originalSecret = process.env.GUEST_ORDER_ACCESS_SECRET;
  beforeEach(() => { process.env.GUEST_ORDER_ACCESS_SECRET = 'fixture-secret-at-least-32-characters-long'; });
  afterEach(() => {
    if (originalSecret === undefined) delete process.env.GUEST_ORDER_ACCESS_SECRET;
    else process.env.GUEST_ORDER_ACCESS_SECRET = originalSecret;
  });

  it('issues a unique opaque credential and stores only its SHA-256 digest', () => {
    const first = issueGuestOrderAccess('order-one');
    const second = issueGuestOrderAccess('order-two');

    expect(first.credential).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(first.hash).not.toBe(first.credential);
    expect(second.credential).not.toBe(first.credential);
    expect(first.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(guestOrderCredential({ _id: new Types.ObjectId('507f1f77bcf86cd799439011'), guestAccessExpiresAt: first.expiresAt }))
      .toBe(issueGuestOrderAccess('507f1f77bcf86cd799439011', first.expiresAt).credential);
  });

  it('allows the signed-in owner to retrieve their public order without weakening guest access', async () => {
    const orderId = '507f1f77bcf86cd799439011';
    const ownerId = '507f191e810c19729de860ea';
    const owned = { _id: new Types.ObjectId(orderId), user: new Types.ObjectId(ownerId) };
    jest.spyOn(Order, 'findOne').mockResolvedValueOnce(owned as any);
    await expect(getGuestOrderWithAccess(orderId, undefined, ownerId)).resolves.toBe(owned);

    jest.restoreAllMocks();
    jest.spyOn(Order, 'findOne').mockResolvedValueOnce(null as any);
    await expect(getGuestOrderWithAccess(orderId, undefined, '507f191e810c19729de860ea')).resolves.toBeNull();
  });
});
