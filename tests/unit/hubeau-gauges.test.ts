/**
 * The pure module for the French river gauges (`src/utils/hubeauGauges.ts`).
 *
 * The files in `tests/fixtures/hubeau/` are cut from answers recorded on 2026-12-27 between 01:55Z and 02:07Z.
 * Values are the recorded ones; station rows hold only the five fields the service asks for, reading rows only
 * its six, and at most the two newest rows of each station and quantity. The `count` of a cut reading file was
 * changed to match its rows. Every age is computed from NOW, which is passed in. No recorded answer holds a null
 * value, an unreadable time or two values for one time, so those rows are made up here.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import axios from 'axios';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  HUBEAU_READINGS_MAX_RESPONSE_BYTES,
  HUBEAU_SECTION_WAIT_MS,
  HUBEAU_STATIONS_MAX_RESPONSE_BYTES,
  HUBEAU_UNUSABLE_MESSAGE,
  classifyHubeauReading,
  formatHubeauSection,
  hubeauPoint,
  hubeauReadingParams,
  hubeauStationParams,
  isHubeauCountry,
  isInHubeauDomain,
  nearestStationCodes,
  parseHubeauReadings,
  parseHubeauStations,
  selectHubeauGauges,
  type HubeauReadings,
  type HubeauStation
} from '../../src/utils/hubeauGauges.js';

const NOW = Date.parse('2026-12-27T02:10:00Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const PARIS = [48.8566, 2.3522] as const;
const BRUNOY = [48.697, 2.504] as const;
const LYON = [45.764, 4.8357] as const;

type Row = Record<string, unknown>;
interface Envelope extends Row {
  count: number;
  data: Row[];
}
const body = (name: string): Envelope =>
  JSON.parse(readFileSync(new URL(`../fixtures/hubeau/${name}.json`, import.meta.url), 'utf8')) as Envelope;
const envelope = (data: unknown[]): unknown => ({ count: data.length, data });

const PARIS_STATIONS = parseHubeauStations(body('stations-paris'));
const LYON_STATIONS = parseHubeauStations(body('stations-lyon'));

const at = (ms: number): string => new Date(ms).toISOString();
/** A made-up row: one metre or one m³/s, not qualified, measured, ten minutes old. */
const row = (over: Row = {}): Row => ({
  code_station: 'F700000103',
  grandeur_hydro: 'H',
  date_obs: at(NOW - 10 * MIN),
  resultat_obs: 1000,
  code_methode_obs: 0,
  code_qualification_obs: 16,
  ...over
});
const classify = (rows: Row[], quantity: 'H' | 'Q' = 'H') =>
  classifyHubeauReading(parseHubeauReadings(envelope(rows)).get('F700000103')?.[quantity], quantity, NOW);

const select = (stations: HubeauStation[], readings: HubeauReadings, [lat, lon]: readonly [number, number], max = 3) =>
  selectHubeauGauges(stations, readings, lat, lon, max, NOW);

describe('limits, as numbers', () => {
  it('pins the byte limits and the wait', () => {
    expect(HUBEAU_STATIONS_MAX_RESPONSE_BYTES).toBe(1_048_576);
    expect(HUBEAU_READINGS_MAX_RESPONSE_BYTES).toBe(4_194_304);
    expect(HUBEAU_SECTION_WAIT_MS).toBe(6_000);
  });
});

