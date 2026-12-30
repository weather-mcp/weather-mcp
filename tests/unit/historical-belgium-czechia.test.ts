/**
 * The Belgian and Czech station sections inside `get_historical_weather`: their text, where they land in the answer, who
 * is asked, and what a failure or a point elsewhere leaves unchanged.
 *
 * Real handler, real parsers over the recordings of 2026-12-28 and 29 and over bodies that say that they are made, faked
 * services. The baseline of each comparison is the call without the new service.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as realHop } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'historical-belgium-czechia-test';
});
import axios, { type AxiosInstance } from 'axios';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { clearServiceCaches, createWeatherServer } from '../../src/server/weatherServer.js';
import { ChmiDailyService } from '../../src/services/chmiDaily.js';
import type { DwdDailyService } from '../../src/services/dwdDaily.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { RmiDailyService } from '../../src/services/rmiDaily.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import {
  chmiCsvParser,
  chmiMonthParser,
  parseChmiMonthPage,
  parseChmiPlaces,
  parseChmiPrecipitationPage,
  parseChmiTemperaturePage,
  type ChmiDailyFile,
  type ChmiElement
} from '../../src/utils/chmiDaily.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { parseRmiDailyStations, parseRmiDailyValues } from '../../src/utils/rmiDaily.js';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';
import {
  CHEB,
  KARLOVY_VARY,
  KLEMENTINUM,
  LIBUS,
  PETROVICE,
  chmiPlaces,
  csvOf,
  libusCsv,
  libusMonth,
  monthOf,
  monthPage,
  placeRow,
  precipitationPage,
  temperaturePage,
  type DayCell,
  type PlaceRow
} from '../helpers/chmiDailyFixture.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';
import { flagsOf, rmiAnswerOf, rmiDecember, rmiRow, rmiStationList, type MadeRow, type RmiAnswer } from '../helpers/rmiDailyFixture.js';

const NOW = Date.parse('2026-12-28T23:24:15Z');
const BELGIAN = '## Measured by RMI stations (Belgium)';
const CZECH = '## Measured by CHMI stations (Czechia)';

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
  czech?: ChmiDailyService;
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
  const { belgian, german, czech, units = 'metric', country = 'be', nominatim, main, noaa = {} as NOAAService } = options;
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
    belgian,
    czech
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
  const without = textOf(await run(place, range, { ...options, belgian: undefined, czech: undefined }));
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

// ---------------------------------------------------------------------------
// Czechia
// ---------------------------------------------------------------------------

/** 1.4 km from Libuš. */
const PRAGUE: Place = { latitude: 50.02, longitude: 14.44, elevationM: 250 };
const DECEMBER = { start_date: '2026-12-15', end_date: '2026-12-26' };
const JUNE = { start_date: '2025-06-01', end_date: '2025-06-10' };
const HOURS = "*High and low cover 20:00 UTC on the day before to 20:00 UTC on the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days. CHMI's files give only the two clock times; which day they belong to was checked against its 10-minute and hourly values of December 2026.*";
const FOOT = `*Some of the stations belong to partners of the institute.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Czech Hydrometeorological Institute (ČHMÚ), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*`;

interface CzechOptions {
  places?: readonly PlaceRow[];
  /** More stations with files of temperature, and of precipitation. */
  temperature?: readonly string[];
  rain?: readonly string[];
  /** The body of a file, or `null` for a failed request. Default: made values on each day that the file could have. */
  csv?: (id: string, element: ChmiElement) => string | null | undefined;
  month?: (id: string, month: string, folder: string) => unknown;
  files?: readonly string[];
  /** The last day of the made CSV files. */
  csvEnd?: string;
  over?: Record<string, unknown>;
}

interface CzechFake {
  /** The requests in their order: `places`, `temperature`, `precipitation`, `page`, `<station> TMA`, `<station> 03/202603`. */
  calls: string[];
  /** Those for value files. */
  files: () => string[];
  mostAtOnce: () => number;
  service: ChmiDailyService;
}

const madeCells = (from: string, to: string, value: number): DayCell[] => expectedDates(from, to).map((date): DayCell => [date, value]);
const lastOfMonth = (month: string): string =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4)), 0)).toISOString().slice(0, 10);

/** A made month file with a high of 11, a low of 1 and 2 mm on each day. */
function madeMonth(id: string, month: string): unknown {
  const first = `${month.slice(0, 4)}-${month.slice(4)}-01`;
  const of = (value: number): DayCell[] => madeCells(first, lastOfMonth(month), value);
  return monthOf(id, { TMA: of(11), TMI: of(1), SRA: of(2) });
}

