/**
 * get_alerts in mainland Norway (plan-norway-point-warnings D5 to D11, plan-norway-outline-margin): the warnings for
 * the point first, those within 5 km of it included, and every warning that the one list of the country showed still
 * there.
 *
 * Real handlers and the real MeteoAlarm service over recorded bodies, MET Norway's service planted. Every expected
 * text is a literal. The clock stands at 2026-12-25 23:56 UTC, when the two lists were recorded.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MetAlertsService } from '../../src/services/metAlerts.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { MeteoAlarmWarning, MeteoAlarmWarningList } from '../../src/types/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';
import { readMetAlerts } from '../../src/utils/metAlertsMatch.js';
import { madeWarning, warningList, type ListFacts } from '../helpers/meteoAlarmAnswer.js';
import { exchange } from '../helpers/meteoAlarmShortList.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

interface Point {
  latitude: number;
  longitude: number;
}
interface Entry {
  alert: { info: Array<Record<string, unknown>> } & Record<string, unknown>;
}
const recorded = JSON.parse(
  readFileSync(new URL('../fixtures/meteoalarm-norway.json', import.meta.url), 'utf8')
) as { inForce: Entry[]; aanaSira: Entry; flood: Entry };

interface Feature {
  geometry?: unknown;
  properties: Record<string, unknown>;
  when: { interval: string[] };
}
/**
 * MET Norway's list of the same minute, with fewer positions in an outline. `ice` are its three ice warnings on
 * land of 20 February 2025, from its archive: that is an RSS list with latitude first, turned here to GeoJSON's
 * longitude first. `meteoAlarm20250221` is what MeteoAlarm's archived short list held on 21 February at 08:35 UTC.
 */
const met = JSON.parse(readFileSync(new URL('../fixtures/metalerts-norway.json', import.meta.url), 'utf8')) as {
  lastChange: string;
  features: Feature[];
  ice: Feature[];
  meteoAlarm20250221: Array<{ identifier: string; event: string; areaDesc: string[]; sent: string; expires: string; polygons: string[] }>;
};

const OSLO: Point = { latitude: 59.91, longitude: 10.75 };
const HVALER: Point = { latitude: 59.03, longitude: 10.95 };
const DETAILS = ['summary', 'standard', 'full'];

/** Above an answer that lists no MeteoAlarm warning. */
const NOTE =
  "**Coverage note:** All warnings in MeteoAlarm's list for Norway are included, those for your point first. They are matched by the areas that the warning services draw. These areas are rough, and coastal warnings are drawn only along the shore, so a warning beside your point can matter too. Avalanche warnings come from NVE (https://www.varsom.no); none was seen in this list in an earlier check.\n\n";
/** Above one that lists some, and the same when not all of them could be read. */
const GROUPED_NOTE =
  "**Coverage note:** All warnings in MeteoAlarm's list for Norway are included, those for your point first. They are matched by the areas that the warning services draw. These areas are rough, and coastal warnings are drawn only along the shore, so a warning drawn within 5 km of your point is listed with those for your point, and one farther away can matter too. Avalanche warnings come from NVE (https://www.varsom.no); none was seen in this list in an earlier check.\n\n";
const GROUPED_NOTE_UNREAD = GROUPED_NOTE.replace(
  "All warnings in MeteoAlarm's list for Norway are included, those for your point first.",
  'The MeteoAlarm warnings we could read for Norway are grouped below, those for your point first.'
);
const OLD_NOTE =
  '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. Warnings below may not affect your exact location.\n\n';
const NONE_DRAWN =
  '**For your point: none drawn over it or within 5 km. This is not an all-clear.** The warnings below are elsewhere in Norway, and one beside your point can matter too.\n\n';
const HINT = '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n';
const COUNTS_ONLY =
  '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n';
const METEOALARM_FOOTER =
  '---\n*Data source: EUMETNET – MeteoAlarm (national warnings: MET Norway). Alerts shown unmodified as issued; times as published.*\n' +
  '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are possible. For the most up-to-date awareness information as published by the participating National Meteorological and Hydrological Services, please refer to www.meteoalarm.org."*\n';
const AREA_NOTE = '**Area note:** no usable area published; it may apply to your point\n';
const NEAR_NOTE = '**Area note:** drawn beside your point, within 5 km, not over it\n';
const ONE_NEAR = '*1 of them is not drawn over your point, but within 5 km of it.*\n\n';

const head = ({ latitude, longitude }: Point): string =>
  `# Weather Alerts — Norway\n\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n\n`;

