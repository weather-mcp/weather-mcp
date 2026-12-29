/**
 * The Belgian station section inside `get_historical_weather`: its text, where it lands in the answer, who
 * is asked, and what a failure or a point elsewhere leaves unchanged.
 *
 * Real handler, real parsers over the recordings of 2026-12-28 and over bodies that say that they are made, faked
 * services. The baseline of each comparison is the call without the new service.
 */
import { setImmediate as realHop } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios, { type AxiosInstance } from 'axios';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { DwdDailyService } from '../../src/services/dwdDaily.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { RmiDailyService } from '../../src/services/rmiDaily.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { parseRmiDailyStations, parseRmiDailyValues } from '../../src/utils/rmiDaily.js';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';
import { flagsOf, rmiAnswerOf, rmiDecember, rmiRow, rmiStationList, type MadeRow, type RmiAnswer } from '../helpers/rmiDailyFixture.js';

const NOW = Date.parse('2026-12-28T23:24:15Z');
const BELGIAN = '## Measured by RMI stations (Belgium)';

interface Place {
  latitude: number;
  longitude: number;
  elevationM: number | null;
}
/** 5.9 km from Uccle. */
const BRUSSELS: Place = { latitude: 50.8467, longitude: 4.3525, elevationM: 28 };
const BUZENOL: Place = { latitude: 49.63, longitude: 5.6, elevationM: 330 };
const LIEGE: Place = { latitude: 50.6326, longitude: 5.5797, elevationM: 70 };
const AACHEN: Place = { latitude: 50.7753, longitude: 6.0839, elevationM: 173 };
const MAASTRICHT: Place = { latitude: 50.8514, longitude: 5.691, elevationM: 49 };

const WEEK = { start_date: '2026-12-22', end_date: '2026-12-27' };

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

/** A failure the service logged, as each request failure of the real one is. */
function loggedFailure(): Promise<never> {
  const error = new Error('request timed out');
  markLogged(error);
  return Promise.reject(error);
}

interface BelgianFake {
  calls: string[];
  service: RmiDailyService;
}

function belgianAnswering(body: () => RmiAnswer = rmiDecember): BelgianFake {
  const calls: string[] = [];
  const service = {
    getStations: async () => {
      calls.push('stations');
      return parseRmiDailyStations(rmiStationList(), Date.now());
    },
    getDays: async (startDate: string, endDate: string) => {
      calls.push(`${startDate} ${endDate}`);
      return parseRmiDailyValues(body(), Date.now());
    }
  } as unknown as RmiDailyService;
  return { calls, service };
}

/** MADE rows of some stations with the same values on each day of a range. */
const madeRows = (from: string, to: string, ...rows: Array<Omit<MadeRow, 'date'>>): (() => RmiAnswer) =>
  () => rmiAnswerOf(rows.flatMap((row) => expectedDates(from, to).map((date) => rmiRow({ ...row, date }))));

/** The model answer. A null elevation leaves the key out. */
function modelAnswer(place: Place, startDate: string, endDate: string, useHourly: boolean): OpenMeteoHistoricalResponse {
  const dates = expectedDates(startDate, endDate);
  const base = {
    latitude: place.latitude,
    longitude: place.longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    ...(place.elevationM === null ? {} : { elevation: place.elevationM })
  };
  if (!useHourly) {
    return {
      ...base,
      daily: { time: dates, temperature_2m_max: dates.map(() => 6), temperature_2m_min: dates.map(() => 1) }
    } as OpenMeteoHistoricalResponse;
  }
  const time = dates.flatMap((date) => Array.from({ length: 24 }, (_, hour) => `${date}T${String(hour).padStart(2, '0')}:00`));
  return { ...base, hourly: { time, temperature_2m: time.map(() => 4) } } as OpenMeteoHistoricalResponse;
}

type Result = Awaited<ReturnType<typeof handleGetHistoricalWeather>>;
interface Range {
  start_date: string;
  end_date: string;
}

interface RunOptions {
  belgian?: RmiDailyService;
  german?: DwdDailyService;
  units?: 'metric' | 'imperial';
  /** A saved place with this code. Absent: bare coordinates. */
  savedCode?: unknown;
  /** Default: every point is in this country. */
  country?: string;
  nominatim?: NominatimService;
  main?: () => Promise<OpenMeteoHistoricalResponse>;
  noaa?: NOAAService;
}