function czechAnswering({ places = [], temperature = [], rain = [], csv, month, files = [], csvEnd = '2025-12-31', over = {} }: CzechOptions = {}): CzechFake {
  const calls: string[] = [];
  let running = 0;
  let most = 0;
  const asked = async <T>(name: string, read: () => T): Promise<T> => {
    calls.push(name);
    running += 1;
    most = Math.max(most, running);
    await realHop();
    running -= 1;
    return read();
  };
  const failed = (): never => {
    const error = new Error('request timed out');
    markLogged(error);
    throw error;
  };
  const service = {
    getPlaces: () => asked('places', () => parseChmiPlaces(chmiPlaces(5_200, places))),
    getTemperatureStations: () => asked('temperature', () => parseChmiTemperaturePage(temperaturePage(520, temperature))),
    getPrecipitationStations: () => asked('precipitation', () => parseChmiPrecipitationPage(precipitationPage(1_440, rain))),
    getMonthFiles: () => asked('page', () => parseChmiMonthPage(monthPage(files))),
    getHistory: (id: string, element: ChmiElement) => asked(`${id} ${element}`, (): ChmiDailyFile => {
      const body = csv?.(id, element);
      if (body === null) return failed();
      const value = { TMA: 10, TMI: 0, SRA: 1 }[element];
      return chmiCsvParser(id, element)(body ?? csvOf(id, element, madeCells(`${csvEnd.slice(0, 4)}-01-01`, csvEnd, value)));
    }),
    getMonth: (id: string, name: string, folder: string) => asked(`${id} ${folder === '' ? '' : `${folder}/`}${name}`, (): ChmiDailyFile => {
      const body = month?.(id, name, folder);
      if (body === null) return failed();
      if (body === 404) return { series: {} };
      return chmiMonthParser(id, name)(body ?? madeMonth(id, name));
    }),
    ...over
  } as unknown as ChmiDailyService;
  return {
    calls,
    files: () => calls.filter((call) => call.startsWith('0-')),
    mostAtOnce: () => most,
    service
  };
}

const recorded: CzechOptions = {
  csv: (id, element) => (id === LIBUS ? libusCsv(element) : undefined),
  month: (id, month) => (id === LIBUS && month === '202612' ? libusMonth() : undefined)
};
const czechia = (place: Place, range: Range, fake: CzechFake, options: RunOptions = {}): Promise<string> =>
  sectionOf(place, range, { country: 'cz', ...options, czech: fake.service }, CZECH);

/** Two made stations near Prague's point: the nearer one measures rain alone. */
const RAIN_ONLY = '0-203-0-80001';
const SECOND = '0-203-0-80002';
const THIRD = '0-203-0-80003';
const TWO_STATIONS: CzechOptions = { places: [placeRow(RAIN_ONLY, 50.02, 14.441)], rain: [RAIN_ONLY] };

