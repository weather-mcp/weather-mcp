/**
 * The zone cells of border towns (`src/data/zoneCells.ts`) and their lookup.
 *
 * The towns, their positions and their zones are literals from GeoNames, never read from the table (G160).
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { IANAZone } from 'luxon';
import tzLookup from 'tz-lookup';
import { ZONE_CELLS } from '../../src/data/zoneCells.js';
import { timezoneOverrideFor, zoneCellFor } from '../../src/utils/timezoneOverrides.js';
import { guessTimezoneFromCoords, zoneNameFromCoords } from '../../src/utils/timezone.js';

/** The town with the most people of each of the largest corrected pairs, and a town of the other zone near it. */
const PAIRS = [
  ['Ciudad Juárez', 31.72024, -106.46084, 'America/Ciudad_Juarez', 'Ojinaga', 29.56689, -104.54487, 'America/Ojinaga'],
  ['Dandong', 40.12917, 124.39472, 'Asia/Shanghai', 'Sinuiju', 40.10056, 124.39806, 'Asia/Pyongyang'],
  ['Madhubani', 26.35367, 86.07169, 'Asia/Kolkata', 'Siraha', 26.65422, 86.20795, 'Asia/Kathmandu'],
  ['Karnaphuli', 22.69056, 92.23472, 'Asia/Dhaka', 'Tlabung', 22.91201, 92.49799, 'Asia/Kolkata'],
  ['Jayapura', -2.53371, 140.71813, 'Asia/Jayapura', 'Vanimo', -2.68372, 141.30195, 'Pacific/Port_Moresby'],
  ['Chitato', -7.3, 20.73333, 'Africa/Luanda', 'Tshikapa', -6.41621, 20.79995, 'Africa/Lubumbashi'],
  ['Keng Tung', 21.63093, 99.92676, 'Asia/Yangon', 'Nuofu', 22.22001, 99.69957, 'Asia/Shanghai'],
  ['Al-Junaynah', 13.45262, 22.44725, 'Africa/Khartoum', 'Adre', 13.46648, 22.19875, 'Africa/Ndjamena'],
  ['Dili', -8.55861, 125.57361, 'Asia/Dili', 'Maumere', -8.6199, 122.2111, 'Asia/Makassar'],
  ['Pasir Mas', 6.04934, 102.13987, 'Asia/Kuala_Lumpur', 'Su-ngai Kolok', 6.02977, 101.96586, 'Asia/Bangkok'],
  ['La Villa del Rosario', 10.3258, -72.31343, 'America/Caracas', 'El Molino', 10.65296, -72.92461, 'America/Bogota'],
  ['Dongxing', 21.55, 107.96667, 'Asia/Shanghai', 'Mong Cai', 21.52471, 107.96619, 'Asia/Bangkok'],
  ['Kampung Sungai Kajang', 3.4161, 101.173, 'Asia/Kuala_Lumpur', 'Teluk Nibung', 3.001, 99.8164, 'Asia/Jakarta'],
  ['Nyingchi', 29.64885, 94.35509, 'Asia/Shanghai', 'Shi Yomi', 28.52999, 94.37322, 'Asia/Kolkata'],
  ['Sri Aman', 1.24722, 111.45278, 'Asia/Kuching', 'Sintang', 0.06667, 111.5, 'Asia/Pontianak'],
  ["Manp'o", 41.15472, 126.28944, 'Asia/Pyongyang', "Ji'an", 41.12818, 126.19455, 'Asia/Shanghai'],
  ['Jaigaon', 26.84766, 89.37558, 'Asia/Kolkata', 'Phuntsholing', 26.85164, 89.38837, 'Asia/Thimphu'],
  ['Bijbehara', 33.79378, 75.107, 'Asia/Kolkata', 'Fatehpur', 33.4915, 74.10552, 'Asia/Karachi'],
  ['Nepalgunj', 28.05, 81.61667, 'Asia/Kathmandu', 'Nanpara', 27.86459, 81.50036, 'Asia/Kolkata'],
  ['Margherita', 27.28482, 95.66796, 'Asia/Kolkata', 'Paw Maing', 25.99743, 95.65073, 'Asia/Yangon'],
  ['Kara', 9.55111, 1.18611, 'Africa/Lome', 'Ouake', 9.66167, 1.38472, 'Africa/Porto-Novo'],
  ['Changuinola', 9.43, -82.52, 'America/Panama', 'San Vito', 8.82079, -82.97092, 'America/Costa_Rica'],
  ['Puerto Maldonado', -12.58946, -69.19948, 'America/Lima', 'Ixiamas', -13.76766, -68.128, 'America/La_Paz'],
  ['Las Matas de Farfán', 18.87309, -71.51656, 'America/Santo_Domingo', 'Thomassique', 19.08209, -71.83855, 'America/Port-au-Prince'],
  ['Chaman', 30.91769, 66.45259, 'Asia/Karachi', 'Kandahar', 31.61332, 65.71013, 'Asia/Kabul'],
] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('border towns', () => {
  it.each(PAIRS)('%s has its own zone, and so has its neighbour', (_town, lat, lon, zone, _other, otherLat, otherLon, otherZone) => {
    expect(guessTimezoneFromCoords(lat, lon)).toBe(zone);
    expect(tzLookup(lat, lon)).not.toBe(zone);
    expect(guessTimezoneFromCoords(otherLat, otherLon)).toBe(otherZone);
  });

  it('El Paso keeps its zone: Ciudad Juárez has the same rules now and others before 2022', () => {
    expect(guessTimezoneFromCoords(31.75872, -106.48693)).toBe('America/Denver');
  });

  // Cuba stayed on summer time in November 2026, and no zone data has that before 2026f. The library names Havana
  // for places in Haiti and at Guantanamo Bay, and Nassau for places in Cuba.
  it.each([
    ['Naval Station Guantanamo Bay', 19.91579, -75.14385, 'America/New_York', 'America/Havana'],
    ['Petite Anse', 19.63011, -73.15499, 'America/Port-au-Prince', 'America/Havana'],
    ['Môle Saint-Nicolas', 19.80794, -73.37786, 'America/Port-au-Prince', 'America/Havana'],
    ['Jean-Rabel', 19.85379, -73.19131, 'America/Port-au-Prince', 'America/Havana'],
    ['Bombardopolis', 19.69142, -73.33769, 'America/Port-au-Prince', 'America/Havana'],
    ['Baie de Henne', 19.66307, -73.20943, 'America/Port-au-Prince', 'America/Havana'],
    ['Sagua la Grande', 22.80599, -80.0742, 'America/Havana', 'America/Nassau'],
    ['Moa', 20.65776, -74.95075, 'America/Havana', 'America/Nassau'],
  ] as const)('%s, beside or in Cuba, has its own zone', (_town, lat, lon, zone, library) => {
    expect(tzLookup(lat, lon)).toBe(library);
    expect(zoneNameFromCoords(lat, lon)).toBe(zone);
  });

  it('Atikokan has no summer time', () => {
    expect(guessTimezoneFromCoords(48.75667, -91.62409)).toMatch(/^America\/(Atikokan|Panama)$/);
  });

  it('Ceuta and Cochrane come from the override boxes', () => {
    for (const [lat, lon, zone] of [[35.8894, -5.3198, 'Africa/Ceuta'], [-47.2539, -72.5733, 'America/Coyhaique']] as const) {
      expect(timezoneOverrideFor(lat, lon)).toBe(zone);
      expect(zoneCellFor(lat, lon)).toBeUndefined();
      expect(guessTimezoneFromCoords(lat, lon)).toBe(zone);
    }
  });

  it.each([
    ['Ürümqi', 43.80096, 87.60046],
    ['Kashgar', 39.47066, 75.98951],
    ['Hebron', 31.52935, 35.0938],
    ['Bethlehem', 31.70487, 35.20376],
    ["'Ayn al Bayda", 32.38051, 35.50838],
    ['Ramallah', 31.89964, 35.20422],
    ['East Jerusalem', 31.78336, 35.23388],
    ['Gaza', 31.50161, 34.46672],
  ])('%s, where two clocks are in use or the sources disagree, keeps the answer of the library', (_town, lat, lon) => {
    expect(zoneCellFor(lat, lon)).toBeUndefined();
    expect(guessTimezoneFromCoords(lat, lon)).toBe(tzLookup(lat, lon));
  });

  it.each([
    ['Tulkarm', 32.31156, 35.0269, 'Asia/Hebron', 'Asia/Jerusalem'],
    ['As Samu', 31.39671, 35.06611, 'Asia/Hebron', 'Asia/Jerusalem'],
    ['Baqa el Gharbiya', 32.42061, 35.04266, 'Asia/Jerusalem', 'Asia/Hebron'],
    ['Muqeibila', 32.51423, 35.29622, 'Asia/Jerusalem', 'Asia/Hebron'],
    ['Meisir', 32.44487, 35.04158, 'Asia/Jerusalem', 'Asia/Hebron'],
    ['Nehusha', 31.63064, 34.9531, 'Asia/Jerusalem', 'Asia/Hebron'],
    ['En Gedi', 31.45238, 35.38443, 'Asia/Jerusalem', 'Asia/Hebron'],
    ['Netiv HaAsara', 31.57201, 34.53955, 'Asia/Jerusalem', 'Asia/Gaza'],
    ['Erez', 31.56024, 34.56661, 'Asia/Jerusalem', 'Asia/Gaza'],
  ] as const)('%s, beside the West Bank or Gaza, has its own zone', (_town, lat, lon, zone, library) => {
    expect(tzLookup(lat, lon)).toBe(library);
    expect(zoneNameFromCoords(lat, lon)).toBe(zone);
    expect(guessTimezoneFromCoords(lat, lon)).toBe(zone);
  });

  it.each([
    ["Ma'ale Adummim", 31.7774, 35.29875],
    ["Al 'Ayzariyah", 31.77078, 35.26917],
    ['Sheqef', 31.51656, 34.93783],
  ])('%s, where the polygons accept both clocks or no square is small enough, is in no square', (_town, lat, lon) => {
    expect(zoneCellFor(lat, lon)).toBeUndefined();
    expect(guessTimezoneFromCoords(lat, lon)).toBe(tzLookup(lat, lon));
  });

  it.each([
    ['Denver', 39.7392, -104.9903, 'America/Denver'],
    ['Berlin', 52.52, 13.405, 'Europe/Berlin'],
    ['Tokyo', 35.6762, 139.6503, 'Asia/Tokyo'],
    ['Sydney', -33.8688, 151.2093, 'Australia/Sydney'],
  ])('%s is as ever', (_town, lat, lon, zone) => {
    expect(guessTimezoneFromCoords(lat, lon)).toBe(zone);
    expect(tzLookup(lat, lon)).toBe(zone);
  });
});

