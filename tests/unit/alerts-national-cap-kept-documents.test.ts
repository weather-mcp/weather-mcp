/**
 * The second answer of a national feed, made from the read that was completed with documents of an earlier try
 * (`withKept`), and what the private note says of both answers. Through the real `handleGetAlerts` with a plain fake of
 * the service. Where the field comes from: national-cap-kept-documents.test.ts.
 *
 * Shipped country codes only (G225). Every warning is synthetic.
 */

import { describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { alertNoteOf, hasMoreForPlace, printsAllOf, type NotedAnswer } from '../../src/utils/unreadParts.js';

type Detail = 'summary' | 'standard' | 'full';
const DETAILS: Detail[] = ['summary', 'standard', 'full'];
const NOW = Date.parse('2026-12-28T12:00:00Z');

/** Rings around the place, beside it and far from it; every place below is at 20, 40 but Tierra del Fuego. */
const OVER: Array<[number, number]> = [[19, 39], [19, 41], [21, 41], [21, 39], [19, 39]];
const NEAR: Array<[number, number]> = [[19, 40.02], [19, 42.02], [21, 42.02], [21, 40.02], [19, 40.02]];
const FAR: Array<[number, number]> = [[25, 45], [25, 47], [27, 47], [27, 45], [25, 45]];

const warning = (id: string, over: Partial<NationalCapWarning> = {}): NationalCapWarning => ({
  identifier: id, sender: 'x@example.invalid', status: 'Actual', msgType: 'Alert', references: [],
  event: `Event ${id}`, headline: `HL-${id}`, description: `DESC-${id}`,
  severity: 'Moderate', urgency: 'Expected', certainty: 'Likely',
  sent: '2026-12-28T06:00:00Z', onset: '2026-12-28T09:00:00Z', expires: '2026-12-29T12:00:00Z',
  areaDesc: ['Land'], polygons: [], countryCode: 'bw', ...over
});
const many = (count: number, prefix: string, over: Partial<NationalCapWarning> = {}): NationalCapWarning[] =>
  Array.from({ length: count }, (_, nth) => warning(`${prefix}${nth}`, over));

const read = (warnings: NationalCapWarning[], over: Partial<NationalCapResult> = {}): NationalCapResult => ({
  warnings, unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false,
  documentOutcomes: { loaded: warnings.length, unusable: 0, refused: 0, unreachable: over.unavailableCount ?? 0, unsettled: 0 },
  ...over
});
/** The completed read as the service gives it. */
const later = (withKept: NationalCapResult, count = 1): Pick<NationalCapResult, 'withKept'> => ({ withKept: () => ({ read: withKept, count }) });
/** A read that lacks `kept`, with the completed one beside it. */
const completed = (
  plain: NationalCapWarning[], kept: NationalCapWarning[], over: Partial<NationalCapResult> = {}, keptOver: Partial<NationalCapResult> = {}
): NationalCapResult => ({
  ...read(plain, { unavailableCount: kept.length, ...over }),
  ...later(read([...kept, ...plain], { ...over, unavailableCount: 0, ...keptOver }), kept.length)
});

interface Answer extends NotedAnswer { text: string }

async function answerOf(code: string, result: NationalCapResult, detail: Detail = 'standard', google?: GoogleWeatherService): Promise<Answer & { second?: Answer }> {
  const place = code === 'ar' ? { latitude: -54.8, longitude: -68.3 } : { latitude: 20, longitude: 40 };
  const store = { get: () => ({ name: 'Place', ...place, country_code: code }), getAll: () => ({}), has: () => true };
  const national = { getWarnings: () => Promise.resolve(result), askAgainForDocuments: () => undefined };
  const answer = await handleGetAlerts(
    { location_name: 'x', detail }, {} as NOAAService, store as unknown as LocationStore, {} as GeocodingService,
    undefined, undefined, undefined, google, national as unknown as NationalCapService
  );
  const noted = (given: typeof answer): Answer => ({ text: given.content[0].text, note: alertNoteOf(given), lookupFailed: false });
  const second = await alertNoteOf(answer)?.withKept?.();
  return { ...noted(answer), ...(second && { second: noted(second) }) };
}
const secondOf = async (...args: Parameters<typeof answerOf>): Promise<Answer> => {
  const { second } = await answerOf(...args);
  if (!second) throw new Error('no second answer');
  return second;
};
const headlines = (text: string): string[] => [...text.matchAll(/^\*\*Headline:\*\* HL-(.*)$/gm)].map(match => match[1]);
const lines = (text: string): number => text.split('\n').filter(line => line.startsWith('- **Warning:**')).length;

const A = warning('A');
const B = warning('B');

describe('the second answer', () => {
  it.each(DETAILS)('changes nothing in the first one at %s', async detail => {
    const cases: Array<[string, NationalCapResult]> = [
      ['bw', completed([B], [A])],
      ['br', completed([warning('B', { polygons: [FAR] })], [warning('A', { polygons: [OVER] })])],
      ['mx', completed([warning('B', { polygons: [FAR] })], [warning('A', { polygons: [FAR] })])],
      ['ar', completed(many(12, 'n', { description: 'Tierra del Fuego', polygons: [FAR] }), [A], { limitedCount: 1 })]
    ];
    for (const [code, result] of cases) {
      const plain = { ...result };
      delete plain.withKept;
      const [first, today] = [await answerOf(code, result, detail), await answerOf(code, plain, detail)];
      expect(first.text).toBe(today.text);
      expect(first.second).toBeDefined();
      expect(today.second).toBeUndefined();
      expect(first.second?.note?.withKept).toBeUndefined();
      expect(first.note?.parts).toEqual(today.note?.parts);
    }
  });

  it('has the warning, no line about a gap, and no ✅', async () => {
    const { text, second } = await answerOf('bw', completed([B], [A]));
    expect(text).toContain('1 alert in the');
    expect(headlines(text)).toEqual(['B']);
    expect(headlines(second?.text ?? '')).toEqual(['A', 'B']);
    expect(second?.text).not.toMatch(/could not be loaded|✅/);
  });

  it('keeps the count and the sentence on the limit for what is still missing', async () => {
    const limit = 'limits how many warnings can be read in a short time';
    const left = await secondOf('ar', completed([], [A], { limitedCount: 2 }, { limitedCount: 1, unavailableCount: 1 }));
    expect(left.text).toContain('⚠️ *1 alert in the');
    expect(left.text).toContain(limit);
    const none = await secondOf('ar', { ...completed([], [A]), limitedCount: 1 });
    expect(none.text).not.toContain(limit);
  });

  it('the Dominican Republic: Google stands once in it, and is asked once', async () => {
    const getPublicAlerts = vi.fn(() => Promise.resolve({
      covered: true, alerts: [{ alertTitle: { text: 'Storm' }, severity: 'SEVERE' }], regionCode: 'DO'
    }));
    const google = { isKeyAvailable: () => true, getPublicAlerts } as unknown as GoogleWeatherService;
    const { text, second } = await answerOf('do', completed([B], [A]), 'standard', google);
    expect(getPublicAlerts).toHaveBeenCalledTimes(1);
    const section = (from: string): string => from.slice(from.indexOf('## Google Weather API'));
    expect(second?.text.split('## Google Weather API')).toHaveLength(2);
    expect(section(second?.text ?? '')).toBe(section(text));
    expect(headlines(second?.text ?? '')).toEqual(['A', 'B']);
    expect(second?.note?.parts.map(({ name }) => name)).toEqual(['do ', 'google']);
  });
});

describe('a kept warning takes no place from a printed one', () => {
  /** Tierra del Fuego: it names the place and draws another one. Each has a text of its own. */
  const naming = { description: undefined, areaDesc: ['Tierra del Fuego'], polygons: [FAR] };
  const LIMITS = [{ detail: 'standard', limit: 10 }, { detail: 'full', limit: 25 }] as const;
  const KINDS: Array<{ name: string; code: string; over: Partial<NationalCapWarning>; others?: NationalCapWarning[] }> = [
    { name: 'the combined limit', code: 'bw', over: {} },
    { name: 'the near block', code: 'br', over: { polygons: [NEAR] } },
    { name: 'the naming block that stands alone', code: 'ar', over: naming },
    { name: 'the naming block below another one', code: 'ar', over: naming, others: [warning('C')] }
  ];
  const rows = LIMITS.flatMap(at => KINDS.map(kind => ({ ...at, ...kind })));

  it.each(rows)('$name at $detail', async ({ detail, limit, code, over, others = [] }) => {
    const plain = [...others, ...many(limit - others.length, 'n', over)];
    // The least severe one is the first to go
    plain[plain.length - 1] = { ...plain[plain.length - 1], severity: 'Minor' };
    const { text, second, ...first } = await answerOf(code, completed(plain, [warning('A', { ...over, severity: 'Severe' })]), detail);
    expect(headlines(text)).toHaveLength(limit);
    const found = headlines(second?.text ?? '');
    expect(found).toHaveLength(limit + 1);
    expect(found).toEqual(expect.arrayContaining(headlines(text)));
    expect(found.indexOf('A')).toBeLessThan(found.indexOf(`n${plain.length - others.length - 1}`));
    expect(printsAllOf(second as Answer, first, NOW, true)).toBe(true);
    expect(printsAllOf(first, second as Answer, NOW, true)).toBe(false);
  });

  it.each(['standard', 'full'] as const)("Mexico's list of lines at %s", async detail => {
    const result = completed(many(10, 'n', { polygons: [FAR] }), [warning('A', { polygons: [FAR], severity: 'Severe' })]);
    const { text, second, ...first } = await answerOf('mx', result, detail);
    expect([lines(text), lines(second?.text ?? '')]).toEqual([10, 11]);
    expect(second?.text).not.toContain('not listed here');
    expect(second?.note?.listed?.map(({ isLine }) => isLine)).toEqual(Array(11).fill(true));
    expect(printsAllOf(second as Answer, first, NOW, true)).toBe(true);
    // One more than it can print is counted
    const more = await secondOf('mx', completed(many(11, 'n', { polygons: [FAR] }), [warning('A', { polygons: [FAR] })]), detail);
    expect([lines(more.text), more.note?.listed?.length]).toEqual([11, 11]);
    expect(more.text).toContain('*1 more warning in force in Mexico not listed here.*');
  });

  it.each([['over the point', OVER], ['beside it', NEAR], ['with no outline', []]])("Mexico's lines at summary stay lines when the kept one is %s", async (_name, ring) => {
    const plain = many(10, 'n', { polygons: [FAR], areaDesc: ['Veracruz', 'Tabasco'] });
    const { text, second, ...first } = await answerOf('mx', completed(plain, [warning('A', { polygons: ring.length > 0 ? [ring] : [] })]), 'summary');
    const line = '- **Warning:** Event n3, Moderate: Veracruz; Tabasco';
    expect([lines(text), lines(second?.text ?? '')]).toEqual([10, 10]);
    expect(text).toContain(line);
    expect(second?.text).toContain(line);
    expect(second?.text).toContain('check the states it names');
    expect(second?.text).toMatch(/(Matched to your location|not over your point|no usable geometry\)):\*\* Moderate: 1/);
    // The count stays above the lines, as v1.137.0 has it, because the lines have a limit
    expect(second?.text).toContain('**In force, not drawn over this point:** Moderate: 10');
    expect(second?.text.indexOf('*Counts only at')).toBeLessThan(second?.text.indexOf('**Also in force in Mexico') ?? 0);
    expect(printsAllOf(second as Answer, first, NOW, true)).toBe(true);
    expect(hasMoreForPlace(second as Answer, first, NOW)).toBe(true);
    // The same warnings with nothing kept: counts, as before, and they do not stand for the lines
    const counted = await answerOf('mx', read([...plain, warning('A', { polygons: [OVER] })]), 'summary');
    expect(counted.text).toContain('**In force, not drawn over this point:** Moderate: 10');
    expect(lines(counted.text)).toBe(0);
    expect(printsAllOf(counted, first, NOW, true)).toBe(false);
  });

  it('says how severe the Mexican warnings are that its limit of lines leaves out', async () => {
    const plain = [...many(10, 'n', { polygons: [FAR] }), ...many(4, 'z', { polygons: [FAR], severity: 'Severe' })];
    const { second } = await answerOf('mx', completed(plain, [warning('A', { polygons: [OVER] })]), 'summary');
    expect(second?.text).toMatch(/\*\*In force, not drawn over this point:\*\* Severe: 4 \| Moderate: 10/);
    expect(second?.text).toContain('3 more warnings in force in Mexico not listed here');
  });

  it.each(LIMITS)('the block of an edition that failed, at $detail', async ({ detail, limit }) => {
    const arabic = { editionLanguage: 'Arabic', sourceEdition: 'Arabic', countryCode: 'bh' };
    const plain = many(limit, 'n', arabic);
    const unread = { unavailableCount: 0, unreadLanguages: ['Arabic'] };
    const result: NationalCapResult = {
      ...read([], { ...unread, earlierRead: [{ language: 'Arabic', warnings: plain }] }),
      ...later(read([], { ...unread, earlierRead: [{ language: 'Arabic', warnings: [...plain, warning('A', arabic)] }] }))
    };
    const { text, second, ...first } = await answerOf('bh', result, detail);
    expect([headlines(text).length, headlines(second?.text ?? '').length]).toEqual([limit, limit + 1]);
    expect(printsAllOf(second as Answer, first, NOW, true)).toBe(true);
    expect(hasMoreForPlace(second as Answer, first, NOW)).toBe(true);
  });

  it('the limits grow by 25 at most', async () => {
    const { text } = await secondOf('bw', completed(many(10, 'n'), many(30, 'k')));
    expect(headlines(text)).toHaveLength(35);
    expect(text).toMatch(/5 more/);
  });

  it('the hint names the limit of "full" only while the answer lists no more than that', async () => {
    const hint = async (kept: number): Promise<string> => /Showing standard detail\. Use detail="full" to ([^*]*)/.exec((await secondOf('bw', completed(many(10, 'n'), many(kept, 'k')))).text)?.[1] ?? '';
    expect(await hint(15)).toBe('list up to 25 warnings and to add any web link.');
    expect(await hint(16)).toBe('add any web link.');
  });

  it('the names of the areas that are not shown', async () => {
    const places = Array.from({ length: 40 }, (_, nth) => `Place ${String(nth).padStart(2, '0')}`);
    const plain = places.map((place, nth) => warning(`n${nth}`, { areaDesc: [place] }));
    const second = await secondOf('do', completed(plain, [warning('A', { areaDesc: ['Kept'], severity: 'Severe' })]), 'summary');
    for (const place of [...places, 'Kept']) expect(second.text).toContain(place);
  });

  describe('a kept warning with many areas does not push out a name', () => {
    const areasOf = (id: string, count: number): string[] => Array.from({ length: count }, (_, nth) => `${id}-${nth}`);
    const named = (text: string): string[] => (/(?:Areas named:\*\*|not shown:) (.*)/.exec(text)?.[1] ?? '').split(/; |\. /).filter(name => /^\w+-\d+$/.test(name));

    it.each([7, 200])('at summary, with %i areas', async count => {
      const plain = Array.from({ length: 6 }, (_, nth) => warning(`n${nth}`, { areaDesc: areasOf(`n${nth}`, 7) }));
      const { text, second } = await answerOf('do', completed(plain, [warning('A', { areaDesc: areasOf('A', count), severity: 'Severe' })]), 'summary');
      expect(named(text)).toHaveLength(40);
      expect(named(second?.text ?? '')).toEqual(expect.arrayContaining(named(text)));
      // The names of the kept one are in it, and none is only counted
      expect(named(second?.text ?? '')).toHaveLength(42 + count);
      expect([text, second?.text].map(answer => answer?.includes('; and 2 more\n'))).toEqual([true, false]);
    });

    it('at summary, a kept one that comes last: its names are there too', async () => {
      const plain = areasOf('n', 40).map((area, nth) => warning(`n${nth}`, { areaDesc: [area] }));
      const second = await secondOf('do', completed(plain, [warning('A', { areaDesc: areasOf('A', 7), severity: 'Minor' })]), 'summary');
      expect(named(second.text)).toEqual([...areasOf('n', 40), ...areasOf('A', 7)]);
    });

    it.each(LIMITS)('at $detail, in the note on the warnings that are not shown', async ({ detail, limit }) => {
      // The kept one is not shown either: it comes after those in the blocks and before the others that are not shown
      const plain = [...many(limit + 1, 's', { severity: 'Severe' }), ...Array.from({ length: 6 }, (_, nth) => warning(`n${nth}`, { areaDesc: areasOf(`n${nth}`, 7), severity: 'Minor' }))];
      const { text, second } = await answerOf('do', completed(plain, [warning('A', { areaDesc: areasOf('A', 200) }), warning('C', { areaDesc: areasOf('C', 200) })]), detail);
      expect(named(text).length).toBeGreaterThan(30);
      expect(second?.text).toMatch(/warnings? not shown/);
      const printed = second?.text ?? '';
      expect(named(text).filter(name => !printed.includes(name))).toEqual([]);
    });
  });
});

