/** The pure half of DMI's daily station values: the queries, the three parsers, the test of a day and the choice. */

import { describe, expect, it } from 'vitest';
import {
  DMI_DAILY_LIST_UNUSABLE_MESSAGE,
  DMI_DAILY_UNUSABLE_MESSAGE,
  DMI_HOURLY_UNUSABLE_MESSAGE,
  confirmedDmiDays,
  dmiDailyParams,
  dmiDailyParser,
  dmiDailyStationParams,
  dmiDailyStationsParser,
  dmiDayWindows,
  dmiHourlyParams,
  dmiHourlyParser,
  isDmiDailyRequest,
  limitDmiCandidates,
  listDmiCandidates,
  type DmiDailyRequest,
  type DmiDayValue
} from '../../src/utils/dmiDaily.js';
import { collection, dmiDaily, dmiHourly, dmiStationList, madeDays, madeHours, type DmiBody, type DmiSeries } from '../helpers/dmiDailyFixture.js';

const request = (over: Partial<DmiDailyRequest> = {}): DmiDailyRequest => ({
  stationId: '06186', country: 'DNK', element: 'high', startDate: '2026-12-20', endDate: '2026-12-29', ...over
});
const RECORDED: Record<DmiSeries, DmiDailyRequest> = {
  high: request(),
  low: request({ element: 'low' }),
  precip: request({ stationId: '05735', element: 'precip' }),
  dst: request({ startDate: '2026-03-28', endDate: '2026-03-30' }),
  ny: request({ startDate: '2024-12-30', endDate: '2025-01-02' }),
  nuuk: request({ stationId: '04250', country: 'GRL', startDate: '2025-12-29', endDate: '2026-01-03' })
};
const confirmed = (name: DmiSeries): Map<string, DmiDayValue> =>
  confirmedDmiDays(dmiDailyParser(RECORDED[name])(dmiDaily(name)), dmiHourlyParser(RECORDED[name])(dmiHourly(name)));
const values = (days: ReadonlyMap<string, DmiDayValue>): Array<[string, number]> =>
  [...days].map(([date, { value }]): [string, number] => [date, value]).sort(([a], [b]) => (a < b ? -1 : 1));
const datesOf = (days: ReadonlyMap<string, DmiDayValue>): string[] => [...days.keys()].sort();

describe('the hours of a day', () => {
  const hours = (over: Partial<DmiDailyRequest>): number[] => dmiDayWindows(request(over)).map(({ startMs, endMs }) => (endMs - startMs) / 3_600_000);

  it('is the local day in Denmark, with 23 and 25 hours when the clocks change', () => {
    expect(hours({ startDate: '2026-03-28', endDate: '2026-03-30' })).toEqual([24, 23, 24]);
    expect(hours({ startDate: '2026-10-24', endDate: '2026-10-26' })).toEqual([24, 25, 24]);
    expect(new Date(dmiDayWindows(request({ startDate: '2026-07-01', endDate: '2026-07-01' }))[0]!.startMs).toISOString()).toBe('2026-06-30T22:00:00.000Z');
  });

  it('is 06:00 to 06:00 UTC in Greenland, on every day of the year', () => {
    expect(hours({ country: 'GRL', startDate: '2026-03-28', endDate: '2026-03-30' })).toEqual([24, 24, 24]);
    const [day] = dmiDayWindows(request({ country: 'GRL', startDate: '2024-02-29', endDate: '2024-02-29' }));
    expect([day!.startMs, day!.endMs].map((ms) => new Date(ms).toISOString())).toEqual(['2024-02-29T06:00:00.000Z', '2024-03-01T06:00:00.000Z']);
  });
});

