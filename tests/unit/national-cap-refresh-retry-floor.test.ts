/**
 * The National CAP index ladder refuses only a backoff whose sleep would reach the refresh's own
 * 40 s deadline (plan cap-refresh-retry-floor). A shorter backoff is taken, even when less than
 * backoff + 5 s is left, and a retry that then hangs ends at the deadline with the timeout error.
 *
 * Seam (G70): the `vi.mock('axios')` template of retry-backoff-budget-services.test.ts — `get`
 * routes a rejection through the service's own registered error interceptor, so the retry
 * decision sees the mapped error. `backoffJitter` is pinned to 0, so the backoffs are 500, 1 000
 * and 2 000 ms. The tool budget runs on a clock that never moves (55 s left throughout), so only
 * the refresh clock (`performance.now`, faked) decides. Each case starts the promise, then
 * advances with `advanceTimersByTimeAsync` (G133). The long wait sits on attempt 1 so no mocked
 * request runs past the 30 s per-request timeout.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          mockGet(...args).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        defaults: { headers: { common: {} as Record<string, string> } },
        interceptors: {
          response: {
            use: (_onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { NationalCapService } from '../../src/services/nationalCap.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';

const TEST_FEED: NationalCapFeed = {
  name: 'Philippines',
  indexUrl: 'https://publicalert.pagasa.dost.gov.ph/feeds/',
  indexKind: 'atom',
  polygonSource: 'inline',
  preferLanguage: 'en',
  publisher: 'PAGASA-DOST',
  attribution: 'PAGASA-DOST, via its public CAP feed (CC BY 4.0)',
  allowedHosts: ['publicalert.pagasa.dost.gov.ph'],
  allowedPathPrefixes: ['/output/', '/feeds/']
};

const DOC_URL = 'https://publicalert.pagasa.dost.gov.ph/output/gfa/late-retry.cap';
const DOC_ID = '5f0c2b7e-8d1a-4c3e-9b6f-2a7d4e1c9f30';
const HEADLINE = 'Late-retry PAGASA flood advisory';

const INDEX_ONE_ENTRY = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><id>test-feed</id><updated>2026-08-23T00:00:00Z</updated><entry><id>urn:uuid:${DOC_ID}</id><updated>2026-08-23T00:00:00+08:00</updated><link type="application/cap+xml" href="${DOC_URL}"/></entry></feed>`;

const EMPTY_ATOM = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title></feed>';

const PAGASA_DOC = `<?xml version="1.0"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
<identifier>${DOC_ID}</identifier>
<sender>PAGASA-DOST</sender>
<sent>2026-08-23T00:00:00+08:00</sent>
<status>Actual</status>
<msgType>Alert</msgType>
<scope>Public</scope>
<info>
<category>Met</category>
<event>Flood Advisory</event>
<urgency>Expected</urgency>
<severity>Minor</severity>
<certainty>Possible</certainty>
<expires>2099-01-01T00:00:00+00:00</expires>
<senderName>PAGASA-DOST</senderName>
<headline>${HEADLINE}</headline>
<area>
<areaDesc>Area A</areaDesc>
<polygon>10,10 10,20 20,20 10,10</polygon>
</area>
</info>
</alert>`;

const MAPPED_503 = 'PAGASA-DOST alert feed server error (status 503)';
const TIMED_OUT = 'PAGASA-DOST alert feed request timed out';

function raw503() {
  return {
    response: { status: 503, data: '<html><body>Service Unavailable</body></html>', headers: { 'content-type': 'text/html' } }
  };
}

/** A 503 that arrives `ms` after the request starts, on the fake clock. */
function late503(ms: number): Promise<never> {
  return new Promise((_resolve, reject) => {
    setTimeout(() => reject(raw503()), ms);
  });
}

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

type GetCall = [string, ({ timeout?: number; signal?: AbortSignal } | undefined)?];

function indexCalls(): GetCall[] {
  return (mockGet.mock.calls as unknown as GetCall[]).filter(c => c[0] === TEST_FEED.indexUrl);
}

/**
 * Route the index URL through `attempts` (one function per index request, in order) and the
 * document URL to the PAGASA document.
 */
function routeIndex(attempts: Array<() => Promise<unknown>>): void {
  let n = 0;
  mockGet.mockImplementation((url: string) => {
    if (url === TEST_FEED.indexUrl) {
      const attempt = attempts[n];
      n += 1;
      if (!attempt) return Promise.reject(new Error(`unexpected index request ${n}`));
      return attempt();
    }
    if (url === DOC_URL) return ok(PAGASA_DOC);
    return Promise.reject(new Error(`unexpected url: ${url}`));
  });
}

