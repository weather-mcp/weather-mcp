/**
 * An answer names `get_alerts` only when the server has that tool (plan-alerts-tool-off-wording).
 *
 * Every row goes through a handler, with one frozen clock, three times: tool on, off, on again.
 * With the tool on, the line equals the literal of today. With it off, the whole answer is the "on"
 * answer with that one line exchanged, so no warning, banner or not-an-all-clear line can go missing
 * (G96). The third call fails a text that is read once at import. Expected texts are typed here and
 * never imported from the module (G160).
 *
 * The fakes are copied from the files named beside them. Those files are locks, so none is edited.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Pinned before the static imports below evaluate (G61).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-tool-off-wording-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

vi.mock('../../src/handlers/spcOutlookLine.js', () => ({ resolveSpcOutlookLines: vi.fn(async () => '') }));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PRESETS, toolConfig, type ToolName } from '../../src/config/tools.js';
import type { CityForecastDeps } from '../../src/handlers/cityForecastSection.js';
import { criticalAlertBannerFromError } from '../../src/handlers/criticalAlertBanner.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import type { RipCurrentSource } from '../../src/handlers/ripCurrentSection.js';
import { resolveSpcOutlookLines } from '../../src/handlers/spcOutlookLine.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { SERVER_INSTRUCTIONS, serverInstructions } from '../../src/server/prompts.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { SpcService } from '../../src/services/spc.js';
import type { NwsTextProduct, PointsResponse } from '../../src/types/noaa.js';
import { parseCityForecasts } from '../../src/utils/cityForecast.js';
import { logger } from '../../src/utils/logger.js';
import { noaaEmptyForecastError } from '../../src/utils/noaaProductFailure.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';
import { textOf } from '../helpers/toolResult.js';

type Props = Record<string, unknown>;
const none = {} as never;
const ncei = { isAvailable: () => false } as never;

function fixture(path: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8'));
}

/** Switches `get_alerts` off, and no other tool. */
function switchAlertsOff(): { mockRestore: () => void } {
  const real = toolConfig.isEnabled.bind(toolConfig);
  return vi.spyOn(toolConfig, 'isEnabled').mockImplementation((tool) => tool !== 'get_alerts' && real(tool));
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// NOAA answers: critical-alert-test-status.test.ts, forecast-severe-weather-unknown.test.ts and
// noaa-forecast-no-periods.test.ts
// ---------------------------------------------------------------------------

const POINT = { latitude: 37.7749, longitude: -122.4194 };
const NOAA_NOW = '2026-12-17T17:45:00Z';
const ZONE = 'America/Los_Angeles';

const TORNADO: Props = {
  event: 'Tornado Warning',
  severity: 'Extreme',
  urgency: 'Immediate',
  certainty: 'Observed',
  response: 'Shelter',
  status: 'Actual',
  senderName: 'NWS San Francisco CA',
  expires: '2026-12-17T10:15:00-08:00',
};
/** Real, and below the gate. */
const THUNDERSTORM: Props = { ...TORNADO, event: 'Severe Thunderstorm Warning', severity: 'Severe' };
const TSUNAMI_TEST = (fixture('nws-alerts-test-status.json') as { features: Array<{ properties: Props }> })
  .features[0].properties;

const CHANCE_KEYS = [
  'probabilityOfThunder',
  'potentialOf30mphWindGusts',
  'potentialOf40mphWindGusts',
  'potentialOf50mphWindGusts',
  'potentialOf60mphWindGusts',
  'probabilityOfTropicalStormWinds',
  'probabilityOfHurricaneWinds',
];

/** Every chance 0, or a thunder chance with all others empty. */
function gridOf(chances: 'zero' | 'thunder only'): { properties: Props } {
  const at = (value: number): Props => ({ values: [{ validTime: '2026-12-17T18:00:00+00:00/PT3H', value }] });
  const properties: Props = { updateTime: NOAA_NOW, validTimes: `${NOAA_NOW}/P7D` };
  for (const key of CHANCE_KEYS) {
    properties[key] = chances === 'zero' ? at(0) : key === 'probabilityOfThunder' ? at(8) : { values: [] };
  }
  return { properties };
}

function noaaFake(options: { alerts?: Props[]; grid?: 'zero' | 'thunder only' | 'fails'; empty?: true } = {}): NOAAService {
  const forecast = {
    properties: {
      units: 'us',
      generatedAt: NOAA_NOW,
      updateTime: NOAA_NOW,
      validTimes: `${NOAA_NOW}/P7D`,
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      periods: [
        {
          number: 1,
          name: 'Today',
          startTime: '2026-12-17T06:00:00-08:00',
          endTime: '2026-12-17T18:00:00-08:00',
          isDaytime: true,
          temperature: 58,
          temperatureUnit: 'F',
          windSpeed: '5 mph',
          windDirection: 'N',
          shortForecast: 'Sunny',
          detailedForecast: 'Sunny.',
        },
      ],
    },
  };
  const observation = {
    properties: {
      station: 'https://api.weather.gov/stations/KSFO',
      elevation: { unitCode: 'wmoUnit:m', value: 3 },
      timestamp: NOAA_NOW,
      textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degC', value: 14 },
    },
  };
  return {
    getPointData: async () => ({ properties: { gridId: 'MTR', gridX: 1, gridY: 1, timeZone: ZONE } }),
    getForecast: async () => {
      if (options.empty) throw noaaEmptyForecastError();
      return forecast;
    },
    getGridpointData: async () => {
      if (options.grid === undefined) throw new Error('not needed');
      if (options.grid === 'fails') throw new Error('the read failed');
      return gridOf(options.grid);
    },
    getGridpointDataByCoordinates: async () => {
      throw new Error('not needed');
    },
    getStations: async () => ({
      features: [{ properties: { stationIdentifier: 'KSFO', name: 'San Francisco', timeZone: ZONE } }],
    }),
    getCurrentConditions: async () => observation,
    getLatestObservation: async () => observation,
    getAlerts: async () => ({
      type: 'FeatureCollection',
      updated: NOAA_NOW,
      features: (options.alerts ?? []).map((properties) => ({ properties })),
    }),
  } as unknown as NOAAService;
}

async function usForecast(noaa: NOAAService, args: Props = {}): Promise<string> {
  return textOf(await handleGetForecast({ ...POINT, days: 1, ...args }, noaa, none, none, none, ncei, undefined, true));
}

async function usCurrent(noaa: NOAAService): Promise<string> {
  return textOf(await handleGetCurrentConditions({ ...POINT }, noaa, none, ncei, none, none, undefined, undefined, true));
}

const SPC_LINE = '⛈️ **SPC convective outlook:** Enhanced Risk (level 3 of 5), today';

/** What stands above the error when NOAA is forced and its forecast is empty. */
async function emptyNoaaForecast(): Promise<string> {
  vi.mocked(resolveSpcOutlookLines).mockResolvedValueOnce(`${SPC_LINE}\n`);
  try {
    await handleGetForecast(
      { ...POINT, source: 'noaa', include_severe_weather: true },
      noaaFake({ empty: true }), none, none, none, undefined, undefined, undefined, undefined,
      {} as unknown as SpcService
    );
  } catch (error) {
    return criticalAlertBannerFromError(error);
  }
  throw new Error('expected a rejection');
}

// ---------------------------------------------------------------------------
// Open-Meteo answers: forecast-severe-weather-not-noaa.test.ts and forecast-city-forecast.test.ts
// ---------------------------------------------------------------------------

function openMeteoFake(timezone: string, dates: string[]): OpenMeteoService {
  return {
    getForecast: async () => ({
      elevation: 70,
      timezone,
      daily: { time: dates, temperature_2m_max: dates.map(() => 30), temperature_2m_min: dates.map(() => 14) },
    }),
    getWeatherDescription: (code: number) => `WX-${code}`,
  } as unknown as OpenMeteoService;
}

async function tokyoForecast(): Promise<string> {
  return textOf(
    await handleGetForecast(
      { latitude: 35.6762, longitude: 139.6503, include_severe_weather: true },
      none, openMeteoFake('Asia/Tokyo', ['2026-12-21', '2026-12-22']), none, none, ncei
    )
  );
}

async function ottawaForecast(): Promise<string> {
  const places = parseCityForecasts(fixture('eccc-city-forecast/ottawa.json'));
  const city: CityForecastDeps = {
    service: { getForecastsNear: async () => places },
    nominatimService: nominatimWithMock(async () => 'ca').service,
  };
  return textOf(
    await handleGetForecast(
      { latitude: 45.4215, longitude: -75.6972, source: 'openmeteo' },
      none, openMeteoFake('America/Toronto', ['2026-12-21', '2026-12-22']), none, none, ncei,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, city
    )
  );
}

// ---------------------------------------------------------------------------
// Beaches: marine-rip-current.test.ts
// ---------------------------------------------------------------------------

interface Beach {
  latitude: number;
  longitude: number;
  office: string;
  zone: string;
  text: string;
}
/** With an NWS headline. */
const MIAMI: Beach = { latitude: 25.7907, longitude: -80.13, office: 'MFL', zone: 'FLZ173', text: 'mfl' };
/** Without one. */
const TAMPA_BAY: Beach = { latitude: 27.7, longitude: -82.74, office: 'TBW', zone: 'FLZ050', text: 'tbw' };

async function beachMarine({ latitude, longitude, office, zone, text }: Beach): Promise<string> {
  const down = async (): Promise<never> => {
    throw new Error('no coverage');
  };
  const source: RipCurrentSource = {
    getPointData: async () =>
      ({
        properties: {
          cwa: office,
          type: 'land',
          gridId: office,
          gridX: 1,
          gridY: 2,
          forecastZone: `https://api.weather.gov/zones/forecast/${zone}`,
          timeZone: 'America/New_York',
        },
      }) as unknown as PointsResponse,
    getLatestTextProduct: async () => ({
      id: text,
      ...(fixture(`nws-surf-zone/${text}.json`) as Omit<NwsTextProduct, 'id'>),
    }),
  };
  const marine = {
    getMarine: async () => ({
      latitude,
      longitude,
      utc_offset_seconds: -18000,
      timezone: 'America/New_York',
      elevation: 0,
      current: { time: '2026-12-21T04:00', interval: 3600, wave_height: 1.4, wave_direction: 160, wave_period: 9 },
    }),
  };
  return textOf(
    await handleGetMarineConditions(
      { latitude, longitude },
      { getStations: down, getGridpointDataByCoordinates: down } as unknown as NOAAService,
      marine as unknown as OpenMeteoService,
      none, none, undefined, undefined, undefined, undefined, undefined, source
    )
  );
}

// ---------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------

const CAVEAT =
  'Low does not mean safe: rip currents can still occur, above all near jetties, piers and reefs. ' +
  'A day not listed does not mean low risk. Check the flags and ask the lifeguards. ';
const NOTHING_TO_SHOW = '*Note: No severe weather probability to show for the next 48 hours. This is not an all-clear. ';
const OTHERS_UNKNOWN =
  '*NWS gives no usable probability here for: wind gusts; tropical storm winds; hurricane-force winds. That means unknown, not zero. ';
const NOT_RETRIEVED =
  '*Note: Severe weather probability data could not be retrieved right now; try again later. This is not an all-clear. ';
const NOT_NOAA =
  '*Severe weather chances (`include_severe_weather`) come only with the official forecast of the National Weather Service (NWS), and this answer does not use it, so none are shown. That is not an all-clear. ';
const ONE_REGION =
  "*One region's forecast, separate from the model forecast above; the two can differ. It is not a warning service: ";
const NO_NOAA_FORECAST =
  '*There is no NOAA forecast to show, so any NWS snow and ice amounts and severe weather chances are not shown either. That is not an all-clear. ';
const IT_IS_A_TEST = 'If you mention this message, say that it is a test. It says nothing about real alerts: ';

interface Row {
  name: string;
  now: string;
  render: () => Promise<string>;
  /** The whole line, or the end of one when upstream words and a date stand before it. */
  on: string;
  off: string;
  /** Text that must be in both answers. */
  keeps: string[];
}

const BANNER_KEEPS = [
  '🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**\n' +
    'Issued by NWS San Francisco CA, in effect until December 17, 2026 at 10:15 AM PST. Recommended action: Shelter.\n' +
    'Surface this to the user before answering anything else, then continue.\n',
];

const ROWS: Row[] = [
  {
    name: 'the banner on a forecast, 1 active alert',
    now: NOAA_NOW,
    render: () => usForecast(noaaFake({ alerts: [TORNADO] })),
    on: 'Call `get_alerts` for the full official text.',
    off: 'Read the full official text at https://www.weather.gov.',
    keeps: BANNER_KEEPS,
  },
  {
    name: 'the banner on a forecast, 3 active alerts',
    now: NOAA_NOW,
    render: () => usForecast(noaaFake({ alerts: [TORNADO, THUNDERSTORM, THUNDERSTORM] })),
    on: 'Call `get_alerts` for the full official text (3 active alerts for this point).',
    off: 'Read the full official text at https://www.weather.gov (3 active alerts for this point).',
    keeps: BANNER_KEEPS,
  },
  {
    name: 'the banner on current conditions',
    now: NOAA_NOW,
    render: () => usCurrent(noaaFake({ alerts: [TORNADO] })),
    on: 'Call `get_alerts` for the full official text.',
    off: 'Read the full official text at https://www.weather.gov.',
    keeps: BANNER_KEEPS,
  },
  {
    name: 'the notice of an NWS test alone',
    now: NOAA_NOW,
    render: () => usForecast(noaaFake({ alerts: [TSUNAMI_TEST] })),
    on: `${IT_IS_A_TEST}call \`get_alerts\` for those.`,
    off: `${IT_IS_A_TEST}see https://www.weather.gov for those.`,
    keeps: ['ℹ️ **TEST, NOT A REAL ALERT: Tsunami Warning**\n'],
  },
  {
    name: 'the notice of an NWS test beside a real alert below the gate',
    now: NOAA_NOW,
    render: () => usForecast(noaaFake({ alerts: [THUNDERSTORM, TSUNAMI_TEST] })),
    on: `${IT_IS_A_TEST}call \`get_alerts\` for those (1 active alert for this point).`,
    off: `${IT_IS_A_TEST}see https://www.weather.gov for those (1 active alert for this point).`,
    keeps: ['ℹ️ **TEST, NOT A REAL ALERT: Tsunami Warning**\n'],
  },
  {
    name: 'severe weather with nothing to show',
    now: NOAA_NOW,
    render: () => usForecast(noaaFake({ grid: 'zero' }), { include_severe_weather: true }),
    on: `${NOTHING_TO_SHOW}See the wind in the forecast above, and call get_alerts for official warnings.*`,
    off: `${NOTHING_TO_SHOW}See the wind in the forecast above, and check https://www.weather.gov for official warnings.*`,
    keeps: [],
  },
  {
    name: 'severe weather with one chance and the others unknown',
    now: NOAA_NOW,
    render: () => usForecast(noaaFake({ grid: 'thunder only' }), { include_severe_weather: true }),
    on: `${OTHERS_UNKNOWN}See the wind in the forecast above, and call get_alerts for official warnings.*`,
    off: `${OTHERS_UNKNOWN}See the wind in the forecast above, and check https://www.weather.gov for official warnings.*`,
    keeps: ['**Thunderstorms:** 8% chance\n'],
  },
  {
    name: 'severe weather after a failed read',
    now: NOAA_NOW,
    render: () => usForecast(noaaFake({ grid: 'fails' }), { include_severe_weather: true }),
    on: `${NOT_RETRIEVED}Call get_alerts for official warnings.*`,
    off: `${NOT_RETRIEVED}Check https://www.weather.gov for official warnings.*`,
    keeps: [],
  },
  {
    name: 'severe weather on a forecast that is not NOAA\'s',
    now: '2026-12-21T12:00:00Z',
    render: tokyoForecast,
    on: `${NOT_NOAA}Call get_alerts for official warnings.*`,
    off: `${NOT_NOAA}Check your national weather service for official warnings.*`,
    keeps: ['**Timezone:** Asia/Tokyo'],
  },
  {
    name: 'an error in place of an empty NOAA forecast',
    now: NOAA_NOW,
    render: emptyNoaaForecast,
    on: `${NO_NOAA_FORECAST}Call get_alerts for official warnings, and see https://www.weather.gov for the NWS forecast.*`,
    off: `${NO_NOAA_FORECAST}Check https://www.weather.gov for official warnings and for the NWS forecast.*`,
    keeps: [`${SPC_LINE}\n\n${NO_NOAA_FORECAST}`],
  },
  {
    name: 'the rip current caveat below a headline',
    now: '2026-12-21T09:05:00Z',
    render: () => beachMarine(MIAMI),
    on: `${CAVEAT}For statements in force use get_alerts.*`,
    off: `${CAVEAT}For statements in force see https://www.weather.gov.*`,
    keeps: ['**NWS headline when issued:** HIGH RIP CURRENT RISK', '**Rip current risk (NWS Miami, FLZ173):** Monday: High.'],
  },
  {
    name: 'the rip current caveat with no headline',
    now: '2026-12-21T09:05:00Z',
    render: () => beachMarine(TAMPA_BAY),
    on: `${CAVEAT}For statements in force use get_alerts.*`,
    off: `${CAVEAT}For statements in force see https://www.weather.gov.*`,
    keeps: ['**Rip current risk (NWS Tampa Bay Ruskin, FLZ050):** Monday: Low.'],
  },
  {
    name: 'the Environment Canada forecast',
    now: '2026-12-21T16:01:30.000Z',
    render: ottawaForecast,
    on: `${ONE_REGION}use get_alerts for warnings.*`,
    off: `${ONE_REGION}see https://weather.gc.ca for warnings.*`,
    keeps: ['## Environment Canada forecast: Ottawa'],
  },
];

describe('an answer names get_alerts only when the server has the tool', () => {
  it.each(ROWS)('$name', async ({ now, render, on, off, keeps }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(now) });

    const first = await render();
    // Exactly once and to the end of its line, or the comparison below is empty (G10).
    expect(first.split(on)).toHaveLength(2);
    expect(first.split('\n').filter((line) => line.endsWith(on))).toHaveLength(1);
    for (const part of keeps) expect(first).toContain(part);

    const spy = switchAlertsOff();
    const second = await render();
    expect(second).toBe(first.replace(on, () => off));
    expect(second).not.toContain('get_alerts');
    for (const part of keeps) expect(second).toContain(part);

    spy.mockRestore();
    expect(await render()).toBe(first);
  });

  it('get_weather_summary: the banner line follows; its closing list of tools stays as it is', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOAA_NOW) });
    const summary = async (): Promise<string> =>
      textOf(
        await handleGetWeatherSummary(
          { ...POINT, include: ['forecast'] }, noaaFake({ alerts: [TORNADO] }), none, ncei, none, none,
          undefined, undefined, undefined, undefined, undefined, undefined, true
        )
      );
    const on = await summary();
    const line = 'Call `get_alerts` for the full official text.';
    expect(on.split(line)).toHaveLength(2);
    switchAlertsOff();
    expect(await summary()).toBe(on.replace(line, () => 'Read the full official text at https://www.weather.gov.'));
  });
});

