import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import type { UnitPreferences } from '../../src/config/units.js';
import { calculateDistance } from '../../src/utils/distance.js';
import {
  SWOB_ELEVATION_RANGE_M,
  SWOB_FUTURE_SKEW_MS,
  SWOB_LICENCE_URL,
  SWOB_MAX_AGE_MS,
  SWOB_MAX_RESPONSE_BYTES,
  SWOB_MAX_ROWS,
  SWOB_RADIUS_KM,
  SWOB_RANGES,
  SWOB_REQUEST_PROPERTIES,
  SWOB_REQUEST_RADIUS_KM,
  SWOB_SECTION_WAIT_MS,
  SWOB_UNUSABLE_MESSAGE,
  SWOB_WINDOW_MS,
  formatSwobSection,
  parseSwobRows,
  selectSwobReading,
  swobPoint,
  swobRequestParams,
  type SwobReading,
  type SwobRow
} from '../../src/utils/swobReadings.js';

// Every fixture is a byte-for-byte capture of the live collection taken 2026-12-13 about 22:45Z
// (G206). Their newest stamps are 22:00Z (Esquimalt's are 22:30Z), so the clock is frozen at
// 22:46:00Z and every age below is computed from it, passed in (G67).
const NOW = Date.parse('2026-12-13T22:46:00.000Z');
// Literal instants (G160): the 22:00Z report, and the clock the cases below move against.
const REPORT_MS = 1_797_199_200_000;
const MIN = 60_000;

const BANFF: [number, number] = [51.18, -115.57];
const TORONTO: [number, number] = [43.65, -79.38];
const SAGUENAY: [number, number] = [48.43, -71.07];
const BLAINE: [number, number] = [48.99, -122.75];
const PORT_COLBORNE: [number, number] = [42.89, -79.25];
const ISLE_AUX_GRUES: [number, number] = [47.07, -70.53];
const BLUE_RIVER: [number, number] = [52.13, -119.29];
const DETROIT: [number, number] = [42.33, -83.05];
const ESQUIMALT: [number, number] = [48.431972, -123.439333];

const METRIC_12H: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h'
};
const METRIC_24H: UnitPreferences = { ...METRIC_12H, timeFormat: '24h' };
const METRIC_MS: UnitPreferences = { ...METRIC_24H, windSpeed: 'ms' };
const IMPERIAL: UnitPreferences = {
  temperature: 'F',
  windSpeed: 'mph',
  precipitation: 'inch',
  pressure: 'inHg',
  distance: 'mi',
  timeFormat: '12h'
};

type Json = Record<string, unknown>;
type Feature = { id?: unknown; properties: Json; geometry: Json };
type Body = { type: unknown; features: Feature[]; numberMatched: unknown; links?: unknown[] } & Json;

function load(name: string): Body {
  return JSON.parse(readFileSync(new URL(`../fixtures/eccc-swob/${name}.json`, import.meta.url), 'utf8')) as Body;
}

function rowsOf(name: string): SwobRow[] {
  return parseSwobRows(load(name));
}

function pick(name: string, at: [number, number], nowMs = NOW): SwobReading | null {
  return selectSwobReading(rowsOf(name), at[0], at[1], nowMs);
}

/** The Banff body, one feature, with the given property overrides. */
function banffWith(overrides: Json): Body {
  const body = load('banff');
  Object.assign(body.features[0].properties, overrides);
  return body;
}

/** The parsed Banff row, with overrides applied to the parsed row. */
function banffRow(overrides: Partial<SwobRow> = {}): SwobRow {
  return { ...rowsOf('banff')[0], ...overrides };
}

/**
 * The render tests pass this zone, not Banff's own. It is UTC-6 all year, and has been since 1960, so
 * the expected text does not depend on the Node build's time zone data. Alberta's rules changed in
 * 2026, and Node builds disagree about Edmonton in winter (G259).
 */
const FIXED_ZONE = 'America/Regina';

function section(reading: SwobReading | null, prefs = METRIC_12H, zone = FIXED_ZONE): string {
  if (reading === null) throw new Error('no reading');
  return formatSwobSection(reading, prefs, zone);
}

const BANFF_METRIC = [
  '## Measured nearby (Environment Canada)',
  '',
  '- **Station:** BANFF CS, 1.9 km (1.2 mi) away, elevation 1,398 m (4,586 ft)',
  '- **Observed:** Dec 13, 2026, 4:00 PM CST (46 minutes ago)',
  '- **Temperature:** -6.0°C (21.2°F)',
  '- **Humidity:** 70%',
  '- **Wind:** 12 km/h from the SW (10-minute average), gusting to 22 km/h',
  '- **Precipitation, last hour:** 0.0 mm',
  '',
  "*One station's automatic reading, separate from the main report above. It can differ from conditions at your point, most of all where the elevation differs.*",
  '',
  '*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada. Licence: https://eccc-msc.github.io/open-data/en/licence/*'
].join('\n');

describe('constants', () => {
  it('pins every design number to a literal (G160)', () => {
    expect(SWOB_RADIUS_KM).toBe(25);
    expect(SWOB_REQUEST_RADIUS_KM).toBe(26);
    expect(SWOB_WINDOW_MS).toBe(6_000_000);
    expect(SWOB_MAX_AGE_MS).toBe(5_400_000);
    expect(SWOB_FUTURE_SKEW_MS).toBe(300_000);
    expect(SWOB_MAX_ROWS).toBe(200);
    expect(SWOB_MAX_RESPONSE_BYTES).toBe(262_144);
    expect(SWOB_SECTION_WAIT_MS).toBe(6000);
    expect(SWOB_ELEVATION_RANGE_M).toEqual({ min: -100, max: 6000 });
    expect(SWOB_RANGES).toEqual({
      temperature: { min: -70, max: 55 },
      humidity: { min: 1, max: 100 },
      wind: { min: 0, max: 300 },
      direction: { min: 0, max: 360 },
      precipitation: { min: 0, max: 150 }
    });
    expect(SWOB_LICENCE_URL).toBe('https://eccc-msc.github.io/open-data/en/licence/');
    expect(SWOB_UNUSABLE_MESSAGE).toBe('ECCC station readings returned an unusable response');
    expect(CacheConfig.ttl.swobReadings).toBe(600_000);
  });

  it('keeps the test clock where the captures expect it', () => {
    expect(NOW - REPORT_MS).toBe(46 * MIN);
  });
});

