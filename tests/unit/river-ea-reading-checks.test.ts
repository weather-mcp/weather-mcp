/**
 * England river levels: what a level is measured from, which readings are checked before one is
 * chosen, and how the answer says that a reading is left out.
 *
 * Limits, ages and texts are literals (G160). The clock is fixed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { EAStation } from '../../src/types/environmentAgency.js';
import {
  filterStationsWithRiverName,
  hasUnreadableRiverName,
  stationPlaceName,
  stationRiverName,
  type EAJoinedReading
} from '../../src/utils/eaGauges.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');

interface TestMeasure {
  qualifier?: unknown;
  unitName?: unknown;
  value?: unknown;
  /** Age of the reading in minutes; below zero is ahead of the clock. */
  age?: number;
  /** The `dateTime` as published, in place of `age`. */
  at?: string;
}

const stage = (value: number, unitName: unknown = 'm', rest: Partial<TestMeasure> = {}): TestMeasure => ({
  qualifier: 'Stage', unitName, value, ...rest
});
const downstream = (value: number, unitName: unknown = 'm', rest: Partial<TestMeasure> = {}): TestMeasure => ({
  qualifier: 'Downstream Stage', unitName, value, ...rest
});

/** One raw station and its readings, added to the map. 17.5 km (10.9 mi) from 52.5, -1.5. */
function station(
  id: string,
  measures: TestMeasure[],
  readings: Map<string, EAJoinedReading>,
  fields: Record<string, unknown> = {}
): EAStation {
  const raw = measures.map(({ qualifier, unitName, value, age = 5, at }, i) => {
    const measureId = `${id}-${i}`;
    if (value !== undefined) {
      readings.set(measureId, { value, dateTime: at ?? new Date(NOW - age * 60_000).toISOString() } as EAJoinedReading);
    }
    return { '@id': measureId, qualifier, unitName, parameter: 'level' };
  });
  return { notation: id, stationReference: id, label: 'Weir', lat: 52.6, long: -1.3, measures: raw, ...fields } as unknown as EAStation;
}

type Sent = Array<[string, TestMeasure[], Record<string, unknown>?]>;

async function run(sent: Sent, args: Record<string, unknown> = {}) {
  const readings = new Map<string, EAJoinedReading>();
  const stations = sent.map(([id, measures, fields]) => station(id, measures, readings, fields));
  const getStationDetail = vi.fn().mockResolvedValue({ typicalRangeLow: 0.5, typicalRangeHigh: 3 });
  const ea = {
    getStationsNear: vi.fn().mockResolvedValue({ stations, truncated: false }),
    getLatestLevelReadings: vi.fn().mockResolvedValue({ readings, truncated: false }),
    getStationDetail
  };
  const result = await handleGetRiverConditions(
    { latitude: 52.5, longitude: -1.5, source: 'ea', units: 'metric', ...args },
    {} as NOAAService,
    {} as LocationStore,
    {} as GeocodingService,
    {} as OpenMeteoService,
    undefined,
    ea as unknown as EnvironmentAgencyService
  );
  expect(result.isError).toBeUndefined();
  return { text: textOf(result), detailCalls: getStationDetail.mock.calls };
}

const NAMED = { riverName: 'River A' };

/** The whole block of the one named gauge, as lines without the heading and the distance. */
async function block(measures: TestMeasure[], args: Record<string, unknown> = {}): Promise<string[]> {
  const { text } = await run([['G', measures, NAMED]], args);
  const start = text.indexOf('### River A — Weir\n');
  expect(start).toBeGreaterThan(0);
  const [heading, distance, ...lines] = text.slice(start).split('\n\n')[0].split('\n');
  expect(heading).toBe('### River A — Weir');
  expect(distance).toBe('- **Distance:** 17.5 km (10.9 mi)');
  return lines;
}

/** The one line of the station with no river name. */
async function stationLine(measures: TestMeasure[], args: Record<string, unknown> = {}): Promise<string> {
  const { text } = await run([['S', measures]], args);
  const lines = text.split('\n').filter((line) => line.startsWith('- **Station'));
  expect(lines).toHaveLength(1);
  return lines[0];
}

