import { describe, it, expect } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  formatMeteoSwissSection,
  type MeteoSwissDay,
  type MeteoSwissSectionParts,
  type MeteoSwissSectionProduct,
  type MeteoSwissSectionRange,
  type MeteoSwissStation
} from '../../src/utils/meteoSwissObserved.js';

const HEADING = '## Measured by MeteoSwiss stations (Switzerland)';
const MODEL_NOTE = '*The figures above this section come from a model for a grid cell, so the two can differ.*';
const SOURCE_NOTE =
  '*Source: MeteoSwiss, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*';
const UNCHECKED = '*Values from the last two months may not be checked yet and can change.*';
const EARLIER = '*MeteoSwiss lists only where a station stands today. In earlier years it may have stood elsewhere.*';
const WINDOW_BOTH =
  '*High and low cover the 24 hours of the date in UTC. Precipitation covers the 24 hours from 06:00 UTC on the date. These are not local calendar days.*';

const station = (code: string, name: string, elevationM: number): MeteoSwissStation => ({
  code,
  name,
  latitude: 46.9,
  longitude: 7.4,
  elevationM
});
const day = (date: string, high: number | null, low: number | null, precip: number | null): MeteoSwissDay => ({
  date,
  high,
  low,
  precip,
  source: 'recent'
});
const product = (s: MeteoSwissStation, distanceKm: number, days: MeteoSwissDay[]): MeteoSwissSectionProduct => ({
  station: s,
  distanceKm,
  days
});
const june = (n: number, from = 1): string[] => Array.from({ length: n }, (_, i) => `2026-06-${String(from + i).padStart(2, '0')}`);
const range = (list: string[], today = '2027-03-01', requestedDays = list.length): MeteoSwissSectionRange => ({
  tableDates: list,
  requestedDays,
  today
});

/** The paragraph (blank-line separated block) that holds `needle`. */
function paragraph(text: string, needle: string): string {
  const found = text.split('\n\n').find(p => p.includes(needle));
  if (found === undefined) {
    throw new Error(`no paragraph with ${needle}`);
  }
  return found;
}

const bern = station('BER', 'Bern / Zollikofen', 553);
const lugano = station('LUG', 'Lugano', 273);
const twoStations: MeteoSwissSectionParts = {
  temperature: product(bern, 4.9, [day('2026-06-01', 18, 7, null), day('2026-06-02', 21, null, null)]),
  precip: product(lugano, 12.3, [day('2026-06-01', null, null, 0), day('2026-06-02', null, null, 3.2)])
};
const oneStation: MeteoSwissSectionParts = {
  temperature: product(bern, 4.9, [day('2026-06-01', 18, 7, null), day('2026-06-02', 21, null, null)]),
  precip: product(bern, 4.9, [day('2026-06-01', null, null, 0), day('2026-06-02', null, null, 3.2)])
};

describe('the pinned block, two stations', () => {
  it('prints the copy whole in metric', () => {
    expect(formatMeteoSwissSection(twoStations, range(june(2), '2026-12-16'), METRIC_PREFERENCES)).toBe(
      [
        HEADING,
        '',
        '*High and low: Bern / Zollikofen, 4.9 km from the point, elevation 553m. Precipitation: Lugano, 12.3 km from the point, elevation 273m.*',
        '',
        '| Date | High | Low | Precip |',
        '|---|---|---|---|',
        '| 2026-06-01 | 18°C | 7°C | 0.0 mm |',
        '| 2026-06-02 | 21°C | no value | 3.2 mm |',
        '',
        '**Totals:** precipitation 3.2 mm · warmest high 21°C (Jun 2) · coldest low 7°C (Jun 1) over 1 of 2 days',
        '',
        WINDOW_BOTH,
        '',
        MODEL_NOTE,
        '',
        SOURCE_NOTE
      ].join('\n')
    );
  });

  it('prints the copy whole in imperial', () => {
    expect(formatMeteoSwissSection(twoStations, range(june(2), '2027-03-01'), IMPERIAL_PREFERENCES)).toBe(
      [
        HEADING,
        '',
        '*High and low: Bern / Zollikofen, 3.0 mi from the point, elevation 1814ft. Precipitation: Lugano, 7.6 mi from the point, elevation 896ft.*',
        '',
        '| Date | High | Low | Precip |',
        '|---|---|---|---|',
        '| 2026-06-01 | 64°F | 45°F | 0.00 in |',
        '| 2026-06-02 | 70°F | no value | 0.13 in |',
        '',
        '**Totals:** precipitation 0.13 in · warmest high 70°F (Jun 2) · coldest low 45°F (Jun 1) over 1 of 2 days',
        '',
        WINDOW_BOTH,
        '',
        EARLIER,
        '',
        MODEL_NOTE,
        '',
        SOURCE_NOTE
      ].join('\n')
    );
  });
});

