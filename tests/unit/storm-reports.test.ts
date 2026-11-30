import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  parseStormReportCsv,
  selectNearbyReports,
  stormReportDays,
  reportInstantUtc,
  stormReportTtlMs,
  oneLine,
  isStormReportPoint,
  stormReportRadiusDisplay,
  SpcStormReportShapeError,
  STORM_REPORT_MAX_ROWS,
  STORM_REPORT_RADIUS_KM,
  STORM_REPORT_MAX_LISTED,
  STORM_REPORT_MAX_DAYS,
  STORM_REPORT_ARCHIVE_START,
  type StormReport,
  type StormReportFile,
} from '../../src/utils/stormReports.js';
import { calculateDistance } from '../../src/utils/distance.js';
import type { UnitPreferences } from '../../src/config/units.js';

const IMPERIAL = { distance: 'mi' } as UnitPreferences;
const METRIC = { distance: 'km' } as UnitPreferences;

const FIXTURE = readFileSync('tests/fixtures/spc-reports-250402-filtered.csv', 'utf8');

const T_HEAD = 'Time,F_Scale,Location,County,State,Lat,Lon,Comments';
const W_HEAD = 'Time,Speed,Location,County,State,Lat,Lon,Comments';
const H_HEAD = 'Time,Size,Location,County,State,Lat,Lon,Comments';

function csv(t: string[] = [], w: string[] = [], h: string[] = [], eol = '\n'): string {
  return [T_HEAD, ...t, W_HEAD, ...w, H_HEAD, ...h].join(eol) + eol;
}

/** One-degree-free offset along a meridian: a point `km` north of (lat, lon). */
function northOf(lat: number, km: number): number {
  return lat + km / 111.19492664455873;
}

function reportAt(lat: number, lon: number, kind: StormReport['kind'] = 'wind', hhmm = '1300'): StormReport {
  return { kind, hhmm, magnitude: '60', location: 'X', county: 'Y', state: 'ZZ', lat, lon, comments: '' };
}

function fileOf(reports: StormReport[]): StormReportFile {
  return { reports, trimmed: false, skippedRows: 0 };
}

describe('parseStormReportCsv: the 2025-04-02 fixture', () => {
  const file = parseStormReportCsv(FIXTURE);

  it('parses all three kinds without refusal or trim', () => {
    expect(file.trimmed).toBe(false);
    expect(file.skippedRows).toBe(0);
    expect(file.reports).toHaveLength(602);
    expect(new Set(file.reports.map((r) => r.kind))).toEqual(new Set(['tornado', 'wind', 'hail']));
    expect(file.reports.filter((r) => r.kind === 'tornado')).toHaveLength(107);
  });

  it('keeps a literal quote in a comment', () => {
    const f = parseStormReportCsv(csv([], ['1300,60,W,C,KS,38.0,-95.0,hail 5-6" across, "quoted"']));
    expect(f.reports[0].comments).toBe('hail 5-6" across, "quoted"');
  });

  it('lists the four reports within 25 miles of Nevada, MO, nearest first (imperial)', () => {
    const { listed, remainder } = selectNearbyReports(file, 37.8392, -94.3547, IMPERIAL);
    expect(remainder).toBe(0);
    expect(listed.map((r) => [r.kind, r.hhmm, r.location])).toEqual([
      ['tornado', '1240', 'Nevada'],
      ['wind', '1224', '4 WSW Moundville'],
      ['tornado', '1229', '3 NW Bronaugh'],
      ['wind', '1220', 'Arcadia'],
    ]);
    expect(listed.map((r) => r.distanceKm.toFixed(2))).toEqual(['0.42', '17.55', '18.27', '32.17']);
    expect(listed.map((r) => r.magnitude)).toEqual(['UNK', 'UNK', 'UNK', 'UNK']);
  });

  it('lists the same four in metric', () => {
    const { listed } = selectNearbyReports(file, 37.8392, -94.3547, METRIC);
    expect(listed.map((r) => r.hhmm)).toEqual(['1240', '1224', '1229', '1220']);
  });

  it('lists nothing for a point far from every report', () => {
    expect(selectNearbyReports(file, 45.0, -110.0, IMPERIAL)).toEqual({ listed: [], remainder: 0 });
  });
});

