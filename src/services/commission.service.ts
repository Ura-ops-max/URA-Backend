import { Types } from 'mongoose';
import { Business } from '@/models/business-model';
import { Commission } from '@/models/commission-model';
import { FinancialAuditLog } from '@/models/financial-audit-log-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { LegalMerchant } from '@/models/legal-merchant-model';
import { MerchantCommissionDestination } from '@/models/merchant-commission-destination-model';
import { MerchantFinancialContext } from '@/models/merchant-financial-context-model';
import { NuvionJob } from '@/models/nuvion-job-model';
import { PaymentAttempt } from '@/models/payment-attempt-model';
import { Settlement } from '@/models/settlement-model';
import { Wallet } from '@/models/wallet-model';
import { config } from '@/config/env.config';
import { isFinancialFeatureEnabled } from '@/services/financial-flags.service';
import {
  createMerchantCommissionTransfer,
  createMerchantTreasuryCounterparty,
  createNuvionBookPaymentDetail,
  getNuvionAccount,
  getNuvionPaymentDetail,
  getTransfer,
  listNuvionCounterparties,
  listNuvionPaymentDetails,
  listTransfers,
  nuvionEnvironment,
  type NuvionTransfer,
} from '@/services/nuvion.service';
import { calculateCommercialCommissionKobo, toMinorUnits } from '@/utils/money';

const RECHECK_MS = 2 * 60 * 1000;

export class CommissionError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = 'COMMISSION_INVALID'
  ) {
    super(message);
    this.name = 'CommissionError';
  }
}

export interface VerifiedCommissionInput {
  orderId: Types.ObjectId;
  paymentAttemptId: Types.ObjectId;
  merchantId: Types.ObjectId;
  reference: string;
  amountMinor: number;
  grossAmountMinor: number;
  expectedNetMinor: number;
  feeBps: number;
  currency: 'NGN';
  provider: 'nuvion';
  environment: 'sandbox' | 'production';
  status: 'queued' | 'held';
  consentVersion: string;
  consentOwner: Types.ObjectId;
  consentAt: Date;
  treasuryAccountId: string;
  merchantAccountId: string;
  merchantEntityId: string;
  grossReference: string;
}

async function verifyTreasury(environment: 'sandbox' | 'production') {
  const id = config.financial.treasuryAccountId.trim();
  if (!id)
    throw new CommissionError(
      'URA treasury account is not configured.',
      503,
      'TREASURY_NOT_CONFIGURED'
    );
  const wallet = await Wallet.findOne({
    provider: 'nuvion',
    environment,
    purpose: 'treasury',
    currency: 'NGN',
    status: 'active',
    providerAccountId: id,
  }).select('+providerAccountId');
  if (!wallet)
    throw new CommissionError(
      'URA treasury account has no active internal wallet mapping.',
      503,
      'TREASURY_NOT_VERIFIED'
    );
  const entity = await FinancialEntity.findOne({
    _id: wallet.financialEntityId,
    provider: 'nuvion',
    environment,
    status: 'approved',
  });
  if (!entity)
    throw new CommissionError('URA treasury entity is not approved.', 503, 'TREASURY_NOT_VERIFIED');
  const account = await getNuvionAccount(id, entity.providerEntityId);
  if (
    account.id !== id ||
    account.entity_id !== entity.providerEntityId ||
    account.currency !== 'NGN' ||
    !account.nuvion_ban ||
    !Number.isSafeInteger(account.balance?.available)
  ) {
    throw new CommissionError(
      'Nuvion treasury account verification did not match its approved NGN destination.',
      503,
      'TREASURY_NOT_VERIFIED'
    );
  }
  return { wallet, entity, account };
}

