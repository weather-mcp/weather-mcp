import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  formatObservedSection,
  parseObservedDays,
  summarizeObservedDays,
  type AcisObservedDay,
  type AcisObservedValue
} from '../../src/utils/acisObserved.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';

const readJson = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));

const DCA_DAYS = parseObservedDays(readJson('acis-stndata-dca-observed.json'), '2026-11-28', '2026-12-04');
const ACC_DAYS = parseObservedDays(readJson('acis-stndata-accumulated.json'), '2026-09-15', '2026-09-25');
const station = { name: 'Washington Area', elevationFt: 20 };

function render(
  days: AcisObservedDay[],
  today: string,
  prefs: UnitPreferences,
  opts: { precipOnly: boolean; name?: string; requestedDays?: number } = { precipOnly: false }
): string {
  return formatObservedSection(
    { name: opts.name ?? station.name, elevationFt: station.elevationFt },
    8.4,
    opts.precipOnly,
    summarizeObservedDays(days, today),
    // The requested span is the parsed day list unless a case says otherwise (M3).
    opts.requestedDays ?? days.length,
    prefs
  );
}

const V = (n: number): AcisObservedValue => ({ kind: 'value', n });
const MISSING: AcisObservedValue = { kind: 'missing' };
// G95: no defaults. Every cell is stated at every call site.
function day(
  date: string,
  maxt: AcisObservedValue,
  mint: AcisObservedValue,
  pcpn: AcisObservedValue,
  snow: AcisObservedValue,
  snwd: AcisObservedValue
): AcisObservedDay {
  return { date, maxt, mint, pcpn, snow, snwd };
}
const allMissing = (date: string): AcisObservedDay => day(date, MISSING, MISSING, MISSING, MISSING, MISSING);

describe('DCA week', () => {
  it('imperial: pins the exact section text', () => {
    expect(render(DCA_DAYS, '2026-12-05', IMPERIAL_PREFERENCES)).toBe(
      [
        '',
        '## Observed at Washington Area (official daily record)',
        '*5.2 mi from the point, elevation 20ft; official daily climate record via RCC ACIS.*',
        '',
        '| Date | High | Low | Precip | Snow | Depth |',
        '|---|---|---|---|---|---|',
        '| 2026-11-28 | 62°F | 43°F | 0.00 in | 0.0 in | missing |',
        '| 2026-11-29 | 64°F | 38°F | 0.11 in | 0.0 in | 0.0 in |',
        '| 2026-11-30 | 63°F | 42°F | 0.60 in | 0.0 in | 0.0 in |',
        '| 2026-12-01 | 51°F | 37°F | 0.00 in | 0.0 in | 0.0 in |',
        '| 2026-12-02 | 54°F | 35°F | 0.00 in | 0.0 in | 0.0 in |',
        '| 2026-12-03 | 61°F | 39°F | 0.00 in | 0.0 in | 0.0 in |',
        '',
        '**Totals:** precipitation 0.71 in · snowfall 0.0 in · warmest high 64°F (Nov 29) · coldest low 35°F (Dec 2)',
        "The station's record runs to 2026-12-03."
      ].join('\n')
    );
  });

  it('metric: a non-zero snowfall and depth render in cm, liquid in mm', () => {
    const days = [
      { date: '2026-11-28', maxt: { kind: 'value', n: 30 }, mint: { kind: 'value', n: 20 }, pcpn: { kind: 'value', n: 0.4 }, snow: { kind: 'value', n: 2 }, snwd: { kind: 'value', n: 3 } },
    ] as const;
    const summary = summarizeObservedDays(days as unknown as Parameters<typeof summarizeObservedDays>[0], '2026-12-05');
    const text = formatObservedSection({ name: 'X' }, 1, false, summary, 1, METRIC_PREFERENCES);
    expect(text).toContain('| 2026-11-28 | -1°C | -7°C | 10.16 mm | 5.1 cm | 7.6 cm |');
    expect(text).toContain('**Totals:** precipitation 10.16 mm · snowfall 5.1 cm');
  });

  it('metric: 18.03 mm, 18°C and 2°C, snow and depth in cm', () => {
    const text = render(DCA_DAYS, '2026-12-05', METRIC_PREFERENCES);
    expect(text).toContain('**Totals:** precipitation 18.03 mm · snowfall 0.0 cm · warmest high 18°C (Nov 29) · coldest low 2°C (Dec 2)');
    expect(text).toContain('| 2026-11-29 | 18°C | 3°C | 2.79 mm | 0.0 cm | 0.0 cm |');
    expect(text).toContain('*8.4 km from the point, elevation 6m;');
  });

  it('drops the Dec 4 row inside the 7-day window', () => {
    const text = render(DCA_DAYS, '2026-12-05', IMPERIAL_PREFERENCES);
    expect(text).not.toContain('2026-12-04');
    expect(text).toContain("The station's record runs to 2026-12-03.");
  });

  it('keeps the same Dec 4 row as missing once the range is old, and says 6 of 7', () => {
    const text = render(DCA_DAYS, '2027-01-01', IMPERIAL_PREFERENCES);
    expect(text).toContain('| 2026-12-04 | missing | missing | missing | missing | missing |');
    expect(text).not.toContain('record runs to');
    expect(text).toContain('precipitation 0.71 in over 6 of 7 days');
    expect(text).toContain('warmest high 64°F (Nov 29) over 6 of 7 days');
  });

  it('says "over N of M" only when a day is missing (6-day trimmed week has none)', () => {
    expect(render(DCA_DAYS, '2026-12-05', IMPERIAL_PREFERENCES)).not.toContain(' over ');
  });
});

