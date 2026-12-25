/**
 * England river levels: what a level is measured from, which readings are checked before one is
 * chosen, and how the answer says that a reading is left out.
 *
 * Limits, ages and texts are literals (G160). The clock is fixed.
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
  EA_CLOCK_SKEW_MINUTES,
  EA_LOGGER_FLOOR_VALUE,
  EA_MAX_AHEAD_MINUTES,
  EA_MAX_LEVEL_METERS,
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

const GOOD_DETAIL = async (): Promise<unknown> => ({ typicalRangeLow: 0.5, typicalRangeHigh: 3 });

type Sent = Array<[string, TestMeasure[], Record<string, unknown>?]>;

async function run(sent: Sent, args: Record<string, unknown> = {}, detail: () => Promise<unknown> = GOOD_DETAIL) {
  const readings = new Map<string, EAJoinedReading>();
  const stations = sent.map(([id, measures, fields]) => station(id, measures, readings, fields));
  const getStationDetail = vi.fn(detail);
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
const ASD = " above the gauge datum (the gauge's own zero; may not be the water depth)";
const M = ' (zero point not stated; may not be the water depth)';
const NONE =
  ' (unit and zero point not stated; read here as metres; may not be the water depth)';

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

  it.each(['\u200B', '\u034F', '\u00AD \uFE0F'])('takes a river name with no visible character as no river name (%j)', async (name) => {
    const hidden = of({ riverName: name, label: 'Weir' });
    expect(stationRiverName(hidden)).toBeUndefined();
    expect(hasUnreadableRiverName(hidden)).toBe(false);
    expect(filterStationsWithRiverName([hidden])).toEqual([]);
    const { text } = await run([['S', [stage(1)], { riverName: name }]]);
    expect(text).toContain('- **Station S:** Weir, ');
    expect(text).not.toContain('### ');
  });

  it.each(['\u200B', '\u034F', '\u00AD \uFE0F'])('takes a label with no visible character as no label (%j)', async (name) => {
    expect(stationPlaceName(of({ label: name }))).toBeUndefined();
    expect(await headings('River A', name)).toEqual(['### River A']);
  });

  it('does not repeat a river of an array that is also the label', async () => {
    expect(stationPlaceName(of({ riverName: ['River A', 'River B'], label: 'River B' }))).toBeUndefined();
    expect(await headings(['River A', 'River B'], 'River B')).toEqual(['### River A / River B']);
    expect(await headings('River  A', 'River A')).toEqual(['### River A']);
  });
});

// ---------------------------------------------------------------------------
// A reading is checked before the measures are ranked
// ---------------------------------------------------------------------------

const UNKNOWN_TIME = 'at an unknown time (the time that the Environment Agency gives is ahead of the clock)';
const NOTHING_SHOWN =
  '- **Level:** not shown. The Environment Agency sent a reading for this gauge, but its date, value or unit cannot be right. This does not mean that the level is normal.';
const NOT_REPORTED = '- **Level:** not currently reported by this gauge';
const NOT_SHOWN = '- **Not shown:** a reading that this tool would use first, because its date, value or unit cannot be right';
const SENTENCE = ' A reading that this tool would use first is not shown, because its date or value cannot be right.';
const NOTE_ONE =
  '*Note: 1 more level station within 25 km has no river name and is not listed. It is Weir, 17.5 km (10.9 mi) away. This tool found no current stage reading for it that it can show.*';

const RANGE_LINES = ['- **Typical range:** 0.50 m to 3.00 m', '- **Against typical range:** within the published typical range'];
const DOWNSTREAM_LINES = [`- **Level:** 0.80 m, downstream of the structure${M}`, '- **Observed:** 5 minutes ago'];

const lineOf = (level: string, when: string, sentence = '') =>
  `- **Station S:** Weir, 17.5 km (10.9 mi) away. Water level ${level}${M}, water body not stated, observed ${when}.${sentence}`;
const DOWNSTREAM_LINE =
  `- **Station S:** Weir, 17.5 km (10.9 mi) away. Water level downstream of the structure 0.80 m${M}, water body not stated, observed 5 minutes ago.`;

/** Minutes and seconds ahead of the clock, as an age. */
const ahead = (minutes: number, seconds = 0) => -(minutes + seconds / 60);