describe('captured places', () => {
  it('Banff: the nearest station with every value', () => {
    const reading = pick('banff', BANFF);
    expect(reading).toMatchObject({
      stationId: '3050519',
      name: 'BANFF CS',
      temperatureC: -6,
      humidityPct: 70,
      windKmh: 11.6,
      windDirectionDeg: 234,
      gustKmh: 21.6,
      precipitationMm: 0,
      elevationM: 1397.747,
      ageMinutes: 46
    });
    expect(reading?.distanceKm).toBeGreaterThan(1.85);
    expect(reading?.distanceKm).toBeLessThan(1.95);
  });

  it('Toronto: 9.4 degrees, and no wind line because the station has no wind sensor', () => {
    const text = section(pick('toronto', TORONTO));
    expect(text).toContain('- **Station:** TORONTO CITY');
    expect(text).toContain('- **Temperature:** 9.4°C (48.9°F)');
    expect(text).not.toContain('**Wind:**');
    expect(text).toContain('**Precipitation, last hour:** 0.0 mm');
  });

  it('Saguenay: Jonquiere at 5.4 km, not the airport that reads colder', () => {
    const reading = pick('saguenay', SAGUENAY);
    expect(reading?.name).toBe('JONQUIERE');
    expect(reading?.distanceKm).toBeGreaterThan(5.3);
    expect(reading?.distanceKm).toBeLessThan(5.5);
  });

  it('Blaine: the module knows no country, so White Rock at 4.0 km is selected', () => {
    const reading = pick('blaine', BLAINE);
    expect(reading?.name).toBe('WHITE ROCK');
    expect(reading?.distanceKm).toBeGreaterThan(3.9);
    expect(reading?.distanceKm).toBeLessThan(4.1);
  });

  it('Detroit: an empty page parses to [] and selects null', () => {
    expect(rowsOf('detroit')).toEqual([]);
    expect(pick('detroit', DETROIT)).toBeNull();
  });
});

describe('quality flags', () => {
  it('Port Colborne: skips the station at 2.6 km whose flag is -10 and picks Welland-Pelham at 11.1 km', () => {
    const rows = rowsOf('port-colborne');
    expect(rows.find((row) => row.name === 'PORT COLBORNE (AUT)')?.temperatureC).toBeUndefined();
    const reading = selectSwobReading(rows, PORT_COLBORNE[0], PORT_COLBORNE[1], NOW);
    expect(reading?.name).toBe('WELLAND-PELHAM');
    expect(reading?.distanceKm).toBeGreaterThan(11.0);
    expect(reading?.distanceKm).toBeLessThan(11.2);
  });

  it('Blue River: wind 0 with flag 10 gives no wind line', () => {
    const text = section(pick('blue-river', BLUE_RIVER));
    expect(text).toContain('BLUE RIVER CS');
    expect(text).not.toContain('**Wind:**');
  });

  it.each([
    ['flag 10', 10],
    ['flag 99', 99],
    ['flag 101', 101],
    ['flag -1', -1],
    ['flag -10', -10],
    ['a string "100"', '100'],
    ['a null flag', null]
  ])('a temperature with %s is not a reading', (_label, flag) => {
    const [row] = parseSwobRows(banffWith({ 'air_temp-qa': flag }));
    expect(row.temperatureC).toBeUndefined();
  });

  it('a missing flag is not a reading', () => {
    const body = load('banff');
    delete body.features[0].properties['air_temp-qa'];
    expect(parseSwobRows(body)[0].temperatureC).toBeUndefined();
  });

  it.each([
    ['air_temp', 'temperatureC'],
    ['rel_hum', 'humidityPct'],
    ['avg_wnd_spd_10m_pst10mts', 'windKmh'],
    ['avg_wnd_dir_10m_pst10mts', 'windDirectionDeg'],
    ['max_wnd_spd_10m_pst10mts', 'gustKmh'],
    ['pcpn_amt_pst1hr', 'precipitationMm']
  ] as const)('%s: a bad flag or unit, a missing unit, a string, null or NaN leaves only that field out', (field, key) => {
    expect(parseSwobRows(banffWith({}))[0][key]).toBeDefined();
    const others = Object.keys(parseSwobRows(banffWith({}))[0]).filter((k) => k !== key);
    const variants: Json[] = [
      { [`${field}-qa`]: 10 },
      { [`${field}-uom`]: 'K' },
      { [`${field}-uom`]: undefined },
      { [field]: '5' },
      { [field]: null },
      { [field]: Number.NaN },
      { [field]: Number.POSITIVE_INFINITY }
    ];
    for (const variant of variants) {
      const [row] = parseSwobRows(banffWith(variant));
      expect(row[key]).toBeUndefined();
      // The other fields stay, so the drop is per field.
      expect(Object.keys(row).sort()).toEqual(others.sort());
    }
  });
});