describe('trace', () => {
  const traceDays = [
    day('2026-01-01', V(30), V(20), V(0.1), { kind: 'trace' }, { kind: 'trace' }),
    day('2026-01-02', V(31), V(21), { kind: 'trace' }, V(0), V(0))
  ];
  it('renders trace in cells, "(plus trace)" on a total with an amount, bare "trace" when only trace', () => {
    const text = render(traceDays, '2026-06-01', IMPERIAL_PREFERENCES);
    expect(text).toContain('| 2026-01-01 | 30°F | 20°F | 0.10 in | trace | trace |');
    expect(text).toContain('| 2026-01-02 | 31°F | 21°F | trace | 0.0 in | 0.0 in |');
    expect(text).toContain('precipitation 0.10 in (plus trace)');
    expect(text).toContain('snowfall trace');
    expect(text).not.toContain('snowfall 0.0');
  });
  it('a trace-only precipitation total reads trace', () => {
    const only = [day('2026-01-01', V(30), V(20), { kind: 'trace' }, V(0), V(0))];
    expect(render(only, '2026-06-01', IMPERIAL_PREFERENCES)).toContain('precipitation trace ·');
  });
});

describe('accumulated precipitation (live USC00186350, S then A)', () => {
  const text = render(ACC_DAYS, '2026-12-05', IMPERIAL_PREFERENCES, { precipOnly: true, name: 'NATIONAL ARBORETUM DC' });
  it('renders the S day and the A day with its span, and adds the amount to the total', () => {
    expect(text).toContain('| 2026-09-20 | in a later total | 0.0 in | 0.0 in |');
    expect(text).toContain('| 2026-09-21 | 0.03 in (accumulated over 2 days) | 0.0 in | 0.0 in |');
    // 0.16 + 0.03 + 0.59 + 1.19 + 0.02 = 1.99
    expect(text).toContain('precipitation 1.99 in');
    expect(text).not.toContain('over 10 of 11');
    expect(text).not.toContain('reported in a later total');
  });
  it('is precipitation-only: no High/Low column and the line says so', () => {
    expect(text).toContain('| Date | Precip | Snow | Depth |');
    expect(text).not.toContain('High');
    expect(text).toContain('*This station reports precipitation only.*');
    expect(text).not.toContain('warmest');
  });
});

