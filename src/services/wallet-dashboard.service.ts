import { randomUUID } from 'crypto';
import bcrypt from 'bcryptjs';
import speakeasy from 'speakeasy';
import { Beneficiary } from '@/models/beneficiary-model';
import { Commission } from '@/models/commission-model';
import { FXQuote } from '@/models/fx-quote-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { InternationalTransfer } from '@/models/international-transfer-model';
import { Wallet } from '@/models/wallet-model';
import { Withdrawal } from '@/models/withdrawal-model';
import { User } from '@/models/user-model';
import {
  createBankTransfer,
  createBankTransferPaymentDetail,
  createInternationalBankPaymentDetail,
  createNuvionFXQuote,
  createCounterparty,
  getNuvionAccount,
  getNuvionAccountStatement,
  getNuvionPaymentDetail,
  getNuvionFXQuote,
  getTransfer,
  listAccountDetails,
  listNuvionCounterparties,
  listNuvionPaymentDetails,
  listTransfers,
  NuvionError,
} from '@/services/nuvion.service';

const fail = (status: number, code: string, message: string): never => {
  const error: any = new Error(message);
  error.status = status;
  error.code = code;
  throw error;
};

type FXRoute = { country: string; currency: string; scheme: string; feeMinor: number | null };
function configuredFXRoutes(): FXRoute[] {
  const fees = new Map<string, number>();
  for (const item of String(process.env.NUVION_FX_TRANSFER_FEES_MINOR || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)) {
    const [country, currency, amount, extra] = item.split(':');
    const n = Number(amount);
    if (
      /^[A-Z]{2}$/.test(country || '') &&
      /^[A-Z]{3}$/.test(currency || '') &&
      extra === undefined &&
      Number.isSafeInteger(n) &&
      n >= 0
    )
      fees.set(`${country}:${currency}`, n);
  }
  return String(process.env.NUVION_FX_ALLOWED_ROUTES || '')
    .split(',')
    .map(value => value.trim().toUpperCase())
    .filter(Boolean)
    .flatMap(item => {
      const [country, currency, scheme, extra] = item.split(':');
      if (
        !/^[A-Z]{2}$/.test(country || '') ||
        !/^[A-Z]{3}$/.test(currency || '') ||
        !/^[A-Z0-9_]+$/.test(scheme || '') ||
        extra !== undefined ||
        currency === 'NGN'
      )
        return [];
      return [
        {
          country,
          currency,
          scheme: scheme.toLowerCase(),
          feeMinor: fees.get(`${country}:${currency}`) ?? null,
        },
      ];
    });
}

export function internationalCapabilities() {
  return {
    enabled: process.env.ENABLE_INTERNATIONAL_TRANSFERS === 'true',
    sourceCurrency: 'NGN',
    routes: process.env.ENABLE_INTERNATIONAL_TRANSFERS === 'true' ? configuredFXRoutes() : [],
  };
}

async function ownedWallet(ownerId: string) {
  const configuredEnvironment = String(
    process.env.NUVION_ENV || process.env.NUVION_ENVIRONMENT || ''
  )
    .trim()
    .toLowerCase();
  const environment =
    configuredEnvironment === 'production' ||
    configuredEnvironment === 'live' ||
    (!configuredEnvironment && process.env.NODE_ENV === 'production')
      ? 'production'
      : 'sandbox';
  const wallet = (await Wallet.findOne({
    owner: ownerId,
    provider: 'nuvion',
    environment,
    purpose: 'personal',
    isPrimary: true,
    status: 'active',
  })
    .select('+providerAccountId')
    .lean()) as any;
  if (!wallet?.providerAccountId)
    fail(404, 'WALLET_NOT_ACTIVE', 'Your personal URA Wallet is not active yet.');
  const entity = (await FinancialEntity.findOne({
    _id: wallet.financialEntityId,
    owner: ownerId,
    provider: 'nuvion',
    environment,
    status: 'approved',
  }).lean()) as any;
  if (!entity?.providerEntityId)
    fail(403, 'WALLET_ENTITY_NOT_APPROVED', 'The wallet financial entity is not approved.');
  if (entity.status !== 'approved')
    fail(403, 'WALLET_ENTITY_NOT_APPROVED', 'The wallet financial entity is not approved.');
  return {
    wallet,
    entity,
    accountId: wallet.providerAccountId as string,
    entityId: entity.providerEntityId as string,
    environment,
  };
}

export async function dashboard(ownerId: string) {
  const { wallet, entity, accountId, entityId } = await ownedWallet(ownerId);
  const [account, details] = await Promise.all([
    getNuvionAccount(accountId, entityId),
    listAccountDetails({ accountId, entityId, status: 'active' }),
  ]);
  if (
    account.id !== accountId ||
    account.entity_id !== entityId ||
    account.currency !== wallet.currency ||
    account.deleted
  ) {
    fail(
      502,
      'PROVIDER_ACCOUNT_MISMATCH',
      'Nuvion returned an account that does not match this wallet.'
    );
  }
  const receiving = details.find(
    item =>
      item.account_id === accountId &&
      item.entity_id === entityId &&
      item.asset_type === 'fiat' &&
      item.currency === wallet.currency &&
      item.status === 'active'
  );
  const availableMinor = Number(account.balance?.available);
  const currentMinor = Number(account.balance?.current);
  if (
    !Number.isSafeInteger(availableMinor) ||
    availableMinor < 0 ||
    !Number.isSafeInteger(currentMinor) ||
    currentMinor < 0
  ) {
    fail(502, 'INVALID_PROVIDER_BALANCE', 'Nuvion returned an invalid wallet balance.');
  }
  return {
    wallet: {
      currency: account.currency,
      accountId: account.id,
      displayName: account.display_name,
      status: wallet.status,
    },
    balance: {
      availableMinor,
      pendingMinor: Math.max(0, currentMinor - availableMinor),
      currentMinor,
    },
    receivingAccount: receiving
      ? {
          accountNumber: receiving.account_number || null,
          bankName: receiving.issuer?.name || receiving.issuer?.short_name || null,
          accountHolderName: receiving.beneficiary_name || receiving.name || null,
          status: receiving.status,
        }
      : null,
    entity: { legalName: entity.displayName || entity.legalName || null },
  };
}

export async function transactions(
  ownerId: string,
  opts: { limit?: number; cursor?: string; type?: 'inflow' | 'outflow'; paymentType?: string }
) {
  const { accountId, entityId } = await ownedWallet(ownerId);
  const result = await listTransfers({
    accountId,
    entityId,
    limit: Math.min(100, Math.max(1, opts.limit || 20)),
    ...(opts.cursor ? { cursor: opts.cursor } : {}),
    ...(opts.type ? { type: opts.type } : {}),
    ...(opts.paymentType ? { paymentType: opts.paymentType } : {}),
  });
  return {
    data: result.transfers.map(row => ({
      id: row.id,
      date: row.created ? new Date(row.created).toISOString() : null,
      direction: row.type,
      status: row.status,
      amountMinor: row.amount,
      feeMinor: row.applicable_fee || 0,
      currency: row.currency,
      reference: row.unique_reference || null,
      description: row.narration || row.payment_type,
      kind: String(row.unique_reference || '').startsWith('ura-fee-')
        ? 'commission'
        : row.payment_type === 'bank-transfer' && row.type === 'outflow'
          ? 'withdrawal'
          : row.payment_type,
    })),
    nextCursor: result.nextCursor || null,
  };
}