describe('the queries', () => {
  it('names a station, an element and instants, and no place', () => {
    expect(dmiDailyStationParams('2026-12-20', '2026-12-29')).toEqual({
      status: 'Active', datetime: '2026-12-20T00:00:00Z/2026-12-29T23:59:59Z', limit: 10_000
    });
    expect(dmiDailyParams(request())).toEqual({
      stationId: '06186', parameterId: 'max_temp_w_date', timeResolution: 'day', datetime: '2026-12-19T23:00:00Z/2026-12-29T00:00:00Z', limit: 1_000
    });
    expect(dmiHourlyParams(request())).toEqual({
      stationId: '06186', parameterId: 'temp_max_past1h', datetime: '2026-12-20T00:00:00Z/2026-12-29T23:00:00Z', limit: 10_000
    });
    expect(dmiHourlyParams(request({ country: 'GRL', element: 'low' }))).toMatchObject({
      parameterId: 'temp_min_past1h', datetime: '2026-12-20T07:00:00Z/2026-12-30T06:00:00Z'
    });
    expect(dmiDailyParams(request({ element: 'precip' })).parameterId).toBe('acc_precip');
  });

  it('sends only digits and real dates in order', () => {
    expect(isDmiDailyRequest(request())).toBe(true);
    for (const over of [{ stationId: '06186&x=1' }, { stationId: '' }, { startDate: '2026-02-30' }, { endDate: '2026-12-19' }, { endDate: 'x' }]) {
      expect(isDmiDailyRequest(request(over))).toBe(false);
    }
  });
});

describe('the recordings', () => {
  it('gives the days whose hours agree: ten highs and lows', () => {
    expect(values(confirmed('high'))).toEqual([
      ['2026-12-20', 5.8], ['2026-12-21', 5.7], ['2026-12-22', 6.2], ['2026-12-23', 6.2], ['2026-12-24', 6.4],
      ['2026-12-25', 8.3], ['2026-12-26', 9.2], ['2026-12-27', 7.7], ['2026-12-28', 8.3], ['2026-12-29', 7.2]
    ]);
    expect(confirmed('low').size).toBe(10);
  });

  it('leaves out 23 December, on which the gauge has no value for one hour although DMI gives a sum', () => {
    expect(dmiDailyParser(RECORDED.precip)(dmiDaily('precip')).get('2026-12-23')).toEqual({ value: 2.4, trace: false });
    expect(values(confirmed('precip'))).toEqual([
      ['2026-12-20', 11.5], ['2026-12-21', 3.6], ['2026-12-22', 0.1], ['2026-12-24', 9.6], ['2026-12-25', 0.9],
      ['2026-12-26', 0.2], ['2026-12-27', 1], ['2026-12-28', 2.4], ['2026-12-29', 0.2]
    ]);
  });

  it('confirms the short day of March, both sides of New Year, and Greenland', () => {
    expect(datesOf(confirmed('dst'))).toEqual(['2026-03-28', '2026-03-29', '2026-03-30']);
    expect(datesOf(confirmed('ny'))).toEqual(['2024-12-30', '2024-12-31', '2025-01-01', '2025-01-02']);
    // The hour that ends at 00:00 UTC on 1 January 2026 is missing in DMI's data.
    expect(datesOf(confirmed('nuuk'))).toEqual(['2025-12-29', '2025-12-30', '2026-01-01', '2026-01-02', '2026-01-03']);
  });

  it('does not use the day that still ran', () => {
    const running = request({ endDate: '2026-12-30' });
    expect(dmiDaily('high').features).toHaveLength(11);
    expect(dmiDailyParser(running)(dmiDaily('high')).has('2026-12-30')).toBe(false);
  });
});

