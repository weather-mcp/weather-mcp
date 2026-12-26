import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CENSUS_GEOGRAPHIES_MAX_RESPONSE_BYTES,
  USDM_MAX_RESPONSE_BYTES,
  USDM_MAX_ROWS,
  USDM_STALE_DAYS,
  USDM_TREND_DAYS,
  USDM_WINDOW_DAYS,
  formatDroughtLine,
  parseCensusCountyFips,
  parseUsdmCountyRows,
  summarizeDrought,
  usdmQueryDates
} from '../../src/utils/droughtMonitor.js';
import type { DroughtSummary } from '../../src/utils/droughtMonitor.js';
import type { UsdmCountyRow } from '../../src/types/usdm.js';

function fixture(name: string): string {
  return readFileSync(join(__dirname, '..', 'fixtures', name), 'utf8');
}

const HEAD = '\u{1F3DC}\uFE0F **Drought (US Drought Monitor, map of 2026-11-24):** Test County, TS — ';
const D1D4 = 'D1–D4';

interface RowSpec {
  mapDate: string;
  d0: number | null;
  d1: number | null;
  d2: number | null;
  d3: number | null;
  d4: number | null;
  county: string | null;
  state: string | null;
}

function row(spec: RowSpec): UsdmCountyRow {
  return {
    mapDate: spec.mapDate,
    fips: '99999',
    county: spec.county,
    state: spec.state,
    none: null,
    d0: spec.d0,
    d1: spec.d1,
    d2: spec.d2,
    d3: spec.d3,
    d4: spec.d4,
    statisticFormatID: 1
  };
}

function cum(mapDate: string, d0: number, d1: number, d2: number, d3: number, d4: number): UsdmCountyRow {
  return row({ mapDate, d0, d1, d2, d3, d4, county: 'Test County', state: 'TS' });
}

const NOW = Date.UTC(2026, 10, 26); // 2026-11-26, two days after the 2026-11-24 map

function line(rows: UsdmCountyRow[], nowMs: number = NOW): string {
  const summary = summarizeDrought(rows, nowMs);
  if (summary === null || summary === 'stale') {
    throw new Error('expected a summary');
  }
  return formatDroughtLine(summary);
}

describe('exported threshold constants (literal pins, G160)', () => {
  it('pins every constant to the settled literal', () => {
    expect(USDM_MAX_ROWS).toBe(16);
    expect(USDM_WINDOW_DAYS).toBe(35);
    expect(USDM_TREND_DAYS).toBe(28);
    expect(USDM_STALE_DAYS).toBe(14);
    expect(USDM_MAX_RESPONSE_BYTES).toBe(65536);
    expect(CENSUS_GEOGRAPHIES_MAX_RESPONSE_BYTES).toBe(65536);
  });
});

describe('usdmQueryDates', () => {
  it('gives today and today minus 35 days as M/D/YYYY, plus ISO today', () => {
    expect(usdmQueryDates(Date.UTC(2026, 10, 30, 12, 0, 0))).toEqual({
      startdate: '10/26/2026',
      enddate: '11/30/2026',
      enddateIso: '2026-11-30'
    });
  });

  it('crosses a year boundary without zero padding', () => {
    expect(usdmQueryDates(Date.UTC(2027, 0, 3, 0, 0, 0))).toEqual({
      startdate: '11/29/2026',
      enddate: '1/3/2027',
      enddateIso: '2027-01-03'
    });
  });

  it('reads UTC, not the process time zone (G162)', () => {
    const before = process.env.TZ;
    process.env.TZ = 'Pacific/Auckland';
    try {
      // 23:30 UTC on 11-30 is already 12-01 in Auckland.
      expect(usdmQueryDates(Date.UTC(2026, 10, 30, 23, 30, 0))).toEqual({
        startdate: '10/26/2026',
        enddate: '11/30/2026',
        enddateIso: '2026-11-30'
      });
    } finally {
      if (before === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = before;
      }
    }
  });
});

