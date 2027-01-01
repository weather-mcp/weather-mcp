/**
 * The block of warnings that a language edition gave to an earlier read of the same call (`earlierRead`), through the real
 * `handleGetAlerts` with a plain fake of the service. Where the field comes from: national-cap-earlier-read.test.ts.
 *
 * Shipped country codes only (G225). Every warning is synthetic.
 */

import { describe, expect, it } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { usePlainFeeds } from '../helpers/plainNationalFeed.js';
import { alertNoteOf, printsAllOf, withoutEarlier, type AlertPart, type NotedAnswer } from '../../src/utils/unreadParts.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

type Detail = 'summary' | 'standard' | 'full';
type Earlier = NonNullable<NationalCapResult['earlierRead']>;

const PLACES: Record<string, { latitude: number; longitude: number }> = {
  bh: { latitude: 26.2285, longitude: 50.586 },
  tc: { latitude: 21.7737, longitude: -72.2684 },
  cm: { latitude: 3.848, longitude: 11.5021 },
  eg: { latitude: 30.0444, longitude: 31.2357 }
};

/** A warning of `edition`, as the service returns one; it states the language of that edition unless `over` says otherwise. */
const warning = (id: string, edition: string, over: Partial<NationalCapWarning> = {}): NationalCapWarning => ({
  identifier: id,
  sender: 'x@example.invalid',
  status: 'Actual',
  msgType: 'Alert',
  references: [],
  event: `Event ${id}`,
  headline: `HL-${id}`,
  description: `DESC-${id}`,
  severity: 'Moderate',
  urgency: 'Expected',
  certainty: 'Likely',
  sent: '2026-12-28T09:00:00+03:00',
  onset: '2026-12-28T12:00:00+03:00',
  expires: '2026-12-29T12:00:00+03:00',
  areaDesc: ['Land'],
  polygons: [],
  countryCode: 'bh',
  editionLanguage: edition,
  sourceEdition: edition,
  ...over
});

const read = (warnings: NationalCapWarning[], unreadLanguages: string[], earlierRead?: Earlier, over: Partial<NationalCapResult> = {}): NationalCapResult => ({
  warnings,
  unavailableCount: 0,
  polygonUnavailableCount: 0,
  indexTrimmed: false,
  documentOutcomes: { loaded: warnings.length, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 },
  unreadLanguages,
  ...(earlierRead && { earlierRead }),
  ...over
});

function answerOf(code: string, result: NationalCapResult, detail: Detail = 'standard'): ReturnType<typeof handleGetAlerts> {
  const store = { get: () => ({ name: 'Place', ...PLACES[code], country_code: code }), getAll: () => ({}), has: () => true };
  const national = { getWarnings: () => Promise.resolve(result), askAgainForDocuments: () => undefined };
  return handleGetAlerts(
    { location_name: 'x', detail }, {} as NOAAService, store as unknown as LocationStore, {} as GeocodingService,
    undefined, undefined, undefined, undefined, national as unknown as NationalCapService
  );
}
const textOf = async (...args: Parameters<typeof answerOf>): Promise<string> => withoutHazardCounts((await answerOf(...args)).content[0].text);

const headlines = (text: string): string[] => [...text.matchAll(/^\*\*Headline:\*\* HL-(.*)$/gm)].map(match => match[1]);
const occurrences = (text: string, part: string): number => text.split(part).length - 1;
const many = (count: number, prefix: string, edition: string): NationalCapWarning[] =>
  Array.from({ length: count }, (_, nth) => warning(`${prefix}${nth}`, edition));

const OLD = warning('old', 'Arabic');
const NEW = warning('new', 'English');
const BLOCK = '**Read shortly before, from the ';
const SEPARATE = 'Each earlier message counts separately, so the same warning can appear more than once.';
const COUNTS_ONLY = 'Counts only at detail="summary"';

