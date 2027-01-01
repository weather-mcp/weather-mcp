/**
 * get_alerts in mainland Norway when MeteoAlarm fails (plan-norway-fallback-and-event-names D1 to D7): the answer
 * from MET Norway's own list when that list has a warning there, else the error of before.
 *
 * Real handlers, the real error class and the real reader over the recorded list. Every expected text is a literal.
 * The clock stands at 2026-12-25 23:56 UTC, when the list was recorded.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MetAlertsService } from '../../src/services/metAlerts.js';
import { MeteoAlarmRequestError, type MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import { logger } from '../../src/utils/logger.js';
import { readMetAlerts } from '../../src/utils/metAlertsMatch.js';
import { exchange } from '../helpers/meteoAlarmShortList.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

interface Point {
  latitude: number;
  longitude: number;
}
interface Feature {
  geometry?: unknown;
  properties: Record<string, unknown>;
  when?: { interval: string[] };
}
type Alarm = Pick<MeteoAlarmService, 'getWarnings'>;
type MetNorway = Pick<MetAlertsService, 'getWarnings'>;

/** `ice`: three warnings on land of 20 February 2025, from MET Norway's archive (see alerts-norway-point.test.ts). */
const met = JSON.parse(readFileSync(new URL('../fixtures/metalerts-norway.json', import.meta.url), 'utf8')) as {
  features: Feature[];
  ice: Feature[];
};

const OSLO: Point = { latitude: 59.91, longitude: 10.75 };
const HVALER: Point = { latitude: 59.03, longitude: 10.95 };
const TROMSO: Point = { latitude: 69.65, longitude: 18.96 };
const DETAILS = ['summary', 'standard', 'full'];
const CURRENT = '2026-12-25T23:55:58+00:00';

const YR = 'https://www.yr.no/en/weather-warnings';
const LEAD =
  "⚠️ **MeteoAlarm's list for Norway could not be read, so this answer has only MET Norway's own warnings. This is not an all-clear.** " +
  "NVE's flood warnings are only in MeteoAlarm's list. Reason: MeteoAlarm API server error (status 503). For all warnings, see https://www.meteoalarm.org.\n\n";
const NOTE =
  "**Coverage note:** These are MET Norway's own warnings, matched to your point by the areas it draws. These areas are rough, and coastal warnings are drawn only along the shore, so a warning beside your point can matter too. Flood, landslide and avalanche warnings come from NVE (https://www.varsom.no) and are not in this list.\n\n";
const FOOTER =
  '---\n*Data source: MET Norway, MetAlerts (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Warning texts as published, not all fields shown. List of 2026-12-25 23:55 (UTC). Official page: https://www.yr.no/en/weather-warnings*\n';
const HINT = '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n';
const COUNTS_ONLY = '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n';
const NONE_HERE = 'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n';
const ELSEWHERE = '**In force or announced elsewhere in Norway or off its coast, not drawn over this point:**\n';
const AWAY_ONE = `*MET Norway's list has 1 more warning in force or announced, drawn away from the mainland (Yellow: 1): ${YR}*\n\n`;
const AWAY_TWO = `*MET Norway's list has 2 more warnings in force or announced, drawn away from the mainland (Yellow: 2): ${YR}*\n\n`;
const TODAY =
  'MeteoAlarm API server error (status 503). This is not an all-clear. For the official warnings, see https://www.meteoalarm.org or MET Norway.';

const head = ({ latitude, longitude }: Point): string =>
  `# Weather Alerts — Norway\n\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n\n`;

const failure = new MeteoAlarmRequestError('MeteoAlarm API server error (status 503)', true);
const rejecting = (error: Error): { getWarnings: () => Promise<never> } => ({
  getWarnings: async () => {
    throw error;
  }
});
const down = (): Alarm => rejecting(failure);
const metList = (features: readonly unknown[], lastChange: string | null = CURRENT): MetNorway => ({
  getWarnings: async () => {
    const list = readMetAlerts({ features, lastChange });
    if (!list) {
      throw new Error('no list');
    }
    return list;
  }
});

