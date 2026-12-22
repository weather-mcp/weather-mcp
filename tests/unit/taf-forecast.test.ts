/**
 * Tests for TAF airport selection, search boxes and group decoding
 * (src/utils/tafForecast.ts). Pure and offline; `now` is always injected.
 */

import { describe, it, expect } from 'vitest';
import {
  pickNearestTaf,
  tafSearchBox,
  sphericalCapBoxes,
  roundBoxOutward,
  decodeTafGroups,
  MAX_TAF_GROUPS,
  KM_PER_ARC_DEGREE
} from '../../src/utils/tafForecast.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { NEAR_MAX_KM, FAR_MAX_KM, SEARCH_TIERS } from '../../src/utils/metarStation.js';
import type { TafForecast, TafForecastGroup } from '../../src/types/aviationWeather.js';

const NOW = new Date('2026-11-28T18:00:00Z');
const NOW_S = NOW.getTime() / 1000;

/** Kilometres per degree of latitude at the project's Haversine radius. */
const KM_PER_DEGREE_LAT = (6371 * Math.PI) / 180;

function taf(id: string, lat: number, lon: number, overrides: Partial<TafForecast> = {}): TafForecast {
  return {
    icaoId: id,
    lat,
    lon,
    rawTAF: `TAF ${id} 281720Z 2818/2918 18010KT 9999 SCT040`,
    validTimeFrom: NOW_S - 3600,
    validTimeTo: NOW_S + 6 * 3600,
    fcsts: [],
    ...overrides
  };
}

/** A TAF due north of (0, 0) at a given great-circle distance. */
function tafAtKm(id: string, km: number, overrides: Partial<TafForecast> = {}): TafForecast {
  return taf(id, km / KM_PER_DEGREE_LAT, 0, overrides);
}

/** Latitude due north of (0, 0) whose computed distance is exactly `km`, found by bisection on doubles. */
function latitudeAtExactly(km: number): number {
  let lo = 0;
  let hi = 5;
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    if (calculateDistance(0, 0, mid, 0) < km) lo = mid;
    else hi = mid;
  }
  for (const lat of [lo, hi]) {
    if (calculateDistance(0, 0, lat, 0) === km) return lat;
  }
  throw new Error(`no latitude at exactly ${km} km`);
}

