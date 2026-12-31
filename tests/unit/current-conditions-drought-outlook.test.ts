/**
 * NOAA's drought outlook line in `get_current_conditions`, through `handleGetCurrentConditions` on every
 * path and through the real MCP dispatch. It stands after the county's line and one empty line, in the one
 * suffix of the fire-weather section, so a report with it equals the report without it plus that text (G96).
 *
 * The clock is two days after the newest map of the Cook County fixture, so the outlook maps are the ones
 * of November 2026.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AxiosAdapter } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { CpcDroughtOutlookService, type DroughtOutlookSource } from '../../src/services/cpcDroughtOutlook.js';
import { EcccSwobService } from '../../src/services/ecccSwob.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { SnotelService } from '../../src/services/snotel.js';
import { UsdmService } from '../../src/services/usdm.js';
import type { MonthlyDroughtOutlook, SeasonalDroughtOutlook } from '../../src/utils/cpcDroughtOutlook.js';
import { parseUsdmCountyRows } from '../../src/utils/droughtMonitor.js';
import { logger } from '../../src/utils/logger.js';

const CHICAGO = { latitude: 41.8781, longitude: -87.6298 };
const NOW = Date.UTC(2026, 10, 26, 12);
const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const COOK_ROWS = parseUsdmCountyRows(fixture('usdm-county-17031.json'));

const COUNTY_LINE =
  '\u{1F3DC}️ **Drought (US Drought Monitor, map of 2026-11-24):** Cook County, IL — 44% of the county in D1 Moderate Drought, 98% at least abnormally dry (D0). Drought area (D1–D4) up from 0% four weeks earlier.';
const OUTLOOK_LINE =
  '**Drought outlook (NOAA Climate Prediction Center, at this point, not the whole county):** Forecast for November 2026: drought unchanged (issued 2026-10-31). Forecast through 2027-02-28: drought improves (issued 2026-11-19).';

const MONTH: MonthlyDroughtOutlook = { kind: 'area', word: 'Persistence', issued: '2026-10-31', validTo: '2026-11-30', month: 'November', year: 2026 };
const SEASON: SeasonalDroughtOutlook = { kind: 'area', word: 'Improvement', issued: '2026-11-19', validTo: '2027-02-28' };
const sourceOf = (monthly: MonthlyDroughtOutlook | Error = MONTH, seasonal: SeasonalDroughtOutlook | Error = SEASON) => ({
  getMonthly: vi.fn<DroughtOutlookSource['getMonthly']>(async () => { if (monthly instanceof Error) throw monthly; return monthly; }),
  getSeasonal: vi.fn<DroughtOutlookSource['getSeasonal']>(async () => { if (seasonal instanceof Error) throw seasonal; return seasonal; })
});
const county = (fips: string | null = '17031', rows: () => Promise<typeof COOK_ROWS> = async () => COOK_ROWS) => ({
  getCountyFips: vi.fn<UsdmService['getCountyFips']>(async () => fips),
  getCountyRows: vi.fn(rows)
});

const metres = (value: number) => ({ unitCode: 'wmoUnit:m', value });
const STATION = 'https://api.weather.gov/stations/KMDW';
const noaaFake = (covered = true) => ({
  getStations: async () => {
    if (!covered) throw new DataNotFoundError('NOAA', 'Unable to provide data for requested point');
    return { features: [{ properties: { '@id': STATION, stationIdentifier: 'KMDW', name: 'Chicago Midway', timeZone: 'America/Chicago', elevation: metres(190) } }] };
  },
  getLatestObservation: async () => ({
    properties: {
      station: STATION,
      timestamp: new Date(NOW - 30 * 60_000).toISOString(),
      textDescription: 'Clear',
      elevation: metres(190),
      temperature: { unitCode: 'wmoUnit:degC', value: 20 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 }
    }
  }),
  getGridpointDataByCoordinates: async () => ({
    properties: { mixingHeight: { uom: 'wmoUnit:m', values: [{ validTime: '2026-11-26T11:00:00+00:00/PT3H', value: 700 }] } }
  })
});
const modelAnswer = () => ({
  latitude: 41.88, longitude: -87.63, utc_offset_seconds: -21600, timezone: 'America/Chicago', timezone_abbreviation: 'CST', elevation: 180,
  current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°F' },
  current: {
    time: '2026-11-26T06:00', interval: 900, temperature_2m: 60, relative_humidity_2m: 55, apparent_temperature: 60, dew_point_2m: 50,
    is_day: 1, precipitation: 0, rain: 0, showers: 0, snowfall: 0, weather_code: 3, cloud_cover: 40, pressure_msl: 1012,
    wind_speed_10m: 10, wind_direction_10m: 200, wind_gusts_10m: 10
  },
  daily: { time: ['2026-11-26'], temperature_2m_max: [65], temperature_2m_min: [55] }
});
const metar = () => ({
  icaoId: 'KMDW', name: 'Chicago Midway Intl', lat: 41.79, lon: -87.75, elev: 186, obsTime: Math.round((NOW - 20 * 60_000) / 1000),
  reportTime: new Date(NOW).toISOString(), receiptTime: new Date(NOW).toISOString(),
  rawOb: 'METAR KMDW 261140Z 19006KT 10SM FEW250 20/10 A3000', metarType: 'METAR', qcField: 0,
  temp: 20, dewp: 10, wdir: 190, wspd: 6, altim: 1015, slp: 1016, visib: 10, clouds: [{ cover: 'FEW', base: 25000 }], fltCat: 'VFR'
});

interface Options {
  usdm?: object;
  outlook?: DroughtOutlookSource;
  covered?: boolean;
  stations?: object[];
}
async function render(args: Record<string, unknown>, { usdm, outlook, covered, stations = [metar()] }: Options): Promise<string> {
  const result = await handleGetCurrentConditions(
    { ...CHICAGO, ...args },
    noaaFake(covered) as never,
    { getCurrentConditions: async () => modelAnswer(), getWeatherDescription: (code: number) => `TESTWX-${code}` } as never,
    { isAvailable: () => false } as never,
    {} as never,
    {} as never,
    undefined,
    { getMetarsInBoundingBox: async () => stations } as never,
    undefined,
    usdm as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    outlook
  );
  return result.content.map((block) => block.text).join('\n');
}

let warn: MockInstance;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const FIRE = { include_fire_weather: true };
const PATHS: Array<[string, Record<string, unknown>, Options]> = [
  ['NOAA', FIRE, {}],
  ['Open-Meteo', { ...FIRE, source: 'openmeteo' }, {}],
  ['METAR', { ...FIRE, source: 'metar' }, {}],
  ['NOAA, answered by Open-Meteo', FIRE, { covered: false }],
  ['METAR with no station', { ...FIRE, source: 'metar' }, { stations: [] }]
];

describe.each(PATHS)('on the path %s', (_name, args, options) => {
  it('the line follows the county line and one empty line, and changes nothing else', async () => {
    const outlook = sourceOf();
    const text = await render(args, { ...options, usdm: county(), outlook });
    expect(text).toContain(`\n${COUNTY_LINE}\n\n${OUTLOOK_LINE}\n`);
    expect(text.replace(`\n\n${OUTLOOK_LINE}`, '')).toBe(await render(args, { ...options, usdm: county() }));
    expect(outlook.getMonthly.mock.calls).toEqual([[41.8781, -87.6298]]);
    expect(outlook.getSeasonal.mock.calls).toEqual([[41.8781, -87.6298]]);
  });

  it('it stands alone when the Drought Monitor request fails', async () => {
    const failing = async (): Promise<never> => { throw new Error('down'); };
    const text = await render(args, { ...options, usdm: county('17031', failing), outlook: sourceOf() });
    const none = await render(args, { ...options, usdm: county('17031', failing) });
    expect(text).toContain(`\n${OUTLOOK_LINE}\n`);
    expect(text).not.toContain('US Drought Monitor');
    // The answer with no station has a heading only when there is a line.
    if (options.stations) expect(none).not.toContain('## Fire Weather');
    else expect(text.replace(`\n${OUTLOOK_LINE}\n`, '')).toBe(none);
  });

  it.each<[string, MonthlyDroughtOutlook | Error, SeasonalDroughtOutlook | Error]>([
    ['two gaps', { kind: 'gap' }, { kind: 'gap' }],
    ['two maps that say No drought', { ...MONTH, word: 'No_Drought' } as MonthlyDroughtOutlook, { ...SEASON, word: 'No_Drought' } as SeasonalDroughtOutlook],
    ['two failures', new Error('a'), new Error('b')]
  ])('%s: byte for byte the answer without the source', async (_case, monthly, seasonal) => {
    const outlook = sourceOf(monthly, seasonal);
    expect(await render(args, { ...options, usdm: county(), outlook })).toBe(await render(args, { ...options, usdm: county() }));
    expect(outlook.getSeasonal).toHaveBeenCalledTimes(1);
  });

  it('no US county: the same answer, and no map is asked for', async () => {
    const outlook = sourceOf();
    expect(await render(args, { ...options, usdm: county(null), outlook })).toBe(await render(args, { ...options, usdm: county(null) }));
    expect(outlook.getMonthly).not.toHaveBeenCalled();
  });

  it.each([{}, { include_fire_weather: false }])('without the flag (%o) nothing is asked and nothing changes', async (flag) => {
    const rest = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'include_fire_weather'));
    const usdm = county();
    const outlook = sourceOf();
    expect(await render({ ...rest, ...flag }, { ...options, usdm, outlook })).toBe(await render({ ...rest, ...flag }, { ...options }));
    expect(usdm.getCountyFips).not.toHaveBeenCalled();
    expect(outlook.getMonthly).not.toHaveBeenCalled();
    expect(outlook.getSeasonal).not.toHaveBeenCalled();
  });
});

describe('with the real county service', () => {
  type WithAdapter = { defaults: { adapter: AxiosAdapter } };
  /** The Census and the Drought Monitor, answering with `census` and the Cook County figures. */
  function realUsdm(census: string): { service: UsdmService; hosts: string[] } {
    const hosts: string[] = [];
    const service = new UsdmService();
    const clients = service as unknown as { censusClient: WithAdapter; usdmClient: WithAdapter };
    const adapterFor = (host: string, data: string): AxiosAdapter => async (config) => {
      hosts.push(host);
      return { data, status: 200, statusText: 'OK', headers: {}, config };
    };
    clients.censusClient.defaults.adapter = adapterFor('census', census);
    clients.usdmClient.defaults.adapter = adapterFor('usdm', fixture('usdm-county-17031.json'));
    return { service, hosts };
  }

  it('both lines share one county request', async () => {
    const { service, hosts } = realUsdm(fixture('census-geographies-chicago.json'));
    expect(await render(FIRE, { usdm: service, outlook: sourceOf() })).toContain(`${COUNTY_LINE}\n\n${OUTLOOK_LINE}`);
    expect(hosts).toEqual(['census', 'usdm']);
  });

  it('a Census answer that cannot be read: one request, one warning, no map request', async () => {
    const { service, hosts } = realUsdm('{"result":');
    const outlook = sourceOf();
    const text = await render(FIRE, { usdm: service, outlook });
    expect(text).not.toContain('Drought');
    expect(hosts).toEqual(['census']);
    expect(outlook.getMonthly).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe('US Drought Monitor lookup failed; omitting the drought line');
  });
});

