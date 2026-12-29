/**
 * The shared module of the national river and lake gauges (`src/utils/nationalGauges.ts`): series, choice and text.
 * The numbers are those recorded on 2026-12-28; each test hands its own clock over.
 */

import { describe, it, expect } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import {
  NATIONAL_GAUGES,
  formatNationalGaugeSection,
  isInNationalBox,
  joinNationalGauges,
  nationalGaugesShown,
  nationalStationsInReach,
  readNationalSeries,
  selectNationalGauges,
  type NationalGauge,
  type NationalGaugeCountry,
  type NationalSeries
} from '../../src/utils/nationalGauges.js';
import {
  BERN,
  BUERGLEN,
  DAUGAVPILS,
  GENEVA,
  LATVIAN_GAUGES,
  LATVIAN_NOW,
  RIGA,
  SWISS_GAUGES,
  SWISS_NOW,
  ZURICH,
  gaugeOf,
  madeGauge,
  splitGauges
} from '../helpers/nationalGaugeFixtures.js';

const MIN = 60_000;
const HOUR = 3_600_000;
type Point = readonly [latitude: number, longitude: number];

function section(
  gauges: readonly NationalGauge[],
  country: NationalGaugeCountry,
  point: Point,
  nowMs: number,
  prefs: UnitPreferences = METRIC_PREFERENCES,
  detail = 'standard'
): string {
  const shown = selectNationalGauges(gauges, country, ...point, nationalGaugesShown(detail), nowMs);
  return formatNationalGaugeSection(shown, country, prefs, detail);
}

/** One gauge at Bern, on a lake, or at Daugavpils, whose series are given. */
const one = (country: NationalGaugeCountry, series: Partial<NationalGauge>, nowMs = SWISS_NOW, prefs = METRIC_PREFERENCES): string => {
  const [latitude, longitude] = country === 'ch' ? BERN : DAUGAVPILS;
  const gauge: NationalGauge = { id: '1000', name: 'Test', water: null, ...(country === 'ch' && { isLake: true as const }), latitude, longitude, ...series };
  return section([gauge], country, [latitude, longitude], nowMs, prefs);
};
const rows = (...entries: Array<[minutesAgo: number, value: number | null]>): NationalSeries => ({
  rows: entries.map(([minutesAgo, value]) => ({ atMs: SWISS_NOW - minutesAgo * MIN, value })),
  timeUnreadable: false
});
const lines = (text: string, start: string): string[] => text.split('\n').filter(line => line.startsWith(start));
const headings = (text: string): string[] => lines(text, '### ');

const SWISS_FOOTER = (shown: string): string =>
  `*Of the stations that could be read, the nearest with a recent reading on each of the nearest rivers and lakes within 25 km (${shown}). A nearer station can be missing. These are measured readings, separate from the modeled answer above, which may be for a different river. A level is the height of the water surface above sea level, not the depth, and the height of a station's zero can be wrong. A level is shown for lakes only, because the levels of some river stations differ from those on the office's own pages. Dams and power stations can change a reading within minutes. The values are raw and not checked. No flood level is given here, so a reading is not a flood warning or an all-clear. The office's own flood information is at https://www.hydrodaten.admin.ch/.*

*Source: Federal Office for the Environment FOEN (BAFU), "Hydrologische Beobachtungen", https://data.bafu.admin.ch/dataproduct-water-observations. This server chose the stations and converted the units.*`;
const LATVIAN_FOOTER = (shown: string): string =>
  `*Of the stations that could be read, the nearest with a recent reading within 25 km (${shown}). A nearer station can be missing. These are measured readings, separate from the modeled answer above, which may be for a different river. LVĢMC names the station, not the river: a station can stand on a river, on a lake, at a dam or where the sea moves the level. Each level is counted from that station's own zero. It is not the water depth, it can be below zero, and levels at two stations cannot be compared. The values had only a basic check. No flood level is given here, so a reading is not a flood warning or an all-clear.*

*Source: Latvian Environment, Geology and Meteorology Centre (LVĢMC), CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). This server chose the stations and converted the units.*`;
const THREE = 'at most 3; `detail: "full"` shows up to 6';

