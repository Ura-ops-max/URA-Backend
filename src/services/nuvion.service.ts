import axios, { AxiosError, AxiosInstance } from 'axios';

export type NuvionErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'BUSY'
  | 'SERVER'
  | 'NETWORK';

export class NuvionError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: NuvionErrorCode,
    public readonly body?: unknown
  ) {
    super(message);
    this.name = 'NuvionError';
  }
}

export const toMinorUnits = (major: number): number => Math.round(Number(major || 0) * 100);
export const fromMinorUnits = (minor: number): number => Math.round(Number(minor || 0)) / 100;

export type NuvionEnvironment = 'sandbox' | 'production';

const NUVION_URLS: Record<NuvionEnvironment, string> = {
  sandbox: 'https://api.nuvion.dev',
  production: 'https://api.nuvion.co',
};

export function nuvionEnvironment(): NuvionEnvironment {
  const configured = String(process.env.NUVION_ENVIRONMENT || '').trim().toLowerCase();
  if (configured === 'sandbox' || configured === 'production') return configured;
  if (configured) throw new NuvionError('NUVION_ENVIRONMENT must be sandbox or production', 500, 'SERVER');
  const configuredHost = process.env.NUVION_BASE_URL ? new URL(process.env.NUVION_BASE_URL).hostname : '';
  if (configuredHost === 'api.nuvion.dev') return 'sandbox';
  if (configuredHost === 'api.nuvion.co') return 'production';
  return process.env.NODE_ENV === 'production' ? 'production' : 'sandbox';
}

function baseUrl(): string {
  const environment = nuvionEnvironment();
  const configured = String(process.env.NUVION_BASE_URL || '').trim().replace(/\/+$/, '');
  const expected = NUVION_URLS[environment];
  if (configured && new URL(configured).hostname !== new URL(expected).hostname) {
    throw new NuvionError('NUVION_BASE_URL does not match NUVION_ENVIRONMENT', 500, 'SERVER');
  }
  return configured || expected;
}

function apiKey(): string {
  const environment = nuvionEnvironment();
  const environmentKey = (process.env[`NUVION_${environment.toUpperCase()}_API_KEY`] || '').trim();
  const hasExplicitEnvironment = Boolean(String(process.env.NUVION_ENVIRONMENT || '').trim());
  const legacyKey = !hasExplicitEnvironment ? (process.env.NUVION_API_KEY || '').trim() : '';
  const key = environmentKey || legacyKey;
  if (!key) throw new NuvionError(`NUVION_${environment.toUpperCase()}_API_KEY is not configured`, 500, 'SERVER');
  return key;
}

export function getNuvionWebhookSecret(): string {
  const environment = nuvionEnvironment();
  const environmentSecret = (process.env[`NUVION_${environment.toUpperCase()}_WEBHOOK_SECRET`] || '').trim();
  const hasExplicitEnvironment = Boolean(String(process.env.NUVION_ENVIRONMENT || '').trim());
  return environmentSecret || (!hasExplicitEnvironment ? (process.env.NUVION_WEBHOOK_SECRET || '').trim() : '');
}

const client: AxiosInstance = axios.create({
  timeout: 20_000,
  headers: { 'Content-Type': 'application/json' },
});

function codeForStatus(status: number): NuvionErrorCode {
  if (status === 401 || status === 403) return 'UNAUTHORIZED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 400 || status === 422) return 'BAD_REQUEST';
  if (status >= 500) return 'SERVER';
  return 'SERVER';
}

export interface NuvionRequestOpts {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  params?: Record<string, unknown>;
  data?: unknown;
}

