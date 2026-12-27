import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SNOTEL_MAX_STATIONS,
  SNOTEL_MAX_VALUES,
  SNOTEL_RADIUS_KM,
  SNOTEL_SUPERSET_BOX,
  SnotelShapeError,
  formatSnowpackSection,
  hasSnowToReport,
  inSnotelSupersetBox,
  nearestSnotelStation,
  parseSnotelData,
  parseSnotelStations,
  snotelWindow,
  type SnotelSiteData,
  type SnotelStation,
  type SnotelStationList
} from '../../src/utils/snowpack.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8'));
}

const stationsBody = fixture('snotel-stations-20261129.json');
const copperBody = fixture('snotel-data-415-CO-20261129.json');
const elmendorfBody = fixture('snotel-data-1332-AK-20260708.json');

const imperial = resolveUnitPreferences({ units: 'imperial' });
const metric = resolveUnitPreferences({ units: 'metric' });

const KM_PER_DEG_LAT = (Math.PI / 180) * 6371;

function row(triplet: string, lat: number, lon: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { stationTriplet: triplet, stateCode: 'CO', name: `Site ${triplet}`, elevation: 9000, latitude: lat, longitude: lon, ...extra };
}

function listOf(...stations: SnotelStation[]): SnotelStationList {
  return { stations, trimmed: false, skippedRows: 0 };
}

function station(triplet: string, lat: number, lon: number, extra: Partial<SnotelStation> = {}): SnotelStation {
  return { triplet, name: `Site ${triplet}`, stateCode: 'CO', elevationFt: 9000, latitude: lat, longitude: lon, ...extra };
}

const COPPER: SnotelStation = {
  triplet: '415:CO:SNTL',
  name: 'Copper Mountain',
  stateCode: 'CO',
  elevationFt: 10500,
  latitude: 39.48917,
  longitude: -106.17154
};

function dataBody(wteq: unknown[], snwd: unknown[], extra: { wteqUnit?: string; snwdUnit?: string; peak?: unknown } = {}): unknown {
  return [
    {
      stationTriplet: '415:CO:SNTL',
      data: [
        { stationElement: { elementCode: 'WTEQ', storedUnitCode: extra.wteqUnit ?? 'in' }, timingCentralTendencies: extra.peak === undefined ? undefined : { medianPeak: extra.peak }, values: wteq },
        { stationElement: { elementCode: 'SNWD', storedUnitCode: extra.snwdUnit ?? 'in' }, values: snwd }
      ]
    }
  ];
}

describe('SNOTEL superset box', () => {
  it('holds every station in the live list', () => {
    const list = parseSnotelStations(stationsBody);
    const outside = list.stations
      .filter((s) => !inSnotelSupersetBox(s.latitude, s.longitude))
      .map((s) => s.triplet);
    expect(outside).toEqual([]);
    expect(SNOTEL_SUPERSET_BOX).toEqual({ south: 31.5, north: 71.5, west: -168.0, east: -102.5 });
  });

  it('excludes points that are far outside', () => {
    expect(inSnotelSupersetBox(41.88, -87.63)).toBe(false); // Chicago
    expect(inSnotelSupersetBox(48.86, 2.35)).toBe(false); // Paris
    expect(inSnotelSupersetBox(21.31, -157.86)).toBe(false); // Honolulu
    expect(inSnotelSupersetBox(30.0, -105.0)).toBe(false);
    expect(inSnotelSupersetBox(39.5, -106.0)).toBe(true);
    expect(inSnotelSupersetBox(Number.NaN, -106)).toBe(false);
  });
});

describe('parseSnotelStations and nearestSnotelStation on the live list', () => {
  const list = parseSnotelStations(stationsBody);

  it('parses 919 stations untrimmed', () => {
    expect(list.stations).toHaveLength(919);
    expect(list.trimmed).toBe(false);
    expect(list.skippedRows).toBe(0);
  });

  it('picks Copper Mountain for Breckenridge at about 11.5 km', () => {
    const hit = nearestSnotelStation(list, 39.4817, -106.0384);
    expect(hit?.station.triplet).toBe('415:CO:SNTL');
    expect(hit?.distanceKm).toBeCloseTo(11.46, 1);
    expect(hit?.bearingDeg).toBeGreaterThan(270);
    expect(hit?.bearingDeg).toBeLessThan(280);
  });

  it('finds no site for Denver (52 km)', () => {
    expect(nearestSnotelStation(list, 39.7392, -104.9903)).toBeUndefined();
  });

  it('finds Truckee and Girdwood sites', () => {
    expect(nearestSnotelStation(list, 39.328, -120.183)?.station.triplet).toBe('834:CA:SNTL');
    expect(nearestSnotelStation(list, 60.9425, -149.1775)?.station.triplet).toBe('1103:AK:SNTL');
  });
});

