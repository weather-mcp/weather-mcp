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
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-26T12:00:00Z');

/** Positions around 52.5, -1.5. */
const AT_17_5 = { lat: 52.6, long: -1.3 }; // 17.5 km (10.9 mi)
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
