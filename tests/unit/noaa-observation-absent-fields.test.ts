/**
 * NOAA observations whose `temperature`, `dewpoint`, `windSpeed` or
 * `relativeHumidity` key is absent (not `value: null`).
 *
 * NWS sends these keys with `value: null`; an absent key has not been seen, but
 * a bare `.value` read on it would throw and fail the whole call. An absent
 * field must take the `value: null` path: its line is left out and nothing
 * else changes, byte for byte. Covers get_current_conditions (NOAA path) and
 * the get_historical_weather NOAA recent-range path.
 *
 * Fake patterns follow tests/unit/noaa-nulled-latest.test.ts and
 * tests/unit/historical-routing.test.ts (copied, not imported).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type {
  ObservationCollectionResponse,
  StationCollectionResponse,
} from '../../src/types/noaa.js';

const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const NOW = new Date('2026-08-13T12:00:00Z');

type FieldName = 'temperature' | 'dewpoint' | 'windSpeed' | 'relativeHumidity';
const FIELDS: FieldName[] = ['temperature', 'dewpoint', 'windSpeed', 'relativeHumidity'];
const LINE_PREFIX: Record<FieldName, string> = {
  temperature: '**Temperature:**',
  dewpoint: '**Dewpoint:**',
  windSpeed: '**Wind:**',
  relativeHumidity: '**Humidity:**',
};

const UNIT_CODE: Record<FieldName, string> = {
  temperature: 'wmoUnit:degC',
  dewpoint: 'wmoUnit:degC',
  windSpeed: 'wmoUnit:km_h-1',
  relativeHumidity: 'wmoUnit:percent',
};

type Mode = 'present' | 'absent' | 'null';

/** One observation's properties; each named field is present, deleted, or `value: null`. */
function buildProps(
  timestamp: string,
  tempC: number,
  modes: Partial<Record<FieldName, Mode>> = {}
): Record<string, unknown> {
  const props: Record<string, unknown> = {
    '@id': `https://api.weather.gov/stations/KAAA/observations/${timestamp}`,
    '@type': 'wx:ObservationStation',
    elevation: { unitCode: 'wmoUnit:m', value: 10 },
    station: 'https://api.weather.gov/stations/KAAA',
    timestamp,
    textDescription: 'Sunny',
    temperature: { unitCode: UNIT_CODE.temperature, value: tempC },
    dewpoint: { unitCode: UNIT_CODE.dewpoint, value: 10 },
    windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
    windSpeed: { unitCode: UNIT_CODE.windSpeed, value: 18 },
    barometricPressure: { unitCode: 'wmoUnit:Pa', value: 101500 },
    visibility: { unitCode: 'wmoUnit:m', value: 16090 },
    relativeHumidity: { unitCode: UNIT_CODE.relativeHumidity, value: 50 },
  };
  for (const field of FIELDS) {
    const mode = modes[field] ?? 'present';
    if (mode === 'absent') delete props[field];
    if (mode === 'null') props[field] = { unitCode: UNIT_CODE[field], value: null };
  }
  return props;
}

const STATIONS = {
  type: 'FeatureCollection',
  features: [
    {
      properties: {
        '@id': 'https://api.weather.gov/stations/KAAA',
        '@type': 'wx:ObservationStation',
        elevation: { unitCode: 'wmoUnit:m', value: 10 },
        stationIdentifier: 'KAAA',
        name: 'Alpha Field',
        timeZone: 'America/New_York',
      },
    },
  ],
} as unknown as StationCollectionResponse;

