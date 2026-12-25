/**
 * The list of places that a national alert source is not seen to serve
 * (src/utils/unservedAlertPlaces.ts). Every expected value is a literal, never read from the module.
 */

import { describe, it, expect } from 'vitest';
import { unservedAlertPlace } from '../../src/utils/unservedAlertPlaces.js';

const NORONHA = 'Fernando de Noronha and the Rocas Atoll';
const PETER_PAUL = 'the Saint Peter and Saint Paul Archipelago';
const TRINDADE = 'Trindade and Martim Vaz';
const KERMADEC = 'the Kermadec Islands';
const SUBANTARCTIC = "New Zealand's subantarctic islands";
const GUADALUPE = 'Guadalupe Island';
const REVILLAGIGEDO = 'the Revillagigedo Islands';
const COCO = 'Isla del Coco';
const FUEGO = 'Tierra del Fuego';
const GOLAN = 'the Golan Heights';
const WAKE = 'Wake Island';
const SAN_ANDRES = 'San Andrés and Providencia';
const MALTA = 'Malta';

const REASONS: Record<string, string> = {
  [NORONHA]:
    'In an earlier check of this feed, no warning area was drawn over Fernando de Noronha and the Rocas Atoll, so a warning for this place may be missing here.',
  [PETER_PAUL]:
    'In an earlier check of this feed, no warning area was drawn over the Saint Peter and Saint Paul Archipelago, so a warning for this place may be missing here.',
  [TRINDADE]:
    'In an earlier check of this feed, no warning area was drawn over Trindade and Martim Vaz, so a warning for this place may be missing here.',
  [KERMADEC]:
    'In an earlier check of this feed, no warning area was drawn over the Kermadec Islands, so a warning for this place may be missing here.',
  [SUBANTARCTIC]:
    "In an earlier check of this feed, no warning area was drawn over New Zealand's subantarctic islands, so a warning for this place may be missing here.",
  [GUADALUPE]:
    'In an earlier check of this feed, no warning area was drawn over Guadalupe Island, so a warning for this place may be missing here.',
  [REVILLAGIGEDO]:
    'In an earlier check of this feed, no warning area was drawn over the Revillagigedo Islands, so a warning for this place may be missing here.',
  [COCO]:
    'In an earlier check of this feed, no warning named Isla del Coco, so a warning for this place may be missing here.',
  [FUEGO]:
    "SMN's warnings can name Tierra del Fuego in their text, but in an earlier check of this feed no warning area was drawn over it, so a warning for this place may be missing here.",
  [GOLAN]:
    'In an earlier check of this feed, no warning area was drawn over the Golan Heights, so a warning for this place may be missing here.',
  [WAKE]:
    'NWS has a marine zone around Wake Island but no public forecast zone for the island, so a warning for this place may be missing here.',
  [SAN_ANDRES]:
    "IDEAM's sea warnings cover San Andrés and Providencia, but in an earlier check of this feed no land warning named this place, so a warning for this place may be missing here.",
  [MALTA]:
    'In an earlier check, no list of this feed was seen to hold a warning, so a warning for this place may be missing here.',
  Alert:
    'Environment Canada has no public forecast zone for Alert, so a warning for this place may be missing here.',
  Eureka:
    'Environment Canada has no public forecast zone for Eureka, so a warning for this place may be missing here.',
  'Sable Island':
    'Environment Canada has no public forecast zone for Sable Island, so a warning for this place may be missing here.',
};

type Row = [place: string, code: string, latitude: number, longitude: number, name: string];

