import { NuvionClient, NuvionError, type NuvionEnvironment } from '@/services/nuvion-client';
export { NuvionError } from '@/services/nuvion-client';
export type { NuvionEnvironment } from '@/services/nuvion-client';

export const toMinorUnits = (major: number): number => Math.round(Number(major || 0) * 100);
export const fromMinorUnits = (minor: number): number => Math.round(Number(minor || 0)) / 100;

const NUVION_URLS: Record<NuvionEnvironment, string> = {
  sandbox: 'https://api.nuvion.dev',
  production: 'https://api.nuvion.co',
};

export function nuvionEnvironment(): NuvionEnvironment {
  const configured = String(process.env.NUVION_ENV || process.env.NUVION_ENVIRONMENT || '')
    .trim()
    .toLowerCase();
  if (configured === 'sandbox') return 'sandbox';
  if (configured === 'live' || configured === 'production') return 'production';
  if (configured) throw new NuvionError('NUVION_ENV must be sandbox or production', 500, 'SERVER');
  const configuredBase =
    process.env.NUVION_SANDBOX_BASE_URL ||
    process.env.NUVION_LIVE_BASE_URL ||
    process.env.NUVION_BASE_URL;
  const configuredHost = configuredBase ? new URL(configuredBase).hostname : '';
  if (configuredHost === 'api.nuvion.dev') return 'sandbox';
  if (configuredHost === 'api.nuvion.co') return 'production';
  return process.env.NODE_ENV === 'production' ? 'production' : 'sandbox';
}

function baseUrl(): string {
  const environment = nuvionEnvironment();
  const configured = String(
    environment === 'sandbox'
      ? process.env.NUVION_SANDBOX_BASE_URL || process.env.NUVION_BASE_URL || ''
      : process.env.NUVION_LIVE_BASE_URL || process.env.NUVION_BASE_URL || ''
  )
    .trim()
    .replace(/\/+$/, '');
  const expected = NUVION_URLS[environment];
  if (configured && new URL(configured).hostname !== new URL(expected).hostname) {
    throw new NuvionError(
      'Nuvion base URL does not match the configured environment',
      500,
      'SERVER'
    );
  }
  return configured || expected;
}

function apiKey(): string {
  const environment = nuvionEnvironment();
  const explicitEnvironment = Boolean(
    String(process.env.NUVION_ENV || process.env.NUVION_ENVIRONMENT || '').trim()
  );
  const environmentKey =
    (environment === 'sandbox'
      ? process.env.NUVION_SANDBOX_SECRET_KEY || process.env.NUVION_SANDBOX_API_KEY
      : process.env.NUVION_LIVE_SECRET_KEY || process.env.NUVION_PRODUCTION_API_KEY || ''
    )?.trim() || '';
  const legacyKey = !explicitEnvironment ? (process.env.NUVION_API_KEY || '').trim() : '';
  const key = environmentKey || legacyKey;
  if (!key)
    throw new NuvionError(`Nuvion ${environment} credentials are not configured`, 500, 'SERVER');
  return key;
}

export function getNuvionWebhookSecret(): string {
  const environment = nuvionEnvironment();
  const environmentSecret =
    (environment === 'sandbox'
      ? process.env.NUVION_SANDBOX_WEBHOOK_SECRET
      : process.env.NUVION_LIVE_WEBHOOK_SECRET || process.env.NUVION_PRODUCTION_WEBHOOK_SECRET || ''
    )?.trim() || '';
  const hasExplicitEnvironment = Boolean(
    String(process.env.NUVION_ENV || process.env.NUVION_ENVIRONMENT || '').trim()
  );
  return (
    environmentSecret ||
    (!hasExplicitEnvironment ? (process.env.NUVION_WEBHOOK_SECRET || '').trim() : '')
  );
}

export interface NuvionRequestOpts {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  params?: Record<string, unknown>;
  data?: unknown;
  correlationId?: string;
}

const client = new NuvionClient(() => ({
  environment: nuvionEnvironment(),
  baseUrl: baseUrl(),
  apiKey: apiKey(),
  timeoutMs: Number(process.env.NUVION_TIMEOUT_MS) || 20_000,
}));

export async function nuvionRequest<T = any>(opts: NuvionRequestOpts): Promise<T> {
  return client.request<T>({
    ...opts,
    validate: value => value !== null && typeof value === 'object',
  });
}

function requireProviderRecord<T>(value: unknown, required: string[], resource: string): T {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    required.some(key => !(key in value))
  ) {
    throw new NuvionError(`Nuvion returned an invalid ${resource} response`, 502, 'SERVER');
  }
  return value as T;
}

function requireProviderArray<T>(value: unknown, resource: string): T[] {
  if (!Array.isArray(value))
    throw new NuvionError(`Nuvion returned an invalid ${resource} response`, 502, 'SERVER');
  return value as T[];
}

// ─── Types ───────────────────────────────────────────────────────────────────

