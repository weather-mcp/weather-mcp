import { describe, it, expect } from 'vitest';
import {
  judgeCapIndex,
  judgeNea,
  judgeLandslideFeed,
  judgeNveRegions,
  judgeOpenMeteo,
  judgePegel,
  judgeSwob,
} from '../../scripts/sources/probe/judge.js';
import { readRegions } from '../../src/utils/avalancheForecast.js';
import { nveRegionsBody } from '../helpers/sourceProbeServer.js';
import type { NeaFeed } from '../../src/utils/singaporeReadings.js';
import type { PegelSeries, PegelStation } from '../../src/utils/pegelGauges.js';
import type { SwobRow } from '../../src/utils/swobReadings.js';

const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);
const MINUTE = 60_000;
const STALE = { usable: false, reason: 'stale-data' };
const NO_READING = { usable: false, reason: 'no-usable-reading' };
const UNUSABLE = { usable: false, reason: 'unusable-body' };
const usable = (ageMinutes: number | null): object => ({ usable: true, reason: 'ok', ageMinutes });

describe('judgeSwob', () => {
  const toronto = { latitude: 43.65, longitude: -79.38 };
  const row = (ageMs: number, facts: Partial<SwobRow> = {}): SwobRow => ({
    stationId: 'A',
    name: 'Station A',
    ...toronto,
    observedAtMs: NOW - ageMs,
    temperatureC: 1,
    ...facts,
  });

  it('is usable at 90 minutes and stale one millisecond later', () => {
    expect(judgeSwob([row(5_400_000)], toronto, NOW)).toEqual(usable(90));
    expect(judgeSwob([row(5_400_001)], toronto, NOW)).toEqual(STALE);
  });

  it('is stale only when every row is too old', () => {
    const old = row(5_400_001);
    const freshWithNoTemperature = row(0, { stationId: 'B', temperatureC: undefined });
    expect(judgeSwob([old, freshWithNoTemperature], toronto, NOW)).toEqual(NO_READING);
    expect(judgeSwob([old, row(5_400_000, { stationId: 'B', temperatureC: undefined })], toronto, NOW)).toEqual(NO_READING);
  });

  it('has no reading with no row, or with a fresh station too far away', () => {
    expect(judgeSwob([], toronto, NOW)).toEqual(NO_READING);
    expect(judgeSwob([row(0, { latitude: 44.65 })], toronto, NOW)).toEqual(NO_READING);
  });
});

describe('judgeNea', () => {
  const singapore = { latitude: 1.2897, longitude: 103.8501 };
  const feed = (ageMs: number, value?: number): NeaFeed => ({
    observedAtMs: NOW - ageMs,
    stations: [{ name: 'Station A', ...singapore, ...(value === undefined ? {} : { value }) }],
  });

  it('is usable at 60 minutes and stale one millisecond later', () => {
    expect(judgeNea(feed(3_600_000, 0), singapore, NOW)).toEqual(usable(60));
    expect(judgeNea(feed(3_600_001, 0), singapore, NOW)).toEqual(STALE);
  });

  it('has no reading when a current file holds no value, or has a time too far ahead', () => {
    expect(judgeNea(feed(3_600_000), singapore, NOW)).toEqual(NO_READING);
    expect(judgeNea(feed(-5 * MINUTE - 1, 0), singapore, NOW)).toEqual(NO_READING);
  });
});

