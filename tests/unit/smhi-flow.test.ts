/**
 * The pure module for Swedish river flow (`src/utils/smhiFlow.ts`).
 *
 * `tests/fixtures/smhi-flow/latest-hour-cut.json` is cut from SMHI's national file as recorded on 2026-12-27 at
 * 17:45Z: 14 of its 154 stations, each whole and unchanged. The newest values are of 17:00Z. The recorded file has
 * no station of another owner, no letter but `O`, no null and no two values for one time, so those rows are made
 * up here. Limits are written as numbers, not read from the module (G160).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import {
  SMHI_FLOW_MAX_RESPONSE_BYTES,
  SMHI_FLOW_SECTION_WAIT_MS,
  SMHI_FLOW_STATIONS_SHOWN,
  SMHI_FLOW_STATIONS_SHOWN_FULL,
  formatSmhiFlowSection,
  parseSmhiFlow,
  selectSmhiFlowStations,
  type SmhiFlowReading
} from '../../src/utils/smhiFlow.js';

const NOW = Date.parse('2026-12-27T17:45:00Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const UNUSABLE = 'SMHI returned an unusable river flow response';

type Point = readonly [latitude: number, longitude: number];
const KRISTIANSTAD: Point = [56.0294, 14.1567];
const OREBRO: Point = [59.2741, 15.2066];
const VISBY: Point = [57.6348, 18.2948];
const UMEA: Point = [63.8258, 20.263];
const HELSINGOR: Point = [56.0361, 12.6136];

type Row = Record<string, unknown>;
interface Body extends Row {
  parameter: Row;
  station: Row[];
}
const recorded = (): Body =>
  JSON.parse(readFileSync(new URL('../fixtures/smhi-flow/latest-hour-cut.json', import.meta.url), 'utf8')) as Body;
const recordedStation = (id: number): Row => recorded().station.find((s) => s.id === id)!;

const HERE: Point = [60, 15];
/** A made-up value: 1 m³/s, letter O, ten minutes old. */
const v = (over: Row = {}): Row => ({ date: NOW - 10 * MIN, value: 1, quality: 'O', ...over });
/** A made-up station at HERE. */
const s = (over: Row = {}): Row => ({
  ...recordedStation(2444), id: 1, name: 'MADE UP', latitude: HERE[0], longitude: HERE[1], value: [v()], ...over
});
const file = (...station: unknown[]): Body => ({ ...recorded(), station: station as Row[] });

const select = (body: unknown, point: Point = HERE, max = 3, now = NOW): SmhiFlowReading[] =>
  selectSmhiFlowStations(parseSmhiFlow(body), point[0], point[1], max, now);
const ids = (...args: Parameters<typeof select>): number[] => select(...args).map(({ id }) => id);
/** The values of one station, with a good station beside it so that the file itself is good. */
const read = (rows: unknown[], now = NOW): SmhiFlowReading | undefined =>
  select(file(s({ value: rows }), s({ id: 9, latitude: 20 })), HERE, 3, now)[0];
const section = (body: unknown, point: Point = HERE, prefs: UnitPreferences = METRIC_PREFERENCES, detail = 'standard', now = NOW) =>
  formatSmhiFlowSection(select(body, point, detail === 'full' ? 6 : 3, now), prefs, detail);
const line = (text: string, label: string): string | undefined =>
  text.split('\n').find((candidate) => candidate.startsWith(`- **${label}:**`));

describe('limits, as numbers', () => {
  it('pins the byte limit, the wait and the counts', () => {
    expect(SMHI_FLOW_MAX_RESPONSE_BYTES).toBe(1_048_576);
    expect(SMHI_FLOW_SECTION_WAIT_MS).toBe(6_000);
    expect([SMHI_FLOW_STATIONS_SHOWN, SMHI_FLOW_STATIONS_SHOWN_FULL]).toEqual([3, 6]);
  });
});

