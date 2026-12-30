/**
 * A text names another tool only while the server has it (plan-missing-tool-texts).
 *
 * Each row of an answer runs with every tool on, with some off, and with every tool on again. On, the
 * sentence is the literal of before. Off, the whole answer is the "on" answer with that one sentence
 * exchanged, so no caution can go missing with it (G96). The third call fails a text read once at import.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Pinned before the static imports below evaluate (G61).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'tool-mention-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PRESETS, TOOL_NAMES, toolConfig, type ToolName } from '../../src/config/tools.js';
import { handleGetAviationWeather } from '../../src/handlers/aviationWeatherHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import {
  handleGetSavedLocation, handleListSavedLocations, handleRemoveSavedLocation, handleSaveLocation,
} from '../../src/handlers/savedLocationsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { SERVER_INSTRUCTIONS, serverInstructions } from '../../src/server/prompts.js';
import { TOOL_DEFINITIONS, createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import { resolveLocation, resolveLocationAsync } from '../../src/utils/locationResolver.js';
import { logger } from '../../src/utils/logger.js';
import { noNearbyStationError } from '../../src/utils/noaaProductFailure.js';
import { formatAuroraSection } from '../../src/utils/spaceWeather.js';
import { namesOnlyTools, toolText, withoutToolsThatAreOff } from '../../src/utils/toolMention.js';
import { placeClock, unfinishedDayNote } from '../../src/utils/unfinishedDay.js';
import { textOf } from '../helpers/toolResult.js';

/** The definitions as the module made them, read before any list is asked for. */
const PRISTINE = JSON.stringify(TOOL_DEFINITIONS);

const none = {} as never;
const ALL: readonly ToolName[] = TOOL_NAMES;
const SAVED: ToolName[] = ['save_location', 'list_saved_locations', 'get_saved_location', 'remove_saved_location'];
const allBut = (...off: ToolName[]): ToolName[] => ALL.filter(tool => !off.includes(tool));

/** The server has these tools and no others. */
function withTools(tools: readonly ToolName[]): void {
  vi.spyOn(toolConfig, 'isEnabled').mockImplementation(tool => tools.includes(tool));
  vi.spyOn(toolConfig, 'getEnabledTools').mockImplementation(() => [...tools]);
}

/** The tools that a text names, found without the module under test. */
const named = (text: string): string[] =>
  (text.match(/[A-Za-z0-9_]+/g) ?? []).filter(word => (ALL as readonly string[]).includes(word));

