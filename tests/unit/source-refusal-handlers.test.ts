/**
 * An unknown `source` is refused before any request (design contract 1,
 * plan-input-contracts-source-date T2).
 *
 * Drives the real handler entry of each of the four tools that route on a
 * `source` of their own (the summary is covered by its own tests). Every
 * refusal is sent with a `city_name`, so a validator that ran after the
 * location lookup would reach the geocoder spy. Every service, the location
 * store included, is a recording fake whose every method throws: a refused
 * request must leave every record empty.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { SpcService } from '../../src/services/spc.js';
import type { CpcService } from '../../src/services/cpc.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { UsdmService } from '../../src/services/usdm.js';
import type { SnowpackSource } from '../../src/handlers/snowpackSection.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { NIFCService } from '../../src/services/nifc.js';
import type { FIRMSService } from '../../src/services/firms.js';

/**
 * A fake whose every method records its call and throws. Property reads are
 * not recorded (a handler may test a service for presence); calls are.
 */
function recordingFake<T>(name: string, calls: string[]): T {
  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then' || typeof prop === 'symbol') {
        return undefined;
      }
      return () => {
        calls.push(`${name}.${String(prop)}`);
        throw new Error(`${name}.${String(prop)} must not be called`);
      };
    }
  }) as T;
}

let calls: string[];
let geocode: ReturnType<typeof vi.fn>;
let geocoding: GeocodingService;
let store: LocationStore;

beforeEach(() => {
  clearCityGeocodeCache();
  calls = [];
  // A geocoder that answers, so a validator moved below the lookup would get
  // past it and reach the services rather than fail on "no match".
  geocode = vi.fn(async () => [
    { latitude: 47.6062, longitude: -122.3321, display_name: 'Seattle, WA', country_code: 'us' }
  ]);
  geocoding = { geocode } as unknown as GeocodingService;
  store = recordingFake<LocationStore>('store', calls);
});

/** Each refused value and how the message shows it, both as literals (G95). */
const REFUSED: ReadonlyArray<readonly [unknown, string]> = [
  ['nooa', 'nooa'],
  ['', ''],
  [null, 'null'],
  [123, '123'],
  ['NOAA', 'NOAA'],
];

function forecastCall(args: Record<string, unknown>) {
  return handleGetForecast(
    args,
    recordingFake<NOAAService>('noaa', calls),
    recordingFake<OpenMeteoService>('openMeteo', calls),
    store,
    geocoding,
    recordingFake<NCEIService>('ncei', calls),
    recordingFake<AcisService>('acis', calls),
    true,
    recordingFake<MetnoService>('metno', calls),
    recordingFake<SpcService>('spc', calls),
    true,
    recordingFake<CpcService>('cpc', calls)
  );
}

function currentCall(args: Record<string, unknown>) {
  return handleGetCurrentConditions(
    args,
    recordingFake<NOAAService>('noaa', calls),
    recordingFake<OpenMeteoService>('openMeteo', calls),
    recordingFake<NCEIService>('ncei', calls),
    store,
    geocoding,
    recordingFake<AcisService>('acis', calls),
    recordingFake<AviationWeatherService>('aviation', calls),
    true,
    recordingFake<UsdmService>('usdm', calls),
    recordingFake<SnowpackSource>('snotel', calls)
  );
}

function riverCall(args: Record<string, unknown>) {
  return handleGetRiverConditions(
    args,
    recordingFake<NOAAService>('noaa', calls),
    store,
    geocoding,
    recordingFake<OpenMeteoService>('openMeteo', calls),
    recordingFake<NominatimService>('nominatim', calls),
    recordingFake<EnvironmentAgencyService>('ea', calls)
  );
}

function wildfireCall(args: Record<string, unknown>) {
  return handleGetWildfireInfo(
    args,
    recordingFake<NIFCService>('nifc', calls),
    store,
    geocoding,
    recordingFake<FIRMSService>('firms', calls),
    recordingFake<NominatimService>('nominatim', calls)
  );
}

