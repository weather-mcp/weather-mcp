/**
 * The three spellings of the SPC tornado column: `F-Scale`, `F Scale` and
 * `F_Scale` name the same section. No other name is matched.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseStormReportCsv, SpcStormReportShapeError } from '../../src/utils/stormReports.js';

const FIXTURE = readFileSync('tests/fixtures/spc-reports-250402-filtered.csv', 'utf8');

const SPELLINGS = ['F-Scale', 'F Scale', 'F_Scale'];
const OLDER_SPELLINGS = ['F-Scale', 'F Scale'];

const head = (magnitude: string): string => `Time,${magnitude},Location,County,State,Lat,Lon,Comments`;
const W_HEAD = head('Speed');
const H_HEAD = head('Size');

const TORNADO_ROW = '1300,EF1,Alpha,A,KS,38.0,-95.0,tor';
const WIND_ROW = '1310,58,Beta,B,KS,38.1,-95.1,wind';
const HAIL_ROW = '1320,175,Gamma,C,KS,38.2,-95.2,hail';

function fileWith(tornadoColumn: string): string {
  return [head(tornadoColumn), TORNADO_ROW, W_HEAD, WIND_ROW, H_HEAD, HAIL_ROW].join('\n') + '\n';
}

const EXPECTED = {
  reports: [
    {
      kind: 'tornado', hhmm: '1300', magnitude: 'EF1', location: 'Alpha', county: 'A', state: 'KS',
      lat: 38.0, lon: -95.0, comments: 'tor',
    },
    {
      kind: 'wind', hhmm: '1310', magnitude: '58', location: 'Beta', county: 'B', state: 'KS',
      lat: 38.1, lon: -95.1, comments: 'wind',
    },
    {
      kind: 'hail', hhmm: '1320', magnitude: '175', location: 'Gamma', county: 'C', state: 'KS',
      lat: 38.2, lon: -95.2, comments: 'hail',
    },
  ],
  trimmed: false,
  skippedRows: 0,
};

describe('parseStormReportCsv: spellings of the tornado column', () => {
  it.each(SPELLINGS)('reads a file whose tornado column is "%s"', (spelling) => {
    expect(parseStormReportCsv(fileWith(spelling))).toEqual(EXPECTED);
  });

  it.each(OLDER_SPELLINGS)('reads the fixture renamed to "%s" as it reads the fixture', (spelling) => {
    const renamed = FIXTURE.replace('Time,F_Scale,', `Time,${spelling},`);
    expect(renamed).not.toBe(FIXTURE);
    expect(renamed).not.toContain('F_Scale');
    expect(parseStormReportCsv(renamed)).toEqual(parseStormReportCsv(FIXTURE));
  });

  it.each(['Fscale', 'f_scale', 'F-scale', 'F  Scale', 'F.Scale', 'EF_Scale', 'constructor', '__proto__'])(
    'refuses a tornado column named "%s"',
    (spelling) => {
      expect(() => parseStormReportCsv(fileWith(spelling))).toThrow(SpcStormReportShapeError);
    }
  );

  it.each([
    ['F_Scale', 'F-Scale'],
    ['F-Scale', 'F Scale'],
    ['F-Scale', 'F-Scale'],
  ])('refuses two tornado sections, "%s" and "%s"', (first, second) => {
    const body = [head(first), TORNADO_ROW, W_HEAD, WIND_ROW, H_HEAD, HAIL_ROW, head(second), TORNADO_ROW].join('\n');
    expect(() => parseStormReportCsv(body)).toThrow(SpcStormReportShapeError);
  });
});
