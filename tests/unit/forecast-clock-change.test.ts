/**
 * `get_forecast` on the clock of the place, where Open-Meteo gives a whole answer in one UTC offset. The temperature
 * of an hourly row is the UTC hour that it stands for, so a wrong label shows. Only `Date` is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { dailyDates, hourlyBlock, type OneOffset } from '../helpers/oneOffsetAnswer.js';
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
      'Jan 10, 2027, 5:30 PM | 12', 'Jan 10, 2027, 11:30 PM | 18'],
    ["St John's at 14:10", NEWFOUNDLAND, '2027-01-10T17:40:00Z', 'Jan 10, 2027, 2:30 PM | 18', 'Jan 10, 2027, 10:30 PM | 2'],
    // The first row of the source is 11:30 PM of the day before.
    ["St John's at 00:10", NEWFOUNDLAND, '2027-01-10T03:40:00Z', 'Jan 10, 2027, 12:30 AM | 4', 'Jan 10, 2027, 10:30 PM | 2']
  ])('%s', async (_name, answer, now, first, last) => {
    at(now);
    const list = rows(await forecast(fake(body(answer)), { days: 1 }));
    expect([list[0], list.at(-1)]).toEqual([first, last]);
  });

  it("St John's at 23:10, one day: nothing is left, and the day does not begin again", async () => {
    at('2027-01-11T02:40:00Z');
    const answer = body(NEWFOUNDLAND);
    answer.hourly.pressure_msl = answer.hourly.time.map(() => 1010);
    answer.hourly.snow_depth = answer.hourly.time.map(() => 1);
    answer.hourly_units = { snow_depth: 'm' };
    const text = await forecast(fake(answer), { days: 1 });
    expect(rows(text)).toEqual([]);
    expect(text).toContain('*The forecast model has no values that this list shows for this place and range.*');
    expect(text).not.toMatch(/Sea-Level Pressure|Snow and freezing level/);
    // With a second day the row of 11:30 PM is there.
    expect(rows(await forecast(fake(body({ ...NEWFOUNDLAND, days: 2 })), { days: 2 }))[0]).toBe('Jan 10, 2027, 11:30 PM | 3');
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

  it('in the second 1 AM hour the list still starts with the first', async () => {
    at('2027-11-07T08:20:00Z');
    const list = rows(await forecast(fake(body({ ...DENVER_AUTUMN, from: '2027-11-07', days: 2 })), { days: 2 }));
    expect(list.slice(0, 2)).toEqual(['Nov 7, 2027, 1:00 AM MDT | 7', 'Nov 7, 2027, 1:00 AM MST | 8']);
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