export async function nuvionRequest<T = any>(opts: NuvionRequestOpts): Promise<T> {
  const started = Date.now();
  const key = apiKey();
  const url = `${baseUrl()}${opts.path.startsWith('/') ? opts.path : `/${opts.path}`}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await client.request({
        method: opts.method,
        url,
        params: opts.params,
        data: opts.data,
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
        },
      });
      return (res.data?.data ?? res.data) as T;
    } catch (e) {
      if (e instanceof NuvionError) throw e;
      const err = e as AxiosError<any>;
      const status = err.response?.status ?? 0;
      const body = err.response?.data;
      const message =
        body?.message ||
        (status
          ? `Nuvion returned ${status}`
          : `Could not reach Nuvion (${err.code ?? 'network'})`);
      const code: NuvionErrorCode = status ? codeForStatus(status) : 'NETWORK';

      const transient = status === 429 || status >= 500 || !status;
      if (transient && attempt === 0 && opts.method === 'GET') {
        await new Promise(r => setTimeout(r, 400));
        continue;
      }

      console.warn(
        `[nuvion] ${opts.method} ${opts.path} ${status || err.code} ${Date.now() - started}ms: ${String(message).slice(0, 160)}`
      );
      throw new NuvionError(String(message), status || 502, code, body);
    }
  }
  throw new NuvionError('Nuvion request failed', 502, 'SERVER');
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
  return res.account ?? (res as unknown as NuvionAccount);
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
  return (res as any).account ?? (res as NuvionAccount);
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
  if (Array.isArray((res as any).accounts)) return (res as any).accounts;
  if (Array.isArray(res)) return res;
  if (Array.isArray((res as any).data)) return (res as any).data;
  return [];
}


let cachedEscrowAccount: { id: string; nuvionBan: string } | null = null;

/** Return only the pre-provisioned URA escrow account; never create it from checkout. */
export async function getPlatformEscrowAccount(): Promise<{ id: string; nuvionBan: string }> {
  if (cachedEscrowAccount) return cachedEscrowAccount;
  const envId = (process.env.NUVION_ESCROW_ACCOUNT_ID || '').trim();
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
  return res.account_details ?? (res as unknown as NuvionAccountDetails);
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
  if (Array.isArray((res as any).account_details)) return (res as any).account_details;
  if (Array.isArray(res)) return res;
  return [];
}

/** Retrieve account-detail state after an account_details.updated notification. */
export async function getAccountDetails(
  accountDetailId: string,
  entityId?: string
): Promise<NuvionAccountDetails> {
  const res = await nuvionRequest<{ account_detail?: NuvionAccountDetails } | NuvionAccountDetails>({
    method: 'GET',
    path: `/account-details/${encodeURIComponent(accountDetailId)}`,
    ...(entityId ? { params: { entity_id: entityId } } : {}),
  });
  return (res as any).account_detail ?? (res as NuvionAccountDetails);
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
          full_name: opts.legalName,
          relationship: opts.relationship ?? 'customer',
          ...(opts.email ? { email: opts.email } : {}),
        };

  return nuvionRequest<{ id: string }>({
    method: 'POST',
    path: '/counterparties',
    data: {
      type: opts.type,
      nickname: opts.nickname.slice(0, 100),
      profile,
      ...(opts.entityId ? { entity_id: opts.entityId } : {}),
    },
  });
}

export async function createBookTransferPaymentDetail(opts: {
  counterpartyId: string;
  currency?: string;
  accountHolderName: string;
  accountNumber: string; // recipient's nuvion_ban
  entityId?: string;
}): Promise<{ id: string }> {
  return nuvionRequest<{ id: string }>({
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
  return nuvionRequest<{ id: string }>({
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

  return nuvionRequest<NuvionTransfer>({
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
}

export async function createBankTransfer(opts: {
  sourceAccountId: string;
  counterpartyId: string;
  paymentDetailId: string;
  amountMinor: number;
  currency?: string;
  narration: string;
  uniqueReference: string;
  meta?: Record<string, unknown>;
}): Promise<NuvionTransfer> {
  return nuvionRequest<NuvionTransfer>({
    method: 'POST',
    path: '/transfers',
    data: {
      account_id: opts.sourceAccountId,
      counterparty_id: opts.counterpartyId,
      payment_detail_id: opts.paymentDetailId,
      amount: opts.amountMinor,
      currency: opts.currency ?? 'NGN',
      narration: opts.narration.slice(0, 255),
      payment_type: 'bank-transfer',
      unique_reference: opts.uniqueReference.slice(0, 100),
      ...(opts.meta ? { meta: opts.meta } : {}),
    },
  });
}

export async function getTransfer(transferId: string, entityId?: string): Promise<NuvionTransfer> {
  return nuvionRequest<NuvionTransfer>({
    method: 'GET',
    path: `/transfers/${encodeURIComponent(transferId)}`,
    ...(entityId ? { params: { entity_id: entityId } } : {}),
  });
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
  return { transfers, nextCursor: res?.next_cursor ?? null };
}

// ─── Bank Codes ──────────────────────────────────────────────────────────────

export async function getBankCodes(country = 'NG'): Promise<NuvionBankCode[]> {
  const res = await nuvionRequest<NuvionBankCode[]>({
    method: 'GET',
    path: `/bank-codes/${encodeURIComponent(country.toUpperCase())}`,
  });
  return Array.isArray(res) ? res : [];
}
