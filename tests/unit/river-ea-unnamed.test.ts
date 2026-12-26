/**
 * Level stations in England for which the Environment Agency gives no river name: which of them
 * have a level to show, and how the river report shows it.
 *
 * Distances, limits and texts are literals (G160). Nothing in these tests reads the clock of the
 * computer for a boundary: the pure function takes a fixed `now`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { EAStation } from '../../src/types/environmentAgency.js';
import {
  EA_LOGGER_FLOOR_VALUE,
  splitUnnamedStations,
  type EAJoinedReading,
  type EAStationInRadius
} from '../../src/utils/eaGauges.js';
import { textOf } from '../helpers/toolResult.js';

interface TestMeasure {
  qualifier?: unknown;
  unitName?: unknown;
  /** The reading; left out, the measure has none. */
  value?: unknown;
  /** Age of the reading in minutes. */
  age?: number;
  /** A `dateTime` as published, in place of `age`. */
  at?: unknown;
}

interface TestStation {
  measures?: TestMeasure[];
  /** Fields that replace the default ones, as published. */
  fields?: Record<string, unknown>;
}

/** Raw stations and the readings file of the same moment. */
function network(now: number, sent: Array<[string, TestStation]>) {
  const readings = new Map<string, EAJoinedReading>();
  const stations = sent.map(([id, { measures = [], fields = {} }]) => {
    const raw = measures.map(({ qualifier, unitName, value, age = 5, at }, i) => {
      const measureId = `${id}-${i}`;
      if (value !== undefined) {
        const dateTime = at ?? new Date(now - age * 60_000).toISOString();
        readings.set(measureId, { value, dateTime } as EAJoinedReading);
      }
      return { '@id': measureId, qualifier, unitName, parameter: 'level' };
    });
    return { notation: id, stationReference: id, label: id, lat: 52.6, long: -1.3, measures: raw, ...fields } as unknown as EAStation;
  });
  return { stations, readings };
}

const NOW = Date.parse('2026-12-24T12:00:00Z');
const stage = (value: unknown = 1.5, unitName: unknown = 'm', age = 5): TestMeasure => ({ qualifier: 'Stage', unitName, value, age });
const downstream = (value: unknown = 0.8, unitName: unknown = 'm', age = 5): TestMeasure => ({
  qualifier: 'Downstream Stage', unitName, value, age
});

/** Split one station beside a control that must always be listed. */
function splitOne(station: TestStation) {
  const { stations, readings } = network(NOW, [['X', station], ['CONTROL', { measures: [stage(9.99)] }]]);
  const selection = stations.map((s) => ({ station: s, distanceKm: 1 }));
  const { listed, notListed } = splitUnnamedStations(selection, readings, new Date(NOW));
  expect(listed.map(({ station: s }) => s.notation)).toContain('CONTROL');
  const own = listed.find(({ station: s }) => s.notation === 'X');
  return { listed: own?.selected, notListed: notListed.map(({ station: s }) => s.notation) };
}

function expectListed(station: TestStation, qualifier: string, unitName: string, value: number) {
  const result = splitOne(station);
  expect(result.listed).toMatchObject({ qualifier, unitName, value });
  expect(result.notListed).toEqual([]);
}

function expectNotListed(station: TestStation) {
  const result = splitOne(station);
  expect(result.listed).toBeUndefined();
  expect(result.notListed).toEqual(['X']);
}

