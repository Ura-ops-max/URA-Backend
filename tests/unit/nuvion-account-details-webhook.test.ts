jest.mock('@/models/account-details-model', () => ({ AccountDetails: { findOne: jest.fn().mockResolvedValue(null) } }));
jest.mock('@/models/wallet-model', () => ({ Wallet: { updateOne: jest.fn(), findById: jest.fn() } }));
jest.mock('@/models/wallet-onboarding-model', () => ({ WalletOnboarding: { findOne: jest.fn(), updateOne: jest.fn() } }));
jest.mock('@/models/wallet-profile-model', () => ({ WalletProfile: { updateOne: jest.fn() } }));

import { User } from '@/models/user-model';
import Order from '@/models/order-model';
import * as nuvion from '@/services/nuvion.service';
import { runWebhook } from '@/services/nuvion-jobs.service';

describe('Nuvion account-details.updated', () => {
  afterEach(() => jest.restoreAllMocks());

  it('re-reads active NGN details in the child entity context before storing coordinates', async () => {
    const getDetails = jest.spyOn(nuvion, 'getAccountDetails').mockResolvedValue({
      id: 'detail-1', account_id: 'account-1', entity_id: 'child-1', status: 'active',
      asset_type: 'fiat', currency: 'NGN', account_number: '0123456789',
      issuer: { name: 'Test Bank' }, beneficiary_name: 'Seller Ltd',
    } as any);
    const userUpdate = jest.spyOn(User, 'updateOne').mockResolvedValue({ acknowledged: true } as any);
    const orderUpdate = jest.spyOn(Order, 'updateMany').mockResolvedValue({ acknowledged: true } as any);

    await runWebhook({
      payload: { event: 'account_details.updated', data: {
        id: 'detail-1', account_id: 'account-1', entity_id: 'child-1', status: 'active',
        account_number: 'do-not-trust-event-copy',
      } },
    } as any);

    expect(getDetails).toHaveBeenCalledWith('detail-1', 'child-1');
    expect(userUpdate).toHaveBeenCalledWith({ nuvionAccountId: 'account-1' }, expect.objectContaining({
      $set: expect.objectContaining({ nuvionAccountNumber: '0123456789', nuvionAccountName: 'Seller Ltd' }),
    }));
    expect(orderUpdate).toHaveBeenCalledWith({ nuvionCollectionAccountId: 'account-1', paymentStatus: 'pending' }, expect.any(Object));
  });

  it('does not store coordinates when the authoritative details are still pending', async () => {
    jest.spyOn(nuvion, 'getAccountDetails').mockResolvedValue({
      id: 'detail-1', account_id: 'account-1', entity_id: 'child-1', status: 'pending',
      asset_type: 'fiat', currency: 'NGN',
    } as any);
    const userUpdate = jest.spyOn(User, 'updateOne');

    await expect(runWebhook({
      payload: { event: 'account_details.updated', data: {
        id: 'detail-1', account_id: 'account-1', entity_id: 'child-1', status: 'active',
      } },
    } as any)).rejects.toThrow('account_details not active');
    expect(userUpdate).not.toHaveBeenCalled();
  });
});
