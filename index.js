export const DEFAULT_RETRY_STATUS_CODES = Object.freeze([408, 425, 429, 500, 502, 503, 504]);

const RETRY_OPTION_KEYS = new Set([
  'retries', 'baseDelayMs', 'factor', 'maxDelayMs', 'jitter', 'retryOn',
  'retryMethods', 'respectRetryAfter', 'timeoutMs', 'shouldRetry', 'onRetry',
  'fetch', 'sleep', 'random',
]);

const createAbortError = (msg = 'The operation was aborted.') => new DOMException(msg, 'AbortError');
const createTimeoutError = (ms) => new DOMException(`Request timed out after ${ms}ms`, 'TimeoutError');

function defaultSleep(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? createAbortError());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function parseRetryAfter(headerValue, now = Date.now()) {
  if (headerValue == null) return null;
  const trimmed = String(headerValue).trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? Math.round(seconds * 1000) : null;
  }
  const timestamp = Date.parse(trimmed);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : null;
}

export function computeDelay(attempt, options = {}) {
  const { baseDelayMs = 300, factor = 2, maxDelayMs = 30_000, jitter = 'full', random = Math.random } = options;
  const raw = baseDelayMs * factor ** Math.max(0, attempt);
  const capped = Math.min(maxDelayMs, Number.isFinite(raw) ? raw : maxDelayMs);
  if (jitter === 'none' || jitter === false) return Math.round(capped);
  if (jitter === 'equal') return Math.round(capped / 2 + random() * (capped / 2));
  if (jitter === 'full' || jitter === true) return Math.round(random() * capped);
  throw new RangeError(`Invalid jitter mode: ${String(jitter)}`);
}

function validateOptions(cfg) {
  if (!Number.isInteger(cfg.retries) || cfg.retries < 0) throw new RangeError('retries must be a non-negative integer');
  if (!Number.isFinite(cfg.baseDelayMs) || cfg.baseDelayMs < 0) throw new RangeError('baseDelayMs must be >= 0');
  if (!Number.isFinite(cfg.factor) || cfg.factor < 1) throw new RangeError('factor must be >= 1');
  if (!Number.isFinite(cfg.maxDelayMs) || cfg.maxDelayMs < 0) throw new RangeError('maxDelayMs must be >= 0');
  if (cfg.timeoutMs != null && (!Number.isFinite(cfg.timeoutMs) || cfg.timeoutMs <= 0)) {
    throw new RangeError('timeoutMs must be > 0');
  }
  if (!['full', 'equal', 'none', true, false].includes(cfg.jitter)) {
    throw new RangeError(`Invalid jitter mode: ${String(cfg.jitter)}`);
  }
  if (typeof cfg.fetchImpl !== 'function') throw new TypeError('fetch implementation must be a function');
}

function extractFetchInit(options) {
  const init = {};
  for (const [key, value] of Object.entries(options)) {
    if (!RETRY_OPTION_KEYS.has(key)) init[key] = value;
  }
  return init;
}

export async function fetchRetry(input, options = {}) {
  const cfg = {
    retries: options.retries ?? 3,
    baseDelayMs: options.baseDelayMs ?? 300,
    factor: options.factor ?? 2,
    maxDelayMs: options.maxDelayMs ?? 30_000,
    jitter: options.jitter ?? 'full',
    retryOn: new Set(options.retryOn ?? DEFAULT_RETRY_STATUS_CODES),
    retryMethods: options.retryMethods ? new Set(options.retryMethods.map((m) => String(m).toUpperCase())) : null,
    respectRetryAfter: options.respectRetryAfter ?? true,
    timeoutMs: options.timeoutMs ?? null,
    shouldRetry: options.shouldRetry ?? null,
    onRetry: options.onRetry ?? null,
    fetchImpl: options.fetch !== undefined ? options.fetch : globalThis.fetch,
    sleep: options.sleep ?? defaultSleep,
    random: options.random ?? Math.random,
  };
  validateOptions(cfg);

  const fetchInit = extractFetchInit(options);
  const callerSignal = fetchInit.signal ?? null;
  const method = String(fetchInit.method ?? (input && typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();

  for (let attempt = 0; attempt <= cfg.retries; attempt++) {
    if (callerSignal?.aborted) throw callerSignal.reason ?? createAbortError();

    const attemptInput = cfg.retries > 0 && typeof input?.clone === 'function' ? input.clone() : input;
    const attemptInit = { ...fetchInit };
    let timerId = null;
    let onCallerAbort = null;
    let timedOut = false;

    if (cfg.timeoutMs != null) {
      const controller = new AbortController();
      if (callerSignal) {
        onCallerAbort = () => controller.abort(callerSignal.reason ?? createAbortError());
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
      timerId = setTimeout(() => {
        timedOut = true;
        controller.abort(createTimeoutError(cfg.timeoutMs));
      }, cfg.timeoutMs);
      attemptInit.signal = controller.signal;
    }

    let response = null;
    let error = null;
    try {
      response = await cfg.fetchImpl(attemptInput, attemptInit);
    } catch (err) {
      error = err;
    } finally {
      if (timerId !== null) clearTimeout(timerId);
      if (callerSignal && onCallerAbort) callerSignal.removeEventListener('abort', onCallerAbort);
    }

    if (callerSignal?.aborted) throw callerSignal.reason ?? error ?? createAbortError();

    let retry = false;
    if (attempt < cfg.retries) {
      if (cfg.shouldRetry) {
        retry = Boolean(await cfg.shouldRetry({ attempt, retries: cfg.retries, response, error, input, init: fetchInit, method }));
      } else if (!cfg.retryMethods || cfg.retryMethods.has(method)) {
        retry = error ? error.name !== 'AbortError' || timedOut : cfg.retryOn.has(response.status);
      }
    }

    if (!retry) {
      if (error) throw error;
      return response;
    }

    const retryAfterMs = cfg.respectRetryAfter ? parseRetryAfter(response?.headers?.get?.('retry-after')) : null;
    const delayMs = retryAfterMs !== null ? Math.min(cfg.maxDelayMs, retryAfterMs) : computeDelay(attempt, cfg);
    if (response && !response.bodyUsed && typeof response.body?.cancel === 'function') {
      response.body.cancel().catch(() => {});
    }
    if (cfg.onRetry) await cfg.onRetry({ attempt, retries: cfg.retries, delayMs, response, error, input });
    await cfg.sleep(delayMs, callerSignal);
  }
}

export const createFetchRetry = (defaultOptions = {}) => (input, options = {}) =>
  fetchRetry(input, { ...defaultOptions, ...options });

export default fetchRetry;