describe('Czechia: the text', () => {
  it('Libuš, 15 to 26 December 2026, metric', async () => {
    expect(await czechia(PRAGUE, DECEMBER, czechAnswering(recorded))).toBe(`## Measured by CHMI stations (Czechia)

*High, low and precipitation: Praha, Libuš, 1.4 km from the point, elevation 302m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-15 | 8°C | 4°C | trace |
| 2026-12-16 | 9°C | 3°C | 0.0 mm |
| 2026-12-17 | 3°C | 1°C | 0.0 mm |
| 2026-12-18 | 3°C† | 0°C† | 0.0 mm |
| 2026-12-19 | 2°C | 0°C | 0.0 mm |
| 2026-12-20 | 3°C | 0°C | 10.1 mm |
| 2026-12-21 | 4°C | 1°C | 0.0 mm |
| 2026-12-22 | 3°C | 1°C | 0.0 mm |
| 2026-12-23 | 6°C | 2°C | 2.5 mm |
| 2026-12-24 | 8°C | 4°C | 2.8 mm |
| 2026-12-25 | 8°C | 4°C | 0.3 mm |
| 2026-12-26 | 10°C† | 5°C† | 0.0 mm |

**Totals:** precipitation 15.7 mm · warmest high 10°C† (Dec 26) · coldest low 0°C (Dec 20)

${HOURS}

*trace: precipitation too small to measure.*

*† estimated by CHMI, not measured. A total has the mark when at least one of its days was estimated.*

${FOOT}`);
  });

  it('the same in imperial units', async () => {
    const section = await czechia(PRAGUE, DECEMBER, czechAnswering(recorded), { units: 'imperial' });
    expect(rowsOf(section)).toEqual([
      '| 2026-12-15 | 47°F | 40°F | trace |', '| 2026-12-16 | 48°F | 37°F | 0.00 in |', '| 2026-12-17 | 38°F | 33°F | 0.00 in |',
      '| 2026-12-18 | 37°F† | 32°F† | 0.00 in |', '| 2026-12-19 | 36°F | 32°F | 0.00 in |', '| 2026-12-20 | 38°F | 31°F | 0.40 in |',
      '| 2026-12-21 | 40°F | 34°F | 0.00 in |', '| 2026-12-22 | 37°F | 33°F | 0.00 in |', '| 2026-12-23 | 43°F | 36°F | 0.10 in |',
      '| 2026-12-24 | 46°F | 38°F | 0.11 in |', '| 2026-12-25 | 46°F | 40°F | 0.01 in |', '| 2026-12-26 | 49°F† | 42°F† | 0.00 in |'
    ]);
    expect(section).toContain('**Totals:** precipitation 0.62 in · warmest high 49°F† (Dec 26) · coldest low 31°F (Dec 20)');
  });

  it('Libuš, 1 to 10 June 2025, from the CSV files', async () => {
    const fake = czechAnswering(recorded);
    const section = await czechia(PRAGUE, JUNE, fake);
    expect(rowsOf(section)).toEqual([
      '| 2025-06-01 | 26°C | 15°C | 11.1 mm |', '| 2025-06-02 | 23°C | 13°C | 0.7 mm |', '| 2025-06-03 | 25°C | 14°C | 0.0 mm |',
      '| 2025-06-04 | 30°C | 15°C | 8.3 mm |', '| 2025-06-05 | 24°C | 15°C | 1.5 mm |', '| 2025-06-06 | 26°C | 13°C | 2.4 mm |',
      '| 2025-06-07 | 19°C† | 15°C | 6.3 mm |', '| 2025-06-08 | 20°C | 11°C | 1.3 mm |', '| 2025-06-09 | 19°C | 9°C | 0.0 mm |',
      '| 2025-06-10 | 24°C | 9°C | trace |'
    ]);
    expect(section).toContain('**Totals:** precipitation 31.6 mm · warmest high 30°C (Jun 4) · coldest low 9°C (Jun 9)');
    expect(fake.calls).toEqual(['places', 'temperature', 'precipitation', `${LIBUS} TMA`, `${LIBUS} TMI`, `${LIBUS} SRA`]);
  });

  it('across New Year 2025/26 both sources are used', async () => {
    const fake = czechAnswering();
    const section = await czechia(PRAGUE, { start_date: '2025-12-30', end_date: '2026-01-02' }, fake);
    expect(rowsOf(section)).toEqual([
      '| 2025-12-30 | 10°C | 0°C | 1.0 mm |', '| 2025-12-31 | 10°C | 0°C | 1.0 mm |', '| 2026-01-01 | 11°C | 1°C | 2.0 mm |', '| 2026-01-02 | 11°C | 1°C | 2.0 mm |'
    ]);
    expect(fake.files()).toEqual([`${LIBUS} TMA`, `${LIBUS} TMI`, `${LIBUS} 01/202601`, `${LIBUS} SRA`]);
  });

  it('60 days: the totals count the later days too, and carry the mark', async () => {
    const fake = czechAnswering({
      month: (id, month) => (month === '202611' ? monthOf(id, {
        TMA: madeCells('2026-11-01', '2026-11-30', 5).map(([date, value]) => (date === '2026-11-20' ? [date, 19, '', 3] : [date, value])),
        TMI: madeCells('2026-11-01', '2026-11-30', 1), SRA: madeCells('2026-11-01', '2026-11-30', 1)
      }) : undefined)
    });
    const section = await czechia(PRAGUE, { start_date: '2026-10-02', end_date: '2026-11-30' }, fake);
    expect(rowsOf(section)).toEqual([]);
    // 30 days of October with 2 mm, 30 of November with 1 mm.
    expect(section).toContain('**Totals:** precipitation 90.0 mm · warmest high 19°C† (Nov 20) · coldest low 1°C (Oct 2)');
    expect(section).toContain('*† estimated by CHMI, not measured. A total has the mark when at least one of its days was estimated.*');
  });

  it('the old town of Prague in 2010 shows Klementinum, the nearest', async () => {
    const fake = czechAnswering({ csv: (id, element) => csvOf(id, element, madeCells('2010-01-01', '2010-12-31', 3)) });
    const section = await czechia({ latitude: 50.087, longitude: 14.421, elevationM: 192 }, { start_date: '2010-06-01', end_date: '2010-06-07' }, fake);
    expect(section).toContain('Praha, Klementinum, 0.3 km from the point, elevation 191m.');
    expect(fake.files()).toEqual([`${KLEMENTINUM} TMA`, `${KLEMENTINUM} TMI`, `${KLEMENTINUM} SRA`]);
  });
});