/** A square of one degree around a point. */
const around = ({ latitude, longitude }: Point): Array<[number, number]> => [
  [latitude - 0.5, longitude - 0.5],
  [latitude + 0.5, longitude - 0.5],
  [latitude + 0.5, longitude + 0.5],
  [latitude - 0.5, longitude + 0.5],
  [latitude - 0.5, longitude - 0.5]
];
/** The centre of such a square due north of a point, whose nearest edge is `km` kilometres away. */
const northOf = ({ latitude, longitude }: Point, km: number): Point => ({ latitude: latitude + 0.5 + km / 111.195, longitude });
const FINNMARK: Point = { latitude: 70, longitude: 25 };
const made = (event: string, where: Point | undefined, over: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning =>
  madeWarning({
    event,
    identifier: event,
    areaDesc: [`Area of ${event}`],
    rings: where ? [around(where)] : [],
    outlineComplete: where !== undefined,
    ...over
  });

/** The block of `made(event, …)` at `standard`. */
const block = (event: string, { colour = 'Yellow', severity = 'Moderate', mark = '🟡', note = '' } = {}): string =>
  `${mark} **${event}** — ${colour} (${severity})\n\n---\n**Severity:** ${severity} | **Urgency:** Expected | **Certainty:** Likely\n` +
  `**Area:** Area of ${event}\n${note}**Issued:** 2026-12-24 08:16 (+01:00)\n**Expires:** 2099-12-31 23:00 (+01:00)\n\n`;

interface Sources {
  meteoAlarm: Pick<MeteoAlarmService, 'getWarnings'>;
  metAlerts?: Pick<MetAlertsService, 'getWarnings'>;
}

/** MET Norway's list made at the time of the test, with these entries. */
const metList = (features: unknown[] = [], lastChange: string | null = '2026-12-25T23:55:58+00:00'): Pick<MetAlertsService, 'getWarnings'> => ({
  getWarnings: vi.fn(async () => {
    const list = readMetAlerts({ features, lastChange });
    if (!list) {
      throw new Error('no list');
    }
    return list;
  })
});
const planted = (warnings: MeteoAlarmWarning[], facts?: ListFacts): Pick<MeteoAlarmService, 'getWarnings'> => ({
  getWarnings: vi.fn(async (): Promise<MeteoAlarmWarningList> => warningList(warnings, facts))
});
const fromFeed = (...warnings: unknown[]): Pick<MeteoAlarmService, 'getWarnings'> =>
  exchange({ '/api/v1/warnings/feeds-norway': JSON.stringify({ warnings }) }).service;

const noLookup = {
  reverseCountry: async (): Promise<string | null> => {
    throw new Error('reverse lookup reached');
  }
} satisfies Pick<NominatimService, 'reverseCountry'>;
const store = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;

async function ask(point: Point, sources: Sources, args: Record<string, unknown> = {}, country = 'no'): Promise<string> {
  const result = await handleGetAlerts(
    { ...point, ...args },
    {} as unknown as NOAAService,
    store,
    {} as unknown as GeocodingService,
    sources.meteoAlarm as MeteoAlarmService,
    undefined,
    noLookup,
    undefined,
    undefined,
    undefined,
    country,
    undefined,
    sources.metAlerts
  );
  expect(result).not.toHaveProperty('isError');
  return withoutHazardCounts(result.content.map(({ text }) => text).join(''));
}

async function summary(point: Point, sources: Sources, args: Record<string, unknown> = {}): Promise<string> {
  const saved = { name: 'Place', ...point, country_code: 'NO', saved_at: 'x', updated_at: 'x' };
  const result = await handleGetWeatherSummary(
    { location_name: 'place', include: ['alerts'], ...args },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    { get: () => saved, getAll: () => ({}) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    sources.meteoAlarm as MeteoAlarmService,
    undefined,
    noLookup as unknown as NominatimService,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    sources.metAlerts as MetAlertsService
  );
  return withoutHazardCounts(result.content[0].text);
}

/** The events of the blocks between two texts, in order. */
const headlines = (text: string): string[] => [...text.matchAll(/^\*\*Headline:\*\* (.*)$/gm)].map(match => match[1]);
const events = (text: string): string[] => [...text.matchAll(/^\S+ \*\*([^*]+)\*\* — /gmu)].map(match => match[1]);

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

describe('the recorded list of 25 December', () => {
  const LYNGOER = 'Gale, yellow level, Swedish border - Lyngoer';

  it('Hvaler: the gale over the point first, then the eight others', async () => {
    const text = await ask(HVALER, { meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList() });
    expect(text.startsWith(head(HVALER) + GROUPED_NOTE + '⚠️ **9 active warnings for Norway** (6 of them begin later)\n\n**For your point: 1** (Yellow: 1)\n\n🟡 **Gale** — Yellow (Moderate)\n')).toBe(true);
    const [forPoint, elsewhere] = text.split('**Elsewhere in Norway: 8** (Yellow: 8)\n\n');
    expect(headlines(forPoint)).toEqual([LYNGOER]);
    expect(new Set(headlines(elsewhere)).size).toBe(8);
    expect(headlines(elsewhere)).not.toContain(LYNGOER);
    expect(text).toContain(HINT + METEOALARM_FOOTER);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('Area note');
  });

  it('Oslo: none drawn over the point, and all nine below', async () => {
    const text = await ask(OSLO, { meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList() });
    expect(text.startsWith(head(OSLO) + GROUPED_NOTE + '⚠️ **9 active warnings for Norway** (6 of them begin later)\n\n' + NONE_DRAWN + '**Elsewhere in Norway: 9** (Yellow: 9)\n\n🟡 **Gale**')).toBe(true);
    expect(new Set(headlines(text)).size).toBe(9);
    expect(text).not.toContain('✅');
  });

  it('summary: the counts as before, then the two groups without blocks', async () => {
    const sources = (): Sources => ({ meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList() });
    const counts =
      '⚠️ **9 active warnings for Norway** (6 of them begin later)\n\n**By severity:** Moderate: 9\n**By colour:** Yellow: 9\n**Issued:** 2026-12-25 07:55 (+00:00) to 2026-12-25 19:01 (+00:00)\n\n';
    expect(await ask(HVALER, sources(), { detail: 'summary' })).toContain(
      head(HVALER) + GROUPED_NOTE + counts + '**For your point: 1** (Yellow: 1)\n\n**Elsewhere in Norway: 8** (Yellow: 8)\n\n' + COUNTS_ONLY + METEOALARM_FOOTER
    );
    expect(await ask(OSLO, sources(), { detail: 'summary' })).toContain(
      head(OSLO) + GROUPED_NOTE + counts + NONE_DRAWN + '**Elsewhere in Norway: 9** (Yellow: 9)\n\n' + COUNTS_ONLY + METEOALARM_FOOTER
    );
  });

  it('an NVE flood with a region and no outline is for the point, with the note', async () => {
    const text = await ask(OSLO, { meteoAlarm: fromFeed(...recorded.inForce, recorded.flood), metAlerts: metList() });
    expect(text).toContain(
      '⚠️ **10 active warnings for Norway** (6 of them begin later)\n\n**For your point: 1** (Yellow: 1)\n\n' +
        '*1 of them has no usable area published, so it may apply to your point.*\n\n🟡 **Flood risk** — Yellow (Moderate)\n'
    );
    expect(text).toContain(`**Area:** Vestland, Rogaland og helt vest i Agder\n${AREA_NOTE}`);
    expect(text).toContain('**Elsewhere in Norway: 9** (Yellow: 9)\n\n');
  });
});

describe('the two groups', () => {
  it('a whole answer: one drawn over the point, two with no outline, one elsewhere', async () => {
    const warnings = [
      made('Snow', FINNMARK),
      made('Flood', undefined),
      made('Ice', OSLO),
      made('Rain', undefined, { colour: 'orange', areaDesc: [] })
    ];
    const rain = block('Rain', { colour: 'Orange', mark: '🟠', note: AREA_NOTE }).replace('**Area:** Area of Rain\n', '');
    const text = await ask(OSLO, { meteoAlarm: planted(warnings), metAlerts: metList() });
    expect(text).toContain(
      head(OSLO) + GROUPED_NOTE + '⚠️ **4 active warnings for Norway**\n\n**For your point: 3** (Orange: 1 | Yellow: 2)\n\n' +
        '*2 of them have no usable area published, so they may apply to your point.*\n\n' +
        rain + block('Flood', { note: AREA_NOTE }) + block('Ice') +
        '**Elsewhere in Norway: 1** (Yellow: 1)\n\n' + block('Snow') + HINT + METEOALARM_FOOTER
    );
  });

  it('all for the point: no second group', async () => {
    const text = await ask(OSLO, { meteoAlarm: planted([made('Ice', OSLO)]), metAlerts: metList() });
    expect(text).toContain('**For your point: 1** (Yellow: 1)\n\n' + block('Ice') + HINT);
    expect(text).not.toContain('Elsewhere in Norway');
  });

  it('a colour that is no plain word stays on its line', async () => {
    const text = await ask(OSLO, { meteoAlarm: planted([made('Ice', OSLO, { colour: 'red\n# x' }), made('Snow', OSLO, { colour: undefined })]), metAlerts: metList() });
    expect(text).toContain('**For your point: 2** (Red # x: 1 | Unknown: 1)\n\n');
  });

  it.each([['unreadable entries', { unreadableCount: 1 }], ['the short list', { listUpdated: '2026-12-25T23:50:00Z' }]])(
    'with %s the lines on them stay above the headline',
    async (_name, facts) => {
      const text = await ask(OSLO, { meteoAlarm: planted([made('Snow', FINNMARK)], facts), metAlerts: metList() });
      expect(text).toMatch(/\n\n(?:⚠️ \*1 entry in the MeteoAlarm feed could not be read|\*MeteoAlarm's full list for Norway did not arrive)[^\n]*\n\n⚠️ \*\*1 active warning for Norway\*\*\n\n/);
      expect(text).toContain(head(OSLO) + GROUPED_NOTE_UNREAD);
      expect(text).toContain(NONE_DRAWN.replace('within 5 km', 'within 5 km among the warnings we could read'));
      expect(text).not.toContain('✅');
    }
  );

  it('active_only false: the note about earlier warnings', async () => {
    const text = await ask(OSLO, { meteoAlarm: planted([made('Ice', OSLO)]), metAlerts: metList() }, { active_only: false });
    expect(text).toContain(GROUPED_NOTE + '*Note: historical alerts are not available for this region — showing current warnings only.*\n\n⚠️');
  });
});

describe('nothing that was shown disappears', () => {
  const several = (count: number, name: string, where: Point, over: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning[] =>
    Array.from({ length: count }, (_value, index) => made(`${name} ${index + 1}`, where, over));

  it('twelve yellow over the point do not push out the red one elsewhere', async () => {
    const warnings = [...several(12, 'Wind', OSLO), made('Storm', FINNMARK, { colour: 'red', severity: 'Extreme' })];
    const text = await ask(OSLO, { meteoAlarm: planted(warnings), metAlerts: metList() });
    expect(text).toContain(
      block('Wind 10') + '*…and 2 more warnings, mostly Moderate. Use detail="full" to see more.*\n\n**Elsewhere in Norway: 1** (Red: 1)\n\n' +
        block('Storm', { colour: 'Red', severity: 'Extreme', mark: '🔴' })
    );
    expect(events(text)).toHaveLength(11);
  });

  it('ten orange elsewhere and one yellow over the point: all eleven', async () => {
    const warnings = [...several(10, 'Storm', FINNMARK, { colour: 'orange' }), made('Ice', OSLO)];
    const text = await ask(OSLO, { meteoAlarm: planted(warnings), metAlerts: metList() });
    expect(events(text)).toEqual(['Ice', ...Array.from({ length: 10 }, (_value, index) => `Storm ${index + 1}`)]);
    expect(text).not.toContain('more warning');
  });

  it('each group names the levels it leaves out', async () => {
    const warnings = [...several(26, 'Storm', FINNMARK, { colour: 'orange' }), ...several(27, 'Wind', OSLO, { colour: 'orange' })];
    const text = await ask(OSLO, { meteoAlarm: planted(warnings), metAlerts: metList() }, { detail: 'full' });
    expect(text).toContain('*…and 2 more warnings (2 orange), mostly Moderate.*\n\n**Elsewhere in Norway: 26** (Orange: 26)\n\n');
    expect(text).toContain('*…and 1 more warning (1 orange), mostly Moderate.*\n\n---');
  });

  it('500 made lists: every block of the old order is in the new answer', async () => {
    // A small fixed generator (mulberry32), so that a failure repeats.
    let seed = 20261225;
    const random = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
    const COLOURS = ['red', 'orange', 'yellow', undefined];
    const SEVERITIES = ['Extreme', 'Severe', 'Moderate', 'Minor', undefined];
    // The order of the one list, written here and not imported: the colour (an unknown one by its severity, never
    // below yellow), then the severity, then the earliest end; equal ones stay as they came.
    const colourRank = ({ colour, severity }: MeteoAlarmWarning): number =>
      colour === undefined ? Math.min(severityRank(severity), 2) : COLOURS.indexOf(colour);
    const severityRank = (severity: string | undefined): number => (severity === undefined ? 4 : SEVERITIES.indexOf(severity));
    const old = (a: MeteoAlarmWarning, b: MeteoAlarmWarning): number =>
      colourRank(a) - colourRank(b) || severityRank(a.severity) - severityRank(b.severity) ||
      Date.parse(a.expires ?? '') - Date.parse(b.expires ?? '');

    let mixed = 0;
    let beside = 0;
    for (let run = 0; run < 500; run++) {
      const warnings = Array.from({ length: Math.floor(random() * 45) + 1 }, (_value, index) =>
        made(`Warning ${index}`, pick([OSLO, northOf(OSLO, 2), FINNMARK, undefined]), {
          colour: pick(COLOURS),
          severity: pick(SEVERITIES),
          expires: `2026-12-${pick(['26', '27', '28'])}T12:00:00+00:00`
        })
      );
      for (const [detail, limit] of [['standard', 10], ['full', 25]] as const) {
        const text = await ask(OSLO, { meteoAlarm: planted(warnings), metAlerts: metList() }, { detail });
        const areas = [...text.matchAll(/^\*\*Area:\*\* Area of (.*)$/gm)].map(match => match[1]);
        const shown = new Set(areas);
        // Also those that the answer showed before the margin: the first of the group for the point, then of the rest.
        const inOrder = [...warnings].sort(old);
        const direct = ({ rings, outlineComplete }: MeteoAlarmWarning): boolean =>
          outlineComplete !== true || rings?.[0][0][0] === around(OSLO)[0][0];
        const expected = [
          ...new Set([inOrder, inOrder.filter(direct), inOrder.filter(warning => !direct(warning))].flatMap(list => list.slice(0, limit)))
        ].map(({ event }) => event);
        expect(expected.filter(event => !shown.has(event ?? '')), `run ${run}, ${detail}`).toEqual([]);
        expect(areas).toHaveLength(shown.size);
        expect(text).not.toContain('✅');
        mixed += shown.size > limit ? 1 : 0;
        beside += text.includes(NEAR_NOTE) ? 1 : 0;
      }
    }
    expect(mixed).toBeGreaterThan(100);
    expect(beside).toBeGreaterThan(100);
  });
});

describe('where nothing changes', () => {
  it("Oslo without MET Norway's service: the answer of before, whole", async () => {
    const text = await ask(OSLO, { meteoAlarm: planted([made('Snow', FINNMARK), made('Flood', undefined)]) });
    expect(text).toBe(head(OSLO).replace(/\n\n$/, '\n') + OLD_NOTE + '⚠️ **2 active warnings for Norway**\n\n' + block('Snow') + block('Flood') + HINT + METEOALARM_FOOTER);
  });

  it('Copenhagen with the same service: country level, as before', async () => {
    const metAlerts = metList();
    const text = await ask({ latitude: 55.68, longitude: 12.57 }, { meteoAlarm: planted([made('Snow', FINNMARK)]), metAlerts }, {}, 'dk');
    expect(text).toContain(OLD_NOTE + '⚠️ **1 active warning for Denmark**\n\n' + block('Snow') + HINT);
    expect(metAlerts.getWarnings).not.toHaveBeenCalled();
  });
});

const ALSO_READ = '*Also read: MET Norway, MetAlerts (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). List of 2026-12-25 23:55 (UTC).*\n';
const FAILED =
  "⚠️ *MET Norway's own list could not be read, so a warning that MeteoAlarm lacks may be missing here.*\n\n";
const OLD =
  "⚠️ *MET Norway's list was made at 2026-12-25 20:55 (UTC), more than 3 hours ago. It is normally renewed within minutes, so newer warnings may be missing here.*\n\n";
const NO_TIME =
  "⚠️ *MET Norway's list does not say when it was made, so it may be old and newer warnings may be missing here.*\n\n";
const CUT = "⚠️ *MET Norway's list was longer than this server reads, so some warnings may be missing here.*\n\n";
const QUIET = '✅ **No active weather alerts for Norway.**\n\n';
const NOT_CONFIRMED = "ℹ️ **No active weather alert for Norway in MeteoAlarm's list. This is not an all-clear.**\n\n";
const MET_HAS_OTHERS =
  "ℹ️ **MeteoAlarm lists no active weather alert for Norway, but MET Norway's own list does. This is not an all-clear.**\n\n";
const NONE_IN_METEOALARM = "**For your point: none in MeteoAlarm's list.**\n\n";
const AWAY_ELEVEN =
  "*MET Norway's own list has 11 more warnings in force or announced that are not in MeteoAlarm's list, none drawn over your point (Yellow: 11): https://www.yr.no/en/weather-warnings*\n\n";
const AWAY_ONE =
  "*MET Norway's own list has 1 more warning in force or announced that is not in MeteoAlarm's list, not drawn over your point (Yellow: 1): https://www.yr.no/en/weather-warnings*\n\n";
const CURRENT = '2026-12-25T23:55:58+00:00';
/** Above an answer that lists no MeteoAlarm warning, when not all of the list could be read. */
const NOTE_NOT_WHOLE =
  "**Coverage note:** MeteoAlarm's list for Norway was not read whole, so a warning in it can be missing here. Warnings are matched by the areas that the warning services draw. These areas are rough, and coastal warnings are drawn only along the shore, so a warning beside your point can matter too. Avalanche warnings come from NVE (https://www.varsom.no); none was seen in this list in an earlier check.\n\n";
const ONE_UNREAD = '⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*\n\n';
const UNREAD_NOTHING =
  "ℹ️ **No active weather alert for Norway among the entries of MeteoAlarm's list that could be read. This is not an all-clear.**\n\n";
const UNREAD_MET_HAS_OTHERS =
  "ℹ️ **No active weather alert for Norway among the entries of MeteoAlarm's list that could be read, but MET Norway's own list has a warning. This is not an all-clear.**\n\n";
const SHORT_LIST_NOTE =
  "*MeteoAlarm's full list for Norway did not arrive, so this answer uses its short list (updated 2026-12-25 23:55 (+00:00)). The list covers today and normally tomorrow; warnings that start later and warnings with no end time are not in it. For all warnings, see https://www.meteoalarm.org or MET Norway.*\n\n";

/** A feature of MET Norway's list, drawn as a square around a point, or with no outline. */
const feature = (event: string, where: Point | undefined, over: Record<string, unknown> = {}): Feature => ({
  ...(where
    ? { geometry: { type: 'Polygon', coordinates: [around(where).map(([lat, lon]) => [lon, lat])] } }
    : {}),
  properties: {
    id: `met.${event}`,
    title: `${event}, title`,
    eventAwarenessName: event,
    area: `Area of ${event}`,
    awareness_level: '2; yellow; Moderate',
    severity: 'Moderate',
    certainty: 'Likely',
    status: 'Actual',
    type: 'Alert',
    ...over
  },
  when: { interval: ['2026-12-26T06:00:00+00:00', '2026-12-26T22:00:00+00:00'] }
});
const metBlock = (event: string, { colour = 'Yellow', severity = 'Moderate', mark = '🟡', note = '' } = {}): string =>
  `${mark} **${event}** — ${colour} (${severity})\n\n---\n**Headline:** ${event}, title\n**Severity:** ${severity} | **Certainty:** Likely\n` +
  `**Area:** Area of ${event}\n${note}**From:** 2026-12-26 06:00 (UTC)\n**Until:** 2026-12-26 22:00 (UTC)\n\n`;
const recordedA4 = met.features.filter(({ properties }) => properties.area === 'A4');
const recordedBank = met.features.filter(({ properties }) => properties.area === 'Halten Bank');
const only = (event: string, colours = 'Yellow: 1'): string =>
  `**Only in MET Norway's own list, drawn over your point: 1** (${colours})\n\n${event}`;
const uncertainOnly = (colours: string): string =>
  `**Only in MET Norway's own list, area uncertain (may apply here):** ${colours}\n\n`;
const failing = (error: Error): Pick<MetAlertsService, 'getWarnings'> => ({
  getWarnings: vi.fn(async () => {
    throw error;
  })
});

describe("the recorded lists: MET Norway's own beside MeteoAlarm's", () => {
  it('Hvaler: the eleven others in one line, the nine in both lists once, and the credit', async () => {
    const text = await ask(HVALER, { meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList(met.features) });
    expect(events(text)).toHaveLength(9);
    expect(text).toContain('**For your point: 1** (Yellow: 1)\n\n');
    expect(text).toContain(AWAY_ELEVEN + HINT + METEOALARM_FOOTER + ALSO_READ);
    expect(text).not.toContain('Only in');
    expect(text.endsWith(ALSO_READ)).toBe(true);
  });

  it('Oslo at every level: none for the point, and the line on the others', async () => {
    for (const detail of DETAILS) {
      const text = await ask(OSLO, { meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList(met.features) }, { detail });
      expect(text).toContain(NONE_DRAWN);
      expect(text).toContain(AWAY_ELEVEN + { summary: COUNTS_ONLY, standard: HINT, full: '' }[detail] + METEOALARM_FOOTER + ALSO_READ);
      expect(text).not.toContain('✅');
    }
  });

  // Three ice warnings on land were in MET Norway's list and not in MeteoAlarm's short list (GOTCHAS G375).
  it.each<[string, Point, string, string[]]>([
    ['Oslo', OSLO, "none in MeteoAlarm's list.**\n\n", ['Parts of Agder and Østlandet']],
    ['Hamar', { latitude: 60.79, longitude: 11.07 }, "none in MeteoAlarm's list.**\n\n", ['Parts of Østlandet']],
    ['Vardø', { latitude: 70.37, longitude: 31.1 }, '1** (Unknown: 1)\n\n🟡 **Gale**\n', ['Eastern Finnmark']]
  ])('21 February 2025, %s: the ice warning that MeteoAlarm lacked', async (_town, point, forPoint, areas) => {
    vi.setSystemTime(new Date('2025-02-21T08:35:00Z'));
    const entries = met.meteoAlarm20250221.map(({ polygons, areaDesc, identifier, sent, event, expires }) => ({
      alert: {
        identifier, sent, msgType: 'Alert', status: 'Actual',
        info: [{ language: 'en-GB', event, severity: 'Moderate', expires, area: [{ areaDesc: areaDesc[0], polygon: polygons }] }]
      }
    }));
    const text = await ask(point, { meteoAlarm: fromFeed(...entries), metAlerts: metList(met.ice, '2025-02-21T08:34:30+00:00') });
    expect(text).toContain(`⚠️ **12 active warnings for Norway**\n\n**For your point: ${forPoint}`);
    expect(text).toContain(only('🟡 **Ice** — Yellow (Moderate)\n'));
    const [, own] = text.split("**Only in MET Norway's own list");
    expect([...own.split('**Elsewhere in Norway')[0].matchAll(/^\*\*Area:\*\* (.*)$/gm)].map(match => match[1])).toEqual(areas);
    expect(text).toContain("*MET Norway's own list has 2 more warnings in force or announced that are not in MeteoAlarm's list, none drawn over your point (Yellow: 2): ");
  });
});

describe('a warning that only MET Norway has', () => {
  const snow = made('Snow', FINNMARK);
  const ice = feature('Ice', OSLO);

  it('a whole answer: over the point, uncertain and elsewhere, beside a group of each kind', async () => {
    const list = [feature('Storm', FINNMARK), feature('Fog', undefined, { awareness_level: '3; orange; Severe' }), ice];
    const text = await ask(OSLO, { meteoAlarm: planted([snow, made('Rain', OSLO)]), metAlerts: metList(list) });
    expect(text).toBe(
      head(OSLO) + GROUPED_NOTE + '⚠️ **2 active warnings for Norway**\n\n**For your point: 1** (Yellow: 1)\n\n' + block('Rain') +
        only(metBlock('Ice')) + uncertainOnly('Orange: 1') +
        '- Orange: Fog, title (no usable area published; it may apply here)\n\n' +
        '**Elsewhere in Norway: 1** (Yellow: 1)\n\n' + block('Snow') + AWAY_ONE + HINT + METEOALARM_FOOTER + ALSO_READ
    );
  });

  it.each<[string, unknown[], string, string]>([
    ['over the point', [ice], only(metBlock('Ice')), only('')],
    ['of uncertain area', [feature('Fog', undefined)], uncertainOnly('Yellow: 1') + '- Yellow: Fog, title (no usable area published; it may apply here)\n\n', uncertainOnly('Yellow: 1')]
  ])('%s, and none in MeteoAlarm for the point: that is what the line says, at all levels', async (_name, list, shown, counted) => {
    for (const detail of DETAILS) {
      const text = await ask(OSLO, { meteoAlarm: planted([snow]), metAlerts: metList(list) }, { detail });
      expect(text).toContain(NONE_IN_METEOALARM + (detail === 'summary' ? counted : shown) + '**Elsewhere in Norway: 1** (Yellow: 1)\n\n');
      expect(text).not.toContain('none drawn over it');
      expect(text).not.toContain('✅');
    }
  });

  it('with the identifier of either of two equal warnings in MeteoAlarm it is not shown again', async () => {
    const equal = [made('Ice', OSLO, { identifier: 'met.Ice' }), made('Ice', OSLO, { identifier: 'met.Ice.2', sent: '2026-12-25T08:16:10+01:00' })];
    for (const meteoAlarm of [equal, [...equal].reverse()]) {
      const text = await ask(OSLO, { meteoAlarm: planted(meteoAlarm), metAlerts: metList([feature('Ice', OSLO)]) });
      expect(text).toContain('**For your point: 1** (Yellow: 1)');
      expect(text).not.toContain("Only in MET Norway's own list");
    }
  });

  it('with the same identifier it is shown once; with none, or an empty one, it is shown', async () => {
    const both = made('Ice', OSLO, { identifier: 'met.Ice' });
    expect(await ask(OSLO, { meteoAlarm: planted([both]), metAlerts: metList([ice]) })).not.toContain('Only in');
    for (const id of [undefined, null, '', '  ', 7]) {
      // Two empty identifiers do not make one warning.
      const other = made('Ice', OSLO, { identifier: typeof id === 'string' ? id : 'met.Ice' });
      const text = await ask(OSLO, { meteoAlarm: planted([other]), metAlerts: metList([feature('Ice', OSLO, { id })]) });
      expect(text).toContain(only(metBlock('Ice')));
    }
  });

  it('the same area name is not the same warning', async () => {
    const text = await ask(OSLO, { meteoAlarm: planted([made('Rain', OSLO, { areaDesc: ['Area of Ice'] })]), metAlerts: metList([ice]) });
    expect(text).toContain(only(metBlock('Ice')));
  });

  it('in force there and green at MeteoAlarm: shown', async () => {
    const green = made('Ice', OSLO, { identifier: 'met.Ice', colour: 'green' });
    const text = await ask(OSLO, { meteoAlarm: planted([green]), metAlerts: metList([ice]) });
    expect(text).toContain(MET_HAS_OTHERS + "*1 entry not listed: MET Norway marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n" + only(metBlock('Ice')));
  });

  it('green and test messages are not mentioned and remove nothing', async () => {
    const quiet = [
      feature('Rain', OSLO, { id: 'Rain', awareness_level: '1; green; Minor' }),
      feature('Drill', OSLO, { status: 'Test' }),
      feature('Drill 2', FINNMARK, { status: 'Exercise' })
    ];
    const text = await ask(OSLO, { meteoAlarm: planted([made('Rain', OSLO)]), metAlerts: metList(quiet) });
    expect(text).toContain('**For your point: 1** (Yellow: 1)\n\n' + block('Rain') + HINT + METEOALARM_FOOTER + ALSO_READ);
    expect(text).not.toContain('Drill');
    expect(await ask(OSLO, { meteoAlarm: planted([]), metAlerts: metList(quiet) })).toBe(head(OSLO) + NOTE + QUIET + METEOALARM_FOOTER + ALSO_READ);
  });

  it('the highest level first, then the limit; the held list keeps its order', async () => {
    const list = [
      ...Array.from({ length: 10 }, (_value, index) => feature(`Wind ${index + 1}`, OSLO, { severity: 'Severe' })),
      feature('Storm', OSLO, { awareness_level: '3; orange; Severe', severity: 'Minor' })
    ];
    const held = readMetAlerts({ features: list, lastChange: CURRENT });
    if (!held) throw new Error('no list');
    const before = held.entries.map(({ event }) => event);
    const metAlerts = { getWarnings: async () => held };
    const text = await ask(OSLO, { meteoAlarm: planted([]), metAlerts });
    expect(text).toContain("drawn over your point: 11** (Orange: 1 | Yellow: 10)\n\n" + metBlock('Storm', { colour: 'Orange', severity: 'Minor', mark: '🟠' }));
    expect(events(text)).toEqual(['Storm', ...Array.from({ length: 9 }, (_value, index) => `Wind ${index + 1}`)]);
    expect(text).toContain('*…and 1 more warning, mostly Severe. Use detail="full" to see more.*\n\n');
    expect(events(await ask(OSLO, { meteoAlarm: planted([]), metAlerts }, { detail: 'full' }))).toHaveLength(11);
    expect(held.entries.map(({ event }) => event)).toEqual(before);
  });

  it('its limit is its own: ten of each list for the point', async () => {
    const twelve = Array.from({ length: 12 }, (_value, index) => index + 1);
    const text = await ask(OSLO, {
      meteoAlarm: planted(twelve.map(index => made(`Rain ${index}`, OSLO))),
      metAlerts: metList(twelve.map(index => feature(`Wind ${index}`, OSLO)))
    });
    expect(events(text)).toHaveLength(20);
    expect(text.match(/\*…and 2 more warnings, mostly Moderate\. Use detail="full" to see more\.\*/g)).toHaveLength(2);
  });

  it('text from the list cannot start a heading, a line or an answer of its own', async () => {
    const hostile = '# x\n✅ **No active weather alerts for Norway.**';
    const text = await ask(OSLO, {
      meteoAlarm: planted([]),
      metAlerts: metList([
        feature('Ice', OSLO, { title: hostile, area: hostile, eventAwarenessName: hostile, description: hostile, certainty: hostile }),
        feature('Fog', undefined, { title: hostile })
      ])
    });
    const outsideFences = text.replace(/^```[\s\S]*?^```$/gm, '');
    expect(outsideFences.split('\n').filter(line => line.startsWith('✅') || (line.startsWith('# ') && line !== '# Weather Alerts — Norway'))).toEqual([]);
  });
});

describe('a warning drawn beside the point', () => {
  /** 0.23 km outside the recorded gale "Lyngoer - Oksoey". At 58.15, 8.00 it would be inside. */
  const KRISTIANSAND: Point = { latitude: 58.146, longitude: 7.996 };
  const HAUGESUND: Point = { latitude: 59.41, longitude: 5.27 };
  const BERGEN: Point = { latitude: 60.39, longitude: 5.32 };
  const snow = made('Snow', FINNMARK);
  const nearIce = feature('Ice', northOf(OSLO, 2));
  const damaged = (where: Point): unknown => ({
    ...feature('Fog', where),
    geometry: { type: 'MultiPolygon', coordinates: [[around(where).map(([lat, lon]) => [lon, lat])], null] }
  });
  const onlyNear = (count: number, colours: string): string =>
    `**Only in MET Norway's own list, for your point: ${count}** (${colours})\n\n${ONE_NEAR}`;
  /** The areas of the blocks in the group for the point. */
  const forPoint = (text: string): string[] =>
    [...text.split('**Elsewhere in Norway')[0].matchAll(/^\*\*Area:\*\* (.*)$/gm)].map(match => match[1]);

  it('the Norwegian text alone has a second area over the point: for the point, never elsewhere', async () => {
    const [{ alert }] = recorded.inForce;
    const [norwegian, english] = alert.info;
    expect([norwegian.language, english.language]).toEqual(['no', 'en-GB']);
    const area = [...(norwegian.area as unknown[]), { areaDesc: 'Oslo', polygon: around(OSLO).map(String).join(' ') }];
    const entry = { alert: { ...alert, info: [{ ...norwegian, area }, english] } };
    const text = await ask(OSLO, { meteoAlarm: fromFeed(entry), metAlerts: metList() });
    expect(text).toContain('**For your point: 1** (Yellow: 1)\n\n*1 of them has no usable area published, so it may apply to your point.*\n\n');
    expect(text).toContain(AREA_NOTE);
    expect(text).not.toContain('Elsewhere in Norway');
  });

  it('eleven orange ones that draw more in Norwegian do not push out the yellow one over the point', async () => {
    const [{ alert }] = recorded.inForce;
    const [norwegian, english] = alert.info;
    const area = (areaDesc: string, where: Point): object => ({ areaDesc, polygon: around(where).map(String).join(' ') });
    const entry = (name: string, colour: string, shown: object[], hidden: object[]): object => ({
      alert: {
        ...alert,
        identifier: name,
        info: [
          { ...norwegian, area: hidden },
          { ...english, area: shown, parameter: [{ valueName: 'awareness_level', value: `x; ${colour}; x` }] }
        ]
      }
    });
    const [away, more] = [area('Away', FINNMARK), area('More', { latitude: 66, longitude: 14 })];
    const eleven = Array.from({ length: 11 }, (_value, index) => entry(`Language ${index}`, 'orange', [{ ...away, areaDesc: `Away ${index}` }], [away, more]));
    const text = await ask(OSLO, {
      meteoAlarm: fromFeed(...eleven, entry('Over', 'yellow', [area('Oslo', OSLO)], [area('Oslo', OSLO)])),
      metAlerts: metList()
    });
    expect(text).toContain('**For your point: 12** (Orange: 11 | Yellow: 1)\n\n*11 of them have no usable area published');
    expect(forPoint(text)).toEqual([...Array.from({ length: 10 }, (_value, index) => `Away ${index}`), 'Oslo']);
    expect(text.match(/\*…and .*\*/g)).toEqual(['*…and 1 more warning (1 orange), mostly Moderate. Use detail="full" to see more.*']);
  });

  it('Kristiansand, 0.2 km outside the recorded gale: for the point, in get_alerts and in the summary', async () => {
    const sources = (): Sources => ({ meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList(met.features) });
    const text = await ask(KRISTIANSAND, sources());
    expect(text).toContain(GROUPED_NOTE + '⚠️ **9 active warnings for Norway** (6 of them begin later)\n\n**For your point: 1** (Yellow: 1)\n\n' + ONE_NEAR + '🟡 **Gale**');
    expect(forPoint(text)).toEqual(['Lyngoer - Oksoey']);
    expect(text).toContain('**Area:** Lyngoer - Oksoey\n' + NEAR_NOTE);
    expect(text).toContain('**Elsewhere in Norway: 8** (Yellow: 8)\n\n');
    expect(await summary(KRISTIANSAND, sources(), { detail: 'standard' })).toContain(text.trim());
  });

  it('Haugesund: the gale 4.2 km away is near, and the one 8.3 km away is elsewhere', async () => {
    const [near, elsewhere] = (await ask(HAUGESUND, { meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList() })).split('**Elsewhere in Norway');
    expect(near).toContain('**Area:** Karmoey - Slaatteroey\n' + NEAR_NOTE);
    expect(near).not.toContain('**Area:** Obrestad - Karmoey\n');
    expect(elsewhere).toContain('**Area:** Obrestad - Karmoey\n');
  });

  it('Bergen, 7.9 km from an outline in either list: elsewhere, and the line names the 5 km', async () => {
    const away = northOf(BERGEN, 7.9);
    const text = await ask(BERGEN, { meteoAlarm: planted([made('Gale', away)]), metAlerts: metList([feature('Wind', away)]) });
    expect(text).toContain(NONE_DRAWN + '**Elsewhere in Norway: 1** (Yellow: 1)\n\n' + block('Gale') + AWAY_ONE);
  });

  it('only in the list of MET Norway, one over the point and one beside it: blocks, and not in the closing count', async () => {
    const list = [nearIce, feature('Wind', OSLO), feature('Storm', FINNMARK)];
    const blocks = metBlock('Ice', { note: NEAR_NOTE }) + metBlock('Wind');
    for (const detail of DETAILS) {
      const text = await ask(OSLO, { meteoAlarm: planted([made('Rain', OSLO), snow]), metAlerts: metList(list) }, { detail });
      expect(text).toContain(onlyNear(2, 'Yellow: 2') + (detail === 'summary' ? '' : blocks) + '**Elsewhere in Norway: 1** (Yellow: 1)\n\n');
      expect(text).toContain(AWAY_ONE);
    }
  });

  it("beside the point in MET Norway's list and none in MeteoAlarm's group: that is what the line says", async () => {
    const answer = (facts?: ListFacts): Promise<string> =>
      ask(OSLO, { meteoAlarm: planted([snow], facts), metAlerts: metList([nearIce]) });
    const own = onlyNear(1, 'Yellow: 1') + metBlock('Ice', { note: NEAR_NOTE }) + '**Elsewhere in Norway: 1** (Yellow: 1)\n\n';
    expect(await answer()).toContain(NONE_IN_METEOALARM + own);
    for (const facts of [{ unreadableCount: 1 }, { listUpdated: CURRENT }]) {
      const text = await answer(facts);
      expect(text).toContain('**For your point: none among the MeteoAlarm warnings we could read.**\n\n' + own);
      expect(text).not.toContain(NONE_IN_METEOALARM);
    }
  });

  it('an outline that is not whole is uncertain also 1 km away, in both lists', async () => {
    const where = northOf(OSLO, 1);
    const text = await ask(OSLO, { meteoAlarm: planted([made('Rain', where, { outlineComplete: false })]), metAlerts: metList([damaged(where)]) });
    expect(text).toContain(block('Rain', { note: AREA_NOTE }) + uncertainOnly('Yellow: 1') + '- Yellow: Fog, title (no usable area published; it may apply here)\n\n');
    expect(text).not.toContain(NEAR_NOTE);
    expect(text).not.toContain(ONE_NEAR);
  });

  it("MeteoAlarm empty and one beside the point in MET Norway's list: the note of before, no ✅, the block", async () => {
    const answer = (detail: string): Promise<string> => ask(OSLO, { meteoAlarm: planted([]), metAlerts: metList([nearIce]) }, { detail });
    const start = head(OSLO) + NOTE + MET_HAS_OTHERS + onlyNear(1, 'Yellow: 1');
    const nearBlock = metBlock('Ice', { note: NEAR_NOTE });
    expect(await answer('summary')).toBe(start + COUNTS_ONLY + METEOALARM_FOOTER + ALSO_READ);
    expect(await answer('standard')).toBe(start + nearBlock + HINT + METEOALARM_FOOTER + ALSO_READ);
    expect(await answer('full')).toBe(start + nearBlock + METEOALARM_FOOTER + ALSO_READ);
  });

  it('beside a point at the edge of the box and drawn wholly outside it: no ✅ above the block', async () => {
    // The square ends at 1.95 east; the box of the mainland begins at 2 east.
    const text = await ask({ latitude: 65, longitude: 2 }, { meteoAlarm: planted([]), metAlerts: metList([feature('Gale', { latitude: 65, longitude: 1.45 })]) });
    expect(text).toContain(NOTE + NOT_CONFIRMED + onlyNear(1, 'Yellow: 1') + metBlock('Gale', { note: NEAR_NOTE }));
    expect(text).not.toContain('✅');
  });

  it('in the list of MET Norway too 4.9 km is near and 5.1 km is not', async () => {
    const text = await ask(OSLO, {
      meteoAlarm: planted([]),
      metAlerts: metList([feature('Ice', northOf(OSLO, 4.9)), feature('Wind', northOf(OSLO, 5.1))])
    });
    expect(text).toContain(onlyNear(1, 'Yellow: 1') + metBlock('Ice', { note: NEAR_NOTE }) + AWAY_ONE);
  });

  it.each([['standard', 10], ['full', 25]] as const)(
    '%s: those beside the point have a limit of their own, so equal ones never push out one over it',
    async (detail, limit) => {
      const numbers = Array.from({ length: limit + 2 }, (_value, index) => index + 1);
      const last = { colour: 'red', severity: 'Extreme' };
      const inMeteoAlarm = await ask(OSLO, {
        meteoAlarm: planted([...numbers.map(index => made(`Near ${index}`, northOf(OSLO, 2), last)), ...numbers.map(index => made(`Over ${index}`, OSLO, last))]),
        metAlerts: metList()
      }, { detail });
      const red = { awareness_level: '4; red; Extreme', severity: 'Extreme' };
      const inMetNorway = await ask(OSLO, {
        meteoAlarm: planted([]),
        metAlerts: metList([...numbers.map(index => feature(`Near ${index}`, northOf(OSLO, 2), red)), ...numbers.map(index => feature(`Over ${index}`, OSLO, red))])
      }, { detail });
      const shown = numbers.slice(0, limit);
      for (const text of [inMeteoAlarm, inMetNorway]) {
        expect(events(text)).toEqual([...shown.map(index => `Near ${index}`), ...shown.map(index => `Over ${index}`)]);
        expect(text.match(/\*…and .*\*/g)).toEqual([`*…and 4 more warnings (4 red), mostly Extreme.${detail === 'full' ? '' : ' Use detail="full" to see more.'}*`]);
      }
    }
  );

  it('eleven over the point and a red one beside it: that one first, ten others, and the rest counted', async () => {
    const eleven = Array.from({ length: 11 }, (_value, index) => index + 1);
    const expected = ['Storm', ...eleven.slice(0, 10).map(index => `Wind ${index}`)];
    const rest = '*…and 1 more warning, mostly Moderate. Use detail="full" to see more.*\n\n';
    const inMeteoAlarm = await ask(OSLO, {
      meteoAlarm: planted([...eleven.map(index => made(`Wind ${index}`, OSLO)), made('Storm', northOf(OSLO, 2), { colour: 'red', severity: 'Extreme' })]),
      metAlerts: metList()
    });
    const inMetNorway = await ask(OSLO, {
      meteoAlarm: planted([]),
      metAlerts: metList([
        ...eleven.map(index => feature(`Wind ${index}`, OSLO)),
        feature('Storm', northOf(OSLO, 2), { awareness_level: '4; red; Extreme', severity: 'Extreme' })
      ])
    });
    for (const text of [inMeteoAlarm, inMetNorway]) {
      expect(events(text)).toEqual(expected);
      expect(text).toContain('or your point: 12** (Red: 1 | Yellow: 11)\n\n' + ONE_NEAR);
      expect(text).toContain(rest);
    }
  });
});

describe('the ✅ needs both lists', () => {
  const quietAnswer = (body: string, footer = ALSO_READ): string => head(OSLO) + NOTE + body + METEOALARM_FOOTER + footer;

  it('both read and empty: the ✅ of before, at every level', async () => {
    for (const detail of DETAILS) {
      expect(await ask(OSLO, { meteoAlarm: planted([]), metAlerts: metList() }, { detail })).toBe(quietAnswer(QUIET));
    }
  });

  it('a warning far at sea, away from the mainland: the ✅ stays with a line below it', async () => {
    expect(recordedA4).toHaveLength(1);
    expect(await ask(OSLO, { meteoAlarm: planted([]), metAlerts: metList(recordedA4) })).toBe(quietAnswer(QUIET + AWAY_ONE));
  });

  it('a warning on a bank off the coast: no ✅, also when it is not the first one', async () => {
    expect(recordedBank).toHaveLength(1);
    expect(await ask(OSLO, { meteoAlarm: planted([]), metAlerts: metList(recordedBank) })).toBe(quietAnswer(MET_HAS_OTHERS + AWAY_ONE));
    for (const list of [[...recordedA4, ...recordedBank], [...recordedBank, ...recordedA4]]) {
      const text = await ask(OSLO, { meteoAlarm: planted([]), metAlerts: metList(list) });
      expect(text).toContain(MET_HAS_OTHERS + AWAY_ELEVEN.replaceAll('11', '2') + METEOALARM_FOOTER);
    }
  });

  it.each<[string, Point, boolean]>([
    // The box of the mainland is 57 to 72.5 north and 2 to 34 east; a square reaches half a degree.
    ['touches the box at its west edge', { latitude: 60, longitude: 1.5 }, false],
    ['ends just west of it', { latitude: 60, longitude: 1.4 }, true],
    ['touches it at its north edge', { latitude: 73, longitude: 20 }, false],
    ['ends just north of it', { latitude: 73.1, longitude: 20 }, true]
  ])('an area that %s', async (_name, where, stays) => {
    const text = await ask(OSLO, { meteoAlarm: planted([]), metAlerts: metList([feature('Gale', where)]) });
    expect(text).toBe(quietAnswer((stays ? QUIET : MET_HAS_OTHERS) + AWAY_ONE));
  });

  it('one with no usable outline: no ✅', async () => {
    const text = await ask(OSLO, { meteoAlarm: planted([]), metAlerts: metList([feature('Fog', undefined)]) });
    expect(text).toBe(quietAnswer(MET_HAS_OTHERS + uncertainOnly('Yellow: 1') + '- Yellow: Fog, title (no usable area published; it may apply here)\n\n'));
  });

  it('one over the point, at each level', async () => {
    const answer = (detail: string): Promise<string> =>
      ask(OSLO, { meteoAlarm: planted([]), metAlerts: metList([feature('Ice', OSLO)]) }, { detail });
    expect(await answer('summary')).toBe(quietAnswer(MET_HAS_OTHERS + only('') + COUNTS_ONLY));
    expect(await answer('standard')).toBe(quietAnswer(MET_HAS_OTHERS + only(metBlock('Ice')) + HINT));
    expect(await answer('full')).toBe(quietAnswer(MET_HAS_OTHERS + only(metBlock('Ice'))));
  });

  const many = Array.from({ length: 5001 }, () => feature('Over', OSLO, { awareness_level: '1; green; Minor' }));
  it.each<[string, Pick<MetAlertsService, 'getWarnings'>, string, string]>([
    ['failed', failing(new Error('x')), FAILED, ''],
    ['old', metList([], '2026-12-25T20:55:59+00:00'), OLD, ALSO_READ.replace('23:55', '20:55')],
    ['of no known age', metList([], null), NO_TIME, ALSO_READ.replace(' List of 2026-12-25 23:55 (UTC).', '')],
    ['cut', metList(many), CUT, ALSO_READ],
    ['cut and old', metList(many, '2026-12-25T20:55:59+00:00'), CUT + OLD, ALSO_READ.replace('23:55', '20:55')]
  ])('the second list is %s: a line, no ✅, and no error', async (_name, metAlerts, notes, footer) => {
    for (const detail of DETAILS) {
      expect(await ask(OSLO, { meteoAlarm: planted([]), metAlerts }, { detail })).toBe(quietAnswer(notes + NOT_CONFIRMED, footer));
    }
  });

  it('an old list still shows what it holds', async () => {
    const metAlerts = metList([feature('Ice', OSLO)], '2026-12-25T20:55:59+00:00');
    expect(await ask(OSLO, { meteoAlarm: planted([]), metAlerts })).toContain(OLD + MET_HAS_OTHERS + only(metBlock('Ice')));
  });

  it('unreadable entries and the short list have a headline of their own, and the new parts follow', async () => {
    const metAlerts = metList([feature('Ice', OSLO)]);
    const unread = await ask(OSLO, { meteoAlarm: planted([], { unreadableCount: 1 }), metAlerts });
    expect(unread).toContain(UNREAD_MET_HAS_OTHERS + only(metBlock('Ice')));
    const short = await ask(OSLO, { meteoAlarm: planted([], { listUpdated: CURRENT }), metAlerts });
    expect(short).toContain("ℹ️ **MeteoAlarm's short list has no active weather warning for Norway.** This is not an all-clear.\n\n" + only(metBlock('Ice')));
    expect(unread + short).not.toContain('✅');
  });

  describe("MeteoAlarm's list has no warning and was not read whole", () => {
    const partAnswer = (body: string, footer = ALSO_READ): string =>
      head(OSLO) + NOTE_NOT_WHOLE + body + METEOALARM_FOOTER + footer;
    const one = (): Pick<MeteoAlarmService, 'getWarnings'> => planted([], { unreadableCount: 1 });

    it.each<[string, Pick<MetAlertsService, 'getWarnings'>, string, string]>([
      ['is empty', metList(), UNREAD_NOTHING, ALSO_READ],
      ['has a warning away from the mainland', metList(recordedA4), UNREAD_NOTHING + AWAY_ONE, ALSO_READ],
      ['has a warning on a bank off the coast', metList(recordedBank), UNREAD_MET_HAS_OTHERS + AWAY_ONE, ALSO_READ],
      ['failed', failing(new Error('x')), FAILED + UNREAD_NOTHING, '']
    ])("one unreadable entry, and MET Norway's list %s", async (_name, metAlerts, body, footer) => {
      for (const detail of DETAILS) {
        expect(await ask(OSLO, { meteoAlarm: one(), metAlerts }, { detail })).toBe(partAnswer(ONE_UNREAD + body, footer));
      }
    });

    it("one unreadable entry, and MET Norway's list has a warning over the point", async () => {
      const answer = (detail: string): Promise<string> =>
        ask(OSLO, { meteoAlarm: one(), metAlerts: metList([feature('Ice', OSLO)]) }, { detail });
      const start = ONE_UNREAD + UNREAD_MET_HAS_OTHERS;
      expect(await answer('summary')).toBe(partAnswer(start + only('') + COUNTS_ONLY));
      expect(await answer('standard')).toBe(partAnswer(start + only(metBlock('Ice')) + HINT));
      expect(await answer('full')).toBe(partAnswer(start + only(metBlock('Ice'))));
    });

    it('two unreadable entries and a green one, and a warning over the point', async () => {
      const green = made('Calm', OSLO, { colour: 'green' });
      const start = ONE_UNREAD.replace('1 entry', '2 entries').replace('is not shown', 'are not shown') + UNREAD_MET_HAS_OTHERS +
        "*1 entry not listed: MET Norway marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n";
      const parts: Record<string, string> = { summary: only('') + COUNTS_ONLY, standard: only(metBlock('Ice')) + HINT, full: only(metBlock('Ice')) };
      for (const detail of DETAILS) {
        const sources = { meteoAlarm: planted([green], { unreadableCount: 2 }), metAlerts: metList([feature('Ice', OSLO)]) };
        expect(await ask(OSLO, sources, { detail })).toBe(partAnswer(start + parts[detail]));
      }
    });

    it('the short list: its own headline, and with an unreadable entry the one above', async () => {
      const noService = "ℹ️ **MeteoAlarm's short list has no active weather warning for Norway.** This is not an all-clear.\n\n";
      for (const detail of DETAILS) {
        const short = (facts: ListFacts): Promise<string> =>
          ask(OSLO, { meteoAlarm: planted([], { listUpdated: CURRENT, ...facts }), metAlerts: metList() }, { detail });
        expect(await short({})).toBe(partAnswer(SHORT_LIST_NOTE + noService));
        expect(await short({ unreadableCount: 1 })).toBe(partAnswer(ONE_UNREAD + SHORT_LIST_NOTE + UNREAD_NOTHING));
      }
    });

    it('get_weather_summary has the same section', async () => {
      const sources = (): Sources => ({ meteoAlarm: one(), metAlerts: metList([feature('Ice', OSLO)]) });
      const text = await summary(OSLO, sources(), { detail: 'standard' });
      expect(text).toContain(NOTE_NOT_WHOLE + ONE_UNREAD + UNREAD_MET_HAS_OTHERS + only(metBlock('Ice')));
      expect(text).not.toMatch(/✅|are included/);
    });
  });
});

describe('a second list that fails or is slow', () => {
  const nine = (): Pick<MeteoAlarmService, 'getWarnings'> => fromFeed(...recorded.inForce);

  it("MeteoAlarm's whole answer, with one line above the headline and no credit", async () => {
    for (const detail of DETAILS) {
      const good = await ask(HVALER, { meteoAlarm: nine(), metAlerts: metList() }, { detail });
      const bad = await ask(HVALER, { meteoAlarm: nine(), metAlerts: failing(new Error('x')) }, { detail });
      expect(bad).toBe(good.replace('⚠️ **9', () => FAILED + '⚠️ **9').replace(ALSO_READ, ''));
    }
    // The service logs its own failure.
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([[9_900, false], [10_100, true]])('a list after %i ms: late %s, and never a wait over 10 s', async (delay, late) => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: new Date('2026-12-25T23:56:00Z') });
    const start = Date.now();
    const metAlerts = {
      getWarnings: async () => {
        await new Promise(resolve => setTimeout(resolve, delay));
        return metList(met.features).getWarnings();
      }
    };
    const answer = ask(HVALER, { meteoAlarm: nine(), metAlerts }).then(text => ({ text, took: Date.now() - start }));
    await vi.advanceTimersByTimeAsync(20_000);
    const { text, took } = await answer;
    expect(took).toBe(late ? 10_000 : 9_900);
    expect(text.includes(FAILED)).toBe(late);
    expect(text.includes(AWAY_ELEVEN + HINT)).toBe(!late);
    expect(vi.mocked(logger.warn).mock.calls).toEqual(
      late ? [['MET Norway warning list not ready in time', { service: 'MetAlerts', limitMs: 10_000 }]] : []
    );
  });

  it('is started before MeteoAlarm has answered', async () => {
    const order: string[] = [];
    await ask(OSLO, {
      meteoAlarm: { getWarnings: async () => { await Promise.resolve(); order.push('MeteoAlarm answered'); return warningList([]); } },
      metAlerts: { getWarnings: async () => { order.push('MET Norway asked'); return metList().getWarnings(); } }
    });
    expect(order).toEqual(['MET Norway asked', 'MeteoAlarm answered']);
  });

  it("an error that is not MeteoAlarm's own stays the error of before, whatever the second list does", async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const down = { getWarnings: async (): Promise<MeteoAlarmWarningList> => { throw new Error('MeteoAlarm is down.'); } };
      const message = (metAlerts?: Pick<MetAlertsService, 'getWarnings'>): Promise<string> =>
        ask(OSLO, { meteoAlarm: down, metAlerts }).then(() => 'RESOLVED', (error: unknown) => (error as Error).message);
      const before = await message();
      expect(before).toContain('MeteoAlarm is down.');
      const rejectsLater = {
        getWarnings: async (): Promise<never> => {
          await new Promise(resolve => setTimeout(resolve, 5));
          throw new Error('late');
        }
      };
      for (const metAlerts of [metList(met.features), failing(new Error('x')), rejectsLater]) {
        expect(await message(metAlerts)).toBe(before);
      }
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

it('get_weather_summary in Oslo and Hvaler has the section of get_alerts', async () => {
  const extra = [...met.features, feature('Ice', OSLO), feature('Fog', undefined)];
  for (const point of [OSLO, HVALER]) {
    for (const detail of DETAILS) {
      const sources = (): Sources => ({ meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList(extra) });
      const section = (await ask(point, sources(), { detail })).trim();
      expect(section).toContain("**Only in MET Norway's own list");
      expect(await summary(point, sources(), { detail })).toContain(section);
    }
  }
});
