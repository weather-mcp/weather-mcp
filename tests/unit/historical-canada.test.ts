/**
 * The Canadian station section inside `get_historical_weather`: its text, where it lands in the answer, who is asked, and
 * what a failure, a border point or a point in the US leaves unchanged.
 *
 * Real handler, real parsers over the recordings of 2026-12-30 and over made bodies, faked services. The baseline of each
 * comparison is the call without the new service.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { EcccDailyService } from '../../src/services/ecccDaily.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { ecccDaysParser, parseEcccDailyStations, type EcccDailyRequest } from '../../src/utils/ecccDaily.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';
import { ecccDays, ecccStationList, madeDays, madeStation, wholeBody, type EcccBody } from '../helpers/ecccDailyFixture.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-30T19:00:00Z');

interface Place {
  latitude: number;
  longitude: number;
  elevationM: number | null;
}
const TORONTO: Place = { latitude: 43.65, longitude: -79.38, elevationM: 90 };
const BARRIE: Place = { latitude: 44.39, longitude: -79.69, elevationM: 230 };
const HALIFAX: Place = { latitude: 44.65, longitude: -63.57, elevationM: 20 };
const WINDSOR: Place = { latitude: 42.31, longitude: -83.04, elevationM: 185 };
const DETROIT: Place = { latitude: 42.33, longitude: -83.05, elevationM: 185 };
const SAINT_PIERRE: Place = { latitude: 46.78, longitude: -56.17, elevationM: 20 };
const SISIMIUT: Place = { latitude: 66.94, longitude: -53.67, elevationM: 20 };
const DENVER: Place = { latitude: 39.74, longitude: -104.99, elevationM: 1600 };

interface Range {
  start_date: string;
  end_date: string;
}
const NOVEMBER: Range = { start_date: '2026-11-01', end_date: '2026-11-30' };
const WEEK: Range = { start_date: '2026-12-10', end_date: '2026-12-19' };

interface Fake {
  calls: string[];
  service: EcccDailyService;
}
type Body = (request: EcccDailyRequest) => EcccBody;
const RECORDED: Record<string, () => EcccBody> = {
  '6158355 2026-11-01': () => ecccDays('toronto-2026-11'),
  '6115099 1985-07-01': () => ecccDays('midhurst-1985-07'),
  '8202200 1960-01-01': () => ecccDays('halifax-1960-01')
};
const recorded: Body = ({ stationId, startDate }) => RECORDED[`${stationId} ${startDate}`]?.() ?? wholeBody([]);

function canadian(body: Body = recorded, stations: () => EcccBody = () => ecccStationList()): Fake {
  const calls: string[] = [];
  const service = {
    getStations: async () => {
      calls.push('stations');
      return parseEcccDailyStations(stations()).stations;
    },
    getDays: async (request: EcccDailyRequest) => {
      calls.push(`days ${request.stationId} ${request.startDate} ${request.endDate}`);
      return ecccDaysParser(request, Date.now)(body(request));
    }
  };
  return { calls, service: service as unknown as EcccDailyService };
}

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

interface RunOptions {
  eccc?: Fake;
  units?: 'metric' | 'imperial';
  /** A saved place with this code. Absent: bare coordinates. */
  savedCode?: unknown;
  /** What the lookup by coordinates says. */
  country?: string;
  lookups?: string[];
}