/** One entry with a square of one degree around a point, in GeoJSON's order, or with no outline. */
function feature(event: string, where: Point | undefined, over: Record<string, unknown> = {}): Feature {
  const { latitude: lat, longitude: lon } = where ?? OSLO;
  const square = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([dLon, dLat]) => [lon + dLon / 2, lat + dLat / 2]);
  return {
    geometry: where ? { type: 'Polygon', coordinates: [square] } : null,
    properties: {
      id: `met.${event}`, title: `${event}, title`, eventAwarenessName: event, area: `Area of ${event}`, severity: 'Moderate',
      certainty: 'Likely', awareness_level: '2; yellow; Moderate', status: 'Actual', type: 'Alert', ...over
    },
    when: { interval: ['2026-12-26T06:00:00+00:00', '2026-12-26T22:00:00+00:00'] }
  };
}
const FINNMARK: Point = { latitude: 70, longitude: 25 };
const BEAR_ISLAND: Point = { latitude: 76, longitude: 15 };
const GREEN = { awareness_level: '1; green; Minor' };
const recordedArea = (area: string): Feature[] => met.features.filter(({ properties }) => properties.area === area);

const store = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
const noLookup = {
  reverseCountry: async (): Promise<string | null> => {
    throw new Error('reverse lookup reached');
  }
} satisfies Pick<NominatimService, 'reverseCountry'>;

interface Asked {
  meteoAlarm?: Alarm;
  metAlerts?: MetNorway;
  country?: string;
}

async function ask(point: Point, { meteoAlarm = down(), metAlerts, country = 'no' }: Asked, args: Record<string, unknown> = {}): Promise<string> {
  const result = await handleGetAlerts(
    { ...point, ...args },
    {} as unknown as NOAAService,
    store,
    {} as unknown as GeocodingService,
    meteoAlarm as MeteoAlarmService,
    undefined,
    noLookup,
    undefined,
    undefined,
    undefined,
    country,
    undefined,
    metAlerts
  );
  expect(result).not.toHaveProperty('isError');
  return withoutHazardCounts(result.content.map(({ text }) => text).join(''));
}
/** The text of the error, or a text that no test expects. */
const errorOf = (point: Point, asked: Asked, args: Record<string, unknown> = {}): Promise<string> =>
  ask(point, asked, args).then(text => `ANSWERED ${text}`, (error: unknown) => (error as Error).message);