let dir: string;
let storePath: string;
let store: LocationStore;

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), 'tool-mention-'));
  storePath = join(dir, 'locations.json');
  store = new LocationStore(storePath);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('the rule', () => {
  it('a text with every named tool on, or with none, stays; one tool off takes it away', () => {
    const text = 'Replace it with save_location, or remove it with `remove_saved_location`.';
    expect(toolText(text, 'x')).toBe(text);
    withTools(allBut('remove_saved_location'));
    expect(toolText(text)).toBe('');
    expect(toolText(text, 'x')).toBe('x');
    expect(toolText('No tool here.')).toBe('No tool here.');
    expect(toolText('Use save_location.')).toBe('Use save_location.');
  });

  it('only a whole name counts', () => {
    withTools([]);
    for (const text of ['get_forecast_x', 'xget_forecast', 'get_forecast2', 'Get_forecast', 'forecast']) expect(namesOnlyTools(text), text).toBe(true);
    for (const text of ['get_forecast', '`get_forecast`', '(get_forecast(a=1))', 'x get_forecast.', 'get_forecast, get_alerts']) expect(namesOnlyTools(text), text).toBe(false);
  });

  it('get_saved_location and list_saved_locations are told apart', () => {
    withTools(allBut('get_saved_location'));
    expect(namesOnlyTools('list_saved_locations')).toBe(true);
    withTools(allBut('list_saved_locations'));
    expect(namesOnlyTools('get_saved_location')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// tools/list and the instructions, as a client receives them
// ---------------------------------------------------------------------------

async function sent(remoteCallers = false): Promise<{ tools: unknown[]; instructions: string }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'tool-mention-test', version: '0.0.0' });
  try {
    await createWeatherServer({ locationStore: store, remoteCallers }).connect(serverTransport);
    await client.connect(clientTransport);
    return { tools: (await client.listTools()).tools, instructions: client.getInstructions() ?? '' };
  } finally {
    await client.close();
  }
}

/** Every `description` in a definition, by its path. */
function descriptions(value: unknown, path = ''): Map<string, string> {
  const found = new Map<string, string>();
  if (typeof value !== 'object' || value === null) return found;
  for (const [key, item] of Object.entries(value)) {
    if (key === 'description' && typeof item === 'string') found.set(`${path}/${key}`, item);
    for (const [inner, text] of descriptions(item, `${path}/${key}`)) found.set(inner, text);
  }
  return found;
}

const definitionsOf = (tools: readonly ToolName[]): unknown[] => tools.map(tool => TOOL_DEFINITIONS[tool]);

/** The one piece that `after` lacks. Fails when anything else differs. */
function removedPiece(before: string, after: string): string {
  let start = 0;
  while (start < after.length && before[start] === after[start]) start++;
  const length = before.length - after.length;
  // Two sentences can start with the same word: move back to where the piece starts.
  while (!/^ [A-Z(-]/.test(before.slice(start)) && start > 0 && before[start - 1] === before[start - 1 + length]) start--;
  const piece = before.slice(start, start + length);
  expect(before.slice(0, start) + before.slice(start + piece.length)).toBe(after);
  return piece.trim();
}

const LISTS: Array<[string, readonly ToolName[]]> = [
  ...Object.entries(PRESETS),
  ...ALL.map((tool): [string, ToolName[]] => [`all,-${tool}`, allBut(tool)]),
  ['all without the saved places', allBut(...SAVED)],
  ...ALL.map((tool): [string, ToolName[]] => [`${tool} alone`, [tool]]),
];

/** Every piece that the rule can take out of a description. A new one is read before it is added here. */
const REMOVABLE = [
  '(cloud cover is in get_current_conditions)',
  '- use get_current_conditions instead',
  'For current weather, use get_current_conditions.',
  'For forecast data, use get_forecast instead.',
  'For numerical forecast data, use get_forecast instead.',
  'For past weather, use get_historical_weather.',
  'For smoke, use get_air_quality.',
  'For specific past dates or date ranges, use get_historical_weather instead.',
  'List them with list_saved_locations.',
  'Looked up the same way as city_name; search_location with the same text shows where it will be saved.',
];

describe('tools/list and the instructions', () => {
  afterEach(() => {
    expect(JSON.stringify(TOOL_DEFINITIONS)).toBe(PRISTINE);
  });

  it.each(LISTS)('%s: they name only tools that are on', async (_name, tools) => {
    withTools(tools);
    const { tools: listed, instructions } = await sent();
    expect(listed).toHaveLength(tools.length);
    const texts = [...descriptions(listed).values(), instructions];
    expect(texts.length).toBeGreaterThan(1);
    for (const text of texts) {
      expect(named(text).filter(name => !(tools as readonly string[]).includes(name)), text).toEqual([]);
      expect(text).not.toMatch(/ {2}|^ | $/);
    }
  });

  it.each([['all', ALL], ['full', PRESETS.full], ['standard', PRESETS.standard]])('%s: byte for byte the definitions', async (_name, tools) => {
    withTools(tools);
    const { tools: listed, instructions } = await sent();
    expect(JSON.stringify(tools.map(tool => withoutToolsThatAreOff(TOOL_DEFINITIONS[tool])))).toBe(JSON.stringify(definitionsOf(tools)));
    expect(listed).toEqual(definitionsOf(tools));
    expect(instructions).toBe(SERVER_INSTRUCTIONS);
  });

  it('only the read pieces can go, and none of them is a caution about warnings or coverage', () => {
    const seen = new Set<string>();
    for (const off of ALL) {
      withTools(allBut(off));
      for (const tool of allBut(off)) {
        const before = descriptions(TOOL_DEFINITIONS[tool]);
        const after = descriptions(withoutToolsThatAreOff(TOOL_DEFINITIONS[tool]));
        expect([...after.keys()]).toEqual([...before.keys()]);
        for (const [path, text] of before) {
          if (after.get(path) !== text) seen.add(removedPiece(text, after.get(path) ?? ''));
        }
      }
    }
    expect([...seen].sort()).toEqual(REMOVABLE);
    for (const piece of REMOVABLE) expect(piece).not.toMatch(/\bnot\b|warning|alert|all-clear|coverage|official|safe/i);
  });

  it('the words of caution before a tool name stay', () => {
    withTools(['get_historical_weather', 'get_space_weather']);
    expect(withoutToolsThatAreOff(TOOL_DEFINITIONS.get_historical_weather).description).toContain(
      'Do NOT use for current conditions. Dates are calendar days at the location.'
    );
    expect(withoutToolsThatAreOff(TOOL_DEFINITIONS.get_space_weather).description).toMatch(
      /The probability is for aurora overhead, not a visibility forecast, and excludes cloud cover\.$/
    );
  });

  it('the definitions themselves are never written', () => {
    for (const tools of [ALL, PRESETS.basic, []]) {
      withTools(tools);
      for (const tool of ALL) withoutToolsThatAreOff(TOOL_DEFINITIONS[tool]);
      expect(JSON.stringify(TOOL_DEFINITIONS)).toBe(PRISTINE);
    }
  });

  it('a frozen definition is copied at every depth', () => {
    const frozen = <T>(value: T): T => {
      if (typeof value === 'object' && value !== null) Object.values(Object.freeze(value)).forEach(frozen);
      return value;
    };
    const text = 'First. Use get_forecast.';
    const definition = frozen({
      name: 'x', description: text,
      inputSchema: { type: 'object' as const, properties: { a: { description: text, anyOf: [{ description: text, enum: ['get_forecast'] }] } } },
    });
    withTools([]);
    expect(withoutToolsThatAreOff(definition)).toEqual({
      name: 'x', description: 'First.',
      inputSchema: { type: 'object', properties: { a: { description: 'First.', anyOf: [{ description: 'First.', enum: ['get_forecast'] }] } } },
    });
  });

  it.each([['local', false], ['remote', true]])('%s: a server cleans its list once, and only when a client asks', async (_name, remoteCallers) => {
    withTools(PRESETS.basic);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'tool-mention-test', version: '0.0.0' });
    await createWeatherServer({ locationStore: store, remoteCallers }).connect(serverTransport);
    await client.connect(clientTransport);
    expect(toolConfig.isEnabled).not.toHaveBeenCalled();
    const first = await client.listTools();
    const reads = vi.mocked(toolConfig.isEnabled).mock.calls.length;
    expect(reads).toBeGreaterThan(0);
    expect(await client.listTools()).toEqual(first);
    expect(toolConfig.isEnabled).toHaveBeenCalledTimes(reads);
    await client.close();
  });

  it('without the summary, the instructions lose that one sentence', () => {
    const sentence = 'For a general question, call get_weather_summary once rather than several tools. ';
    expect(SERVER_INSTRUCTIONS.split(sentence)).toHaveLength(2);
    expect(serverInstructions(allBut('get_weather_summary'))).toBe(SERVER_INSTRUCTIONS.replace(sentence, ''));
    const neither = serverInstructions([]);
    expect(named(neither)).toEqual([]);
    expect(neither).toContain('see the national weather service for official watches and warnings. A banner on a forecast is not a substitute');
  });
});

// ---------------------------------------------------------------------------
// Answers and errors
// ---------------------------------------------------------------------------

/** The text of the answer, or the message of the error. */
async function said(run: () => unknown): Promise<string> {
  try {
    const result = await run();
    return typeof result === 'string' ? result : textOf(result as never);
  } catch (error) {
    return (error as Error).message;
  }
}

const write = (entries: Record<string, unknown>): void => writeFileSync(storePath, JSON.stringify(entries));
const HOME = {
  name: 'Seattle, WA', latitude: 47.6062, longitude: -122.3321,
  saved_at: '2026-01-15T10:30:00.000Z', updated_at: '2026-01-15T10:30:00.000Z',
};
const BROKEN = { ...HOME, name: 5 };
const remote = (run: () => unknown) => (): Promise<string> => runWithCallerAudience(true, () => said(run));

const NOW = Date.parse('2026-08-13T12:00:00Z');

function noFloodChannel(): never {
  const time = Array.from({ length: 38 }, (_, i) => new Date(NOW + (i - 31) * 86_400_000).toISOString().slice(0, 10));
  const series = time.map(() => null);
  return {
    getRiverDischarge: async (lats: number[], lons: number[]) => lats.map((latitude, i) => ({
      latitude, longitude: lons[i], timezone: 'UTC', utc_offset_seconds: 0, daily_units: { river_discharge: 'm³/s' },
      daily: { time, river_discharge: series, river_discharge_median: series },
    })),
  } as never;
}

/** A US station whose report holds no core reading. */
const nulledStation = {
  getStations: async () => ({
    features: [{ properties: { '@id': 'https://api.weather.gov/stations/KAAA', stationIdentifier: 'KAAA', name: 'Alpha Field', timeZone: 'America/New_York', elevation: { unitCode: 'wmoUnit:m', value: 10 } } }],
  }),
  getLatestObservation: async () => ({
    properties: {
      station: 'https://api.weather.gov/stations/KAAA', timestamp: '2026-08-13T11:55:00Z', textDescription: '',
      temperature: { unitCode: 'wmoUnit:degC', value: null }, visibility: { unitCode: 'wmoUnit:m', value: 16090 },
    },
  }),
  getGridpointDataByCoordinates: async () => ({ properties: {} }),
} as never;
const ncei = { isAvailable: () => false } as never;

const clock = () => placeClock(Date.parse('2026-12-24T11:58:00Z'), 3600, 'Europe/Paris', 'Europe/Paris');
const NOT_SAVED_HINT = '\n\nUse list_saved_locations to see all saved locations.';
const SAVE_HINT = 'Use save_location to save frequently used locations.';
const FULL_FOOTER = '*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*';
const summary = () => handleGetWeatherSummary(
  { latitude: 48.85, longitude: 2.35, include: ['forecast'], source: 'openmeteo' }, none, none, ncei, none, none
);
const SAVE_ARGS = { alias: 'home', latitude: 47.6062, longitude: -122.3321, name: 'Seattle, WA' };

interface Row {
  name: string;
  off: ToolName[];
  run: () => unknown;
  /** Text with every tool on → text with `off` off. */
  change: Array<[string, string]>;
  setUp?: () => void;
}

const ROWS: Row[] = [
  {
    name: 'no place given', off: SAVED, run: () => resolveLocationAsync({}, store, none),
    change: [[`${SAVE_HINT} The server operator can also set`, 'The server operator can also set']],
  },
  {
    name: 'no place given, without a city name', off: SAVED, run: () => resolveLocation({}, store),
    change: [[`\n\n${SAVE_HINT}`, '']],
  },
  {
    name: 'an unknown saved place, none saved', off: SAVED, run: () => resolveLocation({ location_name: 'x' }, store),
    change: [[` Use save_location to create one.${NOT_SAVED_HINT}`, '']],
  },
  {
    name: 'an unknown saved place, some saved', off: SAVED, run: () => resolveLocation({ location_name: 'x' }, store),
    setUp: () => write({ home: HOME }), change: [[`Available locations: home${NOT_SAVED_HINT}`, 'Available locations: home']],
  },
  {
    name: 'a saved place that is no object, only save on', off: ['remove_saved_location'], run: () => resolveLocation({ location_name: 'home' }, store),
    setUp: () => write({ home: 0 }), change: [[' Replace it with save_location, or remove it with remove_saved_location.', ' Replace it with save_location.']],
  },
  {
    name: 'a saved place that is no object, only remove on', off: ['save_location'], run: () => resolveLocation({ location_name: 'home' }, store),
    setUp: () => write({ home: 0 }), change: [[' Replace it with save_location, or remove it with remove_saved_location.', ' Remove it with remove_saved_location.']],
  },
  {
    name: 'a saved place that is no object, neither on', off: ['save_location', 'remove_saved_location'], run: () => resolveLocation({ location_name: 'home' }, store),
    setUp: () => write({ home: 0 }), change: [[' Replace it with save_location, or remove it with remove_saved_location.', '']],
  },
  {
    name: 'a city that is not found', off: ['search_location'],
    run: () => resolveLocationAsync({ city_name: 'Nowhere' }, store, { geocode: async () => [] } as never),
    change: [['"Bend, Oregon"), or use search_location to look up coordinates.', '"Bend, Oregon").']],
  },
  {
    name: 'aviation, no place given', off: ['save_location'], run: () => handleGetAviationWeather({}, none, store, none),
    change: [[`${SAVE_HINT} The server`, 'The server']],
  },
  {
    name: 'save_location, one example off', off: ['get_alerts'], run: () => handleSaveLocation(SAVE_ARGS, store, none),
    setUp: () => write({ home: HOME }), change: [['- `get_alerts(location_name="home")`\n', '']],
  },
  {
    name: 'save_location, every example off', off: ['get_forecast', 'get_current_conditions', 'get_alerts'],
    run: () => handleSaveLocation(SAVE_ARGS, store, none), setUp: () => write({ home: HOME }),
    change: [['any weather tool:\n\n- `get_forecast(location_name="home")`\n- `get_current_conditions(location_name="home")`\n- `get_alerts(location_name="home")`\n- And all other weather tools\n', 'any weather tool.\n']],
  },
  {
    name: 'save_location, an alias with a backtick, every example off', off: ['get_forecast', 'get_current_conditions', 'get_alerts'],
    run: () => handleSaveLocation({ ...SAVE_ARGS, alias: 'a`b' }, store, none), setUp: () => write({ 'a`b': HOME }),
    change: [['any weather tool:\n\n```\nget_forecast(location_name="a`b")\nget_current_conditions(location_name="a`b")\nget_alerts(location_name="a`b")\n```\n\n- And all other weather tools\n', 'any weather tool.\n']],
  },
  {
    name: 'list_saved_locations, none saved', off: ['save_location'], run: () => handleListSavedLocations(store),
    change: [['Use `save_location` to save your favorite locations:\n\n```\nsave_location(alias="home", location_query="Seattle, WA")\nsave_location(alias="cabin", location_query="Lake Tahoe, CA")\n```\n\n', '']],
  },
  {
    name: 'list_saved_locations, the examples', off: ['get_forecast'], run: () => handleListSavedLocations(store),
    setUp: () => write({ home: HOME }), change: [['**Usage Examples:**\n\n```\nget_forecast(location_name="home")\n```\n\n', '']],
  },
  {
    name: 'list_saved_locations, a broken entry', off: ['remove_saved_location'], run: () => handleListSavedLocations(store),
    setUp: () => write({ home: BROKEN }),
    change: [['Remove it with `remove_saved_location(alias="home")` or repair it in the file below.', 'Repair it in the file below.']],
  },
  {
    name: 'list_saved_locations, a broken entry with a backtick', off: ['remove_saved_location'], run: () => handleListSavedLocations(store),
    setUp: () => write({ 'a`b': BROKEN }),
    change: [['Remove it with the call below or repair it in the file below.\n\n```\nremove_saved_location(alias="a`b")\n```', 'Repair it in the file below.']],
  },
  {
    name: 'list_saved_locations, a broken entry, remote', off: ['remove_saved_location'], run: remote(() => handleListSavedLocations(store)),
    setUp: () => write({ home: BROKEN }),
    change: [[
      "Remove it with `remove_saved_location(alias=\"home\")` or ask the server's operator to repair the saved-locations file.",
      "Ask the server's operator to repair the saved-locations file.",
    ]],
  },
  {
    name: 'get_saved_location, the examples', off: ['get_forecast', 'get_air_quality'], run: () => handleGetSavedLocation({ alias: 'home' }, store),
    setUp: () => write({ home: HOME }),
    change: [['get_forecast(location_name="home")\n', ''], ['\nget_air_quality(location_name="home")', '']],
  },
  {
    name: 'get_saved_location, no example left', off: ['get_forecast', 'get_current_conditions', 'get_alerts', 'get_air_quality'],
    run: () => handleGetSavedLocation({ alias: 'home' }, store), setUp: () => write({ home: HOME }),
    change: [['\n---\n\n**Usage Examples:**\n\n```\nget_forecast(location_name="home")\nget_current_conditions(location_name="home")\nget_alerts(location_name="home")\nget_air_quality(location_name="home")\n```\n', '']],
  },
  {
    name: 'get_saved_location, not found', off: ['save_location', 'list_saved_locations'], run: () => handleGetSavedLocation({ alias: 'x' }, store),
    change: [[` Use save_location to create one.${NOT_SAVED_HINT}`, '']],
  },
  {
    name: 'get_saved_location, a broken entry, remote', off: ['remove_saved_location'], run: remote(() => handleGetSavedLocation({ alias: 'home' }, store)),
    setUp: () => write({ home: BROKEN }),
    change: [["Remove it with remove_saved_location, or ask the server's", "Ask the server's"]],
  },
  {
    name: 'get_saved_location, a broken entry', off: ['remove_saved_location'], run: () => handleGetSavedLocation({ alias: 'home' }, store),
    setUp: () => write({ home: BROKEN }), change: [['Remove it with remove_saved_location or repair it in ', 'Repair it in ']],
  },
  {
    name: 'remove_saved_location, some left', off: ['list_saved_locations'], run: () => handleRemoveSavedLocation({ alias: 'x' }, store),
    setUp: () => write({ home: HOME, x: HOME }), change: [['Use `list_saved_locations` to see remaining locations.\n', '']],
  },
  {
    name: 'remove_saved_location, none left', off: ['save_location'], run: () => handleRemoveSavedLocation({ alias: 'x' }, store),
    setUp: () => write({ x: HOME }), change: [['Use `save_location` to save new locations.', '']],
  },
  {
    name: 'the store is full', off: ['remove_saved_location'], run: () => handleSaveLocation(SAVE_ARGS, store, none),
    setUp: () => write(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`p${i}`, HOME]))),
    change: [[' Remove one with remove_saved_location, then save again.', '']],
  },
  {
    name: 'past weather, the hours of today', off: ['get_forecast'], run: () => unfinishedDayNote(clock(), 'hourly', '24h'),
    change: [[' For the rest of the day, use `get_forecast`. The newest hours', ' The newest hours']],
  },
  {
    name: 'past weather, the days before today', off: ['get_forecast'], run: () => unfinishedDayNote(clock(), '2026-12-23', '24h'),
    change: [['that date alone. For the rest of the day, use `get_forecast`.*', 'that date alone.*']],
  },
  {
    name: 'rivers, no channel', off: ['get_marine_conditions'],
    run: () => handleGetRiverConditions({ latitude: 0, longitude: -30, source: 'openmeteo' }, none, store, none, noFloodChannel()),
    change: [['named river, or use get_marine_conditions for coastal and open-water conditions.\n', 'named river.\n']],
  },
  {
    name: 'aurora', off: ['get_current_conditions'],
    run: () => formatAuroraSection({
      placeLabel: 'x', latitude: 65, longitude: 20, sunAltitudeDeg: undefined,
      grid: { ok: true, value: { observationTimeMs: NOW, forecastTimeMs: NOW, cells: new Uint8Array(360 * 181) } },
    }),
    change: [['cloud cover; get_current_conditions gives the cloud cover here.*', 'cloud cover.*']],
  },
  {
    name: 'no NWS station near', off: ['get_current_conditions'], run: () => { throw noNearbyStationError(); },
    change: [[' For the nearest airport report, call get_current_conditions with source "metar".', '']],
  },
  {
    name: 'a station report without its main readings', off: ['get_current_conditions'],
    run: () => handleGetCurrentConditions({ latitude: 38.8951, longitude: -77.0364 }, nulledStation, none, ncei, none, none),
    change: [['pressure.** For an airport report, call get_current_conditions with source "metar".\n', 'pressure.**\n']],
  },
  { name: 'the summary, one tool off', off: ['get_alerts'], run: summary, change: [['get_current_conditions, get_alerts, ...)', 'get_current_conditions, ...)']] },
  {
    name: 'the summary, all three off', off: ['get_forecast', 'get_current_conditions', 'get_alerts'], run: summary,
    change: [[FULL_FOOTER, '*Composite summary.*']],
  },
];

