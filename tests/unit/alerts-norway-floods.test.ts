/**
 * get_alerts in mainland Norway when MeteoAlarm failed and NVE's flood warnings are asked for
 * (plan-norway-floods-without-meteoalarm D1 to D9): which reads make an answer, what it says is missing, and that the
 * error of before stands when no list has a warning.
 *
 * Real handler, planted reads, NVE's documents recorded. The clock stands at 8 August 2023, noon in Oslo.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { AvalancheForecast } from '../../src/services/avalancheForecast.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LandslideWarningsError, LandslideWarningsService } from '../../src/services/landslideWarnings.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { MeteoAlarmRequestError, type MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { MetAlertsService } from '../../src/services/metAlerts.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { LandslideList, LandslideWarning } from '../../src/types/landslide.js';
import { readDays } from '../../src/utils/avalancheForecast.js';
import { logger } from '../../src/utils/logger.js';
import { readMetAlerts } from '../../src/utils/metAlertsMatch.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { DECEMBER, recordedNve } from '../helpers/avalancheFixture.js';
import { FLOOD_ID, FLOOD_TITLE, HONEFOSS, recordedFlood } from '../helpers/floodFixture.js';
import { BERGEN } from '../helpers/landslideFixture.js';
import { madeWarning, warningList, type ListFacts } from '../helpers/meteoAlarmAnswer.js';

interface Point { latitude: number; longitude: number }
type Read = () => Promise<LandslideList>;
type Alarm = Pick<MeteoAlarmService, 'getWarnings'>;
type MetNorway = Pick<MetAlertsService, 'getWarnings'>;

const NOON = Date.parse('2023-08-08T12:00:00+02:00');
const END = Date.parse('2023-08-09T06:59:00+02:00');
const FINNMARK: Point = { latitude: 70, longitude: 25 };
const DETAILS = ['summary', 'standard', 'full'];

const REASON = 'MeteoAlarm API server error (status 503)';
const TODAY = `${REASON}. This is not an all-clear. For the official warnings, see https://www.meteoalarm.org or MET Norway.`;
const leadWith = (floods: string): string =>
  "⚠️ **MeteoAlarm's list for Norway could not be read, so this answer uses MET Norway's own list for the weather warnings. This is not an all-clear.** " +
  `${floods} Reason: ${REASON}. For all warnings, see https://www.meteoalarm.org.\n\n`;
const LEAD = leadWith("NVE's flood warnings have a section of their own below.");
/** When the flood list was not read, the top says so too. */
const LEAD_NO_FLOODS = leadWith("NVE's flood warnings could not be read either, see below.");
const LEAD_NVE =
  "⚠️ **Neither MeteoAlarm's list for Norway nor MET Norway's own list could be read, so this answer has only NVE's warnings. " +
  'Warnings for wind, rain, snow or ice may be in force. This is not an all-clear.** ' +
  `Reason (MeteoAlarm): ${REASON}. For all warnings, see https://www.meteoalarm.org and https://www.yr.no/en/weather-warnings.\n\n`;
const NONE_IN_LIST = "ℹ️ **No warning drawn over this point in MET Norway's list. This is not an all-clear.**\n\n";
const FLOODS = '## Flood warnings (NVE)\n\n';
const LANDSLIDES = '## Landslide warnings (NVE)\n\n';
const AVALANCHES = '## Avalanche danger (NVE)\n\n';
const FLOOD_TOP = '⚠️ **NVE flood warnings for your point: 1** (Red: 1).';
const LANDSLIDE_TOP = '⚠️ **NVE landslide warnings for your point: 1** (Red: 1).';
const HINT = 'Use detail="standard" or detail="full"';
const QUIET_FLOODS = "ℹ️ **NVE's list has no flood warning in force or announced. This is not an all-clear.**";
const failedFloods = (reason: string): string =>
  `⚠️ **NVE's flood warnings could not be read (${reason}), so a warning may be in force. This is not an all-clear.**`;

const list = (fields: Partial<LandslideList> = {}): Read => async () =>
  ({ warnings: [], unread: [], notCounted: [], trimmed: false, ...fields });
