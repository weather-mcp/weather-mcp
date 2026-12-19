/**
 * MET Norway: a stored aggregate read after a local midnight drops the days
 * that have ended (`MetnoService.cutEnded`). The clock is injected through
 * `MetnoServiceConfig.now`; axios is stubbed as in `metno-service.test.ts`.
 *
 * Oslo is UTC+2 in September. The answer is built at 20:00Z (22:00 local on the
 * 11th), so 22:30Z is 00:30 local on the 12th.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args)
    }))
  }
}));

import { MetnoService } from '../../src/services/metno.js';
import { logger } from '../../src/utils/logger.js';
import type { MetnoForecastResponse, MetnoTimeseriesEntry } from '../../src/types/metno.js';

const HOUR_MS = 3_600_000;
const TZ = 'Europe/Oslo';
const BUILT = Date.parse('2026-09-11T20:00:00Z');
const AFTER_MIDNIGHT = Date.parse('2026-09-11T22:30:00Z'); // 00:30 on the 12th, still fresh
const STALE_AFTER_MIDNIGHT = Date.parse('2026-09-11T23:30:00Z'); // 01:30 on the 12th, past 3 h

/** Hourly entries, one per hour, each day with its own temperature so a wrong cut shows. */
function body(startIso = '2026-09-11T00:00:00Z', hours = 120): MetnoForecastResponse {
  const series: MetnoTimeseriesEntry[] = [];
  for (let h = 0; h <= hours; h++) {
    const dayIndex = Math.floor(h / 24);
    series.push({
      time: new Date(Date.parse(startIso) + h * HOUR_MS).toISOString().replace('.000Z', 'Z'),
      data: {
        instant: { details: { air_temperature: 10 + dayIndex * 5, wind_speed: 3, wind_from_direction: 200 } },
        ...(h < hours
          ? {
              next_1_hours: {
                summary: { symbol_code: 'clearsky_day' },
                details: { precipitation_amount: 0, probability_of_precipitation: 5, probability_of_thunder: 0 }
              }
            }
          : {})
      }
    });
  }
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [10.7522, 59.9139] },
    properties: { meta: { updated_at: startIso }, timeseries: series }
  };
}

function ok(data: MetnoForecastResponse = body()) {
  return Promise.resolve({
    status: 200,
    data,
    headers: { 'last-modified': 'Fri, 11 Sep 2026 20:00:00 GMT' }
  });
}
const notModified = () => Promise.resolve({ status: 304, data: '', headers: {} });