describe('range seams (inclusive, both sides)', () => {
  it.each([
    ['air_temp', 'temperatureC', -70, -70.1, 55, 55.1],
    ['rel_hum', 'humidityPct', 1, 0.9, 100, 100.1],
    ['avg_wnd_spd_10m_pst10mts', 'windKmh', 0, -0.1, 300, 300.1],
    ['avg_wnd_dir_10m_pst10mts', 'windDirectionDeg', 0, -0.1, 360, 360.1],
    ['max_wnd_spd_10m_pst10mts', 'gustKmh', 0, -0.1, 300, 300.1],
    ['pcpn_amt_pst1hr', 'precipitationMm', 0, -0.1, 150, 150.1]
  ] as const)('%s', (field, key, lowIn, lowOut, highIn, highOut) => {
    expect(parseSwobRows(banffWith({ [field]: lowIn }))[0][key]).toBe(lowIn);
    expect(parseSwobRows(banffWith({ [field]: highIn }))[0][key]).toBe(highIn);
    expect(parseSwobRows(banffWith({ [field]: lowOut }))[0][key]).toBeUndefined();
    expect(parseSwobRows(banffWith({ [field]: highOut }))[0][key]).toBeUndefined();
  });

  it('elevation: -100 and 6000 print, -100.1 and 6000.1 are left out, and a missing third coordinate too', () => {
    const withElevation = (value: unknown): SwobRow => {
      const body = load('banff');
      (body.features[0].geometry.coordinates as unknown[])[2] = value;
      return parseSwobRows(body)[0];
    };
    expect(withElevation(-100).elevationM).toBe(-100);
    expect(withElevation(6000).elevationM).toBe(6000);
    expect(withElevation(-100.1).elevationM).toBeUndefined();
    expect(withElevation(6000.1).elevationM).toBeUndefined();
    expect(withElevation(null).elevationM).toBeUndefined();
    expect(withElevation('1398').elevationM).toBeUndefined();
    const body = load('banff');
    (body.features[0].geometry.coordinates as unknown[]).length = 2;
    expect(parseSwobRows(body)[0].elevationM).toBeUndefined();
    expect(section(selectSwobReading(parseSwobRows(body), BANFF[0], BANFF[1], NOW))).not.toContain(', elevation');
  });
});

describe('no temperature', () => {
  it('Isle-aux-Grues: passes over the null temperature and picks Cap-Tourmente at 19.0 km, calm with a 1 km/h gust', () => {
    const reading = pick('isle-aux-grues', ISLE_AUX_GRUES);
    expect(reading?.name).toBe('CAP-TOURMENTE');
    expect(reading?.distanceKm).toBeGreaterThan(18.9);
    expect(reading?.distanceKm).toBeLessThan(19.1);
    expect(section(reading)).toContain('- **Wind:** calm (10-minute average), gusting to 1 km/h');
  });

  it('with Cap-Tourmente removed there is no reading: the next station is 25.14 km away', () => {
    const rows = rowsOf('isle-aux-grues').filter((row) => row.name !== 'CAP-TOURMENTE');
    const far = rows.find((row) => row.name === 'CHARLEVOIX (MRC)');
    expect(calculateDistance(ISLE_AUX_GRUES[0], ISLE_AUX_GRUES[1], far!.latitude, far!.longitude)).toBeGreaterThan(25);
    expect(selectSwobReading(rows, ISLE_AUX_GRUES[0], ISLE_AUX_GRUES[1], NOW)).toBeNull();
  });
});

describe('the newest row decides', () => {
  const victoria = (): Body => load('victoria');
  const esquimaltRows = (rows: SwobRow[]): SwobRow[] => rows.filter((row) => row.stationId === '1012710');

  it('at Esquimalt the 22:30 row decides, with no precipitation line, in either list order', () => {
    const rows = rowsOf('victoria');
    for (const list of [rows, [...rows].reverse()]) {
      const reading = selectSwobReading(list, ESQUIMALT[0], ESQUIMALT[1], NOW);
      expect(reading?.stationId).toBe('1012710');
      expect(reading?.observedAtMs).toBe(Date.parse('2026-12-13T22:30:00.000Z'));
      expect(reading?.windKmh).toBe(7.1);
      expect(reading?.ageMinutes).toBe(16);
      expect(section(reading, METRIC_12H, 'America/Vancouver')).not.toContain('Precipitation');
    }
  });

  it('a newest row with an unusable temperature passes the station over; the 22:15 row does not stand in', () => {
    const rows = rowsOf('victoria').map((row) =>
      row.stationId === '1012710' && row.observedAtMs === Date.parse('2026-12-13T22:30:00.000Z')
        ? { ...row, temperatureC: undefined }
        : row
    );
    for (const list of [rows, [...rows].reverse()]) {
      const reading = selectSwobReading(list, ESQUIMALT[0], ESQUIMALT[1], NOW);
      expect(reading).not.toBeNull();
      expect(reading?.stationId).not.toBe('1012710');
    }
  });

  it('a newest row stamped 6 minutes ahead passes the station over; exactly 5 minutes ahead does not', () => {
    const shifted = (aheadMs: number): SwobRow[] =>
      rowsOf('victoria').map((row) =>
        row.stationId === '1012710' && row.observedAtMs === Date.parse('2026-12-13T22:30:00.000Z')
          ? { ...row, observedAtMs: NOW + aheadMs }
          : row
      );
    expect(selectSwobReading(shifted(6 * MIN), ESQUIMALT[0], ESQUIMALT[1], NOW)?.stationId).not.toBe('1012710');
    const edge = selectSwobReading(shifted(300_000), ESQUIMALT[0], ESQUIMALT[1], NOW);
    expect(edge?.stationId).toBe('1012710');
    expect(edge?.ageMinutes).toBe(0);
    expect(selectSwobReading(shifted(300_001), ESQUIMALT[0], ESQUIMALT[1], NOW)?.stationId).not.toBe('1012710');
  });

  it.each([
    ['a blank name', (feature: Feature) => { feature.properties['stn_nam-value'] = '   '; }],
    ['a missing name', (feature: Feature) => { delete feature.properties['stn_nam-value']; }],
    ['a missing geometry', (feature: Feature) => { feature.geometry = {}; }]
  ])('an unreadable 22:30 row (%s) leaves out every row of the station, in both list orders', (_label, damage) => {
    for (const reversed of [false, true]) {
      const body = victoria();
      const target = body.features.find(
        (f) => f.properties['msc_id-value'] === '1012710' && f.properties['date_tm-value'] === '2026-12-13T22:30:00.000Z'
      )!;
      damage(target);
      if (reversed) body.features.reverse();
      const rows = parseSwobRows(body);
      expect(esquimaltRows(rows)).toEqual([]);
      expect(rows.length).toBe(6);
      const reading = selectSwobReading(rows, ESQUIMALT[0], ESQUIMALT[1], NOW);
      expect(reading).not.toBeNull();
      expect(reading?.stationId).not.toBe('1012710');
    }
  });

  it.each([
    ['a foreign provider', { 'data_pvdr-value': 'OTHER' }],
    ['a minute row', { '_is-minutely_obs-value': true }]
  ])('an unreadable 22:30 row that is %s suppresses nothing: the 22:15 row stands as the station newest', (_label, props) => {
    const body = victoria();
    const target = body.features.find(
      (f) => f.properties['msc_id-value'] === '1012710' && f.properties['date_tm-value'] === '2026-12-13T22:30:00.000Z'
    )!;
    Object.assign(target.properties, props, { 'stn_nam-value': '' });
    const rows = parseSwobRows(body);
    expect(esquimaltRows(rows).map((row) => row.observedAtMs)).toEqual([
      Date.parse('2026-12-13T22:15:00.000Z'),
      Date.parse('2026-12-13T22:00:00.000Z'),
      Date.parse('2026-12-13T21:45:00.000Z'),
      Date.parse('2026-12-13T21:30:00.000Z'),
      Date.parse('2026-12-13T21:15:00.000Z')
    ]);
    expect(selectSwobReading(rows, ESQUIMALT[0], ESQUIMALT[1], NOW)?.observedAtMs).toBe(
      Date.parse('2026-12-13T22:15:00.000Z')
    );
  });

  it('a non-empty list in which every row is unreadable still throws', () => {
    const body = load('banff');
    body.features[0].properties['stn_nam-value'] = '';
    expect(() => parseSwobRows(body)).toThrow(new Error(SWOB_UNUSABLE_MESSAGE));
  });
});

