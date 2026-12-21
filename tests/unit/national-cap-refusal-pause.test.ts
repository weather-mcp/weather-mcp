/**
 * After SMN Argentina refuses a document, the server leaves its documents alone (plan
 * argentina-refused-reads, T2).
 *
 * SMN allows 180 documents in 10 minutes, and a request during its refusal keeps the refusal alive.
 * So a document answered with HTTP 429 is not retried, and no document is requested until 11 minutes
 * after the last refusal. The index and the cached documents are still read.
 *
 * Every row drives `getWarnings`, never a private method (G45). Each request waits until the row
 * answers it, so that "in flight" is real and not an accident of the mock. The service is built
 * before the fake timers (G133), which move `Date` and `performance` together (G271). The 11 minutes
 * and every count are literals (G160).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { CacheConfig } from '../../src/config/cache.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';

const START = new Date('2026-12-21T18:00:00Z');
const MINUTE = 60_000;
const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const SMN_REFUSAL = 'Demasiadas solicitudes. Limite: 180 requests cada 10 minutos para feeds XML.';
const PAUSE_WARN = 'National CAP documents not requested during a rate-limit pause';

const AR = NATIONAL_CAP_FEEDS.ar;
/** Argentina's feed without the pause: how every other feed behaves. */
const NO_PAUSE: NationalCapFeed = { ...AR, documentRefusalPauseMinutes: undefined };
/** One document or polygon at a time, so that the order of the requests is fixed. */
const ONE_AT_A_TIME: NationalCapFeed = { ...AR, documentFetchConcurrency: 1 };
const LINKED: NationalCapFeed = { ...ONE_AT_A_TIME, polygonSource: 'linked-parameter' };

const docUrl = (i: number): string => `https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_${i}.xml`;
const polyUrl = (i: number): string => `https://ssl.smn.gob.ar/feeds/CAP/poligonos/${i}.xml`;

function indexXml(count: number, first = 0): string {
  const items = Array.from({ length: count }, (_, k) => {
    const url = docUrl(first + k);
    return `<item><guid>${url}</guid><link>${url}</link><pubDate>Mon, 21 Dec 2026 12:00:00 GMT</pubDate></item>`;
  }).join('');
  return `<rss version="2.0"><channel><title>Ultimos Avisos</title><link>${INDEX_URL}</link>${items}</channel></rss>`;
}

