/**
 * get_aviation_weather through the real MCP dispatch (plan-aviation-weather-tool, T10).
 *
 * The handler's own file pins the rendering. This file proves the registration: the tool is on
 * `tools/list` with its title and annotations, the `case 'get_aviation_weather':` arm hands the
 * call to the handler with the factory's one AviationWeatherService, and a refused station
 * arrives as `isError: true`.
 *
 * The factory's service instance is stubbed at the prototype (G70), and the spy call counts are
 * the positive control: an inert spy would let a real request reach the unit socket guard.
 * `CACHE_ENABLED='false'` because `clearServiceCaches()` does not clear this service (G158).
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Pinned before the static imports below evaluate (G61, G26). 'all' because neither 'basic' nor
// 'standard' carries the tool.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'aviation-weather-dispatch-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.LOG_PII = 'false';
});

import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { logger } from '../../src/utils/logger.js';
import type {
  AwcStationInfo,
  GAirmetAdvisory,
  MetarObservation,
  PilotReport,
  SigmetAdvisory,
  TafForecast
} from '../../src/types/aviationWeather.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

/** A well-formed ICAO identifier that the stubbed station info does not know. */
const UNKNOWN_STATION = 'ZQXW';
/** A malformed identifier, refused before any request. */
const MALFORMED_STATION = 'ZQ!W';

// The dispatch runs the handler with the real clock, so the fixture times follow it.
const nowSeconds = () => Math.floor(Date.now() / 1000);

const KJFK_INFO: AwcStationInfo = {
  icaoId: 'KJFK',
  site: 'New York/JF Kennedy Intl',
  lat: 40.6392,
  lon: -73.7639,
  siteType: ['METAR', 'TAF']
};

function kjfkTaf(): TafForecast {
  const from = nowSeconds() - 3600;
  return {
    icaoId: 'KJFK',
    name: 'New York/JF Kennedy Intl',
    lat: 40.6392,
    lon: -73.7639,
    rawTAF: 'TAF KJFK 281720Z 2818/2924 27018G26KT P6SM BKN035',
    issueTime: new Date((from - 600) * 1000).toISOString(),
    validTimeFrom: from,
    validTimeTo: from + 30 * 3600,
    fcsts: [
      {
        timeFrom: from,
        timeTo: from + 30 * 3600,
        fcstChange: null,
        wdir: 270,
        wspd: 18,
        wgst: 26,
        visib: '6+',
        clouds: [{ cover: 'BKN', base: 3500 }]
      }
    ]
  };
}

function kjfkMetar(): MetarObservation {
  const obs = nowSeconds() - 1200;
  return {
    icaoId: 'KJFK',
    name: 'New York/JF Kennedy Intl',
    lat: 40.6392,
    lon: -73.7639,
    elev: 4,
    obsTime: obs,
    reportTime: new Date(obs * 1000).toISOString(),
    receiptTime: new Date((obs + 120) * 1000).toISOString(),
    rawOb: 'METAR KJFK 281751Z 27015G24KT 10SM BKN040 08/M02 A2998',
    metarType: 'METAR',
    qcField: 4
  };
}