describe('answers and errors', () => {
  it.each(ROWS)('$name', async ({ off, run, change, setUp }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const answer = async (): Promise<string> => {
      setUp?.();
      return said(run);
    };
    const on = await answer();
    let expected = on;
    for (const [before, after] of change) {
      expect(expected.split(before), before).toHaveLength(2);
      expected = expected.replace(before, () => after);
    }
    withTools(allBut(...off));
    const text = await answer();
    expect(text).toBe(expected);
    expect(named(text).filter(name => (off as string[]).includes(name))).toEqual([]);
    vi.mocked(toolConfig.isEnabled).mockRestore();
    expect(await answer()).toBe(on);
  });

  it.each([
    ['get_forecast', ['get_current_conditions', 'get_alerts', 'get_air_quality']],
    ['get_current_conditions', ['get_forecast', 'get_alerts', 'get_air_quality']],
    ['get_alerts', ['get_forecast', 'get_current_conditions', 'get_air_quality']],
    ['get_air_quality', ['get_forecast', 'get_current_conditions', 'get_alerts']],
  ] as Array<[ToolName, string[]]>)('without %s alone, the other examples stay, in order', async (off, left) => {
    write({ home: HOME });
    withTools(allBut(off));
    const calls = left.map(tool => `${tool}(location_name="home")`);
    expect(textOf(await handleGetSavedLocation({ alias: 'home' }, store))).toContain(
      `\n\n---\n\n**Usage Examples:**\n\n\`\`\`\n${calls.join('\n')}\n\`\`\`\n`
    );
    const saved = calls.filter(call => !call.startsWith('get_air_quality')).map(call => `- \`${call}\`\n`).join('');
    expect(textOf(await handleSaveLocation(SAVE_ARGS, store, none))).toContain(`any weather tool:\n\n${saved}- And all other weather tools\n`);
  });

  it('an alias that reads like the name of a tool that is off keeps its examples', async () => {
    withTools(allBut('get_alerts'));
    const text = textOf(await handleSaveLocation({ ...SAVE_ARGS, alias: 'get_alerts' }, store, none));
    expect(text).toContain('- `get_forecast(location_name="get_alerts")`\n- `get_current_conditions(location_name="get_alerts")`\n- And all other');
    expect(textOf(await handleListSavedLocations(store))).toContain('get_forecast(location_name="get_alerts")');
  });
});