describe('pickNearestTaf', () => {
  it('picks the nearest of several candidates, wherever it sits in the list', () => {
    const pick = pickNearestTaf([tafAtKm('KFAR', 80), tafAtKm('KNEAR', 30), tafAtKm('KMID', 55)], 0, 0, NOW);
    expect(pick?.taf.icaoId).toBe('KNEAR');
    expect(pick?.distanceKm).toBeCloseTo(30, 0);
  });

  it('resolves an exact distance tie to input order', () => {
    const a = tafAtKm('KAAA', 40);
    const b = tafAtKm('KBBB', 40);
    expect(pickNearestTaf([a, b], 0, 0, NOW)?.taf.icaoId).toBe('KAAA');
    expect(pickNearestTaf([b, a], 0, 0, NOW)?.taf.icaoId).toBe('KBBB');
  });

  it('gives the bearing as a 16-point direction', () => {
    expect(pickNearestTaf([tafAtKm('KNORT', 20)], 0, 0, NOW)?.bearing).toBe('N');
    expect(pickNearestTaf([taf('KEAST', 0, 0.2)], 0, 0, NOW)?.bearing).toBe('E');
  });

  it('refuses a candidate whose forecast has expired', () => {
    const expired = tafAtKm('KOLD', 10, { validTimeTo: NOW_S - 1 });
    const atNow = tafAtKm('KEDG', 10, { validTimeTo: NOW_S });
    const live = tafAtKm('KLIV', 60);
    expect(pickNearestTaf([expired, atNow, live], 0, 0, NOW)?.taf.icaoId).toBe('KLIV');
  });

  it('reads validTimeTo as epoch seconds', () => {
    // 6 h ahead in seconds would be long past if misread as milliseconds.
    expect(pickNearestTaf([tafAtKm('KSEC', 10)], 0, 0, NOW)).not.toBeNull();
  });

  it('refuses a candidate with no usable coordinates or no raw text', () => {
    const noLat = tafAtKm('KNOLA', 10, { lat: null });
    const nanLon = tafAtKm('KNANL', 10, { lon: NaN });
    const empty = tafAtKm('KEMPT', 10, { rawTAF: '' });
    const missing = tafAtKm('KMISS', 10, { rawTAF: null });
    expect(pickNearestTaf([noLat, nanLon, empty, missing], 0, 0, NOW)).toBeNull();
  });

  it('returns null for an empty list', () => {
    expect(pickNearestTaf([], 0, 0, NOW)).toBeNull();
  });

  it('pins the distance constants to their literals', () => {
    expect(NEAR_MAX_KM).toBe(100);
    expect(FAR_MAX_KM).toBe(250);
    expect(SEARCH_TIERS).toEqual([0.5, 2.0, 5.0]);
  });

  it('marks a pick far only beyond 100 km (literal rows)', () => {
    expect(pickNearestTaf([tafAtKm('KIN', 99)], 0, 0, NOW)?.far).toBe(false);
    expect(pickNearestTaf([tafAtKm('KOUT', 101)], 0, 0, NOW)?.far).toBe(true);
  });

  it('returns null beyond 250 km and a pick just inside it (literal rows)', () => {
    expect(pickNearestTaf([tafAtKm('KIN', 249)], 0, 0, NOW)?.taf.icaoId).toBe('KIN');
    expect(pickNearestTaf([tafAtKm('KOUT', 251)], 0, 0, NOW)).toBeNull();
  });

  it('treats exactly 100 km as near and exactly 250 km as in range (the bounds are exclusive above)', () => {
    expect(pickNearestTaf([taf('K100', latitudeAtExactly(100), 0)], 0, 0, NOW)?.far).toBe(false);
    expect(pickNearestTaf([taf('K250', latitudeAtExactly(250), 0)], 0, 0, NOW)?.taf.icaoId).toBe('K250');
  });

  describe('tier acceptance', () => {
    it('refuses a 60 km pick at the 0.5 degree tier and accepts 50 km', () => {
      expect(pickNearestTaf([tafAtKm('K60', 60)], 0, 0, NOW, 0.5)).toBeNull();
      const pick = pickNearestTaf([tafAtKm('K50', 50)], 0, 0, NOW, 0.5);
      expect(pick?.taf.icaoId).toBe('K50');
      expect(pick?.tierDegrees).toBe(0.5);
    });

    it('refuses 230 km at the 2 degree tier and accepts 200 km', () => {
      expect(pickNearestTaf([tafAtKm('K230', 230)], 0, 0, NOW, 2.0)).toBeNull();
      expect(pickNearestTaf([tafAtKm('K200', 200)], 0, 0, NOW, 2.0)?.taf.icaoId).toBe('K200');
    });

    it('accepts up to the far bound at the last tier', () => {
      expect(pickNearestTaf([tafAtKm('K240', 240)], 0, 0, NOW, 5.0)?.taf.icaoId).toBe('K240');
      expect(pickNearestTaf([tafAtKm('K260', 260)], 0, 0, NOW, 5.0)).toBeNull();
    });

    it('accepts a pick just inside the tier circle the box holds and refuses one just outside', () => {
      const edgeKm = 0.5 * KM_PER_ARC_DEGREE;
      expect(pickNearestTaf([tafAtKm('KIN', edgeKm - 0.01)], 0, 0, NOW, 0.5)?.taf.icaoId).toBe('KIN');
      expect(pickNearestTaf([tafAtKm('KOUT', edgeKm + 0.01)], 0, 0, NOW, 0.5)).toBeNull();
    });

    it('omits tierDegrees from the result when none was given', () => {
      const pick = pickNearestTaf([tafAtKm('K10', 10)], 0, 0, NOW);
      expect(pick).not.toBeNull();
      expect('tierDegrees' in (pick as object)).toBe(false);
    });
  });
});