describe('parseStormReportCsv: synthetic', () => {
  it('reads a wind Speed by its own header, never as an F scale', () => {
    const body = [
      T_HEAD,
      '1300,EF1,Alpha,A,KS,38.0,-95.0,tor',
      'Time,Location,County,State,Lat,Lon,Speed,Comments',
      '1310,Beta,B,KS,38.1,-95.1,58,wind',
      H_HEAD,
      '1320,175,Gamma,C,KS,38.2,-95.2,hail',
    ].join('\n');
    const { reports } = parseStormReportCsv(body);
    const by = Object.fromEntries(reports.map((r) => [r.kind, r]));
    expect(by.tornado.magnitude).toBe('EF1');
    expect(by.wind.magnitude).toBe('58');
    expect(by.wind.location).toBe('Beta');
    expect(by.hail.magnitude).toBe('175');
    expect(by.hail.location).toBe('Gamma');
  });

  it('yields nothing for an empty section', () => {
    const { reports } = parseStormReportCsv(csv([], ['1300,60,W,C,KS,38.0,-95.0,c'], []));
    expect(reports.map((r) => r.kind)).toEqual(['wind']);
    expect(parseStormReportCsv(csv()).reports).toEqual([]);
  });

  it('refuses a missing section, a repeated section, an unknown magnitude column, a leading data line', () => {
    expect(() => parseStormReportCsv([T_HEAD, W_HEAD].join('\n'))).toThrow(SpcStormReportShapeError);
    expect(() => parseStormReportCsv([T_HEAD, W_HEAD, H_HEAD, W_HEAD].join('\n'))).toThrow(SpcStormReportShapeError);
    expect(() =>
      parseStormReportCsv([T_HEAD, W_HEAD, 'Time,Mystery,Location,County,State,Lat,Lon,Comments'].join('\n'))
    ).toThrow(SpcStormReportShapeError);
    expect(() =>
      parseStormReportCsv(['1300,60,W,C,KS,38.0,-95.0,c', T_HEAD, W_HEAD, H_HEAD].join('\n'))
    ).toThrow(SpcStormReportShapeError);
    expect(() => parseStormReportCsv([T_HEAD, W_HEAD, 'Time,Size,Location,County,State,Lat,Lon'].join('\n'))).toThrow(
      SpcStormReportShapeError
    );
  });

  it('refuses an empty string and a non-string, with a fixed message (G111)', () => {
    for (const bad of ['', null, undefined, 42, {}, Buffer.from(FIXTURE)]) {
      expect(() => parseStormReportCsv(bad)).toThrow(SpcStormReportShapeError);
    }
    expect(() => parseStormReportCsv(FIXTURE.slice(0, 0))).toThrow('SPC storm reports file has an unexpected shape');
  });

  it('rejoins a 9-field row into Comments and skips and counts a 7-field row', () => {
    const f = parseStormReportCsv(
      csv([], ['1300,60,W,C,KS,38.0,-95.0,one, two, three', '1301,60,W,C,KS,38.0,-95.0'])
    );
    expect(f.reports).toHaveLength(1);
    expect(f.reports[0].comments).toBe('one, two, three');
    expect(f.skippedRows).toBe(1);
  });

  it('keeps Lat 0 and Lon 0; skips Lat abc, Lat 95, an empty Lat, Time 2460 and Time 12', () => {
    const f = parseStormReportCsv(
      csv(
        [],
        [
          '1300,60,Zero,C,KS,0,0,c',
          '1301,60,Abc,C,KS,abc,-95.0,c',
          '1302,60,High,C,KS,95,-95.0,c',
          '1303,60,Empty,C,KS,,-95.0,c',
          '1304,60,BadLon,C,KS,38.0,181,c',
          '2460,60,BadTime,C,KS,38.0,-95.0,c',
          '12,60,ShortTime,C,KS,38.0,-95.0,c',
          '2400,60,Hour24,C,KS,38.0,-95.0,c',
        ]
      )
    );
    expect(f.reports.map((r) => r.location)).toEqual(['Zero']);
    expect(f.reports[0].lat).toBe(0);
    expect(f.reports[0].lon).toBe(0);
    expect(f.skippedRows).toBe(7);
  });

  it('parses CRLF input identically to LF (G87)', () => {
    const lf = parseStormReportCsv(FIXTURE);
    const crlf = parseStormReportCsv(FIXTURE.replace(/\n/g, '\r\n'));
    expect(crlf).toEqual(lf);
  });
});

