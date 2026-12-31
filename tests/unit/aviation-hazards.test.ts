/**
 * Tests for SIGMET and G-AIRMET containment at a point
 * (src/utils/aviationHazards.ts). Pure and offline; `now` is always injected
 * (G67), so no captured timestamp can expire under the suite.
 *
 * Clock anchors:
 * - SIGMET rows use `SIG_NOW` = 2026-11-28T21:00:00Z, inside the window of the
 *   live UHMM MAGADAN M11 advisory the antimeridian rows copy
 *   (validTimeFrom 1795896000 = 20:00Z, validTimeTo 1795910400 = 00:00Z).
 * - G-AIRMET rows use the cycle measured in plan GD2: issued 14:45Z, snapshots
 *   at 15:00Z, 18:00Z and 21:00Z for `fore` 0, 3 and 6, read at 20:09Z.
 *
 * Boundary rows are built from literal values, not from the exported
 * constants (G160); one row pins each constant to its literal.
 */

import { describe, it, expect } from 'vitest';
import {
  evaluateSigmets,
  evaluateGAirmets,
  isOutsideGAirmetDomain,
  formatSigmetAltitude,
  formatGAirmetAltitude,
  formatFeet,
  hazardGloss,
  GAIRMET_DOMAIN_BOX,
  GAIRMET_MAX_SNAPSHOT_AGE_MS,
  GAIRMET_MAX_SNAPSHOT_LEAD_MS,
  MAX_HAZARD_ITEMS,
  MAX_RINGS_PER_ADVISORY,
  MAX_VERTICES_PER_RING
} from '../../src/utils/aviationHazards.js';
import type { AwcCoordinate, GAirmetAdvisory, SigmetAdvisory } from '../../src/types/aviationWeather.js';

/** 2026-11-28T20:00:00Z and 2026-11-29T00:00:00Z, epoch seconds (the live M11 window). */
const FROM_S = 1795896000;
const TO_S = 1795910400;
const SIG_NOW = new Date('2026-11-28T21:00:00Z');

/** A closed rectangular ring of `{ lat, lon }` numbers. */
function rect(latMin: number, latMax: number, lonMin: number, lonMax: number): AwcCoordinate[] {
  return [
    { lat: latMin, lon: lonMin },
    { lat: latMin, lon: lonMax },
    { lat: latMax, lon: lonMax },
    { lat: latMax, lon: lonMin },
    { lat: latMin, lon: lonMin }
  ];
}

/** The same ring with string coordinates, as `gairmet` sends them. */
function rectStrings(latMin: number, latMax: number, lonMin: number, lonMax: number): AwcCoordinate[] {
  return rect(latMin, latMax, lonMin, lonMax).map((c) => ({ lat: String(c.lat), lon: String(c.lon) }));
}

function sigmet(overrides: Partial<SigmetAdvisory> = {}): SigmetAdvisory {
  return {
    icaoId: 'KKCI',
    firName: 'KZDV DENVER',
    seriesId: '8',
    hazard: 'CONV',
    qualifier: 'EMBD',
    base: null,
    top: 39000,
    validTimeFrom: FROM_S,
    validTimeTo: TO_S,
    geom: 'AREA',
    coords: rect(38, 42, -106, -102),
    rawSigmet: 'CONVECTIVE SIGMET 8C',
    ...overrides
  };
}

/** The live UHMM MAGADAN M11 `AREAS` item (2026-11-28), rings at 171…180 and 180…190.5. */
function magadan(overrides: Partial<SigmetAdvisory> = {}): SigmetAdvisory {
  return sigmet({
    icaoId: 'RUMG',
    firName: 'UHMM MAGADAN',
    seriesId: 'M11',
    hazard: 'ICE',
    qualifier: 'SEV',
    base: 0,
    top: 7000,
    geom: 'AREAS',
    coords: [
      [
        { lon: 180, lat: 74.245 },
        { lon: 180, lat: 64 },
        { lon: 173, lat: 64 },
        { lon: 171, lat: 66.55 },
        { lon: 171, lat: 67.5 },
        { lon: 176.833, lat: 67.5 },
        { lon: 176, lat: 70 },
        { lon: 176, lat: 74.333 },
        { lon: 180, lat: 74.245 }
      ],
      [
        { lon: 180, lat: 74.245 },
        { lon: 180, lat: 64 },
        { lon: 185, lat: 64 },
        { lon: 187.642, lat: 64.047 },
        { lon: 190.5, lat: 65 },
        { lon: 190.5, lat: 68 },
        { lon: 190.5, lat: 74.012 },
        { lon: 180, lat: 74.245 }
      ]
    ],
    ...overrides
  });
}

function gairmet(
  validTime: string,
  forecastHour: number,
  coords: AwcCoordinate[],
  overrides: Partial<GAirmetAdvisory> = {}
): GAirmetAdvisory {
  return {
    product: 'SIERRA',
    hazard: 'IFR',
    tag: '1W',
    forecastHour,
    validTime,
    issueTime: 1795877100,
    geometryType: 'AREA',
    severity: null,
    status: 'NRML',
    due_to: 'CIG BLW 010/VIS BLW 3SM BR',
    base: null,
    top: null,
    coords,
    ...overrides
  };
}

const T15 = '2026-11-28T15:00:00.000Z';
const T18 = '2026-11-28T18:00:00.000Z';
const T21 = '2026-11-28T21:00:00.000Z';
const T00 = '2026-11-29T00:00:00.000Z';
const T03 = '2026-11-29T03:00:00.000Z';
const MS15 = Date.parse(T15);
const MS18 = Date.parse(T18);
const MS21 = Date.parse(T21);

/** One cycle (issued 14:45Z), one distinct area per snapshot so a wrong pick is visible. */
function cycle15(): GAirmetAdvisory[] {
  return [
    gairmet(T15, 0, rectStrings(30, 32, -100, -98), { tag: 'A15' }),
    gairmet(T18, 3, rectStrings(34, 36, -100, -98), { tag: 'B18' }),
    gairmet(T21, 6, rectStrings(38, 40, -100, -98), { tag: 'C21' })
  ];
}
/**
 * The evaluator takes the `fore` pulls unflattened (review claude-MAJOR-4). These rows were
 * written as a union; this splits them back into one pull per forecast hour, which is how the
 * feed answers, and makes no empty pull.
 */
function byHour(items: GAirmetAdvisory[]): GAirmetAdvisory[][] {
  const pulls = new Map<unknown, GAirmetAdvisory[]>();
  for (const item of items) {
    const pull = pulls.get(item.forecastHour) ?? [];
    pull.push(item);
    pulls.set(item.forecastHour, pull);
  }
  return [...pulls.values()];
}

const IN_15 = [31, -99] as const;
const IN_18 = [35, -99] as const;
const IN_21 = [39, -99] as const;

