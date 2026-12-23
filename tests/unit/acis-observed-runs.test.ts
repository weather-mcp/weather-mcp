/**
 * A US station can report several days of rain or snow as one amount. ACIS writes "S" on the first
 * day of such a run only, "M" on the days between, and "<n>A" on the last. The fixture is Piedmont
 * Research Station, Virginia, 1 to 24 October 2026: runs of 3 to 5, 10 to 12 and 17 to 21 October.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import {
  formatObservedSection,
  parseObservedDays,
  summarizeObservedDays,
  type AcisObservedDay,
  type AcisObservedValue
} from '../../src/utils/acisObserved.js';

const FIXTURE: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/acis-stndata-piedmont-runs.json', import.meta.url), 'utf8')
);
const OCTOBER = parseObservedDays(FIXTURE, '2026-10-01', '2026-10-24');
/** Long after every range below, so nothing is left out as a late report. */
const LATER = '2026-12-23';

function section(days: AcisObservedDay[], today: string, prefs: UnitPreferences = IMPERIAL_PREFERENCES): string {
  return formatObservedSection(
    { name: 'Piedmont', elevationFt: 520 }, 1, false, summarizeObservedDays(days, today), days.length, prefs
  );
}
const totals = (text: string): string | undefined => text.split('\n').find(l => l.startsWith('**Totals:**'));
/** One column of the table: 3 is rain, 4 is snow. */
const column = (text: string, index: number): string[] =>
  text.split('\n').filter(l => /^\| \d{4}-/.test(l)).map(l => l.split('|')[index + 1]!.trim());
const RAIN = 3;
const SNOW = 4;

/** "S", "M", "T", "<n>A" or a number, as ACIS writes them. */
function cell(text: string): AcisObservedValue {
  if (text === 'S') return { kind: 'subsequent' };
  if (text === 'M') return { kind: 'missing' };
  if (text === 'T') return { kind: 'trace' };
  return text.endsWith('A') ? { kind: 'accumulated', n: Number(text.slice(0, -1)) } : { kind: 'value', n: Number(text) };
}
/** Days from 1 October 2026 with the given rain and snow; high 60, low 40 and depth 0 on each. */
function days(rain: string, snow: string): AcisObservedDay[] {
  const s = snow.split(' ');
  return rain.split(' ').map((r, i) => ({
    date: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10),
    maxt: { kind: 'value', n: 60 }, mint: { kind: 'value', n: 40 }, pcpn: cell(r), snow: cell(s[i]!), snwd: { kind: 'value', n: 0 }
  }));
}
const EXTREMES = ' · warmest high 60°F (Oct 1) · coldest low 40°F (Oct 1)';

describe('a real station with three runs', () => {
  it.each([
    [11, 16, ['missing', '1.92 in (accumulated, may include days before this range)', '0.00 in', '0.00 in', '0.06 in', '0.12 in'],
      'precipitation 2.10 in over 5 of 6 days', ' — may include an amount accumulated over days before this range'],
    [3, 9, ['in a later total', 'in a later total', '1.65 in (accumulated over 3 days)', '0.00 in', '0.00 in', '0.00 in', '0.00 in'],
      'precipitation 1.65 in', ''],
    [17, 22, ['in a later total', 'in a later total', 'in a later total', 'in a later total', '0.38 in (accumulated over 5 days)', '0.00 in'],
      'precipitation 0.38 in', ''],
    [12, 16, ['1.92 in (accumulated, including days before this range)', '0.00 in', '0.00 in', '0.06 in', '0.12 in'],
      'precipitation 2.10 in', ' — includes an amount accumulated over days before this range'],
    [13, 19, ['0.00 in', '0.00 in', '0.06 in', '0.12 in', 'in a later total', 'in a later total', 'in a later total'],
      'precipitation 0.18 in', ' — the last 3 days are reported in a later total'],
    [18, 20, ['missing', 'missing', 'missing'], 'precipitation not reported', '']
  ])('%i to %i October', (from, to, rain, total, ending) => {
    const text = section(OCTOBER.slice(from - 1, to), LATER);
    expect(column(text, RAIN)).toEqual(rain);
    const line = totals(text)!;
    expect(line.startsWith(`**Totals:** ${total} · snowfall 0.0 in · warmest high `)).toBe(true);
    expect(line.slice(line.lastIndexOf(')') + 1)).toBe(ending);
  });

  it('the whole month so far, in both unit systems', () => {
    const text = section(OCTOBER, LATER);
    expect(column(text, RAIN).filter(c => c.includes('accumulated'))).toEqual([
      '1.65 in (accumulated over 3 days)', '1.92 in (accumulated over 3 days)', '0.38 in (accumulated over 5 days)'
    ]);
    expect(totals(text)).toMatch(/^\*\*Totals:\*\* precipitation 4\.13 in · snowfall 0\.0 in · .*\)$/);
    const metric = section(OCTOBER, LATER, METRIC_PREFERENCES);
    expect(column(metric, RAIN)[4]).toBe('41.91 mm (accumulated over 3 days)');
    expect(totals(metric)).toMatch(/^\*\*Totals:\*\* precipitation 104\.90 mm · snowfall 0\.0 cm · .*\)$/);
  });
});

