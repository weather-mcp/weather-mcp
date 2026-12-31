/**
 * An Open-Meteo answer whose time zone this Node does not know is still read on the clock of its place: current
 * conditions, the summary, marine, hourly, air quality, and the cut of a stored answer at midnight. The computer runs
 * in Tokyo, so a value read in its zone is wrong. Only `Date` is faked.
 *
 * The one name that a supported Node can lack is `America/Coyhaique` (UTC-3 all year). Its neighbour Santiago, the zone
 * that the library gives there, is at -4 in winter and changes its clock in April.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DateTime, IANAZone, Settings } from 'luxon';
import { CacheConfig } from '../../src/config/cache.js';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

type Fields = Record<string, unknown>;
const NONE = {} as never;
const NCEI = { isAvailable: () => false } as never;
const NOAA = { getStations: vi.fn().mockRejectedValue(new Error('not a US point')) } as never;
const COYHAIQUE = { latitude: -45.5712, longitude: -72.0685 };
const DELHI = { latitude: 28.61, longitude: 77.21 };
/** Of the open Pacific off Aysén. */
const COAST = { latitude: -45.4, longitude: -75.5 };
const MISSING = Symbol('no zone at all');
const UNREADABLE = ['Not/AZone', 'local', null, MISSING] as const;
const label = (zone: unknown): string => (zone === MISSING ? 'missing' : String(zone));

const at = (iso: string): void => void vi.setSystemTime(new Date(iso));
const answer = (zone: unknown, offset: number, more: Fields): Fields => ({
  ...COYHAIQUE, elevation: 300, utc_offset_seconds: offset, ...(zone === MISSING ? {} : { timezone: zone }), ...more
});
const hoursFrom = (date: string, days: number): string[] =>
  Array.from({ length: days * 24 }, (_, i) => new Date(Date.parse(`${date}T00:00Z`) + i * 3_600_000).toISOString().slice(0, 16));

const currentBody = (zone: unknown, time: string, offset = -10800, high = 65): Fields => answer(zone, offset, {
  current_units: { temperature_2m: '°F' }, current: { time, interval: 900, temperature_2m: 60 },
  daily: { time: [time.slice(0, 10)], temperature_2m_max: [high], temperature_2m_min: [50] }
});
/** The temperature of a row is its place in the answer. */
const hourlyBody = (zone: unknown, date: string, days: number, offset = -10800): Fields => {
  const time = hoursFrom(date, days);
  return answer(zone, offset, {
    daily: { time: [...new Set(time.map(t => t.slice(0, 10)))] }, hourly: { time, temperature_2m: time.map((_, i) => i) }
  });
};

const serviceOf = (body: Fields, more: Fields = {}) => ({
  getCurrentConditions: vi.fn().mockResolvedValue(body), getForecast: vi.fn().mockResolvedValue(body), getMarine: vi.fn().mockResolvedValue(body),
  getAirQuality: vi.fn().mockResolvedValue(body), getWeatherDescription: (code: number) => `WX-${code}`, ...more
}) as unknown as OpenMeteoService;

const plain = (result: Parameters<typeof textOf>[0]): string => textOf(result).replace(/[\u202F\u00A0]/g, ' ');
const current = async (service: OpenMeteoService, args: Fields = {}): Promise<string> =>
  plain(await handleGetCurrentConditions({ ...COYHAIQUE, source: 'openmeteo', ...args }, NOAA, service, NCEI, NONE, NONE));
const summary = async (service: OpenMeteoService, args: Fields = {}): Promise<string> =>
  plain(await handleGetWeatherSummary({ ...COYHAIQUE, source: 'openmeteo', include: ['current'], ...args }, NOAA, service, NCEI, NONE, NONE));
const hourly = async (service: OpenMeteoService, args: Fields = {}, thermal = false): Promise<string> =>
  plain(await handleGetForecast(
    { ...COYHAIQUE, source: 'openmeteo', granularity: 'hourly', days: 2, ...args }, NONE, service, NONE, NONE, NCEI,
    undefined, undefined, undefined, undefined, thermal
  ));
const marine = async (service: OpenMeteoService): Promise<string> =>
  plain(await handleGetMarineConditions({ ...COAST, forecast: true, forecast_days: 2 }, NOAA, service, NONE, NONE));
