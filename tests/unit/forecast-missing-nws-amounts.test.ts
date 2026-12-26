/**
 * A forecast that took the place of NOAA's says that the NWS ice amounts are missing, and the snow
 * amounts too where the substitute prints none (D1 of the small-faults-1226 design). A coverage
 * refusal, a chosen source and a NOAA answer have no such line.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { markNoaaProductFailure } from '../../src/utils/noaaProductFailure.js';
import { parseSpcCategoricalOutlook } from '../../src/utils/spcOutlook.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const NOW = '2026-12-25T15:00:00Z';
const GRAND_RAPIDS = { latitude: 42.9634, longitude: -85.6681 };
/** Inside the US routing box, so `auto` asks NOAA first. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const PARIS = { latitude: 48.8566, longitude: 2.3522 };
const ZONE = 'America/Detroit';

const ICE =
  '*This forecast is not from the National Weather Service (NWS), so any NWS ice amounts are missing here. That does not mean that no ice is expected.*';
const SNOW_AND_ICE =
  '*This forecast is not from the National Weather Service (NWS), so any NWS snow and ice amounts are missing here. That does not mean that no ice is expected.*';
/** In both texts, and in nothing else that a forecast prints. */
const ANY = 'amounts are missing here';

const PRODUCT_NOTE = '*NOAA could not provide its forecast for this location; showing Open-Meteo model data instead.*';
const PRODUCT_METNO_NOTE =
  '*NOAA could not provide its forecast for this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const REFUSAL_NOTE = '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const REFUSAL_METNO_NOTE =
  '*NOAA does not cover this location and Open-Meteo is not responding; showing MET Norway model data instead.*';
const SLOW_NOTE = '*NOAA did not answer in time; showing MET Norway model data instead.*';
const SNOW_LINE = '**Precipitation Type:** snow 3.2 in';

type Fn = (...args: unknown[]) => unknown;
type Fakes = Record<string, Fn>;
interface Services {
  noaa?: Fakes;
  openMeteo?: Fakes;
  metno?: Fakes;
  spc?: Fakes;
}

const resolves = (value: unknown): Fn => async () => value;
const rejects = (error: () => Error): Fn => async () => { throw error(); };
const hangs: Fn = () => new Promise(() => undefined);
const after = (ms: number, then: Fn): Fn => async () => {
  await new Promise(resolve => setTimeout(resolve, ms));
  return then();
};

const refusal = (): Error => new DataNotFoundError('NOAA', 'Unable to provide data for requested point');
const productFailure = (): Error => {
  const error = new DataNotFoundError('NOAA', 'Forecast not found');
  markNoaaProductFailure(error);
  return error;
};
const outage = (): Error => new ServiceUnavailableError('OpenMeteo', 'OpenMeteo API is currently unavailable');

const POINTS = { properties: { gridId: 'GRR', gridX: 1, gridY: 1, timeZone: ZONE } };
const productFails = (): Fakes => ({
  getPointData: resolves(POINTS),
  getForecast: rejects(productFailure),
  getHourlyForecast: rejects(productFailure),
});
const refuses = (): Fakes => ({ getPointData: rejects(refusal) });

/** Snow in both blocks: the daily table prints the amount, the hourly rows do not. */
const BODY = {
  elevation: 200,
  timezone: ZONE,
  utc_offset_seconds: -18000,
  daily: { time: ['2026-12-25'], temperature_2m_max: [30], temperature_2m_min: [20], snowfall_sum: [3.2] },
  hourly: {
    time: ['2026-12-25T10:00', '2026-12-25T11:00'],
    temperature_2m: [28, 27],
    relative_humidity_2m: [73, 74],
    precipitation: [0.1, 0.1],
    snowfall: [1.1, 1.2],
  },
};
const describeCode: Fakes = { getWeatherDescription: (code) => `WX-${String(code)}` };
const openMeteo = (getForecast: Fn = resolves(BODY)): Fakes => ({ ...describeCode, getForecast });
const metno = (getForecast: Fn = resolves({
  timezone: ZONE,
  elevationM: 200,
  days: [{ date: '2026-12-25', temperatureMaxC: 1, temperatureMinC: 0 }],
})): Fakes => ({ getForecast });

function call(args: Record<string, unknown>, services: Services) {
  return handleGetForecast(
    { ...GRAND_RAPIDS, ...args },
    (services.noaa ?? {}) as never, (services.openMeteo ?? {}) as never, NONE, NONE,
    undefined, undefined, undefined, services.metno as never, services.spc as never
  );
}

const answer = async (args: Record<string, unknown>, services: Services): Promise<string> =>
  textOf(await call(args, services));

