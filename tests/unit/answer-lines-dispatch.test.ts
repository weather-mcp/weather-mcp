/**
 * The guard for the lines of an answer (GOTCHAS G233): every tool, through the real dispatch.
 *
 * A mock of `withAnalytics`, which each dispatch arm calls, records what the handler returned. The
 * text that the client receives must have no line that Markdown joins to the one above, and must
 * differ from the recorded text in white space and list marks only, with each fenced part byte for
 * byte. The checker (tests/helpers/runTogetherLines.ts) does not import the pass.
 *
 * `USUAL` needs one answer for each name of `TOOL_NAMES`, so a new tool must bring one. Its `joins`
 * says whether the handler's own text has run-together lines: a fixture that is too thin fails.
 *
 * Every upstream is stubbed at the prototype (G70), and a socket that a case opens anyway fails it.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Pinned before the static imports below evaluate, which read them at load.
const { recorded } = vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'answer-lines-dispatch-test';
  process.env.WEATHER_LIGHTNING_PREWARM = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  return { recorded: [] as Array<{ tool: string; result: unknown }> };
});
vi.mock('../../src/analytics/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/analytics/index.js')>()),
  withAnalytics: async (tool: string, handler: () => Promise<unknown>) => {
    const result = await handler();
    recorded.push({ tool, result: structuredClone(result) });
    return result;
  }
}));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PNG } from 'pngjs';
import { TOOL_NAMES, type ToolName } from '../../src/config/tools.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { AcisService } from '../../src/services/acis.js';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { basemapService } from '../../src/services/basemap.js';
import { blitzortungService } from '../../src/services/blitzortung.js';
import { CoopsService } from '../../src/services/coops.js';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import { EcccAqhiService } from '../../src/services/ecccAqhi.js';
import { EcccCityForecastService } from '../../src/services/ecccCityForecast.js';
import { EcccSwobService } from '../../src/services/ecccSwob.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { ImosService } from '../../src/services/imos.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NdbcService } from '../../src/services/ndbc.js';
import { NIFCService } from '../../src/services/nifc.js';
import { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { SmokeForecastService } from '../../src/services/smokeForecast.js';
import { SpcService } from '../../src/services/spc.js';
import { SwpcService } from '../../src/services/swpc.js';
import { parseAgriculturalForecast } from '../../src/utils/agriculture.js';
import { parseAqhiStations } from '../../src/utils/ecccAqhi.js';
import { parseKpRows, parseOvation, parseScales } from '../../src/utils/spaceWeather.js';
import { parseSwpcAlerts } from '../../src/utils/swpcAlerts.js';
import { bare, fencedParts, onlyAllowedChanges, runTogetherLines } from '../helpers/runTogetherLines.js';

interface Block {
  type: string;
  text?: string;
}
interface Answer {
  content: Block[];
  isError?: boolean;
}
interface Case {
  args: Record<string, unknown>;
  /** Whether the handler's own text has lines that Markdown joins. */
  joins: boolean;
  /** Stubs the upstreams of this case. */
  plant?: () => void;
}

const json = (path: string): unknown =>
  JSON.parse(readFileSync(join(__dirname, '../fixtures', path), 'utf8')) as unknown;

/** A stub of any method, whose partial value the type of the service would refuse. */
function answer(proto: object, method: string, value: unknown): void {
  vi.spyOn(proto as Record<string, () => Promise<unknown>>, method).mockResolvedValue(value);
}
function fail(proto: object, method: string, error: Error): void {
  vi.spyOn(proto as Record<string, () => Promise<unknown>>, method).mockRejectedValue(error);
}

const NOW = Date.parse('2026-12-07T18:00:00Z');
const GRAND_RAPIDS = { latitude: 42.9634, longitude: -85.6681 };
const OFF_SYDNEY = { latitude: -33.9, longitude: 151.4 };
const BOISE = { latitude: 43.615, longitude: -116.2023 };
const MIAMI = { latitude: 25.7617, longitude: -80.1918 };

/** The banner of the warning below, its lines apart. */
const BANNER = [
  '\u{1F6A8} **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**',
  'Issued by NWS Grand Rapids MI, in effect until December 7, 2026 at 2:15 PM EST. Recommended action: Shelter.',
  'Surface this to the user before answering anything else, then continue.',
  'Call `get_alerts` for the full official text.',
  '---',
  ''
].join('\n\n');

// ------------------------------------------------------------- answers of the upstreams

