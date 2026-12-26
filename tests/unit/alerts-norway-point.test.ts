/**
 * get_alerts in mainland Norway (plan-norway-point-warnings D5 to D11): the warnings for the point first, and every
 * warning that the one list of the country showed still there.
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

const NOTE =
  "**Coverage note:** All warnings in MeteoAlarm's list for Norway are included, those for your point first. They are matched by the areas that the warning services draw. These areas are rough, and coastal warnings are drawn only along the shore, so a warning beside your point can matter too. Avalanche warnings come from NVE (https://www.varsom.no); none was seen in this list in an earlier check.\n\n";
const OLD_NOTE =
  '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. Warnings below may not affect your exact location.\n\n';
const NONE_DRAWN =
  '**For your point: none drawn over it. This is not an all-clear.** The warnings below are elsewhere in Norway, and one beside your point can matter too.\n\n';
const HINT = '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n';
const COUNTS_ONLY =
  '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n';
const METEOALARM_FOOTER =
  '---\n*Data source: EUMETNET – MeteoAlarm (national warnings: MET Norway). Alerts shown unmodified as issued; times as published.*\n' +
  '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are possible. For the most up-to-date awareness information as published by the participating National Meteorological and Hydrological Services, please refer to www.meteoalarm.org."*\n';
const AREA_NOTE = '**Area note:** no usable area published; it may apply to your point\n';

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
  return result.content.map(({ text }) => text).join('');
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
  return result.content[0].text;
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
    expect(text.startsWith(head(HVALER) + NOTE + '⚠️ **9 active warnings for Norway**\n\n**For your point: 1** (Yellow: 1)\n\n🟡 **Gale** — Yellow (Moderate)\n')).toBe(true);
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
    expect(text.startsWith(head(OSLO) + NOTE + '⚠️ **9 active warnings for Norway**\n\n' + NONE_DRAWN + '**Elsewhere in Norway: 9** (Yellow: 9)\n\n🟡 **Gale**')).toBe(true);
    expect(new Set(headlines(text)).size).toBe(9);
    expect(text).not.toContain('✅');
  });

  it('summary: the counts as before, then the two groups without blocks', async () => {
    const sources = (): Sources => ({ meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList() });
    const counts =
      '⚠️ **9 active warnings for Norway**\n\n**By severity:** Moderate: 9\n**By colour:** Yellow: 9\n**Issued:** 2026-12-25 07:55 (+00:00) to 2026-12-25 19:01 (+00:00)\n\n';
    expect(await ask(HVALER, sources(), { detail: 'summary' })).toContain(
      head(HVALER) + NOTE + counts + '**For your point: 1** (Yellow: 1)\n\n**Elsewhere in Norway: 8** (Yellow: 8)\n\n' + COUNTS_ONLY + METEOALARM_FOOTER
    );
    expect(await ask(OSLO, sources(), { detail: 'summary' })).toContain(
      head(OSLO) + NOTE + counts + NONE_DRAWN + '**Elsewhere in Norway: 9** (Yellow: 9)\n\n' + COUNTS_ONLY + METEOALARM_FOOTER
    );
  });

  it('an NVE flood with a region and no outline is for the point, with the note', async () => {
    const text = await ask(OSLO, { meteoAlarm: fromFeed(...recorded.inForce, recorded.flood), metAlerts: metList() });
    expect(text).toContain(
      '⚠️ **10 active warnings for Norway**\n\n**For your point: 1** (Yellow: 1)\n\n' +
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
    const rain = block('Rain', { colour: 'Orange', note: AREA_NOTE }).replace('**Area:** Area of Rain\n', '');
    const text = await ask(OSLO, { meteoAlarm: planted(warnings), metAlerts: metList() });
    expect(text).toContain(
      head(OSLO) + NOTE + '⚠️ **4 active warnings for Norway**\n\n**For your point: 3** (Orange: 1 | Yellow: 2)\n\n' +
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
      expect(text).toContain(NONE_DRAWN);
      expect(text).not.toContain('✅');
    }
  );

  it('active_only false: the note about earlier warnings', async () => {
    const text = await ask(OSLO, { meteoAlarm: planted([made('Ice', OSLO)]), metAlerts: metList() }, { active_only: false });
    expect(text).toContain(NOTE + '*Note: historical alerts are not available for this region — showing current warnings only.*\n\n⚠️');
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
    for (let run = 0; run < 500; run++) {
      const warnings = Array.from({ length: Math.floor(random() * 45) + 1 }, (_value, index) =>
        made(`Warning ${index}`, pick([OSLO, FINNMARK, undefined]), {
          colour: pick(COLOURS),
          severity: pick(SEVERITIES),
          expires: `2026-12-${pick(['26', '27', '28'])}T12:00:00+00:00`
        })
      );
      for (const [detail, limit] of [['standard', 10], ['full', 25]] as const) {
        const text = await ask(OSLO, { meteoAlarm: planted(warnings), metAlerts: metList() }, { detail });
        const shown = new Set([...text.matchAll(/^\*\*Area:\*\* Area of (.*)$/gm)].map(match => match[1]));
        const expected = [...warnings].sort(old).slice(0, limit).map(({ event }) => event);
        expect(expected.filter(event => !shown.has(event ?? '')), `run ${run}, ${detail}`).toEqual([]);
        mixed += shown.size > expected.length ? 1 : 0;
      }
    }
    expect(mixed).toBeGreaterThan(100);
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
const metBlock = (event: string, { colour = 'Yellow', severity = 'Moderate', mark = '🟡' } = {}): string =>
  `${mark} **${event}** — ${colour} (${severity})\n\n---\n**Headline:** ${event}, title\n**Severity:** ${severity} | **Certainty:** Likely\n` +
  `**Area:** Area of ${event}\n**From:** 2026-12-26 06:00 (UTC)\n**Until:** 2026-12-26 22:00 (UTC)\n\n`;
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
      head(OSLO) + NOTE + '⚠️ **2 active warnings for Norway**\n\n**For your point: 1** (Yellow: 1)\n\n' + block('Rain') +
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

  it('unreadable entries and the short list keep their headline, and the new parts follow', async () => {
    const metAlerts = metList([feature('Ice', OSLO)]);
    const unread = await ask(OSLO, { meteoAlarm: planted([], { unreadableCount: 1 }), metAlerts });
    expect(unread).toContain('ℹ️ **No active weather alert for Norway among the entries that could be read.**\n\n' + only(metBlock('Ice')));
    const short = await ask(OSLO, { meteoAlarm: planted([], { listUpdated: CURRENT }), metAlerts });
    expect(short).toContain("ℹ️ **MeteoAlarm's short list has no active weather warning for Norway.** This is not an all-clear.\n\n" + only(metBlock('Ice')));
    expect(unread + short).not.toContain('✅');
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
