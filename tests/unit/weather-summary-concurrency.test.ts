/**
 * The sections of `get_weather_summary` run at the same time (plan-summary-speed).
 *
 * Two harnesses. The first puts a gate or a failure in place of a sub-handler, for the order and the
 * failures of the sections. The second runs the real services over a stubbed transport on one fake
 * clock, inside a tool budget, for what a hanging source costs and for the shared NWS lookups; requests
 * are counted at the transport by URL (G213). Both compare the piece of a section, not a word anywhere
 * in the text (G96).
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.WEATHER_LIGHTNING_PREWARM = 'false';
  process.env.API_TIMEOUT_MS = '30000';
});

type Result = { content: Array<{ type: string; text: string }> };
type Section = 'current' | 'forecast' | 'alerts' | 'air_quality';

/** A sub-handler that a test puts in place of the real one; empty: all four are the real ones. */
const fake = vi.hoisted(() => ({ handlers: {} as Partial<Record<string, (...args: unknown[]) => Promise<unknown>>> }));

vi.mock('../../src/handlers/currentConditionsHandler.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/handlers/currentConditionsHandler.js')>();
  type Real = typeof real.handleGetCurrentConditions;
  return {
    ...real,
    handleGetCurrentConditions: (...args: Parameters<Real>) =>
      fake.handlers.current ? fake.handlers.current(...args) : real.handleGetCurrentConditions(...args)
  };
});
vi.mock('../../src/handlers/forecastHandler.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/handlers/forecastHandler.js')>();
  type Real = typeof real.handleGetForecast;
  return {
    ...real,
    handleGetForecast: (...args: Parameters<Real>) =>
      fake.handlers.forecast ? fake.handlers.forecast(...args) : real.handleGetForecast(...args)
  };
});
vi.mock('../../src/handlers/alertsHandler.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/handlers/alertsHandler.js')>();
  type Real = typeof real.handleGetAlerts;
  return {
    ...real,
    handleGetAlerts: (...args: Parameters<Real>) =>
      fake.handlers.alerts ? fake.handlers.alerts(...args) : real.handleGetAlerts(...args)
  };
});
vi.mock('../../src/handlers/airQualityHandler.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/handlers/airQualityHandler.js')>();
  type Real = typeof real.handleGetAirQuality;
  return {
    ...real,
    handleGetAirQuality: (...args: Parameters<Real>) =>
      fake.handlers.air_quality ? fake.handlers.air_quality(...args) : real.handleGetAirQuality(...args)
  };
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios, { AxiosError } from 'axios';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CacheConfig } from '../../src/config/cache.js';
import { ApiError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { AvalancheForecastService } from '../../src/services/avalancheForecast.js';
import { LandslideWarningsService } from '../../src/services/landslideWarnings.js';
import { MetAlertsService } from '../../src/services/metAlerts.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { MetnoService } from '../../src/services/metno.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NCEIService } from '../../src/services/ncei.js';
import { carryCriticalAlertBannerOnError } from '../../src/handlers/criticalAlertBanner.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { withAlertNote, type AlertNote } from '../../src/utils/unreadParts.js';
import { capDocument, shortList } from '../helpers/meteoAlarmShortList.js';
import { TROMSO, recordedNve } from '../helpers/avalancheFixture.js';
import { landslideXml } from '../helpers/landslideFixture.js';
import { CORTINA, DECEMBER_START, HOUR, ITALY_MIDNIGHT, SALZBURG_TYROL, ST_ANTON, readOf, recordedCaaml, withNext, withoutToday } from '../helpers/regionalAvalancheFixture.js';
import { DAVOS, recordedSlf } from '../helpers/slfFixture.js';
import { bulletinAt, readBulletin } from '../../src/utils/slfBulletin.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const DEFAULT: Section[] = ['current', 'forecast', 'alerts'];

/** The pieces of the sections: the footer inside a section has no empty line after its `---`. */
function piecesOf(text: string): string[] {
  return text.split('\n\n---\n\n').slice(1, -1);
}

const textOf = (result: Result): string => result.content.map(block => block.text).join('\n');