describe('splitUnnamedStations', () => {
  it.each(['Stage', 'Downstream Stage', 'Tidal Level'])('lists the qualifier %s', (qualifier) => {
    expectListed({ measures: [{ qualifier, unitName: 'm', value: 1.5 }] }, qualifier, 'm', 1.5);
  });

  it.each([
    'TIDAL', 'Groundwater', 'Reservoir Level', 'Sump Level', '1', 'Logged', '', undefined, 'stage', 'Stage ', 7
  ])('does not list the qualifier %s', (qualifier) => {
    expectNotListed({ measures: [{ qualifier, unitName: 'm', value: 1.5 }] });
  });

  it.each(['m', 'mASD', 'mAOD'])('lists the unit %s', (unitName) => {
    expectListed({ measures: [stage(1.5, unitName)] }, 'Stage', unitName, 1.5);
  });

  it.each(['---', 'mBDAT', 'm3/s', 'M', null, ''])('does not list the unit %s', (unitName) => {
    expectNotListed({ measures: [stage(1.5, unitName)] });
  });

  it('does not list a measure with no unit field', () => {
    expectNotListed({ measures: [{ qualifier: 'Stage', value: 1.5 }] });
  });

  it('lists the Tidal Level and never a Stage beside it', () => {
    expectListed({ measures: [stage(), { qualifier: 'Tidal Level', unitName: 'mAOD', value: 2 }] }, 'Tidal Level', 'mAOD', 2);
    expectNotListed({ measures: [stage(), { qualifier: 'Tidal Level', unitName: 'mAOD' }] });
    expectNotListed({ measures: [{ qualifier: 'Tidal Level', unitName: 'mAOD' }, stage()] });
  });

  it.each(['TIDAL', 'High tidal stage', 'Groundwater', 'Reservoir Level', 'Sump Level'])(
    'does not list a Stage beside a %s measure, with or without a reading of its own',
    (qualifier) => {
      expectNotListed({ measures: [stage(), { qualifier, unitName: 'mAOD', value: 2 }] });
      expectNotListed({ measures: [stage(), { qualifier, unitName: 'mAOD' }] });
      expectNotListed({ measures: [{ qualifier, unitName: 'mAOD' }, stage()] });
    }
  );

  it.each(['Logged', '1', '', undefined])('lists a Stage beside a %s measure, which is not read', (qualifier) => {
    expectListed({ measures: [{ qualifier, unitName: 'm', value: 7, age: 0 }, stage()] }, 'Stage', 'm', 1.5);
  });

  it('reads the unit of each measure on its own', () => {
    expectListed({ measures: [stage(7, '---', 0), stage(1.5, 'mAOD')] }, 'Stage', 'mAOD', 1.5);
    expectListed({ measures: [stage(7, 'mBDAT', 0), downstream(0.8)] }, 'Downstream Stage', 'm', 0.8);
  });

  it.each(['X PS', 'X TIDAL', 'X RESERVOIR', 'X GROUNDWATER'])('never decides by the label %s', (label) => {
    expectListed({ measures: [stage()], fields: { label } }, 'Stage', 'm', 1.5);
  });

  it('lists a reading 360 minutes old and not one 361 minutes old', () => {
    expectListed({ measures: [stage(1.5, 'm', 360)] }, 'Stage', 'm', 1.5);
    expectNotListed({ measures: [stage(1.5, 'm', 361)] });
  });

  it.each([
    ['no reading', { qualifier: 'Stage', unitName: 'm' }],
    ['an unreadable time', { ...stage(), at: 'yesterday' }],
    ['a time that is not a string', { ...stage(), at: 7 }],
    ['a value that is not a number', stage('1.5')],
    ['a null value', stage(null)],
    ['an infinite value', stage(Infinity)]
  ])('does not list %s', (_name, measure) => {
    expectNotListed({ measures: [measure] });
  });

  it.each([[[]], [undefined], [null], ['text'], [[null, 7]]])('does not list a station whose measures are %j', (measures) => {
    expectNotListed({ fields: { measures } });
  });

  it('reads a single measure that is an object', () => {
    const measures = { qualifier: 'Stage', unitName: 'm', latestReading: { value: 2.5, dateTime: '2026-12-24T11:50:00Z' } };
    const result = splitOne({ fields: { measures } });
    expect(result.listed).toMatchObject({ value: 2.5, ageMinutes: 10 });
  });

  it('takes Stage, then Downstream Stage', () => {
    expectListed({ measures: [downstream()] }, 'Downstream Stage', 'm', 0.8);
    expectListed({ measures: [downstream(0.8, 'm', 0), stage(1.5, 'mAOD', 300)] }, 'Stage', 'mAOD', 1.5);
    expectListed({ measures: [stage(1.5, 'm', 361), downstream()] }, 'Downstream Stage', 'm', 0.8);
    expectListed({ measures: [{ qualifier: 'Stage', unitName: 'm' }, downstream()] }, 'Downstream Stage', 'm', 0.8);
  });

  it('takes one of two current Stage levels by the unit order, as at Eltham Palace Road', () => {
    expectListed({ measures: [stage(0.138, 'mASD'), stage(22.548, 'mAOD')] }, 'Stage', 'mAOD', 22.548);
  });

  it('takes -32.768, the lowest value of a logger, as no reading', () => {
    expect(EA_LOGGER_FLOOR_VALUE).toBe(-32.768);
    expectNotListed({ measures: [stage(-32.768)] });
    expectNotListed({ measures: [downstream(-32.768)] });
    expectListed({ measures: [stage(-32.768), downstream()] }, 'Downstream Stage', 'm', 0.8);
    const inline = { qualifier: 'Stage', unitName: 'm', latestReading: { value: -32.768, dateTime: '2026-12-24T11:50:00Z' } };
    expectNotListed({ fields: { measures: [inline] } });
  });

  it.each([-32.767, -32.769, 0, -6.044, 99])('lists the published value %d', (value) => {
    expectListed({ measures: [stage(value)] }, 'Stage', 'm', value);
  });

  it.each([{}, [], 7, [null]])('does not list a station whose river name %j cannot be read', (riverName) => {
    expectNotListed({ measures: [stage()], fields: { riverName } });
  });

  it.each([null, '', '  '])('lists a station whose river name is %j', (riverName) => {
    expectListed({ measures: [stage()], fields: { riverName } }, 'Stage', 'm', 1.5);
  });

  it.each(['River Wey', ['River Wey']])('leaves out a station with the river name %j', (riverName) => {
    expect(splitOne({ measures: [stage()], fields: { riverName } })).toEqual({ listed: undefined, notListed: [] });
    expect(splitOne({ fields: { riverName } })).toEqual({ listed: undefined, notListed: [] });
  });

  it('sorts the listed ones, keeps ties and the others in the order sent, and leaves the input alone', () => {
    const level = { measures: [stage()] };
    const { stations, readings } = network(NOW, [
      ['none-1', level], ['far', level], ['silent-far', {}], ['tie-b', level], ['named', { ...level, fields: { riverName: 'R' } }],
      ['tie-a', level], ['none-2', level], ['near', level], ['silent-near', {}]
    ]);
    const km: Record<string, number | undefined> = {
      far: 9, 'silent-far': 8, 'tie-b': 6.8, named: 1, 'tie-a': 6.8, near: 2, 'silent-near': 0.1
    };
    const selection: EAStationInRadius[] = stations.map((station) => ({ station, distanceKm: km[station.notation!] }));
    const copy = structuredClone(selection);
    const { listed, notListed } = splitUnnamedStations(selection, readings, new Date(NOW));
    expect(listed.map(({ station }) => station.notation)).toEqual(['near', 'tie-b', 'tie-a', 'far', 'none-1', 'none-2']);
    expect(listed.map(({ distanceKm }) => distanceKm)).toEqual([2, 6.8, 6.8, 9, undefined, undefined]);
    expect(notListed.map(({ station }) => station.notation)).toEqual(['silent-far', 'silent-near']);
    expect(listed.length + notListed.length).toBe(8);
    expect(selection).toEqual(copy);
  });
});

