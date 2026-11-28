import { describe, it, expect } from 'vitest';
import {
  pirepSearchBox,
  selectPireps,
  PIREP_RADIUS_KM,
  PIREP_MAX_AGE_HOURS,
  PIREP_LIST_CAP,
  KM_PER_NAUTICAL_MILE,
  PIREP_UPSTREAM_ROW_CEILING
} from '../../src/utils/pilotReports.js';
import type { PilotReport } from '../../src/types/aviationWeather.js';

const NOW = new Date('2026-11-28T12:00:00Z');
const NOW_S = NOW.getTime() / 1000;
const LAT = 40;
const LON = -100;
/** Degrees of latitude per kilometre on the meridian (6371 km sphere). */
const DEG_PER_KM = 180 / (Math.PI * 6371);

function row(overrides: Partial<PilotReport> = {}): PilotReport {
  return { obsTime: NOW_S - 600, lat: LAT, lon: LON, rawOb: 'RAW', ...overrides };
}

describe('constants', () => {
  it('equal the settled literals', () => {
    expect(PIREP_RADIUS_KM).toBe(185.2);
    expect(PIREP_MAX_AGE_HOURS).toBe(3);
    expect(PIREP_LIST_CAP).toBe(10);
    expect(KM_PER_NAUTICAL_MILE).toBe(1.852);
    expect(PIREP_UPSTREAM_ROW_CEILING).toBe(400);
  });
});

describe('selectPireps ordering', () => {
  it('sorts newest first with distinct times and keeps input order on a tie', () => {
    const rows = [
      row({ obsTime: NOW_S - 3000, rawOb: 'older' }),
      row({ obsTime: NOW_S - 600, rawOb: 'tie-first' }),
      row({ obsTime: NOW_S - 1200, rawOb: 'middle' }),
      row({ obsTime: NOW_S - 600, rawOb: 'tie-second' }),
      row({ obsTime: NOW_S - 100, rawOb: 'newest' })
    ];
    const { listed } = selectPireps(rows, LAT, LON, NOW);
    expect(listed.map((p) => p.raw)).toEqual(['newest', 'tie-first', 'tie-second', 'middle', 'older']);
  });

  it('lists ten and counts the other three of 13 usable rows', () => {
    const rows = Array.from({ length: 13 }, (_, i) => row({ obsTime: NOW_S - 60 * (i + 1), rawOb: `r${i}` }));
    const result = selectPireps(rows, LAT, LON, NOW);
    expect(result.listed).toHaveLength(10);
    expect(result.moreCount).toBe(3);
    expect(result.listed[9].raw).toBe('r9');
  });

  it('lists exactly ten with no remainder at ten rows', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row({ obsTime: NOW_S - 60 * (i + 1) }));
    const result = selectPireps(rows, LAT, LON, NOW);
    expect(result.listed).toHaveLength(10);
    expect(result.moreCount).toBe(0);
  });

  it('treats a future-dated report as current and sorts it first', () => {
    const rows = [row({ obsTime: NOW_S - 60, rawOb: 'now' }), row({ obsTime: NOW_S + 900, rawOb: 'future' })];
    const { listed } = selectPireps(rows, LAT, LON, NOW);
    expect(listed.map((p) => p.raw)).toEqual(['future', 'now']);
  });
});

describe('selectPireps radius and age boundaries', () => {
  it('keeps a report 185.0 km out and drops one 185.4 km out', () => {
    const inside = row({ lat: LAT + 185.0 * DEG_PER_KM, rawOb: 'inside' });
    const outside = row({ lat: LAT + 185.4 * DEG_PER_KM, rawOb: 'outside' });
    const { listed } = selectPireps([inside, outside], LAT, LON, NOW);
    expect(listed.map((p) => p.raw)).toEqual(['inside']);
  });

  it('keeps a report exactly 10800 s old and drops one 10801 s old', () => {
    const edge = row({ obsTime: NOW_S - 10800, rawOb: 'edge' });
    const past = row({ obsTime: NOW_S - 10801, rawOb: 'past' });
    const { listed } = selectPireps([edge, past], LAT, LON, NOW);
    expect(listed.map((p) => p.raw)).toEqual(['edge']);
  });

  it('does not count a stale or distant row as unusable', () => {
    const result = selectPireps([row({ obsTime: NOW_S - 20000 }), row({ lat: LAT + 5 })], LAT, LON, NOW);
    expect(result.unusable).toBe(0);
    expect(result.listed).toEqual([]);
  });
});

