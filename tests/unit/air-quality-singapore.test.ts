/**
 * get_air_quality with the NEA Singapore section (`handleGetAirQuality`'s optional 9th argument).
 * Open-Meteo, the NEA service and Nominatim are explicit fakes (G95, G257).
 *
 * Proves: the section sits after the primary index and before UV, and it is the only difference from
 * the 8-argument output; every case with no section is that output exactly; a validation error makes
 * no NEA request; a failed model request rejects at once; the dispatch passes the service in the 9th
 * slot (G93), and the summary never reaches it (G19).
 *
 * The clock is pinned 51 minutes after the newest item of the haze day fixtures.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Pinned before the static imports evaluate (G61, G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'air-quality-singapore-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
  process.env.WEATHER_TIME_FORMAT = '12h';
});

import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import type { SingaporeAirSource } from '../../src/handlers/singaporeAirSection.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NeaSingaporeService } from '../../src/services/neaSingapore.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { parseNeaRegionFile, type NeaRegionFeed } from '../../src/utils/singaporeAirQuality.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';
import { textOf } from '../helpers/toolResult.js';

const body = (name: string): unknown =>
  JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'nea-singapore', name), 'utf8'));
const PSI = parseNeaRegionFile('psi', body('psi-haze.json'));
const PM25 = parseNeaRegionFile('pm25', body('pm25-haze.json'));
const NOW = Date.parse('2026-09-15T15:51:00Z');
const HEADING = '## Air Quality Measured in Singapore (NEA)';

const CITY = { latitude: 1.2897, longitude: 103.8501 };
const JOHOR = { latitude: 1.4627, longitude: 103.764 };
const OUTSIDE = [
  ['Toronto', { latitude: 43.6758, longitude: -79.3969 }, 'ca'],
  ['Paris', { latitude: 48.8566, longitude: 2.3522 }, 'fr'],
  ['Denver', { latitude: 39.7392, longitude: -104.9903 }, 'us']
] as const;

function model(overrides: Partial<NonNullable<OpenMeteoAirQualityResponse['current']>> = {}): OpenMeteoAirQualityResponse {
  return {
    latitude: 1.3,
    longitude: 103.8,
    generationtime_ms: 0.1,
    utc_offset_seconds: 28800,
    timezone: 'Asia/Singapore',
    timezone_abbreviation: 'GMT+8',
    elevation: 10,
    current_units: { time: 'iso8601', interval: 'seconds', us_aqi: '', pm2_5: 'μg/m³' },
    current: { time: '2026-09-15T23:00', interval: 3600, us_aqi: 90, european_aqi: 55, uv_index: 0, pm2_5: 37, ...overrides },
    hourly: { time: ['2026-09-15T23:00'], us_aqi: [90], european_aqi: [55], pm2_5: [37] }
  } as OpenMeteoAirQualityResponse;
}

const getAirQuality = vi.fn();

function fakeNea(parts: { psi?: () => Promise<NeaRegionFeed>; pm25?: () => Promise<NeaRegionFeed> } = {}) {
  return {
    getPsi: vi.fn<() => Promise<NeaRegionFeed>>(parts.psi ?? (async () => PSI)),
    getPm25: vi.fn<() => Promise<NeaRegionFeed>>(parts.pm25 ?? (async () => PM25))
  };
}
const fails = async (): Promise<NeaRegionFeed> => {
  throw new Error('NEA Singapore rate limit exceeded');
};
const calls = (nea: ReturnType<typeof fakeNea>): number => nea.getPsi.mock.calls.length + nea.getPm25.mock.calls.length;

function call(nea: SingaporeAirSource | undefined, args: Record<string, unknown> = CITY, country: string | null = 'sg') {
  return handleGetAirQuality(
    args,
    { getAirQuality } as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    nominatimWithMock(async () => country).service,
    undefined,
    ...(nea === undefined ? [] : [nea])
  );
}

/** The output with the section cut out, heading through the blank line after the licence. */
function withoutSection(text: string): string {
  const at = text.indexOf(HEADING);
  const next = text.indexOf('## ', at + HEADING.length);
  return text.slice(0, at) + text.slice(next);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  getAirQuality.mockResolvedValue(model());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_air_quality: NEA Singapore section', () => {
  it.each([
    ['current only', CITY],
    ['with forecast', { ...CITY, forecast: true }]
  ])('%s: sits after the primary index and before UV, and is the only difference', async (_name, args) => {
    const text = textOf(await call(fakeNea(), args));
    const at = text.indexOf(HEADING);
    expect(at).toBeGreaterThan(text.indexOf('Air Quality Index:'));
    expect(at).toBeLessThan(text.indexOf('UV Index'));
    expect(text).toContain('| Central | 115 (Unhealthy) | 41 μg/m³ |');
    expect(text).toContain('covers the 24 hours to 11:00 PM, Singapore time (51 minutes ago)');
    expect(withoutSection(text)).toBe(textOf(await call(undefined, args)));
  });

  it('one failed file drops its column and keeps the other', async () => {
    const text = textOf(await call(fakeNea({ psi: fails })));
    expect(text).toContain('| Region | 1-hour PM2.5 |');
    expect(text).not.toContain('24-hour PSI');
    expect(withoutSection(text)).toBe(textOf(await call(undefined)));
  });

  it('both files failed: the 8-argument text exactly, and no isError key', async () => {
    const result = await call(fakeNea({ psi: fails, pm25: fails }));
    expect(Object.keys(result)).not.toContain('isError');
    expect(textOf(result)).toBe(textOf(await call(undefined)));
  });

  it('Johor Bahru: a `my` lookup gives the 8-argument text exactly', async () => {
    const nea = fakeNea();
    expect(textOf(await call(nea, JOHOR, 'my'))).toBe(textOf(await call(undefined, JOHOR, 'my')));
    expect(calls(nea)).toBe(2);
  });

  it.each(OUTSIDE)('%s: the 8-argument text exactly and no NEA call', async (_name, args, country) => {
    const nea = fakeNea();
    expect(textOf(await call(nea, args, country))).toBe(textOf(await call(undefined, args, country)));
    expect(calls(nea)).toBe(0);
  });

  it('both model indices null: the section still shows', async () => {
    getAirQuality.mockResolvedValue(model({ us_aqi: null, european_aqi: null }));
    const text = textOf(await call(fakeNea()));
    expect(text).toContain(HEADING);
    expect(text).not.toContain('Air Quality Index:');
  });

  it('no current block from the model: the short text with no section', async () => {
    getAirQuality.mockResolvedValue({ ...model(), current: undefined });
    const text = textOf(await call(fakeNea()));
    expect(text).toContain('No current air quality data available');
    expect(text).toBe(textOf(await call(undefined)));
  });

  it.each([
    ['latitude', { latitude: 123, longitude: 103.85 }],
    ['forecast_days', { ...CITY, forecast: true, forecast_days: 99 }]
  ])('an invalid %s gives the validation error and no NEA call', async (_name, args) => {
    const nea = fakeNea();
    const plain = await call(undefined, args).catch((error: unknown) => (error as Error).message);
    await expect(call(nea, args)).rejects.toThrow(plain as string);
    expect(calls(nea)).toBe(0);
  });

  it('a failed model request rejects at once while the NEA files are still open', async () => {
    getAirQuality.mockRejectedValue(new Error('model down'));
    const open = fakeNea({ psi: () => new Promise(() => undefined), pm25: () => new Promise(() => undefined) });
    await expect(call(open)).rejects.toThrow('model down');
    expect(calls(open)).toBe(2);
  });

  it('starts the model request and both files before any of them settles', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    getAirQuality.mockImplementation(async () => { await gate; return model(); });
    const nea = fakeNea({ psi: async () => { await gate; return PSI; }, pm25: async () => { await gate; return PM25; } });
    const pending = call(nea);
    await vi.waitFor(() => expect(getAirQuality).toHaveBeenCalledTimes(1));
    expect(calls(nea)).toBe(2);
    release();
    expect(textOf(await pending)).toContain(HEADING);
  });
});