describe('the section in Switzerland', () => {
  it('Bern, metric', () => {
    expect(section(SWISS_GAUGES, 'ch', BERN, SWISS_NOW)).toBe(`## Measured Rivers and Lakes (Switzerland)

### Aare, station Bern, Schönau
- **Distance:** 1.7 km (1.0 mi)
- **Discharge:** 74.8 m³/s (10-minute mean, observed 1.4 hours ago)
- **Discharge in the values of the hour up to that reading:** between 74.7 m³/s and 74.8 m³/s

### Worble, station Ittigen
- **Distance:** 3.7 km (2.3 mi)
- **Discharge:** 0.55 m³/s (10-minute mean, observed 1.4 hours ago)
- **Discharge in the values of the hour up to that reading:** between 0.55 m³/s and 0.56 m³/s

### Gürbe, station Belp, Mülimatt
- **Distance:** 8.1 km (5.0 mi)
- **Discharge:** 1.6 m³/s (10-minute mean, observed 1.4 hours ago)

${SWISS_FOOTER(THREE)}`);
  });

  it('Bern, imperial', () => {
    expect(section(SWISS_GAUGES, 'ch', BERN, SWISS_NOW, IMPERIAL_PREFERENCES)).toBe(`## Measured Rivers and Lakes (Switzerland)

### Aare, station Bern, Schönau
- **Distance:** 1.7 km (1.0 mi)
- **Discharge:** 74.8 m³/s (2,642 ft³/s) (10-minute mean, observed 1.4 hours ago)
- **Discharge in the values of the hour up to that reading:** between 74.7 m³/s (2,638 ft³/s) and 74.8 m³/s (2,642 ft³/s)

### Worble, station Ittigen
- **Distance:** 3.7 km (2.3 mi)
- **Discharge:** 0.55 m³/s (19.5 ft³/s) (10-minute mean, observed 1.4 hours ago)
- **Discharge in the values of the hour up to that reading:** between 0.55 m³/s (19.5 ft³/s) and 0.56 m³/s (19.6 ft³/s)

### Gürbe, station Belp, Mülimatt
- **Distance:** 8.1 km (5.0 mi)
- **Discharge:** 1.6 m³/s (55.4 ft³/s) (10-minute mean, observed 1.4 hours ago)

${SWISS_FOOTER(THREE)}`);
  });

  it('Bern at full: six waters, the nearest station on each, and a footer with no hint', () => {
    const text = section(SWISS_GAUGES, 'ch', BERN, SWISS_NOW, METRIC_PREFERENCES, 'full');
    expect(headings(text)).toEqual([
      '### Aare, station Bern, Schönau',
      '### Worble, station Ittigen',
      '### Gürbe, station Belp, Mülimatt',
      '### Sense, station Thörishaus, Sensematt',
      '### Saane, station Gümmenen',
      '### Emme, station Emmenmatt, nur Hauptstation'
    ]);
    expect(text.endsWith(SWISS_FOOTER('at most 6'))).toBe(true);
  });

  it('a lake has a level and no discharge line; a discharge alone has no level line', () => {
    const zurich = section(SWISS_GAUGES, 'ch', ZURICH, SWISS_NOW);
    expect(zurich).toContain(
      '### Zürichsee, station Zürich\n- **Distance:** 2.6 km (1.6 mi)\n- **Water level:** 405.85 m above sea level (10-minute mean, observed 1.4 hours ago)\n\n'
    );
    const geneva = section(SWISS_GAUGES, 'ch', GENEVA, SWISS_NOW);
    expect(geneva).toContain(
      "### Rhône, station Genève, Halle de l'Ile\n- **Distance:** 0.1 km (0.1 mi)\n- **Discharge:** 107 m³/s (10-minute mean, observed 1.4 hours ago)\n- **Discharge in the values of the hour up to that reading:** between 100 m³/s and 181 m³/s\n\n"
    );
  });

  it('Bürglen: two stations at one distance stand by number, and the third water is as published', () => {
    for (const gauges of [SWISS_GAUGES, [...SWISS_GAUGES].reverse()]) {
      const text = section(gauges, 'ch', BUERGLEN, SWISS_NOW);
      expect(headings(text)).toEqual([
        '### Dorfbachableitung, station Bürglen, EW Altdorf',
        '### Ableitung EWA, station Bürglen, KW Schächen',
        '### Schächen, station Bürglen, Galgenwäldli, nur Hauptstation'
      ]);
      expect(text).toContain('- **Discharge:** 0.75 m³/s (');
    }
  });

  it('the order of the list and of the rows does not matter', () => {
    const reversed = [...SWISS_GAUGES].reverse().map(gauge => ({
      ...gauge,
      ...(gauge.level && { level: { ...gauge.level, rows: [...gauge.level.rows].reverse() } }),
      ...(gauge.flow && { flow: { ...gauge.flow, rows: [...gauge.flow.rows].reverse() } })
    }));
    expect(section(reversed, 'ch', BERN, SWISS_NOW, METRIC_PREFERENCES, 'full'))
      .toBe(section(SWISS_GAUGES, 'ch', BERN, SWISS_NOW, METRIC_PREFERENCES, 'full'));
  });

  it('a dead station gives its water to the next one on it, also when the names differ in case', () => {
    const dead = (value: number | null, water = 'Aare') => SWISS_GAUGES.map(gauge =>
      gauge.id === '2135' ? { ...gauge, water, isLake: true as const, level: rows([20, value]), flow: undefined } : gauge);
    expect(headings(section(dead(null), 'ch', BERN, SWISS_NOW, METRIC_PREFERENCES, 'full'))).toContain('### Aare, station Brügg, Aegerten');
    expect(headings(section(dead(500, 'AARE'), 'ch', BERN, SWISS_NOW, METRIC_PREFERENCES, 'full')).filter(line => /aare/i.test(line)))
      .toEqual(['### AARE, station Bern, Schönau']);
  });

  it('two ends of the hour that differ in metres and not in feet: a range in metric only', () => {
    const level = rows([10, 517.834], [20, 517.835]);
    expect(one('ch', { level })).toContain('between 517.83 m and 517.84 m');
    const feet = one('ch', { level }, SWISS_NOW, IMPERIAL_PREFERENCES);
    expect(feet).toContain('- **Water level:** 1698.93 ft');
    expect(feet).not.toContain('between');
  });

  it('stations with no water name stand for themselves', () => {
    const gauges = ['1', '2'].map(id => madeGauge('ch', { id, water: null }, 500, SWISS_NOW));
    expect(headings(section(gauges, 'ch', BERN, SWISS_NOW))).toEqual(['### Station 1', '### Station 2']);
  });
});

