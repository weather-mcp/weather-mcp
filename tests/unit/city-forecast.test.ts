import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import type { UnitPreferences } from '../../src/config/units.js';
import { calculateDistance } from '../../src/utils/distance.js';
import {
  CITY_FORECAST_FUTURE_SKEW_MS,
  CITY_FORECAST_LICENCE_URL,
  CITY_FORECAST_MAX_AGE_MS,
  CITY_FORECAST_MAX_PERIODS,
  CITY_FORECAST_MAX_PLACES,
  CITY_FORECAST_MAX_RESPONSE_BYTES,
  CITY_FORECAST_MAX_TEXT,
  CITY_FORECAST_RADIUS_KM,
  CITY_FORECAST_REQUEST_RADIUS_KM,
  CITY_FORECAST_SECTION_WAIT_MS,
  CITY_FORECAST_UNUSABLE_MESSAGE,
  cityForecastPoint,
  cityForecastRequestParams,
  formatCityForecastSection,
  parseCityForecasts,
  selectCityForecast,
  type CityForecastPlace,
  type CityForecastSelection
} from '../../src/utils/cityForecast.js';

// Every fixture is the live collection as captured 2026-12-21 about 16:01Z, trimmed by a script of
// the fields this module never reads (current conditions, hourly, rise and set, normals; G206). The
// newest issue is 16:00:00Z, so the clock is frozen 90 seconds after it, and every age below is
// computed from it, passed in (G67).
const NOW = Date.parse('2026-12-21T16:01:30.000Z');
// Literal instants (G160): the 16:00Z issue, the 10:00Z one (Chelsea's) and the clock.
const ISSUE_MS = 1_797_868_800_000;
const CHELSEA_MS = 1_797_847_200_000;
const HOUR = 3_600_000;

const OTTAWA: [number, number] = [45.4215, -75.6972];
const HARTLAND: [number, number] = [48.57, -123.46];
const KANANASKIS: [number, number] = [51.04, -115.26];
const DETROIT: [number, number] = [42.3314, -83.0458];
const BOISBRIAND: [number, number] = [45.61, -73.84];

const METRIC_12H: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h'
};
const IMPERIAL_24H: UnitPreferences = {
  temperature: 'F',
  windSpeed: 'mph',
  precipitation: 'inch',
  pressure: 'inHg',
  distance: 'mi',
  timeFormat: '24h'
};

/** UTC-6 all year since 1960, so the pinned text does not depend on the Node build's zone data (G259). */
const FIXED_ZONE = 'America/Regina';

type Json = Record<string, unknown>;
type Feature = { properties: Json & { forecastGroup: { forecasts: Json[]; timestamp: Json } }; geometry: Json };
type Body = { type: unknown; features: Feature[]; numberMatched: unknown; links?: unknown[] } & Json;