describe('the table', () => {
  const all = Object.entries(ZONE_CELLS).flatMap(([zone, cells]) => cells.map(cell => ({ zone, cell })));

  it('has whole numbers in range, and sizes of 1, 2, 4 or 8 units on their own grid', () => {
    expect(all.length).toBeGreaterThan(1000);
    for (const { zone, cell } of all) {
      const [lat, lon, size] = cell;
      expect([1, 2, 4, 8], zone).toContain(size);
      for (const corner of [lat, lon]) expect(Math.abs(corner % size), `${zone} ${cell}`).toBe(0);
      expect(Math.abs(lat)).toBeLessThanOrEqual(90 * 80);
      expect(Math.abs(lon)).toBeLessThanOrEqual(180 * 80);
    }
  });

  it('has no two cells that overlap', () => {
    // Each unit square of each cell, at most 64 for a cell.
    const taken = new Set<string>();
    let units = 0;
    for (const { cell: [lat, lon, size] } of all) {
      for (let a = 0; a < size; a++) for (let b = 0; b < size; b++) taken.add(`${lat + a},${lon + b}`);
      units += size * size;
    }
    expect(taken.size).toBe(units);
  });

  it('names zones that this Node knows', () => {
    for (const zone of Object.keys(ZONE_CELLS)) expect(IANAZone.isValidZone(zone), zone).toBe(true);
  });

  it('leaves out Xinjiang, and has two squares only in the West Bank', () => {
    expect(Object.keys(ZONE_CELLS)).not.toContain('Asia/Urumqi');
    // As Samu and Tulkarm.
    expect(ZONE_CELLS['Asia/Hebron']).toEqual([[2511, 2805, 1], [2584, 2802, 2]]);
  });
});