const failing = (error: unknown): Read => async () => {
  throw error;
};
const three = (): LandslideWarning[] => [recordedFlood('red'), recordedFlood('orange'), recordedFlood('yellow')];
/** The recorded red flood in the words of a landslide, so that one clock serves both. */
const slide = (fields: Partial<LandslideWarning> = {}): LandslideWarning =>
  recordedFlood('red', { identifier: 'slide', event: 'Landslide', headline: 'Landslide warning red level', title: 'Varsel om jordskredfare', ...fields });

/** MET Norway's list, with a warning on each of the given points. */
const met = (...points: Point[]): MetNorway => ({
  getWarnings: async () => readMetAlerts({
    lastChange: '2023-08-08T09:55:00+00:00',
    features: points.map(({ latitude: lat, longitude: lon }, at) => ({
      geometry: { type: 'Polygon', coordinates: [[[lon - 1, lat - 1], [lon + 1, lat - 1], [lon + 1, lat + 1], [lon - 1, lat + 1], [lon - 1, lat - 1]]] },
      properties: { id: `met.${at}`, title: `Gale ${at}`, eventAwarenessName: 'Gale', area: 'Coast', severity: 'Moderate', certainty: 'Likely', awareness_level: '2; yellow; Moderate', status: 'Actual', type: 'Alert' },
      when: { interval: ['2023-08-08T06:00:00+00:00', '2023-08-09T22:00:00+00:00'] }
    }))
  })!
});
const MET_DOWN: MetNorway = { getWarnings: async () => Promise.reject(new Error('down')) };
const failure = new MeteoAlarmRequestError(REASON, true, 'refused');
const alarmDown: Alarm = { getWarnings: async () => Promise.reject(failure) };
const OUTSIDE = async (): Promise<AvalancheForecast> => ({ state: 'outside' });

interface Asked {
  point?: Point;
  /** `null`: the lookup finds no country. */
  country?: string | null;
  meteoAlarm?: Alarm;
  metAlerts?: MetNorway | null;
  avalanche?: () => Promise<AvalancheForecast>;
  landslides?: Read;
  floods?: Read;
  args?: Record<string, unknown>;
}

async function ask({
  point = HONEFOSS, country = 'no', meteoAlarm = alarmDown, metAlerts = met(), avalanche = OUTSIDE, landslides = list(), floods, args = {}
}: Asked): Promise<string> {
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
    { getForecastAt: avalanche },
    { getWarnings: landslides },
    floods && { getWarnings: floods }
  );
  expect(result).not.toHaveProperty('isError');
  const text = result.content.map(part => part.text).join('');
  if (meteoAlarm === alarmDown) {
    expect(text).not.toContain('✅');
  }
  return text;
}
/** The error, or a value that no test expects. */
const errorOf = (asked: Asked): Promise<unknown> => ask(asked).then(text => `ANSWERED ${text}`, (error: unknown) => error);
const headOf = ({ latitude, longitude }: Point): string =>
  `# Weather Alerts — Norway\n\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n\n`;

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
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

const FLOOD_READS: Record<string, { read: Read; says: string }> = {
  read: { read: list({ warnings: three() }), says: '**For your point: 1** (Red: 1)\n\n' },
  quiet: { read: list(), says: QUIET_FLOODS },
  failed: { read: failing(new LandslideWarningsError('rate limit', 'flood')), says: failedFloods('rate limit') }
};