export async function acceptMerchantCommissionTerms(
  ownerId: string,
  businessId: string,
  accepted: boolean
) {
  if (accepted !== true)
    throw new CommissionError(
      'Explicit acceptance of the merchant commission terms is required.',
      400,
      'CONSENT_REQUIRED'
    );
  if (!Types.ObjectId.isValid(ownerId) || !Types.ObjectId.isValid(businessId))
    throw new CommissionError('Store or owner is invalid.', 400);
  const business = await Business.findOne({ _id: businessId, owner: ownerId })
    .select('_id owner businessName')
    .lean();
  if (!business)
    throw new CommissionError(
      'Only the authorised store owner can accept these terms.',
      404,
      'STORE_NOT_FOUND'
    );
  const environment = nuvionEnvironment();
  if (!config.financial.nuvionAutomatedCommercialDebitsApproved)
    throw new CommissionError(
      'Automated commercial debits are not yet approved for this Nuvion environment.',
      503,
      'PROVIDER_PERMISSION_UNCONFIRMED'
    );
  const context = await MerchantFinancialContext.findOne({
    businessId,
    owner: ownerId,
    provider: 'nuvion',
    environment,
  }).select('+individualProviderEntityId');
  if (
    !context ||
    context.commercialStatus !== 'eligible' ||
    !context.merchantConsentAt ||
    !context.individualWalletId ||
    !context.individualFinancialEntityId
  ) {
    throw new CommissionError(
      'Nuvion commercial eligibility and the merchant sales consent must be approved first.',
      409,
      'MERCHANT_NOT_ELIGIBLE'
    );
  }
  const wallet = await Wallet.findOne({
    _id: context.individualWalletId,
    owner: ownerId,
    financialEntityId: context.individualFinancialEntityId,
    environment,
    provider: 'nuvion',
    purpose: 'personal',
    currency: 'NGN',
    status: 'active',
  }).select('+providerAccountId');
  if (!wallet?.providerAccountId)
    throw new CommissionError(
      'The active NGN merchant wallet could not be verified.',
      409,
      'MERCHANT_WALLET_NOT_READY'
    );
  const account = await getNuvionAccount(
    wallet.providerAccountId,
    context.individualProviderEntityId
  );
  if (
    account.id !== wallet.providerAccountId ||
    account.entity_id !== context.individualProviderEntityId ||
    account.currency !== 'NGN' ||
    !Number.isSafeInteger(account.balance?.available)
  ) {
    throw new CommissionError(
      'The merchant Nuvion account did not match the approved entity.',
      409,
      'MERCHANT_WALLET_NOT_VERIFIED'
    );
  }
  const treasury = await verifyTreasury(environment);
  const now = new Date();
  const version = config.financial.commissionTermsVersion;
  await context.updateOne({
    $set: {
      commissionConsentAt: now,
      commissionConsentBy: ownerId,
      commissionConsentVersion: version,
      commissionConsentBps: config.financial.platformFeeBps,
      commissionTreasuryAccountId: treasury.account.id,
    },
  });
  await FinancialAuditLog.create({
    actorType: 'user',
    actorId: ownerId,
    action: 'merchant_commission_terms_accepted',
    subjectType: 'business',
    subjectId: businessId,
    provider: 'nuvion',
    environment,
    safeMetadata: { termsVersion: version, feeBps: config.financial.platformFeeBps },
  });
  return {
    accepted: true,
    consentVersion: version,
    feeBps: config.financial.platformFeeBps,
    acceptedAt: now.toISOString(),
  };
}