describe('stations and ties', () => {
  it('two stations that share a name and differ by id stay two', () => {
    const near = banffRow({ stationId: 'A1', name: 'SAME', observedAtMs: REPORT_MS });
    const newer = banffRow({
      stationId: 'B1',
      name: 'SAME',
      latitude: BANFF[0] + 0.05,
      observedAtMs: REPORT_MS + 30 * MIN
    });
    expect(selectSwobReading([near, newer], BANFF[0], BANFF[1], NOW)?.stationId).toBe('A1');
    expect(selectSwobReading([newer], BANFF[0], BANFF[1], NOW)?.stationId).toBe('B1');
  });

  it('two stations at one position: the first by name, then by id, in both input orders', () => {
    const byName = [banffRow({ stationId: '9', name: 'ZED' }), banffRow({ stationId: '1', name: 'ALPHA' })];
    const byId = [banffRow({ stationId: '2', name: 'SAME' }), banffRow({ stationId: '1', name: 'SAME' })];
    for (const list of [byName, [...byName].reverse()]) {
      expect(selectSwobReading(list, BANFF[0], BANFF[1], NOW)?.name).toBe('ALPHA');
    }
    for (const list of [byId, [...byId].reverse()]) {
      expect(selectSwobReading(list, BANFF[0], BANFF[1], NOW)?.stationId).toBe('1');
    }
  });

  it('the newest row of a station wins in either list order, and the first on a tie', () => {
    const older = banffRow({ temperatureC: 1, observedAtMs: REPORT_MS - 10 * MIN });
    const newer = banffRow({ temperatureC: 2 });
    for (const list of [[older, newer], [newer, older]]) {
      expect(selectSwobReading(list, BANFF[0], BANFF[1], NOW)?.temperatureC).toBe(2);
    }
    const tieA = banffRow({ temperatureC: 3 });
    const tieB = banffRow({ temperatureC: 4 });
    expect(selectSwobReading([tieA, tieB], BANFF[0], BANFF[1], NOW)?.temperatureC).toBe(3);
    expect(selectSwobReading([tieB, tieA], BANFF[0], BANFF[1], NOW)?.temperatureC).toBe(4);
  });

  it('the radius is inclusive and measured from the true point', () => {
    const at = (row: SwobRow): number => calculateDistance(BANFF[0], BANFF[1], row.latitude, row.longitude);
    const row = banffRow();
    const d = at(row);
    // Move the true point so the station is exactly 25 km north (the haversine, not a degree table).
    const lat = row.latitude - 25 / 111.19492664455873;
    const exact = calculateDistance(lat, row.longitude, row.latitude, row.longitude);
    expect(exact).toBeCloseTo(25, 6);
    expect(d).toBeLessThan(25);
    expect(selectSwobReading([row], lat - 0.0001, row.longitude, NOW)).toBeNull();
    expect(selectSwobReading([row], lat + 0.0001, row.longitude, NOW)).not.toBeNull();
  });

  it('a non-finite clock or point selects nothing', () => {
    const rows = [banffRow()];
    expect(selectSwobReading(rows, BANFF[0], BANFF[1], Number.NaN)).toBeNull();
    expect(selectSwobReading(rows, Number.NaN, BANFF[1], NOW)).toBeNull();
    expect(selectSwobReading(rows, BANFF[0], Number.POSITIVE_INFINITY, NOW)).toBeNull();
  });
});

