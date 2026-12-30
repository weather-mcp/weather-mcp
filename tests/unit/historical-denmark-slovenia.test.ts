/**
 * The station sections for Denmark with Greenland (DMI) and Slovenia (ARSO) inside `get_historical_weather`: their text,
 * where they land in the answer, who is asked, and what a failure or a point elsewhere leaves unchanged.
 *
 * Real handler, real parsers over the recordings of 2026-12-30 and over bodies that say that they are made, faked
 * services. The baseline of each comparison is the call without the new services.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { ArsoDailyService } from '../../src/services/arsoDaily.js';
import type { DmiDailyService } from '../../src/services/dmiDaily.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { arsoDaysParser, parseArsoDailyStations } from '../../src/utils/arsoDaily.js';
import { dmiDailyParser, dmiDailyStationsParser, dmiHourlyParser, type DmiDailyRequest } from '../../src/utils/dmiDaily.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';
import { arsoAnswer, arsoFixture } from '../helpers/arsoDailyFixture.js';
import { collection, dmiDaily, dmiHourly, dmiStationList, madeDays, madeHours, type DmiBody, type DmiSeries } from '../helpers/dmiDailyFixture.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-30T12:30:00Z');

interface Place {
  latitude: number;
  longitude: number;
  elevationM: number | null;
}
const COPENHAGEN: Place = { latitude: 55.68, longitude: 12.57, elevationM: 10 };
const NUUK: Place = { latitude: 64.18, longitude: -51.7, elevationM: 40 };
const TORSHAVN: Place = { latitude: 62.01, longitude: -6.77, elevationM: 40 };
const LJUBLJANA: Place = { latitude: 46.05, longitude: 14.51, elevationM: 300 };

interface Range {
  start_date: string;
  end_date: string;
}
const DECEMBER: Range = { start_date: '2026-12-20', end_date: '2026-12-29' };
const NEW_YEAR: Range = { start_date: '2025-12-30', end_date: '2026-01-03' };

interface Fake<S> {
  calls: string[];
  service: S;
}
type Body = (request: DmiDailyRequest) => DmiBody;

/** The recorded body of a question about December 2026, else an empty page. */
const recordedHours: Body = ({ stationId, element }) => {
  const name: DmiSeries | undefined = stationId === '06186' && element !== 'precip' ? element : stationId === '05735' ? 'precip' : undefined;
  return name ? dmiHourly(name) : collection([]);
};
const recordedDays: Body = (request) => (recordedHours(request).features.length > 0 ? dmiDaily(request.element) : collection([]));

function danish(hours: Body = recordedHours, days: Body = recordedDays, stations: () => DmiBody = () => dmiStationList('2026-12')): Fake<DmiDailyService> {
  const calls: string[] = [];
  const nameOf = ({ stationId, element, startDate, endDate }: DmiDailyRequest): string => `${stationId} ${element} ${startDate} ${endDate}`;
  const service = {
    getStations: async (from: string, to: string) => {
      calls.push(`stations ${from} ${to}`);
      return dmiDailyStationsParser(from, to)(stations()).stations;
    },
    getHours: async (request: DmiDailyRequest) => {
      calls.push(`hours ${nameOf(request)}`);
      return dmiHourlyParser(request)(hours(request));
    },
    getDays: async (request: DmiDailyRequest) => {
      calls.push(`days ${nameOf(request)}`);
      return dmiDailyParser(request)(days(request));
    }
  };
  return { calls, service: service as unknown as DmiDailyService };
}

