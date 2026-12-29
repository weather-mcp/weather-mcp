import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  formatSmhiSection,
  parseSmhiFile,
  selectSmhiDays,
  smhiPlace,
  type SmhiDay,
  type SmhiPlaceResult,
  type SmhiSectionParts,
  type SmhiSectionProduct
} from '../../src/utils/smhiObserved.js';

const HEADING = '## Measured by SMHI stations (Sweden)';
const DAGGER_NOTE = '*† SMHI marks this value as suspect or aggregated: roughly checked archive data, or recent data that is not checked yet.*';
const MODEL_NOTE = '*The figures above this section come from a model for a grid cell, so the two can differ.*';
const SOURCE_NOTE =
  '*Source: SMHI, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*';
const WINDOW_HIGH_LOW = 'High and low cover the 24 hours to 18:00 UTC on the date.';
const WINDOW_PRECIP = 'Precipitation covers the 24 hours from 06:00 UTC on the date.';

const day = (date: string, value: number, marked = false, hour: number | null = 18): SmhiDay => ({ date, value, marked, hour, source: 'recent' });
const place = (distanceKm: number, elevationM?: number, moved = false): SmhiPlaceResult => ({
  place: { latitude: 59, longitude: 15, distanceKm, ...(elevationM === undefined ? {} : { elevationM }) },
  moved
});
const product = (id: number, name: string, days: SmhiDay[], p: SmhiPlaceResult): SmhiSectionProduct => ({ stationId: id, stationName: name, days, place: p });
const dates = (n: number, from = 1): string[] => Array.from({ length: n }, (_, i) => `2026-06-${String(from + i).padStart(2, '0')}`);
const range = (list: string[], requestedDays = list.length) => ({ tableDates: list, requestedDays });

/** The paragraph (blank-line separated block) that holds `needle`. */
function paragraph(text: string, needle: string): string {
  const found = text.split('\n\n').find(p => p.includes(needle));
  if (found === undefined) {
    throw new Error(`no paragraph with ${needle}`);
  }
  return found;
}

const goteborg = product(71420, 'Göteborg A', [day('2026-06-01', 18, true), day('2026-06-02', 21, true)], place(1.3, 3));
const lowOnly = { days: [day('2026-06-01', 7, true)], place: place(1.3, 3) };
const askim = product(71421, 'Askim D', [day('2026-06-01', 0, false, 6), day('2026-06-02', 3.2, false, 6)], place(9.0, 20));
const sample: SmhiSectionParts = { high: goteborg, low: lowOnly, precip: askim };

describe('the pinned block (two days, metric)', () => {
  it('prints the copy whole', () => {
    expect(formatSmhiSection(sample, range(dates(2)), METRIC_PREFERENCES)).toBe(
      [
        HEADING,
        '',
        '*High and low: Göteborg A, 1.3 km from the point, elevation 3m. Precipitation: Askim D, 9.0 km from the point, elevation 20m.*',
        '',
        '| Date | High | Low | Precip |',
        '|---|---|---|---|',
        '| 2026-06-01 | 18°C † | 7°C † | 0.0 mm |',
        '| 2026-06-02 | 21°C † | no value | 3.2 mm |',
        '',
        '**Totals:** precipitation 3.2 mm · warmest high 21°C † (Jun 2) · coldest low 7°C † (Jun 1) over 1 of 2 days',
        '',
        DAGGER_NOTE,
        '',
        `*${WINDOW_HIGH_LOW} ${WINDOW_PRECIP} These are not local calendar days.*`,
        '',
        MODEL_NOTE,
        '',
        SOURCE_NOTE
      ].join('\n')
    );
  });

  it('prints the same block in imperial', () => {
    const text = formatSmhiSection(sample, range(dates(2)), IMPERIAL_PREFERENCES);
    expect(paragraph(text, 'High and low: ')).toBe(
      '*High and low: Göteborg A, 0.8 mi from the point, elevation 10ft. Precipitation: Askim D, 5.6 mi from the point, elevation 66ft.*'
    );
    expect(text).toContain('| 2026-06-01 | 64°F † | 45°F † | 0.00 in |');
    expect(text).toContain('| 2026-06-02 | 70°F † | no value | 0.13 in |');
    expect(text).toContain('**Totals:** precipitation 0.13 in · warmest high 70°F † (Jun 2) · coldest low 45°F † (Jun 1) over 1 of 2 days');
  });

  it('has no blank line or newline at either end', () => {
    const text = formatSmhiSection(sample, range(dates(2)), METRIC_PREFERENCES);
    expect(text.startsWith(HEADING)).toBe(true);
    expect(text.endsWith('*')).toBe(true);
    expect(text).not.toMatch(/\n\n\n/);
  });

  it('puts every note in its own paragraph (G233)', () => {
    const blocks = formatSmhiSection(sample, range(dates(2)), METRIC_PREFERENCES).split('\n\n');
    expect(blocks).toHaveLength(8);
    for (const block of blocks.filter(b => b.startsWith('*'))) {
      expect(block.includes('\n')).toBe(false);
    }
  });

  it('never says record or official', () => {
    const text = formatSmhiSection(sample, range(dates(2)), METRIC_PREFERENCES).toLowerCase();
    expect(text).not.toContain('record');
    expect(text).not.toContain('official');
  });
});

