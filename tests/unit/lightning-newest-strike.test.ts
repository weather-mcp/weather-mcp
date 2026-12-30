/**
 * The strike list holds the nearest strikes. When it is cut and the newest strike is not in it, one
 * line says so: ten old strikes under `Recent Strikes` read like a storm that has passed.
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

let buffer: StrikeBuffer;
let added: number;

function strikes(count: number, km: (i: number) => number, minutes: (i: number) => number): void {
  for (let i = 0; i < count; i++) {
    added += 1;
    buffer.add(String(added), {
      latitude: HERE.latitude + km(i) / KM_PER_DEGREE,
      longitude: HERE.longitude,
      timestamp: new Date(NOW - minutes(i) * MINUTE)
    });
  }
}

/** The lines between the list's heading and its first strike. */
async function lead(detail: 'standard' | 'full' = 'standard'): Promise<string> {
  const response = await getLightningActivity({ ...HERE, radius: 100, timeWindow: 120 });
  const text = formatLightningActivityResponse(response, detail);
  expect(text).toContain('Safety Status: EXTREME');
  return text.split('## 🌩️ Recent Strikes\n')[1].split('### Strike 1\n')[0];
}

beforeEach(() => {
  buffer = new StrikeBuffer({ maxSize: 10_000, retentionMs: 120 * MINUTE });
  added = 0;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  service.getLightningStrikes.mockImplementation(async (lat: number, lon: number, radiusKm: number, minutes: number) =>
    buffer.query(lat, lon, radiusKm, minutes, NOW)
  );
  service.getCoverageStart.mockReturnValue(new Date(NOW - 120 * MINUTE));
  service.getFeedFailure.mockReturnValue(null);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the newest strike and the list of the nearest', () => {
  it('names the newest strike when only old ones are listed', async () => {
    strikes(10, i => 2 + i / 2, i => 100 + i);
    strikes(30, i => 7.5 + i / 20, i => 1 + i / 10);
    expect(await lead()).toBe(
      '\n*Nearest first. The newest of these 40 strikes is not listed: 1.0 minutes ago, 7.5 km away.*\n\n'
    );
  });

  it('follows the longer list of detail="full"', async () => {
    strikes(24, i => 2 + i / 10, () => 100);
    strikes(1, () => 5, () => 3);
    strikes(1, () => 6, () => 2);
    expect(await lead('full')).toContain('2.0 minutes ago, 6.0 km away');
    strikes(1, () => 4, () => 1);
    expect(await lead('full')).toBe('\n');
    expect(await lead()).toContain('1.0 minutes ago, 4.0 km away');
  });

  it('the longer list ends at the 25th strike', async () => {
    strikes(24, i => 2 + i / 10, () => 100);
    strikes(1, () => 5, () => 1);
    strikes(1, () => 6, () => 50);
    expect(await lead('full')).toBe('\n');
  });

  it('adds nothing when the list is whole', async () => {
    strikes(10, i => 2 + i, i => 100 - i);
    expect(await lead()).toBe('\n');
  });

  it('adds nothing when a listed strike is as new as any', async () => {
    strikes(1, () => 2, () => 1);
    strikes(20, i => 3 + i / 10, i => 1 + i);
    expect(await lead()).toBe('\n');
  });

  it('never prints a strike from ahead of the clock as a negative age', async () => {
    strikes(10, i => 2 + i / 10, () => 60);
    strikes(1, () => 7, () => -2);
    expect(await lead()).toContain('0.0 minutes ago, 7.0 km away');
  });
});