describe('isInHubeauDomain', () => {
  it.each<[string, number, number]>([
    ['Paris', ...PARIS],
    ['Brest', 48.39, -4.49],
    ['Lauterbourg', 48.97, 8.18],
    ['Strasbourg', 48.57, 7.75],
    ['Bastia', 42.7, 9.45],
    ['Bonifacio', 41.39, 9.16],
    ['Pointe-à-Pitre', 16.24, -61.53],
    ['Fort-de-France', 14.6, -61.07],
    ['Cayenne', 4.92, -52.31],
    ['Saint-Denis, Réunion', -20.88, 55.45],
    ['Mamoudzou', -12.78, 45.23]
  ])('%s is inside', (_name, lat, lon) => {
    expect(isInHubeauDomain(lat, lon)).toBe(true);
  });

  it.each<[string, number, number]>([
    ['Frankfurt', 50.11, 8.68],
    ['Zurich', 47.38, 8.54],
    ['Milan', 45.46, 9.19],
    ['London', 51.51, -0.13],
    ['Cayman', 19.29, -81.38],
    ['Saint-Martin', 18.07, -63.08],
    ['Saint-Pierre', 46.78, -56.18],
    ['Nouméa', -22.27, 166.45],
    ['no number', NaN, 2.35]
  ])('%s is outside', (_name, lat, lon) => {
    expect(isInHubeauDomain(lat, lon)).toBe(false);
  });
});

describe('isHubeauCountry', () => {
  it.each(['fr', 'gp', 'mq', 'gf', 're', 'yt', 'FR', 'Re'])('%s is France', code => {
    expect(isHubeauCountry(code)).toBe(true);
  });
  it.each([['de'], ['ch'], ['mf'], ['nc'], [''], [null], [undefined], [5]])('%s is not', code => {
    expect(isHubeauCountry(code)).toBe(false);
  });
});

describe('requests', () => {
  it('pins the station query at the rounded point', () => {
    expect(hubeauStationParams({ latitude: 48.8566, longitude: -0.001 })).toEqual({
      latitude: 48.86,
      longitude: 0,
      distance: 26,
      en_service: true,
      format: 'json',
      fields: 'code_station,libelle_station,libelle_cours_eau,longitude_station,latitude_station',
      page: 1,
      size: 500
    });
    expect(Object.is(hubeauPoint(0, -0.001).longitude, 0)).toBe(true);
  });

  it('pins the reading query: newest first, from 6 hours ago in whole minutes', () => {
    expect(hubeauReadingParams(['F700000103', 'F664000602'], NOW + 59_999)).toEqual({
      code_entite: 'F700000103,F664000602',
      grandeur_hydro: 'H,Q',
      date_debut_obs: '2026-12-26T20:10:00Z',
      sort: 'desc',
      fields: 'code_station,grandeur_hydro,date_obs,resultat_obs,code_methode_obs,code_qualification_obs',
      size: 2000
    });
  });

  it('40 codes stay far under the longest address the API takes', () => {
    const codes = nearestStationCodes(PARIS_STATIONS, hubeauPoint(...PARIS));
    expect(codes).toHaveLength(40);
    const url = axios.getUri({
      url: 'https://hubeau.eaufrance.fr/api/v2/hydrometrie/observations_tr',
      params: hubeauReadingParams(codes, NOW)
    });
    expect(url.length).toBeLessThan(2083);
  });
});