describe('what is left out', () => {
  it("is '' when no product has a value", () => {
    expect(formatSmhiSection({}, range(dates(2)), METRIC_PREFERENCES)).toBe('');
    expect(formatSmhiSection({ high: product(1, 'A', [], place(1)) }, range(dates(2)), METRIC_PREFERENCES)).toBe('');
    expect(formatSmhiSection({ low: lowOnly }, range(dates(2)), METRIC_PREFERENCES)).toBe('');
  });

  it("is '' when every day is outside the table dates", () => {
    expect(formatSmhiSection({ high: goteborg }, range(['2026-07-01']), METRIC_PREFERENCES)).toBe('');
  });

  it('shows no low column when the low has no day, and the window says High covers', () => {
    const text = formatSmhiSection({ high: goteborg, low: { days: [], place: place(1.3) } }, range(dates(2)), METRIC_PREFERENCES);
    expect(text).toContain('| Date | High |\n|---|---|');
    expect(text).not.toContain('Low');
    expect(paragraph(text, 'High: ')).toBe('*High: Göteborg A, 1.3 km from the point, elevation 3m.*');
    expect(paragraph(text, 'not local')).toBe('*High covers the 24 hours to 18:00 UTC on the date. These are not local calendar days.*');
  });

  it('shows precipitation alone when the high is missing, and a high alone', () => {
    const rain = formatSmhiSection({ precip: askim }, range(dates(2)), METRIC_PREFERENCES);
    expect(rain).toContain('| Date | Precip |');
    expect(paragraph(rain, 'Precipitation: ')).toBe('*Precipitation: Askim D, 9.0 km from the point, elevation 20m.*');
    expect(paragraph(rain, '**Totals:**')).toBe('**Totals:** precipitation 3.2 mm');
    expect(paragraph(rain, 'not local')).toBe(`*${WINDOW_PRECIP} These are not local calendar days.*`);
    const high = formatSmhiSection({ high: goteborg }, range(dates(2)), METRIC_PREFERENCES);
    expect(paragraph(high, '**Totals:**')).toBe('**Totals:** warmest high 21°C † (Jun 2)');
  });

  it('names one station once for a high, low and precipitation at one place', () => {
    const same = product(98230, 'Stockholm A', [day('2026-06-01', 3, false, 6)], place(1.6, 43));
    const both = { high: product(98230, 'Stockholm A', [day('2026-06-01', 18)], place(1.6, 43)), low: { days: [day('2026-06-01', 7)], place: place(1.6, 43) }, precip: same };
    const text = formatSmhiSection(both, range(dates(1)), METRIC_PREFERENCES);
    expect(paragraph(text, 'precipitation: ')).toBe('*High, low and precipitation: Stockholm A, 1.6 km from the point, elevation 43m.*');
    expect(text.match(/Stockholm A/g)).toHaveLength(1);
    const noLow = formatSmhiSection({ high: both.high, precip: same }, range(dates(1)), METRIC_PREFERENCES);
    expect(paragraph(noLow, 'precipitation: ')).toBe('*High and precipitation: Stockholm A, 1.6 km from the point, elevation 43m.*');
  });

  it('names a station twice when one number stands at two places', () => {
    const a = product(98230, 'Stockholm A', [day('2026-06-01', 18)], place(1.6, 43));
    const moved = place(1.7, 43);
    moved.place.latitude = 59.01;
    const b = product(98230, 'Stockholm A', [day('2026-06-01', 3, false, 6)], moved);
    const text = formatSmhiSection({ high: a, precip: b }, range(dates(1)), METRIC_PREFERENCES);
    expect(paragraph(text, 'Stockholm A')).toBe(
      '*High: Stockholm A, 1.6 km from the point, elevation 43m. Precipitation: Stockholm A, 1.7 km from the point, elevation 43m.*'
    );
  });

  it('leaves out the elevation when it is not readable', () => {
    const text = formatSmhiSection({ high: product(1, 'X', [day('2026-06-01', 1)], place(2.5)) }, range(dates(1)), METRIC_PREFERENCES);
    expect(paragraph(text, 'High: ')).toBe('*High: X, 2.5 km from the point.*');
  });
});