/** Build the immutable obligation only when an exact, verified commercial Nuvion attempt exists. */
export async function buildVerifiedNuvionCommission(
  order: any,
  transfer: NuvionTransfer
): Promise<VerifiedCommissionInput | null> {
  if (
    !order.publicCheckout ||
    order.paymentStatus !== 'pending' ||
    transfer.type !== 'inflow' ||
    transfer.status !== 'successful' ||
    transfer.currency !== 'NGN'
  )
    return null;
  const environment = nuvionEnvironment();
  const attempt = await PaymentAttempt.findOne({
    orderId: order._id,
    provider: 'nuvion',
    environment,
    reference: transfer.unique_reference,
    amountMinor: transfer.amount,
    currency: 'NGN',
    status: { $in: ['pending', 'confirmed'] },
  }).select('+providerEntityId +providerAccountId');
  if (
    !attempt ||
    attempt.providerAccountId !== transfer.account_id ||
    attempt.providerEntityId !== transfer.entity_id ||
    attempt.reference !== transfer.unique_reference
  )
    return null;
  const context = await MerchantFinancialContext.findOne({
    businessId: order.business,
    provider: 'nuvion',
    environment,
    individualWalletId: { $exists: true },
    commercialStatus: 'eligible',
  }).select('+individualProviderEntityId +commissionTreasuryAccountId');
  if (
    !context?.commissionConsentAt ||
    !context.commissionConsentBy ||
    !context.commissionConsentVersion ||
    typeof context.commissionConsentBps !== 'number' ||
    context.commissionConsentBps !== config.financial.platformFeeBps
  )
    return null;
  const feeBps = context.commissionConsentBps;
  const consentOwner = context.commissionConsentBy;
  const consentVersion = context.commissionConsentVersion;
  const consentAt = context.commissionConsentAt;
  const merchantEntityId = context.individualProviderEntityId;
  if (
    !merchantEntityId ||
    merchantEntityId !== transfer.entity_id ||
    !context.individualFinancialEntityId ||
    !context.individualWalletId
  )
    return null;
  const wallet = await Wallet.findOne({
    _id: context.individualWalletId,
    owner: context.owner,
    financialEntityId: context.individualFinancialEntityId,
    provider: 'nuvion',
    environment,
    purpose: 'personal',
    currency: 'NGN',
    status: 'active',
    providerAccountId: transfer.account_id,
  }).select('+providerAccountId');
  if (!wallet) return null;
  const legalMerchant = await LegalMerchant.findOne({
    owner: context.owner,
    legalType: 'individual',
    status: 'approved',
  });
  if (!legalMerchant) return null;
  const grossAmountMinor = toMinorUnits(Number(order.itemsTotal ?? order.totalAmount), 'NGN');
  const amountMinor = calculateCommercialCommissionKobo(grossAmountMinor, feeBps);
  if (amountMinor === 0) return null;
  const treasuryAccountId = context.commissionTreasuryAccountId;
  if (!treasuryAccountId) return null;
  return {
    orderId: order._id,
    paymentAttemptId: attempt._id,
    merchantId: legalMerchant._id,
    reference: `ura-fee-${String(order._id)}`,
    amountMinor,
    grossAmountMinor,
    expectedNetMinor: grossAmountMinor - amountMinor,
    feeBps,
    currency: 'NGN',
    provider: 'nuvion',
    environment,
    status:
      isFinancialFeatureEnabled('automaticCommission') &&
      config.financial.nuvionAutomatedCommercialDebitsApproved
        ? 'queued'
        : 'held',
    consentVersion,
    consentOwner,
    consentAt,
    treasuryAccountId,
    merchantAccountId: wallet.providerAccountId!,
    merchantEntityId,
    grossReference: attempt.reference,
  };
}

async function review(commissionId: string, status: 'held' | 'review' | 'failed', note: string) {
  await Commission.updateOne(
    { _id: commissionId, status: { $nin: ['collected', 'refund_review'] } },
    { $set: { status } }
  );
  await FinancialAuditLog.create({
    actorType: 'system',
    action: `commission_${status}`,
    subjectType: 'commission',
    subjectId: commissionId,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
    safeMetadata: { reason: note.slice(0, 180) },
  });
}