export async function commissions(ownerId: string, limit = 50) {
  const { wallet } = await ownedWallet(ownerId);
  const rows = await Commission.find({ merchantId: wallet.legalMerchantId })
    .sort({ createdAt: -1 })
    .limit(Math.min(100, Math.max(1, limit)))
    .lean();
  return rows.map(row => ({
    id: String(row._id),
    reference: row.reference,
    grossAmountMinor: row.grossAmountMinor,
    amountMinor: row.amountMinor,
    expectedNetMinor: row.expectedNetMinor,
    collectedAmountMinor: row.status === 'collected' ? row.amountMinor : 0,
    outstandingAmountMinor: ['queued', 'sending', 'pending', 'held', 'failed', 'review'].includes(
      row.status
    )
      ? row.amountMinor
      : 0,
    currency: row.currency,
    status: row.status,
    createdAt: row.createdAt,
  }));
}

export async function statement(
  ownerId: string,
  options: {
    year?: number;
    month?: number;
    startDate?: string;
    endDate?: string;
    cursor?: string;
    includePending?: boolean;
  }
) {
  const { accountId, entityId } = await ownedWallet(ownerId);
  return getNuvionAccountStatement({ accountId, entityId, ...options, limit: 100 });
}

export async function transferFeeQuote(ownerId: string) {
  await ownedWallet(ownerId);
  const configured = String(process.env.NUVION_NGN_BANK_TRANSFER_FEE_MINOR || '').trim();
  const feeMinor = configured === '' ? null : Number(configured);
  if (feeMinor !== null && (!Number.isSafeInteger(feeMinor) || feeMinor < 0))
    fail(
      503,
      'FEE_CONFIGURATION_INVALID',
      'Wallet transfers are unavailable because the provider fee configuration is invalid.'
    );
  return { currency: 'NGN', feeMinor, available: feeMinor !== null };
}

export async function listBeneficiaries(ownerId: string) {
  const { wallet, environment } = await ownedWallet(ownerId);
  const rows = await Beneficiary.find({
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    provider: 'nuvion',
    environment,
    status: { $ne: 'disabled' },
  })
    .sort({ createdAt: -1 })
    .lean();
  return rows.map(row => ({
    id: String(row._id),
    recipientName: row.recipientName,
    country: row.country,
    currency: row.currency,
    rail: row.rail,
    bankName: row.bankName || null,
    accountNumberLast4: row.accountNumberLast4 || null,
    status: row.status,
    createdAt: row.createdAt,
  }));
}

export async function addBankBeneficiary(
  ownerId: string,
  input: {
    accountName: string;
    accountNumber: string;
    bankCode: string;
    bankName: string;
    confirmOwnership: boolean;
    password: string;
    mfaCode?: string;
  }
) {
  const { wallet, entity, environment } = await ownedWallet(ownerId);
  await verifyPassword(ownerId, input.password, input.mfaCode);
  const name = input.accountName.trim();
  const accountNumber = input.accountNumber.trim();
  const bankCode = input.bankCode.trim();
  if (!input.confirmOwnership)
    fail(
      400,
      'OWNERSHIP_CONFIRMATION_REQUIRED',
      'Confirm that you own or are authorised to use this bank account.'
    );
  if (
    !name ||
    !/^\d{10}$/.test(accountNumber) ||
    !/^\d{3,6}$/.test(bankCode) ||
    !input.bankName.trim()
  )
    fail(
      400,
      'INVALID_BENEFICIARY',
      'Enter a valid Nigerian bank account and confirmed account holder name.'
    );
  const local = await Beneficiary.findOne({
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    environment,
    rail: 'bank-transfer',
    bankName: input.bankName.trim(),
    accountNumberLast4: accountNumber.slice(-4),
    recipientName: name,
  });
  if (local)
    return {
      id: String(local._id),
      recipientName: local.recipientName,
      bankName: local.bankName,
      accountNumberLast4: local.accountNumberLast4,
      status: local.status,
    };
  const user = await User.findById(ownerId).select('email').lean();
  const nickname = `${input.bankName.trim()}-${accountNumber.slice(-4)}`.slice(0, 100);
  const knownCounterparties = await listNuvionCounterparties(entity.providerEntityId);
  const candidates = knownCounterparties.filter(
    item =>
      item.nickname === nickname &&
      String((item.profile as any)?.full_name || (item.profile as any)?.legal_name || '')
        .trim()
        .toLocaleLowerCase() === name.toLocaleLowerCase()
  );
  if (candidates.length > 1)
    fail(
      409,
      'BENEFICIARY_PROVIDER_DUPLICATE',
      'Multiple matching provider beneficiaries need support review.'
    );
  const counterparty =
    candidates[0] ||
    (await createCounterparty({
      type: 'individual',
      nickname,
      legalName: name,
      ...(user?.email ? { email: user.email } : {}),
      country: 'NG',
      relationship: 'self',
      entityId: entity.providerEntityId,
    }));
  const knownDetails = await listNuvionPaymentDetails(entity.providerEntityId, counterparty!.id);
  const matchingDetails = knownDetails.filter(
    item =>
      item.payment_method === 'bank-transfer' &&
      item.currency === 'NGN' &&
      item.account_number === accountNumber &&
      (item as any).bank_code === bankCode
  );
  if (matchingDetails.length > 1)
    fail(
      409,
      'BENEFICIARY_PROVIDER_DUPLICATE',
      'Multiple matching provider payment details need support review.'
    );
  const detail =
    matchingDetails[0] ||
    (await createBankTransferPaymentDetail({
      counterpartyId: counterparty.id,
      currency: 'NGN',
      country: 'NG',
      scheme: 'nip',
      accountHolderName: name,
      accountNumber,
      bankCode,
      entityId: entity.providerEntityId,
    }));
  const providerDetail = await getNuvionPaymentDetail(detail.id, entity.providerEntityId);
  if (
    (providerDetail.entity_id && providerDetail.entity_id !== entity.providerEntityId) ||
    providerDetail.counterparty_id !== counterparty.id ||
    providerDetail.payment_method !== 'bank-transfer' ||
    providerDetail.currency !== 'NGN' ||
    providerDetail.account_number !== accountNumber ||
    providerDetail.bank_code !== bankCode
  )
    fail(
      502,
      'BENEFICIARY_PROVIDER_MISMATCH',
      'Nuvion did not confirm these beneficiary routing details.'
    );
  const providerName = String(providerDetail.account_holder_name || '')
    .trim()
    .toLocaleLowerCase();
  const beneficiaryStatus = providerName === name.toLocaleLowerCase() ? 'active' : 'pending';
  const beneficiary = await Beneficiary.create({
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    provider: 'nuvion',
    environment,
    providerCounterpartyId: counterparty.id,
    providerPaymentDetailId: detail.id,
    recipientName: name,
    country: 'NG',
    currency: 'NGN',
    rail: 'bank-transfer',
    bankName: input.bankName.trim(),
    accountNumberLast4: accountNumber.slice(-4),
    status: beneficiaryStatus,
  });
  return {
    id: String(beneficiary._id),
    recipientName: name,
    bankName: input.bankName.trim(),
    accountNumberLast4: accountNumber.slice(-4),
    status: beneficiary.status,
  };
}

