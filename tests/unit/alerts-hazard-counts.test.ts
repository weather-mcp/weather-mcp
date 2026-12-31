/**
 * The hazards beside the counts of an alerts answer at detail="summary", the default of `get_weather_summary`. That all
 * other text stays is proven by the older tests, which read their answers through `withoutHazardCounts`.
 */
import { describe, expect, it } from 'vitest';
import { alertNoteOf } from '../../src/utils/unreadParts.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { MeteoAlarmRequestError } from '../../src/services/meteoalarm.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { readMetAlerts } from '../../src/utils/metAlertsMatch.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';
import { alertsAnswer, madeWarning, meteoAlarmPoint, summaryAnswer, warningList } from '../helpers/meteoAlarmAnswer.js';

const named = (events: Array<string | undefined>, more: Partial<MeteoAlarmWarning> = {}) =>
  warningList(events.map((event, i) => madeWarning({ identifier: `made.${i}`, event, ...more })));
const hazards = (text: string): string[] => text.split('\n').filter(line => line.includes('**By hazard:**'));

describe('the hazards of a MeteoAlarm list', () => {
  it('are in get_weather_summary by default and in get_alerts at summary, not at the other levels', async () => {
    const list = named(['Frost', 'Wind', 'frost']);
    expect(hazards(await summaryAnswer('at', list))).toEqual(['**By hazard:** Frost: 2 | Wind: 1']);
    expect(hazards(await alertsAnswer('at', list, { detail: 'summary' }))).toEqual(['**By hazard:** Frost: 2 | Wind: 1']);
    expect(hazards(await alertsAnswer('at', list, { detail: 'standard' }))).toEqual([]);
    expect(hazards(await alertsAnswer('at', list, { detail: 'full' }))).toEqual([]);
  });

  it('the worst come first, so the limit of ten never cuts one of them', async () => {
    const mild = Array.from({ length: 12 }, (_, i) => madeWarning({ identifier: `mild.${i}`, event: `Mild ${i}` }));
    const storm = madeWarning({ identifier: 'storm', event: 'Hurricane-force wind', colour: 'red', severity: 'Extreme' });
    const [line] = hazards(await alertsAnswer('at', warningList([...mild, storm]), { detail: 'summary' }));
    expect(line).toMatch(/^\*\*By hazard:\*\* Hurricane-force wind: 1 \| Mild 0: 1 \|/);
    expect(line).toMatch(/ \| others: 3$/);
  });

  it('an entry with no event is counted, and a list of nothing else gets no line', async () => {
    expect(hazards(await alertsAnswer('at', named(['Frost', undefined]), { detail: 'summary' }))).toEqual(['**By hazard:** Frost: 1 | not named: 1']);
    expect(hazards(await alertsAnswer('at', named([undefined]), { detail: 'summary' }))).toEqual([]);
  });

  it('an empty list has no line and keeps its ✅', async () => {
    const text = await alertsAnswer('at', warningList([]), { detail: 'summary' });
    expect(hazards(text)).toEqual([]);
    expect(text).toContain('✅');
  });

  it('for a country with drawn areas, the group for the point has a line of its own', async () => {
    const { latitude, longitude } = meteoAlarmPoint('ch');
    const square = (north: number): Array<[number, number]> =>
      [[-0.1, -0.1], [-0.1, 0.1], [0.1, 0.1], [0.1, -0.1], [-0.1, -0.1]].map(([y, x]) => [latitude + north + y, longitude + x]);
    const over = madeWarning({ identifier: 'over', event: 'Snow', rings: [square(0)], outlineComplete: true });
    const away = madeWarning({ identifier: 'away', event: 'Wind', rings: [square(-1)], outlineComplete: true });
    const text = await alertsAnswer('ch', warningList([over, away]), { detail: 'summary' });
    expect(hazards(text)).toEqual(['**By hazard:** Snow: 1 | Wind: 1', '**By hazard:** Snow: 1']);
    expect(text).toContain('**For your point: 1** (Yellow: 1)\n\n**By hazard:** Snow: 1\n\n');
  });
});

