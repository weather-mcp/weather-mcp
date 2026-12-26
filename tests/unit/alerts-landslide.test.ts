/**
 * get_alerts in mainland Norway with NVE's landslide warnings (plan-norway-nve-warnings D4 to D9).
 *
 * Real handlers, the weather lists and NVE's service planted, NVE's documents recorded. The clock stands at 2025-10-24
 * 16:00 in Oslo. The answer without the service is the measure: every line of it must still be there, in its order,
 * but the few that would no longer be true, and no ✅ may be there that it lacks.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { AvalancheForecast } from '../../src/services/avalancheForecast.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LandslideWarningsError, readLandslideDocument } from '../../src/services/landslideWarnings.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { MeteoAlarmRequestError, type MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { MetAlertsService } from '../../src/services/metAlerts.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { LandslideList, LandslideWarning } from '../../src/types/landslide.js';
import { readDays } from '../../src/utils/avalancheForecast.js';
import { logger } from '../../src/utils/logger.js';
import { readMetAlerts } from '../../src/utils/metAlertsMatch.js';
import { DECEMBER, recordedNve } from '../helpers/avalancheFixture.js';
import { BERGEN, BODO, DOKKA, ID, landslideXml, type LandslideFile } from '../helpers/landslideFixture.js';
import { madeWarning, warningList, type ListFacts } from '../helpers/meteoAlarmAnswer.js';

interface Point { latitude: number; longitude: number }
type Landslides = () => Promise<LandslideList>;

const NOW = Date.parse('2025-10-24T14:00:00Z');
const DETAILS = ['summary', 'standard', 'full'];
const SECTION = '## Landslide warnings (NVE)\n\n';
const AVALANCHE_SECTION = '## Avalanche danger (NVE)\n\n';
const CREDIT = '*Landslide warnings: Varsler fra Jordskredvarslingen i Norge og www.varsom.no (NVE;';
const LISTS = 'No active weather alert for Norway in the lists of MeteoAlarm and MET Norway';
const PLAIN = '✅ **No active weather alerts for Norway.**\n\n';
const HEADLINES = {
  keep: PLAIN,
  listed: `ℹ️ **${LISTS}, but NVE has landslide warnings in force or announced. This is not an all-clear.** See below.\n\n`,
  unread: `ℹ️ **${LISTS}. NVE's landslide warnings could not be read whole, so this is not an all-clear.**\n\n`,
  notNormal: `ℹ️ **${LISTS}. NVE's landslide list has a message that is not a normal warning, so this is not an all-clear.** See below.\n\n`
};
const TOP = '⚠️ **NVE landslide warnings for your point: 1** (Orange: 1). Details below.\n\n';

function recorded(file: LandslideFile, fields: Partial<LandslideWarning> = {}): LandslideWarning {
  const xml = landslideXml(file);
  const warning = readLandslideDocument(xml, { identifier: /<identifier>([^<]*)/.exec(xml)?.[1] ?? '', title: 'Varsel' });
  if (typeof warning === 'string') throw new Error(`${file} is ${warning}`);
  return { ...warning, ...fields };
}
const list = (fields: Partial<LandslideList> = {}): Landslides => async () =>
  ({ warnings: [], unread: [], notCounted: [], trimmed: false, ...fields });
const failing = (error: unknown): Landslides => async () => {
  throw error;
};
const orange = recorded('584701');
const yellow = recorded('584699');
const message = { identifier: ID.yellow, title: 'Varsel om jord- og flomskredfare' };
/** 4.4 km north of Dokka. */
const BESIDE = [[[60.875, 9], [60.875, 11], [61.5, 11], [61.5, 9], [60.875, 9]]] as const;