describe('parseSmhiFlow', () => {
  it('reads the recorded stations as raw facts, an empty one and one with no basin included', () => {
    const stations = parseSmhiFlow(recorded());
    expect(stations).toHaveLength(14);
    expect(stations.find(({ id }) => id === 2525)).toEqual({
      id: 2525,
      name: 'TORSEBRO ÖVRE',
      basin: 'HELGE Å',
      basinKm2: 3668.003465,
      latitude: 56.1109,
      longitude: 14.1323,
      rows: [17.3, 6.19, 0.563, 0.003].map((value, i) => ({
        atMs: Date.parse('2026-12-27T16:15:00Z') + i * 15 * MIN, value, letter: 'O'
      })),
      timeUnreadable: false
    });
    expect(stations.find(({ id }) => id === 2292)?.rows).toEqual([]);
    expect(stations.find(({ id }) => id === 2119)?.basin).toBeNull();
  });

  it.each<[string, () => unknown]>([
    ['an empty string', () => ''],
    ['null', () => null],
    ['a list', () => [recorded()]],
    ['no station array', () => ({ ...recorded(), station: undefined })],
    ['a station object', () => ({ ...recorded(), station: {} })],
    ['no parameter', () => ({ ...recorded(), parameter: undefined })],
    ['the daily parameter', () => ({ ...recorded(), parameter: { ...recorded().parameter, key: '1' } })],
    ['the parameter as a number', () => ({ ...recorded(), parameter: { ...recorded().parameter, key: 2 } })],
    ['another unit', () => ({ ...recorded(), parameter: { ...recorded().parameter, unit: 'l/s' } })],
    ['no stations', () => file()],
    ['only empty stations', () => file(recordedStation(2292), recordedStation(2614))],
    ['only null values', () => file(s({ value: [v({ value: null })] }))],
    ['only values out of range', () => file(s({ value: [v({ value: -1 }), v({ value: 50_001 })] }))],
    ['only unreadable times', () => file(s({ value: [v({ date: '2026-12-27' })] }))],
    ['only another owner', () => file(s({ owner: 'Extern' }))],
    ['5,001 stations', () => file(...Array.from({ length: 5_001 }, () => s()))]
  ])('refuses %s', (_name, body) => {
    expect(() => parseSmhiFlow(body())).toThrow(new Error(UNUSABLE));
  });

  it('takes 5,000 stations, and a name on two lines becomes one line', () => {
    const parsed = parseSmhiFlow(file(...Array.from({ length: 5_000 }, (_unused, i) => s({ id: i, name: `ONE\n# ${i}` }))));
    expect(parsed).toHaveLength(5_000);
    expect(parsed[4_999]?.name).toBe('ONE # 4999');
  });

  it('equal copies of one station number are one station', () => {
    expect(parseSmhiFlow(file(s(), s(), s({ id: 2 }), s())).map(({ id }) => id)).toEqual([1, 2]);
  });

  it.each<[string, Row, Row]>([
    ['two values at one time', { value: [v()] }, { value: [v({ value: 17.3 })] }],
    ['an older O and a newer Y', { value: [v({ date: NOW - 25 * MIN })] }, { value: [v({ quality: 'Y' })] }],
    ['two places', {}, { latitude: 60.01 }]
  ])('copies of one number with %s: dropped in each order, a third copy does not bring it back, and the next station is shown', (_name, a, b) => {
    const next = [2, 3, 4].map((id) => s({ id, latitude: 60 + id / 100 }));
    for (const copies of [[a, b], [b, a], [a, b, a], [b, a, a]]) {
      expect(ids(file(...copies.map((over) => s(over)), ...next))).toEqual([2, 3, 4]);
    }
  });

  it.each<[string, unknown]>([
    ['no object', null],
    ['a number as text', s({ id: '1' })],
    ['no name', s({ name: ' ' })],
    ['a latitude as text', s({ latitude: '60' })],
    ['a longitude out of range', s({ longitude: 181 })],
    ['no value list', s({ value: null })],
    ['101 values', s({ value: Array.from({ length: 101 }, () => v()) })],
    ['another owner', s({ owner: 'Extern' })],
    ['an owner in other letters', s({ owner: 'smhi' })]
  ])('skips a station with %s, and keeps the good one', (_name, bad) => {
    expect(parseSmhiFlow(file(bad, s({ id: 2 }))).map(({ id }) => id)).toEqual([2]);
  });

  it('takes 100 values', () => {
    expect(parseSmhiFlow(file(s({ value: Array.from({ length: 100 }, () => v()) })))[0]?.rows).toHaveLength(100);
  });

  it.each([[0], [-5], [null], ['12'], [undefined]])('a basin size of %s is no size', (catchmentSize) => {
    expect(parseSmhiFlow(file(s({ catchmentSize })))[0]?.basinKm2).toBeNull();
  });

  it('a file in which every value is marked Y is good, with nothing to show', () => {
    const body = recorded();
    for (const station of body.station) for (const row of station.value as Row[]) row.quality = 'Y';
    expect(parseSmhiFlow(body)).toHaveLength(14);
    expect(ids(body, KRISTIANSTAD, 6)).toEqual([]);
  });
});