describe('constants', () => {
  it('pins each bound to its literal', () => {
    expect(MAX_HAZARD_ITEMS).toBe(2000);
    expect(MAX_RINGS_PER_ADVISORY).toBe(64);
    expect(MAX_VERTICES_PER_RING).toBe(2000);
    expect(GAIRMET_MAX_SNAPSHOT_AGE_MS).toBe(11_700_000);
    expect(GAIRMET_MAX_SNAPSHOT_LEAD_MS).toBe(10_800_000);
  });
});

describe('evaluateSigmets — containment', () => {
  it('lists a current US SIGMET that contains the point', () => {
    const item = sigmet();
    const result = evaluateSigmets([item], 40, -104, SIG_NOW);
    expect(result).toEqual({ status: 'ok', matches: [item], currentCount: 1, untestable: [] });
  });

  it('lists an international AREA SIGMET that contains the point', () => {
    const item = sigmet({ icaoId: 'WAAA', firName: 'WAAF UJUNG PANDANG', hazard: 'VA', coords: rect(2.7, 3.2, 125.1, 125.7) });
    expect(evaluateSigmets([item], 3, 125.4, SIG_NOW).matches).toEqual([item]);
  });

  it('lists an AREAS SIGMET when only its second ring contains the point', () => {
    const item = sigmet({ geom: 'AREAS', coords: [rect(10, 12, 10, 12), rect(20, 22, 20, 22)] });
    expect(evaluateSigmets([item], 21, 21, SIG_NOW).matches).toEqual([item]);
    expect(evaluateSigmets([item], 15, 15, SIG_NOW).matches).toEqual([]);
  });

  it('decides one ring or many by the value, not by the geom label', () => {
    const labelledAreas = sigmet({ geom: 'AREAS', coords: rect(38, 42, -106, -102) });
    const labelledArea = sigmet({ geom: 'AREA', coords: [rect(10, 12, 10, 12), rect(38, 42, -106, -102)] });
    expect(evaluateSigmets([labelledAreas], 40, -104, SIG_NOW).matches).toHaveLength(1);
    expect(evaluateSigmets([labelledArea], 40, -104, SIG_NOW).matches).toHaveLength(1);
  });

  it('counts a point on a ring edge as inside', () => {
    expect(evaluateSigmets([sigmet()], 42, -104, SIG_NOW).matches).toHaveLength(1);
    expect(evaluateSigmets([sigmet()], 40, -106, SIG_NOW).matches).toHaveLength(1);
  });

  it('keeps feed order among several matches and leaves out the ones that do not contain the point', () => {
    const a = sigmet({ seriesId: 'A', coords: rect(38, 42, -106, -102) });
    const elsewhere = sigmet({ seriesId: 'X', coords: rect(10, 12, 10, 12) });
    const b = sigmet({ seriesId: 'B', hazard: 'TURB', coords: rect(39, 41, -105, -103) });
    const result = evaluateSigmets([a, elsewhere, b], 40, -104, SIG_NOW);
    expect(result.matches.map((m) => m.seriesId)).toEqual(['A', 'B']);
    expect(result.currentCount).toBe(3);
  });

  it('uses containment, not distance: a nearby area that misses the point is not listed', () => {
    // 0.2° (about 22 km) east of the ring's east edge.
    expect(evaluateSigmets([sigmet()], 40, -101.8, SIG_NOW).matches).toEqual([]);
  });

  it('uses containment, not distance: a large area lists a point far from every vertex', () => {
    const large = sigmet({ coords: rect(20, 50, -120, -80) });
    expect(evaluateSigmets([large], 35, -100, SIG_NOW).matches).toEqual([large]);
  });
});

describe('evaluateSigmets — validity', () => {
  it('does not list an expired SIGMET or one not yet valid, and does not count them current', () => {
    const expired = sigmet({ validTimeFrom: FROM_S - 7200, validTimeTo: FROM_S });
    const future = sigmet({ validTimeFrom: TO_S, validTimeTo: TO_S + 7200 });
    const result = evaluateSigmets([expired, future], 40, -104, SIG_NOW);
    expect(result).toEqual({ status: 'ok', matches: [], upcoming: [future], currentCount: 0, untestable: [] });
  });

  it('is valid exactly at validTimeFrom (literal epoch)', () => {
    const result = evaluateSigmets([sigmet()], 40, -104, new Date(1795896000000));
    expect(result.matches).toHaveLength(1);
    expect(result.currentCount).toBe(1);
  });

  it('is not valid exactly at validTimeTo (literal epoch)', () => {
    const result = evaluateSigmets([sigmet()], 40, -104, new Date(1795910400000));
    expect(result.matches).toHaveLength(0);
    expect(result.currentCount).toBe(0);
  });

  it('reads the validity times as epoch seconds', () => {
    // Misread as milliseconds, both times fall in January 1970 and the item is expired.
    expect(evaluateSigmets([sigmet()], 40, -104, SIG_NOW).currentCount).toBe(1);
  });

  it('names a SIGMET with a missing or non-numeric validity time as untestable, never valid or expired', () => {
    const noFrom = sigmet({ seriesId: '1', validTimeFrom: null });
    const stringTo = sigmet({ seriesId: '2', validTimeTo: '1795910400' as unknown as number });
    const nanTo = sigmet({ seriesId: '3', validTimeTo: NaN });
    const result = evaluateSigmets([noFrom, stringTo, nanTo], 40, -104, SIG_NOW);
    expect(result.matches).toEqual([]);
    expect(result.currentCount).toBe(0);
    expect(result.untestable).toEqual([
      { firName: 'KZDV DENVER', hazard: 'CONV', seriesId: '1', reason: 'validity' },
      { firName: 'KZDV DENVER', hazard: 'CONV', seriesId: '2', reason: 'validity' },
      { firName: 'KZDV DENVER', hazard: 'CONV', seriesId: '3', reason: 'validity' }
    ]);
  });

  it('a non-empty feed of expired SIGMETs is ok with currentCount 0 (codex-R1 c)', () => {
    const items = [
      sigmet({ seriesId: '1', validTimeTo: FROM_S }),
      sigmet({ seriesId: '2', validTimeFrom: FROM_S - 3600, validTimeTo: FROM_S - 60 })
    ];
    expect(evaluateSigmets(items, 40, -104, SIG_NOW)).toEqual({
      status: 'ok',
      matches: [],
      currentCount: 0,
      untestable: []
    });
  });
});

