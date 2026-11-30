/**
 * `get_forecast`'s `include_discussion` flag: the local NWS office's latest Area
 * Forecast Discussion and Hazardous Weather Outlook, verbatim (T5 of
 * .devdocs/plan-nws-discussion-spc-outlook-impl.md; GD1, GD2, GD7).
 *
 * Drives the real `handleGetForecast` with plain fake services (the idiom of
 * tests/unit/critical-alert-forecast.test.ts and forecast-metno-fallback.test.ts):
 * no HTTP, no mocked axios. The seams are `noaaService.getPointData` (the office)
 * and `noaaService.getLatestTextProduct` (the products). The AFD body is the
 * committed live capture `tests/fixtures/nws-product-AFD-BOU.json`.
 *
 * Pins:
 *   - The section renders on every forecast path for a US point (NOAA, forced
 *     Open-Meteo, the met.no fallback, compare_models, ensemble_spread, minutely):
 *     the flag is decided by place, not source.
 *   - The AFD is byte for byte inside its own fence, parsed out first (G96), and a
 *     text holding a backtick run gets a longer fence (G116).
 *   - Absence lines: not-published is said as that and never as "no hazards"; a
 *     failed product, an unreadable office, and a point outside every NWS office.
 *   - Pagan attempts the office lookup with and without `MP` (codex-R1).
 *   - One `/points` request per cold call, with the primary's retry contract on the
 *     NOAA path and `0` elsewhere (codex-R2, G132).
 *   - The 32 KB cut, its note and its one `securityEvent` warn.
 *   - Flag absent: no product request and byte-identical output to `false`.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import {
  boundDiscussionText,
  DISCUSSION_TEXT_MAX_BYTES,
  DISCUSSION_OUTSIDE_LINE,
  DISCUSSION_OFFICE_UNAVAILABLE_LINE,
} from '../../src/handlers/forecastDiscussion.js';
import { NWS_PRODUCT_NOT_PUBLISHED } from '../../src/services/noaa.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService, NowcastResult } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type {
  OpenMeteoForecastResponse,
  OpenMeteoModelComparisonResponse,
  OpenMeteoEnsembleResponse,
  OpenMeteoNowcastResponse,
} from '../../src/types/openmeteo.js';
import type { ForecastPeriod, NwsTextProduct } from '../../src/types/noaa.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const AFD_FIXTURE = JSON.parse(
  readFileSync(fileURLToPath(new URL('../fixtures/nws-product-AFD-BOU.json', import.meta.url)), 'utf8')
) as { id: string; issuanceTime: string; productText: string };

const AFD: NwsTextProduct = {
  id: AFD_FIXTURE.id,
  issuanceTime: AFD_FIXTURE.issuanceTime,
  productText: AFD_FIXTURE.productText,
};

/** Synthetic HWO text (BOU publishes none; the shape follows a live LWX product). */
const HWO: NwsTextProduct = {
  id: '0f9a1c2e-3b4d-4e5f-8a6b-7c8d9e0f1a2b',
  issuanceTime: '2026-11-28T21:30:00+00:00',
  productText:
    '\n000\nFLUS45 KBOU 282130\nHWOBOU\n\nHazardous Weather Outlook\nNational Weather Service Denver/Boulder CO\n230 PM MST Sat Nov 28 2026\n\n.DAY ONE...Tonight.\n\nGusty winds near the foothills.\n\n$$\n',
};