describe('the newest value decides', () => {
  const older = v({ date: NOW - 25 * MIN, value: 2 });

  it.each<[string, unknown[]]>([
    ['a newest value marked Y', [older, v({ quality: 'Y' })]],
    ['a newest value with an unknown letter', [older, v({ quality: 'X' })]],
    ['a small letter', [older, v({ quality: 'o' })]],
    ['a newest value with no letter', [older, v({ quality: null })]],
    ['a newest null, which is not 0', [older, v({ value: null })]],
    ['a newest value as text', [older, v({ value: '1' })]],
    ['a newest value below 0', [older, v({ value: -0.001 })]],
    ['a newest value over 50,000', [older, v({ value: 50_000.1 })]],
    ['two values for the newest time', [v(), v({ value: 1.1 })]],
    ['two letters for the newest time', [v(), v({ quality: 'G' })]],
    ['a value and a null for the newest time', [v(), v({ value: null })]],
    ['a time as text', [v(), v({ date: '2026-12-27T17:45:00Z' })]],
    ['a time that is no whole number', [v(), v({ date: 1.5 })]],
    ['a row that is no object', [v(), null]],
    ['a newest time too far ahead', [older, v({ date: NOW + HOUR })]],
    ['no value at all', []]
  ])('%s drops the station: no older value takes its place, in either order', (_name, rows) => {
    expect(read(rows)).toBeUndefined();
    expect(read([...rows].reverse())).toBeUndefined();
  });

  it.each<[string, unknown[], number]>([
    ['the newest by its time', [older, v()], 1],
    ['the letter G', [v({ quality: 'G' })], 1],
    ['0', [v({ value: 0 })], 0],
    ['50,000', [v({ value: 50_000 })], 50_000],
    ['the same row twice', [v(), v()], 1],
    ['two values for an older time', [older, { ...older, value: 3 }, v()], 1],
    ['an older value marked Y', [{ ...older, quality: 'Y' }, v()], 1]
  ])('%s is shown, in either order', (_name, rows, value) => {
    expect(read(rows)?.value).toBe(value);
    expect(read([...rows].reverse())?.value).toBe(value);
  });

  it.each<[string, number, object | undefined]>([
    ['3 h', 3 * HOUR, { ageMinutes: 180, stale: false }],
    ['3 h + 1 ms', 3 * HOUR + 1, { ageMinutes: 180, stale: true }],
    ['6 h', 6 * HOUR, { ageMinutes: 360, stale: true }],
    ['6 h + 1 ms', 6 * HOUR + 1, undefined],
    ['5 min ahead', -5 * MIN, { ageMinutes: 0, stale: false }],
    ['5 min + 1 ms ahead', -5 * MIN - 1, undefined]
  ])('age %s', (_name, age, expected) => {
    const reading = read([v({ date: NOW - age })]);
    if (expected === undefined) expect(reading).toBeUndefined();
    else expect(reading).toMatchObject(expected);
  });

  it('no clock, no reading', () => {
    expect(read([v()], NaN)).toBeUndefined();
  });
});