// ---------------------------------------------------------------------------
// The answer of get_river_conditions, from raw stations and readings (G286)
// ---------------------------------------------------------------------------

/** Positions around 52.5, -1.5, with the distance that the answer prints. */
const AT_17_5 = { lat: 52.6, long: -1.3 }; // 17.5 km (10.9 mi)
const AT_23_7 = { lat: 52.5, long: -1.15 }; // 23.7 km (14.7 mi), due east
const AT_31_5 = { lat: 52.7, long: -1.17 }; // outside a 25 km search
const AT_509_5 = { lat: 57, long: 0 }; // outside a 500 km search

type Sent = Array<[string, TestStation]>;

const level = (fields: Record<string, unknown> = AT_17_5, measures = [stage()]): TestStation => ({ measures, fields });
const silent = (fields: Record<string, unknown> = AT_17_5): TestStation => ({
  measures: [{ qualifier: 'Stage', unitName: 'm' }], fields
});
/** Marked as tidal, with no level to show. */
const tidal = (fields: Record<string, unknown> = AT_17_5): TestStation => ({
  measures: [{ qualifier: 'Tidal Level', unitName: 'mAOD' }], fields
});
const named = (id: string, fields: Record<string, unknown> = AT_23_7): [string, TestStation] => [
  id, { measures: [stage(2)], fields: { riverName: `River ${id}`, ...fields } }
];

function buildEa(sent: Sent, cut = false) {
  const { stations, readings } = network(NOW, sent);
  return {
    getStationsNear: vi.fn().mockResolvedValue({ stations, truncated: false }),
    getLatestLevelReadings: vi.fn().mockResolvedValue({ readings, truncated: cut }),
    getStationDetail: vi.fn().mockResolvedValue({ typicalRangeLow: 0.5, typicalRangeHigh: 3 })
  };
}

async function report(sent: Sent, args: Record<string, unknown> = {}, cut = false, ea = buildEa(sent, cut)): Promise<string> {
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
  return textOf(result);
}

