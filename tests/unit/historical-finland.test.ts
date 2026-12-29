/**
 * The Finnish station section inside `get_historical_weather`: its text, where it lands in the answer, who is asked, and
 * what a failure or a point elsewhere leaves unchanged.
 *
 * Real handler, real parsers over the recordings of 2026-12-29 and over bodies that say that they are made, faked
 * service. The baseline of each comparison is the call without the new service.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { FmiDailyService } from '../../src/services/fmiDaily.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { SmhiService } from '../../src/services/smhi.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { fmiDaysParser, fmiNationalParser, type FmiDailyStation, type FmiDay, type FmiNationalDay } from '../../src/utils/fmiDaily.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';
import { helsinkiDecember, helsinkiJune1995, kaisaniemi1944, nationalDay } from '../helpers/fmiDailyFixture.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-29T12:30:00Z');
const HEADING = '## Measured by FMI stations (Finland)';

interface Place {
  latitude: number;
  longitude: number;
  elevationM: number | null;
}
/** North-west of the airport's station, so that a swapped latitude and longitude shows (G269). */
const VANTAA: Place = { latitude: 60.34, longitude: 24.9, elevationM: 45 };
const HELSINKI: Place = { latitude: 60.1699, longitude: 24.9384, elevationM: 15 };
const IVALO: Place = { latitude: 68.6594, longitude: 27.5389, elevationM: 125 };
const HAPARANDA: Place = { latitude: 65.8355, longitude: 24.1368, elevationM: 10 };

interface Range {
  start_date: string;
  end_date: string;
}
const DECEMBER: Range = { start_date: '2026-12-19', end_date: '2026-12-27' };
const JUNE: Range = { start_date: '1995-06-01', end_date: '1995-06-10' };
const NEW_YEAR: Range = { start_date: '1944-12-25', end_date: '1945-01-10' };

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

type Days = Map<string, FmiDay[]>;

const recorded = {
  december: (): Days =>
    fmiDaysParser({ stationIds: ['100968', '100971', '100996', '101004', '105392', '852678', '874863'], startDate: '2026-12-19', endDate: '2026-12-28' })(helsinkiDecember()),
  june: (): Days => fmiDaysParser({ stationIds: ['100968', '100971', '100976'], startDate: '1995-06-01', endDate: '1995-06-10' })(helsinkiJune1995()),
  newYear: (): Days => fmiDaysParser({ stationIds: ['100971'], startDate: '1944-12-25', endDate: '1945-01-10' })(kaisaniemi1944())
};
const nationalOf = (stations: FmiDailyStation[]): FmiNationalDay => ({ day: 0, stations, withTemperature: 187, withAmount: 171 });
/** A list from the last day of some values: what the national day of that time would say of these stations. */
const listOf = (days: Days): FmiNationalDay =>
  nationalOf([...days].flatMap(([stationId, own]) => {
    const { name, latitude, longitude, elevationM } = own.at(-1)!;
    return elevationM === undefined ? [] : [{
      stationId, name, latitude, longitude, elevationM,
      hasTemperature: own.some(({ high }) => high !== null), hasAmount: own.some(({ precipMm }) => precipMm !== null)
    }];
  }));

interface Fake {
  calls: string[];
  service: FmiDailyService;
}
/** Answers as FMI does: the stations asked for that have data, in the range asked for. */
function finnish(values: () => Days = recorded.december, national: () => FmiNationalDay = () => fmiNationalParser('2026-12-26')(nationalDay())): Fake {
  const calls: string[] = [];
  const service = {
    getStations: async (date: string) => {
      calls.push(`stations ${date}`);
      return national();
    },
    getDays: async (ids: string[], startDate: string, endDate: string) => {
      calls.push(`days ${[...ids].sort().join(',')} ${startDate} ${endDate}`);
      return new Map(
        [...values()]
          .filter(([id]) => ids.includes(id))
          .map(([id, days]) => [id, days.filter(({ date }) => date >= startDate && date <= endDate)])
      );
    }
  } as unknown as FmiDailyService;
  return { calls, service };
}