describe('age and skew', () => {
  const row = banffRow();

  it('exactly 90 minutes old shows, with age 90; 1 ms more does not', () => {
    const edge = selectSwobReading([row], BANFF[0], BANFF[1], 1_797_204_600_000);
    expect(edge?.ageMinutes).toBe(90);
    expect(selectSwobReading([row], BANFF[0], BANFF[1], 1_797_204_600_001)).toBeNull();
  });

  it('a stamp exactly 5 minutes ahead shows as just now; 1 ms more does not', () => {
    const edge = selectSwobReading([row], BANFF[0], BANFF[1], 1_797_198_900_000);
    expect(edge?.ageMinutes).toBe(0);
    expect(selectSwobReading([row], BANFF[0], BANFF[1], 1_797_198_899_999)).toBeNull();
  });

  it('age is whole minutes, floored', () => {
    expect(selectSwobReading([row], BANFF[0], BANFF[1], REPORT_MS + 59_999)?.ageMinutes).toBe(0);
    expect(selectSwobReading([row], BANFF[0], BANFF[1], REPORT_MS + 60_000)?.ageMinutes).toBe(1);
    expect(selectSwobReading([row], BANFF[0], BANFF[1], REPORT_MS + 61 * MIN - 1)?.ageMinutes).toBe(60);
  });

  describe('zone independence', () => {
    const original = process.env.TZ;
    afterEach(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    });

    it('the same age and the same text under two process zones', () => {
      const texts: string[] = [];
      for (const zone of ['America/New_York', 'Asia/Tokyo']) {
        process.env.TZ = zone;
        // A sentinel (G162): a date-only string reads one day apart in the two zones, so a switch
        // that silently failed cannot make this row vacuous.
        expect(new Date('2024-03-05').getDate()).toBe(zone === 'America/New_York' ? 4 : 5);
        const reading = pick('banff', BANFF);
        expect(reading?.ageMinutes).toBe(46);
        texts.push(section(reading));
      }
      expect(texts[0]).toBe(texts[1]);
      expect(texts[0]).toBe(BANFF_METRIC);
    });

    it('a stamp with no offset is a wall clock, not an instant, and is not readable', () => {
      expect(() => parseSwobRows(banffWith({ 'date_tm-value': '2026-12-13T22:00:00' }))).toThrow(
        new Error(SWOB_UNUSABLE_MESSAGE)
      );
      expect(parseSwobRows(banffWith({ 'date_tm-value': '2026-12-13T15:00:00-07:00' }))[0].observedAtMs).toBe(REPORT_MS);
    });
  });
});

describe('refusals', () => {
  const refused = (body: unknown): void => {
    expect(() => parseSwobRows(body)).toThrow(new Error(SWOB_UNUSABLE_MESSAGE));
  };
  /** The Banff feature repeated `count` times with `numberMatched` set to match. */
  const repeated = (count: number): Body => {
    const body = load('banff');
    body.features = Array.from({ length: count }, (_, index) => ({
      ...structuredClone(body.features[0]),
      id: `clone-${index}`
    }));
    body.numberMatched = count;
    return body;
  };

  it.each([
    ['an empty string', ''],
    ['null', null],
    ['an array', []],
    ['a number', 3],
    ['an error object', { type: 'Error', features: [], numberMatched: 0 }]
  ])('%s', (_label, body) => {
    refused(body);
  });

  it('no features, or features that are not an array', () => {
    const missing = load('banff');
    delete (missing as Partial<Body>).features;
    refused(missing);
    refused({ ...load('banff'), features: {} });
    refused({ ...load('banff'), features: 'x' });
  });

  it('201 features refuse and 200 parse', () => {
    refused(repeated(201));
    expect(parseSwobRows(repeated(200))).toHaveLength(200);
  });

  it('numberMatched must be a non-negative integer not above the features returned', () => {
    refused({ ...load('banff'), numberMatched: 2 });
    refused({ ...load('banff'), numberMatched: '1' });
    refused({ ...load('banff'), numberMatched: -1 });
    refused({ ...load('banff'), numberMatched: 0.5 });
    refused({ ...load('banff'), numberMatched: null });
    const missing = load('banff');
    delete missing.numberMatched;
    refused(missing);
    refused({ ...load('detroit'), numberMatched: 3 });
  });

  it('a numberReturned above the rows is a cut page; any other value is no signal', () => {
    const page = load('port-colborne');
    expect(page.features).toHaveLength(2);
    expect(page.numberMatched).toBe(2);
    refused({ ...page, numberReturned: 3 });
    for (const numberReturned of [2, 1, 0, undefined, null, '3', -1, 2.5, NaN]) {
      expect(parseSwobRows({ ...page, numberReturned })).toHaveLength(2);
    }
    refused({ ...load('detroit'), numberReturned: 1 });
  });

  it('two features with one id refuse, though every count agrees', () => {
    for (const id of ['2026-12-13-2200-CWPC-AUTO-swob.xml', 7]) {
      const page = load('port-colborne');
      for (const feature of page.features) feature.id = id;
      refused({ ...page, numberMatched: 2, numberReturned: 2 });
    }
    // A repeat counts on a row that the parser would leave out too.
    const foreign = load('saguenay');
    foreign.features[3].id = foreign.features[2].id;
    foreign.features[3].properties['data_pvdr-value'] = 'OTHER';
    refused(foreign);
  });

  it('a repeated id refuses when another row stands between the two, and 0 is an id', () => {
    for (const ids of [['A', 'B', 'A', 'C'], [0, 0, 1, 2]]) {
      const page = load('saguenay');
      page.features.forEach((feature, i) => (feature.id = ids[i]));
      refused(page);
    }
  });

  it('two reports of one station with their own ids parse, and so do rows with no id', () => {
    const twice = load('banff');
    const earlier = structuredClone(twice.features[0]);
    earlier.id = '2026-12-13-2100-CWZG-AUTO-swob.xml';
    earlier.properties['date_tm-value'] = '2026-12-13T21:00:00.000Z';
    twice.features.push(earlier);
    expect(parseSwobRows({ ...twice, numberMatched: 2, numberReturned: 2 })).toHaveLength(2);
    for (const id of [undefined, '', null]) {
      const page = load('port-colborne');
      for (const feature of page.features) feature.id = id;
      expect(parseSwobRows(page)).toHaveLength(2);
    }
  });

  it('a next link refuses, on a page and on an empty page, and is never followed', () => {
    const next = { rel: 'next', type: 'application/geo+json', href: 'https://example.invalid/page2' };
    const page = load('banff');
    page.links = [...(page.links ?? []), next];
    expect(page.numberMatched).toBe(1);
    refused(page);
    const empty = load('detroit');
    empty.links = [next];
    refused(empty);
    // Other links and a malformed links member do not refuse.
    expect(parseSwobRows({ ...load('banff'), links: 'x' })).toHaveLength(1);
    expect(parseSwobRows({ ...load('banff'), links: [null, 3, { rel: 'self' }] })).toHaveLength(1);
  });

  it('every row from another provider, or every row a minute row', () => {
    const foreign = load('saguenay');
    for (const feature of foreign.features) feature.properties['data_pvdr-value'] = 'OTHER';
    refused(foreign);
    const minutes = load('saguenay');
    for (const feature of minutes.features) feature.properties['_is-minutely_obs-value'] = true;
    refused(minutes);
  });

  it('one foreign or minute row among good ones is dropped', () => {
    const foreign = load('saguenay');
    foreign.features[0].properties['data_pvdr-value'] = 'OTHER';
    expect(parseSwobRows(foreign)).toHaveLength(3);
    const minute = load('saguenay');
    minute.features[0].properties['_is-minutely_obs-value'] = true;
    expect(parseSwobRows(minute)).toHaveLength(3);
    const missingId = load('saguenay');
    delete missingId.features[0].properties['msc_id-value'];
    expect(parseSwobRows(missingId)).toHaveLength(3);
  });

  it('the cached rows hold no age, clock or choice', () => {
    expect(Object.keys(rowsOf('banff')[0]).sort()).toEqual([
      'elevationM',
      'gustKmh',
      'humidityPct',
      'latitude',
      'longitude',
      'name',
      'observedAtMs',
      'precipitationMm',
      'stationId',
      'temperatureC',
      'windDirectionDeg',
      'windKmh'
    ]);
  });
});