describe('judgePegel', () => {
  const cologne = { latitude: 50.94, longitude: 6.96 };
  const level = (ageMs: number, facts: Partial<PegelSeries> = {}): PegelSeries => ({
    unit: 'cm',
    value: 300,
    observedAtMs: NOW - ageMs,
    ...facts,
  });
  const station = (series: PegelStation['series'], waterShort = 'RHEIN'): PegelStation => ({
    name: `${waterShort} gauge`,
    waterShort,
    waterLong: waterShort,
    ...cologne,
    series,
  });

  it('is usable at 24 hours and stale one millisecond later', () => {
    expect(judgePegel([station({ W: level(86_400_000) })], cologne, NOW)).toEqual(usable(1440));
    expect(judgePegel([station({ W: level(86_400_001) })], cologne, NOW)).toEqual(STALE);
  });

  it('gives the age of the freshest value, over every gauge and series', () => {
    const rhine = station({ W: level(30 * MINUTE), Q: level(9 * MINUTE, { unit: 'm³/s' }) });
    const mosel = station({ W: level(20 * MINUTE), WT: level(7 * MINUTE, { unit: '°C', value: 5 }) }, 'MOSEL');
    expect(judgePegel([rhine], cologne, NOW)).toEqual(usable(9));
    expect(judgePegel([rhine, mosel], cologne, NOW)).toEqual(usable(7));
  });

  it('ignores the age of a series that it cannot use', () => {
    const gauge = station({ W: level(30 * MINUTE), Q: level(MINUTE, { unit: 'l/s' }) });
    expect(judgePegel([gauge], cologne, NOW)).toEqual(usable(30));
  });

  it('is stale when each series is too old or marked out-dated', () => {
    const marked = level(0, { state: 'out-dated' });
    expect(judgePegel([station({ W: marked, Q: level(86_400_001) })], cologne, NOW)).toEqual(STALE);
  });

  it('has no reading when one series is recent but not usable', () => {
    const wrongUnit = level(86_400_000, { unit: 'ft' });
    expect(judgePegel([station({ W: level(86_400_001) }), station({ W: wrongUnit })], cologne, NOW)).toEqual(NO_READING);
    expect(judgePegel([station({ W: level(0, { observedAtMs: undefined }) })], cologne, NOW)).toEqual(NO_READING);
  });

  it('has no reading with no station, or with a station that lists no series', () => {
    expect(judgePegel([], cologne, NOW)).toEqual(NO_READING);
    expect(judgePegel([station({})], cologne, NOW)).toEqual(NO_READING);
  });
});