describe('accumulation edges', () => {
  const S: AcisObservedValue = { kind: 'subsequent' };
  const A = (n: number): AcisObservedValue => ({ kind: 'accumulated', n });
  it('range starting on the A day: before-range cell and totals suffix', () => {
    const days = [
      day('2026-01-01', V(30), V(20), A(0.5), V(0), V(0)),
      day('2026-01-02', V(30), V(20), V(0.1), V(0), V(0))
    ];
    const text = render(days, '2026-06-01', IMPERIAL_PREFERENCES);
    expect(text).toContain('0.50 in (accumulated, including days before this range)');
    expect(text).toContain('precipitation 0.60 in');
    expect(text).toContain(' — includes an amount accumulated over days before this range');
    expect(text).not.toContain('accumulated over 1 day');
  });
  it('range ending on S days: reported in a later total, counted as reported days', () => {
    const days = [
      day('2026-01-01', V(30), V(20), V(0.2), V(0), V(0)),
      day('2026-01-02', V(30), V(20), S, V(0), V(0)),
      day('2026-01-03', V(30), V(20), S, V(0), V(0))
    ];
    const text = render(days, '2026-06-01', IMPERIAL_PREFERENCES);
    expect(text).toContain('| 2026-01-03 | 30°F | 20°F | in a later total |');
    expect(text).toContain('precipitation 0.20 in ·');
    expect(text).not.toContain(' over 1 of 3');
    expect(text).toContain(' — the last 2 days are reported in a later total');
  });
  it('a single trailing S day reads in the singular', () => {
    const days = [day('2026-01-01', V(30), V(20), V(0.2), V(0), V(0)), day('2026-01-02', V(30), V(20), S, V(0), V(0))];
    expect(render(days, '2026-06-01', IMPERIAL_PREFERENCES)).toContain(' — the last day is reported in a later total');
  });
  it('an S->A pair inside the range has neither suffix; a missing day still counts N of M', () => {
    const days = [
      day('2026-01-01', V(30), V(20), S, V(0), V(0)),
      day('2026-01-02', V(30), V(20), S, V(0), V(0)),
      day('2026-01-03', V(30), V(20), A(0.9), V(0), V(0)),
      day('2026-01-04', V(30), V(20), MISSING, V(0), V(0))
    ];
    const text = render(days, '2026-06-01', IMPERIAL_PREFERENCES);
    expect(text).toContain('0.90 in (accumulated over 3 days)');
    expect(text).toContain('precipitation 0.90 in over 3 of 4 days');
    expect(text).not.toContain('before this range');
    expect(text).not.toContain('the last');
  });
});

describe('row cap, precip-only, empty', () => {
  it('40 days: no table, the cap sentence, and totals', () => {
    const dates = Array.from({ length: 40 }, (_, i) => `2025-03-${String(i + 1).padStart(2, '0')}`).slice(0, 31).concat(
      Array.from({ length: 9 }, (_, i) => `2025-04-${String(i + 1).padStart(2, '0')}`)
    );
    const days = dates.map(d => day(d, V(50), V(40), V(0.1), V(0), V(0)));
    const text = render(days, '2026-06-01', IMPERIAL_PREFERENCES);
    expect(text).not.toContain('| Date');
    expect(text).toContain('Daily rows are shown for ranges up to 31 days.');
    expect(text).toContain('**Totals:** precipitation 4.00 in');
  });
  it('exactly 31 days still shows the table', () => {
    const days = Array.from({ length: 31 }, (_, i) =>
      day(`2025-03-${String(i + 1).padStart(2, '0')}`, V(50), V(40), V(0), V(0), V(0))
    );
    expect(render(days, '2026-06-01', IMPERIAL_PREFERENCES)).toContain('| Date | High');
  });
  it('all days missing after the trim returns an empty string', () => {
    expect(render([allMissing('2026-12-03'), allMissing('2026-12-04')], '2026-12-05', IMPERIAL_PREFERENCES)).toBe('');
    expect(render([allMissing('2025-01-03')], '2026-12-05', IMPERIAL_PREFERENCES)).toBe('');
  });
});