async function verifyPassword(ownerId: string, password: string, mfaCode?: string) {
  if (!password || password.length > 256)
    fail(
      401,
      'TRANSACTION_AUTH_REQUIRED',
      'Enter your account password to authorise this transfer.'
    );
  const user = (await User.findById(ownerId)
    .select('+password +twoFactorSecret +mfaRecoveryCodes')
    .lean()) as any;
  if (!user?.password || !(await bcrypt.compare(password, user.password)))
    fail(401, 'TRANSACTION_AUTH_FAILED', 'Transaction authorisation failed.');
  if (user.twoFactorEnabled) {
    const validTotp = Boolean(
      user.twoFactorSecret &&
      mfaCode &&
      speakeasy.totp.verify({
        secret: user.twoFactorSecret,
        encoding: 'base32',
        token: mfaCode,
        window: 1,
      })
    );
    const validRecovery = Boolean(
      mfaCode &&
      Array.isArray(user.mfaRecoveryCodes) &&
      (await Promise.all(
        user.mfaRecoveryCodes.map((hash: string) => bcrypt.compare(mfaCode, hash))
      ).then((matches: boolean[]) => matches.some(Boolean)))
    );
    if (!validTotp && !validRecovery)
      fail(
        401,
        'TRANSACTION_MFA_REQUIRED',
        'Enter a valid two-factor code to authorise this transfer.'
      );
  }
}

export async function internationalBeneficiaries(ownerId: string) {
  const { wallet, environment } = await ownedWallet(ownerId);
  const rows = await Beneficiary.find({
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    provider: 'nuvion',
    environment,
    rail: 'bank-transfer',
    status: 'active',
    currency: { $ne: 'NGN' },
  })
    .sort({ createdAt: -1 })
    .lean();
  return rows.map(row => ({
    id: String(row._id),
    recipientName: row.recipientName,
    country: row.country,
    currency: row.currency,
    bankName: row.bankName || null,
    accountNumberLast4: row.accountNumberLast4 || null,
    status: row.status,
  }));
}

export async function addInternationalBeneficiary(
  ownerId: string,
  input: {
    recipientName: string;
    country: string;
    currency: string;
    accountNumber?: string;
    bankName?: string;
    sortCode?: string;
    iban?: string;
    routingNumber?: string;
    accountType?: string;
    bankAddress?: {
      line1: string;
      city: string;
      country: string;
      state?: string;
      postalCode?: string;
    };
    password: string;
    mfaCode?: string;
    confirmOwnership: boolean;
  }
) {
  if (process.env.ENABLE_INTERNATIONAL_TRANSFERS !== 'true')
    fail(503, 'INTERNATIONAL_TRANSFERS_DISABLED', 'International transfers are not enabled.');
  const route = configuredFXRoutes().find(
    item =>
      item.country === input.country.toUpperCase() && item.currency === input.currency.toUpperCase()
  );
  if (!route)
    return fail(
      403,
      'FX_ROUTE_NOT_APPROVED',
      'This destination corridor is not approved for URA transfers.'
    );
  if (!input.confirmOwnership)
    fail(
      400,
      'BENEFICIARY_CONFIRMATION_REQUIRED',
      'Confirm that you are authorised to use this beneficiary account.'
    );
  await verifyPassword(ownerId, input.password, input.mfaCode);
  const { wallet, entity, environment } = await ownedWallet(ownerId);
  const name = input.recipientName.trim();
  const accountNumber = String(input.accountNumber || '').trim();
  const iban = String(input.iban || '')
    .trim()
    .toUpperCase();
  if (
    !name ||
    name.length > 180 ||
    (!accountNumber && !iban) ||
    accountNumber.length > 64 ||
    iban.length > 64
  )
    fail(
      400,
      'INVALID_INTERNATIONAL_BENEFICIARY',
      'Enter the recipient name and required bank account details.'
    );
  if (route.scheme === 'fps' && (!accountNumber || !input.sortCode))
    return fail(
      400,
      'INVALID_INTERNATIONAL_BENEFICIARY',
      'UK FPS requires an account number and sort code.'
    );
  if (route.scheme === 'sepa' && !iban)
    return fail(400, 'INVALID_INTERNATIONAL_BENEFICIARY', 'SEPA requires an IBAN.');
  if (
    ['ach', 'wire', 'rtp'].includes(route.scheme) &&
    (!accountNumber ||
      !input.routingNumber ||
      !input.accountType ||
      !input.bankAddress?.line1 ||
      !input.bankAddress?.city ||
      !input.bankAddress?.state ||
      !input.bankAddress?.postalCode)
  )
    return fail(
      400,
      'INVALID_INTERNATIONAL_BENEFICIARY',
      'This US bank route requires account, routing, account type and full bank address details.'
    );
  if (input.bankAddress && input.bankAddress.country.toUpperCase() !== route.country)
    return fail(
      400,
      'INVALID_INTERNATIONAL_BENEFICIARY',
      'Bank address country must match the destination route.'
    );
  const accountTail = (accountNumber || iban).slice(-4);
  const nickname = `${name}-${route.country}-${route.currency}-${accountTail}`.slice(0, 100);
  const known = await listNuvionCounterparties(entity.providerEntityId);
  const profileName = (row: any) =>
    String(
      row.profile?.full_name ||
        row.profile?.legal_name ||
        [row.profile?.first_name, row.profile?.last_name].filter(Boolean).join(' ')
    )
      .trim()
      .toLowerCase();
  const matches = known.filter(
    row => row.nickname === nickname && profileName(row) === name.toLowerCase()
  );
  if (matches.length > 1)
    return fail(
      409,
      'BENEFICIARY_PROVIDER_DUPLICATE',
      'Multiple matching provider counterparties require support review.'
    );
  let counterparty = matches[0];
  if (!counterparty) {
    const [firstName, ...lastParts] = name.split(/\s+/);
    try {
      counterparty = await createCounterparty({
        type: 'individual',
        nickname,
        legalName: name,
        firstName,
        lastName: lastParts.join(' ') || firstName,
        country: route.country,
        relationship: 'beneficiary',
        entityId: entity.providerEntityId,
      });
    } catch (error) {
      const after = await listNuvionCounterparties(entity.providerEntityId).catch(() => []);
      const recovered = after.filter(
        row => row.nickname === nickname && profileName(row) === name.toLowerCase()
      );
      if (recovered.length === 1) counterparty = recovered[0];
      else throw error;
    }
  }
  if (!counterparty)
    return fail(
      502,
      'BENEFICIARY_PROVIDER_UNKNOWN',
      'Nuvion beneficiary setup could not be confirmed. Check provider records before retrying.'
    );
  const knownDetails = await listNuvionPaymentDetails(entity.providerEntityId, counterparty.id);
  const existing = knownDetails.filter(
    row =>
      row.payment_method === 'bank-transfer' &&
      row.currency === route.currency &&
      row.country === route.country &&
      row.scheme === route.scheme &&
      (iban ? row.iban === iban : row.account_number === accountNumber)
  );
  if (existing.length > 1)
    return fail(
      409,
      'BENEFICIARY_PROVIDER_DUPLICATE',
      'Multiple matching provider payment details require support review.'
    );
  const detail =
    existing[0] ||
    (await createInternationalBankPaymentDetail({
      entityId: entity.providerEntityId,
      counterpartyId: counterparty!.id,
      country: route.country,
      currency: route.currency,
      scheme: route.scheme,
      accountHolderName: name,
      ...(accountNumber ? { accountNumber } : {}),
      ...(input.bankName ? { bankName: input.bankName } : {}),
      ...(input.sortCode ? { sortCode: input.sortCode } : {}),
      ...(iban ? { iban } : {}),
      ...(input.routingNumber ? { routingNumber: input.routingNumber } : {}),
      ...(input.accountType ? { accountType: input.accountType } : {}),
      ...(input.bankAddress
        ? {
            bankAddress: {
              line1: input.bankAddress.line1.trim(),
              city: input.bankAddress.city.trim(),
              country: route.country,
              ...(input.bankAddress.state ? { state: input.bankAddress.state.trim() } : {}),
              ...(input.bankAddress.postalCode
                ? { postal_code: input.bankAddress.postalCode.trim() }
                : {}),
            },
          }
        : {}),
    }));
  const providerDetail = await getNuvionPaymentDetail(detail.id, entity.providerEntityId);
  if (
    (providerDetail.entity_id && providerDetail.entity_id !== entity.providerEntityId) ||
    providerDetail.counterparty_id !== counterparty.id ||
    providerDetail.payment_method !== 'bank-transfer' ||
    providerDetail.currency !== route.currency ||
    providerDetail.country !== route.country ||
    providerDetail.scheme !== route.scheme ||
    (iban ? providerDetail.iban !== iban : providerDetail.account_number !== accountNumber)
  )
    fail(
      502,
      'BENEFICIARY_PROVIDER_MISMATCH',
      'Nuvion returned bank details that do not match this beneficiary.'
    );
  const providerName = String(providerDetail.account_holder_name || '')
    .trim()
    .toLowerCase();
  const status = providerName === name.toLowerCase() ? 'active' : 'pending';
  const beneficiary = await Beneficiary.create({
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    provider: 'nuvion',
    environment,
    providerCounterpartyId: counterparty.id,
    providerPaymentDetailId: detail.id,
    recipientName: name,
    country: route.country,
    currency: route.currency,
    rail: 'bank-transfer',
    ...(providerDetail.bank_name || input.bankName
      ? { bankName: providerDetail.bank_name || input.bankName!.trim() }
      : {}),
    accountNumberLast4: accountTail,
    status,
  });
  return {
    id: String(beneficiary._id),
    recipientName: name,
    country: route.country,
    currency: route.currency,
    bankName: beneficiary.bankName || null,
    accountNumberLast4: accountTail,
    status,
  };
}