describe('evaluateSigmets — untestable geometry', () => {
  it('reads string coordinates', () => {
    const item = sigmet({ coords: rectStrings(38, 42, -106, -102) });
    expect(evaluateSigmets([item], 40, -104, SIG_NOW).matches).toEqual([item]);
  });

  it('a null coordinate makes the advisory untestable, and (0, 0) does not match it', () => {
    // Read as 0, the null vertex would be (0, 0), a vertex of the triangle, so the point would be inside.
    const item = sigmet({
      firName: 'FIR NULL',
      hazard: 'TURB',
      seriesId: 'N1',
      coords: [{ lat: 1, lon: -1 }, { lat: 1, lon: 1 }, { lat: null, lon: null }, { lat: 1, lon: -1 }]
    });
    const result = evaluateSigmets([item], 0, 0, SIG_NOW);
    expect(result.matches).toEqual([]);
    expect(result.untestable).toEqual([
      {
        firName: 'FIR NULL',
        hazard: 'TURB',
        seriesId: 'N1',
        reason: 'geometry',
        nearest: { distanceNm: expect.closeTo(84.908, 3), bearing: 'NW' }
      }
    ]);
  });

  it('an empty-string or blank coordinate makes the advisory untestable, and (0, 0) does not match it', () => {
    for (const blank of ['', '  ']) {
      const item = sigmet({
        coords: [{ lat: 1, lon: -1 }, { lat: 1, lon: 1 }, { lat: blank, lon: blank }, { lat: 1, lon: -1 }]
      });
      const result = evaluateSigmets([item], 0, 0, SIG_NOW);
      expect(result.matches).toEqual([]);
      expect(result.untestable).toHaveLength(1);
    }
  });

  it('a non-numeric or out-of-range vertex makes the advisory untestable', () => {
    const bad: AwcCoordinate[][] = [
      [{ lat: 'abc', lon: 1 }, { lat: 1, lon: 2 }, { lat: 2, lon: 2 }],
      [{ lat: 91, lon: 1 }, { lat: 1, lon: 2 }, { lat: 2, lon: 2 }],
      [{ lat: 1, lon: 360.5 }, { lat: 1, lon: 2 }, { lat: 2, lon: 2 }],
      [{ lat: 1, lon: -360 }, { lat: 1, lon: 2 }, { lat: 2, lon: 2 }],
      [{ lat: 1, lon: true as unknown as number }, { lat: 1, lon: 2 }, { lat: 2, lon: 2 }]
    ];
    for (const coords of bad) {
      expect(evaluateSigmets([sigmet({ coords })], 1.5, 1.8, SIG_NOW).untestable).toHaveLength(1);
    }
  });

  it('accepts a longitude of exactly 360 (the top of the range)', () => {
    const item = sigmet({ coords: [{ lat: 0, lon: 350 }, { lat: 0, lon: 360 }, { lat: 10, lon: 360 }, { lat: 10, lon: 350 }] });
    const result = evaluateSigmets([item], 5, -5, SIG_NOW);
    expect(result.untestable).toEqual([]);
    expect(result.matches).toEqual([item]);
  });

  it('names a current SIGMET with a one-vertex ring (the live MHTG VA 4 shape)', () => {
    const item = sigmet({
      icaoId: 'MHTG',
      firName: 'MHCC CENTRAL AMERICAN',
      hazard: 'VA',
      seriesId: '4',
      coords: [{ lon: -90.817, lat: 14.867 }]
    });
    const result = evaluateSigmets([item], 14.867, -90.817, SIG_NOW);
    expect(result.matches).toEqual([]);
    expect(result.currentCount).toBe(1);
    expect(result.untestable).toEqual([
      {
        firName: 'MHCC CENTRAL AMERICAN',
        hazard: 'VA',
        seriesId: '4',
        reason: 'geometry',
        nearest: { distanceNm: 0, bearing: 'N' }
      }
    ]);
  });

  it('an expired SIGMET with a one-vertex ring is not untestable (validity first, codex-R1)', () => {
    const item = sigmet({ validTimeTo: FROM_S, coords: [{ lon: -90.817, lat: 14.867 }] });
    expect(evaluateSigmets([item], 14.867, -90.817, SIG_NOW)).toEqual({
      status: 'ok',
      matches: [],
      currentCount: 0,
      untestable: []
    });
  });

  it('a ring of fewer than three distinct vertices is untestable even when closed', () => {
    const item = sigmet({ coords: [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }, { lat: 1, lon: 1 }] });
    expect(evaluateSigmets([item], 1, 1, SIG_NOW).untestable).toHaveLength(1);
  });

  it('missing coords, an empty list, or a list mixing rings and vertices is untestable', () => {
    const mixed = [rect(38, 42, -106, -102), { lat: 1, lon: 1 }] as unknown as AwcCoordinate[][];
    for (const coords of [null, undefined, [], mixed, [[]]]) {
      const result = evaluateSigmets([sigmet({ coords: coords as SigmetAdvisory['coords'] })], 40, -104, SIG_NOW);
      expect(result.matches).toEqual([]);
      expect(result.untestable).toHaveLength(1);
    }
  });

  it('no matches plus one current SIGMET with an invalid ring names it beside a clean miss (codex-R1 a)', () => {
    const clean = sigmet({ seriesId: 'OK', coords: rect(10, 12, 10, 12) });
    const broken = sigmet({ firName: 'KZMA MIAMI', hazard: 'TS', seriesId: '12E', coords: [{ lat: 25, lon: -80 }] });
    const result = evaluateSigmets([clean, broken], 40, -104, SIG_NOW);
    expect(result.status).toBe('ok');
    expect(result.matches).toEqual([]);
    expect(result.currentCount).toBe(2);
    expect(result.untestable).toEqual([
      {
        firName: 'KZMA MIAMI',
        hazard: 'TS',
        seriesId: '12E',
        reason: 'geometry',
        nearest: { distanceNm: expect.closeTo(1504.304, 3), bearing: 'ESE' }
      }
    ]);
  });

  it('a non-object item is named untestable, not skipped', () => {
    const result = evaluateSigmets([null as unknown as SigmetAdvisory], 40, -104, SIG_NOW);
    expect(result.untestable).toEqual([{ firName: undefined, hazard: undefined, seriesId: undefined, reason: 'validity' }]);
  });
});

