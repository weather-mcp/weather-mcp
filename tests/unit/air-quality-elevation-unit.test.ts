/** The elevation of the air quality report follows the distance unit: the server's own, or the summary's. */
import { describe, expect, it } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';

const POINT = { latitude: 19.4326, longitude: -99.1332 };
const openMeteo = {
  getAirQuality: async () => ({
    ...POINT, elevation: 2230, timezone: 'America/Mexico_City', utc_offset_seconds: -21600,
    current: { time: '2026-12-30T18:00', us_aqi: 80 }, current_units: {}, hourly_units: {}, hourly: { time: [] },
  }),
};
const elevation = (result: { content: Array<{ text?: string }> }): string | undefined =>
  result.content.map(block => block.text ?? '').join('\n').split('\n').find(line => line.startsWith('**Elevation:**'));

const direct = async () => elevation(await handleGetAirQuality(POINT, openMeteo as never, {} as never, {} as never));
const summary = async (args: object) => elevation(await handleGetWeatherSummary(
  { ...POINT, include: ['air_quality'], ...args }, {} as never, openMeteo as never, {} as never, {} as never, {} as never
));

describe('elevation in get_air_quality', () => {
  it('is in feet with the default units', async () => {
    expect(await direct()).toBe('**Elevation:** 7316ft');
  });

  it('follows the units of a summary call', async () => {
    expect(await summary({ units: 'imperial' })).toBe('**Elevation:** 7316ft');
    expect(await summary({ units: 'metric' })).toBe('**Elevation:** 2230m');
  });
});
