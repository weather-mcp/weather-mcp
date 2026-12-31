/**
 * get_alerts and get_weather_summary in Austria and Italy with the avalanche danger of its warning services (plan-avalanche-austria
 * D3, D4, D10 to D12). Real handlers and real outlines, the weather list and the services' files planted, the bulletins
 * recorded. The answer without the service is the measure: every line of it must still be there, in its order, and no ✅
 * may be there that it lacks.
 *
 * The dispatch cases stub the services at the prototype (G70), so no cache of one case can answer the next (G158).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'false';
  process.env.ENABLED_TOOLS = 'basic';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-regional-avalanche-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { MeteoAlarmRequestError, MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { RegionalAvalancheError, RegionalAvalancheService, type ReadAvalancheServiceId } from '../../src/services/regionalAvalanche.js';
import { logger } from '../../src/utils/logger.js';
import { readRegionalBulletin, type AvalancheServiceId, type RegionalBulletinList, type RegionalRead } from '../../src/utils/regionalAvalanche.js';
import { madeWarning, warningList, type ListFacts } from '../helpers/meteoAlarmAnswer.js';
import {
  APRIL,
  BOLZANO,
  CANAZEI,
  CORTINA,
  DECEMBER,
  DECEMBER_END,
  DECEMBER_START,
  GRAZ_HIGHLANDS,
  HOUR,
  ITALIAN_DAY,
  ITALY_EVENING,
  LECH,
  OBERGURGL,
  SALZBURG_TYROL,
  SOUTH_TYROL_TRENTINO,
  TARVISIO,
  TYROL_VORARLBERG,
  VIENNA,
  changedCaaml,
  friuli,
  recordedCaaml,
  withNext,
  withoutToday
} from '../helpers/regionalAvalancheFixture.js';

type Point = { latitude: number; longitude: number };
type Read = (service: AvalancheServiceId) => Promise<RegionalBulletinList>;
type Alarm = Pick<MeteoAlarmService, 'getWarnings'>;

const DAY = 24 * HOUR;
const DETAILS = ['summary', 'standard', 'full'];
const HEADING = '## Avalanche danger (';
const PLAIN = '✅ **No active weather alerts for Austria.**';
const NONE = "No active weather alert for Austria in MeteoAlarm's list.";
const RATED = `ℹ️ **${NONE}** For avalanche danger see below.\n\n`;
const without = (reason: string): string => `ℹ️ **${NONE} ${reason}, so this is not an all-clear.**\n\n`;
const UNREAD = without('The avalanche bulletin of the Avalanche Warning Service Tyrol could not be read');

const giving = (bodies: Partial<Record<AvalancheServiceId, unknown>>): Read => async service => {
  const list = readRegionalBulletin(bodies[service], service);
  if (!list) throw new Error(`${service} was not planted`);
  return list;
};
const tyrol = (body: unknown = recordedCaaml()): Read => giving({ 'AT-07': body });
const failing = (error: unknown): Read => async () => {
  throw error;
};
const withLevel = (mainValue: string): Read => tyrol(changedCaaml({ dangerRatings: [{ mainValue, validTimePeriod: 'all_day' }] }));

interface State {
  point?: Point;
  read: Read;
  now?: number;
  /** The headline of an empty list. */
  headline: string;
  credit?: false;
}
const STATES: Record<string, State> = {
  'level 1': { read: withLevel('low'), headline: RATED },
  'the recorded level': { read: tyrol(), headline: RATED },
  'level 5': { read: withLevel('very_high'), headline: RATED },
  'three levels in spring': { read: tyrol(recordedCaaml('tyrolApril')), now: APRIL, headline: RATED },
  'a level, over for an hour': { read: tyrol(), now: DECEMBER_END + HOUR, headline: RATED },
  'none for this region': { point: GRAZ_HIGHLANDS, read: giving({ 'AT-06': recordedCaaml('styria') }), headline: PLAIN },
  'none for this region, over for an hour': {
    point: GRAZ_HIGHLANDS, read: giving({ 'AT-06': recordedCaaml('styria') }), now: DECEMBER_END + HOUR,
    headline: without('The avalanche bulletin of the Avalanche Warning Service Styria is over')
  },
  'none for this region, not begun': {
    point: GRAZ_HIGHLANDS, read: giving({ 'AT-06': recordedCaaml('styria') }), now: DECEMBER_START - HOUR,
    headline: without('The avalanche bulletin of the Avalanche Warning Service Styria is not valid yet')
  },
  'no snow, over for an hour': {
    read: withLevel('no_snow'), now: DECEMBER_END + HOUR, headline: without('The avalanche bulletin of the Avalanche Warning Service Tyrol is over')
  },
  'over for 13 days': {
    read: tyrol(), now: DECEMBER_END + 13 * DAY, headline: without('The avalanche bulletin of the Avalanche Warning Service Tyrol is over')
  },
  'over for 15 days': { read: tyrol(), now: DECEMBER_END + 15 * DAY, headline: PLAIN },
  'outside all regions': { point: VIENNA, read: failing(new Error('asked')), headline: PLAIN, credit: false },
  'no snow': { read: withLevel('no_snow'), headline: PLAIN },
  Vorarlberg: {
    point: LECH, read: failing(new Error('asked')), headline: without("Vorarlberg's avalanche bulletin is not read here"), credit: false
  },
  'a failure': { read: failing(new RegionalAvalancheError('AT-07', 'not available')), headline: UNREAD, credit: false },
  'a fault': { read: failing(new TypeError('x is not a function')), headline: UNREAD, credit: false },
  'the region is damaged': { read: tyrol(changedCaaml({ dangerRatings: 'x' })), headline: UNREAD, credit: false }
};