describe('evaluateSigmets — bounds (G8)', () => {
  it('a feed of 2,001 items is overflow with no matches, even when one contains the point', () => {
    const items = Array.from({ length: 2001 }, (_, i) =>
      i === 1500 ? sigmet() : sigmet({ coords: rect(10, 12, 10, 12) })
    );
    expect(evaluateSigmets(items, 40, -104, SIG_NOW)).toEqual({
      status: 'overflow',
      matches: [],
      currentCount: 0,
      untestable: []
    });
  });

  it('a feed of exactly 2,000 items is evaluated', () => {
    const items = Array.from({ length: 2000 }, (_, i) =>
      i === 1999 ? sigmet() : sigmet({ coords: rect(10, 12, 10, 12) })
    );
    const result = evaluateSigmets(items, 40, -104, SIG_NOW);
    expect(result.status).toBe('ok');
    expect(result.matches).toHaveLength(1);
  });

  it('an advisory of 65 rings is untestable even when its last ring contains the point; 64 are tested', () => {
    const far = rect(10, 12, 10, 12);
    const over = sigmet({ seriesId: 'R65', coords: [...Array.from({ length: 64 }, () => far), rect(38, 42, -106, -102)] });
    const at = sigmet({ seriesId: 'R64', coords: [...Array.from({ length: 63 }, () => far), rect(38, 42, -106, -102)] });
    const result = evaluateSigmets([over, at], 40, -104, SIG_NOW);
    expect(result.matches.map((m) => m.seriesId)).toEqual(['R64']);
    expect(result.untestable).toEqual([{ firName: 'KZDV DENVER', hazard: 'CONV', seriesId: 'R65', reason: 'bounds' }]);
  });

  it('a ring of 2,001 vertices is untestable; 2,000 are tested', () => {
    function ringOf(n: number): AwcCoordinate[] {
      // n - 1 points on the south edge of a box, then the closing vertex.
      const pts: AwcCoordinate[] = [{ lat: 38, lon: -106 }];
      for (let i = 1; i < n - 3; i++) pts.push({ lat: 38, lon: -106 + (4 * i) / (n - 3) });
      pts.push({ lat: 42, lon: -102 }, { lat: 42, lon: -106 }, { lat: 38, lon: -106 });
      return pts;
    }
    expect(ringOf(2000)).toHaveLength(2000);
    expect(ringOf(2001)).toHaveLength(2001);
    const over = sigmet({ seriesId: 'V2001', coords: ringOf(2001) });
    const at = sigmet({ seriesId: 'V2000', coords: ringOf(2000) });
    const result = evaluateSigmets([over, at], 40, -104, SIG_NOW);
    expect(result.matches.map((m) => m.seriesId)).toEqual(['V2000']);
    expect(result.untestable).toEqual([{ firName: 'KZDV DENVER', hazard: 'CONV', seriesId: 'V2001', reason: 'bounds' }]);
  });

  it('an empty feed is empty-feed, not a clean ok', () => {
    expect(evaluateSigmets([], 40, -104, SIG_NOW)).toEqual({
      status: 'empty-feed',
      matches: [],
      currentCount: 0,
      untestable: []
    });
  });
});

describe('the antimeridian (GD3)', () => {
  it('a ring written in -195..-185 contains 170 through the lon - 360 shift (Z4)', () => {
    const item = sigmet({ coords: rect(10, 20, -195, -185) });
    const result = evaluateSigmets([item], 15, 170, SIG_NOW);
    expect(result.untestable).toEqual([]);
    expect(result.matches).toEqual([item]);
    const outside = evaluateSigmets([item], 15, 160, SIG_NOW);
    expect(outside.untestable).toEqual([]);
    expect(outside.matches).toEqual([]);
  });

  it('(a) the live Magadan form: rings past 180 contain points on both sides of the date line', () => {
    const item = magadan();
    for (const [lat, lon] of [
      [66, 175],
      [66, -172]
    ] as const) {
      const result = evaluateSigmets([item], lat, lon, SIG_NOW);
      expect(result.untestable).toEqual([]);
      expect(result.matches).toEqual([item]);
    }
    for (const [lat, lon] of [
      [66, 160],
      [66, -160]
    ] as const) {
      const result = evaluateSigmets([item], lat, lon, SIG_NOW);
      expect(result.untestable).toEqual([]);
      expect(result.matches).toEqual([]);
    }
  });

  it('(b) the sign-flip form: one ring from 170 to -170 contains 175 and -175, not 160 or 0', () => {
    const item = sigmet({
      coords: [
        { lat: 10, lon: 170 },
        { lat: 10, lon: -170 },
        { lat: 20, lon: -170 },
        { lat: 20, lon: 170 },
        { lat: 10, lon: 170 }
      ]
    });
    expect(evaluateSigmets([item], 15, 175, SIG_NOW).matches).toEqual([item]);
    expect(evaluateSigmets([item], 15, -175, SIG_NOW).matches).toEqual([item]);
    expect(evaluateSigmets([item], 15, 160, SIG_NOW).matches).toEqual([]);
    expect(evaluateSigmets([item], 15, 0, SIG_NOW).matches).toEqual([]);
  });

  it('a ring wholly inside ±180 matches only at the point itself', () => {
    const item = sigmet({ coords: rect(10, 20, -10, 10) });
    expect(evaluateSigmets([item], 15, 0, SIG_NOW).matches).toEqual([item]);
    expect(evaluateSigmets([item], 15, 179, SIG_NOW).matches).toEqual([]);
  });
});