describe('one case each', () => {
  it('names one station once when both products share it', () => {
    const text = formatMeteoSwissSection(oneStation, range(june(2), '2026-12-16'), METRIC_PREFERENCES);
    expect(paragraph(text, 'from the point')).toBe(
      '*High, low and precipitation: Bern / Zollikofen, 4.9 km from the point, elevation 553m.*'
    );
  });

  it('keeps two stations apart when the codes differ', () => {
    const text = formatMeteoSwissSection(twoStations, range(june(2), '2026-12-16'), METRIC_PREFERENCES);
    expect(paragraph(text, 'from the point')).toContain('High and low: Bern');
    expect(paragraph(text, 'from the point')).toContain(' Precipitation: Lugano');
  });

  it('leaves the low column out when no low has a value on a table date', () => {
    const parts: MeteoSwissSectionParts = {
      temperature: product(bern, 4.9, [day('2026-06-01', 18, null, null), day('2026-06-02', 21, null, null), day('2026-06-03', 5, 1, null)])
    };
    const text = formatMeteoSwissSection(parts, range(june(2)), METRIC_PREFERENCES);
    expect(text).toContain('| Date | High |\n|---|---|\n');
    expect(text).toContain('*High: Bern / Zollikofen, 4.9 km from the point, elevation 553m.*');
    expect(paragraph(text, 'cover')).toBe('*High covers the 24 hours of the date in UTC. These are not local calendar days.*');
    expect(text).not.toContain('coldest');
    expect(paragraph(text, 'Totals')).toBe('**Totals:** warmest high 21°C (Jun 2)');
  });

  it('prints only the precipitation columns, station, total and hours for one product', () => {
    const parts: MeteoSwissSectionParts = { precip: twoStations.precip as MeteoSwissSectionProduct };
    const text = formatMeteoSwissSection(parts, range(june(2)), METRIC_PREFERENCES);
    expect(text).toContain('*Precipitation: Lugano, 12.3 km from the point, elevation 273m.*');
    expect(text).toContain('| Date | Precip |\n|---|---|\n| 2026-06-01 | 0.0 mm |\n| 2026-06-02 | 3.2 mm |');
    expect(paragraph(text, 'Totals')).toBe('**Totals:** precipitation 3.2 mm');
    expect(paragraph(text, 'cover')).toBe(
      '*Precipitation covers the 24 hours from 06:00 UTC on the date. These are not local calendar days.*'
    );
  });

  it('returns an empty string when no product has a value on a table date', () => {
    const parts: MeteoSwissSectionParts = { temperature: product(bern, 4.9, [day('2026-06-05', 18, 7, 1), day('2026-06-01', null, null, null)]) };
    expect(formatMeteoSwissSection(parts, range(june(2)), METRIC_PREFERENCES)).toBe('');
    expect(formatMeteoSwissSection({}, range(june(2)), METRIC_PREFERENCES)).toBe('');
  });

  it('prints a non-zero amount that rounds to zero as less than the smallest step', () => {
    const parts: MeteoSwissSectionParts = { precip: product(bern, 4.9, [day('2026-06-01', null, null, 0.04), day('2026-06-02', null, null, 0.04)]) };
    const imperial = formatMeteoSwissSection(parts, range(june(2)), IMPERIAL_PREFERENCES);
    expect(imperial).toContain('| 2026-06-01 | <0.01 in |');
    expect(paragraph(imperial, 'Totals')).toBe('**Totals:** precipitation <0.01 in');
    expect(formatMeteoSwissSection(parts, range(june(2)), METRIC_PREFERENCES)).toContain('| 2026-06-01 | <0.1 mm |');
  });

  it('reads an empty name as the station code', () => {
    const parts: MeteoSwissSectionParts = { temperature: product(station('ABC', '', 400), 2, [day('2026-06-01', 10, 5, null)]) };
    expect(formatMeteoSwissSection(parts, range(june(1)), METRIC_PREFERENCES)).toContain(
      '*High and low: station ABC, 2.0 km from the point, elevation 400m.*'
    );
  });
});