async function run(place: Place, range: Range, options: RunOptions = {}): Promise<string> {
  const { eccc, units = 'metric', country = 'ca', lookups = [] } = options;
  const store = {
    get: () => ({ name: 'Saved', latitude: place.latitude, longitude: place.longitude, country_code: options.savedCode })
  } as unknown as LocationStore;
  const where = 'savedCode' in options ? { location_name: 'saved' } : { latitude: place.latitude, longitude: place.longitude };
  const openMeteo = {
    getHistoricalWeather: async (_lat: number, _lon: number, start: string, end: string, hourly: boolean) => modelAnswer(place, start, end, hourly),
    getArchiveZone: async (latitude: number, longitude: number) => guessTimezoneFromCoords(latitude, longitude),
    getWeatherDescription: () => 'WX'
  } as unknown as OpenMeteoService;
  const nominatim = nominatimWithMock(async () => {
    lookups.push('lookup');
    return country;
  }).service;
  const result = await handleGetHistoricalWeather(
    { units, ...where, ...range }, {} as NOAAService, openMeteo, store, {} as GeocodingService,
    undefined, undefined, undefined, nominatim, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, eccc?.service
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

/** The section alone. What stands above it must be the answer without the new service, byte for byte. */
async function sectionOf(place: Place, range: Range, options: RunOptions): Promise<string> {
  const text = await run(place, range, options);
  const without = await run(place, range, { ...options, eccc: undefined });
  expect(text.slice(0, without.length)).toBe(without);
  return text.slice(without.length).replace(/^\n+/, '');
}
const rowsOf = (section: string): string[] => section.match(/^\| \d{4}.*/gm) ?? [];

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

describe('the section', () => {
  it('Toronto, November 2026: one station, one missing day, stated hours', async () => {
    const eccc = canadian();
    const section = await sectionOf(TORONTO, NOVEMBER, { eccc });
    expect(section.replace(/(\| 2026-11-0[34].*\n)[^]*?(?=\| 2026-11-17)/, '$1')).toBe(`## Measured at climate stations (Environment Canada)

*High, low and precipitation: TORONTO CITY, 2.1 km from the point, elevation 113m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-11-01 | 18°C | 7°C | 0.0 mm |
| 2026-11-02 | 17°C | 9°C | 0.0 mm |
| 2026-11-03 | 21°C | 14°C | 0.0 mm |
| 2026-11-17 | 14°C | 4°C | 0.0 mm |
| 2026-11-18 | no value | no value | no value |
| 2026-11-19 | 16°C | 6°C | 0.0 mm |
| 2026-11-20 | 16°C | 8°C | 0.0 mm |
| 2026-11-21 | 13°C | 5°C | 0.0 mm |
| 2026-11-22 | 16°C | 5°C | 0.0 mm |
| 2026-11-23 | 13°C | 1°C | 0.0 mm |
| 2026-11-24 | 4°C | -1°C | 0.0 mm |
| 2026-11-25 | 5°C | -2°C | 0.0 mm |
| 2026-11-26 | 8°C | 2°C | 17.9 mm |
| 2026-11-27 | 5°C | 3°C | 5.7 mm |
| 2026-11-28 | 10°C | 4°C | 0.5 mm |
| 2026-11-29 | 9°C | 6°C | 4.3 mm |
| 2026-11-30 | 8°C | 5°C | 2.7 mm |

**Totals:** precipitation 47.8 mm over 29 of 30 days · warmest high 21°C (Nov 3) over 29 of 30 days · coldest low -2°C (Nov 25) over 29 of 30 days

*High, low and precipitation cover 06:00 UTC on the date to 06:00 UTC on the next day, as ECCC states for stations that work around the clock. These are not local calendar days.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada. Licence: https://eccc-msc.github.io/open-data/en/licence/. This server chose the stations and days and converted the units.*`);
    expect(eccc.calls).toEqual(['stations', 'days 6158355 2026-11-01 2026-11-30']);
  });

  it('near Barrie, July 1985: an uncertain amount and a sum of two days are no amount of the day, and are counted', async () => {
    const section = await sectionOf(BARRIE, { start_date: '1985-07-01', end_date: '1985-07-31' }, { eccc: canadian() });
    const rows = rowsOf(section);
    expect([rows[1], rows[4], rows[5], rows[21]]).toEqual([
      '| 1985-07-02 | 24°C | 17°C† | 16.2 mm |', '| 1985-07-05 | 30°C | 19°C | no value |',
      '| 1985-07-06 | 28°C | 14°C | no value |', '| 1985-07-22 | 21°C | 12°C | trace |'
    ]);
    expect(section).toMatch(/\*\*Totals:\*\* precipitation [\d.]+ mm over 29 of 31 days/);
    expect(section).toContain('*High, low and precipitation: the data does not say at which hours the values were read. ECCC states that, at a station with no hourly reports,');
    expect(section).toContain('*Precipitation on 2 days reads "no value" although it fell or may have fallen: ECCC marks the amount as uncertain, or gives one sum for several days. The total leaves it out.*');
    expect(section).toContain('*† estimated by ECCC, not measured.');
    expect(section).toContain('*trace: less than 0.2 mm.*');
    expect(section).not.toContain('32.2');
  });

  it('Halifax, January 1960: the older hours', async () => {
    const section = await sectionOf(HALIFAX, { start_date: '1960-01-01', end_date: '1960-01-31' }, { eccc: canadian() });
    expect(section).toContain('*High, low and precipitation: HALIFAX, ');
    expect(rowsOf(section)[6]).toBe('| 1960-01-07 | -4°C | -11°C | trace |');
    expect(section).toContain('Before that, high and precipitation ended at 12:00 UTC on the next day and the low at 00:00 UTC');
    expect(section).not.toContain('uncertain');
  });

  it('imperial units convert each value once', async () => {
    const section = await sectionOf(TORONTO, NOVEMBER, { eccc: canadian(), units: 'imperial' });
    expect(rowsOf(section)[25]).toBe('| 2026-11-26 | 46°F | 35°F | 0.70 in |');
    expect(section).toContain('1.3 mi from the point');
  });

  it('a station with too few days gives way, for each product on its own, and none is asked twice', async () => {
    const dates = expectedDates(WEEK.start_date, WEEK.end_date);
    const eccc = canadian(({ stationId, startDate, endDate }) =>
      madeDays(stationId, startDate, endDate, (date) => ({
        ...(stationId === '6158355' && dates.indexOf(date) < 3 && { TOTAL_PRECIPITATION: null, TOTAL_PRECIPITATION_FLAG: 'M' }),
        ...(stationId === '6158731' && { TOTAL_PRECIPITATION: 2.5 })
      }))
    );
    const section = await sectionOf(TORONTO, WEEK, { eccc });
    expect(section).toMatch(/\*High and low: TORONTO CITY, .* Precipitation: TORONTO LESTER B\. PEARSON INTL, /);
    expect(section).toContain('precipitation 25.0 mm');
    // The automatic station at the island airport is never asked for its amounts.
    expect(eccc.calls.slice(1).map((call) => call.split(' ')[1])).toEqual(['6158355', '6158731']);
  });

  it('tries four stations for each product at most', async () => {
    const near = (index: number, over: Record<string, unknown> = {}) => madeStation(`100000${index}`, TORONTO.latitude + index / 100, TORONTO.longitude, over);
    const auto = { STATION_TYPE: 'Aviation-Auto' };
    const list = () => ecccStationList([...[1, 2, 3, 4, 5].map((index) => near(index, auto)), ...[6, 7, 8, 9].map((index) => near(index))]);
    const eccc = canadian(undefined, list);
    expect(await sectionOf(TORONTO, WEEK, { eccc })).toBe('');
    expect(eccc.calls.slice(1).map((call) => call.split(' ')[1]!.at(-1))).toEqual(['1', '2', '3', '4', '6', '7', '8', '9']);
  });

  it('a station that fails brings in the next one, and a failed list ends the section', async () => {
    const eccc = canadian(({ stationId, startDate, endDate }) => madeDays(stationId, startDate, endDate));
    const { getDays } = eccc.service;
    eccc.service.getDays = async (request) => (request.stationId === '6158355' ? loggedFailure() : getDays(request));
    const section = await sectionOf(TORONTO, WEEK, { eccc });
    expect(section).toContain('*High and low: TORONTO BILLY BISHOP TORONTO CITY AIRPORT, ');
    const failed = canadian();
    failed.service.getStations = loggedFailure;
    expect(await sectionOf(TORONTO, NOVEMBER, { eccc: failed })).toBe('');
    expect(warn).not.toHaveBeenCalled();
  });

  it('a name of the upstream cannot break the text', async () => {
    const list = () => ecccStationList([madeStation('1000001', 43.66, -79.38, { STATION_NAME: 'A*B`\n## C' })]);
    const eccc = canadian(({ stationId, startDate, endDate }) => madeDays(stationId, startDate, endDate), list);
    const section = await sectionOf(TORONTO, WEEK, { eccc });
    expect(section.match(/^## /gm)).toHaveLength(1);
  });

  it('nothing is shown with no elevation or far above the stations', async () => {
    for (const elevationM of [null, 900]) expect(await sectionOf({ ...TORONTO, elevationM }, NOVEMBER, { eccc: canadian() })).toBe('');
  });
});

describe('who is asked', () => {
  const quiet = async (place: Place, options: Omit<RunOptions, 'eccc'>, lookups: number): Promise<void> => {
    const [eccc, seen] = [canadian(), [] as string[]];
    expect(await run(place, NOVEMBER, { ...options, eccc, lookups: seen })).toBe(await run(place, NOVEMBER, options));
    expect(eccc.calls).toEqual([]);
    expect(seen).toHaveLength(lookups);
  };

  it('nobody for Windsor, Detroit and Denver without a code or with that of the US, and no lookup', async () => {
    for (const place of [WINDSOR, DETROIT, DENVER]) {
      await quiet(place, {}, 0);
      await quiet(place, { savedCode: '' }, 0);
      await quiet(place, { savedCode: 7 }, 0);
      await quiet(place, { savedCode: 'US' }, 0);
    }
    // Outside the wide box too.
    await quiet(DENVER, { savedCode: 'CA' }, 0);
  });

  it('nobody for Saint-Pierre and Sisimiut, and no lookup', async () => {
    for (const place of [SAINT_PIERRE, SISIMIUT]) await quiet(place, { country: 'fr' }, 0);
  });

  it.each(['CA', 'ca'])('Windsor with the code %s has the section, with no lookup', async (savedCode) => {
    const lookups: string[] = [];
    const eccc = canadian(({ stationId, startDate, endDate }) => madeDays(stationId, startDate, endDate));
    const section = await sectionOf(WINDSOR, NOVEMBER, { eccc, savedCode, lookups });
    // The airport of Windsor is an automatic aviation station: no precipitation.
    expect(section).toContain('*High and low: WINDSOR, 7.9 km from the point, elevation 190m.*');
    expect(eccc.calls).toEqual(['stations', 'days 6139530 2026-11-01 2026-11-30']);
    expect(lookups).toEqual([]);
  });

  it('nobody for a known other country, nor when the lookup says another one or none', async () => {
    await quiet(TORONTO, { savedCode: 'US' }, 0);
    await quiet(TORONTO, { country: 'us' }, 1);
    await quiet(TORONTO, { country: '' }, 1);
  });

  it('a saved code in capitals is enough, with no lookup', async () => {
    const lookups: string[] = [];
    expect(await sectionOf(TORONTO, NOVEMBER, { eccc: canadian(), savedCode: 'CA', lookups })).toContain('(Environment Canada)');
    expect(lookups).toEqual([]);
  });
});
