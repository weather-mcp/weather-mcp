/**
 * Answers that take the place's zone, where this Node's zone data is older than the zone's rules, and at the
 * border places that the override boxes correct. The version of the zone data is replaced, `Date` is faked, and
 * the services are plain fakes: no HTTP.
 *
 * Vancouver stayed on UTC-7 after 1 November 2026 (zone data 2026e). Cuba stayed on UTC-4 in November 2026 and
 * changes next on 7 November 2027 (2026f), so Havana is an hour off on every Node up to 2026e.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { aggregateMetnoDaily } from '../../src/utils/metnoParse.js';
import { localDateOf, localHourOf, localMidnightsBetween } from '../../src/utils/pastDays.js';
import { formatInTimezone, guessTimezoneFromCoords, zoneNameFromCoords } from '../../src/utils/timezone.js';
import { archiveService, valueAt } from '../helpers/pastArchive.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const VANCOUVER = { latitude: 49.2827, longitude: -123.1207 };
const HAVANA = { latitude: 23.1136, longitude: -82.3666 };
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const SAINT_PIERRE = { latitude: 46.7811, longitude: -56.1764 };
const DANMARKSHAVN = { latitude: 76.7694, longitude: -18.6675 };

const versions = Object.getOwnPropertyDescriptor(process, 'versions') as PropertyDescriptor;
const withZoneData = (tz: string): void => {
  Object.defineProperty(process, 'versions', { ...versions, value: { ...process.versions, tz } });
};
/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
const norm = (s: string): string => s.replace(/[\u202F\u00A0]/g, ' ');
const at = (iso: string): number => Date.parse(iso);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  Object.defineProperty(process, 'versions', versions);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the zone of a coordinate', () => {
  it.each([
    ['Denver', DENVER, '2027-01-15T12:00Z', 'America/Denver'],
    ['Denver', DENVER, '2027-07-15T12:00Z', 'America/Denver'],
    ['Vancouver', VANCOUVER, '2027-01-15T12:00Z', '-07:00'],
    ['Vancouver', VANCOUVER, '2027-07-15T12:00Z', '-07:00'],
    ['Vancouver before the change', VANCOUVER, '2026-11-01T08:59Z', 'America/Vancouver'],
    ['Havana', HAVANA, '2027-01-15T12:00Z', '-04:00'],
    ['Havana', HAVANA, '2027-07-15T12:00Z', '-04:00'],
    // Node's old rule changes the clock here; the offset does not.
    ['Havana', HAVANA, '2027-03-14T09:30Z', '-04:00'],
    ['Havana', HAVANA, '2027-11-07T04:30Z', '-04:00'],
    ['Havana after the window', HAVANA, '2027-11-07T05:30Z', 'America/Havana'],
  ])('%s with old data (%o, %s)', (_name, place, now, zone) => {
    vi.setSystemTime(at(now));
    withZoneData('2026a');
    expect(guessTimezoneFromCoords(place.latitude, place.longitude)).toBe(zone);
    expect(zoneNameFromCoords(place.latitude, place.longitude)).toMatch(/^America\/(Denver|Vancouver|Havana)$/);
  });

  it('reads the version of the zone data at each call', () => {
    vi.setSystemTime(at('2027-01-15T12:00Z'));
    const vancouver = (): string => guessTimezoneFromCoords(VANCOUVER.latitude, VANCOUVER.longitude);
    withZoneData('2026a');
    expect(vancouver()).toBe('-07:00');
    withZoneData('2026e');
    expect(vancouver()).toBe('America/Vancouver');
    withZoneData('2026f');
    expect(guessTimezoneFromCoords(HAVANA.latitude, HAVANA.longitude)).toBe('America/Havana');
  });

  it.each([
    [39.7392, -104.9903, 'America/Denver'],
    [52.52, 13.405, 'Europe/Berlin'],
    [35.6762, 139.6503, 'Asia/Tokyo'],
    [-33.8688, 151.2093, 'Australia/Sydney'],
  ])('%d, %d is the plain name with every version', (lat, lon, zone) => {
    vi.setSystemTime(at('2027-01-15T12:00Z'));
    for (const version of ['2025b', '2026a', '2026e', '2026f']) {
      withZoneData(version);
      expect(guessTimezoneFromCoords(lat, lon)).toBe(zone);
    }
  });

  it('prints a time with the offset as its name', () => {
    vi.setSystemTime(at('2026-12-25T04:00Z'));
    withZoneData('2026a');
    const zone = guessTimezoneFromCoords(VANCOUVER.latitude, VANCOUVER.longitude);
    expect(norm(formatInTimezone('2026-12-25T04:00:00Z', zone, 'medium', '12h'))).toBe('Dec 24, 2026, 9:00 PM');
  });
});

describe('the clock of a zone that an answer names (pastDays)', () => {
  beforeEach(() => withZoneData('2026a'));

  it('the running hour in Vancouver is that of UTC-7, tested at the instant asked for', () => {
    vi.setSystemTime(at('2026-06-01T00:00Z')); // The clock of the computer must not matter.
    expect(localHourOf(at('2026-12-24T17:20Z'), 'America/Vancouver')).toBe('2026-12-24T10');
    expect(localHourOf(at('2026-10-31T17:20Z'), 'America/Vancouver')).toBe('2026-10-31T10');
    expect(localDateOf(at('2026-12-24T07:30Z'), 'America/Vancouver')).toBe('2026-12-24');
    expect(localHourOf(at('2026-07-24T17:20Z'), 'America/Denver')).toBe('2026-07-24T11');
  });

  it('a stored forecast for Havana loses its first day at 04:00Z', () => {
    const stored = at('2026-12-24T20:00Z');
    expect(localMidnightsBetween(stored, at('2026-12-25T03:59Z'), 'America/Havana')).toBe(0);
    expect(localMidnightsBetween(stored, at('2026-12-25T04:00Z'), 'America/Havana')).toBe(1);
  });

  it('a zone that cannot be read stays unreadable', () => {
    for (const zone of ['local', 'system', 'Not/AZone', '', undefined, null]) {
      expect(localHourOf(at('2026-12-24T17:20Z'), zone)).toBeUndefined();
    }
    expect(localDateOf(at('2026-12-24T17:20Z'), undefined)).toBeUndefined();
  });
});

describe('past weather', () => {
  const ask = async (archive: ReturnType<typeof archiveService>, now: string, args: Record<string, unknown>): Promise<string> => {
    vi.setSystemTime(at(now));
    const result = await handleGetHistoricalWeather({ units: 'metric', time_format: '12h', ...args }, NONE, archive.service, NONE, NONE);
    return norm(textOf(result));
  };
  const on = (start_date: string, end_date = start_date) => ({ start_date, end_date });

  it.each([
    ['Saint-Pierre', SAINT_PIERRE, -10800, '2026-12-25T03:10Z', '2026-12-25T02:59Z', 'America/Miquelon'],
    ['Danmarkshavn', DANMARKSHAVN, 0, '2026-12-25T00:30Z', undefined, 'America/Danmarkshavn'],
    ['Havana', HAVANA, -14400, '2026-12-25T04:20Z', '2026-12-25T03:59Z', '-04:00'],
  ])('%s: the new date is accepted from its own midnight, and not before', async (_name, place, offset, begun, before, zone) => {
    withZoneData('2026e');
    const text = await ask(archiveService(offset), begun, { ...place, ...on('2026-12-25') });
    expect(text).toContain('## Dec 25, 2026, 12:00 AM');
    if (before === undefined) return; // On UTC the general refusal of a future date comes first.
    const archive = archiveService(offset);
    await expect(ask(archive, before, { ...place, ...on('2026-12-25') })).rejects.toThrow(
      `Start date (2026-12-25) cannot be in the future. The current date at this location is 2026-12-24 (${zone}).`
    );
    expect(archive.request).not.toHaveBeenCalled();
  });

  /** The heading and temperature of each row. */
  const rows = (text: string): string[] =>
    [...text.matchAll(/^## (.+)\n- \*\*Temperature:\*\* (-?\d+)/gm)].map(m => `${m[1]} ${m[2]}`);

  it.each(['2026-12-24T18:00Z', '2027-07-15T18:00Z'])(
    'the fixed offset never chooses the request: Havana keeps the split of an older range (%s)', async now => {
      withZoneData('2026e');
      const archive = archiveService(-14400, 'America/Havana');
      // Cuba changed its clock on 8 March 2026: midnight on the 7th is 05:00Z, on the 9th 04:00Z.
      const text = await ask(archive, now, { ...HAVANA, ...on('2026-03-07', '2026-03-09') });
      expect(archive.zoneRequest).toHaveBeenCalledTimes(1);
      expect(archive.request.mock.calls[0][1].timezone).toBe('GMT');
      expect(rows(text)).toHaveLength(71);
      expect(rows(text)[0]).toBe(`Mar 7, 2026, 12:00 AM ${valueAt('2026-03-07T05:00Z')}`);
      expect(rows(text)).toContain(`Mar 9, 2026, 12:00 AM ${valueAt('2026-03-09T04:00Z')}`);
    }
  );

  describe('Havana inside the corrected time, 1 November 2026 to 7 November 2027', () => {
    beforeEach(() => withZoneData('2026e'));

    it.each([
      ['2026-11-02T04:20Z', '2026-11-01', '2026-11-02', 25, 'Nov 2, 2026, 12:00 AM', '2026-11-02T04:00Z', '12:20 AM'],
      ['2026-12-25T18:00Z', '2026-10-31', '2026-11-02', 72, 'Nov 2, 2026, 11:00 PM', '2026-11-03T03:00Z', undefined],
      ['2027-03-14T04:30Z', '2027-03-14', '2027-03-14', 1, 'Mar 14, 2027, 12:00 AM', '2027-03-14T04:00Z', '12:30 AM'],
      ['2027-07-15T18:00Z', '2027-03-13', '2027-03-14', 48, 'Mar 14, 2027, 11:00 PM', '2027-03-15T03:00Z', undefined],
    ])('at %s, %s to %s: no hour twice and none left out', async (now, start, end, count, last, instant, clock) => {
      const archive = archiveService(-14400, 'America/Havana');
      const text = await ask(archive, now, { ...HAVANA, ...on(start, end) });
      const all = rows(text);
      expect(all).toHaveLength(count);
      expect(new Set(all.map(row => row.replace(/ \d+$/, ''))).size).toBe(count);
      expect(all[count - 1]).toBe(`${last} ${valueAt(instant)}`);
      expect(text).not.toMatch(/^## .*GMT/m);
      if (clock) expect(text).toContain(`is not over at this location: it is ${clock} there`);
      else expect(text).not.toContain('is not over');
      expect(archive.zoneRequest).not.toHaveBeenCalled();
    });

    it('a range over the change of 8 March 2026 and the winter after it: today is read at UTC-4', async () => {
      const archive = archiveService(-14400, 'America/Havana');
      const text = await ask(archive, '2026-12-25T04:20Z', { ...HAVANA, ...on('2026-03-01', '2026-12-25') });
      expect(archive.request.mock.calls[0][1].timezone).toBe('GMT-5,GMT-4');
      expect(archive.request.mock.calls[0][1].start_date).toBe('2026-03-01,2026-03-08');
      expect(text).toContain('it is 12:20 AM there (America/Havana)');
      expect(text).toContain('## Dec 24, 2026\n');
      expect(text).toContain('Mar 8, 2026 (23 hours)');
      expect(text).not.toContain('Nov 1, 2026 (');
    });

    it('a day of that winter, asked for after its end: midnight is 04:00Z', async () => {
      const archive = archiveService(-18000, 'America/Havana');
      const text = await ask(archive, '2027-12-01T18:00Z', { ...HAVANA, ...on('2027-01-10') });
      expect(archive.request.mock.calls[0][1].timezone).toBe('GMT');
      expect(rows(text)).toHaveLength(24);
      expect(rows(text)[0]).toBe(`Jan 10, 2027, 12:00 AM ${valueAt('2027-01-10T04:00Z')}`);
    });

    it('the change at its end: midnight comes twice, and each names its offset', async () => {
      const archive = archiveService(-18000, 'America/Havana');
      const text = await ask(archive, '2027-12-01T18:00Z', { ...HAVANA, ...on('2027-11-07') });
      expect(rows(text)).toHaveLength(25);
      expect(rows(text)[0]).toMatch(new RegExp(`^Nov 7, 2027, 12:00 AM (GMT-4|CDT) ${valueAt('2027-11-07T04:00Z')}$`));
      expect(rows(text)[1]).toMatch(new RegExp(`^Nov 7, 2027, 12:00 AM (GMT-5|CST) ${valueAt('2027-11-07T05:00Z')}$`));
    });
  });

  it('Vancouver with old data keeps the request of today for a range before the change', async () => {
    withZoneData('2026a');
    const archive = archiveService(-25200, 'America/Vancouver');
    await ask(archive, '2026-12-24T18:00Z', { ...VANCOUVER, ...on('2026-01-05', '2026-01-06') });
    expect(archive.zoneRequest).not.toHaveBeenCalled();
    expect(archive.request.mock.calls[0][1].timezone).toBe('auto');
  });
});

describe('the forecast', () => {
  const service = (answer: Record<string, unknown>): unknown => ({
    getForecast: vi.fn().mockResolvedValue(answer),
    getWeatherDescription: (code: number) => `WX-${code}`,
  });
  const forecast = async (openMeteo: unknown, args: Record<string, unknown>, metno?: unknown): Promise<string> =>
    norm(textOf(await handleGetForecast(args, NONE, openMeteo as never, NONE, NONE, undefined, undefined, undefined, metno as never)));
  const hours = (date: string, days: number): string[] =>
    Array.from({ length: days * 24 }, (_, i) => new Date(at(`${date}T00:00Z`) + i * 3_600_000).toISOString().slice(0, 16));

  it('Vancouver, hourly at 10:20: starts at the running hour, and the header keeps the name of the source', async () => {
    withZoneData('2026a');
    vi.setSystemTime(at('2026-12-24T17:20Z'));
    const time = hours('2026-12-24', 1);
    const text = await forecast(
      service({ elevation: 10, timezone: 'America/Vancouver', utc_offset_seconds: -25200, daily: { time: ['2026-12-24'] }, hourly: { time, temperature_2m: time.map((_, i) => i) } }),
      { ...VANCOUVER, granularity: 'hourly', source: 'openmeteo', days: 1, detail: 'full' }
    );
    expect(text.match(/^## .*$/gm)?.[0]).toBe('## Dec 24, 2026, 10:00 AM');
    expect(/^\*\*Temperature:\*\* (-?\d+)/m.exec(text)?.[1]).toBe('10');
    expect(text).toContain('**Timezone:** America/Vancouver\n');
  });

  // Civil dawn and dusk at UTC-7 and UTC-4, from the sun's altitude of -6 degrees.
  it.each([
    ['Vancouver', VANCOUVER, 'America/Vancouver', '2026a', '8:29 AM'],
    ['Havana', HAVANA, 'America/Havana', '2026e', '7:43 AM'],
  ])('%s: twilight is on the clock of the sunrise beside it', async (_name, place, timezone, version, dawn) => {
    withZoneData(version);
    vi.setSystemTime(at('2026-12-26T18:00Z'));
    const text = await forecast(
      service({ elevation: 10, timezone, daily: { time: ['2026-12-26'], temperature_2m_max: [5], sunrise: ['2026-12-26T09:06'], sunset: ['2026-12-26T17:20'] } }),
      { ...place, source: 'openmeteo', days: 1, include_astronomy: true }
    );
    expect(text).toContain(`**Twilight:** Civil ${dawn} / `);
    expect(text).toContain(`**Timezone:** ${timezone}\n`);
    expect(text).toContain('## Saturday, December 26\n');
    expect(text).toContain('**Sunrise:** 9:06 AM\n');
    expect(text).toContain('**Next full moon:**');
  });

  it('the astronomy zone is taken for each day: Havana changes its clock on 7 November 2027', async () => {
    withZoneData('2026e');
    vi.setSystemTime(at('2027-11-06T18:00Z'));
    const text = await forecast(
      service({ elevation: 10, timezone: 'America/Havana', daily: { time: ['2027-11-06', '2027-11-07'], temperature_2m_max: [28, 28] } }),
      { ...HAVANA, source: 'openmeteo', days: 2, include_astronomy: true }
    );
    const dawns = [...text.matchAll(/Civil (\d+):(\d\d) AM/g)].map(m => Number(m[1]) * 60 + Number(m[2]));
    expect(dawns).toHaveLength(2);
    // One hour less on the second day, give or take a minute of the season.
    expect(Math.abs(dawns[0] - dawns[1] - 60)).toBeLessThanOrEqual(1);
  });

  // Old zone data thinks that these clocks skip an hour on 14 March 2027.
  it.each([
    ['Vancouver', VANCOUVER, 'America/Vancouver', '2026a', '2027-03-14T09:30Z', -25200, ['2:00 AM', '3:00 AM'], 2],
    ['Havana', HAVANA, 'America/Havana', '2026e', '2027-03-14T04:30Z', -14400, ['12:00 AM', '1:00 AM'], 0],
    // An offset that fits nowhere: the digits of the source stay.
    ['a rule that nobody knows', DENVER, 'America/Denver', '2026a', '2027-03-14T07:30Z', -18000, ['12:00 AM', '1:00 AM', '2:00 AM', '3:00 AM'], 0],
  ])('%s, hourly in the night of 14 March 2027: each hour once, with its own value', async (_name, place, timezone, version, now, offset, labels, first) => {
    withZoneData(version);
    vi.setSystemTime(at(now));
    const time = hours('2027-03-14', 1);
    const text = await forecast(
      service({ elevation: 10, timezone, utc_offset_seconds: offset, daily: { time: ['2027-03-14'] }, hourly: { time, temperature_2m: time.map((_, i) => i) } }),
      { ...place, granularity: 'hourly', source: 'openmeteo', days: 1, detail: 'full' }
    );
    const shown = [...text.matchAll(/^## (.+)\n\*\*Temperature:\*\* (-?\d+)/gm)].map(m => `${m[1]} ${m[2]}`);
    expect(shown.slice(0, labels.length)).toEqual(labels.map((label, i) => `Mar 14, 2027, ${label} ${first + i}`));
  });

  it.each([
    ['Vancouver', VANCOUVER, 'America/Vancouver', '2027-03-14T09:30Z', -25200],
    ['a rule that nobody knows', DENVER, 'America/Denver', '2027-03-14T07:30Z', -18000],
  ])('%s, 15-minute table in that night: the quarters go up', async (_name, place, timezone, now, offset) => {
    withZoneData('2026a');
    vi.setSystemTime(at(now));
    // The stamps are the ends of the quarters.
    const time = ['02:30', '02:45', '03:00', '03:15'].map(t => `2027-03-14T${t}`);
    const nowcast = {
      getNowcast: vi.fn().mockResolvedValue({
        status: 'covered',
        model: 'gfs_hrrr',
        response: { utc_offset_seconds: offset, timezone, minutely_15: { time, precipitation: [0, 0.1, 0, 0] } },
      }),
    };
    const text = await forecast(nowcast, { ...place, granularity: 'minutely' });
    expect(text.match(/^\| \d.*$/gm)).toEqual(['| 2:30 AM | light |', '| 2:45 AM | none |', '| 3:00 AM | none |']);
  });

  it('Vancouver, 15-minute table: the zone beside the times is the present one', async () => {
    withZoneData('2026a');
    vi.setSystemTime(at('2026-12-24T17:20Z'));
    const time = ['10:15', '10:30', '10:45', '11:00'].map(t => `2026-12-24T${t}`);
    const nowcast = {
      getNowcast: vi.fn().mockResolvedValue({
        status: 'covered',
        model: 'gfs_hrrr',
        response: { utc_offset_seconds: -25200, timezone: 'America/Vancouver', minutely_15: { time, precipitation: [0, 0.1, 0, 0] } },
      }),
    };
    const text = await forecast(nowcast, { ...VANCOUVER, granularity: 'minutely' });
    expect(text).toContain('local time (GMT-7)');
    expect(text).toContain('| 10:15 AM |');
  });

  it('Havana, MET Norway: the days begin at 04:00Z', async () => {
    withZoneData('2026e');
    vi.setSystemTime(at('2026-12-24T18:00Z'));
    // Hourly from 04:00Z on the 24th; the 25th begins at 04:00Z with the only warm hour.
    const start = at('2026-12-24T04:00Z');
    const timeseries = Array.from({ length: 73 }, (_, i) => ({
      time: new Date(start + i * 3_600_000).toISOString(),
      data: {
        instant: { details: { air_temperature: i === 24 ? 30 : 20 } },
        next_1_hours: { summary: { symbol_code: 'cloudy' }, details: { precipitation_amount: 0 } },
      },
    }));
    const metno = {
      getForecast: async (_lat: number, _lon: number, zone: string) =>
        aggregateMetnoDaily({ properties: { timeseries } } as Parameters<typeof aggregateMetnoDaily>[0], zone),
    };
    const down = { getForecast: vi.fn().mockRejectedValue(new ServiceUnavailableError('OpenMeteo')) };
    const text = await forecast(down, { ...HAVANA, days: 2, units: 'metric' }, metno);
    expect(text).toContain('**Timezone:** -04:00\n');
    const day = (label: string): string => text.slice(text.indexOf(`December ${label}`)).split('\n## ')[0];
    expect(day('24')).toContain('High 20');
    expect(day('25')).toContain('High 30');
  });
});

describe('air quality', () => {
  it('the forecast starts at the running hour in Vancouver', async () => {
    withZoneData('2026a');
    vi.setSystemTime(at('2026-12-24T17:20Z'));
    const time = Array.from({ length: 24 }, (_, h) => `2026-12-24T${String(h).padStart(2, '0')}:00`);
    const getAirQuality = vi.fn().mockResolvedValue({
      ...VANCOUVER,
      timezone: 'America/Vancouver',
      utc_offset_seconds: -25200,
      elevation: 10,
      current: { time: '2026-12-24T09:00', interval: 3600, us_aqi: 55, european_aqi: 40 },
      hourly: { time, us_aqi: time.map(() => 50) },
    });
    const text = textOf(await handleGetAirQuality({ ...VANCOUVER, forecast: true }, { getAirQuality } as never, NONE, NONE));
    expect(text).toContain('Forecast covers 14 hours');
  });
});

describe('current conditions', () => {
  const answer = (timezone: string, time: string, utc_offset_seconds: number): unknown => ({
    timezone,
    utc_offset_seconds,
    elevation: 10,
    current: { time, interval: 900, temperature_2m: 40, weather_code: 3 },
    daily: { time: [time.slice(0, 10)] },
  });
  const openMeteo = (body: unknown): unknown => ({
    getCurrentConditions: vi.fn().mockResolvedValue(body),
    getWeatherDescription: (code: number) => `WX-${code}`,
  });
  const ncei = { isAvailable: () => false } as never;
  const timeLine = (text: string): string | undefined => /^\*\*Time:\*\* (.+)$/m.exec(norm(text))?.[1];

  it.each([
    ['Vancouver', VANCOUVER, 'America/Vancouver', '2026a', -25200, 'GMT-7'],
    ['Havana', HAVANA, 'America/Havana', '2026e', -14400, 'GMT-4'],
  ])('%s, Open-Meteo: the label is the offset of the reading', async (_name, place, zone, version, offset, label) => {
    withZoneData(version);
    vi.setSystemTime(at('2026-12-24T17:20Z'));
    const service = openMeteo(answer(zone, '2026-12-24T10:00', offset));
    const args = { ...place, source: 'openmeteo' };
    expect(timeLine(textOf(await handleGetCurrentConditions(args, NONE, service as never, ncei, NONE, NONE)))).toBe(`Dec 24, 2026, 10:00 AM ${label}`);
    const summary = await handleGetWeatherSummary({ ...args, include: ['current'] }, NONE, service as never, ncei, NONE, NONE);
    expect(timeLine(textOf(summary))).toBe(`Dec 24, 2026, 10:00 AM ${label}`);
  });

  it('Vancouver, METAR: the hour and its label are the present ones', async () => {
    withZoneData('2026a');
    vi.setSystemTime(at('2026-12-24T17:20Z'));
    const metar = {
      icaoId: 'CYVR', name: 'Vancouver Intl', lat: 49.19, lon: -123.18, elev: 4, metarType: 'METAR',
      obsTime: at('2026-12-24T17:00Z') / 1000, reportTime: '2026-12-24T17:00:00Z', receiptTime: '2026-12-24T17:02:00Z',
      rawOb: 'METAR CYVR 241700Z 09005KT 15SM BKN040 05/03 A2990', temp: 5, dewp: 3, wdir: 90, wspd: 5, altim: 1012, visib: 15,
      clouds: [{ cover: 'BKN', base: 4000 }],
    };
    const aviation = { getMetarsInBoundingBox: vi.fn().mockResolvedValue([metar]) };
    const text = norm(textOf(await handleGetCurrentConditions(
      { ...VANCOUVER, source: 'metar' }, NONE, openMeteo({}) as never, ncei, NONE, NONE, undefined, aviation as never
    )));
    expect(/^\*\*Observed:\*\* (.+)$/m.exec(text)?.[1]).toBe('Dec 24, 2026, 10:00 AM GMT-7 (20 minutes ago)');
  });
});
