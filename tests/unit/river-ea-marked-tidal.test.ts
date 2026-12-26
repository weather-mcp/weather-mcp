/**
 * What the England river report says about three kinds of station: a river gauge that the Agency classes
 * as coastal, a river gauge on a lake or reservoir, and a station with no river name whose level the
 * Agency marks as tidal.
 *
 * Raw bodies go through the real `EnvironmentAgencyService` and the real handler; only the HTTP client's
 * `get` is replaced (G286). Distances, limits, names and texts are literals (G160). The clock is fixed,
 * and every station is off the meridian of the query (G269).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { splitUnnamedStations } from '../../src/utils/eaGauges.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-26T12:00:00Z');

/** Positions around 52.5, -1.5. */
const AT_17_5 = { lat: 52.6, long: -1.3 }; // 17.5 km (10.9 mi)
const AT_23_7 = { lat: 52.5, long: -1.15 }; // 23.7 km (14.7 mi)
/** `n` steps east of the query, about 0.68 km each, so that a larger n is farther. */
const east = (n: number): { lat: number; long: number } => ({ lat: 52.5, long: -1.5 + n / 100 });

interface Measure {
  qualifier: unknown;
  unitName: string;
  /** Absent: the measure has no reading. */
  value?: number;
  /** Age of the reading in minutes. */
  age: number;
}
const measure = (qualifier: unknown, unitName: string, value: number, age = 5): Measure => ({ qualifier, unitName, value, age });
const silent = (qualifier: unknown, unitName: string): Measure => ({ qualifier, unitName, age: 0 });

/** One raw station with its readings, and what its detail answer adds. */
interface Sent {
  station: Record<string, unknown>;
  readings: Array<{ measure: string; dateTime: string; value: number }>;
  detail: Record<string, unknown>;
}
function raw(id: string, measures: Measure[], fields: Record<string, unknown>, detail: Record<string, unknown> = {}): Sent {
  const readings: Sent['readings'] = [];
  const list = measures.map(({ qualifier, unitName, value, age }, i) => {
    const measureId = `${id}-${i}`;
    if (value !== undefined) {
      readings.push({ measure: measureId, dateTime: new Date(NOW - age * 60_000).toISOString(), value });
    }
    return { '@id': measureId, qualifier, unitName, parameter: 'level' };
  });
  return { station: { notation: id, measures: list, ...fields }, readings, detail };
}

/** A real service whose client answers from `sent`. */
function serviceFor(sent: Sent[], { detailFails = false, cut = false }: { detailFails?: boolean; cut?: boolean } = {}) {
  const service = new EnvironmentAgencyService();
  const get = vi.fn(async (url: string) => {
    if (url.endsWith('/id/stations')) return { data: { items: sent.map(({ station }) => station) } };
    if (url.endsWith('/data/readings')) {
      const others = Array.from({ length: cut ? 25_001 : 1 }, (_, i) => ({ measure: `other-${i}`, dateTime: '2026-12-26T11:50:00Z', value: 1 }));
      return { data: { items: [...sent.flatMap(({ readings }) => readings), ...others] } };
    }
    if (detailFails) throw Object.assign(new Error('down'), { isAxiosError: true, code: 'ECONNABORTED' });
    const asked = /\/id\/stations\/([^/?]+)$/.exec(url)?.[1];
    const found = sent.find(({ station }) => station.notation === asked);
    if (found === undefined) throw new Error(`not expected: ${url}`);
    return { data: { items: { ...found.station, ...found.detail } } };
  });
  (service as unknown as { client: { get: typeof get } }).client.get = get;
  /** The stations whose detail was asked for. */
  const detailRefs = (): string[] =>
    get.mock.calls.map(([url]) => /\/id\/stations\/([^/?]+)/.exec(url)?.[1]).filter((ref): ref is string => ref !== undefined);
  return { service, get, detailRefs };
}