describe('parseStormReportCsv: the row cap (G8)', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => `1300,60,P${i},C,KS,38.0,-95.0,c`);

  it('reads exactly 5000 rows without a trim', () => {
    const f = parseStormReportCsv(csv([], rows(5000)));
    expect(f.trimmed).toBe(false);
    expect(f.reports).toHaveLength(5000);
  });

  it('returns no reports and the trim flag one row past the cap', () => {
    const f = parseStormReportCsv(csv([], rows(5001)));
    expect(f.trimmed).toBe(true);
    expect(f.reports).toEqual([]);
  });

  it('pins the cap at 5000', () => {
    expect(STORM_REPORT_MAX_ROWS).toBe(5000);
  });
});

describe('selectNearbyReports', () => {
  const LAT = 40;
  const LON = -100;

  it('pins the radius constant to its literal (G160)', () => {
    expect(STORM_REPORT_RADIUS_KM).toBe(40.2336);
    expect(STORM_REPORT_MAX_LISTED).toBe(10);
  });

  it('bands on the display-rounded distance in the caller unit, in metric (G69)', () => {
    expect(stormReportRadiusDisplay(METRIC)).toBe(40.2);
    const at = (km: number) => fileOf([reportAt(northOf(LAT, km), LON)]);
    expect(selectNearbyReports(at(40.249), LAT, LON, METRIC).listed).toHaveLength(1);
    expect(selectNearbyReports(at(40.251), LAT, LON, METRIC).listed).toHaveLength(0);
    // The two boundary points really sit where the literals say.
    expect(calculateDistance(LAT, LON, northOf(LAT, 40.249), LON)).toBeCloseTo(40.249, 3);
  });

  it('bands on the display-rounded distance in the caller unit, in imperial (G69)', () => {
    expect(stormReportRadiusDisplay(IMPERIAL)).toBe(25);
    // 40.312 km = 25.049 mi (shows 25.0); 40.316 km = 25.051 mi (shows 25.1). Literals, not the constant.
    const at = (km: number) => fileOf([reportAt(northOf(LAT, km), LON)]);
    expect(selectNearbyReports(at(40.312), LAT, LON, IMPERIAL).listed).toHaveLength(1);
    expect(selectNearbyReports(at(40.316), LAT, LON, IMPERIAL).listed).toHaveLength(0);
    // The same 40.312 km point is outside the metric radius: each unit bands on its own display value.
    expect(selectNearbyReports(at(40.312), LAT, LON, METRIC).listed).toHaveLength(0);
  });

  it('a point 30 miles from a report gets nothing', () => {
    const f = fileOf([reportAt(northOf(LAT, 48.28), LON)]);
    expect(selectNearbyReports(f, LAT, LON, IMPERIAL)).toEqual({ listed: [], remainder: 0 });
  });

  it('caps at 10 listed with a remainder of 2 from 12 nearby, with distinct distances and a deliberate tie (G13)', () => {
    const reports: StormReport[] = [];
    // Ten distinct distances 1..10 km, plus two extra at 5 km that tie each other and the 5 km report.
    for (let i = 1; i <= 10; i += 1) reports.push(reportAt(northOf(LAT, i), LON, 'hail', '1300'));
    reports.push(reportAt(northOf(LAT, 5), LON, 'tornado', '1100')); // same distance as hail 1300; later instant (next UTC date)
    reports.push(reportAt(northOf(LAT, 11), LON, 'wind', '1300'));
    const { listed, remainder } = selectNearbyReports(fileOf(reports), LAT, LON, IMPERIAL);
    expect(listed).toHaveLength(10);
    expect(remainder).toBe(2);
    // Nearest first.
    const km = listed.map((r) => Math.round(r.distanceKm));
    expect([...km].sort((a, b) => a - b)).toEqual(km);
    // The 11 km report is one of the two left over; the farthest listed is 9 km.
    expect(km[km.length - 1]).toBe(9);
  });

  it('breaks a distance tie by report-day instant, then by kind', () => {
    const lat = northOf(LAT, 5);
    const f = fileOf([
      reportAt(lat, LON, 'hail', '1300'),
      reportAt(lat, LON, 'wind', '1300'),
      reportAt(lat, LON, 'tornado', '1300'),
      reportAt(lat, LON, 'hail', '0100'), // 01:00 belongs to the next UTC date: after every 13:00 report
      reportAt(lat, LON, 'wind', '1200'), // earlier than 13:00 on the report day
    ]);
    const { listed } = selectNearbyReports(f, LAT, LON, IMPERIAL);
    expect(listed.map((r) => `${r.kind}@${r.hhmm}`)).toEqual([
      'wind@1200',
      'tornado@1300',
      'wind@1300',
      'hail@1300',
      'hail@0100',
    ]);
  });

  it('carries a bearing from the point to the report', () => {
    const f = fileOf([reportAt(northOf(LAT, 5), LON)]);
    expect(Math.round(selectNearbyReports(f, LAT, LON, IMPERIAL).listed[0].bearingDeg)).toBe(0);
  });

  it('selects nothing from a trimmed file', () => {
    expect(selectNearbyReports({ reports: [], trimmed: true, skippedRows: 0 }, LAT, LON, IMPERIAL)).toEqual({
      listed: [],
      remainder: 0,
    });
  });
});

