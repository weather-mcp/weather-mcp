/**
 * What the reader sees when a stored forecast is read after local midnight: the
 * header counts the days shown, and one line says why there are fewer than
 * asked for. The rows drive the real `handleGetForecast`; the last groups run
 * it over the real `OpenMeteoService` with a stubbed request and a faked `Date`.
 *
 * `dropped` is stated at every call, `undefined` included: a default would turn
 * "the field is absent" into a set field (G95).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { MetnoDailyAggregate } from '../../src/utils/metnoParse.js';
import { textOf } from '../helpers/toolResult.js';

/** Regina: UTC-6 all year. */
const ZONE = 'America/Regina';
const POINT = { latitude: 50.4452, longitude: -104.6189 };
/** Tokyo: outside every US box, so `auto` asks Open-Meteo, then MET Norway. */
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };

const pastMidnightLine = (shown: number, days: number): string =>
  `*This forecast was loaded before midnight local time, so it covers ${shown} of the ${days} days requested.*`;
/** The part of the line that no count changes, to prove that it is absent or there once. */
const LINE_STEM = '*This forecast was loaded before midnight local time';

const count = (text: string, part: string): number => text.split(part).length - 1;
/** Every `## <weekday, month day>` heading, in order. */
const dayHeadings = (text: string): string[] => text.match(/^## \w+day, \w+ \d+$/gm) ?? [];
const forecastDaysLine = (text: string): string | undefined => text.match(/^\*\*Forecast Days:\*\* .*$/m)?.[0];

/** `n` dates of January 2025 from `first`. The 10th is a Friday. */
const dates = (first: number, n: number): string[] =>
  Array.from({ length: n }, (_, i) => `2025-01-${String(first + i).padStart(2, '0')}`);

type Series = (string | number | null)[];
interface Body {
  latitude: number;
  longitude: number;
  elevation: number;
  timezone: string;
  daily: Record<string, Series>;
  hourly?: Record<string, Series>;
  pastDaysDropped?: number;
}

function body(daily: Record<string, Series>, dropped: number | undefined): Body {
  return {
    ...POINT,
    elevation: 577,
    timezone: ZONE,
    daily,
    ...(dropped === undefined ? {} : { pastDaysDropped: dropped }),
  };
}

/** The high of a day is its day of the month plus 30, so a wrong first day shows. */
const highs = (days: string[]): number[] => days.map(d => 30 + Number(d.slice(8)));

const dailyBody = (days: string[], dropped: number | undefined): Body =>
  body({ time: days, temperature_2m_max: highs(days), temperature_2m_min: days.map(() => 20) }, dropped);

function hourlyBody(days: string[], dropped: number | undefined): Body {
  const time = days.flatMap(d => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
  return { ...dailyBody(days, dropped), hourly: { time, temperature_2m: time.map(() => 25) } };
}

/** `empty` trailing days have no value from any model, so the module trims them. */
function comparisonBody(days: string[], dropped: number | undefined, empty: number): Body {
  const daily: Record<string, Series> = { time: days };
  for (const model of COMPARISON_MODELS) {
    daily[`temperature_2m_max_${model}`] = highs(days).map((v, i) => (i < days.length - empty ? v : null));
  }
  return body(daily, dropped);
}

function ensembleBody(days: string[], dropped: number | undefined, empty: number): Body {
  const daily: Record<string, Series> = { time: days, temperature_2m_max: highs(days) };
  for (const member of ['01', '02', '03', '04']) {
    daily[`temperature_2m_max_member${member}`] = highs(days).map((v, i) => (i < days.length - empty ? v : null));
  }
  return body(daily, dropped);
}

const NO_SERVICE = {} as unknown;
const NCEI = { isAvailable: () => false } as unknown as NCEIService;

async function forecast(args: Record<string, unknown>, openMeteo: unknown, metno?: unknown): Promise<string> {
  return textOf(
    await handleGetForecast(
      args,
      NO_SERVICE as NOAAService,
      openMeteo as OpenMeteoService,
      NO_SERVICE as LocationStore,
      NO_SERVICE as GeocodingService,
      NCEI,
      undefined,
      undefined,
      metno as MetnoService | undefined
    )
  );
}

/** A plain fake that gives `answer` to whichever of the three reads the view makes. */
function fake(answer: Body): unknown {
  const give = vi.fn().mockResolvedValue(answer);
  return {
    getForecast: give,
    getModelComparison: give,
    getEnsembleSpread: give,
    getWeatherDescription: (code: number) => `WX-${code}`,
  };
}

interface View {
  name: string;
  args: Record<string, unknown>;
  answer: (days: string[], dropped: number | undefined) => Body;
  /** What stands on each side of the line: the end of the header block, and what follows. */
  before: string;
  after: string;
}

const VIEWS: View[] = [
  {
    name: 'daily',
    args: {},
    answer: dailyBody,
    before: '**Forecast Days:** 6\n\n',
    after: '\n\n## Saturday, January 11\n',
  },
  {
    name: 'hourly',
    args: { granularity: 'hourly' },
    answer: hourlyBody,
    before: '**Forecast Days:** 6\n\n',
    after:
      '\n\n*Hourly output capped at 48 hours (detail="standard"). Use detail="full" for the full 6-day hourly forecast.*\n\n',
  },
  {
    name: 'comparison',
    args: { compare_models: true },
    answer: (days, dropped) => comparisonBody(days, dropped, 0),
    before: '**Reference:** Open-Meteo best_match blend\n\n',
    after: '\n\n**Model agreement:**',
  },
  {
    name: 'ensemble',
    args: { ensemble_spread: true },
    answer: (days, dropped) => ensembleBody(days, dropped, 0),
    before: '4 perturbed members + control run\n\n',
    after: '\n\n**Forecast confidence:**',
  },
];

describe.each(VIEWS)('the header and the line: $name', ({ args, answer, before, after }) => {
  const ask = (days: number, sent: Body): Promise<string> =>
    forecast({ ...POINT, days, source: 'openmeteo', ...args }, fake(sent));

  it('counts the days left and says why, once, in its own paragraph', async () => {
    const text = await ask(7, answer(dates(11, 6), 1));
    expect(forecastDaysLine(text)).toBe('**Forecast Days:** 6');
    expect(text).toContain(`${before}${pastMidnightLine(6, 7)}${after}`);
    expect(count(text, LINE_STEM)).toBe(1);
  });

  it('prints a short body as before when no day was dropped', async () => {
    const text = await ask(7, answer(dates(11, 6), undefined));
    expect(forecastDaysLine(text)).toBe('**Forecast Days:** 7');
    expect(count(text, LINE_STEM)).toBe(0);
  });

  it('has no line when days were dropped and enough are left', async () => {
    const text = await ask(6, answer(dates(11, 6), 1));
    expect(forecastDaysLine(text)).toBe('**Forecast Days:** 6');
    expect(count(text, LINE_STEM)).toBe(0);
  });
});

it('keeps the requested count in the hourly cap line of a short body with no dropped day', async () => {
  const text = await forecast(
    { ...POINT, days: 7, source: 'openmeteo', granularity: 'hourly' },
    fake(hourlyBody(dates(11, 6), undefined))
  );
  expect(text).toContain('Use detail="full" for the full 7-day hourly forecast.*');
});

describe('a dropped day and a trimmed day together', () => {
  it('comparison: the count is taken before the trim, and the trim has its own note', async () => {
    const text = await forecast(
      { ...POINT, days: 7, source: 'openmeteo', compare_models: true },
      fake(comparisonBody(dates(11, 6), 1, 1))
    );
    expect(forecastDaysLine(text)).toBe('**Forecast Days:** 6');
    expect(text).toContain(`\n\n${pastMidnightLine(6, 7)}\n\n`);
    expect(text).toContain("*Note: 1 further day beyond most models' horizon was omitted*");
  });

  it('ensemble: the same', async () => {
    const text = await forecast(
      { ...POINT, days: 7, source: 'openmeteo', ensemble_spread: true },
      fake(ensembleBody(dates(11, 6), 1, 1))
    );
    expect(forecastDaysLine(text)).toBe('**Forecast Days:** 6');
    expect(text).toContain(`\n\n${pastMidnightLine(6, 7)}\n\n`);
    expect(text).toContain("*Note: 1 further day beyond the model's horizon was omitted*");
  });
});

describe('MET Norway', () => {
  const OLD_LINE = '*MET Norway publishes a 9-day forecast; showing all 9 of the 14 days requested.*';
  const OLD_STEM = '*MET Norway publishes a ';
  const BOTH_LINE =
    '*MET Norway publishes a 10-day forecast, and this one was loaded before midnight local time; showing 9 of the 14 days requested.*';

  function aggregate(dropped: number | undefined): MetnoDailyAggregate {
    const days = dates(11, 9).map(date => ({
      date,
      startsAt: `${date}T00:00:00.000+09:00`,
      hoursCovered: 24,
      complete: true,
      temperatureMaxC: 17,
      temperatureMinC: 10,
      temperatureBasis: 'window' as const,
    }));
    return {
      timezone: 'Asia/Tokyo',
      elevationM: 40,
      days,
      completeDayCount: 9,
      entriesSeen: 36,
      entriesAggregated: 36,
      entriesTrimmed: false,
      ...(dropped === undefined ? {} : { pastDaysDropped: dropped }),
    };
  }

  const ask = (days: number, dropped: number | undefined, args: Record<string, unknown> = {}): Promise<string> =>
    forecast(
      { ...TOKYO, days, ...args },
      { getForecast: vi.fn().mockRejectedValue(new ServiceUnavailableError('OpenMeteo', 'down')) },
      { getForecast: vi.fn().mockResolvedValue(aggregate(dropped)) }
    );

  it('has neither line when enough days are left', async () => {
    const text = await ask(7, 1);
    expect(forecastDaysLine(text)).toBe('**Forecast Days:** 7');
    expect(count(text, LINE_STEM)).toBe(0);
    expect(count(text, OLD_STEM)).toBe(0);
  });

  it('puts the new line in place of the horizon line when only the dropped day left it short', async () => {
    const text = await ask(10, 1);
    expect(text).toContain(`**Forecast Days:** 9\n\n${pastMidnightLine(9, 10)}\n\n## Saturday, January 11\n`);
    expect(count(text, LINE_STEM)).toBe(1);
    expect(count(text, OLD_STEM)).toBe(0);
  });

  // The horizon is the main cause here, so midnight is not given as the reason.
  it('names the real horizon and the midnight when both left it short', async () => {
    const text = await ask(14, 1);
    expect(text).toContain(`**Forecast Days:** 9\n\n${BOTH_LINE}\n\n## Saturday, January 11\n`);
    expect(count(text, LINE_STEM)).toBe(0);
    expect(count(text, OLD_STEM)).toBe(1);
  });

  it('keeps the horizon line when no day was dropped', async () => {
    const text = await ask(14, undefined);
    expect(text).toContain(`**Forecast Days:** 9\n\n${OLD_LINE}\n\n## Saturday, January 11\n`);
    expect(count(text, LINE_STEM)).toBe(0);
  });

  it('keeps the hourly sentence beside the new line', async () => {
    const text = await ask(14, 1, { granularity: 'hourly' });
    expect(text).toContain(
      '*MET Norway publishes no hourly product through this fallback; showing the daily forecast instead.*\n\n' +
        `${BOTH_LINE}\n\n## `
    );
  });
});

describe('the real service and the render together', () => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;
  type Get = Mock<() => Promise<{ data: Body }>>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function stub(...answers: (Body | Error)[]): Get {
    const get: Get = vi.fn();
    for (const a of answers) {
      if (a instanceof Error) get.mockRejectedValueOnce(a);
      else get.mockResolvedValueOnce({ data: a });
    }
    get.mockRejectedValue(new Error('one request too many'));
    (service as unknown as { forecastClient: { get: Get } }).forecastClient.get = get;
    return get;
  }

  /** A wall-clock time in Regina on a day of January 2025. */
  const at = (day: number, time: string): void => {
    vi.setSystemTime(new Date(`2025-01-${day}T${time}:00-06:00`));
  };
  const ask = (args: Record<string, unknown>): Promise<string> =>
    forecast({ ...POINT, source: 'openmeteo', ...args }, service);

  it('days: 7 starts with today after midnight, from the stored body', async () => {
    const get = stub(dailyBody(dates(10, 7), undefined));
    at(10, '23:30');
    const first = await ask({ days: 7 });
    expect(forecastDaysLine(first)).toBe('**Forecast Days:** 7');
    expect(dayHeadings(first)).toHaveLength(7);
    expect(dayHeadings(first)[0]).toBe('## Friday, January 10');
    expect(count(first, LINE_STEM)).toBe(0);

    at(11, '00:30');
    const second = await ask({ days: 7 });
    expect(dayHeadings(second)).toEqual(dayHeadings(first).slice(1));
    expect(second).toContain(
      `**Forecast Days:** 6\n\n${pastMidnightLine(6, 7)}\n\n## Saturday, January 11\n**Temperature:** High 41°F`
    );
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('days: 1 asks again after midnight and shows today', async () => {
    const get = stub(dailyBody(dates(10, 1), undefined), dailyBody(dates(11, 1), undefined));
    at(10, '23:30');
    expect(dayHeadings(await ask({ days: 1 }))).toEqual(['## Friday, January 10']);
    at(11, '00:30');
    const second = await ask({ days: 1 });
    expect(dayHeadings(second)).toEqual(['## Saturday, January 11']);
    expect(forecastDaysLine(second)).toBe('**Forecast Days:** 1');
    expect(count(second, LINE_STEM)).toBe(0);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('include_normals and include_astronomy start from the first day left', async () => {
    // Full moon: 2025-01-13, 16:27 in Regina. So the ended day and the first day left name different ones.
    stub(dailyBody(dates(13, 7), undefined));
    const normals = vi
      .spyOn(service, 'getClimateNormals')
      .mockResolvedValue({ tempHigh: 40, tempLow: 20, precipitation: 0.1, source: 'Open-Meteo', month: 1, day: 13 });
    const args = { days: 7, include_normals: true, include_astronomy: true };

    at(13, '23:30');
    const first = await ask(args);
    expect(normals).toHaveBeenLastCalledWith(POINT.latitude, POINT.longitude, 1, 13);
    expect(first).toContain('**Next full moon:** Jan 13 ·');

    at(14, '00:30');
    const second = await ask(args);
    expect(normals).toHaveBeenLastCalledWith(POINT.latitude, POINT.longitude, 1, 14);
    expect(second).toContain('**High Departure:** +4°F'); // 44 on the 14th against 40
    expect(second).toContain('**Next full moon:** Feb 12 ·');
    expect(normals).toHaveBeenCalledTimes(2);
  });

  it('get_weather_summary has no section for yesterday when the days: 1 request after midnight fails', async () => {
    const get = stub(dailyBody(dates(10, 1), undefined), new Error('upstream down'));
    const summary = async (): Promise<string> =>
      textOf(
        await handleGetWeatherSummary(
          { ...POINT, days: 1, source: 'openmeteo', include: ['forecast'] },
          NO_SERVICE as NOAAService,
          service,
          NCEI,
          NO_SERVICE as LocationStore,
          NO_SERVICE as GeocodingService
        )
      );
    at(10, '23:30');
    expect(dayHeadings(await summary())).toEqual(['## Friday, January 10']);
    at(11, '00:30');
    const second = await summary();
    expect(second).toContain('## forecast (unavailable)\n');
    expect(dayHeadings(second)).toEqual([]);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
