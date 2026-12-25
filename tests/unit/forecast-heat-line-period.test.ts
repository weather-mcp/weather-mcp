/**
 * The NOAA daily list: under which period of a date its heat and cold lines stand, and the horizon
 * line when no period says whether it is a day.
 *
 * After midnight the first period of a date is the end of a night, and the day comes below it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DateTime } from 'luxon';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const PHOENIX = { latitude: 33.45, longitude: -112.07 };
const ZONE = 'America/Phoenix';
const HEAT = '🥵 **Heat stress (';
const COLD = '🥶 **Frostbite risk (';

type Period = Record<string, unknown>;

/** One period on 15 or 16 July. `flag` is what NWS sends as `isDaytime`. */
const period = (name: string, start: string, end: string, flag: unknown, temperature: number): Period => ({
  number: 1, name, startTime: `2026-07-${start}:00:00-07:00`, endTime: `2026-07-${end}:00:00-07:00`,
  isDaytime: flag, temperature, temperatureUnit: 'F', windSpeed: '5 mph', windDirection: 'S',
  shortForecast: 'Sunny', detailedForecast: `${name} detail.`
});

const series = (value: (hour: number) => number, uom: string) => ({
  uom: `wmoUnit:${uom}`,
  values: Array.from({ length: 48 }, (_, h) => ({
    validTime: `${DateTime.fromISO('2026-07-15T00:00', { zone: ZONE }).plus({ hours: h }).toUTC().toISO({ suppressMilliseconds: true })}/PT1H`,
    value: value(h)
  }))
});
/** 30 °C, and 42 °C at 3 PM of both days. */
const HOT = {
  temperature: series(h => (h % 24 === 15 ? 42 : 30), 'degC'), relativeHumidity: series(() => 40, 'percent'),
  windSpeed: series(() => 10, 'km_h-1'), skyCover: series(() => 10, 'percent')
};
/** -30 °C in the night and -20 °C by day, with wind. */
const FROZEN = {
  ...HOT, temperature: series(h => (h % 24 < 6 ? -30 : -20), 'degC'), windSpeed: series(() => 30, 'km_h-1')
};

async function render(periods: Period[], grid: object = HOT, args: Record<string, unknown> = {}): Promise<string> {
  const noaa = {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'PSR', gridX: 1, gridY: 1, timeZone: ZONE } }),
    getForecast: vi.fn().mockResolvedValue({ properties: { updateTime: '2026-07-15T00:00:00-07:00', periods } }),
    getGridpointData: vi.fn().mockResolvedValue({ properties: grid })
  };
  return textOf(await handleGetForecast(
    { ...PHOENIX, source: 'noaa', days: 2, ...args },
    noaa as never, NONE, NONE, NONE, { isAvailable: () => false } as never,
    undefined, undefined, undefined, undefined, true
  ));
}

/** The names of the periods that hold a line with this start, in order, one entry for each line. */
function under(text: string, mark: string): string[] {
  let name = '';
  return text.split('\n').flatMap(line => {
    if (line.startsWith('## ')) name = line.slice(3);
    return line.startsWith(mark) ? [name] : [];
  });
}

const OVERNIGHT = period('Overnight', '15T03', '15T06', false, 85);
const TODAY = period('Today', '15T06', '15T18', true, 108);
const TONIGHT = period('Tonight', '15T18', '16T06', false, 86);
const THURSDAY = period('Thursday', '16T06', '16T18', true, 108);