describe('Czechia: the requests', () => {
  it('the last week: three lists and one file for one station with both products', async () => {
    const fake = czechAnswering(recorded);
    await czechia(PRAGUE, { start_date: '2026-12-19', end_date: '2026-12-26' }, fake);
    expect(fake.calls).toEqual(['places', 'temperature', 'precipitation', `${LIBUS} 202612`]);
    expect(fake.mostAtOnce()).toBe(1);
  });

  it('a station with rain alone is never asked for temperature, and gives the rain', async () => {
    const fake = czechAnswering(TWO_STATIONS);
    const section = await czechia(PRAGUE, DECEMBER, fake);
    expect(section).toMatch(/High and low: Praha, Libuš, 1\.4 km .*Precipitation: Made 001, 0\.1 km/);
    expect(fake.files()).toEqual([`${LIBUS} 202612`, `${RAIN_ONLY} 202612`]);
  });

  it('near Karlovy Vary the airport has the temperature', async () => {
    const fake = czechAnswering({ places: [placeRow(RAIN_ONLY, 50.23, 12.87, 400)], rain: [RAIN_ONLY] });
    const section = await czechia({ latitude: 50.23, longitude: 12.87, elevationM: 450 }, DECEMBER, fake);
    expect(section).toContain('High and low: Karlovy Vary, Olšová Vrata, ');
    expect(fake.files()).toEqual([`${KARLOVY_VARY} 202612`, `${RAIN_ONLY} 202612`]);
  });

  it('nine months of this year: three lists and no file; eight are read', async () => {
    const nine = czechAnswering();
    expect(await czechia(PRAGUE, { start_date: '2026-01-15', end_date: '2026-09-01' }, nine)).toBe('');
    expect(nine.calls).toEqual(['places', 'temperature', 'precipitation']);
    const eight = czechAnswering();
    expect(await czechia(PRAGUE, { start_date: '2026-01-15', end_date: '2026-08-31' }, eight)).toContain('**Totals:**');
    expect(eight.files()).toHaveLength(8);
  });

  it('three months may have two stations, four have one for both', async () => {
    const three = czechAnswering(TWO_STATIONS);
    expect(await czechia(PRAGUE, { start_date: '2026-03-01', end_date: '2026-05-31' }, three)).toContain('Precipitation: Made 001');
    expect(three.files()).toHaveLength(6);
    const four = czechAnswering(TWO_STATIONS);
    expect(await czechia(PRAGUE, { start_date: '2026-03-01', end_date: '2026-06-30' }, four)).toContain('High, low and precipitation: Praha, Libuš');
    expect(four.files()).toEqual(['03/202603', '04/202604', '05/202605', '06/202606'].map((file) => `${LIBUS} ${file}`));
  });

  it('December to March: the second station does not fit, so the first gives the rain, as in the longer range', async () => {
    const march = czechAnswering(TWO_STATIONS);
    expect(await czechia(PRAGUE, { start_date: '2025-12-01', end_date: '2026-03-31' }, march)).toContain('High, low and precipitation: Praha, Libuš');
    expect(march.files()).toEqual(['TMA', 'TMI', '01/202601', '02/202602', '03/202603', 'SRA'].map((file) => `${LIBUS} ${file}`));
    const april = czechAnswering(TWO_STATIONS);
    expect(await czechia(PRAGUE, { start_date: '2025-12-01', end_date: '2026-04-30' }, april)).toContain('High, low and precipitation: Praha, Libuš');
    expect(april.files()).toHaveLength(7);
    const february = czechAnswering(TWO_STATIONS);
    expect(await czechia(PRAGUE, { start_date: '2025-12-01', end_date: '2026-02-28' }, february)).toContain('Precipitation: Made 001');
    expect(february.files()).toHaveLength(7);
  });

  it('two stations that stop fitting after their CSV file was read are the limit: the third is not asked', async () => {
    const fake = czechAnswering({
      places: [placeRow(RAIN_ONLY, 50.02, 14.441), placeRow(SECOND, 50.02, 14.442)],
      rain: [RAIN_ONLY, SECOND],
      csv: (id, element) => (id === LIBUS ? undefined : csvOf(id, element, madeCells('2025-01-01', '2025-10-31', 1)))
    });
    const section = await czechia(PRAGUE, { start_date: '2025-11-15', end_date: '2026-02-15' }, fake);
    expect(section).toContain('*High and low: Praha, Libuš');
    expect(section).not.toContain('recipitation:');
    expect(fake.files()).toEqual([
      ...['TMA', 'TMI', '01/202601', '02/202602'].map((file) => `${LIBUS} ${file}`), `${RAIN_ONLY} SRA`, `${SECOND} SRA`
    ]);
  });

  it('a station whose files never fitted was not asked, so the shared one still is', async () => {
    const fake = czechAnswering({
      // The first one closed in February, so its plan is one month shorter and fits until its CSV file is read.
      places: [placeRow(RAIN_ONLY, 50.02, 14.441, 300, '1961-01-01', '2026-02-20'), placeRow(SECOND, 50.02, 14.442)],
      rain: [RAIN_ONLY, SECOND],
      csv: (id, element) => (id === RAIN_ONLY ? csvOf(id, element, madeCells('2025-01-01', '2025-10-31', 1)) : undefined)
    });
    const section = await czechia(PRAGUE, { start_date: '2025-11-15', end_date: '2026-03-15' }, fake);
    expect(section).toContain('High, low and precipitation: Praha, Libuš');
    expect(fake.files().slice(5)).toEqual([`${RAIN_ONLY} SRA`, `${LIBUS} SRA`]);
  });

  it.each([['cold', false], ['with December read before', true]])('a row of December in the file of November says nothing, %s', async (_name, isWarm) => {
    const get = vi.fn(async (url: string) => ({
      status: 200,
      data: url.endsWith('meta1.json') ? chmiPlaces()
        : url.endsWith('/temperature/') ? temperaturePage()
          : url.endsWith('/precipitation/') ? precipitationPage()
            : url.endsWith('-202611.json') ? monthOf(LIBUS, { SRA: [...madeCells('2026-11-01', '2026-11-30', 1), ['2026-12-01', 100]] })
              : madeMonth(LIBUS, '202612')
    }));
    vi.spyOn(axios, 'create').mockReturnValue({ get } as unknown as AxiosInstance);
    const service = new ChmiDailyService();
    const show = (range: Range): Promise<string> => sectionOf(PRAGUE, range, { country: 'cz', czech: service }, CZECH);
    if (isWarm) expect(rowsOf(await show({ start_date: '2026-12-01', end_date: '2026-12-02' }))).toHaveLength(2);
    expect(rowsOf(await show({ start_date: '2026-11-30', end_date: '2026-12-02' })).map((row) => row.split(' | ').at(-1))).toEqual([
      '1.0 mm |', '2.0 mm |', '2.0 mm |'
    ]);
  });

  it('asks a station with no file of precipitation for none, and its months are enough', async () => {
    const place = { latitude: 48.9, longitude: 18.2, elevationM: 300 };
    const options: CzechOptions = { places: [placeRow(SECOND, 48.9, 18.2)], temperature: [SECOND] };
    const fake = czechAnswering(options);
    // Nine files with precipitation, eight without.
    const section = await czechia(place, { start_date: '2025-12-01', end_date: '2026-06-30' }, fake);
    expect(section).toContain('*High and low: Made 002');
    expect(section).not.toContain('Precipitation:');
    expect(section).not.toContain('precipitation ');
    expect(fake.files()).toEqual(['TMA', 'TMI', '01/202601', '02/202602', '03/202603', '04/202604', '05/202605', '06/202606'].map((file) => `${SECOND} ${file}`));
  });

  it('and when a file of precipitation would fit, it is not asked for either', async () => {
    const fake = czechAnswering({ places: [placeRow(SECOND, 48.9, 18.2)], temperature: [SECOND] });
    await czechia({ latitude: 48.9, longitude: 18.2, elevationM: 300 }, { start_date: '2025-12-01', end_date: '2026-04-30' }, fake);
    expect(fake.files()).toEqual(['TMA', 'TMI', '01/202601', '02/202602', '03/202603', '04/202604'].map((file) => `${SECOND} ${file}`));
  });

  it('with no temperature station in reach rain takes its own nearest, whatever the number of months', async () => {
    // Petrovice, in the Ore Mountains.
    const fake = czechAnswering();
    const section = await czechia({ latitude: 50.767, longitude: 13.937, elevationM: 600 }, { start_date: '2026-01-01', end_date: '2026-07-31' }, fake);
    expect(section).toContain('*Precipitation: Petrovice, Krásný Les, 0.1 km');
    expect(fake.files()).toHaveLength(7);
    expect(fake.files().every((file) => file.startsWith(PETROVICE))).toBe(true);
  });

  it('two stations fail for each product: no third, and never more than 8 files', async () => {
    const ids = [SECOND, THIRD, '0-203-0-80004'];
    const fake = czechAnswering({
      places: ids.map((id, i) => placeRow(id, 50.02, 14.44 + 0.0001 * (i + 1))), temperature: ids, rain: ids, month: () => null
    });
    expect(await czechia(PRAGUE, { start_date: '2026-11-20', end_date: '2026-12-10' }, fake)).toBe('');
    // The first file of each station failed, and is not asked for again for precipitation.
    expect(fake.files()).toEqual([`${SECOND} 11/202611`, `${THIRD} 11/202611`]);

    const csv = czechAnswering({
      places: ids.map((id, i) => placeRow(id, 50.02, 14.44 + 0.0001 * (i + 1))), temperature: ids, rain: ids,
      csv: (id, element) => csvOf(id, element, [['2024-01-01', 1]]), month: () => 404
    });
    expect(await czechia(PRAGUE, { start_date: '2025-12-20', end_date: '2026-01-10' }, csv)).toBe('');
    // Four for each of two stations. Precipitation would be the ninth.
    expect(csv.files()).toEqual([SECOND, THIRD].flatMap((id) => ['TMA', 'TMI', '12/202512', '01/202601'].map((file) => `${id} ${file}`)));
    expect(csv.mostAtOnce()).toBe(1);
  });

  it('in January 2027, while the CSV files end in 2025, the months of 2026 come from their folders', async () => {
    vi.setSystemTime(new Date('2027-01-20T15:00:00Z'));
    const fake = czechAnswering();
    const section = await czechia(PRAGUE, { start_date: '2026-12-28', end_date: '2027-01-05' }, fake);
    expect(fake.files()).toEqual([`${LIBUS} TMA`, `${LIBUS} TMI`, `${LIBUS} 12/202612`, `${LIBUS} 202701`, `${LIBUS} SRA`]);
    expect(rowsOf(section)).toHaveLength(9);
    expect(section).not.toContain('no value');
    // Nine months of 2026 are found out only after the two CSV files. Then nothing more is asked for.
    const long = czechAnswering();
    expect(await czechia(PRAGUE, { start_date: '2026-03-01', end_date: '2026-12-31' }, long)).toBe('');
    expect(long.files()).toEqual([`${LIBUS} TMA`, `${LIBUS} TMI`, `${KLEMENTINUM} TMA`, `${KLEMENTINUM} TMI`, `${LIBUS} SRA`, `${KLEMENTINUM} SRA`]);
  });

  it('on the first days of a month the page says where the last month lies', async () => {
    const range = { start_date: '2026-11-20', end_date: '2026-11-28' };
    const filesAt = async (time: string, files: string[], over: Record<string, unknown> = {}): Promise<string[]> => {
      vi.setSystemTime(new Date(time));
      const fake = czechAnswering({ files, over });
      expect(await czechia(PRAGUE, range, fake)).toContain('**Totals:**');
      return fake.calls.slice(3);
    };
    expect(await filesAt('2026-12-03T15:00:00Z', [`${LIBUS}-202611`])).toEqual(['page', `${LIBUS} 202611`]);
    expect(await filesAt('2026-12-03T15:00:00Z', [])).toEqual(['page', `${LIBUS} 11/202611`]);
    expect(await filesAt('2026-12-03T15:00:00Z', [`${LIBUS}-202611`], { getMonthFiles: loggedFailure })).toEqual([`${LIBUS} 11/202611`]);
    // CHMI can move the file days later than the 3rd (the 5th of October 2026)
    expect(await filesAt('2026-12-04T02:00:00Z', [`${LIBUS}-202611`])).toEqual(['page', `${LIBUS} 202611`]);
    expect(await filesAt('2026-12-07T15:00:00Z', [`${LIBUS}-202611`])).toEqual(['page', `${LIBUS} 202611`]);
    expect(await filesAt('2026-12-08T15:00:00Z', [`${LIBUS}-202611`])).toEqual([`${LIBUS} 11/202611`]);
  });

  it('over the new year, a December file that was not moved yet is found on 4 January', async () => {
    vi.setSystemTime(new Date('2027-01-04T02:00:00Z'));
    const fake = czechAnswering({ files: [`${LIBUS}-202612`] });
    expect(await czechia(PRAGUE, { start_date: '2026-12-20', end_date: '2026-12-28' }, fake)).toContain('**Totals:**');
    expect(fake.calls.slice(3)).toContain('page');
    expect(fake.files().filter((file) => file.includes('202612'))).toEqual([`${LIBUS} 202612`]);
  });

  it('on the first days, a file that is not where the page says is asked for once in the other folder', async () => {
    vi.setSystemTime(new Date('2027-01-04T02:00:00Z'));
    const range = { start_date: '2026-12-20', end_date: '2026-12-28' };
    const lies = (place: string, listed: boolean, over: Record<string, unknown> = {}): CzechFake =>
      czechAnswering({
        month: (id, _month, folder) => (id === LIBUS && folder === place ? undefined : 404),
        over: { getMonthFiles: async () => new Set(listed ? [`${LIBUS}-202612`] : []), ...over }
      });
    // Moved after the page was read, and not moved while the page lacks it
    for (const [place, listed, files] of [['12', true, [`${LIBUS} 202612`, `${LIBUS} 12/202612`]], ['', false, [`${LIBUS} 12/202612`, `${LIBUS} 202612`]]] as const) {
      const fake = lies(place, listed);
      expect(await czechia(PRAGUE, range, fake)).toContain('High, low and precipitation: Praha, Libuš');
      expect(fake.files().filter((file) => file.includes('202612'))).toEqual(files);
    }
    // The page could not be read
    expect(await czechia(PRAGUE, range, lies('', true, { getMonthFiles: loggedFailure }))).toContain('**Totals:**');
    // In neither folder: each is asked for once, and no more than 8 files in all
    const nowhere = lies('none', true);
    expect(await czechia(PRAGUE, range, nowhere)).toBe('');
    expect(new Set(nowhere.files()).size).toBe(nowhere.files().length);
    expect(nowhere.files().length).toBeLessThanOrEqual(8);
    // Two CSV files and six months are the 8 files, so there is no second look
    const full = lies('', false);
    const months = ['202607', '202608', '202609', '202610', '202611'];
    const fullAnswer = czechAnswering({
      month: (_id, month, folder) => (months.includes(month) || folder === '' ? undefined : 404),
      over: { getMonthFiles: full.service.getMonthFiles }
    });
    expect(await czechia(PRAGUE, { start_date: '2026-07-20', end_date: '2026-12-28' }, fullAnswer)).toContain('**Totals:**');
    expect(fullAnswer.files()).toHaveLength(8);
    // From the 8th on there is one folder
    vi.setSystemTime(new Date('2027-01-08T02:00:00Z'));
    const later = lies('', true);
    await czechia(PRAGUE, range, later);
    expect(later.files().filter((file) => file.startsWith(LIBUS) && file.includes('202612'))).toEqual([`${LIBUS} 12/202612`]);
  });

  it('a month that CHMI does not have reads no value, and a failed one brings in the next station', async () => {
    // Most of the range is there, so that the station still qualifies.
    const range = { start_date: '2026-10-01', end_date: '2026-11-02' };
    const missing = czechAnswering({ month: (_id, month) => (month === '202611' ? 404 : undefined) });
    expect(await czechia(PRAGUE, range, missing)).toContain('over 31 of 33 days');
    expect(missing.files().every((file) => file.startsWith(LIBUS))).toBe(true);
    const failing = czechAnswering({ month: (id, month) => (id === LIBUS && month === '202611' ? null : undefined) });
    expect(await czechia(PRAGUE, range, failing)).toContain('High, low and precipitation: Praha, Klementinum');
  });
});