describe('evaluateGAirmets — snapshot selection (GD2)', () => {
  it('at 20:09Z selects the 18:00Z snapshot, not the earliest or the latest', () => {
    const now = new Date('2026-11-28T20:09:00Z');
    const in18 = evaluateGAirmets(byHour(cycle15()), IN_18[0], IN_18[1], now);
    expect(in18.status).toBe('ok');
    expect(in18.snapshotMs).toBe(MS18);
    expect(in18.areaCount).toBe(1);
    expect(in18.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['B18', MS18]]);
    expect(evaluateGAirmets(byHour(cycle15()), IN_15[0], IN_15[1], now).matches).toEqual([]);
    expect(evaluateGAirmets(byHour(cycle15()), IN_21[0], IN_21[1], now).matches).toEqual([]);
  });

  it('at 17:59Z selects 15:00Z', () => {
    const result = evaluateGAirmets(byHour(cycle15()), IN_15[0], IN_15[1], new Date('2026-11-28T17:59:00Z'));
    expect(result.status).toBe('ok');
    expect(result.snapshotMs).toBe(MS15);
    expect(result.matches.map((m) => m.advisory.tag)).toEqual(['A15']);
  });

  it('at exactly 18:00:00Z selects 18:00Z', () => {
    const result = evaluateGAirmets(byHour(cycle15()), IN_18[0], IN_18[1], new Date('2026-11-28T18:00:00Z'));
    expect(result.status).toBe('ok');
    expect(result.snapshotMs).toBe(MS18);
    expect(result.matches.map((m) => m.advisory.tag)).toEqual(['B18']);
  });

  it('with only 21:00Z and later present at 20:50Z, uses the next snapshot', () => {
    const items = [
      gairmet(T21, 0, rectStrings(38, 40, -100, -98), { tag: 'C21' }),
      gairmet(T00, 3, rectStrings(38, 40, -100, -98), { tag: 'D00' }),
      gairmet(T03, 6, rectStrings(38, 40, -100, -98), { tag: 'E03' })
    ];
    const result = evaluateGAirmets(byHour(items), IN_21[0], IN_21[1], new Date('2026-11-28T20:50:00Z'));
    expect(result.status).toBe('next-snapshot');
    expect(result.snapshotMs).toBe(MS21);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['C21', MS21]]);
  });

  it('uses a next snapshot exactly 3 h ahead, and calls one 3 h 1 min ahead stale (literal ms)', () => {
    const items = [gairmet(T21, 0, rectStrings(38, 40, -100, -98))];
    expect(evaluateGAirmets(byHour(items), 39, -99, new Date(MS21 - 10_800_000)).status).toBe('next-snapshot');
    const late = evaluateGAirmets(byHour(items), 39, -99, new Date(MS21 - 10_860_000));
    expect(late.status).toBe('stale');
    expect(late.matches).toEqual([]);
  });

  it('a latest snapshot 3 h 16 min old with nothing ahead is stale, names it, and lists nothing', () => {
    const items = [gairmet(T15, 0, rectStrings(30, 32, -100, -98))];
    const result = evaluateGAirmets(byHour(items), IN_15[0], IN_15[1], new Date('2026-11-28T18:16:00Z'));
    expect(result).toEqual({ status: 'stale', snapshotMs: MS15, matches: [], areaCount: 0, untestable: [] });
  });

  it('a snapshot exactly 3 h 15 min old is still current (literal)', () => {
    const items = [gairmet(T15, 0, rectStrings(30, 32, -100, -98))];
    const result = evaluateGAirmets(byHour(items), IN_15[0], IN_15[1], new Date(MS15 + 11_700_000));
    expect(result.status).toBe('ok');
    expect(result.matches).toHaveLength(1);
  });

  it('no items is empty-feed', () => {
    expect(evaluateGAirmets(byHour([]), 39, -99, new Date('2026-11-28T20:09:00Z'))).toEqual({
      status: 'empty-feed',
      matches: [],
      areaCount: 0,
      untestable: []
    });
  });

  it('does not filter by issueTime: a re-issued product beside older ones is listed in the same snapshot', () => {
    const items = [
      gairmet(T18, 3, rectStrings(34, 36, -100, -98), { product: 'SIERRA', issueTime: 1795877100 }),
      gairmet(T18, 3, rectStrings(34, 36, -100, -98), { product: 'ZULU', hazard: 'ICE', issueTime: 1795894620 })
    ];
    const result = evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], new Date('2026-11-28T20:09:00Z'));
    expect(result.matches.map((m) => m.advisory.product)).toEqual(['SIERRA', 'ZULU']);
    expect(result.areaCount).toBe(2);
  });
});

describe('evaluateGAirmets — cycle change (GD2 rule 0)', () => {
  /** 20:49Z: the 15:00Z cycle's 18:00Z and 21:00Z snapshots beside the new 21:00Z cycle's first. */
  const NOW_CHANGE = new Date('2026-11-28T20:49:00Z');
  function changing(): GAirmetAdvisory[] {
    return [
      gairmet(T18, 3, rectStrings(34, 36, -100, -98), { tag: 'OLD18' }),
      gairmet(T21, 6, rectStrings(30, 32, -90, -88), { tag: 'OLD21' }),
      gairmet(T21, 0, rectStrings(38, 40, -100, -98), { tag: 'NEW21' })
    ];
  }

  it('lists a point inside an 18:00Z area with its snapshot time', () => {
    const result = evaluateGAirmets(byHour(changing()), IN_18[0], IN_18[1], NOW_CHANGE);
    expect(result.status).toBe('cycle-change');
    expect(result.snapshotMs).toBe(MS18);
    expect(result.nextSnapshotMs).toBe(MS21);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['OLD18', MS18]]);
  });

  it('lists a point inside only a 21:00Z area with that snapshot time', () => {
    const result = evaluateGAirmets(byHour(changing()), IN_21[0], IN_21[1], NOW_CHANGE);
    expect(result.status).toBe('cycle-change');
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['NEW21', MS21]]);
  });

  it('a point in neither is cycle-change with zero matches, never ok', () => {
    const result = evaluateGAirmets(byHour(changing()), 45, -120, NOW_CHANGE);
    expect(result.status).toBe('cycle-change');
    expect(result.matches).toEqual([]);
    expect(result.areaCount).toBe(3);
  });
});

describe('evaluateGAirmets — pull boundaries (claude-MAJOR-4, claude-MINOR-5)', () => {
  const T00_MS = Date.parse(T00);
  /** The measured cycle-change shape: the fore=3 pull holds 18:00Z and 00:00Z. */
  function measured(forecastHour: (hour: number) => GAirmetAdvisory['forecastHour']): GAirmetAdvisory[][] {
    const item = (validTime: string, hour: number, tag: string, lat: number) =>
      gairmet(validTime, 0, rectStrings(lat, lat + 2, -100, -98), { tag, forecastHour: forecastHour(hour) });
    return [
      [item(T18, 0, 'P0', 34)],
      [item(T18, 3, 'P3-OLD', 34), item(T00, 3, 'P3-NEW', 38)],
      [item(T21, 6, 'P6', 30)]
    ];
  }
  const NOW_2050 = new Date('2026-11-28T20:50:00Z');

  it.each([
    ['a number (control)', (hour: number) => hour],
    ['a string', (hour: number) => String(hour) as unknown as number],
    ['absent', () => undefined],
    ['null', () => null]
  ])('a pull holding two valid times is cycle-change when forecastHour is %s', (_label, hour) => {
    const result = evaluateGAirmets(measured(hour), 45, -120, NOW_2050);
    expect(result.status).toBe('cycle-change');
    expect(result.matches).toEqual([]);
  });

  it('an item with no numeric forecastHour makes an otherwise ok result incomplete, never ok', () => {
    const pulls = byHour(cycle15());
    pulls[1] = [gairmet(T18, 3, rectStrings(34, 36, -100, -98), { tag: 'B18', forecastHour: null })];
    const result = evaluateGAirmets(pulls, IN_18[0], IN_18[1], new Date('2026-11-28T20:09:00Z'));
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('forecast-hour');
    expect(result.snapshotMs).toBe(MS18);
    expect(result.nextSnapshotMs).toBe(MS21);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['B18', MS18]]);
  });

  it('a string forecastHour is not numeric: incomplete, and the next snapshot is tested too', () => {
    const pulls = byHour(cycle15());
    pulls[2] = [gairmet(T21, 6, rectStrings(38, 40, -100, -98), { tag: 'C21', forecastHour: '6' as unknown as number })];
    const result = evaluateGAirmets(pulls, IN_21[0], IN_21[1], new Date('2026-11-28T20:09:00Z'));
    expect(result.status).toBe('incomplete');
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['C21', MS21]]);
  });

  it('an empty pull beside non-empty ones is incomplete (the probe A15 shape), never next-snapshot', () => {
    const pulls = [
      [],
      [gairmet(T00, 3, rectStrings(38, 40, -100, -98), { tag: 'D00' })],
      [gairmet(T03, 6, rectStrings(38, 40, -100, -98), { tag: 'E03' })]
    ];
    const result = evaluateGAirmets(pulls, 45, -120, new Date('2026-11-28T22:00:00Z'));
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('empty-pull');
    expect(result.snapshotMs).toBe(T00_MS);
    expect(result.matches).toEqual([]);
    expect(result.areaCount).toBe(1);
  });

  it('an empty pull beside a current snapshot is incomplete, never ok', () => {
    const pulls = [[], ...byHour(cycle15()).slice(1)];
    const result = evaluateGAirmets(pulls, 45, -120, new Date('2026-11-28T20:09:00Z'));
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('empty-pull');
  });

  it('an empty pull names empty-pull even when a forecastHour is also missing', () => {
    const pulls = [[], [gairmet(T18, 3, rectStrings(34, 36, -100, -98), { forecastHour: undefined })]];
    const result = evaluateGAirmets(pulls, 45, -120, new Date('2026-11-28T20:09:00Z'));
    expect(result.incompleteReason).toBe('empty-pull');
  });

  it('a stale feed stays stale beside an empty pull', () => {
    const pulls = [[gairmet(T15, 0, rectStrings(30, 32, -100, -98))], []];
    expect(evaluateGAirmets(pulls, IN_15[0], IN_15[1], new Date('2026-11-28T18:16:00Z')).status).toBe('stale');
  });

  it('three empty pulls are empty-feed', () => {
    expect(evaluateGAirmets([[], [], []], 39, -99, new Date('2026-11-28T20:09:00Z')).status).toBe('empty-feed');
  });

  it('three complete pulls, one valid time each, are ok and carry no incompleteReason', () => {
    const result = evaluateGAirmets(byHour(cycle15()), 45, -120, new Date('2026-11-28T20:09:00Z'));
    expect(result.status).toBe('ok');
    expect('incompleteReason' in result).toBe(false);
  });
});

