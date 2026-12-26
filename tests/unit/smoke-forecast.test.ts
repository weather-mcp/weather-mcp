/**
 * The pure part of the NWS smoke forecast: sector, request and parser.
 *
 * The fixture is a real `identify` answer (Sabine Pass, Texas, 2026-12-26), as it was sent: its hours are not in
 * order of time. `BY_TIME` was read from the raw file with jq, not with the parser.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  SMOKE_MAX_PLAUSIBLE_KG_M3,
  SMOKE_MAX_RESPONSE_BYTES,
  SMOKE_MAX_VALUES,
  SMOKE_REQUEST_TIMEOUT_MS,
  SMOKE_SECTION_WAIT_MS,
  SMOKE_UNIT_FACTOR,
  SMOKE_UNUSABLE_MESSAGE,
  parseSmokeForecast,
  smokePoint,
  smokeRequestParams,
  smokeSector,
  type SmokeSector
} from '../../src/utils/smokeForecast.js';
import { isInUS } from '../../src/utils/geography.js';

const HOUR = 3_600_000;
const ISSUED = Date.parse('2026-12-26T03:00:00Z');
/** The 52 values in order of time, the first at 03:00 UTC, one an hour. */
const BY_TIME = (
  '1.1124e-09 7.964e-10 8.932e-10 8.088e-10 5.844e-10 6.158e-10 8.8944e-10 1.00352e-09 1.01024e-09 9.784e-10 ' +
  '1.03632e-09 8.7072e-10 1.0262e-09 1.2984e-09 2.396e-09 4.7728e-09 5.8768e-09 9.0336e-09 1.17808e-08 ' +
  '1.17376e-08 9.0752e-09 2.5992e-09 2.2104e-09 1.5692e-09 6.846e-10 6.518e-10 5.6416e-10 5.708e-10 4.64e-10 ' +
  '4.6576e-10 4.7952e-10 4.8896e-10 4.556e-10 4.3568e-10 4.2176e-10 4.2032e-10 4.666e-10 4.768e-10 9.664e-10 ' +
  '1.9792e-09 3.6432e-09 4.5056e-09 5.8784e-09 7.2752e-09 9.8248e-09 2.6904e-09 2.3204e-09 1.7052e-09 9.756e-10 ' +
  '9.102e-10 7.408e-10 6.9584e-10'
).split(' ');

interface Raw {
  error?: unknown;
  properties: { Values: unknown[] };
  catalogItems: { features: Array<{ attributes: Record<string, unknown> }> };
}
const raw = (): Raw =>
  JSON.parse(readFileSync(new URL('../fixtures/nws-smoke/sabine-pass.json', import.meta.url), 'utf8')) as Raw;

/** A small answer: these values, one an hour from the issue time. */
const answer = (values: unknown[]): Raw => ({
  properties: { Values: values },
  catalogItems: {
    features: values.map((_, i) => ({
      attributes: { idp_subset: 'conus', idp_issueddate: ISSUED, idp_validtime: ISSUED + i * HOUR }
    }))
  }
});

describe('an hour that is not on the hour', () => {
  const last = 51;
  it.each<[string, (body: Raw) => void]>([
    ['the last hour one second early', (body) => { body.catalogItems.features[last]!.attributes.idp_validtime = ISSUED + last * HOUR - 1000; }],
    ['the last hour one second late', (body) => { body.catalogItems.features[last]!.attributes.idp_validtime = ISSUED + last * HOUR + 1000; }],
    ['one more row, a second after an hour', (body) => {
      body.properties.Values.push('1e-7');
      body.catalogItems.features.push({ attributes: { idp_subset: 'conus', idp_issueddate: ISSUED, idp_validtime: ISSUED + 5 * HOUR + 1000 } });
    }]
  ])('%s: the answer is refused', (_name, damage) => {
    const body = answer(Array.from({ length: 52 }, () => '1e-9'));
    expect(parseSmokeForecast(body).hours).toHaveLength(52);
    damage(body);
    expect(() => parseSmokeForecast(body)).toThrow(SMOKE_UNUSABLE_MESSAGE);
  });
});

