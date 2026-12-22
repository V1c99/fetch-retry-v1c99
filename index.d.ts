export type JitterMode = 'full' | 'equal' | 'none' | boolean;

export interface RetryContext {
  /** 0-based index of the failed attempt (0 = initial request). */
  attempt: number;
  /** Maximum configured retry count. */
  retries: number;
  /** Response returned by fetch, or null on network/timeout error. */
  response: Response | null;
  /** Error thrown by fetch, or null when a Response was received. */
  error: unknown;
  /** Original RequestInfo passed to fetchRetry. */
  input: RequestInfo | URL;
  /** Sanitized RequestInit forwarded to fetch. */
  init: RequestInit;
  /** Uppercase HTTP method for the request. */
  method: string;
}

export interface OnRetryContext {
  attempt: number;
  retries: number;
  delayMs: number;
  response: Response | null;
  error: unknown;
  input: RequestInfo | URL;
}

export interface ComputeDelayOptions {
  baseDelayMs?: number;
  factor?: number;
  maxDelayMs?: number;
  jitter?: JitterMode;
  random?: () => number;
}

export interface FetchRetryOptions extends RequestInit, ComputeDelayOptions {
  /** Maximum number of retry attempts after the initial call (default: 3). */
  retries?: number;
  /** HTTP status codes eligible for retry (default: [408, 425, 429, 500, 502, 503, 504]). */
  retryOn?: Iterable<number>;
  /** Optional allowlist of HTTP methods eligible for retry (default: all methods). */
  retryMethods?: Iterable<string> | null;
  /** Respect HTTP Retry-After header when present (default: true). */
  respectRetryAfter?: boolean;
  /** Per-attempt timeout in milliseconds (default: null / disabled). */
  timeoutMs?: number | null;
  /** Custom predicate deciding whether to retry. */
  shouldRetry?: (context: RetryContext) => boolean | Promise<boolean>;
  /** Hook invoked before waiting for the next retry attempt. */
  onRetry?: (context: OnRetryContext) => void | Promise<void>;
  /** Custom fetch implementation (default: globalThis.fetch). */
  fetch?: typeof globalThis.fetch;
  /** Custom sleep implementation for backoff waits. */
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>;
}

export declare const DEFAULT_RETRY_STATUS_CODES: readonly number[];

export declare function parseRetryAfter(
  headerValue: string | null | undefined,
  now?: number,
): number | null;

export declare function computeDelay(
  attempt: number,
  options?: ComputeDelayOptions,
): number;

export declare function fetchRetry(
  input: RequestInfo | URL,
  options?: FetchRetryOptions,
): Promise<Response>;

export declare function createFetchRetry(
  defaultOptions?: FetchRetryOptions,
): (input: RequestInfo | URL, options?: FetchRetryOptions) => Promise<Response>;

export default fetchRetry;