describe.each(DETAILS)('which reads make an answer, at %s', detail => {
  const args = { detail };

  it.each(Object.entries(FLOOD_READS))("MET Norway has a warning on the mainland, floods %s: its answer with the flood section", async (state, { read, says }) => {
    const text = await ask({ metAlerts: met(FINNMARK), floods: read, args });
    expect(text.startsWith(headOf(HONEFOSS) + (state === 'failed' ? LEAD_NO_FLOODS : LEAD) + "**Coverage note:** These are MET Norway's own warnings")).toBe(true);
    expect(text).toContain(NONE_IN_LIST);
    expect(text).toContain(detail === 'summary' ? '**Elsewhere in Norway or off its coast:** Yellow: 1' : '- Yellow: Gale 0\n');
    expect(text.split(FLOODS)[1]).toContain(says);
    expect(text).not.toContain('are only in MeteoAlarm');
  });

  it.each<[string, Asked]>([
    ['a flood warning', { floods: FLOOD_READS.read.read }],
    ['a landslide warning, floods quiet', { landslides: list({ warnings: [slide()] }), floods: FLOOD_READS.quiet.read }],
    ['a landslide warning, floods failed', { landslides: list({ warnings: [slide()] }), floods: FLOOD_READS.failed.read }]
  ])('MET Norway has none and NVE has %s: an answer', async (_, asked) => {
    for (const point of [HONEFOSS, BERGEN]) {
      const text = await ask({ ...asked, point, args });
      expect(text.startsWith(headOf(point) + (asked.floods === FLOOD_READS.failed.read ? LEAD_NO_FLOODS : LEAD))).toBe(true);
      expect(text).toContain(NONE_IN_LIST);
      expect(text).toContain('*Data source: MET Norway, MetAlerts');
      expect(text.indexOf(FLOODS)).toBeGreaterThan(0);
      expect(text.indexOf(LANDSLIDES)).toBeGreaterThan(text.indexOf(FLOODS));
      expect(text.indexOf(AVALANCHES)).toBeGreaterThan(text.indexOf(LANDSLIDES));
    }
  });

  it.each<[string, Asked]>([
    ['a flood warning', { floods: FLOOD_READS.read.read }],
    ['a landslide warning, floods quiet', { landslides: list({ warnings: [slide()] }), floods: FLOOD_READS.quiet.read }],
    ['a landslide warning, floods failed', { landslides: list({ warnings: [slide()] }), floods: FLOOD_READS.failed.read }]
  ])('MET Norway was not read and NVE has %s: the warnings of NVE, and what is missing first', async (_, asked) => {
    for (const metAlerts of [MET_DOWN, null]) {
      const text = await ask({ ...asked, metAlerts, args });
      expect(text.startsWith(headOf(HONEFOSS) + LEAD_NVE + '⚠️ **NVE ')).toBe(true);
      // Nothing speaks of what the unread list has (G383).
      expect(text.replace(LEAD_NVE, '')).not.toMatch(/MET Norway|MetAlerts/);
      expect(text.indexOf(FLOODS)).toBeGreaterThan(0);
      expect(text.indexOf(LANDSLIDES)).toBeGreaterThan(text.indexOf(FLOODS));
      expect(text.indexOf(AVALANCHES)).toBeGreaterThan(text.indexOf(LANDSLIDES));
    }
  });

  it.each(['quiet', 'failed'])('no list has a warning, floods %s: the error of before, the same in every part', async state => {
    for (const metAlerts of [met(), MET_DOWN]) {
      for (const landslides of [list(), failing(new LandslideWarningsError('timed out'))]) {
        const before = await errorOf({ metAlerts, landslides, args });
        const after = await errorOf({ metAlerts, landslides, args, floods: FLOOD_READS[state].read });
        expect(before).toBeInstanceOf(MeteoAlarmRequestError);
        expect(after).toBeInstanceOf(MeteoAlarmRequestError);
        const facts = ({ name, message, transient, fault, feedTooSlow }: MeteoAlarmRequestError): object => ({ name, message, transient, fault, feedTooSlow });
        expect(facts(after as MeteoAlarmRequestError)).toEqual(facts(before as MeteoAlarmRequestError));
        expect(facts(after as MeteoAlarmRequestError)).toMatchObject({ message: TODAY, transient: true, fault: 'refused' });
      }
    }
  });
});