/** Denver, CO — inside the CONUS routing box, so `auto` routes to NOAA. Office BOU. */
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
/** Guam — outside `isInUS`, inside the office-candidate Marianas box; `auto` routes to Open-Meteo. */
const GUAM = { latitude: 13.4443, longitude: 144.7937 };
/** Pagan, Northern Marianas — NWS answers here, north of the banner's southern-arc box. */
const PAGAN = { latitude: 18.12, longitude: 145.76 };
/** London — no NWS office anywhere near. */
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
/** Toronto — inside the CONUS routing box (so `auto` routes to NOAA), but Canadian. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };

const SECTION_HEADING_BOU = '## Forecast discussion (NWS BOU)';
const WARN_LOOKUP = 'Forecast discussion lookup failed; rendering a note';
const WARN_TRUNCATED = 'Forecast discussion product exceeds the text bound; truncated';

function buildPoints(overrides: Record<string, unknown> = {}) {
  return {
    properties: {
      gridId: 'BOU',
      gridX: 63,
      gridY: 62,
      cwa: 'BOU',
      timeZone: 'America/Denver',
      ...overrides,
    },
  };
}

function buildForecastPeriod(): ForecastPeriod {
  return {
    number: 1,
    name: 'Today',
    startTime: '2026-11-28T06:00:00-07:00',
    endTime: '2026-11-28T18:00:00-07:00',
    isDaytime: true,
    temperature: 45,
    temperatureUnit: 'F',
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
    windSpeed: '5 mph',
    windDirection: 'N',
    icon: '',
    shortForecast: 'Sunny',
    detailedForecast: 'Sunny throughout.',
  } as ForecastPeriod;
}

function buildNoaaForecastResponse() {
  return {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2026-11-28T00:00:00-07:00',
      updateTime: '2026-11-28T00:00:00-07:00',
      validTimes: '2026-11-28T00:00:00-07:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 1600 },
      periods: [buildForecastPeriod()],
    },
  };
}

type ProductAnswer = NwsTextProduct | typeof NWS_PRODUCT_NOT_PUBLISHED;

function buildNoaaFake(products: { AFD?: ProductAnswer | Error; HWO?: ProductAnswer | Error } = {}) {
  const answers = { AFD: AFD as ProductAnswer | Error, HWO: HWO as ProductAnswer | Error, ...products };
  return {
    getPointData: vi.fn().mockResolvedValue(buildPoints()),
    getForecast: vi.fn().mockResolvedValue(buildNoaaForecastResponse()),
    getHourlyForecast: vi.fn().mockResolvedValue(buildNoaaForecastResponse()),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
    getAlerts: vi.fn().mockRejectedValue(new Error('not exercised')),
    getLatestTextProduct: vi.fn((type: 'AFD' | 'HWO') => {
      const answer = answers[type];
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    }),
  };
}

function buildOpenMeteoForecastResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 39.74,
    longitude: -104.99,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone: 'America/Denver',
    timezone_abbreviation: 'MST',
    elevation: 1600,
    daily: {
      time: ['2026-11-28', '2026-11-29'],
      temperature_2m_max: [45, 47],
      temperature_2m_min: [25, 27],
    },
  };
}

/** Five comparison models agreeing tightly across three days, plus best_match. */
function buildComparisonResponse(): OpenMeteoModelComparisonResponse {
  const daily: Record<string, unknown> = { time: ['2026-11-28', '2026-11-29', '2026-11-30'] };
  const highs: Record<string, number[]> = {
    gfs_seamless: [44, 45, 43],
    ecmwf_ifs025: [42, 44, 42],
    icon_seamless: [46, 46, 44],
    gem_seamless: [43, 45, 43],
    ukmo_seamless: [45, 45, 44],
    best_match: [44, 45, 43],
  };
  for (const [model, series] of Object.entries(highs)) {
    daily[`temperature_2m_max_${model}`] = series;
    daily[`temperature_2m_min_${model}`] = series.map(h => h - 20);
    daily[`precipitation_sum_${model}`] = series.map(() => 0);
    daily[`precipitation_probability_max_${model}`] = series.map(() => 5);
    daily[`wind_speed_10m_max_${model}`] = series.map(() => 10);
    daily[`weather_code_${model}`] = series.map(() => 2);
  }
  return {
    latitude: 39.75,
    longitude: -104.99,
    elevation: 1600,
    timezone: 'America/Denver',
    timezone_abbreviation: 'MST',
    utc_offset_seconds: -25200,
    daily: daily as OpenMeteoModelComparisonResponse['daily'],
  };
}

/** A control run plus 50 members spread evenly around each day's high. */
function buildEnsembleResponse(): OpenMeteoEnsembleResponse {
  const dates = ['2026-11-28', '2026-11-29', '2026-11-30'];
  const highs = [44, 45, 43];
  const daily: Record<string, unknown> = {
    time: dates,
    temperature_2m_max: highs,
    temperature_2m_min: highs.map(h => h - 22),
    weather_code: highs.map(() => 2),
  };
  const members = 50;
  for (let m = 0; m < members; m++) {
    const s = String(m + 1).padStart(2, '0');
    const offset = -1.5 + (3 * m) / (members - 1);
    daily[`temperature_2m_max_member${s}`] = highs.map(h => h + offset);
    daily[`temperature_2m_min_member${s}`] = highs.map(h => h - 22 + offset);
    daily[`precipitation_sum_member${s}`] = highs.map(() => 0);
    daily[`wind_speed_10m_max_member${s}`] = highs.map(() => 12 + offset);
    daily[`weather_code_member${s}`] = highs.map(() => 2);
  }
  return {
    latitude: 39.75,
    longitude: -104.99,
    elevation: 1600,
    timezone: 'America/Denver',
    timezone_abbreviation: 'MST',
    utc_offset_seconds: -25200,
    daily: daily as OpenMeteoEnsembleResponse['daily'],
  };
}