/** Decimal places in a number's shortest printed form (what the service puts in the URL). */
function edgeDecimals(value: number): number {
  const text = String(value);
  expect(text).not.toMatch(/e/i);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

/** A spread of latitudes, the antimeridian both sides, and both poles. */
const BOX_POINTS: Array<[number, number]> = [
  [78.25, 22.0], [40, -74.1234567], [0, 0], [0, 103.8198], [-17, 179.9], [-17, -179.9],
  [33.749, -84.388], [-48.9, -123.4], [61.2181, -149.9003], [89.99, 10], [90, 0], [-90, 0]
];

describe('tafSearchBox', () => {
  it('is wider in longitude at 78N than at the equator', () => {
    const [polar] = tafSearchBox(78.25, 22.0, 5.0);
    const [equator] = tafSearchBox(0, 22.0, 5.0);
    expect(polar.maxLon - polar.minLon).toBeGreaterThan(equator.maxLon - equator.minLon);
  });

  it('contains Svalbard ENSB, which the square box missed', () => {
    const boxes = tafSearchBox(78.25, 22.0, 5.0);
    expect(boxes).toHaveLength(1);
    const [box] = boxes;
    expect(15.466).toBeGreaterThanOrEqual(box.minLon);
    expect(15.466).toBeLessThanOrEqual(box.maxLon);
    expect(78.246).toBeGreaterThanOrEqual(box.minLat);
    expect(78.246).toBeLessThanOrEqual(box.maxLat);
  });

  it('is plus or minus the tier on both axes at the equator', () => {
    expect(tafSearchBox(0, 10, 2.0)).toEqual([{ minLat: -2, minLon: 8, maxLat: 2, maxLon: 12 }]);
  });

  it('splits into two slices that meet at 180 east of the line', () => {
    const boxes = tafSearchBox(-17.0, 179.9, 5.0);
    expect(boxes).toHaveLength(2);
    expect(boxes[0].maxLon).toBe(180);
    expect(boxes[0].minLon).toBeLessThan(179.9);
    expect(boxes[1].minLon).toBe(-180);
    expect(boxes[1].maxLon).toBeGreaterThan(-179.9);
    expect(boxes[1].maxLon).toBeLessThan(-170);
  });

  it('splits into two slices west of the line', () => {
    const boxes = tafSearchBox(-17.0, -179.9, 5.0);
    expect(boxes).toHaveLength(2);
    expect(boxes[0].maxLon).toBe(180);
    expect(boxes[0].minLon).toBeGreaterThan(170);
    expect(boxes[1].minLon).toBe(-180);
    expect(boxes[1].maxLon).toBeGreaterThan(-179.9);
  });

  it('returns one box at longitude 0 at the same latitude', () => {
    expect(tafSearchBox(-17.0, 0, 5.0)).toHaveLength(1);
  });

  it('covers the whole longitude range when the half-width reaches 180', () => {
    expect(tafSearchBox(89, 10, 20)).toEqual([{ minLat: 69, minLon: -180, maxLat: 90, maxLon: 180 }]);
  });

  it('rounds every edge outward to at most 4 decimal places and contains the unrounded box, every tier', () => {
    for (const tier of SEARCH_TIERS) {
      for (const [lat, lon] of BOX_POINTS) {
        const boxes = tafSearchBox(lat, lon, tier);
        for (const box of boxes) {
          for (const edge of [box.minLat, box.minLon, box.maxLat, box.maxLon]) {
            expect(edgeDecimals(edge), `${lat},${lon} tier ${tier} edge ${edge}`).toBeLessThanOrEqual(4);
          }
          expect(box.minLat).toBeLessThanOrEqual(Math.max(-90, lat - tier));
          expect(box.maxLat).toBeGreaterThanOrEqual(Math.min(90, lat + tier));
          expect(box.minLat).toBeGreaterThanOrEqual(-90);
          expect(box.maxLat).toBeLessThanOrEqual(90);
          expect(box.minLon).toBeGreaterThanOrEqual(-180);
          expect(box.maxLon).toBeLessThanOrEqual(180);
        }
      }
    }
  });

  it('spans every longitude and reaches the pole at 89.99N, 90N and 90S, every tier', () => {
    for (const tier of SEARCH_TIERS) {
      expect(tafSearchBox(89.99, 10, tier)).toEqual([
        { minLat: Math.floor((89.99 - tier) * 1e4) / 1e4, minLon: -180, maxLat: 90, maxLon: 180 }
      ]);
      expect(tafSearchBox(90, 0, tier)).toEqual([{ minLat: 90 - tier, minLon: -180, maxLat: 90, maxLon: 180 }]);
      expect(tafSearchBox(-90, 0, tier)).toEqual([{ minLat: -90, minLon: -180, maxLat: -90 + tier, maxLon: 180 }]);
    }
  });

  it('prints the R3 box at 78.25N with 4 decimals at most (the AWC refuses 7)', () => {
    const [box] = tafSearchBox(78.25, 22.0, 5.0);
    expect(edgeDecimals(box.minLon)).toBeLessThanOrEqual(4);
    expect(edgeDecimals(box.maxLon)).toBeLessThanOrEqual(4);
    expect(box.minLon).toBeLessThanOrEqual(22.0 - 5.0 / Math.cos((78.25 * Math.PI) / 180));
  });

  it('clamps latitude to plus or minus 90', () => {
    const [box] = tafSearchBox(88, 0, 5.0);
    expect(box.maxLat).toBe(90);
    const [south] = tafSearchBox(-88, 0, 5.0);
    expect(south.minLat).toBe(-90);
  });
});

/** The point `km` along the great circle from (lat, lon) at `bearing` degrees, on the 6371 km sphere. */
function destination(lat: number, lon: number, km: number, bearing: number): [number, number] {
  const r = Math.PI / 180;
  const delta = km / 6371;
  const phi = lat * r;
  const theta = bearing * r;
  const lat2 = Math.asin(Math.sin(phi) * Math.cos(delta) + Math.cos(phi) * Math.sin(delta) * Math.cos(theta));
  const lon2 =
    lon * r +
    Math.atan2(Math.sin(theta) * Math.sin(delta) * Math.cos(phi), Math.cos(delta) - Math.sin(phi) * Math.sin(lat2));
  const lonDeg = ((((lon2 / r + 180) % 360) + 360) % 360) - 180;
  return [lat2 / r, lonDeg];
}

const inAnyBox = (boxes: ReturnType<typeof tafSearchBox>, lat: number, lon: number): boolean =>
  boxes.some((b) => lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon);

/** Latitudes the containment rows sweep, poleward edges included (codex-BLOCKER-1, claude-MAJOR-3). */
const CAP_LATITUDES = [0, 40, 60, 78.25, 85, 86, 88, 89.5, -89.5];

describe('tafSearchBox contains the circle each tier promises', () => {
  it('holds every point at 36 bearings on the tier radius, every tier, both sides of the antimeridian', () => {
    for (const tier of SEARCH_TIERS) {
      const radiusKm = tier * KM_PER_ARC_DEGREE - 0.001;
      for (const lat of CAP_LATITUDES) {
        for (const lon of [0, 179.9, -179.9]) {
          const boxes = tafSearchBox(lat, lon, tier);
          for (let bearing = 0; bearing < 360; bearing += 10) {
            const [pLat, pLon] = destination(lat, lon, radiusKm, bearing);
            expect(calculateDistance(lat, lon, pLat, pLon)).toBeLessThanOrEqual(tier * KM_PER_ARC_DEGREE);
            expect(inAnyBox(boxes, pLat, pLon), `${lat},${lon} tier ${tier} bearing ${bearing}`).toBe(true);
          }
        }
      }
    }
  });

  it('holds the 250 km circle at the last tier at every swept latitude', () => {
    for (const lat of CAP_LATITUDES) {
      const boxes = tafSearchBox(lat, 0, SEARCH_TIERS[SEARCH_TIERS.length - 1]);
      for (let bearing = 0; bearing < 360; bearing += 10) {
        const [pLat, pLon] = destination(lat, 0, FAR_MAX_KM - 0.001, bearing);
        expect(inAnyBox(boxes, pLat, pLon), `${lat} bearing ${bearing}`).toBe(true);
      }
    }
  });

  it('finds an Amundsen-South-Pole-style airport 58 km away across the pole from (-89.5, 0)', () => {
    const nzsp = taf('NZSP', -89.98, 180);
    const distanceKm = calculateDistance(-89.5, 0, -89.98, 180);
    expect(distanceKm).toBeGreaterThan(55);
    expect(distanceKm).toBeLessThan(60);
    // The 0.5 degree tier (55.6 km) does not promise it; the 2 degree tier does.
    expect(pickNearestTaf([nzsp], -89.5, 0, NOW, 0.5)).toBeNull();
    const boxes = tafSearchBox(-89.5, 0, 2.0);
    expect(inAnyBox(boxes, -89.98, 180)).toBe(true);
    expect(pickNearestTaf([nzsp], -89.5, 0, NOW, 2.0)?.taf.icaoId).toBe('NZSP');
  });

  it('is the same box as sphericalCapBoxes at the tier arc', () => {
    expect(tafSearchBox(52.5, -1.25, 2.0)).toEqual(sphericalCapBoxes(52.5, -1.25, 2.0));
  });
});

function group(overrides: Partial<TafForecastGroup> = {}): TafForecastGroup {
  return { timeFrom: NOW_S, timeTo: NOW_S + 3600, fcstChange: null, ...overrides };
}

function decode(...groups: TafForecastGroup[]) {
  return decodeTafGroups(taf('KTST', 0, 0, { fcsts: groups }));
}

describe('roundBoxOutward', () => {
  const BOX = { minLat: 37.82061, minLon: -10.29123, maxLat: 39.61944, maxLon: -7.98881 };

  it('gives four decimals with no second argument, and the number asked for with one', () => {
    expect(roundBoxOutward(BOX)).toEqual({ minLat: 37.8206, minLon: -10.2913, maxLat: 39.6195, maxLon: -7.9888 });
    expect(roundBoxOutward(BOX, 2)).toEqual({ minLat: 37.82, minLon: -10.3, maxLat: 39.62, maxLon: -7.98 });
  });

  it('never shrinks a box at 2 decimals, and grows no edge by more than 0.01 degrees', () => {
    for (let i = 0; i < 2000; i++) {
      // Both plain two-decimal values and longer ones.
      const step = i % 2 === 0 ? i / 100 : i * 0.0071713;
      const box = { minLat: -60 + step, minLon: -170 + step, maxLat: 60 + step, maxLon: 150 + step };
      const rounded = roundBoxOutward(box, 2);
      for (const [edge, wanted] of [
        [rounded.minLat, box.minLat],
        [rounded.minLon, box.minLon],
        [-rounded.maxLat, -box.maxLat],
        [-rounded.maxLon, -box.maxLon]
      ]) {
        expect(edge).toBeLessThanOrEqual(wanted);
        expect(wanted - edge).toBeLessThan(0.0101);
        expect(String(edge)).toMatch(/^-?\d+(\.\d{1,2})?$/);
      }
    }
  });

  it('clamps at 90 and 180 at 2 decimals', () => {
    expect(roundBoxOutward({ minLat: -89.999, minLon: -179.999, maxLat: 89.999, maxLon: 179.999 }, 2)).toEqual({
      minLat: -90, minLon: -180, maxLat: 90, maxLon: 180
    });
    expect(roundBoxOutward({ minLat: -91, minLon: -181, maxLat: 91, maxLon: 181 }, 2)).toEqual({
      minLat: -90, minLon: -180, maxLat: 90, maxLon: 180
    });
  });
});

describe('decodeTafGroups', () => {
  it('maps a null change to the initial group and keeps other changes', () => {
    const { groups } = decode(
      group(),
      group({ fcstChange: 'FM' }),
      group({ fcstChange: 'TEMPO' }),
      group({ fcstChange: 'BECMG', timeBec: NOW_S + 7200 }),
      group({ fcstChange: 'PROB', probability: 30 }),
      group({ fcstChange: 'XYZ' })
    );
    expect(groups.map(g => g.change)).toEqual(['initial', 'FM', 'TEMPO', 'BECMG', 'PROB', 'XYZ']);
    expect(groups[3].becomingMs).toBe((NOW_S + 7200) * 1000);
    expect(groups[4].probability).toBe(30);
    expect(groups[0].probability).toBeUndefined();
  });

  it('converts window seconds to milliseconds', () => {
    const { groups } = decode(group());
    expect(groups[0].fromMs).toBe(NOW_S * 1000);
    expect(groups[0].toMs).toBe((NOW_S + 3600) * 1000);
  });

  it('skips and counts a group with a non-finite window', () => {
    const result = decode(group({ timeFrom: null }), group({ timeTo: NaN }), group());
    expect(result.groups).toHaveLength(1);
    expect(result.skipped).toBe(2);
  });

  it('reads variable wind, numeric wind and calm wind (0 is a reading)', () => {
    const { groups } = decode(
      group({ wdir: 'VRB', wspd: 5, wgst: 15 }),
      group({ wdir: 270, wspd: 0 }),
      group({ wdir: null, wspd: null, wgst: null })
    );
    expect(groups[0]).toMatchObject({ windDirection: 'variable', windSpeedKt: 5, gustKt: 15 });
    expect(groups[1].windDirection).toBe(270);
    expect(groups[1].windSpeedKt).toBe(0);
    expect(groups[2].windDirection).toBeUndefined();
    expect(groups[2].windSpeedKt).toBeUndefined();
    expect(groups[2].gustKt).toBeUndefined();
  });

  it('keeps the plus qualifier on visibility', () => {
    const { groups } = decode(group({ visib: '6+' }), group({ visib: 0.38 }), group({ visib: null }));
    expect(groups[0].visibility).toEqual({ miles: 6, qualifier: 'plus' });
    expect(groups[1].visibility).toEqual({ miles: 0.38 });
    expect(groups[2].visibility).toBeUndefined();
  });

  it('takes the lowest BKN/OVC/OVX base as the ceiling and ignores SCT, FEW and NSC', () => {
    const { groups } = decode(
      group({
        clouds: [
          { cover: 'SCT', base: 800 },
          { cover: 'OVC', base: 5000 },
          { cover: 'BKN', base: 2500 }
        ]
      }),
      group({ clouds: [{ cover: 'SCT', base: 1000 }, { cover: 'FEW', base: 500 }] }),
      group({ clouds: [{ cover: 'NSC', base: null }] })
    );
    expect(groups[0].ceilingFt).toBe(2500);
    expect(groups[1].ceilingFt).toBeUndefined();
    expect(groups[2].ceilingFt).toBeUndefined();
  });

  it('treats a vertical visibility as a ceiling, and the lower of it and a layer', () => {
    const { groups } = decode(
      group({ vertVis: 200, clouds: [{ cover: 'OVX', base: null, type: null }] }),
      group({ vertVis: 300, clouds: [{ cover: 'BKN', base: 1000 }] }),
      group({ vertVis: 900, clouds: [{ cover: 'BKN', base: 400 }] })
    );
    expect(groups[0].ceilingFt).toBe(200);
    expect(groups[1].ceilingFt).toBe(300);
    expect(groups[2].ceilingFt).toBe(400);
  });

  it('treats absent, null and empty clouds as not stated (the AWC sends [] for a group with no cloud group)', () => {
    const { groups } = decode(group(), group({ clouds: [] }), group({ clouds: null }));
    expect(groups.map(g => g.cloudsStated)).toEqual([false, false, false]);
    expect(groups.every(g => g.ceilingFt === undefined)).toBe(true);
  });

  it('counts an explicit NSC, SKC or non-ceiling layer as stated', () => {
    const { groups } = decode(
      group({ clouds: [{ cover: 'NSC' }] }),
      group({ clouds: [{ cover: 'SKC', base: null }] }),
      group({ clouds: [{ cover: 'SCT', base: 3000 }] })
    );
    expect(groups.map(g => g.cloudsStated)).toEqual([true, true, true]);
    expect(groups.every(g => g.ceilingFt === undefined)).toBe(true);
  });

  it('keeps a non-empty weather string and drops an empty one', () => {
    const { groups } = decodeTafGroups(
      taf('KTST', 0, 0, {
        rawTAF: 'TAF KTST 281720Z 2818/2918 18010KT -DZ FG',
        fcsts: [group({ wxString: '-DZ FG' }), group({ wxString: '' }), group({ wxString: null })]
      })
    );
    expect(groups[0].weather).toBe('-DZ FG');
    expect(groups[1].weather).toBeUndefined();
    expect(groups[2].weather).toBeUndefined();
  });

  describe('weather tokens against the raw TAF', () => {
    const withRaw = (rawTAF: string, wxString: string) =>
      decodeTafGroups(taf('NZSP', 0, 0, { rawTAF, fcsts: [group({ wxString })] })).groups[0].weather;

    it('drops GR when the raw text only has GRID (NZSP)', () => {
      expect(withRaw('TAF NZSP 281720Z 2818/2918 QNH2882INS ALL WINDS GRID', 'GR')).toBeUndefined();
    });

    it('keeps a real +TSRA present in the raw text', () => {
      expect(withRaw('TAF KTST 281720Z 2818/2918 18010KT TEMPO 2902/2906 +TSRA', '+TSRA')).toBe('+TSRA');
    });

    it('keeps -RA and drops GR from a mixed string', () => {
      expect(withRaw('TAF KTST 281720Z 2818/2918 18010KT -RA GRID', '-RA GR')).toBe('-RA');
    });
  });

  it('returns no groups when fcsts is absent', () => {
    expect(decodeTafGroups(taf('KTST', 0, 0, { fcsts: null }))).toEqual({
      groups: [],
      truncated: false,
      skipped: 0
    });
  });

  it('caps the decoded groups at 40 and flags it', () => {
    expect(MAX_TAF_GROUPS).toBe(40);
    const forty = decodeTafGroups(taf('KTST', 0, 0, { fcsts: Array.from({ length: 40 }, () => group()) }));
    expect(forty.truncated).toBe(false);
    expect(forty.groups).toHaveLength(40);
    const over = decodeTafGroups(taf('KTST', 0, 0, { fcsts: Array.from({ length: 41 }, () => group()) }));
    expect(over.truncated).toBe(true);
    expect(over.groups).toHaveLength(40);
  });
});