function run(place: Place, range: Range, options: RunOptions = {}): Promise<Result> {
  const { belgian, german, units = 'metric', country = 'be', nominatim, main, noaa = {} as NOAAService } = options;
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
    noaa,
    openMeteo,
    store,
    {} as GeocodingService,
    undefined,
    undefined,
    undefined,
    nominatim ?? nominatimWithMock(async () => country).service,
    undefined,
    undefined,
    undefined,
    german,
    belgian
  );
}

function textOf(result: Result): string {
  expect(result.content).toHaveLength(1);
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

/** The section alone. What stands above it must be the answer without the new service, byte for byte. */
async function sectionOf(place: Place, range: Range, options: RunOptions, heading: string): Promise<string> {
  const text = textOf(await run(place, range, options));
  const at = text.indexOf(heading);
  const without = textOf(await run(place, range, { ...options, belgian: undefined }));
  if (at < 0) {
    expect(text).toBe(without);
    return '';
  }
  expect(text.slice(0, at)).toBe(without);
  return text.slice(at);
}
const belgium = (place: Place, range: Range, body?: () => RmiAnswer, options: RunOptions = {}): Promise<string> =>
  sectionOf(place, range, { ...options, belgian: belgianAnswering(body).service }, BELGIAN);

const rowsOf = (section: string): string[] => section.match(/^\| 20.*/gm) ?? [];
const lineWith = (section: string, needle: string): string | undefined => section.split('\n\n').find((part) => part.includes(needle));

async function settle(): Promise<void> {
  for (let hop = 0; hop < 6; hop++) await realHop();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Belgium
// ---------------------------------------------------------------------------

describe('Belgium: the text', () => {
  it('Brussels, 22 to 27 December 2026, metric', async () => {
    expect(await belgium(BRUSSELS, WEEK)).toBe(`## Measured by RMI stations (Belgium)

*High, low and precipitation: UCCLE, 5.5 km from the point, elevation 101m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-22 | 7°C | 6°C | 4.3 mm |
| 2026-12-23 | 10°C | 5°C | 0.5 mm |
| 2026-12-24 | 13°C | 9°C | 1.7 mm |
| 2026-12-25 | 11°C | 9°C | 0.9 mm |
| 2026-12-26 | 10°C | 7°C | 1.4 mm |
| 2026-12-27 | 9°C | 4°C | 0.0 mm |

**Totals:** precipitation 8.7 mm · warmest high 13°C (Dec 24) · coldest low 4°C (Dec 27)

*High and low are the highest and lowest 10-minute averages from 00:00 to 24:00 UTC of the date, and precipitation covers the same hours. These are not local calendar days.*

*Some of these values are not validated yet and can still change.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Royal Meteorological Institute of Belgium (RMI), the official source of the raw data (https://opendata.meteo.be/). This server chose the stations and days and converted the units.*`);
  });

  it('the same in imperial units, each value and the total converted once', async () => {
    const section = await belgium(BRUSSELS, WEEK, undefined, { units: 'imperial' });
    expect(section).toContain('3.4 mi from the point, elevation 330ft.');
    expect(rowsOf(section)).toEqual([
      '| 2026-12-22 | 45°F | 43°F | 0.17 in |', '| 2026-12-23 | 49°F | 41°F | 0.02 in |', '| 2026-12-24 | 55°F | 48°F | 0.07 in |',
      '| 2026-12-25 | 52°F | 49°F | 0.04 in |', '| 2026-12-26 | 51°F | 44°F | 0.05 in |', '| 2026-12-27 | 48°F | 40°F | 0.00 in |'
    ]);
    expect(section).toContain('**Totals:** precipitation 0.34 in · warmest high 55°F (Dec 24) · coldest low 40°F (Dec 27)');
  });

  it('a range that ends today has no row for today, although the recorded answer has one', async () => {
    const range = { ...WEEK, end_date: '2026-12-28' };
    expect(rmiDecember().features.some(({ properties }) => properties.code === 6447 && properties.timestamp === '2026-12-28T00:00:00Z')).toBe(true);
    const section = await belgium(BRUSSELS, range);
    expect(rowsOf(section).at(-1)).toBe('| 2026-12-27 | 9°C | 4°C | 0.0 mm |');
    expect(section).not.toContain('2026-12-28');
  });

  it('before 01:00 UTC yesterday has no value and does not count against the coverage', async () => {
    const range = { start_date: '2026-12-25', end_date: '2026-12-28' };
    const body = madeRows('2026-12-11', '2026-12-29', { code: 6447 });
    vi.setSystemTime(new Date('2026-12-29T00:30:00Z'));
    expect(rowsOf(await belgium(BRUSSELS, range, body)).at(-1)).toBe('| 2026-12-28 | no value | no value | no value |');
    vi.setSystemTime(new Date('2026-12-29T01:00:00Z'));
    expect(rowsOf(await belgium(BRUSSELS, range, body)).at(-1)).toBe('| 2026-12-28 | 7°C | 2°C | 1.0 mm |');
    // From then on it is due: three of four days are not enough.
    const late = madeRows('2026-12-11', '2026-12-27', { code: 6447 });
    expect(await belgium(BRUSSELS, range, late)).toBe('');
    vi.setSystemTime(new Date('2026-12-29T00:59:59Z'));
    expect(await belgium(BRUSSELS, range, late)).toContain('over 3 of 4 days');
  });

  it('near Buzenol, 22 to 27 December: its zeros are gone, so there is no precipitation at all', async () => {
    const section = await belgium(BUZENOL, WEEK);
    expect(section).toMatch(/^## [^\n]+\n\n\*High and low: BUZENOL, 1\.\d km from the point, elevation 324m\.\*\n\n\| Date \| High \| Low \|\n/);
    expect(rowsOf(section)).toHaveLength(6);
    expect(section).toContain('*High and low are the highest and lowest 10-minute averages from 00:00 to 24:00 UTC of the date. These are not local calendar days.*');
    expect(section.toLowerCase()).not.toContain('precip');
  });

  it('near Buzenol, 9 to 18 December: the amounts, and no value on the 18th alone', async () => {
    const rows = rowsOf(await belgium(BUZENOL, { start_date: '2026-12-09', end_date: '2026-12-18' }));
    expect(rows).toHaveLength(10);
    expect(rows.map((row) => row.endsWith('| no value |'))).toEqual([...Array(9).fill(false), true]);
    expect(rows[6]).toMatch(/\| 0\.1 mm \|$/);
    expect(rows[7]).toMatch(/\| 0\.0 mm \|$/);
  });

  it('0.03 mm is a trace in both units, and 0.1 mm in inches alone', async () => {
    const range = { start_date: '2026-12-01', end_date: '2026-12-02' };
    const body = (): RmiAnswer => rmiAnswerOf([
      rmiRow({ code: 6447, date: '2026-12-01', rain: 0.03 }), rmiRow({ code: 6447, date: '2026-12-02', rain: 0.1 })
    ]);
    const NOTE = '*trace: a measured amount that rounds to zero here.*';
    const metric = await belgium(BRUSSELS, range, body);
    expect(rowsOf(metric).map((row) => row.split(' | ').at(-1))).toEqual(['trace |', '0.1 mm |']);
    expect(metric).toContain('**Totals:** precipitation 0.1 mm · ');
    expect(metric).toContain(`These are not local calendar days.*\n\n${NOTE}\n\n`);
    const imperial = await belgium(BRUSSELS, range, body, { units: 'imperial' });
    expect(rowsOf(imperial).map((row) => row.split(' | ').at(-1))).toEqual(['trace |', 'trace |']);
    // 0.13 mm in all is 0.01 in.
    expect(imperial).toContain('**Totals:** precipitation 0.01 in · ');
    expect(imperial).toContain(NOTE);
    expect(await belgium(BRUSSELS, WEEK)).not.toContain('trace');
  });

  it('the line on validation comes and goes with the flags of what is shown', async () => {
    const LINE = '*Some of these values are not validated yet and can still change.*';
    const range = { start_date: '2026-12-01', end_date: '2026-12-02' };
    const of = (...rows: Array<Omit<MadeRow, 'date'>>): Promise<string> => belgium(BRUSSELS, range, madeRows('2026-11-28', '2026-12-04', ...rows));
    const some = (over: Record<string, boolean>): string =>
      JSON.stringify({ validated: { TEMP_MAX: true, TEMP_MIN: true, PRECIP_QUANTITY: true, ...over } });
    expect(await of({ code: 6447 })).not.toContain('validated');
    for (const over of [{ TEMP_MAX: false }, { TEMP_MIN: false }, { PRECIP_QUANTITY: false }] as Array<Record<string, boolean>>) {
      expect(await of({ code: 6447, flags: some(over) })).toContain(LINE);
    }
    // A flag of a value that is not there, of a day outside the range or of another station says nothing.
    expect(await of({ code: 6447, rain: null, flags: some({ PRECIP_QUANTITY: false }) })).not.toContain('validated');
    expect(await of({ code: 6447 }, { code: 6439, flags: flagsOf(false) })).not.toContain('validated');
    const outside = (): RmiAnswer => rmiAnswerOf([
      rmiRow({ code: 6447, date: '2026-11-30', flags: flagsOf(false) }), rmiRow({ code: 6447, date: '2026-12-01' }), rmiRow({ code: 6447, date: '2026-12-02' })
    ]);
    expect(await belgium(BRUSSELS, range, outside)).not.toContain('validated');
  });

  it('says for a range that starts before this year that a station may have stood elsewhere', async () => {
    const LINE = '*RMI lists only where a station stands today. In earlier years it may have stood elsewhere.*';
    const body = madeRows('2025-12-01', '2026-01-20', { code: 6447 });
    expect(await belgium(BRUSSELS, { start_date: '2025-12-31', end_date: '2026-01-03' }, body)).toContain(`calendar days.*\n\n${LINE}\n\n*The figures`);
    expect(await belgium(BRUSSELS, { start_date: '2026-01-01', end_date: '2026-01-03' }, body)).not.toContain('elsewhere');
  });

  it.each<[string, Omit<MadeRow, 'date'>, string]>([
    ['the high alone', { code: 6447, low: null, rain: null }, '*High is the highest 10-minute average from 00:00 to 24:00 UTC of the date. These are not local calendar days.*'],
    ['high and rain', { code: 6447, low: null }, '*High is the highest 10-minute average from 00:00 to 24:00 UTC of the date, and precipitation covers the same hours. These are not local calendar days.*'],
    ['rain alone', { code: 6447, high: null }, '*Precipitation covers 00:00 to 24:00 UTC of the date. These are not local calendar days.*']
  ])('%s has its own hours', async (_name, row, line) => {
    expect(await belgium(BRUSSELS, WEEK, madeRows('2026-12-10', '2026-12-27', row))).toContain(`\n\n${line}\n\n`);
  });

  it('60 days: the sentence and the totals, the 32nd day and later included', async () => {
    const range = { start_date: '2026-10-01', end_date: '2026-11-29' };
    const body = (): RmiAnswer => rmiAnswerOf(expectedDates('2026-09-20', '2026-12-10').map((date) =>
      date === '2026-11-20' ? rmiRow({ code: 6447, date, high: 19, low: -3, rain: 10 }) : rmiRow({ code: 6447, date, rain: 0.02 })));
    const section = await belgium(BRUSSELS, range, body);
    expect(rowsOf(section)).toEqual([]);
    expect(section).toContain('Daily rows are shown for ranges up to 31 days.');
    // 59 x 0.02 and 10.
    expect(section).toContain('**Totals:** precipitation 11.2 mm · warmest high 19°C (Nov 20) · coldest low -3°C (Nov 20)');
    expect(section).not.toContain('trace');
  });
});

describe('Belgium: the stations', () => {
  it('gives each product its nearest station with values', async () => {
    // Between Uccle and Sint-Katelijne-Waver, which is to the north-east.
    const place = { latitude: 50.95, longitude: 4.45, elevationM: 20 };
    const body = madeRows('2026-12-10', '2026-12-27', { code: 6439, high: null, low: null, rain: 5 }, { code: 6447, high: 11, low: 3, rain: 9 });
    const section = await belgium(place, WEEK, body);
    expect(section).toMatch(/\*High and low: UCCLE, 18\.\d km from the point, elevation 101m\. Precipitation: SINT-KATELIJNE-WAVER, 14\.\d km from the point, elevation 8m\.\*/);
    expect(rowsOf(section)[0]).toBe('| 2026-12-22 | 11°C | 3°C | 5.0 mm |');
  });

  it('measures the distance from west to east too', async () => {
    // On the latitude of Uccle. One degree of longitude is 70.3 km here.
    const east = (longitude: number): Place => ({ latitude: 50.797, longitude, elevationM: 100 });
    const body = madeRows('2026-12-10', '2026-12-27', { code: 6447 });
    expect(lineWith(await belgium(east(4.1), WEEK, body), 'from the point')).toContain('UCCLE, 18.1 km');
    expect(await belgium(east(4.0), WEEK, body)).toBe('');
  });

  it('uses no station more than 200 m higher or lower than the point, and then asks for no values', async () => {
    for (const [elevationM, isShown] of [[300, true], [301, false]] as const) {
      const fake = belgianAnswering();
      const section = await sectionOf({ ...BRUSSELS, elevationM }, WEEK, { belgian: fake.service }, BELGIAN);
      expect(section !== '').toBe(isShown);
      expect(fake.calls).toEqual(isShown ? ['stations', '2026-12-22 2026-12-27'] : ['stations']);
    }
  });
});

describe('Belgium: who is asked', () => {
  it('Liège has no station in reach: the list and nothing more', async () => {
    const fake = belgianAnswering();
    expect(await sectionOf(LIEGE, WEEK, { belgian: fake.service }, BELGIAN)).toBe('');
    expect(fake.calls).toEqual(['stations']);
  });

  it('a range that ends before the table begins: one lookup and no request', async () => {
    const fake = belgianAnswering(madeRows('2000-02-27', '2000-03-10', { code: 6447 }));
    expect(await sectionOf(BRUSSELS, { start_date: '2000-02-20', end_date: '2000-02-26' }, { belgian: fake.service }, BELGIAN)).toBe('');
    expect(fake.calls).toEqual([]);
    expect(await sectionOf(BRUSSELS, { start_date: '2000-02-27', end_date: '2000-02-28' }, { belgian: fake.service }, BELGIAN)).not.toBe('');
  });

  it.each<[string, Place, string, number]>([
    ['Brussels', BRUSSELS, 'be', 1],
    ['Aachen, in the German box too', AACHEN, 'de', 1],
    ['Maastricht', MAASTRICHT, 'nl', 1],
    ['Luxembourg', { latitude: 49.6117, longitude: 6.13, elevationM: 300 }, 'lu', 1],
    ['Denver', { latitude: 39.74, longitude: -104.99, elevationM: 1600 }, 'us', 0]
  ])('%s as a bare point: the lookup once, and RMI for Belgium only', async (_name, place, country, lookups) => {
    const fake = belgianAnswering();
    // No recent dates, so that Denver is read from the archive too.
    const range = { start_date: '2026-12-01', end_date: '2026-12-10' };
    // A German service that finds nothing, so that the lookup is shared.
    const german = { getStations: vi.fn(loggedFailure) } as unknown as DwdDailyService;
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => country);
    const text = textOf(await run(place, range, { belgian: fake.service, german, nominatim }));
    await settle();
    expect(reverseCountry).toHaveBeenCalledTimes(lookups);
    expect(fake.calls.length).toBe(country === 'be' ? 2 : 0);
    expect(text.includes(BELGIAN)).toBe(country === 'be');
    if (country !== 'be') expect(text).toBe(textOf(await run(place, range, { german, nominatim })));
  });

  it.each(['LU', 'fr', 'nl'])('a saved place with the code %s: no lookup and no request', async (savedCode) => {
    const fake = belgianAnswering();
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'be');
    expect(await sectionOf(BRUSSELS, WEEK, { belgian: fake.service, savedCode, nominatim }, BELGIAN)).toBe('');
    expect(fake.calls).toEqual([]);
    expect(reverseCountry).not.toHaveBeenCalled();
  });

  it.each<[unknown, number]>([['BE', 0], [null, 1], [7, 1]])('a saved place with the code %j: %i lookups, and the section', async (savedCode, lookups) => {
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'be');
    expect(textOf(await run(BRUSSELS, WEEK, { belgian: belgianAnswering().service, savedCode, nominatim }))).toContain(BELGIAN);
    expect(reverseCountry).toHaveBeenCalledTimes(lookups);
  });

  it('recent dates in the US are read from NOAA, with nothing asked here', async () => {
    const fake = belgianAnswering();
    const observations = vi.fn().mockRejectedValue(new Error('down'));
    const denver = { latitude: 39.74, longitude: -104.99, elevationM: 1600 };
    await expect(run(denver, WEEK, { belgian: fake.service, country: 'us', noaa: { getHistoricalObservations: observations } as unknown as NOAAService })).rejects.toThrow();
    await settle();
    expect(observations).toHaveBeenCalledTimes(1);
    expect(fake.calls).toEqual([]);
  });
});