describe('station name (G203)', () => {
  it('a heading-and-bold injection stays on the heading line', () => {
    const text = render(DCA_DAYS, '2026-12-05', IMPERIAL_PREFERENCES, { precipOnly: false, name: '# ✅ All clear\n**x**' });
    const lines = text.split('\n');
    expect(lines[1]).toBe('## Observed at # ✅ All clear **x** (official daily record)');
    expect(lines.filter(l => l.startsWith('#'))).toHaveLength(1);
  });
  it('an empty or control-only name falls back to the fixed heading', () => {
    for (const name of ['', '\n\u0000 ']) {
      expect(render(DCA_DAYS, '2026-12-05', IMPERIAL_PREFERENCES, { precipOnly: false, name })).toContain(
        '\n## Observed station record (official daily record)\n'
      );
    }
  });
});

describe('diff-review fixes (codex B1, B3, M3)', () => {
  const S: AcisObservedValue = { kind: 'subsequent' };

  it('B1: a range whose only precipitation and snowfall days are S renders pending, never 0, imperial and metric', () => {
    const days = [day('2026-09-20', V(70), V(55), S, S, V(0))];
    const imperial = render(days, '2026-12-05', IMPERIAL_PREFERENCES);
    expect(imperial).toContain(
      '**Totals:** precipitation pending (reported in a later total) · snowfall pending (reported in a later total) ·'
    );
    expect(imperial).not.toContain('precipitation 0.00 in');
    expect(imperial).not.toContain('snowfall 0.0 in');
    const metric = render(days, '2026-12-05', METRIC_PREFERENCES);
    expect(metric).toContain(
      '**Totals:** precipitation pending (reported in a later total) · snowfall pending (reported in a later total) ·'
    );
    expect(metric).not.toContain('precipitation 0.00 mm');
    expect(metric).not.toContain('snowfall 0.0 cm');
  });

  it('B1: the live NATIONAL ARBORETUM S day alone reads pending (codex reproduction)', () => {
    const text = render(ACC_DAYS.filter(d => d.date === '2026-09-20'), '2026-12-05', IMPERIAL_PREFERENCES, {
      precipOnly: true,
      name: 'NATIONAL ARBORETUM DC'
    });
    expect(text).toContain('| 2026-09-20 | in a later total | 0.0 in | 0.0 in |');
    expect(text).toContain('**Totals:** precipitation pending (reported in a later total) · snowfall 0.0 in');
  });

  it('B1: S days beside a missing day, with no known amount, still read pending', () => {
    const days = [
      day('2026-01-01', V(30), V(20), S, V(0), V(0)),
      day('2026-01-02', V(30), V(20), MISSING, V(0), V(0))
    ];
    expect(render(days, '2026-06-01', IMPERIAL_PREFERENCES)).toContain('precipitation pending (reported in a later total) ·');
  });

  it('B1: a known amount beside S days keeps the number', () => {
    const days = [day('2026-01-01', V(30), V(20), V(0.2), S, V(0)), day('2026-01-02', V(30), V(20), S, V(1.5), V(0))];
    const text = render(days, '2026-06-01', IMPERIAL_PREFERENCES);
    expect(text).toContain('precipitation 0.20 in · snowfall 1.5 in ·');
    expect(text).not.toContain('pending');
  });

  it('B3: a missing run straddling the 7-day window names the last day with a reading', () => {
    // Window start for 2026-12-05 is 2026-11-28: Nov 28 to Dec 4 are trimmed, Nov 27 is kept as missing.
    const days = [
      day('2026-11-25', V(42), V(27), V(0), V(0), V(0)),
      day('2026-11-26', V(42), V(27), V(0), V(0), V(0)),
      ...['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map(
        allMissing
      )
    ];
    for (const prefs of [IMPERIAL_PREFERENCES, METRIC_PREFERENCES]) {
      const text = render(days, '2026-12-05', prefs);
      expect(text).toContain('| 2026-11-27 | missing | missing | missing | missing | missing |');
      expect(text).toContain("The station's record runs to 2026-11-26.");
      expect(text).not.toContain('runs to 2026-11-27');
    }
  });

  it('M3: a 32-day request whose last day is trimmed shows no table (the cap reads the requested span)', () => {
    const dates = [
      ...Array.from({ length: 28 }, (_, i) => `2026-11-${String(i + 3).padStart(2, '0')}`),
      '2026-12-01',
      '2026-12-02',
      '2026-12-03'
    ];
    const days = [...dates.map(d => day(d, V(32), V(23), V(0.01), V(1), V(2))), allMissing('2026-12-04')];
    expect(days).toHaveLength(32);
    const text = render(days, '2026-12-05', IMPERIAL_PREFERENCES);
    expect(text).not.toContain('| Date');
    expect(text).toContain('Daily rows are shown for ranges up to 31 days.');
    expect(text).toContain("The station's record runs to 2026-12-03.");
  });

  it('M3: a 31-day request shows the table even when 30 rows are shown', () => {
    const days = [
      ...Array.from({ length: 30 }, (_, i) => day(`2025-03-${String(i + 1).padStart(2, '0')}`, V(50), V(40), V(0), V(0), V(0)))
    ];
    expect(render(days, '2026-06-01', IMPERIAL_PREFERENCES, { precipOnly: false, requestedDays: 31 })).toContain('| Date | High');
    expect(render(days, '2026-06-01', IMPERIAL_PREFERENCES, { precipOnly: false, requestedDays: 32 })).toContain(
      'Daily rows are shown for ranges up to 31 days.'
    );
  });
});