describe('parseCensusCountyFips', () => {
  it('reads Chicago, San Juan and Toronto from the live fixtures', () => {
    expect(parseCensusCountyFips(fixture('census-geographies-chicago.json'))).toBe('17031');
    expect(parseCensusCountyFips(fixture('census-geographies-sanjuan.json'))).toBe('72127');
    expect(parseCensusCountyFips(fixture('census-geographies-toronto.json'))).toBeNull();
  });

  it('returns null for an empty Counties list', () => {
    expect(parseCensusCountyFips('{"result":{"geographies":{"Counties":[]}}}')).toBeNull();
  });

  it('takes the first GEOID that is five digits', () => {
    const body = '{"result":{"geographies":{"Counties":[{"GEOID":"1703"},{"GEOID":"17031"}]}}}';
    expect(parseCensusCountyFips(body)).toBe('17031');
  });

  it('throws on a missing geographies, non-JSON, empty and a bad GEOID', () => {
    expect(() => parseCensusCountyFips('{"result":{}}')).toThrow('Census county lookup answer had an unexpected shape');
    expect(() => parseCensusCountyFips('not json')).toThrow('Census county lookup answer was not JSON');
    expect(() => parseCensusCountyFips('')).toThrow('Census county lookup answer was empty');
    expect(() =>
      parseCensusCountyFips('{"result":{"geographies":{"Counties":[{"GEOID":"1703"}]}}}')
    ).toThrow('Census county lookup answer had an unexpected shape');
    expect(() =>
      parseCensusCountyFips('{"result":{"geographies":{"Counties":[{"GEOID":17031}]}}}')
    ).toThrow('Census county lookup answer had an unexpected shape');
  });

  it('takes the body alone and never branches on a content type', () => {
    expect(parseCensusCountyFips.length).toBe(1);
    expect(parseUsdmCountyRows.length).toBe(1);
  });
});

describe('parseUsdmCountyRows', () => {
  it('parses the live Cook County fixture (JSON numbers, labelled text/csv upstream)', () => {
    const rows = parseUsdmCountyRows(fixture('usdm-county-17031.json'));
    expect(rows).toHaveLength(6);
    expect(rows[0]?.mapDate).toBe('2026-11-24T00:00:00');
    expect(rows[0]?.d1).toBe(43.67);
  });

  it('returns [] for an empty array', () => {
    expect(parseUsdmCountyRows('[]')).toEqual([]);
  });

  it('accepts 0 as a real percentage (G56)', () => {
    const body = JSON.stringify([cum('2026-11-24T00:00:00', 0, 0, 0, 0, 0)]);
    expect(parseUsdmCountyRows(body)).toHaveLength(1);
  });

  it('accepts exactly 16 rows and refuses 17, never trimming', () => {
    const one = cum('2026-11-24T00:00:00', 10, 5, 2, 1, 0);
    expect(parseUsdmCountyRows(JSON.stringify(Array.from({ length: 16 }, () => one)))).toHaveLength(16);
    expect(() => parseUsdmCountyRows(JSON.stringify(Array.from({ length: 17 }, () => one)))).toThrow(
      'US Drought Monitor answer held more than 16 rows'
    );
  });

  it('refuses a categorical-shaped row (d0 below d1)', () => {
    const body = JSON.stringify([cum('2026-11-24T00:00:00', 53.91, 43.67, 0, 0, 0), cum('2026-11-17T00:00:00', 10, 20, 0, 0, 0)]);
    expect(() => parseUsdmCountyRows(body)).toThrow('US Drought Monitor answer had an unexpected shape');
  });

  it('refuses a null field, an out-of-range value and a missing county', () => {
    const shape = 'US Drought Monitor answer had an unexpected shape';
    const base = { mapDate: '2026-11-24T00:00:00', d0: 50, d1: 40, d2: 30, d3: 20, d4: 10, county: 'Test County', state: 'TS' };
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...base, d1: null })]))).toThrow(shape);
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...base, d0: 101 })]))).toThrow(shape);
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...base, d3: -1 })]))).toThrow(shape);
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...base, county: null })]))).toThrow(shape);
    // Whitespace-only county or state is empty (diff review CDX-MINOR-1).
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...base, county: '   ' })]))).toThrow(shape);
    expect(() => parseUsdmCountyRows(JSON.stringify([{ ...row(base), state: ' \t ' }]))).toThrow(shape);
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...base, state: '' })]))).toThrow(shape);
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...base, county: 'x'.repeat(81) })]))).toThrow(shape);
    expect(parseUsdmCountyRows(JSON.stringify([row({ ...base, county: 'x'.repeat(80) })]))).toHaveLength(1);
  });

  it('refuses numeric strings and a mapDate not in the observed format', () => {
    const shape = 'US Drought Monitor answer had an unexpected shape';
    const ok = { mapDate: '2026-11-24T00:00:00', d0: 50, d1: 40, d2: 30, d3: 20, d4: 10, county: 'Test County', state: 'TS' };
    const asString = '[{"mapDate":"2026-11-24T00:00:00","county":"Test County","state":"TS","d0":"50","d1":40,"d2":30,"d3":20,"d4":10}]';
    expect(() => parseUsdmCountyRows(asString)).toThrow(shape);
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...ok, mapDate: '2026-11-24' })]))).toThrow(shape);
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...ok, mapDate: '11/24/2026' })]))).toThrow(shape);
    expect(() => parseUsdmCountyRows(JSON.stringify([row({ ...ok, mapDate: '2026-02-30T00:00:00' })]))).toThrow(shape);
  });

  it('refuses a non-array, non-JSON and an empty body (G111)', () => {
    expect(() => parseUsdmCountyRows('{"d0":1}')).toThrow('US Drought Monitor answer had an unexpected shape');
    expect(() => parseUsdmCountyRows('MapDate,FIPS\n20261124,09110')).toThrow('US Drought Monitor answer was not JSON');
    expect(() => parseUsdmCountyRows('')).toThrow('US Drought Monitor answer was empty');
  });
});