const LISTED: Row[] = [
  ['Fernando de Noronha', 'br', -3.85, -32.42, NORONHA],
  ['Rocas Atoll', 'br', -3.86, -33.8, NORONHA],
  ['Saint Peter and Saint Paul', 'br', 0.92, -29.35, PETER_PAUL],
  ['Trindade', 'br', -20.51, -29.32, TRINDADE],
  ['Martim Vaz', 'br', -20.51, -28.85, TRINDADE],
  ['Raoul Island', 'nz', -29.27, -177.92, KERMADEC],
  ['Auckland Islands', 'nz', -50.73, 166.09, SUBANTARCTIC],
  ['Campbell Island', 'nz', -52.54, 169.15, SUBANTARCTIC],
  ['The Snares', 'nz', -48.02, 166.6, SUBANTARCTIC],
  ['Bounty Islands', 'nz', -47.75, 179.05, SUBANTARCTIC],
  ['Guadalupe', 'mx', 29.03, -118.28, GUADALUPE],
  ['Socorro', 'mx', 18.79, -110.97, REVILLAGIGEDO],
  ['Clarión', 'mx', 18.36, -114.72, REVILLAGIGEDO],
  ['Isla del Coco', 'cr', 5.53, -87.06, COCO],
  ['Ushuaia', 'ar', -54.8, -68.3, FUEGO],
  ['Río Grande', 'ar', -53.79, -67.7, FUEGO],
  ['Tolhuin', 'ar', -54.51, -67.2, FUEGO],
  ['Isla de los Estados', 'ar', -54.78, -64.25, FUEGO],
  ['Majdal Shams', 'il', 33.27, 35.77, GOLAN],
  ['Katzrin', 'il', 32.99, 35.69, GOLAN],
  ['Banias', 'il', 33.248, 35.697, GOLAN],
  ['the spring of Banias', 'il', 33.2486, 35.6944, GOLAN],
  ['just west of Mevo Hama', 'il', 32.7375, 35.6535, GOLAN],
  ['Wake Island', 'us', 19.28, 166.65, WAKE],
  ['San Andrés', 'co', 12.58, -81.7, SAN_ANDRES],
  ['Providencia', 'co', 13.35, -81.37, SAN_ANDRES],
  ['Valletta', 'mt', 35.9, 14.51, MALTA],
  ['Gozo', 'mt', 36.05, 14.25, MALTA],
  ['Alert', 'ca', 82.5, -62.35, 'Alert'],
  ['Eureka', 'ca', 79.98, -85.93, 'Eureka'],
  ['Sable Island', 'ca', 43.93, -59.91, 'Sable Island'],
];

const NOT_LISTED: Array<[string, string, number, number]> = [
  ['Natal', 'br', -5.79, -35.21],
  ['João Pessoa', 'br', -7.12, -34.86],
  ['Chatham Islands', 'nz', -43.95, -176.55],
  ["Stewart Island's south cape", 'nz', -47.29, 167.54],
  ['Ensenada', 'mx', 31.87, -116.6],
  ['Cabo San Lucas', 'mx', 22.89, -109.91],
  ['Puntarenas', 'cr', 9.98, -84.83],
  ['Galápagos', 'ec', -0.74, -90.31],
  ['Tiberias', 'il', 32.79, 35.53],
  ['Ein Gev', 'il', 32.783, 35.64],
  ['Dan', 'il', 33.24, 35.652],
  ['Metula', 'il', 33.28, 35.578],
  ['Snir', 'il', 33.242, 35.677],
  ['Dafna', 'il', 33.231, 35.639],
  ["She'ar Yashuv", 'il', 33.226, 35.647],
  ['Kfar Szold', 'il', 33.195, 35.658],
  ['Shamir', 'il', 33.167, 35.661],
  ['Gonen', 'il', 33.122, 35.648],
  ['Kiryat Shmona', 'il', 33.207, 35.57],
  ['Limassol', 'cy', 34.68, 33.04],
  ['Pozzallo', 'it', 36.73, 14.85],
  ['Bogotá', 'co', 4.71, -74.07],
  ['Cartagena', 'co', 10.4, -75.51],
  ['Malpelo', 'co', 4.0, -81.61],
  ['Guam', 'us', 13.44, 144.79],
  ['Honolulu', 'us', 21.31, -157.86],
  ['Río Gallegos', 'ar', -51.62, -69.22],
  ['Cabo Vírgenes', 'ar', -52.33, -68.35],
  ['El Calafate', 'ar', -50.34, -72.27],
  ['Resolute', 'ca', 74.7, -94.83],
  ['Grise Fiord', 'ca', 76.42, -82.9],
  ['Halifax', 'ca', 44.65, -63.57],
  ['Punta Arenas', 'cl', -53.16, -70.91],
];