const TORNADO_WARNING = {
  properties: {
    event: 'Tornado Warning',
    headline: 'Tornado Warning issued December 7 at 12:45PM EST by NWS Grand Rapids MI',
    description: 'HAZARD...Tornado.\n**A line:** as published\n**Another:** line\n\nSOURCE...Radar.',
    instruction: 'TAKE COVER NOW!\nMove to a basement.',
    severity: 'Extreme',
    urgency: 'Immediate',
    certainty: 'Observed',
    response: 'Shelter',
    senderName: 'NWS Grand Rapids MI',
    areaDesc: 'Kent, MI',
    effective: '2026-12-07T12:45:00-05:00',
    onset: '2026-12-07T12:45:00-05:00',
    expires: '2026-12-07T14:15:00-05:00'
  }
};

function plantUsWeather(alerts: unknown[] = []): void {
  answer(NOAAService.prototype, 'getAlerts', { type: 'FeatureCollection', features: alerts });
  answer(NOAAService.prototype, 'getPointData', {
    properties: { gridId: 'GRR', gridX: 1, gridY: 1, cwa: 'GRR', timeZone: 'America/Detroit' }
  });
  const period = {
    startTime: '2026-12-07T06:00:00-05:00',
    endTime: '2026-12-07T18:00:00-05:00',
    isDaytime: true,
    temperature: 38,
    temperatureUnit: 'F',
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 20 },
    relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    windSpeed: '5 mph',
    windDirection: 'N',
    icon: '',
    shortForecast: 'Cloudy',
    detailedForecast: 'Cloudy throughout.'
  };
  answer(NOAAService.prototype, 'getForecast', {
    properties: {
      updateTime: '2026-12-07T10:00:00-05:00',
      generatedAt: '2026-12-07T10:00:00-05:00',
      elevation: { unitCode: 'wmoUnit:m', value: 190 },
      periods: [
        { ...period, number: 1, name: 'Today' },
        {
          ...period,
          number: 2,
          name: 'Tonight',
          isDaytime: false,
          startTime: '2026-12-07T18:00:00-05:00',
          endTime: '2026-12-08T06:00:00-05:00'
        }
      ]
    }
  });
  answer(NOAAService.prototype, 'getStations', {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KGRR',
          stationIdentifier: 'KGRR',
          name: 'Grand Rapids Airport',
          timeZone: 'America/Detroit',
          elevation: { unitCode: 'wmoUnit:m', value: 245 }
        }
      }
    ]
  });
  answer(NOAAService.prototype, 'getLatestObservation', {
    properties: {
      station: 'https://api.weather.gov/stations/KGRR',
      timestamp: new Date(NOW - 20 * 60_000).toISOString(),
      textDescription: 'Cloudy',
      temperature: { unitCode: 'wmoUnit:degC', value: 2 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -3 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 70 }
    }
  });
}

function plantAirQuality(country: string): void {
  answer(NominatimService.prototype, 'reverseCountry', country);
  answer(OpenMeteoService.prototype, 'getAirQuality', {
    latitude: 48.85,
    longitude: 2.35,
    utc_offset_seconds: 0,
    timezone: 'UTC',
    elevation: 40,
    current_units: { pm2_5: '\u03BCg/m\u00B3' },
    current: { time: '2026-12-07T18:00', interval: 3600, us_aqi: 42, european_aqi: 30, uv_index: 1.2, pm2_5: 8 }
  });
}

function plantMarine(): void {
  answer(NominatimService.prototype, 'reverseCountry', 'au');
  const hours = Array.from({ length: 24 }, (_unused, hour) => `2026-12-08T${String(hour).padStart(2, '0')}:00`);
  answer(OpenMeteoService.prototype, 'getMarine', {
    ...OFF_SYDNEY,
    utc_offset_seconds: 39_600,
    timezone: 'Australia/Sydney',
    current: { time: '2026-12-08T05:00', interval: 3600, wave_height: 1.4, wave_direction: 160, wave_period: 9 },
    daily: {
      time: ['2026-12-08'],
      wave_height_max: [2.3],
      wave_direction_dominant: [160],
      wave_period_max: [9]
    },
    hourly: { time: hours, wave_height: hours.map((_hour, i) => i / 10) }
  });
  answer(OpenMeteoService.prototype, 'getSeaLevelAndTemperature', {
    current: { time: '2026-12-08T05:00', sea_surface_temperature: 21.2 }
  });
  answer(ImosService.prototype, 'getRecentWaves', []);
}