async function ask(service: EnvironmentAgencyService, args: Record<string, unknown> = {}): Promise<string> {
  const result = await handleGetRiverConditions(
    { latitude: 52.5, longitude: -1.5, source: 'ea', units: 'metric', ...args },
    {} as NOAAService,
    {} as LocationStore,
    {} as GeocodingService,
    {} as OpenMeteoService,
    undefined,
    service
  );
  expect(result.isError).toBeUndefined();
  return textOf(result);
}
const report = (sent: Sent[], args: Record<string, unknown> = {}, options?: Parameters<typeof serviceFor>[1]): Promise<string> =>
  ask(serviceFor(sent, options).service, args);

/** The lines of one gauge block, from its heading to the empty line that ends it. */
function block(text: string, heading: string): string[] {
  const start = text.indexOf(`### ${heading}\n`);
  expect(start, `no block "${heading}"`).toBeGreaterThanOrEqual(0);
  return text.slice(start, text.indexOf('\n\n', start)).split('\n');
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const CORE = 'http://environment.data.gov.uk/flood-monitoring/def/core';
const COASTAL = [`${CORE}/Coastal`, `${CORE}/Station`];
const SINGLE = [`${CORE}/SingleLevel`, `${CORE}/Station`];
const RANGE = { typicalRangeLow: 0.5, typicalRangeHigh: 3 };

const TIDAL_COASTAL =
  '- **Tidal:** the Environment Agency classes this station as coastal, its class for levels at the coast or substantially influenced by tides. The level above may rise and fall with the tide, so it does not show by itself whether the river is high';
const TIDAL_SHOWN =
  '- **Tidal:** the Environment Agency marks this as a tidal level. It can rise and fall with the tide, so it does not show by itself whether the river is high';
const NOT_RETRIEVED =
  "- **Against typical range:** not checked — the Environment Agency's typical range for this gauge could not be retrieved";
const AOD = 'above Ordnance Datum (a water-surface elevation, not river depth)';

describe('the station detail', () => {
  const detailOf = async (detail: Record<string, unknown>) => {
    const { service, get } = serviceFor([raw('X', [measure('Stage', 'm', 1.5)], {}, detail)]);
    const first = await service.getStationDetail('X');
    expect(await service.getStationDetail('X')).toEqual(first);
    expect(get).toHaveBeenCalledTimes(1);
    return first;
  };

  it.each([
    ['an array', COASTAL],
    ['an array with the class last', [`${CORE}/Station`, `${CORE}/Coastal`]],
    ['a string', `${CORE}/Coastal`],
    ['an array with members that are not strings', [null, 7, {}, `${CORE}/Coastal`]]
  ])('reads the class from %s', async (_name, type) => {
    expect(await detailOf({ type })).toStrictEqual({ coastal: true });
    expect(await detailOf({ type, stageScale: 'http://x/stageScale' })).toStrictEqual({ coastal: true });
    expect(await detailOf({ type, stageScale: { datum: 4 } })).toStrictEqual({ coastal: true });
    expect(await detailOf({ type, stageScale: RANGE })).toStrictEqual({
      coastal: true, datum: undefined, scaleMax: undefined, typicalRangeLow: 0.5, typicalRangeHigh: 3
    });
  });

  it.each([
    ['another class', SINGLE],
    ['no type', undefined],
    ['null', null],
    ['an object', { url: `${CORE}/Coastal` }],
    ['members that are not strings', [null, 7, { url: `${CORE}/Coastal` }]],
    ['a class that only ends in the word', `${CORE}/NotCoastal`],
    ['a longer path', `${CORE}/Coastal/x`]
  ])('has no class from %s', async (_name, type) => {
    expect(await detailOf({ type })).toBeNull();
    const withRange = await detailOf({ type, stageScale: RANGE });
    expect(withRange).toMatchObject(RANGE);
    expect(withRange).not.toHaveProperty('coastal');
  });

  it('keeps no reading', async () => {
    const latestReading = { value: 9.87, dateTime: '2026-12-26T11:55:00Z' };
    const entry = await detailOf({ type: COASTAL, stageScale: RANGE, measures: [{ qualifier: 'Stage', latestReading }] });
    expect(Object.keys(entry ?? {}).sort()).toEqual(['coastal', 'datum', 'scaleMax', 'typicalRangeHigh', 'typicalRangeLow']);
    expect(JSON.stringify(entry)).not.toContain('9.87');
  });
});

describe('a river gauge that the Agency classes as coastal', () => {
  const goole = raw('L24013', [measure('Stage', 'mAOD', -0.34)], { riverName: 'River Ouse', label: 'Goole', ...AT_17_5 }, { type: COASTAL });
  const tickton = (type: unknown): Sent =>
    raw('TICK', [measure('Stage', 'mAOD', 1.2)], { riverName: 'Holderness Drain', label: 'Tickton', ...AT_17_5 }, { type, stageScale: RANGE });

  it.each([['metric', '-0.34 m'], ['imperial', '-1.12 ft']])('says so with no range published, in %s', async (units, level) => {
    expect(block(await report([goole], { units }), 'River Ouse — Goole')).toEqual([
      '### River Ouse — Goole',
      '- **Distance:** 17.5 km (10.9 mi)',
      `- **Level:** ${level} ${AOD}`,
      '- **Observed:** 5 minutes ago',
      TIDAL_COASTAL
    ]);
  });

  it('has no range and no comparison where a range is published', async () => {
    const head = ['### Holderness Drain — Tickton', '- **Distance:** 17.5 km (10.9 mi)', `- **Level:** 1.20 m ${AOD}`, '- **Observed:** 5 minutes ago'];
    expect(block(await report([tickton(COASTAL)]), 'Holderness Drain — Tickton')).toEqual([...head, TIDAL_COASTAL]);
    expect(block(await report([tickton(SINGLE)]), 'Holderness Drain — Tickton')).toEqual([
      ...head, '- **Typical range:** 0.50 m to 3.00 m', '- **Against typical range:** within the published typical range'
    ]);
  });

  it('keeps the present line alone when it has a tidal measure', async () => {
    const both = raw('B', [measure('Tidal Level', 'mAOD', 2.36)], { riverName: 'River Tweed', label: 'Berwick', ...AT_17_5 }, { type: COASTAL });
    expect(block(await report([both]), 'River Tweed — Berwick').slice(3)).toEqual(['- **Observed:** 5 minutes ago', TIDAL_SHOWN]);
  });

  it('is not known when the detail request fails', async () => {
    const text = await report([tickton(COASTAL)], {}, { detailFails: true });
    expect(block(text, 'Holderness Drain — Tickton').slice(3)).toEqual(['- **Observed:** 5 minutes ago', NOT_RETRIEVED]);
  });

  it('has no such line without a level', async () => {
    const none = raw('N', [silent('Stage', 'mAOD')], { riverName: 'River Ouse', label: 'Goole', ...AT_17_5 }, { type: COASTAL });
    expect(block(await report([none]), 'River Ouse — Goole').slice(2)).toEqual(['- **Level:** not currently reported by this gauge']);
  });

  it('has the line before the one on a reading that is left out', async () => {
    const bad = raw('N', [measure('Stage', 'm', 5000), measure('Stage', 'mAOD', 1.2)], { riverName: 'River Ouse', label: 'Goole', ...AT_17_5 }, { type: COASTAL, stageScale: RANGE });
    expect(block(await report([bad]), 'River Ouse — Goole').slice(3)).toEqual([
      '- **Observed:** 5 minutes ago',
      TIDAL_COASTAL,
      '- **Not shown:** a reading that this tool would use first, because its date, value or unit cannot be right'
    ]);
  });

  it('is known for the nearest five gauges only', async () => {
    const six = Array.from({ length: 6 }, (_, i) =>
      raw(`G${i + 1}`, [measure('Stage', 'mAOD', 1.2)], { riverName: `River ${i + 1}`, label: 'Weir', ...east(i + 1) }, { type: COASTAL, stageScale: RANGE }));
    const { service, detailRefs } = serviceFor(six);
    const text = await ask(service, { detail: 'full' });
    expect(detailRefs()).toEqual(['G1', 'G2', 'G3', 'G4', 'G5']);
    expect(block(text, 'River 5 — Weir').at(-1)).toBe(TIDAL_COASTAL);
    expect(block(text, 'River 6 — Weir').at(-1)).toBe('- **Observed:** 5 minutes ago');
    expect(text).not.toContain('**Typical range:**');
  });
});

describe('a river gauge on a lake or a reservoir', () => {
  const WATER_BODY = '- **Water body:** a lake or reservoir, not a river. It is counted with the river gauges here';
  const DISTANCE = '- **Distance:** 17.5 km (10.9 mi)';
  const lake = (riverName: unknown, measures = [measure('Stage', 'mASD', 1.5)], fields: Record<string, unknown> = AT_17_5): Sent =>
    raw('W', measures, { riverName, label: 'Weir', ...fields }, { type: SINGLE, stageScale: RANGE });

  it.each([
    'Windermere', 'Bassenthwaite Lake', 'Derwentwater', 'Ullswater', 'Coniston Water', 'Thirlmere Reservoir', 'Haweswater Reservoir', 'Reservoir'
  ])('says that %s is one, and keeps its range and its place in the count', async (name) => {
    const text = await report([lake(name)]);
    expect(text).toContain('📊 **Found 1 river gauge**\n');
    expect(block(text, `${name} — Weir`)).toEqual([
      `### ${name} — Weir`,
      DISTANCE,
      WATER_BODY,
      "- **Level:** 1.50 m above the gauge datum (the gauge's own zero; may not be the water depth)",
      '- **Observed:** 5 minutes ago',
      '- **Typical range:** 0.50 m to 3.00 m',
      '- **Against typical range:** within the published typical range'
    ]);
    expect(block(await report([lake(name, [silent('Stage', 'mASD')])]), `${name} — Weir`)).toEqual([
      `### ${name} — Weir`, DISTANCE, WATER_BODY, '- **Level:** not currently reported by this gauge'
    ]);
  });

  it('says so when the position is not known', async () => {
    expect(block(await report([lake('Windermere', undefined, {})]), 'Windermere — Weir').slice(0, 2)).toEqual(['### Windermere — Weir', WATER_BODY]);
  });

  it('reads every name', async () => {
    expect(block(await report([lake(['Windermere', 'Ullswater'])]), 'Windermere / Ullswater — Weir')).toContain(WATER_BODY);
    expect(await report([lake(['Windermere', 'River Leven'])])).not.toContain('Water body');
  });

  it.each(['Tadburn Lake', 'Dawlish Water', 'Pendle Water', 'windermere', 'River Leven'])('has no such line for %s', async (name) => {
    const text = await report([lake(name)]);
    expect(text).toContain('📊 **Found 1 river gauge**\n');
    expect(block(text, `${name} — Weir`)[2]).toMatch(/^- \*\*Level:\*\* 1\.50 m /);
  });
});

// ---------------------------------------------------------------------------
// Stations with no river name and a level that the Agency marks as tidal
// ---------------------------------------------------------------------------

/** A station with no river name and, unless `measures` says otherwise, a level marked as tidal. */
const marked = (id: string, at: Record<string, unknown>, measures: Measure[] = [measure('Tidal Level', 'mAOD', 2.38)], fields = {}): Sent =>
  raw(id, measures, { label: `${id} quay`, ...at, ...fields });
const other = (id: string, at: Record<string, unknown>, measures: Measure[] = [measure('Stage', 'm', 1.5)]): Sent =>
  raw(id, measures, { label: `${id} pumps`, ...at });
const tide = (id: string, at: Record<string, unknown>, measures: Measure[] = [measure('Tidal Level', 'mAOD', 1.93)]): Sent =>
  raw(id, measures, { riverName: 'Tide', label: `${id} pier`, ...at });
const borehole = (id: string, at: Record<string, unknown>): Sent =>
  raw(id, [measure('Groundwater', 'mAOD', 34.11)], { riverName: 'Groundwater Level', label: id, ...at });
const river = (id: string, at: Record<string, unknown>): Sent => raw(id, [measure('Stage', 'm', 2)], { riverName: `River ${id}`, label: id, ...at });

const stationLines = (text: string): string[] => text.split('\n').filter((line) => line.startsWith('- **Station'));
const printedIds = (text: string): string[] => stationLines(text).map((line) => /^- \*\*Station (\S+):/.exec(line)?.[1] ?? '?');
const notes = (text: string): string[] => text.split('\n').filter((line) => line.startsWith('*Note: '));
/** The paragraph after the heading of the section. */
const opening = (text: string): string => {
  const paragraphs = text.split('\n\n');
  return paragraphs[paragraphs.indexOf(HEADING) + 1];
};
/** The answer from its source line to the line before the credits. */
const body = (text: string): string => text.slice(text.indexOf('**Source:**'), text.indexOf('\n---\n'));

const HEADING = '## Level stations with no river name';
const WATER_SOURCE = '**Source:** Environment Agency water level observations';
const RIVER_SOURCE = '**Source:** Environment Agency real-time river level gauges (observed, 15-minute)';
const GLOFAS =
  'Try a larger `radius`, or use `source: "openmeteo"` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.';
const NOT_ALL_CLEAR = `This is not an all-clear: rivers here may be in flood. ${GLOFAS}`;
const NO_NAME =
  'The Environment Agency gives no river name for these stations, so this tool cannot say which water each one measures, and no level here is given as a river level.';
const T = 'A level marked as tidal can rise and fall with the tide.';
const NO_RANGE = 'No level here is compared with a typical range, so none of them shows whether there is a flood.';
const BESIDE = 'One can stand beside a gauge listed above and measure from a different zero.';
const PLACES = 'Some are at pumping stations, boreholes, reservoirs or the coast.';
const PLACES_BESIDE =
  'Some are at pumping stations, boreholes, reservoirs or the coast, and one can stand beside a gauge listed above and measure from a different zero.';
const FOR_OTHERS = 'For other stations the water body is not stated. No level here is given as a river level.';

describe('two stations at Leith, marked as tidal, with no river gauge', () => {
  const leith = [
    marked('E70124', AT_17_5, [measure('Tidal Level', 'm', 5.28, 43)], { label: 'Leith' }),
    marked('E70839', AT_17_5, [measure('Tidal Level', 'mAOD', 2.38, 43)], { label: 'Leith' })
  ];

  it.each([['metric', '5.28 m', '2.38 m'], ['imperial', '17.32 ft', '7.81 ft']])('lists both levels, in %s', async (units, first, second) => {
    const { service, detailRefs } = serviceFor(leith);
    const text = await ask(service, { units });
    expect(body(text)).toBe(
      [
        WATER_SOURCE,
        '**No gauge with a river name was found within 25 km, but 2 level stations without one report a level.**',
        HEADING,
        `${NO_NAME} ${T} ${NO_RANGE}`,
        `- **Station E70124:** Leith, 17.5 km (10.9 mi) away. Level marked as tidal ${first} (zero point not stated; may not be the water depth), water body not stated, observed 43 minutes ago.\n` +
          `- **Station E70839:** Leith, 17.5 km (10.9 mi) away. Level marked as tidal ${second} ${AOD}, water body not stated, observed 43 minutes ago.`,
        `${NOT_ALL_CLEAR}\n`
      ].join('\n\n')
    );
    expect(text).not.toMatch(/Found|✅/);
    expect(detailRefs()).toEqual([]);
  });
});

describe('which level marked as tidal is listed', () => {
  /** The listed level of a station beside a control that is always listed. */
  const listedOf = async (measures: Measure[], fields = {}): Promise<string | undefined> => {
    const text = await report([marked('X', AT_17_5, measures, fields), other('CONTROL', AT_23_7)]);
    expect(printedIds(text)).toContain('CONTROL');
    return stationLines(text).find((line) => line.startsWith('- **Station X:**'))?.replace(/^.* away\. /, '');
  };

  it.each([
    ['m', '2.00 m (zero point not stated; may not be the water depth)'],
    ['mASD', "2.00 m above the gauge datum (the gauge's own zero; may not be the water depth)"],
    ['mAOD', `2.00 m ${AOD}`]
  ])('is one in %s', async (unitName, shown) => {
    expect(await listedOf([measure('Tidal Level', unitName, 2)])).toBe(
      `Level marked as tidal ${shown}, water body not stated, observed 5 minutes ago.`
    );
  });

  it('is one at most 360 minutes old', async () => {
    expect(await listedOf([measure('Tidal Level', 'm', 2, 360)])).toMatch(/^Level marked as tidal 2\.00 m /);
    expect(await listedOf([measure('Tidal Level', 'm', 2, 361)])).toBeUndefined();
  });

  it.each([
    ['in mm', [measure('Tidal Level', 'mm', 2)]],
    ['in m3/s', [measure('Tidal Level', 'm3/s', 2)]],
    ['in another case', [measure('Tidal level', 'm', 2)]],
    ['of a Stage beside a silent tidal measure', [measure('Stage', 'm', 2), silent('Tidal Level', 'm')]],
    ['of a Stage beside a tidal measure in another unit', [measure('Stage', 'm', 2), measure('Tidal Level', 'mm', 2)]],
    ['beside a reservoir measure', [measure('Tidal Level', 'm', 2), silent('Reservoir Level', 'm')]],
    ['beside a sump measure', [measure('Tidal Level', 'm', 2), silent('Sump Level', 'm')]],
    ['beside a groundwater measure', [measure('Tidal Level', 'm', 2), silent('Groundwater', 'm')]]
  ])('is never one %s', async (_name, measures) => {
    expect(await listedOf(measures)).toBeUndefined();
  });

  it('is the tidal one beside a Stage that comes first in the order', async () => {
    expect(await listedOf([measure('Stage', 'm', 9), measure('Tidal Level', 'mAOD', 2)])).toMatch(/^Level marked as tidal 2\.00 m above Ordnance/);
  });

  it('says that a first reading is left out', async () => {
    expect(await listedOf([measure('Tidal Level', 'm', 5000), measure('Tidal Level', 'mAOD', 2)])).toBe(
      `Level marked as tidal 2.00 m ${AOD}, water body not stated, observed 5 minutes ago. ` +
        'A reading that this tool would use first is not shown, because its date or value cannot be right.'
    );
  });

  it('is never one at a station whose river name cannot be read', () => {
    // Through the pure function: the service drops such a station from its list.
    const sent = [marked('BAD', {}, undefined, { riverName: {} }), marked('GOOD', {})];
    const readings = new Map(sent.flatMap((entry) => entry.readings).map(({ measure: id, ...reading }) => [id, reading]));
    const split = splitUnnamedStations(sent.map(({ station }) => ({ station, distanceKm: 1 })), readings, new Date(NOW));
    expect(split.listed.map(({ station }) => station.notation)).toEqual(['GOOD']);
    expect(split.notListed.map(({ station }) => station.notation)).toEqual(['BAD']);
  });
});

describe('a record that is the difference between two gauges', () => {
  const level = [measure('Tidal Level', 'm', 0.017)];
  const LEFT = (name: string) =>
    `*Note: 1 more level station within 25 km has no river name and is not listed. It is ${name}, 17.5 km (10.9 mi) away. This tool found no current stage reading for it that it can show.*`;

  it.each([
    ['the notation', 'DIFF_1', {}],
    ['the station reference only', '0001', { stationReference: 'DIFF_1' }],
    ['lower case', 'diff_1', {}],
    ['the notation after an invisible character', '\u200bDIFF_TB2_TB1', {}],
    ['the station reference only, after an invisible character', '0001', { stationReference: '\u200bDIFF_TB2_TB1' }]
  ])('has no line by %s, and stays in the counts', async (_name, id, fields) => {
    const alone = await report([marked(id, AT_17_5, level, fields)]);
    expect(stationLines(alone)).toEqual([]);
    expect(alone).toContain('1 Environment Agency monitoring station was found nearby, but it does not publish a river name');
    expect(alone).toContain('That is an absence of river gauging, not an all-clear.');
    const text = await report([marked(id, AT_17_5, level, fields), other('S', AT_23_7, [silent('Stage', 'm')])]);
    expect(text).toContain('2 level stations were found, 1 of them marked as tidal.');
    expect(text).not.toContain('0.02 m');
  });

  it('has no line for a Stage either', async () => {
    const text = await report([other('DIFF_1', AT_17_5), marked('E1', AT_23_7)]);
    expect(printedIds(text)).toEqual(['E1']);
    expect(notes(text)).toEqual([LEFT('DIFF_1 pumps')]);
  });

  it('has no level under the tide, as a borehole or as a river gauge', async () => {
    const underTide = await report([tide('DIFF_1', AT_17_5), marked('E1', AT_23_7)]);
    expect(printedIds(underTide)).toEqual(['E1']);
    expect(notes(underTide)).toEqual([
      '*Note: 1 station on the tide or the coast within 25 km has no current level that this tool can show: DIFF_1 pier, 17.5 km (10.9 mi) away. This does not mean that the level is normal.*'
    ]);
    expect(printedIds(await report([borehole('DIFF_1', AT_17_5), marked('E1', AT_23_7)]))).toEqual(['E1']);
    const gauge = await report([river('DIFF_1', AT_17_5)]);
    expect(gauge).toContain('📊 **Found 1 river gauge**');
    expect(gauge).not.toContain('2.00 m');
  });

  it('is not one by the first letters alone', async () => {
    expect(printedIds(await report([marked('DIFFORD', AT_17_5)]))).toEqual(['DIFFORD']);
  });
});

describe('the limits of the three kinds', () => {
  /** `count` stations of each kind, in turn, so that the nearest ones are of every kind. */
  const mixed = (count: number, kinds: Array<(id: string, at: Record<string, unknown>) => Sent>): Sent[] =>
    Array.from({ length: count }, (_, i) =>
      kinds.map((make, k) => make(`${'MTO'[[marked, tide, other].indexOf(make as typeof marked)]}${i + 1}`, { lat: 52.5, long: -1.5 + (i * kinds.length + k + 1) / 1000 }))
    ).flat();
  const ids = (count: number, letters: string): string[] =>
    Array.from({ length: count }, (_, i) => [...letters].map((letter) => `${letter}${i + 1}`)).flat();

  it.each(['summary', 'standard'])('gives each kind five lines at %s', async (detail) => {
    const text = await report(mixed(7, [marked, tide, other]), { detail });
    expect(printedIds(text)).toEqual(ids(5, 'MTO'));
    expect(text).toContain('but 21 level stations without one report a level.**');
    expect(notes(text)).toEqual([
      '*Note: 6 additional level stations with no river name found within radius (showing up to 5 tide and coast stations, up to 5 stations with a level marked as tidal and up to 5 others, the nearest of each, only — use detail="full" for more)*'
    ]);
  });

  it('gives each kind 25 lines at full', async () => {
    const text = await report([...mixed(30, [marked, tide, other]), river('A', AT_17_5)], { detail: 'full' });
    expect(printedIds(text)).toEqual(ids(25, 'MTO'));
    expect(text).toContain('📊 **Found 1 river gauge**\n\nAlso 90 level stations with no river name that report a level');
    expect(notes(text)).toEqual([
      '*Note: 15 additional level stations with no river name found within radius (showing up to 25 tide and coast stations, up to 25 stations with a level marked as tidal and up to 25 others, the nearest of each)*'
    ]);
  });

  it.each([
    ['marked ones and others', [marked, other], 'MO', 4, 'up to 5 stations with a level marked as tidal and up to 5 others, the nearest of each,'],
    ['marked ones alone', [marked], 'M', 2, 'up to 5 stations with a level marked as tidal and up to 5 others, the nearest of each,'],
    ['tide stations and others', [tide, other], 'TO', 4, 'up to 5 tide and coast stations and up to 5 others, the nearest of each,'],
    ['others alone', [other], 'O', 2, 'nearest 5']
  ])('names the kinds that are there: %s', async (_name, kinds, letters, over, shown) => {
    const text = await report(mixed(7, kinds));
    expect(printedIds(text)).toEqual(ids(5, letters));
    expect(notes(text)).toEqual([
      `*Note: ${over} additional level stations with no river name found within radius (showing ${shown} only — use detail="full" for more)*`
    ]);
  });
});

describe('the first words and the source line', () => {
  it.each([
    ['a marked one', [marked('M', east(1))], `${NO_NAME} ${T} ${NO_RANGE}`, `${NO_NAME} ${BESIDE} ${T} ${NO_RANGE}`],
    [
      'a marked one and a tide station', [marked('M', east(1)), tide('E', east(2))],
      `Stations on the tide or the coast are identified separately. ${FOR_OTHERS} ${T} ${NO_RANGE}`,
      `Stations on the tide or the coast are identified separately. ${FOR_OTHERS} ${BESIDE} ${T} ${NO_RANGE}`
    ],
    [
      'a marked one and a Stage', [marked('M', east(1)), other('O', east(2))],
      `${NO_NAME} ${PLACES} ${T} ${NO_RANGE}`, `${NO_NAME} ${PLACES_BESIDE} ${T} ${NO_RANGE}`
    ],
    [
      'a marked one and a borehole', [marked('M', east(1)), borehole('B', east(2))],
      `Groundwater levels are identified separately. ${FOR_OTHERS} ${PLACES} ${T} ${NO_RANGE}`,
      `Groundwater levels are identified separately. ${FOR_OTHERS} ${PLACES_BESIDE} ${T} ${NO_RANGE}`
    ]
  ] as Array<[string, Sent[], string, string]>)('are for %s, without and with a river gauge', async (_name, sent, alone, beside) => {
    const without = await report(sent);
    expect(opening(without)).toBe(alone);
    expect(without).toContain(`${WATER_SOURCE}\n\n`);
    expect(without).toContain(`\n\n${NOT_ALL_CLEAR}\n`);
    const withRiver = await report([...sent, river('A', east(3))]);
    expect(opening(withRiver)).toBe(beside);
    expect(withRiver).toContain(`${WATER_SOURCE}\n\n📊 **Found 1 river gauge**\n\nAlso ${sent.length} level station`);
  });

  it('keep the present text and source line with no marked one', async () => {
    const text = await report([other('O', east(1))]);
    expect(opening(text)).toBe(`${NO_NAME} ${PLACES} ${NO_RANGE}`);
    expect(text).toContain(`${RIVER_SOURCE}\n\n`);
  });
});

describe('a marked station with no level to show', () => {
  const none = marked('M', AT_17_5, [silent('Tidal Level', 'mAOD')]);

  it.each([false, true])('is not named beside river gauges or beside a listed station (cut readings: %s)', async (cut) => {
    for (const rest of [[river('A', AT_23_7)], [other('O', AT_23_7)]]) {
      expect(await report([none, ...rest], {}, { cut })).toBe(await report(rest, {}, { cut }));
    }
  });

  it('is counted beside a silent station that is not tidal', async () => {
    expect(body(await report([none, other('S', AT_23_7, [silent('Stage', 'm')])]))).toBe(
      `${RIVER_SOURCE}\n\n**The Environment Agency has level stations within 25 km, but gives no river name for them.**\n\n` +
        '2 level stations were found, 1 of them marked as tidal. The other one is S pumps, 23.7 km (14.7 mi) away. This tool found no current stage reading for them that it can show.\n\n' +
        `${NOT_ALL_CLEAR}\n`
    );
  });

  it('is counted beside a silent tide station', async () => {
    const text = await report([none, tide('E', AT_23_7, [silent('Tidal Level', 'mAOD')])]);
    expect(text).toContain('The Environment Agency has 1 level station here that it marks as tidal and does not list under the name of any water.\n');
    expect(text).toContain(NOT_ALL_CLEAR);
  });

  it.each([false, true])('has the present answer alone (cut readings: %s)', async (cut) => {
    expect(body(await report([none], {}, { cut }))).toBe(
      `${RIVER_SOURCE}\n\n**No Environment Agency river gauges were found within 25 km.**\n\n` +
        '1 Environment Agency monitoring station was found nearby, but it does not publish a river name — they are tidal or coastal gauges, which this tool does not report as river levels.\n\n' +
        `That is an absence of river gauging, not an all-clear. ${GLOFAS}\n`
    );
  });
});