describe('nearestSnotelStation radius, ties and trim', () => {
  it('pins the radius constant to its literal', () => {
    expect(SNOTEL_RADIUS_KM).toBe(25);
  });

  it('picks a site at 24.99 km and refuses one at 25.01 km (literals)', () => {
    const lat0 = 40;
    const lon0 = -106;
    const at = (km: number): SnotelStation => station('1:CO:SNTL', lat0 + km / KM_PER_DEG_LAT, lon0);
    expect(nearestSnotelStation(listOf(at(24.99)), lat0, lon0)?.station.triplet).toBe('1:CO:SNTL');
    expect(nearestSnotelStation(listOf(at(25.01)), lat0, lon0)).toBeUndefined();
  });

  it('takes the nearer of two sites and breaks an exact distance tie on the lower triplet', () => {
    const lat0 = 40;
    const lon0 = -106;
    const d = 10 / KM_PER_DEG_LAT;
    const near = station('900:CO:SNTL', lat0 + 5 / KM_PER_DEG_LAT, lon0);
    const tieA = station('20:CO:SNTL', lat0 + d, lon0);
    const tieB = station('100:CO:SNTL', lat0 - d, lon0);
    expect(nearestSnotelStation(listOf(tieB, tieA, near), lat0, lon0)?.station.triplet).toBe('900:CO:SNTL');
    // '100:CO:SNTL' < '20:CO:SNTL' as strings: the lower string wins.
    expect(nearestSnotelStation(listOf(tieA, tieB), lat0, lon0)?.station.triplet).toBe('100:CO:SNTL');
    expect(nearestSnotelStation(listOf(tieB, tieA), lat0, lon0)?.station.triplet).toBe('100:CO:SNTL');
  });

  it('names no site from a trimmed list, even with one 1 km away', () => {
    const rows = Array.from({ length: SNOTEL_MAX_STATIONS + 1 }, (_, i) => row(`${i + 1}:CO:SNTL`, 40 + (i % 50) / 1000, -106));
    const list = parseSnotelStations(rows);
    expect(list.trimmed).toBe(true);
    expect(list.stations).toHaveLength(SNOTEL_MAX_STATIONS);
    expect(nearestSnotelStation(list, 40.0, -106)).toBeUndefined();
  });

  it('is not trimmed at exactly the cap', () => {
    const rows = Array.from({ length: SNOTEL_MAX_STATIONS }, (_, i) => row(`${i + 1}:CO:SNTL`, 40, -106));
    expect(parseSnotelStations(rows).trimmed).toBe(false);
  });

  it('pins the cap to its literal', () => {
    expect(SNOTEL_MAX_STATIONS).toBe(2000);
    expect(SNOTEL_MAX_VALUES).toBe(64);
  });
});

describe('parseSnotelStations rows', () => {
  it('keeps latitude 0 and skips and counts bad rows', () => {
    const list = parseSnotelStations([
      row('1:CO:SNTL', 0, -106),
      row('2:CO:SNTL', 'abc' as unknown as number, -106),
      row('3:CO:SNTL', 95, -106),
      row('4:CO:SNTL', 40, -106, { elevation: null }),
      row('415:CO', 40, -106),
      row('5:CO:SNTL', 40, 181),
      row('6:CO:SNTL', 40, -106, { name: null }),
      'junk',
      null,
      row('7:CO:SNTL', 40, 0)
    ]);
    expect(list.stations.map((s) => s.triplet)).toEqual(['1:CO:SNTL', '7:CO:SNTL']);
    expect(list.skippedRows).toBe(8);
  });

  it('does not filter on networkCode', () => {
    const list = parseSnotelStations([row('8:CO:SNTL', 40, -106, { networkCode: 'SCAN' })]);
    expect(list.stations).toHaveLength(1);
  });

  it('refuses a non-array, an empty string, an empty array and an all-invalid array', () => {
    for (const body of [{}, '', null, undefined, 'x']) {
      expect(() => parseSnotelStations(body)).toThrow(SnotelShapeError);
    }
    expect(() => parseSnotelStations([])).toThrow(SnotelShapeError);
    expect(() => parseSnotelStations([row('415:CO', 40, -106), null])).toThrow('SNOTEL station list is not usable');
  });
});

