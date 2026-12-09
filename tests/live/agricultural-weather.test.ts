/**
 * Live check of the agricultural forecast request (get_agricultural_weather, T3).
 *
 * Iowa is the positive control (G47): a non-zero soil-moisture sample and a finite ET0 prove the
 * parser reads real values. The mid-Atlantic point must classify water-or-ice (every moisture
 * sample exactly 0). G9: skip (with a note) only on fixed transport failures; rethrow everything
 * else; every expect sits after the try/catch. G175: the console line shows each point's soil
 * state and null-tail count.
 */

import { describe, it, expect, type TestContext } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import {
  classifySoilMoisture,
  classifySoilTemperature,
  SOIL_MOISTURE_LAYERS,
  type AgriculturalForecast,
} from '../../src/utils/agriculture.js';
import { isOpenMeteoTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';

function nullTail(f: AgriculturalForecast): number {
  let tail = 0;
  for (let i = f.hourlyTime.length - 1; i >= 0; i--) {
    if (SOIL_MOISTURE_LAYERS.every(layer => f.soilMoisture[layer][i] == null)) tail += 1;
    else break;
  }
  return tail;
}

async function fetchPoint(
  ctx: TestContext,
  label: string,
  lat: number,
  lon: number
): Promise<AgriculturalForecast> {
  try {
    const forecast = await new OpenMeteoService().getAgriculturalForecast(lat, lon);
    console.log(
      `[agri-live] ${label}: soil moisture ${classifySoilMoisture(forecast)}, ` +
        `soil temperature ${classifySoilTemperature(forecast)}, null-tail hours ${nullTail(forecast)}`
    );
    return forecast;
  } catch (err) {
    if (isOpenMeteoTransportFailure(err)) {
      const detail = err instanceof Error ? err.message : 'transport failure';
      return skipUnverified(ctx, `Open-Meteo agricultural forecast ${label}: transport failure (${detail})`);
    }
    throw err;
  }
}

describe('Agricultural forecast (live)', () => {
  it('Iowa parses with the expected units and has real soil moisture and ET0', async (ctx) => {
    const f = await fetchPoint(ctx, 'Iowa', 41.6, -93.6);
    expect(f.dates).toHaveLength(7);
    expect(f.hourlyTime.length).toBeGreaterThan(0);
    // Positive control (G47)
    expect(classifySoilMoisture(f)).toBe('data');
    const nonZero = SOIL_MOISTURE_LAYERS.some(layer => f.soilMoisture[layer].some(v => v != null && v !== 0));
    expect(nonZero).toBe(true);
    expect(f.et0Mm.some(v => v != null && Number.isFinite(v))).toBe(true);
  }, 120_000);

  it('the mid-Atlantic point classifies water-or-ice', async (ctx) => {
    const forecast = await fetchPoint(ctx, 'Atlantic', 35, -40);
    expect(classifySoilMoisture(forecast)).toBe('water-or-ice');
  }, 120_000);
});
