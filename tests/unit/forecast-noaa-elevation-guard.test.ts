/**
 * Unit tests for the NOAA forecast `**Elevation:**` line (get_forecast, both
 * granularities, both unit systems). NWS may omit the elevation, send null,
 * send `{}`, a null value or a non-number value; the line is then left out and
 * the NOAA forecast still renders. A finite number renders as before.
 *
 * Fixtures follow forecast-noaa-timezone-line.test.ts (never imported). Offline.
 */

import { describe, it, expect, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ForecastPeriod } from '../../src/types/noaa.js';

const DENVER = { latitude: 39.74, longitude: -104.99 };

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

function headerBlock(text: string): string {
  const start = text.indexOf('**Location:**');
  const end = text.indexOf('**Showing:**');
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`header block not found in:\n${text.slice(0, 600)}`);
  }
  return text.slice(start, end);
}

function period(overrides: Partial<ForecastPeriod>): ForecastPeriod {
  return {
    number: 1,
    name: 'Day',
    startTime: '2026-08-12T06:00:00-07:00',
    endTime: '2026-08-12T18:00:00-07:00',
    isDaytime: true,
    temperature: 75,
    temperatureUnit: 'F',
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
    dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
    relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    windSpeed: '5 mph',
    windDirection: 'N',
    icon: '',
    shortForecast: 'Sunny',
    detailedForecast: 'Sunny throughout.',
    ...overrides,
  } as ForecastPeriod;
}

function periods(days: number): ForecastPeriod[] {
  const out: ForecastPeriod[] = [];
  for (let i = 0; i < days; i++) {
    out.push(period({ number: out.length + 1, name: `Day${i}`, isDaytime: true }));
    out.push(period({ number: out.length + 1, name: `Day${i} Night`, isDaytime: false }));
  }
  return out;
}

/** `elevation` is omitted entirely when the `'absent'` marker is passed. */
function buildNoaaFake(elevation: unknown) {
  const response = {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2026-08-12T00:00:00-07:00',
      updateTime: '2026-08-12T00:00:00-07:00',
      validTimes: '2026-08-12T00:00:00-07:00/P7D',
      ...(elevation === 'absent' ? {} : { elevation }),
      periods: periods(7),
    },
  };
  return {
    getPointData: vi.fn().mockResolvedValue({
      properties: { gridId: 'TEST', gridX: 1, gridY: 1, timeZone: 'America/Denver' },
    }),
    getForecast: vi.fn().mockResolvedValue(response),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
    getAlerts: vi.fn().mockResolvedValue({ features: [] }),
  };
}

function buildOpenMeteoFake() {
  return { getForecast: vi.fn().mockRejectedValue(new Error('Open-Meteo must not be called')) };
}

async function render(
  args: Record<string, unknown>,
  noaa: ReturnType<typeof buildNoaaFake>,
  openMeteo: ReturnType<typeof buildOpenMeteoFake>
): Promise<string> {
  const result = await handleGetForecast(
    { ...DENVER, days: 1, ...args },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined,
    undefined
  );
  return textOf(result);
}

function gridpointCalls(noaa: ReturnType<typeof buildNoaaFake>): number {
  return noaa.getGridpointData.mock.calls.length + noaa.getGridpointDataByCoordinates.mock.calls.length;
}

const BAD_ELEVATIONS: Array<{ label: string; value: unknown }> = [
  { label: 'absent', value: 'absent' },
  { label: 'null', value: null },
  { label: '{}', value: {} },
  { label: 'value: null', value: { unitCode: 'wmoUnit:m', value: null } },
  { label: "value: '12' (a string)", value: { unitCode: 'wmoUnit:m', value: '12' } },
];

const GRANULARITIES: Array<'daily' | 'hourly'> = ['daily', 'hourly'];
const UNITS: Array<'imperial' | 'metric'> = ['imperial', 'metric'];

describe('get_forecast — NOAA **Elevation:** left out without a finite number', () => {
  for (const { label, value } of BAD_ELEVATIONS) {
    for (const granularity of GRANULARITIES) {
      for (const units of UNITS) {
        it(`elevation ${label} — ${granularity}, ${units}`, async () => {
          const noaa = buildNoaaFake(value);
          const openMeteo = buildOpenMeteoFake();
          const text = await render({ granularity, units }, noaa, openMeteo);
          const block = headerBlock(text);

          expect(openMeteo.getForecast).not.toHaveBeenCalled();
          expect(text).toContain('Day0');
          expect(text.split('\n').some(l => l.startsWith('**Elevation:**'))).toBe(false);
          expect(block).not.toMatch(/\b0\s?ft\b/);
          expect(block).not.toMatch(/\b0\s?m\b/);
          expect(block).toMatch(/\*\*Location:\*\* [^\n]*\n\*\*Timezone:\*\* America\/Denver\n/);
        });
      }
    }
  }

  it('the gridpoint read count equals the control row (the read order did not change)', async () => {
    const control = buildNoaaFake({ unitCode: 'wmoUnit:m', value: 100 });
    const nulled = buildNoaaFake({ unitCode: 'wmoUnit:m', value: null });
    await render({}, control, buildOpenMeteoFake());
    await render({}, nulled, buildOpenMeteoFake());
    expect(gridpointCalls(nulled)).toBe(gridpointCalls(control));
  });
});

describe('get_forecast — NOAA **Elevation:** control rows', () => {
  for (const granularity of GRANULARITIES) {
    it(`imperial ${granularity}: 100 m renders 328ft`, async () => {
      const noaa = buildNoaaFake({ unitCode: 'wmoUnit:m', value: 100 });
      const text = await render({ granularity, units: 'imperial' }, noaa, buildOpenMeteoFake());
      expect(text.split('\n')).toContain('**Elevation:** 328ft');
    });
    it(`metric ${granularity}: 100 m renders 100m`, async () => {
      const noaa = buildNoaaFake({ unitCode: 'wmoUnit:m', value: 100 });
      const text = await render({ granularity, units: 'metric' }, noaa, buildOpenMeteoFake());
      expect(text.split('\n')).toContain('**Elevation:** 100m');
    });
  }
});