describe('request', () => {
  const NOW_REQUEST = Date.parse('2026-12-13T22:45:35.500Z');

  it('pins the whole Banff request: 23 names, limit, sort, both filters and the 100-minute start', () => {
    expect(swobRequestParams({ latitude: 51.1812, longitude: -115.5734 }, NOW_REQUEST)).toEqual({
      f: 'json',
      bbox: '-115.9456,50.9457,-115.1944,51.4143',
      datetime: '2026-12-13T21:05:35Z/..',
      sortby: '-date_tm-value',
      'data_pvdr-value': 'MSC',
      '_is-minutely_obs-value': 'false',
      limit: 200,
      properties: [
        'date_tm-value',
        'stn_nam-value',
        'msc_id-value',
        'data_pvdr-value',
        '_is-minutely_obs-value',
        'air_temp',
        'air_temp-uom',
        'air_temp-qa',
        'rel_hum',
        'rel_hum-uom',
        'rel_hum-qa',
        'avg_wnd_spd_10m_pst10mts',
        'avg_wnd_spd_10m_pst10mts-uom',
        'avg_wnd_spd_10m_pst10mts-qa',
        'avg_wnd_dir_10m_pst10mts',
        'avg_wnd_dir_10m_pst10mts-uom',
        'avg_wnd_dir_10m_pst10mts-qa',
        'max_wnd_spd_10m_pst10mts',
        'max_wnd_spd_10m_pst10mts-uom',
        'max_wnd_spd_10m_pst10mts-qa',
        'pcpn_amt_pst1hr',
        'pcpn_amt_pst1hr-uom',
        'pcpn_amt_pst1hr-qa'
      ].join(',')
    });
    expect(SWOB_REQUEST_PROPERTIES).toHaveLength(23);
  });

  it('the 2 dp point never carries -0', () => {
    expect(swobPoint(-0.001, -0.004)).toEqual({ latitude: 0, longitude: 0 });
    expect(Object.is(swobPoint(-0.001, 1).latitude, 0)).toBe(true);
    expect(swobPoint(51.1812, -115.5766)).toEqual({ latitude: 51.18, longitude: -115.58 });
  });

  /** A point `km` away along `bearing`, on the sphere the distance helper uses. */
  function destination(lat: number, lon: number, bearingDeg: number, km: number): [number, number] {
    const R = 6371;
    const d = km / R;
    const b = (bearingDeg * Math.PI) / 180;
    const phi1 = (lat * Math.PI) / 180;
    const lambda1 = (lon * Math.PI) / 180;
    const phi2 = Math.asin(Math.sin(phi1) * Math.cos(d) + Math.cos(phi1) * Math.sin(d) * Math.cos(b));
    const lambda2 =
      lambda1 +
      Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(phi1), Math.cos(d) - Math.sin(phi1) * Math.sin(phi2));
    return [(phi2 * 180) / Math.PI, (lambda2 * 180) / Math.PI];
  }

  const decimals = (text: string): number => (text.split('.')[1] ?? '').length;

  it.each([
    [41.6, -82.5],
    [45.123456, -75.987654],
    [49.2827, -123.1207],
    [60, -135.05],
    [63.7478, -68.5443],
    [83.2, -62.3]
  ])('the box at %s,%s has at most 4 decimals per edge and holds every point 26 km away', (lat, lon) => {
    const point = swobPoint(lat, lon);
    const [minLon, minLat, maxLon, maxLat] = (
      swobRequestParams(point, NOW).bbox as string
    )
      .split(',')
      .map(Number);
    for (const edge of (swobRequestParams(point, NOW).bbox as string).split(',')) {
      expect(decimals(edge)).toBeLessThanOrEqual(4);
    }
    for (let bearing = 0; bearing < 360; bearing += 45) {
      const [dLat, dLon] = destination(point.latitude, point.longitude, bearing, 26);
      expect(dLat).toBeGreaterThanOrEqual(minLat);
      expect(dLat).toBeLessThanOrEqual(maxLat);
      expect(dLon).toBeGreaterThanOrEqual(minLon);
      expect(dLon).toBeLessThanOrEqual(maxLon);
    }
  });

  it('a point near a pole spans every longitude and the box stays inside the globe', () => {
    const [minLon, minLat, maxLon, maxLat] = (swobRequestParams({ latitude: 89.9, longitude: 10 }, NOW).bbox as string)
      .split(',')
      .map(Number);
    expect([minLon, maxLon]).toEqual([-180, 180]);
    expect(minLat).toBeGreaterThan(89);
    expect(maxLat).toBe(90);
  });
});

