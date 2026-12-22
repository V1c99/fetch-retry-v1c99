import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fetchRetry, {
  computeDelay,
  createFetchRetry,
  DEFAULT_RETRY_STATUS_CODES,
  parseRetryAfter,
} from '../index.js';

const noopSleep = async () => {};

test('succeeds on first attempt without retrying', async () => {
  let calls = 0;
  const mockFetch = async (url, init) => {
    calls++;
    assert.equal(url, 'https://example.test/ok');
    assert.equal(init.method, 'GET');
    assert.equal('retries' in init, false);
    assert.equal('baseDelayMs' in init, false);
    assert.equal('jitter' in init, false);
    return new Response('ok', { status: 200 });
  };

  const res = await fetchRetry('https://example.test/ok', {
    method: 'GET',
    retries: 3,
    baseDelayMs: 50,
    fetch: mockFetch,
    sleep: noopSleep,
  });

  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ok');
  assert.equal(calls, 1);
});

test('retries on retryable HTTP status codes and succeeds', async () => {
  const statuses = [503, 429, 200];
  const delays = [];
  const events = [];
  let calls = 0;

  const mockFetch = async () => {
    const status = statuses[calls++];
    return new Response(`attempt-${calls}`, { status });
  };

  const res = await fetchRetry('https://example.test/flaky', {
    retries: 3,
    baseDelayMs: 100,
    factor: 2,
    jitter: 'none',
    fetch: mockFetch,
    sleep: async (ms) => {
      delays.push(ms);
    },
    onRetry: (ctx) => {
      events.push({ attempt: ctx.attempt, delayMs: ctx.delayMs, status: ctx.response?.status });
    },
  });

  assert.equal(res.status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);
  assert.deepEqual(events, [
    { attempt: 0, delayMs: 100, status: 503 },
    { attempt: 1, delayMs: 200, status: 429 },
  ]);
});

test('returns final retryable response when retries are exhausted', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    return new Response(`fail-${calls}`, { status: 502 });
  };

  const res = await fetchRetry('https://example.test/down', {
    retries: 2,
    fetch: mockFetch,
    sleep: noopSleep,
  });

  assert.equal(res.status, 502);
  assert.equal(await res.text(), 'fail-3');
  assert.equal(calls, 3);
});

test('does not retry non-retryable 4xx status codes', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    return new Response('not found', { status: 404 });
  };

  const res = await fetchRetry('https://example.test/missing', {
    retries: 3,
    fetch: mockFetch,
    sleep: noopSleep,
  });

  assert.equal(res.status, 404);
  assert.equal(calls, 1);
});

test('retries on network errors and rethrows once exhausted', async () => {
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    throw new TypeError(`network failure ${calls}`);
  };

  await assert.rejects(
    () =>
      fetchRetry('https://example.test/offline', {
        retries: 2,
        fetch: mockFetch,
        sleep: noopSleep,
      }),
    /network failure 3/,
  );
  assert.equal(calls, 3);
});

test('respects Retry-After header (delta-seconds and HTTP-date) and caps at maxDelayMs', async () => {
  const delays = [];
  let calls = 0;

  const mockFetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } });
    }
    if (calls === 2) {
      return new Response('way too fast', { status: 429, headers: { 'Retry-After': '120' } });
    }
    return new Response('ok', { status: 200 });
  };

  const res = await fetchRetry('https://example.test/rate-limited', {
    retries: 3,
    baseDelayMs: 100,
    maxDelayMs: 5000,
    jitter: 'none',
    fetch: mockFetch,
    sleep: async (ms) => {
      delays.push(ms);
    },
  });

  assert.equal(res.status, 200);
  assert.deepEqual(delays, [2000, 5000]);

  const now = Date.UTC(2026, 11, 22, 12, 0, 0);
  assert.equal(parseRetryAfter('15', now), 15_000);
  assert.equal(parseRetryAfter('Tue, 22 Dec 2026 12:00:05 GMT', now), 5_000);
  assert.equal(parseRetryAfter('Tue, 22 Dec 2026 11:59:50 GMT', now), 0);
  assert.equal(parseRetryAfter('invalid-value', now), null);
  assert.equal(parseRetryAfter(null, now), null);
});