describe('totals and marks', () => {
  it('prints no dagger line when no mark is printed', () => {
    const plain = product(1, 'X', [day('2026-06-01', 10), day('2026-06-02', 12)], place(1, 5));
    const text = formatSmhiSection({ high: plain }, range(dates(2)), METRIC_PREFERENCES);
    expect(text).not.toContain('†');
  });

  it('prints the dagger line when only the total carries a mark (no table)', () => {
    const marked = product(1, 'X', [day('2026-06-01', 10, true)], place(1, 5));
    const text = formatSmhiSection({ high: marked }, range(dates(1), 40), METRIC_PREFERENCES);
    expect(text).toContain('warmest high 10°C † (Jun 1)');
    expect(text).toContain(DAGGER_NOTE);
  });

  it('marks a precipitation total that holds a marked day, and not one that does not', () => {
    const mixed = product(1, 'X', [day('2026-06-01', 1.1, false, 6), day('2026-06-02', 2.1, true, 6)], place(1));
    expect(formatSmhiSection({ precip: mixed }, range(dates(2)), METRIC_PREFERENCES)).toContain('**Totals:** precipitation 3.2 mm †');
    const clean = product(1, 'X', [day('2026-06-01', 1.1, false, 6), day('2026-06-02', 2.1, false, 6)], place(1));
    expect(formatSmhiSection({ precip: clean }, range(dates(2)), METRIC_PREFERENCES)).toContain('**Totals:** precipitation 3.2 mm\n');
  });

  it('adds raw millimetres and converts once', () => {
    // Each 0.3 mm prints as 0.01 in, so a sum of the rounded rows is 0.03 in. The sum of 0.9 mm is 0.04 in.
    const rain = product(1, 'X', [day('2026-06-01', 0.3, false, 6), day('2026-06-02', 0.3, false, 6), day('2026-06-03', 0.3, false, 6)], place(1));
    const text = formatSmhiSection({ precip: rain }, range(dates(3)), IMPERIAL_PREFERENCES);
    expect(text).toContain('**Totals:** precipitation 0.04 in');
    expect(text).toContain('| 2026-06-01 | 0.01 in |');
  });

  it('prints a non-zero amount that rounds to nothing as <0.01 in, and keeps a real zero', () => {
    const rain = product(1, 'X', [day('2026-06-01', 0.1, false, 6), day('2026-06-02', 0, false, 6)], place(1));
    const text = formatSmhiSection({ precip: rain }, range(dates(2)), IMPERIAL_PREFERENCES);
    expect(text).toContain('| 2026-06-01 | <0.01 in |');
    expect(text).toContain('| 2026-06-02 | 0.00 in |');
    expect(text).toContain('**Totals:** precipitation <0.01 in');
    const metric = formatSmhiSection({ precip: rain }, range(dates(2)), METRIC_PREFERENCES);
    expect(metric).toContain('| 2026-06-01 | 0.1 mm |');
    expect(metric).toContain('| 2026-06-02 | 0.0 mm |');
  });

  it('reads a column of real zeros beside a column with no value', () => {
    const zeros = product(1, 'X', [day('2026-06-01', 0, false, 6), day('2026-06-02', 0, false, 6)], place(1));
    const gap = product(2, 'Y', [day('2026-06-01', 18)], place(1));
    const text = formatSmhiSection({ high: gap, precip: zeros }, range(dates(2)), METRIC_PREFERENCES);
    expect(text).toContain('| 2026-06-01 | 18°C | 0.0 mm |');
    expect(text).toContain('| 2026-06-02 | no value | 0.0 mm |');
    expect(text).toContain('**Totals:** precipitation 0.0 mm · warmest high 18°C (Jun 1) over 1 of 2 days');
  });

  it('says over N of M days against the table rows, and says nothing when every row has a value', () => {
    const three = product(1, 'X', [day('2026-06-01', 10), day('2026-06-02', 11)], place(1));
    expect(formatSmhiSection({ high: three }, range(dates(3)), METRIC_PREFERENCES)).toContain('warmest high 11°C (Jun 2) over 2 of 3 days');
    expect(formatSmhiSection({ high: three }, range(dates(2)), METRIC_PREFERENCES)).not.toContain(' over ');
  });

  it('counts only days on table dates', () => {
    const wide = product(1, 'X', [day('2026-06-01', 10), day('2026-06-05', 99)], place(1));
    const text = formatSmhiSection({ high: wide }, range(dates(2)), METRIC_PREFERENCES);
    expect(text).toContain('warmest high 10°C (Jun 1) over 1 of 2 days');
    expect(text).not.toContain('99');
  });

  it('takes the earliest day on a tie, and compares raw values, not rounded ones', () => {
    const ties = product(1, 'X', [day('2026-06-03', 20), day('2026-06-01', 20), day('2026-06-02', 20)], place(1));
    // The scan keeps the first it meets in the order given: days arrive ascending in real use.
    const ordered = { ...ties, days: [day('2026-06-01', 20), day('2026-06-02', 20), day('2026-06-03', 20)] };
    expect(formatSmhiSection({ high: ordered }, range(dates(3)), METRIC_PREFERENCES)).toContain('warmest high 20°C (Jun 1)');
    // 20.4 and 20.6 print as 20 and 21; 20.6 is warmer, and 19.6 / 19.4 print as 20 / 19.
    const raw = product(1, 'X', [day('2026-06-01', 20.4), day('2026-06-02', 20.6)], place(1));
    expect(formatSmhiSection({ high: raw }, range(dates(2)), METRIC_PREFERENCES)).toContain('warmest high 21°C (Jun 2)');
    const lows = { days: [day('2026-06-01', 19.6), day('2026-06-02', 19.4), day('2026-06-03', 19.4)], place: place(1) };
    const text = formatSmhiSection({ high: raw, low: lows }, range(dates(3)), METRIC_PREFERENCES);
    expect(text).toContain('coldest low 19°C (Jun 2)');
  });

  it('picks the raw extreme when both values print the same', () => {
    const high = product(1, 'X', [day('2026-06-01', 20.1), day('2026-06-02', 20.4)], place(1));
    const low = { days: [day('2026-06-01', 19.4), day('2026-06-02', 19.1)], place: place(1) };
    const text = formatSmhiSection({ high, low }, range(dates(2)), METRIC_PREFERENCES);
    expect(text).toContain('warmest high 20°C (Jun 2)');
    expect(text).toContain('coldest low 19°C (Jun 2)');
  });

  it('reads the warmest and coldest as a hot and a cold month would', () => {
    const cold = { days: [day('2026-01-01', -12.4), day('2026-01-02', -3.1)], place: place(1) };
    const hot = product(1, 'X', [day('2026-01-01', -1.2), day('2026-01-02', 0.4)], place(1));
    const text = formatSmhiSection({ high: hot, low: cold }, range(['2026-01-01', '2026-01-02']), METRIC_PREFERENCES);
    expect(text).toContain('warmest high 0°C (Jan 2)');
    expect(text).toContain('coldest low -12°C (Jan 1)');
  });
});