describe('evaluateSigmets — untestable order and distance (claude-MAJOR-2)', () => {
  it('orders geometry-untestable items nearest first, then the rest in feed order', () => {
    const far = sigmet({ firName: 'FAR', seriesId: 'F', coords: [{ lat: 20, lon: -90 }] });
    const noTime = sigmet({ firName: 'NO TIME', validTimeTo: null });
    const near = sigmet({ firName: 'NEAR', seriesId: 'N', coords: [{ lat: 15, lon: -90 }] });
    const blank = sigmet({ firName: 'BLANK', coords: [{ lat: null, lon: null }] });
    const result = evaluateSigmets([far, noTime, near, blank], 14.5, -90.9, SIG_NOW);
    expect(result.untestable.map((item) => [item.firName, item.reason, item.nearest?.bearing])).toEqual([
      ['NEAR', 'geometry', 'ENE'],
      ['FAR', 'geometry', 'N'],
      ['NO TIME', 'validity', undefined],
      ['BLANK', 'geometry', undefined]
    ]);
    expect(result.untestable[0].nearest?.distanceNm).toBeCloseTo(60.26, 2);
  });

  it('reads the nearest vertex across a list of rings and past 180 longitude', () => {
    const item = sigmet({
      firName: 'RINGS',
      coords: [[{ lat: 10, lon: 10 }], [{ lat: 60, lon: 185 }, { lat: 60, lon: 185 }]] as unknown as AwcCoordinate[][]
    });
    const [only] = evaluateSigmets([item], 60, -176, SIG_NOW).untestable;
    expect(only.reason).toBe('geometry');
    expect(only.nearest?.bearing).toBe('E');
    expect(only.nearest?.distanceNm).toBeCloseTo(30.0, 1);
  });

  it('a bounds-untestable item carries no distance', () => {
    const over = sigmet({ coords: Array.from({ length: 65 }, () => rect(10, 12, 10, 12)) });
    const [only] = evaluateSigmets([over], 40, -104, SIG_NOW).untestable;
    expect(only.reason).toBe('bounds');
    expect(only.nearest).toBeUndefined();
  });

  it('a bounds-untestable item carries no distance even when another of its rings is readable', () => {
    const huge = Array.from({ length: 2001 }, (_, i) => ({ lat: 10 + i / 1000, lon: 10 }));
    const item = sigmet({ coords: [huge, rect(39, 41, -105, -103)] as unknown as AwcCoordinate[][] });
    const [only] = evaluateSigmets([item], 50, -104, SIG_NOW).untestable;
    expect(only.reason).toBe('bounds');
    expect(only.nearest).toBeUndefined();
  });
});

