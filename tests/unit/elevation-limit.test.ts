/**
 * The 200 m limit of the measured station sections at its exact edge. A binary difference of two heights is not
 * exact (300.6 - 100.6 is 200.00000000000003), so every user of the limit goes through `isWithinElevationLimit`.
 */
import { describe, expect, it } from 'vitest';
import type { StationInfo, StationReading } from '../../src/types/measuredStation.js';
import { isWithinElevationLimit } from '../../src/utils/elevationLimit.js';
import { nearestStations, selectMeasuredReading } from '../../src/utils/measuredNearby.js';
import { limitMeteoSwissCandidates, type MeteoSwissCandidate } from '../../src/utils/meteoSwissObserved.js';
import { isNearElevation } from '../../src/utils/stationHistoryTable.js';

const NOW = Date.parse('2026-12-29T12:00:00Z');

/** Whether each user of the limit takes a station at `station` metres for a point at `point` metres. */
const USERS: Array<[string, (station: number, point: number) => boolean]> = [
  ['station history (Germany, Austria, Belgium, Czechia, Finland)', isNearElevation],
  ['station history (Switzerland)', (station, point) => {
    const candidate = { station: { code: 'AAA', elevationM: station }, distanceKm: 1 } as unknown as MeteoSwissCandidate;
    return limitMeteoSwissCandidates([candidate], point).length === 1;
  }],
  ['current readings, the choice', (station, point) => {
    const reading = {
      stationId: '1', name: 'Made', latitude: 50, longitude: 10, elevationM: station, observedAtMs: NOW, temperatureC: 5
    } as StationReading;
    return selectMeasuredReading([reading], 50, 10, point, NOW) !== null;
  }],
  ['current readings, the shortlist', (station, point) => {
    const listed = { stationId: '1', name: 'Made', latitude: 50, longitude: 10, elevationM: station } as StationInfo;
    return nearestStations([listed], 50, 10, point, 1).length === 1;
  }]
];

describe.each(USERS)('200 m, %s', (_name, takes) => {
  it('takes 300.6 m against 100.6 m, either way', () => {
    expect(Math.abs(300.6 - 100.6)).toBeGreaterThan(200);
    expect(takes(300.6, 100.6)).toBe(true);
    expect(takes(100.6, 300.6)).toBe(true);
  });

  it('takes every pair of tenths that is exactly 200 m apart, and none that is 200.1 m apart', () => {
    const wrong: number[] = [];
    for (let tenths = 1; tenths <= 25_000; tenths += 7) {
      const low = tenths / 10;
      if (!takes((tenths + 2_000) / 10, low) || takes((tenths + 2_001) / 10, low)) wrong.push(low);
    }
    expect(wrong).toEqual([]);
  });

  it('leaves 200.01 m out', () => {
    expect(takes(300.61, 100.6)).toBe(false);
  });
});

it('a height that is no number is never near', () => {
  expect([isWithinElevationLimit(NaN, 1, 200), isWithinElevationLimit(1, NaN, 200), isWithinElevationLimit(Infinity, 1, 200)]).toEqual([false, false, false]);
});