describe('a warning from a read shortly before', () => {
  // Bahrain stands for a feed that can give a ✅, Cameroon and Egypt for one that cannot.
  usePlainFeeds('bh');

  it('stands in a block of its own at the end, below the new ones', async () => {
    const text = await textOf('bh', read([NEW], ['Arabic'], [{ language: 'Arabic', warnings: [OLD] }]));
    expect(text).toMatchInlineSnapshot(`
      "**Location:** x (26.2285, 50.5860)

      # Weather Alerts — Bahrain

      **Location:** 26.2285, 50.5860

      ⚠️ *The Arabic edition of the Bahrain Meteorological Directorate feed could not be read again. 1 warning message from a read of it shortly before stands at the end: it can have been withdrawn since, and another one can be missing — this is not an all-clear.*

      **Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*

      🟡 **Event new**

      ---
      **Headline:** HL-new
      **Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely
      **Area:** Land
      **Issued:** 2026-12-28 09:00 (+03:00)
      **Onset:** 2026-12-28 12:00 (+03:00)
      **Expires:** 2026-12-29 12:00 (+03:00)

      **Description:**
      \`\`\`
      DESC-new
      \`\`\`

      *Showing standard detail. Use detail="full" to list up to 25 warnings and to add any web link.*

      **Read shortly before, from the Arabic edition** — *it could not be read again, so these can have been withdrawn since; matched at country level, so they may not affect your exact location:*

      🟡 **Event old**

      ---
      **Headline:** HL-old
      **Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely
      **Area:** Land
      **Issued:** 2026-12-28 09:00 (+03:00)
      **Onset:** 2026-12-28 12:00 (+03:00)
      **Expires:** 2026-12-29 12:00 (+03:00)

      **Description:**
      \`\`\`
      DESC-old
      \`\`\`

      ---
      *Data source: Bahrain Meteorological Directorate, via its public CAP feed (public domain); alerts shown unmodified as issued, times as published.*
      "
    `);
    expect(text).not.toContain('✅');
  });

  it.each(['bh', 'cm', 'eg'])('%s, nothing new in force: the headline says where the warning comes from', async code => {
    const [main, other] = { bh: ['English', 'Arabic'], cm: ['French', 'English'], eg: ['English', 'Arabic'] }[code] as string[];
    const earlier = [{ language: other, warnings: [warning('old', other)] }];
    for (const over of [{}, { unavailableCount: 2, documentOutcomes: { loaded: 1, unusable: 0, refused: 2, unreachable: 0, unsettled: 0 } }, { unavailableCount: 2 }]) {
      const text = await textOf(code, read([], [other], earlier, over));
      expect(text).toContain('⚠️ **1 active warning message from a read shortly before**\n\n');
      expect(headlines(text)).toEqual(['old']);
      expect(text).not.toMatch(/No alert|could not be loaded for your location|✅/);
      expect(text.includes('2 alerts in the')).toBe('unavailableCount' in over);
      expect(text.includes('This is not a complete list.')).toBe(code !== 'bh');
      expect(text).toContain(`The ${other} edition of the`);
      expect(text).not.toContain(`The ${main} edition of the`);
    }
  });

  it('takes no place from a new one: ten of each, and one in the note on the rest', async () => {
    const result = read(many(10, 'n', 'English'), ['Arabic'], [{ language: 'Arabic', warnings: many(11, 'o', 'Arabic') }]);
    const standard = await textOf('bh', result);
    expect(headlines(standard).filter(id => id.startsWith('n'))).toHaveLength(10);
    expect(headlines(standard).filter(id => id.startsWith('o'))).toHaveLength(10);
    expect(standard).toContain('1 more warning');
    expect(standard).toContain('11 warning messages from a read of it shortly before stand at the end: they can have been withdrawn since');
    const full = await textOf('bh', result, 'full');
    expect(headlines(full)).toHaveLength(21);
    expect(full).not.toContain('more warning');
  });

  it('is never joined with a new one as its translation, although their times and severity agree', async () => {
    const result = read([NEW], ['Arabic'], [{ language: 'Arabic', warnings: [OLD] }]);
    const text = await textOf('bh', result);
    expect(headlines(text)).toEqual(['new', 'old']);
    expect(text).toContain('DESC-new');
    expect(text).toContain('DESC-old');
    // Control: read together, they are one entry
    expect(headlines(await textOf('bh', read([NEW, OLD], [])))).toEqual(['new']);

    const summary = await textOf('bh', result, 'summary');
    expect(summary).toContain('**Country-level (no usable geometry):** Moderate: 1\n');
    expect(summary).toContain('**Read shortly before:** Moderate: 1\n');
    expect(summary).toContain(`\n*Matching translations count as one within the new read. ${SEPARATE}*\n`);
    expect(summary).not.toContain('A warning and its translations count as one');
  });

  it('states the language only where the document states another one than the block', async () => {
    const earlier = [warning('a', 'Arabic'), warning('b', 'English', { sourceEdition: 'Arabic' })];
    const text = await textOf('bh', read([NEW], ['Arabic'], [{ language: 'Arabic', warnings: earlier }]));
    expect(text.slice(text.indexOf(BLOCK)).match(/\*\*Language:\*\* .*/g)).toEqual(['**Language:** English']);
  });
});