describe('the span of the hour', () => {
  const at = (minutes: number, over: Row): Row => v({ date: NOW - 10 * MIN - minutes * MIN, ...over });

  it.each<[string, Row[], number, number]>([
    ['60 min older counts', [v(), at(60, { value: 9 })], 1, 9],
    ['60 min and 1 ms older does not', [v(), v({ date: NOW - 70 * MIN - 1, value: 9 })], 1, 1],
    ['the newest itself counts', [v({ value: 9 }), at(15, { value: 1 })], 1, 9],
    ['a value marked Y does not widen it', [v(), at(15, { value: 9, quality: 'Y' })], 1, 1],
    ['an impossible value does not widen it', [v(), at(15, { value: 60_000 }), at(30, { value: -1 }), at(45, { value: null })], 1, 1]
  ])('%s', (_name, rows, lowest, highest) => {
    expect(read(rows)).toMatchObject({ lowest, highest });
  });
});

describe('selectSmhiFlowStations', () => {
  const near = (point: Point, max = 3) =>
    select(recorded(), point, max).map(({ id, distanceKm }) => [id, Number(distanceKm.toFixed(2))]);

  it('takes the nearest stations of the recorded file', () => {
    expect(near(KRISTIANSTAD)).toEqual([[2525, 9.19], [1697, 9.43], [2256, 10.48]]);
    expect(near(KRISTIANSTAD, 6)).toEqual([[2525, 9.19], [1697, 9.43], [2256, 10.48], [2143, 17.02], [2444, 20.11]]);
    expect(near(OREBRO)).toEqual([[2139, 3.22], [2770, 8.42]]);
    expect(near(VISBY)).toEqual([[2365, 20.01]]);
    expect(near(HELSINGOR)).toEqual([[2127, 12.34]]);
    expect(near(UMEA)).toEqual([]);
    expect(near(KRISTIANSTAD, 0)).toEqual([]);
  });

  it('the order of the stations and of their values changes nothing', () => {
    const body = recorded();
    body.station.reverse();
    for (const station of body.station) (station.value as Row[]).reverse();
    expect(select(body, KRISTIANSTAD, 6)).toEqual(select(recorded(), KRISTIANSTAD, 6));
  });

  it('a recorded station with no values never takes a place', () => {
    const empty = recordedStation(2292);
    const point: Point = [empty.latitude as number, empty.longitude as number];
    const farther = [1, 2, 3].map((id) => s({ id, latitude: point[0] + id * 0.01, longitude: point[1] }));
    expect(ids(file(empty, ...farther), point)).toEqual([1, 2, 3]);
  });

  it.each<[string, Row]>([
    ['another owner', { owner: 'Extern' }],
    ['a value marked Y', { value: [v({ quality: 'Y' })] }],
    ['an old value', { value: [v({ date: NOW - 7 * HOUR })] }]
  ])('a nearer station with %s gives its place to the next', (_name, over) => {
    const others = [2, 3, 4].map((id) => s({ id, latitude: 60 + id * 0.01 }));
    expect(ids(file(s(over), ...others))).toEqual([2, 3, 4]);
  });

  it('leaves out a station past 25 km, in each direction', () => {
    // 1 degree of latitude is 111.19 km and one of longitude 55.6 km here: 24.99 km and 25.01 km.
    const body = file(
      s({ id: 1, latitude: 60.22475 }), s({ id: 2, latitude: 60.22493 }),
      s({ id: 3, latitude: 59.77525 }), s({ id: 4, latitude: 59.77507 }),
      s({ id: 5, longitude: 15.4494 }), s({ id: 6, longitude: 15.4502 }),
      s({ id: 7, longitude: 14.5506 }), s({ id: 8, longitude: 14.5498 })
    );
    expect(ids(body, HERE, 9).sort()).toEqual([1, 3, 5, 7]);
  });

  it('at one distance the lower station number comes first, as a number', () => {
    expect(ids(file(s({ id: 10 }), s({ id: 9 }), s({ id: 11 })), HERE, 2)).toEqual([9, 10]);
  });
});

