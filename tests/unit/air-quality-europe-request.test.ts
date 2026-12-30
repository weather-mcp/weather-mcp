/**
 * What `get_air_quality` asks Open-Meteo for: the names of the CAMS model for Europe only in its box, and the same
 * text as before everywhere else. The lists are literals, because one wrong name fails the whole request.
 */
import { describe, it, expect, vi } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';

type Private = { makeRequestToAirQuality: (url: string, params: Record<string, string | number>) => Promise<unknown> };

const CURRENT = 'pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone,aerosol_optical_depth,dust,uv_index,uv_index_clear_sky,ammonia,' +
  'alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,olive_pollen,ragweed_pollen,' +
  'european_aqi,european_aqi_pm2_5,european_aqi_pm10,european_aqi_nitrogen_dioxide,european_aqi_ozone,european_aqi_sulphur_dioxide,' +
  'us_aqi,us_aqi_pm2_5,us_aqi_pm10,us_aqi_nitrogen_dioxide,us_aqi_ozone,us_aqi_sulphur_dioxide,us_aqi_carbon_monoxide';
const HOURLY = 'us_aqi,european_aqi,uv_index';

function setup() {
  const service = new OpenMeteoService();
  service.clearCache();
  // The first hour of tomorrow, so that the stored answer still has a day when it is read again.
  const time = [`${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T00:00`];
  const answer = {
    latitude: 52.52, longitude: 13.4, utc_offset_seconds: 0, timezone: 'GMT', elevation: 38,
    current: { time: time[0], interval: 3600, us_aqi: 42 },
    hourly: { time, us_aqi: [40], european_aqi: [20], uv_index: [1] }
  } as OpenMeteoAirQualityResponse;
  const spy = vi.spyOn(service as unknown as Private, 'makeRequestToAirQuality').mockResolvedValue(answer);
  const params = async (latitude: number, longitude: number, forecast: boolean) => {
    await service.getAirQuality(latitude, longitude, forecast, 5);
    return spy.mock.calls[spy.mock.calls.length - 1][1];
  };
  return { spy, params };
}

describe('the air-quality request', () => {
  it.each([false, true])('Detroit: the lists of before (forecast %s)', async forecast => {
    const params = await setup().params(42.33, -83.05, forecast);
    expect(params.current).toBe(CURRENT);
    expect(params.hourly).toBe(forecast ? HOURLY : undefined);
  });

  it.each([false, true])('Berlin: the wildfire part of PM10 comes last (forecast %s)', async forecast => {
    const params = await setup().params(52.52, 13.405, forecast);
    expect(params.current).toBe(`${CURRENT},pm10_wildfires`);
    expect(params.hourly).toBe(forecast ? HOURLY : undefined);
  });

  it('follows the box at its edge', async () => {
    const { params } = setup();
    expect((await params(29.5, 10, false)).current).toBe(`${CURRENT},pm10_wildfires`);
    expect((await params(29.49, 10, false)).current).toBe(CURRENT);
  });

  it('a second call for the same point makes no request', async () => {
    const { spy, params } = setup();
    await params(52.52, 13.405, true);
    await params(52.52, 13.405, true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
