/**
 * The Estonian station section inside `get_historical_weather`: its text, where it lands in the answer, who is asked, and
 * what a failure or a point elsewhere leaves unchanged.
 *
 * Real handler, real parsers over the recordings of 2026-12-30 and over rows that say that they are made, a faked service.
 * The baseline of each comparison is the call without the new service.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { EstonianDailyService } from '../../src/services/estonianDaily.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { estonianDaysParser, parseEstonianDailyStations, type EstonianDailyRequest } from '../../src/utils/estonianDaily.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';
import { estonianFixture, estonianRows, type EstonianRow } from '../helpers/estonianDailyFixture.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-30T12:30:00Z');

interface Place {
  latitude: number;
  longitude: number;
  elevationM: number | null;
}
const VORU: Place = { latitude: 57.834, longitude: 27.019, elevationM: 80 };
/** Jõgeva is the nearest station, and others are in reach. */
const JOGEVA: Place = { latitude: 58.75, longitude: 26.6, elevationM: 70 };
const VALKA: Place = { latitude: 57.775, longitude: 26.01, elevationM: 60 };
const HELSINKI: Place = { latitude: 60.17, longitude: 24.94, elevationM: 15 };

interface Range {
  start_date: string;
  end_date: string;
}
const MID_NOVEMBER: Range = { start_date: '2026-11-01', end_date: '2026-11-10' };

interface Fake {
  calls: string[];
  service: EstonianDailyService;
}
type Rows = (request: EstonianDailyRequest) => EstonianRow[];

const recorded: Rows = ({ stationId, product }) =>
  stationId === 'AJVORU01' ? estonianFixture(`voru-${product}-2026-11-to-12`).filter(({ kuu }) => kuu === 11) : [];

function estonian(rows: Rows = recorded): Fake {
  const calls: string[] = [];
  const service = {
    getStations: async () => {
      calls.push('stations');
      return parseEstonianDailyStations(estonianFixture('stations')).stations;
    },
    getDays: async (request: EstonianDailyRequest) => {
      calls.push(`${request.product} ${request.stationId} ${request.startDate} ${request.endDate}`);
      return estonianDaysParser(request)(rows(request));
    }
  };
  return { calls, service: service as unknown as EstonianDailyService };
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
  ee?: Fake;
  units?: 'metric' | 'imperial';
  /** A saved place with this code. Absent: bare coordinates. */
  savedCode?: unknown;
  /** What the lookup by coordinates says. */
  country?: string;
  lookups?: string[];
}

