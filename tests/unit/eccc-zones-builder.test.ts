/**
 * The builder of Environment Canada's forecast zone table (scripts/lib/eccc-zones.mjs).
 *
 * Offline, on small made-up collections near (55, -100). The refusals matter most: a page that is
 * not whole would leave a zone out, and `get_alerts` would then say that no zone reaches its place.
 */

import { describe, it, expect } from 'vitest';
import { buildEcccForecastZones } from '../../scripts/lib/eccc-zones.mjs';

type LatLon = [number, number];

/** A closed GeoJSON ring from open `[lat, lon]` corners. */
const ring = (...corners: LatLon[]): number[][] => [...corners, corners[0]].map(([lat, lon]) => [lon, lat]);

const square = (south: number, west: number, size = 1): number[][] =>
  ring([south, west], [south, west + size], [south + size, west + size], [south + size, west]);

const zone = (id: unknown, geometry: unknown, version: unknown = '1.0.0') => ({
  type: 'Feature',
  ...(id === undefined ? {} : { id }),
  properties: { version },
  geometry
});
const polygon = (...rings: number[][][]) => ({ type: 'Polygon', coordinates: rings });

const A = zone('fea1-1', polygon(square(55, -100)));
const B = zone('fea1-2', polygon(square(57, -100)));

const collection = (features: unknown[], over: Record<string, unknown> = {}) => ({
  type: 'FeatureCollection',
  features,
  numberMatched: features.length,
  numberReturned: features.length,
  links: [{ rel: 'self', href: 'https://example.invalid/' }],
  ...over
});
const build = (body: unknown) => buildEcccForecastZones(body, { minimumZones: 1 });

describe('a collection that is not whole is refused', () => {
  const rows: Array<[string, unknown, string]> = [
    ['no object', null, 'not a GeoJSON FeatureCollection'],
    ['an error body', { code: 'NoApplicableCode' }, 'not a GeoJSON FeatureCollection'],
    ['features is no list', collection([], { features: {} }), 'not a GeoJSON FeatureCollection'],
    ['a zone is missing', collection([A], { numberMatched: 2 }), 'holds 1 zones of 2'],
    ['no numberMatched', collection([A, B], { numberMatched: undefined }), 'numberMatched is undefined'],
    ['numberMatched is text', collection([A, B], { numberMatched: '2' }), 'numberMatched is 2, expected'],
    ['no numberReturned', collection([A, B], { numberReturned: undefined }), 'numberReturned is undefined'],
    ['numberReturned is above the rows', collection([A, B], { numberReturned: 3 }), 'numberReturned is 3'],
    ['numberReturned is negative', collection([A, B], { numberReturned: -1 }), 'numberReturned is -1'],
    ['a next page', collection([A, B], { links: [{ rel: 'next', href: 'x' }] }), 'next page'],
    ['no id', collection([A, zone(undefined, B.geometry)]), 'Feature 1 has no id'],
    ['an empty id', collection([A, zone('', B.geometry)]), 'Feature 1 has no id'],
    ['a zone twice in place of another', collection([A, A]), 'Zone fea1-1 is listed twice'],
    ['no geometry', collection([A, zone('fea1-2', null)]), 'Zone fea1-2 has no polygon'],
    ['a point', collection([A, zone('fea1-2', { type: 'Point', coordinates: [-100, 55] })]), 'Zone fea1-2 has no polygon'],
    ['an empty polygon', collection([A, zone('fea1-2', polygon())]), 'Zone fea1-2 has no polygon'],
    ['a coordinate is text', collection([A, zone('fea1-2', { type: 'Polygon', coordinates: [[['x', 55], [1, 2], [3, 4], ['x', 55]]] })]), 'not a number'],
    ['latitude and longitude swapped', collection([A, zone('fea1-2', polygon(square(-100, 55)))]), 'out of range: 55, -100'],
    ['a longitude past 180', collection([A, zone('fea1-2', polygon(square(55, -181)))]), 'out of range: -181, 55'],
    ['a ring with two different points', collection([A, zone('fea1-2', polygon(ring([55, -100], [56, -100], [55, -100])))]), 'fewer than three different points'],
    ['no zone in the north', collection([zone('fea1-1', polygon(square(45, -100)))]), 'No zone reaches 49.8 degrees north'],
    ['two versions', collection([A, zone('fea1-2', B.geometry, '2.0.0')]), 'Expected one version, found: 1.0.0, 2.0.0'],
    ['no version', collection([zone('fea1-1', A.geometry, null)]), 'Expected one version']
  ];

  it.each(rows)('%s', (_name, body, message) => {
    expect(() => build(body)).toThrow(message);
  });

  it('under 400 zones, without the test option', () => {
    const many = (count: number) =>
      collection(Array.from({ length: count }, (_, i) => zone(`z${i}`, polygon(square(55, -100)))));
    expect(() => buildEcccForecastZones(many(399))).toThrow('numberMatched is 399, expected at least 400');
    expect(buildEcccForecastZones(many(400)).outlines).toHaveLength(400);
  });

  it('an outline that the simplifier moved too far', () => {
    const wide = collection([zone('fea1-1', polygon(ring([55, -100], [55, -99], [55.5, -98.9], [56, -99], [56, -100])))]);
    expect(() => buildEcccForecastZones(wide, { minimumZones: 1, toleranceKm: 50 })).toThrow(
      /Zone fea1-1 is \d+\.\d\d km from its simplified outline/
    );
  });
});

describe('the outlines', () => {
  it('an open ring in hundredths, latitude first, then differences', () => {
    const built = build(collection([A, B]));
    expect(built).toEqual({
      version: '1.0.0',
      outlines: [
        [5500, -10000, 0, 100, 100, 0, 0, -100],
        [5700, -10000, 0, 100, 100, 0, 0, -100]
      ],
      points: 8,
      errorKm: 0
    });
  });

  it('a hole is left out, and each part of a multipolygon is an outline', () => {
    const holed = zone('fea1-1', polygon(square(55, -100), square(55.4, -99.6, 0.2)));
    expect(build(collection([holed])).outlines).toEqual([[5500, -10000, 0, 100, 100, 0, 0, -100]]);

    const parts = zone('fea1-1', { type: 'MultiPolygon', coordinates: [[square(55, -100)], [square(57, -100)]] });
    expect(build(collection([parts])).outlines).toHaveLength(2);
  });

  it('an outline stays from 49.8 degrees on, by its northernmost point', () => {
    // A second zone that always stays, because a result with no outline is refused.
    const at = (south: number) => build(collection([A, zone('z', polygon(square(south, -100)))])).outlines.length - 1;
    expect([at(40), at(48.79), at(48.8), at(48.9)]).toEqual([0, 0, 1, 1]);
  });

  it('a zone smaller than the grid stays, with the points that it has', () => {
    const tiny = zone('z', polygon(square(55, -100, 0.001)));
    const built = build(collection([tiny]));
    expect(built.outlines).toEqual([[5500, -10000]]);
    expect(built.points).toBe(1);
  });

  it('a corner less than 1 km from the line goes, a larger one stays', () => {
    const bump = (depth: number) =>
      zone('z', polygon(ring([55, -100], [55 - depth, -99.5], [55, -99], [56, -99], [56, -100])));
    expect(build(collection([bump(0.005)])).points).toBe(4);
    expect(build(collection([bump(0.05)])).points).toBe(5);
  });

  it('the same input gives the same bytes', () => {
    const body = collection([A, B]);
    expect(JSON.stringify(build(body))).toBe(JSON.stringify(build(structuredClone(body))));
  });
});