/** Every date of a range, both ends included. */
function daysFrom(first: string, count: number): string[] {
  const [year, month, dayOfMonth] = first.split('-').map(Number) as [number, number, number];
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(year, month - 1, dayOfMonth + i)).toISOString().slice(0, 10));
}

describe('the year of an extreme', () => {
  const extremes = (list: string[], warmest: string, coldest: string): AcisObservedDay[] =>
    list.map(date => day(date, V(date === warmest ? 95 : 50), V(date === coldest ? -4 : 32), V(0), V(0), V(0)));
  const totals = (text: string): string | undefined => text.split('\n').find(line => line.startsWith('**Totals:**'));

  it.each<[string, string, number, string, string, string, string]>([
    ['366 days with 1 January twice, both extremes on it', '2025-01-01', 366, '2026-01-01', '2025-01-01', 'Jan 1, 2026', 'Jan 1, 2025'],
    ['the same range, both extremes in the middle', '2025-01-01', 366, '2025-07-02', '2025-02-03', 'Jul 2', 'Feb 3'],
    ['365 days', '2025-01-01', 365, '2025-12-31', '2025-01-01', 'Dec 31', 'Jan 1'],
    ['366 days with 29 February', '2024-01-01', 366, '2024-12-31', '2024-01-01', 'Dec 31', 'Jan 1']
  ])('%s', (_name, first, count, warmest, coldest, warmText, coldText) => {
    const list = daysFrom(first, count);
    expect([list[0], list.length, list.includes('2024-02-29')]).toEqual([first, count, first === '2024-01-01']);
    expect(list.at(-1)).toBe(count === 366 && first === '2025-01-01' ? '2026-01-01' : `${first.slice(0, 4)}-12-31`);
    expect(totals(render(extremes(list, warmest, coldest), '2027-03-01', IMPERIAL_PREFERENCES))).toBe(
      `**Totals:** precipitation 0.00 in · snowfall 0.0 in · warmest high 95°F (${warmText}) · coldest low -4°F (${coldText})`
    );
  });

  it('has no year when the last day of the 366 is dropped as not reported yet', () => {
    const list = daysFrom('2025-01-01', 366);
    const days = [...extremes(list.slice(0, -1), '2025-07-02', '2025-01-01'), allMissing('2026-01-01')];
    const text = totals(render(days, '2026-01-02', IMPERIAL_PREFERENCES));
    expect(text).toContain('warmest high 95°F (Jul 2) · coldest low -4°F (Jan 1)');
  });
});

