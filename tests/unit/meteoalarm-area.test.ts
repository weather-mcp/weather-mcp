/**
 * The area that the MeteoAlarm feeds of France, the Netherlands and Norway cover (plan-meteoalarm-overseas).
 *
 * The codes `fr`, `nl` and `no` below are what production gets for these places: Nominatim `reverse` at
 * `zoom=3`, the call the server makes, 2026-12-24 (G48, G207). Every coordinate and box edge is a literal
 * typed here, so a changed table turns a row red (G160).
 */
import { describe, it, expect } from 'vitest';
import { OVERSEAS_PLACES, overseasArea } from '../../src/utils/meteoAlarmArea.js';

const MF = 'Météo-France';
const KNMI = 'https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/caribisch-nederland';
const FR = { parentName: 'France', feedCovers: 'mainland France and Corsica' };
const NL = { parentName: 'the Netherlands', feedCovers: 'the European Netherlands' };
const NO = { parentName: 'Norway', feedCovers: 'mainland Norway and its coastal waters' };
const PARENT = { fr: FR, nl: NL, no: NO };

type Row = [place: string, code: 'fr' | 'nl' | 'no', own: string, lat: number, lon: number, name: string, service: string, url: string];

const NAMED: Row[] = [
  ['Pointe-à-Pitre', 'fr', 'gp', 16.24, -61.53, 'Guadeloupe', MF, 'https://meteofrance.gp/fr/vigilance/guadeloupe'],
  ['Fort-de-France', 'fr', 'mq', 14.61, -61.07, 'Martinique', MF, 'https://meteofrance.mq/fr/vigilance'],
  ['Marigot', 'fr', 'mf', 18.07, -63.08, 'Saint-Martin and Saint-Barthélemy', MF, 'https://meteofrance.gp/fr/vigilance/saint-martin-saint-barthelemy'],
  ['Gustavia', 'fr', 'bl', 17.9, -62.85, 'Saint-Martin and Saint-Barthélemy', MF, 'https://meteofrance.gp/fr/vigilance/saint-martin-saint-barthelemy'],
  ['Cayenne', 'fr', 'gf', 4.92, -52.31, 'French Guiana', MF, 'https://meteofrance.gf/fr/vigilance'],
  ['Saint-Pierre', 'fr', 'pm', 46.78, -56.18, 'Saint-Pierre and Miquelon', MF, 'https://meteofrance.pm/fr/vigilance'],
  ['Saint-Denis', 'fr', 're', -20.88, 55.45, 'Réunion', MF, 'https://vigilance.meteofrance.fr/fr/la-reunion'],
  ['Mamoudzou', 'fr', 'yt', -12.78, 45.23, 'Mayotte', MF, 'https://vigilance.meteofrance.fr/fr/mayotte'],
  ['Nouméa', 'fr', 'nc', -22.27, 166.44, 'New Caledonia', MF, 'https://meteo.nc/fr/vigilance'],
  ['Papeete', 'fr', 'pf', -17.54, -149.57, 'French Polynesia', MF, 'https://meteo.pf/fr/vigilance'],
  ['Mata-Utu', 'fr', 'wf', -13.28, -176.18, 'Wallis and Futuna', MF, 'https://meteo.wf/fr'],
  ['Oranjestad, Aruba', 'nl', 'aw', 12.52, -70.03, 'Aruba', 'Departamento Meteorologico Aruba', 'https://www.meteo.aw'],
  ['Willemstad', 'nl', 'cw', 12.11, -68.93, 'Curaçao', 'Meteorological Department Curaçao', 'https://www.meteo.cw'],
  ['Kralendijk', 'nl', 'bq', 12.15, -68.27, 'Bonaire', 'KNMI', KNMI],
  ['Saba', 'nl', 'bq', 17.63, -63.24, 'Saba and Sint Eustatius', 'KNMI', KNMI],
  ['Sint Eustatius', 'nl', 'bq', 17.49, -62.98, 'Saba and Sint Eustatius', 'KNMI', KNMI],
  ['Philipsburg', 'nl', 'sx', 18.02, -63.05, 'Sint Maarten', 'Meteorological Department St. Maarten', 'https://www.meteosxm.com'],
  ['Longyearbyen', 'no', 'sj', 78.22, 15.65, 'Svalbard', 'MET Norway', 'https://www.yr.no/en/weather-warnings'],
  ['Bear Island', 'no', 'sj', 74.43, 19.03, 'Svalbard', 'MET Norway', 'https://www.yr.no/en/weather-warnings'],
  ['Jan Mayen', 'no', 'sj', 70.94, -8.67, 'Jan Mayen', 'MET Norway', 'https://www.yr.no/en/weather-warnings'],
];