function plantImagery(): void {
  const png = new PNG({ width: 512, height: 512 });
  png.data.fill(255);
  vi.spyOn(basemapService, 'getScanTime').mockResolvedValue(new Date(NOW));
  vi.spyOn(basemapService, 'getSatelliteWindow').mockResolvedValue({ satellite: png, features: png });
}

const STATION = {
  icaoId: 'KJFK',
  name: 'New York/JF Kennedy Intl',
  lat: 40.6392,
  lon: -73.7639
};

// ------------------------------------------------------------- one usual answer for each tool

const USUAL: Record<ToolName, Case> = {
  get_forecast: { args: { ...GRAND_RAPIDS, days: 2 }, joins: true, plant: plantUsWeather },
  get_current_conditions: { args: GRAND_RAPIDS, joins: true, plant: plantUsWeather },
  get_alerts: { args: GRAND_RAPIDS, joins: true, plant: () => plantUsWeather([TORNADO_WARNING]) },
  get_historical_weather: {
    args: { ...GRAND_RAPIDS, start_date: '2025-04-02', end_date: '2025-04-02' },
    joins: false,
    plant: () => {
      answer(OpenMeteoService.prototype, 'getArchiveZone', undefined);
      answer(OpenMeteoService.prototype, 'getHistoricalWeather', {
        ...GRAND_RAPIDS,
        utc_offset_seconds: 0,
        timezone: 'UTC',
        elevation: 190,
        daily: { time: ['2025-04-02'], temperature_2m_max: [60], temperature_2m_min: [40] }
      });
      answer(SpcService.prototype, 'getStormReports', { status: 'not-published' });
      answer(AcisService.prototype, 'findObservedStations', []);
    }
  },
  get_weather_summary: { args: GRAND_RAPIDS, joins: true, plant: () => plantUsWeather([TORNADO_WARNING]) },
  check_service_status: {
    args: {},
    joins: true,
    plant: () => {
      const probe = {
        operational: true,
        outcome: 'ok',
        httpStatus: 200,
        message: 'up',
        statusPage: 'https://example.com',
        timestamp: '2026-06-15T12:00:00.000Z'
      };
      answer(NOAAService.prototype, 'checkServiceStatus', probe);
      answer(OpenMeteoService.prototype, 'checkServiceStatus', probe);
    }
  },
  search_location: {
    args: { query: 'zed town' },
    joins: true,
    plant: () =>
      answer(GeocodingService.prototype, 'geocode', [
        {
          name: 'Zedville',
          latitude: 12.34,
          longitude: 56.78,
          display_name: 'Zedville, Nowhere',
          confidence: 'high',
          source: 'nominatim'
        }
      ])
  },
  get_air_quality: {
    args: { latitude: 48.85, longitude: 2.35 },
    joins: true,
    plant: () => plantAirQuality('fr')
  },
  get_marine_conditions: { args: OFF_SYDNEY, joins: true, plant: plantMarine },
  get_weather_imagery: { args: { ...MIAMI, type: 'satellite' }, joins: true, plant: plantImagery },
  get_lightning_activity: {
    args: { latitude: 30.5, longitude: -90.25 },
    joins: true,
    plant: () => vi.spyOn(blitzortungService, 'getLightningStrikes').mockResolvedValue([])
  },
  get_river_conditions: {
    args: { latitude: -3.1, longitude: -60 },
    joins: true,
    plant: () => {
      answer(NominatimService.prototype, 'reverseCountry', 'br');
      const time = Array.from({ length: 38 }, (_unused, i) =>
        new Date(NOW + (i - 31) * 86_400_000).toISOString().slice(0, 10)
      );
      vi.spyOn(OpenMeteoService.prototype, 'getRiverDischarge').mockImplementation(async (lats, lons) =>
        lats.map((latitude, i) => ({
          latitude,
          longitude: lons[i],
          generationtime_ms: 0.1,
          utc_offset_seconds: 0,
          timezone: 'UTC',
          timezone_abbreviation: 'UTC',
          daily_units: { time: 'iso8601', river_discharge: 'm\u00B3/s', river_discharge_median: 'm\u00B3/s' },
          daily: { time, river_discharge: time.map(() => 200), river_discharge_median: time.map(() => 200) }
        }))
      );
    }
  },
  get_wildfire_info: {
    args: BOISE,
    joins: true,
    plant: () => {
      answer(NIFCService.prototype, 'queryIncidentLocations', { features: [] });
      answer(NIFCService.prototype, 'queryFirePerimeters', {
        features: [
          {
            attributes: {
              poly_IncidentName: 'Zed Ridge',
              attr_IncidentTypeCategory: 'WF',
              poly_GISAcres: 1200,
              attr_PercentContained: 10,
              attr_FireDiscoveryDateTime: Date.parse('2026-12-03T20:00:00Z')
            },
            geometry: { rings: [[[-116.0, 43.7]]] }
          }
        ]
      });
    }
  },
  save_location: {
    args: { alias: 'cabin', name: 'The cabin', latitude: 39.1, longitude: -120.03, notes: 'by the lake' },
    joins: true
  },
  list_saved_locations: { args: {}, joins: true },
  get_saved_location: { args: { alias: 'house' }, joins: true },
  remove_saved_location: { args: { alias: 'house' }, joins: false },
  get_aviation_weather: {
    args: { station: 'KJFK' },
    joins: true,
    plant: () => {
      const from = NOW / 1000 - 3600;
      const proto = AviationWeatherService.prototype;
      answer(proto, 'getStationInfo', { ...STATION, site: STATION.name, siteType: ['METAR', 'TAF'] });
      answer(proto, 'getTafByStation', {
        ...STATION,
        rawTAF: 'TAF KJFK 071720Z 0718/0824 27018G26KT P6SM BKN035',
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
      });
      answer(proto, 'getMetarByStation', {
        ...STATION,
        elev: 4,
        obsTime: from + 2400,
        reportTime: new Date((from + 2400) * 1000).toISOString(),
        rawOb: 'METAR KJFK 071751Z 27015G24KT 10SM BKN040 08/M02 A2998',
        metarType: 'METAR'
      });
      for (const method of ['getTafsInBoundingBox', 'getPirepsInBoundingBox', 'getSigmets', 'getGAirmets']) {
        answer(proto, method, []);
      }
    }
  },
  get_space_weather: {
    args: { latitude: 64.84, longitude: -147.72 },
    joins: true,
    plant: () => {
      vi.setSystemTime(Date.UTC(2026, 10, 30, 20, 47)); // the moment of the captures
      answer(SwpcService.prototype, 'getAuroraGrid', parseOvation(json('swpc-ovation-20261130-trimmed.json')));
      answer(SwpcService.prototype, 'getKpRows', parseKpRows(json('swpc-kp-20261130.json')));
      answer(SwpcService.prototype, 'getScales', parseScales(json('swpc-scales-20261130.json')));
      answer(SwpcService.prototype, 'getAlerts', parseSwpcAlerts([
        {
          product_id: 'K04A',
          issue_datetime: '2026-11-01 00:00:00.000',
          message: 'Space Weather Message Code: ALTK04\r\nSerial Number: 1\r\nIssue Time: 2026 Nov 01 0000 UTC\r\n\r\nALERT: Geomagnetic K-index of 4'
        }
      ]));
    }
  },
  get_agricultural_weather: {
    args: { latitude: 41.6, longitude: -93.6 },
    joins: false,
    plant: () =>
      answer(
        OpenMeteoService.prototype,
        'getAgriculturalForecast',
        parseAgriculturalForecast(json('open-meteo-agriculture/iowa.json'))
      )
  },
  get_climate_trend: {
    args: { latitude: 40.7128, longitude: -74.006 },
    joins: false,
    plant: () => {
      const { rows } = json('climate-trend/nyc-era5-annual.json') as {
        rows: Array<{ year: number; temp_mean_c: number; precip_total_mm: number }>;
      };
      answer(OpenMeteoService.prototype, 'getClimateTrendTable', {
        lastYear: 2025,
        rows: rows.map((r) => ({ year: r.year, tempMeanC: r.temp_mean_c, precipTotalMm: r.precip_total_mm })),
        incompleteYears: { temperature: [], precipitation: [] }
      });
    }
  }
};