test('computeDelay supports none, full, and equal jitter with maxDelayMs cap', () => {
  assert.equal(computeDelay(0, { baseDelayMs: 200, factor: 2, jitter: 'none' }), 200);
  assert.equal(computeDelay(3, { baseDelayMs: 200, factor: 2, jitter: 'none' }), 1600);
  assert.equal(
    computeDelay(10, { baseDelayMs: 200, factor: 2, maxDelayMs: 5000, jitter: 'none' }),
    5000,
  );
  assert.equal(
    computeDelay(1, { baseDelayMs: 200, factor: 2, jitter: 'full', random: () => 0.25 }),
    100,
  );
  assert.equal(
    computeDelay(1, { baseDelayMs: 200, factor: 2, jitter: 'equal', random: () => 0.5 }),
    300,
  );
  assert.throws(() => computeDelay(0, { jitter: 'bogus' }), RangeError);
});

test('retryMethods restricts retries to allowed HTTP methods', async () => {
  let postCalls = 0;
  const postRes = await fetchRetry('https://example.test/submit', {
    method: 'POST',
    retries: 3,
    retryMethods: ['GET', 'HEAD'],
    fetch: async () => {
      postCalls++;
      return new Response('err', { status: 503 });
    },
    sleep: noopSleep,
  });
  assert.equal(postRes.status, 503);
  assert.equal(postCalls, 1);

  let getCalls = 0;
  const getRes = await fetchRetry('https://example.test/submit', {
    method: 'get',
    retries: 2,
    retryMethods: ['GET'],
    fetch: async () => {
      getCalls++;
      return new Response('ok', { status: getCalls < 2 ? 503 : 200 });
    },
    sleep: noopSleep,
  });
  assert.equal(getRes.status, 200);
  assert.equal(getCalls, 2);
});

test('supports custom async shouldRetry predicate', async () => {
  let calls = 0;
  const res = await fetchRetry('https://example.test/custom', {
    retries: 3,
    fetch: async () => {
      calls++;
      return new Response(calls < 2 ? 'PENDING' : 'READY', { status: 202 });
    },
    shouldRetry: async ({ response }) => response?.status === 202 && (await response.clone().text()) === 'PENDING',
    sleep: noopSleep,
  });

  assert.equal(calls, 2);
  assert.equal(await res.text(), 'READY');
});

test('retries on per-attempt timeoutMs and succeeds on subsequent attempt', async () => {
  let calls = 0;
  const mockFetch = (_url, init) => {
    calls++;
    if (calls === 1) {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      });
    }
    return Promise.resolve(new Response('fast', { status: 200 }));
  };

  const res = await fetchRetry('https://example.test/slow', {
    retries: 2,
    timeoutMs: 25,
    baseDelayMs: 5,
    jitter: 'none',
    fetch: mockFetch,
  });

  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'fast');
  assert.equal(calls, 2);
});

test('aborts immediately when caller AbortSignal is pre-aborted or aborted during backoff', async () => {
  const preAborted = new AbortController();
  preAborted.abort(new Error('already stopped'));
  let preCalls = 0;
  await assert.rejects(
    () =>
      fetchRetry('https://example.test/pre', {
        signal: preAborted.signal,
        fetch: async () => {
          preCalls++;
          return new Response('ok');
        },
      }),
    /already stopped/,
  );
  assert.equal(preCalls, 0);

  const midController = new AbortController();
  let midCalls = 0;
  const start = Date.now();
  await assert.rejects(
    () =>
      fetchRetry('https://example.test/mid', {
        retries: 3,
        baseDelayMs: 5000,
        jitter: 'none',
        signal: midController.signal,
        fetch: async () => {
          midCalls++;
          setTimeout(() => midController.abort(new Error('cancelled during sleep')), 20);
          return new Response('err', { status: 503 });
        },
      }),
    /cancelled during sleep/,
  );
  assert.equal(midCalls, 1);
  assert.ok(Date.now() - start < 1000, 'sleep should abort promptly');

  const inFlightController = new AbortController();
  let inFlightCalls = 0;
  await assert.rejects(
    () =>
      fetchRetry('https://example.test/inflight', {
        retries: 3,
        signal: inFlightController.signal,
        fetch: async (_url, init) => {
          inFlightCalls++;
          inFlightController.abort(new Error('aborted in flight'));
          throw init.signal.reason;
        },
        sleep: noopSleep,
      }),
    /aborted in flight/,
  );
  assert.equal(inFlightCalls, 1);
});

