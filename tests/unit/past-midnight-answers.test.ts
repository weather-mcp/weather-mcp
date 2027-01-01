/**
 * The marine and air-quality answers say when a stored forecast lost a day at
 * local midnight, and the current-conditions range follows the new day.
 * Handler rows use a stubbed service (`pastDaysDropped` stated in each
 * fixture); the real-service rows load at 23:55 and read at 00:05 local,
 * because the entries live 1 hour and 15 minutes. Only `Date` is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoMarineResponse, OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

const DATES = ['2025-01-10', '2025-01-11', '2025-01-12', '2025-01-13', '2025-01-14', '2025-01-15', '2025-01-16'];
const lineOf = (shown: number, days: number): string =>
  `*This forecast was loaded before midnight local time, so it covers ${shown} of the ${days} days requested.*`;
const FIRST_DAY_LINE =
  '*This forecast was loaded before midnight local time, so the day that ended is left out; showing 4 of the 7 days requested.*';
const AIR_HEADING = '## Air Quality Forecast\n\n';

const noaaService = { getStations: vi.fn().mockRejectedValue(new Error('no stations')) } as never;
const emptyStore = { get: () => undefined, getAll: () => ({}) } as never;
const geocodingService = {} as never;

// ---------------------------------------------------------------- marine

const OCEAN = { latitude: 30.0, longitude: -60.0 };

function marine(dates: string[], dropped: number | undefined, nulls = 0): OpenMeteoMarineResponse {
  const heights = dates.map((_, i) => (i >= dates.length - nulls ? null : 1.5 + i));
  const same = (v: number | null): (number | null)[] => heights.map(h => (h === null ? null : v));
  return {
    latitude: 30,
    longitude: -60,
    generationtime_ms: 0.5,
    utc_offset_seconds: 0,
    timezone: 'Atlantic/Bermuda',
    timezone_abbreviation: 'AST',
    elevation: 0,
    current_units: { time: 'iso8601', wave_height: 'm' },
    current: { time: `${dates[0]}T11:00`, interval: 3600, wave_height: 1.2, wave_direction: 200, wave_period: 9 },
    daily_units: { time: 'iso8601', wave_height_max: 'm' },
    daily: {
      time: dates,
      wave_height_max: heights,
      wave_direction_dominant: same(180),
      wave_period_max: same(9),
      swell_wave_height_max: same(0.5),
      swell_wave_direction_dominant: same(190),
    },
    ...(dropped === undefined ? {} : { pastDaysDropped: dropped }),
  };
}

function marineText(body: OpenMeteoMarineResponse): Promise<string> {
  const service = { getMarine: vi.fn().mockResolvedValue(body) } as never;
  return handleGetMarineConditions({ ...OCEAN, forecast: true }, noaaService, service, emptyStore, geocodingService).then(textOf);
}

describe('marine forecast with a day dropped at midnight', () => {
  it('prints the shared line as a paragraph of its own, right above the day list', async () => {
    const text = await marineText(marine(DATES.slice(1, 5), 1));
    expect(text).toContain(`\n\n${lineOf(4, 5)}\n\n**Next 4 days:**\n\n`);
    expect(text).toContain('## 📅 Marine Forecast\n\n');
  });

  it('counts days before the trim of empty days, and keeps the final-days line', async () => {
    const dates = [...DATES, '2025-01-17', '2025-01-18', '2025-01-19'].slice(1, 10);
    const text = await marineText(marine(dates, 1, 2));
    expect(text).toContain(`\n\n${lineOf(9, 10)}\n\n**Next 7 days:**\n\n`);
    expect(text).toContain('final 2 requested day(s)');
  });

  it('prints no line when the days left are all the days asked for or nothing was dropped', async () => {
    expect(await marineText(marine(DATES.slice(0, 5), undefined))).not.toContain('loaded before midnight');
    expect(await marineText(marine(DATES.slice(0, 5), 0))).not.toContain('loaded before midnight');
  });

  it('prints no line when every day is empty', async () => {
    const text = await marineText(marine(DATES.slice(1, 5), 1, 4));
    expect(text).toContain('*No marine forecast data available for this location.*');
    expect(text).not.toContain('loaded before midnight');
  });
});

// ----------------------------------------------------------- air quality

const BERLIN = { latitude: 52.52, longitude: 13.405 };

function air(
  dates: string[],
  dropped: number | undefined,
  opts: { nullHours?: number; euNull?: boolean; current?: { us_aqi: number | null; european_aqi: number | null } } = {}
): OpenMeteoAirQualityResponse {
  const time: string[] = [];
  const us: (number | null)[] = [];
  const eu: (number | null)[] = [];
  for (const date of dates) {
    for (let h = 0; h < 24; h++) {
      time.push(`${date}T${String(h).padStart(2, '0')}:00`);
      us.push(40 + h * 5);
      eu.push(opts.euNull ? null : 20 + h * 2);
    }
  }
  for (let i = time.length - (opts.nullHours ?? 0); i < time.length; i++) {
    us[i] = null;
    eu[i] = null;
  }
  return {
    latitude: 52.5,
    longitude: 13.4,
    generationtime_ms: 0.1,
    utc_offset_seconds: 3600,
    timezone: 'Europe/Berlin',
    timezone_abbreviation: 'CET',
    elevation: 34,
    current_units: { time: 'iso8601', interval: 'seconds', us_aqi: '', pm2_5: 'μg/m³' },
    current: { time: `${dates[0]}T00:00`, interval: 3600, ...(opts.current ?? { us_aqi: 60, european_aqi: 40 }), uv_index: 1, pm2_5: 8 },
    hourly_units: { time: 'iso8601', us_aqi: '' },
    hourly: { time, us_aqi: us, european_aqi: eu },
    ...(dropped === undefined ? {} : { pastDaysDropped: dropped }),
  } as OpenMeteoAirQualityResponse;
}

function airText(body: OpenMeteoAirQualityResponse, days?: number): Promise<string> {
  const service = { getAirQuality: vi.fn().mockResolvedValue(body) } as never;
  return handleGetAirQuality(
    { ...BERLIN, forecast: true, ...(days !== undefined && { forecast_days: days }) },
    service,
    emptyStore,
    geocodingService,
    undefined,
    undefined,
    undefined,
    'DE'
  ).then(textOf);
}

describe('air-quality forecast with a day dropped at midnight', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints the line directly under the heading, and the first day is today', async () => {
    const text = await airText(air(DATES.slice(1, 5), 1));
    expect(text).toContain(`${AIR_HEADING}${lineOf(4, 5)}\n\n### `);
    expect(text).toContain(`${lineOf(4, 5)}\n\n### Saturday, Jan 11 — `);
    expect(text).not.toContain('Jan 10');
  });

  it('prints the line before the scale note', async () => {
    const text = await airText(air(DATES.slice(1, 5), 1, { euNull: true, current: { us_aqi: 60, european_aqi: 40 } }));
    const note = '*The European AQI forecast was not available for this point; the forecast is on the US AQI.*';
    expect(text).toContain(`${AIR_HEADING}${lineOf(4, 5)}\n\n${note}\n\n### `);
  });

  it('names midnight for the first day only when whole days are also trimmed from the end', async () => {
    const text = await airText(air(DATES.slice(1, 7), 1, { nullHours: 48 }), 7);
    expect(text).toContain(`${AIR_HEADING}${FIRST_DAY_LINE}\n\n### `);
    expect(text).not.toContain('so it covers');
    expect(text.match(/^### /gm)).toHaveLength(4);
    expect(text).toContain('96 hours across 4 day(s)');
    expect(text).toContain('final 48 requested hour(s)');
  });

  it('keeps the shared line when the last day only loses some hours', async () => {
    const text = await airText(air(DATES.slice(1, 5), 1, { nullHours: 6 }));
    expect(text).toContain(`${AIR_HEADING}${lineOf(4, 5)}\n\n### `);
    expect(text).not.toContain('the day that ended is left out');
  });

  it('prints no line with no field, a zero, or no data left', async () => {
    for (const dropped of [undefined, 0]) {
      const text = await airText(air(DATES.slice(0, 5), dropped));
      expect(text).not.toContain('loaded before midnight');
      expect(text).toContain(`${AIR_HEADING}### `);
    }
    const empty = await airText(air(DATES.slice(1, 3), 1, { nullHours: 48 }));
    expect(empty).toContain('*No AQI forecast data available for this location.*');
    expect(empty).not.toContain('loaded before midnight');
  });
});

// ------------------------------------------------- through the real service

type Body = Record<string, unknown> & { timezone: string };
type Get = Mock<(url: string, config: { params: Record<string, unknown> }) => Promise<{ data: Body }>>;
type Client = 'marineClient' | 'airQualityClient' | 'forecastClient';

const REGINA = 'America/Regina'; // UTC-6 all year
const AT_2355 = '2025-01-11T05:55:00Z'; // 23:55 on 2025-01-10
const AT_0005 = '2025-01-11T06:05:00Z'; // 00:05 on 2025-01-11
const POINT = { latitude: 50, longitude: -104 };
/** The fixtures' own zone moved to the one whose midnight the clock crosses. */
const inRegina = (body: object): Body => ({ ...body, timezone: REGINA }) as Body;