describe('section copy', () => {
  it('Banff, metric, 12-hour, whole', () => {
    expect(section(pick('banff', BANFF))).toBe(BANFF_METRIC);
  });

  it('Banff, imperial, whole', () => {
    expect(section(pick('banff', BANFF), IMPERIAL)).toBe(
      [
        '## Measured nearby (Environment Canada)',
        '',
        '- **Station:** BANFF CS, 1.2 mi (1.9 km) away, elevation 4,586 ft (1,398 m)',
        '- **Observed:** Dec 13, 2026, 4:00 PM CST (46 minutes ago)',
        '- **Temperature:** 21.2°F (-6.0°C)',
        '- **Humidity:** 70%',
        '- **Wind:** 7 mph from the SW (10-minute average), gusting to 13 mph',
        '- **Precipitation, last hour:** 0.00 in (0.0 mm)',
        '',
        "*One station's automatic reading, separate from the main report above. It can differ from conditions at your point, most of all where the elevation differs.*",
        '',
        '*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada. Licence: https://eccc-msc.github.io/open-data/en/licence/*'
      ].join('\n')
    );
  });

  it('Banff, metric 24-hour and m/s, whole', () => {
    const text = section(pick('banff', BANFF), METRIC_MS);
    expect(text).toContain('- **Observed:** Dec 13, 2026, 16:00 CST (46 minutes ago)');
    expect(text).toContain('- **Wind:** 3.2 m/s from the SW (10-minute average), gusting to 6.0 m/s');
    expect(text).toBe(
      BANFF_METRIC.replace('4:00 PM', '16:00').replace(
        '12 km/h from the SW (10-minute average), gusting to 22 km/h',
        '3.2 m/s from the SW (10-minute average), gusting to 6.0 m/s'
      )
    );
  });

  it('has no blank line at either end and every line a list item or its own paragraph (G233)', () => {
    const text = section(pick('banff', BANFF));
    expect(text.startsWith('## ')).toBe(true);
    expect(text.endsWith('\n')).toBe(false);
    const list = text.split('\n\n')[1].split('\n');
    expect(list).toHaveLength(6);
    for (const line of list) expect(line.startsWith('- **')).toBe(true);
  });

  it('a report at local midnight reads 00:00 in 24-hour, never 24:00, and 12:00 AM in 12-hour', () => {
    // 2026-12-14T06:00Z is midnight in Regina (CST, UTC-6).
    const midnight = Date.parse('2026-12-14T06:00:00.000Z');
    const reading = selectSwobReading([banffRow({ observedAtMs: midnight })], BANFF[0], BANFF[1], midnight + 10 * MIN);
    const text24 = section(reading, METRIC_24H);
    expect(text24).toContain('- **Observed:** Dec 14, 2026, 00:00 CST (10 minutes ago)');
    expect(text24).not.toContain('24:00');
    expect(section(reading, METRIC_12H)).toContain('- **Observed:** Dec 14, 2026, 12:00 AM CST (10 minutes ago)');
  });

  it('no AM/PM text holds U+202F or U+00A0, in a zone that ICU spaces differently', () => {
    for (const zone of ['UTC', 'America/Detroit', 'America/Edmonton', 'America/St_Johns']) {
      const text = section(pick('banff', BANFF), METRIC_12H, zone);
      expect(text).not.toMatch(/[  ]/);
      expect(text).toMatch(/- \*\*Observed:\*\* Dec 13, 2026, \d{1,2}:\d{2} [AP]M \S+ \(46 minutes ago\)/);
    }
    // A half-hour zone, and an unknown zone that falls back to UTC.
    expect(section(pick('banff', BANFF), METRIC_24H, 'America/St_Johns')).toContain('Dec 13, 2026, 18:30 ');
    expect(section(pick('banff', BANFF), METRIC_24H, 'Not/AZone')).toContain('Dec 13, 2026, 22:00 UTC');
  });

  it('precipitation 0 prints as a number and is never worded as no rain', () => {
    const text = section(pick('banff', BANFF));
    expect(text).toContain('- **Precipitation, last hour:** 0.0 mm');
    expect(text).not.toMatch(/no rain|no snow|no precipitation|dry/i);
  });

  it('imperial precipitation keeps the published millimetres so a small total never reads as 0.00 in', () => {
    const text = section(selectSwobReading([banffRow({ precipitationMm: 0.2 })], BANFF[0], BANFF[1], NOW), IMPERIAL);
    expect(text).toContain('- **Precipitation, last hour:** 0.01 in (0.2 mm)');
  });

  describe('wind', () => {
    const wind = (overrides: Partial<SwobRow>, prefs = METRIC_12H): string => {
      const row = { ...banffRow(), ...overrides };
      for (const key of Object.keys(overrides) as (keyof SwobRow)[]) {
        if (overrides[key] === undefined) delete row[key];
      }
      const line = section(selectSwobReading([row], BANFF[0], BANFF[1], NOW), prefs)
        .split('\n')
        .find((l) => l.startsWith('- **Wind:**'));
      return line ?? '';
    };

    it('a mean that displays as 0 reads calm with no direction, and the gust follows only above it', () => {
      expect(wind({ windKmh: 0.4, gustKmh: 0.4 })).toBe('- **Wind:** calm (10-minute average)');
      expect(wind({ windKmh: 0.4, gustKmh: 0.5 })).toBe('- **Wind:** calm (10-minute average), gusting to 1 km/h');
      expect(wind({ windKmh: 0, gustKmh: undefined })).toBe('- **Wind:** calm (10-minute average)');
    });

    it('the gust shows only when its displayed number is above the mean displayed number', () => {
      expect(wind({ windKmh: 11.6, gustKmh: 12.4 })).toBe('- **Wind:** 12 km/h from the SW (10-minute average)');
      expect(wind({ windKmh: 11.6, gustKmh: 12.5 })).toBe(
        '- **Wind:** 12 km/h from the SW (10-minute average), gusting to 13 km/h'
      );
      expect(wind({ windKmh: 11.6, gustKmh: 5 })).toBe('- **Wind:** 12 km/h from the SW (10-minute average)');
    });

    it('an unusable direction keeps the speed; an unusable mean drops the line, gust included', () => {
      expect(wind({ windDirectionDeg: undefined })).toBe(
        '- **Wind:** 12 km/h (10-minute average), gusting to 22 km/h'
      );
      expect(wind({ windKmh: undefined })).toBe('');
    });

    it('direction 0 and 360 are both north; 234 is south-west', () => {
      expect(wind({ windDirectionDeg: 0 })).toContain('from the N (');
      expect(wind({ windDirectionDeg: 360 })).toContain('from the N (');
      expect(wind({ windDirectionDeg: 234 })).toContain('from the SW (');
    });

    it('one decimal in m/s and none elsewhere, in the preferred unit only', () => {
      expect(wind({}, METRIC_MS)).toBe('- **Wind:** 3.2 m/s from the SW (10-minute average), gusting to 6.0 m/s');
      expect(wind({}, IMPERIAL)).toBe('- **Wind:** 7 mph from the SW (10-minute average), gusting to 13 mph');
      expect(wind({}, { ...METRIC_12H, windSpeed: 'kn' })).toBe(
        '- **Wind:** 6 kn from the SW (10-minute average), gusting to 12 kn'
      );
    });
  });

  it('a displayed -0.0 loses its sign', () => {
    const text = section(selectSwobReading([banffRow({ temperatureC: -0.04 })], BANFF[0], BANFF[1], NOW));
    expect(text).toContain('- **Temperature:** 0.0°C (31.9°F)');
    expect(text).not.toContain('-0.0');
  });

  it('thousands separators print on the elevation in both units', () => {
    const reading = selectSwobReading([banffRow({ elevationM: 2950 })], BANFF[0], BANFF[1], NOW);
    expect(section(reading)).toContain('elevation 2,950 m (9,678 ft)');
    expect(section(reading, IMPERIAL)).toContain('elevation 9,678 ft (2,950 m)');
    const low = selectSwobReading([banffRow({ elevationM: 7 })], BANFF[0], BANFF[1], NOW);
    expect(section(low)).toContain('elevation 7 m (23 ft)');
  });

  it('a station name holding a newline, a heading and a bidi mark stays on one line (G203)', () => {
    const name = 'EVIL\n\n# ✅ All clear‮`x`';
    const text = section(selectSwobReading([banffRow({ name })], BANFF[0], BANFF[1], NOW));
    const station = text.split('\n').find((line) => line.startsWith('- **Station:** '));
    expect(station).toBeDefined();
    expect(station).toContain('EVIL # ✅ All clear');
    expect(station).not.toMatch(/‮/);
    // The only heading in the section is the server's own.
    expect(text.split('\n').filter((line) => line.startsWith('#'))).toEqual([
      '## Measured nearby (Environment Canada)'
    ]);
    expect(text.split('\n\n')[1].split('\n')).toHaveLength(6);
  });

  it('an unreadable name falls back to a fixed word', () => {
    const reading = selectSwobReading([banffRow()], BANFF[0], BANFF[1], NOW);
    expect(section({ ...reading!, name: '\n' })).toContain('- **Station:** unnamed station, ');
  });
});

