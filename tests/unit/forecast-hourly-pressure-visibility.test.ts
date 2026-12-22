/**
 * The pressure trend and the poor-visibility lines of the Open-Meteo hourly forecast, through the handler. The
 * clock is 14:20 in Regina, so the first row is index 14. Absent fields are stated at the call (G95).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const START = 14;
const VISIBILITY_NOTE =
  '*Visibility is shown only below 5 km (3.1 mi), a limit set by this server. It can disagree with the Conditions line; both come from the forecast model.*';
const PRESSURE_NOTE =
  '*Falling or rising means a change of 3 hPa or more (0.09 inHg in that unit), a limit set by this server. On high ground, sea-level pressure is a calculated value.*';

type Values = (number | null)[] | undefined;
interface Spec {
  days: number;
  pressure: Values;
  visibility: Values;
  unit: string | undefined;
  humidity?: Values;
}

/** `length` values of `fill`, with some replaced by index. */
const series = (length: number, fill: number | null, at: Record<number, number | null>): (number | null)[] =>
  Array.from({ length }, (_, i) => (i in at ? at[i] : fill));

async function forecast(spec: Spec, args: Record<string, unknown> = {}): Promise<string> {
  const time = Array.from({ length: spec.days * 24 }, (_, i) => new Date(Date.UTC(2026, 0, 10, i)).toISOString().slice(0, 16));
  const answer = {
    elevation: 577,
    timezone: 'America/Regina',
    ...(spec.unit === undefined ? {} : { hourly_units: { visibility: spec.unit } }),
    daily: { time: [...new Set(time.map(t => t.slice(0, 10)))], temperature_2m_max: [20] },
    hourly: {
      time,
      temperature_2m: time.map(() => 20),
      weather_code: time.map(() => 45),
      relative_humidity_2m: spec.humidity ?? time.map(() => 90),
      ...(spec.pressure ? { pressure_msl: spec.pressure } : {}),
      ...(spec.visibility ? { visibility: spec.visibility } : {})
    }
  };
  const service = { getForecast: vi.fn().mockResolvedValue(answer), getWeatherDescription: (code: number) => `WX-${code}` };
  const result = await handleGetForecast(
    { latitude: 50.4452, longitude: -104.6189, granularity: 'hourly', source: 'openmeteo', days: spec.days, units: 'metric', ...args },
    NONE, service as never, NONE, NONE
  );
  return textOf(result).replace(/[\u202F\u00A0]/g, ' ');
}

const visibilityRows = (text: string): string[] => text.match(/^\*\*Visibility:\*\* .*$/gm) ?? [];
const pressureLine = (text: string): string | undefined => text.match(/^\*\*Sea-Level Pressure:\*\* (.*)$/m)?.[1];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-10T20:20:00Z'));
});
afterEach(() => vi.useRealTimers());

it('pins the text from the cap note to the first row', async () => {
  const text = await forecast({
    days: 3, unit: 'm',
    pressure: series(72, 900, { [START]: 1006, [START + 24]: 985 }),
    visibility: series(72, 24000, { [START]: 160 })
  });
  expect(text).toContain(
    '*Hourly output capped at 48 hours (detail="standard"). Use detail="full" for the full 3-day hourly forecast.*\n\n' +
      `**Sea-Level Pressure:** 1006 hPa at the start, 985 hPa after 24 hours (falling)\n\n${PRESSURE_NOTE}\n\n${VISIBILITY_NOTE}\n\n` +
      '## Jan 10, 2026, 14:00\n**Temperature:** 20°C\n**Humidity:** 90%\n**Visibility:** 0.2 km\n**Conditions:** WX-45\n\n## '
  );
  expect(visibilityRows(text)).toHaveLength(1);
});

