/**
 * The Austrian station section inside `get_historical_weather`: its text, where it lands in the answer, who is asked,
 * and what a failure or a point elsewhere leaves unchanged.
 *
 * Real handler, real parsers over the recordings of 2026-12-28, faked services. The baseline of each comparison is the
 * call without the new services.
 */
import { setImmediate as realHop } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeosphereDailyService } from '../../src/services/geosphereDaily.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { geosphereDaysParser, parseGeosphereDailyStations } from '../../src/utils/geosphereDaily.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { geosphereAnswer, madeAnswer, recordedEntries, stationListOf, type GeosphereAnswer } from '../helpers/geosphereDailyFixture.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-28T13:00:00Z');
const AUSTRIAN = '## Measured by GeoSphere Austria stations';

interface Place {
  latitude: number;
  longitude: number;
  elevationM: number | null;
}
const HOHE_WARTE: Place = { latitude: 48.2486, longitude: 16.3564, elevationM: 198 };
const SONNBLICK: Place = { latitude: 47.0541, longitude: 12.9583, elevationM: 3_105 };
const SALZBURG: Place = { latitude: 47.8, longitude: 13.045, elevationM: 430 };

const JANUARY = { start_date: '2025-01-01', end_date: '2025-01-10' };

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

const AUSTRIAN_LIST = parseGeosphereDailyStations(stationListOf(recordedEntries()));

type Body = (stationIds: readonly string[], startDate: string, endDate: string) => GeosphereAnswer;

/** The recorded ten days for the stations that were recorded; the others are not in the answer. */
const recordedJanuary: Body = (ids) => {
  const body = geosphereAnswer('vienna-2025-01');
  body.features = body.features.filter((feature) => ids.includes(String(feature.properties.station)));
  return body;
};

/** The same made values on every day, for the stations that are asked for. */
const madeDays =
  (values: Record<string, { tlmax: unknown; tlmin: unknown; rr: unknown; mark?: unknown }>): Body =>
  (ids, startDate, endDate) =>
    madeAnswer(
      startDate,
      expectedDates(startDate, endDate).length,
      Object.fromEntries(Object.entries(values).filter(([id]) => ids.includes(id)))
    );

interface AustrianFake {
  calls: string[];
  service: GeosphereDailyService;
}

function austrianAnswering(body: Body = recordedJanuary): AustrianFake {
  const calls: string[] = [];
  const service = {
    getStations: async () => {
      calls.push('stations');
      return AUSTRIAN_LIST;
    },
    getDays: async (stationIds: readonly string[], startDate: string, endDate: string) => {
      calls.push(`${stationIds.join(',')} ${startDate} ${endDate}`);
      return geosphereDaysParser({ stationIds, startDate, endDate })(body(stationIds, startDate, endDate));
    }
  } as unknown as GeosphereDailyService;
  return { calls, service };
}

/** A failure the service logged, as each request failure of the real one is. */
function loggedFailure(): Promise<never> {
  const error = new Error('Austrian daily station values request timed out');
  markLogged(error);
  return Promise.reject(error);
}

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

interface RunOptions {
  austrian?: GeosphereDailyService;
  units?: 'metric' | 'imperial';
  /** A saved place with this code, which may be anything (G261). Absent: bare coordinates. */
  savedCode?: unknown;
  nominatim?: NominatimService;
  main?: () => Promise<OpenMeteoHistoricalResponse>;
  noaa?: NOAAService;
}

function run(place: Place, range: { start_date: string; end_date: string }, options: RunOptions = {}): Promise<Result> {
  const { austrian, units = 'metric', nominatim, main, noaa = {} as NOAAService } = options;
  const store = {
    get: () => ({ name: 'Saved', latitude: place.latitude, longitude: place.longitude, country_code: options.savedCode })
  } as unknown as LocationStore;
  const where = 'savedCode' in options ? { location_name: 'saved' } : { latitude: place.latitude, longitude: place.longitude };
  const openMeteo = {
    getHistoricalWeather: async (_lat: number, _lon: number, start: string, end: string, hourly: boolean) =>
      main ? await main() : modelAnswer(place, start, end, hourly),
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
    nominatim ?? nominatimWithMock(async () => 'at').service,
    undefined,
    undefined,
    austrian
  );
}