export interface NuvionAccount {
  id: string;
  entity_id: string;
  type: 'checking' | 'debit' | 'operational' | 'safeguard';
  currency: string;
  display_name: string;
  nuvion_ban: string;
  balance: {
    available: number;
    current: number;
    overdraft_used?: number;
  };
  created: number;
  updated: number;
  deleted?: number;
}

export interface NuvionCounterparty {
  id: string;
  entity_id?: string;
  nickname?: string;
  profile?: Record<string, unknown>;
}

export interface NuvionPaymentDetail {
  id: string;
  entity_id?: string;
  counterparty_id: string;
  payment_method: string;
  currency: string;
  account_number?: string;
  account_holder_name?: string;
  bank_code?: string;
  bank_name?: string;
  country?: string;
  scheme?: string;
  sort_code?: string;
  iban?: string;
  routing_number?: string;
  account_type?: string;
  bank_address?: Record<string, string>;
}

export interface NuvionFXQuote {
  id: string;
  from: string;
  to: string;
  amount_from: number;
  amount_to: number;
  rate: number;
  quote: {
    status: 'active' | 'used' | 'expired';
    expires_at: number;
    valid_for: number;
    used_at: number | null;
    used_in_payment_id: string | null;
  };
}

export interface NuvionAccountDetails {
  id: string;
  entity_id: string;
  account_id: string;
  account_number?: string;
  status: 'pending' | 'active' | string;
  asset_type: 'fiat' | 'stablecoin';
  beneficiary_name?: string;
  name?: string;
  currency: string;
  issuer?: {
    code?: string;
    name?: string;
    short_name?: string;
    scheme?: string;
  };
}

export interface NuvionTransfer {
  id: string;
  amount: number;
  currency: string;
  unique_reference: string;
  counterparty_id?: string;
  payment_detail_id?: string;
  account_id: string;
  entity_id: string;
  status: 'new' | 'pending' | 'successful' | 'failed';
  status_reason?: string;
  narration?: string;
  type: 'inflow' | 'outflow';
  payment_type:
    | 'bank-transfer'
    | 'momo-transfer'
    | 'stablecoin-transfer'
    | 'book-transfer'
    | 'wallet-transfer'
    | 'funding-session';
  applicable_fee: number;
  meta?: Record<string, any>;
  created: number;
  updated: number;
}

export interface NuvionBankCode {
  bank_code?: string;
  bank_name: string;
  swift_bic: string | null;
  bank_institution_number?: string;
}

export interface NuvionIndividualProfile {
  name: string;
  person: {
    first_name: string;
    last_name: string;
    middle_name?: string;
    date_of_birth: string;
    email: string;
    nationality: string;
    gender: 'm' | 'f';
    phonenumber: string;
    bvn?: string;
    nin?: string;
  };
  address: {
    line_1: string;
    line_2?: string;
    city: string;
    state: string;
    postal_code: string;
    country_code: string;
  };
  identification: {
    document: {
      type: 'international_passport' | 'drivers_license' | 'national_id';
      number: string;
      issue_date?: string;
      expiry_date?: string;
      issuing_country: string;
      issuing_authority: string;
      type_specific?: { id_subtype: 'BVN' | 'NIN' | 'SSN' };
    };
    proof_of_address: { type: 'utility_bill' | 'bank_statement' };
  };
  /** Optional trading context belongs to the individual entity; it is not a new legal entity or account. */
  business?: NuvionIndividualBusinessContext;
}

export interface NuvionIndividualBusinessContext {
  name: string;
  description: string;
  category_code: string;
  subcategory_code?: string;
  website: string;
}

export interface NuvionBusinessCategory {
  code: string;
  name: string;
  parent_code?: string;
  [key: string]: unknown;
}

export interface NuvionEntity {
  id: string;
  type: 'individual' | 'business';
  status: 'incomplete' | 'pending' | 'approved' | 'failed' | 'blocked';
  name: string;
  person_id?: string;
}

function providerData<T>(response: any, key: string, resource: string): T {
  const value = response?.[key] ?? response;
  return requireProviderRecord<T>(value, ['id'], resource);
}

export async function createNuvionIndividualEntity(
  profile: NuvionIndividualProfile
): Promise<{ entity: NuvionEntity; person?: { id: string } }> {
  const response = await nuvionRequest<any>({
    method: 'POST',
    path: '/individual-entities',
    data: profile,
  });
  const entity = providerData<NuvionEntity>(response, 'entity', 'individual entity');
  return { entity, ...(response.person ? { person: response.person } : {}) };
}

export async function updateNuvionIndividualEntity(
  entityId: string,
  profile: Partial<NuvionIndividualProfile>
): Promise<{ entity: NuvionEntity }> {
  const response = await nuvionRequest<any>({
    method: 'PATCH',
    path: `/individual-entities/${encodeURIComponent(entityId)}`,
    data: profile,
  });
  return { entity: providerData<NuvionEntity>(response, 'entity', 'individual entity') };
}

