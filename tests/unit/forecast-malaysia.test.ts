/**
 * The MET Malaysia district forecast in `get_forecast` (T5 of
 * .devdocs/plan-malaysia-district-forecast-impl.md).
 *
 * Most rows drive `handleGetForecast` with plain fakes and the real section, parser and district
 * geometry, once without the fifteenth argument and once with it. The shorter call is the text of
 * today, so each row compares the whole difference and not a phrase in the report (G96). The last
 * block goes through the real dispatch, because only its `get_forecast` arm passes the argument.
 *
 * The section's start is asynchronous (it loads the geometry first), so a "no request" assertion
 * made as soon as the handler answers could miss a late one. `settle()` lets such work run first,
 * and `beforeAll` loads the geometry so that a few event-loop turns are enough.
 *
 * Clock (G67): `Date` only is faked, at 2026-12-14T02:00:00Z. That is 10:00 on Dec 14 in Malaysia,
 * the first of the fixture's seven dates (Dec 14-20).
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as hop } from 'node:timers/promises';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

// Pinned before the static imports below evaluate (G61, G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'forecast-malaysia-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import {
  buildMalaysiaForecastSection,
  type MalaysiaForecastDeps
} from '../../src/handlers/malaysiaForecastSection.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { MetMalaysiaService } from '../../src/services/metMalaysia.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { MetnoDailyAggregate } from '../../src/utils/metnoParse.js';
import { parseMalaysiaForecast, type MalaysiaForecastRow } from '../../src/utils/malaysiaForecast.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-14T02:00:00.000Z');

const ROWS: MalaysiaForecastRow[] = parseMalaysiaForecast(
  JSON.parse(readFileSync(new URL('../fixtures/met-malaysia/forecast.json', import.meta.url), 'utf8')) as unknown
);

const KUALA_LUMPUR = { latitude: 3.139, longitude: 101.6869 };
const KUCHING = { latitude: 1.553, longitude: 110.359 };
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const SINGAPORE = { latitude: 1.3521, longitude: 103.8198 };
const HAT_YAI = { latitude: 7.0086, longitude: 100.4747 };
const BRUNEI = { latitude: 4.9, longitude: 114.94 };

const HEADING = '## MET Malaysia district forecast';
const FORECAST_HEADING = '# Weather Forecast (Daily)';
const METNO_NOTE = '*Open-Meteo is not responding; showing MET Norway model data instead.*';

const TABLE_HEAD = '| Date | Morning | Afternoon | Night | Low / High |\n|---|---|---|---|---|\n';
const FOOTER =
  '*Official forecast for the whole district, separate from the model forecast above; the two can differ. ' +
  'The source gives no issue time. Translated from Malay by this server; wording it does not know is shown in Malay. ' +
  'It is not a warning service.*\n\n' +
  '*Source: MET Malaysia via data.gov.my (CC BY 4.0). District boundaries: Department of Statistics Malaysia (DOSM), ' +
  'simplified; approximate near a district line.*';

/** The whole Kuala Lumpur section, written out from the captured rows. */
function kualaLumpurSection(units: 'imperial' | 'metric'): string {
  const [low, high33, high34] = units === 'imperial' ? ['75°F', '91°F', '93°F'] : ['24°C', '33°C', '34°C'];
  return (
    `${HEADING}\n\n**District:** Kuala Lumpur\n\n${TABLE_HEAD}` +
    `| Mon, Dec 14 | No rain | Scattered thunderstorms | Cloudy | ${low} / ${high33} |\n` +
    `| Tue, Dec 15 | No rain | Scattered thunderstorms | No rain | ${low} / ${high34} |\n` +
    `| Wed, Dec 16 | No rain | Scattered thunderstorms | No rain | ${low} / ${high34} |\n` +
    `| Thu, Dec 17 | No rain | Scattered thunderstorms | Scattered rain | ${low} / ${high34} |\n` +
    `| Fri, Dec 18 | No rain | Scattered thunderstorms | Scattered rain | ${low} / ${high34} |\n` +
    `| Sat, Dec 19 | No rain | Scattered thunderstorms | No rain | ${low} / ${high34} |\n` +
    `| Sun, Dec 20 | No rain | Scattered thunderstorms | No rain | ${low} / ${high34} |\n\n` +
    FOOTER
  );
}