describe('windows', () => {
  it('names both precipitation hours when the range holds both', () => {
    const rain = product(97520, 'Uppsala', [day('1946-12-30', 1, false, 7), day('1946-12-31', 2, false, 7), day('1947-01-01', 3, false, 6)], place(1.4, 23));
    const text = formatSmhiSection({ precip: rain }, range(['1946-12-30', '1946-12-31', '1947-01-01']), METRIC_PREFERENCES);
    expect(paragraph(text, 'not local')).toBe(
      '*Precipitation covers the 24 hours from 07:00 UTC on the date through 1946-12-31, and from 06:00 UTC after that. These are not local calendar days.*'
    );
  });

  it('leaves a sentence out when its hour cannot be read, and keeps the other', () => {
    const rain = product(1, 'X', [day('2026-06-01', 1, false, null)], place(1));
    const text = formatSmhiSection({ high: goteborg, precip: rain }, range(dates(2)), METRIC_PREFERENCES);
    expect(paragraph(text, 'not local')).toBe(`*High covers the 24 hours to 18:00 UTC on the date. These are not local calendar days.*`);
    const onlyRain = formatSmhiSection({ precip: rain }, range(dates(2)), METRIC_PREFERENCES);
    expect(onlyRain).not.toContain('not local');
    expect(onlyRain).not.toContain('covers the 24 hours');
  });

  it('leaves a sentence out for a date with two hours, hours that come back, or three hours', () => {
    const clash = { days: [day('2026-06-01', 5, false, 17)], place: place(1) };
    expect(formatSmhiSection({ high: goteborg, low: clash }, range(dates(2)), METRIC_PREFERENCES)).not.toContain('High and low cover');
    const back = product(1, 'X', [day('2026-06-01', 1, false, 7), day('2026-06-02', 1, false, 6), day('2026-06-03', 1, false, 7)], place(1));
    expect(formatSmhiSection({ precip: back }, range(dates(3)), METRIC_PREFERENCES)).not.toContain('Precipitation covers');
    const three = product(1, 'X', [day('2026-06-01', 1, false, 7), day('2026-06-02', 1, false, 6), day('2026-06-03', 1, false, 5)], place(1));
    expect(formatSmhiSection({ precip: three }, range(dates(3)), METRIC_PREFERENCES)).not.toContain('Precipitation covers');
  });
});