export async function listNuvionBusinessCategories(
  parentCode?: string
): Promise<NuvionBusinessCategory[]> {
  const response = await nuvionRequest<any>({
    method: 'GET',
    path: '/business-categories',
    ...(parentCode ? { params: { parent_code: parentCode } } : {}),
  });
  // NuvionClient unwraps the provider's top-level `data` field. The current
  // /business-categories response therefore arrives here as a bare array.
  const rows = Array.isArray(response)
    ? response
    : Array.isArray(response?.categories)
    ? response.categories
    : Array.isArray(response?.data?.categories)
      ? response.data.categories
      : Array.isArray(response?.data)
        ? response.data
        : Array.isArray(response?.result)
          ? response.result
          : undefined;
  if (!rows)
    throw new NuvionError('Nuvion returned an invalid business categories response', 502, 'SERVER');
  return rows.map((row: any) => {
    const code = String(row?.code ?? row?.category_code ?? '').trim();
    const name = String(row?.name ?? row?.label ?? '').trim();
    if (!code || !name)
      throw new NuvionError('Nuvion returned an invalid business category', 502, 'SERVER');
    return { ...row, code, name } as NuvionBusinessCategory;
  });
}

export async function createNuvionBusinessEntity(
  profile: Record<string, unknown>
): Promise<{ entity: NuvionEntity }> {
  const response = await nuvionRequest<any>({
    method: 'POST',
    path: '/business-entities',
    data: profile,
  });
  return { entity: providerData<NuvionEntity>(response, 'entity', 'business entity') };
}

export async function updateNuvionBusinessEntity(
  entityId: string,
  profile: Record<string, unknown>
): Promise<{ entity: NuvionEntity }> {
  const response = await nuvionRequest<any>({
    method: 'PATCH',
    path: `/business-entities/${encodeURIComponent(entityId)}`,
    data: profile,
  });
  return { entity: providerData<NuvionEntity>(response, 'entity', 'business entity') };
}

export async function getNuvionEntity(
  entityId: string
): Promise<Record<string, any> & { entity: NuvionEntity }> {
  const response = await nuvionRequest<any>({
    method: 'GET',
    path: `/entities/${encodeURIComponent(entityId)}`,
    params: { entity_id: entityId },
  });
  return requireProviderRecord<any>(response, ['entity'], 'entity');
}

export async function listNuvionEntities(name: string, limit = 100): Promise<NuvionEntity[]> {
  const response = await nuvionRequest<any>({
    method: 'GET',
    path: '/entities',
    params: { type: 'individual', name, limit },
  });
  const rows = Array.isArray(response?.data) ? response.data : response?.data?.data;
  return requireProviderArray<NuvionEntity>(rows, 'entities');
}

export async function getNuvionOnboardingProgress(entityId: string): Promise<Record<string, any>> {
  return nuvionRequest<Record<string, any>>({
    method: 'GET',
    path: '/onboarding-progress',
    params: { entity_id: entityId },
  });
}

export async function uploadNuvionDocument(input: {
  entityId: string;
  personId?: string;
  key: string;
  description: string;
  fileBase64: string;
  fileBackBase64?: string;
  mimeType: 'application/pdf' | 'image/jpeg' | 'image/png';
}): Promise<Record<string, any>> {
  const response = await nuvionRequest<any>({
    method: 'POST',
    path: '/documents',
    data: {
      entity_id: input.entityId,
      key: input.key,
      description: input.description,
      file: input.fileBase64,
      ...(input.fileBackBase64 ? { file_back: input.fileBackBase64 } : {}),
      meta: { file_type: input.mimeType },
      ...(input.personId ? { link_to_identity: { person_id: input.personId } } : {}),
    },
  });
  return requireProviderRecord<any>(
    response.document ? response : { document: response },
    ['document'],
    'document upload'
  );
}

export async function submitNuvionOnboarding(entityId: string): Promise<NuvionEntity> {
  const response = await nuvionRequest<any>({
    method: 'POST',
    path: '/onboarding-submissions',
    data: { entity_id: entityId },
  });
  return providerData<NuvionEntity>(response, 'entity', 'onboarding submission');
}

// ─── Accounts ────────────────────────────────────────────────────────────────

export async function createNuvionAccount(opts: {
  displayName: string;
  currency?: string;
  type?: 'checking' | 'operational' | 'safeguard';
  entityId?: string;
}): Promise<NuvionAccount> {
  const res = await nuvionRequest<{ account: NuvionAccount }>({
    method: 'POST',
    path: '/accounts',
    data: {
      type: opts.type ?? 'checking',
      currency: opts.currency ?? 'NGN',
      display_name: opts.displayName.slice(0, 255),
      ...(opts.entityId ? { entity_id: opts.entityId } : {}),
    },
  });
  return requireProviderRecord<NuvionAccount>(
    res.account ?? res,
    ['id', 'entity_id', 'currency'],
    'account'
  );
}