it('keeps the limits that these tests write as numbers', () => {
  expect([EA_CLOCK_SKEW_MINUTES, EA_MAX_AHEAD_MINUTES, EA_MAX_LEVEL_METERS, EA_LOGGER_FLOOR_VALUE]).toEqual([5, 70, 1000, -32.768]);
});

/** Every reading that is refused for its time or its value, at both kinds of station. */
const BAD: Array<[string, TestMeasure]> = [
  ['a time with no zone', stage(1.5, 'm', { at: '2026-12-01T11:55:00' })],
  ['a date alone', stage(1.5, 'm', { at: '2026-12-01' })],
  ['a time that is a word', stage(1.5, 'm', { at: 'yesterday' })],
  ['an empty time', stage(1.5, 'm', { at: '' })],
  ['31 November, with the clock on 1 December', stage(1.5, 'm', { at: '2026-11-31T11:55:00Z' })],
  ['a time 70 minutes and 1 second ahead', stage(1.5, 'm', { age: ahead(70, 1) })],
  ['a time one year ahead', stage(1.5, 'm', { at: '2027-12-01T11:55:00Z' })],
  ['1,000.01 m', stage(1000.01)],
  ['-1,000.01 m', stage(-1000.01)],
  ['1e25 m', stage(1e25)],
  ['-32.768 m', stage(-32.768)]
];

describe('a reading that cannot be right', () => {
  it.each(BAD)('is left out and stated, beside a good downstream level: %s', async (_name, bad) => {
    expect(await block([bad, downstream(0.8)])).toEqual([...DOWNSTREAM_LINES, NOT_SHOWN]);
    expect(await block([downstream(0.8), bad])).toEqual([...DOWNSTREAM_LINES, NOT_SHOWN]);
    expect(await stationLine([bad, downstream(0.8)])).toBe(`${DOWNSTREAM_LINE}${SENTENCE}`);
  });

  it.each(BAD)('is stated when the gauge has nothing else: %s', async (_name, bad) => {
    expect(await block([bad])).toEqual([NOTHING_SHOWN]);
    const { text } = await run([['S', [bad]], ['G', [stage(1)], NAMED]]);
    expect(text.split('\n').filter((line) => line.startsWith('- **Station'))).toEqual([]);
    expect(text).toContain(NOTE_ONE);
  });

  it.each(['V', 'mm', 'mBDAT', 'M', 'm ', 'deg C', 7])('is one with the unit %j, at a gauge with a river name', async (unitName) => {
    expect(await block([stage(1.5, unitName)])).toEqual([NOTHING_SHOWN]);
    expect(await block([stage(1.5, unitName), downstream(0.8)])).toEqual([...DOWNSTREAM_LINES, NOT_SHOWN]);
  });

  it.each([undefined, null, '---', ''])('is not one with the unit %j', async (unitName) => {
    expect(await block([{ ...stage(1.5), unitName }, downstream(0.8)])).toEqual([
      `- **Level:** 1.50 m${NONE}`, '- **Observed:** 5 minutes ago', ...RANGE_LINES
    ]);
  });

  it('gives no sentence for another unit at a station with no river name, whose units were always limited', async () => {
    expect(await stationLine([stage(1.5, 'V'), downstream(0.8)])).toBe(DOWNSTREAM_LINE);
  });
});

describe('the time of a reading', () => {
  it.each([
    ['Z', '2026-12-01T11:50:00Z'],
    ['an offset', '2026-12-01T12:50:00+01:00']
  ])('is read with %s', async (_name, at) => {
    expect((await block([stage(1.5, 'm', { at })]))[1]).toBe('- **Observed:** 10 minutes ago');
    expect(await stationLine([stage(1.5, 'm', { at })])).toBe(lineOf('1.50 m', '10 minutes ago'));
  });

  it.each([ahead(0, 1), ahead(5, 0)])('is current up to 5 minutes ahead (age %d)', async (age) => {
    expect(await block([stage(1.5, 'm', { age })])).toEqual([`- **Level:** 1.50 m${M}`, '- **Observed:** just now', ...RANGE_LINES]);
    expect(await stationLine([stage(1.5, 'm', { age })])).toBe(lineOf('1.50 m', 'just now'));
  });

  it.each([ahead(5, 1), ahead(60), ahead(70, 0)])('is not known from there to 70 minutes ahead (age %d)', async (age) => {
    expect(await block([stage(1.5, 'm', { age })])).toEqual([`- **Level:** 1.50 m${M}`, `- **Observed:** ${UNKNOWN_TIME}`]);
    expect(await stationLine([stage(1.5, 'm', { age })])).toBe(lineOf('1.50 m', UNKNOWN_TIME));
  });

  describe('with no zone', () => {
    const before = process.env.TZ;
    afterEach(() => {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    });

    it.each([['America/Los_Angeles', 4], ['UTC', 5]])('is refused when the server is in %s', async (zone, day) => {
      process.env.TZ = zone;
      expect(new Date('2024-03-05').getDate()).toBe(day);
      for (const at of ['2026-12-01T11:55:00', '2026-12-01T03:55:00']) {
        expect(await block([stage(1.5, 'm', { at }), downstream(0.8)])).toEqual([...DOWNSTREAM_LINES, NOT_SHOWN]);
      }
    });
  });
});