it("Hønefoss with NVE's floods alone, letter for letter around the section", async () => {
  const text = await ask({ metAlerts: MET_DOWN, floods: FLOOD_READS.read.read, args: { active_only: false } });
  const [before, after] = text.split(FLOODS);
  expect(before).toBe(
    headOf(HONEFOSS) + LEAD_NVE + '*Note: historical alerts are not available for this region — showing current warnings only.*\n\n' +
    `${FLOOD_TOP} Details below.\n\n`
  );
  expect(after).toMatch(
    /\n---\n\*Flood warnings: Varsler fra Flomvarslingen i Norge og www\.varsom\.no \(NVE;[^\n]*\*\n\*Landslide warnings: [^\n]*\*\n$/
  );
});

it('Bergen, the three floods and a landslide elsewhere: the headline names the list it speaks of (codex-R1)', async () => {
  const landslides = list({ warnings: [slide()] });
  for (const detail of DETAILS) {
    const text = await ask({ point: BERGEN, landslides, floods: FLOOD_READS.read.read, args: { detail } });
    expect(text).toContain(`${NONE_IN_LIST}${FLOODS}`);
    expect(text).not.toContain('No active weather alert found for this point');
    expect(text).toContain('**Elsewhere in Norway: 3** (Red: 1 | Orange: 1 | Yellow: 1)\n');
    expect(text).toContain('**Elsewhere in Norway: 1** (Red: 1)\n');
    // One over the point, and a list that was cut, keep their own lines.
    expect(await ask({ point: BERGEN, metAlerts: met(BERGEN), floods: FLOOD_READS.read.read, args: { detail } })).toContain("⚠️ **1 active warning for this point in MET Norway's list**\n\n");
    expect(await ask({ point: BERGEN, metAlerts: met(BERGEN, BERGEN), floods: FLOOD_READS.failed.read, args: { detail } })).toContain("⚠️ **2 active warnings for this point in MET Norway's list**\n\n");
    const cut: MetNorway = { getWarnings: async () => ({ ...(await met().getWarnings()), trimmed: true }) };
    const partial = await ask({ point: BERGEN, metAlerts: cut, floods: FLOOD_READS.read.read, args: { detail } });
    expect(partial).toContain("⚠️ **MET Norway's list could not be read whole for this point. This is not an all-clear.**");
    expect(partial).not.toContain(NONE_IN_LIST);
  }
});

describe('what counts as a warning of NVE', () => {
  const message = { identifier: FLOOD_ID.red, title: FLOOD_TITLE.red };
  const rated = async (): Promise<AvalancheForecast> => ({
    state: 'region',
    region: { id: 3003, name: 'Nordenskiöld Land', type: 'A' },
    days: readDays(recordedNve().nordenskioldLand, 3003, DECEMBER)!
  });

  it('one in force far from the point, and an unread one with a title', async () => {
    for (const fields of [{ warnings: [recordedFlood('yellow')] }, { unread: [message] }]) {
      expect(await ask({ point: BERGEN, floods: list(fields) })).toContain(LEAD);
      expect(await ask({ point: BERGEN, floods: list(), landslides: list(fields) })).toContain(LEAD);
      expect(await ask({ point: BERGEN, metAlerts: MET_DOWN, floods: list(fields) })).toContain(LEAD_NVE);
    }
    expect(await ask({ metAlerts: MET_DOWN, floods: list({ unread: [message] }) })).toContain(`- ${FLOOD_TITLE.red}\n`);
  });

  it.each<[string, Asked]>([
    ['an ended one', { floods: list({ warnings: three().map(warning => ({ ...warning, allExpires: ['2023-08-08T06:59:00+02:00'] })) }) }],
    ['an unread one with nothing known', { floods: list({ unread: [{ identifier: FLOOD_ID.red }, {}] }) }],
    ['a cancelled, green or test message', { floods: list({ notCounted: [message] }) }],
    ['a published avalanche level', { floods: list(), avalanche: rated }]
  ])('not %s: the error of before', async (_, asked) => {
    for (const metAlerts of [met(), MET_DOWN]) {
      expect(await errorOf({ ...asked, metAlerts })).toMatchObject({ message: TODAY });
      expect(await errorOf({ ...asked, metAlerts, landslides: asked.avalanche ? list() : asked.floods })).toMatchObject({ message: TODAY });
    }
    // The avalanche level stands in an answer that another warning makes.
    if (asked.avalanche) {
      expect((await ask({ ...asked, floods: FLOOD_READS.read.read })).split(AVALANCHES)[1]).toContain('Nordenskiöld Land');
    }
  });
});

describe('who asks NVE for floods', () => {
  const never = (): Read & ReturnType<typeof vi.fn> => vi.fn(FLOOD_READS.read.read);

  it.each<[string, ListFacts | undefined, number]>([
    ['its full list', undefined, 1],
    ['an empty list', undefined, 0],
    ['its short list', { listUpdated: '2023-08-08T09:00:00Z' }, 1],
    ['an empty short list', { listUpdated: '2023-08-08T09:00:00Z' }, 0]
  ])('nobody when MeteoAlarm answers with %s, and the answer is as before', async (_, facts, count) => {
    const meteoAlarm: Alarm = { getWarnings: async () => warningList(Array.from({ length: count }, () => madeWarning({ identifier: 'm' })), facts) };
    const floods = never();
    expect(await ask({ meteoAlarm, floods })).toBe(await ask({ meteoAlarm }));
    expect(floods).not.toHaveBeenCalled();
  });

  it.each<[string, string | null, Point]>([
    ['Longyearbyen', 'no', { latitude: 78.22, longitude: 15.65 }],
    ['Longyearbyen by its own code', 'sj', { latitude: 78.22, longitude: 15.65 }],
    ['Jan Mayen', 'no', { latitude: 71, longitude: -8.3 }],
    ['Stockholm', 'se', { latitude: 59.33, longitude: 18.07 }],
    ['a place at sea with no country', null, { latitude: 66, longitude: 0 }]
  ])('nobody for %s', async (_, country, point) => {
    const floods = never();
    const text = (asked: Asked): Promise<string> => errorOf({ ...asked, point, country }).then(result => String(result));
    expect(await text({ floods })).toBe(await text({}));
    expect(floods).not.toHaveBeenCalled();
  });

  it('nobody after an error that is not of MeteoAlarm, which passes on at once as the same object', async () => {
    const fault = new TypeError('x is not a function');
    const floods = never();
    const hangs = { getWarnings: () => new Promise<never>(() => undefined) };
    const meteoAlarm: Alarm = { getWarnings: async () => Promise.reject(fault) };
    expect(await errorOf({ meteoAlarm, metAlerts: hangs, landslides: hangs.getWarnings, floods })).toBe(fault);
    expect(floods).not.toHaveBeenCalled();
  });
});

describe('the clock and the waits', () => {
  const after = <T>(ms: number, end: () => Promise<T>) => (): Promise<T> =>
    new Promise((resolve, reject) => setTimeout(() => void end().then(resolve, reject), ms));
  const hangs = (): Promise<never> => new Promise(() => undefined);
  /** The text or the error, and the time it took. */
  const timed = async (asked: Asked): Promise<{ text: string; took: number }> => {
    const start = Date.now();
    const pending = errorOf(asked).then(result => ({ text: result instanceof Error ? result.message : String(result), took: Date.now() - start }));
    await vi.advanceTimersByTimeAsync(40_000);
    return pending;
  };

  it('floods that never come cost 10 s from the failure, and are a stated line', async () => {
    const { text, took } = await timed({
      meteoAlarm: { getWarnings: after(5_000, () => alarmDown.getWarnings('no')) }, metAlerts: met(FINNMARK), floods: hangs
    });
    expect(took).toBe(15_000);
    expect(text).toContain(failedFloods('timed out'));
    expect(warn.mock.calls).toContainEqual(['NVE flood warnings not ready in time', { service: 'NVE', limitMs: 10_000 }]);
  });

  it('when all are slow the waits run beside each other', async () => {
    const landslides = after(9_900, list({ warnings: [slide()] }));
    const { text, took } = await timed({ metAlerts: { getWarnings: hangs }, landslides, avalanche: hangs, floods: hangs });
    expect(took).toBe(10_000);
    expect(text).toContain(LEAD_NVE);
    expect(text).toContain(`${LANDSLIDE_TOP} Details below.`);
    expect(await timed({ metAlerts: { getWarnings: hangs }, floods: hangs })).toEqual({ text: TODAY, took: 10_000 });
  });

  it('a late failure of each read is handled, and floods after 9.9 s are shown', async () => {
    const late = after(10_100, () => Promise.reject(new Error('late')));
    expect((await timed({ metAlerts: { getWarnings: late }, landslides: late, avalanche: late, floods: late })).text).toBe(TODAY);
    expect((await timed({ metAlerts: MET_DOWN, floods: after(9_900, FLOOD_READS.read.read) })).text).toContain(FLOOD_TOP);
  });

  it('a flood that ends during the last wait is not counted', async () => {
    vi.setSystemTime(END - 2_000);
    const { text } = await timed({ metAlerts: { getWarnings: after(5_000, met().getWarnings) }, floods: FLOOD_READS.read.read });
    expect(text).toBe(TODAY);
    vi.setSystemTime(END - 2_000);
    const landslide = slide({ allExpires: [undefined] });
    const other = await timed({ floods: after(5_000, FLOOD_READS.read.read), landslides: list({ warnings: [landslide] }) });
    expect(other.text).toContain(QUIET_FLOODS);
  });

  it('with the time of the call used up the floods say so, and the landslides are still there', async () => {
    const service = new LandslideWarningsService({ hazard: 'flood', origin: 'http://127.0.0.1:1' });
    const text = await runWithToolBudget(0, () => ask({
      metAlerts: MET_DOWN, landslides: list({ warnings: [slide()] }), floods: () => service.getWarnings()
    }));
    expect(text).toContain(failedFloods('timed out'));
    expect(text).toContain(LANDSLIDE_TOP);
  });
});

describe('at summary, how to see the texts', () => {
  const floods = FLOOD_READS.read.read;
  const landslides = list({ warnings: [slide()] });
  const args = { detail: 'summary' };

  it.each<[string, Asked]>([
    ['a warning in the list of MET Norway', { metAlerts: met(FINNMARK) }],
    ['a quiet list of MET Norway', {}],
    ['no list of MET Norway', { metAlerts: MET_DOWN }]
  ])('%s: said once', async (name, main) => {
    for (const reads of [{ floods, landslides }, { floods }, { floods: list(), landslides }]) {
      const text = await ask({ ...main, ...reads, args });
      expect(text.split(HINT)).toHaveLength(2);
      expect(text).not.toContain('Details below.');
    }
    const both = await ask({ ...main, floods, landslides, args });
    const hint = name.startsWith('a warning') ? '' : ` ${HINT} for the warnings themselves.`;
    expect(both).toContain(`${FLOOD_TOP}${hint}\n\n${LANDSLIDE_TOP}\n\n`);
  });
});

it('the log has the reason by its class, no place and no title', async () => {
  await ask({ metAlerts: met(FINNMARK), floods: FLOOD_READS.read.read });
  await ask({ metAlerts: MET_DOWN, floods: FLOOD_READS.read.read });
  const fields = { service: 'MeteoAlarm', name: 'MeteoAlarmRequestError' };
  expect(warn.mock.calls).toEqual([
    ['MeteoAlarm unavailable, answered from the list of MET Norway', fields],
    ['MeteoAlarm unavailable, answered from the warnings of NVE', fields]
  ]);
  warn.mockClear();
  await ask({ metAlerts: MET_DOWN, landslides: list({ warnings: [slide()] }), floods: failing(new TypeError('secret 60.168')) });
  expect(warn.mock.calls.map(([message]: unknown[]) => message)).toEqual([
    'NVE flood warnings unavailable', 'MeteoAlarm unavailable, answered from the warnings of NVE'
  ]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
});

it('300 made combinations: never a ✅, and every warning in force is shown or counted', async () => {
  // A small fixed generator (mulberry32), so that a failure repeats.
  let seed = 20230808;
  const random = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (limit: number): number => Math.floor(random() * limit);
  const pick = <T>(values: readonly T[]): T => values[below(values.length)];
  const FAR = [[[70, 25], [70, 26], [71, 26], [71, 25], [70, 25]]] as const;

  interface Made { read: Read; ok: boolean; forPoint: number; elsewhere: number; unread: number; titled: boolean }
  const make = (word: string): Made => {
    const [forPoint, elsewhere, ended, unread, notCounted] = pick([
      [0, 0, 0, 0, 0], [0, 0, 3, 0, 1], [below(30), below(30), below(3), below(3), below(3)], [0, below(20), 0, 0, 0], [0, 0, 0, 1, 0]
    ]);
    if (random() < 0.25) {
      return { read: failing(new LandslideWarningsError('not available')), ok: false, forPoint: 0, elsewhere: 0, unread: 0, titled: false };
    }
    const some = (count: number, kind: string, fields: () => Partial<LandslideWarning>): LandslideWarning[] =>
      Array.from({ length: count }, (_value, at) =>
        recorded(`${word} ${kind} ${at}`, { colour: pick(['red', 'orange', 'yellow', undefined]), ...fields() }));
    const titled = random() < 0.5;
    const warnings = [
      ...some(forPoint, 'here', () => ({ outlineComplete: random() < 0.7 })),
      ...some(elsewhere, 'away', () => ({ rings: FAR })),
      ...some(ended, 'ended', () => ({ allExpires: ['2023-08-08T06:59:00+02:00'] }))
    ];
    const messages = (count: number, kind: string): LandslideList['unread'] =>
      Array.from({ length: count }, (_value, at) => (titled ? { title: `${word} ${kind} ${at}` } : {}));
    return {
      read: list({ warnings, unread: messages(unread, 'unread'), notCounted: messages(notCounted, 'other') }),
      ok: true, forPoint, elsewhere, unread, titled: titled && unread > 0
    };
  };
  const base = recordedFlood('red');
  const recorded = (name: string, fields: Partial<LandslideWarning>): LandslideWarning =>
    ({ ...base, identifier: name, event: name, headline: name, title: name, ...fields });

  const numbersOf = (section: string): { forPoint: number; elsewhere: number; unread: number } => ({
    forPoint: Number(/\*\*For your point: (\d+)\*\*/.exec(section)?.[1] ?? 0),
    elsewhere: Number(/\*\*Elsewhere in Norway: (\d+)\*\*/.exec(section)?.[1] ?? 0),
    unread: Number(/⚠️ \*\*(\d+) \w+ warnings? could not be read/.exec(section)?.[1] ?? 0)
  });

  let withList = 0;
  let nveAlone = 0;
  let refused = 0;
  for (let run = 0; run < 300; run += 1) {
    const flood = make('Flood');
    const landslide = make('Slide');
    const metRead = pick(['on the mainland', 'none', 'failed'] as const);
    const metAlerts = { 'on the mainland': met(FINNMARK, HONEFOSS), none: met(), failed: MET_DOWN }[metRead];
    const held = [flood, landslide].some(({ forPoint, elsewhere, titled }) => forPoint + elsewhere > 0 || titled);
    const asked = { metAlerts, landslides: landslide.read, floods: flood.read };
    const what = `run ${run}`;
    if (!held && metRead !== 'on the mainland') {
      refused += 1;
      expect(await errorOf(asked), what).toMatchObject({ message: TODAY });
      continue;
    }
    if (metRead === 'failed') nveAlone += 1;
    else withList += 1;
    for (const detail of DETAILS) {
      // `ask` holds that there is no ✅ and no `isError`.
      const text = await ask({ ...asked, args: { detail } });
      expect(text, what).toContain(metRead === 'failed' ? LEAD_NVE : flood.ok ? LEAD : LEAD_NO_FLOODS);
      if (metRead === 'on the mainland') {
        expect(text, what).toContain("⚠️ **1 active warning for this point in MET Norway's list**");
        expect(text, what).toContain(detail === 'summary' ? '**Elsewhere in Norway or off its coast:** Yellow: 1' : '- Yellow: Gale 0\n');
      }
      const [, rest] = text.split(FLOODS);
      const [floodSection, others] = rest.split(LANDSLIDES);
      for (const [word, made, section] of [['Flood', flood, floodSection], ['Slide', landslide, others.split(AVALANCHES)[0]]] as const) {
        const { ok, forPoint, elsewhere, unread } = made;
        expect(section.includes('could not be read (not available)'), what).toBe(!ok);
        expect(numbersOf(section), what).toEqual({ forPoint, elsewhere, unread });
        if (detail !== 'summary') {
          const shown = [...section.matchAll(new RegExp(`^\\S+ \\*\\*${word} here \\d+\\*\\*|^- \\w+: ${word} away \\d+$`, 'gmu'))].length;
          const left = [...section.matchAll(/^\*…and (\d+) more warnings?\b/gm)].reduce((sum, match) => sum + Number(match[1]), 0);
          expect(shown + left, what).toBe(forPoint + elsewhere);
        }
        expect(section, what).not.toContain(`${word} ended`);
      }
    }
  }
  expect(withList).toBeGreaterThan(100);
  expect(nveAlone).toBeGreaterThan(30);
  expect(refused).toBeGreaterThan(20);
});