beforeEach(() => { vi.spyOn(logger, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the heat line of a date', () => {
  it('stands under the day when a night of the same date comes first', async () => {
    expect(under(await render([OVERNIGHT, TODAY, TONIGHT, THURSDAY]), HEAT)).toEqual(['Today', 'Thursday']);
  });

  it('passes over two nights of the same date', async () => {
    const second = period('Before sunrise', '15T05', '15T06', false, 85);
    expect(under(await render([OVERNIGHT, second, TODAY]), HEAT)).toEqual(['Today']);
  });

  it.each([[undefined], ['true'], [1], [null]])('a period with the flag %j between the night and the day does not take the lines', async flag => {
    const unknown = period('Unknown', '15T05', '15T06', flag, 85);
    // HeatRisk 3 on both days
    const grid = { ...HOT, heatRisk: series(() => 3, 'x') };
    const text = await render([OVERNIGHT, unknown, TODAY], grid);
    expect(under(text, HEAT)).toEqual(['Today']);
    expect(under(text, '🌡️ **NWS HeatRisk')).toEqual(['Today']);
  });

  it('two days of one date: the first one has the lines, once', async () => {
    const afternoon = period('This Afternoon', '15T12', '15T18', true, 108);
    expect(under(await render([OVERNIGHT, TODAY, afternoon]), HEAT)).toEqual(['Today']);
  });

  it.each<[string, Period[], string[]]>([
    ['a day first', [TODAY, TONIGHT, THURSDAY], ['Today', 'Thursday']],
    ['"Tonight" first', [TONIGHT, THURSDAY], ['Tonight', 'Thursday']],
    ['the day has no flag', [OVERNIGHT, { ...TODAY, isDaytime: undefined }], ['Overnight']],
    ['the day has a text as its flag', [OVERNIGHT, { ...TODAY, isDaytime: 'true' }], ['Overnight']],
    ['the night has no flag', [{ ...OVERNIGHT, isDaytime: undefined }, TODAY], ['Overnight']],
    ['the day has no start', [OVERNIGHT, { ...TODAY, startTime: undefined }], ['Overnight']],
    ['the day is not in the list', [OVERNIGHT, TONIGHT, THURSDAY], ['Overnight', 'Thursday']]
  ])('%s: under the first period, as before', async (_name, periods, expected) => {
    expect(under(await render(periods), HEAT)).toEqual(expected);
  });

  it('the day beyond the shown periods does not count', async () => {
    // One day asked for shows two periods
    const second = period('Before sunrise', '15T05', '15T06', false, 85);
    expect(under(await render([OVERNIGHT, second, TODAY], HOT, { days: 1 }), HEAT)).toEqual(['Overnight']);
  });

  it('the astronomy block does not move', async () => {
    const text = await render([OVERNIGHT, TODAY], HOT, { include_astronomy: true });
    expect(under(text, '**Moon:**')).toEqual(['Overnight']);
    expect(under(text, HEAT)).toEqual(['Today']);
  });
});

it('a frostbite line stays under the night, because its worst hour can be there', async () => {
  const text = await render([{ ...OVERNIGHT, temperature: -22 }, { ...TODAY, temperature: -4 }], FROZEN);
  expect(under(text, COLD)).toEqual(['Overnight']);
});

describe('the horizon line', () => {
  const LINE = /^\*NOAA publishes a .*$/m;
  it('is left out when no period says whether it is a day', async () => {
    const text = await render([{ ...TODAY, isDaytime: undefined }, { ...TONIGHT, isDaytime: null }]);
    expect(text).not.toMatch(LINE);
    expect(text).toContain('**Showing:** 2 periods\n');
  });

  it.each([['a text', 'true'], ['a number', 1]])('does not count %s as a day', async (_name, flag) => {
    expect(await render([{ ...TODAY, isDaytime: flag }, TONIGHT])).not.toMatch(LINE);
    const beside = await render([TODAY, TONIGHT, { ...THURSDAY, isDaytime: flag }]);
    expect(LINE.exec(beside)?.[0]).toContain('NOAA publishes a 1-day forecast; showing all 1 of the 2 days requested.');
  });

  it('counts the days when one period says so', async () => {
    const text = await render([TODAY, { ...TONIGHT, isDaytime: undefined }]);
    expect(LINE.exec(text)?.[0]).toContain('NOAA publishes a 1-day forecast; showing all 1 of the 2 days requested.');
  });
});
