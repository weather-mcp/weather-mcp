/**
 * `get_forecast` on the clock of the place, where Open-Meteo gives a whole answer in one UTC offset. The temperature
 * of an hourly row is the UTC hour that it stands for, so a wrong label shows. Only `Date` is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';
import { dailyDates, fullOffsetLabel, hourlyBlock, type OneOffset } from '../helpers/oneOffsetAnswer.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
/** Outside every US box, so no lookup of the NOAA path starts. The answer names its own zone. */
const POINT = { latitude: 50.4452, longitude: -104.6189 };

const DENVER_SPRING: OneOffset = { zone: 'America/Denver', offsetSeconds: -25200, from: '2027-03-12', days: 4 };
const DENVER_AUTUMN: OneOffset = { zone: 'America/Denver', offsetSeconds: -21600, from: '2027-11-05', days: 4 };
const NEWFOUNDLAND: OneOffset = { zone: 'America/St_Johns', offsetSeconds: -12600, from: '2027-01-10', days: 1 };

type Series = (string | number | null)[];
interface Body {
  elevation: number;
  timezone: string;
  utc_offset_seconds: number;
  daily: { time: Series; [name: string]: Series };
  hourly: { time: Series; [name: string]: Series };
  hourly_units?: Record<string, string>;
}

function body(answer: OneOffset): Body {
  const time = dailyDates(answer);
  return {
    elevation: 577,
    timezone: answer.zone,
    utc_offset_seconds: answer.offsetSeconds,
    daily: { time, temperature_2m_max: time.map(() => 60), temperature_2m_min: time.map(() => 40) },
    hourly: hourlyBlock(answer, ['temperature_2m'])
  };
}

const fake = (answer: unknown, thermal?: unknown) => ({
  getForecast: vi.fn().mockResolvedValue(answer),
  getThermalStressHours: thermal ? vi.fn().mockResolvedValue(thermal) : vi.fn().mockRejectedValue(new Error('not asked for')),
  getWeatherDescription: (code: number) => `WX-${code}`
});

// `toLocaleString` can put a special space before AM and PM (G188).
const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

async function forecast(service: unknown, args: Record<string, unknown> = {}, thermal?: boolean): Promise<string> {
  return plain(textOf(await handleGetForecast(
    { ...POINT, granularity: 'hourly', source: 'openmeteo', detail: 'full', days: 4, ...args },
    NONE, service as OpenMeteoService, NONE, NONE,
    undefined, undefined, undefined, undefined, undefined, thermal
  )));
}

async function summary(service: unknown, args: Record<string, unknown> = {}): Promise<string> {
  return plain(textOf(await handleGetWeatherSummary(
    { ...POINT, include: ['forecast'], source: 'openmeteo', ...args }, NONE, service as OpenMeteoService, NONE, NONE, NONE
  )));
}