describe('the value of a reading', () => {
  it.each([
    [1000, '1000.00 m', '3280.84 ft'],
    [-1000, '-1000.00 m', '-3280.84 ft'],
    [-32.767, '-32.77 m', '-107.50 ft']
  ])('%d m is shown', async (value, metric, imperial) => {
    expect((await block([stage(value)]))[0]).toBe(`- **Level:** ${metric}${M}`);
    expect((await block([stage(value)], { units: 'imperial' }))[0]).toBe(`- **Level:** ${imperial}${M}`);
    expect(await stationLine([stage(value)])).toBe(lineOf(metric, '5 minutes ago'));
    expect(await stationLine([stage(value)], { units: 'imperial' })).toBe(lineOf(imperial, '5 minutes ago'));
  });

  it('is limited in metres also when the answer is in feet', async () => {
    expect(await block([stage(1000.01)], { units: 'imperial' })).toEqual([NOTHING_SHOWN]);
    expect(await block([stage(400)], { units: 'imperial' })).toContain(`- **Level:** 1312.34 ft${M}`);
  });
});

describe('an old reading', () => {
  it.each([
    ['in V', stage(1.5, 'V', { age: 361 })],
    ['of 1e25', stage(1e25, 'm', { age: 361 })],
    ['of -32.768', stage(-32.768, 'm', { age: 361 })]
  ])('is old and nothing else: %s', async (_name, old) => {
    expect(await block([old])).toEqual([NOT_REPORTED]);
    expect(await block([old, downstream(0.8)])).toEqual(DOWNSTREAM_LINES);
    expect(await stationLine([old, downstream(0.8)])).toBe(DOWNSTREAM_LINE);
  });

  it('is one of more than 360 minutes', async () => {
    expect(await block([stage(1.5, 'V', { age: 360 })])).toEqual([NOTHING_SHOWN]);
    expect(await block([stage(1.5, 'm', { age: 360 })])).toContain(`- **Level:** 1.50 m${M}`);
    expect(await block([stage(1.5, 'm', { age: 360 + 1 / 60 })])).toEqual([NOT_REPORTED]);
  });

  it('is not the same as no reading that can be shown', async () => {
    expect(await block([{ qualifier: 'Stage', unitName: 'm' }])).toEqual([NOT_REPORTED]);
  });
});