describe('through the real OpenMeteoService, loaded at 23:55 and read at 00:05', () => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(AT_2355));
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Answers the forecast requests in order; a request that is not one (sea level) fails. */
  function stub(client: Client, isForecast: (p: Record<string, unknown>) => boolean, ...answers: Body[]): Get {
    const queue = [...answers];
    const get: Get = vi.fn(async (_url, config) => {
      const next = isForecast(config.params) ? queue.shift() : undefined;
      if (!next) throw new Error('not stubbed');
      return { data: structuredClone(next) };
    });
    (service as unknown as Record<Client, { get: Get }>)[client].get = get;
    return get;
  }

  const readAt = async <T>(iso: string, run: () => Promise<T>): Promise<T> => {
    vi.setSystemTime(new Date(iso));
    return run();
  };

  describe.each([5, 1])('with %i day(s)', days => {
    const dates = DATES.slice(0, days);
    const after = DATES.slice(1, days);
    const gone = days === 1;

    it('marine says it covers one day fewer, or has nothing to say for one day', async () => {
      const first = inRegina(marine(dates, undefined));
      const get = stub('marineClient', p => 'daily' in p, first);
      const run = () =>
        handleGetMarineConditions({ ...OCEAN, forecast: true, forecast_days: days }, noaaService, service, emptyStore, geocodingService).then(textOf);
      await readAt(AT_2355, run);
      if (gone) {
        // One day left is none: the service asks again.
        const fresh = inRegina(marine([DATES[1]], undefined));
        const again = stub('marineClient', p => 'daily' in p, fresh);
        const text = await readAt(AT_0005, run);
        expect(text).not.toContain('loaded before midnight');
        expect(text).toContain('**Next 1 days:**');
        expect(text).toContain('**Sat, Jan 11:**');
        expect(text).not.toContain('Jan 10');
        expect(again.mock.calls.filter(([, c]) => 'daily' in c.params)).toHaveLength(1);
        return;
      }
      const text = await readAt(AT_0005, run);
      expect(text).toContain(`${lineOf(after.length, days)}\n\n**Next ${after.length} days:**\n\n`);
      expect(get.mock.calls.filter(([, c]) => 'daily' in c.params)).toHaveLength(1);
    });

    it('air quality says it covers one day fewer, or has nothing to say for one day', async () => {
      const first = inRegina(air(dates, undefined));
      const run = () =>
        handleGetAirQuality({ ...POINT, forecast: true, forecast_days: days }, service, emptyStore, geocodingService).then(textOf);
      const get = stub('airQualityClient', () => true, first);
      await readAt(AT_2355, run);
      if (gone) {
        const fresh = inRegina(air([DATES[1]], undefined));
        const again = stub('airQualityClient', () => true, fresh);
        const text = await readAt(AT_0005, run);
        expect(text).not.toContain('loaded before midnight');
        expect(text).toContain('### Saturday, Jan 11 — ');
        expect(text).not.toContain('Jan 10');
        expect(again).toHaveBeenCalledTimes(1);
        return;
      }
      const text = await readAt(AT_0005, run);
      expect(text).toContain(`${AIR_HEADING}${lineOf(after.length, days)}\n\n`);
      // Below the heading only: the reading above it was taken on the day that ended.
      expect(text.slice(text.indexOf(AIR_HEADING))).not.toContain('Jan 10');
      expect(get).toHaveBeenCalledTimes(1);
    });
  });

  function current(date: string, high: number, low: number): Body {
    return {
      timezone: REGINA,
      utc_offset_seconds: -21600,
      current: { time: `${date}T23:55`, interval: 900, temperature_2m: 5 },
      current_units: { temperature_2m: '°C' },
      daily: { time: [date], temperature_2m_max: [high], temperature_2m_min: [low] },
    };
  }
  const fakeNoaa = new Proxy({}, { get: () => vi.fn().mockRejectedValue(new Error('NOAA not expected')) }) as never;
  const nceiService = {} as never;

  it('get_current_conditions shows the new day\'s range after one new request', async () => {
    const get = stub('forecastClient', () => true, current(DATES[0], 11, 2), current(DATES[1], 22, 13));
    const run = () =>
      handleGetCurrentConditions({ ...POINT, source: 'openmeteo' }, fakeNoaa, service, nceiService, emptyStore, geocodingService).then(textOf);
    const before = await readAt(AT_2355, run);
    expect(before).toContain("**Today's Range:** High 11°F / Low 2°F");
    const text = await readAt(AT_0005, run);
    expect(get).toHaveBeenCalledTimes(2);
    expect(text).toContain("**Today's Range:** High 22°F / Low 13°F");
    expect(text).not.toContain('High 11');
  });

  it('get_weather_summary shows the same new range in its current section', async () => {
    const get = stub('forecastClient', () => true, current(DATES[0], 11, 2), current(DATES[1], 22, 13));
    const run = () =>
      handleGetWeatherSummary(
        { ...POINT, include: ['current'], source: 'openmeteo' },
        fakeNoaa,
        service,
        nceiService,
        emptyStore,
        geocodingService
      ).then(textOf);
    await readAt(AT_2355, run);
    const text = await readAt(AT_0005, run);
    expect(get).toHaveBeenCalledTimes(2);
    expect(text).toContain("**Today's Range:** High 22°F / Low 13°F");
  });
});
