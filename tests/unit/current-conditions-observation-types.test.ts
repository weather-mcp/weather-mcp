/**
 * get_current_conditions (NOAA path) when an observation carries a field or a
 * time the reader cannot read.
 *
 * Part A, fields: a quantity with a wrong type, or a number with no unit, must
 * render byte for byte as `value: null` does. It never fails the call and the
 * number is never guessed.
 *
 * Part B, time: a report with no readable time asks for the station's recent
 * list, then gives way to any dated reading from the walk. It renders only as
 * the last resort, and then it says that its time is not readable.
 *
 * Fake patterns follow tests/unit/noaa-nulled-latest.test.ts (copied, not
 * imported). The clock is pinned (Date only) and every row names its own
 * timestamp: the builder has no default for it (G67, G95).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NO_NWS_FIRE_INDEX_LINE } from '../../src/utils/fireWeather.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { isSunUp } from '../../src/utils/astronomy.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { textOf } from '../helpers/toolResult.js';

/** Washington, DC — inside the US routing boxes, so auto routes to NOAA. */
const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };

/** Pinned "now": 8:00 AM EDT. */
const NOW = new Date('2026-08-13T12:00:00Z');

function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString();
}

const FRESH = minutesAgo(10);
const STALE = minutesAgo(2 * 24 * 60);

type Props = Record<string, unknown>;
type Units = 'imperial' | 'metric';
const UNITS: Units[] = ['imperial', 'metric'];

/** Deletes the key it is given for, which `undefined` alone would not do. */
const ABSENT = Symbol('absent');
/** A request that rejects. */
const REJECTS = Symbol('rejects');

const TEMP = 'wmoUnit:degC';
const SPEED = 'wmoUnit:km_h-1';
const MM = 'wmoUnit:mm';
const METRE = 'wmoUnit:m';

/** A hot report in which every field has a line, except wind chill. 32 °C, 70 % RH. */
const HOT: Props = {
  textDescription: 'Sunny',
  temperature: { unitCode: TEMP, value: 32 },
  dewpoint: { unitCode: TEMP, value: 25 },
  heatIndex: { unitCode: TEMP, value: 38 },
  windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
  windSpeed: { unitCode: SPEED, value: 18 },
  windGust: { unitCode: SPEED, value: 45 },
  barometricPressure: { unitCode: 'wmoUnit:Pa', value: 101500 },
  visibility: { unitCode: METRE, value: 16090 },
  relativeHumidity: { unitCode: 'wmoUnit:percent', value: 70 },
  maxTemperatureLast24Hours: { unitCode: TEMP, value: 34 },
  minTemperatureLast24Hours: { unitCode: TEMP, value: 22 },
  precipitationLastHour: { unitCode: MM, value: 5 },
  precipitationLast3Hours: { unitCode: MM, value: 9 },
  precipitationLast6Hours: { unitCode: MM, value: 14 },
  // Centimetres: what a reader that guesses a missing unit would guess, so a guess prints a line.
  snowDepth: { unitCode: 'wmoUnit:cm', value: 20 },
};

/** A cold report, so that the published wind chill has its line. */
const COLD: Props = {
  textDescription: 'Snow',
  temperature: { unitCode: TEMP, value: -20 },
  dewpoint: { unitCode: TEMP, value: -25 },
  windChill: { unitCode: TEMP, value: -33 },
  windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
  windSpeed: { unitCode: SPEED, value: 30 },
  barometricPressure: { unitCode: 'wmoUnit:Pa', value: 101500 },
  relativeHumidity: { unitCode: 'wmoUnit:percent', value: 60 },
};

function stationUrl(id: string): string {
  return `https://api.weather.gov/stations/${id}`;
}

/** One observation body. `timestamp` has no default, and ABSENT deletes a key. */
function observation(id: string, timestamp: unknown, fields: Props): { properties: Props } {
  const properties: Props = {
    '@id': `${stationUrl(id)}/observations/latest`,
    '@type': 'wx:ObservationStation',
    elevation: { unitCode: METRE, value: 10 },
    station: stationUrl(id),
    timestamp,
    ...fields,
  };
  for (const key of Object.keys(properties)) {
    if (properties[key] === ABSENT) delete properties[key];
  }
  return { properties };
}

/** A mild report that names itself: the temperature differs per station. */
function mild(id: string, timestamp: unknown, tempC: number): { properties: Props } {
  return observation(id, timestamp, {
    textDescription: 'Clear',
    temperature: { unitCode: TEMP, value: tempC },
    windSpeed: { unitCode: SPEED, value: 10 },
  });
}

/** The nulled shape NWS does send: a body whose core values are all null. */
function nulled(id: string, timestamp: unknown): { properties: Props } {
  return observation(id, timestamp, {
    textDescription: '',
    temperature: { unitCode: TEMP, value: null },
    dewpoint: { unitCode: TEMP, value: null },
    windSpeed: { unitCode: SPEED, value: null },
    barometricPressure: { unitCode: 'wmoUnit:Pa', value: null },
  });
}