const alarm = (count = 0, facts?: ListFacts): Alarm => ({
  getWarnings: async () => warningList(Array.from({ length: count }, (_, at) => madeWarning({ identifier: `m${at}`, event: `Wind ${at}` })), facts)
});
const DOWN = new MeteoAlarmRequestError('MeteoAlarm API server error (status 503)', true);
const alarmDown: Alarm = { getWarnings: async () => Promise.reject(DOWN) };

interface Asked {
  point?: Point;
  /** A saved place with this country code. */
  saved?: string;
  /** What the reverse lookup finds, when nothing is saved. */
  country?: string | null;
  meteoAlarm?: Alarm;
  read?: Read;
  detail?: string;
}

async function ask({ point = OBERGURGL, saved, country = 'at', meteoAlarm = alarm(), read, detail = 'standard' }: Asked): Promise<string> {
  const entry = { name: 'Place', ...point, country_code: saved, saved_at: 'x', updated_at: 'x' };
  const result = await handleGetAlerts(
    saved === undefined ? { ...point, detail } : { location_name: 'place', detail },
    { getAlerts: async () => Promise.reject(new Error('NOAA asked')) } as unknown as NOAAService,
    { get: () => entry, getAll: () => ({ place: entry }) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    meteoAlarm as MeteoAlarmService,
    undefined,
    { reverseCountry: async () => country },
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    read && { getBulletin: read }
  );
  expect(result).not.toHaveProperty('isError');
  return result.content.map(({ text }) => text).join('');
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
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

/** The lines of `part` that do not stand in `whole` in their order. */
function lostLines(part: string, whole: string): string[] {
  const lines = whole.split('\n');
  let from = 0;
  return part.split('\n').filter(line => {
    const at = lines.indexOf(line, from);
    if (at < 0) return true;
    from = at + 1;
    return false;
  });
}

const later = <T,>(ms: number, end: () => Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => setTimeout(() => void end().then(resolve, reject), ms));
const never: Read = () => new Promise(() => undefined);

describe('get_alerts', () => {
  beforeEach(() => void vi.useFakeTimers({ now: DECEMBER }));

  const MAIN: Record<string, Alarm> = {
    'an empty list': alarm(),
    'an empty list with an entry that could not be read': alarm(0, { unreadableCount: 1 }),
    'an empty short list': alarm(0, { listUpdated: '2026-12-27T17:00:00Z' }),
    'a warning': alarm(1),
    '25 warnings, one entry unreadable': alarm(25, { unreadableCount: 1 })
  };
  describe.each(Object.entries(MAIN))('%s', (_, meteoAlarm) => {
    it.each(Object.entries(STATES))('%s: nothing of the answer is lost and no ✅ is new', async (_state, { point, read, now = DECEMBER, headline, credit }) => {
      vi.setSystemTime(now);
      for (const detail of DETAILS) {
        const before = await ask({ point, meteoAlarm, detail });
        const after = await ask({ point, meteoAlarm, detail, read });
        const hadCheck = before.includes('✅');
        expect(after.includes('✅')).toBe(hadCheck && headline === PLAIN);
        expect(lostLines(before, after)).toEqual(hadCheck && headline !== PLAIN ? [PLAIN] : []);

        expect(after.split(HEADING)).toHaveLength(2);
        const [head, tail] = after.split(HEADING);
        expect(head.includes('**Avalanche danger (Tyrol), Gurgler Group:** ')).toBe(headline === RATED);
        expect(tail.split('\n---\n')).toHaveLength(2);
        expect(tail.split('\n---\n')[1].includes('*Avalanche danger: ')).toBe(credit !== false);
        if (headline !== RATED) expect(tail.split('\n---\n')[0]).toContain('This is not an all-clear.');
      }
    });
  });

  it.each(Object.entries(STATES))('the headline of an empty list, %s', async (_, { point, read, now = DECEMBER, headline }) => {
    vi.setSystemTime(now);
    for (const detail of DETAILS) {
      expect(await ask({ point, read, detail })).toContain(headline);
    }
  });

  it('has the level above the headline and the section after the warnings', async () => {
    const text = await ask({ meteoAlarm: alarm(2), read: tyrol() });
    expect(text).toMatch(/\*\*Avalanche danger \(Tyrol\), Gurgler Group:\*\* .*Details below\.\n\n⚠️ \*\*2 active warnings for Austria\*\*/);
    expect(text.indexOf(HEADING)).toBeGreaterThan(text.lastIndexOf('**Wind '));
  });

  it.each<[string, Asked]>([
    ['a lookup that finds "at"', { country: 'at' }],
    ['a saved place with "AT"', { saved: 'AT' }],
    ['a saved place with " at "', { saved: ' at ' }]
  ])('asks Tyrol alone, once and without a place, for %s', async (_, asked) => {
    const read = vi.fn<Read>(tyrol());
    expect(await ask({ ...asked, read })).toContain(`${HEADING}Avalanche Warning Service Tyrol)\n\n`);
    expect(read.mock.calls).toEqual([['AT-07']]);
  });

  it('asks both services on the edge of Salzburg and Tyrol, and not Vorarlberg on its edge', async () => {
    const read = vi.fn<Read>(giving({ 'AT-05': recordedCaaml('salzburg'), 'AT-07': recordedCaaml() }));
    const text = await ask({ point: SALZBURG_TYROL, read });
    expect(read.mock.calls.flat().sort()).toEqual(['AT-05', 'AT-07']);
    expect(text.match(/^\*Avalanche danger: .*$/gm)).toHaveLength(2);
    read.mockClear();
    expect(await ask({ point: TYROL_VORARLBERG, read })).toContain('the danger may be higher');
    expect(read.mock.calls).toEqual([['AT-07']]);
  });

  it.each<[string, Point]>([['Vienna', VIENNA], ['Lech', LECH]])('asks nobody for %s, which has its line', async (_, point) => {
    const read = vi.fn<Read>(tyrol());
    expect(await ask({ point, read })).toContain(HEADING);
    expect(read).not.toHaveBeenCalled();
  });

  it.each<[string, Point, string | null]>([
    ['Davos', { latitude: 46.8, longitude: 9.84 }, 'ch'],
    ['Oslo', { latitude: 59.91, longitude: 10.75 }, 'no'],
    ['Munich', { latitude: 48.14, longitude: 11.58 }, 'de'],
    ['Vaduz', { latitude: 47.14, longitude: 9.52 }, 'li'],
    ['Obergurgl with no country', OBERGURGL, null]
  ])('does not ask for %s, and the answer is the same', async (_, point, country) => {
    const read = vi.fn<Read>(tyrol());
    const text = await ask({ point, country, read });
    expect(read).not.toHaveBeenCalled();
    expect(text).toBe(await ask({ point, country }));
  });

  it.each<[string, Point, string[], string]>([
    ['Canazei', CANAZEI, ['IT-32-TN'], 'Trentino'],
    ['Bolzano', BOLZANO, ['IT-32-BZ'], 'South Tyrol'],
    ['the corner that both provinces share', SOUTH_TYROL_TRENTINO, ['IT-32-BZ', 'IT-32-TN'], 'Trentino']
  ])('asks the service of the province in Italy, for %s', async (_, point, services, area) => {
    const read = vi.fn<Read>(giving({ 'IT-32-BZ': recordedCaaml('southTyrol'), 'IT-32-TN': recordedCaaml('trentino') }));
    const text = await ask({ point, country: 'it', read });
    expect(read.mock.calls.flat().sort()).toEqual(services);
    expect(text).toContain(`${HEADING}Avalanche Warning Service ${area})\n\n`);
    expect(text).toContain("ℹ️ **No active weather alert for Italy in MeteoAlarm's list.** For avalanche danger see below.\n\n");
    expect(text).not.toContain('✅');
  });

  it('asks three services on the corner of three areas', async () => {
    const read = vi.fn<Read>(giving({ 'IT-32-BZ': recordedCaaml('southTyrol'), 'IT-32-TN': recordedCaaml('trentino') }));
    const text = await ask({ point: { latitude: 46.5088, longitude: 11.8281 }, country: 'it', read });
    expect(read.mock.calls.flat().sort()).toEqual(['IT-32-BZ', 'IT-32-TN', 'IT-34']);
    // Veneto was not planted, so it counts as failed.
    expect(text).toContain('the danger may be higher');
    expect(text).not.toContain('✅');
  });

  it.each<[string, Point, string[]]>([
    ["Cortina d'Ampezzo", { latitude: 46.537, longitude: 12.137 }, ['IT-34']],
    ['a place 0.3 km outside both provinces', { latitude: 46.5088, longitude: 11.832 }, ['IT-34']],
    ['a place 0.4 km outside Trentino', { latitude: 46.1889, longitude: 11.9674 }, ['IT-34']],
    ['the Tonale Pass', { latitude: 46.258, longitude: 10.58 }, ['IT-25', 'IT-32-TN']],
    ['Tarvisio', { latitude: 46.505, longitude: 13.579 }, ['IT-36']]
  ])('asks AINEVA for %s, and a failure takes the ✅ away', async (_, point, services) => {
    const read = vi.fn<Read>(async service => { throw new RegionalAvalancheError(service as ReadAvalancheServiceId, 'not available'); });
    const text = await ask({ point, country: 'it', read });
    expect(read.mock.calls.flat().sort()).toEqual(services);
    expect(text).toContain('could not be read');
    expect(text).not.toContain('✅');
  });

  it.each<[string, Point]>([
    ['Rome', { latitude: 41.89, longitude: 12.49 }],
    ['Aosta', { latitude: 45.737, longitude: 7.32 }],
    ['Bolognola in Marche', { latitude: 42.993, longitude: 13.227 }],
    ['Obergurgl as Italy', OBERGURGL]
  ])('asks nobody for %s in Italy, and only the line on the services is new', async (_, point) => {
    for (const meteoAlarm of [alarm(), alarm(2)]) {
      const read = vi.fn<Read>(failing(new Error('asked')));
      const before = await ask({ point, country: 'it', meteoAlarm });
      const text = await ask({ point, country: 'it', meteoAlarm, read });
      expect(read).not.toHaveBeenCalled();
      expect(lostLines(before, text)).toEqual([]);
      expect(text.includes('✅')).toBe(before.includes('✅'));
      expect(before).not.toContain('valanche');
      expect(text.split('valanche')).toHaveLength(3);
      expect(text).toContain(`${HEADING}Italy)\n\nℹ️ **This point is outside all regions `);
    }
  });

  it.each<[string, Alarm]>([
    ['MeteoAlarm answers at once', alarm()],
    ['MeteoAlarm needs 5 seconds', { getWarnings: () => later(5_000, async () => warningList([])) }]
  ])('waits until 6 seconds from the start, when %s', async (_, meteoAlarm) => {
    let text: string | undefined;
    const pending = ask({ meteoAlarm, read: () => later(6_100, failing(new RegionalAvalancheError('AT-07', 'not available')) as () => Promise<RegionalBulletinList>) })
      .then(answer => { text = answer; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(text).toContain('⚠️ **The avalanche bulletin of the Avalanche Warning Service Tyrol could not be read (timed out), so a warning may be in force.');
    expect(warn.mock.calls).toEqual([
      ['Regional avalanche bulletin not ready in time', { service: 'AT-07', limitMs: 6_000 }]
    ]);
    await vi.advanceTimersByTimeAsync(200);
  });

  it('shows the level of one service at 6 seconds, when the other one of an edge does not answer', async () => {
    const salzburg = giving({ 'AT-05': recordedCaaml('salzburg') });
    let text: string | undefined;
    const pending = ask({ point: SALZBURG_TYROL, read: service => (service === 'AT-05' ? salzburg(service) : never(service)) })
      .then(answer => { text = answer; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(text).toContain('**Avalanche danger (Salzburg), ');
    expect(text).toContain('*Another level for this place could not be read, so the danger may be higher.*');
    expect(text).not.toContain('✅');
  });

  it('tests the validity at the clock after the last wait', async () => {
    vi.setSystemTime(DECEMBER_END - 2_000);
    const pending = ask({ meteoAlarm: { getWarnings: () => later(4_000, async () => warningList([])) }, read: tyrol() });
    await vi.advanceTimersByTimeAsync(4_000);
    const text = await pending;
    expect(text).toContain('valid until 2026-12-28 5:00 PM local time (see the note below). Details below.');
    expect(text).toContain('**Danger level: ');
  });

  it('logs a fault of the program by its class, and a failure of the service not twice', async () => {
    await ask({ read: STATES['a failure'].read });
    expect(warn).not.toHaveBeenCalled();
    await ask({ read: STATES['a fault'].read });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('Regional avalanche bulletin unavailable');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('not a function');
  });

  it('is the error of MeteoAlarm at once, whatever the service does', async () => {
    const failure = (read?: Read): Promise<string> =>
      ask({ meteoAlarm: alarmDown, read }).then(text => `ANSWERED ${text}`, (error: unknown) => (error as Error).message);
    const today = await failure();
    expect(today).toContain('MeteoAlarm API server error (status 503). This is not an all-clear.');
    for (const read of [tyrol(), STATES['a failure'].read, () => later(5_000, STATES['a failure'].read as () => Promise<RegionalBulletinList>)]) {
      // No timer is advanced: a wait for the service would hang here.
      expect(await failure(read)).toBe(today);
    }
    await vi.advanceTimersByTimeAsync(5_000);
  });
});

describe('the edge of Salzburg and Tyrol, with a higher level that is not in force', () => {
  const rows = (clock: 'over' | 'not begun'): Read => {
    const from = clock === 'over' ? DECEMBER_START - DAY : DECEMBER + HOUR;
    const validTime = { startTime: new Date(from).toISOString(), endTime: new Date(from + DAY).toISOString() };
    return giving({
      'AT-05': changedCaaml({ validTime, dangerRatings: [{ mainValue: 'high', validTimePeriod: 'all_day' }] }, 'AT-05-21', 'salzburg'),
      'AT-07': changedCaaml({ dangerRatings: [{ mainValue: 'moderate', validTimePeriod: 'all_day' }] }, 'AT-07-06')
    });
  };
  const EDGE_TEXTS = [
    ['over', 'had 4 High until 2026-12-27 5:00 PM, no longer valid. Details below.', 'ended on 2026-12-27 5:00 PM local time'],
    ['not begun', 'has 4 High from 2026-12-27 8:00 PM. Details below.', 'is valid from 2026-12-27 8:00 PM local time']
  ] as const;
  const check = (text: string, top: string, line: string): void => {
    expect(text).toContain(`:** 2 Moderate, valid until 2026-12-28 5:00 PM local time; Chiemgau Alps South, at the edge too, ${top}`);
    expect(text).toContain('**Danger level: 2 Moderate**');
    expect(text).toContain(`Chiemgau Alps South (Salzburg), whose bulletin has 4 High. By this computer's clock that bulletin ${line}`);
    expect(text).not.toContain('✅');
  };

  it.each(EDGE_TEXTS)('%s: get_alerts has both levels and no ✅', async (clock, top, line) => {
    vi.useFakeTimers({ now: DECEMBER });
    for (const detail of DETAILS) {
      const text = await ask({ point: SALZBURG_TYROL, detail, read: rows(clock) });
      check(text, top, line);
      expect(text).toContain(RATED);
    }
  });

  it.each(EDGE_TEXTS)('%s: both tools have the same section through the dispatch', async (clock, top, line) => {
    vi.useFakeTimers({ toFake: ['Date'], now: DECEMBER });
    vi.spyOn(MeteoAlarmService.prototype, 'getWarnings').mockResolvedValue(warningList([]));
    vi.spyOn(RegionalAvalancheService.prototype, 'getBulletin').mockImplementation(rows(clock));
    const directory = mkdtempSync(join(tmpdir(), 'weather-mcp-avalanche-edge-'));
    const file = join(directory, 'locations.json');
    writeFileSync(file, JSON.stringify({ edge: { name: 'Edge', ...SALZBURG_TYROL, country_code: 'AT', saved_at: 'x', updated_at: 'x' } }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(file) }).connect(serverTransport);
    const client = new Client({ name: 'avalanche-edge-test', version: '0.0.0' });
    await client.connect(clientTransport);
    try {
      const sections: string[] = [];
      for (const [name, args] of [['get_alerts', { detail: 'summary' }], ['get_weather_summary', { detail: 'summary', include: ['alerts'] }]] as const) {
        const result = await client.callTool({ name, arguments: { location_name: 'edge', ...args } });
        expect(result.isError).toBeUndefined();
        const { text } = (result.content as Array<{ text: string }>)[0];
        check(text, top, line);
        sections.push(text.split(HEADING)[1].split('\n---\n')[0].trim());
      }
      expect(sections[1]).toBe(sections[0]);
    } finally {
      await client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('get_alerts in Italy, over the states of both files of AINEVA', () => {
  beforeEach(() => void vi.useFakeTimers({ now: ITALY_EVENING }));

  type File = ReturnType<typeof friuli>;
  const NO_WARNING = '✅ **No active weather alerts for Italy.**';
  const LEVEL_BELOW = 'For avalanche danger see below.';
  const level = (mainValue: string) => ({ dangerRatings: [{ mainValue, validTimePeriod: 'all_day' }] });
  const nextDay = Date.parse(ITALIAN_DAY.next.startTime);
  const endOfNext = Date.parse(ITALIAN_DAY.next.endTime);
  const reading = (read: RegionalRead | { ok: false }): Read => async service => {
    if (!read.ok) throw new RegionalAvalancheError(service as ReadAvalancheServiceId, 'not available');
    return read.value;
  };
  const alone = (body: File): Read => async service => readRegionalBulletin(body, service)!;
  const pair = (today: File, next: File): Read => reading(withNext('IT-36', today, next));
  const lone = (next: File): Read => reading(withoutToday('IT-36', next));

  /** `check`: whether the ✅ of an empty list may stay. */
  const ROWS: Array<{ name: string; read: Read; now?: number; check: boolean; level?: true }> = [
    { name: 'latest in force, with a level', read: alone(friuli('today', level('low'))), check: false, level: true },
    { name: 'latest in force, without the region', read: alone(friuli('today')), check: true },
    { name: 'latest in force, damaged for the region', read: alone(friuli('today', level('?'))), check: false },
    { name: 'latest failed', read: reading({ ok: false }), check: false },
    { name: 'latest over for an hour, without the region', read: alone(friuli('next')), now: endOfNext + HOUR, check: false },
    { name: 'latest over for an hour, with a level', read: alone(friuli('next', level('high'))), now: endOfNext + HOUR, check: false, level: true },
    { name: 'latest over for 15 days, with a level', read: alone(friuli('next', level('high'))), now: endOfNext + 15 * DAY, check: true },
    ...(['?', 'no_snow', 'moderate', 'absent'] as const).flatMap(next => {
      const body = friuli('next', next === 'absent' ? 'absent' : level(next));
      const certain = next === 'no_snow' || next === 'absent';
      return [
        { name: `today a level, next ${next}`, read: pair(friuli('today', level('low')), body), check: false, level: true as const },
        { name: `today without the region, next ${next}`, read: pair(friuli('today'), body), check: certain, ...(next === 'moderate' && { level: true as const }) },
        { name: `today damaged, next ${next}`, read: pair(friuli('today', level('?')), body), check: false },
        { name: `today a word, next ${next}`, read: pair(friuli('today', level('no_snow')), body), check: certain, ...(next === 'moderate' && { level: true as const }) },
        { name: `today unread, next ${next}`, read: lone(body), check: false, ...(next === 'moderate' && { level: true as const }) },
        { name: `midnight has passed, next ${next}`, read: pair(friuli('today', level('high')), body), now: nextDay, check: certain, ...(next === 'moderate' && { level: true as const }) }
      ];
    })
  ];

  it.each(ROWS)('$name: nothing of the answer is lost, and a ✅ stays only when it may', async ({ read, now = ITALY_EVENING, check, level: hasLevel = false }) => {
    vi.setSystemTime(now);
    for (const meteoAlarm of [alarm(), alarm(1), alarm(0, { unreadableCount: 1 })]) {
      for (const detail of DETAILS) {
        const place = { point: TARVISIO, country: 'it', meteoAlarm, detail };
        const before = await ask(place);
        const after = await ask({ ...place, read });
        const hadCheck = before.includes('✅');
        expect(after.includes('✅')).toBe(hadCheck && check);
        expect(lostLines(before, after)).toEqual(hadCheck && !check ? [NO_WARNING] : []);
        if (hadCheck) expect(after.includes(LEVEL_BELOW)).toBe(hasLevel);
        expect(after.split(HEADING)).toHaveLength(2);
      }
    }
  });

  it("has a ✅ in no answer for Cortina with today's file unread, and the next level is no reason for one", async () => {
    for (const read of [withNext('IT-34', recordedCaaml('venetoDecember28'), recordedCaaml('venetoLatest')), withoutToday('IT-34', recordedCaaml('venetoLatest'))]) {
      const text = await ask({ point: CORTINA, country: 'it', read: reading(read) });
      expect(text).toContain(`ℹ️ **No active weather alert for Italy in MeteoAlarm's list.** ${LEVEL_BELOW}\n\n`);
      expect(text).not.toContain('✅');
    }
  });

  describe('the Tonale Pass, on the edge of Lombardy and Trentino', () => {
    const TONALE = { latitude: 46.258, longitude: 10.58 };
    // Trentino's file runs from 17:00 to 17:00.
    const row = (ids: string[], mainValue: string, validTime: object): File =>
      ({ bulletins: [{ validTime, regions: ids.map(regionID => ({ regionID })), ...level(mainValue) }] });
    const trentino = (mainValue: string) => row(['IT-32-TN-19'], mainValue, { startTime: '2026-12-28T16:00:00Z', endTime: '2026-12-29T16:00:00Z' });
    const lombardy = (day: 'today' | 'next', mainValue: string) => row(['IT-25-BS-01', 'IT-25-SO-03'], mainValue, ITALIAN_DAY[day]);
    const states: Record<string, Read> = {
      'both files': reading(withNext('IT-25', lombardy('today', 'low'), lombardy('next', 'low'))),
      'the next one alone': reading(withoutToday('IT-25', lombardy('next', 'low'))),
      'today damaged': reading(withNext('IT-25', lombardy('today', '?'), lombardy('next', 'low'))),
      'the next one damaged': reading(withNext('IT-25', lombardy('today', 'low'), lombardy('next', '?'))),
      'a failure': reading({ ok: false })
    };
    it.each(Object.entries(states))("with %s of Lombardy: Trentino's higher level is there, and a least one when Lombardy's is not known", async (name, read) => {
      const text = await ask({
        point: TONALE, country: 'it', detail: 'summary',
        read: service => (service === 'IT-25' ? read(service) : alone(trentino('considerable'))(service))
      });
      expect(text).toContain('**Avalanche danger (Trentino), ');
      expect(text).toContain('**Danger level: 3 Considerable**');
      expect(text.includes('*Another level for this place could not be read, so the danger may be higher.*')).toBe(
        name !== 'both files' && name !== 'the next one damaged'
      );
      expect(text).not.toContain('✅');
    });

    it("has Lombardy's level, and a least one, when Trentino's is not read", async () => {
      const text = await ask({
        point: TONALE, country: 'it', detail: 'summary',
        read: service => (service === 'IT-25' ? states['both files'](service) : reading({ ok: false })(service))
      });
      expect(text).toContain('1 Low (another level could not be read, so the danger may be higher), valid until 2026-12-29 12:00 AM');
      expect(text).toContain('from then 1 Low (another level could not be read, so the danger may be higher)');
    });
  });
});

describe('through the dispatch', () => {
  let directory: string;
  let client: Client;
  let bulletin: MockInstance<RegionalAvalancheService['getBulletin']>;
  let meteoAlarm: MockInstance<MeteoAlarmService['getWarnings']>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: DECEMBER });
    meteoAlarm = vi.spyOn(MeteoAlarmService.prototype, 'getWarnings').mockResolvedValue(warningList([]));
    bulletin = vi.spyOn(RegionalAvalancheService.prototype, 'getBulletin').mockImplementation(tyrol());
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockRejectedValue(new Error('not asked here'));
    directory = mkdtempSync(join(tmpdir(), 'weather-mcp-regional-avalanche-'));
    const file = join(directory, 'locations.json');
    writeFileSync(file, JSON.stringify({ hut: { name: 'Obergurgl', ...OBERGURGL, country_code: 'AT', saved_at: 'x', updated_at: 'x' } }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(file) }).connect(serverTransport);
    client = new Client({ name: 'alerts-regional-avalanche-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: { location_name: 'hut', ...args } });
    return { isError: result.isError, text: (result.content as Array<{ text: string }>)[0].text };
  };
  const sectionOf = (text: string): string => {
    expect(text.split(HEADING)).toHaveLength(2);
    return text.split(HEADING)[1].split('\n---\n')[0].trim();
  };

  it.each(DETAILS)('both tools have the section, at %s', async detail => {
    const alerts = await call('get_alerts', { detail });
    const summary = await call('get_weather_summary', { detail, include: ['alerts'] });
    expect(bulletin.mock.calls).toEqual([['AT-07'], ['AT-07']]);
    expect(sectionOf(alerts.text)).toContain('**Danger level: ');
    expect(sectionOf(summary.text)).toBe(sectionOf(alerts.text));
    expect(alerts.text + summary.text).not.toContain('✅');
  });

  it('a failed read is a stated line in both, no error and no ✅', async () => {
    bulletin.mockRejectedValue(new RegionalAvalancheError('AT-07', 'rate limit'));
    for (const { isError, text } of [await call('get_alerts'), await call('get_weather_summary', { include: ['alerts'] })]) {
      expect(isError).toBeUndefined();
      expect(text).toContain('⚠️ **The avalanche bulletin of the Avalanche Warning Service Tyrol could not be read (rate limit), so a warning may be in force. This is not an all-clear.**');
      expect(text).not.toMatch(/✅|alerts \(unavailable\)/);
    }
  });

  it('the summary asks once more after a failure, and shows the level that then comes', async () => {
    bulletin.mockRejectedValueOnce(new RegionalAvalancheError('AT-07', 'not available'));
    const { text } = await call('get_weather_summary', { include: ['current', 'alerts'] });
    expect(bulletin).toHaveBeenCalledTimes(2);
    expect(sectionOf(text)).toContain('**Danger level: ');
    expect(text).not.toContain('could not be read');
  });

  it('a failure of MeteoAlarm is an error result, although the service hangs', async () => {
    meteoAlarm.mockRejectedValue(DOWN);
    bulletin.mockImplementation(never);
    const { isError, text } = await call('get_alerts');
    expect(isError).toBe(true);
    expect(text).not.toContain('Avalanche');
  });
});