describe('at detail="summary"', () => {
  it.each([
    { name: 'with a new warning', warnings: [NEW] },
    { name: 'with none', warnings: [] }
  ])('the earlier ones are a group of their own, and "Counts only" stands once, $name', async ({ warnings }) => {
    const earlier = [OLD, warning('worse', 'Arabic', { severity: 'Severe' })];
    const text = await textOf('bh', read(warnings, ['Arabic'], [{ language: 'Arabic', warnings: earlier }]), 'summary');
    expect(text).toContain('**Read shortly before:** Severe: 1 | Moderate: 1\n\n');
    expect(occurrences(text, COUNTS_ONLY)).toBe(1);
    expect(occurrences(text, SEPARATE)).toBe(warnings.length);
    expect(headlines(text)).toEqual([]);
    if (warnings.length === 0) expect(text.indexOf(COUNTS_ONLY)).toBeGreaterThan(text.indexOf('**Read shortly before:**'));
  });

  it('a feed whose messages are never joined keeps its own line', async () => {
    const text = await textOf('cm', read([warning('new', 'French')], ['English'], [{ language: 'English', warnings: [warning('old', 'English')] }]), 'summary');
    expect(text).toContain("Each language's message is counted on its own");
    expect(text).not.toContain(SEPARATE);
  });
});

describe('two editions, the Turks and Caicos Islands', () => {
  const at = (hour: number): string => `2026-12-29T${String(hour).padStart(2, '0')}:00:00+00:00`;
  const creole = [
    warning('minor', 'Haitian Creole', { severity: 'Minor' }),
    warning('moderate', 'Haitian Creole'),
    // The first in the feed ends last
    ...Array.from({ length: 9 }, (_, nth) => warning(`severe${9 - nth}`, 'Haitian Creole', { severity: 'Severe', expires: at(20 - nth) })),
    warning('extreme', 'Haitian Creole', { severity: 'Extreme' })
  ];
  const severeByEnd = Array.from({ length: 9 }, (_, nth) => `severe${nth + 1}`);
  const earlier: Earlier = [
    { language: 'English', warnings: many(11, 'e', 'English') },
    { language: 'Haitian Creole', warnings: creole }
  ];
  const result = (warnings: NationalCapWarning[]): NationalCapResult => read(warnings, ['English', 'Haitian Creole'], earlier);
  /** The text of each block, in the order of the answer. */
  const blocksOf = (text: string): string[] => text.split(BLOCK).slice(1);

  it('two lines and two blocks in edition order, each sorted and with a limit of its own', async () => {
    const text = await textOf('tc', result([warning('new', 'Spanish')]));
    expect(text.match(/^⚠️ \*The .* could not be read again/gm)).toEqual([
      expect.stringContaining('The English edition'), expect.stringContaining('The Haitian Creole edition')
    ]);
    const [english, haitian] = blocksOf(text);
    expect(english).toMatch(/^English edition\*\*/);
    expect(headlines(english)).toHaveLength(10);
    expect(english).toContain('1 more warning');
    expect(haitian).toMatch(/^Haitian Creole edition\*\*/);
    expect(headlines(haitian)).toEqual(['extreme', ...severeByEnd]);
    expect(haitian).toContain('2 more warnings, mostly Moderate');

    const [, full] = blocksOf(await textOf('tc', result([]), 'full'));
    expect(headlines(full)).toEqual(['extreme', ...severeByEnd, 'moderate', 'minor']);
  });

  it('at "summary" with nothing new, says that the two counts can hold one warning twice', async () => {
    const text = await textOf('tc', result([]), 'summary');
    expect(text).toContain('**23 active warning messages from a read shortly before**');
    expect(text).toContain(`\n\n*${SEPARATE}*\n\n*${COUNTS_ONLY}`);
    expect(text).not.toContain('Matching translations');
    expect(blocksOf(text)).toHaveLength(2);
  });

  it('one edition with earlier warnings and one without: a line of each kind', async () => {
    const text = await textOf('tc', read([warning('new', 'Spanish')], ['English', 'Haitian Creole'], [{ language: 'English', warnings: [warning('old', 'English')] }]));
    expect(text).toContain('The English edition of the');
    expect(text).toMatch(/The Haitian Creole edition of the .* feed could not be read\. A warning sent only in that language is not shown/);
    expect(blocksOf(text)).toHaveLength(1);
  });
});

