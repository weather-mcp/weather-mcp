/**
 * get_air_quality with the smoke section (`handleGetAirQuality`'s optional 11th argument): whole answers.
 * Open-Meteo and the smoke service are explicit fakes.
 *
 * Proves: the section sits between the index and UV and is the only difference; every case with no section is the
 * answer without the service, byte for byte; the text is made with the clock after the last wait; the dispatch
 * passes the service in its own slot (G93), and the summary never asks (G19).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

// Pinned before the static imports evaluate (G61, G158: no answer of one test may serve the next).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'air-quality-smoke-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
  process.env.WEATHER_TIME_FORMAT = '12h';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import type { SmokeForecastSource } from '../../src/handlers/smokeSection.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { SmokeForecastService } from '../../src/services/smokeForecast.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import { parseSmokeForecast, type SmokeForecast } from '../../src/utils/smokeForecast.js';
import { textOf } from '../helpers/toolResult.js';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-26T06:50:00Z');
const HEADING = '## Smoke Forecast Near the Ground (NOAA model)';
const SABINE = { latitude: 29.7834, longitude: -93.7765 };
const DENVER = { latitude: 39.7392, longitude: -104.9903 };

const RUN = parseSmokeForecast(
  JSON.parse(readFileSync(join(__dirname, '../fixtures/nws-smoke/sabine-pass.json'), 'utf8'))
);
const withValues = (value: (validAtMs: number) => number): SmokeForecast => ({
  issuedAtMs: RUN.issuedAtMs,
  hours: RUN.hours.map(({ validAtMs }) => ({ validAtMs, ugPerM3: value(validAtMs) }))
});

function model(overrides: Partial<NonNullable<OpenMeteoAirQualityResponse['current']>> = {}): OpenMeteoAirQualityResponse {
  return {
    latitude: 29.8,
    longitude: -93.8,
    generationtime_ms: 0.1,
    utc_offset_seconds: -21600,
    timezone: 'America/Chicago',
    timezone_abbreviation: 'CST',
    elevation: 1,
    current_units: { time: 'iso8601', interval: 'seconds', us_aqi: '', pm2_5: 'μg/m³' },
    current: { time: '2026-12-26T00:00', interval: 3600, us_aqi: 40, european_aqi: 25, uv_index: 0, pm2_5: 9, ...overrides },
    hourly: { time: ['2026-12-26T00:00'], us_aqi: [40], european_aqi: [25], pm2_5: [9] }
  } as OpenMeteoAirQualityResponse;
}

const getAirQuality = vi.fn();
let warn: MockInstance;
let info: MockInstance;

const smoke = (answer: () => Promise<SmokeForecast> = async () => RUN) => ({ getForecast: vi.fn(answer) });

function call(service?: SmokeForecastSource, args: Record<string, unknown> = SABINE, country?: string) {
  const store = { get: () => ({ name: 'A place', ...args, country_code: country }) };
  return handleGetAirQuality(
    country === undefined ? args : { location_name: 'place' },
    { getAirQuality } as never, store as never, {} as never,
    undefined, undefined, undefined, undefined, undefined, undefined,
    ...(service === undefined ? [] : [service])
  );
}

function withoutSection(text: string): string {
  const at = text.indexOf(HEADING);
  expect(at).toBeGreaterThan(0);
  return text.slice(0, at) + text.slice(text.indexOf('## ', at + HEADING.length));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  getAirQuality.mockReset();
  getAirQuality.mockImplementation(async () => model());
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_air_quality: smoke section', () => {
  it.each([
    ['current only', SABINE],
    ['with forecast', { ...SABINE, forecast: true }]
  ])('%s: between the index and UV, and the only difference', async (_name, args) => {
    const text = textOf(await call(smoke(), args));
    const at = text.indexOf(HEADING);
    expect(at).toBeGreaterThan(text.indexOf('US Air Quality Index: 40'));
    expect(at).toBeLessThan(text.indexOf('UV Index'));
    expect(text).toContain(
      `${HEADING}\n\n**Now:** under 5 μg/m³\n**Sat, Dec 26:** highest about 12 μg/m³, around 3 PM\n**Sun, Dec 27:** highest about 10 μg/m³, around 5 PM\n\n*Smoke from fires only,`
    );
    expect(withoutSection(text)).toBe(textOf(await call(undefined, args)));
  });

  it('the section has no word of comfort, no verdict and no zero, and says what it is not', async () => {
    const text = textOf(await call(smoke(async () => withValues((ms) => (ms === NOW - 50 * 60_000 ? 40 : 0)))));
    const section = text.slice(text.indexOf(HEADING), text.indexOf('## ', text.indexOf(HEADING) + 5));
    expect(section).toContain('**Now:** about 40 μg/m³');
    expect(section).not.toMatch(/no smoke|clear|safe|healthy|good|\bAQI\b|(?<![\d.])0 μg/i);
    expect(section).toContain('not a measurement');
    expect(section).toContain('does not mean clean air');
  });

  it.each<[string, () => Promise<SmokeForecast>]>([
    ['a failure', async () => { throw new Error('x'); }],
    ['a synchronous throw', () => { throw new Error('x'); }],
    ['only zeros', async () => withValues(() => 0)],
    ['low values', async () => withValues(() => 4.4)],
    ['a run of the day before', async () => ({ ...withValues(() => 40), issuedAtMs: NOW - 31 * HOUR })]
  ])('%s: the answer without the service, byte for byte', async (_name, answer) => {
    const service = smoke(answer);
    const result = await call(service);
    expect(service.getForecast).toHaveBeenCalledTimes(1);
    expect(Object.keys(result)).toEqual(Object.keys(await call()));
    expect(textOf(result)).toBe(textOf(await call()));
  });

  it('a request that does not answer: the same text after 6 seconds, and one line', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const pending = call(smoke(() => new Promise(() => undefined)));
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(textOf(await pending)).toBe(textOf(await call()));
    expect(info.mock.calls).toEqual([['Smoke forecast section omitted: wait expired', { service: 'NwsSmoke' }]]);
  });

  it.each<[string, Record<string, unknown>, string | undefined]>([
    ['Toronto, saved with ca', { latitude: 43.6532, longitude: -79.3832 }, 'ca'],
    ['London', { latitude: 51.5072, longitude: -0.1276 }, undefined],
    ['San Juan', { latitude: 18.4655, longitude: -66.1057 }, undefined]
  ])('%s: no request, and the same answer', async (_name, args, country) => {
    const service = smoke(async () => withValues(() => 40));
    expect(textOf(await call(service, args, country))).toBe(textOf(await call(undefined, args, country)));
    expect(service.getForecast).not.toHaveBeenCalled();
  });

  it('raw coordinates in Toronto are asked for', async () => {
    const service = smoke(async () => withValues(() => 40));
    expect(textOf(await call(service, { latitude: 43.6532, longitude: -79.3832 }))).toContain(HEADING);
  });

  it('bad arguments ask nothing', async () => {
    const service = smoke();
    await expect(call(service, { latitude: 123, longitude: -93 })).rejects.toThrow();
    await expect(call(service, { ...SABINE, forecast_days: 99 })).rejects.toThrow();
    expect(service.getForecast).not.toHaveBeenCalled();
  });

  it('starts before the main answer is there', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    getAirQuality.mockImplementation(async () => { await gate; return model(); });
    const service = smoke();
    const pending = call(service);
    await vi.waitFor(() => expect(getAirQuality).toHaveBeenCalledTimes(1));
    expect(service.getForecast).toHaveBeenCalledTimes(1);
    release();
    expect(textOf(await pending)).toContain(HEADING);
  });

  it('a failed main request is the same error, and a late smoke failure is not unhandled', async () => {
    getAirQuality.mockRejectedValue(new Error('model down'));
    let fail: (error: Error) => void = () => undefined;
    const service = smoke(() => new Promise((_, reject) => { fail = reject; }));
    await expect(call(service)).rejects.toThrow('model down');
    fail(new Error('late'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('"now" is the hour after the last wait, not the one in which the smoke answer came', async () => {
    const nine = Date.parse('2026-12-26T20:00:00Z');
    vi.setSystemTime(Date.parse('2026-12-26T19:59:59Z'));
    const service = smoke(async () => withValues((ms) => (ms === nine - HOUR ? 40 : ms === nine ? 7 : 1)));
    getAirQuality.mockImplementation(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      vi.setSystemTime(Date.parse('2026-12-26T20:00:01Z'));
      return model();
    });
    const text = textOf(await call(service));
    expect(text).toContain('**Now:** about 7 μg/m³\n**Sat, Dec 26:** highest about 7 μg/m³, around 2 PM');
    expect(text).not.toContain('about 40');
  });

  it('the hours stand in the zone of the main answer, else in that of the place', async () => {
    getAirQuality.mockImplementation(async () => ({ ...model(), timezone: 'America/New_York' }));
    expect(textOf(await call(smoke()))).toContain('around 4 PM');
    getAirQuality.mockImplementation(async () => ({ ...model(), timezone: undefined }));
    expect(textOf(await call(smoke()))).toContain('around 3 PM');
  });

  it('no current block from the model: the short answer, unchanged', async () => {
    getAirQuality.mockImplementation(async () => ({ ...model(), current: undefined }));
    expect(textOf(await call(smoke()))).toBe(textOf(await call()));
  });
});

describe('get_air_quality: smoke section through the MCP dispatch', () => {
  let dir: string;
  let client: Client;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'weather-mcp-smoke-'));
    vi.spyOn(OpenMeteoService.prototype, 'getAirQuality').mockImplementation(async () => model());
    vi.spyOn(SmokeForecastService.prototype, 'getForecast').mockResolvedValue(RUN);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(dir, 'locations.json')) });
    await server.connect(serverSide);
    client = new Client({ name: 'air-quality-smoke-test', version: '0.0.0' });
    await client.connect(clientSide);
  });
  afterEach(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const textFrom = (result: Awaited<ReturnType<Client['callTool']>>): string =>
    (result.content as Array<{ text: string }>)[0]!.text;

  it('Denver shows the section, after one request', async () => {
    const result = await client.callTool({ name: 'get_air_quality', arguments: DENVER });
    expect(result.isError).toBeUndefined();
    expect(textFrom(result)).toContain(HEADING);
    expect(vi.mocked(SmokeForecastService.prototype.getForecast).mock.calls).toEqual([[39.7392, -104.9903, 'conus']]);
  });

  it('get_weather_summary shows its air quality and asks for no smoke', async () => {
    const result = await client.callTool({ name: 'get_weather_summary', arguments: { ...DENVER, include: ['air_quality'] } });
    expect(textFrom(result)).toContain('US Air Quality Index: 40');
    expect(textFrom(result)).not.toContain('Smoke');
    expect(SmokeForecastService.prototype.getForecast).not.toHaveBeenCalled();
  });
});
