/**
 * The air quality report and the Open-Meteo marine report hold model values, so no line may call their time an
 * observation. The air quality report names the model, beside sections that name a source of their own.
 */
import { describe, expect, it } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';

const LISBON = { latitude: 38.61, longitude: -9.47 };
const none = {} as never;
const base = { ...LISBON, elevation: 20, timezone: 'UTC', utc_offset_seconds: 0 };
const openMeteo = {
  getAirQuality: async () => ({ ...base, current: { time: '2026-12-31T14:00', interval: 3600, us_aqi: 55, european_aqi: 40 } }),
  getMarine: async () => ({ ...base, current: { time: '2026-12-31T14:00', interval: 3600, wave_height: 1.2 } })
} as never;
const down = { getStations: async () => { throw new Error('no station'); }, getGridpointData: async () => { throw new Error('no grid'); } } as never;
const LABEL = '**Modelled Values For:** Dec 31, 2026, 2:00 PM\n';
const SOURCE =
  '*Values with no other source named are modelled by the Copernicus Atmosphere Monitoring Service (CAMS) and come from Open-Meteo. They are not measurements.*\n';

const plain = (result: { content: Array<{ text?: string }> }): string => (result.content[0].text ?? '').replace(/[\u202F\u00A0]/g, ' ');

describe('the time of modelled values', () => {
  it.each<[string, () => Promise<{ content: Array<{ text?: string }> }>]>([
    ['get_air_quality', () => handleGetAirQuality({ ...LISBON }, openMeteo, none, none)],
    ['get_weather_summary', () => handleGetWeatherSummary({ ...LISBON, include: ['air_quality'] }, none, openMeteo, none, none, none)]
  ])('%s: a true label, and the model is named', async (_name, run) => {
    const text = plain(await run());
    expect(text).toContain(LABEL + SOURCE);
    expect(text).not.toMatch(/observation time/i);
  });

  it('get_marine_conditions: a true label', async () => {
    const text = plain(await handleGetMarineConditions({ ...LISBON }, down, openMeteo, none, none));
    expect(text).toContain(LABEL);
    expect(text).not.toMatch(/observation time/i);
  });
});