export async function createInternationalQuote(
  ownerId: string,
  input: { beneficiaryId: string; amountMinor: number }
) {
  if (process.env.ENABLE_INTERNATIONAL_TRANSFERS !== 'true')
    fail(503, 'INTERNATIONAL_TRANSFERS_DISABLED', 'International transfers are not enabled.');
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
    fail(400, 'INVALID_FX_AMOUNT', 'Enter a valid NGN amount in kobo.');
  const { wallet, accountId, entityId, environment } = await ownedWallet(ownerId);
  const beneficiary = await Beneficiary.findOne({
    _id: input.beneficiaryId,
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    environment,
    provider: 'nuvion',
    status: 'active',
    rail: 'bank-transfer',
    currency: { $ne: 'NGN' },
  }).select('+providerCounterpartyId +providerPaymentDetailId');
  if (!beneficiary)
    return fail(
      404,
      'BENEFICIARY_NOT_FOUND',
      'This active international beneficiary is not available to this wallet.'
    );
  const route = configuredFXRoutes().find(
    item => item.country === beneficiary.country && item.currency === beneficiary.currency
  );
  if (!route)
    return fail(
      403,
      'FX_ROUTE_NOT_APPROVED',
      'This destination corridor is not approved for URA transfers.'
    );
  const detailId = (beneficiary as any).providerPaymentDetailId as string | undefined;
  const counterpartyId = (beneficiary as any).providerCounterpartyId as string | undefined;
  if (!detailId || !counterpartyId)
    return fail(
      409,
      'BENEFICIARY_NOT_VERIFIED',
      'The beneficiary is missing provider routing details.'
    );
  const detail = await getNuvionPaymentDetail(detailId!, entityId);
  if (
    (detail.entity_id && detail.entity_id !== entityId) ||
    detail.counterparty_id !== counterpartyId ||
    detail.currency !== route.currency ||
    detail.country !== route.country ||
    detail.scheme !== route.scheme ||
    detail.payment_method !== 'bank-transfer'
  )
    return fail(
      409,
      'BENEFICIARY_NOT_VERIFIED',
      'Provider beneficiary details changed or do not match the approved route.'
    );
  if (route.feeMinor !== null && !Number.isSafeInteger(input.amountMinor + route.feeMinor))
    return fail(
      400,
      'INVALID_FX_AMOUNT',
      'Amount and transfer fee exceed the supported transaction range.'
    );
  const account = await getNuvionAccount(accountId, entityId);
  if (
    account.currency !== 'NGN' ||
    account.id !== accountId ||
    account.entity_id !== entityId ||
    !Number.isSafeInteger(account.balance?.available) ||
    account.balance.available < input.amountMinor + (route.feeMinor || 0)
  )
    return fail(
      400,
      'INSUFFICIENT_FUNDS',
      'The available NGN wallet balance is too low for this transfer and its configured fee.'
    );
  const quote = await createNuvionFXQuote({
    entityId,
    accountId,
    fromCurrency: 'NGN',
    toCurrency: route.currency,
    amountFrom: input.amountMinor,
  });
  if (
    quote.from !== 'NGN' ||
    quote.to !== route.currency ||
    quote.amount_from !== input.amountMinor ||
    quote.quote.status !== 'active' ||
    quote.quote.expires_at <= Date.now() ||
    !Number.isSafeInteger(quote.amount_to) ||
    quote.amount_to <= 0
  )
    return fail(
      502,
      'INVALID_PROVIDER_FX_QUOTE',
      'Nuvion returned an invalid or expired FX quote.'
    );
  const saved = await FXQuote.create({
    owner: ownerId,
    walletId: wallet._id,
    beneficiaryId: beneficiary._id,
    provider: 'nuvion',
    environment,
    providerQuoteId: quote.id,
    reference: `ura-fx-${randomUUID()}`,
    sourceCurrency: quote.from,
    targetCurrency: quote.to,
    sourceAmountMinor: quote.amount_from,
    targetAmountMinor: quote.amount_to,
    rate: quote.rate,
    ...(route.feeMinor !== null ? { feeMinor: route.feeMinor } : {}),
    status: 'quoted',
    expiresAt: new Date(quote.quote.expires_at),
  });
  return {
    id: String(saved._id),
    sourceCurrency: quote.from,
    targetCurrency: quote.to,
    sourceAmountMinor: quote.amount_from,
    targetAmountMinor: quote.amount_to,
    exchangeRate: quote.rate,
    feeMinor: route.feeMinor,
    expiresAt: quote.quote.expires_at,
    validForSeconds: quote.quote.valid_for,
    feeConfigured: route.feeMinor !== null,
  };
}

