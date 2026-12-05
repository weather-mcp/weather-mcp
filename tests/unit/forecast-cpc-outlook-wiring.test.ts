/**
 * The CPC 6-10 / 8-14 day outlook section wired into `get_forecast`
 * (T5 of .devdocs/plan-cpc-extended-outlook-impl.md; G10, G19, G85, G93, G126).
 *
 * Drives the real `handleGetForecast` and the real `resolveCpcOutlookSection` with
 * a fake `CpcOutlookService` (the 14th argument) that counts calls (G213) and plain
 * fake forecast services. The SPC and solar resolvers are module-mocked so the
 * placement row can make both yield text. The footer of the section always holds the
 * phrase "equal chances", so assertions read the window lines, never that phrase.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const spcMock = vi.hoisted(() => ({ lines: '' }));
const solarMock = vi.hoisted(() => ({ text: '' }));

vi.mock('../../src/handlers/spcOutlookLine.js', () => ({
  resolveSpcOutlookLines: vi.fn(() => Promise.resolve(spcMock.lines)),
}));
vi.mock('../../src/handlers/solarSection.js', () => ({
  resolveSolarSection: vi.fn(() => Promise.resolve(solarMock.text)),
}));

import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { CPC_OUTLOOK_HEADING, type CpcOutlookLayer, type CpcOutlookOutcome } from '../../src/utils/cpcOutlook.js';
import type { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import type { SpcService } from '../../src/services/spc.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ForecastPeriod } from '../../src/types/noaa.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { MetnoDailyAggregate } from '../../src/utils/metnoParse.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { criticalAlertBannerFromError } from '../../src/handlers/criticalAlertBanner.js';
import { cpcOutlookFake } from '../helpers/cpcOutlookFake.js';

const NOW = Date.UTC(2026, 11, 4, 20, 0);
const KANSAS_CITY = { latitude: 39.0997, longitude: -94.5786 };
// Inside the CPC CONUS box (49.5 N) and outside isInUS (49.4 N): `auto` routes to Open-Meteo.
const NORTH_EDGE = { latitude: 49.45, longitude: -100.0 };

const SPC_LINE = '⛈️ **SPC convective outlook:** Marginal Risk (level 1 of 5)';
const SOLAR_TEXT = '\n## Solar\n- day\n';
const WINDOW_6_10 = '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal';
const WINDOW_8_14 = '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal';

const category = (cat: 'Above' | 'Below' | 'Normal', prob: number, startDay: number, endDay: number): CpcOutlookOutcome => ({
  kind: 'category',
  cat,
  prob,
  startMs: Date.UTC(2026, 11, startDay),
  endMs: Date.UTC(2026, 11, endDay),
  issuedMs: Date.UTC(2026, 11, 4),
});

function answerFor(window: string, variable: string): CpcOutlookOutcome {
  if (window === '6-10') return variable === 'temperature' ? category('Above', 50, 10, 14) : category('Normal', 36, 10, 14);
  return variable === 'temperature' ? category('Above', 40, 12, 18) : category('Above', 33, 12, 18);
}

function fakeOutlook() {
  return cpcOutlookFake((w, v) => Promise.resolve(answerFor(w, v) as CpcOutlookLayer));
}

function period(index: number): ForecastPeriod {
  const start = Date.UTC(2026, 11, 4, 12) + index * 12 * 3_600_000;
  const iso = (ms: number) => `${new Date(ms - 6 * 3_600_000).toISOString().slice(0, 19)}-06:00`;
  return {
    number: index + 1,
    name: `P${index + 1}`,
    startTime: iso(start),
    endTime: iso(start + 12 * 3_600_000),
    isDaytime: index % 2 === 0,
    temperature: 40,
    temperatureUnit: 'F',
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
    windSpeed: '5 mph',
    windDirection: 'N',
    icon: '',
    shortForecast: 'Sunny',
    detailedForecast: 'Sunny.',
  } as ForecastPeriod;
}

function fakeNoaa() {
  const response = {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2026-12-04T00:00:00-06:00',
      updateTime: '2026-12-04T00:00:00-06:00',
      validTimes: '2026-12-04T00:00:00-06:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 250 },
      periods: Array.from({ length: 14 }, (_, i) => period(i)),
    },
  };
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'EAX', gridX: 1, gridY: 1, timeZone: 'America/Chicago' } }),
    getForecast: vi.fn().mockResolvedValue(response),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed')),
    getAlerts: vi.fn().mockRejectedValue(new Error('not exercised')),
  };
}

function omBody(): OpenMeteoForecastResponse {
  return {
    latitude: 39.1,
    longitude: -94.58,
    generationtime_ms: 0.1,
    utc_offset_seconds: -21600,
    timezone: 'America/Chicago',
    timezone_abbreviation: 'CST',
    elevation: 250,
    daily: {
      time: ['2026-12-04', '2026-12-05'],
      temperature_2m_max: [45, 47],
      temperature_2m_min: [30, 31],
    },
  };
}

function fakeOpenMeteo(impl?: () => Promise<OpenMeteoForecastResponse>) {
  return {
    getForecast: vi.fn(impl ?? (() => Promise.resolve(omBody()))),
    getModelComparison: vi.fn().mockRejectedValue(new Error('not exercised')),
    getEnsembleSpread: vi.fn().mockRejectedValue(new Error('not exercised')),
    getNowcast: vi.fn().mockRejectedValue(new Error('not exercised')),
    getSeasonal: vi.fn().mockRejectedValue(new Error('not exercised')),
    getWeatherDescription: vi.fn((c: number) => `WX-${c}`),
  };
}

function metnoAggregate(): MetnoDailyAggregate {
  const days = Array.from({ length: 3 }, (_, i) => ({
    date: `2026-12-0${4 + i}`,
    startsAt: `2026-12-0${4 + i}T00:00:00.000-06:00`,
    hoursCovered: 24,
    complete: true,
    temperatureMaxC: 7,
    temperatureMinC: 0,
    temperatureBasis: 'window' as const,
    precipitationMm: 0,
    precipitationProbabilityMaxPct: 10,
    windSpeedMaxMps: 4,
    windFromDirectionDeg: 180,
    symbolCode: 'cloudy',
  }));
  return {
    timezone: 'America/Chicago',
    elevationM: 250,
    days,
    completeDayCount: 3,
    entriesSeen: 12,
    entriesAggregated: 12,
    entriesTrimmed: false,
  } as MetnoDailyAggregate;
}

const STORE = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
const NCEI = { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService;

interface Opts {
  outlook?: ReturnType<typeof fakeOutlook> | undefined;
  noaa?: ReturnType<typeof fakeNoaa>;
  om?: ReturnType<typeof fakeOpenMeteo>;
  metno?: { getForecast: ReturnType<typeof vi.fn> };
  spc?: boolean;
}

async function run(args: Record<string, unknown>, o: Opts = {}): Promise<string> {
  const spc = o.spc ? ({} as SpcService) : undefined;
  const result = await handleGetForecast(
    args,
    (o.noaa ?? fakeNoaa()) as unknown as NOAAService,
    (o.om ?? fakeOpenMeteo()) as unknown as OpenMeteoService,
    STORE,
    {} as GeocodingService,
    NCEI,
    undefined,
    undefined,
    o.metno as unknown as MetnoService | undefined,
    spc,
    undefined,
    undefined,
    undefined,
    o.outlook as unknown as CpcOutlookService | undefined
  );
  return result.content.map((c) => c.text).join('\n');
}

describe('get_forecast CPC outlook wiring', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    spcMock.lines = '';
    solarMock.text = '';
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('renders on every forecast path', () => {
    it('NOAA daily', async () => {
      const outlook = fakeOutlook();
      const text = await run({ ...KANSAS_CITY, source: 'noaa', days: 7 }, { outlook });
      expect(text).toContain('P1');
      expect(text).toContain(CPC_OUTLOOK_HEADING);
      expect(text).toContain(WINDOW_6_10);
      expect(text).toContain(WINDOW_8_14);
      expect(outlook.getOutlookLayer).toHaveBeenCalledTimes(4);
    });

    it('NOAA hourly', async () => {
      const outlook = fakeOutlook();
      const noaa = fakeNoaa();
      const text = await run({ ...KANSAS_CITY, source: 'noaa', granularity: 'hourly', days: 7 }, { outlook, noaa });
      expect(noaa.getHourlyForecast).toHaveBeenCalled();
      expect(text).toContain(WINDOW_6_10);
      expect(outlook.getOutlookLayer).toHaveBeenCalledTimes(4);
    });

    it('Open-Meteo daily', async () => {
      const outlook = fakeOutlook();
      const text = await run({ ...KANSAS_CITY, source: 'openmeteo', days: 7 }, { outlook });
      expect(text).toContain('High 45°F / Low 30°F');
      expect(text).toContain(WINDOW_6_10);
      expect(outlook.getOutlookLayer).toHaveBeenCalledTimes(4);
    });

    it('the MET Norway fallback', async () => {
      const outlook = fakeOutlook();
      const om = fakeOpenMeteo(() => Promise.reject(new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable')));
      const metno = { getForecast: vi.fn().mockResolvedValue(metnoAggregate()) };
      const text = await run({ ...NORTH_EDGE, days: 7 }, { outlook, om, metno });
      expect(om.getForecast).toHaveBeenCalled();
      expect(metno.getForecast).toHaveBeenCalled();
      expect(text).toContain('MET Norway');
      expect(text).toContain(WINDOW_6_10);
    });
  });

  it('sits after the SPC line and before the solar section', async () => {
    spcMock.lines = SPC_LINE;
    solarMock.text = SOLAR_TEXT;
    const text = await run(
      { ...KANSAS_CITY, source: 'openmeteo', days: 7, include_solar: true },
      { outlook: fakeOutlook(), spc: true }
    );
    const spc = text.indexOf(SPC_LINE);
    const heading = text.indexOf(CPC_OUTLOOK_HEADING);
    const solar = text.indexOf('## Solar');
    expect(spc).toBeGreaterThanOrEqual(0);
    expect(solar).toBeGreaterThan(heading);
    expect(heading).toBeGreaterThan(spc);
  });

  describe('makes no outlook call', () => {
    it.each([
      ['days: 5', { days: 5 }],
      ['granularity minutely', { granularity: 'minutely', days: 7 }],
      ['granularity seasonal', { granularity: 'seasonal' }],
      ['compare_models', { compare_models: true, days: 7 }],
      ['ensemble_spread', { ensemble_spread: true, days: 7 }],
    ])('%s', async (_label, extra) => {
      const outlook = fakeOutlook();
      const om = fakeOpenMeteo();
      om.getModelComparison.mockResolvedValue({} as never);
      await run({ ...KANSAS_CITY, source: 'openmeteo', ...extra }, { outlook, om }).catch(() => undefined);
      expect(outlook.getOutlookLayer).not.toHaveBeenCalled();
    });

    it('days: 6 is the first day that does (positive control)', async () => {
      const outlook = fakeOutlook();
      await run({ ...KANSAS_CITY, source: 'openmeteo', days: 6 }, { outlook });
      expect(outlook.getOutlookLayer).toHaveBeenCalledTimes(4);
    });
  });

  describe('the resolved country reaches the section', () => {
    const geocoderOf = (point: { latitude: number; longitude: number }, code: string) =>
      ({
        geocode: vi.fn(() => Promise.resolve([{ ...point, display_name: 'Test Place', country_code: code }])),
      }) as unknown as GeocodingService;

    const callWith = (city: string, point: { latitude: number; longitude: number }, code: string, outlook: ReturnType<typeof fakeOutlook>) =>
      handleGetForecast(
        { city_name: city, source: 'openmeteo', days: 7 },
        fakeNoaa() as unknown as NOAAService,
        fakeOpenMeteo() as unknown as OpenMeteoService,
        STORE,
        geocoderOf(point, code),
        NCEI,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        outlook as unknown as CpcOutlookService
      ).then((r) => r.content.map((c) => c.text).join('\n'));

    it('a geocoded Toronto (CA) makes no call', async () => {
      const outlook = fakeOutlook();
      const text = await callWith('Wiring Row Toronto', { latitude: 43.65, longitude: -79.38 }, 'CA', outlook);
      expect(text).toContain('High 45');
      expect(outlook.getOutlookLayer).not.toHaveBeenCalled();
      expect(text).not.toContain(CPC_OUTLOOK_HEADING);
    });

    it('a geocoded US place with empty answers reads equal chances', async () => {
      const outlook = cpcOutlookFake(() => Promise.resolve({ kind: 'empty' } as CpcOutlookLayer));
      const text = await callWith('Wiring Row Kansas City', KANSAS_CITY, 'US', outlook as never);
      expect(outlook.getOutlookLayer).toHaveBeenCalledTimes(4);
      expect(text).toContain('precipitation equal chances');
    });

    it('raw coordinates with empty answers render no section (no country, no claim)', async () => {
      const outlook = cpcOutlookFake(() => Promise.resolve({ kind: 'empty' } as CpcOutlookLayer));
      const text = await run({ ...KANSAS_CITY, source: 'openmeteo', days: 7 }, { outlook: outlook as never });
      expect(outlook.getOutlookLayer).toHaveBeenCalledTimes(4);
      expect(text).not.toContain(CPC_OUTLOOK_HEADING);
    });
  });

  it('a thrown forecast propagates and appends nothing', async () => {
    const outlook = fakeOutlook();
    const boom = new Error('boom');
    const om = fakeOpenMeteo(() => Promise.reject(boom));
    const caught = await run({ ...KANSAS_CITY, source: 'openmeteo', days: 7 }, { outlook, om }).then(
      () => undefined,
      (error: unknown) => error
    );
    // The original rejection, unchanged: no banner, no CPC text on it (codex-M4).
    expect(caught).toBe(boom);
    expect((caught as Error).message).toBe('boom');
    expect(criticalAlertBannerFromError(caught)).toBe('');
  });

  it('a thrown forecast with a banner: the original error carries the banner and no CPC text (codex-M4)', async () => {
    const outlook = fakeOutlook();
    const boom = new Error('boom');
    const om = fakeOpenMeteo(() => Promise.reject(boom));
    const noaa = fakeNoaa();
    noaa.getAlerts.mockResolvedValue({
      type: 'FeatureCollection',
      features: [
        {
          properties: {
            event: 'Tornado Warning',
            severity: 'Extreme',
            urgency: 'Immediate',
            certainty: 'Observed',
            response: 'Shelter',
            senderName: 'NWS Kansas City/Pleasant Hill MO',
            expires: '2026-12-04T16:15:00-06:00',
          },
        },
      ],
    });
    const caught = await handleGetForecast(
      { ...KANSAS_CITY, source: 'openmeteo', days: 7 },
      noaa as unknown as NOAAService,
      om as unknown as OpenMeteoService,
      STORE,
      {} as GeocodingService,
      NCEI,
      undefined,
      true,
      undefined, undefined, undefined, undefined, undefined,
      outlook as unknown as CpcOutlookService
    ).then(
      () => undefined,
      (error: unknown) => error
    );
    expect(noaa.getAlerts).toHaveBeenCalledTimes(1);
    expect(caught).toBe(boom);
    expect((caught as Error).message).toBe('boom');
    const banner = criticalAlertBannerFromError(caught);
    expect(banner).toContain('🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**');
    expect(banner).not.toContain(CPC_OUTLOOK_HEADING);
    expect(banner).not.toContain('(6-10 day)');
  });

  it('with no outlook service the text equals a call made without the argument', async () => {
    const args = { ...KANSAS_CITY, source: 'openmeteo', days: 7 };
    spcMock.lines = SPC_LINE;
    const withUndefined = await run(args, { outlook: undefined, spc: true });
    const noneAtAll = await handleGetForecast(
      args,
      fakeNoaa() as unknown as NOAAService,
      fakeOpenMeteo() as unknown as OpenMeteoService,
      STORE,
      {} as GeocodingService,
      NCEI,
      undefined,
      undefined,
      undefined,
      {} as SpcService
    );
    const bare = noneAtAll.content.map((c) => c.text).join('\n');
    expect(withUndefined).toContain(SPC_LINE);
    expect(bare).toContain(SPC_LINE);
    expect(withUndefined).toBe(bare);
    expect(withUndefined).not.toContain(CPC_OUTLOOK_HEADING);
  });

  it('the weather summary never reaches the outlook (G19, G126)', async () => {
    const outlook = fakeOutlook();
    // The summary passes nine positionals; a 14th argument is absent by construction.
    const source = (await import('node:fs')).readFileSync(
      new URL('../../src/handlers/weatherSummaryHandler.ts', import.meta.url),
      'utf8'
    );
    expect(source).not.toMatch(/cpcOutlook/i);
    expect(typeof handleGetWeatherSummary).toBe('function');
    expect(outlook.getOutlookLayer).not.toHaveBeenCalled();
  });
});