describe('the section in Latvia', () => {
  it('Daugavpils, metric', () => {
    expect(section(LATVIAN_GAUGES, 'lv', DAUGAVPILS, LATVIAN_NOW)).toBe(`## Measured Water Levels (Latvia)

### Station Daugavpils
- **Distance:** 1.8 km (1.1 mi)
- **Water level:** 2.40 m on the station's own scale (mean of the hour that ended 1.2 hours ago)

### Station Lenderņa
- **Distance:** 6.1 km (3.8 mi)
- **Water level:** 1.03 m on the station's own scale (mean of the hour that ended 1.2 hours ago)

### Station Spīdoles
- **Distance:** 10.6 km (6.6 mi)
- **Water level:** 0.92 m on the station's own scale (mean of the hour that ended 1.2 hours ago)

${LATVIAN_FOOTER(THREE)}`);
  });

  it('Riga at full, imperial: Alderi, silent since 18:00Z, is stale, and no hour range is shown', () => {
    const text = section(LATVIAN_GAUGES, 'lv', RIGA, LATVIAN_NOW, IMPERIAL_PREFERENCES, 'full');
    expect(headings(text)).toHaveLength(6);
    expect(text).toContain(
      "### Station Alderi\n- **Distance:** 18.2 km (11.3 mi)\n- **Water level:** 5.45 ft on the station's own scale (mean of the hour that ended 5.2 hours ago — stale, older than 3 hours)\n"
    );
    expect(text).not.toContain('values of the hour');
    expect(text.endsWith(LATVIAN_FOOTER('at most 6'))).toBe(true);
  });

  it.each<[number, string, string]>([
    [-11, "0.11 m below zero on the station's own scale", "0.36 ft below zero on the station's own scale"],
    [0, "0.00 m on the station's own scale", "0.00 ft on the station's own scale"],
    // The sign is that of the displayed number.
    [-0.4, "0.00 m on the station's own scale", "0.01 ft below zero on the station's own scale"]
  ])('a level of %d cm', (cm, metric, imperial) => {
    expect(one('lv', { level: rows([60, cm]) })).toContain(`- **Water level:** ${metric} (`);
    expect(one('lv', { level: rows([60, cm]) }, SWISS_NOW, IMPERIAL_PREFERENCES)).toContain(`- **Water level:** ${imperial} (`);
  });

  it('an hour that ended now', () => {
    expect(one('lv', { level: rows([0, 100]) })).toContain('(mean of the hour that ended just now)');
  });
});