function listOf(...features: unknown[]): unknown {
  return { type: 'FeatureCollection', features };
}

const STATION_NAMES: Record<string, string> = {
  KAAA: 'Alpha Field',
  KBBB: 'Bravo Field',
  KCCC: 'Charlie Field',
  KDDD: 'Delta Field',
  KEEE: 'Echo Field',
};
/** The station list of these tests has a name and a height, and no position. */
const stationShown = (id: string, height = '33ft'): string => `${STATION_NAMES[id]} (${id}), elevation ${height}`;

interface World {
  /** Station id to `/latest` body, nearest first. REJECTS fails the request. */
  latest: Record<string, unknown>;
  /** Station id to recent list. A station with no entry rejects. */
  lists?: Record<string, unknown>;
  gridpoint?: Props;
}

function buildFakes(world: World) {
  const answer = (table: Record<string, unknown>, id: string): Promise<unknown> =>
    !(id in table) || table[id] === REJECTS
      ? Promise.reject(new Error(`fetch failed for ${id}`))
      : Promise.resolve(table[id]);
  return {
    noaa: {
      getStations: vi.fn().mockResolvedValue({
        type: 'FeatureCollection',
        features: Object.keys(world.latest).map(id => ({
          properties: {
            '@id': stationUrl(id),
            '@type': 'wx:ObservationStation',
            elevation: { unitCode: METRE, value: 10 },
            stationIdentifier: id,
            name: STATION_NAMES[id],
            timeZone: 'America/New_York',
          },
        })),
      }),
      getLatestObservation: vi.fn((id: string) => answer(world.latest, id)),
      getObservations: vi.fn((id: string) => answer(world.lists ?? {}, id)),
      getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: world.gridpoint ?? {} }),
    },
    openMeteo: {
      getCurrentConditions: vi.fn(),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
      getClimateNormals: vi.fn().mockResolvedValue({
        tempHigh: 88, tempLow: 71, precipitation: 0.1, source: 'Open-Meteo', month: 8, day: 13,
      }),
    },
    ncei: { isAvailable: vi.fn().mockReturnValue(false) },
  };
}

type Fakes = ReturnType<typeof buildFakes>;

