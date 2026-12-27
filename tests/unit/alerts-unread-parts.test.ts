/**
 * The private note on an alerts answer that lacks a part (`unreadParts.ts`), which only `get_weather_summary`
 * reads. The note never shows in the answer: its keys and its text are the same with and without it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { MeteoAlarmRequestError } from '../../src/services/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';
import { unreadPartsOf, withUnreadParts } from '../../src/utils/unreadParts.js';
import { warningList } from '../helpers/meteoAlarmAnswer.js';

type Reads = Partial<Record<
  'meteoAlarm' | 'geoMet' | 'marine' | 'google' | 'national' | 'floods' | 'metAlerts' | 'avalanche' | 'landslides' | 'nveFloods',
  () => Promise<unknown>
>>;

const ok = (value: unknown) => async (): Promise<unknown> => value;
const down = async (): Promise<never> => {
  throw new Error('down');
};
const never = (): Promise<never> => new Promise(() => undefined);

const NVE_LIST = { warnings: [], unread: [], notCounted: [], trimmed: false };
const national = (more: Record<string, unknown> = {}): unknown => ({
  warnings: [], unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false, ...more
});
const outcomes = (more: Record<string, number>): unknown => ({ loaded: 1, unusable: 0, refused: 0, unreachable: 0, unsettled: 0, ...more });
const GOOGLE_ALERT = {
  regionCode: 'DO',
  alerts: [{ alertId: 'a', alertTitle: { text: 'Flood', languageCode: 'en' }, eventType: 'FLOOD', severity: 'SEVERE' }]
};

function ask(country: string | undefined, latitude: number, longitude: number, reads: Reads) {
  const service = (method: string, read: (() => Promise<unknown>) | undefined, more: object = {}): never =>
    (read ? { [method]: read, ...more } : undefined) as never;
  const store = { get: () => ({ name: 'Place', latitude, longitude, ...(country && { country_code: country }) }), getAll: () => ({}) };
  return handleGetAlerts(
    { location_name: 'place' }, { getAlerts: ok({ features: [] }) } as never, store as never, {} as never,
    service('getWarnings', reads.meteoAlarm),
    service('getAlerts', reads.geoMet ?? (reads.marine && ok([])), { getMarineZones: reads.marine }),
    undefined,
    service('getPublicAlerts', reads.google, { isKeyAvailable: () => true }),
    service('getWarnings', reads.national),
    undefined, undefined,
    service('getFloodWarnings', reads.floods),
    service('getWarnings', reads.metAlerts),
    service('getForecastAt', reads.avalanche),
    service('getWarnings', reads.landslides),
    service('getWarnings', reads.nveFloods)
  );
}

const BERGEN = ['no', 60.39, 5.32] as const;
const norway = (reads: Reads): Reads => ({
  meteoAlarm: ok(warningList([])),
  metAlerts: async () => ({ entries: [], trimmed: false, updated: new Date().toISOString() }),
  avalanche: ok({ state: 'outside' }),
  landslides: ok(NVE_LIST),
  nveFloods: ok(NVE_LIST),
  ...reads
});
const NORWAY_WARNING = {
  id: 'x', state: 'inForce', rings: [[[60, 5], [60, 6], [61, 6], [61, 5], [60, 5]]], outlineComplete: true, severity: 'Severe', colour: 'orange', event: 'Wind'
};

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('how many parts are noted', () => {
  it.each<{ name: string; at: readonly [string | undefined, number, number]; reads: Reads; count: number | undefined }>([
    { name: 'Norway, all read', at: BERGEN, reads: norway({}), count: undefined },
    { name: 'Norway, landslides failed', at: BERGEN, reads: norway({ landslides: down }), count: 1 },
    { name: 'Norway, one landslide message unread', at: BERGEN, reads: norway({ landslides: ok({ ...NVE_LIST, unread: [{ title: 't' }] }) }), count: 1 },
    { name: 'Norway, MET Norway and the avalanche danger failed', at: BERGEN, reads: norway({ metAlerts: down, avalanche: down }), count: 2 },
    {
      name: 'Norway, MeteoAlarm failed, MET Norway has a warning', at: BERGEN, count: 1,
      reads: norway({
        meteoAlarm: async () => { throw new MeteoAlarmRequestError('down', true); },
        metAlerts: async () => ({ entries: [NORWAY_WARNING], trimmed: false, updated: new Date().toISOString() })
      })
    },
    { name: 'Svalbard, avalanche danger failed', at: ['no', 78.22, 15.65], reads: norway({ avalanche: down }), count: 1 },
    { name: 'England, all read', at: ['gb', 51.5, -0.12], reads: { meteoAlarm: ok(warningList([])), floods: ok({ items: [], unreadable: 0 }) }, count: undefined },
    { name: 'England, flood warnings failed', at: ['gb', 51.5, -0.12], reads: { meteoAlarm: ok(warningList([])), floods: down }, count: 1 },
    { name: 'Qatar, all read', at: ['qa', 25.28, 51.53], reads: { national: ok(national()) }, count: undefined },
    { name: 'Qatar, one language failed', at: ['qa', 25.28, 51.53], reads: { national: ok(national({ unreadLanguages: ['Arabic'] })) }, count: 1 },
    {
      name: 'India, documents not reached', at: ['in', 28.6, 77.2], count: 3,
      reads: { national: ok(national({ unavailableCount: 3, documentOutcomes: outcomes({ unreachable: 2, unsettled: 1 }) })) }
    },
    {
      name: 'India, documents refused or kept back by the request limit', at: ['in', 28.6, 77.2], count: undefined,
      reads: { national: ok(national({ unavailableCount: 5, limitedCount: 2, documentOutcomes: outcomes({ unusable: 2, refused: 1, unreachable: 2 }) })) }
    },
    { name: 'Dominican Republic, its own list failed', at: ['do', 18.48, -69.93], reads: { national: down, google: ok(GOOGLE_ALERT) }, count: 1 },
    { name: 'Dominican Republic, Google failed', at: ['do', 18.48, -69.93], reads: { national: ok(national()), google: down }, count: 1 },
    { name: 'Canada, all read', at: ['ca', 44.65, -63.57], reads: { marine: ok([]) }, count: undefined },
    { name: 'Canada, marine warnings failed', at: ['ca', 44.65, -63.57], reads: { marine: down }, count: 1 },
    { name: 'the Beaufort Sea near Alaska, marine warnings failed', at: [undefined, 70.5, -135], reads: { marine: down }, count: 1 },
    { name: 'the Beaufort Sea, marine warnings failed', at: [undefined, 71.5, -135], reads: { marine: down }, count: 1 },
    { name: 'the Beaufort Sea with Google, marine warnings failed', at: [undefined, 71.5, -135], reads: { marine: down, google: ok({ alerts: [] }) }, count: 1 }
  ])('$name: $count', async ({ at, reads, count }) => {
    const answer = await ask(...at, reads);
    expect(unreadPartsOf(answer)?.count).toBe(count);
    expect(unreadPartsOf(answer)?.busyUntil).toBeUndefined();
    expect(Object.keys(answer)).toEqual(['content']);
    expect(JSON.stringify(answer)).not.toMatch(/busyUntil|unreadParts/);
  });
});

it('a part left at the end of its wait: noted with the end of its request', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const startedAt = performance.now();
  const pending = ask(...BERGEN, norway({ landslides: never }));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(unreadPartsOf(await pending)).toEqual({ count: 1, busyUntil: startedAt + CacheConfig.apiTimeoutMs });
});

it('a count of 0 notes nothing, and the answer is the same object', () => {
  const answer = {};
  expect(withUnreadParts(answer, { count: 0 })).toBe(answer);
  expect(unreadPartsOf(answer)).toBeUndefined();
});