export function commissionTransferMatchesSnapshot(
  actual: NuvionTransfer,
  c: any,
  destination: { counterpartyId: string; paymentDetailId: string }
): boolean {
  return (
    actual.unique_reference === c.reference &&
    actual.entity_id === c.merchantEntityId &&
    actual.account_id === c.merchantAccountId &&
    actual.currency === 'NGN' &&
    actual.amount === c.amountMinor &&
    actual.type === 'outflow' &&
    actual.payment_type === 'book-transfer' &&
    actual.counterparty_id === destination.counterpartyId &&
    actual.payment_detail_id === destination.paymentDetailId
  );
}

export function commissionCanSubmit(status: string, providerSubmissionStartedAt?: Date): boolean {
  return (
    ['queued', 'held'].includes(status) || (status === 'review' && !providerSubmissionStartedAt)
  );
}

async function existingTransfer(
  c: any,
  destination: { counterpartyId: string; paymentDetailId: string }
) {
  const response = await listTransfers({
    entityId: c.merchantEntityId,
    accountId: c.merchantAccountId,
    type: 'outflow',
    uniqueReference: c.reference,
    limit: 100,
  });
  const rows = response.transfers.filter(t => t.unique_reference === c.reference);
  if (rows.length > 1)
    throw new CommissionError(
      'Provider returned multiple transfers for the immutable commission reference.',
      409,
      'DUPLICATE_PROVIDER_TRANSFER'
    );
  if (!rows.length) return null;
  const transfer = rows[0];
  if (!commissionTransferMatchesSnapshot(transfer, c, destination))
    throw new CommissionError(
      'Existing provider transfer does not match the saved commission snapshot.',
      409,
      'TRANSFER_MISMATCH'
    );
  const verified = await getTransfer(transfer.id, c.merchantEntityId);
  if (!commissionTransferMatchesSnapshot(verified, c, destination))
    throw new CommissionError(
      'Retrieved provider transfer does not match the saved commission snapshot.',
      409,
      'TRANSFER_MISMATCH'
    );
  return verified;
}