/** The call inside a tool budget with `left` ms of it to go. `onSettled` watches the handler's own promise. */
async function answerInBudget(args: Record<string, unknown>, services: Services, left = 55_000, onSettled: () => void = () => undefined): Promise<string> {
  const start = Date.now();
  let spent = 0;
  const pending = runWithToolBudget(55_000, () => {
    spent = 55_000 - left;
    return call(args, services).finally(onSettled);
  }, { now: () => Date.now() - start + spent });
  await vi.advanceTimersByTimeAsync(60_000);
  return textOf(await pending);
}

const countOf = (text: string, part: string): number => text.split(part).length - 1;

function expectOnly(text: string, line: string): void {
  // An empty line above it, and an end of line below it.
  expect(text).toContain(`\n\n${line}\n`);
  expect(countOf(text, line)).toBe(1);
  expect(countOf(text, ANY)).toBe(1);
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(Date.parse(NOW));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_forecast: another source answers for a NOAA forecast', () => {
  it('NOAA\'s forecast fails, Open-Meteo answers daily: ice only, because its snow amount is there', async () => {
    const text = await answer({ granularity: 'daily' }, { noaa: productFails(), openMeteo: openMeteo(), metno: metno() });
    expect(text).toContain(PRODUCT_NOTE);
    expect(text).toContain(SNOW_LINE);
    expectOnly(text, ICE);
    // Directly under the forecast body, and nothing after it here.
    expect(text.endsWith(`\n\n${ICE}\n`)).toBe(true);
  });

  it('the same, hourly: snow and ice, because the hourly rows print no snow amount', async () => {
    const text = await answer({ granularity: 'hourly' }, { noaa: productFails(), openMeteo: openMeteo(), metno: metno() });
    expect(text).toContain(PRODUCT_NOTE);
    expect(text).toContain('**Humidity:** 73%');
    expect(text).not.toContain('**Precipitation Type:**');
    expectOnly(text, SNOW_AND_ICE);
  });

  it.each(['daily', 'hourly'])('Open-Meteo fails too and MET Norway answers, %s: snow and ice', async granularity => {
    const text = await answer({ granularity }, { noaa: productFails(), openMeteo: openMeteo(rejects(outage)), metno: metno() });
    expect(text).toContain(PRODUCT_METNO_NOTE);
    expectOnly(text, SNOW_AND_ICE);
  });

  it('NOAA is slow and MET Norway answers: snow and ice', async () => {
    const text = await answerInBudget({}, { noaa: { getPointData: hangs }, openMeteo: openMeteo(), metno: metno() });
    expect(text).toContain(SLOW_NOTE);
    expectOnly(text, SNOW_AND_ICE);
  });

  it('NOAA\'s forecast fails, Open-Meteo is slow and MET Norway answers: snow and ice', async () => {
    const text = await answerInBudget({}, { noaa: productFails(), openMeteo: openMeteo(hangs), metno: metno() });
    expect(text).toContain(PRODUCT_METNO_NOTE);
    expectOnly(text, SNOW_AND_ICE);
  });

  it('MET Norway wins, then the NOAA chain ends with Open-Meteo while the solar section is awaited: the text stays', async () => {
    const lateOpenMeteo = vi.fn(resolves(BODY));
    let returned = false;
    let pendingAtLateAnswer: boolean | undefined;
    const services: Services = {
      noaa: { ...productFails(), getForecast: after(3_000, rejects(productFailure)) },
      openMeteo: {
        ...openMeteo(async () => {
          pendingAtLateAnswer = !returned;
          return lateOpenMeteo();
        }),
        getSolarDaily: after(4_000, resolves({
          daily: { time: ['2026-12-25'], shortwave_radiation_sum: [3.6], sunshine_duration: [3600] },
        })),
      },
      metno: metno(after(600, metno().getForecast as Fn)),
    };
    // 10 s left: MET Norway starts at 2 s and wins at 2.6 s, before NOAA fails at 3 s.
    const text = await answerInBudget({ include_solar: true, days: 1 }, services, 10_000, () => { returned = true; });
    expect(lateOpenMeteo).toHaveBeenCalledTimes(1);
    expect(pendingAtLateAnswer).toBe(true);
    expect(text).toContain(SLOW_NOTE);
    expect(text).toContain('## Solar');
    expect(text).toContain('1.0 kWh/m²');
    expectOnly(text, SNOW_AND_ICE);
    expect(text.indexOf(SNOW_AND_ICE)).toBeLessThan(text.indexOf('## Solar'));
  });
});

