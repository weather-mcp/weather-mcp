/**
 * The Japanese station section inside `get_historical_weather`: its text, where it lands in the answer, who is asked, and
 * what a failure or a point elsewhere leaves unchanged.
 *
 * Real handler, real parser and real station list, over the pages recorded on 2026-12-30 and over pages that say that they
 * are made, a faked service. The baseline of each comparison is the call without the new service.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { JmaDailyService } from '../../src/services/jmaDaily.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { jmaMonthParser, type JmaDailyRequest } from '../../src/utils/jmaDaily.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';
import { jmaPage, madeJmaPage, type MadeDay } from '../helpers/jmaDailyFixture.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-30T18:30:00Z');

interface Place {
  latitude: number;
  longitude: number;
  elevationM: number | null;
}
const OSAKA: Place = { latitude: 34.69, longitude: 135.5, elevationM: 10 };
const HAKONE: Place = { latitude: 35.23, longitude: 139.03, elevationM: 740 };
const SETAGAYA: Place = { latitude: 35.627, longitude: 139.62, elevationM: 39 };
const BUSAN: Place = { latitude: 35.18, longitude: 129.08, elevationM: 10 };
const TAIPEI: Place = { latitude: 25.03, longitude: 121.56, elevationM: 10 };
/** In the Habomai Islands, near Cape Nosappu: near a Japanese station, but not in Japan by the lookup. */
const HABOMAI: Place = { latitude: 43.43, longitude: 145.91, elevationM: 10 };

interface Range {
  start_date: string;
  end_date: string;
}
const MID_DECEMBER: Range = { start_date: '2026-12-14', end_date: '2026-12-19' };

interface Fake {
  calls: string[];
  service: JmaDailyService;
}
type Pages = (request: JmaDailyRequest) => string;

const recorded: Pages = (request) => {
  if (request.stationId === '47772' && request.month === '2026-12') return jmaPage('osaka-2026-12');
  if (request.stationId === '0390' && request.month === '2019-10') return jmaPage('hakone-2019-10');
  return madeJmaPage(request, () => ({ high: '', low: '', precip: '' }));
};
const made = (dayOf: (date: string, stationId: string) => MadeDay = () => ({})): Pages => (request) => madeJmaPage(request, (date) => dayOf(date, request.stationId));

function japanese(pages: Pages = recorded): Fake {
  const calls: string[] = [];
  const service = {
    getMonth: async (request: JmaDailyRequest) => {
      calls.push(`${request.area}-${request.stationId} ${request.month}`);
      return jmaMonthParser(request)(pages(request));
    }
  };
  return { calls, service: service as unknown as JmaDailyService };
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
  jp?: Fake;
  units?: 'metric' | 'imperial';
  /** A saved place with this code. Absent: bare coordinates. */
  savedCode?: unknown;
  /** What the lookup by coordinates says. */
  country?: string;
  lookups?: string[];
}