async function provisionDestination(c: any, entity: any, treasury: any) {
  let destination = await MerchantCommissionDestination.findOne({
    financialEntityId: entity._id,
    provider: 'nuvion',
    environment: c.environment,
    treasuryAccountId: c.treasuryAccountId,
  }).select('+treasuryAccountId +counterpartyId +paymentDetailId');
  if (!destination) {
    try {
      destination = await MerchantCommissionDestination.create({
        financialEntityId: entity._id,
        owner: entity.owner,
        provider: 'nuvion',
        environment: c.environment,
        treasuryAccountId: c.treasuryAccountId,
        status: 'provisioning',
      });
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      destination = await MerchantCommissionDestination.findOne({
        financialEntityId: entity._id,
        provider: 'nuvion',
        environment: c.environment,
        treasuryAccountId: c.treasuryAccountId,
      }).select('+treasuryAccountId +counterpartyId +paymentDetailId');
    }
  }
  if (!destination || destination.treasuryAccountId !== c.treasuryAccountId)
    throw new CommissionError(
      'Saved URA recipient destination does not match the commission snapshot.',
      409,
      'DESTINATION_MISMATCH'
    );
  const counterparties = await listNuvionCounterparties(c.merchantEntityId);
  let counterparty = destination.counterpartyId
    ? counterparties.find(row => row.id === destination!.counterpartyId)
    : undefined;
  counterparty ||= counterparties.find(
    row => row.entity_id === c.merchantEntityId && row.nickname === 'URA Treasury Commission'
  );
  if (!counterparty) {
    if (destination.counterpartyCreateAttemptedAt)
      throw new CommissionError(
        'Counterparty creation outcome is uncertain; provider review is required.',
        409,
        'COUNTERPARTY_OUTCOME_UNKNOWN'
      );
    if (
      !config.financial.treasuryLegalName ||
      !config.financial.treasuryAddress.line1 ||
      !config.financial.treasuryAddress.city ||
      !config.financial.treasuryAddress.state ||
      !config.financial.treasuryAddress.postalCode
    ) {
      throw new CommissionError(
        'URA treasury legal name and registered address are required before creating a Nuvion counterparty.',
        503,
        'TREASURY_PROFILE_REQUIRED'
      );
    }
    const locked = await MerchantCommissionDestination.findOneAndUpdate(
      { _id: destination._id, counterpartyCreateAttemptedAt: { $exists: false } },
      { $set: { counterpartyCreateAttemptedAt: new Date() } },
      { new: true }
    );
    if (!locked)
      throw new CommissionError(
        'Counterparty creation outcome is uncertain; provider review is required.',
        409,
        'COUNTERPARTY_OUTCOME_UNKNOWN'
      );
    const created = await createMerchantTreasuryCounterparty({
      entityId: c.merchantEntityId,
      legalName: config.financial.treasuryLegalName,
      address: config.financial.treasuryAddress,
    });
    counterparty = created;
    await MerchantCommissionDestination.updateOne(
      { _id: destination._id },
      { $set: { counterpartyId: created.id } }
    );
  }
  if (!counterparty?.id)
    throw new CommissionError(
      'URA counterparty is not available under the merchant entity.',
      409,
      'COUNTERPARTY_MISSING'
    );
  const details = await listNuvionPaymentDetails(c.merchantEntityId, counterparty.id);
  let detail = destination.paymentDetailId
    ? details.find(row => row.id === destination!.paymentDetailId)
    : undefined;
  detail ||= details.find(
    row =>
      row.counterparty_id === counterparty!.id &&
      row.payment_method === 'book-transfer' &&
      row.currency === 'NGN' &&
      row.account_number === treasury.account.nuvion_ban
  );
  if (!detail) {
    if (destination.paymentDetailCreateAttemptedAt)
      throw new CommissionError(
        'Payment detail creation outcome is uncertain; provider review is required.',
        409,
        'PAYMENT_DETAIL_OUTCOME_UNKNOWN'
      );
    const locked = await MerchantCommissionDestination.findOneAndUpdate(
      { _id: destination._id, paymentDetailCreateAttemptedAt: { $exists: false } },
      { $set: { paymentDetailCreateAttemptedAt: new Date() } },
      { new: true }
    );
    if (!locked)
      throw new CommissionError(
        'Payment detail creation outcome is uncertain; provider review is required.',
        409,
        'PAYMENT_DETAIL_OUTCOME_UNKNOWN'
      );
    const created = await createNuvionBookPaymentDetail({
      entityId: c.merchantEntityId,
      counterpartyId: counterparty.id,
      treasuryBan: treasury.account.nuvion_ban,
      treasuryName: treasury.account.display_name,
    });
    detail = await getNuvionPaymentDetail(created.id, c.merchantEntityId);
  } else {
    detail = await getNuvionPaymentDetail(detail.id, c.merchantEntityId);
  }
  if (
    detail.counterparty_id !== counterparty.id ||
    detail.payment_method !== 'book-transfer' ||
    detail.currency !== 'NGN' ||
    detail.account_number !== treasury.account.nuvion_ban
  ) {
    throw new CommissionError(
      'Nuvion payment detail does not point to URA’s verified treasury account.',
      409,
      'PAYMENT_DETAIL_MISMATCH'
    );
  }
  await MerchantCommissionDestination.updateOne(
    { _id: destination._id },
    { $set: { counterpartyId: counterparty.id, paymentDetailId: detail.id, status: 'active' } }
  );
  return { counterpartyId: counterparty.id, paymentDetailId: detail.id };
}