describe('parseHubeauStations', () => {
  it('reads the recorded lists, a station with no river included', () => {
    expect(PARIS_STATIONS).toHaveLength(57);
    expect(PARIS_STATIONS.find(s => s.code === 'F700000103')).toEqual({
      code: 'F700000103',
      name: 'La Seine à Paris - Austerlitz [>2006] - Station débitmétrique',
      river: 'La Seine',
      latitude: 48.84468962,
      longitude: 2.365510635
    });
    expect(PARIS_STATIONS.find(s => s.code === 'H227000301')?.river).toBeNull();
    expect(parseHubeauStations(body('stations-guadeloupe'))).toHaveLength(18);
    expect(parseHubeauStations(body('readings-empty'))).toEqual([]);
  });

  it('refuses the recorded short page (HTTP 206: 2 rows of 6)', () => {
    expect(body('stations-page-206')).toMatchObject({ count: 6 });
    expect(() => parseHubeauStations(body('stations-page-206'))).toThrow(HUBEAU_UNUSABLE_MESSAGE);
    // The same two rows are good when the list says that they are all.
    expect(parseHubeauStations({ ...body('stations-page-206'), count: 2 })).toHaveLength(2);
  });

  const station = (over: Row = {}): Row => ({ ...(body('stations-bordeaux').data[0] as Row), ...over });

  it.each<[string, unknown]>([
    ['an empty string', ''],
    ['no data', { count: 0 }],
    ['data that is no list', { count: 0, data: {} }],
    ['a bare list', [station()]],
    ['no count', { data: [station()] }],
    ['a count as text', { count: '1', data: [station()] }],
    ['a renamed field', envelope([{ ...station({ code_station: undefined }), code: 'O972001001' }])],
    ['501 rows', envelope(Array.from({ length: 501 }, () => station()))]
  ])('refuses %s', (_name, value) => {
    expect(() => parseHubeauStations(value)).toThrow(HUBEAU_UNUSABLE_MESSAGE);
  });

  it.each<[string, Row]>([
    ['a pattern as code', { code_station: 'K*' }],
    ['no name', { libelle_station: null }],
    ['a latitude as text', { latitude_station: '44.8' }],
    ['a longitude out of range', { longitude_station: 181 }]
  ])('skips a row with %s, and keeps the good one', (_name, over) => {
    const parsed = parseHubeauStations(envelope([station(over), station({ code_station: 'ZZZZZZZZZZ' })]));
    expect(parsed.map(s => s.code)).toEqual(['ZZZZZZZZZZ']);
  });

  it('takes 500 rows, uses the first of two rows with one code, and cleans the name', () => {
    const rows = Array.from({ length: 500 }, (_unused, i) => station({ libelle_station: `one\n# ${i}` }));
    const parsed = parseHubeauStations(envelope(rows));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.name).toBe('one # 0');
  });
});

describe('parseHubeauReadings', () => {
  it('keeps the newest row of each station and quantity, in metres and m³/s, with no site row', () => {
    const recorded = body('readings-paris-radius');
    expect(recorded.data.filter(r => r.code_station === null)).toHaveLength(6);
    const readings = parseHubeauReadings(recorded);
    expect(readings.size).toBe(24);
    expect(readings.get('F700000103')).toEqual({
      H: { observedAtMs: Date.parse('2026-12-27T01:40:00Z'), value: 1.023, quality: 16, method: 0 },
      Q: { observedAtMs: Date.parse('2026-12-27T01:40:00Z'), value: 233, quality: 16, method: 0 }
    });
  });

  it('accepts the recorded partial page (HTTP 206: 2 rows of 3,602)', () => {
    expect(body('readings-page-206')).toMatchObject({ count: 3602 });
    expect([...parseHubeauReadings(body('readings-page-206')).keys()]).toEqual(['V300002001']);
  });

  it('gives an empty answer for an empty list', () => {
    expect(parseHubeauReadings(body('readings-empty')).size).toBe(0);
  });

  it.each<[string, unknown]>([
    ['an empty string', ''],
    ['no data', { count: 0 }],
    ['site rows only', envelope([row({ code_station: null })])],
    ['a renamed quantity', envelope([row({ grandeur_hydro: 'HIXnJ' })])],
    ['a renamed time', envelope([row({ date_obs: undefined })])],
    ['2,001 rows', envelope(Array.from({ length: 2001 }, () => row()))]
  ])('refuses %s', (_name, value) => {
    expect(() => parseHubeauReadings(value)).toThrow(HUBEAU_UNUSABLE_MESSAGE);
  });

  it('takes 2,000 rows', () => {
    expect(parseHubeauReadings(envelope(Array.from({ length: 2000 }, () => row()))).size).toBe(1);
  });
});