const air = async (service: OpenMeteoService): Promise<string> => plain(await handleGetAirQuality({ ...COYHAIQUE }, service, NONE, NONE));

const line = (text: string, name: string): string | undefined => text.match(new RegExp(`^\\*\\*${name}:\\*\\* (.*)$`, 'm'))?.[1];
/** `Dec 25, 2026, 2:00 PM | 14`: the heading of each hour and its temperature. */
const rows = (text: string): string[] => [...text.matchAll(/^## (.*)\n\*\*Temperature:\*\* (-?\d+)/gm)].map(m => `${m[1]} | ${m[2]}`);
const BROKEN = /Invalid|undefined|NaN|null|\(unavailable\)/;

/** A Node with zone data before 2025b. */
function refuseCoyhaique(): void {
  const known = IANAZone.isValidZone.bind(IANAZone);
  vi.spyOn(IANAZone, 'isValidZone').mockImplementation(zone => zone !== 'America/Coyhaique' && known(zone));
}

const originalZone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = 'Asia/Tokyo';
  Settings.resetCaches();
  // The switch took effect (G303): this midnight is 24 December in UTC.
  expect(DateTime.fromISO('2026-12-25T00:00').toUTC().day).toBe(24);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T17:20:00Z') }); // 14:20 in Coyhaique
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
  Settings.resetCaches();
});

describe.each(UNREADABLE.map(zone => ({ zone, name: label(zone) })))('an answer with the time zone $name', ({ zone }) => {
  it('current conditions, alone and in the summary, have the time of the place', async () => {
    const body = currentBody(zone, '2026-12-25T14:15');
    for (const text of [await current(serviceOf(body)), await summary(serviceOf(body)), await summary(serviceOf(body), { detail: 'standard' })]) {
      expect(line(text, 'Time')).toBe('Dec 25, 2026, 2:15 PM GMT-3');
      expect(text).not.toMatch(BROKEN);
    }
  });

  it('the hourly list starts at the running hour', async () => {
    const text = await hourly(serviceOf(hourlyBody(zone, '2026-12-25', 2)));
    expect(rows(text).slice(0, 2)).toEqual(['Dec 25, 2026, 2:00 PM | 14', 'Dec 25, 2026, 3:00 PM | 15']);
    expect(text).not.toMatch(BROKEN);
  });

  it('marine conditions answer, with their forecast', async () => {
    const text = await marine(serviceOf(answer(zone, -10800, {
      current: { time: '2026-12-25T14:00', interval: 3600, wave_height: 2 },
      daily: { time: ['2026-12-25', '2026-12-26'], wave_height_max: [2, 3] }
    })));
    expect(line(text, 'Modelled Values For')).toBe('Dec 25, 2026, 2:00 PM');
    expect(text).toContain('**Fri, Dec 25:**\n');
    expect(text).toContain('**Sat, Dec 26:**\n');
    expect(text).not.toMatch(BROKEN);
  });
});