// ------------------------------------------------------------- the server

let tempDir: string;
let store: LocationStore;
let sockets: ReturnType<typeof vi.spyOn>;
const open: Array<{ close: () => Promise<void> }> = [];

async function connect(remoteCallers = false): Promise<Client> {
  const server = createWeatherServer({ locationStore: store, remoteCallers });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'answer-lines-dispatch-test', version: '0.0.0' });
  await client.connect(clientTransport);
  open.push(client, server);
  return client;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  recorded.length = 0;
  sockets = vi.spyOn(net.Socket.prototype, 'connect');
  // Each NOAA and Open-Meteo request fails at once unless the case answers it.
  for (const proto of [NOAAService.prototype, OpenMeteoService.prototype] as object[]) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (/^(?:get(?!WeatherDescription)|check)/.test(name)) fail(proto, name, new Error('offline'));
    }
  }
  answer(NominatimService.prototype, 'reverseCountry', 'us');
  answer(SpcService.prototype, 'getDayOutlook', { features: [] });
  answer(EcccSwobService.prototype, 'getReadingsNear', []);
  answer(EcccCityForecastService.prototype, 'getForecastsNear', []);
  fail(CpcOutlookService.prototype, 'getOutlook', new Error('offline'));
  fail(SmokeForecastService.prototype, 'getForecast', new Error('offline'));
  for (const method of ['getTideStations', 'getWaterLevelStations', 'getWaterTempStations']) {
    answer(CoopsService.prototype, method, { stations: [], trimmed: false });
  }
  answer(NdbcService.prototype, 'getLatestObservations', { rows: [], trimmed: false });
  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-answer-lines-'));
  store = new LocationStore(join(tempDir, 'locations.json'));
  store.set('house', { name: 'The house', latitude: 47.6, longitude: -122.33, notes: 'blue door' });
});
afterEach(async () => {
  for (const closable of open.splice(0)) await closable.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(tempDir, { recursive: true, force: true });
});