describe('classifyHubeauReading', () => {
  const shown = (over: Row = {}) => ({ state: 'shown', value: 1, ageMinutes: 10, stale: false, ...over });

  it('no row: no line', () => {
    expect(classifyHubeauReading(undefined, 'H', NOW)).toBeUndefined();
  });

  it.each<[string, number, unknown]>([
    ['3 h', 3 * HOUR, shown({ ageMinutes: 180 })],
    ['3 h + 1 ms', 3 * HOUR + 1, shown({ ageMinutes: 180, stale: true })],
    ['6 h', 6 * HOUR, shown({ ageMinutes: 360, stale: true })],
    ['6 h + 1 ms', 6 * HOUR + 1, undefined],
    ['5 min ahead', -5 * MIN, shown({ ageMinutes: 0 })],
    ['5 min + 1 ms ahead', -5 * MIN - 1, { state: 'none' }]
  ])('age %s', (_name, age, expected) => {
    expect(classify([row({ date_obs: at(NOW - age) })])).toEqual(expected);
  });

  it.each([0, 16, 20])('quality %i is shown', code => {
    expect(classify([row({ code_qualification_obs: code })])).toEqual(shown());
  });
  it.each([4, 8, 12, 30, 99])('quality %i is withheld', code => {
    expect(classify([row({ code_qualification_obs: code })])).toEqual({ state: 'withheld' });
  });
  it.each([[0, 'shown'], [8, 'shown'], [4, 'withheld'], [12, 'withheld'], [1, 'withheld']])('method %i is %s', (code, state) => {
    expect(classify([row({ code_methode_obs: code })])).toMatchObject({ state });
  });

  it.each<[string, Row]>([
    ['no quality', { code_qualification_obs: null }],
    ['a quality as text', { code_qualification_obs: '16' }],
    ['no method', { code_methode_obs: null }],
    ['a null value, which is not 0', { resultat_obs: null }],
    ['a value as text', { resultat_obs: '1000' }]
  ])('%s: no current reading', (_name, over) => {
    expect(classify([row(over)])).toEqual({ state: 'none' });
  });

  it.each<['H' | 'Q', number, string]>([
    ['H', -10_000, 'shown'],
    ['H', -10_001, 'none'],
    ['H', 3_000_000, 'shown'],
    ['H', 3_000_001, 'none'],
    ['Q', 0, 'shown'],
    ['Q', -1, 'none'],
    ['Q', 50_000_000, 'shown'],
    ['Q', 50_000_001, 'none']
  ])('%s of %i is %s', (quantity, value, state) => {
    expect(classify([row({ grandeur_hydro: quantity, resultat_obs: value })], quantity)).toMatchObject({ state });
  });

  const older = row({ date_obs: at(NOW - 20 * MIN), resultat_obs: 2000 });
  it.each<[string, Row[], unknown]>([
    ['the newest row, found by its time', [older, row()], shown()],
    ['a doubtful newest row is not replaced by an older good one', [older, row({ code_qualification_obs: 12 })], { state: 'withheld' }],
    ['a newest row with no value is not replaced', [older, row({ resultat_obs: null })], { state: 'none' }],
    ['a newest row too far ahead is not replaced', [older, row({ date_obs: at(NOW + HOUR) })], { state: 'none' }],
    ['two values at one time', [row(), row({ resultat_obs: 1001 })], { state: 'none' }],
    ['two qualities at one time', [row(), row({ code_qualification_obs: 12 })], { state: 'none' }],
    ['two methods at one time', [row(), row({ code_methode_obs: 8 })], { state: 'none' }],
    ['one row twice', [row(), row()], shown()],
    ['two values at an older time', [older, { ...older, resultat_obs: 2001 }, row()], shown()],
    ['a row with no zone in its time', [row(), row({ date_obs: '2026-12-27T02:00:00' })], { state: 'none' }],
    ['a row with a date that does not exist', [older, row(), row({ date_obs: '2026-02-30T02:00:00Z' })], { state: 'none' }]
  ])('%s, in both orders', (_name, rows, expected) => {
    expect(classify(rows)).toEqual(expected);
    expect(classify([...rows].reverse())).toEqual(expected);
  });

  it('a disagreement ages like any reading: at 6 hours none, 1 ms later no line', () => {
    // The time is read to the millisecond, so the clock moves and not the row.
    const pair = parseHubeauReadings(envelope([row(), row({ resultat_obs: 1001 })])).get('F700000103')?.H;
    const observed = NOW - 10 * MIN;
    expect(classifyHubeauReading(pair, 'H', observed + 6 * HOUR)).toEqual({ state: 'none' });
    expect(classifyHubeauReading(pair, 'H', observed + 6 * HOUR + 1)).toBeUndefined();
  });

  it('a disagreement stays when a third row agrees with one of the two', () => {
    expect(classify([row(), row({ resultat_obs: 1001 }), row()])).toEqual({ state: 'none' });
  });
});