it('an hour that is a date only, and a zone that Luxon reads as an offset, print as with a known name', async () => {
  const headings = async (zone: unknown): Promise<string[]> => {
    const body = hourlyBody(zone, '2026-12-25', 2);
    (body.hourly as { time: string[] }).time[15] = '2026-12-25';
    const result = await handleGetForecast(
      { ...COYHAIQUE, source: 'openmeteo', granularity: 'hourly', days: 2 }, NONE, serviceOf(body), NONE, NONE, NCEI
    );
    return textOf(result).match(/^## .*$/gm) ?? []; // with the spaces as they are (G188)
  };
  const known = await headings('America/Coyhaique');
  expect(known.length).toBeGreaterThan(20);
  for (const zone of ['Not/AZone', 'utc-3', 7]) expect(await headings(zone), String(zone)).toEqual(known);
});

describe('the time zone line', () => {
  const views: [string, (zone: unknown) => Promise<string>][] = [
    ['marine', zone => marine(serviceOf(answer(zone, -10800, {})))],
    ['air quality', zone => air(serviceOf(answer(zone, -10800, {})))],
    ['hourly', zone => hourly(serviceOf(hourlyBody(zone, '2026-12-25', 2)))]
  ];
  it.each(views)('%s: a name as it came, and the zone of the place where there is none', async (_view, text) => {
    for (const name of ['Not/AZone', 'local', 'America/Coyhaique']) expect(line(await text(name), 'Timezone')).toBe(name);
    const guess = line(await text(MISSING), 'Timezone');
    expect(guess).toMatch(/^(America\/|-03:00$)/);
    for (const none of [null, 7, ' ']) expect(line(await text(none), 'Timezone')).toBe(guess);
  });
});

describe('a Node that does not know America/Coyhaique', () => {
  beforeEach(refuseCoyhaique);

  it.each([
    ['December, when Santiago has the same clock', '2026-12-25', 'Dec 25, 2026'],
    ['July, when Santiago is an hour behind', '2026-07-10', 'Jul 10, 2026']
  ])('%s', async (_season, date, printed) => {
    at(`${date}T17:20:00Z`);
    const zone = 'America/Coyhaique';
    const now = serviceOf(currentBody(zone, `${date}T14:15`));
    expect(line(await current(now), 'Time')).toBe(`${printed}, 2:15 PM GMT-3`);
    expect(line(await summary(now), 'Time')).toBe(`${printed}, 2:15 PM GMT-3`);
    const text = await hourly(serviceOf(hourlyBody(zone, date, 2)));
    expect(rows(text)[0]).toBe(`${printed}, 2:00 PM | 14`);
    expect(line(text, 'Timezone')).toBe(zone);
  });

  it('does not change its clock in the night in which Santiago does', async () => {
    at('2027-04-03T15:10:00Z');
    const list = rows(await hourly(serviceOf(hourlyBody('America/Coyhaique', '2027-04-03', 2)), { detail: 'full' }));
    expect(list[0]).toBe('Apr 3, 2027, 12:00 PM | 12');
    expect(list).toHaveLength(36);
    // 02Z is 11 PM, and 03Z is midnight: Santiago has a second 11 PM then.
    expect(list.slice(11, 14)).toEqual(['Apr 3, 2027, 11:00 PM | 23', 'Apr 4, 2027, 12:00 AM | 24', 'Apr 4, 2027, 1:00 AM | 25']);
    expect(list.at(-1)).toBe('Apr 4, 2027, 11:00 PM | 47');
  });
});

it('the normals are those of the day of the place', async () => {
  at('2026-12-25T03:20:00Z'); // 0:20 on the 25th there
  const getClimateNormals = vi.fn().mockResolvedValue({ tempHigh: 75, tempLow: 50, precipitation: 0.1, source: 'Open-Meteo', month: 12, day: 25 });
  const text = await current(serviceOf(currentBody('Not/AZone', '2026-12-25T00:15'), { getClimateNormals }), { include_normals: true });
  expect(getClimateNormals.mock.calls[0].slice(2, 4)).toEqual([12, 25]);
  expect(text).toMatch(/Normal/);
});

it('a reading with an offset in its text has the normals of the day of the place, not of UTC or of this computer', async () => {
  at('2026-12-25T02:50:00Z'); // 11:50 PM on the 24th there
  const getClimateNormals = vi.fn().mockResolvedValue({ tempHigh: 75, tempLow: 50, precipitation: 0.1, source: 'Open-Meteo', month: 12, day: 24 });
  const text = await current(serviceOf(currentBody('Not/AZone', '2026-12-25T02:45:00Z'), { getClimateNormals }), { include_normals: true });
  expect(line(text, 'Time')).toBe('Dec 24, 2026, 11:45 PM GMT-3');
  expect(getClimateNormals.mock.calls[0].slice(2, 4)).toEqual([12, 24]);
});

it('marine: an hour that this computer skips in spring is still printed as it came', async () => {
  process.env.TZ = 'America/New_York';
  Settings.resetCaches();
  // The switch took effect (G303): 2:15 AM does not exist there on that day.
  expect(DateTime.fromISO('2027-03-14T02:15').hour).toBe(3);
  at('2027-03-14T05:20:00Z');
  const text = await marine(serviceOf(answer('local', -10800, {
    ...COAST, current: { time: '2027-03-14T02:15', interval: 900, wave_height: 2 },
    daily: { time: ['2027-03-14', '2027-03-15'], wave_height_max: [2, 3] }
  })));
  expect(line(text, 'Modelled Values For')).toBe('Mar 14, 2027, 2:15 AM');
  expect(line(text, 'Timezone')).toBe('local');
});

describe('Delhi, where the source gives its hours 30 minutes early', () => {
  const HOT = '2027-05-10T16:00';
  const thermalHours = (zone: unknown): Fields => {
    const time = hoursFrom('2027-05-10', 2);
    const list = (value: number, other: number): number[] => time.map(t => (t === HOT ? value : other));
    return answer(zone, 19800, {
      ...DELHI,
      hourly: {
        time, temperature_2m: list(104, 70), relative_humidity_2m: list(50, 50), wind_speed_10m: list(0, 0), is_day: list(1, 1), cloud_cover: list(0, 0)
      }
    });
  };

  it.each(['Asia/Kolkata', 'Not/AZone', 'local'])('the row and the heat line name the same half hour (%s)', async zone => {
    at('2027-05-10T04:00:00Z');
    const body: Fields = { ...hourlyBody(zone, '2027-05-10', 2, 19800), ...DELHI };
    Object.assign(body.daily as Fields, { temperature_2m_max: [104, 70], temperature_2m_min: [70, 60] });
    const text = await hourly(serviceOf(body, { getThermalStressHours: vi.fn().mockResolvedValue(thermalHours(zone)) }), DELHI, true);
    expect(rows(text)).toContain('May 10, 2027, 4:30 PM | 16');
    expect(rows(text)[0]).toBe('May 10, 2027, 9:30 AM | 9');
    expect(text.split('\n').filter(l => l.includes('🥵'))).toEqual([expect.stringContaining('around 4:30 PM')]);
  });
});

describe('a stored answer at midnight', () => {
  const enabled = CacheConfig.enabled;
  let service: OpenMeteoService;
  /** Answers in order; one request too many fails. `onAsk` runs while a request is on its way. */
  function stub(answers: Fields[], onAsk?: () => void) {
    service = new OpenMeteoService();
    const queue = [...answers];
    const get = vi.fn(async () => {
      onAsk?.();
      const next = queue.shift();
      if (!next) throw new Error('not stubbed');
      return { data: structuredClone(next) };
    });
    (service as unknown as { forecastClient: { get: typeof get } }).forecastClient.get = get;
    return get;
  }
  beforeEach(() => { (CacheConfig as { enabled: boolean }).enabled = true; });
  afterEach(() => { (CacheConfig as { enabled: boolean }).enabled = enabled; });

  // Midnight in Coyhaique is at 03:00Z. In July it is 11 PM in Santiago then.
  const BEFORE = '2026-07-11T02:55:00Z';
  const AFTER = '2026-07-11T03:05:00Z';
  const ZONE = 'America/Coyhaique';

  it('in Coyhaique the hourly list of one day is asked for again, and starts with today', async () => {
    refuseCoyhaique();
    const get = stub([hourlyBody(ZONE, '2026-07-10', 1), hourlyBody(ZONE, '2026-07-11', 1)]);
    at(BEFORE);
    expect(rows(await hourly(service, { days: 1 }))).toEqual(['Jul 10, 2026, 11:00 PM | 23']);
    at(AFTER);
    expect(rows(await hourly(service, { days: 1 }))[0]).toBe('Jul 11, 2026, 12:00 AM | 0');
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("today's range is not yesterday's, alone and in the summary", async () => {
    refuseCoyhaique();
    for (const read of [current, summary]) {
      const get = stub([currentBody(ZONE, '2026-07-10T23:45', -10800, 41), currentBody(ZONE, '2026-07-11T00:00', -10800, 42)]);
      at(BEFORE);
      expect(await read(service)).toContain('High 41°F');
      at(AFTER);
      const text = await read(service);
      expect(text).toContain('High 42°F');
      expect(text).not.toContain('High 41°F');
      expect(get).toHaveBeenCalledTimes(2);
    }
  });

  it('an answer that was on its way over midnight is served once and not stored', async () => {
    refuseCoyhaique();
    const get = stub([hourlyBody(ZONE, '2026-07-10', 1), hourlyBody(ZONE, '2026-07-11', 1)], () => at(AFTER));
    at(BEFORE);
    expect((await service.getForecast(COYHAIQUE.latitude, COYHAIQUE.longitude, 1, true)).daily?.time).toEqual(['2026-07-10']);
    expect((await service.getForecast(COYHAIQUE.latitude, COYHAIQUE.longitude, 1, true)).daily?.time).toEqual(['2026-07-11']);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('the offset is that of the arrival: a clock change since then does not end the day', async () => {
    // Santiago itself, with a name that nobody knows. At 03:00Z its clock goes from midnight back to 11 PM.
    const santiago = { latitude: -33.45, longitude: -70.66 };
    const get = stub([{ ...hourlyBody('Not/AZone', '2027-04-03', 2), ...santiago }]);
    const dates = async () => (await service.getForecast(santiago.latitude, santiago.longitude, 2, true)).daily?.time;
    at('2027-04-04T02:55:00Z');
    expect(await dates()).toEqual(['2027-04-03', '2027-04-04']);
    at('2027-04-04T03:05:00Z');
    expect(await dates()).toEqual(['2027-04-03', '2027-04-04']);
    at('2027-04-04T04:05:00Z');
    expect(await dates()).toEqual(['2027-04-04']);
    expect(get).toHaveBeenCalledTimes(1);
  });

  // The rows that a stored list shows before and after a clock change, as with the name of the zone.
  it.each([
    ['Santiago', 'America/Santiago', { latitude: -33.45, longitude: -70.66 }, -10800, '2027-04-03',
      '2027-04-04T02:55:00Z', /^Apr 3, 2027, 11:00 PM \S+ \| 23$/, '2027-04-04T03:05:00Z', /^Apr 3, 2027, 11:00 PM \S+ \| 24$/],
    ['Berlin in autumn', 'Europe/Berlin', { latitude: 52.52, longitude: 13.4 }, 7200, '2027-10-31',
      '2027-10-31T00:40:00Z', /^Oct 31, 2027, 2:00 AM \S+ \| 2$/, '2027-10-31T01:25:00Z', /^Oct 31, 2027, 2:00 AM GMT\+1 \| 3$/],
    ['Berlin in spring', 'Europe/Berlin', { latitude: 52.52, longitude: 13.4 }, 3600, '2027-03-28',
      '2027-03-28T00:40:00Z', /^Mar 28, 2027, 1:00 AM \| 1$/, '2027-03-28T01:25:00Z', /^Mar 28, 2027, 3:00 AM \| 2$/]
  ] as const)('%s: the hourly rows keep their clock over a change', async (_name, known, point, offset, date, before, first, after, second) => {
    const lists: string[][] = [];
    for (const zone of [known, 'Not/AZone', 'local']) {
      const get = stub([{ ...hourlyBody(zone, date, 2, offset), ...point }]);
      const read = async () => rows(await hourly(service, point));
      at(before);
      const early = await read();
      expect(early[0]).toMatch(first);
      at(after);
      const late = await read();
      expect(late[0]).toMatch(second);
      expect(get).toHaveBeenCalledTimes(1);
      lists.push([...early, ...late]);
    }
    expect(lists[1]).toEqual(lists[0]);
    expect(lists[2]).toEqual(lists[0]);
  });

  it('New York: the heat line, a stored answer of its own, keeps its hour over a change', async () => {
    const point = { latitude: 40.71, longitude: -74 };
    const heat: string[][] = [];
    for (const zone of ['America/New_York', 'Not/AZone']) {
      const time = hoursFrom('2026-11-01', 2);
      const list = (value: number, other: number): number[] => time.map((_, i) => (i === 16 ? value : other));
      const body: Fields = { ...hourlyBody(zone, '2026-11-01', 2, -14400), ...point };
      Object.assign(body.daily as Fields, { temperature_2m_max: [105, 65], temperature_2m_min: [65, 65] });
      const hours = answer(zone, -14400, {
        ...point,
        hourly: {
          time, temperature_2m: list(105, 65), relative_humidity_2m: list(55, 55), wind_speed_10m: list(0, 0), is_day: list(1, 1), cloud_cover: list(0, 0)
        }
      });
      const get = stub([body, hours]);
      for (const now of ['2026-11-01T05:55:00Z', '2026-11-01T06:05:00Z']) {
        at(now);
        const text = await hourly(service, point, true);
        expect(rows(text)).toContain('Nov 1, 2026, 3:00 PM | 16');
        heat.push(text.split('\n').filter(l => l.includes('🥵')));
      }
      expect(get).toHaveBeenCalledTimes(2);
    }
    expect(heat[0]).toEqual([expect.stringContaining('around 3:00 PM')]);
    for (const other of heat.slice(1)) expect(other).toEqual(heat[0]);
  });
});