const KRISTIANSTAD_SECTION = `## Measured River Flow (Sweden)

### Station Torsebro Övre
- **Distance:** 9.2 km (5.7 mi)
- **Basin:** Helge Å; 3,668 km² drain to this station
- **Discharge:** less than 0.01 m³/s (observed 45 minutes ago)
- **In the hour up to that reading:** between less than 0.01 m³/s and 17.3 m³/s

### Station Köpinge
- **Distance:** 9.4 km (5.9 mi)
- **Basin:** Helge Å; 1.8 km² drain to this station
- **Discharge:** less than 0.01 m³/s (observed 45 minutes ago)

### Station Nymölla
- **Distance:** 10.5 km (6.5 mi)
- **Basin:** Helge Å; 352 km² drain to this station
- **Discharge:** 1.8 m³/s (observed 45 minutes ago)

*The nearest SMHI stations with a recent reading within 25 km (at most 3; \`detail: "full"\` shows up to 6). These are measured readings, separate from the modeled answer above, which may be for a different river. SMHI names the station and the main basin, not the river: a station that drains a small area is on a small stream. Dams and power stations can change the flow within minutes. A value can be wrong, for example when there is ice. No flood level is given here, so a reading is not a flood warning or an all-clear.*

*Source: SMHI, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and converted the units.*`;

