/**
 * The joins of the services that log in the caller's catch, moved onto `sharedPull` (plan
 * `shared-pull-budget`, T3): CO-OPS, Environment Agency, JMA and MET Norway.
 *
 * Per site: (1) parity — a caller whose budget is spent at entry gets exactly what the site gives
 * today when its request times out (class, text, logged mark, logger calls, `operation` field),
 * with no request; (2) expired wait — a caller whose budget ends while a shared pull is in flight
 * gets the parity error, and a joiner with time left gets the pull's later answer from the one
 * request; (3) post-processing — the JMA index and MET Norway joiners get the unwrapped value.
 *
 * Fake timers (G133): each service is built before `vi.useFakeTimers()`, time moves only through
 * `advanceTimersByTimeAsync`, and the budget and service clocks are the faked `Date` (G155).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: { create: () => ({ get: (...args: unknown[]) => mockGet(...args) }) }
}));

import { CoopsService } from '../../src/services/coops.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import { JmaService, JMA_INDEX_URL } from '../../src/services/jma.js';
import { MetnoService } from '../../src/services/metno.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const clock = { now: () => Date.now() };
const fixture = (n: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8'));

const BEGIN = Date.UTC(2026, 10, 29, 5);
const DOC_URL = 'https://www.data.jma.go.jp/developer/xml/data/20260903042854_0_VPWW53_180000.xml';
const INDEX_XML = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>x</title><updated>2026-09-03T13:29:22+09:00</updated><entry><title>t</title><id>${DOC_URL}</id><updated>2026-09-03T04:30:00Z</updated><link type="application/xml" href="${DOC_URL}"/></entry></feed>`;
const DOC_XML = `<Report xmlns="http://xml.kishou.go.jp/jmaxml1/"><Control><Title>t</Title><PublishingOffice>Test Office</PublishingOffice></Control><Head xmlns="http://xml.kishou.go.jp/jmaxml1/informationBasis1/"><Title>T</Title><ReportDateTime>2026-09-03T13:28:00+09:00</ReportDateTime><InfoType>発表</InfoType></Head><Body><Warning type="気象警報・注意報（一次細分区域等）"><Item><Kind><Name>大雨注意報</Name><Code>10</Code><Status>継続</Status></Kind><Area><Name>エリア</Name><Code>999999</Code></Area></Item></Warning></Body></Report>`;

function metnoBody(): unknown {
  const start = Date.parse('2026-09-11T00:00:00Z');
  const iso = (h: number): string => new Date(start + h * 3_600_000).toISOString().replace('.000Z', 'Z');
  const timeseries: unknown[] = [];
  const entry = (h: number, step: 1 | 6 | 0): void => {
    const data: Record<string, unknown> = {
      instant: { details: { air_temperature: 10 + (h % 24), wind_speed: 3, wind_from_direction: 200 } }
    };
    const details = {
      air_temperature_max: 12,
      air_temperature_min: 8,
      precipitation_amount: 0.2,
      probability_of_precipitation: 10
    };
    if (step === 1) {
      data.next_1_hours = { summary: { symbol_code: 'clearsky_day' }, details: { precipitation_amount: 0 } };
      data.next_6_hours = { summary: { symbol_code: 'clearsky_day' }, details };
    } else if (step === 6) {
      data.next_6_hours = { summary: { symbol_code: 'cloudy' }, details };
    }
    timeseries.push({ time: iso(h), data });
  };
  let h = 0;
  for (; h <= 48; h++) entry(h, 1);
  while (h % 6 !== 0) h++;
  for (; h < 96; h += 6) entry(h, 6);
  entry(h, 0);
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [10.7522, 59.9139] },
    properties: { meta: { updated_at: iso(0) }, timeseries }
  };
}

type Reply = { status: number; data: unknown; headers: Record<string, string> };
const ok = (data: unknown): Reply => ({ status: 200, data, headers: {} });

interface Site {
  name: string;
  /** The fixed timeout text the site gives today. */
  message: string;
  make: () => unknown;
  call: (service: unknown) => Promise<unknown>;
  /** Answer for the URL the site's pull requests; `other` for any other URL the call also reads. */
  reply: () => Reply;
  /** Does this request URL belong to the pull under test? */
  isTarget?: (url: string) => boolean;
  /** The Error slot's `operation` field, where the site logs one. */
  operation?: string;
}