function textOf(result: Result): string {
  expect(result.content).toHaveLength(1);
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

/** The section alone. What stands above it must be the answer without the new services, byte for byte. */
async function sectionOf(place: Place, range: { start_date: string; end_date: string }, options: RunOptions, heading: string): Promise<string> {
  const text = textOf(await run(place, range, options));
  const at = text.indexOf(heading);
  if (at < 0) return '';
  expect(text.slice(0, at)).toBe(textOf(await run(place, range, { ...options, austrian: undefined })));
  return text.slice(at);
}
const austria = (place: Place, range: { start_date: string; end_date: string }, body?: Body, options: RunOptions = {}): Promise<string> =>
  sectionOf(place, range, { ...options, austrian: austrianAnswering(body).service }, AUSTRIAN);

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
// Austria
// ---------------------------------------------------------------------------

describe('Austria: the text', () => {
  it('Hohe Warte, 1 to 10 January 2025, metric', async () => {
    expect(await austria(HOHE_WARTE, JANUARY)).toBe(`## Measured by GeoSphere Austria stations

*High, low and precipitation: Wien Hohe Warte, 0.0 km from the point, elevation 198m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2025-01-01 | -2°C | -4°C | trace |
| 2025-01-02 | 0°C | -4°C | 3.3 mm |
| 2025-01-03 | 4°C | -1°C | 0.1 mm |
| 2025-01-04 | 3°C | -1°C | 0.0 mm |
| 2025-01-05 | 1°C | -3°C | 3.7 mm |
| 2025-01-06 | 3°C | 0°C | 0.0 mm |
| 2025-01-07 | 6°C | -1°C | 0.1 mm |
| 2025-01-08 | 10°C | 1°C | trace |
| 2025-01-09 | 8°C | 4°C | 0.2 mm |
| 2025-01-10 | 9°C | 2°C | trace |

**Totals:** precipitation 7.4 mm · warmest high 10°C (Jan 8) · coldest low -4°C (Jan 2)

*High and low cover 18:00 UTC on the day before to 18:00 UTC on the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.*

*trace: less than 0.1 mm.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: GeoSphere Austria, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*`);
  });

  it('the same in imperial units: the total is converted once', async () => {
    const section = await austria(HOHE_WARTE, JANUARY, undefined, { units: 'imperial' });
    expect(section).toContain('| 2025-01-02 | 31°F | 25°F | 0.13 in |');
    expect(section).toContain('| 2025-01-04 | 38°F | 31°F | 0.00 in |');
    expect(section).toContain('**Totals:** precipitation 0.29 in · warmest high 50°F (Jan 8) · coldest low 25°F (Jan 2)');
    expect(section).toContain('0.0 mi from the point, elevation 650ft.');
  });

  it('60 days: the sentence and the totals, and no trace line without the word', async () => {
    const body = madeDays({ 5904: { tlmax: 5, tlmin: 1, rr: 0 }, 5925: { tlmax: 5, tlmin: 1, rr: 1 } });
    const section = await austria(HOHE_WARTE, { start_date: '2025-01-01', end_date: '2025-03-01' }, body);
    expect(section).not.toContain('| Date |');
    expect(section).toContain('Daily rows are shown for ranges up to 31 days.');
    expect(section).toContain('**Totals:** precipitation trace · warmest high 5°C (Jan 1) · coldest low 1°C (Jan 1)');
    expect(section).toContain('*trace: less than 0.1 mm.*');
  });

  it('says from 2002 back that earlier values may cover other hours', async () => {
    const LINE = '*GeoSphere states these hours for its automatic stations. They replaced manual ones step by step since the 1980s, so earlier values may cover other hours.*';
    const body = madeDays({ 5904: { tlmax: 5, tlmin: 1, rr: -1 } });
    const old = await austria(HOHE_WARTE, { start_date: '2002-12-31', end_date: '2003-01-05' }, body);
    expect(old).toContain(`These are not local calendar days.*\n\n${LINE}\n\n*The figures above`);
    expect(await austria(HOHE_WARTE, { start_date: '2003-01-01', end_date: '2003-01-05' }, body)).not.toContain('manual ones');
  });

  it('says that a value is not checked by hand yet, for a value shown only', async () => {
    const LINE = "*Some of these values are not checked by hand yet and can still change. GeoSphere's check can take up to 6 months.*";
    const range = { start_date: '2026-12-20', end_date: '2026-12-24' };
    const of = (mark: unknown, rr: unknown = -1): Promise<string> =>
      austria(HOHE_WARTE, range, madeDays({ 5904: { tlmax: 5, tlmin: 1, rr, mark } }));
    expect(await of(10)).toContain(`${LINE}\n\n*The figures above`);
    expect(await of(20)).not.toContain('checked by hand');
    expect(await of(null)).not.toContain('checked by hand');
    // The mark of a station that gives no product shown says nothing.
    const other = madeDays({ 5904: { tlmax: 5, tlmin: 1, rr: -1, mark: 20 }, 5925: { tlmax: 5, tlmin: 1, rr: -1, mark: 10 } });
    expect(await austria(HOHE_WARTE, range, other)).not.toContain('checked by hand');
  });

  it.each<[string, { tlmax: unknown; tlmin: unknown; rr: unknown }, string]>([
    ['the high alone', { tlmax: 5, tlmin: null, rr: null }, '*High covers 18:00 UTC on the day before to 18:00 UTC on the date. These are not local calendar days.*'],
    ['precipitation alone', { tlmax: null, tlmin: 1, rr: 2 }, '*Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.*']
  ])('%s has its own hours only', async (_name, values, line) => {
    expect(await austria(HOHE_WARTE, JANUARY, madeDays({ 5904: values }))).toContain(`\n\n${line}\n\n`);
  });

  it('a range that ends today ends at yesterday, and yesterday is shown although it is not due yet', async () => {
    vi.setSystemTime(new Date('2026-12-28T08:00:00Z'));
    const fake = austrianAnswering(madeDays({ 5904: { tlmax: 5, tlmin: 1, rr: 2 } }));
    const text = await sectionOf(HOHE_WARTE, { start_date: '2026-12-27', end_date: '2026-12-28' }, { austrian: fake.service }, AUSTRIAN);
    expect(fake.calls[1]).toMatch(/ 2026-12-27 2026-12-27$/);
    expect(text.match(/^\| 20.*/gm)).toEqual(['| 2026-12-27 | 5°C | 1°C | 2.0 mm |']);
  });

  it('yesterday counts against the coverage from 12:00 UTC on', async () => {
    const range = { start_date: '2026-12-24', end_date: '2026-12-27' };
    // Values on 24 to 26 only: three of three due days before noon, three of four after it.
    const body: Body = (_ids, start) => madeAnswer(start, 3, { 5904: { tlmax: 5, tlmin: 1, rr: 2 } });
    vi.setSystemTime(new Date('2026-12-28T11:59:00Z'));
    expect(await austria(HOHE_WARTE, range, body)).toContain('| 2026-12-27 | no value | no value | no value |');
    vi.setSystemTime(new Date('2026-12-28T12:00:00Z'));
    expect(await austria(HOHE_WARTE, range, body)).toBe('');
  });
});

describe('Austria: the stations', () => {
  it('a station with no value gives way, and each product has its own', async () => {
    const body = madeDays({
      5901: { tlmax: 21, tlmin: 11, rr: null },
      5904: { tlmax: null, tlmin: null, rr: null },
      4120: { tlmax: 25, tlmin: 15, rr: 4 }
    });
    const section = await austria(HOHE_WARTE, { start_date: '1955-06-08', end_date: '1955-06-10' }, body);
    expect(section).toMatch(/\*High and low: Wien Hohe Warte, 0\.0 km from the point, elevation 203m\. Precipitation: Wien Strebersdorf, \d\.\d km/);
    expect(section).toContain('| 1955-06-08 | 21°C | 11°C | 4.0 mm |');
  });

  it('Sonnblick: the station of the summit, and no valley one is asked for', async () => {
    const fake = austrianAnswering(madeDays({ 15411: { tlmax: -8, tlmin: -14, rr: 3 } }));
    const section = await sectionOf(SONNBLICK, JANUARY, { austrian: fake.service }, AUSTRIAN);
    expect(fake.calls).toEqual(['stations', '15411 2025-01-01 2025-01-10']);
    expect(section).toMatch(/elevation 3109m\.\*/);
  });
});

describe('Austria: who is asked', () => {
  it('Salzburg as a bare point: one lookup, one list, one request for the values', async () => {
    const fake = austrianAnswering(madeDays({ 6300: { tlmax: 2, tlmin: -3, rr: 0 } }));
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'at');
    expect(await sectionOf(SALZBURG, JANUARY, { austrian: fake.service }, AUSTRIAN)).toContain('| 2025-01-01 | 2°C | -3°C | trace |');
    fake.calls.length = 0;
    await run(SALZBURG, JANUARY, { austrian: fake.service, nominatim });
    expect(reverseCountry).toHaveBeenCalledTimes(1);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]).toBe('stations');
  });

  it.each<[string, Place, string, number]>([
    ['Bozen', { latitude: 46.4983, longitude: 11.3548, elevationM: 262 }, 'it', 1],
    ['Zürich', { latitude: 47.3769, longitude: 8.5417, elevationM: 408 }, 'ch', 0],
    ['Prague', { latitude: 50.0755, longitude: 14.4378, elevationM: 200 }, 'cz', 0],
    ['Munich', { latitude: 48.1374, longitude: 11.5755, elevationM: 519 }, 'de', 1],
    ['Denver', { latitude: 39.74, longitude: -104.99, elevationM: 1600 }, 'us', 0]
  ])('%s as a bare point: no request, and the same answer', async (_name, place, country, lookups) => {
    const fake = austrianAnswering();
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => country);
    const text = textOf(await run(place, JANUARY, { austrian: fake.service, nominatim }));
    await settle();
    expect(fake.calls).toEqual([]);
    expect(reverseCountry).toHaveBeenCalledTimes(lookups);
    expect(text).toBe(textOf(await run(place, JANUARY, { nominatim })));
  });

  it.each(['IT', 'ch', 'de'])('a saved place with the code %s: no lookup and no request', async (savedCode) => {
    const fake = austrianAnswering();
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'at');
    const text = textOf(await run(SALZBURG, JANUARY, { austrian: fake.service, savedCode, nominatim }));
    expect(text).not.toContain(AUSTRIAN);
    expect(fake.calls).toEqual([]);
    expect(reverseCountry).not.toHaveBeenCalled();
  });

  it.each<[unknown, number]>([['AT', 0], [7, 1], [{ code: 'at' }, 1], ['', 1]])(
    'a saved place with the code %j: %i lookups, and the section',
    async (savedCode, lookups) => {
      const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'at');
      const text = textOf(await run(HOHE_WARTE, JANUARY, { austrian: austrianAnswering().service, savedCode, nominatim }));
      expect(text).toContain(AUSTRIAN);
      expect(reverseCountry).toHaveBeenCalledTimes(lookups);
    }
  );
});