/** MADE days of one station, the same values on each day of a range. */
function madeDays(stationId: string, from: string, to: string, over: (date: string) => Partial<FmiDay> = () => ({})): [string, FmiDay[]] {
  return [stationId, expectedDates(from, to).map((date) => ({
    date, high: 5, low: 1, precipMm: 1, trace: false, name: `Made ${stationId}`, latitude: 60.3, longitude: 24.95, elevationM: 40, ...over(date)
  }))];
}

/** A failure the service logged, as each request failure of the real one is. */
function loggedFailure(): Promise<never> {
  const error = new Error('request timed out');
  markLogged(error);
  return Promise.reject(error);
}

/** The model answer. A null elevation leaves the key out. */
function modelAnswer(place: Place, startDate: string, endDate: string, useHourly: boolean): OpenMeteoHistoricalResponse {
  const dates = expectedDates(startDate, endDate);
  const base = {
    latitude: place.latitude, longitude: place.longitude, generationtime_ms: 0.1, utc_offset_seconds: 0,
    timezone: 'UTC', timezone_abbreviation: 'UTC', ...(place.elevationM === null ? {} : { elevation: place.elevationM })
  };
  if (!useHourly) {
    return { ...base, daily: { time: dates, temperature_2m_max: dates.map(() => 6), temperature_2m_min: dates.map(() => 1) } } as OpenMeteoHistoricalResponse;
  }
  const time = dates.flatMap((date) => Array.from({ length: 24 }, (_, hour) => `${date}T${String(hour).padStart(2, '0')}:00`));
  return { ...base, hourly: { time, temperature_2m: time.map(() => 4) } } as OpenMeteoHistoricalResponse;
}

type Result = Awaited<ReturnType<typeof handleGetHistoricalWeather>>;
interface RunOptions {
  service?: FmiDailyService;
  swedish?: SmhiService;
  units?: 'metric' | 'imperial';
  /** A saved place with this code. Absent: bare coordinates. */
  savedCode?: unknown;
  /** Default: every point is in this country. */
  country?: string;
  nominatim?: NominatimService;
  main?: () => Promise<OpenMeteoHistoricalResponse>;
}

function run(place: Place, range: Range, options: RunOptions = {}): Promise<Result> {
  const { service, swedish, units = 'metric', country = 'fi', nominatim, main } = options;
  const store = {
    get: () => ({ name: 'Saved', latitude: place.latitude, longitude: place.longitude, country_code: options.savedCode })
  } as unknown as LocationStore;
  const where = 'savedCode' in options ? { location_name: 'saved' } : { latitude: place.latitude, longitude: place.longitude };
  const openMeteo = {
    getHistoricalWeather: async (_lat: number, _lon: number, start: string, end: string, hourly: boolean) =>
      main ? await main() : modelAnswer(place, start, end, hourly),
    getArchiveZone: async (latitude: number, longitude: number) => guessTimezoneFromCoords(latitude, longitude),
    getWeatherDescription: () => 'WX'
  } as unknown as OpenMeteoService;
  return handleGetHistoricalWeather(
    { units, ...where, ...range },
    {} as NOAAService,
    openMeteo,
    store,
    {} as GeocodingService,
    undefined, undefined,
    swedish,
    nominatim ?? nominatimWithMock(async () => country).service,
    undefined, undefined, undefined, undefined, undefined, undefined,
    service
  );
}