describe('the parser of the daily values', () => {
  const R = request({ startDate: '2025-06-01', endDate: '2025-06-03' });
  const parse = (body: unknown, of: DmiDailyRequest = R): Array<[string, number]> => values(dmiDailyParser(of)(body));
  const change = (over: Record<string, unknown>): DmiBody => {
    const body = madeDays(R, () => 20);
    Object.assign(body.features[1]!.properties, over);
    return body;
  };

  it('leaves out a day that was computed before its end, is not valid, or has other hours', () => {
    expect(parse(madeDays(R, () => 20))).toHaveLength(3);
    const end = '2025-06-02T22:00:00Z';
    expect(parse(change({ calculatedAt: end }))).toHaveLength(3);
    for (const over of [
      { calculatedAt: '2025-06-02T21:59:59Z' }, { calculatedAt: undefined }, { validity: false }, { validity: undefined }, { value: null }, { value: '20' },
      { to: '2025-06-03T06:00:00Z' }, { from: '2025-06-02T06:00:00.001000+00:00', to: '2025-06-03T06:00:00+00:00' }, { value: 51 }
    ]) {
      expect(parse(change(over)).map(([date]) => date)).toEqual(['2025-06-01', '2025-06-03']);
    }
  });

  it('gives no value for a day with two different rows, whatever their order', () => {
    const body = madeDays(R, () => 20);
    const again = (value: number): DmiBody => collection([...body.features, { properties: { ...body.features[0]!.properties, value } }]);
    expect(parse(again(20))).toHaveLength(3);
    expect(parse(again(21))).toHaveLength(2);
    expect(parse(collection(again(21).features.reverse()))).toHaveLength(2);
  });

  it('reads -0.1 as a trace and no other negative amount', () => {
    const rain = request({ element: 'precip', startDate: '2025-06-01', endDate: '2025-06-03' });
    const amounts: Record<string, number> = { '2025-06-01': -0.1, '2025-06-02': -0.2, '2025-06-03': 0 };
    expect([...dmiDailyParser(rain)(madeDays(rain, (date) => amounts[date]))]).toEqual([
      ['2025-06-01', { value: 0, trace: true }], ['2025-06-03', { value: 0, trace: false }]
    ]);
    // A high of -0.1 is a temperature.
    expect(parse(madeDays(R, () => -0.1))[0]).toEqual(['2025-06-01', -0.1]);
  });

  it('refuses another station, another element, a cut page and rows with no day that is known', () => {
    const refused = (body: unknown): void => expect(() => parse(body)).toThrow(DMI_DAILY_UNUSABLE_MESSAGE);
    refused(change({ stationId: '06180' }));
    refused(change({ parameterId: 'min_temp' }));
    refused({ ...madeDays(R, () => 20), numberReturned: 4 });
    refused({ ...madeDays(R, () => 20), numberMatched: 4 });
    refused(madeDays(request({ country: 'GRL', startDate: '2025-06-01', endDate: '2025-06-03' }), () => 20));
    refused('<html>');
    refused(collection([null as never]));
    expect(parse(collection([]))).toEqual([]);
  });
});

