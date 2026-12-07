/**
 * Live check of the agricultural forecast request (get_agricultural_weather, T3).
 *
 * Iowa is the positive control (G47): a non-zero soil-moisture sample and a finite ET0 prove the
 * parser reads real values. The mid-Atlantic point must classify water-or-ice (every moisture
 * sample exactly 0). G9: skip (log and pass) only on fixed transport failures; rethrow everything
 * else; every expect sits after the try/catch. G175: the console line shows each point's soil
 * state and null-tail count.
 */

import { describe, it, expect } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import {
  classifySoilMoisture,
  classifySoilTemperature,
  SOIL_MOISTURE_LAYERS,
  type AgriculturalForecast,
} from '../../src/utils/agriculture.js';
import { isOpenMeteoTransportFailure } from '../helpers/liveServiceTransport.js';

function nullTail(f: AgriculturalForecast): number {
  let tail = 0;
  for (let i = f.hourlyTime.length - 1; i >= 0; i--) {
    if (SOIL_MOISTURE_LAYERS.every(layer => f.soilMoisture[layer][i] == null)) tail += 1;
    else break;
  }
  return tail;
}

async function fetchPoint(
  label: string,
  lat: number,
  lon: number
): Promise<{ forecast?: AgriculturalForecast; skipped?: string }> {
  try {
    const forecast = await new OpenMeteoService().getAgriculturalForecast(lat, lon);
    console.log(
      `[agri-live] ${label}: soil moisture ${classifySoilMoisture(forecast)}, ` +
        `soil temperature ${classifySoilTemperature(forecast)}, null-tail hours ${nullTail(forecast)}`
    );
    return { forecast };
  } catch (err) {
    if (isOpenMeteoTransportFailure(err)) {
      const skipped = err instanceof Error ? err.message : 'transport failure';
      console.log(`[agri-live] ${label}: skipped (${skipped})`);
      return { skipped };
    }
    throw err;
  }
}

describe('Agricultural forecast (live)', () => {
  it('Iowa parses with the expected units and has real soil moisture and ET0', async () => {
    const { forecast, skipped } = await fetchPoint('Iowa', 41.6, -93.6);
    if (skipped !== undefined) return;
    expect(forecast).toBeDefined();
    const f = forecast as AgriculturalForecast;
    expect(f.dates).toHaveLength(7);
    expect(f.hourlyTime.length).toBeGreaterThan(0);
    // Positive control (G47)
    expect(classifySoilMoisture(f)).toBe('data');
    const nonZero = SOIL_MOISTURE_LAYERS.some(layer => f.soilMoisture[layer].some(v => v != null && v !== 0));
    expect(nonZero).toBe(true);
    expect(f.et0Mm.some(v => v != null && Number.isFinite(v))).toBe(true);
  }, 120_000);

  it('the mid-Atlantic point classifies water-or-ice', async () => {
    const { forecast, skipped } = await fetchPoint('Atlantic', 35, -40);
    if (skipped !== undefined) return;
    expect(classifySoilMoisture(forecast as AgriculturalForecast)).toBe('water-or-ice');
  }, 120_000);
});