/** The whole Kuching section. Every day has the same high; only Dec 16 has a dry morning. */
function kuchingSection(units: 'imperial' | 'metric'): string {
  const temperatures = units === 'imperial' ? '75°F / 93°F' : '24°C / 34°C';
  const rows = ['Mon, Dec 14', 'Tue, Dec 15', 'Wed, Dec 16', 'Thu, Dec 17', 'Fri, Dec 18', 'Sat, Dec 19', 'Sun, Dec 20']
    .map((date) => {
      const morning = date === 'Wed, Dec 16' ? 'No rain' : 'Scattered rain';
      return `| ${date} | ${morning} | Scattered thunderstorms | Scattered rain | ${temperatures} |\n`;
    })
    .join('');
  return (
    `${HEADING}\n\n**District:** Kuching\n\n${TABLE_HEAD}${rows}\n` +
    '*MET Malaysia also forecasts Siburan separately. If your point is there, this is not its forecast.*\n\n' +
    FOOTER
  );
}

const DATES = ['2026-12-14', '2026-12-15', '2026-12-16'];

function openMeteoForecast(): OpenMeteoForecastResponse {
  return {
    latitude: 3.14,
    longitude: 101.69,
    generationtime_ms: 0.1,
    utc_offset_seconds: 28800,
    timezone: 'Asia/Kuala_Lumpur',
    timezone_abbreviation: 'MYT',
    elevation: 60,
    daily: {
      time: DATES,
      temperature_2m_max: [90, 91, 92],
      temperature_2m_min: [74, 75, 76]
    },
    hourly: { time: ['2026-12-14T10:00', '2026-12-14T11:00'], temperature_2m: [85, 86] }
  };
}

function solarResponse(): OpenMeteoForecastResponse {
  return {
    ...openMeteoForecast(),
    daily: {
      time: DATES,
      shortwave_radiation_sum: [18, 20.3, 19],
      sunshine_duration: [20880, 36000, 30000],
      daylight_duration: [43200, 43200, 43200]
    },
    daily_units: { time: 'iso8601', shortwave_radiation_sum: 'MJ/m²' }
  } as OpenMeteoForecastResponse;
}

/** The daily series of one model or member, under the suffix Open-Meteo gives it. */
function suffixedDaily(suffix: string, high: number): Record<string, number[]> {
  return {
    [`temperature_2m_max${suffix}`]: DATES.map(() => high),
    [`temperature_2m_min${suffix}`]: DATES.map(() => high - 16),
    [`precipitation_sum${suffix}`]: DATES.map(() => 0),
    [`precipitation_probability_max${suffix}`]: DATES.map(() => 5),
    [`wind_speed_10m_max${suffix}`]: DATES.map(() => 8),
    [`weather_code${suffix}`]: DATES.map(() => 2)
  };
}

function suffixedResponse(suffixes: string[]): unknown {
  const daily: Record<string, unknown> = { time: DATES };
  suffixes.forEach((suffix, i) => Object.assign(daily, suffixedDaily(suffix, 88 + (i % 4))));
  return { ...openMeteoForecast(), hourly: undefined, daily };
}

function openMeteoFake() {
  const members = Array.from({ length: 50 }, (_, i) => `_member${String(i + 1).padStart(2, '0')}`);
  return {
    getForecast: vi.fn(async () => openMeteoForecast()),
    getSolarDaily: vi.fn(async () => solarResponse()),
    getNowcast: vi.fn(async () => ({ status: 'not-covered', model: null })),
    getSeasonalAnomalies: vi.fn(async () => null),
    getModelComparison: vi.fn(async () =>
      suffixedResponse([...COMPARISON_MODELS.map((model) => `_${model}`), '_best_match'])
    ),
    getEnsembleSpread: vi.fn(async () => suffixedResponse(['', ...members])),
    getWeatherDescription: vi.fn((code: number) => `WX-${code}`)
  };
}

function noaaFake() {
  return {
    getPointData: vi.fn(async (): Promise<unknown> => ({
      properties: { gridId: 'BOU', gridX: 1, gridY: 1, timeZone: 'America/Denver' }
    })),
    getForecast: vi.fn(async () => ({
      properties: {
        units: 'us',
        generatedAt: '2026-12-13T18:00:00-07:00',
        updateTime: '2026-12-13T18:00:00-07:00',
        elevation: { unitCode: 'wmoUnit:m', value: 1600 },
        periods: [
          {
            number: 1,
            name: 'Tonight',
            startTime: '2026-12-13T18:00:00-07:00',
            endTime: '2026-12-14T06:00:00-07:00',
            isDaytime: false,
            temperature: 20,
            temperatureUnit: 'F',
            temperatureTrend: null,
            probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
            windSpeed: '5 mph',
            windDirection: 'N',
            icon: '',
            shortForecast: 'Clear',
            detailedForecast: 'Clear throughout.'
          }
        ]
      }
    })),
    getHourlyForecast: vi.fn(),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed'))
  };
}