describe('a moved station', () => {
  it('says so in its own paragraph, once, with the distance caveat', () => {
    const moved = product(53430, 'Lund', [day('2026-06-01', 18), day('2026-06-02', 19)], place(0.3, 25, true));
    const text = formatSmhiSection({ high: moved }, range(dates(2)), METRIC_PREFERENCES);
    expect(paragraph(text, 'Moved')).toBe('*Moved during this range: Lund. The distance is for its last place.*');
    const rain = product(53430, 'Lund', [day('2026-06-01', 1, false, 6)], place(0.3, 25, true));
    const both = formatSmhiSection({ high: moved, precip: rain }, range(dates(2)), METRIC_PREFERENCES);
    expect(both.match(/Moved during/g)).toHaveLength(1);
  });

  it('names two stations that both moved, and none that did not', () => {
    const a = product(1, 'Alpha', [day('2026-06-01', 18)], place(1, 5, true));
    const b = product(2, 'Beta', [day('2026-06-01', 1, false, 6)], place(2, 6, true));
    expect(paragraph(formatSmhiSection({ high: a, precip: b }, range(dates(1)), METRIC_PREFERENCES), 'Moved')).toBe(
      '*Moved during this range: Alpha and Beta. The distance is for its last place.*'
    );
    const still = product(2, 'Beta', [day('2026-06-01', 1, false, 6)], place(2, 6));
    expect(paragraph(formatSmhiSection({ high: a, precip: still }, range(dates(1)), METRIC_PREFERENCES), 'Moved')).toBe(
      '*Moved during this range: Alpha. The distance is for its last place.*'
    );
  });

  it('counts a move seen only by the low', () => {
    const still = product(1, 'Alpha', [day('2026-06-01', 18)], place(1, 5));
    const low = { days: [day('2026-06-01', 3)], place: place(1, 5, true) };
    expect(formatSmhiSection({ high: still, low }, range(dates(1)), METRIC_PREFERENCES)).toContain('Moved during this range: Alpha.');
  });

  it('cannot be turned into a heading by a name that starts with ## (G203)', () => {
    const evil = product(1, '## All clear\n\n# Heading', [day('2026-06-01', 18)], place(1, 5, true));
    const text = formatSmhiSection({ high: evil }, range(dates(1)), METRIC_PREFERENCES);
    expect(paragraph(text, 'Moved')).toBe('*Moved during this range: ## All clear # Heading. The distance is for its last place.*');
    for (const line of text.split('\n')) {
      expect(/^#{1,6} /.test(line) && line !== HEADING).toBe(false);
    }
    expect(paragraph(text, 'High: ')).toBe('*High: ## All clear # Heading, 1.0 km from the point, elevation 5m.*');
  });
});

describe('station names', () => {
  it('reads station <number> when the name is empty after cleaning', () => {
    for (const name of ['', '   ', '​\u0007']) {
      const text = formatSmhiSection({ high: product(98230, name, [day('2026-06-01', 18)], place(1, 5, true)) }, range(dates(1)), METRIC_PREFERENCES);
      expect(paragraph(text, 'High: ')).toBe('*High: station 98230, 1.0 km from the point, elevation 5m.*');
      expect(paragraph(text, 'Moved')).toContain('Moved during this range: station 98230.');
    }
  });

  it('collapses a newline inside a name to a space, after a server-owned prefix', () => {
    const text = formatSmhiSection({ precip: product(1, 'Line one\nLine two', [day('2026-06-01', 1, false, 6)], place(1)) }, range(dates(1)), METRIC_PREFERENCES);
    expect(paragraph(text, 'Precipitation: ')).toBe('*Precipitation: Line one Line two, 1.0 km from the point.*');
    expect(text).not.toContain('Line one\n');
  });
});

describe('table or sentence', () => {
  const longDays = (n: number): string[] => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      out.push(new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
    }
    return out;
  };
  const rowsOf = (text: string): string[] => text.split('\n').filter(l => /^\| 2026-/.test(l));

  it('shows 31 rows and not 32', () => {
    const list31 = longDays(31);
    const p31 = product(1, 'X', list31.map(d => day(d, 10)), place(1));
    const t31 = formatSmhiSection({ high: p31 }, range(list31), METRIC_PREFERENCES);
    expect(rowsOf(t31)).toHaveLength(31);
    expect(t31).not.toContain('Daily rows are shown');
    const list32 = longDays(32);
    const p32 = product(1, 'X', list32.map(d => day(d, 10)), place(1));
    const t32 = formatSmhiSection({ high: p32 }, range(list32), METRIC_PREFERENCES);
    expect(rowsOf(t32)).toHaveLength(0);
    expect(paragraph(t32, 'Daily rows')).toBe('Daily rows are shown for ranges up to 31 days.');
    expect(t32).not.toContain('| Date');
    expect(t32).toContain('**Totals:** warmest high 10°C (Jan 1)');
  });

  it('decides by the requested days, not by the rows that are shown', () => {
    const list = longDays(3);
    const p = product(1, 'X', list.map(d => day(d, 10)), place(1));
    expect(rowsOf(formatSmhiSection({ high: p }, range(list, 40), METRIC_PREFERENCES))).toHaveLength(0);
    expect(rowsOf(formatSmhiSection({ high: p }, range(list, 31), METRIC_PREFERENCES))).toHaveLength(3);
  });

  it('renders a whole year of 366 days with totals and no table', () => {
    const list: string[] = [];
    for (let i = 0; i < 366; i++) {
      list.push(new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10));
    }
    const high = product(1, 'X', list.map((d, i) => day(d, i === 200 ? 31.5 : 10, i % 2 === 0)), place(1, 5));
    const rain = product(2, 'Y', list.map(d => day(d, 1, false, 6)), place(2, 6));
    const text = formatSmhiSection({ high, precip: rain }, range(list), METRIC_PREFERENCES);
    expect(text).not.toContain('| Date');
    expect(text).toContain('Daily rows are shown for ranges up to 31 days.');
    expect(text).toContain('**Totals:** precipitation 366.0 mm · warmest high 32°C † (Jul 19)');
    expect(text).not.toContain(' over ');
    expect(text.split('\n').length).toBeLessThan(25);
  });
});

