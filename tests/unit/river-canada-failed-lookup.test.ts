/**
 * Inside the Canada box, a country lookup that fails or is too slow means that no Canadian gauge was asked. The answer
 * that comes from another source says so, once: the flood model (Calgary) and the NOAA list (Toronto, Detroit).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.WEATHER_DEFAULT_LOCATION = '';
});
/** The real lookup in every row, except the two that reject past its own `catch`. */
vi.mock('../../src/utils/locationResolver.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/utils/locationResolver.js')>();
  return { ...actual, resolveCountryCode: vi.fn(actual.resolveCountryCode) };
});

import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { resolveCountryCode } from '../../src/utils/locationResolver.js';
import { logger } from '../../src/utils/logger.js';
import type { QueueWaitObserver } from '../../src/services/nominatim.js';
import { textOf } from '../helpers/toolResult.js';

const CALGARY = { latitude: 51.05, longitude: -114.07 };
const TORONTO = { latitude: 43.65, longitude: -79.38 };
const DETROIT = { latitude: 42.33, longitude: -83.05 };
const MEMPHIS = { latitude: 35.15, longitude: -90.05 };
const ASK = 'For a place in Canada, call again with `source: "eccc"` to read the gauges of Environment and Climate Change Canada.*';
const MODEL_NOTE = `*Note: the country lookup gave no answer, so no measured river gauge was read for this point. ${ASK}`;
const LIST_NOTE = `*Note: the country lookup gave no answer, so this list has NOAA gauges only. ${ASK}`;
const DEADLINE_LOG = 'Canada-arm country lookup exceeded its deadline; routing with no country signal';
const LOOKUP_WARN = 'Reverse country lookup failed; falling back to coordinate routing';

type Lookup = (latitude: number, longitude: number, onQueueWait?: QueueWaitObserver) => Promise<string | null>;
interface Options { lookup?: Lookup; gauges?: boolean; saved?: string; args?: object }

/** `gauges`: one NOAA gauge about 1 km from the point. The model has no river. */
function call(point: typeof TORONTO, { lookup, gauges = true, saved, args = {} }: Options) {
  const gauge = {
    lid: 'TEST1', name: 'Test Gauge', latitude: point.latitude + 0.01, longitude: point.longitude,
    state: { abbreviation: 'MI', name: 'Michigan' },
    status: { observed: { primary: 3.1, secondary: 0, floodCategory: null, validTime: '2026-12-25T15:00:00Z' } }
  };
  const getStations = vi.fn().mockResolvedValue({ stations: [], truncated: false });
  const getRiverDischarge = vi.fn().mockResolvedValue(Array.from({ length: 9 }, () => ({
    ...point, utc_offset_seconds: 0, daily: { time: ['2026-12-25'], river_discharge: [null] }
  })));
  const place = { name: 'Saved', ...point, country_code: saved };
  const result = handleGetRiverConditions(
    saved ? { location_name: 'saved', ...args } : { ...point, ...args },
    {
      getNWPSGaugesInBoundingBox: vi.fn().mockResolvedValue(gauges ? [gauge] : []),
      getNWPSGauge: vi.fn().mockRejectedValue(new Error('no detail')),
      getNWPSStageFlow: vi.fn().mockRejectedValue(new Error('no series'))
    } as never,
    { get: () => place, getAll: () => ({ saved: place }) } as never,
    {} as never,
    { getRiverDischarge } as never,
    lookup ? ({ reverseCountry: lookup } as never) : undefined,
    {} as never,
    { getStations, getLatestReadings: vi.fn(async () => new Map()) } as never
  ).then(textOf);
  return { result, getStations, getRiverDischarge };
}

const count = (text: string, part: string): number => text.split(part).length - 1;
function expectNote(text: string, place: 'model' | 'list'): void {
  expect(count(text, 'country lookup')).toBe(1);
  if (place === 'model') {
    expect(text).toContain(`relative to recent history and the forecast ensemble.\n\n${MODEL_NOTE}\n\nℹ️ **No river data for this location**`);
  } else {
    expect(text).toContain(`miles)\n\n${LIST_NOTE}\n\n📊 **Found 1 river gauge**`);
  }
}