function makeService(): NationalCapService {
  return new NationalCapService({ feeds: { ph: TEST_FEED }, now: () => new Date(), backoffJitter: () => 0 });
}

/** Inside a 55 s tool budget whose clock never moves: the tool-budget guard never binds. */
function inToolCall<T>(fn: () => Promise<T>): Promise<T> {
  return runWithToolBudget(55_000, fn, { now: () => 0 });
}

interface Outcome {
  value?: NationalCapResult;
  error?: unknown;
}

function track(promise: Promise<NationalCapResult>): { outcome: Outcome; settled: Promise<void> } {
  const outcome: Outcome = {};
  const settled = promise.then(
    value => {
      outcome.value = value;
    },
    (error: unknown) => {
      outcome.error = error;
    }
  );
  return { outcome, settled };
}

describe('National CAP refresh: a retry that fits before the refresh deadline is taken', () => {
  beforeEach(() => {
    mockGet.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-23T00:00:00Z'));
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('fakes performance.now, which the refresh clock reads', async () => {
    const before = performance.now();
    await vi.advanceTimersByTimeAsync(1_234);
    expect(performance.now() - before).toBe(1_234);
  });

  it('(1) recovery: attempt 2 fails with 4.5 s left (> the 1 s backoff, < backoff + 5 s); attempt 3 returns the warning', async () => {
    // Attempt 1: 503 at 20 s (500 ms backoff). Attempt 2 starts at 20.5 s, 503 at 35.5 s:
    // 4 500 ms left. Attempt 3 starts at 36.5 s and answers at once.
    routeIndex([() => late503(20_000), () => late503(15_000), () => ok(INDEX_ONE_ENTRY)]);
    const service = makeService();
    const { outcome, settled } = track(inToolCall(() => service.getWarnings('ph')));
    await vi.advanceTimersByTimeAsync(37_000);
    await settled;

    expect(outcome.error).toBeUndefined();
    expect(outcome.value).toBeDefined();
    expect(indexCalls()).toHaveLength(3);
    expect(mockGet.mock.calls.filter(c => c[0] === DOC_URL)).toHaveLength(1);
    expect(outcome.value?.warnings.map(w => w.headline)).toEqual([HEADLINE]);
    expect(outcome.value?.unavailableCount).toBe(0);
  });

  describe('(2) boundary: a backoff equal to the refresh remainder is refused', () => {
    it('remainder exactly 1 000 ms: ends with the mapped 503 after 2 requests', async () => {
      // Attempt 2 starts at 20.5 s and fails at 39 s: 1 000 ms left, backoff 1 000 ms.
      routeIndex([() => late503(20_000), () => late503(18_500)]);
      const service = makeService();
      const { outcome, settled } = track(inToolCall(() => service.getWarnings('ph')));
      // Advance through the deadline, so a taken backoff ends as the timeout, not as a hang.
      await vi.advanceTimersByTimeAsync(40_000);
      await settled;

      expect(outcome.value).toBeUndefined();
      expect((outcome.error as Error).message).toBe(MAPPED_503);
      expect(indexCalls()).toHaveLength(2);
    });

    it('remainder 1 001 ms: the backoff is taken and a 3rd request starts', async () => {
      // Attempt 2 fails at 38.999 s: 1 001 ms left. Attempt 3 starts at 39.999 s and answers.
      routeIndex([() => late503(20_000), () => late503(18_499), () => ok(EMPTY_ATOM)]);
      const service = makeService();
      const { outcome, settled } = track(inToolCall(() => service.getWarnings('ph')));
      await vi.advanceTimersByTimeAsync(39_999);
      await settled;

      expect(outcome.error).toBeUndefined();
      expect(outcome.value?.warnings).toEqual([]);
      expect(indexCalls()).toHaveLength(3);
    });
  });

  it('(3) hung retry: ends at the 40 s deadline with the timeout error, never an empty result', async () => {
    // Attempt 2 fails at 38 s: 2 000 ms left, backoff 1 000 ms taken. Attempt 3 starts at 39 s
    // and never answers.
    routeIndex([() => late503(20_000), () => late503(17_500), () => new Promise<never>(() => undefined)]);
    const service = makeService();
    const { outcome, settled } = track(inToolCall(() => service.getWarnings('ph')));

    await vi.advanceTimersByTimeAsync(39_999);
    expect(indexCalls()).toHaveLength(3);
    const signal = indexCalls()[2][1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
    expect(outcome).toEqual({});

    await vi.advanceTimersByTimeAsync(1);
    await settled;
    expect(signal?.aborted).toBe(true);
    expect(outcome.value).toBeUndefined();
    expect((outcome.error as Error).message).toBe(TIMED_OUT);
  });
});