export async function getNuvionAccount(
  accountId: string,
  entityId?: string
): Promise<NuvionAccount> {
  const res = await nuvionRequest<{ account?: NuvionAccount } | NuvionAccount>({
    method: 'GET',
    path: `/accounts/${encodeURIComponent(accountId)}`,
    ...(entityId ? { params: { entity_id: entityId } } : {}),
  });
  return requireProviderRecord<NuvionAccount>(
    (res as any).account ?? res,
    ['id', 'entity_id', 'currency'],
    'account'
  );
}

export async function listNuvionCounterparties(entityId: string): Promise<NuvionCounterparty[]> {
  const res = await nuvionRequest<any>({
    method: 'GET',
    path: '/counterparties',
    params: { entity_id: entityId, limit: 100 },
  });
  const rows = Array.isArray(res)
    ? res
    : Array.isArray(res?.counterparties)
      ? res.counterparties
      : Array.isArray(res?.data)
        ? res.data
        : [];
  return requireProviderArray<NuvionCounterparty>(rows, 'counterparties');
}

export async function createMerchantTreasuryCounterparty(input: {
  entityId: string;
  legalName: string;
  address: { line1: string; city: string; state: string; postalCode: string; country: string };
}): Promise<NuvionCounterparty> {
  const result = await nuvionRequest<any>({
    method: 'POST',
    path: '/counterparties',
    data: {
      entity_id: input.entityId,
      type: 'business',
      nickname: 'URA Treasury Commission',
      profile: {
        legal_name: input.legalName,
        relationship: 'supplier',
        registered_address: {
          line1: input.address.line1,
          city: input.address.city,
          state: input.address.state,
          postal_code: input.address.postalCode,
          country: input.address.country,
        },
      },
    },
  });
  return requireProviderRecord<NuvionCounterparty>(
    (result as any).counterparty ?? result,
    ['id'],
    'counterparty'
  );
}

export async function listNuvionPaymentDetails(
  entityId: string,
  counterpartyId: string
): Promise<NuvionPaymentDetail[]> {
  const res = await nuvionRequest<any>({
    method: 'GET',
    path: '/payment-details',
    params: { entity_id: entityId, counterparty_id: counterpartyId, limit: 100 },
  });
  const rows = Array.isArray(res)
    ? res
    : Array.isArray(res?.payment_details)
      ? res.payment_details
      : Array.isArray(res?.data)
        ? res.data
        : [];
  return requireProviderArray<NuvionPaymentDetail>(rows, 'payment details');
}

export async function getNuvionPaymentDetail(
  id: string,
  entityId: string
): Promise<NuvionPaymentDetail> {
  const res = await nuvionRequest<any>({
    method: 'GET',
    path: `/payment-details/${encodeURIComponent(id)}`,
    params: { entity_id: entityId },
  });
  return requireProviderRecord<NuvionPaymentDetail>(
    (res as any).payment_detail ?? res,
    ['id', 'counterparty_id', 'payment_method', 'currency'],
    'payment detail'
  );
}

export async function createNuvionFXQuote(input: {
  entityId: string;
  accountId: string;
  fromCurrency: string;
  toCurrency: string;
  amountFrom: number;
}): Promise<NuvionFXQuote> {
  const res = await nuvionRequest<any>({
    method: 'POST',
    path: '/fx-quotes',
    data: {
      entity_id: input.entityId,
      account_id: input.accountId,
      from_currency: input.fromCurrency,
      to_currency: input.toCurrency,
      amount_from: input.amountFrom,
    },
  });
  const quote = requireProviderRecord<NuvionFXQuote>(
    (res as any).fx_quote ?? res,
    ['id', 'from', 'to', 'amount_from', 'amount_to', 'rate', 'quote'],
    'FX quote'
  );
  if (
    !quote.quote ||
    !['active', 'used', 'expired'].includes(quote.quote.status) ||
    !Number.isSafeInteger(quote.amount_from) ||
    !Number.isSafeInteger(quote.amount_to) ||
    !Number.isFinite(quote.rate) ||
    !Number.isSafeInteger(quote.quote.expires_at)
  )
    throw new NuvionError('Nuvion returned an invalid FX quote', 502, 'SERVER');
  return quote;
}

export async function getNuvionFXQuote(id: string, entityId: string): Promise<NuvionFXQuote> {
  const res = await nuvionRequest<any>({
    method: 'GET',
    path: `/fx-quotes/${encodeURIComponent(id)}`,
    params: { entity_id: entityId },
  });
  const quote = requireProviderRecord<NuvionFXQuote>(
    (res as any).fx_quote ?? res,
    ['id', 'from', 'to', 'amount_from', 'amount_to', 'rate', 'quote'],
    'FX quote'
  );
  if (
    !quote.quote ||
    !['active', 'used', 'expired'].includes(quote.quote.status) ||
    !Number.isSafeInteger(quote.amount_from) ||
    !Number.isSafeInteger(quote.amount_to) ||
    !Number.isFinite(quote.rate) ||
    !Number.isSafeInteger(quote.quote.expires_at)
  )
    throw new NuvionError('Nuvion returned an invalid FX quote', 502, 'SERVER');
  return quote;
}