async function callTool(fakes: Fakes, args: Props = {}): Promise<string> {
  const result = await handleGetCurrentConditions(
    { ...US_COORDS, units: 'imperial', ...args },
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return textOf(result);
}

async function callSummary(fakes: Fakes): Promise<string> {
  const result = await handleGetWeatherSummary(
    { ...US_COORDS, units: 'imperial', include: ['current'] },
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return textOf(result);
}

async function renderWorld(world: World, args: Props = {}): Promise<{ text: string; fakes: Fakes }> {
  const fakes = buildFakes(world);
  return { text: await callTool(fakes, args), fakes };
}

/** One station, fresh time, and the fields given. */
async function renderFields(fields: Props, units: Units): Promise<string> {
  const { text, fakes } = await renderWorld(
    { latest: { KAAA: observation('KAAA', FRESH, fields) } },
    { units }
  );
  // One bad field leaves the core readable, so no list is asked for in its place. The cold report
  // says "Snow" and holds no amount, so it asks once for the station's last hourly report.
  if (fields.textDescription === COLD.textDescription) {
    expect(fakes.noaa.getObservations.mock.calls).toEqual([['KAAA', undefined, undefined, 20, 0]]);
  } else {
    expect(fakes.noaa.getObservations).not.toHaveBeenCalled();
  }
  return text;
}

function linesOf(text: string): string[] {
  return text.split('\n');
}

function lineStarting(text: string, prefix: string): string | undefined {
  return linesOf(text).find(line => line.startsWith(prefix));
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Part A — fields
// ---------------------------------------------------------------------------

interface FieldCase {
  field: string;
  fixture: Props;
  /** Matches one whole line when the field is well formed. */
  marker: RegExp;
}

const UNIT_READ: FieldCase[] = [
  { field: 'temperature', fixture: HOT, marker: /^\*\*Temperature:\*\* (90°F|32°C)$/m },
  { field: 'dewpoint', fixture: HOT, marker: /^\*\*Dewpoint:\*\* (77°F|25°C)$/m },
  { field: 'windSpeed', fixture: HOT, marker: /^\*\*Wind:\*\* (11 mph|18 km\/h) from 270°/m },
  { field: 'windGust', fixture: HOT, marker: /^\*\*Wind:\*\* .*, gusting to (28 mph|45 km\/h)$/m },
  { field: 'heatIndex', fixture: HOT, marker: /^\*\*Feels Like \(Heat Index\):\*\* (100°F|38°C)$/m },
  { field: 'windChill', fixture: COLD, marker: /^\*\*Feels Like \(Wind Chill\):\*\* (-27°F|-33°C)$/m },
  { field: 'maxTemperatureLast24Hours', fixture: HOT, marker: /^\*\*24-Hour Range:\*\* High (93°F|34°C)/m },
  { field: 'minTemperatureLast24Hours', fixture: HOT, marker: /^\*\*24-Hour Range:\*\* .*Low (72°F|22°C)$/m },
  { field: 'precipitationLastHour', fixture: HOT, marker: /^\*\*Last Hour:\*\* \d/m },
  { field: 'precipitationLast3Hours', fixture: HOT, marker: /^\*\*Last 3 Hours:\*\* \d/m },
  { field: 'precipitationLast6Hours', fixture: HOT, marker: /^\*\*Last 6 Hours:\*\* \d/m },
  { field: 'snowDepth', fixture: HOT, marker: /^\*\*Snow Depth:\*\* \d.* on ground$/m },
];

const VALUE_READ: FieldCase[] = [
  { field: 'relativeHumidity', fixture: HOT, marker: /^\*\*Humidity:\*\* 70%$/m },
  { field: 'windDirection', fixture: HOT, marker: /^\*\*Wind:\*\* .* from 270°/m },
  { field: 'barometricPressure', fixture: HOT, marker: /^\*\*Pressure:\*\* \d/m },
  { field: 'visibility', fixture: HOT, marker: /^\*\*Visibility:\*\* \d/m },
];

type Quantity = { unitCode: string; value: number };

const BAD_UNITS: Array<[shape: string, build: (good: Quantity) => unknown]> = [
  ['numeric unit', good => ({ ...good, unitCode: 5 })],
  ['absent unit', good => ({ value: good.value })],
];
const BAD_VALUES: Array<[shape: string, build: (good: Quantity) => unknown]> = [
  ['string value', good => ({ ...good, value: String(good.value) })],
  ['no value', good => ({ unitCode: good.unitCode })],
  ['empty object', () => ({})],
];

async function expectAbsentPath(
  { field, fixture, marker }: FieldCase,
  bad: unknown,
  units: Units
): Promise<void> {
  const good = fixture[field] as Quantity;
  const wellFormed = await renderFields(fixture, units);
  const nullValue = await renderFields({ ...fixture, [field]: { ...good, value: null } }, units);
  // Non-vacuous (G10): the field has a line of its own, and `null` removes it.
  expect(wellFormed).toMatch(marker);
  expect(nullValue).not.toMatch(marker);

  expect(await renderFields({ ...fixture, [field]: bad }, units)).toBe(nullValue);
}

describe('1. a field whose unit is read, with a bad shape, renders as value: null', () => {
  for (const units of UNITS) {
    for (const fieldCase of UNIT_READ) {
      for (const [shape, build] of [...BAD_UNITS, ...BAD_VALUES]) {
        it(`${units}: ${fieldCase.field}, ${shape}`, async () => {
          await expectAbsentPath(fieldCase, build(fieldCase.fixture[fieldCase.field] as Quantity), units);
        });
      }
    }
  }
});

describe('2. a field whose unit is not read', () => {
  for (const units of UNITS) {
    for (const fieldCase of VALUE_READ) {
      const { field, fixture, marker } = fieldCase;
      for (const [shape, build] of BAD_UNITS) {
        it(`${units}: ${field}, ${shape}, renders as the well-formed body`, async () => {
          const wellFormed = await renderFields(fixture, units);
          expect(wellFormed).toMatch(marker);
          const bad = { ...fixture, [field]: build(fixture[field] as Quantity) };
          expect(await renderFields(bad, units)).toBe(wellFormed);
        });
      }
      for (const [shape, build] of BAD_VALUES) {
        it(`${units}: ${field}, ${shape}, renders as value: null`, async () => {
          await expectAbsentPath(fieldCase, build(fixture[field] as Quantity), units);
        });
      }
    }
  }
});

const OVERCAST_CAVEAT = 'but the sky was overcast at observation time';

describe('3. cloud layers', () => {
  const layer = (amount: unknown, base: unknown): Props => ({ amount, base });
  const BASE = { unitCode: METRE, value: 1500 };

  it('a value that is not an array renders as no layers', async () => {
    const none = await renderFields({ ...HOT, cloudLayers: ABSENT }, 'imperial');
    for (const bad of ['OVC', 5, { amount: 'OVC' }]) {
      expect(await renderFields({ ...HOT, cloudLayers: bad }, 'imperial')).toBe(none);
    }
    expect(lineStarting(none, '**Cloud Cover:**')).toBeUndefined();
  });

  it('a member that is not an object is dropped and the others stay', async () => {
    const good = await renderFields({ ...HOT, cloudLayers: [layer('OVC', BASE)] }, 'imperial');
    expect(lineStarting(good, '**Cloud Cover:**')).toBe('**Cloud Cover:** Overcast at 4921ft');
    const mixed = await renderFields({ ...HOT, cloudLayers: [null, 5, layer('OVC', BASE)] }, 'imperial');
    expect(mixed).toBe(good);
  });

  it('a layer with a bad base unit stays, with no height, and is still overcast', async () => {
    for (const base of [{ unitCode: 5, value: 1500 }, { value: 1500 }]) {
      const text = await renderFields({ ...HOT, cloudLayers: [layer('OVC', base)] }, 'imperial');
      expect(lineStarting(text, '**Cloud Cover:**')).toBe('**Cloud Cover:** Overcast');
      expect(lineStarting(text, '🥵')).toContain(OVERCAST_CAVEAT);
    }
  });
});

// The second object throws in a template literal, because its `toString` is not callable (G204).
const NOT_TEXT: Array<[name: string, value: unknown]> = [
  ['an ordinary object', { a: 1 }],
  ['an object with a toString that is not a function', { toString: 5 }],
];

describe('3b. text fields that are not text (A1)', () => {
  for (const [name, bad] of NOT_TEXT) {
    it(`textDescription as ${name} renders as null`, async () => {
      const nullText = await renderFields({ ...HOT, textDescription: null }, 'imperial');
      expect(lineStarting(nullText, '**Conditions:**')).toBeUndefined();
      expect(await renderFields({ ...HOT, textDescription: bad }, 'imperial')).toBe(nullText);
    });

    it(`station as ${name} renders the identifier from the station list`, async () => {
      const good = await renderFields(HOT, 'imperial');
      const text = await renderFields({ ...HOT, station: bad }, 'imperial');
      expect(lineStarting(good, '**Station:**')).toBe(`**Station:** ${stationShown('KAAA')}`);
      expect(text).toBe(good);
    });

    it(`a cloud amount as ${name} renders as null, and the other layers stay`, async () => {
      const base = { unitCode: METRE, value: 1500 };
      const few = { amount: 'FEW', base };
      const nullAmount = await renderFields({ ...HOT, cloudLayers: [{ amount: null, base }, few] }, 'imperial');
      expect(lineStarting(nullAmount, '**Cloud Cover:**')).toBe('**Cloud Cover:** Few clouds at 4921ft');
      expect(await renderFields({ ...HOT, cloudLayers: [{ amount: bad, base }, few] }, 'imperial')).toBe(nullAmount);
    });

    it(`all three as ${name} render in get_weather_summary`, async () => {
      const text = await callSummary(buildFakes({
        latest: {
          KAAA: observation('KAAA', FRESH, {
            ...HOT, station: bad, textDescription: bad, cloudLayers: [{ amount: bad }],
          }),
        },
      }));
      expect(text).not.toContain('(unavailable)');
      expect(lineStarting(text, '**Station:**')).toBe(`**Station:** ${stationShown('KAAA')}`);
      expect(lineStarting(text, '**Temperature:**')).toBe('**Temperature:** 90°F');
      expect(lineStarting(text, '**Conditions:**')).toBeUndefined();
      expect(lineStarting(text, '**Cloud Cover:**')).toBeUndefined();
    });
  }
});

describe('4. every core field unreadable', () => {
  it('asks for the list once and renders its entry', async () => {
    const { text, fakes } = await renderWorld({
      latest: {
        KAAA: observation('KAAA', minutesAgo(5), {
          ...HOT,
          temperature: { unitCode: 5, value: 32 },
          dewpoint: 25,
          windSpeed: { value: 18 },
          barometricPressure: { unitCode: 'wmoUnit:Pa', value: '101500' },
        }),
      },
      lists: { KAAA: listOf(mild('KAAA', minutesAgo(40), 21)) },
    });
    expect(lineStarting(text, '**Temperature:**')).toBe('**Temperature:** 70°F');
    expect(lineStarting(text, '**Time:**')).toMatch(/7:20 AM.* \(40 minutes ago\)$/);
    expect(fakes.noaa.getObservations.mock.calls).toEqual([['KAAA', undefined, undefined, 3]]);
  });

  it('skips a list entry whose own core is unreadable', async () => {
    const badEntry = observation('KAAA', minutesAgo(20), { temperature: { unitCode: 5, value: 32 } });
    const { text } = await renderWorld({
      latest: { KAAA: nulled('KAAA', minutesAgo(5)) },
      lists: { KAAA: listOf(badEntry, mild('KAAA', minutesAgo(40), 21)) },
    });
    expect(lineStarting(text, '**Temperature:**')).toBe('**Temperature:** 70°F');
    expect(lineStarting(text, '**Time:**')).toContain('(40 minutes ago)');
  });
});

describe('5. the log', () => {
  const FIELD_WARN = 'NOAA observation fields could not be read; treated as absent';

  function warnsWith(message: string, calls: unknown[][]): unknown[][] {
    return calls.filter(call => call[0] === message);
  }

  it('one warn names our own fields, each once, over every body read', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await renderWorld({
      latest: {
        KAAA: observation('KAAA', STALE, { ...HOT, temperature: { unitCode: 5, value: 32 }, station: { a: 1 } }),
        KBBB: observation('KBBB', FRESH, {
          ...HOT,
          temperature: { value: 32 },
          cloudLayers: [null, { amount: 'OVC', base: { unitCode: 5, value: 1500 } }],
        }),
      },
    });
    expect(warnsWith(FIELD_WARN, warn.mock.calls)).toEqual([
      [FIELD_WARN, { service: 'NOAA', fields: ['temperature', 'station', 'cloudLayers', 'cloudLayers.base'] }],
    ]);
  });

  it('names the fields of a list entry too, and logs before the terminal error', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const badEntry = observation('KAAA', minutesAgo(40), { temperature: { unitCode: 5, value: 32 } });
    await expect(
      renderWorld({ latest: { KAAA: {} }, lists: { KAAA: listOf(badEntry) } })
    ).rejects.toThrow('Unable to retrieve current conditions from nearby stations.');
    expect(warnsWith(FIELD_WARN, warn.mock.calls)).toEqual([
      [FIELD_WARN, { service: 'NOAA', fields: ['temperature'] }],
    ]);
  });

  it('a well-formed body logs no warn at all', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await renderFields(HOT, 'imperial');
    expect(warn).not.toHaveBeenCalled();
  });

  it('an undated report is warned about by station id only', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await renderWorld({ latest: { KAAA: mild('KAAA', 'not-a-date', 20) } });
    expect(warn.mock.calls).toEqual([
      ['NOAA observation has no readable time; trying next station', { station: 'KAAA' }],
    ]);
  });
});