/** 2026-11-28T23:35:00Z = 16:35 MST, inside the 16:30 local quarter. */
const NOW = Date.UTC(2026, 10, 28, 23, 35);

function buildNowcast(): NowcastResult {
  const times = [
    '2026-11-28T16:30', '2026-11-28T16:45', '2026-11-28T17:00', '2026-11-28T17:15',
    '2026-11-28T17:30', '2026-11-28T17:45', '2026-11-28T18:00', '2026-11-28T18:15',
  ];
  const response: OpenMeteoNowcastResponse = {
    latitude: 39.74,
    longitude: -104.99,
    utc_offset_seconds: -25200,
    timezone: 'America/Denver',
    timezone_abbreviation: 'GMT-7',
    minutely_15: {
      time: times,
      precipitation: [0.1, 0.4, 0.4, 0.5, 0.8, 0.6, 0.3, 0.2],
      precipitation_probability: [60, 60, 59, 56, 52, 48, 46, 46],
    },
  };
  return { status: 'covered', model: 'gfs_hrrr', response };
}

function buildOpenMeteoFake() {
  return {
    getForecast: vi.fn().mockResolvedValue(buildOpenMeteoForecastResponse()),
    getModelComparison: vi.fn().mockResolvedValue(buildComparisonResponse()),
    getEnsembleSpread: vi.fn().mockResolvedValue(buildEnsembleResponse()),
    getNowcast: vi.fn().mockResolvedValue(buildNowcast()),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
}

function buildMetnoDay(dayOffset: number): MetnoDailyForecast {
  const date = `2026-11-${String(28 + dayOffset).padStart(2, '0')}`;
  return {
    date,
    startsAt: `${date}T00:00:00.000+10:00`,
    hoursCovered: 24,
    complete: true,
    temperatureMaxC: 30,
    temperatureMinC: 25,
    temperatureBasis: 'window',
    precipitationMm: 0,
    precipitationProbabilityMaxPct: 10,
    windSpeedMaxMps: 4,
    windFromDirectionDeg: 90,
    symbolCode: 'partlycloudy_day',
  };
}

function buildMetnoAggregate(): MetnoDailyAggregate {
  const days = [0, 1, 2].map(buildMetnoDay);
  return {
    timezone: 'Pacific/Guam',
    elevationM: 20,
    days,
    completeDayCount: days.length,
    entriesSeen: days.length * 4,
    entriesAggregated: days.length * 4,
    entriesTrimmed: false,
  };
}

function makeSaved(name: string, coords: { latitude: number; longitude: number }, country_code?: string): SavedLocation {
  return {
    name,
    latitude: coords.latitude,
    longitude: coords.longitude,
    ...(country_code !== undefined ? { country_code } : {}),
    saved_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  } as SavedLocation;
}

function makeLocationStore(locations: Record<string, SavedLocation> = {}): LocationStore {
  return {
    get: (alias: string) => locations[alias.toLowerCase().trim()],
    getAll: () => locations,
  } as unknown as LocationStore;
}

interface Fakes {
  noaa: ReturnType<typeof buildNoaaFake>;
  openMeteo: ReturnType<typeof buildOpenMeteoFake>;
  metno: { getForecast: ReturnType<typeof vi.fn> };
  locationStore: LocationStore;
}

function buildFakes(overrides: Partial<Fakes> = {}): Fakes {
  return {
    noaa: buildNoaaFake(),
    openMeteo: buildOpenMeteoFake(),
    metno: { getForecast: vi.fn().mockResolvedValue(buildMetnoAggregate()) },
    locationStore: makeLocationStore(),
    ...overrides,
  };
}

function callForecast(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetForecast(
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.locationStore,
    {} as unknown as GeocodingService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    undefined, // acisService
    undefined, // criticalAlertBanner
    fakes.metno as unknown as MetnoService
  );
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

/**
 * The raw text inside the fence under the `### <name>` heading, parsed out of the
 * whole report (G96: the assertion must reach this block, not any fence). Throws
 * when the block is not there in the GD2 shape.
 */
function fencedBlock(output: string, name: string): { fence: string; body: string; after: string } {
  const heading = `### ${name} — issued `;
  const start = output.indexOf(heading);
  if (start < 0) throw new Error(`no "${heading}" heading`);
  const headingEnd = output.indexOf('\n\n', start);
  const open = /^(`{3,})\n/.exec(output.slice(headingEnd + 2));
  if (!open) throw new Error(`no opening fence under "${heading}"`);
  const fence = open[1];
  const bodyStart = headingEnd + 2 + open[0].length;
  const close = output.indexOf(`\n${fence}\n`, bodyStart - 1);
  if (close < 0) throw new Error(`no closing fence under "${heading}"`);
  return {
    fence,
    body: output.slice(bodyStart, close + 1),
    after: output.slice(close + 1 + fence.length + 1),
  };
}

/** What the fence holds for a text: the text, and a closing-line newline when it has none. */
function asFenced(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

function warnsWith(spy: MockInstance<typeof logger.warn>, message: string): unknown[][] {
  return spy.mock.calls.filter(call => call[0] === message);
}

// ---------------------------------------------------------------------------

describe('handleGetForecast — include_discussion (T5)', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('renders on every forecast path for a US point (decided by place, not source)', () => {
    const paths: Array<[string, Record<string, unknown>, () => Fakes]> = [
      ['NOAA (auto)', { ...DENVER }, () => buildFakes()],
      ["forced source: 'openmeteo'", { ...DENVER, source: 'openmeteo' }, () => buildFakes()],
      [
        'the met.no fallback (Guam, auto)',
        { ...GUAM },
        () => {
          const fakes = buildFakes();
          fakes.openMeteo.getForecast.mockRejectedValue(
            new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable')
          );
          return fakes;
        },
      ],
      ['compare_models', { ...DENVER, compare_models: true }, () => buildFakes()],
      ['ensemble_spread', { ...DENVER, ensemble_spread: true }, () => buildFakes()],
      ["granularity: 'minutely'", { ...DENVER, granularity: 'minutely' }, () => buildFakes()],
    ];

    it.each(paths)('%s', async (label, args, makeFakes) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(NOW);
      const fakes = makeFakes();

      const text = textOf(await callForecast({ ...args, include_discussion: true }, fakes));

      // The path really ran: each has its own body marker.
      const markers: Record<string, string> = {
        'NOAA (auto)': 'Sunny throughout.',
        "forced source: 'openmeteo'": 'Open-Meteo',
        'the met.no fallback (Guam, auto)': '*Forecast data by MET Norway (CC BY 4.0)*',
        compare_models: 'gfs',
        ensemble_spread: 'ensemble',
        "granularity: 'minutely'": '# 15-Minute Precipitation Nowcast',
      };
      expect(text.toLowerCase()).toContain(markers[label].toLowerCase());

      expect(text).toContain(`\n${SECTION_HEADING_BOU}\n`);
      expect(fencedBlock(text, 'Area Forecast Discussion').body).toBe(asFenced(AFD.productText));
      expect(fencedBlock(text, 'Hazardous Weather Outlook').body).toBe(asFenced(HWO.productText));
      expect(fakes.noaa.getLatestTextProduct).toHaveBeenCalledWith('AFD', 'BOU');
      expect(fakes.noaa.getLatestTextProduct).toHaveBeenCalledWith('HWO', 'BOU');
      expect(fakes.noaa.getLatestTextProduct).toHaveBeenCalledTimes(2);
    });
  });

  it('puts the AFD byte for byte inside its own fence (parsed out first, G96)', async () => {
    const fakes = buildFakes();
    const text = textOf(await callForecast({ ...DENVER, include_discussion: true }, fakes));

    const afd = fencedBlock(text, 'Area Forecast Discussion');
    expect(afd.fence).toBe('```');
    expect(afd.body).toBe(asFenced(AFD_FIXTURE.productText));
    // The section is last, and the AFD comes before the HWO.
    expect(text.indexOf('### Area Forecast Discussion')).toBeLessThan(text.indexOf('### Hazardous Weather Outlook'));
    expect(text.indexOf(SECTION_HEADING_BOU)).toBeGreaterThan(text.indexOf('Sunny throughout.'));
  });

  it('gives a product holding a ``` run a longer fence, with nothing escaped inside', async () => {
    const tricky = '\nAFDBOU\n\nModel output:\n```\nsnow_total_in = 4\n```\nlake_effect *not* expected\n';
    const fakes = buildFakes({ noaa: buildNoaaFake({ AFD: { ...AFD, productText: tricky } }) });
    const text = textOf(await callForecast({ ...DENVER, include_discussion: true }, fakes));

    const afd = fencedBlock(text, 'Area Forecast Discussion');
    expect(afd.fence).toBe('````');
    expect(afd.body).toBe(tricky);
    expect(afd.body).not.toContain('\\_');
  });

  it('renders the HWO not-published sentinel as "does not publish", never as "no hazards"', async () => {
    const fakes = buildFakes({ noaa: buildNoaaFake({ HWO: NWS_PRODUCT_NOT_PUBLISHED }) });
    const text = textOf(await callForecast({ ...DENVER, include_discussion: true }, fakes));

    expect(text).toContain(
      '### Hazardous Weather Outlook\n\nBOU does not publish a Hazardous Weather Outlook through the NWS API.\n'
    );
    expect(text.toLowerCase()).not.toContain('no hazards');
    // The AFD still renders.
    expect(fencedBlock(text, 'Area Forecast Discussion').body).toBe(asFenced(AFD.productText));
    expect(warnsWith(warnSpy, WARN_LOOKUP)).toHaveLength(0);
  });

  it('renders an AFD not-published sentinel with its own article', async () => {
    const fakes = buildFakes({ noaa: buildNoaaFake({ AFD: NWS_PRODUCT_NOT_PUBLISHED }) });
    const text = textOf(await callForecast({ ...DENVER, include_discussion: true }, fakes));

    expect(text).toContain('BOU does not publish an Area Forecast Discussion through the NWS API.');
    expect(fencedBlock(text, 'Hazardous Weather Outlook').body).toBe(asFenced(HWO.productText));
  });

  it('renders "could not be retrieved" for the one product that failed, the other in full, and warns once', async () => {
    const fakes = buildFakes({ noaa: buildNoaaFake({ HWO: new ServiceUnavailableError('NOAA', 'NOAA down') }) });
    const text = textOf(await callForecast({ ...DENVER, include_discussion: true }, fakes));

    expect(text).toContain('### Hazardous Weather Outlook\n\nThe latest Hazardous Weather Outlook could not be retrieved.\n');
    expect(text).not.toContain('The latest Area Forecast Discussion could not be retrieved.');
    expect(fencedBlock(text, 'Area Forecast Discussion').body).toBe(asFenced(AFD.productText));

    const warns = warnsWith(warnSpy, WARN_LOOKUP);
    expect(warns).toHaveLength(1);
    expect(warns[0][1]).toEqual({
      service: 'NOAA',
      product: 'HWO',
      errorType: 'ServiceUnavailableError',
      securityEvent: false,
    });
    // Class only: no office, no coordinate, never the Error object.
    const meta = JSON.stringify(warns[0][1]);
    expect(meta).not.toContain('BOU');
    expect(meta).not.toContain('39.7');
    expect(meta).not.toContain('104.9');
    expect(meta).not.toContain('NOAA down');
  });

  describe('the office cannot be read', () => {
    it('getPointData rejecting (forced openmeteo) renders the office line and the forecast still succeeds', async () => {
      const fakes = buildFakes();
      fakes.noaa.getPointData.mockRejectedValue(new ServiceUnavailableError('NOAA', 'NOAA down'));
      const text = textOf(await callForecast({ ...DENVER, source: 'openmeteo', include_discussion: true }, fakes));

      expect(text).toContain('# Weather Forecast');
      expect(text).toContain(`\n## Forecast discussion (NWS)\n\n${DISCUSSION_OFFICE_UNAVAILABLE_LINE}\n`);
      expect(text).not.toContain(DISCUSSION_OUTSIDE_LINE);
      expect(fakes.noaa.getLatestTextProduct).not.toHaveBeenCalled();
      const warns = warnsWith(warnSpy, WARN_LOOKUP);
      expect(warns).toHaveLength(1);
      expect(warns[0][1]).toEqual({
        service: 'NOAA',
        product: 'office',
        errorType: 'ServiceUnavailableError',
        securityEvent: false,
      });
    });

    it.each([
      ["a lower-case cwa ('bou')", { cwa: 'bou' }],
      ['a missing cwa', { cwa: undefined }],
    ])('%s renders the office line', async (_label, overrides) => {
      const fakes = buildFakes();
      fakes.noaa.getPointData.mockResolvedValue(buildPoints(overrides));
      const text = textOf(await callForecast({ ...DENVER, source: 'openmeteo', include_discussion: true }, fakes));

      expect(text).toContain(`\n## Forecast discussion (NWS)\n\n${DISCUSSION_OFFICE_UNAVAILABLE_LINE}\n`);
      expect(text).not.toContain(DISCUSSION_OUTSIDE_LINE);
      expect(fakes.noaa.getLatestTextProduct).not.toHaveBeenCalled();
    });
  });

  describe('outside every NWS office: one line, no request', () => {
    it('London renders the outside line and never calls getPointData or getLatestTextProduct', async () => {
      const fakes = buildFakes();
      const text = textOf(await callForecast({ ...LONDON, include_discussion: true }, fakes));

      expect(text).toContain(`\n## Forecast discussion\n\n${DISCUSSION_OUTSIDE_LINE}\n`);
      expect(text).not.toContain('## Forecast discussion (NWS');
      expect(fakes.noaa.getPointData).not.toHaveBeenCalled();
      expect(fakes.noaa.getLatestTextProduct).not.toHaveBeenCalled();
    });

    it('Toronto saved as CA (forced openmeteo) renders the outside line with no NOAA request', async () => {
      const fakes = buildFakes({
        locationStore: makeLocationStore({ toronto: makeSaved('Toronto, ON', TORONTO, 'CA') }),
      });
      const text = textOf(
        await callForecast({ location_name: 'toronto', source: 'openmeteo', include_discussion: true }, fakes)
      );

      expect(text).toContain(DISCUSSION_OUTSIDE_LINE);
      expect(fakes.noaa.getPointData).not.toHaveBeenCalled();
      expect(fakes.noaa.getLatestTextProduct).not.toHaveBeenCalled();
    });

    it('Toronto saved as CA on auto (routed to NOAA) adds no /points request of its own', async () => {
      const withFlag = buildFakes({
        locationStore: makeLocationStore({ toronto: makeSaved('Toronto, ON', TORONTO, 'CA') }),
      });
      const without = buildFakes({
        locationStore: makeLocationStore({ toronto: makeSaved('Toronto, ON', TORONTO, 'CA') }),
      });
      const text = textOf(await callForecast({ location_name: 'toronto', include_discussion: true }, withFlag));
      await callForecast({ location_name: 'toronto' }, without);

      expect(text).toContain('Sunny throughout.');
      expect(text).toContain(DISCUSSION_OUTSIDE_LINE);
      // The forecast's own /points request only, exactly as without the flag.
      expect(withFlag.noaa.getPointData).toHaveBeenCalledTimes(without.noaa.getPointData.mock.calls.length);
      expect(withFlag.noaa.getLatestTextProduct).not.toHaveBeenCalled();
    });
  });

  describe('Pagan attempts the office lookup (codex-R1)', () => {
    it.each([
      ['country code MP (saved)', { location_name: 'pagan' }],
      ['no country code (bare coordinates)', { ...PAGAN }],
    ])('%s: getPointData is called and the outside line never renders', async (_label, args) => {
      const fakes = buildFakes({
        locationStore: makeLocationStore({ pagan: makeSaved('Pagan, MP', PAGAN, 'MP') }),
      });
      fakes.noaa.getPointData.mockResolvedValue(buildPoints({ cwa: 'GUM', timeZone: 'Pacific/Saipan' }));
      const text = textOf(await callForecast({ ...args, include_discussion: true }, fakes));

      expect(fakes.noaa.getPointData).toHaveBeenCalledTimes(1);
      expect(text).not.toContain(DISCUSSION_OUTSIDE_LINE);
      expect(text).toContain('## Forecast discussion (NWS GUM)');
      expect(fakes.noaa.getLatestTextProduct).toHaveBeenCalledWith('AFD', 'GUM');
    });
  });

  describe('one /points request per cold call (codex-R2, G132)', () => {
    it('NOAA auto: getPointData exactly once, with no retry override (the primary contract)', async () => {
      const fakes = buildFakes();
      const text = textOf(await callForecast({ ...DENVER, include_discussion: true }, fakes));

      expect(text).toContain('Sunny throughout.');
      expect(text).toContain(SECTION_HEADING_BOU);
      expect(fakes.noaa.getPointData).toHaveBeenCalledTimes(1);
      const [lat, lon, maxRetries] = fakes.noaa.getPointData.mock.calls[0];
      expect([lat, lon]).toEqual([DENVER.latitude, DENVER.longitude]);
      expect(maxRetries).toBeUndefined();
    });

    it("forced Open-Meteo: getPointData exactly once, with maxRetries 0 (garnish)", async () => {
      const fakes = buildFakes();
      await callForecast({ ...DENVER, source: 'openmeteo', include_discussion: true }, fakes);

      expect(fakes.noaa.getPointData).toHaveBeenCalledTimes(1);
      const [lat, lon, maxRetries] = fakes.noaa.getPointData.mock.calls[0];
      expect([lat, lon]).toEqual([DENVER.latitude, DENVER.longitude]);
      expect(maxRetries).toBe(0);
    });
  });

  describe('the 32 KB text bound (GD2)', () => {
    it('cuts an oversize product at the last newline before the bound, notes it, and warns once', async () => {
      const line = 'SNOW ACCUMULATIONS OF 4 TO 8 INCHES ARE EXPECTED ABOVE 9000 FEET.\n'; // 66 bytes
      const big = line.repeat(600); // 39,600 bytes
      expect(Buffer.byteLength(big)).toBeGreaterThan(DISCUSSION_TEXT_MAX_BYTES);
      const fakes = buildFakes({ noaa: buildNoaaFake({ AFD: { ...AFD, productText: big } }) });
      const text = textOf(await callForecast({ ...DENVER, include_discussion: true }, fakes));

      const afd = fencedBlock(text, 'Area Forecast Discussion');
      const head = Buffer.from(big).subarray(0, DISCUSSION_TEXT_MAX_BYTES).toString('utf8');
      const expectedCut = head.slice(0, head.lastIndexOf('\n') + 1);
      expect(afd.body).toBe(expectedCut);
      expect(Buffer.byteLength(afd.body)).toBeLessThanOrEqual(DISCUSSION_TEXT_MAX_BYTES);
      expect(big.startsWith(afd.body)).toBe(true);
      expect(afd.after.startsWith(
        `\n*(Truncated at 32 KB; the full product is at https://api.weather.gov/products/${AFD.id}.)*\n`
      )).toBe(true);

      const warns = warnsWith(warnSpy, WARN_TRUNCATED);
      expect(warns).toHaveLength(1);
      expect(warns[0][1]).toMatchObject({ securityEvent: true, product: 'AFD' });
      // Only the oversize product carries the note.
      expect(text.match(/Truncated at 32 KB/g)).toHaveLength(1);
    });

    it('a product at the bound renders whole, with no note and no warn', async () => {
      const exact = `${'x'.repeat(DISCUSSION_TEXT_MAX_BYTES - 1)}\n`;
      const fakes = buildFakes({ noaa: buildNoaaFake({ AFD: { ...AFD, productText: exact } }) });
      const text = textOf(await callForecast({ ...DENVER, include_discussion: true }, fakes));

      expect(fencedBlock(text, 'Area Forecast Discussion').body).toBe(exact);
      expect(text).not.toContain('Truncated at 32 KB');
      expect(warnsWith(warnSpy, WARN_TRUNCATED)).toHaveLength(0);
    });
  });

  it("include_discussion: 'yes' is a validation error thrown before any service call", async () => {
    const fakes = buildFakes();
    await expect(callForecast({ ...DENVER, include_discussion: 'yes' }, fakes)).rejects.toThrow(/include_discussion/);

    expect(fakes.noaa.getPointData).not.toHaveBeenCalled();
    expect(fakes.noaa.getForecast).not.toHaveBeenCalled();
    expect(fakes.noaa.getLatestTextProduct).not.toHaveBeenCalled();
    expect(fakes.openMeteo.getForecast).not.toHaveBeenCalled();
  });

  it('flag absent: no product request, and output identical to include_discussion: false (NOAA path)', async () => {
    const absent = buildFakes();
    const off = buildFakes();
    const textAbsent = textOf(await callForecast({ ...DENVER }, absent));
    const textOff = textOf(await callForecast({ ...DENVER, include_discussion: false }, off));

    expect(textAbsent).toContain('Sunny throughout.');
    expect(textAbsent).toBe(textOff);
    expect(textAbsent).not.toContain('## Forecast discussion');
    expect(absent.noaa.getLatestTextProduct).not.toHaveBeenCalled();
    expect(off.noaa.getLatestTextProduct).not.toHaveBeenCalled();
    // The NOAA primary keeps its single /points request.
    expect(absent.noaa.getPointData).toHaveBeenCalledTimes(1);
  });

  describe('issued time (G75)', () => {
    it("renders in the points timeZone, not the coordinate's guess", async () => {
      const fakes = buildFakes();
      // Denver coordinates, a points answer naming New York: the points zone wins.
      fakes.noaa.getPointData.mockResolvedValue(buildPoints({ timeZone: 'America/New_York' }));
      const text = textOf(await callForecast({ ...DENVER, source: 'openmeteo', include_discussion: true }, fakes));

      // 2026-11-29T00:10Z = 7:10 PM EST on Nov 28.
      expect(text).toContain('### Area Forecast Discussion — issued Nov 28, 2026, 7:10 PM EST\n');
    });

    it('carries no U+202F or U+00A0, in a zone where ICU emits them', async () => {
      const fakes = buildFakes();
      fakes.noaa.getPointData.mockResolvedValue(buildPoints({ timeZone: 'UTC' }));
      const text = textOf(await callForecast({ ...DENVER, source: 'openmeteo', include_discussion: true }, fakes));

      const headingLine = text.split('\n').find(l => l.startsWith('### Area Forecast Discussion — issued '));
      expect(headingLine).toBeDefined();
      expect(headingLine).toMatch(/^### Area Forecast Discussion — issued Nov 29, 2026, 12:10 AM UTC$/);
      const hwoLine = text.split('\n').find(l => l.startsWith('### Hazardous Weather Outlook — issued '));
      for (const l of [headingLine, hwoLine]) {
        expect(l).not.toMatch(/[  ]/);
      }
    });

    it('honours a 24-hour time format', async () => {
      const fakes = buildFakes();
      const text = textOf(
        await callForecast({ ...DENVER, source: 'openmeteo', include_discussion: true, time_format: '24h' }, fakes)
      );
      expect(text).toMatch(/### Area Forecast Discussion — issued Nov 28, 2026, 17:10 MST\n/);
    });
  });
});

describe('boundDiscussionText — the byte boundary', () => {
  it('leaves a text of exactly 32,768 bytes untouched', () => {
    const text = 'a'.repeat(DISCUSSION_TEXT_MAX_BYTES);
    expect(boundDiscussionText(text)).toEqual({ text, truncated: false });
  });

  it('truncates a text of 32,769 bytes', () => {
    const text = 'a'.repeat(DISCUSSION_TEXT_MAX_BYTES + 1);
    const out = boundDiscussionText(text);
    expect(out.truncated).toBe(true);
    expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(DISCUSSION_TEXT_MAX_BYTES);
  });

  it('cuts at the last newline before the bound', () => {
    const text = `${'a'.repeat(100)}\n${'b'.repeat(DISCUSSION_TEXT_MAX_BYTES)}`;
    expect(boundDiscussionText(text)).toEqual({ text: `${'a'.repeat(100)}\n`, truncated: true });
  });

  it.each([
    ['a 2-byte character', 'é'],
    ['a 3-byte character', '€'],
    ['a 4-byte character', '\u{1F300}'],
  ])('%s straddling the bound with no newline leaves no U+FFFD', (_label, ch) => {
    const text = 'a'.repeat(DISCUSSION_TEXT_MAX_BYTES - 1) + ch;
    const out = boundDiscussionText(text);
    expect(out.truncated).toBe(true);
    expect(out.text).not.toContain('�');
    expect(out.text).toBe('a'.repeat(DISCUSSION_TEXT_MAX_BYTES - 1));
  });
});