export async function runCommissionJob(commissionId: string) {
  const commission = await Commission.findById(commissionId).select(
    '+treasuryAccountId +merchantAccountId +merchantEntityId +providerTransactionId'
  );
  if (!commission || ['collected', 'failed', 'refund_review'].includes(commission.status))
    return 'done' as const;
  if (
    !isFinancialFeatureEnabled('automaticCommission') ||
    !config.financial.nuvionAutomatedCommercialDebitsApproved
  ) {
    await review(
      String(commission._id),
      'held',
      'Automatic commercial commission is disabled or provider permission is not approved.'
    );
    return 'held' as const;
  }
  if (
    !Number.isSafeInteger(commission.amountMinor) ||
    commission.amountMinor <= 0 ||
    commission.currency !== 'NGN'
  ) {
    await review(String(commission._id), 'review', 'Invalid saved commission amount or currency.');
    return 'review' as const;
  }
  const merchantWallet = await Wallet.findOne({
    provider: 'nuvion',
    environment: commission.environment,
    purpose: 'personal',
    currency: 'NGN',
    status: 'active',
    providerAccountId: commission.merchantAccountId,
  }).select('+providerAccountId');
  const merchantEntity = merchantWallet
    ? await FinancialEntity.findOne({
        _id: merchantWallet.financialEntityId,
        owner: merchantWallet.owner,
        provider: 'nuvion',
        environment: commission.environment,
        providerEntityId: commission.merchantEntityId,
        status: 'approved',
      })
    : null;
  if (!merchantWallet || !merchantEntity || !merchantWallet.providerAccountId) {
    await review(
      String(commission._id),
      'held',
      'Merchant NGN wallet or approved entity is no longer active.'
    );
    return 'held' as const;
  }
  const treasuryWallet = await Wallet.findOne({
    provider: 'nuvion',
    environment: commission.environment,
    purpose: 'treasury',
    currency: 'NGN',
    status: 'active',
    providerAccountId: commission.treasuryAccountId,
  }).select('+providerAccountId');
  const treasuryEntity = treasuryWallet
    ? await FinancialEntity.findOne({
        _id: treasuryWallet.financialEntityId,
        provider: 'nuvion',
        environment: commission.environment,
        providerEntityId: { $exists: true },
        status: 'approved',
      })
    : null;
  if (!treasuryWallet || !treasuryEntity) {
    await review(
      String(commission._id),
      'held',
      'URA treasury account or entity is no longer verified.'
    );
    return 'held' as const;
  }
  const [source, treasury] = await Promise.all([
    getNuvionAccount(commission.merchantAccountId, commission.merchantEntityId),
    getNuvionAccount(commission.treasuryAccountId, treasuryEntity.providerEntityId),
  ]);
  if (
    source.id !== commission.merchantAccountId ||
    source.entity_id !== commission.merchantEntityId ||
    source.currency !== 'NGN' ||
    !Number.isSafeInteger(source.balance?.available) ||
    treasury.id !== commission.treasuryAccountId ||
    treasury.entity_id !== treasuryEntity.providerEntityId ||
    treasury.currency !== 'NGN' ||
    !treasury.nuvion_ban ||
    treasury.deleted
  ) {
    await review(
      String(commission._id),
      'held',
      'Provider account verification did not match the saved merchant or treasury.'
    );
    return 'held' as const;
  }
  let destination: { counterpartyId: string; paymentDetailId: string };
  try {
    destination = await provisionDestination(commission, merchantEntity, {
      wallet: treasuryWallet,
      entity: treasuryEntity,
      account: treasury,
    });
  } catch (error: any) {
    await review(
      String(commission._id),
      'review',
      error?.code || 'Commission destination needs reconciliation.'
    );
    return 'review' as const;
  }
  const existing = await existingTransfer(commission, destination);
  if (existing) {
    if (existing.status === 'successful') {
      await Commission.updateOne(
        { _id: commission._id, status: { $ne: 'collected' } },
        { $set: { status: 'collected', providerTransactionId: existing.id } }
      );
      await FinancialAuditLog.create({
        actorType: 'provider',
        action: 'commission_collected',
        subjectType: 'commission',
        subjectId: String(commission._id),
        provider: 'nuvion',
        environment: commission.environment,
        safeMetadata: { transferId: existing.id },
      });
      return 'done' as const;
    }
    if (['pending', 'processing', 'created'].includes(existing.status)) {
      await Commission.updateOne(
        { _id: commission._id },
        { $set: { status: 'pending', providerTransactionId: existing.id } }
      );
      return 'pending' as const;
    }
    await Commission.updateOne(
      { _id: commission._id },
      { $set: { status: 'failed', providerTransactionId: existing.id } }
    );
    return 'done' as const;
  }
  if (commission.status === 'review' && commission.providerSubmissionStartedAt) {
    // Review rows are reconciliation-only. Never issue a second debit, even if
    // a delayed provider listing has not shown the original request yet.
    return 'review' as const;
  }
  if (commission.status === 'sending' || commission.status === 'pending') {
    await review(
      String(commission._id),
      'review',
      'Submitted transfer was not found by its immutable provider reference; no resubmission was made.'
    );
    return 'review' as const;
  }
  if (!commissionCanSubmit(commission.status, commission.providerSubmissionStartedAt))
    return 'review' as const;
  if (source.balance.available < commission.amountMinor) {
    await review(
      String(commission._id),
      'held',
      'Merchant available balance is below the commission amount; no debit was submitted.'
    );
    return 'held' as const;
  }
  const claimed = await Commission.findOneAndUpdate(
    {
      _id: commission._id,
      status: { $in: ['queued', 'held', 'review'] },
      providerSubmissionStartedAt: { $exists: false },
    },
    { $set: { status: 'sending', providerSubmissionStartedAt: new Date() } },
    { new: true }
  );
  if (!claimed) return 'pending' as const;
  await FinancialAuditLog.create({
    actorType: 'system',
    action: 'commission_transfer_submitting',
    subjectType: 'commission',
    subjectId: String(commission._id),
    provider: 'nuvion',
    environment: commission.environment,
    safeMetadata: { reference: commission.reference, amountKobo: commission.amountMinor },
  });
  try {
    const submitted = await createMerchantCommissionTransfer({
      entityId: commission.merchantEntityId,
      accountId: commission.merchantAccountId,
      counterpartyId: destination.counterpartyId,
      paymentDetailId: destination.paymentDetailId,
      amountKobo: commission.amountMinor,
      reference: commission.reference,
    });
    if (!commissionTransferMatchesSnapshot(submitted, commission, destination))
      throw new CommissionError(
        'Nuvion transfer response did not match the commission snapshot.',
        409,
        'TRANSFER_MISMATCH'
      );
    const confirmed = await getTransfer(submitted.id, commission.merchantEntityId);
    if (!commissionTransferMatchesSnapshot(confirmed, commission, destination))
      throw new CommissionError(
        'Nuvion transfer verification did not match the commission snapshot.',
        409,
        'TRANSFER_MISMATCH'
      );
    if (confirmed.status === 'successful') {
      await Commission.updateOne(
        { _id: commission._id, status: 'sending' },
        { $set: { status: 'collected', providerTransactionId: confirmed.id } }
      );
      await FinancialAuditLog.create({
        actorType: 'provider',
        action: 'commission_collected',
        subjectType: 'commission',
        subjectId: String(commission._id),
        provider: 'nuvion',
        environment: commission.environment,
        safeMetadata: { transferId: confirmed.id },
      });
      return 'done' as const;
    }
    if (['pending', 'processing', 'created'].includes(confirmed.status)) {
      await Commission.updateOne(
        { _id: commission._id, status: 'sending' },
        { $set: { status: 'pending', providerTransactionId: confirmed.id } }
      );
      return 'pending' as const;
    }
    await Commission.updateOne(
      { _id: commission._id, status: 'sending' },
      { $set: { status: 'failed', providerTransactionId: confirmed.id } }
    );
    return 'done' as const;
  } catch (error: any) {
    // POST is never repeated after an uncertain outcome. Next processing is read-only reconciliation.
    await review(
      String(commission._id),
      'review',
      error?.code === 'BAD_REQUEST'
        ? 'Provider rejected the commission transfer; operations review required.'
        : 'Commission transfer outcome is uncertain; reconcile by reference before action.'
    );
    throw error;
  }
}