function transferStatus(status: string): 'successful' | 'failed' | 'pending' {
  return status === 'successful' ? 'successful' : status === 'failed' ? 'failed' : 'pending';
}

export async function submitInternationalTransfer(
  ownerId: string,
  input: { quoteId: string; password: string; mfaCode?: string; requestKey: string }
) {
  if (process.env.ENABLE_INTERNATIONAL_TRANSFERS !== 'true')
    fail(503, 'INTERNATIONAL_TRANSFERS_DISABLED', 'International transfers are not enabled.');
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(input.requestKey))
    fail(400, 'INVALID_REQUEST_KEY', 'A valid idempotency key is required.');
  await verifyPassword(ownerId, input.password, input.mfaCode);
  const { wallet, accountId, entityId, environment } = await ownedWallet(ownerId);
  const prior = await InternationalTransfer.findOne({
    walletId: wallet._id,
    requestKey: input.requestKey,
  });
  if (prior) {
    if (String(prior.fxQuoteId) !== input.quoteId)
      return fail(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This request key already belongs to another international transfer.'
      );
    return {
      id: String(prior._id),
      reference: prior.reference,
      status: prior.status,
      sourceAmountMinor: prior.sourceAmountMinor,
      targetAmountMinor: prior.targetAmountMinor,
      feeMinor: prior.feeMinor ?? prior.expectedFeeMinor,
    };
  }
  const quote = await FXQuote.findOne({
    _id: input.quoteId,
    owner: ownerId,
    walletId: wallet._id,
    environment,
    status: 'quoted',
  });
  if (!quote)
    return fail(
      409,
      'FX_QUOTE_UNAVAILABLE',
      'This FX quote is unavailable, already used or expired. Request a new quote.'
    );
  const quoteRecord = quote;
  const quotedBeneficiary = (await Beneficiary.findOne({
    _id: quoteRecord.beneficiaryId,
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    environment,
    status: 'active',
    currency: quoteRecord.targetCurrency,
  }).lean()) as any;
  const route = configuredFXRoutes().find(
    item =>
      item.country === quotedBeneficiary?.country && item.currency === quoteRecord.targetCurrency
  );
  if (!route || route.feeMinor === null)
    return fail(
      503,
      'FX_FEE_UNAVAILABLE',
      'This route cannot be submitted until its provider-confirmed fee is configured.'
    );
  const beneficiary = await Beneficiary.findOne({
    _id: quoteRecord.beneficiaryId,
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    environment,
    provider: 'nuvion',
    status: 'active',
    currency: quoteRecord.targetCurrency,
  }).select('+providerCounterpartyId +providerPaymentDetailId');
  const counterpartyId = (beneficiary as any)?.providerCounterpartyId as string | undefined;
  const detailId = (beneficiary as any)?.providerPaymentDetailId as string | undefined;
  if (!beneficiary || !counterpartyId || !detailId)
    return fail(
      409,
      'BENEFICIARY_NOT_FOUND',
      'The international beneficiary is no longer active for this wallet.'
    );
  const providerQuote = await getNuvionFXQuote(quoteRecord.providerQuoteId, entityId);
  if (
    providerQuote.quote.status !== 'active' ||
    providerQuote.quote.expires_at <= Date.now() ||
    providerQuote.quote.used_at ||
    providerQuote.from !== 'NGN' ||
    providerQuote.to !== quoteRecord.targetCurrency ||
    providerQuote.amount_from !== quoteRecord.sourceAmountMinor ||
    providerQuote.amount_to !== quoteRecord.targetAmountMinor
  )
    return fail(
      409,
      'FX_QUOTE_EXPIRED_OR_CHANGED',
      'The Nuvion quote expired or changed. Request a fresh quote.'
    );
  const detail = await getNuvionPaymentDetail(detailId!, entityId);
  if (
    (detail.entity_id && detail.entity_id !== entityId) ||
    detail.counterparty_id !== counterpartyId ||
    detail.currency !== quoteRecord.targetCurrency ||
    detail.country !== beneficiary.country ||
    detail.payment_method !== 'bank-transfer'
  )
    return fail(
      409,
      'BENEFICIARY_NOT_VERIFIED',
      'The beneficiary no longer matches the quoted destination.'
    );
  const account = await getNuvionAccount(accountId, entityId);
  if (
    account.currency !== 'NGN' ||
    account.id !== accountId ||
    account.entity_id !== entityId ||
    !Number.isSafeInteger(account.balance?.available) ||
    account.balance.available < quoteRecord.sourceAmountMinor + route.feeMinor
  )
    return fail(
      400,
      'INSUFFICIENT_FUNDS',
      'The available NGN balance is too low for this transfer and fee.'
    );
  const obligationCount = await Commission.countDocuments({
    merchantId: wallet.legalMerchantId,
    provider: 'nuvion',
    status: { $in: ['queued', 'sending', 'pending'] },
  });
  if (obligationCount > 0)
    return fail(
      409,
      'OUTSTANDING_OBLIGATION',
      'A sales commission transfer is still being reconciled. Resolve it before withdrawing.'
    );
  const reference = `ura-intl-${randomUUID()}`;
  const attempt = await InternationalTransfer.create({
    owner: ownerId,
    walletId: wallet._id,
    beneficiaryId: beneficiary._id,
    fxQuoteId: quoteRecord._id,
    provider: 'nuvion',
    environment,
    reference,
    requestKey: input.requestKey,
    providerQuoteId: quoteRecord.providerQuoteId,
    sourceAmountMinor: quoteRecord.sourceAmountMinor,
    targetAmountMinor: quoteRecord.targetAmountMinor,
    expectedFeeMinor: route.feeMinor,
    sourceCurrency: 'NGN',
    targetCurrency: quoteRecord.targetCurrency,
    exchangeRate: quoteRecord.rate,
    status: 'submitting',
    correlationId: randomUUID(),
  });
  const claimedQuote = await FXQuote.findOneAndUpdate(
    { _id: quoteRecord._id, owner: ownerId, status: 'quoted', expiresAt: { $gt: new Date() } },
    { $set: { status: 'used', usedAt: new Date() } },
    { new: true }
  );
  if (!claimedQuote) {
    await InternationalTransfer.deleteOne({ _id: attempt._id });
    fail(
      409,
      'FX_QUOTE_UNAVAILABLE',
      'This FX quote expired or has already been used. Request a new quote.'
    );
  }
  const walletLock = await Wallet.findOneAndUpdate(
    {
      _id: wallet._id,
      status: 'active',
      $or: [{ withdrawalLockReference: { $exists: false } }, { withdrawalLockReference: null }],
    },
    { $set: { withdrawalLockReference: reference } },
    { new: true }
  );
  if (!walletLock) {
    attempt.status = 'failed';
    await attempt.save();
    fail(
      409,
      'TRANSFER_IN_PROGRESS',
      'Another wallet transfer is being processed. Check its status before starting another one.'
    );
  }
  try {
    attempt.status = 'unknown';
    await attempt.save();
    const transfer = await createBankTransfer({
      sourceAccountId: accountId,
      entityId,
      counterpartyId,
      paymentDetailId: detailId!,
      amountMinor: quoteRecord.sourceAmountMinor,
      currency: 'NGN',
      narration: `URA international transfer to ${beneficiary.country}`,
      uniqueReference: reference,
      fxQuoteId: quoteRecord.providerQuoteId,
    });
    if (
      transfer.account_id !== accountId ||
      transfer.entity_id !== entityId ||
      transfer.unique_reference !== reference ||
      transfer.currency !== 'NGN' ||
      transfer.amount !== quoteRecord.sourceAmountMinor ||
      (transfer.counterparty_id && transfer.counterparty_id !== counterpartyId) ||
      (transfer.payment_detail_id && transfer.payment_detail_id !== detailId)
    )
      return fail(
        502,
        'INTERNATIONAL_TRANSFER_MISMATCH',
        'Nuvion returned a transfer that does not match the authorised details.'
      );
    attempt.providerTransactionId = transfer.id;
    attempt.feeMinor = transfer.applicable_fee;
    attempt.status =
      transfer.applicable_fee !== route.feeMinor ? 'review' : transferStatus(transfer.status);
    if (attempt.status === 'successful') attempt.completedAt = new Date();
    await attempt.save();
    if (attempt.status !== 'pending')
      await Wallet.updateOne(
        { _id: wallet._id, withdrawalLockReference: reference },
        { $unset: { withdrawalLockReference: 1 } }
      );
    return {
      id: String(attempt._id),
      reference,
      transferId: transfer.id,
      status: attempt.status,
      sourceAmountMinor: attempt.sourceAmountMinor,
      targetAmountMinor: attempt.targetAmountMinor,
      feeMinor: attempt.feeMinor,
    };
  } catch (error) {
    const matches = await listTransfers({
      accountId,
      entityId,
      uniqueReference: reference,
      limit: 10,
    }).catch(() => ({ transfers: [] }));
    const transfer = matches.transfers.find(row => row.unique_reference === reference);
    if (transfer) {
      if (
        transfer.account_id !== accountId ||
        transfer.entity_id !== entityId ||
        transfer.currency !== 'NGN' ||
        transfer.amount !== quote.sourceAmountMinor ||
        (transfer.counterparty_id && transfer.counterparty_id !== counterpartyId) ||
        (transfer.payment_detail_id && transfer.payment_detail_id !== detailId)
      )
        throw error;
      attempt.providerTransactionId = transfer.id;
      attempt.feeMinor = transfer.applicable_fee;
      attempt.status =
        transfer.applicable_fee !== route.feeMinor ? 'review' : transferStatus(transfer.status);
      if (attempt.status === 'successful') attempt.completedAt = new Date();
      await attempt.save();
      if (attempt.status !== 'pending')
        await Wallet.updateOne(
          { _id: wallet._id, withdrawalLockReference: reference },
          { $unset: { withdrawalLockReference: 1 } }
        );
      return {
        id: String(attempt._id),
        reference,
        transferId: transfer.id,
        status: attempt.status,
        sourceAmountMinor: attempt.sourceAmountMinor,
        targetAmountMinor: attempt.targetAmountMinor,
        feeMinor: attempt.feeMinor,
      };
    }
    throw error;
  }
}

