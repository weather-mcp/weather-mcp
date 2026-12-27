/**
 * The line in `get_air_quality` for the part of PM10 that comes from wildfires. The amounts are those that the source
 * gave for Ourense on 15 August 2025. No line must also mean no word about smoke.
 */
import { describe, it, expect, vi } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const OURENSE = { latitude: 42.34, longitude: -7.86 };
const UNIT = 'μg/m³';

function body(current: Record<string, unknown>, unit: unknown = UNIT, pm10Unit: unknown = UNIT) {
  return {
    ...OURENSE, elevation: 162, timezone: 'Europe/Madrid', utc_offset_seconds: 7200,
    current_units: { pm10: pm10Unit, pm2_5: UNIT, ozone: UNIT, pm10_wildfires: unit },
    current: { time: '2025-08-15T09:00', interval: 3600, european_aqi: 90, pm2_5: 74.5, pm10: 95.8, ozone: 60, ...current }
  };
}
const render = async (answer: unknown): Promise<string> => textOf(await handleGetAirQuality(
  OURENSE, { getAirQuality: vi.fn().mockResolvedValue(answer) } as never, NONE, NONE
));
/** The list of pollutants, without its heading. */
const list = (text: string): string => text.slice(text.indexOf('**PM2.5 (Fine')).split('\n\n')[0];

const before = [
  '**PM2.5 (Fine Particulate Matter):** 75 μg/m³',
  '**PM10 (Coarse Particulate Matter):** 96 μg/m³',
  '**Ozone (O₃):** 60 μg/m³'
];

describe('the wildfire part of PM10', () => {
  it.each<[string, number, number, string]>([
    ['most of PM10', 80.6, 95.8, '81 μg/m³'],
    ['a small amount', 0.7, 95.8, '0.70 μg/m³'],
    ['the least that is not printed as 0', 0.005, 95.8, '0.01 μg/m³'],
    ['all of PM10', 95.8, 95.8, '96 μg/m³']
  ])('has a line directly below PM10: %s', async (_name, smoke, pm10, amount) => {
    expect(list(await render(body({ pm10_wildfires: smoke, pm10 })))).toBe([
      before[0], before[1], `**Wildfire smoke in this PM10:** ${amount} (CAMS model for Europe, not a measurement)`, before[2]
    ].join('\n'));
  });

  it.each<[string, unknown]>([
    ['null', null], ['0', 0], ['an amount that prints as 0', 0.004], ['absent', undefined], ['NaN', NaN], ['negative', -3],
    ['a string', '80.6'], ['more than PM10', 95.9]
  ])('has no line and no word: %s', async (_name, smoke) => {
    const text = await render(body({ pm10_wildfires: smoke }));
    expect(list(text)).toBe(before.join('\n'));
    expect(text).not.toMatch(/smoke|wildfire/i);
  });

  it.each<[string, unknown]>([['null', null], ['absent', undefined], ['a string', '95.8'], ['NaN', NaN], ['infinite', Infinity]])('has no line when PM10 is %s', async (_name, pm10) => {
    expect(await render(body({ pm10_wildfires: 0.7, pm10 }))).not.toMatch(/smoke|wildfire/i);
  });

  it.each<[string, unknown]>([['absent', undefined], ['empty', ''], ['not a text', 7]])('has no line when its unit is %s', async (_name, unit) => {
    const answer = body({ pm10_wildfires: 80.6 }, unit);
    if (unit === undefined) delete (answer.current_units as Record<string, unknown>).pm10_wildfires;
    expect(await render(answer)).not.toMatch(/smoke|wildfire/i);
  });

  it.each<[string, unknown, unknown, string]>([
    ['smoke in another unit than PM10', 'mg/m³', UNIT, '96 μg/m³'], ['PM10 with no unit', UNIT, null, '96']
  ])('has no line, and PM10 stays: %s', async (_name, unit, pm10Unit, amount) => {
    const text = await render(body({ pm10_wildfires: 80.6 }, unit, pm10Unit));
    expect(text).toContain(`**PM10 (Coarse Particulate Matter):** ${amount}\n`);
    expect(text).not.toMatch(/smoke|wildfire/i);
  });

  it('keeps a unit with a line break on one line', async () => {
    expect(await render(body({ pm10_wildfires: 80.6 }, 'μg/m³\n# No smoke', 'μg/m³\n# No smoke')))
      .toContain('**Wildfire smoke in this PM10:** 81 μg/m³ # No smoke (CAMS model for Europe, not a measurement)\n');
  });

  it('get_weather_summary has the line too', async () => {
    const getAirQuality = vi.fn().mockResolvedValue(body({ pm10_wildfires: 80.6 }));
    const text = textOf(await handleGetWeatherSummary(
      { ...OURENSE, include: ['air_quality'] }, NONE, { getAirQuality } as never, NONE, NONE, NONE
    ));
    expect(text).toContain('**Wildfire smoke in this PM10:** 81 μg/m³ (CAMS model for Europe, not a measurement)');
  });
});