function metnoFake() {
  return {
    getForecast: vi.fn(
      async () =>
        ({
          timezone: 'Asia/Kuala_Lumpur',
          elevationM: 60,
          days: DATES.map((date) => ({
            date,
            startsAt: `${date}T00:00:00.000+08:00`,
            hoursCovered: 24,
            complete: true,
            temperatureMaxC: 32,
            temperatureMinC: 24,
            temperatureBasis: 'window',
            precipitationMm: 0,
            precipitationProbabilityMaxPct: 10,
            windSpeedMaxMps: 4,
            windFromDirectionDeg: 180,
            symbolCode: 'partlycloudy_day'
          })),
          completeDayCount: 3,
          entriesSeen: 12,
          entriesAggregated: 12,
          entriesTrimmed: false
        }) as MetnoDailyAggregate
    )
  };
}

function malaysiaFake(country: string | null, read: () => Promise<MalaysiaForecastRow[]> = async () => ROWS) {
  const getDistrictForecasts = vi.fn(read);
  // A country-gated section is silent without a country, so every fake answers one (G257).
  const { service: nominatimService, reverseCountry } = nominatimWithMock(async () => country);
  const deps: MalaysiaForecastDeps = { service: { getDistrictForecasts }, nominatimService };
  return { deps, getDistrictForecasts, reverseCountry };
}

interface Upstreams {
  openMeteo?: ReturnType<typeof openMeteoFake>;
  noaa?: ReturnType<typeof noaaFake>;
  metno?: ReturnType<typeof metnoFake>;
  locationStore?: LocationStore;
}

/**
 * `malaysia` has no default, so `undefined` is always written out and means the call of today:
 * fourteen arguments (G95).
 */
function forecast(args: Record<string, unknown>, malaysia: MalaysiaForecastDeps | undefined, upstreams: Upstreams = {}) {
  const head = [
    args,
    (upstreams.noaa ?? noaaFake()) as unknown as NOAAService,
    (upstreams.openMeteo ?? openMeteoFake()) as unknown as OpenMeteoService,
    upstreams.locationStore ?? ({} as LocationStore),
    {} as GeocodingService,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined,
    undefined,
    upstreams.metno as unknown as MetnoService | undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  ] as const;
  return malaysia === undefined ? handleGetForecast(...head) : handleGetForecast(...head, malaysia);
}