async function renderCurrent(
  modes: Partial<Record<FieldName, Mode>>,
  tempC: number,
  units: 'imperial' | 'metric'
): Promise<{ text: string; isError: unknown }> {
  const timestamp = new Date(NOW.getTime() - 10 * 60_000).toISOString();
  const noaa = {
    getStations: vi.fn().mockResolvedValue(STATIONS),
    getLatestObservation: vi
      .fn()
      .mockResolvedValue({ properties: buildProps(timestamp, tempC, modes) }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
  const openMeteo = {
    getCurrentConditions: vi.fn(),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
  const ncei = { isAvailable: vi.fn().mockReturnValue(false) };
  const result = (await handleGetCurrentConditions(
    { ...US_COORDS, units },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  )) as { content: Array<{ type: string; text: string }>; isError?: unknown };
  expect(noaa.getLatestObservation).toHaveBeenCalledTimes(1);
  return { text: result.content.map(b => b.text).join('\n'), isError: result.isError };
}

/** A line with a value: one that says that NWS gives none is not counted. */
function hasLineStarting(text: string, prefix: string): boolean {
  return text.split('\n').some(line => line.startsWith(prefix) && !line.includes('NWS gives no readable'));
}

describe('get_current_conditions with an absent observation field', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const units of ['imperial', 'metric'] as const) {
    describe(units, () => {
      it('renders the full observation with every line (non-vacuous baseline)', async () => {
        const { text, isError } = await renderCurrent({}, 25, units);
        expect(isError).toBeUndefined();
        for (const field of FIELDS) {
          expect(hasLineStarting(text, LINE_PREFIX[field])).toBe(true);
        }
      });

      for (const field of FIELDS) {
        it(`${field} absent renders byte-equal to value: null, and its line is gone`, async () => {
          const absent = await renderCurrent({ [field]: 'absent' }, 25, units);
          const nulled = await renderCurrent({ [field]: 'null' }, 25, units);
          expect(absent.isError).toBeUndefined();
          expect(nulled.isError).toBeUndefined();
          expect(absent.text).toBe(nulled.text);
          expect(absent.text).toContain('**Station:**');
          expect(absent.text).toContain('**Time:**');
          expect(hasLineStarting(absent.text, LINE_PREFIX[field])).toBe(false);
        });
      }

      it('all four absent at once render byte-equal to all four value: null', async () => {
        const all = Object.fromEntries(FIELDS.map(f => [f, 'absent'])) as Record<FieldName, Mode>;
        const allNull = Object.fromEntries(FIELDS.map(f => [f, 'null'])) as Record<FieldName, Mode>;
        const absent = await renderCurrent(all, 25, units);
        const nulled = await renderCurrent(allNull, 25, units);
        expect(absent.isError).toBeUndefined();
        expect(absent.text).toBe(nulled.text);
        expect(absent.text).toContain('**Station:**');
        expect(absent.text).toContain('**Time:**');
        for (const field of FIELDS) {
          expect(hasLineStarting(absent.text, LINE_PREFIX[field])).toBe(false);
        }
      });

      it('heat side: 32 C with humidity absent renders byte-equal to humidity value: null', async () => {
        const absent = await renderCurrent({ relativeHumidity: 'absent' }, 32, units);
        const nulled = await renderCurrent({ relativeHumidity: 'null' }, 32, units);
        expect(absent.isError).toBeUndefined();
        expect(absent.text).toBe(nulled.text);
        expect(absent.text).toContain('**Temperature:**');
        expect(hasLineStarting(absent.text, '**Humidity:**')).toBe(false);
      });
    });
  }
});

function historicalList(
  first: Partial<Record<FieldName, Mode>>,
  second: Partial<Record<FieldName, Mode>>
): ObservationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      { properties: buildProps('2026-08-12T15:00:00Z', 20, first) },
      { properties: buildProps('2026-08-12T16:00:00Z', 22, second) },
    ],
  } as unknown as ObservationCollectionResponse;
}

async function renderHistorical(
  list: ObservationCollectionResponse,
  units: 'imperial' | 'metric'
): Promise<string> {
  const noaa = { getHistoricalObservations: vi.fn().mockResolvedValue(list) };
  const openMeteo = { getHistoricalWeather: vi.fn() };
  const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString().split('T')[0];
  const result = (await handleGetHistoricalWeather(
    { ...SEATTLE, start_date: day(2), end_date: day(1), units },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  )) as { content: Array<{ type: string; text: string }>; isError?: unknown };
  expect(noaa.getHistoricalObservations).toHaveBeenCalledOnce();
  expect(openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
  expect(result.isError).toBeUndefined();
  return result.content.map(b => b.text).join('\n');
}

describe('get_historical_weather NOAA path with an absent observation field', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  for (const units of ['imperial', 'metric'] as const) {
    it(`${units}: missing temperature / windSpeed render byte-equal to value: null`, async () => {
      const absent = await renderHistorical(
        historicalList({ temperature: 'absent' }, { windSpeed: 'absent' }),
        units
      );
      const nulled = await renderHistorical(
        historicalList({ temperature: 'null' }, { windSpeed: 'null' }),
        units
      );
      expect(absent).toBe(nulled);
      expect(absent).toContain('# Historical Weather Observations');
      expect(absent).toContain('**Number of observations:** 2');
      // Non-vacuous: each entry still carries the line it did not lose.
      const lines = absent.split('\n');
      expect(lines.filter(l => l.startsWith('- **Temperature:**'))).toHaveLength(1);
      expect(lines.filter(l => l.startsWith('- **Wind:**'))).toHaveLength(1);
    });
  }
});