export async function commissionReport(ownerId: string, businessId: string) {
  if (!Types.ObjectId.isValid(ownerId) || !Types.ObjectId.isValid(businessId))
    throw new CommissionError('Store or owner is invalid.', 400);
  const business = await Business.findOne({ _id: businessId, owner: ownerId }).select('_id').lean();
  if (!business) throw new CommissionError('Store not found.', 404, 'STORE_NOT_FOUND');
  const orders = await (
    await import('@/models/order-model')
  ).default
    .find({
      business: businessId,
      publicCheckout: true,
      paymentStatus: 'paid',
      'payment.provider': { $in: ['nuvion', 'flutterwave'] },
    })
    .select('itemsTotal totalAmount deliveryFeeCharged platformFee payment.provider refundStatus')
    .lean();
  const nuvionOrderIds = orders.filter(o => o.payment?.provider === 'nuvion').map(o => o._id);
  const commissions = await Commission.find({ orderId: { $in: nuvionOrderIds } })
    .select('amountMinor grossAmountMinor status refundAdjustmentMinor')
    .lean();
  const fwOrders = orders.filter(o => o.payment?.provider === 'flutterwave');
  const fwOrderIds = fwOrders.map(o => o._id);
  const fwSettlements = await Settlement.find({
    provider: 'flutterwave',
    orderId: { $in: fwOrderIds },
  })
    .select('orderId status')
    .lean();
  const settledFlwOrderIds = new Set(
    fwSettlements.filter(row => row.status === 'settled').map(row => String(row.orderId))
  );
  const grossMinor = orders.reduce(
    (sum, order) => sum + toMinorUnits(Number(order.itemsTotal ?? order.totalAmount), 'NGN'),
    0
  );
  const nuvionFeeMinor = commissions.reduce((sum, row) => sum + row.amountMinor, 0);
  const flwFeeMinor = fwOrders.reduce(
    (sum, order) => sum + toMinorUnits(Number(order.platformFee ?? 0), 'NGN'),
    0
  );
  const collectedFlwMinor = fwOrders
    .filter(order => settledFlwOrderIds.has(String(order._id)))
    .reduce((sum, order) => sum + toMinorUnits(Number(order.platformFee ?? 0), 'NGN'), 0);
  const collectedMinor =
    commissions
      .filter(row => row.status === 'collected')
      .reduce((sum, row) => sum + row.amountMinor, 0) + collectedFlwMinor;
  const outstandingMinor =
    commissions
      .filter(row =>
        ['queued', 'sending', 'pending', 'held', 'failed', 'review'].includes(row.status)
      )
      .reduce((sum, row) => sum + row.amountMinor, 0) +
    Math.max(0, flwFeeMinor - collectedFlwMinor);
  const refundAdjustmentMinor = commissions.reduce(
    (sum, row) => sum + row.refundAdjustmentMinor,
    0
  );
  return {
    currency: 'NGN',
    grossSalesKobo: grossMinor,
    uraCommissionKobo: nuvionFeeMinor + flwFeeMinor,
    expectedNetEarningsKobo: grossMinor - nuvionFeeMinor - flwFeeMinor,
    collectedCommissionsKobo: collectedMinor,
    outstandingCommissionsKobo: outstandingMinor,
    refundAdjustmentsKobo: refundAdjustmentMinor,
  };
}

export async function scheduleCommissionRecheck(commissionId: string) {
  await NuvionJob.updateOne(
    { type: 'commission', 'payload.commissionId': commissionId },
    {
      $set: { status: 'pending', runAt: new Date(Date.now() + RECHECK_MS) },
      $unset: { lockedUntil: 1 },
    }
  );
}