afterEach(() => {
  fake.handlers = {};
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// The sections themselves
// ---------------------------------------------------------------------------

describe('the sections behind gates', () => {
  const FOUR: Section[] = ['current', 'forecast', 'alerts', 'air_quality'];

  function gates(sections: Section[]) {
    const started: string[] = [];
    const open: Record<string, { resolve: () => void; reject: (error: unknown) => void }> = {};
    for (const section of sections) {
      fake.handlers[section] = () => {
        started.push(section);
        return new Promise((resolve, reject) => {
          open[section] = {
            resolve: () => resolve({ content: [{ type: 'text', text: `# piece of ${section}` }] }),
            reject
          };
        });
      };
    }
    return { started, open };
  }

  const call = (include: Section[]): Promise<Result> =>
    handleGetWeatherSummary(
      { ...SEATTLE, include },
      {} as NOAAService,
      {} as OpenMeteoService,
      {} as NCEIService,
      {} as LocationStore,
      {} as GeocodingService
    );
  const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

  it('all four start before one ends', async () => {
    const { started, open } = gates(FOUR);
    const answer = call(FOUR);
    await settle();
    expect(started).toEqual(FOUR);
    FOUR.forEach(section => open[section].resolve());
    await answer;
  });

  it.each<{ include: Section[] }>([{ include: FOUR }, { include: ['alerts', 'current'] }])(
    'the text is in the order of include, whatever ends first: $include',
    async ({ include }) => {
      const { open } = gates(include);
      const answer = call(include);
      await settle();
      for (const section of [...include].reverse()) {
        open[section].resolve();
        await settle();
      }
      const text = textOf(await answer);
      expect(piecesOf(text)).toEqual(include.map(section => `# piece of ${section}`));
      expect(text).toContain(`**Includes:** ${include.join(', ')}`);
    }
  );

  it('one section rejects and one throws at once: each has its own piece in its place, and the others are whole', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const { open } = gates(FOUR);
      fake.handlers.forecast = () => {
        throw new Error('thrown at once');
      };
      // Each try: the alerts are asked twice
      fake.handlers.alerts = () =>
        Promise.reject(carryCriticalAlertBannerOnError(new ApiError('refused', 403, 'NOAA', 'down'), 'CARRIED LINE\n\n'));
      const answer = call(FOUR);
      await settle();
      open.current.resolve();
      open.air_quality.resolve();
      const pieces = piecesOf(textOf(await answer));
      expect(pieces).toHaveLength(4);
      expect(pieces[0]).toBe('# piece of current');
      expect(pieces[1]).toBe(
        '## forecast (unavailable)\n\n⚠️ Could not retrieve forecast data for this location: thrown at once'
      );
      expect(pieces[2]).toMatch(/^## alerts \(unavailable\)\n\nCARRIED LINE\n\n⚠️ Could not retrieve alerts data for this location: down$/);
      expect(pieces[3]).toBe('# piece of air_quality');
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

// ---------------------------------------------------------------------------
// When the alerts are asked again
// ---------------------------------------------------------------------------

describe('when the alerts are asked again', () => {
  const FULL_BUDGET = 55_000;
  type Try = { after?: number; text?: string; error?: Error; note?: AlertNote };
  /** The note of an answer that lacks `missing` parts of one source and shows the warnings `shown`. */
  const lacking = (missing: number, shown: string[] = [], more: Partial<AlertNote> = {}): AlertNote => ({
    parts: [{ name: 'source', missing, whole: missing === 0, shown }], ...more
  });

  /** `slow`: how long each other section takes. `reply`: what the alerts do when they are asked at `at`. */
  async function run(include: Section[], slow: Partial<Record<Section, number>>, reply: (at: number, nth: number) => Try) {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: 1_798_000_000_000 });
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const from = performance.now();
    const clock = (): number => Math.round(performance.now() - from);
    const later = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
    for (const section of include.filter(name => name !== 'alerts')) {
      fake.handlers[section] = async () => {
        await later(slow[section] ?? 0);
        return { content: [{ type: 'text', text: `# piece of ${section}` }] };
      };
    }
    const asked: number[] = [];
    fake.handlers.alerts = async () => {
      asked.push(clock());
      const { after = 0, text = 'WARNING', error, note } = reply(clock(), asked.length);
      await later(after);
      if (error) throw error;
      const answer = { content: [{ type: 'text', text }] };
      return note ? withAlertNote(answer, { ...note, ...(note.busyUntil && { busyUntil: from + note.busyUntil }) }) : answer;
    };
    let text = '';
    let at = -1;
    void runWithToolBudget(FULL_BUDGET, () =>
      handleGetWeatherSummary(
        { ...SEATTLE, include }, {} as NOAAService, {} as OpenMeteoService, {} as NCEIService, {} as LocationStore, {} as GeocodingService
      )
    ).then(result => {
      text = textOf(result);
      at = clock();
    });
    for (let ms = 0; ms < 60_000; ms += 100) await vi.advanceTimersByTimeAsync(100);
    return { asked, text, at };
  }
  const down = (): Try => ({ after: 100, error: new ServiceUnavailableError('NOAA') });

  it('at the sum of the times of the sections before them, and only once', async () => {
    const { asked, at } = await run(DEFAULT, { current: 2_000, forecast: 3_000 }, down);
    expect(asked).toEqual([0, 5_000]);
    expect(at).toBe(5_100);
  });

  it('after a failure that took the whole request timeout, at once', async () => {
    const { asked, text } = await run(DEFAULT, { current: 1_000, forecast: 1_000 }, (_, nth) =>
      nth === 1 ? { after: 30_000, error: new ServiceUnavailableError('NOAA') } : {}
    );
    expect(asked).toEqual([0, 30_000]);
    expect(text).toContain('WARNING');
  });

  it('a sum past the end of the call: when the sections have ended, and again 8 s before the end', async () => {
    const slow = { current: 30_000, forecast: 30_000 };
    expect((await run(DEFAULT, slow, down)).asked).toEqual([0, 30_000, 47_000]);
    vi.useRealTimers();
    const early = await run(DEFAULT, slow, at => (at >= 10_000 ? {} : down()));
    expect(early.asked).toEqual([0, 30_000]);
    expect(early.at).toBeLessThanOrEqual(30_100);
    vi.useRealTimers();
    const late = await run(DEFAULT, slow, at => (at >= 40_000 ? {} : down()));
    expect(late.text).toContain('WARNING');
  });

  it.each([{ ends: 49_900, tries: 2 }, { ends: 50_100, tries: 1 }])(
    'a first try that ends at $ends ms: $tries in all, because a try needs 5 s',
    async ({ ends, tries }) => {
      const { asked } = await run(DEFAULT, {}, (_, nth) => (nth === 1 ? { after: ends, error: new ServiceUnavailableError('NOAA') } : {}));
      expect(asked).toHaveLength(tries);
    }
  );

  it('an answer with an unread part: asked again, and the whole answer is shown', async () => {
    const { asked, text } = await run(DEFAULT, { current: 2_000, forecast: 1_000 }, (_, nth) =>
      nth === 1 ? { text: 'PART', note: lacking(1) } : {}
    );
    expect(asked).toEqual([0, 3_000]);
    expect(text).toContain('WARNING');
    expect(text).not.toContain('PART');
  });

  it.each<{ name: string; second: Try; shown: string }>([
    { name: 'has more unread parts', second: { text: 'SECOND', note: lacking(2) }, shown: 'FIRST' },
    { name: 'has more unread parts and a warning', second: { text: 'SECOND', note: lacking(2, ['a']) }, shown: 'SECOND' },
    { name: 'fails', second: { error: new ServiceUnavailableError('NOAA') }, shown: 'FIRST' },
    { name: 'has as many unread parts', second: { text: 'SECOND', note: lacking(1) }, shown: 'SECOND' }
  ])('the second try $name: $shown is shown, alone', async ({ second, shown }) => {
    const { text } = await run(DEFAULT, { current: 1_000 }, (_, nth) => (nth === 1 ? { text: 'FIRST', note: lacking(1) } : second));
    expect(text.match(/FIRST|SECOND/g)).toEqual([shown]);
  });

  it('what the note prepares runs once before each later try, and the note of the last answer counts', async () => {
    const order: string[] = [];
    await run(DEFAULT, { current: 30_000, forecast: 30_000 }, (_, nth) => {
      order.push(`try ${nth}`);
      return { note: lacking(nth === 2 ? 2 : 1, [], { prepareAgain: () => void order.push(`prepare ${nth}`) }) };
    });
    expect(order).toEqual(['try 1', 'prepare 1', 'try 2', 'prepare 2', 'try 3']);
  });

  it('a part whose request still runs: asked again when that request is over, not before', async () => {
    const { asked } = await run(DEFAULT, { current: 1_000, forecast: 1_000 }, (_, nth) =>
      nth === 1 ? { after: 10_000, note: lacking(1, [], { busyUntil: 30_000 }) } : {}
    );
    expect(asked).toEqual([0, 30_500]);
  });

  it('the same, with a sum past the end of the call: not at the end of the sections', async () => {
    const { asked } = await run(DEFAULT, { current: 30_000, forecast: 30_000 }, (_, nth) =>
      nth === 1 ? { after: 10_000, note: lacking(1, [], { busyUntil: 30_000 }) } : {}
    );
    expect(asked).toEqual([0, 47_000]);
  });

  it('a first try that ends after the last moment, with a sum past it: one more try, not two', async () => {
    const { asked } = await run(DEFAULT, { current: 30_000, forecast: 30_000 }, (_, nth) =>
      nth === 1 ? { after: 48_000, error: new ServiceUnavailableError('NOAA') } : down()
    );
    expect(asked).toEqual([0, 48_000]);
  });

  it.each([{ missing: 0, asked: [0, 30_000] }, { missing: 1, asked: [0, 30_000, 47_000] }])(
    'refused documents and $missing others, with a sum past the end of the call: the refused ones alone get one more try',
    async ({ missing, asked }) => {
      const note: AlertNote = { parts: [{ name: 'source', missing, refused: 2, whole: false, shown: [] }] };
      expect((await run(DEFAULT, { current: 30_000, forecast: 30_000 }, () => ({ note }))).asked).toEqual(asked);
    }
  );

  describe('a warning that ends between the two tries does not change how often they are asked', () => {
    const missing = { missing: 1 };
    const refused = { missing: 0, refused: 1 };
    const noted = (gap: object, shown: string[], endsMs?: number): AlertNote => ({
      parts: [{ name: 'source', missing: 0, whole: false, ...gap, shown, contents: shown.map(text => ({ text, areas: [], endsMs })) }]
    });
    it.each([
      { name: 'a missing document, then a refused one', first: missing, second: refused, asked: [0, 30_000, 47_000], shown: 'WARNING B' },
      { name: 'a refused document, then a missing one', first: refused, second: missing, asked: [0, 30_000], shown: 'SECOND' }
    ])('$name', async ({ first, second, asked, shown }) => {
      const result = await run(DEFAULT, { current: 30_000, forecast: 30_000 }, (_, nth) => [
        { text: 'WARNING A', note: noted(first, ['A'], 1_798_000_005_000) },
        { text: 'SECOND', note: noted(second, []) },
        { text: 'WARNING B', note: noted(missing, ['B']) }
      ][nth - 1]);
      expect(result.asked).toEqual(asked);
      expect(result.text.match(/WARNING .|SECOND/g)).toEqual([shown]);
    });
  });

  describe('an addition that could not be read (SLF)', () => {
    const gap = { name: 'slf', missing: 1, whole: false, shown: [], isAddition: true as const };
    const noted = (missing: number, more: Partial<AlertNote> = {}): AlertNote => ({ parts: [...lacking(missing).parts, gap], ...more });
    it.each<{ name: string; slow: Partial<Record<Section, number>>; note: AlertNote; asked: number[] }>([
      { name: 'alone, and its request still runs: not asked again', slow: { current: 1_000 }, note: noted(0, { additionBusy: true }), asked: [0] },
      { name: 'beside another gap: it does not move the try for that one', slow: { current: 1_000 }, note: noted(1, { additionBusy: true }), asked: [0, 1_000] },
      { name: 'alone, with a sum past the end of the call', slow: { current: 30_000, forecast: 30_000 }, note: noted(0), asked: [0, 30_000, 47_000] }
    ])('$name', async ({ slow, note, asked }) => {
      expect((await run(DEFAULT, slow, () => ({ note }))).asked).toEqual(asked);
    });
  });

  it('a warning that only the middle one of three tries has goes before an avalanche level (NVE)', async () => {
    const noted = (read: boolean, shown: string[]): AlertNote => ({
      parts: [
        { name: 'source', missing: 0, whole: false, shown, contents: shown.map(text => ({ text, areas: [] })) },
        { name: 'avalanche', missing: read ? 0 : 1, whole: read, shown: read ? ['avalanche'] : [], isLevel: true }
      ]
    });
    const { asked, text } = await run(DEFAULT, { current: 30_000, forecast: 30_000 }, (_, nth) => [
      { text: 'NOTHING', note: noted(false, []) },
      { text: 'WARNING A', note: noted(false, ['A']) },
      { text: 'LEVEL', note: noted(true, []) }
    ][nth - 1]);
    expect(asked).toEqual([0, 30_000, 47_000]);
    expect(text.match(/NOTHING|WARNING A|LEVEL/g)).toEqual(['WARNING A']);
  });

  it('a whole answer, or no section before them: asked once', async () => {
    expect((await run(DEFAULT, { current: 2_000 }, () => ({}))).asked).toEqual([0]);
    vi.useRealTimers();
    expect((await run(['alerts', 'current'], { current: 2_000 }, down)).asked).toEqual([0]);
  });
});

// ---------------------------------------------------------------------------
// The real services over a stubbed transport
// ---------------------------------------------------------------------------

const NOW = Date.parse('2026-12-02T18:00:00Z');
const BUDGET = 55_000;
/** Four attempts and the largest waits between them. */
const LADDER_MS = 10_000;

interface Reply {
  status?: number;
  data?: unknown;
  /** A failure of the transport, with no answer. */
  code?: string;
  delay?: number;
}
type Route = (url: string, nth: number) => Reply | 'hang' | undefined;

const POINTS = {
  properties: { gridId: 'SEW', gridX: 124, gridY: 67, cwa: 'SEW', timeZone: 'America/Los_Angeles' }
};
const STATION_LIST = {
  type: 'FeatureCollection',
  features: [
    {
      geometry: { type: 'Point', coordinates: [-122.31, 47.45] },
      properties: { stationIdentifier: 'KSEA', name: 'Seattle-Tacoma', timeZone: 'America/Los_Angeles' }
    }
  ]
};
const OBSERVATION = {
  properties: {
    station: 'https://api.weather.gov/stations/KSEA',
    timestamp: new Date(NOW - 20 * 60_000).toISOString(),
    textDescription: 'Cloudy',
    temperature: { unitCode: 'wmoUnit:degC', value: 9 },
    dewpoint: { unitCode: 'wmoUnit:degC', value: 6 },
    windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 9 },
    barometricPressure: { unitCode: 'wmoUnit:Pa', value: 101000 }
  }
};
const NWS_FORECAST = {
  properties: {
    generatedAt: '2026-12-02T12:00:00+00:00',
    updateTime: '2026-12-02T12:00:00+00:00',
    elevation: { unitCode: 'wmoUnit:m', value: 50 },
    periods: [
      {
        number: 1,
        name: 'Today',
        startTime: '2026-12-02T06:00:00-08:00',
        endTime: '2026-12-02T18:00:00-08:00',
        isDaytime: true,
        temperature: 45,
        temperatureUnit: 'F',
        windSpeed: '5 mph',
        windDirection: 'N',
        shortForecast: 'SENTINEL-NWS-FORECAST',
        detailedForecast: 'Cloudy.'
      }
    ]
  }
};
const MODEL_CURRENT = {
  latitude: 47.6,
  longitude: -122.3,
  timezone: 'America/Los_Angeles',
  utc_offset_seconds: -28800,
  elevation: 50,
  current_units: { temperature_2m: '°F' },
  current: { time: '2026-12-02T10:00', interval: 900, temperature_2m: 48, relative_humidity_2m: 70, weather_code: 3 }
};
const metnoBody = () => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [0, 0] },
  properties: {
    meta: { updated_at: '2026-12-02T18:00:00Z' },
    timeseries: Array.from({ length: 73 }, (_, h) => ({
      time: new Date(NOW + h * 3_600_000).toISOString().replace('.000Z', 'Z'),
      data: {
        instant: { details: { air_temperature: 5, wind_speed: 3, wind_from_direction: 200 } },
        next_1_hours: { summary: { symbol_code: 'cloudy' }, details: { precipitation_amount: 0 } }
      }
    }))
  }
});

const isPoint = (url: string): boolean => url.includes('api.weather.gov/points/');
const isStationList = (url: string): boolean => /gridpoints\/.*\/stations$/.test(url);
const METNO = 'api.met.no/weatherapi/locationforecast';

/** Every NWS and MET Norway request of these rows, answered at once. */
const healthy: Route = url => {
  if (isPoint(url)) return { data: POINTS };
  if (isStationList(url)) return { data: STATION_LIST };
  if (url.includes('/observations/latest')) return { data: OBSERVATION };
  if (/\/forecast(\?|$)/.test(url) && url.includes('api.weather.gov')) return { data: NWS_FORECAST };
  if (url.includes('/alerts/active')) return { data: { type: 'FeatureCollection', features: [] } };
  if (url.includes(METNO)) return { data: metnoBody() };
  return undefined;
};

const HALLE = { latitude: 51.4828, longitude: 11.9697 };
/** A MeteoAlarm feed for Germany with one warning in force. */
const FEED = {
  warnings: [
    {
      alert: {
        identifier: 'DE.CONCURRENCY.1',
        sender: 'x@example.org',
        sent: '2026-12-02T08:00:00+00:00',
        status: 'Actual',
        msgType: 'Alert',
        info: [
          {
            language: 'en',
            event: 'Sentinel storm',
            severity: 'Severe',
            onset: '2026-12-02T10:00:00+00:00',
            expires: '2026-12-04T08:00:00+00:00',
            area: [{ areaDesc: 'Halle' }]
          }
        ]
      }
    }
  ]
};