describe('selectPireps usability', () => {
  it('returns an empty selection for no rows', () => {
    expect(selectPireps([], LAT, LON, NOW)).toEqual({
      listed: [],
      moreCount: 0,
      unusable: 0,
      atUpstreamCeiling: false
    });
  });

  it('counts a null latitude as unusable, not as 0', () => {
    const result = selectPireps([row({ lat: null }), row({ lon: null }), row({ obsTime: null }), row()], LAT, LON, NOW);
    expect(result.unusable).toBe(3);
    expect(result.listed).toHaveLength(1);
  });

  it('keeps a report at latitude 0 and longitude 0 as usable', () => {
    const result = selectPireps([row({ lat: 0, lon: 0 })], 0, 0, NOW);
    expect(result.unusable).toBe(0);
    expect(result.listed).toHaveLength(1);
  });

  it('sets atUpstreamCeiling at 400 rows and not at 399', () => {
    const make = (n: number) => Array.from({ length: n }, () => row({ lat: null }));
    expect(selectPireps(make(400), LAT, LON, NOW).atUpstreamCeiling).toBe(true);
    expect(selectPireps(make(399), LAT, LON, NOW).atUpstreamCeiling).toBe(false);
  });
});

describe('selectPireps row content', () => {
  it('reports distance in nautical miles and a 16-point bearing from the point', () => {
    const { listed } = selectPireps([row({ lat: LAT + 100 * DEG_PER_KM })], LAT, LON, NOW);
    expect(listed[0].distanceNm).toBeCloseTo(100 / 1.852, 1);
    expect(listed[0].bearing).toBe('N');
  });

  it('renders the flight level only when above zero', () => {
    const rows = [
      row({ fltLvl: 0, rawOb: 'zero', obsTime: NOW_S - 100 }),
      row({ fltLvl: 350, rawOb: 'num', obsTime: NOW_S - 200 }),
      row({ fltLvl: '240', rawOb: 'str', obsTime: NOW_S - 300 }),
      row({ fltLvl: null, rawOb: 'null', obsTime: NOW_S - 400 }),
      row({ fltLvl: '', rawOb: 'empty', obsTime: NOW_S - 500 })
    ];
    const byRaw = Object.fromEntries(selectPireps(rows, LAT, LON, NOW).listed.map((p) => [p.raw, p]));
    expect(byRaw.zero.flightLevel).toBeUndefined();
    expect('flightLevel' in byRaw.zero).toBe(false);
    expect(byRaw.num.flightLevel).toBe(350);
    expect(byRaw.str.flightLevel).toBe(240);
    expect(byRaw.null.flightLevel).toBeUndefined();
    expect(byRaw.empty.flightLevel).toBeUndefined();
  });

  it('keeps NEG as reported and adds the type when present', () => {
    const { listed } = selectPireps(
      [
        row({ tbInt1: 'NEG', icgInt1: 'NEG', icgType1: '' }),
        row({ tbInt1: 'MOD', tbType1: 'CAT', icgInt1: 'LGT', icgType1: 'RIME', obsTime: NOW_S - 700 }),
        row({ obsTime: NOW_S - 800 })
      ],
      LAT,
      LON,
      NOW
    );
    expect(listed[0].turbulence).toBe('NEG');
    expect(listed[0].icing).toBe('NEG');
    expect(listed[1].turbulence).toBe('MOD CAT');
    expect(listed[1].icing).toBe('LGT RIME');
    expect(listed[2].turbulence).toBeUndefined();
    expect(listed[2].icing).toBeUndefined();
  });

  it('flags only Urgent PIREP as urgent and carries aircraft and raw text', () => {
    const { listed } = selectPireps(
      [
        row({ pirepType: 'Urgent PIREP', acType: 'B738', rawOb: 'UUA', obsTime: NOW_S - 100 }),
        row({ pirepType: 'PIREP', obsTime: NOW_S - 200 }),
        row({ pirepType: 'AIREP', obsTime: NOW_S - 300 })
      ],
      LAT,
      LON,
      NOW
    );
    expect(listed.map((p) => p.urgent)).toEqual([true, false, false]);
    expect(listed[0].aircraft).toBe('B738');
    expect(listed[0].raw).toBe('UUA');
  });
});