describe('nearestStationCodes', () => {
  it('takes the 40 nearest whatever the order of the list, from the rounded point', () => {
    const codes = nearestStationCodes(PARIS_STATIONS, { latitude: PARIS[0], longitude: PARIS[1] });
    expect(codes).toHaveLength(40);
    expect(codes.slice(0, 3)).toEqual(['F700000102', 'F700000103', 'F700000112']);
    expect(codes).not.toContain('F486000101');
    expect(nearestStationCodes([...PARIS_STATIONS].reverse(), { latitude: PARIS[0], longitude: PARIS[1] })).toEqual(codes);
    expect(nearestStationCodes(PARIS_STATIONS, hubeauPoint(...PARIS))).toEqual(codes);
  });
});

describe('selectHubeauGauges on the recorded answers', () => {
  const near = (gauges: ReturnType<typeof select>) => gauges.map(g => [g.code, Number(g.distanceKm.toFixed(2))]);
  const parisReadings = parseHubeauReadings(body('readings-paris-radius'));
  const lyonReadings = parseHubeauReadings(body('readings-lyon'));

  it('Paris: the Austerlitz station with both values, the Marne, the Yerres', () => {
    const gauges = select(PARIS_STATIONS, parisReadings, PARIS);
    expect(near(gauges)).toEqual([['F700000103', 1.64], ['F664000602', 6.79], ['F487000501', 16.74]]);
    expect(gauges[0]).toMatchObject({ level: { value: 1.023, ageMinutes: 30 }, discharge: { value: 233, ageMinutes: 30 } });
    expect(gauges[1]).toMatchObject({ level: { value: 27.043, ageMinutes: 40 } });
    expect(gauges[1]).not.toHaveProperty('discharge');
    // The order of either list changes nothing.
    expect(select([...PARIS_STATIONS].reverse(), parisReadings, PARIS)).toEqual(gauges);
  });

  it('Brunoy: past 13 nearer stations with no reading', () => {
    const readings = parseHubeauReadings(body('readings-paris'));
    const codes = nearestStationCodes(PARIS_STATIONS, hubeauPoint(...BRUNOY));
    expect(codes.slice(0, 13).filter(code => readings.has(code))).toEqual([]);
    const first = select(PARIS_STATIONS, readings, BRUNOY)[0];
    expect(first).toMatchObject({ code: 'F483000202', level: { value: 1.66 }, discharge: { value: 0.69 } });
    expect(first?.distanceKm).toBeCloseTo(2.04, 2);
  });

  it('Lyon at full: six rivers, the fourth stale', () => {
    const gauges = select(LYON_STATIONS, lyonReadings, LYON, 6);
    expect(gauges.map(g => g.code)).toEqual(['U472002001', 'V300002001', 'V301502002', 'V302511002', 'U464401001', 'U463501001']);
    expect(gauges[3]).toMatchObject({ level: { ageMinutes: 190, stale: true } });
  });

  it('the Marne at Gournay: the level is shown and the doubtful flow is withheld', () => {
    const gournay = PARIS_STATIONS.filter(s => s.code === 'F664000104');
    expect(select(gournay, parisReadings, PARIS)[0]).toMatchObject({
      level: { state: 'shown', value: 1.151 },
      discharge: { state: 'withheld' }
    });
  });

  it('Bordeaux: one gauge for the Garonne, then the two small rivers of over five hours ago', () => {
    const readings = parseHubeauReadings(body('readings-bordeaux'));
    const gauges = select(parseHubeauStations(body('stations-bordeaux')), readings, [44.8378, -0.5792], 6);
    expect(gauges.map(g => [g.code, g.level?.state === 'shown' && g.level.stale])).toEqual([
      ['O972001002', false],
      ['O978531001', true],
      ['O965000101', true],
      ['P916000101', false]
    ]);
  });
});

