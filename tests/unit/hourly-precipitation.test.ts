/**
 * The rules for the amounts of a US station's last hourly report (src/utils/hourlyPrecipitation.ts):
 * when the list is worth a request, and which report of it answers. Times are literals and the clock
 * is a parameter.
 */

import { describe, it, expect } from 'vitest';
import {
  HOURLY_PRECIPITATION_BUDGET_MS,
  HOURLY_PRECIPITATION_RESERVE_MS,
  HOURLY_PRECIPITATION_ROWS,
  needsHourlyPrecipitation,
  observedPrecipitationMm,
  pickHourlyPrecipitation,
} from '../../src/utils/hourlyPrecipitation.js';
import type { ObservationResponse, QuantitativeValue } from '../../src/types/noaa.js';

type Props = Record<string, unknown>;

const mm = (value: unknown, qualityControl?: string): Props => ({
  unitCode: 'wmoUnit:mm',
  value,
  ...(qualityControl === undefined ? {} : { qualityControl }),
});

/** A 5-minute report: the amount keys are not there at all. */
const fiveMinute = (extra: Props = {}): ObservationResponse =>
  ({
    properties: { timestamp: '2026-12-25T03:00:00+00:00', textDescription: 'Light Rain', ...extra },
  }) as unknown as ObservationResponse;

const row = (timestamp: unknown, lastHour?: unknown, extra: Props = {}): unknown => ({
  properties: {
    station: 'https://api.weather.gov/stations/KBTV',
    timestamp,
    ...(lastHour === undefined ? {} : { precipitationLastHour: lastHour }),
    ...extra,
  },
});

const at = (hhmm: string): string => `2026-12-25T${hhmm}:00+00:00`;
const NOW = Date.parse(at('03:32'));
const needs = (shown: ObservationResponse, unreadable: string[] = [], now = Date.parse(at('03:05'))) =>
  needsHourlyPrecipitation(shown, unreadable, now);
const pick = (rows: unknown, now = NOW, fromOffice = false) => pickHourlyPrecipitation(rows, now, 'KBTV', fromOffice);

describe('the limits', () => {
  it('asks for 20 rows in at most 2 seconds, and leaves 20 seconds of the call', () => {
    expect([HOURLY_PRECIPITATION_ROWS, HOURLY_PRECIPITATION_BUDGET_MS, HOURLY_PRECIPITATION_RESERVE_MS]).toEqual([
      20, 2_000, 20_000,
    ]);
  });
});

describe('needsHourlyPrecipitation', () => {
  it.each([
    'Light Rain', 'Heavy Snow', 'Drizzle', 'Unknown Precipitation', 'Ice Pellets', 'Small Hail',
    'Thunderstorms in Vicinity', 'RAIN and Fog/Mist',
  ])('is true for a recent 5-minute report that says %s', text => {
    expect(needs(fiveMinute({ textDescription: text }))).toBe(true);
  });

  it.each(['Cloudy', 'Fog/Mist', 'Clear and Windy', '', null, undefined])('is false for the text %s', text => {
    expect(needs(fiveMinute({ textDescription: text }))).toBe(false);
  });

  it.each([[0, true], [90 * 60_000, true], [90 * 60_000 + 1, false], [91 * 60_000, false], [-60_000, true]])(
    'at an age of %i ms is %s',
    (age, expected) => {
      expect(needs(fiveMinute(), [], Date.parse(at('03:00')) + age)).toBe(expected);
    }
  );

  it.each([[undefined], ['soon'], ['2026-12-25T03:00:00']])('is false for the unreadable time %s', timestamp => {
    expect(needs(fiveMinute({ timestamp }))).toBe(false);
  });

  it.each(['precipitationLastHour', 'precipitationLast3Hours', 'precipitationLast6Hours'])(
    'is false when %s has a value, a trace included',
    field => {
      expect(needs(fiveMinute({ [field]: mm(0) }))).toBe(false);
      expect(needs(fiveMinute({ [field]: mm(2) }))).toBe(false);
      expect(needs(fiveMinute({ [field]: mm(null) }))).toBe(true);
      expect(needs(fiveMinute({ [field]: null }))).toBe(true);
    }
  );

  it.each([['02:49', true], ['02:50', false], ['02:59', false], ['03:00', true]])(
    'a report of %s with an empty last-hour key: %s',
    (time, expected) => {
      const shown = fiveMinute({ timestamp: at(time), precipitationLastHour: mm(null) });
      expect(needs(shown)).toBe(expected);
    }
  );

  it('is false for an hourly report whose damaged amount was removed', () => {
    expect(needs(fiveMinute({ timestamp: at('02:54') }), ['precipitationLastHour'])).toBe(false);
    expect(needs(fiveMinute({ timestamp: at('02:54') }), ['windGust'])).toBe(true);
  });

  it('is true in minutes 50 to 59 for a report without the key', () => {
    expect(needs(fiveMinute({ timestamp: at('02:55') }))).toBe(true);
  });
});