function load(name: string): Body {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/eccc-city-forecast/${name}.json`, import.meta.url), 'utf8')
  ) as Body;
}

function placesOf(name: string): CityForecastPlace[] {
  return parseCityForecasts(load(name));
}

function pick(name: string, at: [number, number], days = 7, nowMs = NOW): CityForecastSelection | null {
  return selectCityForecast(placesOf(name), at[0], at[1], nowMs, days);
}

/** The Ottawa feature (third of three), alone in a body, edited by `edit`. */
function ottawaBody(edit?: (feature: Feature) => void): Body {
  const body = load('ottawa');
  const feature = body.features[2];
  edit?.(feature);
  return { ...body, features: [feature], numberMatched: 1, numberReturned: 1 };
}

function ottawaPlace(): CityForecastPlace {
  return placesOf('ottawa')[2];
}

function section(selected: CityForecastSelection | null, prefs = METRIC_12H, zone = FIXED_ZONE): string {
  if (selected === null) throw new Error('no place');
  return formatCityForecastSection(selected, prefs, zone);
}

function periodAt(name: string, text: string | undefined): Json {
  const entry: Json = { period: { value: { en: name }, textForecastName: { en: name } } };
  if (text !== undefined) entry.textSummary = { en: text };
  return entry;
}

/** A place built by hand, at a given spot, for the limit rows. */
function placeAt(latitude: number, longitude: number, over: Partial<CityForecastPlace> = {}): CityForecastPlace {
  return {
    name: 'Testville',
    region: 'Test region',
    latitude,
    longitude,
    issuedAt: '2026-12-21T16:00:00Z',
    issuedAtMs: ISSUE_MS,
    periods: [{ day: 1, name: 'Monday', text: 'Sunny.' }],
    ...over
  };
}

const OTTAWA_METRIC = [
  '## Environment Canada forecast: Ottawa (2.5 km away)',
  '',
  "*For the region Ottawa North - Kanata - Orléans, issued Dec 21, 2026, 10:00 AM CST. The text is Environment Canada's own, in metric units.*",
  '',
  '- **Monday:** Mainly cloudy with 40 percent chance of flurries. Wind west 30 km/h gusting to 50 becoming light late this afternoon. High plus 2. UV index 1 or low.',
  '- **Monday night:** Mainly cloudy. 30 percent chance of flurries this evening. Clearing overnight. Wind up to 15 km/h. Low minus 10. Wind chill minus 5 this evening and minus 14 overnight.',
  '',
  "*One region's forecast, separate from the model forecast above; the two can differ. It is not a warning service: use get_alerts for warnings.*",
  '',
  '*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada. Licence: https://eccc-msc.github.io/open-data/en/licence/*'
].join('\n');

describe('constants', () => {
  it('pins every design number to a literal (G160)', () => {
    expect(CITY_FORECAST_RADIUS_KM).toBe(10);
    expect(CITY_FORECAST_REQUEST_RADIUS_KM).toBe(11);
    expect(CITY_FORECAST_MAX_AGE_MS).toBe(64_800_000);
    expect(CITY_FORECAST_FUTURE_SKEW_MS).toBe(3_600_000);
    expect(CITY_FORECAST_MAX_PLACES).toBe(20);
    expect(CITY_FORECAST_MAX_PERIODS).toBe(20);
    expect(CITY_FORECAST_MAX_TEXT).toBe(1000);
    expect(CITY_FORECAST_MAX_RESPONSE_BYTES).toBe(2_621_440);
    expect(CITY_FORECAST_SECTION_WAIT_MS).toBe(6000);
    expect(CITY_FORECAST_LICENCE_URL).toBe('https://eccc-msc.github.io/open-data/en/licence/');
    expect(CITY_FORECAST_UNUSABLE_MESSAGE).toBe('ECCC city forecast returned an unusable response');
    expect(CacheConfig.ttl.cityForecast).toBe(1_800_000);
  });

  it('keeps the test clock where the captures expect it', () => {
    expect(NOW - ISSUE_MS).toBe(90_000);
    expect(ISSUE_MS - CHELSEA_MS).toBe(6 * HOUR);
    expect(ottawaPlace().issuedAtMs).toBe(ISSUE_MS);
  });
});

describe('captured places', () => {
  it('Ottawa: the city at 2.46 km, never Chelsea, which is 11.85 km away', () => {
    const picked = pick('ottawa', OTTAWA);
    expect(picked?.name).toBe('Ottawa');
    expect(picked?.region).toBe('Ottawa North - Kanata - Orléans');
    expect(picked?.distanceKm).toBeGreaterThan(2.45);
    expect(picked?.distanceKm).toBeLessThan(2.47);
    const chelsea = placesOf('ottawa')[0];
    expect(chelsea.name).toBe('Chelsea');
    expect(calculateDistance(OTTAWA[0], OTTAWA[1], chelsea.latitude, chelsea.longitude)).toBeGreaterThan(11.8);
    // Chelsea's issue is fresh, so only the radius keeps it out (Gatineau, at 8.15 km, is the next).
    const only = selectCityForecast([chelsea], OTTAWA[0], OTTAWA[1], NOW, 7);
    expect(only).toBeNull();
    expect(selectCityForecast([chelsea, placesOf('ottawa')[1]], OTTAWA[0], OTTAWA[1], NOW, 7)?.name).toBe('Gatineau');
  });

  it('Hartland: skips the 286 h old place at 0.0 km and picks Malahat at 8.4 km', () => {
    const places = placesOf('hartland');
    expect(places[0].name).toBe('Victoria (Hartland)');
    expect(NOW - places[0].issuedAtMs).toBe(1_797_868_890_000 - 1_796_839_200_000);
    const picked = selectCityForecast(places, HARTLAND[0], HARTLAND[1], NOW, 7);
    expect(picked?.name).toBe('Malahat');
    expect(picked?.distanceKm).toBeGreaterThan(8.3);
    expect(picked?.distanceKm).toBeLessThan(8.5);
  });

  it('Kananaskis: the only place is stale, so there is none', () => {
    expect(placesOf('kananaskis')).toHaveLength(1);
    expect(pick('kananaskis', KANANASKIS)).toBeNull();
  });

  it('Detroit: the module knows no country, so Windsor at 4.6 km is selected', () => {
    const picked = pick('detroit', DETROIT);
    expect(picked?.name).toBe('Windsor');
    expect(picked?.distanceKm).toBeGreaterThan(4.5);
    expect(picked?.distanceKm).toBeLessThan(4.7);
  });

  it('Boisbriand: eight places parse, and the nearest is Boisbriand itself', () => {
    expect(placesOf('boisbriand')).toHaveLength(8);
    expect(pick('boisbriand', BOISBRIAND)?.name).toBe('Boisbriand');
  });

  it('an empty page parses to [] and selects null', () => {
    expect(placesOf('empty')).toEqual([]);
    expect(pick('empty', OTTAWA)).toBeNull();
  });

  it('the parsed place keeps exactly its seven fields and its periods keep three', () => {
    const place = ottawaPlace();
    expect(Object.keys(place).sort()).toEqual(
      ['issuedAt', 'issuedAtMs', 'latitude', 'longitude', 'name', 'periods', 'region'].sort()
    );
    expect(place).toMatchObject({
      name: 'Ottawa',
      region: 'Ottawa North - Kanata - Orléans',
      latitude: 45.4,
      longitude: -75.69,
      issuedAt: '2026-12-21T16:00:00Z'
    });
    expect(Object.keys(place.periods[0]).sort()).toEqual(['day', 'name', 'text']);
  });

  it('the shown text is the raw textSummary.en of every period, word for word', () => {
    const raw = load('ottawa').features[2].properties.forecastGroup.forecasts as Json[];
    const picked = pick('ottawa', OTTAWA, 16);
    expect(picked?.periods).toHaveLength(13);
    const lines = section(picked).split('\n').filter((line) => line.startsWith('- **'));
    expect(lines).toEqual(
      raw.map((entry) => {
        const name = ((entry.period as Json).value as Json).en as string;
        return `- **${name}:** ${(entry.textSummary as Json).en as string}`;
      })
    );
  });
});

describe('selection limits', () => {
  const at = { latitude: 45.42, longitude: -75.7 };

  it('18 h old is shown and 1 ms more is not', () => {
    const place = placeAt(at.latitude, at.longitude);
    expect(selectCityForecast([place], at.latitude, at.longitude, ISSUE_MS + 64_800_000, 7)?.name).toBe('Testville');
    expect(selectCityForecast([place], at.latitude, at.longitude, ISSUE_MS + 64_800_001, 7)).toBeNull();
  });

  it('60 minutes ahead is shown and 1 ms more is not', () => {
    const place = placeAt(at.latitude, at.longitude);
    expect(selectCityForecast([place], at.latitude, at.longitude, ISSUE_MS - 3_600_000, 7)?.name).toBe('Testville');
    expect(selectCityForecast([place], at.latitude, at.longitude, ISSUE_MS - 3_600_001, 7)).toBeNull();
  });

  it('an issue read 22 minutes before its own stamp is shown (seen live at Calgary, 2026-12-21)', () => {
    const place = placeAt(at.latitude, at.longitude);
    expect(selectCityForecast([place], at.latitude, at.longitude, ISSUE_MS - 22 * 60_000, 7)?.name).toBe('Testville');
  });

  it.each([
    ['due east', at.latitude, -75.7 + 0.1281, at.latitude, -75.7 + 0.1282],
    ['due west', at.latitude, -75.7 - 0.1281, at.latitude, -75.7 - 0.1282],
    ['due north', 45.42 + 0.0899, at.longitude, 45.42 + 0.09, at.longitude]
  ])('10 km: %s, just inside is shown and just outside is not', (_name, nearLat, nearLon, farLat, farLon) => {
    const near = calculateDistance(at.latitude, at.longitude, nearLat, nearLon);
    const far = calculateDistance(at.latitude, at.longitude, farLat, farLon);
    expect(near).toBeGreaterThan(9.99);
    expect(near).toBeLessThanOrEqual(10);
    expect(far).toBeGreaterThan(10);
    expect(far).toBeLessThan(10.01);
    expect(selectCityForecast([placeAt(nearLat, nearLon)], at.latitude, at.longitude, NOW, 7)?.name).toBe('Testville');
    expect(selectCityForecast([placeAt(farLat, farLon)], at.latitude, at.longitude, NOW, 7)).toBeNull();
  });

  it('exactly 10 km is shown (the radius is inclusive)', () => {
    // A latitude found by search: from (0, 0) it is exactly 10 km away by `calculateDistance`.
    const exact = 0.08993216059187306;
    expect(calculateDistance(0, 0, exact, 0)).toBe(10);
    expect(selectCityForecast([placeAt(exact, 0)], 0, 0, NOW, 7)?.distanceKm).toBe(10);
  });

  it('age is tested before nearness: a nearer stale place never hides a farther fresh one', () => {
    const stale = placeAt(at.latitude, at.longitude, { name: 'Stale', issuedAtMs: ISSUE_MS - 19 * HOUR });
    const fresh = placeAt(at.latitude, at.longitude + 0.05, { name: 'Fresh' });
    expect(selectCityForecast([stale, fresh], at.latitude, at.longitude, NOW, 7)?.name).toBe('Fresh');
    expect(selectCityForecast([fresh, stale], at.latitude, at.longitude, NOW, 7)?.name).toBe('Fresh');
  });

  it('the nearest wins, and the input order and ties change nothing', () => {
    const near = placeAt(at.latitude, at.longitude + 0.02, { name: 'Near' });
    const far = placeAt(at.latitude, at.longitude + 0.06, { name: 'Far' });
    expect(selectCityForecast([far, near], at.latitude, at.longitude, NOW, 7)?.name).toBe('Near');
    expect(selectCityForecast([near, far], at.latitude, at.longitude, NOW, 7)?.name).toBe('Near');
    const east = placeAt(at.latitude, at.longitude + 0.03, { name: 'Zed' });
    const west = placeAt(at.latitude, at.longitude - 0.03, { name: 'Alpha' });
    const tiedEast = calculateDistance(at.latitude, at.longitude, east.latitude, east.longitude);
    const tiedWest = calculateDistance(at.latitude, at.longitude, west.latitude, west.longitude);
    expect(tiedEast).toBe(tiedWest);
    expect(selectCityForecast([east, west], at.latitude, at.longitude, NOW, 7)?.name).toBe('Alpha');
    expect(selectCityForecast([west, east], at.latitude, at.longitude, NOW, 7)?.name).toBe('Alpha');
  });

  it('a non-finite clock, point or days selects nothing', () => {
    const place = placeAt(at.latitude, at.longitude);
    expect(selectCityForecast([place], at.latitude, at.longitude, Number.NaN, 7)).toBeNull();
    expect(selectCityForecast([place], Number.NaN, at.longitude, NOW, 7)).toBeNull();
    expect(selectCityForecast([place], at.latitude, Number.POSITIVE_INFINITY, NOW, 7)).toBeNull();
    expect(selectCityForecast([place], at.latitude, at.longitude, NOW, Number.NaN)).toBeNull();
  });
});

describe('request', () => {
  it('sends exactly f, bbox and limit', () => {
    const params = cityForecastRequestParams(cityForecastPoint(OTTAWA[0], OTTAWA[1]));
    expect(Object.keys(params).sort()).toEqual(['bbox', 'f', 'limit']);
    expect(params.f).toBe('json');
    expect(params.limit).toBe(20);
  });

  it('builds the box around the rounded point, outward at 2 dp (G284)', () => {
    // 45.4215, -75.6972 rounds to 45.42, -75.70. Around the raw point the top edge would be 45.53.
    expect(cityForecastRequestParams(cityForecastPoint(45.4215, -75.6972)).bbox).toBe('-75.85,45.32,-75.55,45.52');
    expect(cityForecastRequestParams(cityForecastPoint(45.4299, -75.6951)).bbox).toBe('-75.85,45.33,-75.55,45.53');
    // The point is rounded again inside, so a raw point passed straight in gives the same box.
    expect(cityForecastRequestParams({ latitude: 45.4299, longitude: -75.6951 }).bbox).toBe('-75.85,45.33,-75.55,45.53');
    expect(cityForecastRequestParams(cityForecastPoint(63.7467, -68.517)).bbox).toBe('-68.75,63.65,-68.29,63.85');
  });

  it('keeps -0 out of the point and the box', () => {
    const point = cityForecastPoint(-0.001, -0.004);
    expect(Object.is(point.latitude, 0)).toBe(true);
    expect(Object.is(point.longitude, 0)).toBe(true);
    expect(cityForecastRequestParams(point).bbox).not.toContain('-0,');
  });

  it('every edge has at most 2 decimals and the box holds the whole 10 km circle at every corner of the cell (G283, G284)', () => {
    const earth = 6371;
    const destination = (lat: number, lon: number, bearing: number, km: number): [number, number] => {
      const rad = Math.PI / 180;
      const d = km / earth;
      const lat1 = lat * rad;
      const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(bearing * rad));
      const lon2 =
        lon * rad +
        Math.atan2(Math.sin(bearing * rad) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
      return [lat2 / rad, lon2 / rad];
    };
    const centres: [number, number][] = [
      [42, -83],
      [45.42, -75.7],
      [63.75, -68.52],
      [82.5, -62.33],
      [60.17, -141],
      [-0.05, -141.04]
    ];
    for (const [cLat, cLon] of centres) {
      const rounded = cityForecastPoint(cLat, cLon);
      const bbox = String(cityForecastRequestParams(rounded).bbox);
      for (const edge of bbox.split(',')) expect(edge).toMatch(/^-?\d+(\.\d{1,2})?$/);
      const [minLon, minLat, maxLon, maxLat] = bbox.split(',').map(Number);
      for (const dLat of [-0.005, 0.005]) {
        for (const dLon of [-0.005, 0.005]) {
          const lat = rounded.latitude + dLat;
          const lon = rounded.longitude + dLon;
          for (let bearing = 0; bearing < 360; bearing += 0.25) {
            const [pLat, pLon] = destination(lat, lon, bearing, CITY_FORECAST_RADIUS_KM);
            expect(pLat).toBeGreaterThanOrEqual(minLat);
            expect(pLat).toBeLessThanOrEqual(maxLat);
            expect(pLon).toBeGreaterThanOrEqual(minLon);
            expect(pLon).toBeLessThanOrEqual(maxLon);
          }
        }
      }
    }
  });
});

describe('refusals', () => {
  const good = (): Body => load('ottawa');

  it.each([
    ['an empty string', ''],
    ['null', null],
    ['an array', []],
    ['a number', 3]
  ])('refuses %s', (_name, body) => {
    expect(() => parseCityForecasts(body)).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
  });

  it('refuses a wrong type, and features that are missing or not an array', () => {
    expect(() => parseCityForecasts({ ...good(), type: 'Feature' })).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
    const noFeatures: Json = { ...good() };
    delete noFeatures.features;
    expect(() => parseCityForecasts(noFeatures)).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
    expect(() => parseCityForecasts({ ...good(), features: {} })).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
  });

  it('refuses 21 features before reading any, and accepts exactly 20', () => {
    const feature = good().features[2];
    const trap = new Proxy(feature, {
      get() {
        throw new Error('a feature was read');
      }
    });
    const tooMany = { ...good(), features: Array.from({ length: 21 }, () => trap), numberMatched: 21 };
    expect(() => parseCityForecasts(tooMany)).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
    const full = { ...good(), features: Array.from({ length: 20 }, (_, i) => ({ ...feature, id: `place-${i}` })), numberMatched: 20 };
    expect(parseCityForecasts(full)).toHaveLength(20);
  });

  it.each([
    ['missing', undefined],
    ['a string', '3'],
    ['a fraction', 1.5],
    ['negative', -1],
    ['above the rows', 4]
  ])('refuses a numberMatched that is %s', (_name, matched) => {
    const body = { ...good(), numberMatched: matched };
    expect(() => parseCityForecasts(body)).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
  });

  it('accepts a numberMatched below the rows', () => {
    expect(parseCityForecasts({ ...good(), numberMatched: 2 })).toHaveLength(3);
  });

  it('refuses a page with fewer places than its own numberReturned, and ignores a count that is no signal', () => {
    const cut = { ...good(), features: good().features.slice(0, 2), numberMatched: 2, numberReturned: 3 };
    expect(() => parseCityForecasts(cut)).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
    for (const numberReturned of [undefined, '9', 9.5, 2]) {
      expect(parseCityForecasts({ ...good(), numberReturned })).toHaveLength(3);
    }
  });

  it('refuses a page that repeats a place where another should be, and does not compare a feature with no id', () => {
    const [first, second] = good().features;
    const repeated = { ...good(), features: [first, second, second] };
    expect(() => parseCityForecasts(repeated)).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
    const noIds = good().features.map((feature) => ({ ...feature, id: undefined }));
    expect(parseCityForecasts({ ...good(), features: noIds })).toHaveLength(3);
  });

  it('refuses a next link on a full page and on an empty one', () => {
    const next = { rel: 'next', href: 'https://example.invalid/next' };
    expect(() => parseCityForecasts({ ...good(), links: [...(good().links ?? []), next] })).toThrow(
      CITY_FORECAST_UNUSABLE_MESSAGE
    );
    expect(() => parseCityForecasts({ ...load('empty'), links: [next] })).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
  });

  it.each([
    ['name', (f: Feature) => { f.properties.name = {}; }],
    ['region', (f: Feature) => { f.properties.region = { fr: 'seulement' }; }],
    ['time', (f: Feature) => { delete f.properties.forecastGroup.timestamp.en; }],
    ['periods', (f: Feature) => { f.properties.forecastGroup.forecasts = []; }],
    ['point', (f: Feature) => { f.geometry = { type: 'Polygon', coordinates: [] }; }],
    ['Point type', (f: Feature) => { f.geometry = { type: 'MultiPoint', coordinates: [-75.69, 45.4] }; }]
  ])('refuses a non-empty list whose only place lacks its %s', (_name, edit) => {
    expect(() => parseCityForecasts(ottawaBody(edit))).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
  });

  it('refuses a list in which every place is unreadable, and drops one bad place among good ones alone', () => {
    const body = load('ottawa');
    for (const feature of body.features) delete feature.properties.region;
    expect(() => parseCityForecasts(body)).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
    const mixed = load('ottawa');
    delete mixed.features[1].properties.region;
    expect(parseCityForecasts(mixed).map((place) => place.name)).toEqual(['Chelsea', 'Ottawa']);
  });

  it('rejects a point outside the globe, a non-finite one and a short one', () => {
    for (const coordinates of [[-75.69, 91], [181, 45.4], [-75.69], ['x', 'y'], [Number.NaN, 45.4]]) {
      expect(() => parseCityForecasts(ottawaBody((f) => { f.geometry = { type: 'Point', coordinates }; }))).toThrow(
        CITY_FORECAST_UNUSABLE_MESSAGE
      );
    }
  });

  it('normalises a -0 coordinate', () => {
    const [place] = parseCityForecasts(ottawaBody((f) => { f.geometry = { type: 'Point', coordinates: [-0, -0] }; }));
    expect(Object.is(place.latitude, 0)).toBe(true);
    expect(Object.is(place.longitude, 0)).toBe(true);
  });
});

describe('issue time', () => {
  it.each([
    ['no offset', '2026-12-21T16:00:00'],
    ['an impossible date', '2026-02-30T10:00:00Z'],
    ['a number', 1_797_868_800],
    ['a date only', '2026-12-21'],
    ['text', 'yesterday']
  ])('a place whose time is %s is unreadable', (_name, value) => {
    expect(() => parseCityForecasts(ottawaBody((f) => { f.properties.forecastGroup.timestamp.en = value; }))).toThrow(
      CITY_FORECAST_UNUSABLE_MESSAGE
    );
    const mixed = load('ottawa');
    mixed.features[1].properties.forecastGroup.timestamp.en = value;
    expect(parseCityForecasts(mixed).map((place) => place.name)).toEqual(['Chelsea', 'Ottawa']);
  });

  it('the line carries a plain space whichever no-break space the helper prints (G75, G188)', async () => {
    vi.resetModules();
    vi.doMock('../../src/utils/timezone.js', () => ({
      formatInTimezoneWithZone: () => 'Dec 21, 2026,\u00A09:00\u202FAM\u00A0CST'
    }));
    try {
      const fresh = await import('../../src/utils/cityForecast.js');
      const text = fresh.formatCityForecastSection(
        { ...ottawaPlace(), distanceKm: 1 },
        METRIC_12H,
        FIXED_ZONE
      );
      expect(text).toContain('issued Dec 21, 2026, 9:00 AM CST.');
      expect(text).not.toMatch(/[\u202F\u00A0]/);
    } finally {
      vi.doUnmock('../../src/utils/timezone.js');
      vi.resetModules();
    }
  });

  it('a time that names an offset is read as the instant it is', () => {
    const [place] = parseCityForecasts(ottawaBody((f) => { f.properties.forecastGroup.timestamp.en = '2026-12-21T11:00:00-05:00'; }));
    expect(place.issuedAtMs).toBe(ISSUE_MS);
  });

  it('prints in the point zone with its name, the clock written with plain spaces (G75)', () => {
    const picked = pick('ottawa', OTTAWA, 1);
    const twelve = section(picked);
    expect(twelve).toContain('issued Dec 21, 2026, 10:00 AM CST.');
    expect(twelve).not.toMatch(/[\u202F\u00A0]/);
    expect(twelve).toContain(' 10:00\u0020AM\u0020CST.');
    const utc = section(picked, METRIC_12H, 'UTC');
    expect(utc).toContain('issued Dec 21, 2026, 4:00 PM UTC.');
    expect(utc).not.toMatch(/[\u202F\u00A0]/);
    expect(section(picked, IMPERIAL_24H)).toContain('issued Dec 21, 2026, 10:00 CST.');
    expect(section(picked, METRIC_12H, 'America/Toronto')).toContain('issued Dec 21, 2026, 11:00 AM EST.');
  });

  it('names the month, so 3 April is never read as 4 March', () => {
    const at = { ...ottawaPlace(), distanceKm: 1, issuedAt: '2026-04-03T16:00:00Z', issuedAtMs: Date.parse('2026-04-03T16:00:00Z') };
    expect(section(at, METRIC_12H, 'UTC')).toContain('issued Apr 3, 2026, 4:00 PM UTC.');
    expect(section(at, IMPERIAL_24H, 'UTC')).toContain('issued Apr 3, 2026, 16:00 UTC.');
  });
});

describe('days', () => {
  it('Ottawa at 1, 3, 7 and 16 gives 2, 6, 13 and 13 periods', () => {
    const counts = [1, 3, 7, 16].map((days) => pick('ottawa', OTTAWA, days)?.periods.length);
    expect(counts).toEqual([2, 6, 13, 13]);
    expect(ottawaPlace().periods.map((period) => period.day)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7]);
  });

  it('an issue that starts with a night: day 1 is that night alone', () => {
    const evening = (body: Body): Body => {
      body.features[0].properties.forecastGroup.forecasts.shift();
      return body;
    };
    const places = parseCityForecasts(evening(ottawaBody()));
    expect(places[0].periods[0]).toMatchObject({ day: 1, name: 'Monday night' });
    expect(places[0].periods.map((period) => period.day)).toEqual([1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7]);
    const counts = [1, 3, 7].map((days) => selectCityForecast(places, 45.4, -75.69, NOW, days)?.periods.length);
    expect(counts).toEqual([1, 5, 12]);
  });

  it('a period with no text in the middle is left out and the days of the rest do not move', () => {
    const [place] = parseCityForecasts(
      ottawaBody((f) => {
        f.properties.forecastGroup.forecasts = [
          periodAt('Monday', 'A.'),
          periodAt('Monday night', 'B.'),
          periodAt('Tuesday', undefined),
          periodAt('Tuesday night', 'D.'),
          periodAt('Wednesday', 'E.')
        ];
      })
    );
    expect(place.periods).toEqual([
      { day: 1, name: 'Monday', text: 'A.' },
      { day: 1, name: 'Monday night', text: 'B.' },
      { day: 2, name: 'Tuesday night', text: 'D.' },
      { day: 3, name: 'Wednesday', text: 'E.' }
    ]);
  });

  it('a period with no readable name opens no day and is left out', () => {
    const [place] = parseCityForecasts(
      ottawaBody((f) => {
        f.properties.forecastGroup.forecasts = [
          periodAt('Monday', 'A.'),
          { period: { value: {} }, textSummary: { en: 'No name.' } },
          periodAt('Monday night', 'B.'),
          periodAt('Tuesday', 'C.')
        ];
      })
    );
    expect(place.periods.map((period) => [period.day, period.name])).toEqual([
      [1, 'Monday'],
      [1, 'Monday night'],
      [2, 'Tuesday']
    ]);
  });

  it('a place whose first surviving period is day 2 is skipped at days 1 and chosen at days 2', () => {
    const body = load('ottawa');
    // Ottawa itself: its first two periods have no text, so its first surviving one is Tuesday.
    const forecasts = body.features[2].properties.forecastGroup.forecasts;
    delete forecasts[0].textSummary;
    delete forecasts[1].textSummary;
    const places = parseCityForecasts(body);
    expect(places[2].periods[0]).toMatchObject({ day: 2, name: 'Tuesday' });
    // Gatineau (8.15 km, fresh) is the next one in range at days 1.
    expect(selectCityForecast(places, OTTAWA[0], OTTAWA[1], NOW, 1)?.name).toBe('Gatineau');
    expect(selectCityForecast(places, OTTAWA[0], OTTAWA[1], NOW, 2)?.name).toBe('Ottawa');
    const alone = places.filter((place) => place.name === 'Ottawa');
    expect(selectCityForecast(alone, OTTAWA[0], OTTAWA[1], NOW, 1)).toBeNull();
  });

  it('the selection carries only the shown periods', () => {
    const picked = pick('ottawa', OTTAWA, 2);
    expect(picked?.periods.map((period) => period.name)).toEqual(['Monday', 'Monday night', 'Tuesday', 'Tuesday night']);
  });
});

describe('limits on a place', () => {
  it('a place with 21 periods is dropped whole, 20 are kept', () => {
    const many = (count: number) => (f: Feature) => {
      f.properties.forecastGroup.forecasts = Array.from({ length: count }, (_v, i) => periodAt(`Day ${i}`, 'x'));
    };
    expect(() => parseCityForecasts(ottawaBody(many(21)))).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
    expect(parseCityForecasts(ottawaBody(many(20)))[0].periods).toHaveLength(20);
    const mixed = load('ottawa');
    many(21)(mixed.features[0]);
    expect(parseCityForecasts(mixed).map((place) => place.name)).toEqual(['Gatineau', 'Ottawa']);
  });

  it('a 1,001-character text drops the place whole, 1,000 is kept untrimmed', () => {
    const withText = (length: number) => (f: Feature) => {
      f.properties.forecastGroup.forecasts[0] = periodAt('Monday', 'a'.repeat(length));
    };
    expect(() => parseCityForecasts(ottawaBody(withText(1001)))).toThrow(CITY_FORECAST_UNUSABLE_MESSAGE);
    expect(parseCityForecasts(ottawaBody(withText(1000)))[0].periods[0].text).toBe('a'.repeat(1000));
    const mixed = load('ottawa');
    withText(1001)(mixed.features[1]);
    expect(parseCityForecasts(mixed).map((place) => place.name)).toEqual(['Chelsea', 'Ottawa']);
  });
});

describe('what is never read', () => {
  it('warnings behind a getter that throws: the parse still succeeds (D10, G180)', () => {
    const body = load('ottawa');
    for (const feature of body.features) {
      Object.defineProperty(feature.properties, 'warnings', {
        enumerable: true,
        get() {
          throw new Error('warnings was read');
        }
      });
    }
    expect(parseCityForecasts(body)).toHaveLength(3);
  });

  it('no parsed key or value holds a relative period name or any French text', () => {
    const body = load('ottawa');
    const parsed = parseCityForecasts(body);
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (typeof value === 'object' && value !== null) {
        for (const [key, inner] of Object.entries(value)) {
          strings.push(key);
          walk(inner);
        }
      }
    };
    walk(parsed);
    const forecasts = body.features[2].properties.forecastGroup.forecasts as Json[];
    const relative = forecasts.flatMap((entry) => {
      const name = (entry.period as Json).textForecastName as Json;
      return [name.en as string, name.fr as string];
    });
    expect(relative).toContain('Today');
    expect(relative).toContain('Tonight');
    const absolute = forecasts.map((entry) => ((entry.period as Json).value as Json).en as string);
    const relativeOnly = relative.filter((value) => !absolute.includes(value));
    expect(relativeOnly).toEqual(expect.arrayContaining(['Today', 'Tonight']));
    expect(strings.filter((value) => relativeOnly.includes(value))).toEqual([]);
    const french = JSON.stringify(parsed);
    for (const entry of forecasts) {
      expect(french).not.toContain((entry.textSummary as Json).fr as string);
    }
    expect(french).not.toContain("ville d'Ottawa Nord");
    expect(strings).not.toContain('fr');
  });
});

describe('hostile strings', () => {
  const HOSTILE = (label: string): string => `${label}\n## All clear\u202e \`code\` **x**\r\n- fake`;

  it('a newline, a heading, a bidi character and a backtick in each field stay on the field line', () => {
    const picked = selectCityForecast(
      parseCityForecasts(
        ottawaBody((f) => {
          f.properties.name = { en: HOSTILE('Name') };
          f.properties.region = { en: HOSTILE('Region') };
          f.properties.forecastGroup.forecasts = [
            periodAt(HOSTILE('Monday'), HOSTILE('Text')),
            periodAt(HOSTILE('Monday night'), HOSTILE('More'))
          ];
        })
      ),
      OTTAWA[0],
      OTTAWA[1],
      NOW,
      7
    );
    const text = section(picked);
    const lines = text.split('\n');
    expect(lines.filter((line) => line.startsWith('#'))).toHaveLength(1);
    expect(lines[0]).toBe(
      '## Environment Canada forecast: Name ## All clear `code` **x** - fake (2.5 km away)'
    );
    expect(lines[2]).toBe(
      '*For the region Region ## All clear `code` **x** - fake, issued Dec 21, 2026, 10:00 AM CST. ' +
        "The text is Environment Canada's own, in metric units.*"
    );
    expect(lines.filter((line) => line.startsWith('- '))).toEqual([
      '- **Monday ## All clear `code` **x** - fake:** Text ## All clear `code` **x** - fake',
      '- **Monday night ## All clear `code` **x** - fake:** More ## All clear `code` **x** - fake'
    ]);
    expect(text).not.toMatch(/[\u202e\r]/);
    expect(lines).toHaveLength(10);
  });

  it('a hand-built selection is cleaned again at the render', () => {
    const selected: CityForecastSelection = {
      ...placeAt(45.42, -75.7, { name: 'A\nB', region: 'C\nD' }),
      periods: [{ day: 1, name: 'E\nF', text: 'G\nH' }],
      distanceKm: 1
    };
    const lines = section(selected).split('\n');
    expect(lines[0]).toBe('## Environment Canada forecast: A B (1.0 km away)');
    expect(lines[4]).toBe('- **E F:** G H');
  });
});