function docXml(url: string): string {
  const i = /(\d+)\.xml$/.exec(url)?.[1] ?? '';
  return (
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>AR-${i}</identifier><sender>smn@smn.gob.ar</sender>` +
    `<sent>2026-12-21T06:00:00-03:00</sent><status>Actual</status><msgType>Alert</msgType><scope>Public</scope>` +
    `<info><language>es-AR</language><event>Tormenta</event><urgency>Future</urgency><severity>Moderate</severity>` +
    `<certainty>Likely</certainty><expires>2099-01-01T00:00:00-03:00</expires><headline>Tormenta ${i}</headline>` +
    `<parameter><valueName>Polygon URL</valueName><value>${polyUrl(Number(i))}</value></parameter>` +
    `<area><areaDesc>Zona ${i}</areaDesc><polygon>-45,-70 -45,-69 -46,-69 -46,-70 -45,-70</polygon></area></info></alert>`
  );
}

const POLYGON_XML = '<alert><identifier>p</identifier><polygon>-45,-70 -45,-69 -46,-69 -46,-70 -45,-70</polygon></alert>';

interface Pending {
  url: string;
  resolve: (value: { data: string; status: number }) => void;
  reject: (error: unknown) => void;
}

/** Requests that the row has not answered yet, in the order they were sent. */
let pending: Pending[] = [];

/** Let every step that can run without the clock run. */
const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

function take(url: string): Pending {
  const at = pending.findIndex(p => p.url === url);
  if (at < 0) throw new Error(`no request in flight for ${url}`);
  return pending.splice(at, 1)[0];
}

async function answer(url: string, body = docXml(url)): Promise<void> {
  take(url).resolve({ data: body, status: 200 });
  await flush();
}

async function fail(url: string, error: unknown): Promise<void> {
  take(url).reject(error);
  await flush();
}

/** An axios failure with a status, as SMN's own refusal arrives over an encrypted socket. */
function httpError(status: number, statusText = '', encrypted = true): unknown {
  return {
    message: `Request failed with status code ${status}: ${SMN_REFUSAL}`,
    config: { url: docUrl(0) },
    response: {
      status,
      statusText,
      data: SMN_REFUSAL,
      headers: {},
      request: { protocol: 'https:', socket: { encrypted } }
    }
  };
}

const refusal = (): unknown => httpError(429, 'Too Many Requests');

/** Answer every request in flight, and those that follow, until none is left. */
async function answerAll(): Promise<void> {
  while (pending.length > 0) {
    const { url } = pending[0];
    await answer(url, url.includes('/poligonos/') ? POLYGON_XML : docXml(url));
  }
}

const inFlight = (): string[] => pending.map(p => p.url);

function calls(url: string): number {
  return mockGet.mock.calls.filter(call => call[0] === url).length;
}

/** Every document or polygon request sent so far, in order. */
function documentCalls(): string[] {
  return mockGet.mock.calls.map(call => call[0] as string).filter(url => url.includes('/feeds/CAP/'));
}

function outcomes(loaded: number, unreachable: number, unsettled = 0) {
  return { loaded, unusable: 0, refused: 0, unreachable, unsettled };
}

/** The counts of a result, with the sum rule of `documentOutcomes` checked on the way. */
function counts(result: NationalCapResult) {
  const o = result.documentOutcomes;
  if (!o) throw new Error('documentOutcomes missing');
  expect(o.unusable + o.refused + o.unreachable + o.unsettled).toBe(result.unavailableCount);
  return { unavailable: result.unavailableCount, limited: result.limitedCount, outcomes: o };
}

function serviceFor(feed: NationalCapFeed = AR): NationalCapService {
  vi.useRealTimers();
  const service = new NationalCapService({
    feeds: { ar: feed },
    now: () => new Date(),
    backoffJitter: () => 0.5
  });
  vi.useFakeTimers();
  vi.setSystemTime(START);
  return service;
}

/** Start a question and answer its index. The answer is in a holder, so that awaiting this does not await it. */
async function ask(service: NationalCapService, index: string): Promise<{ result: Promise<NationalCapResult> }> {
  const result = service.getWarnings('ar');
  result.catch(() => undefined);
  await flush();
  await answer(INDEX_URL, index);
  return { result };
}

/** A first question over 20 documents: six in flight, the first refused, the other five loaded. */
async function refuseFirstOfTwenty(service: NationalCapService): Promise<NationalCapResult> {
  const { result } = await ask(service, indexXml(20));
  expect(inFlight()).toEqual([0, 1, 2, 3, 4, 5].map(docUrl));
  await fail(docUrl(0), refusal());
  await answerAll();
  return result;
}

let warnSpy: ReturnType<typeof vi.spyOn>;
let infoSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  pending = [];
  mockGet.mockReset();
  mockGet.mockImplementation(
    (url: string) =>
      new Promise((resolve, reject) => {
        pending.push({ url, resolve, reject });
      })
  );
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the refresh that is refused', () => {
  it('sends no seventh request after the first of six in flight is refused', async () => {
    const service = serviceFor();
    const { result } = await ask(service, indexXml(20));
    expect(inFlight()).toEqual([0, 1, 2, 3, 4, 5].map(docUrl));

    await fail(docUrl(0), refusal());
    expect(inFlight()).toEqual([1, 2, 3, 4, 5].map(docUrl));
    await answerAll();

    const read = await result;
    // Each of the six was asked for once, the refused one too.
    expect(documentCalls()).toEqual([0, 1, 2, 3, 4, 5].map(docUrl));
    // 1 refused and 14 never requested.
    expect(counts(read)).toEqual({ unavailable: 15, limited: 15, outcomes: outcomes(5, 15) });
    expect(read.warnings.map(w => w.identifier)).toEqual(['AR-1', 'AR-2', 'AR-3', 'AR-4', 'AR-5']);
  });

  it('a feed without the field asks for a refused document twice and goes on with the others', async () => {
    const service = serviceFor(NO_PAUSE);
    const { result } = await ask(service, indexXml(20));
    await fail(docUrl(0), refusal());
    await fail(docUrl(0), refusal());
    await answerAll();

    const read = await result;
    expect(calls(docUrl(0))).toBe(2);
    expect(new Set(documentCalls()).size).toBe(20);
    expect(counts(read)).toEqual({ unavailable: 1, limited: undefined, outcomes: outcomes(19, 1) });
    expect('limitedCount' in read).toBe(false);
  });

  it('the pause is read after the wait for the limiter, so a queued request is stopped too', async () => {
    // One request a second: all six are past the start of their request and wait for their turn.
    const service = serviceFor({ ...AR, requestsPerMinute: 60 });
    const { result } = await ask(service, indexXml(8));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(inFlight()).toEqual([docUrl(0)]);
    await fail(docUrl(0), refusal());
    await vi.advanceTimersByTimeAsync(20_000);

    expect(documentCalls()).toEqual([docUrl(0)]);
    expect(counts(await result)).toEqual({ unavailable: 8, limited: 8, outcomes: outcomes(0, 8) });
  });

  it('a 5xx and a timeout start no pause, and the 5xx has its one retry', async () => {
    const service = serviceFor();
    const { result } = await ask(service, indexXml(10));
    await fail(docUrl(0), httpError(503));
    await fail(docUrl(0), httpError(503));
    await fail(docUrl(1), { code: 'ECONNABORTED', message: 'timeout of 10000ms exceeded' });
    await answerAll();

    const read = await result;
    expect(calls(docUrl(0))).toBe(2);
    expect(calls(docUrl(1))).toBe(1);
    expect(new Set(documentCalls()).size).toBe(10);
    expect(counts(read)).toEqual({ unavailable: 2, limited: undefined, outcomes: outcomes(8, 2) });
    expect('limitedCount' in read).toBe(false);
  });

  it('a 5xx whose retry is refused starts the pause', async () => {
    const service = serviceFor();
    const { result } = await ask(service, indexXml(20));
    await fail(docUrl(0), httpError(503));
    await fail(docUrl(0), refusal());
    await answerAll();

    expect(calls(docUrl(0))).toBe(2);
    expect(documentCalls()).toHaveLength(7);
    expect(counts(await result)).toEqual({ unavailable: 15, limited: 15, outcomes: outcomes(5, 15) });
  });

  it('the retry of a 5xx is not sent during the pause', async () => {
    const service = serviceFor();
    const { result } = await ask(service, indexXml(6));
    await fail(docUrl(1), refusal());
    await fail(docUrl(0), httpError(503));
    await answerAll();

    expect(calls(docUrl(0))).toBe(1);
    expect(counts(await result)).toEqual({ unavailable: 2, limited: 2, outcomes: outcomes(4, 2) });
  });

  it('a caller whose budget ends gets the same counts, without the document still open', async () => {
    const service = serviceFor();
    const result = runWithToolBudget(10_000, () => service.getWarnings('ar'));
    await flush();
    await answer(INDEX_URL, indexXml(20));
    await fail(docUrl(0), refusal());
    for (const i of [2, 3, 4, 5]) await answer(docUrl(i));
    // Document 1 never answers.
    await vi.advanceTimersByTimeAsync(10_000);

    // 1 refused and 14 stopped are limited; the open one is unsettled, and unavailable all the same.
    expect(counts(await result)).toEqual({ unavailable: 16, limited: 15, outcomes: outcomes(4, 15, 1) });
    expect(documentCalls()).toHaveLength(6);
  });

  it('adds the count up over the language editions of a feed', async () => {
    const english = 'https://ssl.smn.gob.ar/CAP/EN.php';
    const service = serviceFor({
      ...AR,
      languageName: 'Spanish',
      languageFeeds: [
        { language: 'en', languageName: 'English', indexUrl: english, allowedPathPrefixes: ['/feeds/CAP/'] }
      ]
    });
    const result = service.getWarnings('ar');
    await flush();
    await answer(INDEX_URL, indexXml(2));
    await answer(english, indexXml(3, 100));
    await fail(docUrl(0), refusal());
    await fail(docUrl(100), refusal());
    await fail(docUrl(101), refusal());
    await answerAll();

    expect(counts(await result)).toEqual({ unavailable: 3, limited: 3, outcomes: outcomes(2, 3) });
  });
});

describe('a later question', () => {
  it('inside the pause: the index and no document is requested, and the loaded warnings are shown', async () => {
    const service = serviceFor();
    await refuseFirstOfTwenty(service);
    await vi.advanceTimersByTimeAsync(6 * MINUTE);

    const { result } = await ask(service, indexXml(20));
    const read = await result;

    expect(calls(INDEX_URL)).toBe(2);
    expect(documentCalls()).toHaveLength(6);
    expect(read.warnings.map(w => w.identifier)).toEqual(['AR-1', 'AR-2', 'AR-3', 'AR-4', 'AR-5']);
    expect(counts(read)).toEqual({ unavailable: 15, limited: 15, outcomes: outcomes(5, 15) });
  });

  it('a list from the cache carries the count too', async () => {
    const service = serviceFor();
    const first = await refuseFirstOfTwenty(service);
    await vi.advanceTimersByTimeAsync(MINUTE);
    const second = await service.getWarnings('ar');

    expect(calls(INDEX_URL)).toBe(1);
    expect(second).toEqual(first);
    expect(second.limitedCount).toBe(15);
  });

  /** Eight documents: 0 is refused at 0 s and 1 at 4 s, 2 to 5 load, and 6 and 7 are never requested. */
  async function refusedAtZeroAndFourSeconds(): Promise<NationalCapService> {
    const service = serviceFor();
    const { result } = await ask(service, indexXml(8));
    await fail(docUrl(0), refusal());
    await vi.advanceTimersByTimeAsync(4_000);
    await fail(docUrl(1), refusal());
    await answerAll();
    expect(counts(await result)).toEqual({ unavailable: 4, limited: 4, outcomes: outcomes(4, 4) });
    mockGet.mockClear();
    return service;
  }

  it.each([
    ['11 min 0 s', 11 * MINUTE],
    ['11 min 3.999 s', 11 * MINUTE + 3_999]
  ])('%s after the first of two refusals: still no document', async (_label, at) => {
    const service = await refusedAtZeroAndFourSeconds();
    await vi.advanceTimersByTimeAsync(at - 4_000);
    const { result } = await ask(service, indexXml(8));

    // Before the answer is awaited, so that a request that must not be there fails here and not by a timeout.
    expect(documentCalls()).toEqual([]);
    expect(counts(await result)).toEqual({ unavailable: 4, limited: 4, outcomes: outcomes(4, 4) });
  });

  it('11 min 4 s after the first, so 11 minutes after the last: only the missing ones, and the list is complete', async () => {
    const service = await refusedAtZeroAndFourSeconds();
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    const { result } = await ask(service, indexXml(8));
    await answerAll();

    const read = await result;
    expect(documentCalls()).toEqual([0, 1, 6, 7].map(docUrl));
    expect(counts(read)).toEqual({ unavailable: 0, limited: undefined, outcomes: outcomes(8, 0) });
    expect('limitedCount' in read).toBe(false);
  });

  it('a clock set back to before the refusal ends the pause', async () => {
    const service = serviceFor();
    await refuseFirstOfTwenty(service);
    vi.setSystemTime(new Date(START.getTime() - 60 * MINUTE));
    service.clearCache();
    const { result } = await ask(service, indexXml(3));
    await answerAll();

    expect(counts(await result)).toEqual({ unavailable: 0, limited: undefined, outcomes: outcomes(3, 0) });
  });

  it.each([
    ['set back 60 minutes, then forward into the old pause', -60, 1],
    ['past the pause, then set back into it', 12, 5]
  ])('an ended pause does not come back: clock %s', async (_name, first, second) => {
    const service = serviceFor();
    await refuseFirstOfTwenty(service);

    // New documents each time, so that none comes from the cache.
    vi.setSystemTime(new Date(START.getTime() + first * MINUTE));
    service.clearCache();
    const one = await ask(service, indexXml(3, 100));
    await answerAll();
    expect(counts(await one.result)).toEqual({ unavailable: 0, limited: undefined, outcomes: outcomes(3, 0) });

    vi.setSystemTime(new Date(START.getTime() + second * MINUTE));
    service.clearCache();
    const two = await ask(service, indexXml(3, 200));
    expect(inFlight()).toEqual([200, 201, 202].map(docUrl));
    // A new refusal starts a new pause.
    await fail(docUrl(200), refusal());
    await answerAll();
    expect(counts(await two.result)).toEqual({ unavailable: 1, limited: 1, outcomes: outcomes(2, 1) });
    service.clearCache();
    const three = await ask(service, indexXml(3, 300));
    expect(counts(await three.result)).toEqual({ unavailable: 3, limited: 3, outcomes: outcomes(0, 3) });
  });

  it('two questions at once during the pause share one index request and one answer', async () => {
    const service = serviceFor();
    await refuseFirstOfTwenty(service);
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    const one = service.getWarnings('ar');
    const two = service.getWarnings('ar');
    await flush();
    await answer(INDEX_URL, indexXml(20));

    expect(await two).toEqual(await one);
    expect((await one).limitedCount).toBe(15);
    expect(calls(INDEX_URL)).toBe(2);
  });

  it('holds with the cache off, where no document is kept', async () => {
    const wasEnabled = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = false;
    try {
      const service = serviceFor();
      await refuseFirstOfTwenty(service);
      const { result } = await ask(service, indexXml(20));

      expect(counts(await result)).toEqual({ unavailable: 20, limited: 20, outcomes: outcomes(0, 20) });
      expect(documentCalls()).toHaveLength(6);
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = wasEnabled;
    }
  });
});

describe('what starts no pause', () => {
  it('an index refused four times: the same error as before, and the next question requests documents', async () => {
    const service = serviceFor();
    const result = service.getWarnings('ar');
    const settled = result.then(() => 'resolved', (error: unknown) => (error as Error).message);
    await flush();
    for (let attempt = 0; attempt < 4; attempt++) {
      await fail(INDEX_URL, refusal());
      await vi.advanceTimersByTimeAsync(8_000);
    }
    expect(await settled).toBe('SMN Argentina alert feed rate limit exceeded');
    expect(calls(INDEX_URL)).toBe(4);

    const next = await ask(service, indexXml(3));
    await answerAll();
    expect(counts(await next.result)).toEqual({ unavailable: 0, limited: undefined, outcomes: outcomes(3, 0) });
  });

  it.each([0, -11, NaN, Infinity])('a pause of %s minutes is no pause', async minutes => {
    const service = serviceFor({ ...AR, documentRefusalPauseMinutes: minutes });
    const { result } = await ask(service, indexXml(8));
    await fail(docUrl(0), refusal());
    await fail(docUrl(0), refusal());
    await answerAll();

    expect(counts(await result)).toEqual({ unavailable: 1, limited: undefined, outcomes: outcomes(7, 1) });
  });

  it("a proxy's 429 on a document is a connection failure, not a refusal by SMN", async () => {
    const service = serviceFor();
    const { result } = await ask(service, indexXml(20));
    await fail(docUrl(0), httpError(429, 'Proxy refused CONNECT', false));
    await answerAll();

    const read = await result;
    expect(calls(docUrl(0))).toBe(1);
    expect(new Set(documentCalls()).size).toBe(20);
    expect(counts(read)).toEqual({ unavailable: 1, limited: undefined, outcomes: outcomes(19, 1) });
    expect(warnSpy).toHaveBeenCalledWith('National CAP document unavailable', {
      country: 'ar',
      reason: 'Unable to connect to the SMN Argentina alert feed'
    });
  });

  it('the same 429 over an encrypted socket is a refusal by SMN', async () => {
    const service = serviceFor();
    const { result } = await ask(service, indexXml(20));
    await fail(docUrl(0), httpError(429, 'Proxy refused CONNECT', true));
    await answerAll();

    expect(counts(await result)).toEqual({ unavailable: 15, limited: 15, outcomes: outcomes(5, 15) });
  });
});

describe('a linked polygon obeys the same rule', () => {
  async function refusePolygonOfThree(error: unknown): Promise<NationalCapResult> {
    const service = serviceFor(LINKED);
    const { result } = await ask(service, indexXml(3));
    for (const i of [0, 1, 2]) await answer(docUrl(i));
    await fail(polyUrl(0), error);
    await answerAll();
    return result;
  }

  it('a refused polygon is not retried and the others are not requested; none is in limitedCount', async () => {
    const read = await refusePolygonOfThree(refusal());

    expect(documentCalls().filter(url => url.includes('/poligonos/'))).toEqual([polyUrl(0)]);
    expect(read.polygonUnavailableCount).toBe(3);
    expect(counts(read)).toEqual({ unavailable: 0, limited: undefined, outcomes: outcomes(3, 0) });
  });

  it("a proxy's refusal of a polygon does not stop the others", async () => {
    const read = await refusePolygonOfThree(httpError(429, 'Proxy refused CONNECT', false));

    expect(documentCalls().filter(url => url.includes('/poligonos/'))).toEqual([0, 1, 2].map(polyUrl));
    expect(read.polygonUnavailableCount).toBe(1);
  });
});

describe('the log', () => {
  it('has one line for the stopped documents, and no URL or text from SMN', async () => {
    await refuseFirstOfTwenty(serviceFor());

    const lines = warnSpy.mock.calls as unknown as Array<[string, Record<string, unknown>]>;
    expect(lines).toEqual([
      ['National CAP document unavailable', { country: 'ar', reason: 'SMN Argentina alert feed rate limit exceeded' }],
      [PAUSE_WARN, { country: 'ar', count: 14, reason: 'document-refusal-pause', securityEvent: true }]
    ]);
    const all = JSON.stringify([...warnSpy.mock.calls, ...infoSpy.mock.calls]);
    expect(all).not.toContain('http');
    expect(all).not.toContain('Demasiadas');
    expect(all).not.toContain('180');
  });
});
