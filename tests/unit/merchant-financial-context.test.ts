jest.mock('@/models/business-model', () => ({
  Business: { findOne: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('@/models/financial-entity-model', () => ({ FinancialEntity: { findOne: jest.fn() } }));
jest.mock('@/models/merchant-financial-context-model', () => ({
  MerchantFinancialContext: {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
  },
}));
jest.mock('@/models/wallet-model', () => ({ Wallet: { findOne: jest.fn() } }));
jest.mock('@/models/account-details-model', () => ({ AccountDetails: { findOne: jest.fn() } }));
jest.mock('@/models/wallet-onboarding-model', () => ({ WalletOnboarding: { findOne: jest.fn() } }));
jest.mock('@/services/nuvion.service', () => ({
  createNuvionBusinessEntity: jest.fn(),
  getNuvionEntity: jest.fn(),
  listNuvionBusinessCategories: jest.fn(),
  nuvionEnvironment: jest.fn(() => 'sandbox'),
  submitNuvionOnboarding: jest.fn(),
  updateNuvionIndividualEntity: jest.fn(),
  uploadNuvionDocument: jest.fn(),
  NuvionError: class NuvionError extends Error {
    status = 500;
    code = 'SERVER';
  },
}));
jest.mock('@/services/financial-flags.service', () => ({
  isFinancialFeatureEnabled: jest.fn(() => true),
}));

import { Business } from '@/models/business-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { MerchantFinancialContext } from '@/models/merchant-financial-context-model';
import { Wallet } from '@/models/wallet-model';
import { AccountDetails } from '@/models/account-details-model';
import { WalletOnboarding } from '@/models/wallet-onboarding-model';
import * as nuvion from '@/services/nuvion.service';
import { isFinancialFeatureEnabled } from '@/services/financial-flags.service';
import {
  approveIndividualMerchantSales,
  configureIndividualMerchantContext,
  startCompanyOnboarding,
  uploadCompanyDocuments,
} from '@/services/merchant-financial-context.service';

const store: any = {
  _id: 'store1',
  owner: 'owner1',
  businessName: 'Aisha Shawarma',
  slug: 'aishas-shawarma',
};
const activeWallet: any = {
  _id: 'wallet1',
  owner: 'owner1',
  legalMerchantId: 'legal1',
  providerAccountId: 'account1',
  status: 'active',
};
const context: any = {
  _id: 'context1',
  companyCreateState: 'idle',
  updateOne: jest.fn().mockResolvedValue({}),
};
const lean = (value: any) => ({ lean: jest.fn().mockResolvedValue(value) });
const selected = (value: any) => ({ select: jest.fn().mockResolvedValue(value) });

describe('Nuvion merchant financial context', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (isFinancialFeatureEnabled as jest.Mock).mockReturnValue(true);
    process.env.ENABLE_WALLET_ONBOARDING = 'true';
    process.env.ENABLE_PERSONAL_MERCHANT_SALES = 'true';
    process.env.ENABLE_NUVION_COLLECTIONS = 'true';
    (Business.findOne as jest.Mock).mockReturnValue({ select: () => lean(store) });
    (Business.updateOne as jest.Mock).mockResolvedValue({});
    (nuvion.listNuvionBusinessCategories as jest.Mock).mockResolvedValue([
      { code: 'food', name: 'Food' },
    ]);
    (MerchantFinancialContext.findOneAndUpdate as jest.Mock).mockReturnValue({
      select: jest.fn().mockResolvedValue(context),
    });
    (WalletOnboarding.findOne as jest.Mock).mockReturnValue(
      selected({ providerEntityId: 'individual-entity1', status: 'approved' })
    );
    (FinancialEntity.findOne as jest.Mock).mockResolvedValue({
      _id: 'financial1',
      legalMerchantId: 'legal1',
    });
    (Wallet.findOne as jest.Mock).mockReturnValue(selected(activeWallet));
    (AccountDetails.findOne as jest.Mock).mockResolvedValue({ _id: 'details1', status: 'active' });
    (nuvion.updateNuvionIndividualEntity as jest.Mock).mockResolvedValue({
      entity: { id: 'individual-entity1', type: 'individual', status: 'approved' },
    });
  });
  afterAll(() => {
    delete process.env.ENABLE_WALLET_ONBOARDING;
    delete process.env.ENABLE_PERSONAL_MERCHANT_SALES;
    delete process.env.ENABLE_NUVION_COLLECTIONS;
  });

  it('does not call Nuvion without owner consent', async () => {
    await configureIndividualMerchantContext('owner1', 'store1', {
      tradingName: 'Aisha Shawarma',
      description: 'Food and refreshments',
      categoryCode: 'food',
      confirmMerchantConsent: false,
    });
    expect(nuvion.updateNuvionIndividualEntity).not.toHaveBeenCalled();
  });

  it('withdraws sales consent and disables the store route', async () => {
    (MerchantFinancialContext.findOne as jest.Mock).mockResolvedValue(context);
    const result = await configureIndividualMerchantContext('owner1', 'store1', {
      tradingName: '',
      description: '',
      categoryCode: '',
      confirmMerchantConsent: false,
    });
    expect(result.canCollect).toBe(false);
    expect(context.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ $unset: expect.objectContaining({ merchantConsentAt: 1 }) })
    );
    expect(Business.updateOne).toHaveBeenCalledWith(
      { _id: 'store1', owner: 'owner1' },
      { $set: { 'checkout.nuvion.status': 'action_needed' } }
    );
  });

  it('updates the existing individual entity with the verified store URL and does not create an account', async () => {
    await configureIndividualMerchantContext('owner1', 'store1', {
      tradingName: 'Aisha Shawarma',
      description: 'Food and refreshments',
      categoryCode: 'food',
      confirmMerchantConsent: true,
    });
    expect(nuvion.updateNuvionIndividualEntity).toHaveBeenCalledWith('individual-entity1', {
      business: {
        name: 'Aisha Shawarma',
        description: 'Food and refreshments',
        category_code: 'food',
        website: 'https://ura.com.ng/aishas-shawarma',
      },
    });
    expect(Business.updateOne).toHaveBeenCalledWith(
      { _id: 'store1', owner: 'owner1' },
      expect.objectContaining({
        $set: expect.objectContaining({
          'checkout.nuvion.status': 'under_review',
          'checkout.nuvion.receivingAccountId': 'account1',
        }),
      })
    );
    expect(nuvion.createNuvionBusinessEntity).not.toHaveBeenCalled();
    expect(Wallet.findOne).toHaveBeenCalledTimes(1);
  });

  it('enables an individual route only after provider entity/context checks, consent, active wallet, and explicit review evidence', async () => {
    context.merchantConsentAt = new Date();
    context.individualProviderEntityId = 'individual-entity1';
    context.individualWalletId = 'wallet1';
    context.tradingName = 'Aisha Shawarma';
    context.description = 'Food and refreshments';
    context.categoryCode = 'food';
    context.storefrontUrl = 'https://ura.com.ng/aishas-shawarma';
    (MerchantFinancialContext.findOne as jest.Mock).mockReturnValue(selected(context));
    (nuvion.getNuvionEntity as jest.Mock).mockResolvedValue({
      entity: { id: 'individual-entity1', type: 'individual', status: 'approved' },
      business: {
        name: context.tradingName,
        description: context.description,
        category_code: context.categoryCode,
        website: context.storefrontUrl,
      },
    });
    const result = await approveIndividualMerchantSales({
      businessId: 'store1',
      reviewerId: 'admin1',
      evidence: 'nuvion-case-12345',
    });
    expect(result).toEqual({ status: 'eligible', canCollect: true });
    expect(MerchantFinancialContext.updateOne).not.toHaveBeenCalled();
    expect(Business.updateOne).toHaveBeenCalledWith(
      { _id: 'store1' },
      expect.objectContaining({
        $set: expect.objectContaining({
          'checkout.nuvion.status': 'active',
          'checkout.nuvion.receivingAccountId': 'account1',
        }),
      })
    );
  });

  it('creates a separate company entity for optional company onboarding without creating or mutating a personal wallet', async () => {
    (MerchantFinancialContext.findOneAndUpdate as jest.Mock)
      .mockReturnValueOnce({ select: jest.fn().mockResolvedValue(context) })
      .mockResolvedValueOnce(context);
    (nuvion.createNuvionBusinessEntity as jest.Mock).mockResolvedValue({
      entity: { id: 'company-entity1', type: 'business', status: 'incomplete' },
    });
    const result = await startCompanyOnboarding('owner1', 'store1', {
      legalName: 'Aisha Foods Limited',
      tradingName: 'Aisha Shawarma',
      description: 'Food and refreshments',
      categoryCode: 'food',
      registrationNumber: 'RC123456',
      registrationCountry: 'NG',
      incorporationDate: '2020-01-01',
      registeredAddress: { line1: '1 Main Road', city: 'Lagos', state: 'Lagos', countryCode: 'NG' },
      businessAddress: { line1: '2 Market Road', city: 'Lagos', state: 'Lagos', countryCode: 'NG' },
      beneficialOwners: [
        {
          firstName: 'Aisha',
          lastName: 'Bello',
          dateOfBirth: '1990-01-01',
          nationality: 'NG',
          ownershipPercentage: 100,
        },
      ],
      officers: [{ firstName: 'Aisha', lastName: 'Bello', title: 'Director' }],
    });
    expect(result).toEqual({
      status: 'incomplete',
      companyEntityLinked: true,
      personalWalletChanged: false,
    });
    expect(nuvion.createNuvionBusinessEntity).toHaveBeenCalledWith(
      expect.objectContaining({
        registration: expect.objectContaining({ number: 'RC123456' }),
        beneficial_owners: expect.any(Array),
        officers: expect.any(Array),
      })
    );
    expect(Wallet.findOne).not.toHaveBeenCalled();
    expect(nuvion.updateNuvionIndividualEntity).not.toHaveBeenCalled();
  });

  it('forwards company registration files to Nuvion without storing document bytes', async () => {
    context.companyProviderEntityId = 'company-entity1';
    context.companyDocumentKeys = [];
    (MerchantFinancialContext.findOne as jest.Mock).mockReturnValue(selected(context));
    const file: any = { mimetype: 'application/pdf', buffer: Buffer.from('fixture document') };
    await uploadCompanyDocuments('owner1', 'store1', [
      { key: 'company_registration', file },
      { key: 'beneficial_owner_identity', file },
      { key: 'beneficial_owner_identity_2', file },
    ]);
    expect(nuvion.uploadNuvionDocument).toHaveBeenCalledTimes(3);
    expect(nuvion.uploadNuvionDocument).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ entityId: 'company-entity1', key: 'beneficial_owner_identity_2' })
    );
    const savedKeys = context.updateOne.mock.calls
      .map(([update]: any[]) => update.$addToSet?.companyDocumentKeys)
      .filter(Boolean);
    expect(savedKeys).toEqual([
      'company_registration',
      'beneficial_owner_identity',
      'beneficial_owner_identity_2',
    ]);
    expect(JSON.stringify(context.updateOne.mock.calls)).not.toContain('fixture document');
  });

  it('keeps the route closed when either independent collection flag is off', async () => {
    context.merchantConsentAt = new Date();
    context.individualProviderEntityId = 'individual-entity1';
    context.individualWalletId = 'wallet1';
    context.tradingName = 'Aisha Shawarma';
    context.description = 'Food and refreshments';
    context.categoryCode = 'food';
    context.storefrontUrl = 'https://ura.com.ng/aishas-shawarma';
    (MerchantFinancialContext.findOne as jest.Mock).mockReturnValue(selected(context));
    (nuvion.getNuvionEntity as jest.Mock).mockResolvedValue({
      entity: { type: 'individual', status: 'approved' },
      business: {
        name: context.tradingName,
        description: context.description,
        category_code: context.categoryCode,
        website: context.storefrontUrl,
      },
    });
    (isFinancialFeatureEnabled as jest.Mock).mockImplementation(
      feature => feature === 'personalMerchantSales'
    );
    const result = await approveIndividualMerchantSales({
      businessId: 'store1',
      reviewerId: 'admin1',
      evidence: 'nuvion-case-12345',
    });
    expect(result).toEqual({ status: 'eligible_feature_gated', canCollect: false });
  });
});
