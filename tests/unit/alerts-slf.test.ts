/**
 * get_alerts and get_weather_summary in Switzerland with SLF's avalanche danger (plan-avalanche-switzerland D1, D3,
 * D10 to D12). Real handlers, the weather list and SLF's service planted, SLF's entries recorded. The answer without
 * the service is the measure: every line of it must still be there, in its order, and no ✅ may be there that it lacks.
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
  process.env.ANALYTICS_SALT = 'alerts-slf-test';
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
import { SlfBulletinError, SlfBulletinService } from '../../src/services/slfBulletin.js';
import { logger } from '../../src/utils/logger.js';
import { bulletinAt, readBulletin, type SlfAnswer } from '../../src/utils/slfBulletin.js';
import { madeWarning, warningList, type ListFacts } from '../helpers/meteoAlarmAnswer.js';
import { CHAMONIX, DAVOS, DAVOS_ID, MOMENTS, ZURICH, recordedSlf, rowOf } from '../helpers/slfFixture.js';

type Point = { latitude: number; longitude: number };
type Slf = (latitude: number, longitude: number) => Promise<SlfAnswer>;
type Alarm = Pick<MeteoAlarmService, 'getWarnings'>;

const DETAILS = ['summary', 'standard', 'full'];
const SECTION = '## Avalanche danger (SLF)\n\n';
const PLAIN = '✅ **No active weather alerts for Switzerland.**';
const RATED = "ℹ️ **No active weather alert for Switzerland in MeteoAlarm's list.** For avalanche danger see below.\n\n";
const UNREAD =
  "ℹ️ **No active weather alert for Switzerland in MeteoAlarm's list. SLF's avalanche bulletin could not be read, so this is not an all-clear.**\n\n";
const CREDIT = '*Avalanche danger: WSL Institute for Snow and Avalanche Research SLF, https://www.slf.ch (CC BY 4.0,';

const known = (body: unknown, { latitude, longitude }: Point): SlfAnswer => bulletinAt(readBulletin(body)!, latitude, longitude)!;
const giving = (value: SlfAnswer): Slf => async () => value;
const failing = (error: unknown): Slf => async () => {
  throw error;
};
const withLevel = (mainValue: string): SlfAnswer => {
  const body = recordedSlf();
  rowOf(body, DAVOS_ID).properties.dangerRatings = [{ mainValue, validTimePeriod: 'all_day' }];
  return known(body, DAVOS);
};

const STATES: Record<string, { read: Slf; allClear: 'keep' | 'rated' | 'unread' }> = {
  'level 1': { read: giving(withLevel('low')), allClear: 'rated' },
  'level 2': { read: giving(known(recordedSlf(), DAVOS)), allClear: 'rated' },
  'level 5': { read: giving(withLevel('very_high')), allClear: 'rated' },
  'two levels, no longer valid': { read: giving(known(recordedSlf('april12'), DAVOS)), allClear: 'rated' },
  'no level here': { read: giving(known(recordedSlf(), ZURICH)), allClear: 'keep' },
  'no bulletin in force': { read: giving(known(recordedSlf('august'), DAVOS)), allClear: 'keep' },
  'outside all regions': { read: giving(known(recordedSlf(), CHAMONIX)), allClear: 'keep' },
  'no snow': { read: giving(withLevel('no_snow')), allClear: 'keep' },
  'a failure': { read: failing(new SlfBulletinError('not available')), allClear: 'unread' },
  'a fault': { read: failing(new TypeError('x is not a function')), allClear: 'unread' }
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
  slf?: Slf;
  detail?: string;
}

async function ask({ point = DAVOS, saved, country = 'ch', meteoAlarm = alarm(), slf, detail = 'standard' }: Asked): Promise<string> {
  const entry = { name: 'Place', ...point, country_code: saved, saved_at: 'x', updated_at: 'x' };
  const result = await handleGetAlerts(
    saved === undefined ? { ...point, detail } : { location_name: 'place', detail },
    { getAlerts: async () => Promise.reject(new Error('NOAA asked')) } as unknown as NOAAService,
    { get: () => entry, getAll: () => ({ place: entry }) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    meteoAlarm as MeteoAlarmService,
    undefined,
    { reverseCountry: async () => country },
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    slf && { getBulletinAt: slf }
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

describe('get_alerts', () => {
  beforeEach(() => void vi.useFakeTimers({ now: MOMENTS.december }));

  const MAIN: Record<string, Alarm> = {
    'an empty list': alarm(),
    'an empty list with an entry that could not be read': alarm(0, { unreadableCount: 1 }),
    'an empty short list': alarm(0, { listUpdated: '2026-12-27T17:00:00Z' }),
    'a warning': alarm(1),
    '25 warnings, one entry unreadable': alarm(25, { unreadableCount: 1 })
  };
  describe.each(Object.entries(MAIN))('%s', (_, meteoAlarm) => {
    it.each(Object.entries(STATES))('%s: nothing of the answer is lost and no ✅ is new', async (_state, { read, allClear }) => {
      for (const detail of DETAILS) {
        const before = await ask({ meteoAlarm, detail });
        const after = await ask({ meteoAlarm, detail, slf: read });
        const hadCheck = before.includes('✅');
        expect(after.includes('✅')).toBe(hadCheck && allClear === 'keep');
        expect(lostLines(before, after)).toEqual(hadCheck && allClear !== 'keep' ? [PLAIN] : []);

        expect(after.split(SECTION)).toHaveLength(2);
        const [head, tail] = after.split(SECTION);
        expect(head.includes('**Avalanche danger (SLF), ')).toBe(allClear === 'rated');
        expect(tail.split('\n---\n')).toHaveLength(2);
        expect(tail.split('\n---\n')[1].includes(CREDIT)).toBe(allClear !== 'unread');
        expect(after).not.toContain('NVE');
        if (allClear !== 'rated') expect(tail.split('\n---\n')[0]).toContain('This is not an all-clear.');
      }
    });
  });

  it.each(Object.entries(STATES))('the headline of an empty list, %s', async (_, { read, allClear }) => {
    for (const detail of DETAILS) {
      expect(await ask({ slf: read, detail })).toContain({ keep: PLAIN, rated: RATED, unread: UNREAD }[allClear]);
    }
  });

  it('has the level above the headline and the section after the warnings', async () => {
    const text = await ask({ meteoAlarm: alarm(2), slf: STATES['level 2'].read });
    expect(text).toMatch(/\*\*Avalanche danger \(SLF\), Davos:\*\* 2 Moderate .*Details below\.\n\n⚠️ \*\*2 active warnings for Switzerland\*\*/);
    expect(text.indexOf(SECTION)).toBeGreaterThan(text.lastIndexOf('**Wind '));
  });

  it.each<[string, Asked]>([
    ['a lookup that finds "ch"', { country: 'ch' }],
    ['a saved place with "CH"', { saved: 'CH' }],
    ['a saved place with " ch "', { saved: ' ch ' }]
  ])('asks SLF once for %s', async (_, asked) => {
    const slf = vi.fn<Slf>(STATES['level 2'].read);
    expect(await ask({ ...asked, slf })).toContain(SECTION);
    expect(slf.mock.calls).toEqual([[46.8, 9.84]]);
  });

  it.each<[string, Point, string | null]>([
    ['Oslo', { latitude: 59.91, longitude: 10.75 }, 'no'],
    ['Vienna', { latitude: 48.21, longitude: 16.37 }, 'at'],
    ['Chamonix', CHAMONIX, 'fr'],
    ['Vaduz', { latitude: 47.14, longitude: 9.52 }, 'li'],
    ['Davos with no country', DAVOS, null]
  ])('does not ask SLF for %s, and the answer is the same', async (_, point, country) => {
    const slf = vi.fn<Slf>(STATES['level 5'].read);
    const text = await ask({ point, country, slf });
    expect(slf).not.toHaveBeenCalled();
    expect(text).toBe(await ask({ point, country }));
  });

  const later = <T,>(ms: number, end: () => Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => setTimeout(() => void end().then(resolve, reject), ms));

  it.each<[string, Alarm]>([
    ['MeteoAlarm answers at once', alarm()],
    ['MeteoAlarm needs 9 seconds', { getWarnings: () => later(9_000, async () => warningList([])) }]
  ])('waits for SLF until 10 seconds from the start, when %s', async (_, meteoAlarm) => {
    let text: string | undefined;
    const pending = ask({ meteoAlarm, slf: () => later(10_100, async () => Promise.reject(new SlfBulletinError('not available'))) })
      .then(answer => { text = answer; });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(text).toContain("⚠️ **SLF's avalanche bulletin could not be read (timed out), so a warning may be in force.");
    expect(warn.mock.calls).toEqual([['SLF avalanche bulletin not ready in time', { service: 'SLF', limitMs: 10_000 }]]);
    await vi.advanceTimersByTimeAsync(200);
  });

  it('tests the validity at the clock after the last wait', async () => {
    vi.setSystemTime(Date.parse('2026-12-28T15:59:58Z'));
    const pending = ask({ meteoAlarm: { getWarnings: () => later(4_000, async () => warningList([])) }, slf: STATES['level 2'].read });
    await vi.advanceTimersByTimeAsync(4_000);
    const text = await pending;
    expect(text).toContain('valid until 2026-12-28 5:00 PM Swiss time (see the note below). Details below.');
    expect(text).toContain("⚠️ *By this computer's clock this bulletin is no longer valid. Look at SLF's page.*");
    expect(text).toContain('**Danger level: 2 Moderate');
  });

  it('logs a fault of the program by its class, and a failure of the service not twice', async () => {
    await ask({ slf: STATES['a failure'].read });
    expect(warn).not.toHaveBeenCalled();
    await ask({ slf: STATES['a fault'].read });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('SLF avalanche bulletin unavailable');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('not a function');
  });

  it('is the error of MeteoAlarm at once, whatever SLF does', async () => {
    const failure = (slf?: Slf): Promise<string> =>
      ask({ meteoAlarm: alarmDown, slf }).then(text => `ANSWERED ${text}`, (error: unknown) => (error as Error).message);
    const today = await failure();
    expect(today).toContain('MeteoAlarm API server error (status 503). This is not an all-clear.');
    for (const slf of [STATES['level 5'].read, STATES['a failure'].read, () => later(5_000, STATES['a failure'].read as () => Promise<SlfAnswer>)]) {
      // No timer is advanced: a wait for SLF would hang here.
      expect(await failure(slf)).toBe(today);
    }
    await vi.advanceTimersByTimeAsync(5_000);
  });
});

