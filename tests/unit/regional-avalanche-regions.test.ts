/**
 * The avalanche regions of Austria, South Tyrol and Trentino: the committed file, and the region of a point (`avalanchePlaceAt`). Offline.
 */

import { describe, it, expect } from 'vitest';
import { statSync } from 'node:fs';
import { AVALANCHE_REGIONS } from '../../src/data/avalancheRegions.js';
import { AVALANCHE_SERVICES, avalanchePlaceAt, isReadService } from '../../src/utils/regionalAvalanche.js';

const idsAt = (latitude: number, longitude: number, country = 'at') =>
  avalanchePlaceAt(latitude, longitude, country)?.regions.map(({ id }) => id);

describe('the committed file', () => {
  it('has the regions of each service, each with a name', () => {
    const count = (service: string) => AVALANCHE_REGIONS.filter(({ id }) => id.startsWith(`${service}-`)).length;
    expect(AVALANCHE_SERVICES.map(({ id }) => [id, count(id)])).toEqual([
      ['AT-02', 28], ['AT-03', 9], ['AT-04', 9], ['AT-05', 21], ['AT-06', 28], ['AT-07', 40], ['AT-08', 9],
      ['IT-32-BZ', 29], ['IT-32-TN', 21]
    ]);
    expect(AVALANCHE_REGIONS).toHaveLength(194);
    expect(new Set(AVALANCHE_REGIONS.map(({ id }) => id)).size).toBe(194);
    expect(AVALANCHE_REGIONS.filter(({ name }) => name === '' || name !== name.trim() || /[*_`\n]/.test(name))).toEqual([]);
  });

  it('has rings of three positions or more, each in its country', () => {
    for (const { id, rings } of AVALANCHE_REGIONS) {
      expect(rings.length, id).toBeGreaterThan(0);
      for (const ring of rings) {
        expect(ring.length % 2, id).toBe(0);
        expect(ring.length, id).toBeGreaterThanOrEqual(6);
        const [south, north, west, east] = id.startsWith('AT-') ? [463_000, 482_000, 95_000, 164_000] : [456_000, 471_000, 103_000, 125_000];
        expect(ring[0] > south && ring[0] < north && ring[1] > west && ring[1] < east, id).toBe(true);
      }
    }
  });

  it('is at most 300 KB', () => {
    expect(statSync(new URL('../../src/data/avalancheRegions.ts', import.meta.url)).size).toBeLessThan(300_000);
  });

  it('reads every service but Vorarlberg', () => {
    expect(AVALANCHE_SERVICES.filter(service => !isReadService(service)).map(({ area }) => area)).toEqual(['Vorarlberg']);
  });
});

describe('the region of a point in Italy', () => {
  it.each<[string, number, number, string, string, string]>([
    ['Canazei', 46.477, 11.771, 'IT-32-TN-16', 'Fassa Valley', 'Trentino'],
    ['Trento', 46.07, 11.121, 'IT-32-TN-03', 'Bondone and Stivo', 'Trentino'],
    ['Bolzano', 46.498, 11.354, 'IT-32-BZ-08-03', 'Sarntal Alps South', 'South Tyrol']
  ])('%s', (_, latitude, longitude, id, name, area) => {
    expect(avalanchePlaceAt(latitude, longitude, 'it')!.regions.map(one => [one.id, one.name, one.service.area])).toEqual([[id, name, area]]);
    expect(idsAt(latitude, longitude, 'at')).toEqual([]);
  });

  it('has both provinces on a corner that they share', () => {
    expect(idsAt(46.5088, 11.8281, 'it')).toEqual(['IT-32-BZ-18-02', 'IT-32-TN-16']);
  });

  it.each([
    ['Rome', 41.89, 12.49], ['Aosta', 45.737, 7.32], ["Cortina d'Ampezzo", 46.537, 12.137], ['St. Anton', 47.128, 10.264],
    // The margin of Austria would give each of the next three a level.
    ['0.3 km outside both provinces', 46.5088, 11.832], ['0.4 km outside Trentino, in Veneto', 46.1889, 11.9674],
    ['the outer corner near Switzerland', 46.85373, 10.46608]
  ])('%s has none, not even "outside"', (_, latitude, longitude) => {
    expect(avalanchePlaceAt(latitude, longitude, 'it')).toBeUndefined();
  });

  it('has South Tyrol alone on the border line, 15 m inside the outline of Tyrol', () => {
    expect(idsAt(47.0064, 11.507, 'at')).toEqual(['AT-07-22']);
    expect(avalanchePlaceAt(47.0064, 11.507, 'it')?.regions.map(({ service }) => service.id)).toEqual(['IT-32-BZ', 'IT-32-BZ']);
  });
});

describe('the region of a point', () => {
  it.each<[string, number, number, string, string]>([
    // A second region is 15 m away.
    ['St. Anton', 47.128, 10.264, 'AT-07-07', 'Lechtal Alps West'],
    ['Obergurgl', 46.87, 11.027, 'AT-07-21', 'Gurgler Group'],
    ['Lienz', 46.83, 12.769, 'AT-07-27', 'Deferegger Alps East'],
    ['Heiligenblut', 47.04, 12.842, 'AT-02-01-02-01', 'Goldberg Group South'],
    ['Obertauern', 47.25, 13.56, 'AT-05-04', 'Lower Tauern Central'],
    ['Schladming', 47.394, 13.687, 'AT-06-04-01', 'Schladming Tauern North'],
    ['Dachstein', 47.475, 13.606, 'AT-04-01', 'Dachstein, Gosaukamm'],
    ['Mariazell', 47.773, 15.316, 'AT-06-11', 'Mürzsteg Alps'],
    ['Rax', 47.717, 15.7, 'AT-03-04', 'Rax - Schneeberg Region'],
    ['Lech', 47.208, 10.142, 'AT-08-03-01', 'Lechtal Alps Vorarlberg']
  ])('%s', (_, latitude, longitude, id, name) => {
    const regions = avalanchePlaceAt(latitude, longitude, 'at')!.regions;
    expect(regions.map(region => [region.id, region.name])).toEqual([[id, name]]);
    expect(id.startsWith(regions[0].service.id)).toBe(true);
  });

  it.each([
    ['Vienna', 48.208, 16.373], ['Linz', 48.306, 14.286], ['Graz', 47.07, 15.44], ['Klagenfurt', 46.624, 14.307],
    ['the city of Salzburg', 47.8, 13.044], ['Garmisch', 47.49, 11.095], ['Vaduz', 47.141, 9.521], ['Davos', 46.8, 9.836]
  ])('%s is outside', (_, latitude, longitude) => {
    expect(idsAt(latitude, longitude)).toEqual([]);
  });

  it('has both regions on an edge that they share, corners and the middle', () => {
    const [a, b] = [[47.6055, 12.5739], [47.6164, 12.5696]];
    for (const [latitude, longitude] of [a, b, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]]) {
      expect(idsAt(latitude, longitude)).toEqual(expect.arrayContaining(['AT-05-21', 'AT-07-06']));
    }
    expect(idsAt((47.2476 + 47.25) / 2, (10.2204 + 10.2233) / 2)).toEqual(['AT-07-07', 'AT-08-03-01']);
  });

  // The northernmost and the easternmost corner of all outlines. 0.1 km is 0.0008993 degrees of latitude, and 0.0013348
  // of longitude at 47.6426 N.
  it.each<[string, number, number, string[]]>([
    ['0.3 km north', 48.171598, 15.7333, ['AT-03-03-02']],
    ['0.499 km north', 48.173387, 15.7333, ['AT-03-03-02']],
    ['0.501 km north', 48.173406, 15.7333, []],
    ['0.6 km north', 48.174296, 15.7333, []],
    ['0.3 km east', 47.6426, 16.376404, ['AT-03-05-02']],
    // Outside a box that is widened by the degrees of latitude in both directions.
    ['0.48 km east', 47.6426, 16.378807, ['AT-03-05-02']],
    ['0.6 km east', 47.6426, 16.380409, []]
  ])('%s of the last corner', (_, latitude, longitude, ids) => {
    expect(idsAt(latitude, longitude)).toEqual(ids);
  });

  it('has the region within the margin at a corner near three countries', () => {
    expect(idsAt(46.85373, 10.46608)).toEqual(['AT-07-19']);
  });

  it.each(['ch', 'de', 'li', 'it', 'AT', '', undefined])('gives nothing for the country %s, not even "outside"', country => {
    expect(avalanchePlaceAt(47.128, 10.264, country)).toBeUndefined();
  });
});