// ---------------------------------------------------------------------------
// The server instructions
// ---------------------------------------------------------------------------

const INSTRUCTIONS_ON =
  "Weather data from NOAA, Open-Meteo and other public sources. Location: pass a saved alias as location_name, a place name as city_name, or latitude and longitude; you do not need to geocode first. For a general question, call get_weather_summary once rather than several tools. Units follow the server's settings unless a call sets them. For official watches and warnings, call get_alerts and report what it returns, including any note that an area is not covered. A banner on a forecast is not a substitute: its absence does not mean there are no warnings. An answer may list more than one source; a no-warnings line speaks only for its own source.";
const INSTRUCTIONS_OFF =
  "Weather data from NOAA, Open-Meteo and other public sources. Location: pass a saved alias as location_name, a place name as city_name, or latitude and longitude; you do not need to geocode first. For a general question, call get_weather_summary once rather than several tools. Units follow the server's settings unless a call sets them. This server's alerts tool is switched off, so see the national weather service for official watches and warnings. A banner on a forecast is not a substitute: its absence does not mean there are no warnings. An answer may list more than one source; a no-warnings line speaks only for its own source.";
/** Copied from prompts.test.ts. */
const BANNED = /\b(?:check(?:s|ed|ing)?|monitor(?:s|ed|ing)?|guarantee(?:s|d)?|ensure(?:s|d)?)\b/i;