describe('the order of preference', () => {
  const GOOD = [`- **Level:** 1.50 m${M}`, '- **Observed:** 20 minutes ago', ...RANGE_LINES];
  const good = stage(1.5, 'm', { age: 20 });

  it.each([
    ['a battery voltage', stage(12.6, 'V')],
    ['a bad level in a unit that comes later', stage(1e25, 'mAOD')],
    ['a bad downstream level', downstream(1e25)],
    ['a level 30 minutes ahead', stage(2, 'm', { age: ahead(30) })],
    ['a level one year ahead', stage(2, 'm', { at: '2027-12-01T11:55:00Z' })],
    ['a level with no zone in its time', stage(2, 'm', { at: '2026-12-01T11:55:00' })]
  ])('says nothing about %s beside a good level that comes first', async (_name, other) => {
    expect(await block([other, good])).toEqual(GOOD);
    expect(await block([good, other])).toEqual(GOOD);
    expect(await stationLine([other, good])).toBe(lineOf('1.50 m', '20 minutes ago'));
  });

  it.each([[1, 4], [10, 60]])('takes the later of two levels %d and %d minutes ahead, in either order', async (near, far) => {
    const [first, last] = [stage(1, 'm', { age: -near }), stage(4, 'm', { age: -far })];
    const lines = await block([first, last]);
    expect(lines[0]).toBe(`- **Level:** 4.00 m${M}`);
    expect(await block([last, first])).toEqual(lines);
    const bad = stage(1e25, 'm', { age: -far });
    const stated = await block([first, bad]);
    expect(stated[0]).toBe(`- **Level:** 1.00 m${M}`);
    expect(stated).toContain(NOT_SHOWN);
    expect(await block([bad, first])).toEqual(stated);
  });

  it('puts a reading that names no moment after one ahead of the clock, in either order', async () => {
    const [known, none] = [stage(1.5, 'm', { age: ahead(30) }), stage(2, 'm', { at: '2026-12-01T11:55:00' })];
    const lines = [`- **Level:** 1.50 m${M}`, `- **Observed:** ${UNKNOWN_TIME}`];
    expect(await block([known, none])).toEqual(lines);
    expect(await block([none, known])).toEqual(lines);
  });

  it('states a bad level in a unit that comes first', async () => {
    const lines = [`- **Level:** 1.50 m${AOD}`, '- **Observed:** 5 minutes ago', NOT_SHOWN];
    expect(await block([stage(1.5, 'mAOD'), stage(1e25)])).toEqual(lines);
    expect(await stationLine([stage(1.5, 'mAOD'), stage(1e25)])).toMatch(/observed 5 minutes ago\. A reading that/);
  });
});

describe('the typical range', () => {
  const failed = async (): Promise<unknown> => {
    throw new Error('no answer');
  };

  it.each([
    ['a good level with a good time', [stage(1.5)], true],
    ['a good level that comes before a bad one', [stage(1.5), downstream(1e25)], true],
    ['a level with an unknown time', [stage(1.5, 'm', { age: ahead(60) })], false],
    ['a level shown in place of one that is left out', [stage(1.5, 'mAOD'), stage(1e25)], false]
  ])('has its lines only beside a current level that comes first: %s', async (_name, measures, expected) => {
    for (const units of ['metric', 'imperial']) {
      const good = await run([['G', measures, NAMED]], { units });
      expect(good.text.match(/^- \*\*(Typical range|Against typical range):/gm) ?? []).toHaveLength(expected ? 2 : 0);
      expect(good.detailCalls).toHaveLength(1);
      const none = await run([['G', measures, NAMED]], { units }, failed);
      expect(none.text.match(/^- \*\*Against typical range:\*\* not checked/gm) ?? []).toHaveLength(expected ? 1 : 0);
    }
  });
});

describe('a whole answer with a reading that is left out', () => {
  const counts = (text: string) => ({
    found: /Found (\d+) river gauge/.exec(text)?.[1],
    also: /Also (\d+) level station/.exec(text)?.[1],
    left: /(\d+) more level station/.exec(text)?.[1],
    more: /(\d+) additional gauge/.exec(text)?.[1],
    headings: text.split('\n').filter((line) => line.startsWith('#'))
  });
  const bad = stage(1e25);

  /** Six gauges with a river name and three stations without; the measures under test go to the sixth gauge and to S1. */
  const sent = (gauge: TestMeasure[], own: TestMeasure[]): Sent => [
    ...[1, 2, 3, 4, 5].map((n): Sent[number] => [`G${n}`, [stage(1)], { riverName: `River ${n}`, lat: 52.5 + n / 100, long: -1.5 }]),
    ['G6', gauge, { riverName: 'River 6', lat: 52.56, long: -1.5 }],
    ['S1', own], ['S2', [stage(1)]], ['S3', [{ qualifier: 'Stage', unitName: 'm' }]]
  ];

  it.each(['standard', 'full'])('keeps every gauge, the order and the counts, at %s', async (detail) => {
    const healthy = await run(sent([stage(1)], [stage(1)]), { detail });
    expect(counts(healthy.text)).toMatchObject({
      found: '6', also: '2', left: '1', more: detail === 'full' ? undefined : '1'
    });
    for (const gauge of [[bad], [bad, downstream(0.8)], [stage(1, 'V')]]) {
      const answer = await run(sent(gauge, [bad, downstream(0.8)]), { detail });
      expect(counts(answer.text)).toEqual(counts(healthy.text));
      expect(answer.detailCalls).toEqual(healthy.detailCalls);
    }
  });

  it('moves a station with no river name and nothing usable to the note, and loses none', async () => {
    const { text } = await run(sent([stage(1)], [bad]));
    expect(counts(text)).toMatchObject({ found: '6', also: '1', left: '2' });
    expect(text).toContain('This tool found no current stage reading for them that it can show.*');
  });

  it('says so with no gauge that has a river name', async () => {
    const { text } = await run([['S', [bad]]]);
    expect(text).toContain('This tool found no current stage reading for it that it can show.');
    expect(text).toContain('This is not an all-clear: rivers here may be in flood.');
  });

  it.each([
    ['nothing shown', [bad], NOTHING_SHOWN],
    ['another level shown', [bad, downstream(0.8)], NOT_SHOWN],
    ['an unknown time', [stage(1, 'm', { age: ahead(60) })], UNKNOWN_TIME],
    ...(['mAOD', 'mASD', 'm', '---'] as const).map((unit): [string, TestMeasure[], string] => [
      unit, [stage(1, unit)], { mAOD: AOD, mASD: ASD, m: M, '---': NONE }[unit]
    ])
  ])('never reads as an all-clear: %s', async (_name, measures, says) => {
    const { text } = await run([['G', measures, NAMED], ['S', [bad, downstream(0.8)]]]);
    expect(text).toContain(says);
    expect(text).toContain(SENTENCE);
    for (const line of text.split('\n')) {
      expect(line).not.toMatch(/no flood(?!-stage categories)|\bsafe\b|all clear|probably/i);
    }
  });
});