describe('the limits', () => {
  const at = (country: NationalGaugeCountry, series: 'level' | 'flow', value: number): boolean =>
    one(country, { [series]: rows([10, value]) }) !== '';

  it.each<[NationalGaugeCountry, 'level' | 'flow', number, boolean]>([
    ['ch', 'level', 189.999, false], ['ch', 'level', 190, true], ['ch', 'level', 4_000, true], ['ch', 'level', 4_000.001, false],
    ['ch', 'level', -0.065, false],
    ['lv', 'level', -301, false], ['lv', 'level', -300, true], ['lv', 'level', 2_000, true], ['lv', 'level', 2_001, false],
    ['ch', 'flow', -9.567, false], ['ch', 'flow', -0.001, false], ['ch', 'flow', 0, true], ['ch', 'flow', 50_000, true], ['ch', 'flow', 50_000.1, false]
  ])('%s %s %d: shown %s', (country, series, value, shown) => {
    expect(at(country, series, value)).toBe(shown);
  });

  it.each<[string, number, 'fresh' | 'stale' | 'none']>([
    ['3 h', 3 * HOUR, 'fresh'], ['3 h and 1 ms', 3 * HOUR + 1, 'stale'],
    ['6 h', 6 * HOUR, 'stale'], ['6 h and 1 ms', 6 * HOUR + 1, 'none'],
    ['5 min ahead', -5 * MIN, 'fresh'], ['5 min and 1 ms ahead', -5 * MIN - 1, 'none']
  ])('a reading %s old', (_name, ageMs, expected) => {
    const level = { rows: [{ atMs: SWISS_NOW - ageMs, value: 500 }], timeUnreadable: false };
    const text = one('ch', { level });
    expect(text === '' ? 'none' : text.includes(' — stale, older than 3 hours)') ? 'stale' : 'fresh').toBe(expected);
    if (ageMs < 0 && expected !== 'none') expect(text).toContain('observed just now)');
  });

  it('25 km on both sides, in four directions', () => {
    const KM_PER_DEG = (Math.PI * 6371) / 180;
    const cos = Math.cos((BERN[0] * Math.PI) / 180);
    const place = (km: number, north: number, east: number) => ({
      latitude: BERN[0] + (north * km) / KM_PER_DEG,
      longitude: BERN[1] + (east * km) / KM_PER_DEG / cos
    });
    for (const [north, east] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const gauges = [24.9, 25.1].map(km => madeGauge('ch', { id: `at ${km}`, ...place(km, north, east) }, 500, SWISS_NOW));
      expect(nationalStationsInReach(gauges, ...BERN).map(({ id }) => id)).toEqual(['at 24.9']);
      expect(selectNationalGauges(gauges, 'ch', ...BERN, 6, SWISS_NOW).map(({ id }) => id)).toEqual(['at 24.9']);
    }
  });

  it.each<[number, string, string]>([
    [0, '0.00 m³/s', '0.00 m³/s (0.00 ft³/s)'],
    [0.0049, 'less than 0.01 m³/s', 'less than 0.01 m³/s (less than 0.2 ft³/s)'],
    [0.005, '0.01 m³/s', '0.01 m³/s (0.18 ft³/s)'],
    [0.0066630000000000005, '0.01 m³/s', '0.01 m³/s (0.24 ft³/s)']
  ])('a discharge of %d', (cms, metric, imperial) => {
    expect(one('ch', { flow: rows([10, cms]) })).toContain(`- **Discharge:** ${metric} (10-minute mean`);
    expect(one('ch', { flow: rows([10, cms]) }, SWISS_NOW, IMPERIAL_PREFERENCES)).toContain(`- **Discharge:** ${imperial} (10-minute mean`);
  });
});

