/**
 * get_current_conditions (NOAA path) when the newest report names rain or snow and gives no amount:
 * the amounts of the station's last hourly report, each with the time its period ended.
 *
 * The real `NOAAService` sits behind a routed adapter wrapped in `withRequestDeadline`, so the 2 s
 * limit and the retry count are the real ones (G70). It is built before the fake timers (G133), the
 * clock and `performance.now` move together (G155), and no test opens a socket.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError } from 'axios';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { textOf } from '../helpers/toolResult.js';

/** Burlington, Vermont. */
const POINT = { latitude: 44.4759, longitude: -73.2121 };
/** 10:32 PM EST on 24 December. */
const NOW = '2026-12-25T03:32:00Z';
const HEADING = '## Recent Precipitation';
const LIST_URL = '/stations/KAAA/observations?limit=20';

type Json = Record<string, unknown>;
const quantity = (unitCode: string, value: unknown): Json => ({ unitCode: `wmoUnit:${unitCode}`, value });
const mm = (value: unknown): Json => quantity('mm', value);

const report = (timestamp: string, extra: Json = {}, id = 'KAAA'): { properties: Json } => ({
  properties: {
    station: `https://api.weather.gov/stations/${id}`,
    timestamp,
    textDescription: 'Light Rain',
    temperature: quantity('degC', 5),
    dewpoint: quantity('degC', 4),
    windSpeed: quantity('km_h-1', 10),
    barometricPressure: quantity('Pa', 101500),
    ...extra,
  },
});
const listOf = (...features: unknown[]): Json => ({ type: 'FeatureCollection', features });

const LATEST = report('2026-12-25T03:30:00+00:00');
const HOURLY = report('2026-12-25T02:54:00+00:00', { precipitationLastHour: mm(3.6) });

type Answer = { body: unknown; afterMs?: number } | { status: number } | 'hang';

let noaa: NOAAService;
let requests: string[];
let answers: Record<string, Answer>;

const inner: AxiosAdapter = async config => {
  const url = config.url ?? '';
  requests.push(url);
  const answer = answers[url.startsWith('/points/') ? 'points' : url];
  if (answer === undefined) throw new Error(`unrouted request ${url}`);
  if (answer === 'hang') return new Promise<AxiosResponse>(() => {});
  if ('status' in answer) {
    const response = { status: answer.status, statusText: '', headers: {}, config, data: {} } as AxiosResponse;
    throw new AxiosError('failed', 'ERR_BAD_RESPONSE', config as InternalAxiosRequestConfig, undefined, response);
  }
  if (answer.afterMs !== undefined) await new Promise(resolve => setTimeout(resolve, answer.afterMs));
  return { status: 200, statusText: 'OK', headers: {}, config, data: answer.body } as AxiosResponse;
};

const station = (id: string): Json => ({
  geometry: { type: 'Point', coordinates: [POINT.longitude, POINT.latitude] },
  properties: { stationIdentifier: id, name: `${id} Field`, timeZone: 'America/New_York' },
});

/** The answers of a call: KAAA is the nearest station. */
function world(latest: unknown, list?: Answer): void {
  answers = {
    points: { body: { properties: { gridId: 'XYZ', gridX: 1, gridY: 1, cwa: 'BTV' } } },
    '/gridpoints/XYZ/1,1/stations': { body: listOf(station('KAAA'), station('KBBB')) },
    '/stations/KAAA/observations/latest': { body: latest },
    ...(list === undefined ? {} : { [LIST_URL]: list }),
  };
}

