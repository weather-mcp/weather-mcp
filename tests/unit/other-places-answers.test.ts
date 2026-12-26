/**
 * Where an answer names the other well-known places of a bare name: once, directly under the
 * `**Location:**` line and above every ✅, in the tools that take a name; and under
 * `**Coordinates:**` in `save_location`.
 *
 * The real handlers run with the real `GeocodingService`; only its three HTTP clients and the
 * weather services are fakes. Heads of answers are compared as one string (G96).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosInstance } from 'axios';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleSaveLocation } from '../../src/handlers/savedLocationsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const LISTS = (
  JSON.parse(
    readFileSync(new URL('../fixtures/open-meteo-place-names.json', import.meta.url), 'utf8')
  ) as { lists: Record<string, unknown[]> }
).lists;

interface Place {
  name: string;
  display: string;
  latitude: number;
  longitude: number;
  code: string;
}

const RIVER: Place = { name: 'Río Grande', display: 'Rio Grande, United States', latitude: 29.7443, longitude: -102.6747, code: 'us' };
const ATHENS: Place = { name: 'Athens', display: 'Athens, Greece', latitude: 37.9839, longitude: 23.7283, code: 'gr' };
const KINGSTON: Place = { name: 'Kingston', display: 'Kingston, Jamaica', latitude: 17.9713, longitude: -76.7928, code: 'jm' };

const RIVER_SENTENCE =
  '*This answer is only for the place above. The same name is also: Rio Grande, Rio Grande do Sul, Brazil; Rio Grande, Tierra del Fuego, Argentina; Río Grande, Zacatecas, Mexico; and others. If you mean one of them, add the country to the name.*';
const RIVER_HEAD = `**Location:** Rio Grande, United States (29.7443, -102.6747)\n\n${RIVER_SENTENCE}\n\n`;

type Client = { client: AxiosInstance; spacer?: { reserve: () => Promise<void> } };

/** The real service; Nominatim gives `place`, and Open-Meteo the recorded list of its name. */
function geocoderFor(place: Place, openMeteo: 'answers' | 'fails' | 'has no such method' = 'answers'): GeocodingService {
  const service = new GeocodingService();
  const { census, nominatim, openmeteo } = service as unknown as Record<string, Client>;
  for (const { spacer } of [census, nominatim]) {
    vi.spyOn(spacer as { reserve: () => Promise<void> }, 'reserve').mockResolvedValue();
  }
  vi.spyOn(census.client, 'get').mockResolvedValue({ data: { result: { addressMatches: [] } } });
  vi.spyOn(nominatim.client, 'get').mockResolvedValue({
    data: [
      {
        name: place.name,
        display_name: place.display,
        lat: String(place.latitude),
        lon: String(place.longitude),
        type: 'city',
        importance: 0.7,
        address: { country_code: place.code }
      }
    ]
  });
  const get = vi.spyOn(openmeteo.client, 'get');
  if (openMeteo === 'answers') get.mockResolvedValue({ data: { results: LISTS[place.name] } });
  else get.mockRejectedValue(new AxiosError('timeout of 1500ms exceeded', 'ECONNABORTED'));
  if (openMeteo === 'has no such method') {
    return { geocode: service.geocode.bind(service) } as unknown as GeocodingService;
  }
  return service;
}

const emptyStore = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;

function quietNws(features: unknown[] = []): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ updated: '2026-12-25T12:00:00Z', features }))
  } as unknown as NOAAService;
}

const quietGeoMet = (): GeoMetService =>
  ({ getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) }) as unknown as GeoMetService;
const quietMeteoAlarm = (): MeteoAlarmService =>
  ({ getWarnings: vi.fn(async () => []) }) as unknown as MeteoAlarmService;

