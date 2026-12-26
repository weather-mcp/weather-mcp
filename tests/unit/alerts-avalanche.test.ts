/**
 * get_alerts in mainland Norway and Svalbard with NVE's avalanche danger (plan-avalanche-warnings D1, D4, D9 to D12).
 *
 * Real handlers, the weather lists and NVE's service planted, NVE's rows recorded. The clock stands at 2026-12-26
 * 11:00 UTC. The answer without NVE's service is the measure: every line of it must still be there, in its order,
 * and no ✅ may be there that it lacks.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { AvalancheForecastError, type AvalancheForecast } from '../../src/services/avalancheForecast.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { MeteoAlarmRequestError, type MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { MetAlertsService } from '../../src/services/metAlerts.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { readDays, type AvalancheRegion } from '../../src/utils/avalancheForecast.js';
import { logger } from '../../src/utils/logger.js';
import { readMetAlerts } from '../../src/utils/metAlertsMatch.js';
import { DECEMBER, LONGYEARBYEN, OSLO, TROMSO, recordedNve, type NveRow } from '../helpers/avalancheFixture.js';
import { madeWarning, warningList, type ListFacts } from '../helpers/meteoAlarmAnswer.js';

interface Point { latitude: number; longitude: number }
type Avalanche = (latitude: number, longitude: number) => Promise<AvalancheForecast>;

const NOW = Date.parse('2026-12-26T11:00:00Z');
const DETAILS = ['summary', 'standard', 'full'];
const SECTION = '## Avalanche danger (NVE)\n\n';
const PLAIN = '✅ **No active weather alerts for Norway.**\n\n';
const RATED = 'ℹ️ **No active weather alert for Norway in the lists of MeteoAlarm and MET Norway.** For avalanche danger see below.\n\n';
const UNREAD =
  "ℹ️ **No active weather alert for Norway in the lists of MeteoAlarm and MET Norway. NVE's avalanche forecast could not be read, so this is not an all-clear.**\n\n";
const NVE_CREDIT = '*Avalanche danger: Varsler fra Snøskredvarslingen i Norge og www.varsom.no (NVE;';

const LAND: AvalancheRegion = { id: 3003, name: 'Nordenskiöld Land', type: 'A' };
const CITY: AvalancheRegion = { id: 3045, name: 'Oslo', type: 'B' };

const forecast = (region: AvalancheRegion, rows: NveRow[]): Avalanche => async () =>
  ({ state: 'region', region, days: readDays(rows, region.id, DECEMBER)! });
const levels = (...given: string[]): NveRow[] =>
  recordedNve().nordenskioldLand.map((row, at) => ({
    ...row, DangerLevel: given[at], DangerLevelName: null, RegId: given[at] === '0' ? 0 : 5
  }));
const failing = (error: unknown): Avalanche => async () => {
  throw error;
};

/** Every state of NVE's read, and what it does to a ✅. */
const STATES: Record<string, { read: Avalanche; allClear: 'keep' | 'rated' | 'unread' }> = {
  'level 1': { read: forecast(LAND, levels('1', '1', '0')), allClear: 'rated' },
  'level 2': { read: forecast(LAND, levels('2', '0', '0')), allClear: 'rated' },
  'level 3': { read: forecast(LAND, recordedNve().nordenskioldLand), allClear: 'rated' },
  'level 4': { read: forecast(LAND, levels('4', '4', '4')), allClear: 'rated' },
  'level 5': { read: forecast(LAND, levels('5', '5', '0')), allClear: 'rated' },
  'only the third day rated': { read: forecast(LAND, levels('0', '0', '1')), allClear: 'rated' },
  'today damaged, tomorrow rated': { read: forecast(LAND, levels('9', '2', '0')), allClear: 'rated' },
  'no rating where one is due': { read: forecast(LAND, levels('0', '0', '0')), allClear: 'keep' },
  'not rated daily': { read: forecast(CITY, recordedNve().oslo), allClear: 'keep' },
  'outside all regions': { read: async () => ({ state: 'outside' }), allClear: 'keep' },
  'a failure': { read: failing(new AvalancheForecastError('not available')), allClear: 'unread' },
  'a fault': { read: failing(new TypeError('x is not a function')), allClear: 'unread' },
  'today damaged': { read: forecast(LAND, levels('9', '0', '0')), allClear: 'unread' },
  'the third day damaged': { read: forecast(LAND, levels('0', '0', '9')), allClear: 'unread' },
  // Triage edit A: another region's row with no rating.
  'a zero row of another region': {
    read: forecast(CITY, recordedNve().oslo.map((row, at) => (at === 1 ? { ...row, RegionId: 3044 } : row))),
    allClear: 'unread'
  }
};