describe('the real services over a stubbed transport', () => {
  let requests: string[];
  let route: Route;
  let originalAdapter: typeof axios.defaults.adapter;
  let warn: MockInstance<typeof logger.warn>;
  const cacheOn = CacheConfig.enabled;

  /** Answers after `delay`, hangs, or, for a URL that no row names, says 404. */
  const transport: AxiosAdapter = config => {
    const url = axios.getUri(config).startsWith('http') ? axios.getUri(config) : `${config.baseURL ?? ''}${config.url ?? ''}`;
    const nth = requests.filter(earlier => earlier === url).length + 1;
    requests.push(url);
    const reply = route(url, nth) ?? healthy(url, nth) ?? { status: 404, data: {} };
    if (reply === 'hang') return new Promise<AxiosResponse>(() => undefined);
    return new Promise<AxiosResponse>((resolve, reject) => {
      const end = (): void => {
        if (reply.code) {
          reject(new AxiosError('no connection', reply.code, config));
          return;
        }
        const status = reply.status ?? 200;
        const response = { data: reply.data, status, statusText: '', headers: {}, config } as AxiosResponse;
        if (status < 400) resolve(response);
        else reject(new AxiosError(`status ${status}`, 'ERR_BAD_RESPONSE', config as InternalAxiosRequestConfig, undefined, response));
      };
      if (reply.delay) setTimeout(end, reply.delay);
      else end();
    });
  };

  const count = (test: (url: string) => boolean): number => requests.filter(test).length;

  interface Started {
    text?: string;
    error?: unknown;
    /** When the call settled, in ms after its start. */
    at?: number;
  }

  /** One summary in a tool budget. Nothing is awaited, so the test moves the clock next. */
  function summary(include: Section[], noaa = new NOAAService()): Started {
    const state: Started = {};
    const from = performance.now();
    void runWithToolBudget(BUDGET, () =>
      handleGetWeatherSummary(
        { location_name: 'home', include },
        noaa,
        new OpenMeteoService(),
        { isAvailable: () => false } as unknown as NCEIService,
        { get: () => ({ name: 'Seattle', ...SEATTLE, country_code: 'US' }), getAll: () => ({}) } as unknown as LocationStore,
        {} as GeocodingService,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
        new MetnoService()
      )
    ).then(
      result => Object.assign(state, { text: textOf(result), at: performance.now() - from }),
      (error: unknown) => Object.assign(state, { error, at: performance.now() - from })
    );
    return state;
  }

  async function pass(ms: number): Promise<void> {
    for (let done = 0; done < ms; done += 250) {
      await vi.advanceTimersByTimeAsync(Math.min(250, ms - done));
    }
  }

  const failedSections = (text: string | undefined): string[] =>
    [...(text ?? '').matchAll(/^## (\w+) \(unavailable\)$/gm)].map(match => match[1]);

  beforeEach(() => {
    // One clock for the budget, the caches and the limits (G271)
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: NOW });
    (CacheConfig as { enabled: boolean }).enabled = true;
    requests = [];
    route = () => undefined;
    originalAdapter = axios.defaults.adapter;
    axios.defaults.adapter = transport;
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    axios.defaults.adapter = originalAdapter;
    (CacheConfig as { enabled: boolean }).enabled = cacheOn;
  });

  it.each([{ cache: true }, { cache: false }])(
    'one request for the point and one for the station list, cache $cache',
    async ({ cache }) => {
      (CacheConfig as { enabled: boolean }).enabled = cache;
      // A slow answer, so that all sections are waiting while the lookup runs
      route = url => (isPoint(url) ? { data: POINTS, delay: 500 } : isStationList(url) ? { data: STATION_LIST, delay: 500 } : undefined);
      const state = summary(DEFAULT);
      await pass(5_000);
      expect(failedSections(state.text)).toEqual([]);
      expect(state.text).toContain('SENTINEL-NWS-FORECAST');
      expect(count(isPoint)).toBe(1);
      expect(count(isStationList)).toBe(1);
    }
  );

  it('a lookup that failed is not shared: the waiting section asks again, with its own ladder', async () => {
    route = (url, nth) => (isPoint(url) && nth <= 4 ? { status: 503, data: {} } : undefined);
    const state = summary(['current', 'forecast']);
    await pass(3 * LADDER_MS);
    // The section that started the lookup had its whole ladder; the other one renders
    expect(failedSections(state.text)).toHaveLength(1);
    expect(count(isPoint)).toBe(5);
  });

  it('the one request of the alerts section fails: the sections that waited for it make their own ladders', async () => {
    route = (url, nth) => (isPoint(url) && nth <= 2 ? { status: 503, data: {}, delay: 100 } : undefined);
    const state = summary(['alerts', 'current']);
    await pass(3 * LADDER_MS);
    expect(failedSections(state.text)).toEqual([]);
    expect(piecesOf(state.text ?? '')[1]).toContain('# Current Weather Conditions');
    expect(count(isPoint)).toBe(3);
  });

  it('keeps no answer: with the cache off, a lookup after the first has ended is a new request', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    fake.handlers.current = async (_args, client) => {
      const noaa = client as NOAAService;
      await noaa.getPointData(SEATTLE.latitude, SEATTLE.longitude);
      await noaa.getPointData(SEATTLE.latitude, SEATTLE.longitude);
      return { content: [{ type: 'text', text: '# read twice' }] };
    };
    const state = summary(['current']);
    await pass(1_000);
    expect(state.text).toContain('# read twice');
    expect(count(isPoint)).toBe(2);
  });

  it('a server error is not a timeout: the forecast section shows the NOAA error, and MET Norway is not asked', async () => {
    route = url => (isPoint(url) ? { status: 503, data: {} } : undefined);
    const state = summary(['current', 'forecast']);
    await pass(3 * LADDER_MS);
    expect(failedSections(state.text)).toEqual(['current', 'forecast']);
    expect(count(url => url.includes(METNO))).toBe(0);
  });

  describe('NWS is down for some seconds', () => {
    const WARNING = {
      type: 'FeatureCollection',
      features: [
        {
          properties: {
            event: 'Winter Storm Warning', severity: 'Severe', urgency: 'Expected', certainty: 'Likely',
            headline: 'SENTINEL-WARNING', senderName: 'NWS Seattle WA', areaDesc: 'Seattle',
            effective: new Date(NOW - 3_600_000).toISOString(), expires: new Date(NOW + 3_600_000).toISOString()
          }
        }
      ]
    };
    const downFor = (ms: number): void => {
      route = url => {
        if (!url.includes('api.weather.gov')) return undefined;
        if (Date.now() - NOW < ms) return { status: 503, data: {} };
        return url.includes('/alerts/active') ? { data: WARNING } : undefined;
      };
    };
    const alertRequests = (): number => count(url => url.includes('/alerts/active'));
    beforeEach(() => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
    });

    /** Only the alerts list is down; `slow` holds the time that the first request of a section takes. */
    const listDownFor = (ms: number, slow: { current?: number; forecast?: number } = {}): void => {
      route = url => {
        if (url.includes('/alerts/active')) return Date.now() - NOW < ms ? { status: 503, data: {} } : { data: WARNING };
        if (url.includes('/observations/latest')) return { data: OBSERVATION, delay: slow.current };
        if (url.includes('/forecast?')) return { data: NWS_FORECAST, delay: slow.forecast };
        return undefined;
      };
    };
    /** The banner's one request and the first ladder of four: more of them are the second try. */
    const FIRST_TRY = 5;
    const alertsPiece = (state: Started, include: Section[]): string => piecesOf(state.text ?? '')[include.indexOf('alerts')];

    it('all of NWS, for 12 s: the alerts are asked again after the sections before them, and the warning is shown', async () => {
      downFor(12_000);
      const state = summary(DEFAULT);
      await pass(BUDGET);
      expect(alertsPiece(state, DEFAULT)).toContain('SENTINEL-WARNING');
      expect(alertRequests()).toBeGreaterThan(FIRST_TRY);
    });

    it.each<{ name: string; ms: number; include: Section[]; slow: { current?: number; forecast?: number } }>([
      { name: 'one section of 4 s', ms: 8_000, include: ['forecast', 'alerts'], slow: { forecast: 4_000 } },
      // The warning comes only when the second try starts after both, one after the other
      { name: 'two sections of 5.5 s', ms: 13_000, include: DEFAULT, slow: { current: 5_500, forecast: 5_500 } },
      { name: 'quick sections', ms: 5_500, include: DEFAULT, slow: {} }
    ])('the alerts list alone, for $ms ms, after $name: asked again, and the warning is shown', async ({ ms, include, slow }) => {
      listDownFor(ms, slow);
      const state = summary(include);
      await pass(BUDGET);
      expect(failedSections(state.text)).toEqual([]);
      expect(alertsPiece(state, include)).toContain('SENTINEL-WARNING');
      expect(alertRequests()).toBeGreaterThan(FIRST_TRY);
    });

    it('an answer that comes at the first try does not wait for the row', async () => {
      listDownFor(3_000, { current: 5_500, forecast: 5_500 });
      const state = summary(DEFAULT);
      await pass(6_000);
      expect(alertsPiece(state, DEFAULT)).toContain('SENTINEL-WARNING');
      expect(alertRequests()).toBeLessThanOrEqual(FIRST_TRY);
    });

    it('a refusal (403) that lasts: one more request, and the section says that it failed', async () => {
      route = url => (url.includes('/alerts/active') ? { status: 403, data: {} } : url.includes('/forecast?') ? { data: NWS_FORECAST, delay: 6_000 } : undefined);
      const state = summary(['forecast', 'alerts']);
      await pass(BUDGET);
      expect(failedSections(state.text)).toEqual(['alerts']);
      expect(alertRequests()).toBe(3);
    });

    it('a refusal (403) for a moment: the warning is shown', async () => {
      route = url => {
        if (url.includes('/alerts/active')) return Date.now() - NOW < 3_000 ? { status: 403, data: {} } : { data: WARNING };
        return url.includes('/forecast?') ? { data: NWS_FORECAST, delay: 5_000 } : undefined;
      };
      const state = summary(['forecast', 'alerts']);
      await pass(BUDGET);
      expect(alertsPiece(state, ['forecast', 'alerts'])).toContain('SENTINEL-WARNING');
    });

    it.each([{ ms: 20_000 }, { ms: 40_000 }])('the row would end after the budget, the list is down for $ms ms: the warning is shown', async ({ ms }) => {
      listDownFor(ms, { current: 28_000, forecast: 28_000 });
      const state = summary(DEFAULT);
      await pass(BUDGET);
      expect(alertsPiece(state, DEFAULT)).toContain('SENTINEL-WARNING');
    });

    it('for good: they are asked again once, and the section says that it failed', async () => {
      downFor(BUDGET);
      const state = summary(DEFAULT);
      await pass(BUDGET);
      expect(failedSections(state.text)).toContain('alerts');
      // The banner's one request, then two ladders of four
      expect(alertRequests()).toBe(9);
    });

    it('with no section before them, they are asked once', async () => {
      downFor(BUDGET);
      const state = summary(['alerts', 'air_quality']);
      await pass(BUDGET);
      expect(failedSections(state.text)).toContain('alerts');
      expect(alertRequests()).toBe(5);
    });

    it('a list that hangs at first: asked again at 30 s, and the warning is shown', async () => {
      route = url => (url.includes('/alerts/active') ? ([{ status: 503, data: {} }, 'hang' as const][alertRequests() - 1] ?? { data: WARNING }) : undefined);
      const state = summary(['forecast', 'alerts']);
      await pass(BUDGET);
      expect(alertsPiece(state, ['forecast', 'alerts'])).toContain('SENTINEL-WARNING');
    });

    it('a list that hangs for good: the section says so at the end of the budget', async () => {
      route = url => (url.includes('/alerts/active') ? 'hang' : undefined);
      const state = summary(['forecast', 'alerts']);
      await pass(BUDGET - 1);
      expect(state.at).toBeUndefined();
      // The banner's look and the section's
      expect(alertRequests()).toBe(2);
      await pass(251);
      expect(failedSections(state.text)).toEqual(['alerts']);
      expect(state.at).toBeLessThanOrEqual(BUDGET + 250);
    });
  });

  describe('the point lookup never answers', () => {
    it('one request, and every section leaves it at 30 s; MET Norway gives the forecast', async () => {
      route = url => (isPoint(url) ? 'hang' : undefined);
      const state = summary(DEFAULT);
      await pass(29_999);
      expect(state.at).toBeUndefined();
      await pass(251);
      expect(state.at).toBeGreaterThanOrEqual(30_000);
      expect(state.at).toBeLessThan(30_250);
      expect(count(isPoint)).toBe(1);
      const [current, forecast, alerts] = piecesOf(state.text ?? '');
      expect(current).toMatch(/^## current \(unavailable\)/);
      expect(forecast).toContain('*NOAA did not answer in time; showing MET Norway model data instead.*');
      expect(forecast).toContain('MET Norway (CC BY 4.0)');
      expect(alerts).toContain('✅ **No active weather alerts');
      expect(count(url => url.includes(METNO))).toBe(1);
      expect(warn.mock.calls.filter(([line]) => line === 'NOAA did not answer in time; fell back to MET Norway')).toHaveLength(1);
    });

    it('get_forecast on its own keeps its contract: the NOAA error at 30 s, and MET Norway is not asked', async () => {
      route = url => (isPoint(url) ? 'hang' : undefined);
      const failed = vi.fn();
      void runWithToolBudget(BUDGET, () =>
        handleGetForecast(
          { ...SEATTLE },
          new NOAAService(),
          new OpenMeteoService(),
          {} as LocationStore,
          {} as GeocodingService,
          { isAvailable: () => false } as unknown as NCEIService,
          undefined,
          undefined,
          new MetnoService()
        )
      ).catch(failed);
      await pass(30_250);
      expect(failed).toHaveBeenCalledExactlyOnceWith(expect.any(ServiceUnavailableError));
      expect(count(url => url.includes(METNO))).toBe(0);
    });

    it('and MET Norway fails too: the NOAA error is shown', async () => {
      route = url => (isPoint(url) ? 'hang' : url.includes(METNO) ? { status: 503, data: {} } : undefined);
      const state = summary(DEFAULT);
      await pass(30_250);
      expect(failedSections(state.text)).toEqual(['current', 'forecast']);
      expect(count(url => url.includes(METNO))).toBe(1);
      expect(piecesOf(state.text ?? '')[1]).toContain('The NOAA weather service is temporarily unavailable.');
    });
  });

  it('the forecast request never answers: MET Norway gives the forecast at 30 s', async () => {
    route = url => (/\/forecast(\?|$)/.test(url) && url.includes('api.weather.gov') ? 'hang' : undefined);
    const state = summary(DEFAULT);
    await pass(30_250);
    expect(failedSections(state.text)).toEqual([]);
    expect(piecesOf(state.text ?? '')[1]).toContain('*NOAA did not answer in time; showing MET Norway model data instead.*');
  });

  it.each<{ include: Section[] }>([{ include: DEFAULT }, { include: ['alerts', 'forecast'] }, { include: ['forecast', 'current'] }])(
    'the connection to NWS never opens: the summary still has a forecast, $include',
    async ({ include }) => {
      route = url => (url.includes('api.weather.gov') ? { code: 'ETIMEDOUT', delay: 5_000 } : undefined);
      const state = summary(include);
      await pass(BUDGET);
      expect(failedSections(state.text)).not.toContain('forecast');
      expect(state.text).toContain('MET Norway (CC BY 4.0)');
    }
  );

  it('the office step of an empty station list does not wait for the lookup of another section', async () => {
    const noaa = new NOAAService();
    route = url => (isStationList(url) ? { data: { type: 'FeatureCollection', features: [] } } : undefined);
    await noaa.getStations(SEATTLE.latitude, SEATTLE.longitude);
    // The empty list stays; the point is gone
    const cache = (noaa as unknown as { cache: { delete(key: string): boolean; keys?(): string[] } }).cache;
    expect(cache.delete('points:47.6062:-122.3321')).toBe(true);
    requests = [];
    route = url => {
      if (isPoint(url)) return 'hang';
      if (url.includes('api.open-meteo.com')) return { data: MODEL_CURRENT, delay: 28_000 };
      return undefined;
    };
    const state = summary(['forecast', 'current'], noaa);
    await pass(BUDGET);
    expect(failedSections(state.text)).toEqual([]);
    expect(count(isPoint)).toBe(2);
  });

  describe('a place in Germany: the country lookup is down for 4 s, and the forecast takes 6 s', () => {
    const NOT_KNOWN = 'not yet available for this location';
    const lookups = (): number => count(url => url.includes('/reverse'));

    function german(feed: Reply): Started {
      route = url => {
        if (url.includes('/reverse')) {
          return Date.now() - NOW < 4_000 ? { status: 503, data: {} } : { data: { address: { country_code: 'de' } } };
        }
        if (url.includes('meteoalarm')) return feed;
        return { status: 400, data: {}, delay: 6_000 };
      };
      const state: Started = {};
      void runWithToolBudget(BUDGET, () =>
        handleGetWeatherSummary(
          { ...HALLE, include: ['forecast', 'alerts'], detail: 'standard' },
          new NOAAService(),
          new OpenMeteoService(),
          { isAvailable: () => false } as unknown as NCEIService,
          {} as LocationStore,
          {} as GeocodingService,
          new MeteoAlarmService(),
          undefined,
          new NominatimService(),
          undefined,
          undefined,
          undefined,
          true
        )
      ).then(result => Object.assign(state, { text: textOf(result) }));
      return state;
    }

    it('the alerts are asked again, and the warning is shown', async () => {
      const state = german({ data: FEED });
      await pass(BUDGET);
      expect(state.text).toContain('Sentinel storm');
      expect(state.text).not.toContain(NOT_KNOWN);
      expect(lookups()).toBe(2);
    });

    it('the second try fails too: the first answer stays', async () => {
      const state = german({ status: 503, data: {} });
      await pass(BUDGET);
      expect(state.text).toContain(NOT_KNOWN);
      // Written only after a failed lookup: the error must reach the alerts section
      expect(state.text).toContain('the country lookup service was unavailable');
      expect(failedSections(state.text)).toEqual(['forecast']);
      expect(lookups()).toBe(2);
    });
  });

  describe('a source is down for 4 s, and the forecast takes 6 s', () => {
    interface Place {
      at: { latitude: number; longitude: number };
      country: string;
      reads: Route;
      lookupDown?: boolean;
      national?: NationalCapService;
      /** NVE and MET Norway: the readers from `metAlertsService` on. */
      beside?: unknown[];
      /** Told when the summary ends, in ms after its start. */
      onEnd?: (ms: number) => void;
    }
    const early = (): boolean => Date.now() - NOW < 4_000;

    async function shownFor({ at, country, reads, lookupDown = false, national, beside = [], onEnd }: Place): Promise<string> {
      route = (url, nth) => {
        if (url.includes('/reverse')) {
          return lookupDown && early() ? { status: 503, data: {} } : { data: { address: { country_code: country } } };
        }
        return reads(url, nth) ?? { status: 400, data: {}, delay: 6_000 };
      };
      const state: Started = {};
      const call = handleGetWeatherSummary as (...args: unknown[]) => Promise<Result>;
      void runWithToolBudget(BUDGET, () =>
        call(
          { ...at, include: ['forecast', 'alerts'], detail: 'standard' },
          new NOAAService(), new OpenMeteoService(), { isAvailable: () => false }, {}, {},
          new MeteoAlarmService(), undefined, new NominatimService(), undefined, national, undefined, true, undefined,
          undefined, ...beside
        )
      ).then(result => {
        Object.assign(state, { text: textOf(result) });
        onEnd?.(Date.now() - NOW);
      });
      await pass(BUDGET);
      return state.text ?? '';
    }

    it('Norway: the lookup, and for good two lists beside MeteoAlarm: the warning is shown', async () => {
      const failing = async (): Promise<never> => { throw new Error('down'); };
      const text = await shownFor({
        at: { latitude: 60.39, longitude: 5.32 },
        country: 'no',
        reads: url => (url.includes('meteoalarm') ? { data: FEED } : undefined),
        lookupDown: true,
        beside: [
          { getWarnings: failing },
          { getForecastAt: failing },
          { getWarnings: async () => ({ warnings: [], unread: [], notCounted: [], trimmed: false }) }
        ]
      });
      expect(text).toContain('Sentinel storm');
      expect(text).not.toContain('No public weather warnings were checked');
    });

    describe('Davos, beside the avalanche danger of SLF', () => {
      const LEVEL = '**Danger level: ';
      const UNREAD = "SLF's avalanche bulletin could not be read";
      const level = bulletinAt(readBulletin(recordedSlf())!, DAVOS.latitude, DAVOS.longitude)!;
      const SWISS = { slug: 'switzerland', code: 'CH' };
      const listOf = (...events: string[]): Reply => ({
        data: {
          warnings: events.map(event => {
            const { alert } = FEED.warnings[0];
            return event === 'unreadable'
              ? { uuid: 'x' }
              : { alert: { ...alert, identifier: `CH.${event}`, info: [{ ...alert.info[0], event }] } };
          })
        }
      });
      /** `slf`: whether it answers at each try. `feed`: the full list at each try. */
      const davos = (slf: boolean[], feed: Array<Reply | 'hang'>, rest: Route = () => undefined, onFirst = (): void => undefined): Promise<string> => {
        let tries = 0;
        const getBulletinAt = async (): Promise<unknown> => {
          const nth = tries++;
          await new Promise(resolve => setTimeout(resolve, 500));
          if (nth === 0) onFirst();
          if (!slf[nth]) throw new Error('down');
          return level;
        };
        return shownFor({
          at: DAVOS,
          country: 'ch',
          reads: (url, nth) => (url.endsWith('/feeds-switzerland') ? feed[Math.min(nth, feed.length) - 1] : rest(url, nth)),
          beside: [undefined, undefined, undefined, undefined, { getBulletinAt }]
        });
      };
      const feeds = (): number => count(url => url.endsWith('/feeds-switzerland'));

      it.each([true, false])('SLF comes back and the list is the same: the warning and the level (cache: %s)', async cache => {
        (CacheConfig as { enabled: boolean }).enabled = cache;
        const text = await davos([false, true], [listOf('Wind A')]);
        expect(text).toContain('Wind A');
        expect(text).toContain(LEVEL);
        expect(text).not.toContain(UNREAD);
      });

      it.each([
        { name: 'cache off', cache: false, jumpMs: 0 },
        { name: 'cache on, and the 5 minutes of the list end between the tries', cache: true, jumpMs: 301_000 }
      ])('SLF comes back and the warning is unreadable then: the warning stays ($name)', async ({ cache, jumpMs }) => {
        (CacheConfig as { enabled: boolean }).enabled = cache;
        const text = await davos([false, true], [listOf('Wind A'), listOf('unreadable')], undefined, () => void vi.setSystemTime(Date.now() + jumpMs));
        expect(feeds()).toBe(2);
        expect(text).toContain('Wind A');
        expect(text).toContain(UNREAD);
        expect(text).not.toContain('✅');
      });

      it('SLF comes back, and the short list stands in without the document of one warning: both warnings stay', async () => {
        (CacheConfig as { enabled: boolean }).enabled = false;
        const text = await davos([false, true], [listOf('Wind A', 'Wind B'), 'hang'], url => {
          if (url.includes('legacy-atom')) return { data: shortList(['A', 'B'], new Date(NOW).toISOString(), SWISS) };
          return url.endsWith('/A') ? { status: 503, data: '' } : url.endsWith('/B') ? { data: capDocument('B') } : undefined;
        });
        expect(count(url => url.includes('legacy-atom'))).toBeGreaterThan(0);
        expect(text).toContain('Wind A');
        expect(text).toContain('Wind B');
        expect(text).toContain(UNREAD);
      });

      it.each([true, false])('SLF fails at the second try, which has one more warning: the warning, and SLF as not read (cache: %s)', async cache => {
        (CacheConfig as { enabled: boolean }).enabled = cache;
        const text = await davos([true, false], [{ code: 'ECONNABORTED' }], url => {
          if (url.includes('legacy-atom')) return { data: shortList(['A', 'B'], new Date(NOW).toISOString(), SWISS) };
          if (url.endsWith('/B') && early()) return { status: 503, data: '' };
          const name = /feeds-switzerland\/(\w)$/.exec(url)?.[1];
          return name ? { data: capDocument(name) } : undefined;
        });
        expect(text).toContain('Wind A');
        expect(text).toContain('Wind B');
        expect(text).toContain(UNREAD);
        expect(text).not.toContain(LEVEL);
        expect(text).not.toContain('✅');
      });
    });

    describe('Davos, where SLF does not answer', () => {
      const run = async (reads: Route): Promise<{ text: string; endedAt: number; askedAt: number[] }> => {
        const askedAt: number[] = [];
        let endedAt = Infinity;
        const getBulletinAt = (): Promise<never> => {
          askedAt.push(Date.now() - NOW);
          return new Promise(() => undefined);
        };
        const text = await shownFor({
          at: DAVOS, country: 'ch', reads, beside: [undefined, undefined, undefined, undefined, { getBulletinAt }], onEnd: ms => { endedAt = ms; }
        });
        return { text, endedAt, askedAt };
      };

      it('the summary ends with the wait for SLF, has the warning, and says that SLF was not read', async () => {
        const { text, endedAt, askedAt } = await run(url => (url.endsWith('/feeds-switzerland') ? { data: FEED } : undefined));
        expect(text).toContain('Sentinel storm');
        expect(text).toContain("SLF's avalanche bulletin could not be read (timed out)");
        expect(text).not.toContain('✅');
        expect(askedAt).toEqual([0]);
        expect(endedAt).toBeLessThanOrEqual(11_000);
      });

      it('a warning that MeteoAlarm could not give at first is still asked for again, and no later than before', async () => {
        const { text, askedAt } = await run(url => {
          if (url.endsWith('/feeds-switzerland')) return { code: 'ECONNABORTED' };
          if (url.includes('legacy-atom')) return { data: shortList(['A', 'B'], new Date(NOW).toISOString(), { slug: 'switzerland', code: 'CH' }) };
          if (url.endsWith('/B') && early()) return { status: 503, data: '' };
          const name = /feeds-switzerland\/(\w)$/.exec(url)?.[1];
          return name ? { data: capDocument(name) } : undefined;
        });
        expect(text).toContain('Wind A');
        expect(text).toContain('Wind B');
        expect(askedAt).toEqual([0, 10_000]);
      });
    });

    describe('St. Anton, beside the avalanche danger of Tyrol', () => {
      const LEVEL = '**Danger level: ';
      const UNREAD = 'The avalanche bulletin of the Avalanche Warning Service Tyrol could not be read';
      const AUSTRIA = { slug: 'austria', code: 'AT' };
      // The recorded file, moved so that these tests stand two hours after its start
      const body = recordedCaaml();
      const moved = (time: unknown): string => new Date(Date.parse(time as string) + NOW - 2 * HOUR - DECEMBER_START).toISOString();
      for (const row of body.bulletins) {
        const { startTime, endTime } = row.validTime as { startTime: string; endTime: string };
        Object.assign(row, { publicationTime: moved(row.publicationTime), validTime: { startTime: moved(startTime), endTime: moved(endTime) } });
      }
      const listOf = (...events: string[]): Reply => ({
        data: {
          warnings: events.map(event => {
            const { alert } = FEED.warnings[0];
            return event === 'unreadable' ? { uuid: 'x' } : { alert: { ...alert, identifier: `AT.${event}`, info: [{ ...alert.info[0], event }] } };
          })
        }
      });
      const isFeed = (url: string): boolean => url.endsWith('/feeds-austria');
      let asked: string[];
      let endedAt: number;
      beforeEach(() => {
        asked = [];
        endedAt = Infinity;
      });
      /** `tyrol`: whether the service answers at each try, or hangs. `feed`: the full list at each try. */
      const anton = (tyrol: Array<boolean | 'hang'>, feed: Array<Reply | 'hang'>, rest: Route = () => undefined, onFirst = (): void => undefined): Promise<string> => {
        const getBulletin = async (service: 'AT-07'): Promise<unknown> => {
          const nth = asked.push(service) - 1;
          if (tyrol[nth] === 'hang') return new Promise(() => undefined);
          await new Promise(resolve => setTimeout(resolve, 500));
          if (nth === 0) onFirst();
          const read = readOf(service, body);
          if (!tyrol[nth] || !read.ok) throw new Error('down');
          return read.value;
        };
        return shownFor({
          at: ST_ANTON,
          country: 'at',
          reads: (url, nth) => (isFeed(url) ? feed[Math.min(nth, feed.length) - 1] : rest(url, nth)),
          beside: [undefined, undefined, undefined, undefined, undefined, { getBulletin }],
          onEnd: ms => { endedAt = ms; }
        });
      };

      it.each([true, false])('it comes back and the list is the same: the warning and the level (cache: %s)', async cache => {
        (CacheConfig as { enabled: boolean }).enabled = cache;
        const text = await anton([false, true], [listOf('Wind A')]);
        expect(text).toContain('Wind A');
        expect(text).toContain(LEVEL);
        expect(text).not.toContain(UNREAD);
      });

      it.each([
        { name: 'cache off', cache: false, jumpMs: 0 },
        { name: 'cache on, and the 5 minutes of the list end between the tries', cache: true, jumpMs: 301_000 }
      ])('it comes back and the warning is unreadable then: the warning stays ($name)', async ({ cache, jumpMs }) => {
        (CacheConfig as { enabled: boolean }).enabled = cache;
        const text = await anton([false, true], [listOf('Wind A'), listOf('unreadable')], undefined, () => void vi.setSystemTime(Date.now() + jumpMs));
        expect(count(isFeed)).toBe(2);
        expect(text).toContain('Wind A');
        expect(text).toContain(UNREAD);
        expect(text).not.toContain('✅');
      });

      it('it comes back, and the short list stands in without the document of one warning: both warnings stay', async () => {
        (CacheConfig as { enabled: boolean }).enabled = false;
        const text = await anton([false, true], [listOf('Wind A', 'Wind B'), 'hang'], url => {
          if (url.includes('legacy-atom')) return { data: shortList(['A', 'B'], new Date(NOW).toISOString(), AUSTRIA) };
          return url.endsWith('/A') ? { status: 503, data: '' } : url.endsWith('/B') ? { data: capDocument('B') } : undefined;
        });
        expect(count(url => url.includes('legacy-atom'))).toBeGreaterThan(0);
        expect(text).toContain('Wind A');
        expect(text).toContain('Wind B');
        expect(text).toContain(UNREAD);
      });

      it.each([true, false])('it fails at the second try, which has one more warning: the warning, and the level as not read (cache: %s)', async cache => {
        (CacheConfig as { enabled: boolean }).enabled = cache;
        const text = await anton([true, false], [{ code: 'ECONNABORTED' }], url => {
          if (url.includes('legacy-atom')) return { data: shortList(['A', 'B'], new Date(NOW).toISOString(), AUSTRIA) };
          if (url.endsWith('/B') && early()) return { status: 503, data: '' };
          const name = /feeds-austria\/(\w)$/.exec(url)?.[1];
          return name ? { data: capDocument(name) } : undefined;
        });
        expect(text).toContain('Wind A');
        expect(text).toContain('Wind B');
        expect(text).toContain(UNREAD);
        expect(text).not.toContain(LEVEL);
        expect(text).not.toContain('✅');
      });

      it('it does not answer: it is asked once, and the summary ends with the wait for it', async () => {
        const text = await anton(['hang'], [listOf('Wind A')]);
        expect(text).toContain('Wind A');
        expect(text).toContain(`${UNREAD} (timed out)`);
        expect(asked).toEqual(['AT-07']);
        expect(endedAt).toBeLessThanOrEqual(7_000);
      });
    });

    describe('the edge of Salzburg and Tyrol, where a higher level of Salzburg is over', () => {
      const HIGHER = 'whose bulletin has 4 High';
      const AUSTRIA = { slug: 'austria', code: 'AT' };
      const bulletin = (regionID: string, mainValue: string, startMs: number) => ({
        bulletins: [{
          validTime: { startTime: new Date(startMs).toISOString(), endTime: new Date(startMs + 24 * HOUR).toISOString() },
          regions: [{ regionID }],
          dangerRatings: [{ mainValue, validTimePeriod: 'all_day' }]
        }]
      });
      const bodies = {
        'AT-05': bulletin('AT-05-21', 'high', NOW - 25 * HOUR),
        'AT-07': bulletin('AT-07-06', 'moderate', NOW - 2 * HOUR)
      };

      /** The summary when `second` answers for one service from the second try on; undefined is a failed request. */
      const twoTries = async (cache: boolean, changed: keyof typeof bodies, second: ReturnType<typeof bulletin> | undefined, first = bodies): Promise<string> => {
        (CacheConfig as { enabled: boolean }).enabled = cache;
        const asked: string[] = [];
        const getBulletin = async (service: keyof typeof bodies): Promise<unknown> => {
          asked.push(service);
          await new Promise(resolve => setTimeout(resolve, 500));
          const isSecond = service === changed && asked.filter(one => one === service).length > 1;
          const body = isSecond ? second : first[service];
          const read = body && readOf(service, body);
          if (!read?.ok) throw new Error('down');
          return read.value;
        };
        const text = await shownFor({
          at: SALZBURG_TYROL,
          country: 'at',
          // The full list never comes. The short one has three documents that fail at the first try, and one at the second.
          reads: url => {
            if (url.endsWith('/feeds-austria')) return { code: 'ECONNABORTED' };
            if (url.includes('legacy-atom')) return { data: shortList(early() ? ['A', 'B', 'C', 'D'] : ['A', 'B'], new Date(NOW).toISOString(), AUSTRIA) };
            const name = /feeds-austria\/(\w)$/.exec(url)?.[1];
            return name === undefined ? undefined : name === 'A' ? { data: capDocument(name) } : { status: 503, data: '' };
          },
          beside: [undefined, undefined, undefined, undefined, undefined, { getBulletin }]
        });
        expect(asked.filter(one => one === changed).length).toBeGreaterThan(1);
        expect(text).toContain('Wind A');
        expect(text).not.toContain('✅');
        return text;
      };
      const damaged = {
        'AT-05': bulletin('AT-05-21', '?', NOW - 25 * HOUR),
        'AT-07': bulletin('AT-07-06', '?', NOW - 2 * HOUR)
      };

      it.each([
        ['Salzburg fails', 'AT-05', undefined], ['Salzburg is damaged', 'AT-05', damaged['AT-05']],
        ['Tyrol fails', 'AT-07', undefined], ['Tyrol is damaged', 'AT-07', damaged['AT-07']]
      ] as const)('%s at the second try, which lacks fewer warnings: both levels stay', async (_name, changed, second) => {
        for (const cache of [true, false]) {
          const text = await twoTries(cache, changed, second);
          expect(text).toContain('**Danger level: 2 Moderate**');
          expect(text).toContain(HIGHER);
        }
      });

      it.each([['fails', undefined], ['is damaged', damaged['AT-05']]] as const)('both levels are in force and Salzburg %s at the second try: its higher level stays', async (_name, second) => {
        const first = { ...bodies, 'AT-05': bulletin('AT-05-21', 'high', NOW - 2 * HOUR) };
        for (const cache of [true, false]) {
          expect(await twoTries(cache, 'AT-05', second, first)).toContain('**Danger level: 4 High**');
        }
      });

      it('a rating of Tyrol that is damaged at both tries keeps no old level of Salzburg beside its new bulletin', async () => {
        const [tyrol] = bodies['AT-07'].bulletins;
        const first = { ...bodies, 'AT-07': { bulletins: [{ ...tyrol, dangerRatings: [...tyrol.dangerRatings, { mainValue: '?', validTimePeriod: 'all_day' }] }] } };
        const text = await twoTries(false, 'AT-05', bulletin('AT-05-21', 'low', NOW - HOUR), first);
        expect(text).toContain('**Danger level: 2 Moderate**');
        expect(text).not.toContain('4 High');
      });

      it('a new bulletin of Salzburg at the second try replaces the old level', async () => {
        const text = await twoTries(false, 'AT-05', bulletin('AT-05-21', 'considerable', NOW - HOUR));
        expect(text).toContain('**Danger level: 3 Considerable**');
        expect(text).not.toContain('4 High');
      });
    });

    describe("Cortina in the evening, beside AINEVA's two bulletins", () => {
      const TODAY = '**Danger level: 3 Considerable**, above the tree line';
      const TOMORROW = '**Danger level: 3 Considerable**, above 2,200 m';
      const NEXT = '**Next bulletin, valid from 2026-12-03 12:00 AM to 2026-12-04 12:00 AM local time:** 3 Considerable above 2,200 m';
      const UNREAD = 'The avalanche bulletin of the AINEVA avalanche service Veneto could not be read';
      const TODAY_UNREAD = 'The bulletin for today could not be read (not available)';
      const ITALY = { slug: 'italy', code: 'IT' };
      // The recorded files, moved to 19:00 in Italy on the day of these tests
      const moved = (name: 'venetoDecember28' | 'venetoLatest') => {
        const body = recordedCaaml(name);
        const at = (time: unknown): string => new Date(Date.parse(time as string) + NOW + 5 * HOUR - ITALY_MIDNIGHT).toISOString();
        for (const row of body.bulletins) {
          const { startTime, endTime } = row.validTime as { startTime: string; endTime: string };
          Object.assign(row, { publicationTime: at(row.publicationTime), validTime: { startTime: at(startTime), endTime: at(endTime) } });
        }
        return body;
      };
      const reads = {
        both: withNext('IT-34', moved('venetoDecember28'), moved('venetoLatest')),
        todayUnread: withoutToday('IT-34', moved('venetoLatest'))
      };
      type Veneto = keyof typeof reads | 'down';
      const listOf = (...events: string[]): Reply => ({
        data: {
          warnings: events.map(event => {
            const { alert } = FEED.warnings[0];
            return event === 'unreadable' ? { uuid: 'x' } : { alert: { ...alert, identifier: `IT.${event}`, info: [{ ...alert.info[0], event }] } };
          })
        }
      });
      const isFeed = (url: string): boolean => url.endsWith('/feeds-italy');
      let askedAt: number[];
      beforeEach(() => { askedAt = []; });
      const cortina = (veneto: Veneto[], feed: Array<Reply | 'hang'>, rest: Route = () => undefined): Promise<string> => {
        const getBulletin = async (): Promise<unknown> => {
          const given = veneto[Math.min(askedAt.push(Date.now() - NOW), veneto.length) - 1];
          await new Promise(resolve => setTimeout(resolve, 500));
          const read = given === 'down' ? undefined : reads[given];
          if (!read?.ok) throw new Error('down');
          return read.value;
        };
        return shownFor({
          at: CORTINA,
          country: 'it',
          reads: (url, nth) => (isFeed(url) ? feed[Math.min(nth, feed.length) - 1] : rest(url, nth)),
          beside: [undefined, undefined, undefined, undefined, undefined, { getBulletin }]
        });
      };
      const withDocuments: Route = url => {
        if (url.includes('legacy-atom')) return { data: shortList(['A', 'B'], new Date(NOW).toISOString(), ITALY) };
        return url.endsWith('/A') ? { status: 503, data: '' } : url.endsWith('/B') ? { data: capDocument('B') } : undefined;
      };

      describe.each<[Veneto, string]>([['down', UNREAD], ['todayUnread', TODAY_UNREAD]])('%s at the first try, and read at the second', (first, gap) => {
        it.each([true, false])('the list is the same: the warning and both levels (cache: %s)', async cache => {
          (CacheConfig as { enabled: boolean }).enabled = cache;
          const text = await cortina([first, 'both'], [listOf('Wind A')]);
          expect(askedAt).toHaveLength(2);
          for (const part of ['Wind A', TODAY, NEXT]) expect(text).toContain(part);
          expect(text).not.toContain(gap);
          expect(text).not.toContain('✅');
        });

        it('the warning is unreadable then: the warning stays, with the first answer', async () => {
          (CacheConfig as { enabled: boolean }).enabled = false;
          const text = await cortina([first, 'both'], [listOf('Wind A'), listOf('unreadable')]);
          expect(count(isFeed)).toBe(2);
          expect(text).toContain('Wind A');
          expect(text).toContain(gap);
          expect(text).not.toContain('✅');
        });

        it('the short list stands in then, without the document of one warning: both warnings stay', async () => {
          (CacheConfig as { enabled: boolean }).enabled = false;
          const text = await cortina([first, 'both'], [listOf('Wind A', 'Wind B'), 'hang'], withDocuments);
          expect(count(url => url.includes('legacy-atom'))).toBeGreaterThan(0);
          for (const part of ['Wind A', 'Wind B', gap]) expect(text).toContain(part);
        });
      });

      it.each<[Veneto, string]>([['down', UNREAD], ['todayUnread', TODAY_UNREAD]])(
        '%s at the second try, which has one more warning: the warning, and no level of the first try', async (second, gap) => {
          (CacheConfig as { enabled: boolean }).enabled = false;
          const text = await cortina(['both', second], [{ code: 'ECONNABORTED' }], url => {
            if (url.includes('legacy-atom')) return { data: shortList(['A', 'B'], new Date(NOW).toISOString(), ITALY) };
            if (url.endsWith('/B') && early()) return { status: 503, data: '' };
            const name = /feeds-italy\/(\w)$/.exec(url)?.[1];
            return name ? { data: capDocument(name) } : undefined;
          });
          for (const part of ['Wind A', 'Wind B', gap]) expect(text).toContain(part);
          expect(text).not.toContain(TODAY);
          expect(text.includes(TOMORROW)).toBe(second === 'todayUnread');
          expect(text).not.toContain('✅');
        }
      );

      it("today's that stays unread is asked for at the times of a failed bulletin, and no ✅ comes for an empty list", async () => {
        const text = await cortina(['todayUnread'], [listOf()]);
        const times = askedAt;
        expect(text).toContain(TODAY_UNREAD);
        expect(text).not.toContain('✅');
        askedAt = [];
        vi.setSystemTime(NOW);
        await cortina(['down'], [listOf()]);
        expect(times).toHaveLength(2);
        expect(askedAt).toEqual(times);
      });
    });

    describe('Tromsø, where NVE refuses the avalanche regions once', () => {
      const LEVEL = '**Avalanche danger (NVE), Tromsø:** ';
      const UNREAD = "NVE's avalanche forecast could not be read";
      const { regions, tromso } = recordedNve();
      // The recorded days, moved to the clock of these tests
      const days = tromso.map((row, nth) => ({ ...row, ValidFrom: `2026-12-0${2 + nth}T00:00:00`, ValidTo: `2026-12-0${2 + nth}T23:59:59` }));
      const { alert } = FEED.warnings[0];
      const wind = { alert: { ...alert, identifier: 'M.A', info: [{ ...alert.info[0], event: 'Wind', headline: 'Headline M.A' }] } };
      const unreadable = { uuid: 'x' };
      const urls = {
        meteoAlarm: (url: string) => url.endsWith('/feeds-norway'),
        regions: (url: string) => url.endsWith('/Region/0'),
        days: (url: string) => url.includes('/avalanche/') && !url.endsWith('/Region/0'),
        landslides: (url: string) => url.includes('/landslide/'),
        floods: (url: string) => url.includes('/flood/'),
        metNorway: (url: string) => url.includes('/metalerts/')
      };

      it.each([
        { name: 'the warning is unreadable at the second try: it stays, and the level is not shown', second: [unreadable], hasLevel: false },
        { name: 'both tries have the warning: it is shown with the level', second: [wind, unreadable], hasLevel: true }
      ])('$name', async ({ second, hasLevel }) => {
        (CacheConfig as { enabled: boolean }).enabled = false;
        const text = await shownFor({
          at: TROMSO,
          country: 'no',
          reads: (url, nth) => {
            if (urls.meteoAlarm(url)) return { data: { warnings: nth === 1 ? [wind] : second } };
            if (urls.regions(url)) return nth === 1 ? { status: 403, data: '' } : { data: regions };
            if (urls.days(url)) return { data: days };
            if (urls.landslides(url)) return { data: landslideXml('feed-quiet') };
            return urls.metNorway(url) ? { data: { features: [], lastChange: new Date(NOW).toISOString() } } : undefined;
          },
          beside: [
            new MetAlertsService(), new AvalancheForecastService(), new LandslideWarningsService(), new LandslideWarningsService({ hazard: 'flood' })
          ]
        });
        expect(text).toContain('Headline M.A');
        expect(text.includes(LEVEL)).toBe(hasLevel);
        expect(text.includes(UNREAD)).toBe(!hasLevel);
        expect(text).not.toContain('✅');
        // MET Norway's terms ask for a hold of its list, so the second try makes no request for it
        expect(Object.values(urls).map(count)).toEqual([2, 2, 1, 2, 0, 1]);
      });

      it.each([
        { name: 'level 5 is read at the second try, after level 1: level 5 is shown', later: '5 Very high', hasWind: false },
        { name: 'the level is the same at both: the warning is shown with it', later: '1 Low', hasWind: true }
      ])('the warning is unreadable at the second try, made for the landslides: $name', async ({ later, hasWind }) => {
        (CacheConfig as { enabled: boolean }).enabled = false;
        const newer = days.map((row, nth) => (nth === 0 ? { ...row, DangerLevel: later[0], DangerLevelName: later } : row));
        const text = await shownFor({
          at: TROMSO,
          country: 'no',
          reads: (url, nth) => {
            if (urls.meteoAlarm(url)) return { data: { warnings: [nth === 1 ? wind : unreadable] } };
            if (urls.regions(url)) return { data: regions };
            if (urls.days(url)) return { data: nth === 1 ? days : newer };
            if (urls.landslides(url)) return nth === 1 ? { status: 403, data: '' } : { data: landslideXml('feed-quiet') };
            return urls.metNorway(url) ? { data: { features: [], lastChange: new Date(NOW).toISOString() } } : undefined;
          },
          beside: [
            new MetAlertsService(), new AvalancheForecastService(), new LandslideWarningsService(), new LandslideWarningsService({ hazard: 'flood' })
          ]
        });
        expect(count(urls.days)).toBe(2);
        expect(text).toContain(`${LEVEL}today ${later}`);
        expect(text.includes('Headline M.A')).toBe(hasWind);
        expect(text).not.toContain('✅');
      });
    });

    it('the Netherlands: one document of the short list: only the list and that document are asked for again', async () => {
      const text = await shownFor({
        at: { latitude: 52.37, longitude: 4.9 },
        country: 'nl',
        reads: url => {
          if (url.includes('legacy-atom')) return { data: shortList(['a', 'b'], new Date(NOW).toISOString()) };
          const name = /feeds-netherlands\/(\w)$/.exec(url)?.[1];
          if (name === 'b' && early()) return { status: 503, data: '' };
          return name ? { data: capDocument(name) } : undefined;
        }
      });
      expect(text).toContain('Wind a');
      expect(text).toContain('Wind b');
      expect(count(url => url.includes('legacy-atom'))).toBe(2);
      expect(count(url => url.endsWith('/a'))).toBe(1);
    });

    describe('the Netherlands, other gaps in the short list', () => {
      const lists = (): number => count(url => url.includes('legacy-atom'));
      const shown = (names: string[], list: { delay?: number }, answer: (name: string) => Reply | undefined): Promise<string> =>
        shownFor({
          at: { latitude: 52.37, longitude: 4.9 },
          country: 'nl',
          reads: url => {
            if (url.includes('legacy-atom')) {
              return { data: shortList(names, new Date(NOW).toISOString()), ...(lists() === 1 && list) };
            }
            const name = /feeds-netherlands\/(\w+)$/.exec(url)?.[1];
            return name ? answer(name) ?? { data: capDocument(name) } : undefined;
          }
        });

      it('a list that came too late to start its documents: they are read at the later try', async () => {
        const text = await shown(['a', 'b'], { delay: 21_000 }, () => undefined);
        expect(text).toContain('Wind a');
        expect(text).toContain('Wind b');
        expect(lists()).toBe(2);
      });

      it.each([
        { name: 'one identifier and another sent time', id: 'NL.a', sent: '08:17:10' },
        { name: 'one identifier and one sent time', id: 'NL.a', sent: '08:16:10' },
        { name: 'two identifiers', id: 'NL.b', sent: '08:17:10' }
      ])('a second warning that is there at the later try, with more gaps: both are shown, $name', async ({ id, sent }) => {
        const text = await shownFor({
          at: { latitude: 52.37, longitude: 4.9 },
          country: 'nl',
          reads: url => {
            if (url.includes('legacy-atom')) {
              return { data: shortList(['a', { name: 'b', identifier: id }, ...(early() ? [] : ['c', 'd'])], new Date(NOW).toISOString()) };
            }
            if (url.endsWith('/a')) return { data: capDocument('a') };
            if (url.endsWith('/b') && !early()) {
              return { data: capDocument('b', { event: 'Flood' }).replace('NL.b', id).replace('08:16:10', sent) };
            }
            return /\/[bcd]$/.test(url) ? { status: 503, data: '' } : undefined;
          }
        });
        expect(text).toContain('Wind a');
        expect(text).toContain('Flood');
        expect(lists()).toBe(2);
      });

      it('a warning that ends during the call, beside a document that is down for good: not shown', async () => {
        const text = await shown(['a', 'b'], {}, name =>
          name === 'a' ? { data: capDocument('a', { expires: new Date(NOW + 5_000).toISOString() }) } : { status: 503, data: '' });
        expect(lists()).toBe(2);
        expect(text).not.toContain('Wind a');
        expect(text).toContain('1 entry in the MeteoAlarm feed could not be read');
        expect(text).not.toContain('✅');
      });

      it.each([true, false].flatMap(cache => [
        { cache, field: 'instruction', first: '<instruction>Leave the harbour</instruction><area>', printed: 'Leave the harbour' },
        { cache, field: 'urgency', first: '<urgency>Immediate</urgency><area>', printed: '**Urgency:** Immediate' },
        { cache, field: 'certainty', first: '<certainty>Observed</certainty><area>', printed: '**Certainty:** Observed' },
        { cache, field: 'sender', first: '<senderName>KNMI office</senderName><area>', printed: '**Sender:** KNMI office' }
      ]))('a warning in force that comes again without its $field, while another one ends: the first text stays (cache: $cache)', async ({ cache, field, first, printed }) => {
        (CacheConfig as { enabled: boolean }).enabled = cache;
        const text = await shownFor({
          at: { latitude: 52.37, longitude: 4.9 },
          country: 'nl',
          reads: url => {
            if (url.includes('legacy-atom')) {
              return { data: shortList(['a', { name: early() ? 'b' : 'p', identifier: 'NL.b' }, 'c'], new Date(NOW).toISOString()) };
            }
            if (url.endsWith('/a')) return { data: capDocument('a', { expires: new Date(NOW + 5_000).toISOString() }) };
            if (url.endsWith('/c')) return { status: 503, data: '' };
            if (!/\/[bp]$/.test(url)) return undefined;
            // One element of each kind: the one of the document goes when the row sets it
            const document = early() && field !== 'instruction' && field !== 'sender'
              ? capDocument('b').replace(new RegExp(`<${field}>\\w+</${field}>`), '')
              : capDocument('b');
            return { data: document.replace('<area>', early() ? first : '<area>') };
          }
        });
        expect(lists()).toBe(2);
        expect(text).toContain('Wind b');
        expect(text).toContain(printed);
      });

      it('a list over its limit, with all the documents of the limit read: not asked again', async () => {
        await shown(Array.from({ length: 1_001 }, (_, nth) => `d${nth}`), {}, () => undefined);
        expect(lists()).toBe(1);
        expect(count(url => /feeds-netherlands\/d/.test(url))).toBe(1_000);
      });

      it.each([{ name: 'refused (403)', reply: { status: 403, data: '' } }, { name: 'empty', reply: { data: '' } }])(
        'a document that is $name for a moment: the list and that document are requested once more, and its warning is shown',
        async ({ reply }) => {
          const text = await shown(['a', 'b'], {}, name => (name === 'b' && early() ? reply : undefined));
          expect(text).toContain('Wind b');
          expect(lists()).toBe(2);
          expect(count(url => url.endsWith('/b'))).toBe(2);
          expect(count(url => url.endsWith('/a'))).toBe(1);
        }
      );
    });

    describe('Bahrain: the English edition fails at the first try and the Arabic one at the second', () => {
      const HOST = 'https://cap-sources.s3.amazonaws.com';
      const cap = (name: string, language: string, expires: string): string =>
        '<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
        `<identifier>BH-${name}</identifier><sender>x@example.org</sender><sent>2026-12-02T12:00:00+03:00</sent>` +
        `<status>Actual</status><msgType>Alert</msgType><scope>Public</scope><info><language>${language}</language>` +
        `<event>${name}</event><urgency>Immediate</urgency><severity>Moderate</severity><certainty>Observed</certainty>` +
        `<expires>${expires}</expires><headline>Headline ${name}</headline><area><areaDesc>Bahrain</areaDesc></area></info></alert>`;
      const rss = (folder: string, names: string[]): string =>
        `<?xml version="1.0"?><rss version="2.0"><channel><title>BH</title><link>${HOST}/${folder}/rss.xml</link>` +
        names.map(name => `<item><guid isPermaLink="false">${name}</guid><link>${HOST}/${folder}/${name}.xml</link></item>`).join('') +
        '</channel></rss>';
      const inFiveSeconds = new Date(NOW + 5_000).toISOString();

      it.each([
        { name: 'cache off, the flood states English', cache: false, language: 'en', beside: ['wind'] },
        { name: 'cache off, the flood states a language with no feed', cache: false, language: 'fa', beside: ['wind'] },
        { name: 'cache off, the flood alone', cache: false, language: 'en', beside: [] },
        { name: 'cache off, control: the flood states Arabic', cache: false, language: 'ar', beside: ['wind'] },
        { name: 'cache on', cache: true, language: 'en', beside: ['wind'] }
      ])('a flood warning of the Arabic feed is in force: shown, $name', async ({ cache, language, beside }) => {
        (CacheConfig as { enabled: boolean }).enabled = cache;
        const text = await shownFor({
          at: { latitude: 26.07, longitude: 50.55 }, country: 'bh', national: new NationalCapService(),
          reads: url => {
            const folder = /\/(bh-meteo-\w\w)\//.exec(url)?.[1];
            if (!folder) return undefined;
            // A refusal gets no retry, so each try has one edition
            if (folder.endsWith('en') ? early() : !early()) return { status: 403, data: '' };
            if (url.endsWith('rss.xml')) return { data: rss(folder, folder.endsWith('en') ? [] : [...beside, 'flood']) };
            return { data: url.endsWith('wind.xml') ? cap('wind', 'ar', inFiveSeconds) : cap('flood', language, '2026-12-04T00:00:00+00:00') };
          }
        });
        expect(text).toContain('Headline flood');
        // The second answer: without a cache, with what the Arabic edition gave to the first try, marked; with one, the
        // kept Arabic list makes it whole
        expect(text.includes('The Arabic edition of the')).toBe(!cache);
        expect(text.includes('could not be read again')).toBe(!cache);
        expect(text).not.toContain('The English edition of the');
        expect(text).not.toContain('✅');
      });
    });

    describe('Jakarta', () => {
      const INDEX = 'alerts/nowcast/en';
      const document = (nth: number, expires = '2026-12-04T00:00:00+00:00'): string =>
        '<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
        `<identifier>BMKG-${nth}</identifier><sender>x@example.org</sender><sent>2026-12-02T19:00:00+07:00</sent>` +
        '<status>Actual</status><msgType>Alert</msgType><scope>Public</scope><info><language>en</language>' +
        '<event>Thunderstorm</event><urgency>Immediate</urgency><severity>Moderate</severity><certainty>Observed</certainty>' +
        `<expires>${expires}</expires><headline>Test headline ${nth}</headline><area><areaDesc>Area</areaDesc>` +
        '<polygon>-7,106 -7,108 -5,108 -5,106 -7,106</polygon></area></info></alert>';
      const index = '<?xml version="1.0"?><rss version="2.0"><channel><title>BMKG</title><link>https://www.bmkg.go.id</link>' +
        [0, 1].map(nth => `<item><guid isPermaLink="false">d-${nth}</guid><link>https://www.bmkg.go.id/alerts/nowcast/doc/d-${nth}.xml</link></item>`).join('') +
        '</channel></rss>';
      const reads = (down: () => boolean): Route => url => {
        if (url.endsWith(INDEX)) return { data: index };
        const nth = /doc\/d-(\d)\.xml$/.exec(url)?.[1];
        if (nth === '0' && down()) return { status: 503, data: '' };
        return nth ? { data: document(Number(nth)) } : undefined;
      };
      const documents = (nth: number): number => count(url => url.endsWith(`d-${nth}.xml`));
      const JAKARTA = { at: { latitude: -6.2, longitude: 106.8 }, country: 'id' };

      it('one document: with the cache on, that document alone is requested again, and its warning is shown', async () => {
        const text = await shownFor({ ...JAKARTA, national: new NationalCapService(), reads: reads(early) });
        expect(text).toContain('Test headline 0');
        expect(text).toContain('Test headline 1');
        expect(count(url => url.endsWith(INDEX))).toBe(1);
        expect(documents(1)).toBe(1);
        expect(documents(0)).toBe(3);
      });

      describe.each([{ cache: true }, { cache: false }])('document 0 is down for good (cache: $cache)', ({ cache }) => {
        const withEnd = (expires: string): Promise<string> => {
          (CacheConfig as { enabled: boolean }).enabled = cache;
          return shownFor({
            ...JAKARTA, national: new NationalCapService(),
            reads: (url, nth) => (url.endsWith('d-1.xml') ? { data: document(1, expires) } : reads(() => true)(url, nth))
          });
        };
        const NOT_LOADED = '1 alert in the BMKG feed could not be loaded';

        it('a warning that ends during the call is not shown, and there is no all-clear', async () => {
          const text = await withEnd(new Date(NOW + 5_000).toISOString());
          // Two tries, each with one retry
          expect(documents(0)).toBe(4);
          expect(text).not.toContain('Test headline 1');
          expect(text).toContain('No alert in force among those that could be read');
          expect(text).toContain(NOT_LOADED);
          expect(text).not.toContain('✅');
        });

        it.each([{ name: 'no certain end', end: '2026-12-04 00:00' }, { name: 'an end in 2099', end: '2099-01-01T00:00:00Z' }])(
          'control: a warning with $name is shown',
          async ({ end }) => {
            const text = await withEnd(end);
            expect(text).toContain('Test headline 1');
            expect(text).toContain(NOT_LOADED);
          }
        );
      });

      it.each([
        { feed: 'Jakarta, with a request limit', country: 'id', at: JAKARTA.at, asked: 1 },
        { feed: 'Botswana, with none', country: 'bw', at: { latitude: -24.65, longitude: 25.91 }, asked: 2 }
      ])('a document refused (403) for a moment, $feed: requested $asked times in all', async ({ country, at, asked }) => {
        const feedIndex = (url: string): boolean => url.endsWith(INDEX) || url.endsWith('rss.xml');
        const text = await shownFor({
          country, at, national: new NationalCapService(),
          reads: url => {
            if (url.endsWith('rss.xml')) return { data: index.replace(/www\.bmkg\.go\.id\/alerts\/nowcast\/doc/g, 'cap-sources.s3.amazonaws.com/bw-met-en') };
            if (/\/d-0\.xml$/.test(url) && early()) return { status: 403, data: '' };
            const nth = /\/d-(\d)\.xml$/.exec(url)?.[1];
            return nth ? { data: document(Number(nth)) } : reads(() => false)(url, 1);
          }
        });
        expect(text).toContain('Test headline 1');
        expect(text.includes('Test headline 0')).toBe(asked === 2);
        expect([documents(0), documents(1), count(feedIndex)]).toEqual([asked, 1, 1]);
      });

      it.each([
        { feed: 'Jakarta, with a request limit', country: 'id', at: JAKARTA.at, reply: { status: 403, data: '' }, asked: 1 },
        { feed: 'Jakarta, and the document is empty', country: 'id', at: JAKARTA.at, reply: { data: '' }, asked: 1 },
        { feed: 'Botswana, with none', country: 'bw', at: { latitude: -24.65, longitude: 25.91 }, reply: { status: 403, data: '' }, asked: 2 }
      ])('one document down for a moment and one refused for good, $feed: the refused one is requested $asked times', async ({ country, at, reply, asked }) => {
        const text = await shownFor({
          country, at, national: new NationalCapService(),
          reads: url => {
            if (url.endsWith('rss.xml')) return { data: index.replace(/www\.bmkg\.go\.id\/alerts\/nowcast\/doc/g, 'cap-sources.s3.amazonaws.com/bw-met-en') };
            if (url.endsWith('/d-1.xml')) return reply;
            if (url.endsWith('/d-0.xml')) return early() ? { status: 503, data: '' } : { data: document(0) };
            return reads(() => false)(url, 1);
          }
        });
        expect(text).toContain('Test headline 0');
        expect(text).not.toContain('Test headline 1');
        expect(text).toMatch(/1 (?:warning|alert|entry)[^\n]*could not be loaded/);
        expect(documents(1)).toBe(asked);
      });

      it('with the cache off, no list is looked up for another try', () => {
        const national = new NationalCapService();
        const read = vi.spyOn((national as unknown as { cache: { get(key: string): unknown } }).cache, 'get');
        national.askAgainForDocuments('id');
        expect(read).toHaveBeenCalledOnce();
        (CacheConfig as { enabled: boolean }).enabled = false;
        national.askAgainForDocuments('id');
        expect(read).toHaveBeenCalledOnce();
      });

      it('a refused document of a publisher with a request limit: the kept list stays, also when another try is prepared', async () => {
        const national = new NationalCapService();
        route = url => (url.endsWith('d-0.xml') ? { status: 403, data: '' } : reads(() => false)(url, 1));
        void national.getWarnings('id');
        await pass(5_000);
        const before = requests.length;
        expect(before).toBe(3);
        national.askAgainForDocuments('id');
        await national.getWarnings('id');
        expect(requests).toHaveLength(before);
      });

      it('get_alerts alone gives the kept list again, with no request, also after such a summary', async () => {
        const national = new NationalCapService();
        await shownFor({ ...JAKARTA, national, reads: reads(() => true) });
        const before = requests.length;
        const kept = await national.getWarnings('id');
        expect(kept.unavailableCount).toBe(1);
        expect(requests).toHaveLength(before);
      });

      it('a document that the request limit of the publisher keeps back is not asked for sooner', async () => {
        const national = new NationalCapService({ feeds: { id: { ...NATIONAL_CAP_FEEDS.id, documentRefusalPauseMinutes: 1 } } });
        const limited: Route = url => (url.endsWith('d-1.xml') ? { status: 429, data: '' } : reads(() => false)(url, 1));
        const text = await shownFor({ ...JAKARTA, national, reads: limited });
        expect(text).toContain('Test headline 0');
        // The pause is over, and the list still stays for its five minutes
        await vi.advanceTimersByTimeAsync(120_000);
        const before = requests.length;
        national.askAgainForDocuments('id');
        await national.getWarnings('id');
        expect(requests).toHaveLength(before);
        expect(documents(1)).toBe(1);
      });

      it('the index is not used past the five minutes of the first list', async () => {
        const national = new NationalCapService();
        await shownFor({ ...JAKARTA, national, reads: reads(() => true) });
        const indexes = (): number => count(url => url.endsWith(INDEX));
        expect(indexes()).toBe(1);
        // The first list is from the first 5 s; the second one from after 6 s must end with it
        await vi.advanceTimersByTimeAsync(CacheConfig.ttl.alerts - BUDGET + 5_000);
        void national.getWarnings('id');
        await pass(1_000);
        expect(indexes()).toBe(2);
        await pass(20_000);
        // Forgotten just before its end, and asked for after it
        await vi.advanceTimersByTimeAsync(CacheConfig.ttl.alerts - 30_000);
        national.askAgainForDocuments('id');
        await vi.advanceTimersByTimeAsync(60_000);
        void national.getWarnings('id');
        await pass(1_000);
        expect(indexes()).toBe(3);
      });
    });
  });
});