function slovenian(
  body: (ids: readonly string[]) => string = () => arsoFixture('december-2026'),
  stations: () => string = () => arsoFixture('stations-2026-12')
): Fake<ArsoDailyService> {
  const calls: string[] = [];
  const service = {
    getStations: async (from: string, to: string) => {
      calls.push(`stations ${from} ${to}`);
      return parseArsoDailyStations(stations()).stations;
    },
    getDays: async (ids: readonly string[], startDate: string, endDate: string) => {
      calls.push(`days ${ids.join(',')} ${startDate} ${endDate}`);
      // The recording ends a day later.
      const days = arsoDaysParser({ stationIds: ['1828', '1895', ...ids], startDate, endDate: endDate === '2026-12-29' ? '2026-12-30' : endDate })(body(ids));
      return new Map([...days].filter(([id]) => ids.includes(id)));
    }
  };
  return { calls, service: service as unknown as ArsoDailyService };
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
  dmi?: Fake<DmiDailyService>;
  arso?: Fake<ArsoDailyService>;
  units?: 'metric' | 'imperial';
  /** A saved place with this code. Absent: bare coordinates. */
  savedCode?: unknown;
  /** What the lookup by coordinates says. */
  country?: string;
  lookups?: string[];
}

async function run(place: Place, range: Range, options: RunOptions = {}): Promise<string> {
  const { dmi, arso, units = 'metric', country = 'dk', lookups = [] } = options;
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
    dmi?.service, arso?.service
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

/** The section alone. What stands above it must be the answer without the new services, byte for byte. */
async function sectionOf(place: Place, range: Range, options: RunOptions): Promise<string> {
  const text = await run(place, range, options);
  const without = await run(place, range, { ...options, dmi: undefined, arso: undefined });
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

describe('Denmark', () => {
  it('Copenhagen, 20 to 29 December 2026: two stations, and a sum that the hours do not confirm reads "no value"', async () => {
    const dmi = danish();
    expect(await sectionOf(COPENHAGEN, DECEMBER, { dmi })).toBe(`## Measured by DMI stations (Denmark)

*High and low: Landbohøjskolen, 1.8 km from the point, elevation 7m. Precipitation: Botanisk Have, 0.8 km from the point, elevation 14m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-20 | 6°C | 5°C | 11.5 mm |
| 2026-12-21 | 6°C | 5°C | 3.6 mm |
| 2026-12-22 | 6°C | 5°C | 0.1 mm |
| 2026-12-23 | 6°C | 5°C | no value |
| 2026-12-24 | 6°C | 5°C | 9.6 mm |
| 2026-12-25 | 8°C | 5°C | 0.9 mm |
| 2026-12-26 | 9°C | 7°C | 0.2 mm |
| 2026-12-27 | 8°C | 5°C | 1.0 mm |
| 2026-12-28 | 8°C | 5°C | 2.4 mm |
| 2026-12-29 | 7°C | 5°C | 0.2 mm |

**Totals:** precipitation 29.5 mm over 9 of 10 days · warmest high 9°C (Dec 26) · coldest low 5°C (Dec 21)

*High, low and precipitation cover the calendar day in Danish time.*

*DMI can replace a missing or wrong value with an estimate and does not mark it. So this section has only the days on which the station's own measurements for every hour give the same value. Another day has no value here.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Danish Meteorological Institute (DMI), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days, left out the values that it could not confirm and converted the units.*`);
    expect(dmi.calls).toEqual([
      'stations 2026-12-20 2026-12-29',
      ...['high', 'low'].flatMap((element) => [`hours 06186 ${element} 2026-12-20 2026-12-29`, `days 06186 ${element} 2026-12-20 2026-12-29`]),
      'hours 05735 precip 2026-12-20 2026-12-29', 'days 05735 precip 2026-12-20 2026-12-29'
    ]);
  });

  it('in imperial units each value is converted once', async () => {
    const section = await sectionOf(COPENHAGEN, DECEMBER, { dmi: danish(), units: 'imperial' });
    expect(rowsOf(section)[0]).toBe('| 2026-12-20 | 42°F | 41°F | 0.45 in |');
    expect(section).toContain('1.1 mi from the point');
  });

  it('a station whose daily values are all estimates gives way, and three stations are tried at most', async () => {
    const twenty = (request: DmiDailyRequest): DmiBody => madeDays(request, () => 20);
    const nothing = danish(() => collection([]), twenty);
    expect(await sectionOf(COPENHAGEN, DECEMBER, { dmi: nothing })).toBe('');
    // A station with no hours is not asked for its daily values.
    expect(nothing.calls.filter((call) => call.startsWith('days'))).toEqual([]);
    expect(nothing.calls.filter((call) => /^hours \d+ high/.test(call))).toHaveLength(3);
    expect(nothing.calls.filter((call) => /^hours \d+ precip/.test(call))).toHaveLength(3);

    const wrong = danish((request) => madeHours(request, () => (request.stationId === '06186' ? 19 : 20)), twenty);
    const section = await sectionOf(COPENHAGEN, DECEMBER, { dmi: wrong });
    expect(section).toContain('*High and low: ');
    expect(section).not.toContain('Landbohøjskolen');
  });

  it('needs 80 % of the due days, and shows a trace as the word', async () => {
    const dates = expectedDates('2026-12-20', '2026-12-29');
    const missing = (count: number) => danish(
      (request) => madeHours(request, (date, hour) => (dates.indexOf(date) < count && hour === 5 ? undefined : request.element === 'precip' ? (hour === 7 ? -0.1 : 0) : 4)),
      (request) => madeDays(request, () => (request.element === 'precip' ? -0.1 : 4))
    );
    const section = await sectionOf(COPENHAGEN, DECEMBER, { dmi: missing(2) });
    expect(rowsOf(section).slice(1, 3)).toEqual(['| 2026-12-21 | no value | no value | no value |', '| 2026-12-22 | 4°C | 4°C | trace |']);
    expect(section).toContain('**Totals:** precipitation trace over 8 of 10 days');
    expect(section).toContain('*trace: less than 0.1 mm.*');
    expect(await sectionOf(COPENHAGEN, DECEMBER, { dmi: missing(3) })).toBe('');
  });

  it('a failed low leaves the high, and a failed high brings in the next station', async () => {
    const failing = (element: string): Fake<DmiDailyService> => {
      const dmi = danish((request) => madeHours(request, () => 4), (request) => madeDays(request, () => 4));
      const { getHours } = dmi.service;
      dmi.service.getHours = async (request) => (request.stationId === '06186' && request.element === element ? loggedFailure() : getHours(request));
      return dmi;
    };
    const noLow = await sectionOf(COPENHAGEN, DECEMBER, { dmi: failing('low') });
    expect(noLow).toContain('*High: Landbohøjskolen');
    expect(noLow).toContain('| Date | High |\n');
    expect(noLow).toContain('*High covers the calendar day in Danish time.*');
    const noHigh = await sectionOf(COPENHAGEN, DECEMBER, { dmi: failing('high') });
    expect(noHigh).toContain('*High and low: ');
    expect(noHigh).not.toContain('Landbohøjskolen');
    expect(warn).not.toHaveBeenCalled();
  });

  describe('a station whose lows contradict its highs', () => {
    const dates = expectedDates(DECEMBER.start_date, DECEMBER.end_date);
    /** High 5 and amount 1 everywhere, low 1, but low 6 on the first days at some stations. */
    const at = (contradictions: Record<string, number>, rain = 1): Fake<DmiDailyService> => {
      const valueOf = ({ stationId, element }: DmiDailyRequest, date: string): number =>
        element === 'high' ? 5 : element === 'precip' ? rain : dates.indexOf(date) < (contradictions[stationId] ?? 0) ? 6 : 1;
      return danish(
        (request) => madeHours(request, (date, hour) => (request.element === 'precip' ? (hour === 0 ? valueOf(request, date) : 0) : valueOf(request, date))),
        (request) => madeDays(request, (date) => (request.element === 'precip' ? 1 : valueOf(request, date)))
      );
    };
    const triesOf = (dmi: Fake<DmiDailyService>, element: string): string[] => [
      ...new Set(dmi.calls.filter((call) => call.split(' ')[2] === element).map((call) => call.split(' ')[1]!))
    ];

    it('gives way to the next one when too few days are left', async () => {
      const few = await sectionOf(COPENHAGEN, DECEMBER, { dmi: at({ '06186': 2 }) });
      expect(few).toContain('Landbohøjskolen');
      expect(rowsOf(few).slice(1, 3)).toEqual(['| 2026-12-21 | no value | no value | 1.0 mm |', '| 2026-12-22 | 5°C | 1°C | 1.0 mm |']);
      const dmi = at({ '06186': 3 });
      const section = await sectionOf(COPENHAGEN, DECEMBER, { dmi });
      expect(section).not.toContain('Landbohøjskolen');
      expect(rowsOf(section)[0]).toBe('| 2026-12-20 | 5°C | 1°C | 1.0 mm |');
      expect(triesOf(dmi, 'low')).toHaveLength(2);
    });

    it('never takes more than 15 requests, and precipitation keeps its own', async () => {
      const [, second] = triesOf(danishTries, 'high');
      const both = { '06186': 10, [second!]: 10 };
      const dry = at(both, 2);
      expect(await sectionOf(COPENHAGEN, DECEMBER, { dmi: dry })).toBe('');
      expect(dry.calls).toHaveLength(15);
      expect(triesOf(dry, 'precip')).toHaveLength(3);
      // With no gauge near, there is room for the third station.
      const body = dmiStationList('2026-12');
      for (const { geometry, properties } of body.features) {
        const [longitude, latitude] = (geometry as { coordinates: number[] }).coordinates;
        const isNear = Math.abs(longitude! - COPENHAGEN.longitude) < 1 && Math.abs(latitude! - COPENHAGEN.latitude) < 1;
        if (isNear) properties.parameterId = (properties.parameterId as string[]).filter((id) => id !== 'acc_precip');
      }
      const alone = at(both);
      const list = danish(undefined, undefined, () => body);
      alone.service.getStations = list.service.getStations;
      const section = await sectionOf(COPENHAGEN, DECEMBER, { dmi: alone });
      expect(rowsOf(section)[0]).toBe('| 2026-12-20 | 5°C | 1°C |');
      expect(triesOf(alone, 'low')).toHaveLength(3);
    });

    it('begins no station for high and low that would need a sixteenth request', async () => {
      const [first, second] = triesOf(danishTries, 'high');
      const dmi = at({ [second!]: 10 }, 2);
      const { getHours } = dmi.service;
      dmi.service.getHours = async (request) => {
        const hours = await getHours(request);
        return request.stationId === first && request.element === 'high' ? new Map() : hours;
      };
      expect(await sectionOf(COPENHAGEN, DECEMBER, { dmi })).toBe('');
      // Six are sent then, four would come and six are kept for precipitation: 16.
      expect(dmi.calls.map((call) => call.split(' ').slice(0, 3).join(' '))).toEqual([
        'stations 2026-12-20 2026-12-29',
        `hours ${first} high`,
        ...['high', 'low'].flatMap((element) => [`hours ${second} ${element}`, `days ${second} ${element}`]),
        ...triesOf(danishTries, 'precip').flatMap((id) => [`hours ${id} precip`, `days ${id} precip`])
      ]);
      expect(dmi.calls).toHaveLength(12);
    });

    /** The three stations that are tried for the high. */
    let danishTries: Fake<DmiDailyService>;
    beforeEach(async () => {
      danishTries = danish(() => collection([]));
      await run(COPENHAGEN, DECEMBER, { dmi: danishTries });
    });
  });

  it('Greenland has its own heading and hours, over New Year', async () => {
    const range = { start_date: '2025-12-29', end_date: '2026-01-03' };
    // Highs from the recordings only.
    const only = (body: DmiBody): Body => ({ element }) => (element === 'high' ? body : collection([]));
    const section = await sectionOf(NUUK, range, { dmi: danish(only(dmiHourly('nuuk')), only(dmiDaily('nuuk'))), country: 'gl' });
    expect(section).toMatch(/^## Measured by DMI stations \(Greenland\)\n\n\*High: Nuuk, 1\.\d km from the point, elevation \d+m\.\*/);
    expect(rowsOf(section).map((row) => row.split(' | ')[0])).toHaveLength(6);
    expect(rowsOf(section)[2]).toBe('| 2025-12-31 | no value |');
    expect(section).toContain('*High covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.*');
  });
});

describe('Slovenia', () => {
  it('Ljubljana, 20 to 29 December 2026', async () => {
    const arso = slovenian();
    expect(await sectionOf(LJUBLJANA, DECEMBER, { arso, country: 'si' })).toBe(`## Measured by ARSO stations (Slovenia)

*High, low and precipitation: Ljubljana Bežigrad, 1.7 km from the point, elevation 299m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-20 | 14°C | 7°C | 19.7 mm |
| 2026-12-21 | 12°C | 7°C | 8.7 mm |
| 2026-12-22 | 8°C | 6°C | 6.4 mm |
| 2026-12-23 | 6°C | 3°C | 2.9 mm |
| 2026-12-24 | 4°C | 2°C | 0.0 mm |
| 2026-12-25 | 5°C | 2°C | 0.0 mm |
| 2026-12-26 | 7°C | 3°C | 0.3 mm |
| 2026-12-27 | 5°C | 3°C | 0.0 mm |
| 2026-12-28 | 8°C | 1°C | 0.3 mm |
| 2026-12-29 | no value | no value | no value |

**Totals:** precipitation 38.3 mm over 9 of 10 days · warmest high 14°C (Dec 20) over 9 of 10 days · coldest low 1°C (Dec 28) over 9 of 10 days

*High and low cover about 20:00 UTC on the day before to 20:00 UTC on the date. Precipitation covers 06:00 UTC on the day before to 06:00 UTC on the date. These are not local calendar days.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Vir: Agencija Republike Slovenije za okolje (Slovenian Environment Agency, https://meteo.arso.gov.si/). This server chose the stations and days and converted the units.*`);
    expect(arso.calls).toEqual(['stations 2026-12-20 2026-12-29', 'days 1895,1828 2026-12-20 2026-12-29']);
  });

  it('does not take an automatic station of an unknown kind for an observer', async () => {
    // 1828 stands at the place of 1895 and has the lower number. Its gauge had 18.6 mm on 20 December.
    for (const kind of ['4', '99', '1.5']) {
      const arso = slovenian(undefined, () => arsoFixture('stations-2026-12').replace(/(_1828:\{[^}]*type:)4/, (_, start: string) => start + kind));
      expect(rowsOf(await sectionOf(LJUBLJANA, DECEMBER, { arso, country: 'si' }))[0]).toBe('| 2026-12-20 | 14°C | 7°C | 19.7 mm |');
      expect(arso.calls[1]!.split(' ')[1]!.split(',').includes('1828')).toBe(kind === '4');
    }
  });

  it('New Year 2026', async () => {
    const arso = slovenian(() => arsoFixture('new-year-2026'));
    expect(rowsOf(await sectionOf(LJUBLJANA, NEW_YEAR, { arso, country: 'si' }))).toEqual([
      '| 2025-12-30 | 4°C | -4°C | 0.0 mm |', '| 2025-12-31 | 2°C | -5°C | 0.0 mm |', '| 2026-01-01 | 5°C | -7°C | 0.0 mm |',
      '| 2026-01-02 | 5°C | 3°C | 0.5 mm |', '| 2026-01-03 | 4°C | 2°C | 3.2 mm |'
    ]);
  });

  it('asks for two stations at a time and for no station twice, four for each product at most', async () => {
    const arso = slovenian(() => arsoAnswer({}));
    expect(await sectionOf(LJUBLJANA, DECEMBER, { arso, country: 'si' })).toBe('');
    const ids = arso.calls.slice(1).map((call) => call.split(' ')[1]!.split(','));
    expect(ids.length).toBeLessThanOrEqual(4);
    expect(ids.every((pair) => pair.length <= 2)).toBe(true);
    expect(new Set(ids.flat()).size).toBe(ids.flat().length);
  });

  it('does not ask again, for precipitation, for a station that high and low have read', async () => {
    const arso = slovenian(() => arsoAnswer({}));
    const at = (stationId: string, km: number, hasTemperature: boolean) =>
      ({ stationId, name: `Made ${stationId}`, latitude: LJUBLJANA.latitude + km / 111.2, longitude: LJUBLJANA.longitude, elevationM: 300, hasTemperature, isAutomatic: false });
    arso.service.getStations = async () => [at('1', 1, false), at('2', 2, true), at('3', 3, false), at('4', 4, true)];
    expect(await sectionOf(LJUBLJANA, DECEMBER, { arso, country: 'si' })).toBe('');
    expect(arso.calls.map((call) => call.split(' ')[1])).toEqual(['2,4', '1,3']);
  });

  it('a pair that fails brings in the next pair', async () => {
    const days = Object.fromEntries(expectedDates('2026-12-20', '2026-12-29').map((date) => [date, 'p0:"9", p1:"1", p2:"2"']));
    const arso = slovenian((ids) => arsoAnswer(Object.fromEntries(ids.map((id) => [id, days]))));
    const { getDays } = arso.service;
    arso.service.getDays = async (ids, from, to) => (ids.includes('1895') ? loggedFailure() : getDays(ids, from, to));
    const section = await sectionOf(LJUBLJANA, DECEMBER, { arso, country: 'si' });
    expect(rowsOf(section)[0]).toBe('| 2026-12-20 | 9°C | 1°C | 2.0 mm |');
    expect(section).not.toContain('Bežigrad');
  });
});

describe('who is asked', () => {
  const quiet = async (place: Place, options: Omit<RunOptions, 'dmi' | 'arso'>, lookups: number): Promise<void> => {
    const [dmi, arso, seen] = [danish(), slovenian(), [] as string[]];
    expect(await run(place, DECEMBER, { ...options, dmi, arso, lookups: seen })).toBe(await run(place, DECEMBER, options));
    expect([...dmi.calls, ...arso.calls]).toEqual([]);
    expect(seen).toHaveLength(lookups);
  };

  it('nobody for the Faroe Islands, with no lookup, whatever the code says', async () => {
    await quiet(TORSHAVN, { country: 'fo' }, 0);
    await quiet(TORSHAVN, { savedCode: 'FO' }, 0);
    await quiet(TORSHAVN, { savedCode: 'dk' }, 0);
    await quiet(COPENHAGEN, { savedCode: 'FO' }, 0);
    await quiet(COPENHAGEN, { country: 'fo' }, 1);
  });

  it('nobody for a known other country, nor when the lookup says another one', async () => {
    await quiet(COPENHAGEN, { savedCode: 'se' }, 0);
    await quiet(LJUBLJANA, { savedCode: 'AT' }, 0);
    await quiet({ ...COPENHAGEN, longitude: 13 }, { country: 'se' }, 1);
    await quiet(LJUBLJANA, { country: 'it' }, 1);
    await quiet({ latitude: 48.86, longitude: 2.35, elevationM: 40 }, { country: 'fr' }, 0);
  });

  it('a saved code in capitals is enough, with no lookup', async () => {
    const lookups: string[] = [];
    expect(await sectionOf(COPENHAGEN, DECEMBER, { dmi: danish(), savedCode: 'DK', lookups })).toContain('(Denmark)');
    expect(await sectionOf(LJUBLJANA, DECEMBER, { arso: slovenian(), savedCode: 'SI', lookups })).toContain('(Slovenia)');
    expect(lookups).toEqual([]);
  });

  it('nothing is shown with no elevation, far above the stations, or when the list fails', async () => {
    for (const elevationM of [null, 900]) {
      expect(await sectionOf({ ...COPENHAGEN, elevationM }, DECEMBER, { dmi: danish() })).toBe('');
    }
    const dmi = danish();
    dmi.service.getStations = loggedFailure;
    const arso = slovenian();
    arso.service.getStations = loggedFailure;
    expect(await sectionOf(COPENHAGEN, DECEMBER, { dmi })).toBe('');
    expect(await sectionOf(LJUBLJANA, DECEMBER, { arso, country: 'si' })).toBe('');
    expect(warn).not.toHaveBeenCalled();
  });
});