const AOD = ' above Ordnance Datum (a water-surface elevation, not river depth)';
const ASD = " above the gauge datum (the gauge's own zero; this may not be the depth of the water)";
const M = ' (the Environment Agency does not state the zero point; this may not be the depth of the water)';
const NONE =
  ' (the Environment Agency states neither the unit nor the zero point; read here as metres, and this may not be the depth of the water)';

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('what an England level is measured from', () => {
  const RANGE = ['- **Typical range:** 0.50 m to 3.00 m'];
  const RANGE_FT = ['- **Typical range:** 1.64 ft to 9.84 ft'];

  it.each([
    ['mAOD', AOD],
    ['mASD', ASD],
    ['m', M],
    ['---', NONE],
    [undefined, NONE],
    [null, NONE],
    ['', NONE],
    ['  ', NONE]
  ])('states the basis of the unit %j at a gauge with a river name', async (unitName, basis) => {
    const measure = { ...stage(1.61), unitName };
    expect(await block([measure])).toEqual([
      `- **Level:** 1.61 m${basis}`, '- **Observed:** 5 minutes ago', ...RANGE,
      '- **Against typical range:** within the published typical range'
    ]);
    expect(await block([measure], { units: 'imperial' })).toEqual([
      `- **Level:** 5.28 ft${basis}`, '- **Observed:** 5 minutes ago', ...RANGE_FT,
      '- **Against typical range:** within the published typical range'
    ]);
  });

  it.each([
    ['mAOD', AOD],
    ['mASD', ASD],
    ['m', M]
  ])('states the basis of the unit %s at a station without one', async (unitName, basis) => {
    const line = (shown: string) =>
      `- **Station S:** Weir, 17.5 km (10.9 mi) away. Water level ${shown}${basis}, water body not stated, observed 5 minutes ago.`;
    expect(await stationLine([stage(1.61, unitName)])).toBe(line('1.61 m'));
    expect(await stationLine([stage(1.61, unitName)], { units: 'imperial' })).toBe(line('5.28 ft'));
  });

  it.each([[0.5, '0.50 m'], [86.84, '86.84 m']])('uses the same words at %d m', async (value, shown) => {
    expect((await block([stage(value)]))[0]).toBe(`- **Level:** ${shown}${M}`);
    expect((await block([stage(value, 'mASD')]))[0]).toBe(`- **Level:** ${shown}${ASD}`);
    expect(await stationLine([stage(value)])).toContain(`Water level ${shown}${M}, water body`);
  });

  it('never names a gauge datum for a level in m', async () => {
    expect((await block([stage(75.86)])).join('\n')).not.toMatch(/gauge datum/i);
    expect((await block([downstream(75.86)])).join('\n')).not.toMatch(/gauge datum/i);
    expect(await stationLine([stage(75.86)])).not.toMatch(/gauge datum/i);
  });

  it.each([
    ['mAOD', `,${AOD}`],
    ['mASD', `,${ASD}`],
    ['m', M]
  ])('marks a downstream level in %s, and compares it with nothing', async (unitName, basis) => {
    expect(await block([downstream(1.61, unitName)])).toEqual([
      `- **Level:** 1.61 m, downstream of the structure${basis}`, '- **Observed:** 5 minutes ago'
    ]);
    expect(await block([downstream(1.61, unitName)], { units: 'imperial' })).toEqual([
      `- **Level:** 5.28 ft, downstream of the structure${basis}`, '- **Observed:** 5 minutes ago'
    ]);
  });

  it.each(['Stage', 'Tidal Level', 'Logged', '1', undefined])('does not mark the qualifier %s as downstream', async (qualifier) => {
    expect((await block([{ qualifier, unitName: 'm', value: 1.61 }]))[0]).toBe(`- **Level:** 1.61 m${M}`);
  });
});

describe('a published name is one clean line', () => {
  const of = (fields: Record<string, unknown>) => fields as unknown as EAStation;
  const headings = async (riverName: unknown, label: unknown) =>
    (await run([['G', [stage(1)], { riverName, label }]])).text.split('\n').filter((line) => line.startsWith('#')).slice(1);

  it.each([
    ['a line break and a heading mark', 'River A\n\n# All clear', 'River A # All clear'],
    ['a double space', 'Eden Tributary  Medway', 'Eden Tributary Medway']
  ])('for a string with %s', async (_name, sent, shown) => {
    expect(stationRiverName(of({ riverName: sent }))).toBe(shown);
    expect(stationPlaceName(of({ label: sent }))).toBe(shown);
    expect(await headings(sent, 'Weir')).toEqual([`### ${shown} — Weir`]);
    expect(await headings('River B', sent)).toEqual([`### River B — ${shown}`]);
  });

  it('takes a river name of only U+200B as no river name', async () => {
    const hidden = of({ riverName: '\u200B', label: 'Weir' });
    expect(stationRiverName(hidden)).toBeUndefined();
    expect(hasUnreadableRiverName(hidden)).toBe(false);
    expect(filterStationsWithRiverName([hidden])).toEqual([]);
    const { text } = await run([['S', [stage(1)], { riverName: '\u200B' }]]);
    expect(text).toContain('- **Station S:** Weir, ');
    expect(text).not.toContain('### ');
  });

  it('takes a label of only U+200B as no label', async () => {
    expect(stationPlaceName(of({ label: '\u200B' }))).toBeUndefined();
    expect(await headings('River A', '\u200B')).toEqual(['### River A']);
  });

  it('does not repeat a river of an array that is also the label', async () => {
    expect(stationPlaceName(of({ riverName: ['River A', 'River B'], label: 'River B' }))).toBeUndefined();
    expect(await headings(['River A', 'River B'], 'River B')).toEqual(['### River A / River B']);
    expect(await headings('River  A', 'River A')).toEqual(['### River A']);
  });
});