/** Lets every step that is ready run. `setImmediate` is not faked. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await hop();
}

function tableRows(text: string): string[] {
  return text.split('\n').filter((line) => /^\| \w{3}, Dec \d+ \|/.test(line));
}

beforeAll(async () => {
  const { deps } = malaysiaFake('my');
  // Loads and decodes the geometry once for the file; which days it shows does not matter.
  await buildMalaysiaForecastSection(
    deps,
    KUALA_LUMPUR.latitude,
    KUALA_LUMPUR.longitude,
    'my',
    7,
    resolveUnitPreferences({})
  );
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_forecast with the MET Malaysia district forecast', () => {
  const places = [
    { place: 'Kuala Lumpur', point: KUALA_LUMPUR, section: kualaLumpurSection },
    { place: 'Kuching', point: KUCHING, section: kuchingSection }
  ];
  const routes = [
    { route: 'auto', source: 'auto', metnoServes: false },
    { route: 'openmeteo', source: 'openmeteo', metnoServes: false },
    { route: 'the MET Norway fallback', source: 'auto', metnoServes: true }
  ];
  const cases = places.flatMap((place) =>
    routes.flatMap((route) => (['imperial', 'metric'] as const).map((units) => ({ ...place, ...route, units })))
  );

  it.each(cases)('$place on $route, $units: only the section is added, at the end', async (row) => {
    const upstreams = (): Upstreams => {
      const openMeteo = openMeteoFake();
      if (row.metnoServes) {
        openMeteo.getForecast.mockRejectedValue(new ServiceUnavailableError('OpenMeteo', 'unavailable'));
      }
      return { openMeteo, metno: metnoFake() };
    };
    const args = { ...row.point, source: row.source, units: row.units };
    const malaysia = malaysiaFake('my');

    const before = textOf(await forecast(args, undefined, upstreams()));
    const after = textOf(await forecast(args, malaysia.deps, upstreams()));

    expect(before.startsWith(FORECAST_HEADING)).toBe(true);
    expect(before.includes(METNO_NOTE)).toBe(row.metnoServes);
    expect(after.split('\n')).toContain(HEADING);
    expect(after.slice(0, before.length)).toBe(before);
    expect(after.slice(before.length)).toBe(`\n${row.section(row.units)}\n`);
    expect(malaysia.getDistrictForecasts).toHaveBeenCalledTimes(1);
    expect(malaysia.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('include_solar: the section sits between the forecast body and the solar section', async () => {
    const args = { ...KUALA_LUMPUR, include_solar: true };
    const before = textOf(await forecast(args, undefined));
    const after = textOf(await forecast(args, malaysiaFake('my').deps));
    const added = `\n${kualaLumpurSection('imperial')}\n`;

    const solarAt = before.indexOf('\n## Solar\n');
    expect(solarAt).toBeGreaterThan(0);
    expect(after).toBe(before.slice(0, solarAt) + added + before.slice(solarAt));
  });

  it('include_solar and include_discussion: body, district forecast, solar, discussion', async () => {
    // The real discussion resolver: this point has no NWS office, so it sends nothing.
    const args = { ...KUALA_LUMPUR, include_solar: true, include_discussion: true };
    const noaa = noaaFake();
    const before = textOf(await forecast(args, undefined, { noaa }));
    const after = textOf(await forecast(args, malaysiaFake('my').deps, { noaa }));
    const added = `\n${kualaLumpurSection('imperial')}\n`;

    const headings = after.split('\n').filter((line) => /^##? /.test(line) && !/^## \w+, /.test(line));
    expect(headings[0]).toBe(FORECAST_HEADING);
    expect(headings.slice(-3)).toEqual([HEADING, '## Solar', '## Forecast discussion']);
    expect(after.split(added)).toHaveLength(2);
    expect(after.replace(added, '')).toBe(before);
    expect(noaa.getPointData).not.toHaveBeenCalled();
  });

  it.each([
    { days: 3, shown: ['Mon, Dec 14', 'Tue, Dec 15', 'Wed, Dec 16'] },
    {
      days: 16,
      shown: ['Mon, Dec 14', 'Tue, Dec 15', 'Wed, Dec 16', 'Thu, Dec 17', 'Fri, Dec 18', 'Sat, Dec 19', 'Sun, Dec 20']
    }
  ])('days: $days shows $shown.length rows', async ({ days, shown }) => {
    const text = textOf(await forecast({ ...KUALA_LUMPUR, days }, malaysiaFake('my').deps));
    expect(tableRows(text).map((line) => line.split('|')[1]?.trim())).toEqual(shown);
  });

  it.each([
    { view: 'hourly', extra: { granularity: 'hourly' }, heading: '# Weather Forecast (Hourly)' },
    { view: 'minutely', extra: { granularity: 'minutely' }, heading: '# 15-Minute Precipitation Nowcast' },
    { view: 'seasonal', extra: { granularity: 'seasonal' }, heading: '# Seasonal Outlook (Monthly)' },
    { view: 'compare_models', extra: { compare_models: true }, heading: '# Weather Forecast (Model Comparison)' },
    { view: 'ensemble_spread', extra: { ensemble_spread: true }, heading: '# Weather Forecast (Ensemble Spread)' }
  ])('$view at Kuala Lumpur is unchanged and asks nothing', async ({ extra, heading }) => {
    const malaysia = malaysiaFake('my');
    const before = textOf(await forecast({ ...KUALA_LUMPUR, ...extra }, undefined));
    const after = textOf(await forecast({ ...KUALA_LUMPUR, ...extra }, malaysia.deps));
    await settle();

    expect(before.split('\n')[0]).toBe(heading);
    expect(after).toBe(before);
    expect(malaysia.getDistrictForecasts).not.toHaveBeenCalled();
    expect(malaysia.reverseCountry).not.toHaveBeenCalled();
  });

  it.each([
    { place: 'Denver', point: DENVER, country: 'us', footer: '*Data source: NOAA National Weather Service (US)*' },
    { place: 'London', point: LONDON, country: 'gb', footer: '*Data source: Open-Meteo (Global)*' },
    { place: 'Singapore', point: SINGAPORE, country: 'sg', footer: '*Data source: Open-Meteo (Global)*' },
    { place: 'Hat Yai', point: HAT_YAI, country: 'th', footer: '*Data source: Open-Meteo (Global)*' },
    { place: 'Brunei', point: BRUNEI, country: 'bn', footer: '*Data source: Open-Meteo (Global)*' }
  ])('$place is unchanged and asks nothing', async ({ point, country, footer }) => {
    const malaysia = malaysiaFake(country);
    const before = textOf(await forecast({ ...point }, undefined));
    const after = textOf(await forecast({ ...point }, malaysia.deps));
    await settle();

    expect(before).toContain(footer);
    expect(after).toBe(before);
    expect(malaysia.getDistrictForecasts).not.toHaveBeenCalled();
    expect(malaysia.reverseCountry).not.toHaveBeenCalled();
  });

  it('a failed MET Malaysia request leaves the answer as it was, with no error flag', async () => {
    const malaysia = malaysiaFake('my', async () => {
      throw new Error('MET Malaysia request timed out');
    });
    const before = textOf(await forecast({ ...KUALA_LUMPUR }, undefined));
    const result = await forecast({ ...KUALA_LUMPUR }, malaysia.deps);

    expect(malaysia.getDistrictForecasts).toHaveBeenCalledTimes(1);
    expect(textOf(result)).toBe(before);
    expect('isError' in result).toBe(false);
  });

  async function errorOf(call: Promise<unknown>): Promise<Error> {
    const outcome = await call.then(
      () => undefined,
      (error: unknown) => error
    );
    if (!(outcome instanceof Error)) throw new Error('expected the forecast to reject');
    return outcome;
  }

  it.each([
    { what: 'source', extra: { source: 'metmalaysia' }, says: 'source' },
    { what: 'days', extra: { days: 99 }, says: 'days' },
    { what: 'unit', extra: { units: 'kelvin' }, says: 'units' }
  ])('an invalid $what is refused as today, and nothing is asked', async ({ extra, says }) => {
    const malaysia = malaysiaFake('my');
    const before = await errorOf(forecast({ ...KUALA_LUMPUR, ...extra }, undefined));
    const after = await errorOf(forecast({ ...KUALA_LUMPUR, ...extra }, malaysia.deps));
    await settle();

    expect(before.message).toContain(says);
    expect(after.message).toBe(before.message);
    expect(after.constructor).toBe(before.constructor);
    expect(malaysia.getDistrictForecasts).not.toHaveBeenCalled();
    expect(malaysia.reverseCountry).not.toHaveBeenCalled();
  });

  it('a forced source "noaa" is refused as today, and nothing is asked', async () => {
    const upstreams = (): Upstreams => {
      const noaa = noaaFake();
      noaa.getPointData.mockRejectedValue(new DataNotFoundError('NOAA', 'Unable to provide data for requested point'));
      return { noaa };
    };
    const malaysia = malaysiaFake('my');
    const args = { ...KUALA_LUMPUR, source: 'noaa' };
    const before = await errorOf(forecast(args, undefined, upstreams()));
    const after = await errorOf(forecast(args, malaysia.deps, upstreams()));
    await settle();

    expect(before).toBeInstanceOf(DataNotFoundError);
    expect(after).toBeInstanceOf(DataNotFoundError);
    expect(after.message).toBe(before.message);
    expect(malaysia.getDistrictForecasts).not.toHaveBeenCalled();
    expect(malaysia.reverseCountry).not.toHaveBeenCalled();
  });

  it('a failed forecast rejects at once while the MET Malaysia request is still open', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    let failMalaysia: (error: Error) => void = () => undefined;
    try {
      const malaysia = malaysiaFake('my', () => new Promise((_, reject) => { failMalaysia = reject; }));
      const openMeteo = openMeteoFake();
      const failure = new ServiceUnavailableError('OpenMeteo', 'unavailable');
      openMeteo.getForecast.mockRejectedValue(failure);

      let rejectedWith: unknown;
      const call = forecast({ ...KUALA_LUMPUR }, malaysia.deps, { openMeteo }).catch((error: unknown) => {
        rejectedWith = error;
      });
      await settle();

      expect(malaysia.getDistrictForecasts).toHaveBeenCalledTimes(1);
      expect(rejectedWith).toBe(failure);

      // The open request now fails with nobody waiting for the section. This also ends its timer.
      failMalaysia(new Error('MET Malaysia request timed out'));
      await call;
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      failMalaysia(new Error('test over'));
      process.off('unhandledRejection', unhandled);
    }
  });

  it('the forecast and the MET Malaysia request overlap', async () => {
    let answerMalaysia: (rows: MalaysiaForecastRow[]) => void = () => undefined;
    let answerForecast: (response: OpenMeteoForecastResponse) => void = () => undefined;
    const malaysia = malaysiaFake('my', () => new Promise((resolve) => { answerMalaysia = resolve; }));
    const openMeteo = openMeteoFake();
    openMeteo.getForecast.mockImplementation(() => new Promise((resolve) => { answerForecast = resolve; }));

    const call = forecast({ ...KUALA_LUMPUR }, malaysia.deps, { openMeteo });
    await settle();
    const started = [openMeteo.getForecast.mock.calls.length, malaysia.getDistrictForecasts.mock.calls.length];
    answerMalaysia(ROWS);
    answerForecast(openMeteoForecast());

    expect(started).toEqual([1, 1]);
    expect(textOf(await call).split('\n')).toContain(HEADING);
  });

  it('a saved place in Malaysia needs no country lookup, and its location line stays first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-forecast-malaysia-'));
    try {
      const file = join(dir, 'locations.json');
      writeFileSync(
        file,
        JSON.stringify({
          office: {
            name: 'Kuala Lumpur, Malaysia',
            ...KUALA_LUMPUR,
            country_code: 'MY',
            saved_at: '2026-12-01T00:00:00.000Z',
            updated_at: '2026-12-01T00:00:00.000Z'
          }
        })
      );
      const malaysia = malaysiaFake('my');
      const locationStore = new LocationStore(file);
      const before = textOf(await forecast({ location_name: 'office' }, undefined, { locationStore }));
      const after = textOf(await forecast({ location_name: 'office' }, malaysia.deps, { locationStore }));

      expect(after.startsWith('**Location:** ')).toBe(true);
      expect(after).toBe(`${before}\n${kualaLumpurSection('imperial')}\n`);
      expect(malaysia.getDistrictForecasts).toHaveBeenCalledTimes(1);
      expect(malaysia.reverseCountry).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('through the MCP dispatch: get_forecast only, never the summary', () => {
  let tempDir: string;
  let client: Client;
  let malaysiaReads: ReturnType<typeof vi.fn<() => Promise<MalaysiaForecastRow[]>>>;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-malaysia-dispatch-'));

    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('my');
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockImplementation(async () => openMeteoForecast());
    // The automatic heat lines: no hourly data, so no lines.
    vi.spyOn(OpenMeteoService.prototype, 'getThermalStressHours').mockRejectedValue(new Error('not needed'));
    malaysiaReads = vi.fn(async () => ROWS);
    vi.spyOn(MetMalaysiaService.prototype, 'getDistrictForecasts').mockImplementation(malaysiaReads);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'forecast-malaysia-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBeUndefined();
    return textOf(result as Parameters<typeof textOf>[0]);
  }

  it('get_forecast renders the section', async () => {
    const text = await call('get_forecast', { ...KUALA_LUMPUR, units: 'imperial' });
    expect(text.startsWith(FORECAST_HEADING)).toBe(true);
    expect(text.endsWith(`\n${kualaLumpurSection('imperial')}\n`)).toBe(true);
    expect(malaysiaReads).toHaveBeenCalledTimes(1);
  });

  it('get_weather_summary never asks MET Malaysia, while its forecast section is present', async () => {
    const summary = await call('get_weather_summary', { ...KUALA_LUMPUR, units: 'imperial', include: ['forecast'] });
    await settle();
    expect(summary).toContain('# Weather Summary');
    expect(summary).toContain('High 90°F / Low 74°F');
    expect(summary).not.toContain('## forecast (unavailable)');
    expect(summary).not.toContain('MET Malaysia');
    expect(malaysiaReads).not.toHaveBeenCalled();

    // The stub is live on the same server.
    await call('get_forecast', { ...KUALA_LUMPUR, units: 'imperial' });
    expect(malaysiaReads).toHaveBeenCalledTimes(1);
  });
});