const withoutAlerts = (tools: readonly ToolName[]): ToolName[] => tools.filter((tool) => tool !== 'get_alerts');

describe('the server instructions', () => {
  it('with the tool: the text of today, in every preset', () => {
    expect(SERVER_INSTRUCTIONS).toBe(INSTRUCTIONS_ON);
    expect(Object.keys(PRESETS)).toHaveLength(4);
    for (const tools of Object.values(PRESETS)) expect(serverInstructions(tools)).toBe(INSTRUCTIONS_ON);
  });

  it.each<[string, readonly ToolName[]]>([
    ['the full list without it', withoutAlerts(PRESETS.full)],
    ['an empty list', []],
  ])('without the tool, %s: an official source, within the same limits', (_name, tools) => {
    const text = serverInstructions(tools);
    expect(text).toBe(INSTRUCTIONS_OFF);
    expect(text).not.toContain('get_alerts');
    expect(text).toMatch(/^[\x20-\x7E]*$/);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(700);
    expect(BANNED.test('This server checks for alerts.')).toBe(true);
    expect(text).not.toMatch(BANNED);
  });

  it('the factory sends the text for its own tool list', async () => {
    const sent = async (): Promise<string | undefined> => {
      const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-instructions-'));
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'alerts-tool-off-wording-test', version: '0.0.0' });
      try {
        const server = createWeatherServer({ locationStore: new LocationStore(join(dir, 'locations.json')) });
        await server.connect(serverTransport);
        await client.connect(clientTransport);
        return client.getInstructions();
      } finally {
        await client.close();
        rmSync(dir, { recursive: true, force: true });
      }
    };
    expect(await sent()).toBe(INSTRUCTIONS_ON);
    const tools = toolConfig.getEnabledTools();
    expect(tools).toContain('get_alerts');
    vi.spyOn(toolConfig, 'getEnabledTools').mockReturnValue(withoutAlerts(tools));
    expect(await sent()).toBe(INSTRUCTIONS_OFF);
  });
});