let info: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: new Date('2026-12-25T16:00:00Z') });
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  info.mockRestore();
  warn.mockRestore();
});
const logged = (spy: ReturnType<typeof vi.spyOn>, text: string): number =>
  spy.mock.calls.filter((c: unknown[]) => c[0] === text).length;

const ROUTES = [['Calgary', CALGARY, 'model'], ['Toronto', TORONTO, 'list'], ['Detroit', DETROIT, 'list']] as const;

describe.each(ROUTES)('%s: the note stands once, in its place', (_, point, place) => {
  it.each([['at once', undefined], ['behind a queue', 2_000]])('the lookup fails %s', async (__, wait) => {
    const { result, getStations } = call(point, {
      lookup: async (_lat, _lon, onQueueWait) => {
        if (wait) onQueueWait?.(wait);
        throw new Error('down');
      }
    });
    expectNote(await result, place);
    expect(getStations).not.toHaveBeenCalled();
    expect(logged(warn, LOOKUP_WARN)).toBe(1);
  });

  it.each([['at once', undefined], ['behind a queue', 2_000]])('the lookup rejects past its own catch %s', async (__, wait) => {
    vi.mocked(resolveCountryCode).mockImplementationOnce(async (_code, _lat, _lon, _service, onQueueWait) => {
      if (wait) onQueueWait?.(wait);
      throw new Error('unexpected');
    });
    expectNote(await call(point, { lookup: async () => 'ca' }).result, place);
  });

  it('the lookup passes 3 s with no queue', async () => {
    const { result } = call(point, { lookup: () => new Promise(() => undefined) });
    await vi.advanceTimersByTimeAsync(3_000);
    expectNote(await result, place);
    expect(logged(info, DEADLINE_LOG)).toBe(1);
  });

  it('a queue of 2 s reported after 1 s moves the end to 5 s, and a late failure changes nothing', async () => {
    let report: QueueWaitObserver | undefined;
    let fail: ((error: Error) => void) | undefined;
    let settled = false;
    const { result } = call(point, {
      lookup: (_lat, _lon, onQueueWait) => new Promise((_resolve, reject) => {
        report = onQueueWait;
        fail = reject;
      })
    });
    void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(1_000);
    report?.(2_000);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expectNote(await result, place);
    fail?.(new Error('late'));
    await vi.advanceTimersByTimeAsync(0);
    expect(logged(info, DEADLINE_LOG)).toBe(1);
    expect(logged(warn, LOOKUP_WARN)).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('no note', () => {
  const failing: Lookup = async () => {
    throw new Error('down');
  };
  it.each<[string, typeof TORONTO, Options]>([
    ['a lookup that finds no country, model', CALGARY, { lookup: async () => null }],
    ['a lookup that finds no country, NOAA list', TORONTO, { lookup: async () => null }],
    ['the lookup says us', DETROIT, { lookup: async () => 'us' }],
    ['the lookup says ca', TORONTO, { lookup: async () => 'ca' }],
    ['no lookup service, model', CALGARY, {}],
    ['no lookup service, NOAA list', TORONTO, {}],
    ['a saved us', DETROIT, { lookup: failing, saved: 'US' }],
    ['a saved ca', CALGARY, { lookup: failing, saved: 'CA' }],
    ['source noaa', TORONTO, { lookup: failing, args: { source: 'noaa' } }],
    ['source openmeteo', CALGARY, { lookup: failing, args: { source: 'openmeteo' } }],
    ['outside the box', MEMPHIS, { lookup: failing }]
  ])('%s', async (_, point, options) => {
    expect(await call(point, options).result).not.toContain('country lookup');
  });

  it('an empty NOAA list keeps its own text about the failed lookup', async () => {
    const text = await call(TORONTO, { lookup: failing, gauges: false }).result;
    expect(text).toContain('could not be confirmed as inside NWPS coverage');
    expect(text).not.toContain('gave no answer');
  });
});