describe('constants', () => {
  it('are the settled numbers (G160)', () => {
    expect([SMOKE_REQUEST_TIMEOUT_MS, SMOKE_SECTION_WAIT_MS, SMOKE_MAX_RESPONSE_BYTES, SMOKE_MAX_VALUES]).toEqual([5000, 6000, 262144, 200]);
    expect([SMOKE_UNIT_FACTOR, SMOKE_MAX_PLAUSIBLE_KG_M3]).toEqual([1_000_000_000, 0.0001]);
  });
});

describe('smokeSector', () => {
  it.each<[string, number, number, SmokeSector | null]>([
    ['Denver', 39.7392, -104.9903, 'conus'],
    ['Toronto', 43.6532, -79.3832, 'conus'],
    ['Anchorage', 61.2181, -149.9003, 'alaska'],
    ['Juneau', 58.3019, -134.4197, 'alaska'],
    ['Honolulu', 21.3069, -157.8583, 'hawaii'],
    ['San Juan', 18.4655, -66.1057, null],
    ['Guam', 13.4443, 144.7937, null],
    ['London', 51.5072, -0.1276, null],
    ['no latitude', NaN, -104.99, null],
    ['no longitude', 39.74, NaN, null]
  ])('%s', (_name, latitude, longitude, sector) => {
    expect(smokeSector(latitude, longitude)).toBe(sector);
  });

  it('has the boxes of isInUS without Puerto Rico, on every edge and just outside', () => {
    const BOXES: Array<[SmokeSector, number, number, number, number]> = [
      ['conus', 24.5, 49.4, -125, -66.9],
      ['alaska', 51, 71.4, -180, -129.9],
      ['hawaii', 18.9, 28.5, -178.4, -154.8]
    ];
    for (const [sector, south, north, west, east] of BOXES) {
      const lat = (south + north) / 2;
      const lon = (west + east) / 2;
      for (const [y, x] of [[south, lon], [north, lon], [lat, west], [lat, east]]) {
        expect(smokeSector(y!, x!)).toBe(sector);
        expect(isInUS(y!, x!)).toBe(true);
      }
      for (const [y, x] of [[south - 0.01, lon], [north + 0.01, lon], [lat, west - 0.01], [lat, east + 0.01]]) {
        expect(smokeSector(y!, x!)).toBeNull();
        expect(isInUS(y!, x!)).toBe(false);
      }
    }
  });
});

describe('smokeRequestParams', () => {
  it('asks for one point at 2 dp, x the longitude, and one sector', () => {
    expect(smokeRequestParams(smokePoint(29.78345, -93.77654), 'conus')).toEqual({
      geometry: '{"x":-93.78,"y":29.78,"spatialReference":{"wkid":4326}}',
      geometryType: 'esriGeometryPoint',
      returnGeometry: 'false',
      returnCatalogItems: 'true',
      mosaicRule: `{"mosaicMethod":"esriMosaicNone","where":"category=1 AND idp_subset='conus'"}`,
      f: 'json'
    });
  });
});