describe('formatSmhiFlowSection', () => {
  it('nothing to show: no text', () => {
    expect(formatSmhiFlowSection([], METRIC_PREFERENCES, 'standard')).toBe('');
  });

  it('the whole text at Kristianstad, metric', () => {
    expect(section(recorded(), KRISTIANSTAD)).toBe(KRISTIANSTAD_SECTION);
  });

  it('the whole text at Kristianstad, imperial', () => {
    expect(section(recorded(), KRISTIANSTAD, IMPERIAL_PREFERENCES)).toBe(
      KRISTIANSTAD_SECTION
        .replaceAll('less than 0.01 m³/s', 'less than 0.01 m³/s (less than 0.2 ft³/s)')
        .replace('and 17.3 m³/s', 'and 17.3 m³/s (611 ft³/s)')
        .replace('1.8 m³/s', '1.8 m³/s (62.5 ft³/s)')
        .replace('3,668 km²', '3,668 km² (1,416 mi²)')
        .replace('1.8 km²', '1.8 km² (0.7 mi²)')
        .replace('352 km²', '352 km² (136 mi²)')
    );
  });

  it('at full: five stations, and the footer names the higher limit only', () => {
    const text = section(recorded(), KRISTIANSTAD, METRIC_PREFERENCES, 'full');
    expect(text.match(/^### .*$/gm)).toEqual([
      '### Station Torsebro Övre', '### Station Köpinge', '### Station Nymölla', '### Station Spånga Nedre', '### Station Collins Mölla 2'
    ]);
    expect(text).toContain('*The nearest SMHI stations with a recent reading within 25 km (at most 6). These are');
    expect(text).not.toContain('detail:');
  });

  it('only the distance unit decides the second unit', () => {
    const text = section(recorded(), KRISTIANSTAD, { ...METRIC_PREFERENCES, distance: 'mi' });
    expect(line(text, 'Discharge')).toBe('- **Discharge:** less than 0.01 m³/s (less than 0.2 ft³/s) (observed 45 minutes ago)');
    expect(line(text, 'Basin')).toBe('- **Basin:** Helge Å; 3,668 km² (1,416 mi²) drain to this station');
    expect(section(recorded(), KRISTIANSTAD, { ...IMPERIAL_PREFERENCES, distance: 'km' })).toBe(KRISTIANSTAD_SECTION);
  });

  it.each<[number, string, string]>([
    [0, '0.00 m³/s', '0.00 m³/s (0.00 ft³/s)'],
    [0.0001, 'less than 0.01 m³/s', 'less than 0.01 m³/s (less than 0.2 ft³/s)'],
    [0.0049, 'less than 0.01 m³/s', 'less than 0.01 m³/s (less than 0.2 ft³/s)'],
    [0.005, '0.01 m³/s', '0.01 m³/s (0.18 ft³/s)'],
    [0.0051, '0.01 m³/s', '0.01 m³/s (0.18 ft³/s)']
  ])('%s m³/s', (value, metric, imperial) => {
    const body = file(s({ value: [v({ value })] }), s({ id: 9, latitude: 20 }));
    expect(line(section(body), 'Discharge')).toBe(`- **Discharge:** ${metric} (observed 10 minutes ago)`);
    expect(line(section(body, HERE, IMPERIAL_PREFERENCES), 'Discharge')).toBe(`- **Discharge:** ${imperial} (observed 10 minutes ago)`);
  });

  it('a recorded 0 stays 0.00, with no span', () => {
    const solnen = recordedStation(2291);
    const text = section(recorded(), [solnen.latitude as number, solnen.longitude as number]);
    expect(text).toContain('### Station Solnen\n- **Distance:** 0.0 km (0.0 mi)\n- **Basin:** Virån; 8.1 km² drain to this station\n- **Discharge:** 0.00 m³/s (observed 45 minutes ago)\n\n');
  });

  it('a stale reading says so', () => {
    expect(line(section(file(s({ value: [v({ date: NOW - 190 * MIN })] }))), 'Discharge')).toBe(
      '- **Discharge:** 1.0 m³/s (observed 3.2 hours ago — stale, older than 3 hours)'
    );
  });

  it('a span whose m³/s print alike has no line, in either unit setting', () => {
    const body = file(s({ value: [v({ value: 10.01 }), v({ date: NOW - 25 * MIN, value: 10.04 })] }));
    expect(line(section(body), 'In the hour up to that reading')).toBeUndefined();
    expect(line(section(body, HERE, IMPERIAL_PREFERENCES), 'In the hour up to that reading')).toBeUndefined();
  });

  it.each<[number, number, string | undefined]>([
    [0.999, 1.001, undefined], // 1.00 and 1.0
    [99.96, 100.2, undefined], // 100.0 and 100
    [0.001, 0.002, undefined],
    [1.76, 1.77, undefined],
    [0.99, 1.04, 'between 0.99 m³/s and 1.0 m³/s'],
    [99.9, 100.2, 'between 99.9 m³/s and 100 m³/s'],
    [1_234, 1_235, 'between 1,234 m³/s and 1,235 m³/s'],
    [0, 0.001, 'between 0.00 m³/s and less than 0.01 m³/s'],
    [0.001, 0.01, 'between less than 0.01 m³/s and 0.01 m³/s']
  ])('a span of %s and %s compares the printed numbers', (low, high, expected) => {
    const body = file(s({ value: [v({ value: low }), v({ date: NOW - 25 * MIN, value: high })] }));
    const label = 'In the hour up to that reading';
    expect(line(section(body), label)).toBe(expected === undefined ? undefined : `- **${label}:** ${expected}`);
    if (expected === undefined) expect(line(section(body, HERE, IMPERIAL_PREFERENCES), label)).toBeUndefined();
  });

  it.each([
    [0.1, '0.1 km² drain to this station'],
    [0.12, '0.1 km² drain to this station'],
    [0.14, '0.1 km² (0.1 mi²) drain to this station']
  ])('a basin of %s km² has square miles only when they do not print as 0.0', (catchmentSize, expected) => {
    expect(line(section(file(s({ catchmentName: '', catchmentSize })), HERE, IMPERIAL_PREFERENCES), 'Basin')).toBe(`- **Basin:** ${expected}`);
  });

  it.each<[string, Row, string | undefined]>([
    ['no basin name', { catchmentName: '', catchmentSize: 8.4 }, '8.4 km² drain to this station'],
    ['a name that leaves an entity open', { catchmentName: '&#9989', catchmentSize: 8.4 }, '& #9989; 8.4 km² drain to this station'],
    ['no size', { catchmentName: 'HELGE Å', catchmentSize: null }, 'Helge Å'],
    ['neither', { catchmentName: '', catchmentSize: null }, undefined],
    ['a size that prints as 0.0', { catchmentName: 'HELGE Å', catchmentSize: 0.04 }, 'Helge Å'],
    ['99.94', { catchmentName: '', catchmentSize: 99.94 }, '99.9 km² drain to this station'],
    ['99.96', { catchmentName: '', catchmentSize: 99.96 }, '100 km² drain to this station'],
    ['23,102.9', { catchmentName: 'KALIXÄLVEN', catchmentSize: 23_102.9 }, 'Kalixälven; 23,103 km² drain to this station']
  ])('the basin line with %s', (_name, over, expected) => {
    expect(line(section(file(s(over))), 'Basin')).toBe(expected === undefined ? undefined : `- **Basin:** ${expected}`);
  });

  it.each([
    ['ÅSBRO 3', 'Åsbro 3'],
    ['TÄRENDÖ 2', 'Tärendö 2'],
    ['ÖVRE-ÄNGE Å', 'Övre-Änge Å'],
    ['Already Mixed', 'Already Mixed'],
    ['(ÖVRE) DAMM', '(Övre) Damm']
  ])('%s is written %s', (name, expected) => {
    expect(section(file(s({ name }))).split('\n')[2]).toBe(`### Station ${expected}`);
  });

  it('gives no verdict, and never calls the basin a river', () => {
    const text = section(recorded(), KRISTIANSTAD, METRIC_PREFERENCES, 'full');
    const blocks = text.slice(0, text.indexOf('*The nearest'));
    expect(blocks).not.toMatch(/normal|\blow\b|\bhigh|safe|rising|falling|river:/i);
    expect(text).not.toMatch(/normal|\blow\b|safe|rising|falling/i);
  });
});

