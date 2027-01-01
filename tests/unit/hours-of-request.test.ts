/**
 * Which hours of an answer are shown: from the running hour to the end of the local days of the call, by the clock after
 * the last wait. Damaged dates, a day with the clock change and a midnight on the way must not move either end. The value
 * of a row is the UTC hour that it stands for. Only `Date` is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { hoursOfRequest, hoursOnPlaceClock } from '../../src/utils/answerClock.js';
import { dailyDates, fullOffsetLabel, hourlyBlock, type OneOffset } from '../helpers/oneOffsetAnswer.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
type Place = Pick<OneOffset, 'zone' | 'offsetSeconds'> & { latitude: number; longitude: number };
type Values = (string | number | null)[];
interface Body { hourly: Record<string, Values>; daily: Record<string, Values> }
const GANDER: Place = { latitude: 48.9569, longitude: -54.6089, zone: 'America/St_Johns', offsetSeconds: -12600 };
const GANDER_SUMMER: Place = { ...GANDER, offsetSeconds: -9000 };
const ADELAIDE: Place = { latitude: -34.9285, longitude: 138.6007, zone: 'Australia/Adelaide', offsetSeconds: 37800 };
const CHATHAM: Place = { latitude: -43.95, longitude: -176.55, zone: 'Pacific/Chatham', offsetSeconds: 49500 };
const DENVER: Place = { latitude: 39.7392, longitude: -104.9903, zone: 'America/Denver', offsetSeconds: -25200 };

interface Case { place: Place; from: string; now: string; days: number; lateBy?: number; change?: (body: Body) => void; thermal?: boolean; thermalLateBy?: number; thermalFrom?: string; detail?: string }

function bodyOf({ place, from, change }: Case, days: number, series: string[], readAt: string): Body & Record<string, unknown> {
  const range: OneOffset = { ...place, from, days };
  const time = dailyDates(range);
  const body = {
    elevation: 10, timezone: place.zone, utc_offset_seconds: place.offsetSeconds,
    current: { time: fullOffsetLabel(readAt, place.offsetSeconds), interval: 3600, us_aqi: 30 },
    daily: { time, temperature_2m_max: time.map(() => 50), temperature_2m_min: time.map(() => -40) } as Record<string, Values>,
    hourly: hourlyBlock(range, series) as Record<string, Values>
  };
  change?.(body);
  return body;
}

let thermalRequests = 0;
/** Headings, each with the value of its row, and the whole text. */
async function forecast(a: Case): Promise<{ text: string; rows: string[] }> {
  vi.setSystemTime(Date.parse(a.now));
  const { latitude, longitude } = a.place;
  const service = {
    getForecast: async (_lat: number, _lon: number, days: number) => {
      const body = bodyOf(a, days, ['temperature_2m'], a.now);
      vi.setSystemTime(Date.parse(a.now) + (a.lateBy ?? 0));
      return body;
    },
    getThermalStressHours: async (_lat: number, _lon: number, days: number) => {
      const body = bodyOf({ ...a, from: a.thermalFrom ?? a.from }, days, [], a.now);
      vi.setSystemTime(Date.now() + (a.thermalLateBy ?? 0));
      thermalRequests++;
      // -40 in the hour of 14:00 of the source on each day; every other hour is mild.
      body.hourly.temperature_2m = body.hourly.time.map((_, i) => (i % 24 === 14 ? -40 : 32));
      body.hourly.wind_speed_10m = body.hourly.time.map(() => 10);
      return body;
    },
    getWeatherDescription: () => 'Fair'
  };
  const text = textOf(await handleGetForecast(
    { latitude, longitude, granularity: 'hourly', source: 'openmeteo', detail: a.detail ?? 'full', days: a.days, time_format: '24h', units: 'metric' },
    NONE, service as never, NONE, NONE, undefined, undefined, undefined, undefined, undefined, a.thermal
  ));
  return { text, rows: [...text.matchAll(/^## (.*)\n(?:\*\*Temperature:\*\* (-?\d+))?/gm)].map(m => `${m[1]} | ${m[2]}`) };
}

async function air(a: Case): Promise<string> {
  vi.setSystemTime(Date.parse(a.now));
  const { latitude, longitude } = a.place;
  const service = {
    getAirQuality: async (_lat: number, _lon: number, _forecast: boolean, days: number) => {
      const body = bodyOf(a, days, ['us_aqi'], a.now);
      vi.setSystemTime(Date.parse(a.now) + (a.lateBy ?? 0));
      return body;
    }
  };
  const text = textOf(await handleGetAirQuality({ latitude, longitude, forecast: true, forecast_days: a.days }, service as never, NONE, NONE));
  return text.split('## Air Quality Forecast\n\n')[1];
}

const MIDDAY: Case = { place: GANDER, from: '2027-01-10', now: '2027-01-10T17:40Z', days: 1 };
const LOST = '*Hours are missing from this list: the source left them out, or sent a time that cannot be read.*';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('a time that cannot be read', () => {
  // A list with such a time keeps the labels of the source, and the day asked for only for its first hours stays away.
  it.each([['before the list', 4], ['in the day more', 24], ['later in the day more', 30]])('%s: the day stays, with the note', async (_name, at) => {
    const { text, rows } = await forecast({ ...MIDDAY, change: ({ hourly }) => { hourly.time[at] = null; } });
    expect([rows.length, rows[0], rows.at(-1)]).toEqual([10, 'Jan 10, 2027, 14:00 | 17', 'Jan 10, 2027, 23:00 | 2']);
    expect(text).toContain(LOST);
  });
});

describe('the day on which the clock goes back has 25 rows', () => {
  it.each<[string, Case, string[]]>([
    ['Adelaide', { place: ADELAIDE, from: '2027-04-04', now: '2027-04-03T13:40Z', days: 1 }, ['Apr 4, 2027, 00:30 | 14', 'Apr 4, 2027, 23:30 | 14']],
    ['Newfoundland', { place: GANDER_SUMMER, from: '2027-11-07', now: '2027-11-07T02:40Z', days: 1 }, ['Nov 7, 2027, 00:30 | 3', 'Nov 7, 2027, 23:30 | 3']]
  ])('%s', async (_name, a, ends) => {
    const { text, rows } = await forecast(a);
    expect(rows).toHaveLength(25);
    expect([rows[0], rows.at(-1)]).toEqual(ends);
    expect(text).not.toContain('capped');
    expect((await forecast({ ...a, detail: 'standard' })).rows).toHaveLength(25);
    const short = await forecast({ ...a, detail: 'summary' });
    expect(short.rows).toHaveLength(24);
    expect(short.text).toContain('*Hourly output capped at 24 hours (detail="summary").');
    expect(await air(a)).toContain('*Forecast covers 25 hours across 1 day(s).');
  });
});

describe('damaged dates', () => {
  it('a short daily series does not end the list', async () => {
    const { rows } = await forecast({ ...MIDDAY, days: 2, change: ({ daily }) => { daily.time.splice(1); } });
    expect([rows.length, rows.at(-1)]).toEqual([35, 'Jan 11, 2027, 23:30 | 3']);
  });

  it('a bad daily date does not let the day more in', async () => {
    const { rows } = await forecast({ ...MIDDAY, change: ({ daily }) => { daily.time[0] = 'bad'; } });
    expect([rows.length, rows.at(-1)]).toEqual([11, 'Jan 10, 2027, 23:30 | 3']);
  });

  it('air quality without its first day: the days asked for do not move, and the gap is named', async () => {
    const change = ({ hourly }: Body): void => { for (const values of Object.values(hourly)) values.splice(0, 24); };
    expect(await air({ ...MIDDAY, change })).not.toContain('Jan 11');
    const two = await air({ ...MIDDAY, days: 2, change });
    expect(two).toContain('*Hours are missing from this forecast, so a peak below can be too low.*');
    expect(two).toMatch(/### Monday, Jan 11/);
    expect(two).not.toContain('Jan 12');
  });
});

describe('midnight passes while the answer is on its way', () => {
  const LATE: Case = { ...MIDDAY, now: '2027-01-11T03:29:59Z', lateBy: 2000 };
  const LATE_DENVER: Case = { place: DENVER, from: '2027-01-10', now: '2027-01-11T06:59:59Z', days: 1, lateBy: 2000 };

  it('Newfoundland: the day more stands in for the one that ended', async () => {
    const { text, rows } = await forecast(LATE);
    expect([rows.length, rows[0], rows.at(-1)]).toEqual([23, 'Jan 11, 2027, 00:30 | 4', 'Jan 11, 2027, 22:30 | 2']);
    expect(text).toContain('**Forecast Days:** 1\n');
    expect(text).toContain('for the last hour, so it is left out.*');
    const quality = await air(LATE);
    expect(quality).toContain('### Monday, Jan 11');
    expect(quality).not.toContain('Jan 10');
  });

  const coldDays = (text: string): string[] => [...text.matchAll(/^- \*\*.*(January \d+):\*\*.*Frostbite risk/gm)].map(m => m[1]);

  it.each<[string, Partial<Case>]>([
    ['the forecast, and the source then has hours from the new day', { thermalFrom: '2027-01-11' }],
    ['the hours for the line', { lateBy: 0, thermalLateBy: 2000 }]
  ])('Newfoundland, the frostbite line is for the new day: on its way was %s', async (_name, change) => {
    const { text, rows } = await forecast({ ...LATE, thermal: true, ...change });
    expect(rows[0]).toBe('Jan 11, 2027, 00:30 | 4');
    expect(coldDays(text)).toEqual(['January 11']);
  });

  it('Newfoundland: with no midnight the day more has no line, and asks for nothing when only it is cold', async () => {
    expect(coldDays((await forecast({ ...MIDDAY, thermal: true })).text)).toEqual(['January 10']);
    const onlyLater = ({ daily }: Body): void => { daily.temperature_2m_max[0] = 20; daily.temperature_2m_min[0] = 10; };
    thermalRequests = 0;
    expect((await forecast({ ...MIDDAY, thermal: true, change: onlyLater })).text).not.toContain('Frostbite');
    expect(thermalRequests).toBe(0);
    expect(coldDays((await forecast({ ...LATE, thermal: true, thermalFrom: '2027-01-11', change: onlyLater })).text)).toEqual(['January 11']);
  });

  it('Denver, two days: one is left, and a line says so', async () => {
    const { text, rows } = await forecast({ ...LATE_DENVER, days: 2, thermal: true });
    expect([rows.length, rows[0]]).toEqual([24, 'Jan 11, 2027, 00:00 | 7']);
    expect(text).toContain('**Forecast Days:** 1\n\n*This forecast was loaded before midnight local time, so it covers 1 of the 2 days requested.*');
    expect(text).not.toContain('January 10');
    const quality = await air({ ...LATE_DENVER, days: 2 });
    expect(quality).toContain('so it covers 1 of the 2 days requested.*');
    expect(quality).not.toContain('Jan 10');
  });

  it('Denver, one day: nothing is left, and the line says so', async () => {
    const { text, rows } = await forecast(LATE_DENVER);
    expect(rows).toEqual([]);
    expect(text).toContain('so it covers 0 of the 1 days requested.*');
    expect(text).not.toContain('has no values');
    expect(await air(LATE_DENVER)).toBe('*This forecast was loaded before midnight local time, so it covers 0 of the 1 days requested.*\n');
  });

  it('an answer that the source made after midnight stays whole', async () => {
    const { text, rows } = await forecast({ ...LATE_DENVER, from: '2027-01-11' });
    expect(rows).toHaveLength(24);
    expect(text).toContain('**Forecast Days:** 1\n');
    expect(text).not.toContain('loaded before midnight');
  });
});

it.each([['2027-01-10T17:40Z', false], ['2027-01-10T17:59:59Z', false], ['2027-01-10T18:00Z', true]])(
  'the frostbite line at %s agrees with the list on whether the hour of 13:30 is over', async (now, isOver) => {
    const { text, rows } = await forecast({ ...MIDDAY, now, thermal: true });
    expect(rows[0].startsWith('Jan 10, 2027, 13:30')).toBe(!isOver);
    expect(text).toContain('around 13:30');
    expect(text.includes('*That hour has passed.*')).toBe(isOver);
  }
);

describe('Chatham, where the clock goes back at 3:45', () => {
  const at = (now: string): Case => ({ place: CHATHAM, from: '2027-04-04', now, days: 1 });
  it.each([
    ['2027-04-03T13:14:59Z', 'Apr 4, 2027, 02:45 GMT+13:45 | 13', 'US AQI 13-'],
    ['2027-04-03T13:15Z', 'Apr 4, 2027, 02:45 GMT+13:45 | 13', 'US AQI 13-'],
    ['2027-04-03T13:59:59Z', 'Apr 4, 2027, 02:45 GMT+13:45 | 13', 'US AQI 13-'],
    ['2027-04-03T14:00Z', 'Apr 4, 2027, 02:45 GMT+12:45 | 14', 'US AQI 14-'],
    ['2027-04-03T15:00Z', 'Apr 4, 2027, 03:45 | 15', 'US AQI 15-']
  ])('%s', async (now, first, range) => {
    expect((await forecast(at(now))).rows[0]).toBe(first);
    expect(await air(at(now))).toContain(range);
  });
});

describe('the reading and the zone of an air quality answer', () => {
  it.each<[string, unknown]>([['a number', 123], ['an object', {}], ['null', null], ['30 February', '2027-02-30T14:00']])(
    'a time that is %s does not stop the forecast: the clock chooses the hours', async (_name, time) => {
      const change = (body: Body): void => { Object.assign(body, { current: { interval: 3600, us_aqi: 30, time } }); };
      const list = (text: string): string => text.slice(text.indexOf('### '));
      expect(list(await air({ ...MIDDAY, change }))).toBe(list(await air(MIDDAY)));
    }
  );

  it.each([undefined, 'Not/AZone'])('with the zone name %s and midnight on the way the list is the new day', async zone => {
    const late: Case = { ...MIDDAY, now: '2027-01-11T03:29:59Z', lateBy: 2000 };
    const change = (body: Body): void => { Object.assign(body, { timezone: zone }); };
    const text = await air({ ...late, change });
    expect(text).toBe(await air(late));
    expect(text).toContain('### Monday, Jan 11');
    expect(text).toContain('*Forecast covers 23 hours across 1 day(s).');
  });
});

describe('a clock that the list does not fit', () => {
  const block = hourlyBlock({ zone: 'America/Denver', offsetSeconds: -25200, from: '2027-01-10', days: 2 }, ['v']);
  const hours = hoursOnPlaceClock(block, -25200, 'America/Denver', process.versions.tz);
  const rowsAt = (now: string, zone: unknown = 'America/Denver', days = 2) =>
    hoursOfRequest(hours, { zone, askedMs: Date.parse(now), nowMs: Date.parse(now), days, daysAsked: 2 });

  it('takes the list from its first row, and cuts it by its own first date', () => {
    expect(rowsAt('2025-06-01T12:00Z')).toMatchObject({ start: 0, lastDate: '2027-01-11', endedDays: 0 });
    expect(rowsAt('2028-06-01T12:00Z')).toMatchObject({ start: 0, lastDate: '2027-01-11', endedDays: 0 });
    expect(rowsAt('2028-06-01T12:00Z', 'America/Denver', 1).hours.block.time.at(-1)).toBe('2027-01-10T23:00');
    expect(rowsAt('2027-01-10T20:00Z', null)).toMatchObject({ start: 0, endedDays: 0 });
  });

  it('a clock one day slow does not cut the last day of a list with no day more', () => {
    expect(rowsAt('2027-01-09T20:00Z')).toMatchObject({ start: 0, lastDate: '2027-01-11' });
    expect(rowsAt('2027-01-09T20:00Z').hours).toBe(hours);
  });

  it('a list that ends before the running hour of its last day begins nowhere', () => {
    const cut = { block: { time: block.time.slice(0, 20) }, sourceTime: block.time.slice(0, 20) };
    const now = Date.parse('2027-01-11T05:10Z');
    expect(hoursOfRequest(cut, { zone: 'America/Denver', askedMs: now, nowMs: now, days: 1, daysAsked: 1 }).start).toBe(20);
  });
});