describe('zoneCellFor', () => {
  const cells = { 'Europe/Berlin': [[800, 1600, 4]], 'Asia/Tokyo': [[-808, -1608, 8]] } as const;

  it('the south and west edges are inside, the north and east edges are not', () => {
    expect(zoneCellFor(10, 20, cells)).toBe('Europe/Berlin');
    expect(zoneCellFor(10.049, 20.049, cells)).toBe('Europe/Berlin');
    expect(zoneCellFor(10.05, 20, cells)).toBeUndefined();
    expect(zoneCellFor(10, 20.05, cells)).toBeUndefined();
    expect(zoneCellFor(9.999, 20, cells)).toBeUndefined();
    expect(zoneCellFor(10, 19.999, cells)).toBeUndefined();
    expect(zoneCellFor(-10.05, -20.05, cells)).toBe('Asia/Tokyo');
  });

  it('a coordinate that is not finite matches nothing', () => {
    for (const [lat, lon] of [[NaN, 20], [10, NaN], [Infinity, 20], [10, -Infinity]]) {
      expect(zoneCellFor(lat, lon, cells)).toBeUndefined();
    }
  });
});

describe('zoneNameFromCoords', () => {
  it('asks the library where this Node does not know the zone of the cell', () => {
    const known = IANAZone.isValidZone.bind(IANAZone);
    vi.spyOn(IANAZone, 'isValidZone').mockImplementation(zone => zone !== 'Asia/Dili' && known(zone));
    expect(zoneNameFromCoords(-8.55861, 125.57361)).toBe('Asia/Makassar');
  });

  it('gives the zone of the coordinates for a town in a cell', () => {
    expect(zoneNameFromCoords(-8.55861, 125.57361)).toBe('Asia/Dili');
  });
});