export async function reconcileInternationalTransfer(ownerId: string, attemptId: string) {
  const { wallet, entityId, accountId, environment } = await ownedWallet(ownerId);
  const attempt = await InternationalTransfer.findOne({
    _id: attemptId,
    owner: ownerId,
    walletId: wallet._id,
    environment,
  }).select('+providerTransactionId');
  if (!attempt)
    return fail(404, 'INTERNATIONAL_TRANSFER_NOT_FOUND', 'International transfer was not found.');
  let transfer;
  if (attempt.providerTransactionId)
    transfer = await getTransfer(attempt.providerTransactionId, entityId);
  else {
    const result = await listTransfers({
      accountId,
      entityId,
      uniqueReference: attempt.reference,
      limit: 10,
    });
    transfer = result.transfers.find(row => row.unique_reference === attempt.reference);
  }
  if (!transfer)
    return {
      id: String(attempt._id),
      reference: attempt.reference,
      status: attempt.status,
      sourceAmountMinor: attempt.sourceAmountMinor,
      targetAmountMinor: attempt.targetAmountMinor,
      feeMinor: attempt.feeMinor ?? attempt.expectedFeeMinor,
    };
  const beneficiary = await Beneficiary.findOne({
    _id: attempt.beneficiaryId,
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    environment,
    provider: 'nuvion',
  }).select('+providerCounterpartyId +providerPaymentDetailId');
  const providerCounterpartyId = (beneficiary as any)?.providerCounterpartyId as string | undefined;
  const providerPaymentDetailId = (beneficiary as any)?.providerPaymentDetailId as
    | string
    | undefined;
  if (
    transfer.account_id !== accountId ||
    transfer.entity_id !== entityId ||
    transfer.unique_reference !== attempt.reference ||
    transfer.currency !== attempt.sourceCurrency ||
    transfer.amount !== attempt.sourceAmountMinor ||
    !beneficiary ||
    (transfer.counterparty_id && transfer.counterparty_id !== providerCounterpartyId) ||
    (transfer.payment_detail_id && transfer.payment_detail_id !== providerPaymentDetailId)
  )
    fail(
      502,
      'INTERNATIONAL_TRANSFER_MISMATCH',
      'Nuvion returned a transfer that does not match this attempt.'
    );
  attempt.providerTransactionId = transfer.id;
  attempt.feeMinor = transfer.applicable_fee;
  attempt.status =
    transfer.applicable_fee !== attempt.expectedFeeMinor
      ? 'review'
      : transferStatus(transfer.status);
  if (attempt.status === 'successful' && !attempt.completedAt) attempt.completedAt = new Date();
  await attempt.save();
  if (attempt.status !== 'pending')
    await Wallet.updateOne(
      { _id: wallet._id, withdrawalLockReference: attempt.reference },
      { $unset: { withdrawalLockReference: 1 } }
    );
  return {
    id: String(attempt._id),
    reference: attempt.reference,
    transferId: transfer.id,
    status: attempt.status,
    sourceAmountMinor: attempt.sourceAmountMinor,
    targetAmountMinor: attempt.targetAmountMinor,
    feeMinor: attempt.feeMinor,
  };
}

