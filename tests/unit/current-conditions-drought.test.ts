/**
 * The US Drought Monitor line in `get_current_conditions`' fire-weather section,
 * through `handleGetCurrentConditions`, on every path: NOAA, Open-Meteo, the
 * NOAA → Open-Meteo fallback, METAR and the METAR no-station answer.
 *
 * The line is a fixed suffix `\n<line>\n` at the very end of the section (GD8),
 * so removing that exact suffix must restore the output rendered with no
 * `usdmService` byte for byte. Assertions on placement read the section's own
 * block, never the whole report (G96).
 *
 * Fakes follow `current-conditions-global.test.ts` and `metar-fire-weather.test.ts`
 * (copied, not imported). The clock is pinned two days after the Cook County
 * fixture's newest map, so the line is never stale.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { UsdmService } from '../../src/services/usdm.js';
import type { UsdmCountyRow } from '../../src/types/usdm.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { ObservationResponse, StationCollectionResponse, GridpointResponse } from '../../src/types/noaa.js';
import type { BoundingBox, MetarObservation } from '../../src/types/aviationWeather.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { parseUsdmCountyRows } from '../../src/utils/droughtMonitor.js';

/** Chicago, IL: inside the US routing box and an NWS candidate. */
const CHICAGO = { latitude: 41.8781, longitude: -87.6298 };
/** Toronto: inside the US routing box (G53) and the NWS candidate box, in no US county. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };

/** Two days after the fixture's newest map (2026-11-24), at noon UTC. */
const NOW_MS = Date.UTC(2026, 10, 26, 12);

const COOK_ROWS: UsdmCountyRow[] = parseUsdmCountyRows(
  readFileSync(join(__dirname, '..', 'fixtures', 'usdm-county-17031.json'), 'utf8')
);

const COOK_LINE =
  '\u{1F3DC}️ **Drought (US Drought Monitor, map of 2026-11-24):** Cook County, IL — 44% of the county in D1 Moderate Drought, 98% at least abnormally dry (D0). Drought area (D1–D4) up from 0% four weeks earlier.';
const SUFFIX = `\n${COOK_LINE}\n`;

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function buildObservation(): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KMDW/observations/x',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 190 },
      station: 'https://api.weather.gov/stations/KMDW',
      timestamp: new Date(NOW_MS - 30 * 60_000).toISOString(),
      textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degC', value: 20 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    },
  } as unknown as ObservationResponse;
}

function buildStations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KMDW',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 190 },
          stationIdentifier: 'KMDW',
          name: 'Chicago Midway',
          timeZone: 'America/Chicago',
        },
      },
    ] as unknown as StationCollectionResponse['features'],
  };
}

/** A gridpoint with a current mixing height, so the section has an index block. */
function buildGridpoint(): GridpointResponse {
  const start = new Date(NOW_MS - 60 * 60_000).toISOString().replace('.000Z', '+00:00');
  return {
    properties: {
      mixingHeight: { uom: 'wmoUnit:m', values: [{ validTime: `${start}/PT3H`, value: 700 }] },
    },
  } as unknown as GridpointResponse;
}

function buildNoaaFake() {
  return {
    getStations: vi.fn<() => Promise<StationCollectionResponse>>().mockResolvedValue(buildStations()),
    getLatestObservation: vi.fn<() => Promise<ObservationResponse>>().mockResolvedValue(buildObservation()),
    getGridpointDataByCoordinates: vi.fn<() => Promise<GridpointResponse>>().mockResolvedValue(buildGridpoint()),
  };
}

function buildOpenMeteoResponse(currentOverrides: Record<string, unknown> = {}): OpenMeteoForecastResponse {
  return {
    latitude: 41.88,
    longitude: -87.63,
    generationtime_ms: 0.1,
    utc_offset_seconds: -21600,
    timezone: 'America/Chicago',
    timezone_abbreviation: 'CST',
    elevation: 180,
    current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°F' },
    current: {
      time: '2026-11-26T06:00',
      interval: 900,
      temperature_2m: 60,
      relative_humidity_2m: 55,
      apparent_temperature: 60,
      dew_point_2m: 50,
      is_day: 1,
      precipitation: 0,
      rain: 0,
      showers: 0,
      snowfall: 0,
      weather_code: 3,
      cloud_cover: 40,
      pressure_msl: 1012,
      wind_speed_10m: 10,
      wind_direction_10m: 200,
      wind_gusts_10m: 10,
      ...currentOverrides,
    },
    daily: { time: ['2026-11-26'], temperature_2m_max: [65], temperature_2m_min: [55] },
  } as unknown as OpenMeteoForecastResponse;
}