describe('parseSmokeForecast', () => {
  it('pairs each value with its own hour, then sorts, in μg/m³', () => {
    // Control: the raw order is not by time.
    const times = raw().catalogItems.features.map((f) => f.attributes.idp_validtime as number);
    expect(times).not.toEqual([...times].sort((a, b) => a - b));

    const parsed = parseSmokeForecast(raw());
    expect(parsed.issuedAtMs).toBe(ISSUED);
    expect(BY_TIME).toHaveLength(52);
    expect(parsed.hours.map((h) => h.validAtMs)).toEqual(BY_TIME.map((_, i) => ISSUED + i * HOUR));
    parsed.hours.forEach((hour, i) => expect(hour.ugPerM3).toBeCloseTo(Number(BY_TIME[i]) * 1_000_000_000, 9));
  });

  it('reads 1.17808e-08 kg/m³ at 21:00 UTC as 12 μg/m³', () => {
    const hour = parseSmokeForecast(raw()).hours.find((h) => h.validAtMs === Date.parse('2026-12-26T21:00:00Z'));
    expect(hour?.ugPerM3?.toFixed(2)).toBe('11.78');
  });

  it.each<[string, unknown, number | null]>([
    ['a decimal text', '1.2e-08', 12],
    ['a number', 1.2e-8, 12],
    ['zero', '0', 0],
    ['a very small number', '9.13246e-26', 9.13246e-17],
    ['the upper limit', '1e-4', 100_000],
    ['NoData', 'NoData', null],
    ['null', null, null],
    ['an empty text', '', null],
    ['a blank text', ' ', null],
    ['a hexadecimal text', '0x0', null],
    ['true', true, null],
    ['a list', [0], null],
    ['a negative number', '-1', null],
    ['12, as after a change of unit', '12', null],
    ['just over the upper limit', 1.001e-4, null],
    ['Infinity', Infinity, null]
  ])('%s', (_name, value, expected) => {
    const parsed = parseSmokeForecast(answer(['0', value])).hours;
    expect(parsed).toHaveLength(2);
    if (expected === null) expect(parsed[1]!.ugPerM3).toBeNull();
    else expect(parsed[1]!.ugPerM3).toBeCloseTo(expected, 9);
  });

  it('takes 200 hours and refuses 201', () => {
    expect(parseSmokeForecast(answer(Array<string>(200).fill('0'))).hours).toHaveLength(200);
    expect(() => parseSmokeForecast(answer(Array<string>(201).fill('0')))).toThrow(SMOKE_UNUSABLE_MESSAGE);
  });

  const changed = (change: (body: Raw) => void): Raw => {
    const body = raw();
    change(body);
    return body;
  };
  const first = (body: Raw): Record<string, unknown> => body.catalogItems.features[0]!.attributes;
  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['an empty text', ''],
    ['a page', '<html></html>'],
    ['a list', []],
    ['an error body with HTTP 200', { error: { code: 500, message: 'x' } }],
    ['an error beside whole lists', changed((b) => { b.error = { code: 500 }; })],
    ['an answer outside every raster', { value: 'NoData', properties: {}, catalogItems: { features: [] } }],
    ['empty lists', answer([])],
    ['properties null', { ...raw(), properties: null }],
    ['catalogItems null', { ...raw(), catalogItems: null }],
    ['one value too few', changed((b) => { b.properties.Values.pop(); })],
    ['one hour too few', changed((b) => { b.catalogItems.features.pop(); })],
    ['two sectors', changed((b) => { first(b).idp_subset = 'alaska'; })],
    ['no sector', changed((b) => { b.catalogItems.features.forEach((f) => { delete f.attributes.idp_subset; }); })],
    ['two issue times', changed((b) => { first(b).idp_issueddate = ISSUED - HOUR; })],
    ['a repeated hour', changed((b) => { first(b).idp_validtime = b.catalogItems.features[1]!.attributes.idp_validtime; })],
    ['an hour as text', changed((b) => { first(b).idp_validtime = '1798254000000'; })],
    ['an hour that is no date', changed((b) => { first(b).idp_validtime = 1e300; })],
    ['an issue time that is null', changed((b) => { b.catalogItems.features.forEach((f) => { f.attributes.idp_issueddate = null; }); })],
    ['a feature that is null', changed((b) => { (b.catalogItems.features as unknown[])[0] = null; })],
    ['a feature with no attributes', changed((b) => { (b.catalogItems.features as unknown[])[0] = {}; })]
  ])('refuses %s with the fixed text', (_name, body) => {
    expect(() => parseSmokeForecast(body)).toThrow(new Error('NWS smoke forecast returned an unusable response'));
  });
});