describe('evaluateGAirmets — geometry and validity', () => {
  const NOW = new Date('2026-11-28T20:09:00Z');

  it('reads string coordinates', () => {
    expect(evaluateGAirmets(byHour(cycle15()), IN_18[0], IN_18[1], NOW).matches).toHaveLength(1);
  });

  it('never lists a LINE item, even a closed one around the point, and never calls it untestable', () => {
    const items = [
      gairmet(T18, 3, rectStrings(34, 36, -100, -98), { hazard: 'FZLVL', geometryType: 'LINE', tag: 'L' }),
      gairmet(T18, 3, [{ lat: '35', lon: null }], { hazard: 'FZLVL', geometryType: 'LINE', tag: 'L2' })
    ];
    const result = evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], NOW);
    expect(result).toEqual({ status: 'ok', snapshotMs: MS18, matches: [], areaCount: 0, untestable: [] });
  });

  it('a geometry type that is neither AREA nor LINE is untestable in the selected snapshot', () => {
    const items = [gairmet(T18, 3, rectStrings(34, 36, -100, -98), { product: 'TANGO', hazard: 'TURB-LO', geometryType: 'POLY' })];
    const result = evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], NOW);
    expect(result.matches).toEqual([]);
    expect(result.untestable).toEqual([{ product: 'TANGO', hazard: 'TURB-LO', reason: 'geometry' }]);
  });

  it('no matches plus one selected-snapshot AREA with an invalid coordinate names it (codex-R1 b)', () => {
    const broken = rectStrings(40, 42, -110, -108);
    broken[1] = { lat: '40', lon: '' };
    const items = [
      gairmet(T18, 3, rectStrings(44, 46, -100, -98), { product: 'SIERRA', hazard: 'IFR' }),
      gairmet(T18, 3, broken, { product: 'ZULU', hazard: 'ICE' })
    ];
    const result = evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('ok');
    expect(result.matches).toEqual([]);
    expect(result.areaCount).toBe(2);
    expect(result.untestable).toEqual([{ product: 'ZULU', hazard: 'ICE', reason: 'geometry' }]);
  });

  it('a validTime without a zone is untestable, never read as local time (codex-R1 b, G162)', () => {
    const items = [
      ...cycle15(),
      gairmet('2026-11-28T18:00:00', 3, rectStrings(34, 36, -100, -98), { product: 'TANGO', hazard: 'LLWS' }),
      gairmet('not a time', 3, rectStrings(34, 36, -100, -98), { product: 'TANGO', hazard: 'SFC_WND' })
    ];
    const result = evaluateGAirmets(byHour(items), 45, -120, NOW);
    expect(result.status).toBe('ok');
    expect(result.matches).toEqual([]);
    expect(result.untestable).toEqual([
      { product: 'TANGO', hazard: 'LLWS', reason: 'validity' },
      { product: 'TANGO', hazard: 'SFC_WND', reason: 'validity' }
    ]);
  });

  it('a LINE item with an unreadable validTime is not untestable (Z15)', () => {
    const items = [
      ...cycle15(),
      gairmet('not a time', 3, rectStrings(34, 36, -100, -98), { hazard: 'FZLVL', geometryType: 'LINE', tag: 'BADLINE' })
    ];
    const result = evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('ok');
    expect(result.untestable).toEqual([]);
    expect(result.matches.map((m) => m.advisory.tag)).toEqual(['B18']);
  });

  it('accepts a validTime with a numeric offset', () => {
    const items = [gairmet('2026-11-28T18:00:00+00:00', 3, rectStrings(34, 36, -100, -98))];
    const result = evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], NOW);
    expect(result.snapshotMs).toBe(MS18);
    expect(result.matches).toHaveLength(1);
  });

  it('an invalid area outside the selected snapshot is not untestable (validity first, codex-R1)', () => {
    const items = [...cycle15(), gairmet(T21, 6, [{ lat: '1', lon: '1' }], { tag: 'BAD21' })];
    const result = evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], NOW);
    expect(result.untestable).toEqual([]);
    expect(result.matches.map((m) => m.advisory.tag)).toEqual(['B18']);
  });

  it('a G-AIRMET carrying a list of rings is untestable (one ring only)', () => {
    const items = [
      gairmet(T18, 3, [rectStrings(34, 36, -100, -98)] as unknown as AwcCoordinate[], { product: 'SIERRA', hazard: 'MT_OBSC' })
    ];
    const result = evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], NOW);
    expect(result.matches).toEqual([]);
    expect(result.untestable).toEqual([{ product: 'SIERRA', hazard: 'MT_OBSC', reason: 'geometry' }]);
  });

  it('a 2,001-item union is overflow with no matches, even when one contains the point (G8)', () => {
    const items = Array.from({ length: 2001 }, (_, i) =>
      i === 7 ? gairmet(T18, 3, rectStrings(34, 36, -100, -98)) : gairmet(T18, 3, rectStrings(10, 12, 10, 12))
    );
    expect(evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], NOW)).toEqual({
      status: 'overflow',
      matches: [],
      areaCount: 0,
      untestable: []
    });
  });

  it('a 2,000-item union is evaluated', () => {
    const items = Array.from({ length: 2000 }, (_, i) =>
      i === 7 ? gairmet(T18, 3, rectStrings(34, 36, -100, -98)) : gairmet(T18, 3, rectStrings(10, 12, 10, 12))
    );
    const result = evaluateGAirmets(byHour(items), IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('ok');
    expect(result.matches).toHaveLength(1);
  });
});

describe('GAIRMET_DOMAIN_BOX (GD5, G53)', () => {
  it('pins the box', () => {
    expect(GAIRMET_DOMAIN_BOX).toEqual({ minLat: 15, maxLat: 60, minLon: -142, maxLon: -55 });
  });

  it.each([
    ['Honolulu', 21.31, -157.86],
    ['Anchorage', 61.22, -149.9],
    ['London', 51.51, -0.13]
  ])('%s is outside', (_name, lat, lon) => {
    expect(isOutsideGAirmetDomain(lat, lon)).toBe(true);
  });

  it.each([
    ['Denver', 39.74, -104.99],
    ['Key West', 24.55, -81.78],
    ['northern Maine (Estcourt Station)', 47.46, -69.22],
    ['Brownsville', 25.9, -97.5],
    ['Seattle', 47.61, -122.33],
    ['Toronto', 43.65, -79.38],
    ['Tijuana', 32.51, -117.04]
  ])('%s is not outside', (_name, lat, lon) => {
    expect(isOutsideGAirmetDomain(lat, lon)).toBe(false);
  });

  it('holds every corner of the live G-AIRMET vertex extremes (2026-11-28, fore 0-12)', () => {
    for (const lat of [19.19, 57.37]) {
      for (const lon of [-137.11, -59.83]) {
        expect(isOutsideGAirmetDomain(lat, lon)).toBe(false);
      }
    }
  });
});