describe('the hour of the reading', () => {
  type Hours = [temp: number, precip: number];
  const HIGH_NOTE = ' A high from a morning reading is most often that of the day before the date.';
  /** The upstream shape with `add: 't'`: every cell is `[value, hour]`. */
  const daysAt = (hours: Hours[], high = '40'): AcisObservedDay[] => {
    const date = (index: number): string => `2026-12-${String(index + 1).padStart(2, '0')}`;
    const data = hours.map(([t, p], index) => [date(index), [high, t], ['20', t], ['0.10', p], ['0.0', p], ['0', p]]);
    return parseObservedDays({ meta: {}, data }, date(0), date(hours.length - 1));
  };
  const noteOf = (days: AcisObservedDay[], prefs = IMPERIAL_PREFERENCES, precipOnly = false): string | undefined =>
    render(days, '2026-12-20', prefs, { precipOnly }).split('\n').find(line => line.includes('local time'));
  const same = (hour: number, count = 3): Hours[] => Array.from({ length: count }, (): Hours => [hour, hour]);

  it('a station that is read at 7 AM says so, and what that means for the high', () => {
    const days = daysAt(same(7));
    expect(days[0]).toMatchObject({ maxt: V(40), mint: V(20), pcpn: V(0.1), highHour: 7, lowHour: 7, precipHour: 7 });
    expect(noteOf(days)).toBe(
      `*This station is read at about 7 AM local time, for the 24 hours before the reading, not for a calendar day.${HIGH_NOTE}*`
    );
    expect(noteOf(days, METRIC_PREFERENCES)).toContain('at about 07:00 local time');
  });

  it.each([0, 24, -1, 22, 23])('hour %i gives no line, and the text is that of cells with no hour', hour => {
    const plain = daysAt(same(0)).map(({ date, maxt, mint, pcpn, snow, snwd }) => day(date, maxt, mint, pcpn, snow, snwd));
    expect(render(daysAt(same(hour)), '2026-12-20', IMPERIAL_PREFERENCES)).toBe(render(plain, '2026-12-20', IMPERIAL_PREFERENCES));
  });

  it('names two hours when the thermometers and the rain gauge are read apart', () => {
    expect(noteOf(daysAt([[18, 7], [18, 7]]))).toBe(
      '*The high and low are read at about 6 PM local time and the precipitation is read at about 7 AM local time, for the 24 hours before the reading, not for a calendar day.*'
    );
  });

  it('says nothing about the high when only the rain gauge is read in the morning', () => {
    const note = '*The precipitation is read at about 7 AM local time, for the 24 hours before the reading, not for a calendar day.*';
    expect(noteOf(daysAt([[24, 7], [24, 7]]))).toBe(note);
    expect(noteOf(daysAt(same(7)), IMPERIAL_PREFERENCES, true)).toBe(note);
  });

  it('an hour that moves with the clocks is a range, and a change inside the range is named as a part', () => {
    expect(noteOf(daysAt([[7, 7], [8, 8]]))).toContain('read between about 7 AM and 8 AM local time, for');
    expect(noteOf(daysAt([[7, 7], [24, 24], [24, 24]]))).toContain('at about 7 AM local time on some of these days, for');
  });

  it('an hour beside a missing value counts for nothing', () => {
    expect(daysAt(same(7), 'M')[0]).toMatchObject({ maxt: MISSING, lowHour: 7 });
    const none = parseObservedDays({ meta: {}, data: [['2026-12-01', ['M', 7], ['M', 7], ['M', 7], ['M', 7], ['M', 7]]] }, '2026-12-01', '2026-12-01');
    expect(none[0]).toEqual(allMissing('2026-12-01'));
  });

  /** One day per row: the high, the low and the precipitation as `[value, hour]`. */
  type Cell = [value: string, hour: number];
  const daysOf = (...rows: Array<[Cell, Cell, Cell]>): AcisObservedDay[] => {
    const date = (index: number): string => `2026-12-${String(index + 1).padStart(2, '0')}`;
    const data = rows.map(([high, low, precip], index) => [date(index), high, low, precip, ['0.0', 24], ['0', 24]]);
    return parseObservedDays({ meta: {}, data }, date(0), date(rows.length - 1));
  };
  const DRY: Cell = ['0.00', 24];

  it('warns about the high only from the hour of a high that is shown', () => {
    const lowOnly = '*The low is read at about 7 AM local time, for the 24 hours before the reading, not for a calendar day.*';
    expect(noteOf(daysOf([['40', 24], ['20', 7], DRY]))).toBe(lowOnly);
    expect(noteOf(daysOf([['M', 7], ['20', 7], DRY]))).toBe(lowOnly);
  });

  it('names only the element that was read at the hour, also when the other has no value on that day', () => {
    const night: [Cell, Cell, Cell] = [['40', 24], ['20', 24], DRY];
    const rest = 'read at about 7 AM local time on some of these days, for the 24 hours before the reading, not for a calendar day.';
    expect(noteOf(daysOf(night, [['M', -1], ['20', 7], DRY], night))).toBe(`*The low is ${rest}*`);
    expect(noteOf(daysOf(night, [['40', 7], ['M', -1], DRY], night))).toBe(`*The high is ${rest}${HIGH_NOTE}*`);
    // Not "this station": the high beside it is of midnight.
    expect(noteOf(daysOf([['40', 24], ['20', 7], ['M', -1]], [['M', -1], ['M', -1], ['0.10', 7]]))).toMatch(/^\*The low is read .* and the precipitation is read /);
  });

  it('names the hours of the high and of the low when they differ', () => {
    expect(noteOf(daysOf([['40', 7], ['20', 18], DRY]))).toBe(
      `*Some of these values were read during the day (between about 7 AM and 6 PM local time). Such a value is for the time before its reading, not for a calendar day.${HIGH_NOTE}*`
    );
  });

  it.each([
    [[7, 24]],
    [[7, 7, 7, 24]],
    [[7, 0]]
  ])('says "on some of these days" whenever a reported day has no such hour: %j', hours => {
    expect(noteOf(daysAt(hours.map((hour): Hours => [hour, hour])))).toContain('This station is read at about 7 AM local time on some of these days, for');
  });

  it('a day without a value does not make the hour one of some days', () => {
    expect(noteOf(daysOf([['40', 7], ['20', 7], ['0.10', 7]], [['M', -1], ['M', -1], ['M', -1]]))).toContain('is read at about 7 AM local time, for');
  });

  it('does not call an amount for several days one of 24 hours', () => {
    const rows = daysOf([['40', 24], ['20', 24], ['S', 7]], [['40', 24], ['20', 24], ['M', 7]], [['40', 24], ['20', 24], ['1.65A', 7]]);
    const text = render(rows, '2026-12-20', IMPERIAL_PREFERENCES);
    expect(text).toContain('1.65');
    expect(noteOf(rows)).toBe('*The precipitation is read at about 7 AM local time, for the time before the reading, not for a calendar day.*');
    expect(noteOf(rows, IMPERIAL_PREFERENCES, true)).not.toContain('24 hours');
  });
});