describe('through the dispatch', () => {
  let directory: string;
  let client: Client;
  let slf: MockInstance<SlfBulletinService['getBulletinAt']>;
  let meteoAlarm: MockInstance<MeteoAlarmService['getWarnings']>;

  beforeEach(async () => {
    meteoAlarm = vi.spyOn(MeteoAlarmService.prototype, 'getWarnings').mockResolvedValue(warningList([]));
    slf = vi.spyOn(SlfBulletinService.prototype, 'getBulletinAt').mockImplementation(STATES['level 2'].read);
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockRejectedValue(new Error('not asked here'));
    directory = mkdtempSync(join(tmpdir(), 'weather-mcp-slf-'));
    const file = join(directory, 'locations.json');
    writeFileSync(file, JSON.stringify({ davos: { name: 'Davos', ...DAVOS, country_code: 'CH', saved_at: 'x', updated_at: 'x' } }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(file) }).connect(serverTransport);
    client = new Client({ name: 'alerts-slf-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: { location_name: 'davos', ...args } });
    return { isError: result.isError, text: (result.content as Array<{ text: string }>)[0].text };
  };
  const sectionOf = (text: string): string => {
    expect(text.split(SECTION)).toHaveLength(2);
    return text.split(SECTION)[1].split('\n---\n')[0].trim();
  };

  it.each(DETAILS)('both tools have the section, at %s', async detail => {
    const alerts = await call('get_alerts', { detail });
    const summary = await call('get_weather_summary', { detail, include: ['alerts'] });
    expect(slf).toHaveBeenCalledTimes(2);
    expect(sectionOf(alerts.text)).toContain('**Danger level: 2 Moderate');
    expect(sectionOf(summary.text)).toBe(sectionOf(alerts.text));
    expect(alerts.text + summary.text).not.toContain('✅');
  });

  it('a failed read is a stated line in both, no error and no ✅', async () => {
    slf.mockRejectedValue(new SlfBulletinError('rate limit'));
    for (const { isError, text } of [await call('get_alerts'), await call('get_weather_summary', { include: ['alerts'] })]) {
      expect(isError).toBeUndefined();
      expect(text).toContain("⚠️ **SLF's avalanche bulletin could not be read (rate limit), so a warning may be in force. This is not an all-clear.**");
      expect(text).not.toMatch(/✅|alerts \(unavailable\)/);
    }
  });

  it('the summary asks once more after a failure, and shows the level that then comes', async () => {
    slf.mockRejectedValueOnce(new SlfBulletinError('not available'));
    const { text } = await call('get_weather_summary', { include: ['current', 'alerts'] });
    expect(slf).toHaveBeenCalledTimes(2);
    expect(sectionOf(text)).toContain('**Danger level: 2 Moderate');
    expect(text).not.toContain('could not be read');
  });

  it('a failure of MeteoAlarm is an error result, although SLF hangs', async () => {
    meteoAlarm.mockRejectedValue(DOWN);
    slf.mockImplementation(() => new Promise(() => undefined));
    const { isError, text } = await call('get_alerts');
    expect(isError).toBe(true);
    expect(text).not.toContain('Avalanche');
  });
});