export async function withdraw(
  ownerId: string,
  input: {
    beneficiaryId: string;
    amountMinor: number;
    password: string;
    mfaCode?: string;
    requestKey: string;
    actionType?: 'withdrawal' | 'transfer';
  }
) {
  const { wallet, accountId, entityId, environment } = await ownedWallet(ownerId);
  if (
    !Number.isSafeInteger(input.amountMinor) ||
    input.amountMinor <= 0 ||
    !/^[A-Za-z0-9_-]{16,100}$/.test(input.requestKey)
  )
    fail(400, 'INVALID_WITHDRAWAL', 'Enter a positive amount and a valid request key.');
  await verifyPassword(ownerId, input.password, input.mfaCode);
  const configuredFee = String(process.env.NUVION_NGN_BANK_TRANSFER_FEE_MINOR || '').trim();
  if (configuredFee === '')
    fail(
      503,
      'FEE_QUOTE_UNAVAILABLE',
      'Wallet transfers are unavailable until the provider fee has been confirmed and configured.'
    );
  const feeMinor = Number(configuredFee);
  if (!Number.isSafeInteger(feeMinor) || feeMinor < 0)
    fail(
      503,
      'FEE_CONFIGURATION_INVALID',
      'Wallet transfers are unavailable because the provider fee configuration is invalid.'
    );
  if (!Number.isSafeInteger(input.amountMinor + feeMinor))
    fail(400, 'INVALID_WITHDRAWAL', 'The amount and fee exceed the supported transaction range.');
  const beneficiary = await Beneficiary.findOne({
    _id: input.beneficiaryId,
    owner: ownerId,
    financialEntityId: wallet.financialEntityId,
    environment,
    status: 'active',
    rail: 'bank-transfer',
  }).select('+providerCounterpartyId +providerPaymentDetailId');
  if (!beneficiary)
    fail(
      404,
      'BENEFICIARY_NOT_FOUND',
      'This verified beneficiary is not available to this wallet.'
    );
  const providerDetailId = (beneficiary as any)?.providerPaymentDetailId as string | undefined;
  const providerCounterpartyId = (beneficiary as any)?.providerCounterpartyId as string | undefined;
  if (!providerDetailId || !providerCounterpartyId)
    fail(
      404,
      'BENEFICIARY_NOT_FOUND',
      'This verified beneficiary is not available to this wallet.'
    );
  const providerDetail = await getNuvionPaymentDetail(providerDetailId!, entityId);
  if (
    (providerDetail.entity_id && providerDetail.entity_id !== entityId) ||
    providerDetail.counterparty_id !== providerCounterpartyId ||
    providerDetail.payment_method !== 'bank-transfer' ||
    providerDetail.currency !== 'NGN'
  )
    fail(
      409,
      'BENEFICIARY_NOT_VERIFIED',
      'The saved beneficiary does not match this wallet. Review the beneficiary before sending money.'
    );
  const obligationCount = await Commission.countDocuments({
    merchantId: wallet.legalMerchantId,
    provider: 'nuvion',
    status: { $in: ['queued', 'sending', 'pending'] },
  });
  if (obligationCount > 0)
    fail(
      409,
      'OUTSTANDING_OBLIGATION',
      'A sales commission transfer is still being reconciled. Try again after it is resolved.'
    );
  let withdrawal = await Withdrawal.findOne({ walletId: wallet._id, requestKey: input.requestKey });
  if (withdrawal) {
    if (withdrawal.requestedBy.toString() !== ownerId)
      fail(403, 'WITHDRAWAL_OWNER_MISMATCH', 'This withdrawal is not available.');
    if (
      withdrawal.amountMinor !== input.amountMinor ||
      String(withdrawal.beneficiaryId) !== input.beneficiaryId ||
      withdrawal.actionType !== (input.actionType || 'withdrawal')
    )
      fail(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This request key already belongs to a different transfer.'
      );
    if (withdrawal.status !== 'created')
      return {
        id: String(withdrawal._id),
        reference: withdrawal.reference,
        status: withdrawal.status,
        amountMinor: withdrawal.amountMinor,
        feeMinor: withdrawal.feeMinor,
      };
  } else {
    try {
      withdrawal = await Withdrawal.create({
        walletId: wallet._id,
        beneficiaryId: (beneficiary as any)._id,
        environment,
        reference: `ura-wd-${randomUUID()}`,
        requestKey: input.requestKey,
        actionType: input.actionType || 'withdrawal',
        amountMinor: input.amountMinor,
        feeMinor: 0,
        expectedFeeMinor: feeMinor,
        currency: 'NGN',
        status: 'created',
        correlationId: randomUUID(),
        requestedBy: ownerId,
      });
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      withdrawal = await Withdrawal.findOne({ walletId: wallet._id, requestKey: input.requestKey });
      if (!withdrawal) throw error;
      if (
        withdrawal.amountMinor !== input.amountMinor ||
        String(withdrawal.beneficiaryId) !== input.beneficiaryId ||
        withdrawal.actionType !== (input.actionType || 'withdrawal')
      )
        fail(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'This request key already belongs to a different transfer.'
        );
      if (withdrawal.status !== 'created')
        return {
          id: String(withdrawal._id),
          reference: withdrawal.reference,
          status: withdrawal.status,
          amountMinor: withdrawal.amountMinor,
          feeMinor: withdrawal.feeMinor,
        };
    }
  }
  if (withdrawal.status !== 'created')
    return {
      id: String(withdrawal._id),
      reference: withdrawal.reference,
      status: withdrawal.status,
      amountMinor: withdrawal.amountMinor,
      feeMinor: withdrawal.feeMinor,
    };
  const account = await getNuvionAccount(accountId, entityId);
  if (
    account.id !== accountId ||
    account.entity_id !== entityId ||
    !Number.isSafeInteger(account.balance?.available) ||
    account.balance.available < input.amountMinor + feeMinor
  )
    fail(
      400,
      'INSUFFICIENT_FUNDS',
      'The available wallet balance is too low for the amount and transfer fee.'
    );
  const walletLock = await Wallet.findOneAndUpdate(
    {
      _id: wallet._id,
      status: 'active',
      $or: [
        { withdrawalLockReference: { $exists: false } },
        { withdrawalLockReference: null },
        { withdrawalLockReference: withdrawal.reference },
      ],
    },
    { $set: { withdrawalLockReference: withdrawal.reference } },
    { new: true }
  );
  if (!walletLock)
    fail(
      409,
      'TRANSFER_IN_PROGRESS',
      'Another wallet transfer is being processed. Check its status before starting a new one.'
    );
  // Claim a single request atomically before the non-idempotent provider call.
  const claimed = await Withdrawal.findOneAndUpdate(
    { _id: withdrawal._id, status: 'created' },
    { $set: { status: 'unknown' } },
    { new: true }
  );
  if (!claimed) {
    const current = await Withdrawal.findById(withdrawal._id);
    return {
      id: String(withdrawal._id),
      reference: withdrawal.reference,
      status: current?.status || 'unknown',
      amountMinor: withdrawal.amountMinor,
      feeMinor: withdrawal.feeMinor,
    };
  }
  withdrawal = claimed;
  try {
    const transfer = await createBankTransfer({
      sourceAccountId: accountId,
      entityId,
      counterpartyId: providerCounterpartyId!,
      paymentDetailId: providerDetailId!,
      amountMinor: withdrawal.amountMinor,
      currency: withdrawal.currency,
      narration:
        withdrawal.actionType === 'transfer' ? 'URA wallet transfer' : 'URA wallet withdrawal',
      uniqueReference: withdrawal.reference,
    });
    withdrawal.providerTransactionId = transfer.id;
    withdrawal.feeMinor = transfer.applicable_fee ?? feeMinor;
    withdrawal.status =
      withdrawal.feeMinor !== withdrawal.expectedFeeMinor
        ? 'review'
        : transfer.status === 'successful'
          ? 'successful'
          : transfer.status === 'failed'
            ? 'failed'
            : 'pending';
    if (withdrawal.status === 'successful') withdrawal.completedAt = new Date();
    await withdrawal.save();
    if (withdrawal.status !== 'pending')
      await Wallet.updateOne(
        { _id: wallet._id, withdrawalLockReference: withdrawal.reference },
        { $unset: { withdrawalLockReference: 1 } }
      );
    return {
      id: String(withdrawal._id),
      reference: withdrawal.reference,
      transferId: transfer.id,
      status: withdrawal.status,
      amountMinor: transfer.amount,
      feeMinor: transfer.applicable_fee || 0,
    };
  } catch (error) {
    // The client must reconcile this reference before any further provider submission.
    try {
      const existing = await listTransfers({
        accountId,
        entityId,
        uniqueReference: withdrawal.reference,
        limit: 10,
      });
      const match = existing.transfers.find(row => row.unique_reference === withdrawal!.reference);
      if (match) {
        withdrawal.providerTransactionId = match.id;
        withdrawal.feeMinor = match.applicable_fee ?? feeMinor;
        withdrawal.status =
          withdrawal.feeMinor !== withdrawal.expectedFeeMinor
            ? 'review'
            : match.status === 'successful'
              ? 'successful'
              : match.status === 'failed'
                ? 'failed'
                : 'pending';
        if (withdrawal.status === 'successful') withdrawal.completedAt = new Date();
        await withdrawal.save();
        if (withdrawal.status !== 'pending')
          await Wallet.updateOne(
            { _id: wallet._id, withdrawalLockReference: withdrawal.reference },
            { $unset: { withdrawalLockReference: 1 } }
          );
        return {
          id: String(withdrawal._id),
          reference: withdrawal.reference,
          transferId: match.id,
          status: withdrawal.status,
          amountMinor: match.amount,
          feeMinor: withdrawal.feeMinor,
        };
      }
    } catch {
      /* retain unknown state; never submit a second transfer */
    }
    if (error instanceof NuvionError && error.code === 'BAD_REQUEST') {
      withdrawal.status = 'failed';
      await withdrawal.save();
      await Wallet.updateOne(
        { _id: wallet._id, withdrawalLockReference: withdrawal.reference },
        { $unset: { withdrawalLockReference: 1 } }
      );
    }
    throw error;
  }
}