describe('pickHourlyPrecipitation: which report', () => {
  it('takes the hourly report behind the 5-minute ones, with its own time and amounts', () => {
    const found = pick([
      row(at('03:30')),
      row(at('03:15'), mm(9)),
      row(at('02:54'), mm(3.6), { precipitationLast3Hours: mm(8), precipitationLast6Hours: mm(12) }),
      row(at('01:54'), mm(5)),
    ]);
    expect(found).toEqual({ timestamp: at('02:54'), lastHour: mm(3.6), last3Hours: mm(8), last6Hours: mm(12) });
  });

  it.each([['02:49', false], ['02:50', true], ['02:59', true], ['03:00', false]])(
    'a report of %s with an amount is hourly: %s',
    (time, expected) => {
      expect(pick([row(at(time), mm(2))]) !== null).toBe(expected);
    }
  );

  it('reads the minute in UTC when the time has an offset', () => {
    expect(pick([row('2026-12-25T08:24:00+05:30', mm(2))])?.lastHour.value).toBe(2);
  });

  it('is at most 90 minutes old, to the millisecond', () => {
    const rows = [row(at('02:54'), mm(2))];
    const end = Date.parse(at('02:54')) + 90 * 60_000;
    expect(pick(rows, end)).not.toBeNull();
    expect(pick(rows, end + 1)).toBeNull();
    expect(pick(rows, end + 60_000)).toBeNull();
  });

  it('is never from the future', () => {
    const time = Date.parse(at('02:54'));
    expect(pick([row(at('02:54'), mm(2))], time)).not.toBeNull();
    expect(pick([row(at('02:54'), mm(2))], time - 1)).toBeNull();
  });

  it('gives nothing when the newest hourly report is ahead of the clock', () => {
    expect(pick([row(at('03:54'), mm(1)), row(at('02:54'), mm(2))])).toBeNull();
  });

  it.each([
    ['no value', mm(null)], ['a null quantity', null], ['text', mm('3')], ['no unit', { value: 3 }], ['a rejected value', mm(3, 'X')],
  ])('never goes back to an older hour when the newest hourly report has %s', (_name, amount) => {
    const now = Date.parse(at('03:00'));
    const older = row(at('01:54'), mm(5));
    expect(pick([older], now)?.lastHour.value).toBe(5);
    expect(pick([row(at('02:54'), amount), older], now)).toBeNull();
  });

  it('of two reports in one hour takes the larger amount, in both orders', () => {
    const early = row(at('02:50'), mm(3.3));
    const late = row(at('02:59'), mm(4.1));
    expect(pick([late, early])?.timestamp).toBe(at('02:59'));
    expect(pick([early, late])?.timestamp).toBe(at('02:59'));
    const less = row(at('02:59'), mm(1));
    expect(pick([less, early])?.timestamp).toBe(at('02:50'));
    expect(pick([early, less])?.timestamp).toBe(at('02:50'));
  });

  it('compares two units as amounts, not as numbers', () => {
    const inches = row(at('02:50'), { unitCode: 'wmoUnit:[in_i]', value: 0.5 });
    expect(pick([row(at('02:59'), mm(4)), inches])?.timestamp).toBe(at('02:50'));
  });

  it('of two equal amounts in one hour takes the newest, in both orders', () => {
    const early = row(at('02:50'), mm(2));
    const late = row(at('02:59'), mm(2));
    expect(pick([late, early])?.timestamp).toBe(at('02:59'));
    expect(pick([early, late])?.timestamp).toBe(at('02:59'));
  });

  it('uses the other report of the hour when one has no usable amount', () => {
    expect(pick([row(at('02:59'), mm(null)), row(at('02:50'), mm(2))])?.timestamp).toBe(at('02:50'));
  });

  it.each([false, true])('leaves out a row that names another station (office station: %s)', fromOffice => {
    const other = row(at('02:59'), mm(9), { station: 'https://api.weather.gov/stations/KXXX' });
    expect(pick([other], NOW, fromOffice)).toBeNull();
    expect(pick([other, row(at('02:54'), mm(2))], NOW, fromOffice)?.lastHour.value).toBe(2);
  });

  it('leaves out a row that names no station only for an office station', () => {
    const anonymous = row(at('02:59'), mm(9), { station: undefined });
    expect(pick([anonymous])?.lastHour.value).toBe(9);
    expect(pick([anonymous], NOW, true)).toBeNull();
    expect(pick([anonymous, row(at('02:54'), mm(2))], NOW, true)?.lastHour.value).toBe(2);
    expect(pick([row(at('02:54'), mm(2), { station: undefined, stationId: 'KBTV' })], NOW, true)).not.toBeNull();
  });

  it('refuses a date that is not in the calendar, in the list and in the report shown', () => {
    const now = Date.parse('2026-12-02T00:10:00Z');
    const amount = (time: string) => pick([row(time, mm(2))], now);
    expect(amount('2026-12-01T23:54:00Z')).not.toBeNull();
    expect(amount('2026-11-31T23:54:00Z')).toBeNull();
    expect(needs(fiveMinute({ timestamp: '2026-12-01T23:55:00Z' }), [], now)).toBe(true);
    expect(needs(fiveMinute({ timestamp: '2026-11-31T23:55:00Z' }), [], now)).toBe(false);
  });
});