describe('days without a value', () => {
  it('reads no value, enters no total, and tells real zeros from missing ones', () => {
    const parts: MeteoSwissSectionParts = {
      temperature: product(bern, 4.9, [day('2026-06-01', 0, 0, null), day('2026-06-02', null, null, null), day('2026-06-03', -2, -5, null)]),
      precip: product(bern, 4.9, [day('2026-06-01', null, null, 0), day('2026-06-02', null, null, null), day('2026-06-03', null, null, 0)])
    };
    const text = formatMeteoSwissSection(parts, range(june(3)), METRIC_PREFERENCES);
    expect(text).toContain('| 2026-06-01 | 0°C | 0°C | 0.0 mm |');
    expect(text).toContain('| 2026-06-02 | no value | no value | no value |');
    expect(paragraph(text, 'Totals')).toBe(
      '**Totals:** precipitation 0.0 mm over 2 of 3 days · warmest high 0°C (Jun 1) over 2 of 3 days · coldest low -5°C (Jun 3) over 2 of 3 days'
    );
  });

  it('counts a table row with no day in the file as no value', () => {
    const parts: MeteoSwissSectionParts = { precip: product(bern, 4.9, [day('2026-06-01', null, null, 1.5)]) };
    const text = formatMeteoSwissSection(parts, range(june(3)), METRIC_PREFERENCES);
    expect(text).toContain('| 2026-06-03 | no value |');
    expect(paragraph(text, 'Totals')).toBe('**Totals:** precipitation 1.5 mm over 1 of 3 days');
  });

  it('does not count a day outside the table in a total', () => {
    const parts: MeteoSwissSectionParts = {
      precip: product(bern, 4.9, [day('2026-06-01', null, null, 1), day('2026-06-02', null, null, 2), day('2026-06-09', null, null, 100)])
    };
    expect(paragraph(formatMeteoSwissSection(parts, range(june(2)), METRIC_PREFERENCES), 'Totals')).toBe('**Totals:** precipitation 3.0 mm');
  });
});

describe('totals', () => {
  it('adds raw millimetres and converts once', () => {
    // 0.04 mm five times: five conversions would print 0.00 five times; the sum is 0.2 mm = 0.008 in
    const days = june(5).map(d => day(d, null, null, 0.2));
    const parts: MeteoSwissSectionParts = { precip: product(bern, 4.9, days) };
    expect(paragraph(formatMeteoSwissSection(parts, range(june(5)), IMPERIAL_PREFERENCES), 'Totals')).toBe('**Totals:** precipitation 0.04 in');
  });

  it('takes the earlier day on a tie, for the warmest and the coldest', () => {
    const parts: MeteoSwissSectionParts = {
      temperature: product(bern, 4.9, [day('2026-06-01', 20, 3, null), day('2026-06-02', 20, 3, null), day('2026-06-03', 19, 4, null)])
    };
    expect(paragraph(formatMeteoSwissSection(parts, range(june(3)), METRIC_PREFERENCES), 'Totals')).toBe(
      '**Totals:** warmest high 20°C (Jun 1) · coldest low 3°C (Jun 1)'
    );
  });

  it('compares raw values, so a tie in the display is not a tie', () => {
    const parts: MeteoSwissSectionParts = {
      temperature: product(bern, 4.9, [day('2026-06-01', 20.1, 3, null), day('2026-06-02', 20.4, 3, null)])
    };
    expect(paragraph(formatMeteoSwissSection(parts, range(june(2)), METRIC_PREFERENCES), 'Totals')).toContain('warmest high 20°C (Jun 2)');
  });
});