export async function receipt(ownerId: string, transferId: string) {
  const { wallet, accountId, entityId, environment } = await ownedWallet(ownerId);
  const transfer = await getTransfer(transferId, entityId);
  if (transfer.account_id !== accountId)
    fail(404, 'TRANSFER_NOT_FOUND', 'Transaction receipt was not found.');
  const international = await InternationalTransfer.findOne({
    owner: ownerId,
    walletId: wallet._id,
    environment,
    providerTransactionId: transferId,
  }).select('+providerTransactionId');
  return {
    id: transfer.id,
    reference: transfer.unique_reference,
    date: transfer.created ? new Date(transfer.created).toISOString() : null,
    status: transfer.status,
    direction: transfer.type,
    amountMinor: transfer.amount,
    feeMinor: transfer.applicable_fee || 0,
    currency: transfer.currency,
    description: transfer.narration || transfer.payment_type,
    ...(international
      ? {
          transferKind: 'international',
          recipientAmountMinor: international.targetAmountMinor,
          recipientCurrency: international.targetCurrency,
          exchangeRate: international.exchangeRate,
        }
      : {}),
  };
}

export async function reconcileWithdrawal(ownerId: string, withdrawalId: string) {
  const { wallet, accountId, entityId, environment } = await ownedWallet(ownerId);
  const item = await Withdrawal.findOne({
    _id: withdrawalId,
    walletId: wallet._id,
    requestedBy: ownerId,
    environment,
  }).select('+providerTransactionId');
  if (!item)
    throw Object.assign(new Error('Withdrawal was not found.'), {
      status: 404,
      code: 'WITHDRAWAL_NOT_FOUND',
    });
  if (item.providerTransactionId) {
    const transfer = await getTransfer(item.providerTransactionId, entityId);
    if (transfer.account_id !== accountId || transfer.unique_reference !== item.reference)
      fail(
        502,
        'TRANSFER_MISMATCH',
        'Nuvion returned a transfer that does not match this withdrawal.'
      );
    item.feeMinor = transfer.applicable_fee ?? 0;
    item.status =
      item.feeMinor !== item.expectedFeeMinor
        ? 'review'
        : transfer.status === 'successful'
          ? 'successful'
          : transfer.status === 'failed'
            ? 'failed'
            : 'pending';
  } else if (item.status === 'unknown') {
    const result = await listTransfers({
      accountId,
      entityId,
      uniqueReference: item.reference,
      limit: 10,
    });
    const transfer = result.transfers.find(row => row.unique_reference === item.reference);
    if (transfer) {
      item.providerTransactionId = transfer.id;
      item.feeMinor = transfer.applicable_fee ?? item.expectedFeeMinor;
      item.status =
        item.feeMinor !== item.expectedFeeMinor
          ? 'review'
          : transfer.status === 'successful'
            ? 'successful'
            : transfer.status === 'failed'
              ? 'failed'
              : 'pending';
    }
  }
  if (item.status === 'successful' && !item.completedAt) item.completedAt = new Date();
  await item.save();
  if (item.status === 'successful' || item.status === 'failed' || item.status === 'review')
    await Wallet.updateOne(
      { _id: wallet._id, withdrawalLockReference: item.reference },
      { $unset: { withdrawalLockReference: 1 } }
    );
  return {
    id: String(item._id),
    reference: item.reference,
    status: item.status,
    amountMinor: item.amountMinor,
    feeMinor: item.feeMinor,
    providerTransactionId: item.providerTransactionId || null,
  };
}
