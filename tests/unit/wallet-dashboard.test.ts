jest.mock('@/models/beneficiary-model', () => ({
  Beneficiary: { find: jest.fn(), findOne: jest.fn(), create: jest.fn() },
}));
jest.mock('@/models/commission-model', () => ({
  Commission: { find: jest.fn(), countDocuments: jest.fn() },
}));
jest.mock('@/models/financial-entity-model', () => ({ FinancialEntity: { findOne: jest.fn() } }));
jest.mock('@/models/wallet-model', () => ({ Wallet: { findOne: jest.fn() } }));
jest.mock('@/models/withdrawal-model', () => ({
  Withdrawal: { findOne: jest.fn(), create: jest.fn() },
}));
jest.mock('@/models/user-model', () => ({ User: { findById: jest.fn() } }));
jest.mock('bcryptjs', () => ({ compare: jest.fn(async () => true) }));
jest.mock('@/services/nuvion.service', () => ({
  createBankTransfer: jest.fn(),
  createBankTransferPaymentDetail: jest.fn(),
  createCounterparty: jest.fn(),
  getNuvionAccount: jest.fn(),
  getNuvionAccountStatement: jest.fn(),
  getNuvionPaymentDetail: jest.fn(),
  getTransfer: jest.fn(),
  listAccountDetails: jest.fn(),
  listTransfers: jest.fn(),
  listNuvionCounterparties: jest.fn(),
  listNuvionPaymentDetails: jest.fn(),
}));

import { Wallet } from '@/models/wallet-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { Beneficiary } from '@/models/beneficiary-model';
import { User } from '@/models/user-model';
import bcrypt from 'bcryptjs';
import * as nuvion from '@/services/nuvion.service';
import {
  addBankBeneficiary,
  dashboard,
  statement,
  transactions,
  withdraw,
} from '@/services/wallet-dashboard.service';

const selectLean = (value: any) => ({ select: () => ({ lean: async () => value }) });