describe('selectHubeauGauges, made-up stations', () => {
  const station = (code: string, east: number, river: string | null = 'La Seine'): HubeauStation => ({
    code: code.padEnd(10, '0'),
    name: `at ${code}`,
    river,
    latitude: 48,
    longitude: 2 + east
  });
  const readingsFor = (...rows: Array<[string, Row?]>): HubeauReadings =>
    parseHubeauReadings(envelope(rows.map(([code, over]) => row({ code_station: code.padEnd(10, '0'), ...over }))));
  const codes = (stations: HubeauStation[], readings: HubeauReadings, max = 6): string[] =>
    select(stations, readings, [48, 2], max).map(g => g.code.replace(/0+$/, ''));

  it('leaves out a station past 25 km, east or west', () => {
    // One degree of longitude is 74.4 km here: 24.9 km and 25.1 km.
    const readings = readingsFor(['A'], ['B'], ['C'], ['D']);
    const stations = [station('A', 0.3347, 'a'), station('B', 0.3374, 'b'), station('C', -0.3347, 'c'), station('D', -0.3374, 'd')];
    expect(codes(stations, readings).sort()).toEqual(['A', 'C']);
  });

  it('a nearer station whose only value is withheld gives its river to the next one', () => {
    const readings = readingsFor(['A', { code_qualification_obs: 12 }], ['B']);
    expect(codes([station('A', 0.01), station('B', 0.02)], readings)).toEqual(['B']);
  });

  it('one station for each river name in any letter case, and each station with no river name', () => {
    const readings = readingsFor(['A'], ['B'], ['C'], ['D']);
    const stations = [station('A', 0.01, 'LA SEINE'), station('B', -0.02), station('C', 0.03, null), station('D', 0.04, null)];
    expect(codes(stations, readings)).toEqual(['A', 'C', 'D']);
  });

  it('at one place: more shown values first, then the code', () => {
    const readings = readingsFor(['A'], ['B'], ['B', { grandeur_hydro: 'Q' }], ['C']);
    const here = [station('C', 0.01), station('A', 0.01), station('B', 0.01)];
    expect(codes(here, readings)).toEqual(['B']);
    expect(codes(here.slice(0, 2), readings)).toEqual(['A']);
  });

  it('shows the nearest `max` rivers', () => {
    const readings = readingsFor(['A'], ['B'], ['C']);
    const stations = [station('A', 0.03, 'a'), station('B', 0.02, 'b'), station('C', 0.01, 'c')];
    expect(codes(stations, readings, 2)).toEqual(['C', 'B']);
  });
});