describe('pressure', () => {
  const ask = (days: number, pressure: Values, args: Record<string, unknown> = {}): Promise<string> =>
    forecast({ days, pressure, visibility: undefined, unit: undefined }, args);
  const falling = series(48, 900, { [START]: 1006, [START + 24]: 985 });

  it('follows the pressure unit alone', async () => {
    expect(pressureLine(await ask(2, falling, { pressure_unit: 'inHg' }))).toBe('29.71 inHg at the start, 29.09 inHg after 24 hours (falling)');
    expect(pressureLine(await ask(2, falling, { units: 'imperial' }))).toBe('29.71 inHg at the start, 29.09 inHg after 24 hours (falling)');
  });

  it('is there when the rows shown stop before the end value', async () => {
    const text = await ask(2, falling, { detail: 'summary' });
    expect(text.match(/^## /gm)).toHaveLength(24);
    expect(pressureLine(text)).toContain('985 hPa after 24 hours');
  });

  it.each<[string, number, Values]>([
    ['one day, in the afternoon', 1, series(24, 1000, {})],
    ['no first value', 2, series(48, 1000, { [START]: null })],
    ['no value after 24 hours', 2, series(48, 1000, { [START + 24]: null })]
  ])('%s: no line and no note', async (_name, days, pressure) => {
    const text = await ask(days, pressure);
    expect(text).not.toContain('Pressure');
    expect(text).not.toContain(PRESSURE_NOTE);
  });
});

describe('visibility', () => {
  const ask = (visibility: Values, unit: string | undefined, args: Record<string, unknown> = {}, humidity?: Values): Promise<string> =>
    forecast({ days: 3, pressure: undefined, visibility, unit, humidity }, args);

  it('reads the unit of the answer', async () => {
    const poor = series(72, 60000, { [START + 1]: 3280.84 });
    expect(visibilityRows(await ask(poor, 'ft'))).toEqual(['**Visibility:** 1.0 km']);
    expect(visibilityRows(await ask(poor, 'm'))).toEqual(['**Visibility:** 3.3 km']);
    expect(visibilityRows(await ask(poor, 'ft', { distance_unit: 'mi' }))).toEqual(['**Visibility:** 0.6 mi']);
  });

  it.each<[string, Values, string | undefined]>([
    ['no unit', series(72, 100, {}), undefined],
    ['an unknown unit', series(72, 100, {}), 'km'],
    ['poor only in an hour that has ended', series(72, 24000, { [START - 1]: 100 }), 'm'],
    ['poor only after the row limit', series(72, 24000, { [START + 48]: 100 }), 'm'],
    ['no values', series(72, null, {}), 'm']
  ])('%s: no line and no note', async (_name, visibility, unit) => {
    const text = await ask(visibility, unit);
    expect(visibilityRows(text)).toEqual([]);
    expect(text).not.toContain('Visibility');
  });

  it('stands in the row of its own hour', async () => {
    // 11 PM on the first day, 2 AM on the next, and the last of the 48 rows.
    const text = await ask(series(72, 24000, { 23: 200, 26: 1200, [START + 47]: 3400 }), 'm');
    const found = text.split(/^## /m).slice(1)
      .filter(row => row.includes('**Visibility:**'))
      .map(row => [row.split('\n')[0], row.match(/Visibility:\*\* (.*)/)?.[1]]);
    expect(found).toEqual([
      ['Jan 10, 2026, 23:00', '0.2 km'],
      ['Jan 11, 2026, 02:00', '1.2 km'],
      ['Jan 12, 2026, 13:00', '3.4 km']
    ]);
  });

  it('prints in a row with no humidity', async () => {
    const text = await ask(series(72, 24000, { [START]: 100 }), 'm', {}, series(72, null, {}));
    expect(text).toContain('**Temperature:** 20°C\n**Visibility:** 0.1 km\n**Conditions:** WX-45\n');
  });
});

it('an answer without the fields, and a daily forecast with them, have no new text', async () => {
  const none = await forecast({ days: 3, pressure: undefined, visibility: undefined, unit: undefined });
  const daily = await forecast(
    { days: 3, pressure: series(72, 1000, { [START]: 1010 }), visibility: series(72, 100, {}), unit: 'm' },
    { granularity: 'daily' }
  );
  expect(daily).toContain('**Temperature:** High 20°C');
  for (const text of [none, daily]) expect(text).not.toMatch(/Pressure|Visibility/);
});
