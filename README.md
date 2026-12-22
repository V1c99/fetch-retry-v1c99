# @v1c99/fetch-retry

[![CI](https://github.com/V1c99/fetch-retry-v1c99/actions/workflows/ci.yml/badge.svg)](https://github.com/V1c99/fetch-retry-v1c99/actions/workflows/ci.yml)

Zero-dependency exponential-backoff retry wrapper around native `fetch` with jitter, `Retry-After` handling, per-attempt timeouts, and `AbortSignal` support.

## Features

- Wraps standard `globalThis.fetch` (Node.js 18+ and modern browsers) with zero runtime dependencies
- Exponential backoff with AWS-style `full`, `equal`, or `none` jitter
- Honors HTTP `Retry-After` headers (both delta-seconds and HTTP-date formats), capped by `maxDelayMs`
- Per-attempt `timeoutMs` that retries timed-out attempts while respecting caller `AbortSignal` cancellations
- Automatically cancels discarded response streams before retrying to prevent socket leaks
- Clones `Request` inputs across retries and strips retry-only options before forwarding `RequestInit`
- Includes TypeScript declarations (`index.d.ts`)

## Install

```bash
npm install @v1c99/fetch-retry
```

## Usage

### Basic usage

```js
import fetchRetry from '@v1c99/fetch-retry';

const res = await fetchRetry('https://api.example.com/data', {
  retries: 4,
  baseDelayMs: 250,
  factor: 2,
  maxDelayMs: 10_000,
  jitter: 'full',
  timeoutMs: 5_000,
});

if (!res.ok) {
  throw new Error(`HTTP ${res.status}`);
}

const data = await res.json();
```

### Reusable client with `createFetchRetry`

```js
import { createFetchRetry } from '@v1c99/fetch-retry';

const apiFetch = createFetchRetry({
  retries: 3,
  baseDelayMs: 300,
  retryMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE'],
  onRetry: ({ attempt, delayMs, response, error }) => {
    const reason = error ? error.message : `HTTP ${response.status}`;
    console.warn(`Retry #${attempt + 1} in ${delayMs}ms (${reason})`);
  },
});

const res = await apiFetch('https://api.example.com/items');
```

### Custom retry predicate

```js
import { fetchRetry } from '@v1c99/fetch-retry';

const res = await fetchRetry('https://api.example.com/jobs/42', {
  retries: 5,
  shouldRetry: async ({ response, error }) => {
    if (error) return true;
    return response.status === 202 || response.status >= 500;
  },
});
```

## Options

All standard `RequestInit` options (`method`, `headers`, `body`, `signal`, etc.) are forwarded directly to `fetch`. Retry-specific options are stripped before calling `fetch`:

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `retries` | `number` | `3` | Maximum retry attempts after the initial call. |
| `baseDelayMs` | `number` | `300` | Initial backoff delay in milliseconds. |
| `factor` | `number` | `2` | Exponential multiplier per retry attempt (`>= 1`). |
| `maxDelayMs` | `number` | `30000` | Upper bound for backoff and `Retry-After` waits in ms. |
| `jitter` | `'full' \| 'equal' \| 'none' \| boolean` | `'full'` | Jitter strategy to avoid thundering herds. |
| `retryOn` | `Iterable<number>` | `[408, 425, 429, 500, 502, 503, 504]` | HTTP status codes that trigger a retry. |
| `retryMethods` | `Iterable<string> \| null` | `null` | Optional HTTP method allowlist (e.g. `['GET', 'HEAD']`); `null` allows all methods. |
| `respectRetryAfter` | `boolean` | `true` | Honor `Retry-After` response header when present. |
| `timeoutMs` | `number \| null` | `null` | Per-attempt timeout in milliseconds; timed-out attempts are retried. |
| `shouldRetry` | `(ctx) => boolean \| Promise<boolean>` | `null` | Custom predicate overriding the default status/error check. |
| `onRetry` | `(ctx) => void \| Promise<void>` | `null` | Callback invoked before waiting for each retry. |
| `fetch` | `typeof fetch` | `globalThis.fetch` | Custom `fetch` implementation. |
| `sleep` | `(ms, signal) => Promise<void>` | internal timer | Custom abort-aware sleep function. |
| `random` | `() => number` | `Math.random` | Custom random number generator in `[0, 1)`. |

## Testing

```bash
npm test
```

## License

[MIT](./LICENSE) © V1c99