describe('a value that is not a number, through the real service parse', () => {
  /** The bulk body goes through `getLatestLevelReadings`; only the request itself is replaced. */
  async function answer(sent: Sent, args: Record<string, unknown> = {}): Promise<string> {
    const readings = new Map<string, EAJoinedReading>();
    const stations = sent.map(([id, measures, fields]) => station(id, measures, readings, fields));
    const items = [...readings].map(([measure, { dateTime, value }]) => ({ measure, dateTime, value }));
    const service = new EnvironmentAgencyService();
    const get = vi.fn().mockResolvedValue({ data: { items }, status: 200 });
    (service as unknown as { client: { get: typeof get } }).client = { get };
    vi.spyOn(service, 'getStationsNear').mockResolvedValue({ stations, truncated: false });
    vi.spyOn(service, 'getStationDetail').mockImplementation(GOOD_DETAIL as never);
    const result = await handleGetRiverConditions(
      { latitude: 52.5, longitude: -1.5, source: 'ea', units: 'metric', ...args },
      {} as NOAAService, {} as LocationStore, {} as GeocodingService, {} as OpenMeteoService, undefined, service
    );
    expect(get).toHaveBeenCalledTimes(1);
    expect(result.isError).toBeUndefined();
    return textOf(result);
  }
  async function gauge(measures: TestMeasure[], args: Record<string, unknown> = {}): Promise<string[]> {
    const text = await answer([['G', measures, NAMED]], args);
    return text.slice(text.indexOf('### River A — Weir\n')).split('\n\n')[0].split('\n').slice(2);
  }
  const sentAs = (value: unknown, rest: Partial<TestMeasure> = {}): TestMeasure => ({ qualifier: 'Stage', unitName: 'm', value, ...rest });
  const NOT_NUMBERS: Array<[string, unknown]> = [
    ['a list', [7.77, 8.88]], ['a list of one', [7.77]], ['an empty list', []], ['a number as text', '7.77'], ['a word', 'abc'], ['an empty text', '']
  ];

  it.each(NOT_NUMBERS)('is stated as sent and not shown, and no number is made from it: %s', async (_name, value) => {
    for (const units of ['metric', 'imperial']) {
      expect(await gauge([sentAs(value)], { units })).toEqual([NOTHING_SHOWN]);
    }
    expect(await answer([['G', [sentAs(value)], NAMED]])).not.toMatch(/7\.77|8\.88|NaN|abc/);
  });

  it('is not the same as null, which holds no value', async () => {
    expect(await gauge([sentAs(null)])).toEqual([NOT_REPORTED]);
  });

  it.each(NOT_NUMBERS)('is stated beside a good downstream level, which is shown with no typical range: %s', async (_name, value) => {
    expect(await gauge([sentAs(value), downstream(0.8)])).toEqual([...DOWNSTREAM_LINES, NOT_SHOWN]);
    expect(await gauge([downstream(0.8), sentAs(value)])).toEqual([...DOWNSTREAM_LINES, NOT_SHOWN]);
  });

  it('is old and nothing else after 6 hours', async () => {
    expect(await gauge([sentAs([7.77], { age: 361 })])).toEqual([NOT_REPORTED]);
    expect(await gauge([sentAs([7.77], { age: 360 })])).toEqual([NOTHING_SHOWN]);
  });

  it('puts a borehole and a station with no river name in the note, never in the list', async () => {
    const borehole = { ...sentAs([7.77]), qualifier: 'Groundwater', unitName: 'mAOD' };
    const text = await answer([
      ['B', [borehole], { riverName: 'Groundwater Level' }],
      ['S', [sentAs([7.77])]],
      ['G', [stage(1)], NAMED]
    ]);
    expect(text.split('\n').filter((line) => line.startsWith('- **Station'))).toEqual([]);
    expect(text).toContain('*Note: 2 more level stations within 25 km');
    expect(text).toContain('This tool found no current stage reading for them that it can show.*');
    expect(text).not.toMatch(/7\.77|NaN/);
    // Control: with numbers, both are listed
    const listed = await answer([
      ['B', [{ ...borehole, value: 7.77 }], { riverName: 'Groundwater Level' }],
      ['S', [stage(7.77)]],
      ['G', [stage(1)], NAMED]
    ]);
    expect(listed.split('\n').filter((line) => line.startsWith('- **Station'))).toHaveLength(2);
  });

  describe('several for one measure', () => {
    /** One gauge with one measure, and the bulk rows as sent; the same service answers every call. */
    function gaugeOf(items: unknown[]): () => Promise<string | undefined> {
      const service = new EnvironmentAgencyService();
      const get = vi.fn().mockResolvedValue({ data: { items }, status: 200 });
      (service as unknown as { client: { get: typeof get } }).client = { get };
      const stations = [station('G', [{ qualifier: 'Stage', unitName: 'm' }], new Map(), NAMED)];
      vi.spyOn(service, 'getStationsNear').mockResolvedValue({ stations, truncated: false });
      vi.spyOn(service, 'getStationDetail').mockImplementation(GOOD_DETAIL as never);
      return async () => {
        const result = await handleGetRiverConditions(
          { latitude: 52.5, longitude: -1.5, source: 'ea', units: 'metric' },
          {} as NOAAService, {} as LocationStore, {} as GeocodingService, {} as OpenMeteoService, undefined, service
        );
        expect(get).toHaveBeenCalledTimes(1);
        return textOf(result).split('\n').find((line) => line.startsWith('- **Level:**'));
      };
    }
    const sent = (value: unknown, minutes: number) => ({ measure: 'G-0', value, dateTime: new Date(NOW - minutes * 60_000).toISOString() });

    it('an old one never hides a fresh one, in either order', async () => {
      const [old, fresh] = [sent([1], 400), sent('abc', 1)];
      expect(await gaugeOf([old, fresh])()).toBe(NOTHING_SHOWN);
      expect(await gaugeOf([fresh, old])()).toBe(NOTHING_SHOWN);
      expect(await gaugeOf([old])()).toBe(NOT_REPORTED);
    });

    it('keeps the warning when the older one passes 6 hours in the cache', async () => {
      const [first, second] = [sent([1], 355), sent('abc', 1)];
      for (const items of [[first, second], [second, first]]) {
        vi.setSystemTime(NOW);
        const read = gaugeOf(items);
        for (const minutes of [0, 2, 7]) {
          vi.setSystemTime(NOW + minutes * 60_000);
          expect(await read()).toBe(NOTHING_SHOWN);
        }
      }
    });

    it.each([['absent', {}], ['null', { dateTime: null }], ['empty', { dateTime: '' }], ['a word', { dateTime: 'x' }]])(
      'is stated when its time is %s, also beside an old one', async (_name, time) => {
        for (const value of ['abc', [7.77]]) {
          const row = { measure: 'G-0', value, ...time };
          for (const items of [[row], [row, sent([1], 400)], [sent([1], 400), row]]) {
            expect(await gaugeOf(items)()).toBe(NOTHING_SHOWN);
          }
        }
        expect(await gaugeOf([{ measure: 'G-0', value: null, ...time }])()).toBe(NOT_REPORTED);
      }
    );
  });
});