describe('get_air_quality: NEA Singapore section through the MCP dispatch', () => {
  const CHANGI = { latitude: 1.3644, longitude: 103.9915 };
  let dir: string;
  let client: Client;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'weather-mcp-sg-air-'));
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('sg');
    vi.spyOn(OpenMeteoService.prototype, 'getAirQuality').mockResolvedValue(model());
    vi.spyOn(NeaSingaporeService.prototype, 'getPsi').mockResolvedValue(PSI);
    vi.spyOn(NeaSingaporeService.prototype, 'getPm25').mockResolvedValue(PM25);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(dir, 'locations.json')) });
    await server.connect(serverSide);
    client = new Client({ name: 'air-quality-singapore-test', version: '0.0.0' });
    await client.connect(clientSide);
  });

  afterEach(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const textFrom = (result: Awaited<ReturnType<Client['callTool']>>): string =>
    (result.content as Array<{ type: string; text: string }>)[0].text;

  it('shows the section for Changi', async () => {
    const result = await client.callTool({ name: 'get_air_quality', arguments: CHANGI });
    expect(result.isError).toBeUndefined();
    expect(textFrom(result)).toContain(HEADING);
    expect(NeaSingaporeService.prototype.getPsi).toHaveBeenCalledTimes(1);
    expect(NeaSingaporeService.prototype.getPm25).toHaveBeenCalledTimes(1);
  });

  it('get_weather_summary shows its air quality part and makes no NEA call', async () => {
    const result = await client.callTool({
      name: 'get_weather_summary',
      arguments: { ...CHANGI, include: ['air_quality'] }
    });
    expect(textFrom(result)).toContain('Air Quality Index:');
    expect(textFrom(result)).not.toContain(HEADING);
    expect(NeaSingaporeService.prototype.getPsi).not.toHaveBeenCalled();
    expect(NeaSingaporeService.prototype.getPm25).not.toHaveBeenCalled();
  });
});