async function call(
  args: Json = {},
  handler: typeof handleGetCurrentConditions | typeof handleGetWeatherSummary = handleGetCurrentConditions
): Promise<string> {
  const result = await handler(
    { ...POINT, units: 'imperial', source: 'noaa', ...args },
    noaa,
    {} as unknown as OpenMeteoService,
    { isAvailable: () => false } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return textOf(result);
}

/** The heading and every line under it up to the credit, or an empty list. */
function section(text: string): string[] {
  const lines = text.split('\n');
  const start = lines.indexOf(HEADING);
  if (start === -1) return [];
  const end = lines.indexOf('---', start);
  expect(end).toBeGreaterThan(start);
  return lines.slice(start, end - 1);
}

const note = (age: string): string =>
  `*From the station's last hourly report (${age}), because the report above gives no amounts. Rain or snow after that time is not counted.*`;

/** The answer for a report that names no rain, with its text put back: what a call gave before. */
async function answerWithoutSection(): Promise<string> {
  const other = new NOAAService();
  const saved = noaa;
  noaa = other;
  installAdapter();
  world(report('2026-12-25T03:30:00+00:00', { textDescription: 'Cloudy' }));
  const text = await call();
  noaa = saved;
  requests = [];
  return text.replace('**Conditions:** Cloudy', '**Conditions:** Light Rain');
}

function installAdapter(): void {
  const { client } = noaa as unknown as { client: { defaults: { adapter: unknown } } };
  client.defaults.adapter = withRequestDeadline(inner);
}

beforeEach(() => {
  noaa = new NOAAService();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(NOW));
  vi.spyOn(performance, 'now').mockImplementation(() => 1_000 + (Date.now() - Date.parse(NOW)));
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  vi.spyOn(logger, 'error').mockImplementation(() => {});
  requests = [];
  installAdapter();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const lookupFailures = (): unknown[][] =>
  vi.mocked(logger.info).mock.calls.filter(([message]) => message === 'NOAA hourly precipitation lookup failed');

describe('the section from the last hourly report', () => {
  it.each([
    ['imperial', '12h', '0.14 in', 'Dec 24, 2026, 9:54 PM EST'],
    ['metric', '12h', '3.6 mm', 'Dec 24, 2026, 9:54 PM EST'],
    ['imperial', '24h', '0.14 in', 'Dec 24, 2026, 21:54 EST'],
    ['metric', '24h', '3.6 mm', 'Dec 24, 2026, 21:54 EST'],
  ])('%s, %s: names the amount and the time its hour ended', async (units, time_format, amount, end) => {
    world(LATEST, { body: listOf(LATEST, HOURLY) });
    expect(section(await call({ units, time_format }))).toEqual([
      HEADING, `**Hour to ${end}:** ${amount}`, '', note('38 minutes ago'),
    ]);
    expect(requests.filter(url => url.includes('?limit='))).toEqual([LIST_URL]);
  });

  it('prints the 3 and 6 hours of the same report, and none of another', async () => {
    const full = report('2026-12-25T02:54:00+00:00', {
      precipitationLastHour: mm(0), precipitationLast3Hours: mm(5), precipitationLast6Hours: mm(14),
    });
    const older = report('2026-12-25T01:54:00+00:00', { precipitationLastHour: mm(20), precipitationLast3Hours: mm(30) });
    world(LATEST, { body: listOf(LATEST, full, older) });
    const end = 'Dec 24, 2026, 9:54 PM EST';
    expect(section(await call())).toEqual([
      HEADING, `**Hour to ${end}:** trace`, `**3 hours to ${end}:** 0.20 in`, `**6 hours to ${end}:** 0.55 in`,
      '', note('38 minutes ago'),
    ]);
  });

  it('names the day before just after local midnight', async () => {
    vi.setSystemTime(new Date('2026-12-25T05:12:00Z'));
    world(report('2026-12-25T05:10:00+00:00'), {
      body: listOf(report('2026-12-25T04:54:00+00:00', { precipitationLastHour: mm(3.6) })),
    });
    const text = await call();
    expect(text).toContain('**Time:** Dec 25, 2026, 12:10 AM EST');
    expect(section(text)[1]).toBe('**Hour to Dec 24, 2026, 11:54 PM EST:** 0.14 in');
  });

  it('stands once in a summary', async () => {
    world(LATEST, { body: listOf(HOURLY) });
    const text = await call({ include: ['current'], source: undefined }, handleGetWeatherSummary);
    expect(text.split(HEADING)).toHaveLength(2);
    expect(text).toContain('**Hour to Dec 24, 2026, 9:54 PM EST:** 0.14 in');
  });

  it('asks the station that is shown, not the nearest one that was skipped', async () => {
    world({});
    answers['/stations/KAAA/observations/latest'] = { status: 404 };
    answers['/stations/KBBB/observations/latest'] = { body: report('2026-12-25T03:30:00+00:00', {}, 'KBBB') };
    answers['/stations/KBBB/observations?limit=20'] = {
      body: listOf(report('2026-12-25T02:54:00+00:00', { precipitationLastHour: mm(3.6) }, 'KBBB')),
    };
    expect(section(await call())).toHaveLength(4);
    expect(requests.filter(url => url.includes('?limit='))).toEqual(['/stations/KBBB/observations?limit=20']);
  });

  it.each([['KAAA', 4], ['KZZZ', 0]])('an office station with a row of %s gives %i lines', async (id, lines) => {
    world(LATEST, { body: listOf(report('2026-12-25T02:54:00+00:00', { precipitationLastHour: mm(3.6) }, id)) });
    answers['/gridpoints/XYZ/1,1/stations'] = { body: listOf() };
    vi.spyOn(noaa, 'getOfficeStations').mockResolvedValue({
      stations: [station('KAAA')] as unknown as Awaited<ReturnType<NOAAService['getOfficeStations']>>['stations'],
      failed: false,
    });
    const text = await call();
    expect(text).toContain('**Conditions:** Light Rain');
    expect(requests).toContain(LIST_URL);
    expect(section(text)).toHaveLength(lines);
  });
});

describe('no request', () => {
  it('for an hourly report whose own amount is damaged', async () => {
    world(report('2026-12-25T02:54:00+00:00', { precipitationLastHour: mm('3.6') }), { body: listOf(HOURLY) });
    expect(section(await call())).toEqual([]);
    expect(requests).not.toContain(LIST_URL);
  });

  it('for a report that names no rain or snow', async () => {
    world(report('2026-12-25T03:30:00+00:00', { textDescription: 'Cloudy' }), { body: listOf(HOURLY) });
    expect(section(await call())).toEqual([]);
    expect(requests).not.toContain(LIST_URL);
  });

  it('for a report with an amount of its own', async () => {
    world(report('2026-12-25T03:30:00+00:00', { precipitationLast3Hours: mm(5) }), { body: listOf(HOURLY) });
    expect(section(await call())).toEqual([HEADING, '**Last 3 Hours:** 0.20 in']);
    expect(requests).not.toContain(LIST_URL);
  });
});

describe('no amount found: the answer is the one without the section', () => {
  it.each<[string, Answer, number]>([
    ['the request answers 503', { status: 503 }, 1],
    ['the request answers 404', { status: 404 }, 1],
    ['the list has no features', { body: {} }, 1],
    ['the body is null', { body: null }, 1],
    ['the list is empty', { body: listOf() }, 0],
    ['the hourly report has no value', { body: listOf(report('2026-12-25T02:54:00+00:00', { precipitationLastHour: mm(null) })) }, 0],
  ])('%s', async (_name, list, logged) => {
    const plain = await answerWithoutSection();
    world(LATEST, list);
    expect(await call()).toBe(plain);
    // One attempt, whatever the service's own retry count is
    expect(requests.filter(url => url === LIST_URL)).toHaveLength(1);
    expect(lookupFailures()).toHaveLength(logged);
    if (logged > 0) {
      expect(lookupFailures()[0][1]).toEqual(expect.objectContaining({ station: 'KAAA', name: expect.any(String) }));
      expect(lookupFailures()[0][1]).not.toHaveProperty('message');
    }
  });

  it('the request hangs: the answer comes at 2 s', async () => {
    const plain = await answerWithoutSection();
    world(LATEST, 'hang');
    let text: string | undefined;
    void runWithToolBudget(55_000, () => call()).then(answer => { text = answer; });
    await vi.advanceTimersByTimeAsync(1_990);
    expect(requests).toContain(LIST_URL);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(20);
    expect(text).toBe(plain);
  });

  it('the call has 32 s left or less: no request, so what follows keeps its time', async () => {
    const plain = await answerWithoutSection();
    world(LATEST, { body: listOf(HOURLY) });
    expect(await runWithToolBudget(32_000, () => call())).toBe(plain);
    expect(requests).not.toContain(LIST_URL);

    expect(section(await runWithToolBudget(32_001, () => call()))).toHaveLength(4);
    expect(requests).toContain(LIST_URL);
  });

  describe('in a summary, the forecast after it is still there', () => {
    const FORECAST = {
      properties: {
        periods: [{
          number: 1, name: 'Tonight', startTime: '2026-12-24T22:00:00-05:00', endTime: '2026-12-25T06:00:00-05:00',
          isDaytime: false, temperature: 30, temperatureUnit: 'F', windSpeed: '5 mph', windDirection: 'N',
          shortForecast: 'Rain Likely', detailedForecast: 'Rain likely.',
        }],
      },
    };

    it.each([
      ['the list hangs', 55_000, true],
      ['800 ms of the call are left', 800, false],
    ])('%s', async (_name, budgetMs, asked) => {
      world(LATEST, 'hang');
      answers['/gridpoints/XYZ/1,1/forecast?units=us'] = { body: FORECAST, afterMs: 100 };
      let text = '';
      void runWithToolBudget(budgetMs, () =>
        call({ include: ['current', 'forecast'] }, handleGetWeatherSummary)
      ).then(answer => { text = answer; });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(requests.includes(LIST_URL)).toBe(asked);
      expect(text).not.toContain(HEADING);
      expect(text).not.toContain('(unavailable)');
      expect(text).toContain('Rain Likely');
    });

    it('a slow start and a slow forecast: the list is not asked for', async () => {
      world(LATEST, 'hang');
      Object.assign(answers.points as object, { afterMs: 16_000 });
      Object.assign(answers['/gridpoints/XYZ/1,1/stations'] as object, { afterMs: 16_500 });
      answers['/gridpoints/XYZ/1,1/forecast?units=us'] = { body: FORECAST, afterMs: 21_000 };
      let text = '';
      void runWithToolBudget(55_000, () =>
        call({ include: ['current', 'forecast'] }, handleGetWeatherSummary)
      ).then(answer => { text = answer; });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(requests).not.toContain(LIST_URL);
      expect(text).not.toContain('(unavailable)');
      expect(text).toContain('Rain Likely');
    });
  });

  it.each([
    ['90 minutes old when the list comes', '2026-12-25T04:23:57Z', 4],
    ['3 seconds older', '2026-12-25T04:24:00Z', 0],
  ])('the age limit is on the time of the answer: %s', async (_name, clock, lines) => {
    vi.setSystemTime(new Date(clock));
    world(report('2026-12-25T04:20:00+00:00'), { body: listOf(HOURLY) });
    Object.assign(answers['/stations/KAAA/observations/latest'] as object, { afterMs: 3_000 });
    let text = '';
    void call().then(answer => { text = answer; });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(text).not.toBe('');
    expect(section(text)).toHaveLength(lines);
  });

  it.each(['', 'wmoUnit:cm', 'wmoUnit:mm_h-1', undefined])('the unit is %j', async unitCode => {
    const plain = await answerWithoutSection();
    world(LATEST, { body: listOf(report('2026-12-25T02:54:00+00:00', { precipitationLastHour: { value: 3.6, unitCode } })) });
    expect(await call()).toBe(plain);
  });
});

describe('NOAAService.getObservations', () => {
  const cacheEnabled = CacheConfig.enabled;
  const setCache = (enabled: boolean): void => {
    (CacheConfig as { enabled: boolean }).enabled = enabled;
  };
  afterEach(() => setCache(cacheEnabled));

  it.each([
    [true, undefined, 4], [true, 0, 1], [true, 1, 2],
    [false, undefined, 4], [false, 0, 1], [false, 1, 2],
  ])('cache %s, maxRetries %s: %i attempts on a 503', async (cache, maxRetries, attempts) => {
    setCache(cache);
    world(LATEST, { status: 503 });
    const settled = noaa.getObservations('KAAA', undefined, undefined, 20, maxRetries).then(() => 'answer', () => 'failed');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await settled).toBe('failed');
    expect(requests).toEqual(Array.from({ length: attempts }, () => LIST_URL));
  });

  it('shares one cache entry between retry counts, and none between limits', async () => {
    setCache(true);
    world(LATEST, { body: listOf(HOURLY) });
    answers['/stations/KAAA/observations?limit=3'] = { body: listOf(LATEST) };
    await noaa.getObservations('KAAA', undefined, undefined, 20, 0);
    await noaa.getObservations('KAAA', undefined, undefined, 20);
    await noaa.getObservations('KAAA', undefined, undefined, 3);
    expect(requests).toEqual([LIST_URL, '/stations/KAAA/observations?limit=3']);
  });
});
