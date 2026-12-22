jest.mock('@/models/beneficiary-model', () => ({
  Beneficiary: { findOne: jest.fn(), find: jest.fn(), create: jest.fn() },
}));
jest.mock('@/models/commission-model', () => ({ Commission: { countDocuments: jest.fn() } }));
jest.mock('@/models/fx-quote-model', () => ({
  FXQuote: { create: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn() },
}));
jest.mock('@/models/international-transfer-model', () => ({
  InternationalTransfer: { create: jest.fn(), findOne: jest.fn() },
}));
jest.mock('@/models/financial-entity-model', () => ({ FinancialEntity: { findOne: jest.fn() } }));
jest.mock('@/models/wallet-model', () => ({
  Wallet: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn() },
}));
jest.mock('@/models/user-model', () => ({ User: { findById: jest.fn() } }));
jest.mock('bcryptjs', () => ({ compare: jest.fn(async () => true) }));
jest.mock('@/services/nuvion.service', () => ({
  createBankTransfer: jest.fn(),
  createInternationalBankPaymentDetail: jest.fn(),
  createCounterparty: jest.fn(),
  createNuvionFXQuote: jest.fn(),
  getNuvionAccount: jest.fn(),
  getNuvionFXQuote: jest.fn(),
  getNuvionPaymentDetail: jest.fn(),
  getTransfer: jest.fn(),
  listNuvionCounterparties: jest.fn(),
  listNuvionPaymentDetails: jest.fn(),
  listTransfers: jest.fn(),
}));

import { Beneficiary } from '@/models/beneficiary-model';
import { Commission } from '@/models/commission-model';
import { FXQuote } from '@/models/fx-quote-model';
import { InternationalTransfer } from '@/models/international-transfer-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { Wallet } from '@/models/wallet-model';
import { User } from '@/models/user-model';
import bcrypt from 'bcryptjs';
import * as nuvion from '@/services/nuvion.service';
import {
  addInternationalBeneficiary,
  createInternationalQuote,
  internationalCapabilities,
  submitInternationalTransfer,
} from '@/services/wallet-dashboard.service';

const queryValue = (value: any) => ({ select: () => ({ lean: async () => value }) });
const beneficiary = {
  _id: 'bene1',
  owner: 'owner1',
  financialEntityId: 'financial1',
  country: 'GB',
  currency: 'GBP',
  status: 'active',
  recipientName: 'Jane Smith',
  providerCounterpartyId: 'cp1',
  providerPaymentDetailId: 'pd1',
};
const providerQuote = {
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
};
const providerTransfer = {
  id: 'tx1',
  account_id: 'account1',
  entity_id: 'entity1',
  counterparty_id: 'cp1',
  payment_detail_id: 'pd1',
  amount: 100000,
  currency: 'NGN',
  status: 'successful',
  type: 'outflow',
  unique_reference: 'ura-intl-ref',
  applicable_fee: 100,
};