function textOf(result: Result): string {
  expect(result.content).toHaveLength(1);
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

/** The section alone. What stands above it must be the answer without the new service, byte for byte. */
async function sectionOf(place: Place, range: Range, fake: Fake, options: RunOptions = {}): Promise<string> {
  const text = textOf(await run(place, range, { ...options, service: fake.service }));
  const without = textOf(await run(place, range, options));
  const at = text.indexOf(HEADING);
  if (at < 0) {
    expect(text).toBe(without);
    return '';
  }
  expect(text.slice(0, at)).toBe(without);
  return text.slice(at);
}
const rowsOf = (section: string): string[] => section.match(/^\| \d{4}.*/gm) ?? [];
const amountsOf = (section: string): Array<string | undefined> => rowsOf(section).map((row) => row.split(' | ').at(-1)?.replace(' |', ''));
const OLD_MARKS =
  '*FMI explains its marks for a day with no precipitation and for a trace on its present data. This server could not check them for dates before 1 July 1958.*';

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// The text
// ---------------------------------------------------------------------------

describe('the text', () => {
  it('near Vantaa airport, 19 to 27 December 2026, metric', async () => {
    const fake = finnish();
    expect(await sectionOf(VANTAA, DECEMBER, fake)).toBe(`## Measured by FMI stations (Finland)

*High, low and precipitation: Helsinki-Vantaa lentoasema, 4.2 km from the point, elevation 52m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-19 | 3°C | 0°C | 7.2 mm |
| 2026-12-20 | 3°C | 2°C | 2.3 mm |
| 2026-12-21 | 5°C | 2°C | 3.0 mm |
| 2026-12-22 | 6°C | 2°C | 0.1 mm |
| 2026-12-23 | 4°C | 2°C | 3.9 mm |
| 2026-12-24 | 4°C | -1°C | 0.8 mm |
| 2026-12-25 | 4°C | 3°C | 3.8 mm |
| 2026-12-26 | 6°C | 3°C | 3.2 mm |
| 2026-12-27 | 7°C | 3°C | 8.9 mm |

**Totals:** precipitation 33.2 mm · warmest high 7°C (Dec 27) · coldest low -1°C (Dec 24)

*High and low cover 18:00 UTC on the day before to 18:00 UTC on the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Finnish Meteorological Institute, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*`);
    expect(fake.calls[0]).toBe('stations 2026-12-27');
    expect(fake.calls[1]).toBe('stations 2026-12-28');
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[2]).toMatch(/^days (\d{6},){3,7}\d{6} 2026-12-19 2026-12-27$/);
  });

  it('the same in imperial units, each value and the total converted once', async () => {
    const section = await sectionOf(VANTAA, DECEMBER, finnish(), { units: 'imperial' });
    expect(section).toContain('2.6 mi from the point, elevation 171ft.');
    expect(rowsOf(section).slice(0, 4)).toEqual([
      '| 2026-12-19 | 37°F | 32°F | 0.28 in |', '| 2026-12-20 | 38°F | 35°F | 0.09 in |',
      '| 2026-12-21 | 40°F | 36°F | 0.12 in |', '| 2026-12-22 | 42°F | 35°F | <0.01 in |'
    ]);
    expect(section).toContain('**Totals:** precipitation 1.31 in · warmest high 44°F (Dec 27) · coldest low 30°F (Dec 24)');
  });

  it('1 to 10 June 1995: dry days are 0.0 mm, the 7th is a trace, and no note on old marks', async () => {
    const section = await sectionOf(VANTAA, JUNE, finnish(recorded.june, () => listOf(recorded.june())));
    expect(rowsOf(section)[0]).toBe('| 1995-06-01 | 26°C | 15°C | 0.0 mm |');
    expect(amountsOf(section)).toEqual(['0.0 mm', '0.0 mm', '0.0 mm', '0.2 mm', '2.7 mm', '0.0 mm', 'trace', '1.0 mm', '0.0 mm', '0.6 mm']);
    expect(section).toContain('**Totals:** precipitation 4.5 mm · ');
    expect(section).toContain('These are not local calendar days.*\n\n*trace: less than 0.1 mm.*\n\n*The figures above');
    expect(section).not.toContain('marks');
  });

  it('New Year 1945 in Helsinki: two dry days, five with a trace, the place of that year and the note on old marks', async () => {
    const section = await sectionOf(HELSINKI, NEW_YEAR, finnish(recorded.newYear, () => listOf(recorded.newYear())));
    expect(section).toContain('*High, low and precipitation: Helsinki Kaisaniemi, 0.6 km from the point, elevation 9m.*');
    expect(amountsOf(section)).toEqual([
      '1.2 mm', 'trace', 'trace', 'trace', 'trace', '2.5 mm', '0.0 mm', '0.6 mm', '0.3 mm', '2.5 mm', '1.6 mm', '3.1 mm', '0.0 mm',
      'trace', '13.7 mm', '0.4 mm', '1.8 mm'
    ]);
    expect(section).toContain(`*trace: less than 0.1 mm.*\n\n${OLD_MARKS}\n\n*The figures above`);
  });

  it('the note on old marks stands exactly when a 0 or a trace from before 1 July 1958 is in the section', async () => {
    const of = (range: Range, over: (date: string) => Partial<FmiDay>): Promise<string> => {
      const days = (): Days => new Map([madeDays('100001', range.start_date, range.end_date, over)]);
      return sectionOf(VANTAA, range, finnish(days, () => listOf(days())));
    };
    const edge: Range = { start_date: '1958-06-29', end_date: '1958-07-03' };
    const only = (day: string, value: Partial<FmiDay>) => (date: string): Partial<FmiDay> => (date === day ? value : {});
    expect(await of(edge, () => ({}))).not.toContain('marks');
    expect(await of(edge, only('1958-06-30', { precipMm: 0 }))).toContain(OLD_MARKS);
    expect(await of(edge, only('1958-06-30', { precipMm: 0, trace: true }))).toContain(OLD_MARKS);
    expect(await of(edge, only('1958-07-01', { precipMm: 0 }))).not.toContain('marks');
    // A range with no table has the zeros in its total.
    const year: Range = { start_date: '1950-01-01', end_date: '1950-12-31' };
    const long = await of(year, only('1950-03-01', { precipMm: 0 }));
    expect(rowsOf(long)).toEqual([]);
    expect(long).toContain(OLD_MARKS);
  });

  it('a station with no amounts gives high and low, and the next one the precipitation: both are named', async () => {
    // Harmaja, on an island, has a thermometer and no rain gauge.
    const section = await sectionOf({ latitude: 60.11, longitude: 24.96, elevationM: 5 }, DECEMBER, finnish());
    expect(section).toMatch(/\*High and low: Helsinki Harmaja, 1\.\d km from the point, elevation 6m\. Precipitation: Helsinki Kaisaniemi, 7\.\d km from the point, elevation 9m\.\*/);
  });

  it('Ivalo has no precipitation: no column and no sentence of it', async () => {
    const national = (): FmiNationalDay => fmiNationalParser('2026-12-26')(nationalDay());
    const near = national().stations.filter(({ latitude, longitude }) => calculateDistance(IVALO.latitude, IVALO.longitude, latitude, longitude) <= 25);
    const ids = near.filter(({ hasTemperature }) => hasTemperature).map(({ stationId }) => stationId);
    expect(ids.length).toBeGreaterThan(0);
    expect(near.some(({ hasTemperature, hasAmount }) => hasTemperature && hasAmount)).toBe(false);
    const days = (): Days => new Map(near.map((station) => madeDays(station.stationId, '2026-12-19', '2026-12-27', () => ({ ...station, precipMm: null }))));
    const section = await sectionOf(IVALO, DECEMBER, finnish(days, national));
    expect(section).toContain('| Date | High | Low |\n');
    expect(section).toContain('*High and low cover 18:00 UTC on the day before to 18:00 UTC on the date. These are not local calendar days.*');
    expect(section.toLowerCase()).not.toContain('precip');
  });
});