describe('formatHubeauSection', () => {
  const lines = (over: Row, prefs = METRIC_PREFERENCES): string => {
    const readings = parseHubeauReadings(envelope([row({ grandeur_hydro: 'Q' }), row(over)]));
    const stations = PARIS_STATIONS.filter(s => s.code === 'F700000103');
    return formatHubeauSection(select(stations, readings, PARIS), prefs, 'standard')
      .split('\n').find(line => line.startsWith('- **Water level:**')) ?? '';
  };

  it('nothing to show: no text', () => {
    expect(formatHubeauSection([], METRIC_PREFERENCES, 'standard')).toBe('');
  });

  it.each<[string, Row, string, string]>([
    ['one level', { resultat_obs: 1023 }, "1.02 m on the station's own scale", "3.36 ft on the station's own scale"],
    ['the Gier at Givors', { resultat_obs: -46 }, "0.05 m below zero on the station's own scale", "0.15 ft below zero on the station's own scale"],
    ['a level that displays as zero', { resultat_obs: -1 }, "0.00 m on the station's own scale", "0.00 ft on the station's own scale"]
  ])('%s', (_name, over, metric, imperial) => {
    expect(lines(over)).toBe(`- **Water level:** ${metric} (observed 10 minutes ago)`);
    expect(lines(over, IMPERIAL_PREFERENCES)).toBe(`- **Water level:** ${imperial} (observed 10 minutes ago)`);
  });

  it.each([
    [4, 'less than 0.01 m³/s', 'less than 0.01 m³/s (less than 0.2 ft³/s)'],
    [5, '0.01 m³/s', '0.01 m³/s (0.18 ft³/s)'],
    [0, '0.00 m³/s', '0.00 m³/s (0.00 ft³/s)']
  ])('a flow of %d l/s', (litres, metric, imperial) => {
    const readings = parseHubeauReadings(envelope([row({ grandeur_hydro: 'Q', resultat_obs: litres })]));
    const stations = PARIS_STATIONS.filter(s => s.code === 'F700000103');
    for (const [prefs, words] of [[METRIC_PREFERENCES, metric], [IMPERIAL_PREFERENCES, imperial]] as const) {
      expect(formatHubeauSection(select(stations, readings, PARIS), prefs, 'standard')).toContain(`- **Discharge:** ${words} (observed`);
    }
  });

  it('withheld, no reading and stale each have their own words', () => {
    expect(lines({ code_qualification_obs: 12 })).toBe(
      "- **Water level:** not shown, because the publisher marks this reading as doubtful, estimated or out of the sensor's range"
    );
    expect(lines({ resultat_obs: null })).toBe('- **Water level:** no current reading');
    expect(lines({ date_obs: at(NOW - 190 * MIN) })).toBe(
      "- **Water level:** 1.00 m on the station's own scale (observed 3.2 hours ago — stale, older than 3 hours)"
    );
  });

  const section = (detail: string): string =>
    formatHubeauSection(
      select(PARIS_STATIONS, parseHubeauReadings(body('readings-paris-radius')), PARIS, 2), METRIC_PREFERENCES, detail
    );

  it('the whole text at Paris', () => {
    expect(section('standard')).toBe(`## Measured River Gauges (France)

### La Seine à Paris - Austerlitz [>2006] - Station débitmétrique
- **Distance:** 1.6 km (1.0 mi)
- **Water level:** 1.02 m on the station's own scale (observed 30 minutes ago)
- **Discharge:** 233 m³/s (observed 30 minutes ago)

### La Marne à Saint-Maurice - Barrage (aval) [VNF]
- **Distance:** 6.8 km (4.2 mi)
- **Water level:** 27.04 m on the station's own scale (observed 40 minutes ago)

*Nearest station with a recent reading on each of the nearest rivers within 25 km (at most 3; \`detail: "full"\` shows up to 6). At most the 40 nearest stations are read. These are measured readings, separate from the modeled answer above, which may be for a different river. Each level is counted from that station's own zero. At some stations, mostly at locks and dams, that zero is sea level. A level is not the water depth, it can be below zero, and levels at two stations cannot be compared. Near the coast a level can move with the tide. Discharge is mostly calculated from the level. No flood level is given here, so a reading is not a flood warning or an all-clear.*

*Source: Hub'Eau, Hydrométrie (hubeau.eaufrance.fr): PHyC, Service central Vigicrues and the station operators, Licence Ouverte. Raw data, not validated.*`);
  });

  it('at full the footer names the higher limit only', () => {
    expect(section('full')).toContain('within 25 km (at most 6). At most the 40');
    expect(section('full')).not.toContain('detail:');
  });
});