describe('parseSnotelData', () => {
  it('reads the Copper Mountain fixture (SNWD listed first)', () => {
    const body = copperBody as Array<{ data: Array<{ stationElement: { elementCode: string } }> }>;
    expect(body[0].data[0].stationElement.elementCode).toBe('SNWD');
    expect(parseSnotelData(copperBody, '415:CO:SNTL')).toEqual({
      swe: { date: '2026-11-29', value: 1.2, median: 3.4 },
      depth: { date: '2026-11-29', value: 8 },
      medianPeak: { month: 4, day: 26, value: 17.4 },
      medianMeltout: { month: 6, day: 3 },
      unknownUnit: false
    });
  });

  it('parses the same when the elements are reversed', () => {
    const body = JSON.parse(JSON.stringify(copperBody)) as Array<{ data: unknown[] }>;
    body[0].data.reverse();
    expect(parseSnotelData(body, '415:CO:SNTL')).toEqual(parseSnotelData(copperBody, '415:CO:SNTL'));
  });

  it('falls back to the previous date when the last WTEQ value is null or non-finite', () => {
    const body = dataBody(
      [{ date: '2026-11-27', value: 0.7, median: 3.2 }, { date: '2026-11-28', value: 1.2, median: 3.3 }, { date: '2026-11-29', value: null, median: 3.4 }],
      [{ date: '2026-11-29', value: null }, { date: '2026-11-28', value: 8 }]
    );
    const data = parseSnotelData(body, '415:CO:SNTL');
    expect(data?.swe).toEqual({ date: '2026-11-28', value: 1.2, median: 3.3 });
    expect(data?.depth).toEqual({ date: '2026-11-28', value: 8 });
  });

  it('takes the latest date whatever the array order', () => {
    const body = dataBody([{ date: '2026-11-29', value: 2 }, { date: '2026-11-27', value: 1 }], []);
    expect(parseSnotelData(body, '415:CO:SNTL')?.swe?.date).toBe('2026-11-29');
  });

  it('marks a non-inch WTEQ unknownUnit with no swe, and a non-inch SNWD likewise', () => {
    const v = [{ date: '2026-11-28', value: 1.2, median: 3.3 }];
    const cm = parseSnotelData(dataBody(v, [{ date: '2026-11-28', value: 8 }], { wteqUnit: 'cm', peak: { month: 4, day: 26, value: 17.4 } }), '415:CO:SNTL');
    expect(cm?.unknownUnit).toBe(true);
    expect(cm?.swe).toBeUndefined();
    expect(cm?.medianPeak).toBeUndefined();
    expect(cm?.depth).toEqual({ date: '2026-11-28', value: 8 });
    const snwd = parseSnotelData(dataBody(v, [{ date: '2026-11-28', value: 8 }], { snwdUnit: 'cm' }), '415:CO:SNTL');
    expect(snwd?.unknownUnit).toBe(true);
    expect(snwd?.swe?.value).toBe(1.2);
    expect(snwd?.depth).toBeUndefined();
  });

  it('reads the Elmendorf fixture with no median and no peak', () => {
    const data = parseSnotelData(elmendorfBody, '1332:AK:SNTL');
    expect(data?.swe).toEqual({ date: '2026-07-08', value: 0, median: undefined });
    expect(data?.medianPeak).toBeUndefined();
    expect(data?.depth).toEqual({ date: '2026-07-08', value: 0 });
  });

  it('answers undefined for [] and a triplet that is absent', () => {
    expect(parseSnotelData([], '415:CO:SNTL')).toBeUndefined();
    expect(parseSnotelData(copperBody, '999:CO:SNTL')).toBeUndefined();
  });

  it('refuses a non-array body, a non-array data list and more than 64 values', () => {
    expect(() => parseSnotelData({}, '415:CO:SNTL')).toThrow(SnotelShapeError);
    expect(() => parseSnotelData('', '415:CO:SNTL')).toThrow(SnotelShapeError);
    expect(() => parseSnotelData([{ stationTriplet: '415:CO:SNTL', data: {} }], '415:CO:SNTL')).toThrow(SnotelShapeError);
    const many = (n: number): unknown[] => Array.from({ length: n }, (_, i) => ({ date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`, value: 1 }));
    expect(() => parseSnotelData(dataBody(many(65), []), '415:CO:SNTL')).toThrow(SnotelShapeError);
    expect(() => parseSnotelData(dataBody([], many(65)), '415:CO:SNTL')).toThrow(SnotelShapeError);
    expect(parseSnotelData(dataBody(many(64), []), '415:CO:SNTL')?.swe).toBeDefined();
  });

  it('reads median null, NaN-like and absent as undefined, never 0', () => {
    for (const median of [null, undefined, 'x']) {
      const body = dataBody([{ date: '2026-11-28', value: 1, median }], []);
      expect(parseSnotelData(body, '415:CO:SNTL')?.swe?.median).toBeUndefined();
    }
    const zero = parseSnotelData(dataBody([{ date: '2026-11-28', value: 1, median: 0 }], []), '415:CO:SNTL');
    expect(zero?.swe?.median).toBe(0);
  });

  it('keeps a 0 value as a reading, and drops a bad date or string value', () => {
    const body = dataBody(
      [{ date: '2026-11-28', value: 0 }, { date: '2026-13-01', value: 5 }, { date: 'nope', value: 6 }, { date: '2026-11-29', value: '7' }],
      []
    );
    expect(parseSnotelData(body, '415:CO:SNTL')?.swe).toEqual({ date: '2026-11-28', value: 0, median: undefined });
  });

  it('uses a median peak only with a valid month, day and value', () => {
    const v = [{ date: '2026-11-28', value: 1 }];
    const peak = (p: unknown): unknown => parseSnotelData(dataBody(v, [], { peak: p }), '415:CO:SNTL')?.medianPeak;
    expect(peak({ month: 4, day: 26, value: 17.4 })).toEqual({ month: 4, day: 26, value: 17.4 });
    expect(peak({ month: 13, day: 26, value: 17.4 })).toBeUndefined();
    expect(peak({ month: 0, day: 26, value: 17.4 })).toBeUndefined();
    expect(peak({ month: 4, day: 32, value: 17.4 })).toBeUndefined();
    expect(peak({ month: 4, day: 26, value: null })).toBeUndefined();
    expect(peak(null)).toBeUndefined();
  });
});

describe('parseSnotelData domain checks (diff review codex-BLOCKER-1)', () => {
  it('skips a negative SWE or depth and an impossible date, falling back to the last valid row', () => {
    const body = dataBody(
      [{ date: '2026-11-27', value: 0.7, median: 3.2 }, { date: '2026-11-28', value: -1.0, median: 3.3 }, { date: '2026-11-31', value: 9.9, median: 3.4 }],
      [{ date: '2026-11-27', value: 5 }, { date: '2026-11-28', value: -3 }]
    );
    const parsed = parseSnotelData(body, '415:CO:SNTL');
    expect(parsed?.swe).toEqual({ date: '2026-11-27', value: 0.7, median: 3.2 });
    expect(parsed?.depth).toEqual({ date: '2026-11-27', value: 5 });
  });

  it('treats a negative median as unpublished', () => {
    const body = dataBody([{ date: '2026-11-28', value: 1.2, median: -2 }], [{ date: '2026-11-28', value: 8 }]);
    expect(parseSnotelData(body, '415:CO:SNTL')?.swe).toEqual({ date: '2026-11-28', value: 1.2, median: undefined });
  });

  it('drops a negative or impossible-date median peak, keeps Feb 29', () => {
    const rows = [{ date: '2026-11-28', value: 1.2, median: 3.3 }];
    const depth = [{ date: '2026-11-28', value: 8 }];
    expect(parseSnotelData(dataBody(rows, depth, { peak: { month: 4, day: 26, value: -1 } }), '415:CO:SNTL')?.medianPeak).toBeUndefined();
    expect(parseSnotelData(dataBody(rows, depth, { peak: { month: 2, day: 31, value: 10 } }), '415:CO:SNTL')?.medianPeak).toBeUndefined();
    expect(parseSnotelData(dataBody(rows, depth, { peak: { month: 2, day: 29, value: 10 } }), '415:CO:SNTL')?.medianPeak).toEqual({ month: 2, day: 29, value: 10 });
  });
});

describe('hasSnowToReport', () => {
  const at = (value: number, median: number | undefined): SnotelSiteData => ({
    swe: { date: '2026-11-28', value, median },
    depth: undefined,
    medianPeak: undefined,
    unknownUnit: false
  });
  it('gates on the raw published values', () => {
    expect(hasSnowToReport(at(0, 0))).toBe(false);
    expect(hasSnowToReport(at(0, undefined))).toBe(false);
    expect(hasSnowToReport(at(0, 2.5))).toBe(true);
    expect(hasSnowToReport(at(0.7, 0))).toBe(true);
    expect(hasSnowToReport(at(0.7, undefined))).toBe(true);
    expect(hasSnowToReport({ swe: undefined, depth: { date: '2026-11-28', value: 8 }, medianPeak: undefined, unknownUnit: false })).toBe(false);
  });
});

describe('snotelWindow', () => {
  it('spans 8 UTC dates ending on the date of now', () => {
    expect(snotelWindow(Date.UTC(2026, 10, 29, 23, 59))).toEqual({ beginDate: '2026-11-22', endDate: '2026-11-29' });
  });
  it('crosses a month and a year boundary', () => {
    expect(snotelWindow(Date.UTC(2026, 2, 3, 0, 0))).toEqual({ beginDate: '2026-02-24', endDate: '2026-03-03' });
    expect(snotelWindow(Date.UTC(2027, 0, 2, 12, 0))).toEqual({ beginDate: '2026-12-26', endDate: '2027-01-02' });
  });
  it('reads no local zone', () => {
    const saved = process.env.TZ;
    const now = Date.UTC(2026, 10, 30, 1, 30);
    try {
      for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC']) {
        process.env.TZ = tz;
        expect(snotelWindow(now)).toEqual({ beginDate: '2026-11-23', endDate: '2026-11-30' });
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });
});

describe('formatSnowpackSection', () => {
  const copper = parseSnotelData(copperBody, '415:CO:SNTL') as SnotelSiteData;
  const FOOT = [
    '*Measured at the SNOTEL site, not at this location; snowpack changes sharply with elevation and exposure.*',
    '*Source: USDA NRCS SNOTEL*'
  ];
  const whole = (lines: string[]): string => ['', '## Mountain Snowpack (SNOTEL)', '', ...lines, ...FOOT].join('\n');
  const km = 11.456054900743453;
  const bearing = 274.2002316159066;

  it('renders Copper Mountain in imperial, whole', () => {
    expect(formatSnowpackSection(COPPER, km, bearing, copper, imperial)).toBe(
      whole([
        '**Copper Mountain SNOTEL** (10,500 ft, 7 mi W) — snow water equivalent 1.2 in on Nov 29, 35% of median (3.4 in) · snow depth 8 in.',
        'Median peak 17.4 in around Apr 26. Median date the snow is gone: around Jun 3.'
      ])
    );
  });

  it('renders Copper Mountain in metric, whole', () => {
    expect(formatSnowpackSection(COPPER, km, bearing, copper, metric)).toBe(
      whole([
        '**Copper Mountain SNOTEL** (3,200 m, 11 km W) — snow water equivalent 30 mm on Nov 29, 35% of median (86 mm) · snow depth 20 cm.',
        'Median peak 442 mm around Apr 26. Median date the snow is gone: around Jun 3.'
      ])
    );
  });

  it('rounds the percentage once from the published values (66.67 shows 67)', () => {
    const d: SnotelSiteData = { ...copper, swe: { date: '2026-11-29', value: 2, median: 3 }, medianPeak: undefined };
    expect(formatSnowpackSection(COPPER, km, bearing, d, imperial)).toContain('2.0 in on Nov 29, 67% of median (3.0 in)');
  });

  it('renders a median of 0 as above a median of 0', () => {
    const d: SnotelSiteData = { ...copper, swe: { date: '2026-11-29', value: 0.7, median: 0 }, medianPeak: undefined };
    expect(formatSnowpackSection(COPPER, km, bearing, d, imperial)).toBe(
      whole([
        '**Copper Mountain SNOTEL** (10,500 ft, 7 mi W) — snow water equivalent 0.7 in on Nov 29, above a median of 0 · snow depth 8 in.',
        'Median date the snow is gone: around Jun 3.'
      ])
    );
  });

  it('renders a missing median with no percentage', () => {
    const d: SnotelSiteData = { ...copper, swe: { date: '2026-11-29', value: 0.7, median: undefined }, medianPeak: undefined };
    expect(formatSnowpackSection(COPPER, km, bearing, d, imperial)).toBe(
      whole([
        '**Copper Mountain SNOTEL** (10,500 ft, 7 mi W) — snow water equivalent 0.7 in on Nov 29, no median is published for this site · snow depth 8 in.',
        'Median date the snow is gone: around Jun 3.'
      ])
    );
  });

  it('names the depth date when it lags the SWE date', () => {
    const d: SnotelSiteData = { ...copper, depth: { date: '2026-11-27', value: 2 }, medianPeak: undefined };
    expect(formatSnowpackSection(COPPER, km, bearing, d, imperial)).toBe(
      whole([
        '**Copper Mountain SNOTEL** (10,500 ft, 7 mi W) — snow water equivalent 1.2 in on Nov 29, 35% of median (3.4 in) · snow depth 2 in on Nov 27.',
        'Median date the snow is gone: around Jun 3.'
      ])
    );
  });

  it('omits the depth clause with no depth, and the peak sentence with no peak, leaving no blank line', () => {
    const d: SnotelSiteData = { ...copper, depth: undefined, medianPeak: undefined };
    const out = formatSnowpackSection(COPPER, km, bearing, d, imperial);
    expect(out).toBe(
      whole([
        '**Copper Mountain SNOTEL** (10,500 ft, 7 mi W) — snow water equivalent 1.2 in on Nov 29, 35% of median (3.4 in).',
        'Median date the snow is gone: around Jun 3.'
      ])
    );
    expect(out).not.toContain('\n\n\n');
  });

  it('prints less than 1 for a site under half a unit away, and a 3-digit elevation', () => {
    const near = station('2:CO:SNTL', 40, -106, { name: 'Low Site', elevationFt: 850 });
    const d: SnotelSiteData = { ...copper, medianPeak: undefined };
    expect(formatSnowpackSection(near, 0.5, 0, d, imperial)).toBe(
      whole([
        '**Low Site SNOTEL** (850 ft, less than 1 mi N) — snow water equivalent 1.2 in on Nov 29, 35% of median (3.4 in) · snow depth 8 in.',
        'Median date the snow is gone: around Jun 3.'
      ])
    );
    expect(formatSnowpackSection(near, 0.4, 90, d, metric)).toBe(
      whole([
        '**Low Site SNOTEL** (259 m, less than 1 km E) — snow water equivalent 30 mm on Nov 29, 35% of median (86 mm) · snow depth 20 cm.',
        'Median date the snow is gone: around Jun 3.'
      ])
    );
  });

  it('flattens a hostile name to one capped line', () => {
    const odd = station('3:CO:SNTL', 40, -106, { name: `Bad\n## Heading\t${'x'.repeat(200)}` });
    const out = formatSnowpackSection(odd, 3, 0, { ...copper, medianPeak: undefined }, imperial);
    const head = out.split('\n')[3];
    expect(head.startsWith('**Bad ## Heading ')).toBe(true);
    expect(head).toContain('…');
    expect(head).not.toContain('\t');
  });

  it('throws on data with no swe', () => {
    expect(() => formatSnowpackSection(COPPER, km, bearing, { ...copper, swe: undefined }, imperial)).toThrow(SnotelShapeError);
  });
});