describe('get_forecast: no line', () => {
  it('NOAA refuses the point and Open-Meteo answers', async () => {
    const text = await answer(TORONTO, { noaa: refuses(), openMeteo: openMeteo(), metno: metno() });
    expect(text).toContain(REFUSAL_NOTE);
    expect(text).not.toContain(ANY);
  });

  it('NOAA refuses the point and MET Norway answers', async () => {
    const text = await answer(TORONTO, { noaa: refuses(), openMeteo: openMeteo(rejects(outage)), metno: metno() });
    expect(text).toContain(REFUSAL_METNO_NOTE);
    expect(text).not.toContain(ANY);
  });

  it('NOAA refuses the point, Open-Meteo is slow and MET Norway answers', async () => {
    const text = await answerInBudget(TORONTO, { noaa: refuses(), openMeteo: openMeteo(hangs), metno: metno() });
    expect(text).toContain(REFUSAL_METNO_NOTE);
    expect(text).not.toContain(ANY);
  });

  it('source "openmeteo" at a US point', async () => {
    const text = await answer({ source: 'openmeteo' }, { openMeteo: openMeteo() });
    expect(text).toContain('*Data source: Open-Meteo');
    expect(text).not.toContain(ANY);
  });

  it('a point outside the US, answered by each of the two', async () => {
    const first = await answer(PARIS, { openMeteo: openMeteo(), metno: metno() });
    expect(first).toContain('*Data source: Open-Meteo');
    expect(first).not.toContain(ANY);
    const second = await answer(PARIS, { openMeteo: openMeteo(rejects(outage)), metno: metno() });
    expect(second).toContain('*Open-Meteo is not responding; showing MET Norway model data instead.*');
    expect(second).not.toContain(ANY);
  });

  it('NOAA answers', async () => {
    const text = await answer({}, {
      noaa: {
        getPointData: resolves(POINTS),
        getForecast: resolves({
          properties: {
            periods: [{
              number: 1, name: 'Today', startTime: '2026-12-25T06:00:00-05:00', endTime: '2026-12-25T18:00:00-05:00',
              isDaytime: true, temperature: 30, temperatureUnit: 'F', windSpeed: '5 mph', windDirection: 'N',
              shortForecast: 'Freezing Rain', detailedForecast: 'Freezing rain likely.',
            }],
          },
        }),
        getGridpointData: rejects(() => new Error('not needed')),
        getGridpointDataByCoordinates: rejects(() => new Error('not needed')),
      },
      openMeteo: openMeteo(),
      metno: metno(),
    });
    expect(text).toContain('*Data source: NOAA National Weather Service (US)*');
    expect(text).not.toContain(ANY);
  });
});

describe('where the line stands', () => {
  it('forecast, this line, the severe weather note, the SPC line', async () => {
    const outlook = parseSpcCategoricalOutlook(JSON.parse(readFileSync(
      new URL('../fixtures/spc-day1-20260428-1300-cat.json', import.meta.url), 'utf8')));
    const quiet = parseSpcCategoricalOutlook({ type: 'FeatureCollection', features: [] });
    vi.setSystemTime(Date.parse('2026-04-28T14:00:00Z'));
    const services: Services = {
      noaa: productFails(),
      openMeteo: openMeteo(resolves({
        elevation: 100,
        timezone: 'America/Chicago',
        daily: { time: ['2026-04-28'], temperature_2m_max: [72], temperature_2m_min: [55] },
      })),
      spc: { getDayOutlook: async (day) => (day === 1 ? outlook : quiet) },
    };
    const text = await answer({ latitude: 38.3, longitude: -90.0, include_severe_weather: true }, services);
    const places = [
      '*Data source: Open-Meteo',
      `\n\n${ICE}\n\n*Severe weather chances (\`include_severe_weather\`) come only with the official forecast`,
      '⛈️ **SPC convective outlook:** Marginal Risk',
    ].map(part => text.indexOf(part));
    expect(places.every(at => at > 0)).toBe(true);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expectOnly(text, ICE);
  });

  it('get_weather_summary: once, inside the forecast section', async () => {
    const text = textOf(await handleGetWeatherSummary(
      { ...GRAND_RAPIDS, include: ['forecast', 'air_quality'] },
      productFails() as never,
      { ...openMeteo(), getAirQuality: rejects(outage) } as never,
      NONE, NONE, NONE
    ));
    expectOnly(text, ICE);
    const [from, to] = [text.indexOf('# Weather Forecast'), text.indexOf('air_quality (unavailable)')];
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const section = text.slice(from, to);
    expect(section).toContain(PRODUCT_NOTE);
    expect(section).toContain(ICE);
  });
});