describe('Czechia: who is asked', () => {
  it.each<[string, Place, string, number, boolean]>([
    ['Prague', PRAGUE, 'cz', 1, true],
    ['Dresden', { latitude: 51.0504, longitude: 13.7373, elevationM: 113 }, 'de', 1, false],
    ['Kłodzko', { latitude: 50.4346, longitude: 16.6614, elevationM: 300 }, 'pl', 1, false],
    ['Passau, in three boxes', { latitude: 48.5667, longitude: 13.4319, elevationM: 300 }, 'de', 1, false],
    ['Wrocław, outside the box', { latitude: 51.1079, longitude: 17.0385, elevationM: 120 }, 'pl', 0, false]
  ])('%s as a bare point: one lookup for all sections, and CHMI for Czechia only', async (_name, place, country, lookups, isShown) => {
    const czech = czechAnswering();
    const belgian = belgianAnswering();
    const german = { getStations: vi.fn(loggedFailure) } as unknown as DwdDailyService;
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => country);
    const text = textOf(await run(place, DECEMBER, { czech: czech.service, belgian: belgian.service, german, nominatim }));
    await settle();
    expect(reverseCountry).toHaveBeenCalledTimes(lookups);
    expect(text.includes(CZECH)).toBe(isShown);
    expect(czech.calls.length > 0).toBe(isShown);
    expect(belgian.calls).toEqual([]);
    if (!isShown) expect(text).toBe(textOf(await run(place, DECEMBER, { german, nominatim })));
  });

  it.each(['SK', 'de', 'pl', 'at'])('a saved place with the code %s: no lookup and no request', async (savedCode) => {
    const fake = czechAnswering();
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'cz');
    expect(await czechia(PRAGUE, DECEMBER, fake, { savedCode, nominatim })).toBe('');
    expect(fake.calls).toEqual([]);
    expect(reverseCountry).not.toHaveBeenCalled();
  });

  it('no station in reach, or none near the elevation: no file is asked for', async () => {
    const nowhere = czechAnswering();
    expect(await czechia({ latitude: 49.4, longitude: 15.6, elevationM: 500 }, DECEMBER, nowhere)).toBe('');
    expect(nowhere.calls).toEqual(['places']);
    for (const [elevationM, isShown] of [[502, true], [503, false]] as const) {
      const fake = czechAnswering();
      expect((await czechia({ latitude: 50.02, longitude: 14.72, elevationM }, DECEMBER, fake)) !== '').toBe(isShown);
      expect(fake.files().length > 0).toBe(isShown);
    }
  });
});