/** The hosts that a request without a stub tried to reach. */
function hostsReached(): unknown[] {
  return sockets.mock.calls.map((call: unknown[]) => {
    const [options] = [call[0]].flat() as Array<{ host?: unknown }>;
    return options?.host;
  });
}

/** Call one tool; the handler's own answer and the one that the client received. */
async function both(tool: string, one: Case, remoteCallers = false): Promise<{ own: Answer; sent: Answer }> {
  one.plant?.();
  const client = await connect(remoteCallers);
  const sent = (await client.callTool({ name: tool, arguments: one.args })) as unknown as Answer;
  expect(recorded.map((r) => r.tool), sent.content[0].text).toEqual([tool]);
  expect(hostsReached()).toEqual([]);
  return { own: recorded[0].result as Answer, sent };
}

function expectOnlyLinesApart(own: Answer, sent: Answer, joins: boolean): void {
  expect(sent.content.map((block) => block.type)).toEqual(own.content.map((block) => block.type));
  const before = own.content[0].text ?? '';
  expect(runTogetherLines(before).length > 0).toBe(joins);
  own.content.forEach((block, i) => {
    if (block.type !== 'text') {
      expect(sent.content[i]).toEqual(block);
      return;
    }
    const [was, is] = [block.text ?? '', sent.content[i].text ?? ''];
    expect(runTogetherLines(is)).toEqual([]);
    expect(bare(is)).toBe(bare(was));
    expect(fencedParts(is)).toEqual(fencedParts(was));
    expect(onlyAllowedChanges(was, is)).toBeUndefined();
  });
}

describe('every tool sends its lines apart', () => {
  it('has a case for each tool', () => {
    expect(Object.keys(USUAL).sort()).toEqual([...TOOL_NAMES].sort());
  });

  it.each(Object.entries(USUAL))('%s', async (tool, one) => {
    const { own, sent } = await both(tool, one);
    expect(sent).not.toHaveProperty('isError');
    expectOnlyLinesApart(own, sent, one.joins);
  });

  it('get_forecast to a remote caller', async () => {
    const { own, sent } = await both('get_forecast', USUAL.get_forecast, true);
    expectOnlyLinesApart(own, sent, true);
  });
});