test('clones Request inputs across retries and respects respectRetryAfter: false', async () => {
  const delays = [];
  let calls = 0;
  const req = new Request('https://example.test/post', { method: 'POST', body: 'payload' });

  const res = await fetchRetry(req, {
    retries: 2,
    baseDelayMs: 50,
    jitter: 'none',
    respectRetryAfter: false,
    fetch: async (input) => {
      calls++;
      assert.equal(await input.text(), 'payload');
      if (calls === 1) {
        return new Response('retry', { status: 429, headers: { 'Retry-After': '10' } });
      }
      return new Response('done', { status: 200 });
    },
    sleep: async (ms) => {
      delays.push(ms);
    },
  });

  assert.equal(res.status, 200);
  assert.equal(calls, 2);
  assert.deepEqual(delays, [50]);
});

test('cancels discarded response body before retrying', async () => {
  let cancelled = false;
  let calls = 0;
  const mockFetch = async () => {
    calls++;
    if (calls === 1) {
      const stream = new ReadableStream({
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, { status: 503 });
    }
    return new Response('recovered', { status: 200 });
  };

  const res = await fetchRetry('https://example.test/stream', {
    retries: 1,
    fetch: mockFetch,
    sleep: noopSleep,
  });

  assert.equal(res.status, 200);
  assert.equal(cancelled, true);
});

test('createFetchRetry merges default options with per-call overrides', async () => {
  let calls = 0;
  const apiFetch = createFetchRetry({
    retries: 2,
    baseDelayMs: 10,
    jitter: 'none',
    sleep: noopSleep,
    fetch: async () => {
      calls++;
      return new Response('ok', { status: calls < 3 ? 500 : 200 });
    },
  });

  const res = await apiFetch('https://example.test/factory');
  assert.equal(res.status, 200);
  assert.equal(calls, 3);

  calls = 0;
  const noRetryRes = await apiFetch('https://example.test/factory', { retries: 0 });
  assert.equal(noRetryRes.status, 500);
  assert.equal(calls, 1);
});

test('validates invalid options and exposes DEFAULT_RETRY_STATUS_CODES', async () => {
  assert.ok(DEFAULT_RETRY_STATUS_CODES.includes(429));
  assert.ok(DEFAULT_RETRY_STATUS_CODES.includes(503));
  await assert.rejects(() => fetchRetry('https://example.test', { retries: -1 }), RangeError);
  await assert.rejects(() => fetchRetry('https://example.test', { factor: 0.5 }), RangeError);
  await assert.rejects(() => fetchRetry('https://example.test', { timeoutMs: 0 }), RangeError);
  await assert.rejects(() => fetchRetry('https://example.test', { fetch: null }), TypeError);
});

test('end-to-end integration against a real local HTTP server using native fetch', async (t) => {
  let hits = 0;
  const server = http.createServer((_req, res) => {
    hits++;
    if (hits < 3) {
      res.writeHead(503, { 'Content-Type': 'text/plain', 'Retry-After': '0' });
      res.end('temporarily unavailable');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, attempts: hits }));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const { port } = server.address();
  const res = await fetchRetry(`http://127.0.0.1:${port}/health`, {
    retries: 3,
    baseDelayMs: 10,
    jitter: 'none',
  });

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, attempts: 3 });
  assert.equal(hits, 3);
});