describe('what the note says of the printed warnings', () => {
  // SMN sends one text in many documents, each with an area of its own; they are one entry with all areas
  const same = (id: string, area: string, over: Partial<NationalCapWarning> = {}): NationalCapWarning =>
    warning(id, { event: 'Viento', headline: 'HL-group', description: 'Tierra del Fuego', areaDesc: [area], polygons: [FAR], ...over });

  it.each([
    { name: 'the kept one is first in the list', order: ['kept', 'new'] },
    { name: 'the kept one is last', order: ['new', 'kept'] }
  ])('a group of equal texts, with nothing else shown: $name', async ({ order }) => {
    const all = { kept: same('kept', 'Isla'), new: same('new', 'Costa') };
    const result: NationalCapResult = {
      ...read([all.new], { unavailableCount: 1 }), ...later(read(order.map(id => all[id as keyof typeof all])))
    };
    const { second, ...first } = await answerOf('ar', result);
    expect(headlines(second?.text ?? '')).toEqual(['group']);
    expect(second?.text).toContain(`**Area:** ${order.map(id => all[id as keyof typeof all].areaDesc[0]).join('; ')}`);
    expect(first.note?.listed).toHaveLength(1);
    expect(printsAllOf(second as Answer, first, NOW, true)).toBe(true);
    expect(printsAllOf(first, second as Answer, NOW, true)).toBe(false);
    expect(hasMoreForPlace(second as Answer, first, NOW)).toBe(true);
    expect(hasMoreForPlace(first, second as Answer, NOW)).toBe(false);
  });

  it('a group keeps the urgency that is printed today', async () => {
    const result: NationalCapResult = {
      ...read([same('new', 'Costa', { urgency: 'Immediate' })], { unavailableCount: 1 }),
      ...later(read([same('kept', 'Isla'), same('new', 'Costa', { urgency: 'Immediate' })]))
    };
    const { second, ...first } = await answerOf('ar', result);
    expect(second?.text).toContain('**Urgency:** Immediate');
    expect(printsAllOf(second as Answer, first, NOW, true)).toBe(true);
    // The other one as the entry of the group: it prints another urgency
    const other = await answerOf('ar', read([same('kept', 'Isla'), same('new', 'Costa', { urgency: 'Immediate' })]));
    expect(printsAllOf(other, first, NOW, true)).toBe(false);
  });

  it.each<[string, Partial<NationalCapWarning>, Detail[]]>([
    ['time of issue', { sent: '2026-12-28T07:00:00Z' }, ['standard', 'full']],
    ['sender', { senderName: 'Agency' }, ['standard', 'full']],
    ['link', { web: 'https://example.org/new' }, ['full']]
  ])('a group keeps the %s that is printed today, and one that prints another does not stand for it', async (_name, over, details) => {
    const list = [same('kept', 'Isla'), same('new', 'Costa', over)];
    for (const detail of details) {
      const { second, text, ...first } = await answerOf('ar', { ...read([list[1]], { unavailableCount: 1 }), ...later(read(list)) }, detail);
      const printed = /\*\*Issued:\*\*[^]*(?=\n---\n\*Data)/.exec(text)?.[0] ?? 'nothing';
      expect(second?.text).toContain(printed.split('\n*Showing')[0]);
      expect(second?.text).toContain('**Area:** Isla; Costa');
      expect(printsAllOf(second as Answer, first, NOW, true)).toBe(true);
      expect(printsAllOf(await answerOf('ar', read(list), detail), first, NOW, true)).toBe(false);
    }
  });

  it('two copies of one message: the areas of both hold those of one, not the other way round', async () => {
    const [one, both] = [await answerOf('bw', read([warning('M', { areaDesc: ['South'] })])), await answerOf('bw', read([warning('M', { areaDesc: ['North', 'South'] })]))];
    expect([printsAllOf(both, one, NOW, true), printsAllOf(one, both, NOW, true)]).toEqual([true, false]);
    expect([hasMoreForPlace(both, one, NOW), hasMoreForPlace(one, both, NOW)]).toEqual([true, false]);
  });

  it('a lower colour does not stand for a higher one, and a higher one is more', async () => {
    const [none, yellow, red] = await Promise.all(([undefined, 'Yellow', 'Red'] as const).map(colour => answerOf('nz', read([warning('M', { ...(colour && { colour }) })]))));
    for (const [lower, higher] of [[none, yellow], [yellow, red], [none, red]]) {
      expect([printsAllOf(higher, lower, NOW, true), printsAllOf(lower, higher, NOW, true)]).toEqual([true, false]);
      expect([hasMoreForPlace(higher, lower, NOW), hasMoreForPlace(lower, higher, NOW)]).toEqual([true, false]);
    }
  });

  it('counts only at summary: nothing is printed, and the place still counts', async () => {
    const { note } = await answerOf('bw', read([A]), 'summary');
    expect([note?.listed, note?.forPlace?.length]).toEqual([[], 1]);
  });

  it('an entry of its own is not replaced by a line', async () => {
    const [near, line] = [await answerOf('mx', read([A])), await answerOf('mx', read([A]))];
    const asLine: NotedAnswer = { ...line, note: line.note && { ...line.note, listed: line.note.listed?.map(entry => ({ ...entry, isLine: true as const })) } };
    expect([printsAllOf(asLine, near, NOW, true), printsAllOf(near, asLine, NOW, true)]).toEqual([false, true]);
  });
});

