import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CPC_OUTLOOK_MAX_FEATURES,
  CPC_OUTLOOK_WINDOWS,
  CPC_OUTLOOK_VARIABLES,
  cpcOutlookQueryParams,
  isInCpcDomain,
  isInCpcEastAleutians,
  parseCpcOutlookLayer,
  roundCpcCoordinate,
} from '../../src/utils/cpcOutlook.js';

function fixture(name: string): unknown {
  const url = new URL(`../fixtures/cpc-outlook/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), 'utf8'));
}

const DAY = 86_400_000;
const ISSUED = 1796342400000; // 2026-12-04 00:00Z
const START = 1796860800000; // 2026-12-10
const END = 1797206400000; // 2026-12-14

function feature(over: Record<string, unknown> = {}): { attributes: Record<string, unknown> } {
  return {
    attributes: {
      fcst_date: ISSUED,
      start_date: START,
      end_date: END,
      prob: 50,
      cat: 'Above',
      ...over,
    },
  };
}

function body(...features: unknown[]): unknown {
  return { features };
}

describe('parseCpcOutlookLayer on captured live bodies', () => {
  it.each([
    ['6-10-temperature-39N95W', 'Above', 50, START, END],
    ['6-10-precipitation-39N95W', 'Normal', 36, START, END],
    ['8-14-temperature-39N95W', 'Above', 40, 1797033600000, 1797552000000],
    ['8-14-precipitation-39N95W', 'Above', 33, 1797033600000, 1797552000000],
  ])('%s', (name, cat, prob, startMs, endMs) => {
    expect(parseCpcOutlookLayer(fixture(name))).toEqual({
      kind: 'category',
      cat,
      prob,
      startMs,
      endMs,
      issuedMs: ISSUED,
    });
  });

  it.each(['london-empty', 'live-attu', 'live-sanjuan', 'live-toronto'])('%s is an honest empty', (name) => {
    expect(parseCpcOutlookLayer(fixture(name))).toEqual({ kind: 'empty' });
  });

  it.each([
    ['live-adak', 'Below', 50],
    ['live-lihue', 'Above', 40],
    ['live-keywest', 'Above', 70],
  ])('%s parses', (name, cat, prob) => {
    expect(parseCpcOutlookLayer(fixture(name))).toMatchObject({ kind: 'category', cat, prob });
  });

  it('refuses the ArcGIS error body (HTTP 200, no features)', () => {
    expect(() => parseCpcOutlookLayer(fixture('live-error'))).toThrow('Malformed CPC outlook response');
  });
});

describe('parseCpcOutlookLayer envelope', () => {
  it.each([
    ['a non-object body', 'oops'],
    ['null', null],
    ['an array', []],
    ['no features', {}],
    ['a non-array features', { features: {} }],
    ['an error key beside features', { features: [], error: { code: 400 } }],
  ])('throws on %s', (_n, b) => {
    expect(() => parseCpcOutlookLayer(b)).toThrow('Malformed CPC outlook response');
  });

  it.each([
    ['empty', { features: [], exceededTransferLimit: true }],
    ['non-empty', { features: [feature()], exceededTransferLimit: true }],
  ])('refuses a transfer-limited answer, %s (codex-B3, G8)', (_n, b) => {
    expect(() => parseCpcOutlookLayer(b)).toThrow('Malformed CPC outlook response');
  });

  it('control: exceededTransferLimit false is read as the answer', () => {
    expect(parseCpcOutlookLayer({ features: [], exceededTransferLimit: false })).toEqual({ kind: 'empty' });
    expect(parseCpcOutlookLayer({ features: [feature()], exceededTransferLimit: false })).toMatchObject({ kind: 'category' });
  });

  it('refuses rather than trims a body over the feature cap (G8)', () => {
    const ok = Array.from({ length: CPC_OUTLOOK_MAX_FEATURES }, () => feature());
    expect(parseCpcOutlookLayer(body(...ok))).toMatchObject({ kind: 'category' });
    expect(() => parseCpcOutlookLayer(body(...ok, feature({ prob: 90 })))).toThrow(
      'Malformed CPC outlook response'
    );
  });
});

describe('parseCpcOutlookLayer feature choice (G13)', () => {
  it('takes the higher prob even when it comes second', () => {
    const r = parseCpcOutlookLayer(body(feature({ prob: 40, cat: 'Below' }), feature({ prob: 60, cat: 'Normal' })));
    expect(r).toMatchObject({ cat: 'Normal', prob: 60 });
  });

  it('takes the higher prob when it comes first', () => {
    const r = parseCpcOutlookLayer(body(feature({ prob: 60, cat: 'Normal' }), feature({ prob: 40, cat: 'Below' })));
    expect(r).toMatchObject({ cat: 'Normal', prob: 60 });
  });

  it('keeps the first on an exact tie, Above before Below', () => {
    const r = parseCpcOutlookLayer(body(feature({ prob: 45, cat: 'Above' }), feature({ prob: 45, cat: 'Below' })));
    expect(r).toMatchObject({ cat: 'Above' });
    const r2 = parseCpcOutlookLayer(body(feature({ prob: 45, cat: 'Below' }), feature({ prob: 45, cat: 'Above' })));
    expect(r2).toMatchObject({ cat: 'Below' });
  });

  it('skips an unusable higher-prob feature', () => {
    const r = parseCpcOutlookLayer(body(feature({ prob: 40 }), feature({ prob: 90, cat: 'EC' })));
    expect(r).toMatchObject({ cat: 'Above', prob: 40 });
  });
});

describe('parseCpcOutlookLayer unusable features', () => {
  const unusable: [string, Record<string, unknown>][] = [
    ['cat EC', { cat: 'EC' }],
    ['cat lower case', { cat: 'above' }],
    ['cat missing', { cat: undefined }],
    ['prob 20', { prob: 20 }],
    ['prob NaN', { prob: NaN }],
    ['prob Infinity', { prob: Infinity }],
    ['prob string', { prob: '50' }],
    ['prob null', { prob: null }],
    ['prob 100.5 (displays 101)', { prob: 100.5 }],
    ['end_date missing', { end_date: undefined }],
    ['start_date string', { start_date: '1796860800000' }],
    ['fcst_date null', { fcst_date: null }],
    ['start after end', { start_date: END + DAY }],
    // Finite, but past what `new Date()` can represent (codex-B2).
    ['end_date 8640000000000001', { end_date: 8640000000000001 }],
    ['start_date -8640000000000001', { start_date: -8640000000000001 }],
    ['fcst_date 8640000000000001', { fcst_date: 8640000000000001 }],
    ['fcst_date 1e300', { fcst_date: 1e300 }],
  ];

  it.each(unusable)('%s is unusable, and a body of only that throws', (_n, over) => {
    expect(() => parseCpcOutlookLayer(body(feature(over)))).toThrow('Unusable CPC outlook response');
  });

  it.each([null, 'x', 3, [], {}, { attributes: 'x' }, { attributes: null }])(
    'a feature shaped %j is unusable',
    (f) => {
      expect(() => parseCpcOutlookLayer(body(f))).toThrow('Unusable CPC outlook response');
    }
  );

  it('a usable feature beside unusable ones still answers', () => {
    expect(parseCpcOutlookLayer(body(feature({ cat: 'EC' }), null, feature({ prob: 36, cat: 'Normal' })))).toMatchObject({
      cat: 'Normal',
      prob: 36,
    });
  });

  it('judges prob on the display value: 32.49 no, 32.5 yes, 32.51 yes (G69)', () => {
    expect(() => parseCpcOutlookLayer(body(feature({ prob: 32.49 })))).toThrow('Unusable CPC outlook response');
    expect(parseCpcOutlookLayer(body(feature({ prob: 32.5 })))).toMatchObject({ prob: 32.5 });
    expect(parseCpcOutlookLayer(body(feature({ prob: 32.6 })))).toMatchObject({ prob: 32.6 });
    expect(() => parseCpcOutlookLayer(body(feature({ prob: 32.4 })))).toThrow('Unusable CPC outlook response');
  });

  it('accepts 33, 100 and 100.4 (displays 100)', () => {
    expect(parseCpcOutlookLayer(body(feature({ prob: 33 })))).toMatchObject({ prob: 33 });
    expect(parseCpcOutlookLayer(body(feature({ prob: 100 })))).toMatchObject({ prob: 100 });
    expect(parseCpcOutlookLayer(body(feature({ prob: 100.4 })))).toMatchObject({ prob: 100.4 });
  });

  it('accepts the last representable instant, 8640000000000000 (boundary, codex-B2)', () => {
    expect(parseCpcOutlookLayer(body(feature({ end_date: 8640000000000000 })))).toMatchObject({ endMs: 8640000000000000 });
    expect(parseCpcOutlookLayer(body(feature({ fcst_date: -8640000000000000 })))).toMatchObject({
      issuedMs: -8640000000000000,
    });
  });

  it('accepts start equal to end', () => {
    expect(parseCpcOutlookLayer(body(feature({ end_date: START })))).toMatchObject({ startMs: START, endMs: START });
  });
});

describe('isInCpcDomain', () => {
  it.each([
    ['Kansas City', 39.1, -94.58],
    ['Anchorage', 61.22, -149.9],
    ['Honolulu', 21.31, -157.86],
    ['Lihue', 21.98, -159.37],
    ['Key West', 24.55, -81.78],
    ['Adak', 51.88, -176.66],
    ['Attu', 52.93, 173.18],
    ['Utqiagvik', 71.29, -156.79],
    ['Northwest Angle', 49.38, -95.15],
    ['Cape Alava', 48.17, -124.73],
    ['West Quoddy', 44.82, -66.95],
    ['Ka Lae', 18.91, -155.68],
  ])('%s is in', (_n, lat, lon) => {
    expect(isInCpcDomain(lat, lon)).toBe(true);
  });

  it.each([
    ['San Juan', 18.47, -66.11],
    ['Guam', 13.44, 144.79],
    ['London', 51.5, -0.12],
    ['Mexico City', 19.43, -99.13],
    ['Vancouver Island north', 50.5, -127.0],
    ['Havana', 23.13, -82.38],
    ['Pago Pago', -14.28, -170.7],
    ['Petropavlovsk', 53.04, 158.65],
    ['NaN', NaN, -95],
    ['Infinity', 39, Infinity],
  ])('%s is out', (_n, lat, lon) => {
    expect(isInCpcDomain(lat, lon)).toBe(false);
  });

  it('holds the box edges (inclusive) and one step outside', () => {
    expect(isInCpcDomain(24.4, -100)).toBe(true);
    expect(isInCpcDomain(24.39, -100)).toBe(false);
    expect(isInCpcDomain(49.5, -100)).toBe(true);
    expect(isInCpcDomain(49.51, -100)).toBe(false);
    expect(isInCpcDomain(40, -125.0)).toBe(true);
    expect(isInCpcDomain(40, -125.01)).toBe(false);
    expect(isInCpcDomain(40, -66.9)).toBe(true);
    expect(isInCpcDomain(40, -66.89)).toBe(false);
    expect(isInCpcDomain(71.5, -150)).toBe(true);
    expect(isInCpcDomain(71.51, -150)).toBe(false);
    expect(isInCpcDomain(60, -129.9)).toBe(true);
    expect(isInCpcDomain(60, -129.89)).toBe(false);
    expect(isInCpcDomain(21, -160.6)).toBe(true);
    expect(isInCpcDomain(21, -160.61)).toBe(false);
    expect(isInCpcDomain(18.9, -157)).toBe(true);
    expect(isInCpcDomain(18.89, -157)).toBe(false);
  });

  it('holds both spellings of the date line (G205)', () => {
    expect(isInCpcDomain(52, 180)).toBe(true);
    expect(isInCpcDomain(52, -180)).toBe(true);
    expect(isInCpcDomain(52, 179.99)).toBe(true);
    expect(isInCpcDomain(52, -179.99)).toBe(true);
    // Outside the Aleutian latitude band on either spelling.
    expect(isInCpcDomain(50, 180)).toBe(false);
    expect(isInCpcDomain(50, -180)).toBe(false);
    expect(isInCpcDomain(53.2, 180)).toBe(false);
    // East box edges.
    expect(isInCpcDomain(52, 172.0)).toBe(true);
    expect(isInCpcDomain(52, 171.99)).toBe(false);
    expect(isInCpcDomain(53.1, 175)).toBe(true);
    expect(isInCpcDomain(53.11, 175)).toBe(false);
  });
});

describe('isInCpcEastAleutians (codex-M5)', () => {
  it('holds Attu, the east box edges and both spellings of 180', () => {
    expect(isInCpcEastAleutians(52.93, 173.18)).toBe(true);
    expect(isInCpcEastAleutians(52, 172.0)).toBe(true);
    expect(isInCpcEastAleutians(52, 171.99)).toBe(false);
    expect(isInCpcEastAleutians(52, 180)).toBe(true);
    expect(isInCpcEastAleutians(52, -180)).toBe(true);
    expect(isInCpcEastAleutians(53.1, 175)).toBe(true);
    expect(isInCpcEastAleutians(53.11, 175)).toBe(false);
    expect(isInCpcEastAleutians(51.0, 175)).toBe(true);
    expect(isInCpcEastAleutians(50.99, 175)).toBe(false);
    expect(isInCpcEastAleutians(50, -180)).toBe(false);
  });

  it('leaves out the Aleutians west of 180, Alaska and the rest of the domain', () => {
    expect(isInCpcEastAleutians(52, -179.99)).toBe(false);
    expect(isInCpcEastAleutians(51.88, -176.66)).toBe(false);
    expect(isInCpcEastAleutians(61.22, -149.9)).toBe(false);
    expect(isInCpcEastAleutians(39.1, -94.58)).toBe(false);
    expect(isInCpcEastAleutians(NaN, 175)).toBe(false);
    expect(isInCpcEastAleutians(52, Infinity)).toBe(false);
  });
});

describe('request parameters', () => {
  it('rounds to 2 dp, longitude first, and names every ArcGIS argument', () => {
    expect(cpcOutlookQueryParams(39.12345, -94.98765)).toEqual({
      geometry: '-94.99,39.12',
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'fcst_date,start_date,end_date,prob,cat',
      returnGeometry: 'false',
      f: 'json',
    });
  });

  it('never prints a negative zero', () => {
    expect(roundCpcCoordinate(-0.004)).toBe('0.00');
    expect(roundCpcCoordinate(-0.006)).toBe('-0.01');
    expect(cpcOutlookQueryParams(-0.001, 0).geometry).toBe('0.00,0.00');
  });

  it('refuses a non-finite coordinate', () => {
    expect(() => cpcOutlookQueryParams(NaN, 0)).toThrow('Invalid CPC outlook coordinate');
    expect(() => cpcOutlookQueryParams(0, Infinity)).toThrow('Invalid CPC outlook coordinate');
  });

  it('names the live services and layers', () => {
    expect(CPC_OUTLOOK_WINDOWS.map((w) => [w.id, w.service])).toEqual([
      ['6-10', 'cpc_6_10_day_outlk'],
      ['8-14', 'cpc_8_14_day_outlk'],
    ]);
    expect(CPC_OUTLOOK_VARIABLES.map((v) => [v.id, v.layer])).toEqual([
      ['temperature', 0],
      ['precipitation', 1],
    ]);
  });
});