describe('Czechia: an answer that does not change', () => {
  it.each([
    ['the places', { getPlaces: loggedFailure }], ['the temperature page', { getTemperatureStations: loggedFailure }],
    ['the precipitation page', { getPrecipitationStations: loggedFailure }], ['each month file', { getMonth: loggedFailure }]
  ])('%s cannot be read', async (_name, over) => {
    const fake = czechAnswering({ over });
    expect(await czechia(PRAGUE, DECEMBER, fake)).toBe('');
    expect(fake.files()).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('the wait ends inside the read of a file: no further request and no text', async () => {
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const fake = czechAnswering({
      csv: (id, element) => {
        now += element === 'TMA' ? 11_999 : 1;
        return csvOf(id, element, madeCells('2025-01-01', '2025-12-31', 1));
      }
    });
    expect(await czechia(PRAGUE, JUNE, fake)).toBe('');
    expect(fake.files()).toEqual([`${LIBUS} TMA`, `${LIBUS} TMI`]);
    expect(logger.info).toHaveBeenCalledWith('Czech station history section omitted: wait expired', { service: 'CHMI' });
  });

  it('no elevation, or a failed main request: no file is asked for', async () => {
    const fake = czechAnswering();
    expect(await czechia({ ...PRAGUE, elevationM: null }, DECEMBER, fake)).toBe('');
    const failure = new ServiceUnavailableError('OpenMeteo', 'down');
    await expect(run(PRAGUE, DECEMBER, { czech: fake.service, country: 'cz', main: () => Promise.reject(failure) })).rejects.toBe(failure);
    await settle();
    expect(fake.files()).toEqual([]);
  });

  it('the real service: one log line for each failed file, with no station, place, month or URL', async () => {
    const get = vi.fn(async (url: string) => {
      if (url.includes('dly-')) throw { response: { status: 500 }, code: 'ERR_BAD_RESPONSE' };
      return { status: 200, data: url.endsWith('meta1.json') ? chmiPlaces() : url.endsWith('/temperature/') ? temperaturePage() : precipitationPage() };
    });
    vi.spyOn(axios, 'create').mockReturnValue({ get } as unknown as AxiosInstance);
    expect(await sectionOf(PRAGUE, DECEMBER, { country: 'cz', czech: new ChmiDailyService() }, CZECH)).toBe('');
    // Libuš and Klementinum.
    expect(vi.mocked(logger.warn).mock.calls).toEqual(Array(2).fill(
      ['Czech daily month file request failed', { service: 'CHMI', operation: 'getMonth', status: 500, code: 'ERR_BAD_RESPONSE' }]
    ));
    expect(get).toHaveBeenCalledTimes(5);
  });

  it('Cheb: the place of the days shown, not of today', async () => {
    const section = await czechia({ latitude: 50.0739, longitude: 12.36, elevationM: 460 }, { start_date: '1995-03-01', end_date: '1995-03-05' },
      czechAnswering({ csv: (id, element) => csvOf(id, element, madeCells('1995-01-01', '1995-12-31', 2)) }));
    expect(section).toContain('Cheb, 2.1 km from the point, elevation 471m.');
    expect(placeRow(CHEB, 1, 1)[0]).toBe(CHEB);
  });
});

describe('through the dispatch', () => {
  /** The answer of the real server to a call at the point, with the services spied. */
  async function called(place: Place, country: string, range: Range): Promise<string> {
    clearServiceCaches();
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-historical-be-cz-'));
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue(country);
    vi.spyOn(OpenMeteoService.prototype, 'getHistoricalWeather').mockImplementation(
      async (_latitude, _longitude, start, end, useHourly) => modelAnswer(place, start, end, useHourly === true)
    );
    const client = new Client({ name: 'historical-be-cz-test', version: '0.0.0' });
    try {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = createWeatherServer({ locationStore: new LocationStore(join(dir, 'locations.json')) });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const result = await client.callTool({
        name: 'get_historical_weather',
        arguments: { latitude: place.latitude, longitude: place.longitude, ...range }
      });
      expect(result.isError).toBeUndefined();
      return (result.content as Array<{ text: string }>)[0]!.text;
    } finally {
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('get_historical_weather at Brussels shows the Belgian section', async () => {
    const { calls, service } = belgianAnswering();
    vi.spyOn(RmiDailyService.prototype, 'getStations').mockImplementation(service.getStations);
    vi.spyOn(RmiDailyService.prototype, 'getDays').mockImplementation(service.getDays);
    const text = await called(BRUSSELS, 'be', WEEK);
    expect(text).toContain(BELGIAN);
    expect(text.lastIndexOf('\n## ')).toBe(text.indexOf(BELGIAN) - 1);
    expect(calls).toHaveLength(2);
  });

  it('get_historical_weather at Prague shows the Czech section', async () => {
    const { calls, service } = czechAnswering(recorded);
    for (const name of ['getPlaces', 'getTemperatureStations', 'getPrecipitationStations', 'getMonthFiles', 'getHistory', 'getMonth'] as const) {
      vi.spyOn(ChmiDailyService.prototype, name).mockImplementation(service[name] as never);
    }
    const text = await called(PRAGUE, 'cz', DECEMBER);
    expect(text).toContain(CZECH);
    expect(text.lastIndexOf('\n## ')).toBe(text.indexOf(CZECH) - 1);
    expect(calls).toEqual(['places', 'temperature', 'precipitation', `${LIBUS} 202612`]);
  });
});