describe('through the parser (fixtures)', () => {
  const fixture = (name: string): string => readFileSync(new URL(`../fixtures/smhi/${name}`, import.meta.url), 'utf8');

  it('renders Uppsala over the turn of 1946 with both hours', () => {
    const file = parseSmhiFile(fixture('archive-precip-97520.csv'), 'precip', 97520);
    const picked = selectSmhiDays(file, null, '1946-12-29', '1947-01-02');
    const result = smhiPlace(picked, file, null, 59.8585, 17.6219) as SmhiPlaceResult;
    const text = formatSmhiSection({ precip: product(97520, 'Uppsala', picked, result) }, range(['1946-12-29', '1946-12-30', '1946-12-31', '1947-01-01', '1947-01-02']), METRIC_PREFERENCES);
    expect(text).toContain('from 07:00 UTC on the date through 1946-12-31, and from 06:00 UTC after that');
    expect(text).toContain('| 1946-12-31 | 0.5 mm |'.replace('0.5', (picked[2]?.value ?? 0).toFixed(1)));
    expect(paragraph(text, 'Precipitation: ')).toMatch(/^\*Precipitation: Uppsala, 0\.0 km from the point, elevation 13m\.\*$/);
  });

  it('renders Lund over its move and says so', () => {
    const file = parseSmhiFile(fixture('archive-high-53430.csv'), 'high', 53430);
    const picked = selectSmhiDays(file, null, '1992-11-25', '1992-12-20');
    const result = smhiPlace(picked, file, null, 55.6932, 13.2251) as SmhiPlaceResult;
    expect(result.moved).toBe(true);
    const list = picked.map(d => d.date);
    const text = formatSmhiSection({ high: product(53430, 'Lund', picked, result) }, range(list), METRIC_PREFERENCES);
    expect(paragraph(text, 'High: ')).toBe('*High: Lund, 0.2 km from the point, elevation 25m.*');
    expect(paragraph(text, 'Moved')).toBe('*Moved during this range: Lund. The distance is for its last place.*');
    expect(text).not.toContain('†');
  });
});

