import { randomUUID } from 'crypto';

export type NuvionEnvironment = 'sandbox' | 'production';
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
    public readonly correlationId?: string
  ) {
    super(message);
    this.name = 'NuvionError';
  }
}

export interface NuvionClientConfig {
  environment: NuvionEnvironment;
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}

export interface NuvionClientRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  params?: Record<string, unknown>;
  data?: unknown;
  correlationId?: string;
  validate?: (value: unknown) => boolean;
}

type FetchLike = typeof fetch;
type SafeLogger = (message: string) => void;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const statusCode = (status: number): NuvionErrorCode => {
  if (status === 400 || status === 422) return 'BAD_REQUEST';
  if (status === 401 || status === 403) return 'UNAUTHORIZED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 500) return 'SERVER';
  return 'SERVER';
};

const safePath = (path: string): string =>
  path
    .split('?')[0]
    .split('/')
    .map(part => (/^[A-Za-z0-9_-]{20,}$/.test(part) ? '[id]' : part))
    .join('/');

/** Thin Nuvion transport. Only read-only GET requests may be retried. */
export class NuvionClient {
  constructor(
    private readonly resolveConfig: () => NuvionClientConfig,
    private readonly fetcher: FetchLike = fetch,
    private readonly logger: SafeLogger = message => console.warn(message)
  ) {}

  async request<T = unknown>(request: NuvionClientRequest): Promise<T> {
    const config = this.resolveConfig();
    if (!config.apiKey)
      throw new NuvionError('Nuvion credentials are not configured', 500, 'SERVER');
    const base = new URL(config.baseUrl);
    if (
      base.protocol !== 'https:' ||
      !['api.nuvion.dev', 'api.nuvion.co'].includes(base.hostname)
    ) {
      throw new NuvionError(
        'Nuvion base URL is invalid for the selected environment',
        500,
        'SERVER'
      );
    }
    const expectedHost = config.environment === 'sandbox' ? 'api.nuvion.dev' : 'api.nuvion.co';
    if (base.hostname !== expectedHost) {
      throw new NuvionError(
        'Nuvion base URL does not match the selected environment',
        500,
        'SERVER'
      );
    }

    const correlationId = request.correlationId || randomUUID();
    const url = new URL(request.path.startsWith('/') ? request.path : `/${request.path}`, base);
    for (const [key, value] of Object.entries(request.params || {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }

    const maxAttempts = request.method === 'GET' ? 2 : 1;
    let lastError: NuvionError | undefined;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), config.timeoutMs ?? 20_000);
      try {
        const response = await this.fetcher(url, {
          method: request.method,
          // Do not forward the server-side Bearer key across provider redirects.
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'x-correlation-id': correlationId,
          },
          ...(request.data === undefined ? {} : { body: JSON.stringify(request.data) }),
          signal: controller.signal,
        });
        const raw: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const code = statusCode(response.status);
          lastError = new NuvionError(
            `Nuvion request failed (${response.status})`,
            response.status,
            code,
            correlationId
          );
          if (attempt + 1 < maxAttempts && (response.status === 429 || response.status >= 500)) {
            await new Promise(resolve => setTimeout(resolve, Math.min(750, 150 * (attempt + 1))));
            continue;
          }
          throw lastError;
        }
        if (!isRecord(raw)) {
          throw new NuvionError(
            'Nuvion returned an invalid response',
            502,
            'SERVER',
            correlationId
          );
        }
        const envelopeStatus = raw.status;
        if (typeof envelopeStatus === 'string' && envelopeStatus.toLowerCase() !== 'success') {
          throw new NuvionError('Nuvion rejected the request', 502, 'SERVER', correlationId);
        }
        const value = raw.data !== undefined ? raw.data : raw;
        if (
          (!isRecord(value) && !Array.isArray(value)) ||
          (request.validate && !request.validate(value))
        ) {
          throw new NuvionError(
            'Nuvion returned a response with an unexpected shape',
            502,
            'SERVER',
            correlationId
          );
        }
        return value as T;
      } catch (error) {
        if (error instanceof NuvionError) {
          lastError = error;
          if (attempt + 1 < maxAttempts && (error.status === 429 || error.status >= 500)) continue;
          this.logger(
            `[nuvion] ${request.method} ${safePath(request.path)} failed code=${error.code} correlation_id=${correlationId}`
          );
          throw error;
        }
        const timedOut = controller.signal.aborted;
        lastError = new NuvionError(
          timedOut ? 'Nuvion request timed out' : 'Could not reach Nuvion',
          timedOut ? 504 : 502,
          'NETWORK',
          correlationId
        );
        if (attempt + 1 < maxAttempts) continue;
        this.logger(
          `[nuvion] ${request.method} ${safePath(request.path)} failed code=NETWORK correlation_id=${correlationId}`
        );
        throw lastError;
      } finally {
        clearTimeout(timeout);
      }
    }

    throw lastError || new NuvionError('Nuvion request failed', 502, 'NETWORK', correlationId);
  }
}
