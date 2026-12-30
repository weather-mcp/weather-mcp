/**
 * The strike rate of a place that was watched for a part of the window only. Divided by the whole window it is too
 * low just after a start. Whether a storm is active reads the same rate, and can only rise by it.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { StrikeBuffer } from '../../src/utils/strikeBuffer.js';

const service = vi.hoisted(() => ({
  getLightningStrikes: vi.fn(),
  getCoverageStart: vi.fn(),
  getFeedFailure: vi.fn()
}));
vi.mock('../../src/services/blitzortung.js', () => ({ blitzortungService: service }));

import { formatLightningActivityResponse, getLightningActivity } from '../../src/handlers/lightningHandler.js';

const NOW = Date.parse('2026-06-15T18:00:00.000Z');
const MINUTE = 60_000;
const HERE = { latitude: 47.6062, longitude: -122.3321 };
const KM_PER_DEGREE = (6371 * Math.PI) / 180;

/** Strikes 20 km away (or at the distance in `km`) at these minutes ago, in a place watched for `watched` minutes. */
async function ask(ages: number[], watched: number | null, timeWindow = 60, radius?: number, km: number[] = []) {
  const buffer = new StrikeBuffer({ maxSize: 10_000, retentionMs: 120 * MINUTE });
  ages.forEach((age, i) => buffer.add(String(i), {
    latitude: HERE.latitude + (km[i] ?? 20) / KM_PER_DEGREE, longitude: HERE.longitude, timestamp: new Date(NOW - age * MINUTE)
  }));
  service.getLightningStrikes.mockImplementation(async (lat: number, lon: number, radiusKm: number, minutes: number) =>
    buffer.query(lat, lon, radiusKm, minutes, NOW));
  service.getCoverageStart.mockReturnValue(watched === null ? null : new Date(NOW - watched * MINUTE));
  const response = await getLightningActivity({ ...HERE, timeWindow, ...(radius === undefined ? {} : { radius }) });
  const line = /\*\*Strike Rate:\*\* (.*)/.exec(formatLightningActivityResponse(response))?.[1];
  return { line, level: response.safety.level, active: response.safety.isActiveThunderstorm, outside: response.safety.activeOutsideRequest };
}
const many = (count: number, age: number): number[] => Array.from({ length: count }, () => age);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  service.getFeedFailure.mockReturnValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the strike rate', () => {
  it.each<[string, number[], number | null, string]>([
    ['watched whole', many(6, 30), 60, '0.10 strikes/minute'],
    ['watched longer than the window', many(6, 30), 90, '0.10 strikes/minute'],
    ['a part watched', many(6, 3), 5, '1.20 strikes/minute in the 5.0 minutes watched'],
    ['one minute', [0.5], 1, '1.00 strikes/minute in the 1.0 minutes watched'],
    ['less than one minute', [0.2], 0.5, 'at least 0.02 strikes/minute (over all 60 minutes, of which 0.5 were watched)'],
    ['no known start', many(6, 30), null, 'at least 0.10 strikes/minute (over all 60 minutes, of which 0.0 were watched)'],
    ['a gap, most strikes before it', [...many(30, 40), 2], 5, 'at least 0.52 strikes/minute (over all 60 minutes, of which 5.0 were watched)'],
    ['a gap, a strike before it is not counted in the minutes after it', [40, ...many(6, 2)], 5, '1.20 strikes/minute in the 5.0 minutes watched']
  ])('%s', async (_label, ages, watched, line) => {
    expect((await ask(ages, watched)).line).toBe(line);
  });
});

describe('an active storm', () => {
  // [strike ages, watched minutes, active before the cure, active now]
  it.each<[number[], number | null, boolean, boolean]>([
    [[0.2], 0.5, true, true],
    [[0.5], 1, true, true],
    [[9, 9], 9.5, true, true],
    [[10.5], 11, false, false],
    [[10.5, 10.5], 11, false, false],
    [many(5, 10.5), 11, false, false],
    [many(6, 10.5), 11, false, true],
    [many(7, 15), 15, false, false],
    [many(8, 15), 15, false, true],
    [many(20, 45), 5, false, false],
    [many(31, 45), 5, true, true],
    [many(31, 45), null, true, true],
    [many(30, 45), 60, false, false]
  ])('strikes %j, watched %s minutes: %s, now %s', async (ages, watched, before, now) => {
    const wasActive = ages.length / 60 > 0.5 || ages.some(age => age <= 10);
    expect(wasActive).toBe(before);
    expect(await ask(ages, watched)).toMatchObject({ active: now, level: 'elevated' });
  });

  it('reads the watched minutes for the strikes outside the request too', async () => {
    // One strike of six is inside the 10 km asked for. Over the whole hour neither rate passes 0.5; six in 11 minutes do.
    expect(await ask(many(6, 10.5), 11, 60, 10, [5])).toEqual({
      line: '0.09 strikes/minute in the 11.0 minutes watched', level: (await ask([10.5], 11, 60, 10, [5])).level, active: true, outside: true
    });
    expect((await ask([10.5], 11, 60, 10, [5])).active).toBe(false);
  });

  it('never ends by the cure, and one or two strikes never start it', async () => {
    for (const watched of [null, 0, 0.5, 1, 5, 10, 10.1, 12, 29, 45, 60]) {
      for (const count of [1, 2, 6, 16, 31]) {
        for (const age of [0, 5, 10, 10.05, 11, 28, 50]) {
          const before = count / 60 > 0.5 || age <= 10;
          const { active } = await ask(many(count, age), watched);
          if (before) expect(active).toBe(true);
          if (count <= 2) expect(active).toBe(before);
        }
      }
    }
  });
});
