import { Business } from '@/models/business-model';
import { FinancialEntity } from '@/models/financial-entity-model';
import { MerchantFinancialContext } from '@/models/merchant-financial-context-model';
import { Wallet } from '@/models/wallet-model';
import { AccountDetails } from '@/models/account-details-model';
import { WalletOnboarding } from '@/models/wallet-onboarding-model';
import {
  createNuvionBusinessEntity,
  getNuvionEntity,
  listNuvionBusinessCategories,
  nuvionEnvironment,
  submitNuvionOnboarding,
  updateNuvionBusinessEntity,
  updateNuvionIndividualEntity,
  uploadNuvionDocument,
} from '@/services/nuvion.service';
import { isFinancialFeatureEnabled } from '@/services/financial-flags.service';

const LEASE_MS = 60_000;
const PUBLIC_STORE_BASE = String(
  process.env.URA_PUBLIC_STORE_BASE_URL || 'https://ura.com.ng'
).replace(/\/+$/, '');

export class MerchantFinancialContextError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = 'MERCHANT_SETUP_INVALID'
  ) {
    super(message);
    this.name = 'MerchantFinancialContextError';
  }
}

export interface IndividualMerchantContextInput {
  tradingName: string;
  description: string;
  categoryCode: string;
  subcategoryCode?: string;
  confirmMerchantConsent: boolean;
}

export interface CompanyOnboardingInput {
  legalName: string;
  tradingName: string;
  description: string;
  categoryCode: string;
  subcategoryCode?: string;
  registrationNumber: string;
  registrationCountry: string;
  incorporationDate: string;
  registeredAddress: {
    line1: string;
    line2?: string;
    city: string;
    state: string;
    postalCode?: string;
    countryCode: string;
  };
  businessAddress: {
    line1: string;
    line2?: string;
    city: string;
    state: string;
    postalCode?: string;
    countryCode: string;
  };
  beneficialOwners: Array<{
    firstName: string;
    lastName: string;
    dateOfBirth: string;
    nationality: string;
    ownershipPercentage: number;
    email?: string;
  }>;
  officers: Array<{ firstName: string; lastName: string; title: string; email?: string }>;
}

function clean(value: unknown, max = 500): string {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, max);
}

async function ownedStore(owner: string, businessId: string, select = '') {
  const store = await Business.findOne({ _id: businessId, owner })
    .select(select || 'businessName slug owner')
    .lean();
  if (!store) throw new MerchantFinancialContextError('Store not found.', 404, 'STORE_NOT_FOUND');
  if (!store.slug || !/^[a-z0-9-]+$/.test(store.slug))
    throw new MerchantFinancialContextError(
      'This store does not have a verified public slug yet.',
      409,
      'STORE_SLUG_REQUIRED'
    );
  return store;
}

