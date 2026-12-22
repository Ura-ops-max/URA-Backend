import { AccountDetails } from '@/models/account-details-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { LegalMerchant } from '@/models/legal-merchant-model';
import { Wallet } from '@/models/wallet-model';
import {
  WalletOnboarding,
  IWalletOnboarding,
  WalletOnboardingStatus,
} from '@/models/wallet-onboarding-model';
import { WalletProfile } from '@/models/wallet-profile-model';
import { User } from '@/models/user-model';
import {
  createAccountDetails,
  createNuvionAccount,
  createNuvionIndividualEntity,
  getAccountDetails,
  getNuvionAccount,
  getNuvionEntity,
  getNuvionOnboardingProgress,
  listAccountDetails,
  listNuvionAccounts,
  listNuvionEntities,
  NuvionError,
  NuvionIndividualProfile,
  nuvionEnvironment,
  submitNuvionOnboarding,
  updateNuvionIndividualEntity,
  uploadNuvionDocument,
} from '@/services/nuvion.service';
import { isFinancialFeatureEnabled } from '@/services/financial-flags.service';

const LEASE_MS = 60_000;
const ACCOUNT_DISPLAY_NAME = 'URA NGN Wallet';

export class WalletOnboardingError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 400,
    public readonly code = 'WALLET_ONBOARDING'
  ) {
    super(message);
    this.name = 'WalletOnboardingError';
  }
}

export interface IndividualWalletInput {
  firstName: string;
  lastName: string;
  middleName?: string;
  phone: string;
  dateOfBirth: string;
  gender: 'm' | 'f';
  bvn: string;
  nin: string;
  address: { line1: string; line2?: string; city: string; state: string; postalCode: string };
  identity: {
    type: 'international_passport' | 'drivers_license' | 'national_id';
    number: string;
    issueDate?: string;
    expiryDate?: string;
    issuingCountry: string;
    issuingAuthority: string;
    proofOfAddressType: 'utility_bill' | 'bank_statement';
  };
}

const clean = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const isoDate = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

function validateInput(input: IndividualWalletInput): void {
  if (!input || !clean(input.firstName) || !clean(input.lastName) || !clean(input.phone)) {
    throw new WalletOnboardingError('Enter your legal name and phone number.');
  }
  if (
    !isoDate(clean(input.dateOfBirth)) ||
    new Date(`${input.dateOfBirth}T00:00:00Z`) >= new Date()
  ) {
    throw new WalletOnboardingError('Enter a valid date of birth.');
  }
  if (input.gender !== 'm' && input.gender !== 'f')
    throw new WalletOnboardingError('Select the gender shown on your identification.');
  if (!/^\d{11}$/.test(clean(input.bvn)) || !/^\d{11}$/.test(clean(input.nin))) {
    throw new WalletOnboardingError('BVN and NIN must each contain 11 digits.');
  }
  if (
    !input.address ||
    !clean(input.address.line1) ||
    !clean(input.address.city) ||
    !clean(input.address.state) ||
    !clean(input.address.postalCode)
  ) {
    throw new WalletOnboardingError('Complete your residential address.');
  }
  if (
    !input.identity ||
    !clean(input.identity.number) ||
    !clean(input.identity.issuingCountry) ||
    !clean(input.identity.issuingAuthority)
  ) {
    throw new WalletOnboardingError(
      'Complete the identification details printed on your document.'
    );
  }
}

function profileFor(input: IndividualWalletInput, email: string): NuvionIndividualProfile {
  validateInput(input);
  const name = [clean(input.firstName), clean(input.middleName), clean(input.lastName)]
    .filter(Boolean)
    .join(' ');
  return {
    name,
    person: {
      first_name: clean(input.firstName),
      last_name: clean(input.lastName),
      ...(clean(input.middleName) ? { middle_name: clean(input.middleName) } : {}),
      date_of_birth: clean(input.dateOfBirth),
      email,
      nationality: 'NG',
      gender: input.gender,
      phonenumber: clean(input.phone),
      bvn: clean(input.bvn),
      nin: clean(input.nin),
    },
    address: {
      line_1: clean(input.address.line1),
      ...(clean(input.address.line2) ? { line_2: clean(input.address.line2) } : {}),
      city: clean(input.address.city),
      state: clean(input.address.state),
      postal_code: clean(input.address.postalCode),
      country_code: 'NG',
    },
    identification: {
      document: {
        type: input.identity.type,
        number: clean(input.identity.number),
        ...(input.identity.issueDate ? { issue_date: clean(input.identity.issueDate) } : {}),
        ...(input.identity.expiryDate ? { expiry_date: clean(input.identity.expiryDate) } : {}),
        issuing_country: clean(input.identity.issuingCountry).toUpperCase(),
        issuing_authority: clean(input.identity.issuingAuthority),
        ...(input.identity.type === 'national_id'
          ? { type_specific: { id_subtype: 'NIN' as const } }
          : {}),
      },
      proof_of_address: { type: input.identity.proofOfAddressType },
    },
  };
}

