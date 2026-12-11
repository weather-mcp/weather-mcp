/**
 * get_historical_weather NOAA list: an observation field of the wrong type is
 * read as absent, on a copy. The entry stays in the list, the cached list is
 * not changed, and one warn covers the whole list.
 *
 * Fake pattern copied from tests/unit/noaa-observation-absent-fields.test.ts.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationCollectionResponse } from '../../src/types/noaa.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const NOW = new Date('2026-08-13T12:00:00Z');
const WARN_TEXT = 'NOAA observation fields could not be read; treated as absent';

type Field = 'temperature' | 'windSpeed';
const UNIT: Record<Field, string> = {
  temperature: 'wmoUnit:degC',
  windSpeed: 'wmoUnit:km_h-1',
};
const PREFIX: Record<Field, string> = {
  temperature: '- **Temperature:**',
  windSpeed: '- **Wind:**',
};

function props(timestamp: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timestamp,
    textDescription: 'Sunny',
    temperature: { unitCode: UNIT.temperature, value: 20 },
    windSpeed: { unitCode: UNIT.windSpeed, value: 18 },
    ...overrides,
  };
}

function list(first: Record<string, unknown>, second: Record<string, unknown> = {}): ObservationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      { properties: props('2026-08-12T15:00:00Z', first) },
      { properties: props('2026-08-12T16:00:00Z', second) },
    ],
  } as unknown as ObservationCollectionResponse;
}

async function render(data: ObservationCollectionResponse, units: 'imperial' | 'metric'): Promise<string> {
  const noaa = { getHistoricalObservations: vi.fn().mockResolvedValue(data) };
  const openMeteo = { getHistoricalWeather: vi.fn() };
  const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString().split('T')[0];
  const result = (await handleGetHistoricalWeather(
    { ...SEATTLE, start_date: day(2), end_date: day(1), units },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  )) as { content: Array<{ type: string; text: string }>; isError?: unknown };
  expect(result.isError).toBeUndefined();
  return result.content.map(b => b.text).join('\n');
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

describe('get_historical_weather NOAA list with a badly typed field', () => {
  let warn: { mock: { calls: unknown[][] }; mockRestore: () => void };
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    warn.mockRestore();
  });

  for (const units of ['imperial', 'metric'] as const) {
    describe(units, () => {
      for (const field of ['temperature', 'windSpeed'] as const) {
        const bad: Record<string, unknown> = {
          'numeric unit': { unitCode: 5, value: 20 },
          'absent unit': { value: 20 },
          'string value': { unitCode: UNIT[field], value: '20' },
          'no value': { unitCode: UNIT[field] },
        };
        for (const [name, quantity] of Object.entries(bad)) {
          it(`${field} with ${name} renders byte-equal to value: null`, async () => {
            const got = await render(list({ [field]: quantity }), units);
            const want = await render(list({ [field]: { unitCode: UNIT[field], value: null } }), units);
            expect(got).toBe(want);
            const lines = got.split('\n');
            expect(lines.some(l => l.startsWith(PREFIX[field]))).toBe(true); // entry two keeps its line
            expect(lines.filter(l => l.startsWith(PREFIX[field]))).toHaveLength(1);
            expect(got).toContain('**Number of observations:** 2');
            expect(got).not.toContain('could not be read and');
          });
        }
      }

      it('keeps every line of entry two', async () => {
        const text = await render(list({ temperature: { value: 20 } }), units);
        expect(text).toContain('**Number of observations:** 2');
        expect(text).toContain('- **Conditions:** Sunny');
        expect(text.split('\n').filter(l => l.startsWith('- **Conditions:**'))).toHaveLength(2);
        expect(text.split('\n').filter(l => l.startsWith('- **Wind:**'))).toHaveLength(2);
      });

      it('textDescription as an object and as { toString: 5 } is left out', async () => {
        for (const bad of [{ a: 1 }, { toString: 5 }]) {
          const text = await render(list({ textDescription: bad }), units);
          expect(text.split('\n').filter(l => l.startsWith('- **Conditions:**'))).toHaveLength(1);
          expect(text).toContain('**Number of observations:** 2');
          expect(text).not.toContain('[object');
        }
      });
    });
  }

  it('warns once for two bad entries, with names only', async () => {
    await render(
      list({ temperature: { unitCode: 5, value: 20 } }, { windSpeed: { value: 3 }, textDescription: { toString: 5 } }),
      'imperial'
    );
    const calls = warn.mock.calls.filter((c: unknown[]) => c[0] === WARN_TEXT);
    expect(calls).toHaveLength(1);
    const ctx = calls[0][1] as { service: string; fields: string[] };
    expect(Object.keys(ctx).sort()).toEqual(['fields', 'service']);
    expect(ctx.service).toBe('NOAA');
    expect([...ctx.fields].sort()).toEqual(['temperature', 'textDescription', 'windSpeed']);
  });

  it('does not warn for a well-formed list', async () => {
    await render(list({}), 'imperial');
    expect(warn.mock.calls.filter((c: unknown[]) => c[0] === WARN_TEXT)).toHaveLength(0);
  });

  it('leaves a frozen list unchanged after two calls', async () => {
    const data = deepFreeze(list({ temperature: { unitCode: 5, value: 20 } }, { textDescription: { toString: 5 } }));
    const snapshot = JSON.stringify(data);
    await render(data, 'imperial');
    await render(data, 'imperial');
    expect(JSON.stringify(data)).toBe(snapshot);
  });
});
