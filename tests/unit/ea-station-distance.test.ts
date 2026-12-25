/**
 * The distance to an Environment Agency gauge that publishes two positions.
 *
 * Two live stations send `lat` and `long` as arrays (captured 2026-12-23). The old inline distance
 * was `NaN` for them, and one `NaN` in the sort put the whole gauge list out of order.
 */

import { describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { EAStation } from '../../src/types/environmentAgency.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { stationDistanceKm } from '../../src/utils/eaGauges.js';
import { textOf } from '../helpers/toolResult.js';

/** A station with only a position, given as published (`unknown`, because the bad shapes are the test). */
function at(lat: unknown, long: unknown): EAStation {
  return { lat, long } as EAStation;
}

const KNARESBOROUGH = at([54.008443, 54.009303], [-1.47066, -1.476127]);
const ILFRACOMBE = at([51.19557, 51.196412], [-4.119951, -4.120133]);

describe('stationDistanceKm', () => {
  it('equals calculateDistance for two numbers, 0 included', () => {
    expect(stationDistanceKm(at(52.6, -1.4), 52.5, -1.5)).toBe(calculateDistance(52.5, -1.5, 52.6, -1.4));
    expect(stationDistanceKm(at(0, 0), 1, 1)).toBe(calculateDistance(1, 1, 0, 0));
  });

  it('measures due east and due north', () => {
    expect(stationDistanceKm(at(52, -0.9), 52, -1)).toBeCloseTo(6.845843, 5);
    expect(stationDistanceKm(at(52.1, -1), 52, -1)).toBeCloseTo(11.119493, 5);
  });

  it('is half the circumference at the antipode, where rounding once gave NaN', () => {
    expect(calculateDistance(50.06, -1.5, -50.06, 178.5)).toBeCloseTo(20015.087, 3);
    expect(stationDistanceKm(at(-50.06, 178.5), 50.06, -1.5)).toBeCloseTo(20015.087, 3);
    expect(stationDistanceKm(at([-50.06, 50.06], [178.5, -1.5]), 50.06, -1.5)).toBe(0);
    expect(stationDistanceKm(at([50.06, -50.06], [-1.5, 178.5]), 50.06, -1.5)).toBe(0);
  });

  it('reads the two live stations with array positions', () => {
    expect(stationDistanceKm(KNARESBOROUGH, 54.0088, -1.47)).toBeCloseTo(0.0585, 3);
    expect(stationDistanceKm(ILFRACOMBE, 51.2, -4.12)).toBeCloseTo(0.399, 3);
  });

  it('uses the nearest combination, also when it is not a pair by index', () => {
    // lat[0] with long[1] is the query point itself; both index pairs are far from it.
    expect(stationDistanceKm(at([52, 53], [-2, -1]), 52, -1)).toBe(0);
    expect(stationDistanceKm(at([53, 52], [-2, -1]), 52, -2)).toBe(0);
  });

  it('reads an array beside a single number', () => {
    expect(stationDistanceKm(at([53, 52], -1), 52, -1)).toBe(0);
    expect(stationDistanceKm(at(52, [-2, -1]), 52, -1)).toBe(0);
  });

  it.each([null, '54', NaN, Infinity, 95])('keeps the good member of an array that also holds %s', bad => {
    expect(stationDistanceKm(at([bad, 52], [-1]), 52, -1)).toBe(0);
    expect(stationDistanceKm(at([52, bad], [-1]), 52, -1)).toBe(0);
  });

  it('refuses a longitude past 180 and keeps one between 90 and 180', () => {
    expect(stationDistanceKm(at(52, 181), 52, -1)).toBeUndefined();
    expect(stationDistanceKm(at(52, 120), 52, 120)).toBe(0);
  });

  it.each([
    ['no latitude', undefined, -1],
    ['no longitude', 52, undefined],
    ['null', null, null],
    ['a string', '52', '-1'],
    ['an empty array', [], [-1]],
    ['no usable member', [null, 'x'], [-1]],
    ['NaN', NaN, -1],
    ['an out-of-range latitude', 95, -1]
  ])('has no distance for %s', (_name, lat, long) => {
    expect(stationDistanceKm(at(lat, long), 52, -1)).toBeUndefined();
  });

  it('reads 10 values and refuses 11, on either field', () => {
    const lats = (n: number) => [...Array.from({ length: n - 1 }, () => 60), 52];
    const longs = (n: number) => [...Array.from({ length: n - 1 }, () => -5), -1];
    expect(stationDistanceKm(at(lats(10), longs(10)), 52, -1)).toBe(0);
    expect(stationDistanceKm(at(lats(11), -1), 52, -1)).toBeUndefined();
    expect(stationDistanceKm(at(52, longs(11)), 52, -1)).toBeUndefined();
  });
});

const POINT = { latitude: 52.5, longitude: -1.5 };

/** A gauge `step` steps north-east of the point, so neither coordinate alone decides the order. */
function gauge(step: number, position?: { lat: unknown; long: unknown }): EAStation {
  return {
    notation: `G${step}`,
    stationReference: `G${step}`,
    riverName: `River ${step}`,
    label: `River ${step}`,
    measures: [],
    ...(position ?? { lat: 52.5 + step * 0.01, long: -1.5 + step * 0.013 })
  } as EAStation;
}

/** The same place, published as two sites 0.1 step apart. */
function twoSites(step: number): EAStation {
  return gauge(step, {
    lat: [52.5 + step * 0.01, 52.5 + (step + 0.1) * 0.01],
    long: [-1.5 + (step + 0.1) * 0.013, -1.5 + step * 0.013]
  });
}

async function render(stations: EAStation[]): Promise<string> {
  const ea = {
    getStationsNear: vi.fn().mockResolvedValue({ stations, truncated: false }),
    getLatestLevelReadings: vi.fn().mockResolvedValue({ readings: new Map(), truncated: false }),
    getStationDetail: vi.fn().mockResolvedValue(null)
  };
  const result = await handleGetRiverConditions(
    { ...POINT, source: 'ea', detail: 'full', units: 'metric' },
    {} as NOAAService,
    {} as LocationStore,
    {} as GeocodingService,
    {} as OpenMeteoService,
    undefined,
    ea as unknown as EnvironmentAgencyService
  );
  return textOf(result);
}

const headings = (text: string) => [...text.matchAll(/^### (.*)$/gm)].map(m => m[1]);

describe('the England report with gauges that publish two positions', () => {
  it('lists 12 shuffled gauges in order of distance, two array positions among them', async () => {
    const text = await render([
      gauge(9), gauge(3), gauge(12), gauge(1), gauge(7), twoSites(5), twoSites(10),
      gauge(2), gauge(11), gauge(4), gauge(8), gauge(6)
    ]);
    expect(headings(text)).toEqual(Array.from({ length: 12 }, (_u, i) => `River ${i + 1}`));
    const shown = [...text.matchAll(/\*\*Distance:\*\* (\S+) km/g)].map(m => m[1]);
    expect(shown).toEqual(
      Array.from({ length: 12 }, (_u, i) =>
        calculateDistance(52.5, -1.5, 52.5 + (i + 1) * 0.01, -1.5 + (i + 1) * 0.013).toFixed(1)
      )
    );
    expect(text).toContain('Found 12 river gauges');
    expect(text).not.toContain('NaN');
  });

  it('names a two-position gauge first when it is the nearest', async () => {
    const text = await render([gauge(3), gauge(2), twoSites(1), gauge(4)]);
    expect(headings(text)).toEqual(['River 1', 'River 2', 'River 3', 'River 4']);
  });

  it('orders a gauge due east behind a nearer one to the north, and keeps equal distances as sent', async () => {
    const text = await render([
      gauge(3, { lat: 52.5, long: -1.4 }),
      gauge(1, { lat: 52.55, long: -1.5 }),
      gauge(2, { lat: 52.5, long: -1.6 })
    ]);
    expect(headings(text)).toEqual(['River 1', 'River 3', 'River 2']);
    expect([...text.matchAll(/\*\*Distance:\*\* (\S+) km/g)].map(m => m[1])).toEqual(['5.6', '6.8', '6.8']);
  });

  it('counts a gauge with no usable position, lists it last and gives it no distance', async () => {
    const text = await render([gauge(2, { lat: 'x', long: [] }), gauge(3), gauge(1)]);
    expect(headings(text)).toEqual(['River 1', 'River 3', 'River 2']);
    expect(text).toContain('Found 3 river gauges');
    const last = text.slice(text.indexOf('### River 2\n'), text.indexOf('\n---'));
    expect(last).not.toContain('**Distance:**');
    expect(text.match(/\*\*Distance:\*\*/g)).toHaveLength(2);
  });
});