describe('get_forecast refuses an unknown source before any request', () => {
  it.each(REFUSED)('refuses source %j', async (value, shown) => {
    await expect(forecastCall({ city_name: 'Seattle', source: value })).rejects.toThrow(
      `Invalid source "${shown}". Valid sources for get_forecast: auto, noaa, openmeteo.`
    );
    expect(geocode).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('gives the source message, not a seasonal one, when both would refuse', async () => {
    // `days: 3` is a seasonal conflict on its own, so the order decides the message.
    await expect(
      forecastCall({ city_name: 'Seattle', granularity: 'seasonal', days: 3, source: 'nooa' })
    ).rejects.toThrow('Invalid source "nooa". Valid sources for get_forecast: auto, noaa, openmeteo.');
    expect(geocode).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('lets an allowed source through to the route auto would not pick at Seattle (source "openmeteo" reaches openMeteo)', async () => {
    const outcome = await forecastCall({ source: 'openmeteo', latitude: 47.6, longitude: -122.3 }).catch(
      (error: unknown) => error
    );
    expect(String(outcome)).not.toContain('Invalid source');
    expect(calls.some(call => call.startsWith('openMeteo.'))).toBe(true);
    // noaa.getAlerts is the critical-alert banner, gated on the location and not the source.
    expect(calls.some(call => call.startsWith('noaa.') && call !== 'noaa.getAlerts')).toBe(false);
    expect(geocode).not.toHaveBeenCalled();
  });
});

describe('get_current_conditions refuses an unknown source before any request', () => {
  it.each(REFUSED)('refuses source %j', async (value, shown) => {
    await expect(
      currentCall({ city_name: 'Seattle', include_fire_weather: true, source: value })
    ).rejects.toThrow(
      `Invalid source "${shown}". Valid sources for get_current_conditions: auto, noaa, openmeteo, metar.`
    );
    expect(geocode).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('lets an allowed source through to the route auto would not pick at Seattle (source "openmeteo" reaches openMeteo)', async () => {
    const outcome = await currentCall({ source: 'openmeteo', latitude: 47.6, longitude: -122.3 }).catch(
      (error: unknown) => error
    );
    expect(String(outcome)).not.toContain('Invalid source');
    expect(calls.some(call => call.startsWith('openMeteo.'))).toBe(true);
    // noaa.getAlerts is the critical-alert banner, gated on the location and not the source.
    expect(calls.some(call => call.startsWith('noaa.') && call !== 'noaa.getAlerts')).toBe(false);
    expect(geocode).not.toHaveBeenCalled();
  });
});

describe('get_river_conditions refuses an unknown source before any request', () => {
  it.each(REFUSED)('refuses source %j', async (value, shown) => {
    await expect(riverCall({ city_name: 'Seattle', source: value })).rejects.toThrow(
      `Invalid source "${shown}". Valid sources for get_river_conditions: auto, noaa, openmeteo, ea, eccc.`
    );
    expect(geocode).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('lets an allowed source through to the route auto would not pick at Seattle (source "openmeteo" reaches openMeteo)', async () => {
    const outcome = await riverCall({ source: 'openmeteo', latitude: 47.6, longitude: -122.3 }).catch(
      (error: unknown) => error
    );
    expect(String(outcome)).not.toContain('Invalid source');
    expect(calls.some(call => call.startsWith('openMeteo.'))).toBe(true);
    expect(calls.some(call => call.startsWith('noaa.'))).toBe(false);
    expect(geocode).not.toHaveBeenCalled();
  });
});

describe('get_wildfire_info refuses an unknown source before any request', () => {
  it.each(REFUSED)('refuses source %j', async (value, shown) => {
    await expect(wildfireCall({ city_name: 'Seattle', source: value })).rejects.toThrow(
      `Invalid source "${shown}". Valid sources for get_wildfire_info: auto, nifc, firms.`
    );
    expect(geocode).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('lets an allowed source through to the route auto would not pick at Seattle (source "firms" reaches firms)', async () => {
    const outcome = await wildfireCall({ source: 'firms', latitude: 47.6, longitude: -122.3 }).catch(
      (error: unknown) => error
    );
    expect(String(outcome)).not.toContain('Invalid source');
    expect(calls.some(call => call.startsWith('firms.'))).toBe(true);
    expect(calls.some(call => call.startsWith('nifc.'))).toBe(false);
    expect(geocode).not.toHaveBeenCalled();
  });
});
