/**
 * The section of station reports through WIS2 (`src/handlers/wis2NearbySection.ts`) with plain fakes: routing, the
 * country test, the number of requests and lookups, the bounded wait and the failure posture; then through
 * `handleGetCurrentConditions` and the MCP dispatch.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { startWis2Nearby, wis2NearbyText, type Wis2InHand } from '../../src/handlers/wis2NearbySection.js';
import { clearServiceCaches, createWeatherServer } from '../../src/server/weatherServer.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { Wis2ObservationsService } from '../../src/services/wis2Observations.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { wis2CentreOf, type Wis2Reading } from '../../src/utils/wis2Observations.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const FOUR = Date.parse('2026-12-30T04:00:00Z');
const NOW = Date.parse('2026-12-30T04:48:00Z');

const reading = (centre: string, name: string, latitude: number, longitude: number, more: Partial<Wis2Reading> = {}): Wis2Reading => ({
  centre, stationId: name, name, latitude, longitude, elevationM: 100, observedAtMs: FOUR, temperatureC: 20, humidityPct: 50, ...more
});
const UPINGTON = { latitude: -28.42, longitude: 21.26 };
const AT_UPINGTON = reading('za-weathersa', 'UPINGTON', -28.4, 21.27);
/** In the Belgian box. */
const LILLE = { latitude: 50.63, longitude: 3.06 };
const AT_LILLE = reading('fr-meteofrance', 'LILLE-LESQUIN', 50.57, 3.1);
/** Irun in Spain, 14 km from Saint-Jean-de-Luz in France. */
const IRUN = { latitude: 43.33, longitude: -1.8 };
const AT_BIARRITZ = reading('fr-meteofrance', 'ST JEAN DE LUZ', 43.4, -1.65);

const BRAZIL = wis2CentreOf('br') ?? '';

type Read = Mock<(latitude: number, longitude: number) => Promise<Wis2Reading[]>>;
const source = (read: () => Promise<Wis2Reading[]>): { getReadingsNear: Read } => ({ getReadingsNear: vi.fn(read) });
const country = (code: string | null): ReturnType<typeof nominatimWithMock> => nominatimWithMock(async () => code);

interface Seen { text: string; requests: number; lookups: number }
async function show(
  point: { latitude: number; longitude: number },
  readings: Wis2Reading[],
  looked: string | null,
  supplied?: string,
  main: { elevation?: unknown; temperature?: unknown } = {}
): Promise<Seen> {
  const from = source(async () => readings);
  const nominatim = country(looked);
  const finish = startWis2Nearby(from, nominatim.service, point.latitude, point.longitude, supplied);
  const hand = (await finish?.('elevation' in main ? main.elevation : 100, main.temperature)) ?? null;
  return {
    text: wis2NearbyText(hand, METRIC_PREFERENCES, NOW),
    requests: from.getReadingsNear.mock.calls.length,
    lookups: nominatim.reverseCountry.mock.calls.length
  };
}