describe('pickHourlyPrecipitation: which values', () => {
  it.each([[undefined, true], ['C', true], ['Z', true], ['V', true], ['X', false], ['Q', false]])(
    'flag %s is accepted: %s',
    (flag, expected) => {
      expect(pick([row(at('02:54'), mm(2, flag))]) !== null).toBe(expected);
      const long = pick([row(at('02:54'), mm(1), { precipitationLast3Hours: mm(2, flag), precipitationLast6Hours: mm(2, flag) })]);
      expect(long?.last3Hours !== undefined).toBe(expected);
      expect(long?.last6Hours !== undefined).toBe(expected);
    }
  );

  it.each([[0, true], [0.126, true], [0.127, true], [0.254, true], [null, false], [NaN, false], [Infinity, false], ['3', false], [-1, false]])(
    'a last hour of %s is usable: %s',
    (value, expected) => {
      expect(pick([row(at('02:54'), mm(value))]) !== null).toBe(expected);
    }
  );

  it('gives nothing without a last-hour value, even with the longer periods', () => {
    expect(pick([row(at('02:54'), mm(null), { precipitationLast3Hours: mm(5), precipitationLast6Hours: mm(9) })])).toBeNull();
  });

  it.each([[null], [undefined], ['text'], [{}], [[]]])('a list that is %j gives nothing', list => {
    expect(pick(list)).toBeNull();
  });

  it('skips damaged rows and does not change the list', () => {
    const rows = [
      null, 5, 'x', {}, { properties: null }, { properties: [] },
      row(undefined, mm(8)), row('2026-12-25T02:55:00', mm(8)), row('soon', mm(8)),
      row(at('02:54'), mm(2), { precipitationLast3Hours: 'bad', precipitationLast6Hours: mm(-1) }),
    ];
    const before = JSON.stringify(rows);
    expect(pick(rows)).toEqual({ timestamp: at('02:54'), lastHour: mm(2), last3Hours: undefined, last6Hours: undefined });
    expect(JSON.stringify(rows)).toBe(before);
  });
});

describe('observedPrecipitationMm', () => {
  it('reads millimetres and inches', () => {
    expect(observedPrecipitationMm(mm(2) as unknown as QuantitativeValue)).toBe(2);
    expect(observedPrecipitationMm({ unitCode: 'wmoUnit:[in_i]', value: 1 })).toBe(25.4);
    expect(observedPrecipitationMm(null)).toBeNull();
  });
});