describe('the shapes of a run', () => {
  const NONE = '0 0 0 0 0 0';
  it.each([
    ['two days', '0 S 0.5A', ['0.00 in', 'in a later total', '0.50 in (accumulated over 2 days)'], 'precipitation 0.50 in', ''],
    ['a longer start', 'M M 0.5A', ['missing', 'missing', '0.50 in (accumulated, may include days before this range)'],
      'precipitation 0.50 in over 1 of 3 days', ' — may include an amount accumulated over days before this range'],
    ['no S after a reading and a missing day', '0.2 M 0.5A', ['0.20 in', 'missing', '0.50 in (accumulated over more than one day)'],
      'precipitation 0.70 in over 2 of 3 days', ''],
    ['no S after a reading', '0.2 0.5A', ['0.20 in', '0.50 in (accumulated over more than one day)'], 'precipitation 0.70 in', ''],
    ['a reading ends the run', 'S M 0.1 M', ['in a later total', 'in a later total', '0.10 in', 'missing'],
      'precipitation 0.10 in over 3 of 4 days', ''],
    ['a trace ends the run', 'S T M', ['in a later total', 'trace', 'missing'], 'precipitation trace over 2 of 3 days', ''],
    ['a missing day before a run with no amount yet', 'M S', ['missing', 'in a later total'],
      'precipitation pending (reported in a later total)', ' — the last day is reported in a later total'],
    ['a start before the range and an open end', 'M 0.5A 0 S M', ['missing', '0.50 in (accumulated, may include days before this range)', '0.00 in', 'in a later total', 'in a later total'],
      'precipitation 0.50 in over 4 of 5 days', ' — may include an amount accumulated over days before this range — the last 2 days are reported in a later total']
  ])('%s', (_name, rain, cells, total, ending) => {
    const text = section(days(rain, NONE), LATER);
    expect(column(text, RAIN)).toEqual(cells);
    expect(totals(text)).toBe(`**Totals:** ${total} · snowfall 0.0 in${EXTREMES}${ending}`);
  });

  it('rain and snow each have their own run', () => {
    const rain = section(days('S M 0.5A', '0 M 0'), LATER);
    expect(column(rain, RAIN)).toEqual(['in a later total', 'in a later total', '0.50 in (accumulated over 3 days)']);
    expect(column(rain, SNOW)).toEqual(['0.0 in', 'missing', '0.0 in']);
    expect(totals(rain)).toBe(`**Totals:** precipitation 0.50 in · snowfall 0.0 in over 2 of 3 days${EXTREMES}`);
    const snow = section(days('0 M 0', 'S M 5A'), LATER);
    expect(column(snow, RAIN)).toEqual(['0.00 in', 'missing', '0.00 in']);
    expect(column(snow, SNOW)).toEqual(['in a later total', 'in a later total', '5.0 in (accumulated over 3 days)']);
    expect(totals(snow)).toBe(`**Totals:** precipitation 0.00 in over 2 of 3 days · snowfall 5.0 in${EXTREMES}`);
  });

  it.each([
    ['0.5A 0', 'M 5A', '0.50 in (accumulated, including days before this range)', '5.0 in (accumulated, may include days before this range)',
      'precipitation 0.50 in · snowfall 5.0 in over 1 of 2 days'],
    ['M 0.5A', '5A 0', '0.50 in (accumulated, may include days before this range)', '5.0 in (accumulated, including days before this range)',
      'precipitation 0.50 in over 1 of 2 days · snowfall 5.0 in']
  ])('rain %s, snow %s: the totals line has the certain note only', (rain, snow, rainCell, snowCell, total) => {
    const text = section(days(rain, snow), LATER);
    expect(column(text, RAIN)).toContain(rainCell);
    expect(column(text, SNOW)).toContain(snowCell);
    expect(totals(text)).toBe(`**Totals:** ${total}${EXTREMES} — includes an amount accumulated over days before this range`);
  });

  it('over 31 days, where only the totals line can say it', () => {
    const text = section(days(['M', '0.5A', ...Array<string>(38).fill('0')].join(' '), Array<string>(40).fill('0').join(' ')), LATER);
    expect(text).toContain('Daily rows are shown for ranges up to 31 days.');
    expect(totals(text)).toBe(
      `**Totals:** precipitation 0.50 in over 39 of 40 days · snowfall 0.0 in${EXTREMES} — may include an amount accumulated over days before this range`
    );
  });

  it('over 31 days, a run that is open at the end', () => {
    const zeros = (n: number): string => Array<string>(n).fill('0').join(' ');
    const text = section(days(`${zeros(31)} S M`, zeros(33)), LATER);
    expect(column(text, RAIN)).toEqual([]);
    expect(totals(text)).toBe(
      `**Totals:** precipitation 0.00 in · snowfall 0.0 in${EXTREMES} — the last 2 days are reported in a later total`
    );
  });

  it('snow alone gives both endings', () => {
    const text = section(days('0 0 0 0 0', 'M 5A 0 S M'), LATER);
    expect(column(text, SNOW)).toEqual([
      'missing', '5.0 in (accumulated, may include days before this range)', '0.0 in', 'in a later total', 'in a later total'
    ]);
    expect(totals(text)).toBe(
      `**Totals:** precipitation 0.00 in · snowfall 5.0 in over 4 of 5 days${EXTREMES} — may include an amount accumulated over days before this range — the last 2 days are reported in a later total`
    );
  });
});