describe('summarizeDrought and formatDroughtLine', () => {
  it('pins the whole line for the live Cook County fixture', () => {
    const rows = parseUsdmCountyRows(fixture('usdm-county-17031.json'));
    const now = Date.UTC(2026, 10, 26);
    expect(line(rows, now)).toBe(
      '\u{1F3DC}\uFE0F **Drought (US Drought Monitor, map of 2026-11-24):** Cook County, IL — 44% of the county in D1 Moderate Drought, 98% at least abnormally dry (D0). Drought area (D1–D4) up from 0% four weeks earlier.'
    );
  });

  it('keeps the map date in UTC under a far-east time zone (G162)', () => {
    const rows = parseUsdmCountyRows(fixture('usdm-county-17031.json'));
    const before = process.env.TZ;
    process.env.TZ = 'Pacific/Auckland';
    try {
      const summary = summarizeDrought(rows, Date.UTC(2026, 10, 26));
      expect(summary).not.toBe('stale');
      expect(summary).not.toBeNull();
      expect((summary as DroughtSummary).mapDate).toBe('2026-11-24');
      expect((summary as DroughtSummary).thenShown1).toBe(0);
    } finally {
      if (before === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = before;
      }
    }
  });

  it('returns null for no rows', () => {
    expect(summarizeDrought([], NOW)).toBeNull();
  });

  it('names the worst categorical level, one level per row, with distinct values', () => {
    expect(line([cum('2026-11-24T00:00:00', 60, 30, 12, 3, 0)])).toBe(
      `${HEAD}3% of the county in D3 Extreme Drought, 9% in D2 Severe Drought, 18% in D1 Moderate Drought, 60% at least abnormally dry (D0).`
    );
    expect(line([cum('2026-11-24T00:00:00', 61, 31, 13, 5, 2)])).toBe(
      `${HEAD}2% of the county in D4 Exceptional Drought, 3% in D3 Extreme Drought, 8% in D2 Severe Drought, 18% in D1 Moderate Drought, 61% at least abnormally dry (D0).`
    );
    expect(line([cum('2026-11-24T00:00:00', 62, 32, 14, 0, 0)])).toBe(
      `${HEAD}14% of the county in D2 Severe Drought, 18% in D1 Moderate Drought, 62% at least abnormally dry (D0).`
    );
    expect(line([cum('2026-11-24T00:00:00', 63, 33, 0, 0, 0)])).toBe(
      `${HEAD}33% of the county in D1 Moderate Drought, 63% at least abnormally dry (D0).`
    );
  });

  it('rev 2 regression: a sub-1% worse sliver never headlines the line', () => {
    expect(line([cum('2026-11-24T00:00:00', 20, 5, 0.6, 0.4, 0)])).toBe(
      `${HEAD}4% of the county in D1 Moderate Drought, 20% at least abnormally dry (D0).`
    );
  });

  it('seam: a cumulative D2 of 0.4 leaves D1 the worst', () => {
    expect(line([cum('2026-11-24T00:00:00', 50, 20, 0.4, 0, 0)])).toBe(
      `${HEAD}20% of the county in D1 Moderate Drought, 50% at least abnormally dry (D0).`
    );
  });

  it('seam: a cumulative D2 of 0.5 follows displayValue rounding', () => {
    expect(line([cum('2026-11-24T00:00:00', 50, 20, 0.5, 0, 0)])).toBe(
      `${HEAD}1% of the county in D2 Severe Drought, 20% in D1 Moderate Drought, 50% at least abnormally dry (D0).`
    );
  });

  it('drought spread thin: D1 and D2 slivers that sum to 1% (rev 2)', () => {
    expect(line([cum('2026-11-24T00:00:00', 10, 0.8, 0.4, 0, 0)])).toBe(
      `${HEAD}1% of the county in drought (${D1D4}), 10% at least abnormally dry (D0).`
    );
  });

  it('abnormally dry only', () => {
    expect(line([cum('2026-11-24T00:00:00', 35.2, 0.4, 0, 0, 0)])).toBe(
      `${HEAD}35% of the county abnormally dry (D0), none in drought.`
    );
  });

  it('neither dry nor in drought', () => {
    expect(line([cum('2026-11-24T00:00:00', 0.4, 0, 0, 0, 0)])).toBe(
      `${HEAD}no drought or abnormal dryness in the county.`
    );
    expect(line([cum('2026-11-24T00:00:00', 0, 0, 0, 0, 0)])).toBe(
      `${HEAD}no drought or abnormal dryness in the county.`
    );
  });

  it('picks the newest row when rows arrive oldest-first', () => {
    const rows = [
      cum('2026-10-27T00:00:00', 5, 1, 0, 0, 0),
      cum('2026-11-10T00:00:00', 40, 20, 10, 0, 0),
      cum('2026-11-24T00:00:00', 60, 30, 12, 3, 0)
    ];
    expect(line(rows)).toBe(
      `${HEAD}3% of the county in D3 Extreme Drought, 9% in D2 Severe Drought, 18% in D1 Moderate Drought, 60% at least abnormally dry (D0). Drought area (${D1D4}) up from 1% four weeks earlier.`
    );
  });

  it('trend compares with the map exactly 28 days earlier, not the oldest', () => {
    const rows = [
      cum('2026-11-24T00:00:00', 60, 30, 12, 3, 0),
      cum('2026-11-10T00:00:00', 50, 25, 0, 0, 0),
      cum('2026-10-27T00:00:00', 40, 8, 0, 0, 0),
      cum('2026-10-20T00:00:00', 30, 2, 0, 0, 0)
    ];
    expect(line(rows)).toBe(
      `${HEAD}3% of the county in D3 Extreme Drought, 9% in D2 Severe Drought, 18% in D1 Moderate Drought, 60% at least abnormally dry (D0). Drought area (${D1D4}) up from 8% four weeks earlier.`
    );
  });

  it('trend: down, unchanged (by display value), and both zero', () => {
    expect(line([cum('2026-11-24T00:00:00', 60, 30, 12, 3, 0), cum('2026-10-27T00:00:00', 70, 45, 0, 0, 0)])).toBe(
      `${HEAD}3% of the county in D3 Extreme Drought, 9% in D2 Severe Drought, 18% in D1 Moderate Drought, 60% at least abnormally dry (D0). Drought area (${D1D4}) down from 45% four weeks earlier.`
    );
    expect(line([cum('2026-11-24T00:00:00', 60, 30.2, 12, 3, 0), cum('2026-10-27T00:00:00', 70, 29.8, 0, 0, 0)])).toBe(
      `${HEAD}3% of the county in D3 Extreme Drought, 9% in D2 Severe Drought, 18% in D1 Moderate Drought, 60% at least abnormally dry (D0). Drought area (${D1D4}) unchanged from four weeks earlier.`
    );
    expect(line([cum('2026-11-24T00:00:00', 35.2, 0.4, 0, 0, 0), cum('2026-10-27T00:00:00', 20, 0.3, 0, 0, 0)])).toBe(
      `${HEAD}35% of the county abnormally dry (D0), none in drought.`
    );
    expect(line([cum('2026-11-24T00:00:00', 35.2, 0.4, 0, 0, 0), cum('2026-10-27T00:00:00', 20, 7, 0, 0, 0)])).toBe(
      `${HEAD}35% of the county abnormally dry (D0), none in drought. Drought area (${D1D4}) down from 7% four weeks earlier.`
    );
  });

  it('trend only at exactly 28 days: 27 and 29 give none (both sides)', () => {
    const newest = cum('2026-11-24T00:00:00', 60, 30, 12, 3, 0);
    const base = `${HEAD}3% of the county in D3 Extreme Drought, 9% in D2 Severe Drought, 18% in D1 Moderate Drought, 60% at least abnormally dry (D0).`;
    expect(line([newest, cum('2026-10-28T00:00:00', 70, 45, 0, 0, 0)])).toBe(base);
    expect(line([newest, cum('2026-10-26T00:00:00', 70, 45, 0, 0, 0)])).toBe(base);
    expect(line([newest, cum('2026-10-27T00:00:00', 70, 45, 0, 0, 0)])).toBe(
      `${base} Drought area (${D1D4}) down from 45% four weeks earlier.`
    );
  });

  it('staleness: 14 days old is a summary, 15 days old is stale', () => {
    const rows = [cum('2026-11-24T00:00:00', 60, 30, 12, 3, 0)];
    const map = Date.UTC(2026, 10, 24);
    expect(summarizeDrought(rows, map + 14 * 86_400_000)).not.toBe('stale');
    expect(summarizeDrought(rows, map + 15 * 86_400_000)).toBe('stale');
    expect(summarizeDrought(rows, map + 14 * 86_400_000)).not.toBeNull();
  });

  it('staleness reads the newest row, not the first', () => {
    const rows = [cum('2026-11-03T00:00:00', 5, 1, 0, 0, 0), cum('2026-11-24T00:00:00', 60, 30, 12, 3, 0)];
    expect(summarizeDrought(rows, Date.UTC(2026, 10, 26))).not.toBe('stale');
  });

  it('throws a fixed error when handed a row that fails the shape contract', () => {
    expect(() => summarizeDrought([cum('2026-11-24T00:00:00', 10, 20, 0, 0, 0)], NOW)).toThrow(
      'US Drought Monitor answer had an unexpected shape'
    );
  });

  it('carries the place verbatim from USDM', () => {
    const summary = summarizeDrought([cum('2026-11-24T00:00:00', 60, 30, 12, 3, 0)], NOW);
    expect((summary as DroughtSummary).place).toBe('Test County, TS');
  });

  it('names each milder category that reaches 1%, worst first', () => {
    expect(line([cum('2026-11-24T00:00:00', 100, 100, 100, 96, 1)])).toBe(
      `${HEAD}1% of the county in D4 Exceptional Drought, 95% in D3 Extreme Drought, 4% in D2 Severe Drought, 100% at least abnormally dry (D0).`
    );
    // A milder category at exactly 1%.
    expect(line([cum('2026-11-24T00:00:00', 100, 100, 99, 0, 0)])).toBe(
      `${HEAD}99% of the county in D2 Severe Drought, 1% in D1 Moderate Drought, 100% at least abnormally dry (D0).`
    );
    // Exact halves round up, whatever the binary subtraction leaves.
    expect(line([cum('2026-11-24T00:00:00', 10, 2.40, 1.90, 1.40, 0.90)])).toBe(
      `${HEAD}1% of the county in D4 Exceptional Drought, 1% in D3 Extreme Drought, 1% in D2 Severe Drought, 1% in D1 Moderate Drought, 10% at least abnormally dry (D0).`
    );
    expect(line([cum('2026-11-24T00:00:00', 10, 2.51, 1.01, 0, 0)])).toBe(
      `${HEAD}1% of the county in D2 Severe Drought, 2% in D1 Moderate Drought, 10% at least abnormally dry (D0).`
    );
    expect(line([cum('2026-11-24T00:00:00', 10, 2.50, 1.00, 0, 0)])).toBe(
      `${HEAD}1% of the county in D2 Severe Drought, 2% in D1 Moderate Drought, 10% at least abnormally dry (D0).`
    );
  });

  it('has no milder list for one category', () => {
    const rows = [cum('2026-11-24T00:00:00', 98, 44, 0, 0, 0)];
    expect(line(rows)).toBe(`${HEAD}44% of the county in D1 Moderate Drought, 98% at least abnormally dry (D0).`);
    expect(summarizeDrought(rows, NOW)).not.toHaveProperty('milder');
  });

  it('leaves out a category below 1% between two that reach it', () => {
    expect(line([cum('2026-11-24T00:00:00', 60, 30, 10.3, 10, 0)])).toBe(
      `${HEAD}10% of the county in D3 Extreme Drought, 20% in D1 Moderate Drought, 60% at least abnormally dry (D0).`
    );
    // Both sides of the half: 0.49 is left out, 0.51 is named.
    expect(line([cum('2026-11-24T00:00:00', 60, 10.49, 10, 0, 0)])).toBe(
      `${HEAD}10% of the county in D2 Severe Drought, 60% at least abnormally dry (D0).`
    );
    expect(line([cum('2026-11-24T00:00:00', 60, 10.51, 10, 0, 0)])).toBe(
      `${HEAD}10% of the county in D2 Severe Drought, 1% in D1 Moderate Drought, 60% at least abnormally dry (D0).`
    );
  });

  it('gives the total and no milder list when no category reaches 1%', () => {
    const rows = [cum('2026-11-24T00:00:00', 10, 0.8, 0.4, 0, 0)];
    expect(line(rows)).toBe(`${HEAD}1% of the county in drought (${D1D4}), 10% at least abnormally dry (D0).`);
    expect(summarizeDrought(rows, NOW)).toMatchObject({ worst: null });
    expect(summarizeDrought(rows, NOW)).not.toHaveProperty('milder');
  });
});