let warn: MockInstance;
let info: MockInstance;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  for (const level of ['debug', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('requests and lookups', () => {
  it('a known country: one request, no lookup', async () => {
    const seen = await show(UPINGTON, [AT_UPINGTON], null, 'ZA');
    expect(seen).toEqual({ text: expect.stringContaining('**Station:** UPINGTON, 2.'), requests: 1, lookups: 0 });
  });

  it('no known country: one request, then one lookup because a station would be shown', async () => {
    expect(await show(UPINGTON, [AT_UPINGTON], 'za')).toMatchObject({ text: expect.stringContaining('UPINGTON'), requests: 1, lookups: 1 });
    expect(await show(UPINGTON, [], 'za')).toEqual({ text: '', requests: 1, lookups: 0 });
  });

  it.each([null, 'na', 'xx'])('the lookup says %s: no section', async (looked) => {
    expect(await show(UPINGTON, [AT_UPINGTON], looked)).toEqual({ text: '', requests: 1, lookups: 1 });
  });

  it('in the box of another section the country comes first, and only a country served here is asked for', async () => {
    expect(await show(LILLE, [AT_LILLE], 'fr')).toMatchObject({ text: expect.stringContaining('LILLE-LESQUIN'), requests: 1 });
    // The zone of a border village can be that of the neighbour.
    expect(await show(LILLE, [AT_LILLE], 'be')).toEqual({ text: '', requests: 0, lookups: 1 });
    expect(await show(LILLE, [AT_LILLE], null)).toEqual({ text: '', requests: 0, lookups: 1 });
  });

  it('a country outside the table beside one in it: one request and no lookup, because the time zones differ', async () => {
    expect(await show(IRUN, [AT_BIARRITZ], 'es')).toEqual({ text: '', requests: 1, lookups: 0 });
    expect(await show(IRUN, [AT_BIARRITZ], 'es', 'es')).toEqual({ text: '', requests: 0, lookups: 0 });
  });

  it.each([
    ['Berlin', 52.52, 13.41], ['Helsinki', 60.17, 24.94], ['Vienna', 48.21, 16.37], ['Denver', 39.74, -104.99],
    ['Toronto', 43.65, -79.38], ['Singapore', 1.35, 103.82], ['the open sea', 0, -30]
  ])('%s with no country: nothing at all', async (_name, latitude, longitude) => {
    expect(await show({ latitude, longitude }, [], 'de')).toEqual({ text: '', requests: 0, lookups: 0 });
  });
});

describe('the publisher is that of the country', () => {
  it('a nearer station over the border and a relay are never shown', async () => {
    const relay = reading('kr-kma', 'RELAY', -28.42, 21.26);
    const namibia = reading('na-meteona', 'OVER THE BORDER', -28.42, 21.26);
    for (const supplied of ['za', undefined]) {
      const { text } = await show(UPINGTON, [relay, namibia, AT_UPINGTON], 'za', supplied);
      expect(text).toContain('**Station:** UPINGTON');
      expect(text).not.toMatch(/RELAY|OVER/);
    }
    expect((await show(UPINGTON, [relay], 'za')).text).toBe('');
  });
});

describe('Niue, Tokelau and New Zealand have one publisher and three centres', () => {
  const ALOFI = { latitude: -19.055, longitude: -169.918 };
  const NUKUNONU = { latitude: -9.2, longitude: -171.848 };
  const at = (centre: string, place: { latitude: number; longitude: number }): Wis2Reading =>
    reading(centre, `FROM ${centre}`, place.latitude, place.longitude);

  it.each([['nu', 'Niue', ALOFI], ['tk', 'Tokelau', NUKUNONU]] as const)('%s: its own centre only', async (code, name, place) => {
    const own = at(`${code}-metservice`, place);
    for (const supplied of [code, undefined]) {
      const seen = await show(place, [at('nz-metservice', place), own], code, supplied);
      expect(seen).toMatchObject({ requests: 1, lookups: supplied === undefined ? 1 : 0 });
      expect(seen.text).toContain(`## Measured nearby (MetService (NZ), ${name})`);
      expect(seen.text).toContain(`FROM ${code}-metservice`);
      expect((await show(place, [at('nz-metservice', place)], code, supplied)).text).toBe('');
    }
    // A lookup that gave New Zealand's code would show nothing.
    expect((await show(place, [own], 'nz')).text).toBe('');
  });

  it("New Zealand shows no report of the islands' centres", async () => {
    const wellington = { latitude: -41.29, longitude: 174.78 };
    const islands = [at('nu-metservice', wellington), at('tk-metservice', wellington)];
    expect((await show(wellington, islands, 'nz', 'nz')).text).toBe('');
    expect((await show(wellington, [...islands, at('nz-metservice', wellington)], 'nz', 'nz')).text).toContain('FROM nz-metservice');
  });
});

describe('a border of time zones inside one country', () => {
  const south = { latitude: -13.15, longitude: -49.3 };
  const north = reading(BRAZIL, 'NORTH', -13.0, -49.3);
  it('a known country counts, and without one the station is passed over', async () => {
    expect((await show(south, [north], null, 'br')).text).toContain('**Station:** NORTH');
    expect(await show(south, [north], 'br')).toEqual({ text: '', requests: 1, lookups: 0 });
  });
});

describe('the choice', () => {
  it.each([
    [undefined, false], [null, false], ['100', false], [Number.NaN, false],
    [300, true], [300.01, false], [-100, true], [-100.01, false]
  ])('the elevation %s of the main answer: shown %s', async (elevation, shown) => {
    const seen = await show(UPINGTON, [AT_UPINGTON], 'za', undefined, { elevation });
    expect(seen.text !== '').toBe(shown);
    expect(seen.lookups).toBe(shown ? 1 : 0);
  });

  it.each([[45, true], [45.01, false], [-5, true], [-5.01, false], [undefined, true]])(
    'the temperature %s of the main answer beside 20 °C: shown %s',
    async (temperature, shown) => {
      expect((await show(UPINGTON, [AT_UPINGTON], 'za', undefined, { temperature })).text !== '').toBe(shown);
    }
  );

  it('25 km: a station farther away is not shown', async () => {
    const at = (km: number): Wis2Reading => reading('za-weathersa', 'FAR', -28.42 + km / 111.195, 21.26);
    expect((await show(UPINGTON, [at(24.9)], 'za')).text).toContain('24.9 km');
    expect((await show(UPINGTON, [at(25.1)], 'za')).text).toBe('');
  });

  it('the age is tested again at the end', async () => {
    const hand: Wis2InHand = { ...UPINGTON, countryCode: 'za', readings: [AT_UPINGTON], elevationM: 100, mainTemperatureC: 20 };
    expect(wis2NearbyText(hand, METRIC_PREFERENCES, FOUR + 7_200_000)).toContain('2 hours ago');
    expect(wis2NearbyText(hand, METRIC_PREFERENCES, FOUR + 7_200_001)).toBe('');
    expect(wis2NearbyText(null, METRIC_PREFERENCES, NOW)).toBe('');
  });
});

describe('failures', () => {
  const finishWith = async (read: () => Promise<Wis2Reading[]>): Promise<Wis2InHand | null | undefined> =>
    startWis2Nearby(source(read), country('za').service, UPINGTON.latitude, UPINGTON.longitude, 'za')?.(100, 20);

  it('a failure that the service logged says nothing more; another gives one line with no place', async () => {
    expect(await finishWith(async () => { const e = new Error('x'); markLogged(e); throw e; })).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(await finishWith(() => { throw new TypeError('at -28.42, 21.26'); })).toBeNull();
    expect(warn.mock.calls).toEqual([['WIS2 station section omitted', { service: 'WIS2', reason: 'section', errorClass: 'TypeError' }]]);
  });

  it('a failed main request ends it: no request after the lookup, no unhandled rejection', async () => {
    let answerLookup!: (code: string) => void;
    const nominatim = nominatimWithMock(() => new Promise((resolve) => { answerLookup = resolve; }));
    const from = source(async () => [AT_LILLE]);
    const finish = startWis2Nearby(from, nominatim.service, LILLE.latitude, LILLE.longitude, undefined);
    expect(await finish?.(undefined)).toBeNull();
    answerLookup('fr');
    await vi.waitFor(() => expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setImmediate(resolve));
    expect(from.getReadingsNear).not.toHaveBeenCalled();
  });

  // The clock moves and no timer runs, as in synchronous work (G293).
  it.each([[5_999, true], [6_000, false]])('a lookup that ends after %i ms, before the timer: shown %s', async (tookMs, shown) => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    const nominatim = nominatimWithMock(async () => { vi.setSystemTime(NOW + tookMs); clock.mockReturnValue(start + tookMs); return 'za'; });
    const start = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(start);
    const finish = startWis2Nearby(source(async () => [AT_UPINGTON]), nominatim.service, UPINGTON.latitude, UPINGTON.longitude, undefined);
    expect((await finish?.(100, 20)) !== null).toBe(shown);
  });

  it('an answer after 6 seconds is not waited for, and starts no lookup', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    let answerRead!: (readings: Wis2Reading[]) => void;
    const nominatim = country('za');
    const from = source(() => new Promise((resolve) => { answerRead = resolve; }));
    const pending = startWis2Nearby(from, nominatim.service, UPINGTON.latitude, UPINGTON.longitude, undefined)?.(100, 20);
    let done = false;
    void pending?.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await pending).toBeNull();
    expect(info).toHaveBeenCalledWith('WIS2 station section omitted: wait expired', { service: 'WIS2' });
    answerRead([AT_UPINGTON]);
    await vi.advanceTimersByTimeAsync(1);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });
});