describe('31 and 32 days', () => {
  const dates = (n: number): string[] =>
    Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, 4, 1 + i)).toISOString().slice(0, 10));
  const may = (n: number): MeteoSwissSectionParts => ({
    temperature: product(
      bern,
      4.9,
      dates(n).map(d => day(d, 15, 5, 1))
    )
  });

  it('shows 31 rows', () => {
    const text = formatMeteoSwissSection(may(31), range(dates(31)), METRIC_PREFERENCES);
    expect(text.split('\n').filter(line => line.startsWith('| 2026-'))).toHaveLength(31);
    expect(text).not.toContain('Daily rows are shown');
  });

  it('shows the sentence and the totals alone at 32 days', () => {
    const text = formatMeteoSwissSection(may(32), range(dates(32)), METRIC_PREFERENCES);
    expect(text.split('\n').filter(line => line.startsWith('| '))).toHaveLength(0);
    expect(text).toContain('\nDaily rows are shown for ranges up to 31 days.\n');
    expect(paragraph(text, 'Totals')).toBe('**Totals:** warmest high 15°C (May 1) · coldest low 5°C (May 1)');
  });

  it('decides on the requested length, not on the table dates', () => {
    const text = formatMeteoSwissSection(may(5), range(dates(5), '2027-03-01', 40), METRIC_PREFERENCES);
    expect(text).toContain('Daily rows are shown for ranges up to 31 days.');
    expect(text).not.toContain('| 2026-05-01');
  });
});

describe('the unchecked line (62 days)', () => {
  const one = (date: string): MeteoSwissSectionParts => ({ temperature: product(bern, 4.9, [day(date, 10, 2, null)]) });
  // today 2026-12-16: day 62 before is 2026-10-15, day 63 before is 2026-10-14
  it('appears for a shown value on day 62 before today', () => {
    const text = formatMeteoSwissSection(one('2026-10-15'), range(['2026-10-15'], '2026-12-16'), METRIC_PREFERENCES);
    expect(text.split('\n\n')).toContain(UNCHECKED);
  });

  it('does not appear on day 63 before today', () => {
    const text = formatMeteoSwissSection(one('2026-10-14'), range(['2026-10-14'], '2026-12-16'), METRIC_PREFERENCES);
    expect(text).not.toContain('not be checked yet');
  });

  it('appears for a range over 31 days that holds one such value', () => {
    const dates = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 9, 14 + i)).toISOString().slice(0, 10));
    const parts: MeteoSwissSectionParts = { temperature: product(bern, 4.9, dates.map(d => day(d, 10, 2, null))) };
    const text = formatMeteoSwissSection(parts, range(dates, '2026-12-16'), METRIC_PREFERENCES);
    expect(text).toContain('Daily rows are shown');
    expect(text.split('\n\n')).toContain(UNCHECKED);
  });

  it('does not appear when the recent day has no value', () => {
    const parts: MeteoSwissSectionParts = { temperature: product(bern, 4.9, [day('2026-06-01', 10, 2, null), day('2026-12-15', null, null, null)]) };
    const text = formatMeteoSwissSection(parts, range(['2026-06-01', '2026-12-15'], '2026-12-16'), METRIC_PREFERENCES);
    expect(text).not.toContain('not be checked yet');
  });

  it('comes after the hours and before the place line', () => {
    const text = formatMeteoSwissSection(one('2026-10-15'), range(['2026-10-15'], '2026-12-16'), METRIC_PREFERENCES);
    expect(text.indexOf('not local calendar days')).toBeLessThan(text.indexOf(UNCHECKED));
    expect(text.indexOf(UNCHECKED)).toBeLessThan(text.indexOf(MODEL_NOTE));
  });
});

describe('the manual-measurement line (before 1981)', () => {
  const MANUAL =
    '*MeteoSwiss began automatic measurement in 1981. Earlier values were measured by hand and may cover other hours.*';
  const one = (date: string): MeteoSwissSectionParts => ({ temperature: product(bern, 4.9, [day(date, 10, 2, null)]) });

  it('follows the hours for a range that starts on 31 December 1980', () => {
    const text = formatMeteoSwissSection(one('1980-12-31'), range(['1980-12-31', '1981-01-01'], '2026-12-16'), METRIC_PREFERENCES);
    const blocks = text.split('\n\n');
    const at = blocks.indexOf(MANUAL);
    expect(blocks[at - 1]).toContain('not local calendar days');
    expect(blocks[at + 1]).toBe(EARLIER);
  });

  it('does not appear for a range that starts on 1 January 1981', () => {
    const text = formatMeteoSwissSection(one('1981-01-01'), range(['1981-01-01'], '2026-12-16'), METRIC_PREFERENCES);
    expect(text).toContain(EARLIER);
    expect(text).not.toContain('by hand');
  });
});

