/**
 * Level stations in England for which the Environment Agency gives no river name: which of them
 * have a level to show, and how the river report shows it.
 *
 * Distances, limits and texts are literals (G160). Nothing in these tests reads the clock of the
 * computer for a boundary: the pure function takes a fixed `now`.
 */

import { describe, expect, it } from 'vitest';
import type { EAStation } from '../../src/types/environmentAgency.js';
import {
  EA_LOGGER_FLOOR_VALUE,
  splitUnnamedStations,
  type EAJoinedReading,
  type EAStationInRadius
} from '../../src/utils/eaGauges.js';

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
  it.each(['Stage', 'Downstream Stage'])('lists the qualifier %s', (qualifier) => {
    expectListed({ measures: [{ qualifier, unitName: 'm', value: 1.5 }] }, qualifier, 'm', 1.5);
  });

  it.each([
    'Tidal Level', 'TIDAL', 'Groundwater', 'Reservoir Level', 'Sump Level', '1', 'Logged', '', undefined, 'stage', 'Stage ', 7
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

  it.each(['Tidal Level', 'TIDAL', 'High tidal stage', 'Groundwater', 'Reservoir Level', 'Sump Level'])(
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