export async function createNuvionBookPaymentDetail(input: {
  entityId: string;
  counterpartyId: string;
  treasuryBan: string;
  treasuryName: string;
}): Promise<NuvionPaymentDetail> {
  const res = await nuvionRequest<any>({
    method: 'POST',
    path: '/payment-details',
    data: {
      entity_id: input.entityId,
      payment_method: 'book-transfer',
      currency: 'NGN',
      account_holder_name: input.treasuryName,
      counterparty_id: input.counterpartyId,
      account_number: input.treasuryBan,
    },
  });
  return requireProviderRecord<NuvionPaymentDetail>(
    (res as any).payment_detail ?? res,
    ['id', 'counterparty_id', 'payment_method', 'currency'],
    'payment detail'
  );
}

export async function createMerchantCommissionTransfer(input: {
  entityId: string;
  accountId: string;
  counterpartyId: string;
  paymentDetailId: string;
  amountKobo: number;
  reference: string;
}): Promise<NuvionTransfer> {
  if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0)
    throw new Error('Commission amount must be a safe positive integer in kobo.');
  const res = await nuvionRequest<NuvionTransfer>({
    method: 'POST',
    path: '/transfers',
    data: {
      entity_id: input.entityId,
      account_id: input.accountId,
      counterparty_id: input.counterpartyId,
      payment_detail_id: input.paymentDetailId,
      payment_type: 'book-transfer',
      currency: 'NGN',
      amount: input.amountKobo,
      unique_reference: input.reference,
      narration: 'URA sales commission',
    },
  });
  return requireProviderRecord<NuvionTransfer>(
    res,
    ['id', 'account_id', 'entity_id', 'amount', 'currency', 'status', 'type', 'unique_reference'],
    'transfer'
  );
}

export async function listNuvionAccounts(opts?: {
  displayName?: string;
  currency?: string;
  entityId?: string;
  limit?: number;
}): Promise<NuvionAccount[]> {
  const res = await nuvionRequest<{ accounts?: NuvionAccount[]; data?: NuvionAccount[] }>({
    method: 'GET',
    path: '/accounts',
    params: {
      limit: opts?.limit ?? 20,
      ...(opts?.displayName ? { display_name: opts.displayName } : {}),
      ...(opts?.currency ? { currency: opts.currency } : {}),
      ...(opts?.entityId ? { entity_id: opts.entityId } : {}),
    },
  });
  const rows = Array.isArray((res as any).accounts)
    ? (res as any).accounts
    : Array.isArray(res)
      ? res
      : (res as any).data;
  return requireProviderArray<NuvionAccount>(rows, 'accounts').map(row =>
    requireProviderRecord<NuvionAccount>(row, ['id', 'currency'], 'account')
  );
}

let cachedEscrowAccount: { id: string; nuvionBan: string } | null = null;

/** Return only the pre-provisioned URA escrow account; never create it from checkout. */
export async function getPlatformEscrowAccount(): Promise<{ id: string; nuvionBan: string }> {
  if (cachedEscrowAccount) return cachedEscrowAccount;
  const envId = (
    process.env.URA_TREASURY_ACCOUNT_ID ||
    process.env.NUVION_ESCROW_ACCOUNT_ID ||
    ''
  ).trim();
  if (!envId) {
    throw new NuvionError('URA Nuvion escrow account is not configured', 503, 'SERVER');
  }
  const acc = await getNuvionAccount(envId);
  cachedEscrowAccount = { id: acc.id, nuvionBan: acc.nuvion_ban };
  return cachedEscrowAccount;
}

// ─── Account Details (Virtual Bank Accounts) ─────────────────────────────────

export async function createAccountDetails(opts: {
  accountId: string;
  entityId?: string;
  chain?: string;
}): Promise<NuvionAccountDetails> {
  const res = await nuvionRequest<{ account_details: NuvionAccountDetails }>({
    method: 'POST',
    path: '/account-details',
    data: {
      account_id: opts.accountId,
      ...(opts.entityId ? { entity_id: opts.entityId } : {}),
      ...(opts.chain ? { chain: opts.chain } : {}),
    },
  });
  return requireProviderRecord<NuvionAccountDetails>(
    res.account_details ?? res,
    ['id', 'account_id', 'status', 'currency'],
    'account details'
  );
}

export async function listAccountDetails(opts: {
  accountId: string;
  status?: string;
  entityId?: string;
}): Promise<NuvionAccountDetails[]> {
  const res = await nuvionRequest<{ account_details?: NuvionAccountDetails[] }>({
    method: 'GET',
    path: '/account-details',
    params: {
      account_id: opts.accountId,
      limit: 100,
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.entityId ? { entity_id: opts.entityId } : {}),
    },
  });
  const rows = Array.isArray((res as any).account_details)
    ? (res as any).account_details
    : Array.isArray((res as any).data)
      ? (res as any).data
      : res;
  return requireProviderArray<NuvionAccountDetails>(rows, 'account details').map(row =>
    requireProviderRecord<NuvionAccountDetails>(
      row,
      ['id', 'account_id', 'status', 'currency'],
      'account details'
    )
  );
}