// ---------------------------------------------------------------------------
// The fault itself, through the dispatch
// ---------------------------------------------------------------------------

describe('Open-Meteo never answers, for a place in Germany', () => {
  it('the warning is shown, and the call ends at 30 s', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      now: NOW + 3_600_000
    });
    const originalAdapter = axios.defaults.adapter;
    axios.defaults.adapter = config => {
      const url = `${config.baseURL ?? ''}${config.url ?? ''}`;
      const ok = (data: unknown): Promise<AxiosResponse> =>
        Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config });
      if (url.includes('/reverse')) return ok({ address: { country_code: 'de' } });
      if (url.includes('meteoalarm')) return ok(FEED);
      if (url.includes(METNO)) return ok(metnoBody());
      return new Promise<AxiosResponse>(() => undefined);
    };
    const folder = mkdtempSync(join(tmpdir(), 'weather-mcp-concurrency-'));
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(folder, 'locations.json')) });
    const client = new Client({ name: 'summary-concurrency-test', version: '0.0.0' });
    const drain = async (): Promise<void> => {
      for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
    };
    const pass = async (ms: number): Promise<void> => {
      for (let done = 0; done < ms; done += 250) {
        await vi.advanceTimersByTimeAsync(Math.min(250, ms - done));
        await drain();
      }
    };
    try {
      await server.connect(serverSide);
      await client.connect(clientSide);
      await drain();
      let answer: Result | undefined;
      void client
        .callTool({
          name: 'get_weather_summary',
          arguments: { ...HALLE, include: ['current', 'forecast', 'alerts', 'air_quality'], detail: 'standard' }
        })
        .then(result => {
          answer = result as Result;
        });
      await pass(29_999);
      expect(answer).toBeUndefined();
      await pass(1);
      expect(answer).toBeDefined();
      const text = textOf(answer as Result);
      expect(text).toContain('Sentinel storm');
      expect(text).not.toContain('## alerts (unavailable)');
      expect(text).toContain('## current (unavailable)');
      expect(text).toContain('*Open-Meteo is not responding; showing MET Norway model data instead.*');
    } finally {
      await client.close();
      axios.defaults.adapter = originalAdapter;
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