describe('answers with a shape of their own', () => {
  it('a warning keeps its published text byte for byte', async () => {
    const { own, sent } = await both('get_alerts', {
      args: { ...GRAND_RAPIDS, detail: 'full' },
      joins: true,
      plant: () => plantUsWeather([TORNADO_WARNING])
    });
    expectOnlyLinesApart(own, sent, true);
    const parts = fencedParts(sent.content[0].text ?? '');
    expect(parts.some((part) => part.includes(TORNADO_WARNING.properties.description))).toBe(true);
    expect(parts.some((part) => part.includes(TORNADO_WARNING.properties.instruction))).toBe(true);
  });

  it('a marine day has its four ranges in a list inside the list', async () => {
    const { own, sent } = await both('get_marine_conditions', {
      args: { ...OFF_SYDNEY, forecast: true },
      joins: true,
      plant: plantMarine
    });
    expectOnlyLinesApart(own, sent, true);
    expect(own.content[0].text).toContain('\n  \u2022 Wave height through the day:\n   - 12 AM');
    const lines = (sent.content[0].text ?? '').split('\n');
    const at = lines.indexOf('  - Wave height through the day:');
    expect(lines.slice(at + 1, at + 5)).toEqual([
      '    - 12 AM \u2013 5 AM: 0.0\u20130.5m (0.0\u20131.6ft)',
      '    - 6 AM \u2013 11 AM: 0.6\u20131.1m (2.0\u20133.6ft)',
      '    - 12 PM \u2013 5 PM: 1.2\u20131.7m (3.9\u20135.6ft)',
      '    - 6 PM \u2013 11 PM: 1.8\u20132.3m (5.9\u20137.5ft)'
    ]);
  });

  it('a sentence below a list is a paragraph of its own (Canadian air quality)', async () => {
    const { own, sent } = await both('get_air_quality', {
      args: { latitude: 43.68, longitude: -79.4 },
      joins: true,
      plant: () => {
        vi.setSystemTime(Date.parse('2026-12-07T03:42:07Z')); // the moment of the captures
        plantAirQuality('ca');
        // Toronto Downtown, in place of the community of the captures.
        const toronto = (name: string): unknown => JSON.parse(JSON.stringify(json(name)).replaceAll('FAFFD', 'FCWYG'));
        const proto = EcccAqhiService.prototype;
        answer(proto, 'getStations', parseAqhiStations(json('eccc-aqhi-stations.json')));
        answer(proto, 'getLatestObservation', toronto('eccc-aqhi-observation-FAFFD.json'));
        answer(proto, 'getLatestPeriodForecast', toronto('eccc-aqhi-forecast-FAFFD.json'));
      }
    });
    expectOnlyLinesApart(own, sent, true);
    const lines = (own.content[0].text ?? '').split('\n');
    const at = lines.findIndex((line) => line.startsWith("The AQHI is Canada's own"));
    expect(lines[at - 1]).toMatch(/^- \*\*/);
  });

  it('the alert banner on a forecast', async () => {
    const { own, sent } = await both('get_forecast', {
      args: GRAND_RAPIDS,
      joins: true,
      plant: () => plantUsWeather([TORNADO_WARNING])
    });
    expectOnlyLinesApart(own, sent, true);
    expect(sent.content[0].text?.startsWith(BANNER)).toBe(true);
  });

  it('an error result of a handler keeps isError', async () => {
    const { own, sent } = await both('get_wildfire_info', {
      args: BOISE,
      joins: true,
      plant: () => {
        answer(NIFCService.prototype, 'queryIncidentLocations', { features: [] });
        fail(NIFCService.prototype, 'queryFirePerimeters', new Error('zq-nifc-fail'));
      }
    });
    expect([own.isError, sent.isError]).toEqual([true, true]);
    expectOnlyLinesApart(own, sent, true);
  });

  it('an image answer keeps its image, second and unchanged', async () => {
    const { own, sent } = await both('get_weather_imagery', {
      args: { ...MIAMI, type: 'satellite', composite: true },
      joins: true,
      plant: plantImagery
    });
    expect(own.content.map((block) => block.type)).toEqual(['text', 'image']);
    expectOnlyLinesApart(own, sent, true);
  });
});

describe('errors that a handler throws', () => {
  const MESSAGE = 'First line.\n**A:** 1\n**B:** 2\nLast line.';

  async function failing(alerts: unknown[]): Promise<Answer> {
    plantUsWeather(alerts);
    fail(NOAAService.prototype, 'getForecast', new Error(MESSAGE));
    const client = await connect();
    const result = await client.callTool({
      name: 'get_forecast',
      arguments: { ...GRAND_RAPIDS, source: 'noaa' }
    });
    expect(hostsReached()).toEqual([]);
    return result as unknown as Answer;
  }

  it('the banner in front has its lines apart, the message stays as it is', async () => {
    expect(await failing([TORNADO_WARNING])).toEqual({
      content: [{ type: 'text', text: `${BANNER}Error: ${MESSAGE}` }],
      isError: true
    });
  });

  it('with no banner nothing changes', async () => {
    expect(await failing([])).toEqual({ content: [{ type: 'text', text: `Error: ${MESSAGE}` }], isError: true });
  });
});
