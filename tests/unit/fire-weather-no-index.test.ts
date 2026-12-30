/**
 * A US point where NWS gives none of the three fire indices gets no rating from this server (O2 of the observed-data
 * review). Before, the month, a longitude and the humidity made a "Seasonal Fire Risk: Low" out of nothing, also on
 * days such as the Los Angeles fires of January.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NO_NWS_FIRE_INDEX_LINE } from '../../src/utils/fireWeather.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationResponse, StationCollectionResponse, GridpointResponse } from '../../src/types/noaa.js';
import { textOf } from '../helpers/toolResult.js';

/** Every word with which the old block rated the place, the month or the weather. */
const OWN_RATING = /Seasonal|season|minimal fire|risk periods|regional fire|do not meet|do not support|not being calculated|: Low/i;

interface Place {
  latitude: number;
  longitude: number;
  timeZone: string;
  time: string;
  humidity: number;
}

const PLACES: Record<string, Place> = {
  'Los Angeles, 8 January, 8 %': { latitude: 34.05, longitude: -118.24, timeZone: 'America/Los_Angeles', time: '2026-01-08T20:00:00Z', humidity: 8 },
  'Amarillo, 15 March, 12 %': { latitude: 35.2, longitude: -101.8, timeZone: 'America/Chicago', time: '2026-03-15T20:00:00Z', humidity: 12 },
  'Orlando, 10 April, 25 %': { latitude: 28.5, longitude: -81.4, timeZone: 'America/New_York', time: '2026-04-10T18:00:00Z', humidity: 25 },
  'Phoenix, 20 June, 5 %': { latitude: 33.45, longitude: -112.07, timeZone: 'America/Phoenix', time: '2026-06-20T21:00:00Z', humidity: 5 },
  'Clare, 15 July, 85 %': { latitude: 43.82, longitude: -84.77, timeZone: 'America/Detroit', time: '2026-07-15T18:00:00Z', humidity: 85 },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

async function render(place: Place, gridpoint: Record<string, unknown>): Promise<string> {
  vi.setSystemTime(Date.parse(place.time) + 10 * 60000);
  const observation = {
    properties: {
      station: 'https://api.weather.gov/stations/KAAA',
      timestamp: place.time,
      textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degF', value: 68 },
      dewpoint: { unitCode: 'wmoUnit:degF', value: 30 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: place.humidity },
    },
  } as unknown as ObservationResponse;
  const stations = {
    type: 'FeatureCollection',
    features: [{ properties: { stationIdentifier: 'KAAA', name: 'Test Field', timeZone: place.timeZone } }],
  } as unknown as StationCollectionResponse;
  const noaa = {
    getStations: vi.fn().mockResolvedValue(stations),
    getLatestObservation: vi.fn().mockResolvedValue(observation),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: gridpoint } as unknown as GridpointResponse),
  };
  const result = await handleGetCurrentConditions(
    { latitude: place.latitude, longitude: place.longitude, include_fire_weather: true },
    noaa as unknown as NOAAService,
    { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn(() => 'TESTWX') } as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return textOf(result);
}

function series(place: Place, value: number, uom?: string): Record<string, unknown> {
  return { ...(uom ? { uom } : {}), values: [{ validTime: `${place.time.slice(0, 19)}+00:00/PT3H`, value }] };
}

const section = (text: string): string => text.slice(text.indexOf('## Fire Weather'), text.indexOf('\n---\n'));

describe('get_current_conditions fire weather with no NWS index', () => {
  it('the line rates nothing and says so', () => {
    expect(NO_NWS_FIRE_INDEX_LINE).toContain('NWS gives none here');
    expect(NO_NWS_FIRE_INDEX_LINE).toContain('says nothing about the fire risk');
    expect(NO_NWS_FIRE_INDEX_LINE).not.toMatch(OWN_RATING);
  });

  for (const [name, place] of Object.entries(PLACES)) {
    it(`${name}: the same line, no rating of our own`, async () => {
      const text = section(await render(place, { mixingHeight: series(place, 700, 'wmoUnit:m') }));
      expect(text).toContain(`## Fire Weather\n\n${NO_NWS_FIRE_INDEX_LINE}\n\n**Atmospheric Monitoring:**\n**Mixing Height:** `);
      expect(text).not.toMatch(OWN_RATING);
    });
  }

  it('keeps the line when there is no mixing height or transport wind either', async () => {
    const text = section(await render(PLACES['Phoenix, 20 June, 5 %'], {}));
    expect(text).toContain(`${NO_NWS_FIRE_INDEX_LINE}\n\nNo atmospheric monitoring data available`);
    expect(text).not.toMatch(OWN_RATING);
  });

  // The whole section, so that an index of 0 can neither bring the line back nor vanish itself.
  it.each([
    ['hainesIndex', 0, '**🟢 Haines Index:** 0 (Low)'],
    ['hainesIndex', 3, '**🟢 Haines Index:** 3 (Low)'],
    ['grasslandFireDangerIndex', 0, '**🟢 Grassland Fire Danger:** 0 (Low)'],
    ['grasslandFireDangerIndex', 3, '**🟠 Grassland Fire Danger:** 3 (High)'],
    ['redFlagThreatIndex', 0, '**🟢 Red Flag Threat:** 0 (Low)'],
    ['redFlagThreatIndex', 3, '**🟢 Red Flag Threat:** 3 (Low)'],
  ])('%s of %s is printed, and the line is left out', async (key, value, line) => {
    const place = PLACES['Phoenix, 20 June, 5 %'];
    const lines = section(await render(place, { [key]: series(place, value) })).split('\n').filter(Boolean);
    expect(lines.slice(0, 2)).toEqual(['## Fire Weather', line]);
    expect(lines).toHaveLength(3); // the index's own description, and nothing else
    expect(lines.join('\n')).not.toContain(NO_NWS_FIRE_INDEX_LINE);
  });
});