describe('isStormReportPoint (the gate)', () => {
  it('admits CONUS, Alaska and Hawaii', () => {
    expect(isStormReportPoint(37.8392, -94.3547)).toBe(true);
    expect(isStormReportPoint(61.2, -149.9)).toBe(true);
    expect(isStormReportPoint(21.3, -157.8)).toBe(true);
  });

  it('admits Adak and Attu (western Aleutians, R2)', () => {
    expect(isStormReportPoint(51.88, -176.6)).toBe(true); // Adak, inside isInUS
    expect(isStormReportPoint(52.9, 172.9)).toBe(true); // Attu, east longitude
  });

  it('refuses points outside the US and the Aleutians box', () => {
    expect(isStormReportPoint(51.5, -0.12)).toBe(false); // London
    expect(isStormReportPoint(35.7, 139.7)).toBe(false); // Tokyo
    expect(isStormReportPoint(55.0, 172.9)).toBe(false); // north of the box
    expect(isStormReportPoint(52.9, 170.0)).toBe(false); // west of the box
  });
});

describe('stormReportDays', () => {
  it('pins the constants', () => {
    expect(STORM_REPORT_MAX_DAYS).toBe(7);
    expect(STORM_REPORT_ARCHIVE_START).toBe('2011-10-01');
  });

  it('admits 7 days and refuses 8', () => {
    expect(stormReportDays('2025-04-02', '2025-04-08')).toEqual([
      '2025-04-02',
      '2025-04-03',
      '2025-04-04',
      '2025-04-05',
      '2025-04-06',
      '2025-04-07',
      '2025-04-08',
    ]);
    expect(stormReportDays('2025-04-02', '2025-04-09')).toBeNull();
  });

  it('refuses a start before 2011-10-01 and admits that date', () => {
    expect(stormReportDays('2011-09-30', '2011-09-30')).toBeNull();
    expect(stormReportDays('2011-09-30', '2011-10-02')).toBeNull();
    expect(stormReportDays('2011-10-01', '2011-10-01')).toEqual(['2011-10-01']);
  });

  it('takes the date part of an instant string', () => {
    expect(stormReportDays('2025-04-02T18:00:00Z', '2025-04-02T23:59:59Z')).toEqual(['2025-04-02']);
  });

  it('crosses a month and a year boundary', () => {
    expect(stormReportDays('2024-02-28', '2024-03-01')).toEqual(['2024-02-28', '2024-02-29', '2024-03-01']);
    expect(stormReportDays('2024-12-30', '2025-01-02')).toEqual([
      '2024-12-30',
      '2024-12-31',
      '2025-01-01',
      '2025-01-02',
    ]);
  });

  it('refuses malformed, impossible and reversed input', () => {
    expect(stormReportDays('2025-4-2', '2025-04-02')).toBeNull();
    expect(stormReportDays('2025-02-30', '2025-03-01')).toBeNull();
    expect(stormReportDays('', '')).toBeNull();
    expect(stormReportDays('2025-04-03', '2025-04-02')).toBeNull();
    expect(stormReportDays(undefined as unknown as string, '2025-04-02')).toBeNull();
  });

  describe('reads no local zone (G162)', () => {
    const original = process.env.TZ;
    afterEach(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    });

    it.each(['America/New_York', 'Pacific/Auckland', 'UTC'])('same days under TZ=%s', (tz) => {
      process.env.TZ = tz;
      if (tz === 'America/New_York') {
        // Sentinel: the switch took effect, so the rows below are not vacuous.
        expect(new Date('2024-03-05').getDate()).toBe(4);
      }
      expect(stormReportDays('2024-03-09', '2024-03-11')).toEqual(['2024-03-09', '2024-03-10', '2024-03-11']);
      expect(reportInstantUtc('2024-03-10', '1159').toISOString()).toBe('2024-03-11T11:59:00.000Z');
    });
  });
});