describe('whether there is more for this place', () => {
  const more = async (code: string, kept: NationalCapWarning, atMs = NOW, plain: NationalCapWarning[] = []): Promise<boolean> => {
    const { second, ...first } = await answerOf(code, completed(plain, [kept]));
    if (hasMoreForPlace(second as Answer, first, atMs)) expect(second?.text).not.toContain('✅');
    return hasMoreForPlace(second as Answer, first, atMs);
  };
  it.each<[string, string, Partial<NationalCapWarning>, boolean]>([
    ['over the point', 'br', { polygons: [OVER] }, true],
    ['at country level', 'br', {}, true],
    ['beside the point', 'br', { polygons: [NEAR] }, true],
    ['naming the place', 'ar', { description: 'Tierra del Fuego', polygons: [FAR] }, true],
    ["in Mexico's list", 'mx', { polygons: [FAR] }, true],
    ['elsewhere', 'br', { polygons: [FAR] }, false],
    ['elsewhere, not naming the place', 'ar', { polygons: [FAR] }, false]
  ])('%s (%s)', async (_name, code, over, expected) => {
    expect(await more(code, warning('A', over))).toBe(expected);
    expect(await more(code, warning('A', over), Date.parse(A.expires ?? ''))).toBe(false);
  });

  it('not for a warning that the other answer has too, also when it is only counted', async () => {
    const full = await answerOf('bw', read([...many(10, 'n', { severity: 'Severe' }), A]));
    expect(headlines(full.text)).not.toContain('A');
    expect(hasMoreForPlace(await answerOf('bw', read([A])), full, NOW)).toBe(false);
  });
});