describe('through the dispatch', () => {
  let tempDir: string;
  let client: Client;
  let getMonthly: MockInstance;
  let getSeasonal: MockInstance;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-drought-outlook-'));
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockImplementation(async () => modelAnswer() as never);
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    vi.spyOn(SnotelService.prototype, 'getStations').mockResolvedValue({ stations: [], trimmed: false, skippedRows: 0 });
    vi.spyOn(EcccSwobService.prototype, 'getReadingsNear').mockResolvedValue([]);
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('us');
    vi.spyOn(UsdmService.prototype, 'getCountyFips').mockResolvedValue('17031');
    vi.spyOn(UsdmService.prototype, 'getCountyRows').mockResolvedValue(COOK_ROWS);
    getMonthly = vi.spyOn(CpcDroughtOutlookService.prototype, 'getMonthly').mockResolvedValue(MONTH);
    getSeasonal = vi.spyOn(CpcDroughtOutlookService.prototype, 'getSeasonal').mockResolvedValue(SEASON);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'drought-outlook-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: { ...CHICAGO, ...args } });
    expect(result).not.toHaveProperty('isError');
    return (result.content as Array<{ text: string }>).map((block) => block.text).join('\n');
  }

  it('get_current_conditions shows both lines, with an empty line between them', async () => {
    const text = await call('get_current_conditions', { ...FIRE, source: 'openmeteo' });
    expect(text).toContain(`\n${COUNTY_LINE}\n\n${OUTLOOK_LINE}\n`);
    expect(getMonthly).toHaveBeenCalledTimes(1);
    expect(getSeasonal).toHaveBeenCalledTimes(1);
  });

  it('get_weather_summary asks for neither map', async () => {
    vi.spyOn(NOAAService.prototype, 'getStations').mockImplementation(noaaFake().getStations as never);
    vi.spyOn(NOAAService.prototype, 'getLatestObservation').mockImplementation(noaaFake().getLatestObservation as never);
    const text = await call('get_weather_summary', { include: ['current'] });
    expect(text).toContain('- **Station:** Chicago Midway (KMDW), elevation 623ft');
    expect(text).not.toContain('Drought');
    expect(getMonthly).not.toHaveBeenCalled();
    expect(getSeasonal).not.toHaveBeenCalled();
  });

  it('the parameter names the drought lines, and promises no check', async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'get_current_conditions');
    const parameter = tool?.inputSchema.properties?.include_fire_weather as { description: string; default: boolean };
    expect(parameter.description).toMatch(/ Can add drought lines for a US county\.$/);
    expect(parameter.default).toBe(false);
    expect(parameter.description).not.toMatch(/check|monitor/i);
  });
});