describe('which value of a series', () => {
  const read = (series: NationalSeries, nowMs = SWISS_NOW) => readNationalSeries(series, { min: 0, max: 100 }, nowMs);

  it.each<[string, NationalSeries]>([
    ['the newest is null', rows([20, null], [30, 5])],
    ['the newest is out of range', rows([20, 101], [30, 5])],
    ['the newest is too far ahead', rows([-6, 5], [30, 5])],
    ['two different values at the newest time', rows([20, 5], [20, 6])],
    ['a value and a null at the newest time', rows([20, 5], [20, null])],
    ['an unreadable time', { ...rows([20, 5]), timeUnreadable: true }],
    ['no rows', rows()]
  ])('%s: nothing, never an older row', (_name, series) => {
    expect(read(series)).toBeUndefined();
    expect(read({ ...series, rows: [...series.rows].reverse() })).toBeUndefined();
  });

  it('two equal rows at the newest time are one', () => {
    expect(read(rows([20, 5], [20, 5]))?.value).toBe(5);
  });

  it('no clock: nothing', () => {
    expect(read(rows([20, 5]), NaN)).toBeUndefined();
    expect(readNationalSeries(undefined, { min: 0, max: 1 }, SWISS_NOW)).toBeUndefined();
  });

  it('the hour goes by time: 60 min older counts, 1 ms more does not, and a value that cannot be shown does not', () => {
    const newest = SWISS_NOW - 10 * MIN;
    const of = (...older: Array<[ms: number, value: number | null]>): [number, number] => {
      const reading = read({ rows: [{ atMs: newest, value: 5 }, ...older.map(([ms, value]) => ({ atMs: newest - ms, value }))], timeUnreadable: false })!;
      return [reading.lowest, reading.highest];
    };
    expect(of([HOUR, 1], [HOUR + 1, 99])).toEqual([1, 5]);
    expect(of([MIN, null], [MIN, -3], [MIN, 101])).toEqual([5, 5]);
  });

  it.each<[string, Array<number | null>, [number, number]]>([
    ['two values', [6, 90], [5, 5]],
    ['a value and a null', [6, null], [5, 5]],
    ['a value and one that cannot be shown', [6, 101], [5, 5]],
    ['three rows, the last like the first', [6, 90, 6], [5, 5]],
    ['two equal values', [6, 6], [4, 6]]
  ])('%s at one older time of the hour, in both orders: a conflict leaves no range', (_name, older, expected) => {
    for (const same of [older, [...older].reverse()]) {
      const series = rows([10, 5], ...same.map((value): [number, number | null] => [30, value]), [40, 4]);
      for (const all of [series, { ...series, rows: [...series.rows].reverse() }]) {
        expect(read(all)).toMatchObject({ value: 5, lowest: expected[0], highest: expected[1] });
      }
    }
  });

  it('a conflict more than an hour before the newest value does not touch the range', () => {
    expect(read(rows([10, 5], [40, 4], [71, 6], [71, 90]))).toMatchObject({ lowest: 4, highest: 5 });
  });

  it.each([METRIC_PREFERENCES, IMPERIAL_PREFERENCES])('a second value of 49,999 m³/s at an older time is in no line', prefs => {
    const text = one('ch', { flow: rows([20, 74.8], [30, 74.7], [40, 74.7], [40, 49_999]) }, SWISS_NOW, prefs);
    expect(text).toContain('- **Discharge:** 74.8 m³/s');
    expect(text).not.toContain('in the values of the hour');
  });

  it('a value over 6 h old is not in the range of the hour', () => {
    const series: NationalSeries = {
      rows: [{ atMs: SWISS_NOW - 5.5 * HOUR, value: 5 }, { atMs: SWISS_NOW - 6 * HOUR, value: 4 }, { atMs: SWISS_NOW - 6 * HOUR - 1, value: 1 }],
      timeUnreadable: false
    };
    expect(read(series)).toMatchObject({ lowest: 4, highest: 5, stale: true });
  });

  it('the join keeps a station only when it is listed and has a series', () => {
    const { stations, readings } = splitGauges(SWISS_GAUGES);
    expect(joinNationalGauges(stations, readings)).toEqual(SWISS_GAUGES);
    expect(joinNationalGauges(stations.slice(1), readings)).toHaveLength(SWISS_GAUGES.length - 1);
    expect(joinNationalGauges(stations, new Map([['9999', {}]]))).toEqual([]);
  });
});