/** MET Norway's list, with a warning on each of the given points. */
const metList = (...points: Point[]): Pick<MetAlertsService, 'getWarnings'> => ({
  getWarnings: async () => readMetAlerts({
    lastChange: '2026-12-26T10:55:00+00:00',
    features: points.map(({ latitude: lat, longitude: lon }, at) => ({
      geometry: { type: 'Polygon', coordinates: [[[lon - 1, lat - 1], [lon + 1, lat - 1], [lon + 1, lat + 1], [lon - 1, lat + 1], [lon - 1, lat - 1]]] },
      properties: { id: `met.${at}`, title: `Gale ${at}`, eventAwarenessName: 'Gale', area: 'Coast', severity: 'Moderate', certainty: 'Likely', awareness_level: '2; yellow; Moderate', status: 'Actual', type: 'Alert' },
      when: { interval: ['2026-12-26T06:00:00+00:00', '2026-12-26T22:00:00+00:00'] }
    }))
  })!
});
const alarm = (count = 0, facts?: ListFacts): Pick<MeteoAlarmService, 'getWarnings'> => ({
  getWarnings: async () => warningList(Array.from({ length: count }, (_, at) => madeWarning({ identifier: `m${at}`, event: `Wind ${at}` })), facts)
});
const DOWN = new MeteoAlarmRequestError('MeteoAlarm API server error (status 503)', true);
const alarmDown: Pick<MeteoAlarmService, 'getWarnings'> = {
  getWarnings: async () => {
    throw DOWN;
  }
};

interface Asked {
  point?: Point;
  /** `null`: the lookup finds no country. */
  country?: string | null;
  meteoAlarm?: Pick<MeteoAlarmService, 'getWarnings'>;
  metAlerts?: Pick<MetAlertsService, 'getWarnings'> | null;
  avalanche?: Avalanche;
  args?: Record<string, unknown>;
}