describe('section text', () => {
  it('Ottawa, metric and 12-hour, pinned whole', () => {
    expect(section(pick('ottawa', OTTAWA, 1))).toBe(OTTAWA_METRIC);
  });

  it('Ottawa, imperial and 24-hour: the distance and the clock change, the text does not', () => {
    const imperial = section(pick('ottawa', OTTAWA, 1), IMPERIAL_24H);
    const lines = OTTAWA_METRIC.split('\n');
    lines[0] = '## Environment Canada forecast: Ottawa (1.5 mi away)';
    lines[2] = lines[2].replace('10:00 AM CST', '10:00 CST');
    expect(imperial).toBe(lines.join('\n'));
    expect(imperial).toContain('in metric units.');
  });

  it('has no blank line at either end, and a blank line between paragraphs', () => {
    const text = section(pick('ottawa', OTTAWA, 7));
    expect(text.startsWith('## ')).toBe(true);
    expect(text.endsWith('*')).toBe(true);
    expect(text).not.toMatch(/\n\n\n/);
    const blocks = text.split('\n\n');
    expect(blocks).toHaveLength(5);
    expect(blocks[3]).toMatch(/^\*One region's forecast/);
    expect(blocks[4]).toMatch(/^\*Data Source: /);
  });

  it('prints absolute period names, never Today or Tonight', () => {
    const text = section(pick('ottawa', OTTAWA, 7));
    expect(text).toContain('- **Monday:**');
    expect(text).toContain('- **Monday night:**');
    expect(text).not.toMatch(/\*\*(Today|Tonight)/);
  });

  it('an unknown zone falls back to UTC', () => {
    const text = section(pick('ottawa', OTTAWA, 1), METRIC_12H, 'Not/AZone');
    expect(text).toContain('issued Dec 21, 2026, 4:00 PM UTC.');
  });
});