describe('Nuvion international wallet transfers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    process.env.ENABLE_INTERNATIONAL_TRANSFERS = 'true';
    process.env.NUVION_FX_ALLOWED_ROUTES = 'GB:GBP:fps';
    process.env.NUVION_FX_TRANSFER_FEES_MINOR = 'GB:GBP:100';
    process.env.NUVION_ENV = 'sandbox';
    (Wallet.findOne as jest.Mock).mockReturnValue(
      queryValue({
        _id: 'wallet1',
        owner: 'owner1',
        financialEntityId: 'financial1',
        legalMerchantId: 'merchant1',
        currency: 'NGN',
        providerAccountId: 'account1',
        status: 'active',
      })
    );
    (FinancialEntity.findOne as jest.Mock).mockReturnValue({
      lean: async () => ({
        providerEntityId: 'entity1',
        status: 'approved',
        displayName: 'A User',
      }),
    });
    (User.findById as jest.Mock).mockReturnValue({
      select: () => ({ lean: async () => ({ password: 'hash' }) }),
    });
    (nuvion.getNuvionAccount as jest.Mock).mockResolvedValue({
      id: 'account1',
      entity_id: 'entity1',
      currency: 'NGN',
      balance: { available: 1000000, current: 1000000 },
    });
    (nuvion.getNuvionPaymentDetail as jest.Mock).mockResolvedValue({
      id: 'pd1',
      entity_id: 'entity1',
      counterparty_id: 'cp1',
      payment_method: 'bank-transfer',
      currency: 'GBP',
      country: 'GB',
      scheme: 'fps',
      account_number: '12345678',
      account_holder_name: 'Jane Smith',
    });
    (Beneficiary.findOne as jest.Mock).mockReturnValue({
      select: async () => beneficiary,
      lean: async () => beneficiary,
    });
  });

  it('fails closed and only exposes operator-configured corridors', () => {
    process.env.ENABLE_INTERNATIONAL_TRANSFERS = 'false';
    expect(internationalCapabilities()).toEqual({
      enabled: false,
      sourceCurrency: 'NGN',
      routes: [],
    });
    process.env.ENABLE_INTERNATIONAL_TRANSFERS = 'true';
    expect(internationalCapabilities().routes).toEqual([
      { country: 'GB', currency: 'GBP', scheme: 'fps', feeMinor: 100 },
    ]);
  });

  it('reauthenticates and saves a foreign beneficiary only after exact provider detail readback', async () => {
    (nuvion.listNuvionCounterparties as jest.Mock).mockResolvedValue([]);
    (nuvion.createCounterparty as jest.Mock).mockResolvedValue({ id: 'cp1' });
    (nuvion.listNuvionPaymentDetails as jest.Mock).mockResolvedValue([]);
    (nuvion.createInternationalBankPaymentDetail as jest.Mock).mockResolvedValue({ id: 'pd1' });
    (Beneficiary.create as jest.Mock).mockResolvedValue({
      _id: 'bene1',
      status: 'active',
      bankName: 'Example Bank',
    });
    const result = await addInternationalBeneficiary('owner1', {
      recipientName: 'Jane Smith',
      country: 'GB',
      currency: 'GBP',
      accountNumber: '12345678',
      sortCode: '040004',
      bankName: 'Example Bank',
      password: 'password',
      confirmOwnership: true,
    });
    expect(nuvion.createInternationalBankPaymentDetail).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: 'entity1',
        counterpartyId: 'cp1',
        country: 'GB',
        currency: 'GBP',
        scheme: 'fps',
        accountNumber: '12345678',
        sortCode: '040004',
      })
    );
    expect(Beneficiary.create).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'owner1',
        financialEntityId: 'financial1',
        currency: 'GBP',
        status: 'active',
        accountNumberLast4: '5678',
      })
    );
    expect(result).toMatchObject({ id: 'bene1', status: 'active', accountNumberLast4: '5678' });
  });

  it('creates an exact source-currency quote for the selected saved beneficiary', async () => {
    (nuvion.createNuvionFXQuote as jest.Mock).mockResolvedValue(providerQuote);
    (FXQuote.create as jest.Mock).mockResolvedValue({ _id: 'localfx1' });
    const result = await createInternationalQuote('owner1', {
      beneficiaryId: 'bene1',
      amountMinor: 100000,
    });
    expect(nuvion.createNuvionFXQuote).toHaveBeenCalledWith({
      entityId: 'entity1',
      accountId: 'account1',
      fromCurrency: 'NGN',
      toCurrency: 'GBP',
      amountFrom: 100000,
    });
    expect(FXQuote.create).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'owner1',
        walletId: 'wallet1',
        beneficiaryId: 'bene1',
        sourceAmountMinor: 100000,
        targetAmountMinor: 5200,
        feeMinor: 100,
      })
    );
    expect(result).toMatchObject({
      id: 'localfx1',
      targetAmountMinor: 5200,
      feeMinor: 100,
      feeConfigured: true,
    });
  });

  it('does not call Nuvion for an unapproved corridor', async () => {
    (Beneficiary.findOne as jest.Mock).mockReturnValue({
      select: async () => ({ ...beneficiary, country: 'US', currency: 'USD' }),
    });
    await expect(
      createInternationalQuote('owner1', { beneficiaryId: 'bene1', amountMinor: 100000 })
    ).rejects.toMatchObject({ code: 'FX_ROUTE_NOT_APPROVED' });
    expect(nuvion.createNuvionFXQuote).not.toHaveBeenCalled();
  });

  it('submits only the provider-quoted NGN source amount with its FX quote ID', async () => {
    const savedQuote = {
      _id: 'localfx1',
      providerQuoteId: 'fx1',
      beneficiaryId: 'bene1',
      sourceAmountMinor: 100000,
      targetAmountMinor: 5200,
      targetCurrency: 'GBP',
      rate: 0.052,
    };
    (FXQuote.findOne as jest.Mock).mockResolvedValue(savedQuote);
    (InternationalTransfer.findOne as jest.Mock).mockResolvedValue(null);
    const attempt = {
      _id: 'attempt1',
      status: 'submitting',
      save: jest.fn(async function (this: any) {
        return this;
      }),
    };
    (InternationalTransfer.create as jest.Mock).mockImplementation(async (data: any) =>
      Object.assign(attempt, data)
    );
    (FXQuote.findOneAndUpdate as jest.Mock).mockResolvedValue(savedQuote);
    (Wallet.findOneAndUpdate as jest.Mock).mockResolvedValue({ _id: 'wallet1' });
    (Commission.countDocuments as jest.Mock).mockResolvedValue(0);
    (nuvion.getNuvionFXQuote as jest.Mock).mockResolvedValue(providerQuote);
    (nuvion.createBankTransfer as jest.Mock).mockImplementation(async (input: any) => ({
      ...providerTransfer,
      unique_reference: input.uniqueReference,
    }));
    const result = await submitInternationalTransfer('owner1', {
      quoteId: 'localfx1',
      password: 'password',
      requestKey: 'request-key-123456789',
    });
    expect(nuvion.createBankTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        amountMinor: 100000,
        currency: 'NGN',
        fxQuoteId: 'fx1',
        counterpartyId: 'cp1',
        paymentDetailId: 'pd1',
      })
    );
    expect(result).toMatchObject({
      status: 'successful',
      sourceAmountMinor: 100000,
      targetAmountMinor: 5200,
      feeMinor: 100,
    });
  });

  it('requires configured pre-transfer fees before submission', async () => {
    process.env.NUVION_FX_TRANSFER_FEES_MINOR = '';
    const savedQuote = {
      _id: 'localfx1',
      providerQuoteId: 'fx1',
      beneficiaryId: 'bene1',
      sourceAmountMinor: 100000,
      targetAmountMinor: 5200,
      targetCurrency: 'GBP',
      rate: 0.052,
    };
    (FXQuote.findOne as jest.Mock).mockResolvedValue(savedQuote);
    await expect(
      submitInternationalTransfer('owner1', {
        quoteId: 'localfx1',
        password: 'password',
        requestKey: 'request-key-123456789',
      })
    ).rejects.toMatchObject({ code: 'FX_FEE_UNAVAILABLE' });
    expect(nuvion.createBankTransfer).not.toHaveBeenCalled();
  });

  it('returns the same transfer attempt for a repeated idempotency key without a second provider call', async () => {
    (InternationalTransfer.findOne as jest.Mock).mockResolvedValue({
      _id: 'attempt1',
      fxQuoteId: 'localfx1',
      reference: 'ura-intl-ref',
      status: 'pending',
      sourceAmountMinor: 100000,
      targetAmountMinor: 5200,
      feeMinor: 100,
    });
    await expect(
      submitInternationalTransfer('owner1', {
        quoteId: 'localfx1',
        password: 'password',
        requestKey: 'request-key-123456789',
      })
    ).resolves.toMatchObject({ id: 'attempt1', status: 'pending', sourceAmountMinor: 100000 });
    expect(nuvion.getNuvionFXQuote).not.toHaveBeenCalled();
    expect(nuvion.createBankTransfer).not.toHaveBeenCalled();
  });

  it('rejects an expired provider quote before initiating a transfer', async () => {
    (FXQuote.findOne as jest.Mock).mockResolvedValue({
      _id: 'localfx1',
      providerQuoteId: 'fx1',
      beneficiaryId: 'bene1',
      sourceAmountMinor: 100000,
      targetAmountMinor: 5200,
      targetCurrency: 'GBP',
      rate: 0.052,
    });
    (InternationalTransfer.findOne as jest.Mock).mockResolvedValue(null);
    (nuvion.getNuvionFXQuote as jest.Mock).mockResolvedValue({
      ...providerQuote,
      quote: {
        ...providerQuote.quote,
        status: 'expired',
        expires_at: Date.now() - 1000,
        valid_for: 0,
      },
    });
    await expect(
      submitInternationalTransfer('owner1', {
        quoteId: 'localfx1',
        password: 'password',
        requestKey: 'request-key-123456789',
      })
    ).rejects.toMatchObject({ code: 'FX_QUOTE_EXPIRED_OR_CHANGED' });
    expect(nuvion.createBankTransfer).not.toHaveBeenCalled();
  });
});