interface Answer {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

async function alertsFor(place: Place, geocoder = geocoderFor(place)): Promise<Answer> {
  const google = {
    isKeyAvailable: vi.fn(() => false),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
  };
  const result = await handleGetAlerts(
    { city_name: place.name },
    quietNws(),
    emptyStore,
    geocoder,
    quietMeteoAlarm(),
    quietGeoMet(),
    nominatimAnswering(place.code),
    google as unknown as GoogleWeatherService
  );
  expect(google.getPublicAlerts).not.toHaveBeenCalled();
  return result;
}

async function summaryFor(place: Place, geocoder = geocoderFor(place)): Promise<Answer> {
  return handleGetWeatherSummary(
    { city_name: place.name, include: ['alerts'] },
    quietNws(),
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    emptyStore,
    geocoder,
    quietMeteoAlarm(),
    quietGeoMet(),
    nominatimAnswering(place.code)
  );
}

const TORNADO_WARNING = {
  properties: {
    event: 'Tornado Warning',
    severity: 'Extreme',
    urgency: 'Immediate',
    certainty: 'Observed',
    response: 'Shelter',
    senderName: 'NWS Midland/Odessa TX',
    expires: '2026-12-25T16:15:00-06:00'
  }
};

async function forecastFor(place: Place, geocoder = geocoderFor(place)): Promise<Answer> {
  const periods = [
    {
      number: 1,
      name: 'Today',
      startTime: '2026-12-25T06:00:00-06:00',
      endTime: '2026-12-25T18:00:00-06:00',
      isDaytime: true,
      temperature: 75,
      temperatureUnit: 'F',
      temperatureTrend: null,
      probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
      windSpeed: '5 mph',
      windDirection: 'N',
      icon: '',
      shortForecast: 'Sunny',
      detailedForecast: 'Sunny throughout.'
    }
  ];
  const noaa = {
    ...quietNws([TORNADO_WARNING]),
    getPointData: vi.fn(async () => ({
      properties: { gridId: 'MAF', gridX: 1, gridY: 1, timeZone: 'America/Chicago' }
    })),
    getForecast: vi.fn(async () => ({ properties: { updateTime: '2026-12-25T00:00:00-06:00', periods } })),
    getGridpointData: vi.fn(async () => Promise.reject(new Error('not needed'))),
    getGridpointDataByCoordinates: vi.fn(async () => Promise.reject(new Error('not needed')))
  } as unknown as NOAAService;
  return handleGetForecast(
    { city_name: place.name },
    noaa,
    { getForecast: vi.fn(async () => Promise.reject(new Error('not needed'))) } as unknown as OpenMeteoService,
    emptyStore,
    geocoder,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined,
    true
  );
}

const textOf = (answer: Answer): string => String(answer.content[0].text);
const countOf = (text: string, part: string): number => text.split(part).length - 1;

beforeEach(() => {
  clearCityGeocodeCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T13:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_alerts', () => {
  it('a quiet NWS point: the sentence stands under the location line and above the ✅', async () => {
    const text = textOf(await alertsFor(RIVER));
    const head = `${RIVER_HEAD}# Weather Alerts`;
    expect(text.slice(0, head.length)).toBe(head);
    expect(countOf(text, 'The same name is also')).toBe(1);
    expect(text.indexOf('✅')).toBeGreaterThan(head.length);
  });

  it('a MeteoAlarm country', async () => {
    const text = textOf(await alertsFor(ATHENS));
    const head =
      '**Location:** Athens, Greece (37.9839, 23.7283)\n\n' +
      '*This answer is only for the place above. The same name is also: Athens, Georgia, United States. If you mean one of them, add the country to the name.*\n\n' +
      '# ';
    expect(text.slice(0, head.length)).toBe(head);
    expect(text).toContain('MeteoAlarm');
  });

  it('a country with no source', async () => {
    const text = textOf(await alertsFor(KINGSTON));
    const head =
      '**Location:** Kingston, Jamaica (17.9713, -76.7928)\n\n' +
      '*This answer is only for the place above. The same name is also: Kingston, Ontario, Canada. If you mean one of them, add the country to the name.*\n\n' +
      '# ';
    expect(text.slice(0, head.length)).toBe(head);
    expect(text).toContain('**This is not an all-clear.**');
  });
});

describe('get_weather_summary', () => {
  it('has the sentence once, under its own location line and above the first section', async () => {
    const text = textOf(await summaryFor(RIVER));
    const head = `# Weather Summary\n\n${RIVER_HEAD}**Includes:** alerts`;
    expect(text.slice(0, head.length)).toBe(head);
    expect(countOf(text, 'The same name is also')).toBe(1);
    expect(text).toContain('✅');
  });
});

describe('get_forecast', () => {
  it('a warning banner stays above: banner, location line, sentence, forecast', async () => {
    const text = textOf(await forecastFor(RIVER));
    expect(text.startsWith('🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**')).toBe(true);
    expect(text).toContain(`\n\n${RIVER_HEAD}# Weather Forecast`);
    expect(countOf(text, 'The same name is also')).toBe(1);
  });
});

describe('a lookup that fails', () => {
  it.each([
    ['get_alerts, NWS', alertsFor, RIVER],
    ['get_alerts, no source', alertsFor, KINGSTON],
    ['get_weather_summary', summaryFor, RIVER],
    ['get_forecast', forecastFor, RIVER]
  ])('%s: the answer is that of a server without the lookup', async (_tool, ask, place) => {
    const failed = await ask(place, geocoderFor(place, 'fails'));
    clearCityGeocodeCache();
    const without = await ask(place, geocoderFor(place, 'has no such method'));
    expect(textOf(failed)).toContain('**Location:**');
    expect(textOf(failed)).not.toContain('same name');
    expect(textOf(failed)).toBe(textOf(without));
    expect('isError' in failed).toBe(false);
  });
});

describe('save_location', () => {
  const CORDOBA: Place = { name: 'Córdoba', display: 'Córdoba, Argentina', latitude: -31.4135, longitude: -64.1811, code: 'ar' };
  let dir: string;
  let store: LocationStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'weather-mcp-other-places-'));
    store = new LocationStore(join(dir, 'locations.json'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const save = async (geocoder: GeocodingService, args: Record<string, unknown> = {}): Promise<Answer> =>
    handleSaveLocation({ alias: 'trip', location_query: 'Córdoba', ...args }, store, geocoder);

  it('1. the sentence is a paragraph of its own under the coordinates', async () => {
    const text = textOf(await save(geocoderFor(CORDOBA)));
    const head =
      '# Saved Location\n\n**Alias:** `trip`\n**Name:** Córdoba\n**Coordinates:** -31.4135°, -64.1811°\n\n' +
      '*Only the place above was saved. The same name is also: Córdoba, Andalusia, Spain. If you mean one of them, save it again with the country in the name.*\n\n' +
      '**Country:** AR\n';
    expect(text.slice(0, head.length)).toBe(head);
  });

  it('2. nothing of it is in the file', async () => {
    await save(geocoderFor(CORDOBA));
    const withLookup = readFileSync(join(dir, 'locations.json'), 'utf8');
    expect(Object.keys((JSON.parse(withLookup) as { trip: object }).trip).sort()).toEqual([
      'country_code',
      'latitude',
      'longitude',
      'name',
      'saved_at',
      'updated_at'
    ]);
    expect(withLookup).not.toContain('Spain');
  });

  it('3. an edit by another client while the lookup is open is kept', async () => {
    store.set('trip', { name: 'Old', latitude: 1, longitude: 2, notes: 'original', activities: ['original'] });
    let release: () => void = () => undefined;
    const geocoder = geocoderFor(CORDOBA);
    const lookup = vi.spyOn(geocoder, 'findOtherPlaces').mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ places: ['Córdoba, Andalusia, Spain'], more: false });
        })
    );
    const saving = save(geocoder);
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1));

    const other = new LocationStore(join(dir, 'locations.json'));
    const current = other.get('trip');
    expect(current).toBeDefined();
    other.set('trip', { ...current!, notes: 'edited meanwhile', activities: ['kayaking'] });
    release();
    await saving;

    expect(store.get('trip')).toMatchObject({
      name: 'Córdoba',
      notes: 'edited meanwhile',
      activities: ['kayaking']
    });
  });

  it('4. a failed lookup: the place is saved, and the answer is that of a server without the lookup', async () => {
    const failed = await save(geocoderFor(CORDOBA, 'fails'));
    expect(store.get('trip')?.latitude).toBe(-31.4135);
    store.remove('trip');
    clearCityGeocodeCache();
    const without = await save(geocoderFor(CORDOBA, 'has no such method'));
    expect(textOf(failed)).not.toContain('same name');
    expect(textOf(failed)).toBe(textOf(without));
    expect('isError' in failed).toBe(false);
  });

  it('5. a name with its state, coordinates and an edit of the notes send no request', async () => {
    const geocoder = geocoderFor(CORDOBA);
    const { openmeteo } = geocoder as unknown as Record<string, Client>;
    const lookup = vi.spyOn(geocoder, 'findOtherPlaces');

    await save(geocoder, { location_query: 'Seattle, WA' });
    expect(openmeteo.client.get).not.toHaveBeenCalled();
    lookup.mockClear();
    await save(geocoder, { location_query: undefined, latitude: 1, longitude: 2, name: 'Córdoba' });
    await save(geocoder, { location_query: undefined, notes: 'only this' });
    expect(lookup).not.toHaveBeenCalled();
    expect(openmeteo.client.get).not.toHaveBeenCalled();

    await save(geocoder);
    expect(openmeteo.client.get).toHaveBeenCalledTimes(1);
  });
});