function buildOpenMeteoFake(response: OpenMeteoForecastResponse = buildOpenMeteoResponse()) {
  return {
    getCurrentConditions: vi.fn<() => Promise<OpenMeteoForecastResponse>>().mockResolvedValue(response),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
}

function buildMetarObservation(): MetarObservation {
  const nowIso = new Date(NOW_MS).toISOString();
  return {
    icaoId: 'KMDW',
    name: 'Chicago Midway Intl',
    lat: CHICAGO.latitude - 0.09,
    lon: CHICAGO.longitude - 0.12,
    elev: 186,
    obsTime: Math.round((NOW_MS - 20 * 60_000) / 1000),
    reportTime: nowIso,
    receiptTime: nowIso,
    rawOb: 'METAR KMDW 261140Z 19006KT 10SM FEW250 20/10 A3000',
    metarType: 'METAR',
    qcField: 0,
    temp: 20,
    dewp: 10,
    wdir: 190,
    wspd: 6,
    altim: 1015,
    slp: 1016,
    visib: 10,
    clouds: [{ cover: 'FEW', base: 25000 }],
    fltCat: 'VFR',
  } as MetarObservation;
}

function buildAviationFake(stations: MetarObservation[]) {
  return {
    getMetarsInBoundingBox: vi.fn<(box: BoundingBox) => Promise<MetarObservation[]>>().mockResolvedValue(stations),
  };
}

interface FakeUsdm {
  getCountyFips: MockInstance<(latitude: number, longitude: number) => Promise<string | null>>;
  getCountyRows: MockInstance<(fips: string, nowMs: number) => Promise<UsdmCountyRow[]>>;
}

function buildUsdmFake(fips: string | null = '17031', rows: UsdmCountyRow[] = COOK_ROWS): FakeUsdm {
  return {
    getCountyFips: vi.fn<(latitude: number, longitude: number) => Promise<string | null>>().mockResolvedValue(fips),
    getCountyRows: vi.fn<(fips: string, nowMs: number) => Promise<UsdmCountyRow[]>>().mockResolvedValue(rows),
  };
}

interface Fakes {
  noaa: ReturnType<typeof buildNoaaFake>;
  openMeteo: ReturnType<typeof buildOpenMeteoFake>;
  aviation: ReturnType<typeof buildAviationFake>;
}

function buildFakes(openMeteo = buildOpenMeteoFake(), aviation = buildAviationFake([buildMetarObservation()])): Fakes {
  return { noaa: buildNoaaFake(), openMeteo, aviation };
}

async function render(
  args: Record<string, unknown>,
  fakes: Fakes,
  usdm?: FakeUsdm
): Promise<string> {
  const result = await handleGetCurrentConditions(
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined as AcisService | undefined,
    fakes.aviation as unknown as AviationWeatherService,
    undefined,
    usdm as unknown as UsdmService | undefined
  );
  return result.content.map((b) => b.text).join('\n');
}

/**
 * The `## Fire Weather` block: from its heading up to the next `## ` heading or
 * the `---` footer. Throws when the section is absent.
 */
function fireWeatherSection(text: string): string {
  const start = text.indexOf('\n## Fire Weather\n');
  if (start === -1) {
    throw new Error(`No Fire Weather section in:\n${text}`);
  }
  const rest = text.slice(start + 1);
  const ends = [rest.indexOf('\n## ', 1), rest.indexOf('\n---\n')].filter((i) => i !== -1);
  return rest.slice(0, Math.min(...ends));
}

function lastLine(block: string): string {
  const lines = block.split('\n').filter((l) => l.length > 0);
  return lines[lines.length - 1]!;
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** Remove the exact suffix once; throws when it is absent. */
function withoutSuffix(text: string): string {
  const at = text.indexOf(SUFFIX);
  if (at === -1) {
    throw new Error(`No drought suffix in:\n${text}`);
  }
  return text.slice(0, at) + text.slice(at + SUFFIX.length);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW_MS);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Each path
// ---------------------------------------------------------------------------

const PATHS: Array<{ name: string; args: Record<string, unknown> }> = [
  { name: 'NOAA (auto, US point)', args: { ...CHICAGO } },
  { name: 'Open-Meteo (source openmeteo)', args: { ...CHICAGO, source: 'openmeteo' } },
  { name: 'METAR (source metar)', args: { ...CHICAGO, source: 'metar' } },
];

describe.each(PATHS)('drought line on the $name path', ({ args }) => {
  it('is the last line of the Fire Weather section, once, and removing the suffix restores the no-service output', async () => {
    const usdm = buildUsdmFake();
    const withLine = await render({ ...args, include_fire_weather: true }, buildFakes(), usdm);
    const without = await render({ ...args, include_fire_weather: true }, buildFakes());

    const section = fireWeatherSection(withLine);
    expect(lastLine(section)).toBe(COOK_LINE);
    expect(section.endsWith(SUFFIX)).toBe(true);
    expect(count(withLine, COOK_LINE)).toBe(1);
    expect(withoutSuffix(withLine)).toBe(without);
    expect(fireWeatherSection(without)).not.toContain('Drought');
    expect(usdm.getCountyFips).toHaveBeenCalledTimes(1);
    expect(usdm.getCountyFips).toHaveBeenCalledWith(CHICAGO.latitude, CHICAGO.longitude);
  });

  it.each([
    { label: 'absent', flag: {} },
    { label: 'false', flag: { include_fire_weather: false } },
  ])('include_fire_weather $label: no lookup, output identical to no service', async ({ flag }) => {
    const usdm = buildUsdmFake();
    const withService = await render({ ...args, ...flag }, buildFakes(), usdm);
    const without = await render({ ...args, ...flag }, buildFakes());
    expect(withService).toBe(without);
    expect(usdm.getCountyFips).not.toHaveBeenCalled();
    expect(usdm.getCountyRows).not.toHaveBeenCalled();
  });

  it('no county (Toronto-shaped null FIPS): output identical to no service', async () => {
    const usdm = buildUsdmFake(null);
    const withService = await render({ ...args, include_fire_weather: true }, buildFakes(), usdm);
    const without = await render({ ...args, include_fire_weather: true }, buildFakes());
    expect(withService).toBe(without);
    expect(usdm.getCountyRows).not.toHaveBeenCalled();
  });
});

describe('drought line in each section branch', () => {
  it('NOAA gridpoint failure: the failure line, then the drought line', async () => {
    const fakes = buildFakes();
    fakes.noaa.getGridpointDataByCoordinates.mockRejectedValue(new Error('gridpoint down'));
    const text = await render({ ...CHICAGO, include_fire_weather: true }, fakes, buildUsdmFake());
    const section = fireWeatherSection(text);
    expect(section).toBe(
      `## Fire Weather\n\n⚠️ Fire weather data could not be retrieved right now; try again later.\n${SUFFIX}`
    );
  });

  it('Open-Meteo inputs unavailable (early return): the unavailable line, then the drought line', async () => {
    const fakes = buildFakes(buildOpenMeteoFake(buildOpenMeteoResponse({ relative_humidity_2m: undefined })));
    const text = await render({ ...CHICAGO, source: 'openmeteo', include_fire_weather: true }, fakes, buildUsdmFake());
    const section = fireWeatherSection(text);
    expect(section).toBe(`## Fire Weather\n\n⚠️ Fire weather inputs unavailable for this location.\n${SUFFIX}`);
  });

  it('NOAA → Open-Meteo fallback: exactly one drought line, at the end of the section', async () => {
    const usdm = buildUsdmFake();
    const fakesWith = buildFakes();
    fakesWith.noaa.getStations.mockRejectedValue(new DataNotFoundError('NOAA', 'Unable to provide data for requested point'));
    const fakesWithout = buildFakes();
    fakesWithout.noaa.getStations.mockRejectedValue(new DataNotFoundError('NOAA', 'Unable to provide data for requested point'));

    const withLine = await render({ ...TORONTO, include_fire_weather: true }, fakesWith, usdm);
    const without = await render({ ...TORONTO, include_fire_weather: true }, fakesWithout);

    expect(withLine).toContain('*NOAA does not cover this location; showing Open-Meteo model data instead.*');
    expect(count(withLine, COOK_LINE)).toBe(1);
    expect(lastLine(fireWeatherSection(withLine))).toBe(COOK_LINE);
    expect(withoutSuffix(withLine)).toBe(without);
    expect(usdm.getCountyFips).toHaveBeenCalledTimes(1);
  });

  it('METAR no station: a Fire Weather section holding only the drought line, before the footer', async () => {
    const fakes = buildFakes(buildOpenMeteoFake(), buildAviationFake([]));
    const usdm = buildUsdmFake();
    const withLine = await render({ ...CHICAGO, source: 'metar', include_fire_weather: true }, fakes, usdm);
    const without = await render(
      { ...CHICAGO, source: 'metar', include_fire_weather: true },
      buildFakes(buildOpenMeteoFake(), buildAviationFake([]))
    );

    expect(withLine).toMatch(/ℹ️ \*\*No METAR station within .+ has reported in the last 6 hours\*\*/);
    expect(fireWeatherSection(withLine)).toBe(`## Fire Weather\n${SUFFIX}`);
    expect(count(withLine, COOK_LINE)).toBe(1);
    expect(withLine.endsWith(`\n## Fire Weather\n${SUFFIX}\n---\n*Data source: NOAA Aviation Weather Center (aviationweather.gov) — METAR station observation*\n`)).toBe(true);
    // Removing the whole inserted section restores the no-station bytes.
    expect(withLine.replace(`\n## Fire Weather\n${SUFFIX}`, '')).toBe(without);
    expect(without).not.toContain('## Fire Weather');
  });

  it('METAR no station with no line (null FIPS): the no-station bytes are unchanged', async () => {
    const withService = await render(
      { ...CHICAGO, source: 'metar', include_fire_weather: true },
      buildFakes(buildOpenMeteoFake(), buildAviationFake([])),
      buildUsdmFake(null)
    );
    const without = await render(
      { ...CHICAGO, source: 'metar', include_fire_weather: true },
      buildFakes(buildOpenMeteoFake(), buildAviationFake([]))
    );
    expect(withService).toBe(without);
  });
});

// ---------------------------------------------------------------------------
// Concurrency
// ---------------------------------------------------------------------------

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('drought lookup overlaps the observation fetch', () => {
  it('the county lookup and the station fetch are both in flight before either resolves', async () => {
    const fips = deferred<string | null>();
    const stations = deferred<StationCollectionResponse>();
    const usdm = buildUsdmFake();
    usdm.getCountyFips.mockReturnValue(fips.promise);
    const fakes = buildFakes();
    fakes.noaa.getStations.mockReturnValue(stations.promise);

    const pending = render({ ...CHICAGO, include_fire_weather: true }, fakes, usdm);
    await vi.waitFor(
      () => {
        expect(usdm.getCountyFips).toHaveBeenCalledTimes(1);
        expect(fakes.noaa.getStations).toHaveBeenCalledTimes(1);
      },
      { timeout: 500, interval: 5 }
    );

    stations.resolve(buildStations());
    fips.resolve('17031');
    const text = await pending;
    expect(lastLine(fireWeatherSection(text))).toBe(COOK_LINE);
  });

  it('an observation failure with the drought lookup in flight rejects with that error and leaves no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const fips = deferred<string | null>();
      const usdm = buildUsdmFake();
      usdm.getCountyFips.mockReturnValue(fips.promise);
      usdm.getCountyRows.mockRejectedValue(new Error('US Drought Monitor is not available'));
      const fakes = buildFakes();
      const failure = new ServiceUnavailableError('NOAA', 'NOAA API is currently unavailable');
      fakes.noaa.getStations.mockRejectedValue(failure);

      await expect(render({ ...CHICAGO, include_fire_weather: true }, fakes, usdm)).rejects.toBe(failure);

      fips.resolve('17031');
      await new Promise((r) => setTimeout(r, 20));
      expect(usdm.getCountyRows).toHaveBeenCalledTimes(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
