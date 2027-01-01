/**
 * A US station that stands much higher or lower than the point. Donner Pass on 2027-01-01: HLLC1 at 1,597 m is the
 * nearest station with a report, the NWS cell of the point is at 2,153 m. The real NWS client, its requests replaced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { CacheConfig } from '../../src/config/cache.js';
import { NOAAService } from '../../src/services/noaa.js';
import { Cache } from '../../src/utils/cache.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';
import { nwsElevationM, stationHeightNote } from '../../src/utils/officeStations.js';

const NOW = '2027-01-01T06:30:00Z';
const PLACE = { latitude: 39.316, longitude: -120.326 };
const metres = (value: unknown, unitCode = 'wmoUnit:m') => ({ unitCode, value });
const LINE = '**Station:** HELL HOLE (HLLC1), 17.7 mi away, elevation 5240ft';
const NOTE = ', much lower than your point (about 7064ft)';

interface Requests { makeRequest: (url: string) => Promise<unknown> }

/** The client, and the addresses that it asked. */
function client(pointElevation: unknown = metres(2153.1072), stationElevation: unknown = metres(1597.152)) {
  const asked: string[] = [];
  const noaa = new NOAAService();
  vi.spyOn(noaa as unknown as Requests, 'makeRequest').mockImplementation(async url => {
    asked.push(url.replace(/\?.*/, ''));
    if (url.startsWith('/points/')) {
      return { properties: { gridId: 'STO', gridX: 88, gridY: 93, timeZone: 'America/Los_Angeles', county: '', cwa: 'STO' } };
    }
    if (url.endsWith('/stations')) {
      return { features: [{ geometry: { type: 'Point', coordinates: [-120.4164, 39.0696] }, properties: {
        stationIdentifier: 'HLLC1', name: 'HELL HOLE', timeZone: 'America/Los_Angeles', elevation: stationElevation } }] };
    }
    if (url.includes('/observations/latest')) {
      return { properties: {
        timestamp: '2027-01-01T06:00:00Z', stationId: 'HLLC1', station: 'https://api.weather.gov/stations/HLLC1',
        temperature: { unitCode: 'wmoUnit:degC', value: -1 }, windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 5 }, textDescription: '' } };
    }
    if (url.startsWith('/gridpoints/')) {
      return { properties: { elevation: pointElevation, units: 'us', updateTime: NOW, validTimes: '', periods: [{
        number: 1, name: 'Tonight', startTime: '2027-01-01T06:00:00Z', endTime: '2027-01-01T14:00:00Z', isDaytime: false,
        temperature: 20, temperatureUnit: 'F', windSpeed: '5 mph', windDirection: 'W', shortForecast: 'Snow', detailedForecast: 'Snow.' }] } };
    }
    return { features: [] };
  });
  return { noaa, asked };
}
const current = async (noaa: NOAAService, more = {}): Promise<string> =>
  (await handleGetCurrentConditions({ ...PLACE, source: 'noaa', ...more }, noaa, {} as never, {} as never, {} as never, {} as never)).content[0].text;