describe('get_aviation_weather through the MCP dispatch', () => {
  let tempDir: string;
  let client: Client;
  let stationInfo: ReturnType<typeof vi.spyOn>;
  let tafByStation: ReturnType<typeof vi.spyOn>;
  let tafsInBox: ReturnType<typeof vi.spyOn>;
  let metarByStation: ReturnType<typeof vi.spyOn>;
  let pireps: ReturnType<typeof vi.spyOn>;
  let sigmets: ReturnType<typeof vi.spyOn>;
  let gairmets: ReturnType<typeof vi.spyOn>;
  const allSpies = () => [stationInfo, tafByStation, tafsInBox, metarByStation, pireps, sigmets, gairmets];

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-aviation-dispatch-'));
    const proto = AviationWeatherService.prototype;
    stationInfo = vi.spyOn(proto, 'getStationInfo')
      .mockImplementation(async (id: string) => (id === 'KJFK' ? KJFK_INFO : null));
    tafByStation = vi.spyOn(proto, 'getTafByStation').mockImplementation(async () => kjfkTaf());
    tafsInBox = vi.spyOn(proto, 'getTafsInBoundingBox').mockResolvedValue([]);
    metarByStation = vi.spyOn(proto, 'getMetarByStation').mockImplementation(async () => kjfkMetar());
    pireps = vi.spyOn(proto, 'getPirepsInBoundingBox').mockResolvedValue([] as PilotReport[]);
    sigmets = vi.spyOn(proto, 'getSigmets').mockResolvedValue([] as SigmetAdvisory[]);
    gairmets = vi.spyOn(proto, 'getGAirmets').mockResolvedValue([] as GAirmetAdvisory[]);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json'))
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'aviation-weather-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(args: Record<string, unknown>) {
    const result = await client.callTool({ name: 'get_aviation_weather', arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return { result, text: content[0].text };
  }

  function spyLogger() {
    return [
      vi.spyOn(logger, 'debug'),
      vi.spyOn(logger, 'info'),
      vi.spyOn(logger, 'warn'),
      vi.spyOn(logger, 'error')
    ];
  }

  function loggedText(spies: Array<ReturnType<typeof vi.spyOn>>): string {
    return spies
      .flatMap(spy => spy.mock.calls)
      .map(args => JSON.stringify(args, (_key, value: unknown) =>
        value instanceof Error ? { name: value.name, message: value.message, stack: value.stack } : value))
      .join('\n');
  }

  it('tools/list carries the tool with its title, annotations and station parameter', async () => {
    const { tools } = await client.listTools();
    const tool = tools.find(t => t.name === 'get_aviation_weather');
    expect(tool).toBeDefined();
    expect(tool?.title).toBe('Aviation Weather');
    expect(tool?.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    const properties = tool?.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(properties.station).toMatchObject({ type: 'string', minLength: 4, maxLength: 4 });
    expect(tool?.inputSchema.required ?? []).toEqual([]);
  });

  it('station KJFK returns the four sections and no isError', async () => {
    const { result, text } = await call({ station: 'KJFK' });

    // Positive control: the factory instance reached the stubs, once per request the handler makes.
    expect(stationInfo).toHaveBeenCalledTimes(1);
    expect(stationInfo).toHaveBeenCalledWith('KJFK');
    expect(tafByStation).toHaveBeenCalledTimes(1);
    expect(tafsInBox).not.toHaveBeenCalled();
    expect(metarByStation).toHaveBeenCalledTimes(1);
    expect(pireps).toHaveBeenCalledTimes(1);
    expect(sigmets).toHaveBeenCalledTimes(1);
    expect(gairmets).toHaveBeenCalledTimes(3);

    expect(Object.hasOwn(result, 'isError')).toBe(false);
    expect(text).toContain('## Hazards at this point');
    expect(text).toContain('## TAF — New York/JF Kennedy Intl (KJFK)');
    expect(text).toContain('## Latest METAR — KJFK');
    expect(text).toContain('## Pilot reports (PIREPs)');
  });

  it('a malformed station is refused with isError and no request', async () => {
    const logSpies = spyLogger();
    const { result, text } = await call({ station: MALFORMED_STATION });

    expect(result.isError).toBe(true);
    expect(text).toContain('Invalid station');
    for (const spy of allSpies()) {
      expect(spy).not.toHaveBeenCalled();
    }
    // Positive control: the dispatch catch logged, so the sentinel check below read something.
    expect(logSpies[3]).toHaveBeenCalled();
    expect(loggedText(logSpies)).not.toContain(MALFORMED_STATION);
  });

  it('an unknown station is refused with isError and named in the reply, never in the log', async () => {
    const logSpies = spyLogger();
    const { result, text } = await call({ station: UNKNOWN_STATION });

    expect(stationInfo).toHaveBeenCalledTimes(1);
    expect(stationInfo).toHaveBeenCalledWith(UNKNOWN_STATION);
    for (const spy of [tafByStation, tafsInBox, metarByStation, pireps, sigmets, gairmets]) {
      expect(spy).not.toHaveBeenCalled();
    }
    expect(result.isError).toBe(true);
    expect(text).toContain(UNKNOWN_STATION);
    expect(logSpies[3]).toHaveBeenCalled();
    expect(loggedText(logSpies)).not.toContain(UNKNOWN_STATION);
  });

  it.each([['empty args', {}], ['an empty station', { station: '' }]])(
    'no station and no location is refused with isError and names station (%s)',
    async (_label, args) => {
      const { result, text } = await call(args);

      expect(result.isError).toBe(true);
      expect(text).toContain('station="KJFK"');
      for (const spy of allSpies()) {
        expect(spy).not.toHaveBeenCalled();
      }
    }
  );
});