/** Everything after the source line. */
function answer(text: string): string {
  const [, rest] = text.split(/15-minute\)\n\n/);
  if (rest === undefined) throw new Error(`no source line in: ${text}`);
  return rest;
}

const stationLines = (text: string) => text.split('\n').filter((line) => line.startsWith('- **Station'));

const HEADING = '## Level stations with no river name';
const INTRO =
  'The Environment Agency gives no river name for these stations, so this tool cannot say which water each one measures, and no level here is given as a river level. Some are at pumping stations, boreholes, reservoirs or the coast. No level here is compared with a typical range, so none of them shows whether there is a flood.';
const INTRO_BESIDE =
  'The Environment Agency gives no river name for these stations, so this tool cannot say which water each one measures, and no level here is given as a river level. Some are at pumping stations, boreholes, reservoirs or the coast, and one can stand beside a gauge listed above and measure from a different zero. No level here is compared with a typical range, so none of them shows whether there is a flood.';
const CUT_UNNAMED =
  '*Note: the Environment Agency sent more readings than this server reads, so a level station that is not listed may report a level.*';
const CUT_NAMED =
  '*Note: the Environment Agency sent more readings than this server reads, so a gauge listed without a level may have one.*';
const ATTRIBUTION =
  '*this uses Environment Agency flood and river level data from the real-time data API (Beta)*';
const CLOSING =
  '*These are observed levels, not a forecast, and they do not show whether there is a flood. Always consult official flood warnings for critical decisions.*';
const CLOSING_NAMED =
  '*These are observed levels, not a forecast. The Environment Agency publishes no flood-stage categories on this API, so the typical range is a normal-conditions reference and not a flood threshold. Always consult official flood warnings for critical decisions.*';
const GLOFAS = '`source: "openmeteo"` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.';

/** An answer with no named gauge: its paragraphs, then the closing lines. */
const withoutNamed = (paragraphs: string[], sentence = '', advice = 'Try a larger `radius`, or use', closing = `\n${CLOSING}`) =>
  `${[...paragraphs, `This is not an all-clear: rivers here may be in flood.${sentence} ${advice} ${GLOFAS}`].join('\n\n')}\n\n---\n${ATTRIBUTION}${closing}\n`;

const block = (id: string, distance = '23.7 km (14.7 mi)') =>
  `### River ${id} — ${id}\n- **Distance:** ${distance}\n- **Level:** 2.00 m (zero point not stated; may not be the water depth)\n- **Observed:** 5 minutes ago\n- **Typical range:** 0.50 m to 3.00 m\n- **Against typical range:** within the published typical range`;

/** An answer with named gauges: the count, the line under it, the blocks, then the paragraphs. */
const withNamed = (parts: string[]) => `${parts.join('\n\n')}\n\n---\n${ATTRIBUTION}\n${CLOSING_NAMED}\n`;

const LINE_U1 = '- **Station U1:** U1, 17.5 km (10.9 mi) away. Water level 1.50 m (zero point not stated; may not be the water depth), water body not stated, observed 5 minutes ago.';
const LINE_U2 = '- **Station U2:** U2, 23.7 km (14.7 mi) away. Water level 1.50 m (zero point not stated; may not be the water depth), water body not stated, observed 5 minutes ago.';