/** Every state of NVE's read: what it does to a ✅, and whether something is, or may be, for Dokka. */
const STATES: Record<string, { read: Landslides; allClear: keyof typeof HEADLINES; forPoint: boolean }> = {
  'over the point': { read: list({ warnings: [yellow, orange] }), allClear: 'listed', forPoint: true },
  'two elsewhere': { read: list({ warnings: [yellow, { ...yellow, identifier: 'other' }] }), allClear: 'listed', forPoint: false },
  near: { read: list({ warnings: [{ ...orange, rings: BESIDE }] }), allClear: 'listed', forPoint: true },
  uncertain: { read: list({ warnings: [{ ...yellow, outlineComplete: false }] }), allClear: 'listed', forPoint: true },
  'one unread': { read: list({ unread: [message] }), allClear: 'unread', forPoint: true },
  'a longer list than is read': { read: list({ unread: [message], trimmed: true }), allClear: 'unread', forPoint: true },
  'a failure': { read: failing(new LandslideWarningsError('not available')), allClear: 'unread', forPoint: false },
  'a fault': { read: failing(new TypeError('x is not a function')), allClear: 'unread', forPoint: false },
  'not counted': { read: list({ notCounted: [message] }), allClear: 'notNormal', forPoint: false },
  quiet: { read: list(), allClear: 'keep', forPoint: false },
  ended: { read: list({ warnings: [recorded('584691')] }), allClear: 'keep', forPoint: false }
};
const FAILED = ['a failure', 'a fault'];

/** MET Norway's list, with a warning on each of the given points. */
const metList = (...points: Point[]): Pick<MetAlertsService, 'getWarnings'> => ({
  getWarnings: async () => readMetAlerts({
    lastChange: '2025-10-24T13:55:00+00:00',
    features: points.map(({ latitude: lat, longitude: lon }, at) => ({
      geometry: { type: 'Polygon', coordinates: [[[lon - 1, lat - 1], [lon + 1, lat - 1], [lon + 1, lat + 1], [lon - 1, lat + 1], [lon - 1, lat - 1]]] },
      properties: { id: `met.${at}`, title: `Gale ${at}`, eventAwarenessName: 'Gale', area: 'Coast', severity: 'Moderate', certainty: 'Likely', awareness_level: '2; yellow; Moderate', status: 'Actual', type: 'Alert' },
      when: { interval: ['2025-10-24T06:00:00+00:00', '2025-10-24T22:00:00+00:00'] }
    }))
  })!
});
const alarm = (count = 0, facts?: ListFacts): Pick<MeteoAlarmService, 'getWarnings'> => ({
  getWarnings: async () => warningList(Array.from({ length: count }, (_, at) => madeWarning({ identifier: `m${at}`, event: `Wind ${at}` })), facts)
});
const alarmOf = (...warnings: ReturnType<typeof madeWarning>[]): Pick<MeteoAlarmService, 'getWarnings'> => ({
  getWarnings: async () => warningList(warnings)
});
/** Drawn far from Dokka. */
const AWAY = madeWarning({ identifier: 'away', event: 'Snow', rings: [[[70, 25], [70, 26], [71, 26], [71, 25], [70, 25]]], outlineComplete: true });
const alarmDown: Pick<MeteoAlarmService, 'getWarnings'> = {
  getWarnings: async () => {
    throw new MeteoAlarmRequestError('MeteoAlarm API server error (status 503)', true);
  }
};
const OUTSIDE: () => Promise<AvalancheForecast> = async () => ({ state: 'outside' });

interface Asked {
  point?: Point;
  /** `null`: the lookup finds no country. */
  country?: string | null;
  meteoAlarm?: Pick<MeteoAlarmService, 'getWarnings'>;
  metAlerts?: Pick<MetAlertsService, 'getWarnings'> | null;
  avalanche?: () => Promise<AvalancheForecast>;
  landslides?: Landslides;
  args?: Record<string, unknown>;
}

