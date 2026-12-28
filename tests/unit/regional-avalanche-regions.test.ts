/**
 * The avalanche regions of Austria and the Italian Alps: the committed file, and the region of a point (`avalanchePlaceAt`). Offline.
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
      ['IT-32-BZ', 29], ['IT-32-TN', 21], ['IT-21', 14], ['IT-23', 26], ['IT-25', 12], ['IT-34', 8], ['IT-36', 7]
    ]);
    expect(AVALANCHE_REGIONS).toHaveLength(261);
    expect(new Set(AVALANCHE_REGIONS.map(({ id }) => id)).size).toBe(261);
    expect(AVALANCHE_REGIONS.filter(({ name }) => name === '' || name !== name.trim() || /[*_`\n]/.test(name))).toEqual([]);
  });

  it('has rings of three positions or more, each in its country', () => {
    for (const { id, rings } of AVALANCHE_REGIONS) {
      expect(rings.length, id).toBeGreaterThan(0);
      for (const ring of rings) {
        expect(ring.length % 2, id).toBe(0);
        expect(ring.length, id).toBeGreaterThanOrEqual(6);
        const [south, north, west, east] = id.startsWith('AT-') ? [463_000, 482_000, 95_000, 164_000] : [438_000, 471_000, 66_000, 138_000];
        expect(ring[0] > south && ring[0] < north && ring[1] > west && ring[1] < east, id).toBe(true);
      }
    }
  });

  it('is at most 500 KB', () => {
    expect(statSync(new URL('../../src/data/avalancheRegions.ts', import.meta.url)).size).toBeLessThan(500_000);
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
    expect(idsAt(46.5229, 11.8234, 'it')).toEqual(['IT-32-BZ-18-02', 'IT-32-TN-16']);
  });

  it('has three regions of three services on a corner that they share', () => {
    expect(idsAt(46.5088, 11.8281, 'it')).toEqual(['IT-32-BZ-18-02', 'IT-32-TN-16', 'IT-34-BL-01']);
  });

  it.each<[string, number, number, string, string]>([
    ["Cortina d'Ampezzo", 46.537, 12.137, 'IT-34-BL-02', 'Ampezzo Dolomites'],
    ['Arabba', 46.497, 11.875, 'IT-34-BL-01', 'Agordo and Zoldano Dolomites'],
    ['Belluno', 46.14, 12.217, 'IT-34-BL-06', 'Bellunesi Prealps'],
    ['Asiago', 45.876, 11.51, 'IT-34-VI-01', 'Vicentine Prealps'],
    ['Courmayeur', 45.797, 6.969, 'IT-23-AO-14', 'Ferret Valley'],
    ['Cervinia', 45.936, 7.63, 'IT-23-AO-20', 'Cervinia and Upper Valpelline Valley'],
    ['Cogne', 45.608, 7.357, 'IT-23-AO-12', 'Cogne Valley'],
    ['Gressoney', 45.83, 7.825, 'IT-23-AO-08', 'Middle Lys Valley'],
    ['Macugnaga', 45.968, 7.966, 'IT-21-VB-01', 'Border Pennine Alps'],
    ['Sestriere', 44.957, 6.879, 'IT-21-TO-03', 'Upper Susa and Chisone Valleys'],
    ['Limone Piemonte', 44.2, 7.577, 'IT-21-CN-02', 'Gesso and Vermenagna Valleys'],
    ['Livigno', 46.538, 10.135, 'IT-25-SO-03', 'Eastern Retiche Alps'],
    ['Bormio', 46.468, 10.372, 'IT-25-SO-03', 'Eastern Retiche Alps'],
    ['Madesimo', 46.436, 9.358, 'IT-25-SO-01', 'Western Retiche Alps'],
    ['Foppolo', 46.043, 9.757, 'IT-25-BG-01', 'Bergamasche Orobie Alps'],
    ['Tarvisio', 46.505, 13.579, 'IT-36-UD-03', 'Julian Alps without Canin'],
    ['Sella Nevea', 46.39, 13.476, 'IT-36-UD-04', 'Canin'],
    ['Sappada', 46.567, 12.684, 'IT-36-UD-01', 'Western Carniche Alps'],
    // The margin of Austria would add a province to each of these two.
    ['0.3 km outside both provinces', 46.5088, 11.832, 'IT-34-BL-01', 'Agordo and Zoldano Dolomites'],
    ['0.4 km outside Trentino', 46.1889, 11.9674, 'IT-34-BL-01', 'Agordo and Zoldano Dolomites']
  ])('%s has the region of its own service', (_, latitude, longitude, id, name) => {
    const place = avalanchePlaceAt(latitude, longitude, 'it')!;
    expect(place.regions.map(one => [one.id, one.name])).toEqual([[id, name]]);
    expect(id.startsWith(place.regions[0].service.id)).toBe(true);
    expect(place).not.toHaveProperty('inMargin');
  });

  it.each([
    ['Rome', 41.89, 12.49], ['the city of Aosta', 45.737, 7.32], ['Milan', 45.464, 9.19], ["L'Aquila", 42.35, 13.4], ['Turin', 45.07, 7.687],
    ['Verona', 45.438, 10.992], ['Bolognola in Marche, which is not read', 42.993, 13.227], ['St. Anton', 47.128, 10.264]
  ])('%s is outside all regions of Italy', (_, latitude, longitude) => {
    expect(avalanchePlaceAt(latitude, longitude, 'it')).toEqual({ regions: [], inItaly: true });
  });

  it.each<[string, number, number, string[]]>([
    ['the Matterhorn', 45.9763, 7.6586, ['IT-23-AO-20']],
    ['the Dufourspitze', 45.9369, 7.8668, ['IT-21-VB-01']],
    ['the Tenda Pass', 44.1497, 7.5622, ['IT-21-CN-02']],
    ['the Tonale Pass, between two services', 46.258, 10.58, ['IT-32-TN-19', 'IT-25-BS-01', 'IT-25-SO-03']],
    ['the outer corner near Switzerland', 46.85373, 10.46608, ['IT-32-BZ-01-01']]
  ])('%s is in no outline, and has what is within the margin, in Italy only', (_, latitude, longitude, ids) => {
    const place = avalanchePlaceAt(latitude, longitude, 'it')!;
    expect(place.regions.map(({ id }) => id)).toEqual(ids);
    expect(place).toMatchObject({ inMargin: true });
    for (const country of ['ch', 'fr', 'si', undefined]) expect(avalanchePlaceAt(latitude, longitude, country)).toBeUndefined();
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

  // The westernmost and the southernmost corner of the outlines of Italy (45.1029, 6.6266 and 44.0596, 7.7282).
  it.each<[string, number, number, string[]]>([
    ['0.3 km west', 45.1029, 6.622778, ['IT-21-TO-03']],
    // Outside a box that is widened by the degrees of latitude in both directions.
    ['0.48 km west', 45.1029, 6.620484, ['IT-21-TO-03']],
    ['0.6 km west', 45.1029, 6.618955, []],
    ['0.3 km south', 44.056902, 7.7282, ['IT-21-CN-01']],
    ['0.6 km south', 44.054204, 7.7282, []]
  ])('%s of the last corner in Italy', (_, latitude, longitude, ids) => {
    expect(idsAt(latitude, longitude, 'it')).toEqual(ids);
  });

  it('says nothing of the margin in Austria', () => {
    expect(avalanchePlaceAt(48.171598, 15.7333, 'at')).toEqual({ regions: [expect.objectContaining({ id: 'AT-03-03-02' })] });
    expect(avalanchePlaceAt(48.208, 16.373, 'at')).toEqual({ regions: [] });
  });

  it.each(['ch', 'de', 'li', 'AT', '', undefined])('gives nothing for the country %s, not even "outside"', country => {
    expect(avalanchePlaceAt(47.128, 10.264, country)).toBeUndefined();
  });
});
