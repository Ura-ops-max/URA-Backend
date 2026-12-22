jest.mock('@/services/nuvion.service', () => ({
  getTransfer: jest.fn(),
  nuvionEnvironment: jest.fn(() => 'sandbox'),
  NuvionError: class NuvionError extends Error {
    code = 'TEST';
  },
  fromMinorUnits: (value: number) => value / 100,
  getAccountDetails: jest.fn(),
  getNuvionEntity: jest.fn(),
  listTransfers: jest.fn(),
}));
jest.mock('@/models/commission-model', () => ({
  Commission: { findOne: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('@/models/withdrawal-model', () => ({
  Withdrawal: { findOne: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('@/models/international-transfer-model', () => ({
  InternationalTransfer: { findOne: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('@/models/financial-entity-model', () => ({ FinancialEntity: { findById: jest.fn() } }));
jest.mock('@/models/wallet-model', () => ({
  Wallet: { updateOne: jest.fn(), findById: jest.fn() },
}));
jest.mock('@/models/wallet-onboarding-model', () => ({
  WalletOnboarding: { findOne: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('@/models/wallet-profile-model', () => ({ WalletProfile: { updateOne: jest.fn() } }));

import { Commission } from '@/models/commission-model';
import * as nuvion from '@/services/nuvion.service';
import { runWebhook } from '@/services/nuvion-jobs.service';

const transfer = {
  id: 'tx-1',
  entity_id: 'entity-1',
  account_id: 'account-1',
  unique_reference: 'ura-fee-order-1',
  type: 'outflow',
  status: 'successful',
};

describe('Nuvion outflow reconciliation', () => {
  beforeEach(() => jest.clearAllMocks());
  it('re-reads the transfer and collects only its matching commission reference and destination', async () => {
    jest.spyOn(nuvion, 'getTransfer').mockResolvedValue(transfer as any);
    jest
      .spyOn(Commission, 'findOne')
      .mockReturnValue({
        select: jest
          .fn()
          .mockResolvedValue({
            _id: 'commission-1',
            reference: transfer.unique_reference,
            merchantEntityId: 'entity-1',
            merchantAccountId: 'account-1',
          }),
      } as any);
    await runWebhook({
      payload: {
        event: 'outflows.completed',
        data: { id: 'tx-1', entity_id: 'entity-1', unique_reference: transfer.unique_reference },
      },
    } as any);
    expect(nuvion.getTransfer).toHaveBeenCalledWith('tx-1', 'entity-1');
    expect(Commission.updateOne).toHaveBeenCalledWith(
      { _id: 'commission-1', status: { $nin: ['collected', 'refund_review'] } },
      { $set: { providerTransactionId: 'tx-1', status: 'collected' } }
    );
  });
  it('places a mismatched commission destination in review and does not collect it', async () => {
    jest.spyOn(nuvion, 'getTransfer').mockResolvedValue(transfer as any);
    jest
      .spyOn(Commission, 'findOne')
      .mockReturnValue({
        select: jest
          .fn()
          .mockResolvedValue({
            _id: 'commission-1',
            reference: transfer.unique_reference,
            merchantEntityId: 'other-entity',
            merchantAccountId: 'account-1',
          }),
      } as any);
    await expect(
      runWebhook({
        payload: {
          event: 'outflows.completed',
          data: { id: 'tx-1', entity_id: 'entity-1', unique_reference: transfer.unique_reference },
        },
      } as any)
    ).rejects.toThrow('provider destination mismatch');
    expect(Commission.updateOne).toHaveBeenCalledWith(
      { _id: 'commission-1' },
      { $set: { status: 'review' } }
    );
  });
});