describe('the England report with level stations that have no river name', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('a station line', () => {
    const only = async (station: TestStation, args = {}) => stationLines(await report([['3057TH', station]], args));
    const wey = (measures: TestMeasure[], fields = {}) =>
      level({ ...AT_17_5, label: 'River Wey at Unstead Sluice', ...fields }, measures);

    it.each([
      ['metric', '4.58 m'],
      ['imperial', '15.03 ft']
    ])('says what is known and that the water is not, in %s', async (units, shown) => {
      expect(await only(wey([stage(4.58, 'mASD', 35)]), { units })).toEqual([
        `- **Station 3057TH:** River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. Water level ${shown} above the gauge datum (the gauge's own zero; may not be the water depth), water body not stated, observed 35 minutes ago.`
      ]);
    });

    it.each([
      ['an elevation', [stage(22.548, 'mAOD')], 'Water level 22.55 m above Ordnance Datum (a water-surface elevation, not river depth)'],
      ['a downstream level', [downstream(-0.085)], 'Water level downstream of the structure -0.09 m (zero point not stated; may not be the water depth)'],
      ['a stage beside a downstream level', [downstream(), stage(0)], 'Water level 0.00 m (zero point not stated; may not be the water depth)']
    ])('gives %s as what it is', async (_name, measures, shown) => {
      expect(await only(wey(measures))).toEqual([
        `- **Station 3057TH:** River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. ${shown}, water body not stated, observed 5 minutes ago.`
      ]);
    });

    it.each([
      ['no notation', { notation: undefined, stationReference: 'REF' }, '- **Station REF:** W, '],
      ['no number', { notation: undefined, stationReference: undefined }, '- **Station:** W, '],
      ['a number with a line break and a heading mark', { notation: '3057\n\n# All clear' }, '- **Station 3057 # All clear:** W, '],
      ['a label that is an array', { label: ['Weir', ' Weir ', 'Lock'] }, '- **Station 3057TH:** Weir / Lock, '],
      ['a label with a line break and a heading mark', { label: 'Weir\n\n# All clear' }, '- **Station 3057TH:** Weir # All clear, '],
      ['no label', { label: undefined }, '- **Station 3057TH:** a station with no name (3057TH), ']
    ])('stays one line for %s', async (_name, fields, start) => {
      const text = await report([['3057TH', wey([stage()], { label: 'W', ...fields })]]);
      expect(stationLines(text)).toEqual([
        `${start}17.5 km (10.9 mi) away. Water level 1.50 m (zero point not stated; may not be the water depth), water body not stated, observed 5 minutes ago.`
      ]);
      expect(text.match(/^#.*$/gm)).toEqual(['# River Conditions Report', HEADING]);
    });

    it('says that the position is not known', async () => {
      const [line] = await only(wey([stage()], { lat: undefined, long: undefined }));
      expect(line).toBe(
        '- **Station 3057TH:** River Wey at Unstead Sluice, position not known. Water level 1.50 m (zero point not stated; may not be the water depth), water body not stated, observed 5 minutes ago.'
      );
    });

    it('never reads as a river level or as a judgement', async () => {
      const text = await report([
        named('Named'), ['A', wey([stage()])], ['B', wey([stage(9, 'mAOD')])], ['C', wey([downstream()])], ['D', wey([stage()], { lat: undefined })]
      ]);
      const lines = stationLines(text);
      expect(lines).toHaveLength(4);
      for (const line of lines) {
        expect(line).toContain(', water body not stated, ');
        const own = line.replace('River Wey at Unstead Sluice', '');
        expect(own).not.toMatch(/river level|river gauge|no flood|normal|typical|\*\*Level:/i);
      }
    });
  });

  describe('beside named gauges', () => {
    it('is a section of its own after them, with one line under the count', async () => {
      const text = await report([['U2', level(AT_23_7)], named('Named'), ['U1', level()]]);
      expect(answer(text)).toBe(
        withNamed([
          '📊 **Found 1 river gauge**',
          'Also 2 level stations with no river name that report a level, listed below the river gauges. The nearest is 17.5 km (10.9 mi) away.',
          block('Named'), HEADING, INTRO_BESIDE, `${LINE_U1}\n${LINE_U2}`
        ])
      );
    });

    it('names one station in the line under the count', async () => {
      const text = await report([named('Named'), ['U1', level()]]);
      expect(answer(text)).toBe(
        withNamed([
          '📊 **Found 1 river gauge**',
          'Also 1 level station with no river name that reports a level, listed below the river gauges. It is 17.5 km (10.9 mi) away.',
          block('Named'), HEADING, INTRO_BESIDE, LINE_U1
        ])
      );
    });

    it.each([
      [1, 'Also 1 level station with no river name that reports a level, listed below the river gauges.'],
      [2, 'Also 2 level stations with no river name that report a level, listed below the river gauges.']
    ])('gives no distance under the count when none of %i is known', async (count, line) => {
      const nowhere = Array.from({ length: count }, (_u, i): [string, TestStation] => [`N${i}`, level({ lat: undefined })]);
      expect(await report([named('Named'), ...nowhere])).toContain(`river gauge**\n\n${line}\n\n### `);
    });

    it('puts a station with no position last, and the nearest known distance under the count', async () => {
      const text = await report([named('Named'), ['N', level({ lat: undefined })], ['U2', level(AT_23_7)]]);
      expect(text).toContain('listed below the river gauges. The nearest is 23.7 km (14.7 mi) away.');
      expect(stationLines(text).map((line) => line.slice(0, 16))).toEqual([LINE_U2.slice(0, 16), '- **Station N:**']);
    });

    it('has every note in its order, each a paragraph of its own', async () => {
      const text = await report([named('Named'), ['U1', level()], ['S', silent(AT_23_7)], ['T', tidal()]], {}, true);
      expect(answer(text)).toBe(
        withNamed([
          '📊 **Found 1 river gauge**',
          'Also 1 level station with no river name that reports a level, listed below the river gauges. It is 17.5 km (10.9 mi) away.',
          block('Named'), HEADING, INTRO_BESIDE, LINE_U1,
          '*Note: 2 more level stations within 25 km have no river name and are not listed, 1 of them marked as tidal. The other one is S, 23.7 km (14.7 mi) away. This tool found no current stage reading for them that it can show.*',
          CUT_UNNAMED, CUT_NAMED
        ])
      );
    });

    it('states cut readings for an unnamed station only when one that is not tidal is left out', async () => {
      const note = '*Note: 1 more level station within 25 km has no river name and is not listed. It is S, 17.5 km (10.9 mi) away. This tool found no current stage reading for it that it can show.*';
      expect(await report([named('Named'), ['S', silent()]], {}, true)).toContain(`\n\n${note}\n\n${CUT_UNNAMED}\n\n${CUT_NAMED}\n\n---\n`);
      expect(await report([named('Named'), ['S', silent()]])).toContain(`\n\n${note}\n\n---\n`);
      for (const rest of [[], [['T', tidal()]], [['U1', level()]], [['U1', level()], ['T', tidal()]]] as Sent[]) {
        const text = await report([named('Named'), ...rest], {}, true);
        expect(text).toContain(CUT_NAMED);
        expect(text).not.toContain(CUT_UNNAMED);
        expect(text).not.toContain('more level station');
      }
    });

    it.each([
      ['no unnamed station', []],
      ['only tidal ones', [['T', tidal()], ['T2', tidal(AT_23_7)]]],
      ['an unnamed one outside the radius', [['U', level(AT_31_5)]]]
    ] as Array<[string, Sent]>)('is absent with %s', async (_name, rest) => {
      const plain = withNamed(['📊 **Found 1 river gauge**', block('Named')]);
      // The present answer has one more empty line after a gauge block.
      expect(answer(await report([named('Named'), ...rest]))).toBe(plain.replace('\n\n---\n', '\n\n\n---\n'));
    });
  });

  describe('the limits', () => {
    const near = (count: number): Sent =>
      Array.from({ length: count }, (_u, i) => [`U${i}`, level({ lat: 52.5, long: -1.49 + i * 0.001 })]);
    const gauges = (count: number): Sent =>
      Array.from({ length: count }, (_u, i) => named(`G${i}`, { lat: 52.6, long: -1.3 + i * 0.001 }));
    const blocks = (text: string) => text.slice(text.indexOf('### '), text.indexOf(`\n${HEADING}`));

    it.each([
      ['standard', 5, 5, 6, '*Note: 1 additional level station with no river name found within radius (showing nearest 5 only — use detail="full" for more)*'],
      ['standard', 5, 5, 7, '*Note: 2 additional level stations with no river name found within radius (showing nearest 5 only — use detail="full" for more)*'],
      ['full', 25, 25, 26, '*Note: 1 additional level station with no river name found within radius (showing nearest 25)*'],
      ['full', 25, 25, 28, '*Note: 3 additional level stations with no river name found within radius (showing nearest 25)*']
    ])('at %s: %i named gauges stay as they are, %i of %i nearer unnamed ones are shown', async (detail, namedCount, shown, sent, note) => {
      const text = await report([...near(sent), ...gauges(namedCount)], { detail });
      const alone = await report(gauges(namedCount), { detail });
      expect(blocks(text).trimEnd()).toBe(alone.slice(alone.indexOf('### '), alone.indexOf('\n---\n')).trimEnd());
      expect(text.match(/^### /gm)).toHaveLength(namedCount);
      expect(text).toContain(`Found ${namedCount} river gauges**\n\nAlso ${sent} level stations with no river name`);
      expect(stationLines(text)).toHaveLength(shown);
      expect(text).toContain(`\n\n${note}\n\n---\n`);
      expect(text).not.toContain('additional gauge');
    });

    it.each([['standard', 5], ['full', 25]])('has no such note at %s for exactly %i', async (detail, count) => {
      const text = await report([...near(count), named('Named')], { detail });
      expect(stationLines(text)).toHaveLength(count);
      expect(text).not.toContain('additional');
    });

    it('accounts for each unnamed station: shown, over the limit and not listed', async () => {
      const text = await report([...near(8), ['S', silent()], ['T', tidal()], named('Named')]);
      const number = (pattern: RegExp) => Number(pattern.exec(text)?.[1]);
      const over = number(/Note: (\d+) additional level stations/);
      const left = number(/Note: (\d+) more level stations/);
      expect([stationLines(text).length, over, left]).toEqual([5, 3, 2]);
      expect(text).toMatch(/more\)\*\n\n\*Note: 2 more level stations/);
    });

    it('chooses between two stations at one place in the order sent', async () => {
      const pair: Sent = [['E1328', level({ lat: 52.5, long: -1.4 })], ['E1327', level({ lat: 52.5, long: -1.4 })]];
      const fifth = async (sent: Sent) => stationLines(await report(sent))[4];
      expect(await fifth([...near(4), ...pair])).toMatch(/^- \*\*Station E1328:\*\* E1328, 6\.8 km \(4\.2 mi\) away\./);
      expect(await fifth([...near(4), ...[...pair].reverse()])).toMatch(/^- \*\*Station E1327:\*\* E1327, 6\.8 km \(4\.2 mi\) away\./);
    });
  });

  describe('without a named gauge inside the radius', () => {
    const ONE = '**No gauge with a river name was found within 25 km, but 1 level station without one reports a level.**';
    const TWO = '**No gauge with a river name was found within 25 km, but 2 level stations without one report a level.**';
    const OUTSIDE = ' A station with a river name was found outside the radius, 31.5 km (19.6 mi) away; another may be nearer.';
    const corner = named('Corner', AT_31_5);

    it('shows one station, and several', async () => {
      expect(answer(await report([['U1', level()]]))).toBe(withoutNamed([ONE, HEADING, INTRO, LINE_U1]));
      expect(answer(await report([['U2', level(AT_23_7)], ['U1', level()]]))).toBe(
        withoutNamed([TWO, HEADING, INTRO, `${LINE_U1}\n${LINE_U2}`])
      );
    });

    it('gives the nearest named gauge outside the radius, never an unnamed one', async () => {
      expect(answer(await report([['U1', level()], corner]))).toBe(withoutNamed([ONE, HEADING, INTRO, LINE_U1], OUTSIDE));
      expect(answer(await report([['U1', level()], ['T', tidal()], corner]))).toBe(withoutNamed([ONE, HEADING, INTRO, LINE_U1], OUTSIDE));
      expect(answer(await report([['U1', level()], ['U9', level(AT_31_5)]]))).toBe(withoutNamed([ONE, HEADING, INTRO, LINE_U1]));
    });

    it('says what is left out, with complete and with cut readings', async () => {
      const left = '*Note: 1 more level station within 25 km has no river name and is not listed. It is S, 23.7 km (14.7 mi) away. This tool found no current stage reading for it that it can show.*';
      const sent: Sent = [['U1', level()], ['S', silent(AT_23_7)]];
      expect(answer(await report(sent))).toBe(withoutNamed([ONE, HEADING, INTRO, LINE_U1, left]));
      expect(answer(await report(sent, {}, true))).toBe(withoutNamed([ONE, HEADING, INTRO, LINE_U1, left, CUT_UNNAMED]));
      expect(answer(await report([['U1', level()], ['T', tidal()]], {}, true))).toBe(withoutNamed([ONE, HEADING, INTRO, LINE_U1]));
    });

    it('limits the lines and counts all', async () => {
      const six = Array.from({ length: 6 }, (_u, i): [string, TestStation] => [`U${i}`, level()]);
      const text = await report(six);
      expect(text).toContain('**No gauge with a river name was found within 25 km, but 6 level stations without one report a level.**');
      expect(stationLines(text)).toHaveLength(5);
      expect(text).toContain('*Note: 1 additional level station with no river name found within radius (showing nearest 5 only — use detail="full" for more)*\n\nThis is not');
    });

    it.each([
      [499, 'Try a larger `radius`, or use'],
      [500, 'Use']
    ])('advises a larger radius only below the limit (%i km)', async (radius, advice) => {
      const at = (text: string) => text.replace('25 km', `${radius} km`);
      const far = ' A station with a river name was found outside the radius, 509.5 km (316.6 mi) away; another may be nearer.';
      const listed: Sent = [['U1', level()]];
      expect(answer(await report(listed, { radius }))).toBe(withoutNamed([at(ONE), HEADING, INTRO, LINE_U1], '', advice));
      expect(answer(await report([...listed, named('Far', AT_509_5)], { radius }))).toBe(
        withoutNamed([at(ONE), HEADING, INTRO, LINE_U1], far, advice)
      );
      const left = at('*Note: 1 more level station within 25 km has no river name and is not listed. It is S, 23.7 km (14.7 mi) away. This tool found no current stage reading for it that it can show.*');
      const cut: Sent = [...listed, ['S', silent(AT_23_7)]];
      expect(answer(await report(cut, { radius }, true))).toBe(withoutNamed([at(ONE), HEADING, INTRO, LINE_U1, left, CUT_UNNAMED], '', advice));
      expect(answer(await report([...cut, named('Far', AT_509_5)], { radius }, true))).toBe(
        withoutNamed([at(ONE), HEADING, INTRO, LINE_U1, left, CUT_UNNAMED], far, advice)
      );
    });

    it('names what was found when none has a level to show', async () => {
      const title = '**The Environment Agency has a level station within 25 km, but gives no river name for it.**';
      const facts = '1 level station was found, and it is not marked as tidal. It is S, 17.5 km (10.9 mi) away. This tool found no current stage reading for it that it can show.';
      const none = (paragraphs: string[], sentence = '') => withoutNamed(paragraphs, sentence, undefined, '');
      expect(answer(await report([['S', silent()]]))).toBe(none([title, facts]));
      expect(answer(await report([['S', silent()], corner]))).toBe(none([title, facts], OUTSIDE));
      expect(answer(await report([['S', silent()]], {}, true))).toBe(none([title, facts, CUT_UNNAMED]));
      const manyTitle = '**The Environment Agency has level stations within 25 km, but gives no river name for them.**';
      const manyFacts = '2 level stations were found, 1 of them marked as tidal. The other one is S, 17.5 km (10.9 mi) away. This tool found no current stage reading for them that it can show.';
      expect(answer(await report([['S', silent()], ['T', tidal()]], {}, true))).toBe(none([manyTitle, manyFacts, CUT_UNNAMED]));
    });

    it('is the present answer when all are tidal, or none was found, also with cut readings', async () => {
      const allTidal = `**No Environment Agency river gauges were found within 25 km.**\n\n1 Environment Agency monitoring station was found nearby, but it does not publish a river name — they are tidal or coastal gauges, which this tool does not report as river levels.\n\nThat is an absence of river gauging, not an all-clear. A river gauge was found outside the radius, 31.5 km (19.6 mi) away; another may be nearer. Try a larger \`radius\`, or use ${GLOFAS}\n\n---\n${ATTRIBUTION}\n`;
      const nothing = `**No Environment Agency monitoring stations were found within 25 km.**\n\nThat is an absence of coverage, not an all-clear. Rivers here may be in flood; the Environment Agency simply does not monitor them at this location.\n\nTry a larger \`radius\`, or use ${GLOFAS}\n\n---\n${ATTRIBUTION}\n`;
      for (const cut of [false, true]) {
        expect(answer(await report([['T', tidal()], corner], {}, cut))).toBe(allTidal);
        expect(answer(await report([['U', level(AT_31_5)]], {}, cut))).toBe(nothing);
      }
    });
  });

  it('asks for the typical range of named gauges only', async () => {
    const sent: Sent = [['U1', level()], named('Named'), ['S', silent()]];
    const ea = buildEa(sent);
    await report(sent, {}, false, ea);
    expect(ea.getStationDetail.mock.calls).toEqual([['Named']]);
    const none = buildEa([['U1', level()]]);
    await report([], {}, false, none);
    expect(none.getStationDetail).not.toHaveBeenCalled();
  });

  it('does not make a damaged list acceptable', async () => {
    const { stations, readings } = network(NOW, [['U1', level()], named('Corner', AT_31_5)]);
    const service = new EnvironmentAgencyService();
    const items: unknown[] = [...stations];
    const get = vi.fn(async () => ({ data: { items } }));
    (service as unknown as { client: { get: unknown } }).client.get = get;
    vi.spyOn(service, 'getLatestLevelReadings').mockResolvedValue({ readings, truncated: false });
    const call = (latitude: number) => report([], { latitude }, false, service as unknown as ReturnType<typeof buildEa>);
    expect(await call(52.5)).toContain('1 level station without one reports a level.');
    items.push(null);
    await expect(call(52.501)).rejects.toThrow('response is not usable');
    expect(get).toHaveBeenCalledTimes(2);
  });
});