describe('the parser of the hourly values', () => {
  const R = request({ startDate: '2025-06-01', endDate: '2025-06-02' });
  const of = (element: DmiDailyRequest['element'], valueOf: (date: string, hour: number) => number | undefined): Array<[string, DmiDayValue]> => {
    const asked = { ...R, element };
    return [...dmiHourlyParser(asked)(madeHours(asked, valueOf))];
  };

  it('makes the highest, the lowest and the sum', () => {
    expect(of('high', (_, hour) => hour)[0]).toEqual(['2025-06-01', { value: 23, trace: false }]);
    expect(of('low', (_, hour) => 5 - hour)[0]).toEqual(['2025-06-01', { value: -18, trace: false }]);
    expect(of('precip', () => 0.1)[0]).toEqual(['2025-06-01', { value: 2.4, trace: false }]);
  });

  it('adds hundredths in any order, and rounds the sum once, half up', () => {
    const asked = { ...R, element: 'precip' as const };
    const sums = (first: number[]): Array<DmiDayValue | undefined> => {
      const body = madeHours(asked, (_, hour) => first[hour] ?? 0);
      return [body, collection([...body.features].reverse())].map((one) => dmiHourlyParser(asked)(one).get('2025-06-01'));
    };
    const both = (value: number): DmiDayValue[] => Array.from({ length: 2 }, () => ({ value, trace: false }));
    expect(sums([0.05, 0.29, 0.21])).toEqual(both(0.6));
    expect(sums([0.05, 0.29, 0.2])).toEqual(both(0.5));
    expect(sums([0.05, 0.29, 0.22])).toEqual(both(0.6));
    expect(sums([0.02, 0.02])).toEqual(both(0));
    // Half a tenth, and the product of each amount and 100 is not always whole.
    expect(sums([0.13, 0.05, 0.29, 0.29, 0.29])).toEqual(both(1.1));
  });

  it('has no day with an amount that has a third decimal', () => {
    const asked = { ...R, element: 'precip' as const };
    const first = (valueOf: (hour: number) => number): Array<number | undefined> => {
      const body = madeHours(asked, (date, hour) => (date === '2025-06-01' ? valueOf(hour) : 0));
      return [body, collection([...body.features].reverse())].map((one) => dmiHourlyParser(asked)(one).get('2025-06-01')?.value);
    };
    // 24 times 0.006 is 0.144. Rounded hour by hour it would be 0.24 and confirm a daily 0.2.
    expect(first(() => 0.006)).toEqual([undefined, undefined]);
    for (const odd of [0.001, 0.204, 0.295]) expect(first((hour) => (hour === 5 ? odd : 0.1))).toEqual([undefined, undefined]);
    // Every hundredth up to 100 mm is a value, although its product with 100 is not always whole.
    for (let hundredths = 0; hundredths < 10_000; hundredths += 24) {
      const amounts = Array.from({ length: 24 }, (_, hour) => hundredths + hour);
      const sum = Math.round(amounts.reduce((total, one) => total + one, 0) / 10) / 10;
      expect(first((hour) => amounts[hour]! / 100)).toEqual([sum, sum]);
    }
    // A temperature is not a sum.
    expect(of('high', () => 5.125)[0]).toEqual(['2025-06-01', { value: 5.125, trace: false }]);
  });

  it('has no day with an hour missing, at either end or in the middle', () => {
    for (const gap of [0, 12, 23]) expect(of('high', (date, hour) => (date === '2025-06-01' && hour === gap ? undefined : 1)).map(([date]) => date)).toEqual(['2025-06-02']);
    expect(of('precip', (date, hour) => (date === '2025-06-01' && hour === 3 ? -1 : 0)).map(([date]) => date)).toEqual(['2025-06-02']);
  });

  it('keeps a trace only when the sum is 0', () => {
    expect(of('precip', (date, hour) => (hour === 3 ? -0.1 : date === '2025-06-02' && hour === 4 ? 0.3 : 0)).map(([, day]) => day)).toEqual([
      { value: 0, trace: true }, { value: 0.3, trace: false }
    ]);
  });

  it('gives no day with two values for one hour, and passes over a row at another minute', () => {
    const body = madeHours(R, () => 1);
    const plus = (over: Record<string, unknown>): Array<[string, number]> =>
      values(dmiHourlyParser(R)(collection([...body.features, { properties: { ...body.features[0]!.properties, ...over } }])));
    expect(plus({})).toHaveLength(2);
    expect(plus({ value: 2 }).map(([date]) => date)).toEqual(['2025-06-02']);
    // The first row is the hour that ends at 23:00 UTC. Another spelling of that instant is the same hour, in both orders.
    for (const observed of ['2025-05-31T23:00:00.000Z', '2025-06-01T01:00:00+02:00']) {
      expect(plus({ observed })).toHaveLength(2);
      expect(plus({ value: 2, observed }).map(([date]) => date)).toEqual(['2025-06-02']);
      const first = { properties: { ...body.features[0]!.properties, value: 2, observed } };
      expect(values(dmiHourlyParser(R)(collection([first, ...body.features]))).map(([date]) => date)).toEqual(['2025-06-02']);
    }
    expect(() => plus({ observed: '2025-06-01 10:00' })).toThrow(DMI_HOURLY_UNUSABLE_MESSAGE);
    expect(plus({ value: 30, observed: '2025-06-01T10:10:00Z' })).toEqual([['2025-06-01', 1], ['2025-06-02', 1]]);
  });

  it('does not take a row a part of a second after the hour for the hour', () => {
    const dates = (observed: string): string[] => {
      const body = madeHours(R, () => 1);
      expect(body.features[0]!.properties.observed).toBe('2025-05-31T23:00:00Z');
      body.features[0]!.properties.observed = observed;
      return datesOf(dmiHourlyParser(R)(body));
    };
    for (const observed of ['2025-05-31T23:00:00.000Z', '2025-05-31T23:00:00.0000000Z', '2025-06-01T01:00:00.000000+02:00']) {
      expect(dates(observed)).toEqual(['2025-06-01', '2025-06-02']);
    }
    for (const observed of ['2025-05-31T23:00:00.000001Z', '2025-05-31T23:00:00.0001Z', '2025-05-31T23:00:00.1Z', '2025-06-01T01:00:00.0000010+02:00']) {
      expect(dates(observed)).toEqual(['2025-06-02']);
    }
  });

  it('refuses another station, another element and rows with no hour that is known', () => {
    const body = madeHours(R, () => 1);
    for (const over of [{ stationId: '1' }, { parameterId: 'temp_min_past1h' }]) {
      expect(() => dmiHourlyParser({ ...R, ...(over.stationId ? over : { element: 'low' }) })(body)).toThrow(DMI_HOURLY_UNUSABLE_MESSAGE);
    }
    const shifted = collection(body.features.map(({ properties }) => ({ properties: { ...properties, observed: String(properties.observed).replace(':00:00Z', ':30:00Z') } })));
    expect(() => dmiHourlyParser(R)(shifted)).toThrow(DMI_HOURLY_UNUSABLE_MESSAGE);
    expect(dmiHourlyParser(R)(collection([])).size).toBe(0);
  });
});