/** `Mar 14, 2027, 1:00 AM | 8`: the heading of each row and its value. */
const rows = (text: string): string[] =>
  [...text.matchAll(/^## (.*)\n\*\*Temperature:\*\* (-?\d+)/gm)].map(m => `${m[1]} | ${m[2]}`);
const from = (list: string[], start: string, count: number): string[] => {
  const at = list.findIndex(row => row.startsWith(start));
  return at === -1 ? [] : list.slice(at, at + count);
};
const linesWith = (text: string, part: string): string[] => text.split('\n').filter(l => l.includes(part));

const ZONE_DATA = Object.getOwnPropertyDescriptor(process.versions, 'tz') as PropertyDescriptor;
const pretendZoneData = (tz: string): void => { Object.defineProperty(process.versions, 'tz', { ...ZONE_DATA, value: tz }); };
const at = (iso: string): void => { vi.setSystemTime(new Date(iso)); };

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => {
  Object.defineProperty(process.versions, 'tz', ZONE_DATA);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('hourly rows', () => {
  it('Denver, asked before the spring change', async () => {
    at('2027-03-12T17:10:00Z');
    const list = rows(await forecast(fake(body(DENVER_SPRING))));
    expect(list[0]).toBe('Mar 12, 2027, 10:00 AM | 17');
    expect(from(list, 'Mar 14, 2027, 1:00 AM', 3)).toEqual([
      'Mar 14, 2027, 1:00 AM | 8', 'Mar 14, 2027, 3:00 AM | 9', 'Mar 14, 2027, 4:00 AM | 10'
    ]);
    expect(from(list, 'Mar 15, 2027, 12:00 AM', 1)).toEqual(['Mar 15, 2027, 12:00 AM | 6']);
    expect(list.at(-1)).toBe('Mar 15, 2027, 11:00 PM | 5');
    expect(new Set(list).size).toBe(list.length);
  });

  it('Denver, asked before the autumn change: the hour that comes twice names its zone, and no other', async () => {
    at('2027-11-05T17:10:00Z');
    const list = rows(await forecast(fake(body(DENVER_AUTUMN))));
    expect(from(list, 'Nov 7, 2027, 12:00 AM', 4)).toEqual([
      'Nov 7, 2027, 12:00 AM | 6', 'Nov 7, 2027, 1:00 AM MDT | 7', 'Nov 7, 2027, 1:00 AM MST | 8', 'Nov 7, 2027, 2:00 AM | 9'
    ]);
    expect(list.filter(row => /M[DS]T/.test(row))).toHaveLength(2);
    expect(list.at(-1)).toBe('Nov 8, 2027, 10:00 PM | 5');
  });

  it.each<[string, OneOffset, string, string, string]>([
    ['Delhi at 17:10', { zone: 'Asia/Kolkata', offsetSeconds: 19800, from: '2027-01-10', days: 1 }, '2027-01-10T11:40:00Z',
      'Jan 10, 2027, 4:30 PM | 11', 'Jan 10, 2027, 11:30 PM | 18'],
    ["St John's at 14:10", NEWFOUNDLAND, '2027-01-10T17:40:00Z', 'Jan 10, 2027, 1:30 PM | 17', 'Jan 10, 2027, 10:30 PM | 2'],
    // The first row of the source is 11:30 PM of the day before.
    ["St John's at 00:10", NEWFOUNDLAND, '2027-01-10T03:40:00Z', 'Jan 10, 2027, 12:30 AM | 4', 'Jan 10, 2027, 10:30 PM | 2']
  ])('%s', async (_name, answer, now, first, last) => {
    at(now);
    const list = rows(await forecast(fake(body(answer)), { days: 1 }));
    expect([list[0], list.at(-1)]).toEqual([first, last]);
  });

  it("St John's at 23:10, one day: the hour that runs is left, and the day does not begin again", async () => {
    at('2027-01-11T02:40:00Z');
    const answer = body(NEWFOUNDLAND);
    answer.hourly.pressure_msl = answer.hourly.time.map(() => 1010);
    answer.hourly.snow_depth = answer.hourly.time.map(() => 1);
    answer.hourly_units = { snow_depth: 'm' };
    const text = await forecast(fake(answer), { days: 1 });
    expect(rows(text)).toEqual(['Jan 10, 2027, 10:30 PM | 2']);
    // The source's day ends there: the row of 11:30 PM is in its next day.
    expect(text).toContain('*The forecast model has no values that this list shows for the last hour, so it is left out.*');
    expect(text).not.toContain('Sea-Level Pressure');
    expect(rows(await forecast(fake(body({ ...NEWFOUNDLAND, days: 2 })), { days: 2 })).slice(0, 2))
      .toEqual(['Jan 10, 2027, 10:30 PM | 2', 'Jan 10, 2027, 11:30 PM | 3']);
  });

  it.each<[string, OneOffset, string, number, string]>([
    ['spring: one row less', { ...DENVER_SPRING, days: 16 }, '2027-03-12T07:10:00Z', 383, 'Mar 27, 2027, 11:00 PM | 5'],
    ['autumn: ends at 10 PM', { ...DENVER_AUTUMN, days: 16 }, '2027-11-05T06:10:00Z', 384, 'Nov 20, 2027, 10:00 PM | 5']
  ])('16 days in %s', async (_name, answer, now, count, last) => {
    at(now);
    const list = rows(await forecast(fake(body(answer)), { days: 16 }));
    expect(list).toHaveLength(count);
    expect(list.at(-1)).toBe(last);
  });

  it('Vancouver on old zone data: 2 AM and 3 AM on 14 March, each once', async () => {
    pretendZoneData('2026a');
    at('2027-03-12T18:10:00Z');
    const list = rows(await forecast(fake(body({ zone: 'America/Vancouver', offsetSeconds: -25200, from: '2027-03-12', days: 4 }))));
    // The running hour has the present rules too: old ones would start the list at 10 AM.
    expect(list[0]).toBe('Mar 12, 2027, 11:00 AM | 18');
    expect(from(list, 'Mar 14, 2027, 1:00 AM', 3)).toEqual([
      'Mar 14, 2027, 1:00 AM | 8', 'Mar 14, 2027, 2:00 AM | 9', 'Mar 14, 2027, 3:00 AM | 10'
    ]);
    expect(list.at(-1)).toBe('Mar 15, 2027, 11:00 PM | 6');
  });

  it('24-hour headings', async () => {
    at('2027-11-05T17:10:00Z');
    const list = rows(await forecast(fake(body(DENVER_AUTUMN)), { time_format: '24h' }));
    expect(from(list, 'Nov 7, 2027, 01:00 MDT', 2)).toEqual(['Nov 7, 2027, 01:00 MDT | 7', 'Nov 7, 2027, 01:00 MST | 8']);
    expect(list.some(row => /^Nov 7, 2027, (00|24):00 \| 6$/.test(row))).toBe(true);
  });

  it.each<[string, OneOffset, string]>([
    ['spring', DENVER_SPRING, '2027-03-13T17:10:00Z'], ['autumn', DENVER_AUTUMN, '2027-11-06T17:10:00Z']
  ])('the pressure trend spans 24 hours over the %s change', async (_name, answer, now) => {
    at(now);
    const data = body(answer);
    data.hourly.pressure_msl = data.hourly.time.map((_, i) => 1000 + i * 0.5);
    expect(await forecast(fake(data))).toMatch(/\*\*Sea-Level Pressure:\*\* .* at the start, .* after 24 hours \(rising\)/);
    // With an hour missing in the source the two rows are 25 hours apart.
    const gap = data.hourly.time.indexOf(`${now.slice(0, 10)}T20:00`);
    for (const series of Object.values(data.hourly)) series.splice(gap, 1);
    expect(await forecast(fake(data))).not.toContain('Sea-Level Pressure');
  });

  it('fields of the answer that are called like those of the correction change nothing', async () => {
    at('2027-01-10T20:10:00Z');
    const data = body({ zone: 'America/Denver', offsetSeconds: -25200, from: '2027-01-10', days: 2 });
    data.hourly.pressure_msl = data.hourly.time.map(() => 1010);
    const expected = await forecast(fake(data), { days: 2 });
    expect(expected).toContain('Sea-Level Pressure');
    const odd = { ...data, hourly: { ...data.hourly, corrected: {}, zoneNames: data.hourly.time.map(() => 'XYZ'), sourceTime: ['x'] } };
    expect(await forecast(fake(odd), { days: 2 })).toBe(expected);
  });

  it('the snow block of a 23-hour day: the right dates, and no "all day"', async () => {
    at('2027-03-13T07:10:00Z');
    const data = body({ ...DENVER_SPRING, from: '2027-03-13', days: 3 });
    // 06Z on 15 March: midnight there, and 11 PM of the 14th for the source.
    data.hourly.snow_depth = data.hourly.time.map(t => (t === '2027-03-14T23:00' ? 2 : 1));
    data.hourly.freezing_level_height = data.hourly.time.map(() => 100);
    data.hourly_units = { snow_depth: 'm', freezing_level_height: 'm' };
    const text = await forecast(fake(data), { days: 3 });
    const day = (name: string): string => linesWith(text, `- **${name}`)[0] ?? '';
    const depth = (name: string): string => /snow on the ground ([^·]*)/.exec(day(name))?.[1].trim() ?? '';
    expect(day('Saturday, March 13')).toContain('all day');
    expect(day('Sunday, March 14')).not.toContain('all day');
    expect(depth('Sunday, March 14')).toBe(depth('Saturday, March 13'));
    expect(depth('Monday, March 15')).not.toBe(depth('Sunday, March 14'));
  });
});

describe('a stored answer', () => {
  it('asked at 1:30 AM before the change and read at 3:30 AM starts at the running hour', async () => {
    const service = new OpenMeteoService();
    const get = vi.fn().mockResolvedValue({ data: body({ ...DENVER_SPRING, from: '2027-03-14', days: 2 }) });
    (service as unknown as { forecastClient: { get: unknown } }).forecastClient.get = get;
    at('2027-03-14T08:30:00Z');
    expect(rows(await forecast(service, { days: 2 }))[0]).toBe('Mar 14, 2027, 1:00 AM | 8');
    at('2027-03-14T09:30:00Z');
    expect(rows(await forecast(service, { days: 2 }))[0]).toBe('Mar 14, 2027, 3:00 AM | 9');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each<[string, OneOffset]>([
    ['stored before the change', DENVER_AUTUMN], ['fresh', { ...DENVER_AUTUMN, offsetSeconds: -25200 }]
  ])('in the second 1 AM hour the list starts with the second, not with the hour that is over (%s)', async (_name, answer) => {
    const service = () => fake(body({ ...answer, from: '2027-11-07', days: 2 }));
    at('2027-11-07T07:59:00Z');
    expect(rows(await forecast(service(), { days: 2 }))[0]).toBe('Nov 7, 2027, 1:00 AM MDT | 7');
    at('2027-11-07T08:20:00Z');
    expect(rows(await forecast(service(), { days: 2 })).slice(0, 2)).toEqual(['Nov 7, 2027, 1:00 AM MST | 8', 'Nov 7, 2027, 2:00 AM | 9']);
  });

  it('Lord Howe goes back by 30 minutes: at 1:36 AM the hour that began at 1:00 AM is over', async () => {
    at('2027-04-03T15:06:00Z');
    const answer: OneOffset = { zone: 'Australia/Lord_Howe', offsetSeconds: 39600, from: '2027-04-04', days: 2 };
    expect(rows(await forecast(fake(body(answer)), { days: 2 }))[0]).toMatch(/^Apr 4, 2027, 1:30 AM \S+ \| 15$/);
  });

  it('Santiago, where the day of the change is the last: the first 11 PM names its zone, and in the second nothing is left', async () => {
    const answer: OneOffset = { zone: 'America/Santiago', offsetSeconds: -10800, from: '2027-04-03', days: 1 };
    at('2027-04-03T15:10:00Z');
    const list = rows(await forecast(fake(body(answer)), { days: 1 }));
    expect(list.at(-1)).toMatch(/^Apr 3, 2027, 11:00 PM (GMT-3|CLST) \| 2$/);
    expect(list.filter(row => /GMT|CL/.test(row))).toHaveLength(1);
    at('2027-04-04T03:20:00Z');
    expect(rows(await forecast(fake(body(answer)), { days: 1 }))).toEqual([]);
  });
});

describe('the hours of heat and frostbite', () => {
  /** The second answer: `calm` degrees in still air, but `temp` at the row that the source calls `label`. */
  function thermalHours(answer: OneOffset, label: string, temp: number, calm: number, day: number): unknown {
    const { time } = hourlyBlock(answer, []);
    if (!time.includes(label)) throw new Error('the hour is not in the answer');
    const list = (value: number, other: number): number[] => time.map(t => (t === label ? value : other));
    return {
      timezone: answer.zone,
      utc_offset_seconds: answer.offsetSeconds,
      hourly: {
        time,
        temperature_2m: list(temp, calm),
        relative_humidity_2m: list(50, 50),
        wind_speed_10m: list(0, 0),
        is_day: list(day, day),
        cloud_cover: list(0, 0)
      }
    };
  }

  const DELHI: OneOffset = { zone: 'Asia/Kolkata', offsetSeconds: 19800, from: '2027-05-10', days: 2 };
  function delhi() {
    const data = body(DELHI);
    data.daily.temperature_2m_max = [104, 70];
    data.daily.temperature_2m_min = [70, 60];
    // 11Z: 4 PM for the source, 4:30 PM there.
    return fake(data, thermalHours(DELHI, '2027-05-10T16:00', 104, 70, 1));
  }

  it.each(['hourly', 'daily'])('Delhi: around 4:30 PM, in the %s form', async granularity => {
    at('2027-05-10T04:00:00Z');
    const text = await forecast(delhi(), { granularity, days: 2 }, true);
    expect(linesWith(text, '🥵')).toEqual([expect.stringContaining('around 4:30 PM')]);
  });

  it('the summary has no such line and asks for no such hours', async () => {
    at('2027-05-10T04:00:00Z');
    const service = delhi();
    const text = await summary(service, { days: 2 });
    expect(text).toContain('High 104°F');
    expect(text).not.toContain('🥵');
    expect(service.getThermalStressHours).not.toHaveBeenCalled();
  });

  it.each(['hourly', 'daily'])('a coldest hour that the clock moves to the next day stands there (%s)', async granularity => {
    at('2027-03-13T17:00:00Z');
    const answer: OneOffset = { ...DENVER_SPRING, from: '2027-03-13', days: 3 };
    const data = body(answer);
    // Only the 14th passes the gate, by the days of the source.
    data.daily.temperature_2m_min = [30, -25, 30];
    // 06Z on 15 March: 11 PM on the 14th for the source, midnight on the 15th by the clock there.
    const text = await forecast(fake(data, thermalHours(answer, '2027-03-14T23:00', -25, 40, 0)), { granularity, days: 3 }, true);
    expect(linesWith(text, '🥶')).toEqual([expect.stringContaining('around 12:00 AM')]);
    if (granularity === 'hourly') expect(linesWith(text, '🥶')[0]).toContain('Monday, March 15');
    else expect(text.indexOf('🥶')).toBeGreaterThan(text.indexOf('## Monday, March 15'));
  });

  it.each([[-21600, '2027-03-14T06:00'], [-25200, '2027-03-14T05:00']])(
    'the second answer is read by its own offset (%i)', async (offsetSeconds, label) => {
      at('2027-03-14T14:00:00Z');
      const answer: OneOffset = { ...DENVER_SPRING, from: '2027-03-14', days: 2 };
      const data = body(answer);
      data.daily.temperature_2m_min = [-25, 30];
      // 12Z is 6 AM there. An answer from before the change calls it 5 AM.
      const hours = thermalHours({ ...answer, offsetSeconds }, label, -25, 40, 0);
      const text = await forecast(fake(data, hours), { granularity: 'daily', days: 2 }, true);
      expect(linesWith(text, '🥶')).toEqual([expect.stringContaining('around 6:00 AM')]);
    });
});

const LINE = (date: string, days: string, sun = true): string =>
  `*The clocks change at this location on ${date}. The source keeps one clock for all days of a forecast, so the values for ` +
  `${days} for 24 hours that are up to one hour off the local day.${sun ? ' Sunrise and sunset are in local time.' : ''}*`;
const AND_AFTER = 'that day and the days after it are';
const clockLines = (text: string): string[] => linesWith(text, 'The clocks change');

describe('the daily form', () => {
  const daily = (answer: OneOffset, sunrise?: string[], sunset?: string[]): Body => {
    const data = body(answer);
    if (sunrise) data.daily.sunrise = sunrise.map(t => fullOffsetLabel(t, answer.offsetSeconds));
    if (sunset) data.daily.sunset = sunset.map(t => fullOffsetLabel(t, answer.offsetSeconds));
    return data;
  };
  const sun = (text: string, name: string): string[] => linesWith(text, `**${name}:**`).map(l => l.replace(/^.*\*\* /, ''));

  it.each<[string, OneOffset, string, string[], string[], string[], string[], string]>([
    ['spring', { ...DENVER_SPRING, from: '2027-03-13', days: 2 }, '2027-03-13T17:00:00Z',
      ['2027-03-13T13:18Z', '2027-03-14T13:16Z'], ['2027-03-14T01:04Z', '2027-03-15T01:05Z'],
      ['6:18 AM', '7:16 AM'], ['6:04 PM', '7:05 PM'], LINE('Mar 14, 2027', 'that day are')],
    ['autumn', { ...DENVER_AUTUMN, from: '2027-11-06', days: 2 }, '2027-11-06T17:00:00Z',
      ['2027-11-06T13:35Z', '2027-11-07T13:36Z'], ['2027-11-06T23:52Z', '2027-11-07T23:51Z'],
      ['7:35 AM', '6:36 AM'], ['5:52 PM', '4:51 PM'], LINE('Nov 7, 2027', 'that day are')],
    // Sun times move by the full offset, so there is nothing to correct here.
    ['Adelaide in January', { zone: 'Australia/Adelaide', offsetSeconds: 37800, from: '2027-01-10', days: 1 }, '2027-01-10T01:00:00Z',
      ['2027-01-09T19:41Z'], ['2027-01-10T10:03Z'], ['6:11 AM'], ['8:33 PM'], '']
  ])('sunrise and sunset, %s', async (_name, answer, now, rise, set, rises, sets, line) => {
    at(now);
    const text = await forecast(fake(daily(answer, rise, set)), { granularity: 'daily', days: answer.days });
    expect([sun(text, 'Sunrise'), sun(text, 'Sunset')]).toEqual([rises, sets]);
    expect(clockLines(text)).toEqual(line ? [line] : []);
  });

  it('sun times have the plain space of before, in the forecast and in the summary', async () => {
    // Not normalised: for the zone `UTC` Luxon prints U+202F before AM.
    at('2027-01-12T17:00:00Z');
    const data = daily({ zone: 'America/Phoenix', offsetSeconds: -25200, from: '2027-01-12', days: 1 }, ['2027-01-12T14:33Z'], ['2027-01-13T00:44Z']);
    const service = fake(data) as unknown as OpenMeteoService;
    const day = textOf(await handleGetForecast({ ...POINT, source: 'openmeteo', days: 1 }, NONE, service, NONE, NONE));
    const all = textOf(await handleGetWeatherSummary({ ...POINT, include: ['forecast'], source: 'openmeteo' }, NONE, service, NONE, NONE, NONE));
    for (const text of [day, all]) {
      expect(text).toContain('**Sunrise:** 7:33\u0020AM\n**Sunset:** 5:44\u0020PM');
    }
  });

  it('snow totals stay with their dates over the change, and the line says that their hours are off', async () => {
    at('2027-03-13T17:00:00Z');
    const data = daily({ ...DENVER_SPRING, from: '2027-03-13', days: 3 });
    data.daily.precipitation_sum = [0.1, 0.2, 0.3];
    data.daily.snowfall_sum = [1, 2, 3];
    const text = await forecast(fake(data), { granularity: 'daily', days: 3 });
    const snow = text.split('\n## ').slice(1).map(part => `${part.split('\n')[0]}: ${/snow[^\d]*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)[^\d\n]*snow/i.exec(part)?.slice(1).find(Boolean)}`);
    expect(snow.slice(0, 3)).toEqual(['Saturday, March 13: 1.0', 'Sunday, March 14: 2.0', 'Monday, March 15: 3.0']);
    expect(clockLines(text)).toEqual([LINE('Mar 14, 2027', AND_AFTER)]);
  });

  it('a polar day is found in the times of the source', async () => {
    // Longyearbyen keeps daylight from April to August. The source writes a day of sun as midnight to midnight.
    at('2027-10-29T10:00:00Z');
    const answer: OneOffset = { zone: 'Arctic/Longyearbyen', offsetSeconds: 7200, from: '2027-10-30', days: 3 };
    const data = body(answer);
    data.daily.sunrise = data.daily.time.map(d => `${d}T00:00`);
    data.daily.sunset = data.daily.time.map(d => `${d}T00:00`);
    const text = await forecast(fake(data), { granularity: 'daily', days: 3 });
    expect(text).not.toMatch(/\*\*Sun(rise|set):\*\*/);
    expect(clockLines(text)).toEqual([LINE('Oct 31, 2027', AND_AFTER)]);
  });

  it('the line stands after the header, as its own paragraph', async () => {
    at('2027-03-12T17:00:00Z');
    const text = await forecast(fake(daily(DENVER_SPRING)), { granularity: 'daily' });
    expect(text).toContain(`**Forecast Days:** 4\n\n${LINE('Mar 14, 2027', AND_AFTER)}\n\n## `);
    const cut = { ...daily({ ...DENVER_SPRING, from: '2027-03-13', days: 3 }), pastDaysDropped: 1 };
    const after = await forecast(fake(cut), { granularity: 'daily' });
    expect(after).toMatch(/before midnight local time[^\n]*\*\n\n\*The clocks change/);
  });

  it.each<[string, OneOffset, string]>([
    ['a range that ends the day before', { ...DENVER_SPRING, days: 2 }, '2027-03-12T17:00:00Z'],
    ['Denver in January', { ...DENVER_SPRING, from: '2027-01-10' }, '2027-01-10T17:00:00Z'],
    ['Delhi', { zone: 'Asia/Kolkata', offsetSeconds: 19800, from: '2027-03-12', days: 4 }, '2027-03-12T04:00:00Z']
  ])('no line: %s', async (_name, answer, now) => {
    at(now);
    expect(clockLines(await forecast(fake(daily(answer)), { granularity: 'daily', days: answer.days }))).toEqual([]);
  });

  it('no line for a day of the change that the model did not reach', async () => {
    at('2027-03-12T17:00:00Z');
    const data = daily({ ...DENVER_SPRING, days: 3 });
    data.daily.temperature_2m_max = [60, 60, null];
    data.daily.temperature_2m_min = [40, 40, null];
    expect(clockLines(await forecast(fake(data), { granularity: 'daily', days: 3 }))).toEqual([]);
  });

  it('no line in the hourly form, but one when that form has only days to show', async () => {
    at('2027-03-12T17:00:00Z');
    expect(clockLines(await forecast(fake(daily(DENVER_SPRING))))).toEqual([]);
    const onlyDays = { ...daily(DENVER_SPRING), hourly: undefined };
    expect(clockLines(await forecast(fake(onlyDays)))).toHaveLength(1);
  });

  it('no line and no moved sun for Vancouver on old zone data', async () => {
    pretendZoneData('2026a');
    at('2027-03-13T18:00:00Z');
    const answer: OneOffset = { zone: 'America/Vancouver', offsetSeconds: -25200, from: '2027-03-13', days: 2 };
    const text = await forecast(fake(daily(answer, ['2027-03-13T14:29Z', '2027-03-14T14:27Z'])), { granularity: 'daily', days: 2 });
    expect(clockLines(text)).toEqual([]);
    expect(sun(text, 'Sunrise')).toEqual(['7:29 AM', '7:27 AM']);
  });

  it('the summary has the line', async () => {
    at('2027-03-12T17:00:00Z');
    expect(clockLines(await summary(fake(daily(DENVER_SPRING)), { days: 4 }))).toEqual([LINE('Mar 14, 2027', AND_AFTER)]);
  });
});

describe('the comparison and the ensemble', () => {
  const answer: OneOffset = { ...DENVER_SPRING, from: '2027-03-13', days: 3 };
  /** Every model or member has the same highs, and none on the last `empty` days. */
  function service(names: string[], empty: number) {
    const data = body(answer);
    const highs = data.daily.time.map((_, i, all) => (i < all.length - empty ? 60 + i : null));
    data.daily = { time: data.daily.time, temperature_2m_max: highs };
    for (const name of names) data.daily[`temperature_2m_max_${name}`] = highs;
    return {
      getModelComparison: vi.fn().mockResolvedValue(data),
      getEnsembleSpread: vi.fn().mockResolvedValue(data),
      getWeatherDescription: (code: number) => `WX-${code}`
    };
  }
  const FORMS: [string, string[]][] = [
    ['compare_models', [...COMPARISON_MODELS]], ['ensemble_spread', ['member01', 'member02', 'member03', 'member04']]
  ];

  it.each(FORMS.flatMap(([flag, names]) => ['summary', 'standard', 'full'].map(detail => [flag, detail, names] as const)))(
    '%s at %s: the line, without the words on the sun', async (flag, detail, names) => {
      at('2027-03-13T17:00:00Z');
      const text = await forecast(service(names, 0), { granularity: 'daily', days: 3, detail, [flag]: true });
      expect(clockLines(text)).toEqual([LINE('Mar 14, 2027', AND_AFTER, false)]);
      expect(text.indexOf('The clocks change')).toBeLessThan(text.indexOf('Mar 13') === -1 ? text.length : text.indexOf('Mar 13'));
    });

  it.each(FORMS)('%s: only the days that it shows count', async (flag, names) => {
    at('2027-03-13T17:00:00Z');
    expect(clockLines(await forecast(service(names, 2), { granularity: 'daily', days: 3, [flag]: true }))).toEqual([]);
    expect(clockLines(await forecast(service(names, 1), { granularity: 'daily', days: 3, [flag]: true })))
      .toEqual([LINE('Mar 14, 2027', 'that day are', false)]);
  });
});

describe('the 15-minute table', () => {
  /** Eight quarters that start at the instant `start`. The stamp of each is its end, labelled in the full offset. The first two hours: dry, then 5 mm at `wet`. */
  function nowcast(zone: string, offsetSeconds: number, start: string, wet: number): unknown {
    const ms = Date.parse(start);
    const time = Array.from({ length: 8 }, (_, i) => fullOffsetLabel(new Date(ms + (i + 1) * 900_000).toISOString(), offsetSeconds));
    const response = {
      latitude: 39.74,
      longitude: -104.99,
      utc_offset_seconds: offsetSeconds,
      timezone: zone,
      minutely_15: {
        time,
        precipitation: time.map((_, i) => (i === wet ? 5 : 0)),
        precipitation_probability: time.map((_, i) => i * 10)
      }
    };
    return { getNowcast: vi.fn().mockResolvedValue({ status: 'covered', model: 'gfs_hrrr', response }) };
  }
  const minutely = (service: unknown): Promise<string> =>
    forecast(service, { granularity: 'minutely', source: undefined, days: undefined, detail: undefined });
  const table = (text: string): string[] => [...text.matchAll(/^\| (\d.*?) \| (.*) \|$/gm)].map(m => `${m[1]} ${m[2]}`);
  const zones = (text: string): string => /local time \((.*?)\)/.exec(text)?.[1] ?? '';
  const chances = (text: string): string => /not per quarter\):\*\* (.*)$/m.exec(text)?.[1] ?? '';

  it('spring: 1:45 AM is followed by 3:00 AM', async () => {
    at('2027-03-14T08:30:00Z');
    const text = await minutely(nowcast('America/Denver', -25200, '2027-03-14T08:30Z', 2));
    expect(table(text)).toEqual(['1:30 AM none', '1:45 AM none', '3:00 AM heavy', '3:15 AM none', '3:30 AM none', '3:45 AM none', '4:00 AM none', '4:15 AM none']);
    expect(zones(text)).toBe('MST, then MDT');
    expect(chances(text)).toBe('1:00 AM MST–3:00 AM MDT: 10% · 3:00 AM–4:00 AM: 50%');
  });

  it('autumn: 1:45 AM is followed by 1:00 AM', async () => {
    at('2027-11-07T07:30:00Z');
    const text = await minutely(nowcast('America/Denver', -21600, '2027-11-07T07:30Z', 2));
    expect(table(text).slice(0, 4)).toEqual(['1:30 AM none', '1:45 AM none', '1:00 AM heavy', '1:15 AM none']);
    expect(zones(text)).toBe('MDT, then MST');
    expect(chances(text)).toBe('1:00 AM MDT–1:00 AM MST: 10% · 1:00 AM–2:00 AM: 50%');
  });

  it('an ordinary day has one name, and a table that ends at the change names the clock of its last chance too', async () => {
    at('2027-03-14T07:00:00Z');
    const before = await minutely(nowcast('America/Denver', -25200, '2027-03-14T07:00Z', 0));
    expect([zones(before), table(before)[0], table(before)[7]]).toEqual(['MST, then MDT', '12:00 AM heavy', '1:45 AM none']);
    expect(chances(before)).toBe('12:00 AM–1:00 AM: 30% · 1:00 AM MST–3:00 AM MDT: 70%');
    const rowsOnly = await forecast(nowcast('America/Denver', -25200, '2027-03-14T07:00Z', 0), { granularity: 'minutely', source: undefined, days: undefined, detail: undefined, include_precipitation_probability: false });
    expect(zones(rowsOnly)).toBe('MST');
    at('2027-01-14T07:00:00Z');
    expect(zones(await minutely(nowcast('America/Denver', -25200, '2027-01-14T07:00Z', 0)))).toBe('MST');
  });

  it('a part-hour offset is taken off in full', async () => {
    at('2027-01-14T07:00:00Z');
    expect(table(await minutely(nowcast('Asia/Kolkata', 19800, '2027-01-14T07:00Z', 0)))[0]).toBe('12:30 PM heavy');
  });

  it('an offset that the zone does not have is the clock, and the answer names it', async () => {
    at('2027-01-14T07:00:00Z');
    const utc = await minutely(nowcast('America/Denver', 0, '2027-01-14T07:00Z', 0));
    expect([zones(utc), table(utc)[0], chances(utc)]).toEqual(['UTC+00:00', '7:00 AM heavy', '7:00 AM–8:00 AM: 30% · 8:00 AM–9:00 AM: 70%']);
    const delhi = await minutely(nowcast('America/Denver', 19800, '2027-01-14T07:00Z', 0));
    expect([zones(delhi), table(delhi)[0]]).toEqual(['UTC+05:30', '12:30 PM heavy']);
  });
});