const stationLine = (text: string): string | undefined => text.split('\n').find(line => line.startsWith('**Station:**'));

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(NOW)); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the note beside the height of a US station', () => {
  const feet = resolveUnitPreferences({ units: 'imperial' });
  it.each([
    [1597.152, 2153.1072, NOTE], [2153.1072, 1597.152, ', much higher than your point (about 5240ft)'],
    [300.6, 100.6, ''], [100.6, 300.6, ''], [300.7, 100.6, ', much higher than your point (about 330ft)'],
    [0, 500, ', much lower than your point (about 1640ft)'], [1000, 1000, ''], [1597, null, '']
  ])('station %s m, point %s m: "%s"', (station, point, expected) => {
    expect(stationHeightNote(station, point, feet)).toBe(expected);
  });

  it('reads a height in metres only', () => {
    expect(nwsElevationM(metres(12.5))).toBe(12.5);
    expect(nwsElevationM(metres(0))).toBe(0);
    for (const bad of [metres(7064, 'wmoUnit:ft'), metres(null), metres('12'), metres(NaN), { value: 12 }, null, undefined, 12]) {
      expect(nwsElevationM(bad)).toBeNull();
    }
  });

  it('is there when the server has the height of the point already, and asks nothing for it', async () => {
    const { noaa, asked } = client();
    expect(stationLine(await current(noaa))).toBe(LINE);
    expect(asked.filter(url => /forecast|\/93$/.test(url))).toEqual([]);

    await noaa.getGridpointData('STO', 88, 93);
    const [count, stats] = [asked.length, noaa.getCacheStats()];
    expect(noaa.getKnownElevationM(PLACE.latitude, PLACE.longitude)).toBe(2153.1072);
    expect(noaa.getCacheStats()).toEqual(stats);
    expect(asked).toHaveLength(count);
    expect(stationLine(await current(noaa))).toBe(LINE + NOTE);
    expect(stationLine(await current(noaa, { units: 'metric' }))).toBe(
      '**Station:** HELL HOLE (HLLC1), 28.5 km away, elevation 1597m, much lower than your point (about 2153m)');
  });

  it.each([['daily', 'getForecast'], ['hourly', 'getHourlyForecast']] as const)('takes it from a %s forecast too', async (_, method) => {
    const { noaa } = client();
    await noaa.getPointData(PLACE.latitude, PLACE.longitude);
    await noaa[method]('STO', 88, 93, 'si');
    expect(stationLine(await current(noaa))).toBe(LINE + NOTE);
  });

  it('has the height that the fire weather section of the same answer read', async () => {
    expect(stationLine(await current(client().noaa, { include_fire_weather: true }))).toBe(LINE + NOTE);
  });

  it.each([
    ['the point', metres(null), metres(1597.152), LINE],
    ['the station', metres(2153), null, LINE.replace(', elevation 5240ft', '')],
    ['neither differs', metres(1700), metres(1597.152), LINE]
  ])('adds nothing when a height is missing or they are near: %s', async (_, point, station, expected) => {
    const { noaa } = client(point, station);
    await noaa.getPointData(PLACE.latitude, PLACE.longitude);
    await noaa.getGridpointData('STO', 88, 93);
    expect(stationLine(await current(noaa))).toBe(expected);
  });

  it('reads all five answers that can hold the height, and needs them to agree within 1 m', async () => {
    const { noaa } = client();
    await noaa.getPointData(PLACE.latitude, PLACE.longitude);
    const held: unknown[] = [
      await noaa.getGridpointData('STO', 88, 93),
      await noaa.getForecast('STO', 88, 93, 'us'), await noaa.getForecast('STO', 88, 93, 'si'),
      await noaa.getHourlyForecast('STO', 88, 93, 'us'), await noaa.getHourlyForecast('STO', 88, 93, 'si')
    ];
    const set = (index: number, value: number): void => {
      (held[index] as { properties: { elevation: unknown } }).properties.elevation = metres(value);
    };
    const line = async () => stationLine(await current(noaa));
    held.forEach((_, index) => set(index, 2153));
    expect(await line()).toBe(LINE + NOTE);
    for (const index of held.keys()) {
      for (const [value, agrees] of [[1000, false], [2151.9, false], [2152, true], [2154, true], [2154.1, false]] as const) {
        set(index, value);
        expect((await line())?.includes('much lower than your point'), `${index}: ${value}`).toBe(agrees);
      }
      set(index, 2153);
    }
    // Lowest and highest both in the middle.
    set(1, 2152.4);
    set(3, 2153.6);
    expect(await line()).toBe(LINE);
  });

  it.each([['current', 'forecast'], ['forecast', 'current'], ['current']])('is never in a summary, whatever the server holds: %s %s', async (...include) => {
    const summary = async (noaa: NOAAService): Promise<string> => (await handleGetWeatherSummary(
      { ...PLACE, units: 'imperial', include } as never, noaa, {} as never, {} as never, {} as never, {} as never
    )).content[0].text;
    const { noaa } = client();
    const first = await summary(noaa);
    expect(stationLine(first)).toBe(LINE);
    await noaa.getGridpointData('STO', 88, 93);
    await noaa.getHourlyForecast('STO', 88, 93, 'us');
    expect(stationLine(await current(noaa))).toBe(LINE + NOTE);
    expect(await summary(noaa)).toBe(first);
  });

  it('does not read a cache that is switched off', async () => {
    const before = CacheConfig.enabled;
    const peek = vi.spyOn(Cache.prototype, 'peek');
    try {
      const { noaa } = client();
      await noaa.getPointData(PLACE.latitude, PLACE.longitude);
      await noaa.getGridpointData('STO', 88, 93);
      (CacheConfig as { enabled: boolean }).enabled = false;
      expect(noaa.getKnownElevationM(PLACE.latitude, PLACE.longitude)).toBeNull();
      expect(peek).not.toHaveBeenCalled();
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = before;
    }
  });

  it('does not read an answer that has expired', async () => {
    const { noaa, asked } = client();
    await noaa.getPointData(PLACE.latitude, PLACE.longitude);
    await noaa.getHourlyForecast('STO', 88, 93, 'us');
    const [count, { hits, misses }] = [asked.length, noaa.getCacheStats()];
    vi.setSystemTime(new Date(Date.parse(NOW) + CacheConfig.ttl.forecast));
    expect(noaa.getKnownElevationM(PLACE.latitude, PLACE.longitude)).toBe(2153.1072);
    vi.setSystemTime(new Date(Date.parse(NOW) + CacheConfig.ttl.forecast + 1));
    expect(noaa.getKnownElevationM(PLACE.latitude, PLACE.longitude)).toBeNull();
    expect(noaa.getCacheStats()).toMatchObject({ hits, misses });
    expect(asked).toHaveLength(count);
  });

  it('a look at an entry does not keep it longer than an older one', () => {
    const cache = new Cache<number>(2);
    cache.set('a', 1, 60_000);
    vi.setSystemTime(new Date(Date.parse(NOW) + 1));
    cache.set('b', 2, 60_000);
    vi.setSystemTime(new Date(Date.parse(NOW) + 2));
    expect(cache.peek('a')).toBe(1);
    cache.set('c', 3, 60_000);
    expect([cache.peek('a'), cache.peek('b'), cache.peek('c')]).toEqual([undefined, 2, 3]);
    cache.destroy();
  });

  it('is left out for a height that is no finite number in feet', async () => {
    for (const [point, station] of [[1e308, 1597.152], [2153, 1e308]]) {
      const { noaa } = client(metres(point), metres(station));
      await noaa.getPointData(PLACE.latitude, PLACE.longitude);
      await noaa.getGridpointData('STO', 88, 93);
      expect(stationLine(await current(noaa))).not.toContain('than your point');
      expect(stationLine(await current(noaa, { units: 'metric' }))).toContain(station === 1e308 ? 'away, elevation 1e+308m' : 'elevation 1597m');
    }
  });
});