describe('reportInstantUtc', () => {
  it('puts 1159 on the next UTC date and 1200 on the same date', () => {
    expect(reportInstantUtc('2025-04-02', '1159').toISOString()).toBe('2025-04-03T11:59:00.000Z');
    expect(reportInstantUtc('2025-04-02', '1200').toISOString()).toBe('2025-04-02T12:00:00.000Z');
    expect(reportInstantUtc('2025-04-02', '0000').toISOString()).toBe('2025-04-03T00:00:00.000Z');
    expect(reportInstantUtc('2025-04-02', '2359').toISOString()).toBe('2025-04-02T23:59:00.000Z');
  });

  it('crosses a month end', () => {
    expect(reportInstantUtc('2025-04-30', '0300').toISOString()).toBe('2025-05-01T03:00:00.000Z');
  });

  it('refuses a bad day or time', () => {
    expect(() => reportInstantUtc('2025-04-02', '2460')).toThrow(SpcStormReportShapeError);
    expect(() => reportInstantUtc('nope', '1200')).toThrow(SpcStormReportShapeError);
  });
});

describe('stormReportTtlMs', () => {
  const FINAL = 111;
  const FILLING = 222;
  // The 2025-04-02 report day closes at 2025-04-03T12:00:00Z.
  const CLOSE = Date.UTC(2025, 3, 3, 12, 0, 0);
  const H48 = 172_800_000;

  it('is filling at exactly 48 h past the close and final one millisecond later', () => {
    expect(stormReportTtlMs('2025-04-02', CLOSE + H48, FINAL, FILLING)).toBe(FILLING);
    expect(stormReportTtlMs('2025-04-02', CLOSE + H48 + 1, FINAL, FILLING)).toBe(FINAL);
  });

  it('is filling on the report day itself and before it', () => {
    expect(stormReportTtlMs('2025-04-02', Date.UTC(2025, 3, 2, 15, 0, 0), FINAL, FILLING)).toBe(FILLING);
    expect(stormReportTtlMs('2025-04-02', Date.UTC(2025, 2, 1), FINAL, FILLING)).toBe(FILLING);
  });
});

describe('oneLine', () => {
  it('turns newlines, CRLF, U+2028 and control characters into single spaces', () => {
    expect(oneLine('a\nb', 100)).toBe('a b');
    expect(oneLine('a\r\nb', 100)).toBe('a b');
    expect(oneLine('a b c', 100)).toBe('a b c');
    expect(oneLine('a\u0000b\u001fc\u007fd\u0085e\tf', 100)).toBe('a b c d e f');
    expect(oneLine('  a \n\n  b  ', 100)).toBe('a b');
  });

  it('leaves backticks and markdown untouched (G116)', () => {
    expect(oneLine('a `b` *c*', 100)).toBe('a `b` *c*');
  });

  it('cuts a 300-character comment to 240 ending in an ellipsis', () => {
    const out = oneLine('x'.repeat(300), 240);
    expect(out).toHaveLength(240);
    expect(out.endsWith('…')).toBe(true);
    expect(oneLine('x'.repeat(240), 240)).toBe('x'.repeat(240));
  });
});

describe('parseStormReportCsv over the row cap (diff-review codex-M1)', () => {
  it('refuses an over-cap body that lacks a section, rather than calling it trimmed', () => {
    const header = 'Time,F_Scale,Location,County,State,Lat,Lon,Comments';
    const row = '1200,UNK,Here,County,MO,37.8,-94.3,ok (SGF)';
    const body = [header, ...Array.from({ length: 5001 }, () => row)].join('\n');
    expect(() => parseStormReportCsv(body)).toThrow(SpcStormReportShapeError);
  });

  it('still reports trimmed for an over-cap body with all three sections', () => {
    const row = '1200,UNK,Here,County,MO,37.8,-94.3,ok (SGF)';
    const body = [
      'Time,F_Scale,Location,County,State,Lat,Lon,Comments',
      ...Array.from({ length: 5001 }, () => row),
      'Time,Speed,Location,County,State,Lat,Lon,Comments',
      'Time,Size,Location,County,State,Lat,Lon,Comments',
    ].join('\n');
    expect(parseStormReportCsv(body)).toEqual({ reports: [], trimmed: true, skippedRows: 0 });
  });
});