describe('the last days of a recent range', () => {
  /** 1 October complete; after it the station has sent rain cells only. */
  const recent = (rain: string): AcisObservedDay[] => days(rain, '0 M M M').map((d, i) => i === 0 ? d : {
    ...d, maxt: cell('M'), mint: cell('M'), snwd: cell('M')
  });

  it('an open run stays: its days are not late reports', () => {
    const text = section(recent('0.1 S M M'), '2026-10-05');
    expect(column(text, RAIN)).toEqual(['0.10 in', 'in a later total', 'in a later total', 'in a later total']);
    expect(text).not.toContain('record runs to');
    expect(totals(text)).toBe(
      '**Totals:** precipitation 0.10 in · snowfall 0.0 in over 1 of 4 days · warmest high 60°F (Oct 1) over 1 of 4 days · ' +
      'coldest low 40°F (Oct 1) over 1 of 4 days — the last 3 days are reported in a later total'
    );
  });

  it('the same days with no run are left out, as before', () => {
    const text = section(recent('0.1 M M M'), '2026-10-05');
    expect(column(text, RAIN)).toEqual(['0.10 in']);
    expect(text).toContain("The station's record runs to 2026-10-01.");
  });
});

it('the rows it is given do not change: they can be in the cache', () => {
  const frozen = parseObservedDays(FIXTURE, '2026-10-01', '2026-10-24');
  for (const d of frozen) {
    for (const value of Object.values(d)) Object.freeze(value);
    Object.freeze(d);
  }
  Object.freeze(frozen);
  const first = summarizeObservedDays(frozen, LATER);
  expect(frozen).toEqual(OCTOBER);
  expect(frozen[3]!.pcpn).toEqual({ kind: 'missing' });
  expect(summarizeObservedDays(frozen, LATER)).toEqual(first);
});