describe('altitude text', () => {
  it('formats feet, with the flight level from 18,000 ft (literal boundary)', () => {
    expect(formatFeet(0)).toBe('surface');
    expect(formatFeet(8000)).toBe('8,000 ft');
    expect(formatFeet(17999)).toBe('17,999 ft');
    expect(formatFeet(18000)).toBe('18,000 ft (FL180)');
    expect(formatFeet(45000)).toBe('45,000 ft (FL450)');
  });

  it('SIGMET, both set: <base>–<top>', () => {
    expect(formatSigmetAltitude({ base: 0, top: 8000 })).toBe('surface–8,000 ft');
    expect(formatSigmetAltitude({ base: 25000, top: 39000 })).toBe('25,000 ft (FL250)–39,000 ft (FL390)');
  });

  it('SIGMET, base set and top null: at or above <base> (codex-R5)', () => {
    expect(formatSigmetAltitude({ base: 25000, top: null })).toBe('at or above 25,000 ft (FL250)');
  });

  it('SIGMET, base null and top set: up to <top>', () => {
    expect(formatSigmetAltitude({ base: null, top: 39000 })).toBe('up to 39,000 ft (FL390)');
  });

  it('SIGMET whose text has the tops above the level: no upper limit is claimed', () => {
    const fsia = 'FSSS SEYCHELLES FIR EMBD TS OBS WI S0500 E05000 TOP ABV FL490 STNR NC=';
    expect(formatSigmetAltitude({ base: null, top: 49000, rawSigmet: fsia })).toBe('tops above 49,000 ft (FL490)');
    expect(formatSigmetAltitude({ base: null, top: 45000, rawSigmet: 'MOV FROM 26015KT. TOPS ABV\nFL450.' })).toBe('tops above 45,000 ft (FL450)');
    expect(formatSigmetAltitude({ base: 25000, top: 49000, rawSigmet: fsia })).toBe('25,000 ft (FL250) to above 49,000 ft (FL490)');
  });

  it.each([
    ['the level second', 'TOPS ABV FL450. TOPS ABV FL490.'],
    ['the level first', 'TOPS ABV FL490. TOPS ABV FL450.'],
    ['a line break after FL', 'TOP ABV FL\n  490']
  ])('SIGMET, %s: the tops are above the level', (_label, rawSigmet) => {
    expect(formatSigmetAltitude({ base: null, top: 49000, rawSigmet })).toBe('tops above 49,000 ft (FL490)');
  });

  it.each([
    ['two other levels above', 'TOPS ABV FL450. TOPS ABV FL470.'],
    ['TOP FL490', 'TOP FL490 MOV W 05KT'],
    ['another level above', 'TOP ABV FL450'],
    ['a base above', 'SEV TURB ABV FL490'],
    ['no text', null]
  ])('SIGMET, %s: the band is unchanged', (_label, rawSigmet) => {
    expect(formatSigmetAltitude({ base: null, top: 49000, rawSigmet })).toBe('up to 49,000 ft (FL490)');
  });

  it('SIGMET, both null: no altitude line', () => {
    expect(formatSigmetAltitude({ base: null, top: null })).toBeUndefined();
    expect(formatSigmetAltitude({})).toBeUndefined();
  });

  it('G-AIRMET: SFC is surface, digits are hundreds of feet, anything else is verbatim', () => {
    expect(formatGAirmetAltitude({ base: 'SFC', top: '120' })).toBe('surface–12,000 ft');
    expect(formatGAirmetAltitude({ base: '180', top: '450' })).toBe('18,000 ft (FL180)–45,000 ft (FL450)');
    expect(formatGAirmetAltitude({ base: '100', top: null })).toBe('at or above 10,000 ft');
    expect(formatGAirmetAltitude({ base: null, top: '040' })).toBe('up to 4,000 ft');
    expect(formatGAirmetAltitude({ base: null, top: null })).toBeUndefined();
    expect(formatGAirmetAltitude({ base: 'XYZ', top: '050' })).toBe('XYZ–5,000 ft');
  });

  it('G-AIRMET FZL, four cells over fzlbase/fzltop, with no nested dash (claude-MINOR-4)', () => {
    expect(formatGAirmetAltitude({ base: 'FZL', top: '180', fzlbase: 'SFC', fzltop: '040' })).toBe(
      'from the freezing level (surface to 4,000 ft) up to 18,000 ft (FL180)'
    );
    expect(formatGAirmetAltitude({ base: 'FZL', top: '180', fzlbase: '010', fzltop: null })).toBe(
      'from the freezing level (at or above 1,000 ft) up to 18,000 ft (FL180)'
    );
    expect(formatGAirmetAltitude({ base: 'FZL', top: '180', fzlbase: null, fzltop: '040' })).toBe(
      'from the freezing level (up to 4,000 ft) up to 18,000 ft (FL180)'
    );
    expect(formatGAirmetAltitude({ base: 'FZL', top: '180', fzlbase: null, fzltop: null })).toBe(
      'from the freezing level (bounds unavailable) up to 18,000 ft (FL180)'
    );
  });

  it('the live KDEN shape renders one range, never two dashes (claude-MINOR-4)', () => {
    const text = formatGAirmetAltitude({ base: 'FZL', top: '180', fzlbase: 'SFC', fzltop: '120' });
    expect(text).toBe('from the freezing level (surface to 12,000 ft) up to 18,000 ft (FL180)');
    expect(text).not.toContain('–');
  });

  it('G-AIRMET FZL top with a surface base: from the surface up to the freezing level', () => {
    expect(formatGAirmetAltitude({ base: 'SFC', top: 'FZL', fzlbase: '040', fzltop: '080' })).toBe(
      'from the surface up to the freezing level (4,000 ft to 8,000 ft)'
    );
  });

  it('G-AIRMET FZL base with no top: at or above the freezing level', () => {
    expect(formatGAirmetAltitude({ base: 'FZL', top: null })).toBe('at or above the freezing level (bounds unavailable)');
  });

  it('a FZLVL or M_FZLVL area with no base or top reads its height from level (claude-MINOR-4)', () => {
    expect(formatGAirmetAltitude({ hazard: 'FZLVL', base: null, top: null, level: 'SFC' })).toBe('freezing level at the surface');
    expect(formatGAirmetAltitude({ hazard: 'M_FZLVL', base: null, top: null, level: '040' })).toBe('freezing level at 4,000 ft');
  });

  it('level is read only for a freezing-level hazard, and only when base and top say nothing', () => {
    expect(formatGAirmetAltitude({ hazard: 'ICE', base: null, top: null, level: '040' })).toBeUndefined();
    expect(formatGAirmetAltitude({ hazard: 'M_FZLVL', base: '040', top: '100', level: 'SFC' })).toBe('4,000 ft–10,000 ft');
    expect(formatGAirmetAltitude({ hazard: 'FZLVL', base: null, top: null, level: null })).toBeUndefined();
    expect(formatGAirmetAltitude({ hazard: 'FZLVL', base: null, top: null, level: '  ' })).toBeUndefined();
  });
});

describe('hazardGloss', () => {
  it('glosses SIGMET and G-AIRMET codes', () => {
    expect(hazardGloss('TS')).toBe('thunderstorms');
    expect(hazardGloss('VA')).toBe('volcanic ash');
    expect(hazardGloss('ICE')).toBe('icing');
    expect(hazardGloss('MT_OBSC')).toBe('mountains obscured');
    expect(hazardGloss('TURB-HI')).toBe('turbulence at or above FL180');
    expect(hazardGloss('M_FZLVL')).toBe('multiple freezing levels');
  });

  it('every code the plan names has a gloss', () => {
    for (const code of [
      'TS', 'TURB', 'ICE', 'VA', 'MTW', 'CONV', 'TC', 'DS', 'SS',
      'IFR', 'MT_OBSC', 'TURB-HI', 'TURB-LO', 'LLWS', 'SFC_WND', 'FZLVL', 'M_FZLVL'
    ]) {
      expect(hazardGloss(code)).toEqual(expect.any(String));
    }
  });

  it('an unknown code, an Object.prototype name, or no code has no gloss (G117)', () => {
    expect(hazardGloss('XX')).toBeUndefined();
    expect(hazardGloss('ts')).toBeUndefined();
    expect(hazardGloss('__proto__')).toBeUndefined();
    expect(hazardGloss('constructor')).toBeUndefined();
    expect(hazardGloss('toString')).toBeUndefined();
    expect(hazardGloss(null)).toBeUndefined();
    expect(hazardGloss(undefined)).toBeUndefined();
  });
});