describe('two different values for one older time', () => {
  const T = NOW - 10 * MIN;
  const twin = (minutes: number, over: Row, other: Row): Row[] => [over, other].map((row) => v({ date: T - minutes * MIN, ...row }));
  const newest = v({ value: 5 });
  const RANGE = 'In the hour up to that reading';

  it.each<[string, Row[]]>([
    ['two values', twin(15, { value: 5 }, { value: 900 })],
    ['a value and a null', twin(15, { value: 900 }, { value: null })],
    ['one value under two letters', twin(15, { value: 900, quality: 'G' }, { value: 900, quality: 'O' })],
    ['two values at exactly 60 min', twin(60, { value: 5 }, { value: 900 })]
  ])('%s: the reading stays, with no range line, in both orders', (_name, twins) => {
    const rows = [v({ date: T - 30 * MIN, value: 3 }), ...twins, newest];
    for (const list of [rows, [...rows].reverse()]) {
      expect(read(list)).toMatchObject({ value: 5, lowest: 5, highest: 5 });
      const text = section(file(s({ value: list })));
      expect(line(text, 'Discharge')).toBe('- **Discharge:** 5.0 m³/s (observed 10 minutes ago)');
      expect(line(text, RANGE)).toBeUndefined();
    }
  });

  it.each<[string, Row[]]>([
    ['the same row twice', twin(15, { value: 9 }, { value: 9 })],
    ['two values 60 min and 1 ms before', [
      v({ date: T - 60 * MIN - 1, value: 5 }), v({ date: T - 60 * MIN - 1, value: 900 }), v({ date: T - 15 * MIN, value: 9 })
    ]]
  ])('%s: the range stays, in both orders', (_name, rows) => {
    for (const list of [[...rows, newest], [newest, ...rows]]) {
      expect(read(list)).toMatchObject({ value: 5, lowest: 5, highest: 9 });
      expect(line(section(file(s({ value: list }))), RANGE)).toBe(`- **${RANGE}:** between 5.0 m³/s and 9.0 m³/s`);
    }
  });
});