async function run(place: Place, range: Range, options: RunOptions = {}): Promise<string> {
  const { jp, units = 'metric', country = 'jp', lookups = [] } = options;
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
    undefined, undefined, undefined, undefined, jp?.service
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

/** The section alone. What stands above it must be the answer without the new service, byte for byte. */
async function sectionOf(place: Place, range: Range, options: RunOptions): Promise<string> {
  const text = await run(place, range, options);
  const without = await run(place, range, { ...options, jp: undefined });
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

describe('Japan', () => {
  it('Osaka, 14 to 19 December 2026, from one page', async () => {
    const jp = japanese();
    expect(await sectionOf(OSAKA, MID_DECEMBER, { jp })).toMatchInlineSnapshot(`
      "## Measured by JMA stations (Japan)

      *High, low and precipitation: Osaka (大阪), 1.9 km from the point, elevation 23m.*

      | Date | High | Low | Precip |
      |---|---|---|---|
      | 2026-12-14 | 16°C | 11°C | 19.0 mm |
      | 2026-12-15 | 13°C | 9°C | trace |
      | 2026-12-16 | 12°C | 8°C | trace |
      | 2026-12-17 | 15°C | 9°C | 8.5 mm† |
      | 2026-12-18 | 14°C | 8°C | 0.0 mm |
      | 2026-12-19 | 14°C | 9°C | 0.0 mm |

      **Totals:** precipitation 27.5 mm† · warmest high 16°C (Dec 14) · coldest low 8°C (Dec 16)

      *Each value covers 00:00 to 24:00 Japan time on the date.*

      *trace: less than 0.5 mm.*

      *† a small part of the readings of the day is missing. JMA uses such a value as a normal one. A total has the mark when at least one of its days has it.*

      *The figures above this section come from a model for a grid cell, so the two can differ.*

      *Source: Japan Meteorological Agency website (https://www.data.jma.go.jp/stats/etrn/index.php), Public Data License (Version 1.0). This server chose the stations and days and converted the units.*"
    `);
    expect(jp.calls).toEqual(['62-47772 2026-12']);
  });

  it('Hakone, October 2019: precipitation alone, 922.5 mm in one day, and a note on the zeros', async () => {
    const section = await sectionOf(HAKONE, { start_date: '2019-10-10', end_date: '2019-10-14' }, { jp: japanese() });
    expect(section).toContain('*Precipitation: Hakone (箱根), 1.4 km from the point, elevation 855m.*');
    expect(rowsOf(section)).toEqual(['| 2019-10-10 | 7.0 mm |', '| 2019-10-11 | 72.0 mm |', '| 2019-10-12 | 922.5 mm |', '| 2019-10-13 | 0.0 mm |', '| 2019-10-14 | 19.0 mm |']);
    expect(section).toContain('*A zero at this precipitation station is a day with less than 0.5 mm. JMA does not say whether it was dry.*');
    expect(section).not.toContain('trace');
  });

  it('counts the amounts that JMA does not trust, so that they are not taken for dry days', async () => {
    const jp = japanese(made((date) => (date === '2026-12-15' ? { precip: '4.0 ]' } : { precip: '--' })));
    const section = await sectionOf(OSAKA, MID_DECEMBER, { jp });
    expect(rowsOf(section)[1]).toBe('| 2026-12-15 | 10°C | 1°C | no value |');
    expect(section).toContain('*Precipitation on 1 day reads "no value" although it may have fallen: JMA marks the amount as doubtful or as based on too few readings. The total leaves it out.*');
    expect(section).toContain('precipitation 0.0 mm over 5 of 6 days');
  });

  it('in the morning in Japan, its yesterday is in the table although UTC still has that date', async () => {
    const range = { start_date: '2026-12-28', end_date: '2026-12-30' };
    const section = async (clock: string): Promise<string[]> => {
      vi.setSystemTime(Date.parse(clock));
      return rowsOf(await sectionOf(OSAKA, range, { jp: japanese() }));
    };
    expect((await section('2026-12-30T14:59:00Z')).at(-1)).toMatch(/^\| 2026-12-29 /);
    expect((await section('2026-12-30T15:00:00Z')).at(-1)).toMatch(/^\| 2026-12-30 \| \d/);
  });

  it('two months are two pages of one station, joined', async () => {
    const jp = japanese(made());
    const section = await sectionOf(OSAKA, { start_date: '2026-10-30', end_date: '2026-11-02' }, { jp });
    expect(rowsOf(section)).toHaveLength(4);
    expect(jp.calls).toEqual(['62-47772 2026-10', '62-47772 2026-11']);
  });

  it('asks for six pages at most, and begins no station that does not fit', async () => {
    const empty = made(() => ({ high: '', low: '', precip: '' }));
    const three = japanese(empty);
    // In Setagaya, high and low have other stations than precipitation.
    expect(await sectionOf(SETAGAYA, { start_date: '2026-09-01', end_date: '2026-11-30' }, { jp: three })).toBe('');
    expect(three.calls).toHaveLength(6);
    expect(new Set(three.calls.map((call) => call.split(' ')[0])).size).toBe(2);
    const one = japanese(empty);
    expect(await sectionOf(SETAGAYA, MID_DECEMBER, { jp: one })).toBe('');
    expect(new Set(one.calls).size).toBe(one.calls.length);
    expect(one.calls).toHaveLength(4);
  });

  it('a failed page uses up the station, and the next one gives the values', async () => {
    const jp = japanese(made());
    const { getMonth } = jp.service;
    jp.service.getMonth = async (request) => {
      if (request.stationId !== '47772') return getMonth(request);
      const error = new Error('request timed out');
      markLogged(error);
      throw error;
    };
    const section = await sectionOf(OSAKA, MID_DECEMBER, { jp });
    expect(section).toContain('## Measured by JMA stations (Japan)');
    expect(section).not.toContain('Osaka');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('who is asked', () => {
  const quiet = async (place: Place, range: Range, options: Omit<RunOptions, 'jp'>, lookups: number): Promise<void> => {
    const [jp, seen] = [japanese(made()), [] as string[]];
    expect(await run(place, range, { ...options, jp, lookups: seen })).toBe(await run(place, range, options));
    expect(jp.calls).toEqual([]);
    expect(seen).toHaveLength(lookups);
  };

  it('nobody for Busan and Taipei, not even for the country', async () => {
    await quiet(BUSAN, MID_DECEMBER, { country: 'kr' }, 0);
    await quiet(BUSAN, MID_DECEMBER, { savedCode: 'KR' }, 0);
    await quiet(TAIPEI, MID_DECEMBER, { country: 'tw' }, 0);
  });

  it('near a Japanese station the country decides', async () => {
    await quiet(HABOMAI, MID_DECEMBER, { country: 'ru' }, 1);
    await quiet(HABOMAI, MID_DECEMBER, { savedCode: 'ru' }, 0);
  });

  it('nobody for a range over four calendar months up to yesterday or before 1991', async () => {
    await quiet(OSAKA, { start_date: '2026-08-31', end_date: '2026-11-01' }, {}, 0);
    await quiet(OSAKA, { start_date: '1990-12-31', end_date: '1991-01-05' }, {}, 0);
  });

  it('a saved code in capitals is enough, and an unusable one is looked up', async () => {
    const lookups: string[] = [];
    expect(await sectionOf(OSAKA, MID_DECEMBER, { jp: japanese(), savedCode: 'JP', lookups })).toContain('(Japan)');
    expect(lookups).toEqual([]);
    expect(await sectionOf(OSAKA, MID_DECEMBER, { jp: japanese(), savedCode: 7, lookups })).toContain('(Japan)');
    expect(lookups.length).toBeGreaterThan(0);
  });

  it('nothing is asked for with no elevation or far above the stations', async () => {
    for (const elevationM of [null, 900]) {
      const jp = japanese();
      expect(await sectionOf({ ...OSAKA, elevationM }, MID_DECEMBER, { jp })).toBe('');
      expect(jp.calls).toEqual([]);
    }
  });
});
