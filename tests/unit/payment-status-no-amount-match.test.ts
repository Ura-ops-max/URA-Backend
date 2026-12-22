import mongoose from 'mongoose';
import Order from '@/models/order-model';
import { Business } from '@/models/business-model';
import { User } from '@/models/user-model';
import * as nuvion from '@/services/nuvion.service';
import { NuvionError } from '@/services/nuvion.service';
import { ensureUserNuvionAccount } from '@/services/payment-sync.service';
import { getPaymentStatus } from '@/services/payment.service';

describe('shopper payment status refresh', () => {
  afterEach(() => jest.restoreAllMocks());

  it('does not allocate a same-amount transfer during status refresh', async () => {
    const orderId = new mongoose.Types.ObjectId().toString();
    const order = {
      _id: new mongoose.Types.ObjectId(orderId),
      user: 'buyer-id',
      business: 'merchant-id',
      paymentStatus: 'pending',
      status: 'pending',
      totalAmount: 5000,
      nuvionCollectionAccountId: 'shared-account',
      nuvionAccountNumber: '1234567890',
      items: [],
    };
    jest.spyOn(Order, 'findById').mockResolvedValue(order as any);
    jest.spyOn(Business, 'exists').mockResolvedValue(null);
    const transferLookup = jest.spyOn(nuvion, 'listTransfers');

    const result = await getPaymentStatus(orderId, 'buyer-id');

    expect(result.paymentStatus).toBe('pending');
    expect(transferLookup).not.toHaveBeenCalled();
  });

  it('does not create a Nuvion account when a shopper has no approved account mapping', async () => {
    const query = {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({ firstName: 'Guest', lastName: 'Shopper' }),
    };
    jest.spyOn(User, 'findById').mockReturnValue(query as any);

    await expect(ensureUserNuvionAccount('shopper-id')).resolves.toBeNull();
  });

  it('requires the platform escrow account to be preconfigured', async () => {
    const originalAccountId = process.env.NUVION_ESCROW_ACCOUNT_ID;
    delete process.env.NUVION_ESCROW_ACCOUNT_ID;
    try {
      await expect(nuvion.getPlatformEscrowAccount()).rejects.toMatchObject({
        status: 503,
        code: 'SERVER',
      } satisfies Partial<NuvionError>);
    } finally {
      if (originalAccountId === undefined) delete process.env.NUVION_ESCROW_ACCOUNT_ID;
      else process.env.NUVION_ESCROW_ACCOUNT_ID = originalAccountId;
    }
  });
});