describe('overseasArea: places outside the feed of their parent state', () => {
  it.each(NAMED)('%s (%s, own code %s)', (_place, code, own, lat, lon, name, service, url) => {
    const expected = { name, ...PARENT[code], service, url };
    expect(overseasArea(code, lat, lon)).toStrictEqual(expected);
    // The Open-Meteo geocoder answers with the territory's own code.
    expect(overseasArea(own, lat, lon)).toStrictEqual(expected);
  });

  it.each([
    ['Clipperton', 'fr', 10.3, -109.22, 'this part of France'],
    ['Kerguelen', 'fr', -49.35, 70.22, 'this part of France'],
    ['Crozet', 'fr', -46.43, 51.86, 'this part of France'],
    ['Amsterdam Island', 'fr', -37.83, 77.57, 'this part of France'],
    ['Tromelin', 'fr', -15.89, 54.52, 'this part of France'],
    ['Europa Island', 'fr', -22.37, 40.36, 'this part of France'],
    ['Bouvet', 'no', -54.42, 3.36, 'this part of Norway'],
    ['a strip of Caribbean sea', 'nl', 15, -65, 'this part of the Netherlands'],
  ] as const)('%s has the generic name and no service', (_place, code, lat, lon, name) => {
    expect(overseasArea(code, lat, lon)).toStrictEqual({ name, ...PARENT[code] });
  });

  it.each([
    ['bv', -54.42, 3.36, NO],
    ['tf', -49.35, 70.22, FR],
    ['cp', 10.3, -109.22, FR],
  ] as const)('the own code %s outside every named box has no name', (code, lat, lon, parent) => {
    expect(overseasArea(code, lat, lon)).toStrictEqual({ ...parent });
  });
});

describe('overseasArea: points the feed covers', () => {
  it.each([
    ['Ushant sea', 'fr', 48.45, -5.35],
    ['Dunkirk sea', 'fr', 51.2, 2.2],
    ['Corsica', 'fr', 42.0, 9.5],
    ['Bayonne', 'fr', 43.49, -1.47],
    ['Strasbourg', 'fr', 48.58, 7.75],
    ['Flushing sea', 'nl', 51.55, 3.1],
    ['Schiermonnikoog', 'nl', 53.48, 6.16],
    ['Vaals', 'nl', 50.77, 6.02],
    ['Lindesnes sea', 'no', 57.85, 7.05],
    ['Utsira sea', 'no', 59.3, 4.6],
    ['Nordkapp sea', 'no', 71.3, 25.8],
    ['Vardø sea', 'no', 70.38, 31.4],
    // The extremes of the European part, sea included (OSM, and the Dutch feed areas).
    ['France, south', 'fr', 41.26, 9.2],
    ['France, north', 'fr', 51.31, 2.3],
    ['France, west', 'fr', 48.4, -5.45],
    ['France, east', 'fr', 42.2, 9.83],
    ['Netherlands, south', 'nl', 50.75, 5.9],
    ['Netherlands, north', 'nl', 54.16, 5],
    ['Netherlands, west', 'nl', 51.5, 2.3],
    ['Netherlands, east', 'nl', 53.2, 7.23],
    ['Norway, south', 'no', 57.76, 7.5],
    ['Norway, north', 'no', 71.38, 25.7],
    ['Norway, west', 'no', 61, 4.09],
    ['Norway, east', 'no', 70.3, 31.76],
  ] as const)('%s', (_place, code, lat, lon) => {
    expect(overseasArea(code, lat, lon)).toBeUndefined();
  });

  it('a territory code inside the box of its parent', () => {
    expect(overseasArea('re', 48.86, 2.35)).toBeUndefined();
  });

  it.each([
    ['fr', 'south', [40, 2], [39.99, 2]],
    ['fr', 'north', [53, 2], [53.01, 2]],
    ['fr', 'west', [47, -8], [47, -8.01]],
    ['fr', 'east', [47, 12], [47, 12.01]],
    ['nl', 'south', [49, 5], [48.99, 5]],
    ['nl', 'north', [57, 5], [57.01, 5]],
    ['nl', 'west', [52, 0], [52, -0.01]],
    ['nl', 'east', [52, 9], [52, 9.01]],
    ['no', 'south', [57, 10], [56.99, 10]],
    ['no', 'north', [72.5, 20], [72.51, 20]],
    ['no', 'west', [65, 2], [65, 1.99]],
    ['no', 'east', [65, 34], [65, 34.01]],
  ] as const)('%s: the %s edge is inside, one step past it is not', (code, _edge, inside, outside) => {
    expect(overseasArea(code, inside[0], inside[1])).toBeUndefined();
    expect(overseasArea(code, outside[0], outside[1])).toBeDefined();
  });
});

describe('overseasArea: other countries', () => {
  it.each(['es', 'pt', 'fi', 'gb', 'cy', 'us', 'constructor', '__proto__', ''])(
    '%j gives undefined at Réunion, Longyearbyen and Paris',
    (code) => {
      expect(overseasArea(code, -20.88, 55.45)).toBeUndefined();
      expect(overseasArea(code, 78.22, 15.65)).toBeUndefined();
      expect(overseasArea(code, 48.86, 2.35)).toBeUndefined();
    }
  );
});

describe('the named boxes', () => {
  it('are 17, each a real rectangle, and disjoint within a parent', () => {
    expect(OVERSEAS_PLACES).toHaveLength(17);
    OVERSEAS_PLACES.forEach((a, i) => {
      expect(a.minLat).toBeLessThan(a.maxLat);
      expect(a.minLon).toBeLessThan(a.maxLon);
      for (const b of OVERSEAS_PLACES.slice(i + 1).filter((row) => row.parent === a.parent)) {
        const overlap =
          a.minLat <= b.maxLat && b.minLat <= a.maxLat && a.minLon <= b.maxLon && b.minLon <= a.maxLon;
        expect(overlap, `${a.name} and ${b.name}`).toBe(false);
      }
    });
  });
});