async function ask({ point = DOKKA, country = 'no', meteoAlarm = alarm(), metAlerts = metList(), avalanche, landslides, args = {} }: Asked): Promise<string> {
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
    avalanche && { getForecastAt: avalanche },
    landslides && { getWarnings: landslides }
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

/** The lines of `part` that do not stand in `whole` in their order. */
function linesLost(part: string, whole: string): string[] {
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
  'an empty short list': { meteoAlarm: alarm(0, { listUpdated: '2025-10-24T13:00:00Z' }) },
  "a warning in MET Norway's list only": { metAlerts: metList(DOKKA) },
  'an unread list of MET Norway': { metAlerts: { getWarnings: async () => Promise.reject(new Error('down')) } },
  'a warning elsewhere': { meteoAlarm: alarmOf(AWAY) },
  '25 warnings': { meteoAlarm: alarm(25) },
  "MeteoAlarm failed, MET Norway's list alone": { meteoAlarm: alarmDown, metAlerts: metList(BODO) },
  'MeteoAlarm failed, MET Norway has one over the point': { meteoAlarm: alarmDown, metAlerts: metList(DOKKA) }
};

/** The lines that would be untrue beside the new section, and nothing else. */
const REPLACED: ReadonlyArray<(line: string) => boolean> = [
  line => line === PLAIN.trim(),
  line => line.startsWith('**For your point: none drawn over it or within 5 km. This is not an all-clear.**'),
  line => line.startsWith("⚠️ **MeteoAlarm's list for Norway could not be read, so this answer has only MET Norway's own warnings."),
  line => line === 'ℹ️ **No active weather alert found for this point. This is not an all-clear.**'
];

describe.each(Object.entries(MAIN))('%s', (_, main) => {
  it.each(Object.entries(STATES))('%s: nothing of the answer is lost and no ✅ is new', async (state, { read, allClear, forPoint }) => {
    for (const detail of DETAILS) {
      const before = await ask({ ...main, args: { detail } });
      const after = await ask({ ...main, args: { detail }, landslides: read });
      expect(after.split(SECTION)).toHaveLength(2);

      const hadCheck = before.includes('✅');
      expect(after.includes('✅')).toBe(hadCheck && allClear === 'keep');
      const lost = linesLost(before, after);
      expect(lost.filter(line => !REPLACED.some(replaced => replaced(line)))).toEqual([]);
      expect(lost.includes(PLAIN.trim())).toBe(hadCheck && allClear !== 'keep');
      expect(lost.some(REPLACED[1])).toBe(forPoint && _ === 'a warning elsewhere');
      expect(lost.some(REPLACED[2])).toBe(_.startsWith('MeteoAlarm failed'));
      expect(lost.some(REPLACED[3])).toBe(forPoint && main.metAlerts !== undefined && _ === "MeteoAlarm failed, MET Norway's list alone");

      const [head, tail] = after.split(SECTION);
      expect(/\*\*NVE landslide warnings (?:for your point|that could not)/.test(head)).toBe(forPoint);
      expect(tail.split('\n---\n').at(-1)?.includes(CREDIT)).toBe(!FAILED.includes(state));
    }
  });
});

describe('the headline of an empty list', () => {
  it.each(Object.entries(STATES))('%s', async (_, { read, allClear }) => {
    for (const detail of DETAILS) {
      expect(await ask({ landslides: read, args: { detail } })).toContain(HEADLINES[allClear]);
      const alone = await ask({ landslides: read, metAlerts: null, args: { detail } });
      expect(alone).toContain(HEADLINES[allClear].replace('the lists of MeteoAlarm and MET Norway', "MeteoAlarm's list"));
    }
  });

  it('speaks of the landslides before the avalanche danger, and both sections stand', async () => {
    const rated: AvalancheForecast = {
      state: 'region',
      region: { id: 3003, name: 'Nordenskiöld Land', type: 'A' },
      days: readDays(recordedNve().nordenskioldLand, 3003, DECEMBER)!
    };
    const both = await ask({ landslides: STATES['two elsewhere'].read, avalanche: async () => rated });
    expect(both).toContain(HEADLINES.listed);
    expect(both).not.toContain('For avalanche danger see below');
    expect(both.indexOf(AVALANCHE_SECTION)).toBeGreaterThan(both.indexOf(SECTION));

    const unread = await ask({ landslides: STATES['one unread'].read, avalanche: OUTSIDE });
    expect(unread).toContain(HEADLINES.unread);
    expect(unread).toContain(AVALANCHE_SECTION);

    // A quiet landslide list leaves the avalanche danger's own headline.
    const quiet = await ask({ landslides: STATES.quiet.read, avalanche: async () => rated });
    expect(quiet).toContain(`ℹ️ **${LISTS}.** For avalanche danger see below.\n\n`);
  });
});

describe('the lines that would be untrue beside a landslide warning for the point', () => {
  it.each(['over the point', 'one unread'])('%s: "none" speaks of MeteoAlarm only', async state => {
    const { read } = STATES[state];
    const text = await ask({ meteoAlarm: alarmOf(AWAY), landslides: read });
    expect(text).toContain("**For your point: none in MeteoAlarm's list.**\n\n");
    expect(text).not.toContain('**For your point: none drawn over it or within 5 km. This is not an all-clear.**');
    const partial = await ask({ meteoAlarm: { getWarnings: async () => warningList([AWAY], { unreadableCount: 1 }) }, landslides: read });
    expect(partial).toContain('**For your point: none among the MeteoAlarm warnings we could read.**\n\n');
  });

  const LEAD =
    "⚠️ **MeteoAlarm's list for Norway could not be read, so the weather warnings below come from MET Norway's own list. This is not an all-clear.** " +
    "NVE's flood warnings are only in MeteoAlarm's list. Reason: ";
  const HEADLINE = "ℹ️ **No warning drawn over this point in MET Norway's list. This is not an all-clear.**\n\n";
  it('when MeteoAlarm failed: the lead and the headline', async () => {
    const failed = { meteoAlarm: alarmDown, metAlerts: metList(BODO) };
    const over = await ask({ ...failed, landslides: STATES['over the point'].read });
    expect(over).toContain(LEAD);
    expect(over).toContain(`${TOP}${HEADLINE}`);
    expect(over).not.toContain('No active weather alert found for this point');
    const away = await ask({ ...failed, landslides: STATES['two elsewhere'].read });
    expect(away).toContain(LEAD);
    expect(away).toContain('ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n');

    const met = await metList(BODO).getWarnings();
    const cut = await ask({ ...failed, metAlerts: { getWarnings: async () => ({ ...met, trimmed: true }) }, landslides: STATES['over the point'].read });
    expect(cut).toContain("⚠️ **MET Norway's list could not be read whole for this point. This is not an all-clear.**");
    expect(cut).not.toContain(HEADLINE);
  });

  it('the coverage note, only with both services of NVE', async () => {
    const OLD = 'Avalanche warnings come from NVE (https://www.varsom.no); none was seen in this list in an earlier check.\n\n';
    const NEW = 'Landslide and avalanche warnings come from NVE and were not in this list in an earlier check; they have sections of their own below.\n\n';
    for (const meteoAlarm of [alarm(), alarm(1)]) {
      const landslides = STATES.quiet.read;
      for (const asked of [{}, { landslides }, { avalanche: OUTSIDE }]) {
        const text = await ask({ meteoAlarm, ...asked });
        expect(text).toContain(OLD);
        expect(text).not.toContain(NEW);
      }
      const old = await ask({ meteoAlarm, avalanche: OUTSIDE });
      const both = await ask({ meteoAlarm, landslides, avalanche: OUTSIDE });
      expect(both).toContain(NEW);
      expect(both.split('\n').find(line => line.startsWith('**Coverage note:**')))
        .toBe(old.split('\n').find(line => line.startsWith('**Coverage note:**'))?.replace(OLD.trim(), NEW.trim()));
    }
  });
});

describe('at summary, how to see the texts', () => {
  const HINT = 'Use detail="standard" or detail="full"';
  it.each(Object.entries(MAIN))('%s: said once, and never "Details below."', async (_, main) => {
    for (const state of ['over the point', 'near', 'uncertain', 'one unread']) {
      const text = await ask({ ...main, args: { detail: 'summary' }, landslides: STATES[state].read });
      expect(text).not.toContain('Details below.');
      expect(text.split(HINT)).toHaveLength(2);
      expect(text).toMatch(/⚠️ \*\*NVE landslide warnings [^\n]*: 1(?:\*\* \((?:Orange|Yellow): 1\)\.|\.\*\*)/);
    }
  });

  it('leaves the hint of the weather part where it is', async () => {
    const landslides = STATES['over the point'].read;
    const COUNTS = '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n';
    for (const main of [{ meteoAlarm: alarm(1) }, { metAlerts: metList(DOKKA) }, { meteoAlarm: alarmDown, metAlerts: metList(BODO) }]) {
      expect(await ask({ ...main, args: { detail: 'summary' }, landslides })).toContain(COUNTS);
    }
  });
});

describe('where it stands', () => {
  it('above the headline and after 25 warnings, before the avalanche danger', async () => {
    const text = await ask({ meteoAlarm: alarm(25), landslides: STATES['over the point'].read, avalanche: OUTSIDE });
    expect(text).toContain(`${TOP}⚠️ **25 active warnings for Norway**\n\n`);
    expect(text.indexOf(SECTION)).toBeGreaterThan(text.lastIndexOf('**Wind '));
    expect(text.indexOf(AVALANCHE_SECTION)).toBeGreaterThan(text.indexOf(SECTION));
  });

  it("in the answer from MET Norway's list alone", async () => {
    const text = await ask({ meteoAlarm: alarmDown, metAlerts: metList(BODO), landslides: STATES['over the point'].read, avalanche: OUTSIDE });
    expect(text.indexOf(AVALANCHE_SECTION)).toBeGreaterThan(text.indexOf(SECTION));
    expect(text).toMatch(/\n---\n\*Data source: MET Norway.*\n\*Landslide warnings: .*\*\n$/);
  });
});

describe('the same message in both lists', () => {
  const MARK = "**Also in MeteoAlarm's list:** yes, the same message\n";
  const landslides = STATES['over the point'].read;
  const inBoth = madeWarning({ identifier: ID.orange, event: 'Landslide', rings: orange.rings as never, outlineComplete: true });

  it('stands in both, with the line and with both counts as before', async () => {
    const before = await ask({ meteoAlarm: alarmOf(inBoth) });
    const text = await ask({ meteoAlarm: alarmOf(inBoth), landslides });
    expect(text).toContain(MARK);
    expect(linesLost(before, text)).toEqual([]);
    expect(text).toContain('⚠️ **1 active warning for Norway**');
    expect(text).toContain('for your point: 1** (Orange: 1). Details below.');
  });

  it('no line when MeteoAlarm marks that message green, or for a flood of the same place', async () => {
    const green = await ask({ meteoAlarm: alarmOf({ ...inBoth, colour: 'green', severity: 'Minor' }), landslides });
    expect(green).toContain('*1 entry not listed:');
    expect(green).not.toContain(MARK);
    const flood = await ask({ meteoAlarm: alarmOf({ ...inBoth, identifier: '2.49.0.1.578.1.251024151227.584700', event: 'Flood' }), landslides });
    expect(flood).not.toContain(MARK);
    expect(flood).toContain('**Flood**');
    expect(flood).toContain('🟠 **Landslide** — Orange (Severe)');
  });
});

describe('who gets it', () => {
  it.each<[string, Point, string | null, boolean]>([
    ['Dokka', DOKKA, 'no', true],
    ['Bergen', BERGEN, 'NO', true],
    ['Longyearbyen', { latitude: 78.22, longitude: 15.65 }, 'no', false],
    ['Longyearbyen', { latitude: 78.22, longitude: 15.65 }, 'sj', false],
    ['Longyearbyen', { latitude: 78.22, longitude: 15.65 }, null, false],
    ['Jan Mayen', { latitude: 70.98, longitude: -8.5 }, 'no', false],
    ['Bouvet Island', { latitude: -54.42, longitude: 3.36 }, 'no', false],
    ['Stockholm', { latitude: 59.33, longitude: 18.07 }, 'se', false],
    ['London', { latitude: 51.51, longitude: -0.13 }, 'gb', false],
    ['the sea off Lindesnes', { latitude: 57.5, longitude: 7 }, null, false]
  ])('%s %j with the country %s: asked %s', async (_, point, country, asked) => {
    const landslides = vi.fn(STATES['over the point'].read);
    const text = await ask({ point, country, landslides });
    expect(landslides).toHaveBeenCalledTimes(asked ? 1 : 0);
    if (asked) {
      expect(landslides).toHaveBeenCalledWith();
      expect(text).toContain(SECTION);
    } else {
      expect(text).toBe(await ask({ point, country }));
    }
  });
});

describe('the clock and the wait', () => {
  const after = <T>(ms: number, end: () => Promise<T>) => (): Promise<T> =>
    new Promise((resolve, reject) => setTimeout(() => void end().then(resolve, reject), ms));

  it('10 seconds from the start, then a stated line beside the whole weather answer', async () => {
    const pending = ask({ meteoAlarm: alarm(1), landslides: after(10_100, failing(new LandslideWarningsError('not available'))) });
    await vi.advanceTimersByTimeAsync(10_000);
    const text = await pending;
    expect(text).toContain("⚠️ **NVE's landslide warnings could not be read (timed out), so a warning may be in force. This is not an all-clear.**");
    expect(text).toContain('⚠️ **1 active warning for Norway**');
    expect(warn.mock.calls).toEqual([['NVE landslide warnings not ready in time', { service: 'NVE', limitMs: 10_000 }]]);
    // The late rejection is handled (`afterEach`).
    await vi.advanceTimersByTimeAsync(200);
  });

  it('an answer after 9.9 seconds is shown, and the weather list does not add to the wait', async () => {
    const pending = ask({
      meteoAlarm: { getWarnings: after(9_000, async () => warningList([])) },
      landslides: after(9_900, STATES['over the point'].read)
    });
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(9_900);
    expect(settled).toBe(true);
    expect(await pending).toContain(TOP);
  });

  it.each<[string, Asked]>([
    ['MeteoAlarm', { meteoAlarm: { getWarnings: after(5_000, async () => warningList([])) } }],
    ['the avalanche read', { avalanche: after(5_000, OUTSIDE) }],
    ['a failing MeteoAlarm', { meteoAlarm: { getWarnings: after(5_000, () => alarmDown.getWarnings('no')) }, metAlerts: metList(DOKKA) }]
  ])('a warning that ends while %s is slow is not shown', async (_, main) => {
    vi.setSystemTime(Date.parse(orange.allExpires[0] ?? '') - 2_000);
    const pending = ask({ ...main, landslides: list({ warnings: [orange] }) });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await pending).toContain("ℹ️ **NVE's list has no landslide warning in force or announced.**");
  });

  it("judges the age of MET Norway's list after the wait too", async () => {
    // The list is of 13:55 UTC and is old after 3 hours.
    vi.setSystemTime(Date.parse('2025-10-24T16:54:58Z'));
    const pending = ask({ landslides: after(5_000, list()) });
    await vi.advanceTimersByTimeAsync(5_000);
    const text = await pending;
    expect(text).toContain('more than 3 hours ago');
    expect(text).not.toContain('✅');
  });

  it('a fault of the program is logged by its class, a failure of the service not twice', async () => {
    await ask({ landslides: STATES['a fault'].read });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('NVE landslide warnings unavailable');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('not a function');
    await ask({ landslides: STATES['a failure'].read });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("MeteoAlarm's failure stays the error it is", async () => {
    const errorOf = (landslides?: Landslides): Promise<string> =>
      ask({ meteoAlarm: alarmDown, landslides }).then(text => `ANSWERED ${text}`, (error: unknown) => (error as Error).message);
    const today = await errorOf();
    expect(today).not.toContain('ANSWERED');
    for (const read of [(): Promise<LandslideList> => new Promise(() => undefined), STATES['over the point'].read, STATES['a failure'].read]) {
      expect(await errorOf(read)).toBe(today);
    }
  });
});