/** A mild model answer with an elevation. */
const MODEL = {
  latitude: -28.4, longitude: 21.3, utc_offset_seconds: 7200, timezone: 'Africa/Johannesburg', timezone_abbreviation: 'GMT+2', elevation: 100,
  current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°C' },
  current: {
    time: '2026-12-30T06:45', interval: 900, temperature_2m: 21, relative_humidity_2m: 60, apparent_temperature: 21, dew_point_2m: 13,
    is_day: 1, precipitation: 0, weather_code: 3, cloud_cover: 90, pressure_msl: 1010, wind_speed_10m: 5, wind_direction_10m: 240, wind_gusts_10m: 8
  }
} as unknown as OpenMeteoForecastResponse;

describe('in get_current_conditions', () => {
  type Args = Parameters<typeof handleGetCurrentConditions>;
  const run = async (args: object, from?: { getReadingsNear: Read }, model = async () => MODEL, nominatim = country('za').service): Promise<string> => {
    const optional: unknown[] = Array(10).fill(undefined);
    optional[1] = { getMetarsInBoundingBox: async () => [] } as unknown as AviationWeatherService;
    optional[6] = nominatim;
    const all = [
      { units: 'metric', ...args },
      { getStations: async () => { throw new Error('down'); } } as unknown as NOAAService,
      { getCurrentConditions: model, getWeatherDescription: () => 'TESTWX' } as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService,
      ...optional,
      from
    ] as unknown as Args;
    return (await handleGetCurrentConditions(...all)).content.map((block) => block.text).join('\n');
  };

  it.each([undefined, 'auto', 'openmeteo'])('source %s: the report, then the section, last', async (requested) => {
    const args = { ...UPINGTON, ...(requested === undefined ? {} : { source: requested }) };
    const from = source(async () => [AT_UPINGTON]);
    const without = await run(args);
    const text = await run(args, from);
    expect(text.startsWith(`${without}\n## Measured nearby (South African Weather Service)\n\n- **Station:** UPINGTON`)).toBe(true);
    expect(from.getReadingsNear.mock.calls).toEqual([[UPINGTON.latitude, UPINGTON.longitude]]);
  });

  it('metar sends nothing and stays the same', async () => {
    const from = source(async () => [AT_UPINGTON]);
    expect(await run({ ...UPINGTON, source: 'metar' }, from)).toBe(await run({ ...UPINGTON, source: 'metar' }));
    expect(from.getReadingsNear).not.toHaveBeenCalled();
  });

  it('a failed main request stops a request that waits for the country', async () => {
    const from = source(async () => [AT_LILLE]);
    const down = async (): Promise<never> => { throw new Error('main down'); };
    let answerLookup!: (code: string) => void;
    const lookup = nominatimWithMock(() => new Promise((resolve) => { answerLookup = resolve; }));
    await expect(run(LILLE, from, down, lookup.service)).rejects.toThrow('main down');
    answerLookup('fr');
    await new Promise((resolve) => setImmediate(resolve));
    expect(lookup.reverseCountry).toHaveBeenCalled();
    expect(from.getReadingsNear).not.toHaveBeenCalled();
  });

  it('a failed main request stays the same error', async () => {
    const down = async (): Promise<never> => { throw new Error('main down'); };
    await expect(run(UPINGTON, source(async () => [AT_UPINGTON]), down)).rejects.toThrow('main down');
  });
});

