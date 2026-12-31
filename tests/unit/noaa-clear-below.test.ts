/**
 * NWS gives a height with `CLR`: how far up the automatic sensor looks. The recorded report is KANJ, 30 December 2026
 * (`CLR` at 3810 m). A sky that is clear "at" a height says something else.
 */
import { describe, expect, it, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { textOf } from '../helpers/toolResult.js';

const PLACE = { latitude: 46.4953, longitude: -84.3453 };
const quantity = (unitCode: string, value: number | null) => ({ unitCode: `wmoUnit:${unitCode}`, value });

async function cloudLine(cloudLayers: object[], units: string): Promise<string | undefined> {
  const observation = {
    properties: {
      station: 'https://api.weather.gov/stations/KANJ', timestamp: new Date(Date.now() - 15 * 60_000).toISOString(),
      temperature: quantity('degC', -6), dewpoint: quantity('degC', -9), relativeHumidity: quantity('percent', 79),
      windDirection: quantity('degree_(angle)', 0), windSpeed: quantity('km_h-1', 0), windGust: quantity('km_h-1', null),
      barometricPressure: quantity('Pa', 101900), visibility: quantity('m', 16090), textDescription: 'Clear', cloudLayers
    }
  };
  const station = {
    geometry: { type: 'Point', coordinates: [PLACE.longitude, PLACE.latitude] },
    properties: { stationIdentifier: 'KANJ', name: 'Sault Ste Marie', timeZone: 'America/Detroit' }
  };
  const noaa = {
    getStations: vi.fn().mockResolvedValue({ features: [station] }),
    getLatestObservation: vi.fn().mockResolvedValue(observation),
    getObservations: vi.fn().mockResolvedValue({ features: [observation] })
  };
  const text = textOf(await handleGetCurrentConditions(
    { ...PLACE, source: 'noaa', units }, noaa as never, {} as never, { isAvailable: () => false } as never, {} as never, {} as never
  ));
  return text.split('\n').find(line => line.startsWith('**Cloud Cover:**'));
}

describe('a clear sky with a height', () => {
  it('is clear below that height, in both units', async () => {
    const clear = [{ base: quantity('m', 3810), amount: 'CLR' }];
    expect(await cloudLine(clear, 'metric')).toBe('**Cloud Cover:** Clear below 3810m');
    expect(await cloudLine(clear, 'imperial')).toBe('**Cloud Cover:** Clear below 12500ft');
  });

  it('a layer stays "at" its height, and a clear sky without one stays as it was', async () => {
    expect(await cloudLine([{ base: quantity('m', 1000), amount: 'OVC' }], 'metric')).toBe('**Cloud Cover:** Overcast at 1000m');
    expect(await cloudLine([{ base: quantity('m', null), amount: 'CLR' }], 'metric')).toBe('**Cloud Cover:** Clear');
  });
});