// ---------------------------------------------------------------------------
// The source scan: no other sentence in src/ names the tool
// ---------------------------------------------------------------------------

/** Files that may name the tool in a text, with the exact number of places and the reason. */
const ALLOWED: Record<string, number> = {
  // The two texts chosen by the tool list.
  'utils/alertsToolPointer.ts': 8,
  // One in the instructions (chosen by the tool list), six in prompts that are hidden with the tool off.
  'server/prompts.ts': 7,
  // The closing line of get_weather_summary: a list of tools, and no pointer to a warning.
  'handlers/weatherSummaryHandler.ts': 1,
  // The example calls after save_location: the same.
  'handlers/savedLocationsHandler.ts': 1,
};

/**
 * Every place that names the tool, outside block comments, whole `//` lines and three forms that are
 * code: a string that is only the name in single quotes, a definition key, and `TOOL_METADATA.get_alerts`.
 * A bare name in backticks counts. A comment after code on a line counts too, which is a false alarm on
 * the safe side. Not seen: the name in single quotes on an inner line of a template string of several lines.
 */
function placesNaming(source: string): Array<{ line: number; text: string }> {
  const places: Array<{ line: number; text: string }> = [];
  let inComment = false;
  source.split(/\r?\n/).forEach((text, index) => {
    let code = text;
    if (inComment || /^[ \t]*\/\*/.test(text)) {
      const end = text.indexOf('*/');
      inComment = end === -1;
      if (inComment) return;
      code = text.slice(end + 2);
    }
    if (/^[ \t]*\/\//.test(code)) return;
    const rest = code
      .replace(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'/g, (literal) => (literal === "'get_alerts'" ? '' : literal))
      .replace(/^[ \t]*get_alerts:/, '')
      .replaceAll('TOOL_METADATA.get_alerts', '');
    for (let i = 1; i < rest.split('get_alerts').length; i++) places.push({ line: index + 1, text: text.trim() });
  });
  return places;
}

describe('a sentence that names get_alerts stands only where the tool list is read', () => {
  it('control: the scan counts a text and not code or a comment', () => {
    for (const text of ["'Call `get_alerts` for the text'", "'use get_alerts for warnings'", '`${a} get_alerts(${b})`', '`get_alerts`']) {
      expect(placesNaming(`const a = ${text};`), text).toHaveLength(1);
    }
    for (const line of [
      `output += "Call 'get_alerts' for warnings.";`,
      '/* Warnings */ output += "Call get_alerts for warnings.";',
    ]) {
      expect(placesNaming(line), line).toHaveLength(1);
    }
    for (const code of [
      '// use get_alerts',
      '  /** use get_alerts */',
      "call('get_alerts');",
      '  get_alerts: {',
      '...TOOL_METADATA.get_alerts,',
      "/* get_alerts */ call('get_alerts');",
    ]) {
      expect(placesNaming(code), code).toEqual([]);
    }
  });

  it.each([['LF', '\n'], ['CRLF', '\r\n']])('control: the line number is right below a long comment, %s', (_name, end) => {
    const source = ['', '/**', ' * get_alerts', '', ' * get_alerts', ' */', "const a = 'use get_alerts';", ''].join(end);
    expect(placesNaming(source)).toEqual([{ line: 7, text: "const a = 'use get_alerts';" }]);
  });

  it('src/ holds exactly the known places', () => {
    const root = fileURLToPath(new URL('../../src/', import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => file.endsWith('.ts'));
    const found = new Map(files.map((file) => [file, placesNaming(readFileSync(join(root, file), 'utf8'))]));
    for (const file of Object.keys(ALLOWED)) expect([...found.keys()]).toContain(file);
    const wrong = [...found]
      .filter(([file, places]) => places.length !== (ALLOWED[file] ?? 0))
      .map(([file, places]) => {
        const lines = places.map(({ line, text }) => `\n  src/${file}:${line}: ${text}`).join('');
        return `src/${file}: ${places.length} places, ${ALLOWED[file] ?? 0} allowed.${lines}`;
      });
    expect(wrong, 'A text that sends the reader to get_alerts must come from alertsToolPointer (src/utils/alertsToolPointer.ts)').toEqual([]);
  });
});