async function getOrCreateOnboarding(owner: string): Promise<IWalletOnboarding> {
  const environment = nuvionEnvironment();
  let onboarding: IWalletOnboarding;
  try {
    onboarding = (await WalletOnboarding.findOneAndUpdate(
      { owner, provider: 'nuvion', environment },
      {
        $setOnInsert: {
          owner,
          provider: 'nuvion',
          environment,
          status: 'incomplete',
          entityCreateState: 'idle',
          accountProvisioningState: 'idle',
        },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).select('+providerEntityId +providerPersonId')) as IWalletOnboarding;
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    onboarding = (await WalletOnboarding.findOne({ owner, provider: 'nuvion', environment }).select(
      '+providerEntityId +providerPersonId'
    )) as any;
  }
  if (!onboarding)
    throw new WalletOnboardingError(
      'Could not load wallet onboarding.',
      500,
      'ONBOARDING_LOAD_FAILED'
    );
  if (onboarding.providerEntityId) return onboarding;

  // Recover an existing mapping before creating a new provider entity. This is
  // especially important for users who already had a wallet before this flow.
  const legal = await LegalMerchant.findOne({ owner, legalType: 'individual' });
  const storedEntity = legal?.providerEntityIds?.find(
    ref => ref.provider === 'nuvion' && ref.environment === environment
  )?.entityId;
  const financialEntity =
    !storedEntity && legal
      ? await FinancialEntity.findOne({
          legalMerchantId: legal._id,
          provider: 'nuvion',
          environment,
        })
      : null;
  const user = await User.findById(owner).select('email nuvionAccountId').lean();
  let recoveredId = storedEntity || financialEntity?.providerEntityId;
  if (!recoveredId && user?.nuvionAccountId) {
    const legacyAccount = await getNuvionAccount(user.nuvionAccountId);
    if (legacyAccount.entity_id) {
      const legacyEntity = await getNuvionEntity(legacyAccount.entity_id);
      if (
        legacyEntity.entity.type === 'individual' &&
        String(legacyEntity.person?.email || '').toLowerCase() ===
          String(user.email || '').toLowerCase()
      ) {
        recoveredId = legacyAccount.entity_id;
      }
    }
  }
  if (recoveredId) {
    const current = await getNuvionEntity(recoveredId);
    if (current.entity.type === 'individual') {
      const status = mapProviderStatus(String(current.entity.status));
      await persistEntity(owner, recoveredId, status, current.entity.person_id);
      const refreshed = await WalletOnboarding.findOne({
        owner,
        provider: 'nuvion',
        environment,
      }).select('+providerEntityId +providerPersonId');
      if (refreshed) return refreshed as IWalletOnboarding;
    }
  }
  return onboarding;
}

function mapProviderStatus(status: string): WalletOnboardingStatus {
  if (status === 'pending') return 'pending_verification';
  if (status === 'approved') return 'approved';
  if (status === 'failed') return 'failed';
  if (status === 'blocked') return 'blocked';
  return 'incomplete';
}

async function getOwnerAndEmail(owner: string) {
  const user = await User.findById(owner)
    .select('firstName lastName email phone nuvionAccountId nuvionBan')
    .lean();
  if (!user) throw new WalletOnboardingError('URA user not found.', 404, 'USER_NOT_FOUND');
  if (!user.email)
    throw new WalletOnboardingError(
      'Add and verify an email address before activating your wallet.',
      409,
      'EMAIL_REQUIRED'
    );
  return user;
}

async function findUncertainEntity(
  profile: NuvionIndividualProfile
): Promise<{ id: string; personId?: string } | undefined> {
  const candidates = await listNuvionEntities(profile.name, 100);
  for (const candidate of candidates) {
    if (candidate.type !== 'individual') continue;
    const detail = await getNuvionEntity(candidate.id);
    if (String(detail.person?.email || '').toLowerCase() === profile.person.email.toLowerCase()) {
      return {
        id: candidate.id,
        ...(candidate.person_id ? { personId: candidate.person_id } : {}),
      };
    }
  }
  return undefined;
}

async function persistEntity(
  owner: string,
  entityId: string,
  status: WalletOnboardingStatus,
  personId?: string
): Promise<IWalletOnboarding> {
  const environment = nuvionEnvironment();
  const user = await getOwnerAndEmail(owner);
  const legalMerchant = await LegalMerchant.findOneAndUpdate(
    { owner, legalType: 'individual' },
    {
      $setOnInsert: {
        owner,
        legalType: 'individual',
        displayName: [user.firstName, user.lastName].filter(Boolean).join(' ') || 'URA Individual',
        status: 'incomplete',
      },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  const financialStatus =
    status === 'pending_verification'
      ? 'pending'
      : status === 'active' || status === 'approved'
        ? 'approved'
        : status === 'blocked'
          ? 'blocked'
          : status === 'failed'
            ? 'failed'
            : 'incomplete';
  const financialEntity = await FinancialEntity.findOneAndUpdate(
    { provider: 'nuvion', environment, providerEntityId: entityId },
    {
      $set: {
        legalMerchantId: legalMerchant._id,
        owner,
        legalType: 'individual',
        status: financialStatus,
      },
    },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  legalMerchant.status =
    status === 'pending_verification'
      ? 'pending'
      : status === 'active' || status === 'approved'
        ? 'approved'
        : status === 'failed'
          ? 'failed'
          : status === 'blocked'
            ? 'restricted'
            : 'incomplete';
  if (
    !legalMerchant.providerEntityIds.some(
      ref =>
        ref.provider === 'nuvion' && ref.environment === environment && ref.entityId === entityId
    )
  ) {
    legalMerchant.providerEntityIds.push({ provider: 'nuvion', environment, entityId });
    await legalMerchant.save();
  } else {
    await legalMerchant.save();
  }
  const onboarding = await WalletOnboarding.findOneAndUpdate(
    { owner, provider: 'nuvion', environment },
    {
      $set: {
        providerEntityId: entityId,
        ...(personId ? { providerPersonId: personId } : {}),
        financialEntityId: financialEntity._id,
        status,
        entityCreateState: 'complete',
        entityCreateLeaseUntil: null,
      },
    },
    { new: true }
  ).select('+providerEntityId +providerPersonId');
  if (!onboarding)
    throw new WalletOnboardingError(
      'Could not save wallet onboarding status.',
      500,
      'ONBOARDING_SAVE_FAILED'
    );
  return onboarding;
}

export async function activateIndividualWallet(owner: string, input: IndividualWalletInput) {
  if (!isFinancialFeatureEnabled('walletOnboarding'))
    throw new WalletOnboardingError(
      'Wallet activation is not available yet.',
      503,
      'WALLET_ONBOARDING_DISABLED'
    );
  const user = await getOwnerAndEmail(owner);
  const profile = profileFor(input, user.email);
  const onboarding = await getOrCreateOnboarding(owner);

  if (onboarding.providerEntityId) {
    if (
      ['pending_verification', 'active', 'approved', 'blocked', 'failed'].includes(
        onboarding.status
      )
    )
      return publicStatus(owner, true);
    await updateNuvionIndividualEntity(onboarding.providerEntityId, profile);
    await onboarding.updateOne({ $set: { status: 'incomplete' } });
    return publicStatus(owner, false);
  }

  if (
    onboarding.entityCreateState === 'creating' &&
    onboarding.entityCreateLeaseUntil &&
    onboarding.entityCreateLeaseUntil > new Date()
  ) {
    throw new WalletOnboardingError(
      'Wallet setup is already starting. Refresh in a moment.',
      409,
      'ONBOARDING_IN_PROGRESS'
    );
  }
  if (onboarding.entityCreateState === 'unknown' || onboarding.entityCreateState === 'creating') {
    const recovered = await findUncertainEntity(profile);
    if (!recovered)
      throw new WalletOnboardingError(
        'We are checking whether Nuvion received your request. Please try status refresh shortly.',
        409,
        'ENTITY_CREATE_UNKNOWN'
      );
    await persistEntity(owner, recovered.id, 'incomplete', recovered.personId);
    return publicStatus(owner, false);
  }

  const now = new Date();
  const lock = await WalletOnboarding.findOneAndUpdate(
    { _id: onboarding._id, entityCreateState: 'idle' },
    {
      $set: {
        entityCreateState: 'creating',
        entityCreateLeaseUntil: new Date(now.getTime() + LEASE_MS),
      },
    },
    { new: true }
  );
  if (!lock)
    throw new WalletOnboardingError(
      'Wallet setup is already starting. Refresh in a moment.',
      409,
      'ONBOARDING_IN_PROGRESS'
    );

  try {
    const created = await createNuvionIndividualEntity(profile);
    await persistEntity(
      owner,
      created.entity.id,
      mapProviderStatus(created.entity.status),
      created.person?.id || created.entity.person_id
    );
  } catch (error: any) {
    if (error instanceof NuvionError && error.code === 'CONFLICT') {
      const recovered = await findUncertainEntity(profile).catch(() => undefined);
      if (recovered) {
        await persistEntity(owner, recovered.id, 'incomplete', recovered.personId);
        return publicStatus(owner, false);
      }
    }
    const uncertain =
      !(error instanceof NuvionError) ||
      error.status >= 500 ||
      error.status === 429 ||
      error.code === 'CONFLICT';
    await WalletOnboarding.updateOne(
      { _id: onboarding._id },
      {
        $set: {
          entityCreateState: uncertain ? 'unknown' : 'idle',
          entityCreateLeaseUntil: null,
          status: 'incomplete',
        },
      }
    );
    throw error;
  }
  return publicStatus(owner, false);
}

export async function uploadIndividualWalletDocuments(
  owner: string,
  files: {
    identity?: Express.Multer.File | undefined;
    identityBack?: Express.Multer.File | undefined;
    proofOfAddress?: Express.Multer.File | undefined;
  }
) {
  if (!isFinancialFeatureEnabled('walletOnboarding'))
    throw new WalletOnboardingError(
      'Wallet activation is not available yet.',
      503,
      'WALLET_ONBOARDING_DISABLED'
    );
  const onboarding = await WalletOnboarding.findOne({
    owner,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
  }).select('+providerEntityId +providerPersonId');
  if (!onboarding?.providerEntityId || !onboarding.providerPersonId)
    throw new WalletOnboardingError(
      'Start wallet activation before uploading documents.',
      409,
      'ONBOARDING_NOT_STARTED'
    );
  if (!files.identity || !files.proofOfAddress)
    throw new WalletOnboardingError('Upload your government ID and proof of address.');
  const allowed = new Set(['application/pdf', 'image/jpeg', 'image/png']);
  for (const file of [files.identity, files.identityBack, files.proofOfAddress]) {
    if (file && !allowed.has(file.mimetype))
      throw new WalletOnboardingError('Use a PDF, JPG or PNG document.');
  }
  const personId = onboarding.providerPersonId;
  await uploadNuvionDocument({
    entityId: onboarding.providerEntityId,
    personId,
    key: 'identity',
    description: 'Government-issued identity document',
    fileBase64: files.identity.buffer.toString('base64'),
    ...(files.identityBack ? { fileBackBase64: files.identityBack.buffer.toString('base64') } : {}),
    mimeType: files.identity.mimetype as 'application/pdf' | 'image/jpeg' | 'image/png',
  });
  await uploadNuvionDocument({
    entityId: onboarding.providerEntityId,
    personId,
    key: 'proof_of_address',
    description: 'Residential proof of address',
    fileBase64: files.proofOfAddress.buffer.toString('base64'),
    mimeType: files.proofOfAddress.mimetype as 'application/pdf' | 'image/jpeg' | 'image/png',
  });
  await onboarding.updateOne({
    $set: { identityDocumentUploaded: true, proofOfAddressUploaded: true },
  });
  return { uploaded: true };
}

export async function submitIndividualWalletVerification(owner: string) {
  if (!isFinancialFeatureEnabled('walletOnboarding'))
    throw new WalletOnboardingError(
      'Wallet activation is not available yet.',
      503,
      'WALLET_ONBOARDING_DISABLED'
    );
  const onboarding = await WalletOnboarding.findOne({
    owner,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
  }).select('+providerEntityId');
  if (!onboarding?.providerEntityId)
    throw new WalletOnboardingError(
      'Start wallet activation before submitting verification.',
      409,
      'ONBOARDING_NOT_STARTED'
    );
  if (!onboarding.identityDocumentUploaded || !onboarding.proofOfAddressUploaded)
    throw new WalletOnboardingError(
      'Upload both your identity and proof-of-address documents before submitting.'
    );
  const progress = await getNuvionOnboardingProgress(onboarding.providerEntityId);
  const progressData = (progress as any).data ?? progress;
  const blockers = (progressData as any).blockers ?? (progressData as any).missing ?? [];
  if (Array.isArray(blockers) && blockers.length)
    throw new WalletOnboardingError(
      'Nuvion still needs more information. Review the required items and update your wallet profile.',
      409,
      'ONBOARDING_INCOMPLETE'
    );
  const entity = await submitNuvionOnboarding(onboarding.providerEntityId);
  const status = mapProviderStatus(entity.status);
  await persistEntity(owner, entity.id, status, entity.person_id);
  return { status };
}

export async function syncApprovedWallet(owner: string, onboarding: IWalletOnboarding) {
  if (!onboarding.providerEntityId)
    throw new WalletOnboardingError(
      'Nuvion entity mapping is missing.',
      409,
      'ENTITY_MAPPING_MISSING'
    );
  const environment = nuvionEnvironment();
  const legalMerchant = await LegalMerchant.findOne({ owner, legalType: 'individual' });
  if (!legalMerchant)
    throw new WalletOnboardingError(
      'Individual financial profile is missing.',
      409,
      'LEGAL_MERCHANT_MISSING'
    );
  let financialEntity = await FinancialEntity.findOne({
    provider: 'nuvion',
    environment,
    providerEntityId: onboarding.providerEntityId,
  });
  if (!financialEntity)
    financialEntity = await FinancialEntity.create({
      legalMerchantId: legalMerchant._id,
      owner,
      provider: 'nuvion',
      environment,
      providerEntityId: onboarding.providerEntityId,
      legalType: 'individual',
      status: 'approved',
    });
  else if (financialEntity.status !== 'approved')
    await financialEntity.updateOne({ $set: { status: 'approved' } });

  const walletFilter = {
    legalMerchantId: legalMerchant._id,
    currency: 'NGN',
    purpose: 'personal',
    isPrimary: true,
  };
  let wallet = await Wallet.findOne(walletFilter).select('+providerAccountId');
  if (wallet?.providerAccountId) {
    return provisionAccountDetails(owner, onboarding, wallet, legalMerchant, financialEntity);
  }

  const now = new Date();
  if (
    onboarding.accountProvisioningState === 'creating' &&
    onboarding.accountProvisioningLeaseUntil &&
    onboarding.accountProvisioningLeaseUntil > now
  ) {
    return { status: 'approved' as const, provisioning: true };
  }
  const lock = await WalletOnboarding.findOneAndUpdate(
    {
      _id: onboarding._id,
      accountProvisioningState: { $in: ['idle', 'unknown', 'creating'] },
      $or: [
        { accountProvisioningLeaseUntil: { $exists: false } },
        { accountProvisioningLeaseUntil: null },
        { accountProvisioningLeaseUntil: { $lt: now } },
      ],
    },
    {
      $set: {
        accountProvisioningState: 'creating',
        accountProvisioningLeaseUntil: new Date(now.getTime() + LEASE_MS),
      },
    },
    { new: true }
  );
  if (!lock) return { status: 'approved' as const, provisioning: true };

  try {
    const existing = (
      await listNuvionAccounts({
        entityId: onboarding.providerEntityId,
        currency: 'NGN',
        limit: 100,
      })
    ).find(
      account =>
        account.entity_id === onboarding.providerEntityId &&
        account.currency === 'NGN' &&
        account.type === 'checking' &&
        !account.deleted
    );
    let providerAccountId = existing?.id;
    if (!providerAccountId && onboarding.accountProvisioningState === 'unknown') {
      await onboarding.updateOne({
        $set: { accountProvisioningState: 'unknown', accountProvisioningLeaseUntil: null },
      });
      return { status: 'approved' as const, provisioning: true };
    }
    if (!providerAccountId) {
      try {
        const created = await createNuvionAccount({
          entityId: onboarding.providerEntityId,
          currency: 'NGN',
          type: 'checking',
          displayName: ACCOUNT_DISPLAY_NAME,
        });
        providerAccountId = created.id;
      } catch (error: any) {
        const reconciliation = (
          await listNuvionAccounts({
            entityId: onboarding.providerEntityId,
            currency: 'NGN',
            displayName: ACCOUNT_DISPLAY_NAME,
            limit: 100,
          })
        ).find(
          account =>
            account.entity_id === onboarding.providerEntityId &&
            account.currency === 'NGN' &&
            account.type === 'checking' &&
            account.display_name === ACCOUNT_DISPLAY_NAME &&
            !account.deleted
        );
        if (!reconciliation) {
          await onboarding.updateOne({
            $set: { accountProvisioningState: 'unknown', accountProvisioningLeaseUntil: null },
          });
          if (error instanceof NuvionError && error.code === 'CONFLICT')
            return { status: 'approved' as const, provisioning: true };
          throw error;
        }
        providerAccountId = reconciliation.id;
      }
    }
    const account = await getNuvionAccount(providerAccountId, onboarding.providerEntityId);
    if (
      account.entity_id !== onboarding.providerEntityId ||
      account.currency !== 'NGN' ||
      account.type !== 'checking'
    ) {
      throw new WalletOnboardingError(
        'Nuvion returned an account outside this wallet profile.',
        502,
        'ACCOUNT_MISMATCH'
      );
    }
    await User.updateOne(
      { _id: owner },
      {
        $set: {
          nuvionAccountId: account.id,
          ...(account.nuvion_ban ? { nuvionBan: account.nuvion_ban } : {}),
        },
      }
    );
    wallet =
      wallet ||
      (await Wallet.findOneAndUpdate(
        walletFilter,
        {
          $setOnInsert: {
            owner,
            legalMerchantId: legalMerchant._id,
            financialEntityId: financialEntity._id,
            provider: 'nuvion',
            environment,
            currency: 'NGN',
            purpose: 'personal',
            isPrimary: true,
            status: 'setup_required',
          },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      ).select('+providerAccountId'));
    if (!wallet)
      throw new WalletOnboardingError(
        'Could not create the URA wallet mapping.',
        500,
        'WALLET_SAVE_FAILED'
      );
    await wallet.updateOne({ $set: { providerAccountId, status: 'pending' } });
    wallet = await Wallet.findById(wallet._id).select('+providerAccountId');
    if (!wallet)
      throw new WalletOnboardingError(
        'Could not reload the URA wallet mapping.',
        500,
        'WALLET_SAVE_FAILED'
      );
    await WalletProfile.updateOne(
      { owner },
      { $set: { nuvionAccountId: providerAccountId, status: 'setup_required' } },
      { upsert: true }
    );
    await onboarding.updateOne({
      $set: {
        walletId: wallet._id,
        accountProvisioningState: 'complete',
        accountProvisioningLeaseUntil: null,
      },
    });
    return provisionAccountDetails(owner, onboarding, wallet, legalMerchant, financialEntity);
  } catch (error) {
    await WalletOnboarding.updateOne(
      { _id: onboarding._id },
      { $set: { accountProvisioningState: 'unknown', accountProvisioningLeaseUntil: null } }
    );
    throw error;
  }
}

async function provisionAccountDetails(
  owner: string,
  onboarding: IWalletOnboarding,
  wallet: any,
  legalMerchant: any,
  financialEntity: any
) {
  const accountId = wallet.providerAccountId;
  if (!accountId || !onboarding.providerEntityId)
    throw new WalletOnboardingError(
      'Wallet provisioning is incomplete.',
      409,
      'WALLET_PROVISIONING_INCOMPLETE'
    );
  let details = await listAccountDetails({ accountId, entityId: onboarding.providerEntityId });
  let accountDetails = details.find(item => item.currency === 'NGN' && item.asset_type === 'fiat');
  if (accountDetails && ['inactive', 'closed', 'dormant'].includes(accountDetails.status)) {
    await AccountDetails.findOneAndUpdate(
      {
        provider: 'nuvion',
        environment: nuvionEnvironment(),
        providerDetailsId: accountDetails.id,
      },
      {
        $set: {
          walletId: wallet._id,
          providerAccountId: accountId,
          assetType: 'fiat',
          currency: 'NGN',
          status: 'inactive',
          retiredAt: new Date(),
        },
      },
      { upsert: true }
    );
    await Wallet.updateOne({ _id: wallet._id }, { $set: { status: 'action_needed' } });
    await onboarding.updateOne({ $set: { status: 'action_required' } });
    await WalletProfile.updateOne({ owner }, { $set: { status: 'action_needed' } });
    return {
      status: 'action_required' as const,
      provisioning: false,
      nextAction: 'Nuvion disabled these account details. Contact support before receiving funds.',
    };
  }
  if (!accountDetails) {
    try {
      accountDetails = await createAccountDetails({
        accountId,
        entityId: onboarding.providerEntityId,
      });
    } catch (error: any) {
      details = await listAccountDetails({ accountId, entityId: onboarding.providerEntityId });
      accountDetails = details.find(item => item.currency === 'NGN' && item.asset_type === 'fiat');
      if (!accountDetails) throw error;
    }
  }
  if (!accountDetails) return { status: 'approved' as const, provisioning: true };
  if (accountDetails.status === 'active' && accountDetails.id) {
    accountDetails = await getAccountDetails(accountDetails.id, onboarding.providerEntityId);
  }
  await AccountDetails.findOneAndUpdate(
    { provider: 'nuvion', environment: nuvionEnvironment(), providerDetailsId: accountDetails.id },
    {
      $set: {
        walletId: wallet._id,
        providerAccountId: accountId,
        assetType: 'fiat',
        currency: 'NGN',
        status:
          accountDetails.status === 'active'
            ? 'active'
            : accountDetails.status === 'inactive'
              ? 'inactive'
              : 'pending',
        issuerName: accountDetails.issuer?.name || accountDetails.issuer?.short_name,
        beneficiaryName: accountDetails.beneficiary_name || accountDetails.name,
        ...(accountDetails.account_number
          ? { accountNumberLast4: accountDetails.account_number.slice(-4) }
          : {}),
        ...(accountDetails.status === 'active' ? { activatedAt: new Date() } : {}),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  if (accountDetails.status !== 'active' || !accountDetails.account_number) {
    await Wallet.updateOne({ _id: wallet._id }, { $set: { status: 'pending' } });
    return { status: 'approved' as const, provisioning: true };
  }
  await Wallet.updateOne({ _id: wallet._id }, { $set: { status: 'active' } });
  await FinancialEntity.updateOne({ _id: financialEntity._id }, { $set: { status: 'approved' } });
  await LegalMerchant.updateOne({ _id: legalMerchant._id }, { $set: { status: 'approved' } });
  await WalletProfile.updateOne(
    { owner },
    { $set: { nuvionAccountId: accountId, status: 'active' } },
    { upsert: true }
  );
  await User.updateOne(
    { _id: owner },
    {
      $set: {
        nuvionAccountId: accountId,
        nuvionAccountNumber: accountDetails.account_number,
        nuvionBankName:
          accountDetails.issuer?.name || accountDetails.issuer?.short_name || 'Nuvion Bank',
        nuvionAccountName: accountDetails.beneficiary_name || accountDetails.name || 'URA Wallet',
      },
    }
  );
  await onboarding.updateOne({ $set: { status: 'active', accountProvisioningState: 'complete' } });
  return {
    status: 'active' as const,
    provisioning: false,
    account: {
      accountNumber: accountDetails.account_number,
      bankName: accountDetails.issuer?.name || accountDetails.issuer?.short_name || 'Nuvion Bank',
      beneficiaryName: accountDetails.beneficiary_name || accountDetails.name,
      currency: 'NGN',
    },
  };
}

export async function publicStatus(owner: string, refresh = true) {
  const environment = nuvionEnvironment();
  let onboarding = await WalletOnboarding.findOne({
    owner,
    provider: 'nuvion',
    environment,
  }).select('+providerEntityId +providerPersonId');
  if (!onboarding)
    return { status: 'not_activated' as const, nextAction: 'Choose Activate URA Wallet to begin.' };
  if (refresh && onboarding.providerEntityId) {
    const current = await getNuvionEntity(onboarding.providerEntityId);
    const documentStatus = String(current.identification?.verification_status || '').toLowerCase();
    const entityStatus =
      current.entity.status === 'incomplete' &&
      ['failed', 'rejected', 'action_required'].includes(documentStatus)
        ? 'action_required'
        : mapProviderStatus(String(current.entity.status));
    if (entityStatus !== onboarding.status) {
      await persistEntity(
        owner,
        onboarding.providerEntityId,
        entityStatus,
        current.entity.person_id || onboarding.providerPersonId
      );
      onboarding = (await WalletOnboarding.findOne({ _id: onboarding._id }).select(
        '+providerEntityId +providerPersonId'
      )) as any;
    }
    if (entityStatus === 'approved') {
      const result = await syncApprovedWallet(owner, onboarding!);
      if (result.status === 'active' && result.account)
        return { ...result, entityStatus: 'approved' };
      if (result.status === 'action_required') return result;
      return {
        status: 'approved' as const,
        provisioning: result.provisioning,
        nextAction: 'Your wallet is approved. Nuvion is preparing your NGN account details.',
      };
    }
  }
  if (!onboarding)
    throw new WalletOnboardingError(
      'Could not load wallet onboarding status.',
      500,
      'ONBOARDING_LOAD_FAILED'
    );
  if (onboarding.status === 'active' && onboarding.walletId) {
    const wallet = await Wallet.findById(onboarding.walletId).select('+providerAccountId').lean();
    const detail = await AccountDetails.findOne({
      walletId: onboarding.walletId,
      currency: 'NGN',
      assetType: 'fiat',
      status: 'active',
    }).lean();
    if (wallet?.providerAccountId && detail?.providerDetailsId) {
      const remote = await getAccountDetails(detail.providerDetailsId, onboarding.providerEntityId);
      if (remote.status === 'active' && remote.account_number)
        return {
          status: 'active' as const,
          account: {
            accountNumber: remote.account_number,
            bankName: remote.issuer?.name || remote.issuer?.short_name || 'Nuvion Bank',
            beneficiaryName: remote.beneficiary_name || remote.name,
            currency: 'NGN',
          },
        };
    }
  }
  const labels: Record<string, string> = {
    incomplete:
      onboarding.identityDocumentUploaded && onboarding.proofOfAddressUploaded
        ? 'Review your information and submit verification.'
        : 'Complete your details and upload your ID and proof of address.',
    pending_verification: 'Nuvion is reviewing your information.',
    approved: 'Your identity is approved. Your NGN account details are being provisioned.',
    action_required: 'Nuvion needs updated information. Review your wallet setup.',
    failed: 'Nuvion could not approve this application. Contact support for next steps.',
    blocked: 'Wallet activation is blocked. Contact URA support.',
    active: 'Your NGN wallet is active.',
  };
  return {
    status: onboarding.status,
    nextAction: labels[onboarding.status] || 'Continue wallet setup.',
    documents: {
      identity: onboarding.identityDocumentUploaded,
      proofOfAddress: onboarding.proofOfAddressUploaded,
    },
  };
}

export async function submitEntityStatusFromWebhook(
  providerEntityId: string,
  providerStatus: string
) {
  const status = mapProviderStatus(providerStatus);
  const onboarding = await WalletOnboarding.findOne({
    provider: 'nuvion',
    environment: nuvionEnvironment(),
    providerEntityId,
  }).select('+providerEntityId +providerPersonId');
  if (!onboarding) return false;
  await persistEntity(
    String(onboarding.owner),
    providerEntityId,
    status,
    onboarding.providerPersonId
  );
  if (status === 'approved') await syncApprovedWallet(String(onboarding.owner), onboarding);
  return true;
}