// ---------------------------------------------------------------------------
// Stations and days
// ---------------------------------------------------------------------------

describe('stations', () => {
  const RANGE: Range = { start_date: '2026-12-01', end_date: '2026-12-10' };
  const near = (stationId: string, km: number, over: Partial<FmiDailyStation> = {}): FmiDailyStation => ({
    stationId, name: `Made ${stationId}`, latitude: VANTAA.latitude + km / 111.2, longitude: VANTAA.longitude,
    elevationM: 40, hasTemperature: true, hasAmount: true, ...over
  });
  const at = (km: number): Partial<FmiDay> => ({ latitude: VANTAA.latitude + km / 111.2, longitude: VANTAA.longitude });

  it('a move inside the range has its line, and the last place counts', async () => {
    const days = (): Days => new Map([madeDays('1001', '2026-12-01', '2026-12-10', (date) => at(date < '2026-12-05' ? 3 : 4))]);
    const section = await sectionOf(VANTAA, RANGE, finnish(days, () => nationalOf([near('1001', 4)])));
    expect(section).toContain('Made 1001, 4.0 km from the point');
    expect(section).toContain('*Moved during this range: Made 1001. The distance is for its last place.*');
    const still = (): Days => new Map([madeDays('1001', '2026-12-01', '2026-12-10', (date) => at(date < '2026-12-05' ? 3.6 : 4))]);
    expect(await sectionOf(VANTAA, RANGE, finnish(still, () => nationalOf([near('1001', 4)])))).not.toContain('Moved');
  });

  it('a station whose last place is out of reach, too high or without a height gives way to the next', async () => {
    for (const last of [at(26), { elevationM: 246 }, { elevationM: undefined }]) {
      const days = (): Days => new Map([
        madeDays('1001', '2026-12-01', '2026-12-10', (date) => (date === '2026-12-10' ? { ...at(3), ...last } : at(3))),
        madeDays('1002', '2026-12-01', '2026-12-10', () => at(9))
      ]);
      const section = await sectionOf(VANTAA, RANGE, finnish(days, () => nationalOf([near('1001', 3), near('1002', 9)])));
      expect(section).toContain('*High, low and precipitation: Made 1002, 9.0 km');
    }
  });

  it('a nearest station that measures only rain is not asked for: its mark for a dry day also stands on wet ones', async () => {
    const fake = finnish(
      () => new Map([madeDays('1002', '2026-12-01', '2026-12-10', () => at(9))]),
      () => nationalOf([near('1001', 1, { hasTemperature: false }), near('1002', 9)])
    );
    expect(await sectionOf(VANTAA, RANGE, fake)).toContain('Made 1002, 9.0 km');
    expect(fake.calls.at(-1)).toBe('days 1002 2026-12-01 2026-12-10');
    const alone = finnish(() => new Map(), () => nationalOf([near('1001', 1, { hasTemperature: false })]));
    expect(await sectionOf(VANTAA, RANGE, alone)).toBe('');
    expect(alone.calls).toEqual(['stations 2026-12-10']);
  });

  it('a station that the newest national day lacks is not asked for: FMI refuses the whole request for it', async () => {
    const days = (): Days => new Map([madeDays('1002', '2026-12-01', '2026-12-10', () => at(9))]);
    const fake = finnish(days);
    fake.service.getStations = async (date) => {
      fake.calls.push(`stations ${date}`);
      return nationalOf(date === '2026-12-10' ? [near('1001', 1), near('1002', 9)] : [near('1002', 9), near('1003', 2)]);
    };
    expect(await sectionOf(VANTAA, RANGE, fake)).toContain('Made 1002, 9.0 km');
    expect(fake.calls).toEqual(['stations 2026-12-10', 'stations 2026-12-28', 'days 1002 2026-12-01 2026-12-10']);
    // With that day not read, nothing is asked for.
    const failing = finnish(days);
    failing.service.getStations = (date) => (date === '2026-12-10' ? Promise.resolve(nationalOf([near('1002', 9)])) : loggedFailure());
    expect(await sectionOf(VANTAA, RANGE, failing)).toBe('');
    expect(failing.calls).toEqual([]);
  });

  it('a range that ends on the newest due day reads one national day', async () => {
    const fake = finnish();
    await sectionOf(VANTAA, { start_date: '2026-12-20', end_date: '2026-12-28' }, fake);
    expect(fake.calls.map((call) => call.split(' ')[0])).toEqual(['stations', 'days']);
  });

  it('asks for four stations of each product, and for no fifth when all four have too few days', async () => {
    const list = [1, 2, 3, 4, 5].map((n) => near(`100${n}`, n));
    const days = (): Days => new Map(list.map(({ stationId }, index) =>
      madeDays(stationId, '2026-12-01', index < 4 ? '2026-12-07' : '2026-12-10', () => at(index + 1))));
    const fake = finnish(days, () => nationalOf(list));
    expect(await sectionOf(VANTAA, RANGE, fake)).toBe('');
    expect(fake.calls.at(-1)).toBe('days 1001,1002,1003,1004 2026-12-01 2026-12-10');
    // Eight of ten days are enough.
    const enough = (): Days => new Map([madeDays('1001', '2026-12-01', '2026-12-08', () => at(1))]);
    expect(await sectionOf(VANTAA, RANGE, finnish(enough, () => nationalOf(list)))).toContain('over 8 of 10 days');
  });

  it('a station 201 m from the elevation in the main answer is not asked for, and none left means no second request', async () => {
    const fake = finnish(() => new Map(), () => nationalOf([near('1001', 1, { elevationM: 246 })]));
    expect(await sectionOf(VANTAA, RANGE, fake)).toBe('');
    expect(fake.calls).toEqual(['stations 2026-12-10', 'stations 2026-12-28']);
  });
});