/** Decimal places in a number's shortest printed form (what the service puts in the URL). */
function decimals(value: number): number {
  const text = String(value);
  expect(text).not.toMatch(/e/i);
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

/** A spread of latitudes, the antimeridian both sides, and both poles. */
const POINTS: Array<[number, number]> = [
  [78.25, 22.0], [40, -74.1234567], [0, 0], [0, 103.8198], [-17, 179.9], [-17, -179.9],
  [52, 179.9], [33.749, -84.388], [-48.9, -123.4], [61.2181, -149.9003], [89.99, 10], [90, 0], [-90, 0]
];

describe('pirepSearchBox', () => {
  it('is wider in longitude at 60N than at the equator, with the same height', () => {
    const [eq] = pirepSearchBox(0, 10);
    const [high] = pirepSearchBox(60, 10);
    expect(high.maxLon - high.minLon).toBeGreaterThan(eq.maxLon - eq.minLon);
    expect(high.maxLat - high.minLat).toBeCloseTo(eq.maxLat - eq.minLat, 6);
    // Edges are rounded outward to 4 dp (the AWC refuses more than 6), so the
    // height is at least the unrounded one and within two rounding steps of it.
    expect(eq.maxLat - eq.minLat).toBeGreaterThanOrEqual((2 * 185.2) / 111.2);
    expect(eq.maxLat - eq.minLat).toBeCloseTo((2 * 185.2) / 111.2, 3);
  });

  it('is one box away from the date line', () => {
    const boxes = pirepSearchBox(52, 0);
    expect(boxes).toHaveLength(1);
    expect(boxes[0].minLon).toBeLessThan(0);
    expect(boxes[0].maxLon).toBeGreaterThan(0);
  });

  it('is two slices meeting at +180 and -180 at (52.0, 179.9)', () => {
    const boxes = pirepSearchBox(52, 179.9);
    expect(boxes).toHaveLength(2);
    expect(boxes[0].maxLon).toBe(180);
    expect(boxes[0].minLon).toBeGreaterThan(0);
    expect(boxes[1].minLon).toBe(-180);
    expect(boxes[1].maxLon).toBeLessThan(0);
    expect(boxes[0].minLat).toBe(boxes[1].minLat);
    expect(boxes[0].maxLat).toBe(boxes[1].maxLat);
  });

  it('is two slices meeting at -180 and +180 at (52.0, -179.9)', () => {
    const boxes = pirepSearchBox(52, -179.9);
    expect(boxes).toHaveLength(2);
    expect(boxes[0].minLon).toBeGreaterThan(0);
    expect(boxes[0].maxLon).toBe(180);
    expect(boxes[1].minLon).toBe(-180);
    expect(boxes[1].maxLon).toBeLessThan(0);
  });

  it('covers a report 1 degree across the line from (52.0, 179.9)', () => {
    const boxes = pirepSearchBox(52, 179.9);
    const covers = (lat: number, lon: number) =>
      boxes.some((b) => lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon);
    expect(covers(52, -179.1)).toBe(true);
    expect(covers(52, 179.0)).toBe(true);
  });

  it('rounds every edge outward to at most 4 decimal places and contains the unrounded box', () => {
    const half = 185.2 / 111.2;
    for (const [lat, lon] of POINTS) {
      const boxes = pirepSearchBox(lat, lon);
      for (const box of boxes) {
        for (const edge of [box.minLat, box.minLon, box.maxLat, box.maxLon]) {
          expect(decimals(edge), `${lat},${lon} edge ${edge}`).toBeLessThanOrEqual(4);
        }
      }
      // Unrounded box, by the same formula; the rounded boxes must cover it.
      const lonOffset = half / Math.max(Math.cos((lat * Math.PI) / 180), 0.1);
      const minLat = Math.max(-90, lat - half);
      const maxLat = Math.min(90, lat + half);
      for (const box of boxes) {
        expect(box.minLat).toBeLessThanOrEqual(minLat);
        expect(box.maxLat).toBeGreaterThanOrEqual(maxLat);
      }
      if (boxes.length === 1 && lonOffset < 180) {
        expect(boxes[0].minLon).toBeLessThanOrEqual(lon - lonOffset);
        expect(boxes[0].maxLon).toBeGreaterThanOrEqual(lon + lonOffset);
      } else if (boxes.length === 2) {
        const west = lon - lonOffset < -180 ? lon - lonOffset + 360 : lon - lonOffset;
        const east = lon + lonOffset > 180 ? lon + lonOffset - 360 : lon + lonOffset;
        expect(boxes[0].minLon).toBeLessThanOrEqual(west);
        expect(boxes[1].maxLon).toBeGreaterThanOrEqual(east);
      }
    }
  });

  it('stays one finite box at the pole (cosine floor)', () => {
    const boxes = pirepSearchBox(90, 0);
    expect(boxes).toHaveLength(1);
    expect(boxes[0].maxLat).toBe(90);
  });
});
