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

  it('Stockholm with the same service: country level, as before', async () => {
    const metAlerts = metList();
    const text = await ask({ latitude: 59.33, longitude: 18.07 }, { meteoAlarm: planted([made('Snow', FINNMARK)]), metAlerts }, {}, 'se');
    expect(text).toContain(OLD_NOTE + '⚠️ **1 active warning for Sweden**\n\n' + block('Snow') + HINT);
    expect(metAlerts.getWarnings).not.toHaveBeenCalled();
  });
});

it('get_weather_summary in Oslo has the section of get_alerts', async () => {
  for (const detail of DETAILS) {
    const sources = (): Sources => ({ meteoAlarm: fromFeed(...recorded.inForce), metAlerts: metList() });
    const section = (await ask(OSLO, sources(), { detail })).trim();
    expect(await summary(OSLO, sources(), { detail })).toContain(section);
  }
});