describe('the words', () => {
  const texts = (country: NationalGaugeCountry): string[] =>
    [METRIC_PREFERENCES, IMPERIAL_PREFERENCES].flatMap(prefs => ['standard', 'full'].flatMap(detail =>
      country === 'ch'
        ? [BERN, ZURICH, GENEVA, BUERGLEN].map(point => section(SWISS_GAUGES, 'ch', point, SWISS_NOW, prefs, detail))
        : [DAUGAVPILS, RIGA].map(point => section(LATVIAN_GAUGES, 'lv', point, LATVIAN_NOW, prefs, detail))));

  it('no verdict anywhere, and each country has its own scale', () => {
    for (const text of [...texts('ch'), ...texts('lv')]) {
      expect(text).not.toBe('');
      expect(text).not.toMatch(/✅|\bnormal\b|\blow\b|\bsafe\b|\btrend\b/i);
    }
    for (const text of texts('ch')) expect(text).not.toContain('own scale');
    for (const text of texts('lv')) expect(text).not.toContain('above sea level');
  });

  it('no gauge, no text', () => {
    expect(formatNationalGaugeSection([], 'ch', METRIC_PREFERENCES, 'standard')).toBe('');
    expect(section(SWISS_GAUGES, 'ch', [46.0207, 7.7491], SWISS_NOW)).toBe('');
  });

  it('the canal of Sugiez, whose discharge is negative, and the Simplon gauge show nothing', () => {
    for (const id of ['2447', '2384']) {
      const { latitude, longitude } = gaugeOf(id);
      expect(section([gaugeOf(id)], 'ch', [latitude, longitude], SWISS_NOW)).toBe('');
    }
  });

  it.each<[string, NationalSeries, string | null]>([
    ['a discharge', rows([10, 74.7]), '- **Discharge:** 74.7'],
    ['a discharge that is too old', rows([361, 74.7]), null],
    ['a discharge with no value', rows([10, null]), null]
  ])('a Swiss station with %s never shows its level, whose zero can be wrong', (_name, flow, line) => {
    const text = one('ch', { level: rows([10, 939.05]), flow });
    expect(text).not.toContain('**Water level');
    expect(text).not.toContain('**Level in');
    if (line === null) expect(text).toBe('');
    else expect(text).toContain(line);
  });

  it.each(['standard', 'full'])('Bern with no discharge row at all shows none of its levels, and the footer stays true (%s)', detail => {
    const partial = SWISS_GAUGES.map(gauge => ({ ...gauge, flow: undefined }));
    expect(section(partial, 'ch', BERN, SWISS_NOW, METRIC_PREFERENCES, detail)).toBe('');
    // At Zurich the lake is left, alone.
    const zurich = section(partial, 'ch', ZURICH, SWISS_NOW, METRIC_PREFERENCES, detail);
    expect(headings(zurich)).toEqual(['### Zürichsee, station Zürich']);
    expect(zurich).toContain('A level is shown for lakes only');
  });

  it('a Swiss lake keeps its level, a station not known to be one does not, and a Latvian one keeps it beside a discharge too', () => {
    expect(one('ch', { level: rows([10, 405.85]), isLake: undefined })).toBe('');
    expect(one('ch', { level: rows([10, 405.85]) })).toContain('- **Water level:** 405.85 m above sea level');
    expect(one('lv', { level: rows([10, 239]), flow: rows([10, 5]) })).toContain("- **Water level:** 2.39 m on the station's own scale");
  });
});

describe('the boxes', () => {
  it('hold their own country and do not touch', () => {
    expect(isInNationalBox('ch', ...BERN)).toBe(true);
    expect(isInNationalBox('lv', ...RIGA)).toBe(true);
    expect(isInNationalBox('ch', ...RIGA)).toBe(false);
    expect(isInNationalBox('lv', ...BERN)).toBe(false);
    expect(NATIONAL_GAUGES.lv.box.minLat).toBeGreaterThan(NATIONAL_GAUGES.ch.box.maxLat);
  });

  it.each<[NationalGaugeCountry, Point, number, boolean]>([
    ['ch', [45.8, 5.9], 0, true], ['ch', [47.9, 10.6], 0, true],
    ['ch', [45.799, 7], 0, false], ['ch', [47.901, 7], 0, false], ['ch', [47, 5.899], 0, false], ['ch', [47, 10.601], 0, false],
    ['lv', [55.6, 20.9], 0, true], ['lv', [58.1, 28.3], 0, true],
    ['lv', [55.599, 24], 0, false], ['lv', [58.101, 24], 0, false], ['lv', [57, 20.899], 0, false], ['lv', [57, 28.301], 0, false],
    ['lv', [55.1, 28.8], 0.5, true], ['lv', [55.099, 28.8], 0.5, false]
  ])('%s %j with a margin of %d: %s', (country, point, margin, inside) => {
    expect(isInNationalBox(country, ...point, margin)).toBe(inside);
  });
});