describe('judgeOpenMeteo', () => {
  const forecast = (daily: object = {}, units: object = {}): unknown => ({
    daily: { time: ['2026-12-14'], temperature_2m_max: [4], temperature_2m_min: [0], ...daily },
    daily_units: { temperature_2m_max: '°C', temperature_2m_min: '°C', ...units },
  });

  it('is usable with a finite high and low, zero included', () => {
    expect(judgeOpenMeteo(forecast(), NOW)).toEqual(usable(null));
  });

  it.each([
    ['2026-12-12', STALE],
    ['2026-12-13', usable(null)],
    ['2026-12-15', usable(null)],
    ['2026-12-16', STALE],
  ])('compares the first date %s with today in UTC', (date, expected) => {
    expect(judgeOpenMeteo(forecast({ time: [date] }), NOW)).toEqual(expected);
    // The time of day must not move the limit.
    expect(judgeOpenMeteo(forecast({ time: [date] }), Date.UTC(2026, 11, 14, 0, 0, 0))).toEqual(expected);
    expect(judgeOpenMeteo(forecast({ time: [date] }), Date.UTC(2026, 11, 14, 23, 59, 59, 999))).toEqual(expected);
  });

  it('gives the same answer in a time zone west of UTC', () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = 'America/New_York';
      // Proves that the switch took effect.
      expect(new Date('2024-03-05').getDate()).toBe(4);
      expect(judgeOpenMeteo(forecast({ time: ['2026-12-13'] }), NOW)).toEqual(usable(null));
      expect(judgeOpenMeteo(forecast({ time: ['2026-12-12'] }), NOW)).toEqual(STALE);
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it.each([
    ['null high', { temperature_2m_max: [null] }],
    ['null low', { temperature_2m_min: [null] }],
    ['text high', { temperature_2m_max: ['4'] }],
    ['not a number', { temperature_2m_min: [NaN] }],
    ['infinite', { temperature_2m_max: [Infinity] }],
    ['empty series', { temperature_2m_max: [] }],
  ])('has no reading with a %s', (_name, daily) => {
    expect(judgeOpenMeteo(forecast(daily), NOW)).toEqual(NO_READING);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['text', 'nope'],
    ['no daily block', { daily_units: {} }],
    ['a list for the daily block', { daily: [], daily_units: {} }],
    ['no units', { daily: { time: ['2026-12-14'], temperature_2m_max: [4], temperature_2m_min: [0] } }],
    ['null units', { ...(forecast() as object), daily_units: null }],
    ['an object for the dates', forecast({ time: { 0: '2026-12-14' } })],
    ['no high', forecast({ temperature_2m_max: undefined })],
    ['no low', forecast({ temperature_2m_min: undefined })],
    ['an object for the high', forecast({ temperature_2m_max: { 0: 4 } })],
    ['no date', forecast({ time: [] })],
    ['a number for the date', forecast({ time: [20261214] })],
    ['an impossible date', forecast({ time: ['2026-02-31'] })],
    ['a date with a time', forecast({ time: ['2026-12-14T00:00'] })],
    ['a high in °F', forecast({}, { temperature_2m_max: '°F' })],
    ['a low in °F', forecast({}, { temperature_2m_min: '°F' })],
    ['no unit for the low', forecast({}, { temperature_2m_min: undefined })],
  ])('is unusable with %s', (_name, answer) => {
    expect(judgeOpenMeteo(answer, NOW)).toEqual(UNUSABLE);
  });
});

describe('judgeCapIndex', () => {
  const entries = [{ identifier: 'a', documentUrl: 'https://source.example/a.xml' }];

  it.each([
    [{ entries, trimmed: false, dropped: 0 }, 'ok'],
    [{ entries: [], trimmed: false, dropped: 0 }, 'quiet-index'],
    [{ entries, trimmed: true, dropped: 0 }, 'partial-answer'],
    [{ entries, trimmed: false, dropped: 1 }, 'partial-answer'],
    [{ entries: [], trimmed: false, dropped: 1 }, 'partial-answer'],
  ])('reads case %# as %s', (index, reason) => {
    expect(judgeCapIndex(index)).toEqual({ usable: true, reason, ageMinutes: null });
  });
});

describe('judgeNveRegions', () => {
  const list = readRegions(JSON.parse(nveRegionsBody()));
  if (list === undefined) throw new Error('the shared body has no regions');

  it('takes the whole list of both types, with no age', () => {
    expect(judgeNveRegions(list)).toEqual(usable(null));
    expect(judgeNveRegions({ ...list, regions: list.regions.slice(0, 41) })).toEqual(usable(null));
  });

  it.each([
    ['no region', { ...list, regions: [] }],
    ['40 regions', { ...list, regions: list.regions.slice(0, 40) }],
    ['an outline that could not be read', { ...list, whole: false }],
    ['one type only', { ...list, regions: list.regions.map(region => ({ ...region, type: 'A' as const })) }],
  ])('refuses %s', (_name, changed) => {
    expect(judgeNveRegions(changed)).toEqual(UNUSABLE);
  });
});

describe('judgeLandslideFeed', () => {
  const item = { identifier: '2.49.0.1.578.1.251024151227.584701', title: 'Varsel' };

  it.each([
    ['a warning', [item], [], 'ok'],
    ['a quiet list', [], [], 'quiet-index'],
    ['an item with no usable number', [item, { title: 'Varsel' }], [], 'partial-answer'],
    ['a list longer than is read', [item], [item], 'partial-answer'],
  ])('%s', (_name, items, overLimit, reason) => {
    expect(judgeLandslideFeed({ items, overLimit })).toEqual({ usable: true, reason, ageMinutes: null });
  });
});