/** Retrieve account-detail state after an account_details.updated notification. */
export async function getAccountDetails(
  accountDetailId: string,
  entityId?: string
): Promise<NuvionAccountDetails> {
  const res = await nuvionRequest<{ account_detail?: NuvionAccountDetails } | NuvionAccountDetails>(
    {
      method: 'GET',
      path: `/account-details/${encodeURIComponent(accountDetailId)}`,
      ...(entityId ? { params: { entity_id: entityId } } : {}),
    }
  );
  return requireProviderRecord<NuvionAccountDetails>(
    (res as any).account_detail ?? res,
    ['id', 'account_id', 'status', 'currency'],
    'account details'
  );
}

/**
 * Provision (or reuse) an NGN virtual bank account for a Nuvion account.
 */
export async function getOrCreateAccountDetails(accountId: string): Promise<NuvionAccountDetails> {
  const existing = await listAccountDetails({ accountId });
  const activeOrPending = existing.find(d => d.status === 'active') ?? existing[0];
  if (activeOrPending) return activeOrPending;
  return createAccountDetails({ accountId });
}

// ─── Counterparties & Payment Details ────────────────────────────────────────

export async function createCounterparty(opts: {
  type: 'individual' | 'business';
  nickname: string;
  legalName: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  country?: string;
  relationship?: string;
  entityId?: string;
}): Promise<{ id: string }> {
  const country = opts.country ?? 'NG';
  const profile =
    opts.type === 'business'
      ? {
          legal_name: opts.legalName,
          relationship: opts.relationship ?? 'supplier',
          ...(opts.email ? { email: opts.email } : {}),
          registered_address: {
            line1: '1 URA Marketplace Way',
            city: 'Lagos',
            postal_code: '100001',
            country,
          },
        }
      : {
          ...(opts.firstName && opts.lastName
            ? { first_name: opts.firstName, last_name: opts.lastName }
            : { full_name: opts.legalName }),
          relationship: opts.relationship ?? 'customer',
          ...(opts.email ? { email: opts.email } : {}),
        };

  const result = await nuvionRequest<{ id: string }>({
    method: 'POST',
    path: '/counterparties',
    data: {
      type: opts.type,
      nickname: opts.nickname.slice(0, 100),
      profile,
      ...(opts.entityId ? { entity_id: opts.entityId } : {}),
    },
  });
  return requireProviderRecord<{ id: string }>(result, ['id'], 'counterparty');
}

export async function createBookTransferPaymentDetail(opts: {
  counterpartyId: string;
  currency?: string;
  accountHolderName: string;
  accountNumber: string; // recipient's nuvion_ban
  entityId?: string;
}): Promise<{ id: string }> {
  const result = await nuvionRequest<{ id: string }>({
    method: 'POST',
    path: '/payment-details',
    data: {
      payment_method: 'book-transfer',
      currency: opts.currency ?? 'NGN',
      account_holder_name: opts.accountHolderName,
      counterparty_id: opts.counterpartyId,
      account_number: opts.accountNumber,
      ...(opts.entityId ? { entity_id: opts.entityId } : {}),
    },
  });
  return requireProviderRecord<{ id: string }>(result, ['id'], 'payment detail');
}

export async function createBankTransferPaymentDetail(opts: {
  counterpartyId: string;
  currency?: string;
  country?: string;
  scheme?: string;
  accountHolderName: string;
  accountNumber: string;
  bankCode: string;
  entityId?: string;
}): Promise<{ id: string }> {
  const result = await nuvionRequest<{ id: string }>({
    method: 'POST',
    path: '/payment-details',
    data: {
      payment_method: 'bank-transfer',
      currency: opts.currency ?? 'NGN',
      country: opts.country ?? 'NG',
      scheme: opts.scheme ?? 'nip',
      account_holder_name: opts.accountHolderName,
      counterparty_id: opts.counterpartyId,
      account_number: opts.accountNumber,
      bank_code: opts.bankCode,
      ...(opts.entityId ? { entity_id: opts.entityId } : {}),
    },
  });
  return requireProviderRecord<{ id: string }>(result, ['id'], 'payment detail');
}