// ---------------------------------------------------------------------------
// The source scan: a text in src/ that names a tool goes through the rule
// ---------------------------------------------------------------------------

/** Files with a text that names a tool outside `toolText(…)`, with the number of names and the reason. */
const ALLOWED: Record<string, number> = {
  // The two texts for a server with and without the alerts tool.
  'utils/alertsToolPointer.ts': 8,
  // The instructions choose by the tool list; a prompt is hidden when a tool that it needs is off.
  'server/prompts.ts': 11,
  // Descriptions, cleaned where the list is built.
  'server/weatherServer.ts': 10,
  // Compares two models and asks for no call.
  'handlers/airQualityHandler.ts': 1,
  // Printed by the tool that they name.
  'utils/validation.ts': 2,
  // The calls that remove a broken entry (behind `namesOnlyTools`) and the example of a list (the same).
  'handlers/savedLocationsHandler.ts': 3,
};

/**
 * Every tool name in a text of the source, with its text. The first argument of `toolText(…)` is under the rule;
 * the fallback is returned as it is, so it counts. A string that is only the name is code, a longer one is not.
 */
function placesNaming(source: string): string[] {
  const places: string[] = [];
  if (named(source).length === 0) return places;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText() === 'toolText') {
      node.arguments.slice(1).forEach(visit);
      return;
    }
    const wholeName = ts.isStringLiteralLike(node) && (ALL as readonly string[]).includes(node.text);
    if (!wholeName && (ts.isLiteralExpression(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node))) {
      places.push(...named(node.text).map(name => `${name}: ${node.text}`));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true));
  return places;
}