describe('yesterday', () => {
  const at = (time: string): void => void vi.setSystemTime(new Date(`2026-12-29T${time}Z`));
  const FEW: Range = { start_date: '2026-12-26', end_date: '2026-12-28' };
  const ONE: Range = { start_date: '2026-12-28', end_date: '2026-12-28' };

  it('its missing amount does not count at 11:59 UTC, and does at 12:00 UTC', async () => {
    at('11:59:59');
    const early = await sectionOf(VANTAA, FEW, finnish());
    expect(amountsOf(early)).toEqual(['3.2 mm', '8.9 mm', 'no value']);
    at('12:00:00');
    const late = await sectionOf(VANTAA, FEW, finnish());
    expect(late).toContain('| Date | High | Low |\n');
    expect(late.toLowerCase()).not.toContain('precip');
  });

  it('is shown as soon as it is there, and is never the national day before 12:00 UTC', async () => {
    at('07:00:00');
    const withAmount = (): Days => new Map([...recorded.december()].map(([id, days]) => [id, days.map((day) => (day.date === '2026-12-28' ? { ...day, precipMm: 1.7 } : day))]));
    const fake = finnish(withAmount);
    const section = await sectionOf(VANTAA, ONE, fake);
    expect(rowsOf(section)).toEqual(['| 2026-12-28 | 5°C | 2°C | 1.7 mm |']);
    expect(fake.calls[0]).toBe('stations 2026-12-27');
    expect(fake.calls.at(-1)).toMatch(/ 2026-12-28 2026-12-28$/);
    at('12:00:00');
    const later = finnish(withAmount);
    await sectionOf(VANTAA, ONE, later);
    expect(later.calls[0]).toBe('stations 2026-12-28');
  });

  it('a range that ends today is read through yesterday', async () => {
    const fake = finnish();
    const section = await sectionOf(VANTAA, { start_date: '2026-12-20', end_date: '2026-12-29' }, fake);
    expect(rowsOf(section).at(-1)).toBe('| 2026-12-28 | 5°C | 2°C | no value |');
    expect(fake.calls.at(-1)).toMatch(/ 2026-12-20 2026-12-28$/);
  });
});