async function ask({ point = OSLO, country = 'no', meteoAlarm = alarm(), metAlerts = metList(), avalanche, args = {} }: Asked): Promise<string> {
  const result = await handleGetAlerts(
    { ...point, ...args },
    {} as unknown as NOAAService,
    { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    meteoAlarm as MeteoAlarmService,
    undefined,
    { reverseCountry: async () => null } satisfies Pick<NominatimService, 'reverseCountry'>,
    undefined,
    undefined,
    undefined,
    country ?? undefined,
    undefined,
    metAlerts ?? undefined,
    avalanche && { getForecastAt: avalanche }
  );
  expect(result).not.toHaveProperty('isError');
  return result.content.map(({ text }) => text).join('');
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(async () => {
  vi.useRealTimers();
  await new Promise(resolve => setImmediate(resolve));
  process.off('unhandledRejection', onUnhandled);
  vi.restoreAllMocks();
  expect(unhandled).toEqual([]);
});

/** Whether the lines of `part` stand in `whole` in their order. */
function linesInOrder(part: string, whole: string): string[] {
  const lines = whole.split('\n');
  let from = 0;
  return part.split('\n').filter(line => {
    const at = lines.indexOf(line, from);
    if (at < 0) return true;
    from = at + 1;
    return false;
  });
}

const MAIN: Record<string, Asked> = {
  'an empty list': {},
  'an empty list, without the service of MET Norway': { metAlerts: null },
  'an empty list with an entry that could not be read': { meteoAlarm: alarm(0, { unreadableCount: 1 }) },
  'an empty short list': { meteoAlarm: alarm(0, { listUpdated: '2026-12-26T10:00:00Z' }) },
  "a warning in MET Norway's list only": { metAlerts: metList(OSLO) },
  'an unread list of MET Norway': { metAlerts: { getWarnings: async () => Promise.reject(new Error('down')) } },
  '25 warnings': { meteoAlarm: alarm(25) },
  "MeteoAlarm failed, MET Norway's list alone": { meteoAlarm: alarmDown, metAlerts: metList(TROMSO) },
  'Svalbard, an empty list': { point: LONGYEARBYEN },
  'Svalbard, a warning': { point: LONGYEARBYEN, metAlerts: metList(LONGYEARBYEN) }
};

describe.each(Object.entries(MAIN))('%s', (_, main) => {
  it.each(Object.entries(STATES))('%s: nothing of the answer is lost and no ✅ is new', async (_state, { read, allClear }) => {
    for (const detail of DETAILS) {
      const before = await ask({ ...main, args: { detail } });
      const after = await ask({ ...main, args: { detail }, avalanche: read });
      expect(after.split(SECTION)).toHaveLength(2);

      const hadCheck = before.includes('✅');
      expect(after.includes('✅')).toBe(hadCheck && allClear === 'keep');
      const lost = linesInOrder(before, after);
      expect(lost).toEqual(hadCheck && allClear !== 'keep' ? [PLAIN.trim()] : []);

      // The line above the headline, the section before the footer, and the credit after it.
      const [head, tail] = after.split(SECTION);
      expect(head.includes('**Avalanche danger (NVE), ')).toBe(allClear === 'rated');
      expect(tail.split('\n---\n')).toHaveLength(2);
      expect(tail.split('\n---\n')[1].includes(NVE_CREDIT)).toBe(
        !['outside all regions', 'a failure', 'a fault'].includes(_state)
      );
    }
  });
});

describe('the headline of an empty list', () => {
  it.each(Object.entries(STATES))('%s', async (_, { read, allClear }) => {
    for (const detail of DETAILS) {
      const text = await ask({ avalanche: read, args: { detail } });
      expect(text).toContain({ keep: PLAIN, rated: RATED, unread: UNREAD }[allClear]);
    }
  });

  it("names MeteoAlarm's list alone when no other was read", async () => {
    const one = await ask({ metAlerts: null, avalanche: STATES['level 1'].read });
    expect(one).toContain("ℹ️ **No active weather alert for Norway in MeteoAlarm's list.** For avalanche danger see below.\n\n");
    const other = await ask({ metAlerts: null, avalanche: STATES['a failure'].read });
    expect(other).toContain("in MeteoAlarm's list. NVE's avalanche forecast could not be read, so this is not an all-clear.**\n\n");
  });
});

describe('where it stands', () => {
  const read = STATES['level 3'].read;
  const TOP = '**Avalanche danger (NVE), Nordenskiöld Land:** today 3 Considerable, tomorrow 3 Considerable. Details below.\n\n';

  it('above the headline, below the notes, with 25 warnings', async () => {
    const text = await ask({ meteoAlarm: alarm(25), avalanche: read });
    expect(text).toContain(`${TOP}⚠️ **25 active warnings for Norway**\n\n`);
    expect(text.indexOf(SECTION)).toBeGreaterThan(text.lastIndexOf('**Wind '));
  });

  it("in the answer from MET Norway's list alone", async () => {
    const text = await ask({ meteoAlarm: alarmDown, metAlerts: metList(TROMSO), avalanche: read });
    expect(text).toContain("⚠️ **MeteoAlarm's list for Norway could not be read");
    expect(text).toContain(`${TOP}ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n`);
    expect(text).toMatch(/warnings\/\*\n\n---\n\*Data source: MET Norway.*\n\*Avalanche danger: .*\*\n$/);
  });

  it('in Svalbard', async () => {
    const text = await ask({ point: LONGYEARBYEN, avalanche: read });
    expect(text).toContain(`${TOP}ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n${SECTION}**Region:** Nord`);
    expect(text).toMatch(/warnings\/\*\n\n---\n\*Data source: MET Norway.*\n\*Avalanche danger: .*\*\n$/);
  });
});

describe('who gets it', () => {
  const spied = (): ReturnType<typeof vi.fn<Avalanche>> => vi.fn<Avalanche>(STATES['level 3'].read);

  it.each<[string, Point, string | null]>([
    ['Oslo', OSLO, 'no'],
    ['Tromsø', TROMSO, 'NO'],
    ['Longyearbyen', LONGYEARBYEN, 'no'],
    ['Longyearbyen', LONGYEARBYEN, 'sj'],
    ['Longyearbyen', LONGYEARBYEN, null]
  ])('%s %j with the country %s: asked once', async (_, point, country) => {
    const avalanche = spied();
    expect(await ask({ point, country, avalanche })).toContain(SECTION);
    expect(avalanche.mock.calls).toEqual([[point.latitude, point.longitude]]);
  });

  it.each<[string, Point, string | null]>([
    ['Stockholm', { latitude: 59.33, longitude: 18.07 }, 'se'],
    ['London', { latitude: 51.51, longitude: -0.13 }, 'gb'],
    ['a Swedish point inside the box of Norway', { latitude: 67.86, longitude: 20.23 }, 'se'],
    ['Jan Mayen', { latitude: 70.98, longitude: -8.5 }, 'no'],
    ['Jan Mayen', { latitude: 70.98, longitude: -8.5 }, null],
    ['Bouvet Island', { latitude: -54.42, longitude: 3.36 }, 'no'],
    ['Bouvet Island', { latitude: -54.42, longitude: 3.36 }, 'bv'],
    ['the sea off Lindesnes', { latitude: 57.5, longitude: 7 }, null]
  ])('%s %j with the country %s: not asked, and the same answer', async (_, point, country) => {
    const avalanche = spied();
    const text = await ask({ point, country, avalanche });
    expect(avalanche).not.toHaveBeenCalled();
    expect(text).toBe(await ask({ point, country }));
  });
});

describe('the wait', () => {
  const after = (ms: number, end: () => Promise<AvalancheForecast>): Avalanche => () =>
    new Promise((resolve, reject) => setTimeout(() => void end().then(resolve, reject), ms));

  it.each<[string, Asked]>([['mainland', {}], ['Svalbard', { point: LONGYEARBYEN }]])(
    '%s: 10 seconds from the start, then a stated line beside the whole weather answer',
    async (_, main) => {
      const pending = ask({ ...main, avalanche: after(10_100, async () => Promise.reject(new AvalancheForecastError('not available'))) });
      await vi.advanceTimersByTimeAsync(10_000);
      const text = await pending;
      expect(text).toContain("⚠️ **NVE's avalanche forecast could not be read (timed out), so a warning may be in force. This is not an all-clear.**");
      expect(warn.mock.calls).toEqual([['NVE avalanche forecast not ready in time', { service: 'NVE', limitMs: 10_000 }]]);
      // The late rejection is handled (`afterEach`).
      await vi.advanceTimersByTimeAsync(200);
    }
  );

  it('an answer after 9.9 seconds is shown, and the weather list does not add to the wait', async () => {
    const late = <T>(value: T): Promise<T> => new Promise(resolve => setTimeout(() => resolve(value), 9_000));
    const slow = metList();
    const pending = Promise.all([
      ask({ meteoAlarm: { getWarnings: () => late(warningList([])) }, avalanche: after(9_900, () => STATES['level 3'].read(0, 0)) }),
      ask({
        point: LONGYEARBYEN,
        metAlerts: { getWarnings: async () => late(await slow.getWarnings()) },
        avalanche: after(9_900, () => STATES['level 3'].read(0, 0))
      })
    ]);
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(9_900);
    expect(settled).toBe(true);
    for (const text of await pending) {
      expect(text).toContain('**Today, 2026-12-26: 3 Considerable**');
    }
  });

  it('a fault of the program is logged by its class, a failure of the service not twice', async () => {
    await ask({ avalanche: STATES['a fault'].read });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('NVE avalanche forecast unavailable');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('not a function');
    await ask({ avalanche: STATES['a failure'].read });
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('a weather list that fails stays the error it is', () => {
  const HANGING: Avalanche = () => new Promise(() => undefined);
  const errorOf = (asked: Asked): Promise<string> =>
    ask(asked).then(text => `ANSWERED ${text}`, (error: unknown) => (error as Error).message);

  it.each<[string, Asked]>([
    ['MeteoAlarm, with a quiet list of MET Norway', { meteoAlarm: alarmDown }],
    ['MET Norway in Svalbard', { point: LONGYEARBYEN, metAlerts: { getWarnings: async () => Promise.reject(new Error('list down')) } }]
  ])('%s', async (_, main) => {
    const today = await errorOf(main);
    expect(today).not.toContain('ANSWERED');
    for (const avalanche of [HANGING, STATES['level 5'].read, STATES['a failure'].read]) {
      expect(await errorOf({ ...main, avalanche })).toBe(today);
    }
  });
});