describe('6. the cached body', () => {
  it('is not changed by a render, and two calls give the same text', async () => {
    const body = deepFreeze(observation('KAAA', FRESH, {
      ...HOT,
      temperature: { unitCode: 5, value: 32 },
      cloudLayers: [null, { amount: 'OVC', base: { unitCode: 5, value: 1500 } }],
    }));
    const before = structuredClone(body);
    const fakes = buildFakes({ latest: { KAAA: body } });
    const first = await callTool(fakes);
    expect(await callTool(fakes)).toBe(first);
    expect(lineStarting(first, '**Temperature:**')).toContain('NWS gives no readable value');
    expect(lineStarting(first, '**Humidity:**')).toBe('**Humidity:** 70%');
    expect(body).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// Part B — time
// ---------------------------------------------------------------------------

/** Every shape that is not an instant. The last one parses (P2). */
const UNREADABLE_TIMES: Array<[name: string, timestamp: unknown]> = [
  ['text', 'not-a-date'],
  ['a number', 5],
  ['null', null],
  ['absent', ABSENT],
  ['a date only', '2026-08-13'],
  ['no zone', '2026-08-13T10:00:00'],
];

const UNDATED_TIME_LINE = "**Time:** not readable in the station's report";
const UNDATED_WARNING =
  '⚠️ **This observation has no readable time**, so its age is unknown. It may be old.';
const FULL_SUN_HEAT_LINE =
  '🥵 **Heat stress (Extreme):** estimated WBGT 95°F — outdoor exertion is dangerous; rest often, hydrate, and seek shade. *Estimated from temperature and humidity assuming full sun; thresholds vary with acclimatization.*';

/** Everything above the first measurement of an undated report, exactly. */
function undatedHead(id: string): string {
  return (
    '# Current Weather Conditions\n\n' +
    `**Station:** ${stationShown(id)}\n` +
    `${UNDATED_TIME_LINE}\n` +
    `\n${UNDATED_WARNING}\n\n`
  );
}

/** The lines between `**Time:**` and the first measurement, without blanks. */
function notes(text: string): string[] {
  return linesOf(text).filter(
    line => line.startsWith('*Nearest') || line.startsWith('*No report') || line.startsWith('⚠️')
  );
}

function expectNoBrokenTime(text: string): void {
  expect(text).not.toContain('Invalid Date');
  expect(text).not.toContain('NaN');
}

const NOTE_1_BRAVO =
  '*Nearest station (KAAA) gave no readable observation time; showing Bravo Field (KBBB) instead.*';
const NOTE_1_CHARLIE =
  '*Nearest station (KAAA) gave no readable observation time; showing Charlie Field (KCCC) instead.*';
const UNREADABLE_NOTE_BRAVO =
  '*No report could be read from the nearest station (KAAA); showing Bravo Field (KBBB) instead.*';
const UNREADABLE_NOTE_CHARLIE =
  '*No report could be read from the nearest station (KAAA); showing Charlie Field (KCCC) instead.*';
const STALE_WARNING =
  '⚠️ **This observation is 2 days old** — the station may have stopped reporting. Conditions may have changed substantially.';
const TERMINAL_ERROR = 'Unable to retrieve current conditions from nearby stations.';

for (const [name, timestamp] of UNREADABLE_TIMES) {
  describe(`an observation time that is ${name}`, () => {
    it('7. gives way to a dated list entry, with its own time and age', async () => {
      const { text, fakes } = await renderWorld({
        latest: { KAAA: mild('KAAA', timestamp, 30) },
        lists: {
          KAAA: listOf(mild('KAAA', timestamp, 30), mild('KAAA', minutesAgo(40), 21), mild('KAAA', minutesAgo(100), 15)),
        },
      });
      expect(lineStarting(text, '**Temperature:**')).toBe('**Temperature:** 70°F');
      expect(lineStarting(text, '**Time:**')).toMatch(/7:20 AM.* \(40 minutes ago\)$/);
      expect(notes(text)).toEqual([]);
      expect(fakes.noaa.getObservations.mock.calls).toEqual([['KAAA', undefined, undefined, 3]]);
    });

    const uselessLists: Array<[string, unknown]> = [
      ['rejects', REJECTS],
      ['is empty', listOf()],
      ['is not an array', { type: 'FeatureCollection', features: { 0: mild('KAAA', FRESH, 21) } }],
      ['holds only undated members', listOf(mild('KAAA', timestamp, 21), null, 5, mild('KAAA', timestamp, 15))],
    ];
    for (const [listName, list] of uselessLists) {
      it(`8. renders with both sentences when the list ${listName}`, async () => {
        const { text, fakes } = await renderWorld({
          latest: { KAAA: observation('KAAA', timestamp, HOT) },
          lists: { KAAA: list },
        });
        expect(text.startsWith(`${undatedHead('KAAA')}**Conditions:** Sunny\n`)).toBe(true);
        expect(lineStarting(text, '**Temperature:**')).toBe('**Temperature:** 90°F');
        expect(lineStarting(text, '🥵')).toBe(FULL_SUN_HEAT_LINE);
        expect(text).not.toContain(' ago)');
        expectNoBrokenTime(text);
        expect(fakes.noaa.getObservations).toHaveBeenCalledTimes(1);
      });
    }

    it('9. at the nearest station gives way to a fresh next one, and the note says why', async () => {
      const { text } = await renderWorld({
        latest: { KAAA: mild('KAAA', timestamp, 30), KBBB: mild('KBBB', minutesAgo(20), 18) },
      });
      expect(lineStarting(text, '**Station:**')).toBe(`**Station:** ${stationShown('KBBB')}`);
      expect(lineStarting(text, '**Time:**')).toContain('(20 minutes ago)');
      expect(notes(text)).toEqual([NOTE_1_BRAVO]);
      expectNoBrokenTime(text);
    });

    it('10. gives way to a stale next station too, with the stale warning', async () => {
      const { text } = await renderWorld({
        latest: { KAAA: mild('KAAA', timestamp, 30), KBBB: mild('KBBB', STALE, 18) },
      });
      expect(lineStarting(text, '**Station:**')).toBe(`**Station:** ${stationShown('KBBB')}`);
      expect(lineStarting(text, '**Time:**')).toContain('(2 days ago)');
      expect(notes(text)).toEqual([NOTE_1_BRAVO, STALE_WARNING]);
    });

    it('11. is the reason given even when a stale station was passed over as well', async () => {
      const { text } = await renderWorld({
        latest: {
          KAAA: mild('KAAA', timestamp, 30),
          KBBB: mild('KBBB', STALE, 18),
          KCCC: mild('KCCC', minutesAgo(20), 25),
        },
      });
      expect(lineStarting(text, '**Station:**')).toBe(`**Station:** ${stationShown('KCCC')}`);
      expect(notes(text)).toEqual([NOTE_1_CHARLIE]);
    });

    it('11b. is the reason given when the nearest list holds only a stale entry', async () => {
      const lists = { KAAA: listOf(mild('KAAA', STALE, 21)) };
      const { text } = await renderWorld({
        latest: { KAAA: mild('KAAA', timestamp, 30), KBBB: mild('KBBB', minutesAgo(20), 18) },
        lists,
      });
      expect(lineStarting(text, '**Station:**')).toBe(`**Station:** ${stationShown('KBBB')}`);
      expect(notes(text)).toEqual([NOTE_1_BRAVO]);

      // Nothing fresh after it: its own dated entry renders, so no note is due.
      const { text: alone } = await renderWorld({ latest: { KAAA: mild('KAAA', timestamp, 30) }, lists });
      expect(lineStarting(alone, '**Temperature:**')).toBe('**Temperature:** 70°F');
      expect(notes(alone)).toEqual([STALE_WARNING]);
    });

    const emptyReports: Array<[string, unknown]> = [
      ['with no fields', { properties: {} }],
      ['with a nulled core', nulled('KAAA', timestamp)],
    ];
    for (const [emptyName, empty] of emptyReports) {
      it(`11c. is kept from a later station when the nearest is undated ${emptyName}`, async () => {
        const latest = { KAAA: empty, KBBB: observation('KBBB', timestamp, HOT), KCCC: mild('KCCC', timestamp, 18) };
        const { text } = await renderWorld({ latest });
        expect(text.startsWith(undatedHead('KBBB'))).toBe(true);
        expect(lineStarting(text, '**Temperature:**')).toBe('**Temperature:** 90°F');
        expect(lineStarting(text, '🥵')).toBe(FULL_SUN_HEAT_LINE);
        const summary = await callSummary(buildFakes({ latest }));
        expect(lineStarting(summary, '🥵')).toBe(FULL_SUN_HEAT_LINE);
      });
    }

    it('12. at the second station leaves today\'s note about a stale nearest one', async () => {
      const latest = {
        KAAA: mild('KAAA', STALE, 30),
        KBBB: mild('KBBB', timestamp, 18),
        KCCC: mild('KCCC', minutesAgo(20), 25),
      };
      const { text } = await renderWorld({ latest });
      expect(lineStarting(text, '**Station:**')).toBe(`**Station:** ${stationShown('KCCC')}`);
      expect(notes(text)).toHaveLength(1);
      expect(notes(text)[0]).toMatch(
        /^\*Nearest station \(KAAA\) has not reported since Aug 11, 2026.*; showing Charlie Field \(KCCC\) instead\.\*$/
      );

      const { KAAA, KBBB } = latest;
      const { text: without } = await renderWorld({ latest: { KAAA, KBBB } });
      expect(lineStarting(without, '**Station:**')).toBe(`**Station:** ${stationShown('KAAA')}`);
      expect(notes(without)).toEqual([STALE_WARNING]);
    });

    it('13. at the second station leaves the note about a nearest one that failed', async () => {
      const { text } = await renderWorld({
        latest: { KAAA: REJECTS, KBBB: mild('KBBB', timestamp, 18), KCCC: mild('KCCC', minutesAgo(20), 25) },
      });
      expect(lineStarting(text, '**Station:**')).toBe(`**Station:** ${stationShown('KCCC')}`);
      expect(notes(text)).toEqual([UNREADABLE_NOTE_CHARLIE]);
    });

    it('14. at five stations costs three attempts, and the first one renders', async () => {
      const { text, fakes } = await renderWorld({
        latest: Object.fromEntries(
          Object.keys(STATION_NAMES).map((id, i) => [id, mild(id, timestamp, 15 + i)])
        ),
      });
      expect(text.startsWith(undatedHead('KAAA'))).toBe(true);
      expect(lineStarting(text, '**Temperature:**')).toBe('**Temperature:** 59°F');
      expect(fakes.noaa.getLatestObservation.mock.calls).toEqual([['KAAA'], ['KBBB'], ['KCCC']]);
      expect(fakes.noaa.getObservations.mock.calls.map(call => call[0])).toEqual(['KAAA', 'KBBB', 'KCCC']);
    });

    it('16. in every list entry leaves a nulled, dated report as it is today', async () => {
      const latest = { KAAA: nulled('KAAA', minutesAgo(5)) };
      const { text: today } = await renderWorld({ latest });
      const { text } = await renderWorld({ latest, lists: { KAAA: listOf(mild('KAAA', timestamp, 21)) } });
      expect(text).toBe(today);
      expect(lineStarting(text, '**Time:**')).toContain('(5 minutes ago)');
      expect(lineStarting(text, '**Temperature:**')).toBeUndefined();
    });

    it('18. renders in get_weather_summary', async () => {
      const text = await callSummary(buildFakes({ latest: { KAAA: observation('KAAA', timestamp, HOT) } }));
      expect(text).not.toContain('(unavailable)');
      expect(text).toContain(undatedHead('KAAA'));
      expect(lineStarting(text, '**Temperature:**')).toBe('**Temperature:** 90°F');
      expectNoBrokenTime(text);
    });
  });
}

describe('15. a body with no properties object', () => {
  const BODIES: Array<[name: string, body: unknown]> = [
    ['{}', {}],
    ['null', null],
    ['properties null', { properties: null }],
    ['properties an array', { properties: [] }],
    ['properties a string', { properties: 'oops' }],
    ['a string', 'oops'],
  ];
  for (const [name, body] of BODIES) {
    it(`${name}: alone, gives the terminal error`, async () => {
      await expect(renderWorld({ latest: { KAAA: body } })).rejects.toThrow(TERMINAL_ERROR);
    });

    it(`${name}: ahead of a fresh station, a note says it could not be read`, async () => {
      const { text } = await renderWorld({ latest: { KAAA: body, KBBB: mild('KBBB', minutesAgo(20), 18) } });
      expect(lineStarting(text, '**Station:**')).toBe(`**Station:** ${stationShown('KBBB')}`);
      expect(notes(text)).toEqual([UNREADABLE_NOTE_BRAVO]);
    });

    it(`${name}: three of them use up the attempts`, async () => {
      const fakes = buildFakes({
        latest: { KAAA: body, KBBB: body, KCCC: body, KDDD: mild('KDDD', minutesAgo(20), 18) },
      });
      await expect(callTool(fakes)).rejects.toThrow(TERMINAL_ERROR);
      expect(fakes.noaa.getLatestObservation).toHaveBeenCalledTimes(3);
    });

    it(`${name}: a dated list entry renders`, async () => {
      const { text } = await renderWorld({
        latest: { KAAA: body },
        lists: { KAAA: listOf(mild('KAAA', minutesAgo(40), 21)) },
      });
      expect(lineStarting(text, '**Temperature:**')).toBe('**Temperature:** 70°F');
      expect(notes(text)).toEqual([]);
    });

    it(`${name}: ahead of a stale and a fresh station, keeps the sentence a failed fetch gives (A3)`, async () => {
      const rest = { KBBB: mild('KBBB', STALE, 18), KCCC: mild('KCCC', minutesAgo(20), 25) };
      const { text } = await renderWorld({ latest: { KAAA: body, ...rest } });
      const { text: afterFailure } = await renderWorld({ latest: { KAAA: REJECTS, ...rest } });
      expect(text).toBe(afterFailure);
      expect(notes(text)).toEqual([
        '*Nearest station (KAAA) has not reported recently; showing Charlie Field (KCCC) instead.*',
      ]);
    });
  }
});

describe('17. a time with no zone is not read, though it parses (P2)', () => {
  /** Midnight EDT when read as UTC. The host zone is pinned to UTC below. */
  const ZONE_FREE = '2026-08-13T04:00:00';
  const DATED = '2026-08-13T04:00:00Z';
  const ARGS = { include_fire_weather: true, include_normals: true };
  const GRIDPOINT: Props = {
    mixingHeight: { uom: METRE, values: [{ validTime: '2026-08-13T04:00:00+00:00/PT3H', value: 700 }] },
  };
  const savedZone = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = 'UTC';
    vi.setSystemTime(new Date('2026-08-13T04:30:00Z'));
  });
  afterEach(() => {
    if (savedZone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = savedZone;
    }
  });

  async function renderAt(timestamp: string, gridpoint: Props): Promise<{ text: string; fakes: Fakes }> {
    return renderWorld({ latest: { KAAA: observation('KAAA', timestamp, HOT) }, gridpoint }, ARGS);
  }

  it('the same instant with a zone is night, in a season, with normals (non-vacuous)', async () => {
    expect(isSunUp(US_COORDS.latitude, US_COORDS.longitude, new Date(ZONE_FREE))).toBe(false);
    const { text, fakes } = await renderAt(DATED, GRIDPOINT);
    expect(lineStarting(text, '🥵')).toContain('but the sun was down at observation time');
    expect(text).toContain(NO_NWS_FIRE_INDEX_LINE);
    expect(text).toContain('## 📊 Climate Context');
    expect(fakes.openMeteo.getClimateNormals).toHaveBeenCalledTimes(1);
  });

  it('takes the full-sun caveat and has no season and no normals', async () => {
    const { text, fakes } = await renderAt(ZONE_FREE, GRIDPOINT);
    expect(lineStarting(text, '🥵')).toBe(FULL_SUN_HEAT_LINE);
    // The line on the missing indices names no season, so an unread time does not remove it.
    expect(text).toContain(`\n## Fire Weather\n\n${NO_NWS_FIRE_INDEX_LINE}\n\n**Atmospheric Monitoring:**\n**Mixing Height:** `);
    expect(text).not.toContain('Seasonal Fire Risk');
    expect(text).not.toContain('fire weather threats');
    expect(text).not.toContain('regional fire risk');
    expect(text).not.toContain('## 📊 Climate Context');
    expect(fakes.openMeteo.getClimateNormals).not.toHaveBeenCalled();
  });

  it('keeps a published fire index', async () => {
    const haines = { values: [{ validTime: '2026-08-13T04:00:00+00:00/PT3H', value: 5 }] };
    const { text } = await renderAt(ZONE_FREE, { ...GRIDPOINT, hainesIndex: haines });
    expect(text).toContain('\n## Fire Weather\n\n**🟠 Haines Index:** 5 (High)\n');
    expect(text).toContain('\n**Mixing Height:** ');
    expect(text).not.toContain('Seasonal Fire Risk');
  });
});

describe('18. get_weather_summary with a numeric temperature unit', () => {
  it('renders the current section without the temperature', async () => {
    const text = await callSummary(buildFakes({
      latest: { KAAA: observation('KAAA', FRESH, { ...HOT, temperature: { unitCode: 5, value: 32 } }) },
    }));
    expect(text).not.toContain('(unavailable)');
    expect(lineStarting(text, '**Station:**')).toBe(`**Station:** ${stationShown('KAAA')}`);
    expect(lineStarting(text, '**Temperature:**')).toContain('NWS gives no readable value');
    expect(lineStarting(text, '**Humidity:**')).toBe('**Humidity:** 70%');
  });
});
