/**
 * `NOAAService.getAlerts` and a 200 whose body is damaged (plan-alert-damaged-input T1).
 *
 * A body with no `features` array is a failure with a fixed text, and a list with an entry that cannot be
 * read comes back whole. Neither may stay in the cache: for five minutes it would answer in place of a
 * sound list with a warning in it. Every row drives the real service through a stub adapter, so the
 * interceptor and the retry ladder run (G70), and each body has a service of its own (G166).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosInstance } from 'axios';
// axios's own unsafe subpath export, as in the stub adapter helper
import settle from 'axios/unsafe/core/settle.js';
import { NOAAService, NwsAlertsPointOutOfBoundsError } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { stubAdapter } from '../helpers/stubAdapter.js';

const FIXED_TEXT = 'NWS answered, but its alert list could not be read. This is not an all-clear.';
const KANSAS_CITY = { lat: 39.0997, lon: -94.5786 };
const refusalBody: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-out-of-bounds-400.json', import.meta.url), 'utf8')
);

const TORNADO = {
  properties: {
    event: 'Tornado Warning',
    severity: 'Extreme',
    urgency: 'Immediate',
    certainty: 'Observed',
    effective: '2026-12-26T12:00:00-06:00',
    expires: '2026-12-26T13:00:00-06:00'
  }
};
const SOUND = { type: 'FeatureCollection', features: [TORNADO] };

const NO_LIST: Array<[string, unknown]> = [
  ['an object with a title', { title: 'SENTINEL-BODY' }],
  ['features {}', { features: {} }],
  ['features null', { features: null }],
  ['a page of HTML', '<html>SENTINEL-BODY</html>'],
  ['null', null],
  ['an empty body', ''],
  ['an array', []]
];
const DAMAGED: Array<[string, unknown]> = [
  ['null', null],
  ['a string', 'SENTINEL-BODY'],
  ['a number', 7],
  ['no properties', {}],
  ['properties null', { properties: null }],
  ['properties []', { properties: [] }],
  ['properties a string', { properties: 'SENTINEL-BODY' }]
];

const cacheWas = CacheConfig.enabled;
const setCache = (enabled: boolean): void => {
  (CacheConfig as { enabled: boolean }).enabled = enabled;
};
const clientOf = (svc: NOAAService): AxiosInstance => (svc as unknown as { client: AxiosInstance }).client;

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

let info: MockInstance<typeof logger.info>;
let warn: MockInstance<typeof logger.warn>;
let error: MockInstance<typeof logger.error>;

beforeEach(() => {
  setCache(true);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  setCache(cacheWas);
  vi.restoreAllMocks();
});

describe('a body that is no alert list', () => {
  const modes = [true, false].flatMap(cache => [true, false].map(active => ({ cache, active })));
  it.each(NO_LIST.flatMap(([name, body]) => modes.map(mode => ({ name, body, ...mode }))))(
    '$name (cache $cache, active $active): the fixed text, one request, one log line, nothing kept',
    async ({ body, cache, active }) => {
      setCache(cache);
      const svc = new NOAAService();
      const requests = stubAdapter(clientOf(svc), { status: 200, data: body });
      const failure = await caught(svc.getAlerts(KANSAS_CITY.lat, KANSAS_CITY.lon, active));
      expect(failure).toBeInstanceOf(ServiceUnavailableError);
      expect((failure as ServiceUnavailableError).userMessage).toBe(FIXED_TEXT);
      expect(wasLogged(failure)).toBe(true);
      expect(requests).toHaveLength(1);
      expect(warn.mock.calls).toEqual([
        [
          'NWS answered an alerts request with no alert list; not cached',
          { service: 'NOAA', entries: null, securityEvent: true }
        ]
      ]);
      expect(info).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(svc.getCacheStats().size).toBe(0);
    }
  );

  it.each(NO_LIST)('%s, then a sound list: the warning, and only that list is kept', async (_name, body) => {
    const svc = new NOAAService();
    stubAdapter(clientOf(svc), { status: 200, data: body });
    await caught(svc.getAlerts(KANSAS_CITY.lat, KANSAS_CITY.lon));
    const second = stubAdapter(clientOf(svc), { status: 200, data: SOUND });
    expect(await svc.getAlerts(KANSAS_CITY.lat, KANSAS_CITY.lon)).toEqual(SOUND);
    expect(second).toHaveLength(1);
    expect(await svc.getAlerts(KANSAS_CITY.lat, KANSAS_CITY.lon)).toEqual(SOUND);
    expect(second).toHaveLength(1);
  });
});

describe('a list with an entry that cannot be read', () => {
  const rows = DAMAGED.flatMap(([name, entry]) => [
    { name: `${name}, first`, features: [entry, TORNADO] },
    { name: `${name}, last`, features: [TORNADO, entry] }
  ]);
  it.each(rows)('$name: returned whole, one warn with counts, not kept', async ({ features }) => {
    const svc = new NOAAService();
    const requests = stubAdapter(clientOf(svc), { status: 200, data: { features } });
    expect(await svc.getAlerts(KANSAS_CITY.lat, KANSAS_CITY.lon)).toEqual({ features });
    expect(warn.mock.calls).toEqual([
      [
        'NWS alert list has entries that cannot be read; not cached',
        { service: 'NOAA', entries: 2, unreadable: 1, securityEvent: true }
      ]
    ]);
    expect(svc.getCacheStats().size).toBe(0);
    await svc.getAlerts(KANSAS_CITY.lat, KANSAS_CITY.lon);
    expect(requests).toHaveLength(2);
  });

  it.each([
    ['an empty list', []],
    ['an entry with empty properties', [{ properties: {} }]]
  ])('%s is sound: kept, no log line', async (_name, features) => {
    const svc = new NOAAService();
    const requests = stubAdapter(clientOf(svc), { status: 200, data: { features } });
    await svc.getAlerts(KANSAS_CITY.lat, KANSAS_CITY.lon);
    expect(await svc.getAlerts(KANSAS_CITY.lat, KANSAS_CITY.lon)).toEqual({ features });
    expect(requests).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('an out-of-bounds refusal that overlaps a damaged list', () => {
  const DAMAGED_LIST = { features: [null, TORNADO] };

  /** A service with two requests under way; `release` gives each its answer, in the order of the calls. */
  async function twoRequests() {
    const svc = new NOAAService();
    const answers: Array<(status: number, data: unknown) => void> = [];
    clientOf(svc).defaults.adapter = config =>
      new Promise((resolve, reject) => {
        answers.push((status, data) =>
          settle(resolve, reject, { status, statusText: '', headers: {}, data, config, request: {} })
        );
      });
    const ask = () => svc.getAlerts(KANSAS_CITY.lat, KANSAS_CITY.lon);
    const first = ask().catch((e: unknown) => e);
    const second = ask().catch((e: unknown) => e);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    return { ask, answers, first, second };
  }

  it('the refusal first: the damaged list ends it, and the next call asks again', async () => {
    const { ask, answers, first, second } = await twoRequests();
    answers[0](400, refusalBody);
    expect(await first).toBeInstanceOf(NwsAlertsPointOutOfBoundsError);
    answers[1](200, DAMAGED_LIST);
    expect(await second).toEqual(DAMAGED_LIST);
    const next = ask();
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[2](200, SOUND);
    expect(await next).toEqual(SOUND);
  });

  it('the damaged list first: the refusal is not kept, and the next call asks again', async () => {
    const { ask, answers, first, second } = await twoRequests();
    answers[0](200, DAMAGED_LIST);
    expect(await first).toEqual(DAMAGED_LIST);
    answers[1](400, refusalBody);
    expect(await second).toBeInstanceOf(NwsAlertsPointOutOfBoundsError);
    const next = ask();
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers[2](200, SOUND);
    expect(await next).toEqual(SOUND);
  });

  it('a sound list that is kept stays when a damaged one follows it', async () => {
    const { ask, answers, first, second } = await twoRequests();
    answers[0](200, SOUND);
    await first;
    answers[1](200, { features: [null] });
    await second;
    expect(await ask()).toEqual(SOUND);
    expect(answers).toHaveLength(2);
  });
});