/** Per box: code, name, then the four edges as literals: south, north, west, east. */
const EDGES: Array<[string, string, number, number, number, number]> = [
  ['br', NORONHA, -4.3, -3.4, -34.2, -32.0],
  ['br', PETER_PAUL, 0.5, 1.3, -29.8, -28.9],
  ['br', TRINDADE, -20.9, -20.1, -29.7, -28.4],
  ['nz', KERMADEC, -31.8, -28.9, -179.5, -177.3],
  ['nz', SUBANTARCTIC, -53.2, -47.55, 165, 180],
  ['mx', GUADALUPE, 28.6, 29.5, -118.7, -117.9],
  ['mx', REVILLAGIGEDO, 18.0, 19.7, -115.1, -110.4],
  ['cr', COCO, 5.2, 5.9, -87.4, -86.7],
  ['ar', FUEGO, -55.4, -52.5, -69.0, -63.5],
  ['us', WAKE, 19.2, 19.4, 166.5, 166.75],
  ['co', SAN_ANDRES, 12.4, 13.5, -81.85, -81.25],
  ['mt', MALTA, 35.5, 36.4, 13.9, 14.9],
  ['ca', 'Alert', 82.2, 82.8, -64.0, -60.5],
  ['ca', 'Eureka', 79.7, 80.2, -87.5, -84.0],
  ['ca', 'Sable Island', 43.7, 44.2, -60.6, -59.4],
];

describe('unservedAlertPlace', () => {
  it.each(LISTED)('%s: name and reason', (_place, code, latitude, longitude, name) => {
    expect(unservedAlertPlace(code, latitude, longitude)).toEqual({
      name,
      reason: REASONS[name],
      ...(code === 'ar' ? { namedAs: FUEGO } : {})
    });
  });

  it.each(NOT_LISTED)('%s is not listed', (_place, code, latitude, longitude) => {
    expect(unservedAlertPlace(code, latitude, longitude)).toBeUndefined();
  });

  it.each(LISTED)('%s is not listed under any other code', (_place, code, latitude, longitude) => {
    const others = ['br', 'nz', 'mx', 'cr', 'ar', 'ca', 'cl', 'us', 'il', 'co', 'mt', 'sy', ''].filter(other => other !== code);
    expect(others).toHaveLength(12);
    for (const other of others) {
      expect(unservedAlertPlace(other, latitude, longitude), `code "${other}"`).toBeUndefined();
    }
  });

  it.each(EDGES)('%s, %s: each edge is inside, and just past it is outside', (code, name, south, north, west, east) => {
    const midLat = (south + north) / 2;
    const midLon = (west + east) / 2;
    const at = (latitude: number, longitude: number): string | undefined =>
      unservedAlertPlace(code, latitude, longitude)?.name;

    expect([at(south, midLon), at(north, midLon), at(midLat, west), at(midLat, east)]).toEqual([name, name, name, name]);
    expect([at(south + 0.01, midLon), at(north - 0.01, midLon), at(midLat, west + 0.01), at(midLat, east - 0.01)]).toEqual([
      name,
      name,
      name,
      name,
    ]);
    // East of 180 a longitude starts again at -180.
    const pastEast = east === 180 ? -179.99 : east + 0.01;
    expect([at(south - 0.01, midLon), at(north + 0.01, midLon), at(midLat, west - 0.01), at(midLat, pastEast)]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  // Two boxes that touch at 33.03 N, so the test of the single boxes does not fit them.
  it('the Golan Heights: the outer edges, the shared edge and the step in the west edge', () => {
    const at = (latitude: number, longitude: number): string | undefined =>
      unservedAlertPlace('il', latitude, longitude)?.name;

    const inside: Array<[number, number]> = [
      [32.68, 35.8], [33.35, 35.8], [32.9, 35.652], [32.9, 35.95], [33.2, 35.692], [33.2, 35.95],
      [33.02, 35.8], [33.03, 35.8], [33.04, 35.8], [33.03, 35.652], [32.9, 35.67]
    ];
    expect(inside.map(point => at(...point))).toEqual(inside.map(() => GOLAN));

    const outside: Array<[number, number]> = [
      [32.67, 35.8], [33.36, 35.8], [32.9, 35.651], [32.9, 35.96], [33.2, 35.691], [33.2, 35.96],
      [33.04, 35.652], [33.2, 35.67]
    ];
    expect(outside.map(point => at(...point))).toEqual(outside.map(() => undefined));
  });
});
