jest.mock('@/models/wallet-onboarding-model', () => ({
  WalletOnboarding: { findOneAndUpdate: jest.fn(), findOne: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('@/models/user-model', () => ({ User: { findById: jest.fn(), updateOne: jest.fn() } }));
jest.mock('@/models/legal-merchant-model', () => ({
  LegalMerchant: { findOneAndUpdate: jest.fn(), findOne: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('@/models/financial-entity-model', () => ({
  FinancialEntity: {
    findOneAndUpdate: jest.fn(),
    findOne: jest.fn(),
    updateOne: jest.fn(),
    create: jest.fn(),
  },
}));
jest.mock('@/models/wallet-model', () => ({
  Wallet: {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
  },
}));
jest.mock('@/models/account-details-model', () => ({
  AccountDetails: { findOneAndUpdate: jest.fn(), findOne: jest.fn() },
}));
jest.mock('@/models/wallet-profile-model', () => ({ WalletProfile: { updateOne: jest.fn() } }));
jest.mock('@/services/nuvion.service', () => ({
  createNuvionIndividualEntity: jest.fn(),
  updateNuvionIndividualEntity: jest.fn(),
  getNuvionEntity: jest.fn(),
  getNuvionOnboardingProgress: jest.fn(),
  listNuvionEntities: jest.fn(),
  submitNuvionOnboarding: jest.fn(),
  uploadNuvionDocument: jest.fn(),
  nuvionEnvironment: jest.fn(() => 'sandbox'),
  NuvionError: class NuvionError extends Error {},
  createNuvionAccount: jest.fn(),
  listNuvionAccounts: jest.fn(),
  getNuvionAccount: jest.fn(),
  listAccountDetails: jest.fn(),
  createAccountDetails: jest.fn(),
  getAccountDetails: jest.fn(),
}));
jest.mock('@/services/financial-flags.service', () => ({
  isFinancialFeatureEnabled: jest.fn(() => true),
}));

import { WalletOnboarding } from '@/models/wallet-onboarding-model';
import { User } from '@/models/user-model';
import { LegalMerchant } from '@/models/legal-merchant-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { Wallet } from '@/models/wallet-model';
import * as nuvion from '@/services/nuvion.service';
import { isFinancialFeatureEnabled } from '@/services/financial-flags.service';
import { activateIndividualWallet, syncApprovedWallet } from '@/services/wallet-onboarding.service';

const user = {
  _id: 'user1',
  firstName: 'Ada',
  lastName: 'Okafor',
  email: 'ada@example.test',
  phone: '+2348000000000',
};
const profile = {
  firstName: 'Ada',
  lastName: 'Okafor',
  phone: '+2348000000000',
  dateOfBirth: '1990-02-01',
  gender: 'f' as const,
  bvn: '12345678901',
  nin: '10987654321',
  address: { line1: '1 Main Road', city: 'Lagos', state: 'Lagos', postalCode: '100001' },
  identity: {
    type: 'international_passport' as const,
    number: 'A1234567',
    issuingCountry: 'NG',
    issuingAuthority: 'Nigeria',
    proofOfAddressType: 'utility_bill' as const,
  },
};

const chain = (value: any) => ({ select: jest.fn().mockResolvedValue(value) });
const query = (value: any) => {
  const promise: any = Promise.resolve(value);
  promise.select = jest.fn().mockResolvedValue(value);
  return promise;
};

describe('individual Nuvion wallet onboarding', () => {
  const doc: any = {
    _id: 'onboard1',
    owner: 'user1',
    environment: 'sandbox',
    entityCreateState: 'idle',
    accountProvisioningState: 'idle',
    status: 'incomplete',
    updateOne: jest.fn().mockResolvedValue({}),
  };
  beforeEach(() => {
    jest.clearAllMocks();
    (isFinancialFeatureEnabled as jest.Mock).mockReturnValue(true);
    process.env.ENABLE_WALLET_ONBOARDING = 'true';
    (User.findById as jest.Mock).mockReturnValue({ select: () => ({ lean: async () => user }) });
    (WalletOnboarding.findOneAndUpdate as jest.Mock).mockImplementation(() => query(doc));
    (WalletOnboarding.findOne as jest.Mock).mockReturnValue(chain(doc));
    (LegalMerchant.findOneAndUpdate as jest.Mock).mockResolvedValue({
      _id: 'legal1',
      providerEntityIds: [],
      save: jest.fn().mockResolvedValue({}),
    });
    (FinancialEntity.findOneAndUpdate as jest.Mock).mockResolvedValue({ _id: 'financial1' });
    (nuvion.createNuvionIndividualEntity as jest.Mock).mockResolvedValue({
      entity: { id: 'entity1', type: 'individual', status: 'incomplete', name: 'Ada Okafor' },
      person: { id: 'person1' },
    });
  });
  afterAll(() => {
    delete process.env.ENABLE_WALLET_ONBOARDING;
  });

  it('creates a provider individual only after the explicit activate request and never persists BVN or NIN in URA onboarding state', async () => {
    const result = await activateIndividualWallet('user1', profile);
    expect(nuvion.createNuvionIndividualEntity).toHaveBeenCalledTimes(1);
    const providerPayload = (nuvion.createNuvionIndividualEntity as jest.Mock).mock.calls[0][0];
    expect(providerPayload.person).toMatchObject({
      nationality: 'NG',
      bvn: profile.bvn,
      nin: profile.nin,
    });
    expect(providerPayload.address.country_code).toBe('NG');
    expect(providerPayload).not.toHaveProperty('business');
    for (const [, update] of (WalletOnboarding.findOneAndUpdate as jest.Mock).mock.calls) {
      expect(JSON.stringify(update)).not.toContain(profile.bvn);
      expect(JSON.stringify(update)).not.toContain(profile.nin);
    }
    expect(result.status).toBe('incomplete');
  });

  it('does not start a second entity create when another request owns the creation lock', async () => {
    (WalletOnboarding.findOneAndUpdate as jest.Mock)
      .mockImplementationOnce(() => query(doc))
      .mockImplementationOnce(() => query(null));
    await expect(activateIndividualWallet('user1', profile)).rejects.toMatchObject({
      code: 'ONBOARDING_IN_PROGRESS',
    });
    expect(nuvion.createNuvionIndividualEntity).not.toHaveBeenCalled();
  });

  it('serializes approved account provisioning and creates at most one NGN account under concurrency', async () => {
    const legal = { _id: 'legal1' };
    const financial = {
      _id: 'financial1',
      status: 'approved',
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const onboard = {
      ...doc,
      providerEntityId: 'entity1',
      accountProvisioningState: 'idle',
    } as any;
    let leaseTaken = false;
    (LegalMerchant.findOne as jest.Mock).mockResolvedValue(legal);
    (FinancialEntity.findOne as jest.Mock).mockResolvedValue(financial);
    (Wallet.findOne as jest.Mock).mockReturnValue(chain(null));
    (WalletOnboarding.findOneAndUpdate as jest.Mock).mockImplementation(async () => {
      if (leaseTaken) return null;
      leaseTaken = true;
      return onboard;
    });
    const wallet: any = {
      _id: 'wallet1',
      providerAccountId: 'account1',
      updateOne: jest.fn().mockResolvedValue({}),
    };
    (Wallet.findOneAndUpdate as jest.Mock).mockReturnValue(chain(wallet));
    (Wallet.findById as jest.Mock).mockReturnValue(chain(wallet));
    (nuvion.listNuvionAccounts as jest.Mock).mockResolvedValue([]);
    (nuvion.createNuvionAccount as jest.Mock).mockResolvedValue({
      id: 'account1',
      entity_id: 'entity1',
      type: 'checking',
      currency: 'NGN',
      display_name: 'URA NGN Wallet',
      nuvion_ban: '001',
    });
    (nuvion.getNuvionAccount as jest.Mock).mockResolvedValue({
      id: 'account1',
      entity_id: 'entity1',
      type: 'checking',
      currency: 'NGN',
      nuvion_ban: '001',
    });
    (nuvion.listAccountDetails as jest.Mock).mockResolvedValue([
      {
        id: 'details1',
        entity_id: 'entity1',
        account_id: 'account1',
        status: 'active',
        currency: 'NGN',
        asset_type: 'fiat',
        account_number: '1234567890',
        issuer: { name: 'Mock Bank' },
      },
    ]);
    (nuvion.getAccountDetails as jest.Mock).mockResolvedValue({
      id: 'details1',
      entity_id: 'entity1',
      account_id: 'account1',
      status: 'active',
      currency: 'NGN',
      asset_type: 'fiat',
      account_number: '1234567890',
      issuer: { name: 'Mock Bank' },
    });

    const results = await Promise.all([
      syncApprovedWallet('user1', onboard),
      syncApprovedWallet('user1', onboard),
    ]);
    expect(nuvion.createNuvionAccount).toHaveBeenCalledTimes(1);
    expect(nuvion.createNuvionAccount).toHaveBeenCalledWith({
      entityId: 'entity1',
      currency: 'NGN',
      type: 'checking',
      displayName: 'URA NGN Wallet',
    });
    expect(results.some(result => result.status === 'active')).toBe(true);
  });
});