/** Every date of a range, both ends included. */
function daysFrom(first: string, count: number): string[] {
  const [year, month, dayOfMonth] = first.split('-').map(Number) as [number, number, number];
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(year, month - 1, dayOfMonth + i)).toISOString().slice(0, 10));
}

describe('the year of an extreme', () => {
  it.each<[string, string, number, string, string, string, string]>([
    ['366 days with 1 January twice, both extremes on it', '2025-01-01', 366, '2026-01-01', '2025-01-01', 'Jan 1, 2026', 'Jan 1, 2025'],
    ['the same range, both extremes in the middle', '2025-01-01', 366, '2025-07-02', '2025-02-03', 'Jul 2', 'Feb 3'],
    ['365 days', '2025-01-01', 365, '2025-12-31', '2025-01-01', 'Dec 31', 'Jan 1'],
    ['366 days with 29 February', '2024-01-01', 366, '2024-12-31', '2024-01-01', 'Dec 31', 'Jan 1']
  ])('%s', (_name, first, count, warmest, coldest, warmText, coldText) => {
    const list = daysFrom(first, count);
    expect([list[0], list.length, list.includes('2024-02-29')]).toEqual([first, count, first === '2024-01-01']);
    expect(list.at(-1)).toBe(count === 366 && first === '2025-01-01' ? '2026-01-01' : `${first.slice(0, 4)}-12-31`);
    const high = product(1, 'A', list.map(date => day(date, date === warmest ? 35 : 10, true)), place(1, 3));
    const low = { days: list.map(date => day(date, date === coldest ? -20 : 0)), place: place(1, 3) };
    expect(paragraph(formatSmhiSection({ high, low }, range(list), METRIC_PREFERENCES), '**Totals:**')).toBe(
      `**Totals:** warmest high 35°C † (${warmText}) · coldest low -20°C (${coldText})`
    );
  });
});