describe('a text that names a tool goes through the rule', () => {
  it.each([
    ["x('Use get_forecast.')", 1],
    ['x(`get_forecast(${a})`)', 1],
    ['x(`${a} get_forecast ${b} get_alerts`)', 2],
    [`x("Use 'get_forecast'.")`, 1],
    ["x('Use get_forecast or get_alerts.')", 2],
    ["x('Use get_forecast.'); x('Use get_alerts.')", 2],
    ["toolText('a (get_alerts)') + 'Use get_forecast.'", 1],
    ["toolText('it\\'s) get_alerts'); 'Use get_forecast.'", 1],
    ["toolText('Use get_alerts.', 'Use get_forecast.')", 1],
    ["toolText('Use get_alerts.', toolText('Use get_forecast.'))", 0],
    ["toolText('Use get_forecast (or get_alerts).')", 0],
    ["toolText(\n  'Use get_forecast.' + 'And get_alerts.'\n)", 0],
    ["call('get_forecast')", 0],
    ['x = { get_forecast: 1 }; x.get_forecast', 0],
    ['// get_forecast\n/** get_forecast */', 0],
  ])('control: %s', (source, count) => {
    expect(placesNaming(source)).toHaveLength(count);
  });

  it('src/ holds exactly the known places', () => {
    const root = fileURLToPath(new URL('../../src/', import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).map(file => file.replaceAll('\\', '/')).filter(file => file.endsWith('.ts'));
    const wrong = files
      .map(file => ({ file, places: placesNaming(readFileSync(join(root, file), 'utf8')) }))
      .filter(({ file, places }) => places.length !== (ALLOWED[file] ?? 0))
      .map(({ file, places }) => `src/${file}: ${places.length} places, ${ALLOWED[file] ?? 0} allowed.\n${places.join('\n')}`);
    for (const file of Object.keys(ALLOWED)) expect(files).toContain(file);
    expect(wrong, 'A sentence that names another tool goes through toolText (src/utils/toolMention.ts)').toEqual([]);
  });
});