// ---------------------------------------------------------------------------
// Failures and other places
// ---------------------------------------------------------------------------

describe('failures', () => {
  const failing = (part: 'getStations' | 'getDays'): Fake => {
    const fake = finnish();
    (fake.service as unknown as Record<string, unknown>)[part] = () => loggedFailure();
    return fake;
  };

  it('a failed list or a failed answer leaves the answer as it was, with no line of its own', async () => {
    expect(await sectionOf(VANTAA, DECEMBER, failing('getStations'))).toBe('');
    expect(await sectionOf(VANTAA, DECEMBER, failing('getDays'))).toBe('');
    expect(warn).not.toHaveBeenCalled();
  });

  it('a failure that nobody logged has one line with no place in it', async () => {
    const fake = finnish();
    fake.service.getDays = () => Promise.reject(new TypeError('60.34 100968'));
    expect(await sectionOf(VANTAA, DECEMBER, fake)).toBe('');
    expect(warn.mock.calls).toEqual([['Finnish station history section omitted', { service: 'FMI', reason: 'section', errorClass: 'TypeError' }]]);
  });

  it('a failed main request, or an answer with no elevation, asks for no values', async () => {
    const fake = finnish();
    const main = (): Promise<never> => Promise.reject(new ServiceUnavailableError('OpenMeteo', 'down'));
    await expect(run(VANTAA, DECEMBER, { service: fake.service, main })).rejects.toThrow('unavailable');
    expect(fake.calls.filter((call) => call.startsWith('days'))).toEqual([]);
    const flat = finnish();
    expect(await sectionOf({ ...VANTAA, elevationM: null }, DECEMBER, flat)).toBe('');
    expect(flat.calls.filter((call) => call.startsWith('days'))).toEqual([]);
  });
});