export async function createInternationalBankPaymentDetail(opts: {
  entityId: string;
  counterpartyId: string;
  country: string;
  currency: string;
  scheme: string;
  accountHolderName: string;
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
    postal_code?: string;
  };
}): Promise<{ id: string }> {
  const result = await nuvionRequest<any>({
    method: 'POST',
    path: '/payment-details',
    data: {
      entity_id: opts.entityId,
      counterparty_id: opts.counterpartyId,
      payment_method: 'bank-transfer',
      country: opts.country.toUpperCase(),
      currency: opts.currency.toUpperCase(),
      scheme: opts.scheme,
      account_holder_name: opts.accountHolderName.trim(),
      ...(opts.accountNumber ? { account_number: opts.accountNumber.trim() } : {}),
      ...(opts.bankName ? { bank_name: opts.bankName.trim() } : {}),
      ...(opts.sortCode ? { sort_code: opts.sortCode.trim() } : {}),
      ...(opts.iban ? { iban: opts.iban.trim().toUpperCase() } : {}),
      ...(opts.routingNumber ? { routing_number: opts.routingNumber.trim() } : {}),
      ...(opts.accountType ? { account_type: opts.accountType } : {}),
      ...(opts.bankAddress ? { bank_address: opts.bankAddress } : {}),
    },
  });
  return requireProviderRecord<{ id: string }>(
    (result as any).payment_detail ?? result,
    ['id'],
    'payment detail'
  );
}

// ─── Transfers ───────────────────────────────────────────────────────────────

const bookDetailCache = new Map<string, { counterpartyId: string; paymentDetailId: string }>();

async function resolveBookRecipient(
  nuvionBan: string,
  recipientName: string,
  currency = 'NGN'
): Promise<{ counterpartyId: string; paymentDetailId: string }> {
  const key = `${currency}:${nuvionBan}`;
  const cached = bookDetailCache.get(key);
  if (cached) return cached;

  const cp = await createCounterparty({
    type: 'individual',
    nickname: `nuvion-${nuvionBan}`,
    legalName: recipientName || `URA Account ${nuvionBan}`,
  });

  try {
    const pd = await createBookTransferPaymentDetail({
      counterpartyId: cp.id,
      currency,
      accountHolderName: recipientName || `URA Account ${nuvionBan}`,
      accountNumber: nuvionBan,
    });
    const entry = { counterpartyId: cp.id, paymentDetailId: pd.id };
    bookDetailCache.set(key, entry);
    return entry;
  } catch (e) {
    // If duplicate payment detail already exists on Nuvion, look it up.
    if (e instanceof NuvionError && e.code === 'CONFLICT') {
      const list = await nuvionRequest<{ payment_details?: any[] }>({
        method: 'GET',
        path: '/payment-details',
        params: { limit: 100 },
      });
      const items = Array.isArray((list as any).payment_details)
        ? (list as any).payment_details
        : Array.isArray(list)
          ? list
          : [];
      const found = items.find(
        (p: any) =>
          p.payment_method === 'book-transfer' &&
          p.account_number === nuvionBan &&
          p.currency === currency
      );
      if (found) {
        const entry = { counterpartyId: found.counterparty_id, paymentDetailId: found.id };
        bookDetailCache.set(key, entry);
        return entry;
      }
    }
    throw e;
  }
}

/**
 * Instant, free book transfer between two Nuvion accounts.
 */
export async function createBookTransfer(opts: {
  sourceAccountId: string;
  recipientNuvionBan: string;
  recipientName: string;
  amountMinor: number;
  currency?: string;
  narration: string;
  uniqueReference: string;
  meta?: Record<string, unknown>;
}): Promise<NuvionTransfer> {
  const currency = opts.currency ?? 'NGN';
  const { counterpartyId, paymentDetailId } = await resolveBookRecipient(
    opts.recipientNuvionBan,
    opts.recipientName,
    currency
  );

  const result = await nuvionRequest<NuvionTransfer>({
    method: 'POST',
    path: '/transfers',
    data: {
      account_id: opts.sourceAccountId,
      counterparty_id: counterpartyId,
      payment_detail_id: paymentDetailId,
      amount: opts.amountMinor,
      currency,
      narration: opts.narration.slice(0, 255),
      payment_type: 'book-transfer',
      unique_reference: opts.uniqueReference.slice(0, 100),
      ...(opts.meta ? { meta: opts.meta } : {}),
    },
  });
  return requireProviderRecord<NuvionTransfer>(
    result,
    ['id', 'account_id', 'entity_id', 'amount', 'currency', 'status', 'type', 'unique_reference'],
    'transfer'
  );
}

export async function createBankTransfer(opts: {
  sourceAccountId: string;
  entityId?: string;
  counterpartyId: string;
  paymentDetailId: string;
  amountMinor: number;
  currency?: string;
  narration: string;
  uniqueReference: string;
  fxQuoteId?: string;
  meta?: Record<string, unknown>;
}): Promise<NuvionTransfer> {
  const result = await nuvionRequest<NuvionTransfer>({
    method: 'POST',
    path: '/transfers',
    data: {
      account_id: opts.sourceAccountId,
      ...(opts.entityId ? { entity_id: opts.entityId } : {}),
      counterparty_id: opts.counterpartyId,
      payment_detail_id: opts.paymentDetailId,
      amount: opts.amountMinor,
      currency: opts.currency ?? 'NGN',
      narration: opts.narration.slice(0, 255),
      payment_type: 'bank-transfer',
      unique_reference: opts.uniqueReference.slice(0, 100),
      ...(opts.fxQuoteId ? { fx_quote_id: opts.fxQuoteId } : {}),
      ...(opts.meta ? { meta: opts.meta } : {}),
    },
  });
  return requireProviderRecord<NuvionTransfer>(
    result,
    ['id', 'account_id', 'entity_id', 'amount', 'currency', 'status', 'type', 'unique_reference'],
    'transfer'
  );
}