describe('the test of a day', () => {
  const day = (value: number, trace = false): Map<string, DmiDayValue> => new Map([['2025-06-01', { value, trace }]]);
  it('needs the same number, and a trace in the hours for a trace', () => {
    expect(confirmedDmiDays(day(2.4), day(2.4)).size).toBe(1);
    expect(confirmedDmiDays(day(2.4), day(2.5)).size).toBe(0);
    expect(confirmedDmiDays(day(2.4), day(2.3)).size).toBe(0);
    expect(confirmedDmiDays(day(2.4), new Map()).size).toBe(0);
    expect(confirmedDmiDays(day(0, true), day(0)).size).toBe(0);
    expect(confirmedDmiDays(day(0), day(0, true)).get('2025-06-01')).toEqual({ value: 0, trace: true });
  });
});

describe('the station list', () => {
  const parse = (body: unknown, from = '2024-05-01', to = '2025-05-01') => dmiDailyStationsParser(from, to)(body).stations;
  const nuuk = (stations: ReturnType<typeof parse>) => stations.find(({ stationId }) => stationId === '04250');

  it('has Denmark and Greenland, with no manual gauge and nothing of the Faroe Islands', () => {
    const stations = parse(dmiStationList());
    expect(new Set(stations.map(({ country }) => country))).toEqual(new Set(['DNK', 'GRL']));
    expect(dmiStationList().features.some(({ properties }) => properties.stationId === '34320')).toBe(true);
    expect(stations.some(({ stationId }) => stationId === '34320' || stationId === '06011')).toBe(false);
    expect(new Set(stations.map(({ stationId }) => stationId)).size).toBe(stations.length);
    expect(stations.find(({ stationId }) => stationId === '06186')).toMatchObject({ name: 'Landbohøjskolen', country: 'DNK', hasTemperature: true });
    expect(stations.find(({ stationId }) => stationId === '05735')).toMatchObject({ hasTemperature: false, hasAmount: true });
  });

  it('leaves out a station that worked only before or only after the range', () => {
    // Its only entry ends on 14 July 2026.
    const has = (from: string, to: string): boolean => parse(dmiStationList(), from, to).some(({ stationId }) => stationId === '05735');
    expect(has('2024-05-01', '2025-05-01')).toBe(true);
    expect(has('2026-07-13', '2026-07-20')).toBe(true);
    expect(has('2026-07-14', '2026-07-20')).toBe(false);
    expect(has('2019-10-01', '2019-10-06')).toBe(false);
  });

  it('takes the last place in the range and says when the station moved', () => {
    const moved = parse(dmiStationList()).filter((station) => station.moved);
    expect(moved.map(({ stationId }) => stationId)).toEqual(['06102']);
    const entries = dmiStationList().features.filter(({ properties }) => properties.stationId === '06102');
    const last = entries.sort((a, b) => (String(a.properties.validFrom) < String(b.properties.validFrom) ? -1 : 1)).at(-1)!;
    expect([moved[0]!.longitude, moved[0]!.latitude]).toEqual((last.geometry as { coordinates: number[] }).coordinates);
    // In a range after the move there is one place only.
    expect(parse(dmiStationList('2026-12'), '2026-12-01', '2026-12-10').some((station) => station.moved)).toBe(false);
  });

  it('leaves out a station whose last entry has no place, no height, the height 999 or a second place', () => {
    const december = (body: unknown): ReturnType<typeof parse> => parse(body, '2026-12-20', '2026-12-29');
    const change = (over: Record<string, unknown>, geometry?: unknown): DmiBody => {
      const body = dmiStationList('2026-12');
      const entry = body.features.find(({ properties }) => properties.stationId === '04250' && properties.validTo === null)!;
      Object.assign(entry.properties, over);
      if (geometry !== undefined) entry.geometry = geometry;
      return body;
    };
    expect(nuuk(december(change({})))).toMatchObject({ country: 'GRL', name: 'Nuuk' });
    for (const body of [change({ stationHeight: null }), change({ stationHeight: 999 }), change({}, null)]) expect(nuuk(december(body))).toBeUndefined();
    const twice = change({});
    const entry = twice.features.find(({ properties }) => properties.stationId === '04250' && properties.validTo === null)!;
    twice.features.push({ ...entry, geometry: { type: 'Point', coordinates: [-51.9, 64.2] } });
    expect(nuuk(december(twice))).toBeUndefined();
  });

  it('does not bring back an older place when the entry of the present one cannot be read', () => {
    const read = (over: Record<string, unknown>, isReversed = false, geometry?: unknown) => {
      const body = dmiStationList();
      const last = body.features.find(({ properties }) => properties.stationId === '06102' && properties.validTo === null)!;
      Object.assign(last.properties, over);
      if (geometry !== undefined) last.geometry = geometry;
      if (isReversed) body.features.reverse();
      const { stations, isWhole } = dmiDailyStationsParser('2024-12-01', '2024-12-10')(body);
      const station = stations.find(({ stationId }) => stationId === '06102');
      // Absent, and not only without the mark: the older place would come back with no mark.
      return [isWhole, station === undefined ? 'absent' : `${station.name}${station.moved ? ', moved' : ''}`];
    };
    const intact = [true, 'Bygholm Landbrugsskole, moved'];
    expect([read({}), read({}, true)]).toEqual([intact, intact]);
    for (const over of [
      { parameterId: null }, { parameterId: 'acc_precip' }, { parameterId: [null, 'max_temp_w_date'] }, { parameterId: ['acc_precip', {}] }, { validFrom: 'soon' }, { validTo: 'x' }, { validTo: undefined }, { name: '' },
      { type: null }, { country: null }, { stationHeight: '25' }, { stationHeight: undefined },
      // A period that ends before it starts, or at once: in the range, before it and at its own start.
      { validTo: '2024-11-30T00:00:00Z' }, { validTo: '2024-12-04T00:00:00Z' }, { validTo: '2024-12-05T00:00:00Z' },
      { validFrom: '2030-01-01T00:00:00Z', validTo: '2024-12-08T00:00:00Z' },
      { stationId: 6102 }, { stationId: null }, { stationId: undefined }, { stationId: 'x' }
    ]) {
      expect([read(over), read(over, true)]).toEqual([[false, 'absent'], [false, 'absent']]);
    }
    for (const isReversed of [false, true]) expect(read({}, isReversed, { type: 'Point' })).toEqual([false, 'absent']);
    // The recording has a station with no type (30214). That is no damage.
    expect(dmiStationList().features.find(({ properties }) => properties.stationId === '30214')!.properties.type).toBe('');
    expect(read({ type: '' })).toEqual(intact);
    // A height that DMI does not know is no damage, but it is no older place either.
    for (const stationHeight of [null, 999]) {
      expect([read({ stationHeight }), read({ stationHeight }, true)]).toEqual([[true, 'absent'], [true, 'absent']]);
    }
    // The entry of the time before the move: which one is the present one is then not certain.
    const body = dmiStationList();
    body.features.push({ properties: { stationId: '06186' } }, null as never);
    const { stations, isWhole } = dmiDailyStationsParser('2024-12-01', '2024-12-10')(body);
    expect([isWhole, stations.some(({ stationId }) => stationId === '06186')]).toEqual([false, false]);
  });

  it('leaves out only the stations whose last known period ends in the range when a damaged entry has no number', () => {
    const of = (from: string, to: string, extra: unknown[]): string[] => {
      const body = dmiStationList();
      return dmiDailyStationsParser(from, to)({ ...body, features: [...body.features, ...extra] }).stations.map(({ stationId }) => stationId);
    };
    const lost = (from: string, to: string, extra: unknown[] = [null]): string[] => {
      const left = of(from, to, extra);
      return of(from, to, []).filter((stationId) => !left.includes(stationId));
    };
    // 05185 ends at the start of 29 October 2024. 06102 has a second entry, which still runs.
    expect(lost('2024-10-20', '2024-10-29')).toEqual(['05185']);
    expect(lost('2024-10-20', '2024-10-28')).toEqual([]);
    expect(lost('2024-10-29', '2024-11-05')).toEqual([]);
    expect(lost('2024-12-01', '2024-12-10')).toEqual([]);
    // With a number, the entry concerns that station only.
    for (const dates of [{}, { validFrom: '2024-10-25T00:00:00Z', validTo: null }, { validFrom: '2024-10-25T00:00:00Z', validTo: '2024-10-24T00:00:00Z' }]) {
      expect(lost('2024-10-20', '2024-10-29', [{ properties: { stationId: '06186', ...dates } }])).toEqual(['06186']);
    }
  });

  it('is whole in both recordings, although DMI puts a link to a next page on every answer', () => {
    const next = { links: [{ rel: 'next', href: 'https://example.org/items?offset=1' }] };
    expect(dmiDailyStationsParser('2024-05-01', '2025-05-01')({ ...dmiStationList(), ...next }).isWhole).toBe(true);
    expect(dmiDailyStationsParser('2026-12-20', '2026-12-29')(dmiStationList('2026-12')).isWhole).toBe(true);
    const count = dmiStationList().features.length;
    expect(parse({ ...dmiStationList(), numberMatched: count })).not.toEqual([]);
    expect(() => parse({ ...dmiStationList(), numberMatched: count + 1 })).toThrow(DMI_DAILY_LIST_UNUSABLE_MESSAGE);
  });

  it('is refused when it is cut, short or no list', () => {
    for (const body of [null, {}, collection([]), { ...dmiStationList(), numberReturned: 9_999 }, collection(dmiStationList().features.slice(0, 40))]) {
      expect(() => parse(body)).toThrow(DMI_DAILY_LIST_UNUSABLE_MESSAGE);
    }
  });

  it('gives three stations of each product at most, near the height of the point', () => {
    const candidates = listDmiCandidates(parse(dmiStationList('2026-12'), '2026-12-20', '2026-12-29'), 55.68, 12.57);
    const ids = (product: 'temperature' | 'precip', elevationM: number): string[] => limitDmiCandidates(candidates, product, elevationM).map(({ station }) => station.stationId);
    expect(ids('temperature', 10)[0]).toBe('06186');
    expect(ids('precip', 10)[0]).toBe('05735');
    expect(ids('precip', 10)).toHaveLength(3);
    expect(ids('precip', 400)).toEqual([]);
  });
});