describe('who is asked', () => {
  it.each([
    ['Haparanda', HAPARANDA, 'se', 1],
    ['Kirkenes', { latitude: 69.7271, longitude: 30.0457, elevationM: 20 }, 'no', 1],
    ['St Petersburg', { latitude: 59.9343, longitude: 30.3351, elevationM: 10 }, 'ru', 1],
    ['Tromsø', { latitude: 69.6492, longitude: 18.9553, elevationM: 10 }, 'no', 0],
    ['Tallinn', { latitude: 59.437, longitude: 24.7536, elevationM: 10 }, 'ee', 0]
  ] as Array<[string, Place, string, number]>)('a bare point in %s has no request to FMI and the same text', async (_name, place, country, lookups) => {
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => country);
    const fake = finnish();
    const text = textOf(await run(place, DECEMBER, { service: fake.service, nominatim }));
    expect(reverseCountry).toHaveBeenCalledTimes(lookups);
    expect(text).toBe(textOf(await run(place, DECEMBER, { country })));
    expect(fake.calls).toEqual([]);
  });

  it.each([['FI', true], ['fi', true], ['ax', true], ['SE', false], ['no', false]])('a saved place with the code %s: %s, and no lookup', async (savedCode, shown) => {
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'fi');
    const fake = finnish();
    const section = await sectionOf(VANTAA, DECEMBER, fake, { savedCode, nominatim });
    expect(section !== '').toBe(shown);
    expect(fake.calls).toHaveLength(shown ? 3 : 0);
    expect(reverseCountry).not.toHaveBeenCalled();
  });
});

describe('Haparanda, in the box of Sweden and of Finland', () => {
  /** One Swedish station in reach, so that its section gets as far as the country. */
  const swedish = (): SmhiService => ({
    getStations: async () => [{ id: 163960, name: 'Haparanda A', latitude: 65.8257, longitude: 24.1159, fromMs: 0, toMs: NOW }],
    getFile: async () => null
  }) as unknown as SmhiService;

  it('a failed lookup is one request and one line for both sections', async () => {
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => Promise.reject(new Error('down')));
    const fake = finnish();
    await run(HAPARANDA, DECEMBER, { service: fake.service, swedish: swedish(), nominatim });
    expect(reverseCountry).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.filter((call: unknown[]) => String(call[0]).startsWith('Reverse country lookup failed'))).toHaveLength(1);
    expect(fake.calls).toEqual([]);
  });

  it('with the cache off it is one request too', async () => {
    const saved = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = false;
    try {
      const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'se');
      const sweden = swedish();
      const getFile = vi.spyOn(sweden, 'getFile');
      await run(HAPARANDA, DECEMBER, { service: finnish().service, swedish: sweden, nominatim });
      expect(reverseCountry).toHaveBeenCalledTimes(1);
      // The Swedish section did ask for the country, and went on.
      expect(getFile).toHaveBeenCalled();
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = saved;
    }
  });
});