const SITES: Site[] = [
  {
    name: 'coops getTideStations',
    message: 'CO-OPS request timed out',
    make: () => new CoopsService(),
    call: s => (s as CoopsService).getTideStations(),
    reply: () => ok(fixture('coops-stations-tidepredictions.json'))
  },
  {
    name: 'coops getTidePredictions',
    message: 'CO-OPS request timed out',
    make: () => new CoopsService(),
    call: s => (s as CoopsService).getTidePredictions('8443970', BEGIN),
    reply: () => ok(fixture('coops-predictions-boston-hilo.json'))
  },
  {
    name: 'coops getLatestWaterLevel',
    message: 'CO-OPS request timed out',
    make: () => new CoopsService(),
    call: s => (s as CoopsService).getLatestWaterLevel('8443970', 'MLLW'),
    reply: () => ok(fixture('coops-water-level-boston-mllw.json'))
  },
  {
    name: 'environmentAgency getStationsNear',
    message: 'Environment Agency flood-monitoring request timed out',
    make: () => new EnvironmentAgencyService(),
    call: s => (s as EnvironmentAgencyService).getStationsNear(53.96, -1.08, 25),
    reply: () => ok(fixture('ea-stations-york.json')),
    operation: 'getStationsNear'
  },
  {
    name: 'environmentAgency getLatestLevelReadings',
    message: 'Environment Agency flood-monitoring request timed out',
    make: () => new EnvironmentAgencyService(),
    call: s => (s as EnvironmentAgencyService).getLatestLevelReadings(),
    reply: () => ok({ items: [{ measure: 'm1', dateTime: '2026-09-02T19:15:00Z', value: 0.5 }] }),
    operation: 'getLatestLevelReadings'
  },
  {
    name: 'environmentAgency getStationDetail',
    message: 'Environment Agency flood-monitoring request timed out',
    make: () => new EnvironmentAgencyService(),
    call: s => (s as EnvironmentAgencyService).getStationDetail('L2402'),
    reply: () => ok(fixture('ea-station-L2402.json')),
    operation: 'getStationDetail'
  },
  {
    name: 'jma getIndex (via getWarnings)',
    message: 'JMA alert index request timed out',
    make: () => new JmaService({ now: () => Date.now() }),
    call: s => (s as JmaService).getWarnings('180000'),
    reply: () => ok(INDEX_XML),
    isTarget: url => url === JMA_INDEX_URL,
    operation: 'index'
  },
  {
    name: 'jma getDocument',
    message: 'JMA warning document request timed out',
    make: () => new JmaService({ now: () => Date.now() }),
    call: s => (s as unknown as { getDocument(u: string): Promise<unknown> }).getDocument(DOC_URL),
    reply: () => ok(DOC_XML),
    isTarget: url => url === DOC_URL,
    operation: 'document'
  },
  {
    name: 'metno getForecast',
    message: 'MET Norway forecast request timed out',
    make: () => new MetnoService({ now: () => Date.now() }),
    call: s => (s as MetnoService).getForecast(59.9139, 10.7522, 'Europe/Oslo'),
    reply: () => ({ status: 200, data: metnoBody(), headers: { 'last-modified': 'Fri, 11 Sep 2026 00:00:00 GMT' } }),
    operation: 'forecast'
  },
  {
    name: 'environmentAgency getFloodWarnings',
    message: 'Environment Agency flood-monitoring request timed out',
    make: () => new EnvironmentAgencyService(),
    call: s => (s as EnvironmentAgencyService).getFloodWarnings(51.638, -2.159),
    reply: () => ok(fixture('ea-floods-tetbury-20261204.json')),
    operation: 'getFloodWarnings'
  }
];

/** What the site gives today when its request times out: no budget, an axios-like rejection. */
function timeoutRejection(): Error {
  return Object.assign(new Error('timeout of 30000ms exceeded'), {
    code: 'ECONNABORTED',
    isAxiosError: true
  });
}

interface Outcome {
  ctor: unknown;
  message: string;
  logged: boolean;
  warn: unknown[][];
  error: unknown[][];
}