describe('the private note', () => {
  const partOf = async (result: NationalCapResult, name: string): Promise<AlertPart> =>
    alertNoteOf(await answerOf('bh', result))?.parts.find(part => part.name === name) as AlertPart;

  it('the edition is unread, shows the earlier warning, and has no say in the schedule', async () => {
    const statesEnglish = warning('mixed', 'English', { sourceEdition: 'Arabic' });
    const result = read([NEW], ['Arabic'], [{ language: 'Arabic', warnings: [OLD, statesEnglish] }]);
    const part = await partOf(result, 'bh Arabic');
    expect(part).toMatchObject({ missing: 1, whole: false, shown: ['old', 'mixed'], asStated: { shown: [], contents: [] } });
    // The same warning has the same content whether it is new or earlier
    expect(part.contents).toEqual((await partOf(read([OLD, statesEnglish], []), 'bh Arabic')).contents);
    const english = await partOf(result, 'bh English');
    expect(english.asStated?.shown).toEqual(['new']);
    expect(english).toEqual(await partOf(read([NEW], ['Arabic']), 'bh English'));
  });

  it.each<Detail>(['summary', 'standard', 'full'])('with no earlier warning, the answer at %s is the one without the field', async detail => {
    for (const warnings of [[NEW], []]) {
      const without = await answerOf('bh', read(warnings, ['Arabic']), detail);
      const empty = await answerOf('bh', read(warnings, ['Arabic'], []), detail);
      expect(empty).toEqual(without);
      expect(without.content[0].text).toContain('could not be read. A warning sent only in that language is not shown');
      expect(without.content[0].text).not.toContain('shortly before');
      expect(alertNoteOf(empty)?.parts).toEqual(alertNoteOf(without)?.parts);
      expect(alertNoteOf(without)?.parts[1]).toEqual({ name: 'bh Arabic', missing: 1, whole: false, shown: [] });
    }
  });

  const many = (count: number, edition: string, prefix: string): NationalCapWarning[] =>
    Array.from({ length: count }, (_, nth) => warning(`${prefix}${nth}`, edition, { severity: 'Severe' }));

  it.each([{ detail: 'summary', listed: 0 }, { detail: 'standard', listed: 20 }, { detail: 'full', listed: 24 }] as const)(
    'at $detail it lists the $listed warnings that are printed, new and earlier',
    async ({ detail, listed }) => {
      const result = read(many(12, 'English', 'n'), ['Arabic'], [{ language: 'Arabic', warnings: many(12, 'Arabic', 'o') }]);
      const answer = await answerOf('bh', result, detail);
      expect(alertNoteOf(answer)?.listed).toHaveLength(listed);
      expect(headlines(answer.content[0].text)).toHaveLength(listed);
    }
  );

  it('a warning that is only counted, or printed as a translation, does not stand for a printed one until that one has ended', async () => {
    const noted = async (result: NationalCapResult, detail: Detail = 'standard'): Promise<NotedAnswer> => ({
      note: alertNoteOf(await answerOf('bh', result, detail)), lookupFailed: false
    });
    const alone = await noted(read([OLD], []));
    const translated = await noted(read([NEW, OLD], []));
    const counted = await noted(read([...many(10, 'Arabic', 's'), OLD], []));
    const now = Date.parse('2026-12-28T09:00:00+03:00');
    const over = Date.parse('2027-06-01T00:00:00Z');
    expect(printsAllOf(alone, alone, now)).toBe(true);
    for (const answer of [translated, counted]) {
      expect(printsAllOf(answer, alone, now)).toBe(false);
      expect(printsAllOf(answer, alone, over)).toBe(true);
      expect(printsAllOf(answer, answer, now)).toBe(true);
    }
    // At full a translation has its whole text, but still not its area
    expect(printsAllOf(await noted(read([NEW, OLD], []), 'full'), await noted(read([OLD], []), 'full'), now)).toBe(false);
  });

  it('without the earlier list, the note is the one of an answer that has none', async () => {
    const earlier: Earlier = [{ language: 'Arabic', warnings: [OLD] }];
    const without: NotedAnswer = { note: alertNoteOf(await answerOf('bh', read([NEW], ['Arabic']))), lookupFailed: false };
    const plain = withoutEarlier({ note: alertNoteOf(await answerOf('bh', read([NEW], ['Arabic'], earlier))), lookupFailed: false });
    expect(plain.note?.listed).toEqual(without.note?.listed);
    expect(plain.note?.parts.flatMap(part => part.shown)).toEqual(['new']);
    expect(withoutEarlier(without)).toBe(without);
  });
});