describe('the choice between two tries of a summary', () => {
  it('reads the same note whatever the hazards are called on the page', async () => {
    const noteAt = async (detail: string) => {
      const list = named(['Frost', 'Wind']);
      const result = await handleGetAlerts(
        { ...meteoAlarmPoint('at'), detail }, {} as never, { get: () => undefined, getAll: () => ({}) } as never, {} as never,
        { getWarnings: async () => list } as never, undefined, undefined, undefined, undefined, undefined, 'at'
      );
      return JSON.stringify(alertNoteOf(result));
    };
    expect(await noteAt('summary')).toBe(await noteAt('standard'));
  });
});

/** One warning of MET Norway's list: a square around `at`, or no usable outline. */
const entry = (event: string, at?: [latitude: number, longitude: number], colour = 'yellow'): unknown => ({
  geometry: at
    ? { type: 'Polygon', coordinates: [[[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([x, y]) => [at[1] + x / 2, at[0] + y / 2])] }
    : null,
  properties: {
    id: `met.${event}`, title: `${event}, title`, eventAwarenessName: event, area: `Area of ${event}`, severity: 'Moderate',
    certainty: 'Likely', awareness_level: `2; ${colour}; Moderate`, status: 'Actual', type: 'Alert'
  },
  when: { interval: ['2026-12-26T06:00:00+00:00', '2099-12-26T22:00:00+00:00'] }
});

async function norway([latitude, longitude]: [number, number], features: unknown[], meteoAlarm: () => Promise<unknown>, detail = 'summary'): Promise<string> {
  const list = readMetAlerts({ features, lastChange: new Date().toISOString() });
  const result = await handleGetAlerts(
    { latitude, longitude, detail }, {} as never, { get: () => undefined, getAll: () => ({}) } as never, {} as never,
    { getWarnings: meteoAlarm } as never, undefined, undefined, undefined, undefined, undefined, 'no', undefined,
    { getWarnings: async () => list } as never
  );
  return result.content.map(({ text }) => text).join('');
}
/** The answer from its first count to the line that ends the counts. */
const countsOf = (text: string, from: string): string => text.slice(text.indexOf(from), text.indexOf('*Counts only'));

describe("the hazards of MET Norway's list", () => {
  const SVALBARD: [number, number] = [78.22, 15.65];
  const OSLO: [number, number] = [59.91, 10.75];
  const FINNMARK: [number, number] = [70, 25];
  const unread = async (): Promise<never> => {
    throw new MeteoAlarmRequestError('MeteoAlarm API server error (status 503)', true);
  };

  it('Svalbard: each of the three groups has its own line, and the other levels have none', async () => {
    const list = [entry('Ice', SVALBARD), entry('Hurricane', undefined, 'red'), entry('Fog'), entry('Gale', [76.5, 14]), entry('gale', [76.5, 14])];
    expect(countsOf(await norway(SVALBARD, list, unread), '⚠️ **1 active')).toBe(
      '⚠️ **1 active warning for this point**\n\n' +
        '**Area uncertain (may apply here):** Red: 1 | Yellow: 1\n\n**By hazard:** Hurricane: 1 | Fog: 1\n\n' +
        '**For this point:** Yellow: 1\n\n**By hazard:** Ice: 1\n\n' +
        '**Around Svalbard:** Yellow: 2\n\n**By hazard:** Gale: 2\n\n'
    );
    for (const detail of ['standard', 'full']) {
      expect(hazards(await norway(SVALBARD, list, unread, detail))).toEqual([]);
    }
  });

  it("the mainland: below both counts of what only MET Norway's list has", async () => {
    const list = [entry('Ice', OSLO), entry('Hurricane', undefined, 'red')];
    const text = await norway(OSLO, list, async () => warningList([madeWarning({ identifier: 'x', event: 'Snow', rings: [], outlineComplete: false })]));
    expect(countsOf(text, "**Only in MET Norway's")).toBe(
      "**Only in MET Norway's own list, drawn over your point: 1** (Yellow: 1)\n\n**By hazard:** Ice: 1\n\n" +
        "**Only in MET Norway's own list, area uncertain (may apply here):** Red: 1\n\n**By hazard:** Hurricane: 1\n\n"
    );
    expect(hazards(await norway(OSLO, list, async () => warningList([]), 'standard'))).toEqual([]);
  });

  it.each([
    ['empty', [], 'MeteoAlarm lists no active weather alert'],
    ['with a warning', [madeWarning({ identifier: 'x', event: 'Frost', rings: [], outlineComplete: false })], '1 active warning for Norway']
  ])("the mainland: what stands elsewhere in MET Norway's list, MeteoAlarm's list %s", async (_name, meteoAlarm, headline) => {
    const list = [...Array.from({ length: 10 }, (_, i) => entry(`Mild ${i}`, FINNMARK)), entry('Snow', FINNMARK, 'red')];
    const text = await norway(OSLO, list, async () => warningList(meteoAlarm));
    expect(text).toContain(headline);
    expect(text).toContain('none drawn over your point (Red: 1 | Yellow: 10): https://www.yr.no/en/weather-warnings*\n\n**By hazard:** Snow: 1 | Mild 0: 1 | ');
    expect(text).toContain(' | Mild 8: 1 | others: 1\n\n');
    expect(text).not.toContain('✅');
    for (const detail of ['standard', 'full']) {
      expect(hazards(await norway(OSLO, list, async () => warningList(meteoAlarm), detail))).toEqual([]);
    }
  });

  it('the mainland when MeteoAlarm cannot be read', async () => {
    const list = [entry('Ice', OSLO), entry('Hurricane', undefined, 'red'), entry('Snow', FINNMARK)];
    expect(countsOf(await norway(OSLO, list, unread), '⚠️ **1 active')).toBe(
      '⚠️ **1 active warning for this point**\n\n' +
        '**Area uncertain (may apply here):** Red: 1\n\n**By hazard:** Hurricane: 1\n\n' +
        '**For this point:** Yellow: 1\n\n**By hazard:** Ice: 1\n\n' +
        '**Elsewhere in Norway or off its coast:** Yellow: 1\n\n**By hazard:** Snow: 1\n\n'
    );
  });
});

describe('a name from the publisher', () => {
  const lineOf = async (...events: string[]): Promise<string> => hazards(await alertsAnswer('at', named(events), { detail: 'summary' }))[0];

  it('is cut after 80 characters, and never inside one', async () => {
    expect(await lineOf('x'.repeat(80), 'y'.repeat(81))).toBe(`**By hazard:** ${'x'.repeat(80)}: 1 | ${'y'.repeat(80)}…: 1`);
    expect(await lineOf('🌊'.repeat(50_000))).toBe(`**By hazard:** ${'🌊'.repeat(80)}…: 1`);
  });

  it('cannot look like two names, and its marks do not reach the next name', async () => {
    expect(await lineOf('Wind | Snow: 9', 'Ice `', 'Fog **', '** Rain `')).toBe("**By hazard:** Wind / Snow: 9: 1 | Ice ': 1 | Fog: 1 | Rain ': 1");
  });

  it.each([
    ['strikethrough over a neighbour', ['Wind', '~~Storm', 'Flood', 'Snow~~'], 'Wind: 1 | ∼∼Storm: 1 | Flood: 1 | Snow∼∼: 1'],
    ['emphasis with _', ['_Storm', 'Flood', 'heavy_snow_'], 'Storm: 1 | Flood: 1 | heavy snow: 1'],
    ['a link over a neighbour', ['[Storm', 'Flood](https://example.com)'], '(Storm: 1 | Flood)(https://example.com): 1'],
    ['a tag and a comment', ['<s>Storm', '<!-- Flood', 'Wind > 100 km/h'], '‹s›Storm: 1 | ‹!-- Flood: 1 | Wind › 100 km/h: 1'],
    ['a backslash before the separator', ['Storm\\', 'Flood'], 'Storm/: 1 | Flood: 1'],
    ['an entity for the separator', ['Heat', 'Rain &#124; Snow: 9', 'Ice &vert; Fog', 'Hail &#x7C; Gale'],
      'Heat: 1 | Rain & #124; Snow: 9: 1 | Ice & vert; Fog: 1 | Hail & #x7C; Gale: 1'],
    ['an entity that a removed mark completes', ['Rain &*#124; Snow', 'Ice &amp;#124; Fog'], 'Rain & #124; Snow: 1 | Ice & #124; Fog: 1'],
    ['a look-alike of the separator', ['Rain ｜ Snow', 'Ice │ Fog'], 'Rain / Snow: 1 | Ice / Fog: 1'],
    ['a check mark', ['Ice', '✅ All clear', '✔️ Quiet', '☑ Calm', '&#9989; Fine'], 'Ice: 1 | All clear: 1 | Quiet: 1 | Calm: 1 | & #9989; Fine: 1']
  ])('has nothing that reaches outside it: %s', async (_what, events, line) => {
    const text = separateLines(await alertsAnswer('at', named(events), { detail: 'summary' }));
    expect(hazards(text)).toEqual([`- **By hazard:** ${line}`]);
    expect(text).not.toContain('✅');
  });

  it('keeps an ordinary name as published', async () => {
    const names = ['Rain & Snow', 'Vent violent (Föhn)', "Avis d'orage", '大雨警報', '10-20 mm, 50% #2'];
    expect(await lineOf(...names)).toBe(`**By hazard:** ${names.map(name => `${name}: 1`).join(' | ')}`);
    expect(await lineOf('Rain &amp; Snow', 'Rain & Snow')).toBe('**By hazard:** Rain & Snow: 2');
  });

  it('that differs only after the cut stands apart', async () => {
    const start = 'a'.repeat(80);
    expect(await lineOf(`${start}Wind`, `${start}Storm`, `${start}wind`)).toBe(`**By hazard:** ${start}…: 2 | ${start}…: 1`);
  });

  it('beyond the tenth: every warning is counted, the spellings of one name too', async () => {
    const line = await lineOf(...Array.from({ length: 10 }, (_, i) => `N${i}`), 'Snow', 'snow', 'Fog');
    expect(line).toMatch(/ \| N9: 1 \| others: 3$/);
    expect([...line.matchAll(/: (\d+)(?= \||$)/g)].reduce((sum, [, count]) => sum + Number(count), 0)).toBe(13);
  });

  it('of marks alone is no name', async () => {
    expect(await lineOf('**', 'Ice')).toBe('**By hazard:** not named: 1 | Ice: 1');
  });
});

describe('the most severe first on every path, when the list has it last', () => {
  it.each([
    ['red', 'Red'], ['orange', 'Orange'], ['of a colour not known here', 'Purple'], ['with no colour', undefined]
  ])('Canada: an advisory %s stands before the yellow warnings', async (_name, surgeColour) => {
    const alert = (id: string, type: string, colour: string | undefined) => ({
      type: 'Feature', id, geometry: null,
      properties: {
        alert_type: type, alert_name_en: id, status_en: 'issued', feature_name_en: 'Zone', feature_id: id, risk_colour_en: colour,
        publication_datetime: '2026-12-30T10:00:00Z', expiration_datetime: '2099-01-01T00:00:00Z'
      }
    });
    const alerts = [...Array.from({ length: 11 }, (_, i) => alert(`Mild ${i}`, 'warning', 'Yellow')), alert('Storm surge', 'advisory', surgeColour)];
    const result = await handleGetAlerts(
      { latitude: 43.65, longitude: -79.38, detail: 'summary' }, {} as never, { get: () => undefined, getAll: () => ({}) } as never, {} as never,
      undefined, { getAlerts: async () => alerts, getMarineZones: async () => [] } as never, { reverseCountry: async () => 'ca' } as never
    );
    const [line] = hazards(result.content[0].text);
    expect(line).toMatch(/^\*\*By hazard:\*\* Storm surge: 1 \| Mild 0: 1 \|.* \| others: 2$/);
  });

  it("MET Norway's list", async () => {
    const place: [number, number] = [78.22, 15.65];
    const list = [...Array.from({ length: 11 }, (_, i) => entry(`Mild ${i}`, place)), entry('Hurricane', place, 'red')];
    const [line] = hazards(await norway(place, list, async () => warningList([])));
    expect(line).toMatch(/^\*\*By hazard:\*\* Hurricane: 1 \| .* \| others: 2$/);
  });

  it('a national CAP feed', async () => {
    const warning = (event: string, severity: string) => ({
      identifier: event, event, severity, areaDesc: ['Area'], polygons: [], expires: '2099-01-01T00:00:00Z', status: 'Actual', msgType: 'Alert'
    });
    const warnings = [...Array.from({ length: 11 }, (_, i) => warning(`Mild ${i}`, 'Minor')), warning('Cyclone', 'Extreme')];
    const result = await handleGetAlerts(
      { latitude: 14.6, longitude: 121, detail: 'summary' }, {} as never, { get: () => undefined, getAll: () => ({}) } as never, {} as never,
      undefined, undefined, { reverseCountry: async () => 'ph' } as never, undefined,
      { getWarnings: async () => ({ warnings, unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false }) } as never
    );
    expect(hazards(result.content[0].text)[0]).toMatch(/^\*\*By hazard:\*\* Cyclone: 1 \| .* \| others: 2$/);
  });

  it('Japan', async () => {
    const kinds = [...Array.from({ length: 11 }, (_, i) => `第${i}注意報`), '暴風特別警報'].map((name, i) => ({ name, code: String(i), status: '発表' }));
    const document = { publishingOffice: '気象庁', reportDateTime: '2026-12-30T10:00:00+09:00', areas: [{ code: '130010', name: '東京地方', kinds }] };
    const result = await handleGetAlerts(
      { latitude: 35.68, longitude: 139.76, detail: 'summary' }, {} as never, { get: () => undefined, getAll: () => ({}) } as never, {} as never,
      undefined, undefined, { reverseCountry: async () => 'jp' } as never, undefined, undefined,
      { getWarnings: async (officeCode: string) => ({ officeCode, indexStale: false, indexClockUnknown: false, indexTrimmed: false, indexUnparsedEntries: 0, document }) } as never
    );
    expect(hazards(result.content[0].text)[0]).toMatch(/^- \*\*By hazard:\*\* 暴風特別警報 \([^)]+\): 1 \| .* \| others: 2$/);
  });
});