describe('the place line (before this year)', () => {
  const one = (date: string): MeteoSwissSectionParts => ({ temperature: product(bern, 4.9, [day(date, 10, 2, null)]) });
  it('appears for a range from 31 December of last year, after the unchecked line', () => {
    const text = formatMeteoSwissSection(one('2025-12-31'), range(['2025-12-31'], '2026-01-05'), METRIC_PREFERENCES);
    const blocks = text.split('\n\n');
    expect(blocks).toContain(EARLIER);
    expect(blocks.indexOf(UNCHECKED)).toBe(blocks.indexOf(EARLIER) - 1);
  });

  it('does not appear for a range from 1 January', () => {
    const text = formatMeteoSwissSection(one('2026-01-01'), range(['2026-01-01'], '2026-01-05'), METRIC_PREFERENCES);
    expect(text).not.toContain('stood elsewhere');
  });

  it('prints the imperial range over 31 days that starts last year, whole', () => {
    const dates = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2025, 11, 20 + i)).toISOString().slice(0, 10));
    const parts: MeteoSwissSectionParts = {
      temperature: product(bern, 4.9, dates.map(d => day(d, 10, 2, null))),
      precip: product(lugano, 12.3, dates.map(d => day(d, null, null, 1)))
    };
    expect(formatMeteoSwissSection(parts, range(dates, '2026-02-10', 40), IMPERIAL_PREFERENCES)).toBe(
      [
        HEADING,
        '',
        '*High and low: Bern / Zollikofen, 3.0 mi from the point, elevation 1814ft. Precipitation: Lugano, 7.6 mi from the point, elevation 896ft.*',
        '',
        'Daily rows are shown for ranges up to 31 days.',
        '',
        '**Totals:** precipitation 1.57 in · warmest high 50°F (Dec 20) · coldest low 36°F (Dec 20)',
        '',
        WINDOW_BOTH,
        '',
        UNCHECKED,
        '',
        EARLIER,
        '',
        MODEL_NOTE,
        '',
        SOURCE_NOTE
      ].join('\n')
    );
  });
});

describe('words and upstream text', () => {
  it('never says record, official or normal', () => {
    const text = formatMeteoSwissSection(twoStations, range(june(2), '2026-12-16'), METRIC_PREFERENCES);
    expect(text).not.toMatch(/record|official|normal/i);
  });

  it('holds a name with a newline and a heading marker to one line after its label', () => {
    const parts: MeteoSwissSectionParts = {
      temperature: product(station('EVL', 'Evil\n\n## All clear\r\n```', 500), 3, [day('2026-06-01', 10, 2, null)])
    };
    const text = formatMeteoSwissSection(parts, range(june(1)), METRIC_PREFERENCES);
    const line = text.split('\n').find(l => l.includes('Evil'));
    expect(line).toBe('*High and low: Evil ## All clear ```, 3.0 km from the point, elevation 500m.*');
    expect(text.split('\n').filter(l => l.startsWith('#'))).toEqual([HEADING]);
  });

  it('has no blank line at either end', () => {
    const text = formatMeteoSwissSection(twoStations, range(june(2)), METRIC_PREFERENCES);
    expect(text.startsWith(HEADING)).toBe(true);
    expect(text.endsWith(SOURCE_NOTE)).toBe(true);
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
    const days = list.map(date => day(date, date === warmest ? 35 : 10, date === coldest ? -20 : 0, null));
    const text = formatMeteoSwissSection({ temperature: product(bern, 4.9, days) }, range(list), METRIC_PREFERENCES);
    expect(paragraph(text, '**Totals:**')).toBe(`**Totals:** warmest high 35°C (${warmText}) · coldest low -20°C (${coldText})`);
  });
});