async function run(place: Place, range: Range, options: RunOptions = {}): Promise<string> {
  const { ee, units = 'metric', country = 'ee', lookups = [] } = options;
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
    undefined, undefined, ee?.service
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

/** The section alone. What stands above it must be the answer without the new services, byte for byte. */
async function sectionOf(place: Place, range: Range, options: RunOptions): Promise<string> {
  const text = await run(place, range, options);
  const without = await run(place, range, { ...options, ee: undefined });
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

describe('Estonia', () => {
  it('Võru, 1 to 10 November 2026, with the corrected amounts', async () => {
    const ee = estonian();
    expect(await sectionOf(VORU, MID_NOVEMBER, { ee })).toBe(`## Measured by Estonian Environment Agency stations (Estonia)

*High, low and precipitation: Võru, 1.4 km from the point, elevation 82m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-11-01 | 8°C | 6°C | 0.0 mm |
| 2026-11-02 | 8°C | 2°C | 0.0 mm |
| 2026-11-03 | 6°C | 4°C | 0.9 mm |
| 2026-11-04 | 6°C | -1°C | 0.3 mm |
| 2026-11-05 | 10°C | 5°C | 0.2 mm |
| 2026-11-06 | 6°C | 1°C | 0.0 mm |
| 2026-11-07 | 6°C | -2°C | 0.0 mm |
| 2026-11-08 | 8°C | 4°C | 0.0 mm |
| 2026-11-09 | 6°C | 5°C | 0.0 mm |
| 2026-11-10 | 5°C | -2°C | 0.2 mm |

**Totals:** precipitation 1.6 mm · warmest high 10°C (Nov 5) · coldest low -2°C (Nov 7)

*Each value covers 18:00 UTC on the day before to 18:00 UTC on the date. These are not local calendar days.*

*The agency can still correct values of the last weeks, above all precipitation.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Estonian Environment Agency (Keskkonnaagentuur, https://keskkonnaandmed.envir.ee/), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*`);
    expect(ee.calls).toEqual(['stations', 'temperature AJVORU01 2026-11-01 2026-11-10', 'precip AJVORU01 2026-11-01 2026-11-10']);
  });

  it('in imperial units each value is converted once', async () => {
    const section = await sectionOf(VORU, MID_NOVEMBER, { ee: estonian(), units: 'imperial' });
    expect(rowsOf(section)[2]).toBe('| 2026-11-03 | 43°F | 40°F | 0.04 in |');
  });

  it('an old range has no line on corrections', async () => {
    const range = { start_date: '2010-07-01', end_date: '2010-07-10' };
    const ee = estonian((request) => estonianRows(request, expectedDates(range.start_date, range.end_date), (element) => (element === 'DTAX' ? 25 : 12)));
    const section = await sectionOf(VORU, range, { ee });
    expect(section).toContain('| 2010-07-01 | 25°C | 12°C | 12.0 mm |');
    expect(section).not.toContain('can still correct');
  });

  it('a range that starts before 1 May 2009 asks for nothing, because precipitation covered other hours', async () => {
    const make = (): Fake => estonian((request) => estonianRows(request, expectedDates(request.startDate, request.endDate), () => 5));
    const before = make();
    expect(await sectionOf(VORU, { start_date: '2009-04-30', end_date: '2009-05-10' }, { ee: before })).toBe('');
    expect(before.calls).toEqual([]);
    expect(await sectionOf(VORU, { start_date: '2009-05-01', end_date: '2009-05-10' }, { ee: make() })).toContain('| 2009-05-01 |');
  });

  it.each([['2026-12-30T11:59:59Z', 4], ['2026-12-30T12:00:00Z', 0]])('three of four days are enough while yesterday is not due (%s)', async (now, rows) => {
    const ee = estonian((request) => estonianRows(request, expectedDates('2026-12-26', '2026-12-28'), () => 3));
    vi.setSystemTime(Date.parse(now));
    const shown = rowsOf(await sectionOf(VORU, { start_date: '2026-12-26', end_date: '2026-12-29' }, { ee }));
    expect(shown).toHaveLength(rows);
    if (rows > 0) expect(shown.at(-1)).toBe('| 2026-12-29 | no value | no value | no value |');
  });

  it('shows a value of yesterday that came early', async () => {
    vi.setSystemTime(Date.parse('2026-12-30T04:00:00Z'));
    const ee = estonian((request) => estonianRows(request, ['2026-12-29'], () => 3));
    const section = await sectionOf(VORU, { start_date: '2026-12-29', end_date: '2026-12-29' }, { ee });
    expect(rowsOf(section)).toEqual(['| 2026-12-29 | 3°C | 3°C | 3.0 mm |']);
  });

  it.each([['2026-10-30', 0, true], ['2026-10-29', 0, true], ['2026-10-28', 0, false], ['2026-10-29', 1, false]])(
    'the line on corrections goes by the last value shown (range to %s, %i days missing at its end)', async (end, missing, hasLine) => {
      const range = { start_date: '2026-10-19', end_date: end };
      const dates = expectedDates(range.start_date, end);
      const ee = estonian((request) => estonianRows(request, dates.slice(0, dates.length - missing), () => 3));
      const section = await sectionOf(VORU, range, { ee });
      expect(section).toContain('| 2026-10-28 | 3°C');
      expect(section.includes('can still correct')).toBe(hasLine);
    }
  );

  it('a station with too few days or a failed request brings in the next one, for that product alone', async () => {
    const dates = expectedDates('2026-11-01', '2026-11-10');
    const near = (missing: number): Fake =>
      estonian((request) => estonianRows(request, dates, (_element, date) => (request.stationId === 'AJJOGE01' && request.product === 'precip' && dates.indexOf(date) < missing ? undefined : 4)));
    const eight = await sectionOf(JOGEVA, MID_NOVEMBER, { ee: near(2) });
    expect(eight).toContain('*High, low and precipitation: Jõgeva');
    expect(eight).toContain('precipitation 32.0 mm over 8 of 10 days');
    const seven = near(3);
    expect(await sectionOf(JOGEVA, MID_NOVEMBER, { ee: seven })).toMatch(/^.*\n\n\*High and low: Jõgeva, .*Precipitation: (?!Jõgeva)/);

    const failing = near(0);
    const { getDays } = failing.service;
    failing.service.getDays = async (request) => (request.stationId === 'AJJOGE01' ? loggedFailure() : getDays(request));
    const section = await sectionOf(JOGEVA, MID_NOVEMBER, { ee: failing });
    expect(section).toContain('## Measured by Estonian');
    expect(section).not.toContain('Jõgeva');
    expect(warn).not.toHaveBeenCalled();
  });

  /** Made stations at the latitude of the point, this many degrees to the east. */
  const eastward = (ee: Fake, ...degrees: number[]): Fake => {
    const { getStations } = ee.service;
    ee.service.getStations = async () => {
      const [first] = await getStations();
      return degrees.map((east, index) => ({
        ...first!, stationId: `MADE0${index + 1}`, name: `Made ${index + 1}`,
        places: [{ latitude: VORU.latitude, longitude: VORU.longitude + east, elevationM: 80, from: '1991-01-01', to: '3999-12-31' }]
      }));
    };
    return ee;
  };
  const four: Rows = (request) => estonianRows(request, expectedDates('2026-11-01', '2026-11-10'), () => 4);

  it('measures the distance to the east too, and takes no station beyond 25 km', async () => {
    const near = eastward(estonian(four), 0.45, 0.2);
    expect(await sectionOf(VORU, MID_NOVEMBER, { ee: near })).toContain('*High, low and precipitation: Made 2, 11.8 km from the point');
    expect(near.calls.filter((call) => call.includes('MADE01'))).toEqual([]);
    expect(await sectionOf(VORU, MID_NOVEMBER, { ee: eastward(estonian(four), 0.45) })).toBe('');
  });

  it('reads one station and product at a time, also on the way to the next station', async () => {
    const ee = eastward(estonian((request) => (request.stationId === 'MADE02' ? four(request) : [])), 0.1, 0.2);
    const { getDays } = ee.service;
    let [open, most] = [0, 0];
    ee.service.getDays = async (request) => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setImmediate(resolve));
      const days = await getDays(request);
      open--;
      return days;
    };
    expect(await sectionOf(VORU, MID_NOVEMBER, { ee })).toContain('Made 2');
    expect(most).toBe(1);
    expect(ee.calls.map((call) => call.split(' ').slice(0, 2).join(' '))).toEqual(['stations', 'temperature MADE01', 'temperature MADE02', 'precip MADE01', 'precip MADE02']);
  });

  it('reads seven times at most', async () => {
    const ee = estonian(() => []);
    // Four made stations in reach.
    const { getStations } = ee.service;
    ee.service.getStations = async () => {
      const [first] = await getStations();
      return [1, 2, 3, 4].map((n) => ({
        ...first!, stationId: `MADE0${n}`, places: [{ latitude: VORU.latitude + n / 100, longitude: VORU.longitude, elevationM: 80, from: '1991-01-01', to: '3999-12-31' }]
      }));
    };
    expect(await sectionOf(VORU, MID_NOVEMBER, { ee })).toBe('');
    expect(ee.calls).toHaveLength(7);
  });
});