export async function getTransfer(transferId: string, entityId?: string): Promise<NuvionTransfer> {
  const result = await nuvionRequest<NuvionTransfer>({
    method: 'GET',
    path: `/transfers/${encodeURIComponent(transferId)}`,
    ...(entityId ? { params: { entity_id: entityId } } : {}),
  });
  return requireProviderRecord<NuvionTransfer>(
    result,
    ['id', 'account_id', 'entity_id', 'amount', 'currency', 'status', 'type', 'unique_reference'],
    'transfer'
  );
}

export async function listTransfers(opts?: {
  accountId?: string;
  type?: 'inflow' | 'outflow';
  paymentType?: string;
  uniqueReference?: string;
  limit?: number;
  cursor?: string;
  entityId?: string;
}): Promise<{ transfers: NuvionTransfer[]; nextCursor?: string | null }> {
  const res = await nuvionRequest<any>({
    method: 'GET',
    path: '/transfers',
    params: {
      limit: opts?.limit ?? 20,
      ...(opts?.accountId ? { account_id: opts.accountId } : {}),
      ...(opts?.type ? { type: opts.type } : {}),
      ...(opts?.paymentType ? { payment_type: opts.paymentType } : {}),
      ...(opts?.uniqueReference ? { unique_reference: opts.uniqueReference } : {}),
      ...(opts?.cursor ? { cursor: opts.cursor } : {}),
      ...(opts?.entityId ? { entity_id: opts.entityId } : {}),
    },
  });
  const transfers: NuvionTransfer[] = Array.isArray(res?.transfers)
    ? res.transfers
    : Array.isArray(res?.data)
      ? res.data
      : Array.isArray(res)
        ? res
        : [];
  return {
    transfers: requireProviderArray<NuvionTransfer>(transfers, 'transfers').map(row =>
      requireProviderRecord<NuvionTransfer>(
        row,
        ['id', 'amount', 'currency', 'status', 'type'],
        'transfer'
      )
    ),
    nextCursor:
      res?.pagination?.next_cursor ??
      res?.meta?.pagination?.next_cursor ??
      res?.next_cursor ??
      null,
  };
}

export async function getNuvionAccountStatement(opts: {
  accountId: string;
  entityId?: string;
  year?: number;
  month?: number;
  startDate?: string;
  endDate?: string;
  limit?: number;
  cursor?: string;
  includePending?: boolean;
}): Promise<Record<string, any>> {
  const customRange = Boolean(opts.startDate || opts.endDate);
  if (customRange && (!opts.startDate || !opts.endDate))
    throw new Error('Both statement dates are required.');
  if (customRange && (opts.year !== undefined || opts.month !== undefined))
    throw new Error('Use a month or a custom date range, not both.');
  if (
    !customRange &&
    ((opts.year !== undefined && !Number.isInteger(opts.year)) ||
      (opts.month !== undefined &&
        (!Number.isInteger(opts.month) || opts.month < 1 || opts.month > 12)))
  )
    throw new Error('Statement month or year is invalid.');
  const result = await nuvionRequest<Record<string, any>>({
    method: 'GET',
    path: `/accounts/${encodeURIComponent(opts.accountId)}/statements`,
    params: {
      ...(opts.year !== undefined ? { year: opts.year } : {}),
      ...(opts.month !== undefined ? { month: opts.month } : {}),
      ...(opts.startDate ? { start_date: opts.startDate } : {}),
      ...(opts.endDate ? { end_date: opts.endDate } : {}),
      limit: opts.limit ?? 100,
      ...(opts.cursor ? { cursor: opts.cursor } : {}),
      ...(opts.includePending !== undefined ? { include_pending: opts.includePending } : {}),
      ...(opts.entityId ? { entity_id: opts.entityId } : {}),
    },
  });
  if (
    String(result.account_id || '') !== opts.accountId ||
    !Array.isArray(result.transactions) ||
    !result.balances
  ) {
    throw new NuvionError('Nuvion returned an invalid account statement', 502, 'SERVER');
  }
  return result;
}

// ─── Bank Codes ──────────────────────────────────────────────────────────────

export async function getBankCodes(country = 'NG'): Promise<NuvionBankCode[]> {
  const res = await nuvionRequest<NuvionBankCode[]>({
    method: 'GET',
    path: `/bank-codes/${encodeURIComponent(country.toUpperCase())}`,
  });
  return requireProviderArray<NuvionBankCode>(res, 'bank codes');
}