describe('Austria: an answer that does not change', () => {
  it('the list fails, or only the values do', async () => {
    const baseline = textOf(await run(HOHE_WARTE, JANUARY));
    for (const failing of [{ getStations: loggedFailure }, { getDays: loggedFailure }]) {
      const service = { ...austrianAnswering().service, ...failing } as unknown as GeosphereDailyService;
      expect(textOf(await run(HOHE_WARTE, JANUARY, { austrian: service }))).toBe(baseline);
    }
    // The service logged both, so the section adds no line.
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('the values come after the wait', async () => {
    let now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const fake = austrianAnswering();
    const { getDays } = fake.service;
    const service = {
      ...fake.service,
      getDays: async (...args: Parameters<typeof getDays>) => {
        const days = await getDays(...args);
        now += 12_000;
        return days;
      }
    } as unknown as GeosphereDailyService;
    expect(textOf(await run(HOHE_WARTE, JANUARY, { austrian: service }))).toBe(textOf(await run(HOHE_WARTE, JANUARY)));
    expect(logger.info).toHaveBeenCalledWith('Austrian station history section omitted: wait expired', { service: 'GeoSphere' });
  });

  it.each<[string, Place]>([
    ['no elevation', { ...HOHE_WARTE, elevationM: null }],
    ['an elevation with no station near it', { ...HOHE_WARTE, elevationM: 1_500 }]
  ])('%s: no request for values', async (_name, place) => {
    const fake = austrianAnswering();
    const text = textOf(await run(place, JANUARY, { austrian: fake.service }));
    await settle();
    expect(text).not.toContain(AUSTRIAN);
    expect(fake.calls.filter((call) => call !== 'stations')).toEqual([]);
  });

  it('the main request fails: its own error, and no request for values', async () => {
    const fake = austrianAnswering();
    const failure = new ServiceUnavailableError('OpenMeteo', 'down');
    const pending = run(HOHE_WARTE, JANUARY, { austrian: fake.service, main: () => Promise.reject(failure) });
    await expect(pending).rejects.toBe(failure);
    await settle();
    expect(fake.calls.filter((call) => call !== 'stations')).toEqual([]);
  });

  it('the main request fails while the country is looked up: not even the list is asked for', async () => {
    const fake = austrianAnswering();
    let answer!: (country: string) => void;
    const { service: nominatim, reverseCountry } = nominatimWithMock(() => new Promise((resolve) => (answer = resolve)));
    const pending = run(HOHE_WARTE, JANUARY, { austrian: fake.service, nominatim, main: () => Promise.reject(new Error('down')) });
    await expect(pending).rejects.toThrow('down');
    expect(reverseCountry).toHaveBeenCalledTimes(1);
    answer('at');
    await settle();
    expect(fake.calls).toEqual([]);
  });
});