describe('dispatch', () => {
  let tempDir: string;
  let client: Client;
  let read: MockInstance;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-wis2-'));
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockResolvedValue(MODEL);
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('za');
    read = vi.spyOn(Wis2ObservationsService.prototype, 'getReadingsNear').mockResolvedValue([AT_UPINGTON]);
    const store = new LocationStore(join(tempDir, 'locations.json'));
    const stamp = '2026-01-01T00:00:00.000Z';
    const place = { name: 'Farm', ...UPINGTON, country_code: 'ZA', saved_at: stamp, updated_at: stamp } as SavedLocation;
    store.set('farm', place);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: store }).connect(serverTransport);
    client = new Client({ name: 'wis2-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });
  const call = async (name: string, args: Record<string, unknown>): Promise<string> =>
    ((await client.callTool({ name, arguments: args })).content as Array<{ text: string }>).map((block) => block.text).join('\n');

  it('a saved place shows the section with no lookup; the summary never asks', async () => {
    const text = await call('get_current_conditions', { location_name: 'farm', units: 'metric' });
    expect(text).toContain('## Measured nearby (South African Weather Service)');
    expect(vi.mocked(NominatimService.prototype.reverseCountry)).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    expect(await call('get_weather_summary', { location_name: 'farm', include: ['current'] })).not.toContain('## Measured nearby');
    expect(read).toHaveBeenCalledTimes(1);
  });
});