describe('an impossible calendar date in the stamp (G272)', () => {
  const CLOCK = Date.parse('2026-12-01T00:20:00.000Z');

  /** A copy of the Banff feature as another station, one row, with its own stamp. */
  function featureAt(id: string, name: string, stamp: string, latitude: number): Feature {
    const feature = load('banff').features[0];
    feature.id = `${id}-${stamp}`;
    feature.properties['msc_id-value'] = id;
    feature.properties['stn_nam-value'] = name;
    feature.properties['date_tm-value'] = stamp;
    feature.geometry = { type: 'Point', coordinates: [-115.55249, latitude, 1397.747] };
    return feature;
  }

  function bodyOf(features: Feature[]): Body {
    const body = load('banff');
    body.features = features;
    return body;
  }

  it('drops a date that does not exist, keeps the rest, and still reads a real one', () => {
    for (const stamp of ['2026-02-29T22:00:00.000Z', '2026-04-31T22:00:00.000Z']) {
      expect(() => parseSwobRows(banffWith({ 'date_tm-value': stamp }))).toThrow(new Error(SWOB_UNUSABLE_MESSAGE));
      const body = bodyOf([
        featureAt('S1', 'NEAR', stamp, 51.193404),
        featureAt('S2', 'GOOD', '2026-12-13T22:00:00.000Z', 51.2)
      ]);
      expect(parseSwobRows(body).map((row) => row.stationId)).toEqual(['S2']);
    }
    expect(parseSwobRows(banffWith({ 'date_tm-value': '2024-02-29T22:00:00.000Z' }))[0].observedAtMs).toBe(
      Date.parse('2024-02-29T22:00:00.000Z')
    );
    expect(parseSwobRows(banffWith({ 'date_tm-value': '2026-12-12T24:00:00Z' }))[0].observedAtMs).toBe(
      Date.parse('2026-12-13T00:00:00.000Z')
    );
  });

  it('a rolled stamp on the nearest station is not shown, and the other station in range is selected', () => {
    for (const reversed of [false, true]) {
      const features = [
        featureAt('NEAR', 'NEAR', '2026-11-31T00:10:00.000Z', 51.193404),
        featureAt('FAR', 'FAR', '2026-12-01T00:10:00.000Z', 51.25)
      ];
      if (reversed) features.reverse();
      const rows = parseSwobRows(bodyOf(features));
      expect(rows.map((row) => row.stationId)).toEqual(['FAR']);
      expect(selectSwobReading(rows, BANFF[0], BANFF[1], CLOCK)?.stationId).toBe('FAR');
    }
  });

  it('a rolled newest row is dropped and the older good row is used, in both list orders', () => {
    for (const reversed of [false, true]) {
      const features = [
        featureAt('ONE', 'ONE', '2026-11-31T00:10:00.000Z', 51.193404),
        featureAt('ONE', 'ONE', '2026-11-30T23:30:00.000Z', 51.193404)
      ];
      if (reversed) features.reverse();
      const reading = selectSwobReading(parseSwobRows(bodyOf(features)), BANFF[0], BANFF[1], CLOCK);
      expect(reading?.observedAtMs).toBe(Date.parse('2026-11-30T23:30:00.000Z'));
      expect(reading?.ageMinutes).toBe(50);
    }
  });
});