async function summary(point: Point, metAlerts: MetNorway | undefined, detail: string): Promise<string> {
  const saved = { name: 'Place', ...point, country_code: 'NO', saved_at: 'x', updated_at: 'x' };
  const result = await handleGetWeatherSummary(
    { location_name: 'place', include: ['alerts'], detail },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    { get: () => saved, getAll: () => ({}) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    down() as MeteoAlarmService,
    undefined,
    noLookup as unknown as NominatimService,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    metAlerts as MetAlertsService | undefined
  );
  return withoutHazardCounts(result.content[0].text);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T23:56:00Z') });
  for (const level of ['info', 'warn'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('MeteoAlarm failed, the recorded list of 25 December', () => {
  const GALE =
    '🟡 **Gale** — Yellow (Moderate)\n\n---\n' +
    '**Headline:** Gale, yellow level, Swedish border - Lyngoer, 2026-12-26T12:00:00+00:00, 2026-12-26T21:00:00+00:00\n' +
    '**Severity:** Moderate | **Certainty:** Likely\n**Area:** Swedish border - Lyngoer\n' +
    '**From:** 2026-12-26 12:00 (UTC)\n**Until:** 2026-12-26 21:00 (UTC)\n\n' +
    '**Description:**\n```\nSaturday afternoon increasing to southwest near gale force 7. \n```\n\n' +
    '**Instructions:**\n```\nConsider not taking the boat out: Risk of dangerous situations when in a small boat at sea. ' +
    'Consider not taking the boat out: Risk of dangerous situations when in a small boat at sea. ' +
    'If the engine stops you can float towards land. \n```\n\n';
  // By the end of the interval; the two pairs of equal ends stay in the order of the list.
  const TEN =
    '- Yellow: Gale, yellow level, Ona - Froeya, 2026-12-25T07:00:00+00:00, 2026-12-26T04:00:00+00:00\n' +
    '- Yellow: Gale, yellow level, Halten - Roervik, 2026-12-26T00:00:00+00:00, 2026-12-26T05:00:00+00:00\n' +
    '- Yellow: Gale, yellow level, Froeya - Halten, 2026-12-25T08:00:00+00:00, 2026-12-26T05:00:00+00:00\n' +
    '- Yellow: Gale, yellow level, Melbu - Torsvaag, 2026-12-26T00:00:00+00:00, 2026-12-26T06:00:00+00:00\n' +
    '- Yellow: Gale Force, South Utsire, 26 December 13:00 UTC to 26 December 14:00 UTC.\n' +
    '- Yellow: Gale, yellow level, Karmoey - Slaatteroey, 2026-12-26T11:00:00+00:00, 2026-12-26T14:00:00+00:00\n' +
    '- Yellow: Gale, yellow level, Obrestad - Karmoey, 2026-12-26T10:00:00+00:00, 2026-12-26T15:00:00+00:00\n' +
    '- Yellow: Gale, yellow level, Maaloey - Svinoey, 2026-12-24T19:00:00+00:00, 2026-12-26T20:00:00+00:00\n' +
    '- Yellow: Gale, yellow level, Lyngoer - Oksoey, 2026-12-26T12:00:00+00:00, 2026-12-26T21:00:00+00:00\n' +
    '- Yellow: Gale Force, Froeya Bank, 26 December 22:00 UTC to 27 December 01:00 UTC.\n\n';

  it('Hvaler, the whole answer at standard and at summary', async () => {
    const metAlerts = metList(met.features);
    expect(await ask(HVALER, { metAlerts })).toBe(
      head(HVALER) + LEAD + NOTE + '⚠️ **1 active warning for this point** (it begins later)\n\n' + GALE + ELSEWHERE + TEN +
        '*…and 7 more warnings, mostly Moderate.*\n\n' + AWAY_TWO + HINT + FOOTER
    );
    expect(await ask(HVALER, { metAlerts }, { detail: 'summary' })).toBe(
      head(HVALER) + LEAD + NOTE + '⚠️ **1 active warning for this point** (it begins later)\n\n**For this point:** Yellow: 1\n\n' +
        '**Elsewhere in Norway or off its coast:** Yellow: 17\n\n' + AWAY_TWO + COUNTS_ONLY + FOOTER
    );
  });

  it('at full: the consequences, and no hint', async () => {
    const text = await ask(HVALER, { metAlerts: metList(met.features) }, { detail: 'full' });
    expect(text.startsWith(head(HVALER) + LEAD + NOTE)).toBe(true);
    expect(text).toContain('**Consequences:**\n```\nSea heaps up: Moderate amounts of airborne spray. \n```\n');
    expect(text).not.toContain(HINT);
  });

  it('Oslo: none drawn over the point, the lines, and no hint without a block', async () => {
    const text = await ask(OSLO, { metAlerts: metList(met.features) });
    expect(text.startsWith(head(OSLO) + LEAD + NOTE + NONE_HERE + ELSEWHERE + '- Yellow: Gale, yellow level, Ona - Froeya')).toBe(true);
    expect(text.endsWith('*…and 8 more warnings, mostly Moderate.*\n\n' + AWAY_TWO + FOOTER)).toBe(true);
  });

  it.each<[string, Point, string, string]>([
    ['Oslo', OSLO, 'Parts of Agder and Østlandet', ''],
    ['Vardø', { latitude: 70.37, longitude: 31.1 }, 'Eastern Finnmark', ' (it begins later)']
  ])('the ice warnings of February 2025, %s: the one drawn over it', async (_town, point, area, later) => {
    vi.setSystemTime(new Date('2025-02-21T08:35:00Z'));
    const text = await ask(point, { metAlerts: metList(met.ice, '2025-02-21T08:34:30+00:00') });
    expect(text).toContain(`⚠️ **1 active warning for this point**${later}\n\n🟡 **Ice** — Yellow (Moderate)\n`);
    expect(text).toContain(`\n**Area:** ${area}\n`);
    expect(text.split(ELSEWHERE)[1].match(/^- Yellow: Ice/gm)).toHaveLength(2);
  });

  it('the real service with a refused feed: the reason is its fixed text', async () => {
    const { service } = exchange({ '/api/v1/warnings/feeds-norway': { status: 403, body: 'SENTINEL' } });
    const text = await ask(OSLO, { meteoAlarm: service, metAlerts: metList(met.features) });
    expect(text).toContain(LEAD.replace('MeteoAlarm API server error (status 503)', 'MeteoAlarm API returned status 403'));
    expect(text).not.toContain('SENTINEL');
  });
});

describe('when the list of MET Norway is used', () => {
  it('one with no usable outline is enough', async () => {
    const text = await ask(OSLO, { metAlerts: metList([feature('Fog', undefined)]) });
    expect(text).toBe(
      head(OSLO) + LEAD + NOTE + NONE_HERE + '**Area uncertain (may apply here):** Yellow: 1\n\n' +
        '- Yellow: Fog, title (no usable area published; it may apply here)\n\n' + FOOTER
    );
  });

  it('one far away on the mainland is enough', async () => {
    expect(await ask(OSLO, { metAlerts: metList([feature('Snow', FINNMARK)]) })).toBe(
      head(OSLO) + LEAD + NOTE + NONE_HERE + ELSEWHERE + '- Yellow: Snow, title\n\n' + FOOTER
    );
  });

  it('one away from the mainland is not, and beside another one it is counted', async () => {
    const [far] = recordedArea('A4');
    expect(await errorOf(OSLO, { metAlerts: metList([far]) })).toBe(TODAY);
    expect(await ask(OSLO, { metAlerts: metList([far, ...recordedArea('Halten Bank')]) })).toContain(ELSEWHERE + '- Yellow: Gale Force, Halten Bank, 27 December 00:00 UTC to 27 December 04:00 UTC.\n\n' + AWAY_ONE + FOOTER);
  });

  it.each<[string, Feature[]]>([
    ['empty', []],
    ['with warnings away from the mainland only', [...recordedArea('A4'), ...recordedArea('B4')]],
    ['with green entries only', [feature('Ice', OSLO, GREEN), feature('Fog', undefined, GREEN)]],
    ['with test messages only', [feature('Ice', OSLO, { status: 'Test' })]]
  ])('a list %s: the error of before, at every level', async (_name, features) => {
    for (const detail of DETAILS) {
      expect(await errorOf(OSLO, { metAlerts: metList(features) }, { detail })).toBe(TODAY);
    }
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each<[string, unknown[]]>([['null', [null]], ['an empty object', [{}]]])('an entry with nothing in it (%s) is no warning: the error of before', async (_name, features) => {
    for (const detail of DETAILS) {
      expect(await errorOf(OSLO, { metAlerts: metList(features) }, { detail })).toBe(TODAY);
    }
    expect(await summary(OSLO, metList(features), 'standard')).toBe(await summary(OSLO, undefined, 'standard'));
  });

  it('an entry with nothing in it beside a warning with a title and no outline: both are named', async () => {
    const titled = { geometry: null, properties: { title: 'Gale, title' } };
    expect(await ask(OSLO, { metAlerts: metList([titled]) })).toContain('Gale, title (no usable area published; it may apply here)');
    const both = await ask(OSLO, { metAlerts: metList([null, titled]) });
    expect(both).toContain('Gale, title (no usable area published; it may apply here)');
    expect(both.match(/no usable area published; it may apply here/g)).toHaveLength(2);
  });

  it('a list that is cut or old and shows nothing on the mainland: the error of before', async () => {
    const many = Array.from({ length: 5001 }, () => feature('Over', OSLO, GREEN));
    expect(await errorOf(OSLO, { metAlerts: metList(many) })).toBe(TODAY);
    expect(await errorOf(OSLO, { metAlerts: metList([], '2026-12-25T20:55:59+00:00') })).toBe(TODAY);
  });

  it('an old list, one of unknown age and a cut one are used, with their lines', async () => {
    const ice = feature('Ice', OSLO);
    const old = await ask(OSLO, { metAlerts: metList([ice], '2026-12-25T20:55:59+00:00') });
    expect(old).toContain(LEAD + NOTE + "⚠️ *MET Norway's list was made at 2026-12-25 20:55 (UTC), more than 3 hours ago.");
    expect(old).toContain('⚠️ **1 active warning for this point**');
    expect(await ask(OSLO, { metAlerts: metList([ice], null) })).toContain(NOTE + "⚠️ *MET Norway's list does not say when it was made");
    const cut = [feature('Snow', FINNMARK), ...Array.from({ length: 5000 }, () => feature('Over', OSLO, GREEN))];
    const text = await ask(OSLO, { metAlerts: metList(cut) });
    expect(text).toContain(NOTE + "⚠️ *MET Norway's list was longer than this server reads, so some warnings may be missing here.*\n\n");
    expect(text).toContain("⚠️ **MET Norway's list could not be read whole for this point. This is not an all-clear.**");
    expect(text).toContain('- Yellow: Snow, title\n');
  });

  it('green and test messages beside a warning are named apart', async () => {
    const list = [feature('Snow', FINNMARK), feature('Rain', OSLO, GREEN), feature('Drill', OSLO, { status: 'Test' })];
    expect(await ask(OSLO, { metAlerts: metList(list) })).toContain(
      '- Yellow: Snow, title\n\n**Cancelled, downgraded or test messages:**\n- Cancelled or downgraded: Rain, title\n- Test: Drill, title (test)\n\n' + FOOTER
    );
  });

  it('active_only false: the note about earlier warnings', async () => {
    const text = await ask(OSLO, { metAlerts: metList([feature('Ice', OSLO)]) }, { active_only: false });
    expect(text).toContain(LEAD + NOTE + '*Note: historical alerts are not available for this region — showing current warnings only.*\n\n⚠️');
  });

  it("an error that is not MeteoAlarm's own is the same object, and does not wait for the list", async () => {
    const fault = new TypeError('x is not a function');
    const never: MetNorway = { getWarnings: () => new Promise(() => undefined) };
    for (const metAlerts of [metList(met.features), never]) {
      await expect(ask(OSLO, { meteoAlarm: rejecting(fault), metAlerts })).rejects.toBe(fault);
    }
  });

  it.each<[string, string, Point, string]>([
    ['Sweden', 'se', { latitude: 59.33, longitude: 18.07 }, 'SMHI'],
    ['Great Britain', 'gb', { latitude: 51.5, longitude: -0.12 }, 'UK Met Office']
  ])('%s keeps its error, although the list has warnings', async (_name, country, point, service) => {
    const list = { getWarnings: vi.fn(metList(met.features).getWarnings) };
    expect(await errorOf(point, { metAlerts: list, country })).toBe(TODAY.replace('MET Norway', () => service));
    expect(list.getWarnings).not.toHaveBeenCalled();
  });
});

describe('a list that fails or is slow', () => {
  it('failed: the error of before', async () => {
    expect(await errorOf(OSLO, { metAlerts: rejecting(new Error('no list')) })).toBe(TODAY);
    expect(await errorOf(OSLO, {})).toBe(TODAY);
  });

  it.each([[9_900, false], [10_100, true]])('MeteoAlarm refused at once and the list after %i ms: late %s, never a wait over 10 s', async (delay, late) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: new Date('2026-12-25T23:56:00Z') });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const start = Date.now();
      const after = (fails: boolean): MetNorway => ({
        getWarnings: async () => {
          await new Promise(resolve => setTimeout(resolve, delay));
          if (fails) {
            throw new Error('late');
          }
          return metList(met.features).getWarnings();
        }
      });
      const timed = (metAlerts: MetNorway): Promise<{ text: string; took: number }> =>
        errorOf(OSLO, { metAlerts }).then(text => ({ text, took: Date.now() - start }));
      const answers = Promise.all([timed(after(false)), timed(after(true))]);
      await vi.advanceTimersByTimeAsync(20_000);
      const [good, bad] = await answers;
      expect([good.took, bad.took]).toEqual(late ? [10_000, 10_000] : [9_900, 9_900]);
      expect(good.text.startsWith(late ? TODAY : `ANSWERED ${head(OSLO)}${LEAD}`)).toBe(true);
      expect(bad.text).toBe(TODAY);
      vi.useRealTimers();
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('the reason and the log', () => {
  it('a remote caller gets the same fixed text', async () => {
    const metAlerts = metList(met.features);
    const remote = await runWithCallerAudience(true, () => ask(HVALER, { metAlerts }));
    expect(remote).toBe(await ask(HVALER, { metAlerts }));
    expect(remote).toContain(LEAD);
  });

  it('one warning in the log, with no place and no message', async () => {
    await ask(HVALER, { metAlerts: metList(met.features) });
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      ['MeteoAlarm unavailable, answered from the list of MET Norway', { service: 'MeteoAlarm', name: 'MeteoAlarmRequestError' }]
    ]);
  });
});

it('300 made lists: every warning in force is shown or counted, and never a ✅', async () => {
  // A small fixed generator (mulberry32), so that a failure repeats.
  let seed = 20261226;
  const random = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const LEVELS = ['4; red; Extreme', '3; orange; Severe', '2; yellow; Moderate', '1; green; Minor', undefined];
  type Group = 'over' | 'uncertain' | 'coast' | 'away';
  const PLACES: Record<Group, Point | undefined> = { over: OSLO, uncertain: undefined, coast: FINNMARK, away: BEAR_ISLAND };

  /** All numbers of a line "Red: 1 | Yellow: 2" after a label. */
  const counted = (text: string, label: string): number =>
    [...(text.split(label)[1]?.split('\n')[0] ?? '').matchAll(/: (\d+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
  const awayCount = (text: string): number => Number(/list has (\d+) more warnings? in force/.exec(text)?.[1] ?? 0);

  let answered = 0;
  let refused = 0;
  for (let run = 0; run < 300; run++) {
    const groups: Record<Group, number> = { over: 0, uncertain: 0, coast: 0, away: 0 };
    const kinds: readonly Group[] = pick([['over', 'uncertain', 'coast', 'away'], ['coast', 'away'], ['away'], ['over', 'away']]);
    const features = Array.from({ length: Math.floor(random() * 60) }, (_value, index) => {
      const group = pick(kinds);
      const level = pick(LEVELS);
      const status = pick(['Actual', 'Actual', 'Actual', 'Test']);
      if (status === 'Actual' && level !== LEVELS[3]) {
        groups[group]++;
      }
      return feature(`Warning ${index}`, PLACES[group], { awareness_level: level, status });
    });
    const metAlerts = metList(features);
    if (groups.over + groups.uncertain + groups.coast === 0) {
      refused++;
      expect(await errorOf(OSLO, { metAlerts }), `run ${run}`).toBe(TODAY);
      continue;
    }
    answered++;
    const short = await ask(OSLO, { metAlerts }, { detail: 'summary' });
    expect(
      {
        over: counted(short, '**For this point:**'),
        uncertain: counted(short, '**Area uncertain (may apply here):**'),
        coast: counted(short, '**Elsewhere in Norway or off its coast:**'),
        away: awayCount(short)
      },
      `run ${run}`
    ).toEqual(groups);
    for (const detail of ['standard', 'full']) {
      const text = await ask(OSLO, { metAlerts }, { detail });
      const blocks = [...text.matchAll(/^\S+ \*\*Warning \d+\*\*/gmu)].length;
      const lines = [...text.matchAll(/^- (?:Red|Orange|Yellow|Warning): /gm)].length;
      const left = [...text.matchAll(/^\*…and (\d+) more warnings?\b/gm)].reduce((sum, match) => sum + Number(match[1]), 0);
      expect(blocks + lines + left + awayCount(text), `run ${run} ${detail}`).toBe(groups.over + groups.uncertain + groups.coast + groups.away);
      expect(blocks).toBe(Math.min(groups.over, detail === 'full' ? 25 : 10));
      expect(awayCount(text)).toBe(groups.away);
      expect(text + short).not.toContain('✅');
    }
  }
  expect(answered).toBeGreaterThan(150);
  expect(refused).toBeGreaterThan(30);
});

describe('get_weather_summary', () => {
  it('has the section of get_alerts', async () => {
    for (const point of [OSLO, HVALER, TROMSO]) {
      for (const detail of DETAILS) {
        const section = (await ask(point, { metAlerts: metList(met.features) }, { detail })).trim();
        const text = await summary(point, metList(met.features), detail);
        expect(text).toContain(section);
        expect(text).not.toContain('(unavailable)');
      }
    }
  });

  it('with a quiet list it is as without one', async () => {
    const text = await summary(OSLO, metList([]), 'standard');
    expect(text).toBe(await summary(OSLO, undefined, 'standard'));
    expect(text).toContain(`## alerts (unavailable)`);
    expect(text).toContain(TODAY);
  });
});