async function captureFailure(run: () => Promise<unknown>): Promise<Outcome> {
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
  const caught = await run().then(
    () => undefined,
    (e: unknown) => e
  );
  expect(caught).toBeInstanceOf(Error);
  const err = caught as Error;
  return {
    ctor: err.constructor,
    message: err.message,
    logged: wasLogged(err),
    warn: vi.mocked(logger.warn).mock.calls.map(c => [...c]),
    error: vi.mocked(logger.error).mock.calls.map(c => [...c])
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Every URL answers at once, except the one under test, which answers `hang`. */
function routeUpstream(site: Site, hang: Promise<Reply>): void {
  mockGet.mockImplementation((url: string) => {
    if (site.isTarget === undefined || site.isTarget(url)) return hang;
    if (url === JMA_INDEX_URL) return Promise.resolve(ok(INDEX_XML));
    if (url === DOC_URL) return Promise.resolve(ok(DOC_XML));
    return Promise.reject(new Error(`unexpected fetch in test: ${url}`));
  });
}

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(SITES)('$name', site => {
  it('(1) parity: a spent budget answers as the request timeout does, with no request', async () => {
    mockGet.mockRejectedValue(timeoutRejection());
    const reference = await captureFailure(() => site.call(site.make()));
    expect(reference.message).toBe(site.message);
    if (site.operation === 'getFloodWarnings') expect(reference.logged).toBe(true);
    expect(reference.warn.length + reference.error.length).toBeGreaterThan(0);
    if (site.operation !== undefined) {
      expect(JSON.stringify([...reference.warn, ...reference.error])).toContain(
        `"operation":"${site.operation}"`
      );
    }
    expect(mockGet).toHaveBeenCalledTimes(1);

    mockGet.mockClear();
    const subject = await captureFailure(() =>
      runWithToolBudget(0, () => site.call(site.make()))
    );
    expect(subject.ctor).toBe(reference.ctor);
    expect(subject.message).toBe(reference.message);
    expect(subject.logged).toBe(reference.logged);
    expect(subject.warn).toEqual(reference.warn);
    expect(subject.error).toEqual(reference.error);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('(2) expired wait: the caller times out, a joiner with time left gets the answer', async () => {
    mockGet.mockRejectedValue(timeoutRejection());
    const reference = await captureFailure(() => site.call(site.make()));

    mockGet.mockReset();
    routeUpstream(site, Promise.resolve(site.reply()));
    const expected = await site.call(site.make());

    mockGet.mockReset();
    const upstream = deferred<Reply>();
    routeUpstream(site, upstream.promise);
    const service = site.make(); // before fake timers (G133)
    vi.useFakeTimers();

    const first = runWithToolBudget(1_000, () => site.call(service), clock).then(
      v => ({ v }),
      (e: unknown) => ({ e })
    );
    const second = runWithToolBudget(55_000, () => site.call(service), clock);
    const secondSettled = vi.fn();
    void second.then(secondSettled, secondSettled);

    vi.mocked(logger.warn).mockClear();
    vi.mocked(logger.error).mockClear();
    await vi.advanceTimersByTimeAsync(1_000);
    const firstResult = await first;
    expect('e' in firstResult).toBe(true);
    const err = (firstResult as { e: Error }).e;
    expect(err.constructor).toBe(reference.ctor);
    expect(err.message).toBe(reference.message);
    if (site.operation === 'getFloodWarnings') expect(reference.logged).toBe(true);
    expect(wasLogged(err)).toBe(reference.logged);
    expect(vi.mocked(logger.warn).mock.calls.map(c => [...c])).toEqual(reference.warn);
    expect(vi.mocked(logger.error).mock.calls.map(c => [...c])).toEqual(reference.error);
    expect(secondSettled).not.toHaveBeenCalled();

    upstream.resolve(site.reply());
    await expect(second).resolves.toEqual(expected);
    const targetCalls = mockGet.mock.calls.filter(
      c => site.isTarget === undefined || site.isTarget(c[0] as string)
    );
    expect(targetCalls).toHaveLength(1);
  });
});

describe('post-processing: jma getIndex and metno unwrap the cached wrapper for a joiner', () => {
  it('jma: the joiner gets the same value as the originator, from one index request', async () => {
    const upstream = deferred<Reply>();
    routeUpstream(SITES[6], upstream.promise);
    const service = new JmaService({ now: () => Date.now() });
    const a = service.getWarnings('180000');
    const b = runWithToolBudget(55_000, () => service.getWarnings('180000'));
    upstream.resolve(ok(INDEX_XML));
    const [va, vb] = await Promise.all([a, b]);
    expect(vb).toEqual(va);
    expect(vb).toHaveProperty('documentUrl', DOC_URL);
    expect(mockGet.mock.calls.filter(c => c[0] === JMA_INDEX_URL)).toHaveLength(1);
  });

  it('metno: the joiner gets the same aggregate as the originator, from one request', async () => {
    const upstream = deferred<Reply>();
    mockGet.mockReturnValue(upstream.promise);
    const service = new MetnoService({ now: () => Date.now() });
    const a = service.getForecast(59.9139, 10.7522, 'Europe/Oslo');
    const b = runWithToolBudget(55_000, () => service.getForecast(59.9139, 10.7522, 'Europe/Oslo'));
    upstream.resolve(SITES[8].reply());
    const [va, vb] = await Promise.all([a, b]);
    expect(vb).toEqual(va);
    expect(vb).not.toHaveProperty('result');
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