describe('withoutHazardCounts', () => {
  it('takes out a line of a block, and a paragraph with its empty line', () => {
    expect(withoutHazardCounts('**A:** 1\n**By hazard:** Wind: 1\n\n*B*')).toBe('**A:** 1\n\n*B*');
    expect(withoutHazardCounts('**A:** 1\n\n**By hazard:** Wind: 1\n\n*B*')).toBe('**A:** 1\n\n*B*');
  });

  it.each([
    ['a paragraph with no empty line after it', '**A:** 1\n\n**By hazard:** Wind: 1\n*B*'],
    ['a line below something else than counts', 'Some text.\n**By hazard:** Wind: 1\n'],
    ['a second hazard line', '**A:** 1\n**By hazard:** Wind: 1\n**By hazard:** Snow: 2\n'],
    ['a blank name', '**A:** 1\n**By hazard:**  : 1\n'],
    ['a blank second name', '**A:** 1\n**By hazard:** Wind: 1 |  : 1\n'],
    ['no count', '**A:** 1\n**By hazard:** Wind\n'],
    ['an empty name', '**A:** 1\n**By hazard:** Wind: 1 | : 2\n'],
    ['words in front', 'x **By hazard:** Wind: 1\n']
  ])('throws for %s', (_name, text) => {
    expect(() => withoutHazardCounts(text)).toThrow('hazard');
  });
});
