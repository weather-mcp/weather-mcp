/**
 * get_air_quality with the ECCC AQHI section (`handleGetAirQuality`'s optional
 * 6th and 7th arguments). Open-Meteo is faked as the other air-quality tests
 * do; the AQHI service and Nominatim are explicit fakes (G95).
 *
 * Proves: the section sits after the primary AQI block and before UV, and the
 * insertion is the only difference from the 5-argument output; no AQHI service
 * means no section and no AQHI call; the early return drops the section; a
 * failed section is no section and no `isError`; a validation error makes no
 * ECCC request; the dispatch passes the service and Nominatim through (R6: both
 * AQIs null still renders the section).
 *
 * The clock is pinned 42 minutes after the fixture observation stamp.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Pinned before the static imports evaluate (G61, G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'air-quality-aqhi-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { EcccAqhiService, type AqhiStationList } from '../../src/services/ecccAqhi.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { parseAqhiStations } from '../../src/utils/ecccAqhi.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { textOf } from '../helpers/toolResult.js';

const FIXTURES = join(__dirname, '..', 'fixtures');
const raw = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');
const STATIONS: AqhiStationList = parseAqhiStations(JSON.parse(raw('eccc-aqhi-stations.json')));
const relabel = (body: string, id: string): unknown => JSON.parse(body.replaceAll('FAFFD', id));
const OBS = raw('eccc-aqhi-observation-FAFFD.json');
const FCST = raw('eccc-aqhi-forecast-FAFFD.json');
const NOW = Date.parse('2026-12-07T03:42:07Z');

// Toronto Downtown (FCWYG) and a point 1 km away for the dispatch case.
const TORONTO = { latitude: 43.6758333, longitude: -79.3969444 };
const TORONTO_DISPATCH = { latitude: 43.68, longitude: -79.4 };
const SECTION_HEADING = '## Air Quality Health Index (Canada)';

function buildResponse(overrides: Partial<NonNullable<OpenMeteoAirQualityResponse['current']>> = {}): OpenMeteoAirQualityResponse {
  return {
    latitude: TORONTO.latitude,
    longitude: TORONTO.longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: -18000,
    timezone: 'America/Toronto',
    timezone_abbreviation: 'EST',
    elevation: 76,
    current_units: { time: 'iso8601', interval: 'seconds', us_aqi: '', pm2_5: 'μg/m³' },
    current: {
      time: '2026-12-07T22:00',
      interval: 3600,
      us_aqi: 42,
      european_aqi: 30,
      uv_index: 1.2,
      pm2_5: 8,
      ...overrides
    }
  } as OpenMeteoAirQualityResponse;
}

const getAirQualityMock = vi.fn();
const openMeteoService = { getAirQuality: getAirQualityMock } as never;
const locationStore = {} as never;
const geocodingService = {} as never;
const googlePollenService = { isKeyAvailable: () => false, getCurrentPollen: vi.fn() } as never;

function fakeAqhi(parts: {
  stations?: () => Promise<AqhiStationList>;
  observation?: (id: string) => Promise<unknown>;
  forecast?: (id: string) => Promise<unknown>;
} = {}) {
  return {
    getStations: vi.fn<() => Promise<AqhiStationList>>(parts.stations ?? (async () => STATIONS)),
    getLatestObservation: vi.fn<(id: string) => Promise<unknown>>(parts.observation ?? (async id => relabel(OBS, id))),
    getLatestPeriodForecast: vi.fn<(id: string) => Promise<unknown>>(parts.forecast ?? (async id => relabel(FCST, id)))
  };
}
type FakeAqhi = ReturnType<typeof fakeAqhi>;
const calls = (f: FakeAqhi): number =>
  f.getStations.mock.calls.length + f.getLatestObservation.mock.calls.length + f.getLatestPeriodForecast.mock.calls.length;

function nominatim(country: string | null) {
  return { reverseCountry: vi.fn(async () => country) };
}

function callWith(f: FakeAqhi | undefined, args: Record<string, unknown> = TORONTO) {
  const nom = nominatim('ca');
  return handleGetAirQuality(
    args,
    openMeteoService,
    locationStore,
    geocodingService,
    googlePollenService,
    f as unknown as EcccAqhiService | undefined,
    nom as unknown as NominatimService
  );
}
function callFive(args: Record<string, unknown> = TORONTO) {
  return handleGetAirQuality(args, openMeteoService, locationStore, geocodingService, googlePollenService);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  getAirQualityMock.mockResolvedValue(buildResponse());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_air_quality — ECCC AQHI section', () => {
  it('places the section after the primary AQI block and before UV, the only difference from the output without an AQHI service', async () => {
    const withSection = textOf(await callWith(fakeAqhi()));
    // plan-canada-primary-aqi T2: compare against the same Nominatim ('ca' → EAQI) with no AQHI service, not the box.
    const without = textOf(await callWith(undefined));

    const at = withSection.indexOf(SECTION_HEADING);
    expect(at).toBeGreaterThan(withSection.indexOf('Air Quality Index:'));
    expect(at).toBeLessThan(withSection.indexOf('UV Index'));
    expect(withSection).toContain("so it can differ from a model-based AQI.");

    // Remove the section (heading through the attribution line plus its blank line).
    const uv = withSection.indexOf('## ', at + SECTION_HEADING.length);
    const stripped = withSection.slice(0, at) + withSection.slice(uv);
    expect(stripped).toBe(without);
    expect(without).not.toContain(SECTION_HEADING);
  });

  it('with no AQHI service renders no section and makes no AQHI call', async () => {
    const f = fakeAqhi();
    const out = textOf(await callFive());
    expect(out).not.toContain(SECTION_HEADING);
    expect(calls(f)).toBe(0);
    const seven = textOf(await callWith(undefined));
    // plan-canada-primary-aqi T2: Nominatim 'ca' gives EAQI; no Nominatim keeps the box (US AQI).
    expect(seven).toContain('European Air Quality Index:');
    expect(seven).toContain('*US AQI:');
    expect(out).toContain('US Air Quality Index:');
    expect(out).toContain('*European AQI:');
  });

  it('with a fake that finds no community renders the 5-argument output exactly', async () => {
    const f = fakeAqhi({ stations: async () => ({ stations: [], dropped: 0 }) });
    const out = textOf(await callWith(f));
    // plan-canada-primary-aqi T2: same Nominatim, no AQHI service (callFive keeps the box scale).
    expect(out).toBe(textOf(await callWith(undefined)));
    expect(f.getLatestObservation).not.toHaveBeenCalled();
  });

  it('keeps the early-return text and drops the section when current is missing', async () => {
    getAirQualityMock.mockResolvedValue({ ...buildResponse(), current: undefined });
    const out = textOf(await callWith(fakeAqhi()));
    expect(out).toContain('No current air quality data available');
    expect(out).not.toContain(SECTION_HEADING);
    expect(out).toBe(textOf(await callFive()));
  });

  it('both parts failed: normal output and no isError key', async () => {
    const f = fakeAqhi({
      observation: async () => { throw new Error('ECCC AQHI server error (status 503)'); },
      forecast: async () => { throw new Error('ECCC AQHI server error (status 503)'); }
    });
    const result = await callWith(f);
    expect(Object.keys(result)).not.toContain('isError');
    // plan-canada-primary-aqi T2: same Nominatim, no AQHI service (callFive keeps the box scale).
    expect(textOf(result)).toBe(textOf(await callWith(undefined)));
  });

  it('the day names are judged by the clock after the last wait, not by that of the ECCC answer', async () => {
    vi.setSystemTime(Date.parse('2026-12-07T04:59:59Z'));
    const f = fakeAqhi();
    getAirQualityMock.mockImplementation(async () => {
      await vi.waitFor(() => expect(f.getLatestPeriodForecast).toHaveBeenCalledTimes(1));
      await new Promise(resolve => setImmediate(resolve));
      vi.setSystemTime(Date.parse('2026-12-07T05:00:01Z'));
      return buildResponse();
    });
    const lines = textOf(await callWith(f)).split('\n');
    const issue = lines.findIndex(line => line.startsWith('**Forecast** (issued'));
    expect(lines[issue]?.endsWith('; the day names count from Sun Dec 6, and today is Mon Dec 7):')).toBe(true);
    expect(lines.slice(issue + 1, issue + 3).map(line => line.split(':**')[0])).toEqual([
      '- **Tonight (Sun Dec 6)',
      '- **Tomorrow (Mon Dec 7)'
    ]);
  });

  it('the clock is read after the wait for the smoke forecast too, the last one that can cross midnight', async () => {
    vi.setSystemTime(Date.parse('2026-12-07T04:59:59Z'));
    const f = fakeAqhi();
    let release: (value: null) => void = () => undefined;
    const smoke = { getForecast: vi.fn(() => new Promise<null>(resolve => { release = resolve; })) };
    const pending = handleGetAirQuality(
      TORONTO,
      openMeteoService,
      locationStore,
      geocodingService,
      googlePollenService,
      f as unknown as EcccAqhiService,
      nominatim('ca') as unknown as NominatimService,
      undefined,
      undefined,
      undefined,
      smoke as never
    );
    await vi.waitFor(() => expect(f.getLatestPeriodForecast).toHaveBeenCalledTimes(1));
    for (let turn = 0; turn < 5; turn++) await new Promise(resolve => setImmediate(resolve));
    expect(smoke.getForecast).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.parse('2026-12-07T05:00:01Z'));
    release(null);

    const lines = textOf(await pending).split('\n');
    const issue = lines.findIndex(line => line.startsWith('**Forecast** (issued'));
    expect(lines[issue]?.endsWith('; the day names count from Sun Dec 6, and today is Mon Dec 7):')).toBe(true);
    expect(lines.slice(issue + 1, issue + 3).map(line => line.split(':**')[0])).toEqual([
      '- **Tonight (Sun Dec 6)',
      '- **Tomorrow (Mon Dec 7)'
    ]);
  });

  it('text that cannot be made is no section: one warning, and the rest of the answer', async () => {
    const f = fakeAqhi({
      stations: async () => ({
        ...STATIONS,
        stations: STATIONS.stations.map(s => ({
          id: s.id,
          latitude: s.latitude,
          longitude: s.longitude,
          get name(): string { throw new TypeError('unreadable'); }
        }))
      })
    });
    expect(textOf(await callWith(f))).toBe(textOf(await callWith(undefined)));
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      ['AQHI section omitted', { service: 'EcccAqhi', reason: 'section', errorClass: 'TypeError' }]
    ]);
  });

  it('invalid coordinates give the validation error and no AQHI call', async () => {
    const f = fakeAqhi();
    await expect(callWith(f, { latitude: 123, longitude: -79.4 })).rejects.toThrow();
    expect(calls(f)).toBe(0);
  });

  it('R6: both Open-Meteo AQIs null still renders the section, with no primary block', async () => {
    getAirQualityMock.mockResolvedValue(buildResponse({ us_aqi: null, european_aqi: null }));
    const out = textOf(await callWith(fakeAqhi()));
    expect(out).toContain(SECTION_HEADING);
    expect(out).not.toContain('Air Quality Index:');
    expect(out).toContain("so it can differ from a model-based AQI.");
    expect(out.indexOf(SECTION_HEADING)).toBeLessThan(out.indexOf('UV Index'));
  });
});

describe('get_air_quality — ECCC AQHI through the MCP dispatch', () => {
  let tempDir: string;
  let client: Client;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-aqhi-'));
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('ca');
    vi.spyOn(OpenMeteoService.prototype, 'getAirQuality').mockResolvedValue(buildResponse());
    vi.spyOn(EcccAqhiService.prototype, 'getStations').mockResolvedValue(STATIONS);
    vi.spyOn(EcccAqhiService.prototype, 'getLatestObservation').mockImplementation(async id => relabel(OBS, id));
    vi.spyOn(EcccAqhiService.prototype, 'getLatestPeriodForecast').mockImplementation(async id => relabel(FCST, id));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'air-quality-aqhi-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('a Toronto point with a "ca" lookup shows the section in the tool result', async () => {
    const result = await client.callTool({ name: 'get_air_quality', arguments: TORONTO_DISPATCH });
    const text = (result.content as Array<{ type: string; text: string }>)[0].text;
    expect(result.isError).toBeUndefined();
    expect(text).toContain(SECTION_HEADING);
    expect(EcccAqhiService.prototype.getLatestObservation).toHaveBeenCalledTimes(1);
  });
});