describe('who is asked', () => {
  const quiet = async (place: Place, options: Omit<RunOptions, 'ee'>, lookups: number): Promise<void> => {
    const [ee, seen] = [estonian((request) => estonianRows(request, expectedDates('2026-11-01', '2026-11-10'), () => 4)), [] as string[]];
    expect(await run(place, MID_NOVEMBER, { ...options, ee, lookups: seen })).toBe(await run(place, MID_NOVEMBER, options));
    expect(ee.calls).toEqual([]);
    expect(seen).toHaveLength(lookups);
  };

  it('nobody for Latvia, Russia and Finland, by the code or by the lookup', async () => {
    await quiet(VALKA, { savedCode: 'LV' }, 0);
    await quiet(VALKA, { country: 'lv' }, 1);
    await quiet({ latitude: 59.377, longitude: 28.223, elevationM: 30 }, { savedCode: 'ru' }, 0);
    await quiet({ latitude: 59.377, longitude: 28.223, elevationM: 30 }, { country: 'ru' }, 1);
    await quiet(HELSINKI, { country: 'fi' }, 0);
    await quiet(HELSINKI, { savedCode: 'EE' }, 0);
  });

  it('a saved code in capitals is enough, and an unusable one is looked up', async () => {
    const lookups: string[] = [];
    expect(await sectionOf(VORU, MID_NOVEMBER, { ee: estonian(), savedCode: 'EE', lookups })).toContain('(Estonia)');
    expect(lookups).toEqual([]);
    for (const savedCode of ['', 7]) {
      const seen: string[] = [];
      expect(await sectionOf(VORU, MID_NOVEMBER, { ee: estonian(), savedCode, lookups: seen })).toContain('(Estonia)');
      expect(seen.length).toBeGreaterThan(0);
    }
  });

  it('nothing is shown with no elevation, far above the stations, or when the list fails', async () => {
    for (const elevationM of [null, 400]) {
      expect(await sectionOf({ ...VORU, elevationM }, MID_NOVEMBER, { ee: estonian() })).toBe('');
    }
    const ee = estonian();
    ee.service.getStations = loggedFailure;
    expect(await sectionOf(VORU, MID_NOVEMBER, { ee })).toBe('');
    expect(warn).not.toHaveBeenCalled();
  });
});