describe('MetnoService: days that ended since the aggregate was built', () => {
  beforeEach(() => {
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function make() {
    const at = { now: BUILT };
    const service = new MetnoService({ now: () => at.now });
    return { at, service, ask: () => service.getForecast(59.9139, 10.7522, TZ) };
  }

  it('drops yesterday from a held entry, recounts the complete days and sends no request', async () => {
    // Starts at local midnight, so the 11th is a complete day that the cut removes.
    mockGet.mockImplementation(() => ok(body('2026-09-10T22:00:00Z')));
    const { at, ask } = make();
    const first = await ask();
    expect(first.pastDaysDropped).toBeUndefined();
    expect(first.days[0]?.date).toBe('2026-09-11');
    expect(first.days[0]?.complete).toBe(true);

    at.now = AFTER_MIDNIGHT;
    const second = await ask();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(second.days.map(d => d.date)).toEqual(first.days.slice(1).map(d => d.date));
    expect(second.days[0]?.date).toBe('2026-09-12');
    expect(second.pastDaysDropped).toBe(1);
    expect(second.completeDayCount).toBe(second.days.filter(d => d.complete).length);
    expect(second.completeDayCount).toBe(first.completeDayCount - 1);
    // The stored entry stays whole: asking at the old time again sees the old days.
    at.now = BUILT;
    expect((await ask()).days).toHaveLength(first.days.length);
  });

  it('returns the same object when no midnight has passed', async () => {
    mockGet.mockImplementation(() => ok());
    const { at, ask } = make();
    const first = await ask();
    at.now = BUILT + HOUR_MS;
    expect(await ask()).toBe(first);
  });

  it('a 304 after midnight still drops yesterday, and so does a held read after it', async () => {
    mockGet.mockImplementationOnce(() => ok()).mockImplementationOnce(() => notModified());
    const { at, ask } = make();
    const first = await ask();

    at.now = STALE_AFTER_MIDNIGHT;
    const revalidated = await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(revalidated.days[0]?.date).toBe('2026-09-12');
    expect(revalidated.pastDaysDropped).toBe(1);
    expect(revalidated.days).toHaveLength(first.days.length - 1);

    at.now += HOUR_MS; // inside the new fresh window
    const held = await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(held.days[0]?.date).toBe('2026-09-12');
    expect(held.pastDaysDropped).toBe(1);
  });

  it('a new 200 after midnight starts a new builtAt, so nothing is dropped from it', async () => {
    mockGet
      .mockImplementationOnce(() => ok())
      .mockImplementationOnce(() => ok(body('2026-09-11T22:00:00Z')));
    const { at, ask } = make();
    await ask();

    at.now = STALE_AFTER_MIDNIGHT;
    const fresh = await ask();
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(fresh.pastDaysDropped).toBeUndefined();
    expect(fresh.days[0]?.date).toBe('2026-09-12');

    at.now += HOUR_MS;
    const held = await ask();
    expect(held.pastDaysDropped).toBeUndefined();
    expect(held.days[0]?.date).toBe('2026-09-12');
  });

  it('cuts with caching off, inside the hold', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { MetnoService: Fresh } = await import('../../src/services/metno.js');
    mockGet.mockImplementation(() => ok());
    const at = { now: BUILT };
    const service = new Fresh({ now: () => at.now });
    const ask = () => service.getForecast(59.9139, 10.7522, TZ);
    await ask();
    at.now = AFTER_MIDNIGHT;
    const second = await ask();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(second.days[0]?.date).toBe('2026-09-12');
    expect(second.pastDaysDropped).toBe(1);
  });

  it('returns the uncut aggregate, with no pastDaysDropped, when no day would be left', async () => {
    // A short answer; read three local midnights after building.
    mockGet.mockImplementation(() => ok(body('2026-09-11T00:00:00Z', 60)));
    const { at, ask } = make();
    const first = await ask();
    at.now = BUILT + 3 * 24 * HOUR_MS; // every stored day has ended
    mockGet.mockReset();
    mockGet.mockImplementation(() => notModified());
    const read = await ask();
    // The revalidation answered 304 on the held entry: its days all ended, so the whole aggregate is returned.
    expect(read.days).toEqual(first.days);
    expect(read.pastDaysDropped).toBeUndefined();
  });

  const dated = (data: MetnoForecastResponse, date: string) => () =>
    Promise.resolve({ status: 200, data, headers: { date, 'last-modified': 'Fri, 11 Sep 2026 20:00:00 GMT' } });
  // met.no sends whole hours, so an answer sent at 00:07 can start at 23:00 of the day before.
  const FROM_2300 = '2026-09-11T21:00:00Z';
  const SENT_0007 = 'Fri, 11 Sep 2026 22:07:00 GMT';

  it('an answer sent just after midnight that starts before it: no yesterday, fresh, held or after a 304', async () => {
    mockGet.mockImplementationOnce(dated(body(FROM_2300), SENT_0007)).mockImplementation(() => notModified());
    const { at, ask } = make();
    at.now = Date.parse('2026-09-11T22:07:01Z');
    const seen = [await ask()];
    at.now += HOUR_MS;
    seen.push(await ask());
    expect(mockGet).toHaveBeenCalledTimes(1);
    at.now += 3 * HOUR_MS;
    seen.push(await ask());
    expect(mockGet).toHaveBeenCalledTimes(2);
    for (const answer of seen) {
      expect(answer.days[0]?.date).toBe('2026-09-12');
      // It was not loaded before midnight, so nothing may say so.
      expect(answer).not.toHaveProperty('pastDaysDropped');
    }
  });

  it('an answer sent before midnight that starts after it keeps its first day', async () => {
    mockGet.mockImplementation(dated(body('2026-09-11T22:00:00Z'), 'Fri, 11 Sep 2026 21:50:00 GMT'));
    const { at, ask } = make();
    at.now = Date.parse('2026-09-11T21:50:01Z');
    const first = await ask();
    at.now = AFTER_MIDNIGHT;
    expect(await ask()).toBe(first);
    expect(first.days[0]?.date).toBe('2026-09-12');
  });

  it.each([-1, 1])('a clock here that is wrong by %i day removes no good day', async days => {
    mockGet.mockImplementation(dated(body('2026-09-10T22:00:00Z'), 'Fri, 11 Sep 2026 20:00:00 GMT'));
    const { at, ask } = make();
    at.now = BUILT + days * 24 * HOUR_MS;
    const first = await ask();
    expect(first.days[0]?.date).toBe('2026-09-11');
    at.now += 2.5 * HOUR_MS;
    const second = await ask();
    expect(second.days[0]?.date).toBe('2026-09-12');
    expect(second.pastDaysDropped).toBe(1);
  });
});