async function getOrCreateContext(owner: string, businessId: string) {
  const environment = nuvionEnvironment();
  try {
    return await MerchantFinancialContext.findOneAndUpdate(
      { owner, businessId, provider: 'nuvion', environment },
      {
        $setOnInsert: {
          owner,
          businessId,
          provider: 'nuvion',
          environment,
          commercialStatus: 'not_configured',
          companyOnboardingStatus: 'not_started',
          companyCreateState: 'idle',
          companyDocumentKeys: [],
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).select(
      '+individualProviderEntityId +companyProviderEntityId +commercialEligibilityReference'
    );
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    return MerchantFinancialContext.findOne({
      owner,
      businessId,
      provider: 'nuvion',
      environment,
    }).select(
      '+individualProviderEntityId +companyProviderEntityId +commercialEligibilityReference'
    );
  }
}

async function individualEntity(owner: string) {
  const onboarding = await WalletOnboarding.findOne({
    owner,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
  }).select('+providerEntityId');
  if (!onboarding?.providerEntityId || !['approved', 'active'].includes(onboarding.status)) {
    throw new MerchantFinancialContextError(
      'Activate and verify your individual URA Wallet before connecting it to a storefront.',
      409,
      'INDIVIDUAL_WALLET_NOT_APPROVED'
    );
  }
  const financialEntity = await FinancialEntity.findOne({
    provider: 'nuvion',
    environment: nuvionEnvironment(),
    providerEntityId: onboarding.providerEntityId,
    owner,
    legalType: 'individual',
    status: 'approved',
  });
  const wallet = await Wallet.findOne({
    owner,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
    purpose: 'personal',
    currency: 'NGN',
    isPrimary: true,
    status: 'active',
  }).select('+providerAccountId');
  const details = wallet
    ? await AccountDetails.findOne({
        walletId: wallet._id,
        currency: 'NGN',
        assetType: 'fiat',
        status: 'active',
      })
    : null;
  if (!financialEntity || !wallet || !wallet.providerAccountId || !details) {
    throw new MerchantFinancialContextError(
      'Your approved individual wallet must have active NGN receiving details before it can receive store sales.',
      409,
      'INDIVIDUAL_WALLET_NOT_READY'
    );
  }
  return { onboarding, financialEntity, wallet };
}

export async function businessCategoryOptions(parentCode?: string) {
  return listNuvionBusinessCategories(parentCode ? clean(parentCode, 100) : undefined);
}

function categoryCodeMatches(categories: Array<{ code: string }>, code: string) {
  return categories.some(category => category.code === code);
}

export async function getStoreMerchantFinancialContext(owner: string, businessId: string) {
  const store = await ownedStore(owner, businessId);
  const context = await MerchantFinancialContext.findOne({
    owner,
    businessId,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
  }).lean();
  return {
    store: {
      id: String(store._id),
      name: store.businessName,
      slug: store.slug,
      storefrontUrl: `${PUBLIC_STORE_BASE}/${store.slug}`,
    },
    individual: context
      ? {
          tradingName: context.tradingName,
          description: context.description,
          categoryCode: context.categoryCode,
          subcategoryCode: context.subcategoryCode,
          consented: Boolean(context.merchantConsentAt),
          status: context.commercialStatus,
          canCollect: Boolean(
            context.commercialStatus === 'eligible' &&
            context.merchantConsentAt &&
            isFinancialFeatureEnabled('personalMerchantSales') &&
            isFinancialFeatureEnabled('nuvionCollections')
          ),
          commissionConsent: Boolean(
            context.commissionConsentAt &&
            context.commissionConsentVersion ===
              String(process.env.URA_COMMISSION_TERMS_VERSION || 'merchant-commission-v1')
          ),
          commissionFeeBps: context.commissionConsentBps,
        }
      : { status: 'not_configured', consented: false, canCollect: false },
    company: {
      status: context?.companyOnboardingStatus || 'not_started',
      enabled: isFinancialFeatureEnabled('companyOnboarding'),
    },
  };
}

export async function configureIndividualMerchantContext(
  owner: string,
  businessId: string,
  input: IndividualMerchantContextInput
) {
  const store = await ownedStore(owner, businessId);
  if (input.confirmMerchantConsent !== true) {
    const existing = await MerchantFinancialContext.findOne({
      owner,
      businessId,
      provider: 'nuvion',
      environment: nuvionEnvironment(),
    });
    if (!existing)
      return {
        status: 'not_configured',
        storefrontUrl: `${PUBLIC_STORE_BASE}/${store.slug}`,
        canCollect: false,
      };
    await existing.updateOne({
      $set: { commercialStatus: 'not_configured' },
      $unset: {
        merchantConsentAt: 1,
        merchantConsentBy: 1,
        commercialEligibilityReference: 1,
        commercialReviewedAt: 1,
        commercialReviewedBy: 1,
      },
    });
    await Business.updateOne(
      { _id: businessId, owner },
      { $set: { 'checkout.nuvion.status': 'action_needed' } }
    );
    return {
      status: 'not_configured',
      storefrontUrl: `${PUBLIC_STORE_BASE}/${store.slug}`,
      canCollect: false,
    };
  }
  const tradingName = clean(input.tradingName, 180);
  const description = clean(input.description, 1000);
  const categoryCode = clean(input.categoryCode, 100);
  const subcategoryCode = input.subcategoryCode ? clean(input.subcategoryCode, 100) : undefined;
  if (tradingName.length < 2 || description.length < 8 || !categoryCode)
    throw new MerchantFinancialContextError(
      'Trading name, business description, and a Nuvion business category are required.'
    );
  const categories = await listNuvionBusinessCategories();
  if (!categoryCodeMatches(categories, categoryCode))
    throw new MerchantFinancialContextError(
      'Choose a category returned by Nuvion.',
      422,
      'UNSUPPORTED_BUSINESS_CATEGORY'
    );
  if (subcategoryCode) {
    const subcategories = await listNuvionBusinessCategories(categoryCode);
    if (!categoryCodeMatches(subcategories, subcategoryCode))
      throw new MerchantFinancialContextError(
        'Choose a subcategory returned by Nuvion for this category.',
        422,
        'UNSUPPORTED_BUSINESS_SUBCATEGORY'
      );
  }
  const { onboarding, financialEntity, wallet } = await individualEntity(owner);
  if (!onboarding.providerEntityId)
    throw new MerchantFinancialContextError(
      'Individual provider entity mapping is missing.',
      409,
      'INDIVIDUAL_ENTITY_MISSING'
    );
  const website = `${PUBLIC_STORE_BASE}/${store.slug}`;
  const business = {
    name: tradingName,
    description,
    category_code: categoryCode,
    ...(subcategoryCode ? { subcategory_code: subcategoryCode } : {}),
    website,
  };
  await updateNuvionIndividualEntity(onboarding.providerEntityId, { business });
  const context = await getOrCreateContext(owner, businessId);
  if (!context)
    throw new MerchantFinancialContextError(
      'Could not save merchant setup.',
      500,
      'MERCHANT_CONTEXT_SAVE_FAILED'
    );
  await context.updateOne({
    $set: {
      individualFinancialEntityId: financialEntity._id,
      individualWalletId: wallet._id,
      individualProviderEntityId: onboarding.providerEntityId,
      merchantConsentAt: new Date(),
      merchantConsentBy: owner,
      tradingName,
      description,
      categoryCode,
      subcategoryCode,
      storefrontUrl: website,
      commercialStatus: 'pending_review',
      commercialEligibilityReference: null,
    },
    $unset: { commercialReviewedAt: 1, commercialReviewedBy: 1 },
  });
  await Business.updateOne(
    { _id: businessId, owner },
    {
      $set: {
        'checkout.nuvion.status': 'under_review',
        'checkout.nuvion.legalMerchantId': financialEntity.legalMerchantId,
        'checkout.nuvion.receivingAccountId': wallet.providerAccountId,
      },
    }
  );
  return { status: 'pending_review', storefrontUrl: website, canCollect: false };
}

function readProviderBusiness(current: any) {
  return current?.business ?? current?.entity?.business ?? current?.data?.business;
}

export async function approveIndividualMerchantSales(input: {
  businessId: string;
  reviewerId: string;
  evidence: string;
}) {
  const evidence = clean(input.evidence, 500);
  if (evidence.length < 8)
    throw new MerchantFinancialContextError(
      'Add the provider confirmation reference or review evidence.',
      400,
      'ELIGIBILITY_EVIDENCE_REQUIRED'
    );
  const context = await MerchantFinancialContext.findOne({
    businessId: input.businessId,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
  }).select('+individualProviderEntityId +commercialEligibilityReference');
  if (!context?.merchantConsentAt || !context.individualProviderEntityId)
    throw new MerchantFinancialContextError(
      'The owner has not consented to individual merchant collections.',
      409,
      'MERCHANT_CONSENT_REQUIRED'
    );
  const provider = await getNuvionEntity(context.individualProviderEntityId);
  if (provider.entity?.type !== 'individual' || provider.entity?.status !== 'approved')
    throw new MerchantFinancialContextError(
      'Nuvion has not approved the underlying individual entity.',
      409,
      'PROVIDER_ENTITY_NOT_APPROVED'
    );
  const business = readProviderBusiness(provider);
  if (
    !business ||
    business.name !== context.tradingName ||
    business.description !== context.description ||
    business.category_code !== context.categoryCode ||
    business.website !== context.storefrontUrl ||
    (context.subcategoryCode && business.subcategory_code !== context.subcategoryCode)
  ) {
    throw new MerchantFinancialContextError(
      'The provider’s current business context does not match the submitted storefront details.',
      409,
      'PROVIDER_BUSINESS_CONTEXT_MISMATCH'
    );
  }
  const wallet = await Wallet.findOne({
    _id: context.individualWalletId,
    owner: context.owner,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
    purpose: 'personal',
    currency: 'NGN',
    isPrimary: true,
    status: 'active',
  }).select('+providerAccountId');
  const details = wallet
    ? await AccountDetails.findOne({
        walletId: wallet._id,
        currency: 'NGN',
        assetType: 'fiat',
        status: 'active',
      })
    : null;
  if (!wallet?.providerAccountId || !details)
    throw new MerchantFinancialContextError(
      'The individual NGN wallet receiving details are not active.',
      409,
      'INDIVIDUAL_WALLET_NOT_READY'
    );
  const enabled =
    isFinancialFeatureEnabled('personalMerchantSales') &&
    isFinancialFeatureEnabled('nuvionCollections');
  await context.updateOne({
    $set: {
      commercialStatus: 'eligible',
      commercialEligibilityReference: evidence,
      commercialReviewedAt: new Date(),
      commercialReviewedBy: input.reviewerId,
    },
  });
  await Business.updateOne(
    { _id: input.businessId },
    {
      $set: {
        'checkout.nuvion.status': enabled ? 'active' : 'under_review',
        'checkout.nuvion.legalMerchantId': wallet.legalMerchantId,
        'checkout.nuvion.receivingAccountId': wallet.providerAccountId,
        ...(enabled ? { 'checkout.nuvion.approvedAt': new Date() } : {}),
      },
    }
  );
  return { status: enabled ? 'eligible' : 'eligible_feature_gated', canCollect: enabled };
}

function validateCompanyInput(input: CompanyOnboardingInput) {
  const required = [
    input.legalName,
    input.tradingName,
    input.description,
    input.categoryCode,
    input.registrationNumber,
    input.registrationCountry,
    input.incorporationDate,
  ];
  if (required.some(value => !clean(value, 200)))
    throw new MerchantFinancialContextError(
      'Complete the company registration and business details.'
    );
  if (
    !input.registeredAddress?.line1 ||
    !input.registeredAddress?.city ||
    !input.registeredAddress?.countryCode ||
    !input.businessAddress?.line1 ||
    !input.businessAddress?.city ||
    !input.businessAddress?.countryCode
  )
    throw new MerchantFinancialContextError(
      'Registered and operating business addresses are required.'
    );
  if (
    !Array.isArray(input.beneficialOwners) ||
    !input.beneficialOwners.length ||
    input.beneficialOwners.some(
      owner =>
        !owner.firstName ||
        !owner.lastName ||
        !owner.dateOfBirth ||
        !owner.nationality ||
        !Number.isFinite(owner.ownershipPercentage) ||
        owner.ownershipPercentage <= 0 ||
        owner.ownershipPercentage > 100
    )
  )
    throw new MerchantFinancialContextError(
      'Add each beneficial owner with identity and ownership details.'
    );
  if (
    !Array.isArray(input.officers) ||
    !input.officers.length ||
    input.officers.some(officer => !officer.firstName || !officer.lastName || !officer.title)
  )
    throw new MerchantFinancialContextError('Add at least one company officer.');
}

function companyPayload(input: CompanyOnboardingInput, storefrontUrl: string) {
  return {
    name: clean(input.legalName, 180),
    business: {
      name: clean(input.tradingName, 180),
      description: clean(input.description, 1000),
      category_code: clean(input.categoryCode, 100),
      ...(input.subcategoryCode ? { subcategory_code: clean(input.subcategoryCode, 100) } : {}),
      website: storefrontUrl,
    },
    registration: {
      number: clean(input.registrationNumber, 100),
      country_code: clean(input.registrationCountry, 2).toUpperCase(),
      incorporation_date: clean(input.incorporationDate, 10),
    },
    registered_address: {
      line_1: clean(input.registeredAddress.line1),
      ...(input.registeredAddress.line2 ? { line_2: clean(input.registeredAddress.line2) } : {}),
      city: clean(input.registeredAddress.city),
      state: clean(input.registeredAddress.state),
      postal_code: clean(input.registeredAddress.postalCode || ''),
      country_code: clean(input.registeredAddress.countryCode, 2).toUpperCase(),
    },
    business_address: {
      line_1: clean(input.businessAddress.line1),
      ...(input.businessAddress.line2 ? { line_2: clean(input.businessAddress.line2) } : {}),
      city: clean(input.businessAddress.city),
      state: clean(input.businessAddress.state),
      postal_code: clean(input.businessAddress.postalCode || ''),
      country_code: clean(input.businessAddress.countryCode, 2).toUpperCase(),
    },
    beneficial_owners: input.beneficialOwners.map(owner => ({
      first_name: clean(owner.firstName, 100),
      last_name: clean(owner.lastName, 100),
      date_of_birth: clean(owner.dateOfBirth, 10),
      nationality: clean(owner.nationality, 2).toUpperCase(),
      ownership_percentage: owner.ownershipPercentage,
      ...(owner.email ? { email: clean(owner.email, 254) } : {}),
    })),
    officers: input.officers.map(officer => ({
      first_name: clean(officer.firstName, 100),
      last_name: clean(officer.lastName, 100),
      title: clean(officer.title, 100),
      ...(officer.email ? { email: clean(officer.email, 254) } : {}),
    })),
  };
}

export async function startCompanyOnboarding(
  owner: string,
  businessId: string,
  input: CompanyOnboardingInput
) {
  if (!isFinancialFeatureEnabled('companyOnboarding'))
    throw new MerchantFinancialContextError(
      'Registered-company Nuvion onboarding is not enabled in this environment.',
      503,
      'COMPANY_ONBOARDING_DISABLED'
    );
  validateCompanyInput(input);
  const store = await ownedStore(owner, businessId);
  const categories = await listNuvionBusinessCategories();
  if (!categoryCodeMatches(categories, clean(input.categoryCode, 100)))
    throw new MerchantFinancialContextError(
      'Choose a business category returned by Nuvion.',
      422,
      'UNSUPPORTED_BUSINESS_CATEGORY'
    );
  if (input.subcategoryCode) {
    const subcategories = await listNuvionBusinessCategories(clean(input.categoryCode, 100));
    if (!categoryCodeMatches(subcategories, clean(input.subcategoryCode, 100)))
      throw new MerchantFinancialContextError(
        'Choose a subcategory returned by Nuvion for this category.',
        422,
        'UNSUPPORTED_BUSINESS_SUBCATEGORY'
      );
  }
  const context = await getOrCreateContext(owner, businessId);
  if (!context)
    throw new MerchantFinancialContextError(
      'Could not load company onboarding.',
      500,
      'COMPANY_ONBOARDING_LOAD_FAILED'
    );
  if (context.companyProviderEntityId) {
    const updated = await updateNuvionBusinessEntity(
      context.companyProviderEntityId,
      companyPayload(input, `${PUBLIC_STORE_BASE}/${store.slug}`)
    );
    await context.updateOne({
      $set: {
        companyOnboardingStatus:
          updated.entity.status === 'approved'
            ? 'approved'
            : updated.entity.status === 'failed'
              ? 'failed'
              : 'pending_verification',
      },
    });
    return {
      status: updated.entity.status,
      companyEntityLinked: true,
      personalWalletChanged: false,
    };
  }
  if (
    context.companyCreateState === 'creating' &&
    context.companyCreateLeaseUntil &&
    context.companyCreateLeaseUntil > new Date()
  )
    throw new MerchantFinancialContextError(
      'Company verification is already starting. Refresh shortly.',
      409,
      'COMPANY_CREATE_IN_PROGRESS'
    );
  if (context.companyCreateState === 'unknown' || context.companyCreateState === 'creating')
    throw new MerchantFinancialContextError(
      'We are checking whether Nuvion received the company request. Contact support before retrying.',
      409,
      'COMPANY_CREATE_UNKNOWN'
    );
  const lock = await MerchantFinancialContext.findOneAndUpdate(
    { _id: context._id, companyCreateState: 'idle' },
    {
      $set: {
        companyCreateState: 'creating',
        companyCreateLeaseUntil: new Date(Date.now() + LEASE_MS),
        companyOnboardingStatus: 'incomplete',
      },
    },
    { new: true }
  );
  if (!lock)
    throw new MerchantFinancialContextError(
      'Company verification is already starting. Refresh shortly.',
      409,
      'COMPANY_CREATE_IN_PROGRESS'
    );
  try {
    const created = await createNuvionBusinessEntity(
      companyPayload(input, `${PUBLIC_STORE_BASE}/${store.slug}`)
    );
    await MerchantFinancialContext.updateOne(
      { _id: context._id },
      {
        $set: {
          companyProviderEntityId: created.entity.id,
          companyCreateState: 'complete',
          companyCreateLeaseUntil: null,
          companyOnboardingStatus:
            created.entity.status === 'approved'
              ? 'approved'
              : created.entity.status === 'failed'
                ? 'failed'
                : 'pending_verification',
        },
      }
    );
    return {
      status: created.entity.status,
      companyEntityLinked: true,
      personalWalletChanged: false,
    };
  } catch (error: any) {
    await MerchantFinancialContext.updateOne(
      { _id: context._id },
      {
        $set: {
          companyCreateState: error?.status >= 400 && error?.status < 500 ? 'idle' : 'unknown',
          companyCreateLeaseUntil: null,
        },
      }
    );
    throw error;
  }
}

const COMPANY_DOC_KEYS = new Set([
  'company_registration',
  'incorporation',
  'proof_of_business_address',
  'beneficial_owner_identity',
  'officer_identity',
]);

export async function uploadCompanyDocuments(
  owner: string,
  businessId: string,
  files: Array<{ key: string; file: Express.Multer.File }>
) {
  if (!isFinancialFeatureEnabled('companyOnboarding'))
    throw new MerchantFinancialContextError(
      'Registered-company Nuvion onboarding is not enabled in this environment.',
      503,
      'COMPANY_ONBOARDING_DISABLED'
    );
  const context = await MerchantFinancialContext.findOne({
    owner,
    businessId,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
  }).select('+companyProviderEntityId');
  if (!context?.companyProviderEntityId)
    throw new MerchantFinancialContextError(
      'Start registered-company onboarding before uploading documents.',
      409,
      'COMPANY_ONBOARDING_NOT_STARTED'
    );
  const companyEntityId = context.companyProviderEntityId;
  if (!files.length)
    throw new MerchantFinancialContextError('Upload at least one company document.');
  const allowedMime = new Set(['application/pdf', 'image/jpeg', 'image/png']);
  const existing = new Set(context.companyDocumentKeys || []);
  for (const { key, file } of files) {
    const baseKey = key.replace(/_\d+$/, '');
    if (
      !COMPANY_DOC_KEYS.has(baseKey) ||
      !/^(company_registration|incorporation|proof_of_business_address|beneficial_owner_identity|officer_identity)(?:_[2-5])?$/.test(
        key
      ) ||
      !allowedMime.has(file.mimetype)
    )
      throw new MerchantFinancialContextError(
        'Use a supported company document type (PDF, JPG or PNG).'
      );
    if (existing.has(key)) continue;
    await uploadNuvionDocument({
      entityId: companyEntityId,
      key,
      description: `Company ${key.replace(/_/g, ' ')}`,
      fileBase64: file.buffer.toString('base64'),
      mimeType: file.mimetype as 'application/pdf' | 'image/jpeg' | 'image/png',
    });
    existing.add(key);
    await context.updateOne({
      $addToSet: { companyDocumentKeys: key },
      $inc: {
        [key === 'beneficial_owner_identity' || key === 'officer_identity'
          ? 'companyIdentityDocumentsUploaded'
          : 'companyRegistrationDocumentsUploaded']: 1,
      },
    });
  }
  return { uploaded: [...existing] };
}

export async function submitCompanyVerification(owner: string, businessId: string) {
  if (!isFinancialFeatureEnabled('companyOnboarding'))
    throw new MerchantFinancialContextError(
      'Registered-company Nuvion onboarding is not enabled in this environment.',
      503,
      'COMPANY_ONBOARDING_DISABLED'
    );
  const context = await MerchantFinancialContext.findOne({
    owner,
    businessId,
    provider: 'nuvion',
    environment: nuvionEnvironment(),
  }).select('+companyProviderEntityId');
  if (!context?.companyProviderEntityId)
    throw new MerchantFinancialContextError(
      'Start registered-company onboarding before submitting verification.',
      409,
      'COMPANY_ONBOARDING_NOT_STARTED'
    );
  const keys = new Set(context.companyDocumentKeys || []);
  if (
    !keys.has('company_registration') ||
    !keys.has('incorporation') ||
    !keys.has('proof_of_business_address')
  )
    throw new MerchantFinancialContextError(
      'Upload company registration, incorporation, and business address documents before submitting.',
      409,
      'COMPANY_DOCUMENTS_INCOMPLETE'
    );
  const result = await submitNuvionOnboarding(context.companyProviderEntityId);
  const status =
    result.status === 'approved'
      ? 'approved'
      : result.status === 'failed'
        ? 'failed'
        : result.status === 'blocked'
          ? 'blocked'
          : 'pending_verification';
  await context.updateOne({ $set: { companyOnboardingStatus: status } });
  return { status, personalWalletChanged: false };
}

export async function syncCompanyEntityStatus(providerEntityId: string, providerStatus: string) {
  const context = await MerchantFinancialContext.findOne({
    provider: 'nuvion',
    environment: nuvionEnvironment(),
    companyProviderEntityId: providerEntityId,
  }).select('+companyProviderEntityId');
  if (!context) return false;
  const status =
    providerStatus === 'approved'
      ? 'approved'
      : providerStatus === 'failed'
        ? 'failed'
        : providerStatus === 'blocked'
          ? 'blocked'
          : providerStatus === 'incomplete'
            ? 'action_required'
            : 'pending_verification';
  await context.updateOne({ $set: { companyOnboardingStatus: status } });
  return true;
}

export async function syncMerchantContextForProviderEntity(providerEntityId: string) {
  const context = await MerchantFinancialContext.findOne({
    provider: 'nuvion',
    environment: nuvionEnvironment(),
    individualProviderEntityId: providerEntityId,
  }).select('+individualProviderEntityId');
  if (!context) return false;
  const provider = await getNuvionEntity(providerEntityId);
  const business = readProviderBusiness(provider);
  if (provider.entity.status !== 'approved') {
    await context.updateOne({
      $set: {
        commercialStatus: provider.entity.status === 'blocked' ? 'suspended' : 'pending_review',
      },
    });
    await Business.updateOne(
      { _id: context.businessId },
      {
        $set: {
          'checkout.nuvion.status':
            provider.entity.status === 'blocked' ? 'suspended' : 'under_review',
        },
      }
    );
  } else if (
    context.commercialStatus === 'eligible' &&
    (!business ||
      business.name !== context.tradingName ||
      business.description !== context.description ||
      business.category_code !== context.categoryCode ||
      business.website !== context.storefrontUrl ||
      (context.subcategoryCode && business.subcategory_code !== context.subcategoryCode))
  ) {
    await context.updateOne({ $set: { commercialStatus: 'action_required' } });
    await Business.updateOne(
      { _id: context.businessId },
      { $set: { 'checkout.nuvion.status': 'action_needed' } }
    );
  }
  return true;
}