describe('Nuvion wallet dashboard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (bcrypt.compare as jest.Mock).mockResolvedValue(true);
    process.env.NUVION_ENV = 'sandbox';
    process.env.NUVION_NGN_BANK_TRANSFER_FEE_MINOR = '0';
    (Wallet.findOne as jest.Mock).mockReturnValue(
      selectLean({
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
  });

  it('uses provider available/current amounts and returns active receiving details', async () => {
    (nuvion.getNuvionAccount as jest.Mock).mockResolvedValue({
      id: 'account1',
      entity_id: 'entity1',
      currency: 'NGN',
      display_name: 'URA NGN Wallet',
      balance: { available: 95000, current: 100000 },
    });
    (nuvion.listAccountDetails as jest.Mock).mockResolvedValue([
      {
        id: 'details1',
        entity_id: 'entity1',
        account_id: 'account1',
        asset_type: 'fiat',
        currency: 'NGN',
        status: 'active',
        account_number: '0123456789',
        beneficiary_name: 'A User',
        issuer: { name: 'Nuvion Bank' },
      },
    ]);
    const result = await dashboard('owner1');
    expect(nuvion.getNuvionAccount).toHaveBeenCalledWith('account1', 'entity1');
    expect(result.balance).toEqual({
      availableMinor: 95000,
      pendingMinor: 5000,
      currentMinor: 100000,
    });
    expect(result.receivingAccount).toEqual({
      accountNumber: '0123456789',
      bankName: 'Nuvion Bank',
      accountHolderName: 'A User',
      status: 'active',
    });
  });

  it('does not contact a provider account when the financial entity is not approved', async () => {
    (FinancialEntity.findOne as jest.Mock).mockReturnValue({
      lean: async () => ({ providerEntityId: 'entity1', status: 'pending' }),
    });
    await expect(dashboard('owner1')).rejects.toMatchObject({ code: 'WALLET_ENTITY_NOT_APPROVED' });
    expect(nuvion.getNuvionAccount).not.toHaveBeenCalled();
  });

  it('passes statement filters only for the authenticated wallet account', async () => {
    (nuvion.getNuvionAccountStatement as jest.Mock).mockResolvedValue({
      account_id: 'account1',
      transactions: [],
      balances: {},
    });
    await statement('owner1', { year: 2026, month: 12, includePending: true });
    expect(nuvion.getNuvionAccountStatement).toHaveBeenCalledWith({
      accountId: 'account1',
      entityId: 'entity1',
      year: 2026,
      month: 12,
      includePending: true,
      limit: 100,
    });
  });

  it('scopes transaction pagination to the wallet account and owning entity', async () => {
    (nuvion.listTransfers as jest.Mock).mockResolvedValue({ transfers: [], nextCursor: 'cursor2' });
    const result = await transactions('owner1', { limit: 10, cursor: 'cursor1', type: 'outflow' });
    expect(nuvion.listTransfers).toHaveBeenCalledWith({
      accountId: 'account1',
      entityId: 'entity1',
      limit: 10,
      cursor: 'cursor1',
      type: 'outflow',
    });
    expect(result.nextCursor).toBe('cursor2');
  });

  it('activates a beneficiary only when Nuvion returns matching entity, bank, account and holder details', async () => {
    (User.findById as jest.Mock).mockReturnValue({
      select: () => ({ lean: async () => ({ email: 'owner@example.com', password: 'hash' }) }),
    });
    (Beneficiary.findOne as jest.Mock).mockResolvedValue(null);
    (nuvion.listNuvionCounterparties as jest.Mock).mockResolvedValue([]);
    (nuvion.createCounterparty as jest.Mock).mockResolvedValue({ id: 'cp1' });
    (nuvion.listNuvionPaymentDetails as jest.Mock).mockResolvedValue([]);
    (nuvion.createBankTransferPaymentDetail as jest.Mock).mockResolvedValue({ id: 'pd1' });
    (nuvion.getNuvionPaymentDetail as jest.Mock).mockResolvedValue({
      id: 'pd1',
      entity_id: 'entity1',
      counterparty_id: 'cp1',
      payment_method: 'bank-transfer',
      currency: 'NGN',
      account_number: '0123456789',
      account_holder_name: 'A User',
      bank_code: '044',
    });
    (Beneficiary.create as jest.Mock).mockResolvedValue({ _id: 'beneficiary1', status: 'active' });
    const result = await addBankBeneficiary('owner1', {
      accountName: 'A User',
      accountNumber: '0123456789',
      bankCode: '044',
      bankName: 'Access Bank',
      confirmOwnership: true,
      password: 'correct-password',
    });
    expect(result.status).toBe('active');
    expect(Beneficiary.create).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'owner1',
        financialEntityId: 'financial1',
        status: 'active',
      })
    );
  });

  it('rejects a beneficiary whose provider payment detail has different bank routing data', async () => {
    (User.findById as jest.Mock).mockReturnValue({
      select: () => ({ lean: async () => ({ email: 'owner@example.com', password: 'hash' }) }),
    });
    (Beneficiary.findOne as jest.Mock).mockResolvedValue(null);
    (nuvion.listNuvionCounterparties as jest.Mock).mockResolvedValue([]);
    (nuvion.createCounterparty as jest.Mock).mockResolvedValue({ id: 'cp1' });
    (nuvion.listNuvionPaymentDetails as jest.Mock).mockResolvedValue([]);
    (nuvion.createBankTransferPaymentDetail as jest.Mock).mockResolvedValue({ id: 'pd1' });
    (nuvion.getNuvionPaymentDetail as jest.Mock).mockResolvedValue({
      id: 'pd1',
      entity_id: 'entity1',
      counterparty_id: 'cp1',
      payment_method: 'bank-transfer',
      currency: 'NGN',
      account_number: '0123456789',
      account_holder_name: 'A User',
      bank_code: '999',
    });
    await expect(
      addBankBeneficiary('owner1', {
        accountName: 'A User',
        accountNumber: '0123456789',
        bankCode: '044',
        bankName: 'Access Bank',
        confirmOwnership: true,
        password: 'correct-password',
      })
    ).rejects.toMatchObject({ code: 'BENEFICIARY_PROVIDER_MISMATCH' });
    expect(Beneficiary.create).not.toHaveBeenCalled();
  });

  it('rejects a beneficiary outside the authenticated owner and financial entity before sending', async () => {
    (User.findById as jest.Mock).mockReturnValue({
      select: () => ({ lean: async () => ({ password: 'hash' }) }),
    });
    (Beneficiary.findOne as jest.Mock).mockReturnValue({ select: async () => null });
    await expect(
      withdraw('owner1', {
        beneficiaryId: 'foreign-beneficiary',
        amountMinor: 5000,
        password: 'correct-password',
        requestKey: 'request-key-123456',
        actionType: 'withdrawal',
      })
    ).rejects.toMatchObject({ code: 'BENEFICIARY_NOT_FOUND' });
    expect(Beneficiary.findOne).toHaveBeenCalledWith({
      _id: 'foreign-beneficiary',
      owner: 'owner1',
      financialEntityId: 'financial1',
      environment: 'sandbox',
      status: 'active',
      rail: 'bank-transfer',
    });
    expect(nuvion.createBankTransfer).not.toHaveBeenCalled();
  });

  it('does not initiate a transfer if a provider-confirmed fee was not configured', async () => {
    delete process.env.NUVION_NGN_BANK_TRANSFER_FEE_MINOR;
    (User.findById as jest.Mock).mockReturnValue({
      select: () => ({ lean: async () => ({ password: 'hash' }) }),
    });
    await expect(
      withdraw('owner1', {
        beneficiaryId: 'beneficiary1',
        amountMinor: 5000,
        password: 'correct-password',
        requestKey: 'request-key-123456',
      })
    ).rejects.toMatchObject({ code: 'FEE_QUOTE_UNAVAILABLE' });
    expect(nuvion.createBankTransfer).not.toHaveBeenCalled();
  });
});