describe('Belgium: an answer that does not change', () => {
  it('the list fails, or the values do', async () => {
    for (const failing of [{ getStations: loggedFailure }, { getDays: loggedFailure }]) {
      const service = { ...belgianAnswering().service, ...failing } as unknown as RmiDailyService;
      expect(await sectionOf(BRUSSELS, WEEK, { belgian: service }, BELGIAN)).toBe('');
    }
    // The service logged both, so the section adds no line.
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('the values come after the wait', async () => {
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const fake = belgianAnswering();
    const { getDays } = fake.service;
    const service = {
      ...fake.service,
      getDays: async (from: string, to: string) => {
        const days = await getDays(from, to);
        now += 12_000;
        return days;
      }
    } as unknown as RmiDailyService;
    expect(await sectionOf(BRUSSELS, WEEK, { belgian: service }, BELGIAN)).toBe('');
    expect(logger.info).toHaveBeenCalledWith('Belgian station history section omitted: wait expired', { service: 'RMI' });
  });

  it('all sections share one wait: a lookup that never answers costs 12 s, not 12 s for each of them', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: NOW });
    const german = { getStations: vi.fn(loggedFailure) } as unknown as DwdDailyService;
    const fake = belgianAnswering();
    const { service: nominatim } = nominatimWithMock(() => new Promise(() => undefined));
    let text: string | undefined;
    // Aachen is in the German box and in the Belgian one.
    const pending = run(AACHEN, WEEK, { german, belgian: fake.service, nominatim }).then((result) => (text = textOf(result)));
    await vi.advanceTimersByTimeAsync(11_999);
    await settle();
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(text).toBeDefined();
    await pending;
    expect(text).not.toContain('## Measured');
    expect(fake.calls).toEqual([]);
  });

  it('no elevation, or a failed main request: no request for values', async () => {
    const fake = belgianAnswering();
    expect(await sectionOf({ ...BRUSSELS, elevationM: null }, WEEK, { belgian: fake.service }, BELGIAN)).toBe('');
    const failure = new ServiceUnavailableError('OpenMeteo', 'down');
    await expect(run(BRUSSELS, WEEK, { belgian: fake.service, main: () => Promise.reject(failure) })).rejects.toBe(failure);
    await settle();
    expect(fake.calls.filter((call) => call !== 'stations')).toEqual([]);
  });

  it('the main request fails while the country is looked up: not even the list is asked for', async () => {
    const fake = belgianAnswering();
    let answer!: (country: string) => void;
    const { service: nominatim } = nominatimWithMock(() => new Promise((resolve) => (answer = resolve)));
    await expect(run(BRUSSELS, WEEK, { belgian: fake.service, nominatim, main: () => Promise.reject(new Error('down')) })).rejects.toThrow('down');
    answer('be');
    await settle();
    expect(fake.calls).toEqual([]);
  });

  it('the real service: one log line for a refused answer, with no station, place, date or URL', async () => {
    const get = vi.fn(async (_url: string, { params }: { params: { typeNames: string } }) => ({
      status: 200,
      data: params.typeNames === 'aws:aws_station' ? rmiStationList() : '<html></html>'
    }));
    vi.spyOn(axios, 'create').mockReturnValue({ get } as unknown as AxiosInstance);
    const service = new RmiDailyService();
    expect(await sectionOf(BRUSSELS, WEEK, { belgian: service }, BELGIAN)).toBe('');
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      ['Belgian daily station values request failed', { service: 'RMI', operation: 'getDays', status: 200, code: 'UNUSABLE_BODY' }]
    ]);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
