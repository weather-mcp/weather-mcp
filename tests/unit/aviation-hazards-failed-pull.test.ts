/**
 * Failed G-AIRMET pulls in the pure layer (src/utils/aviationHazards.ts,
 * `evaluateGAirmets` rule 6). A failed `fore` pull is marked, never read as
 * an empty one (G4): it makes an `ok` or `next-snapshot` result `incomplete`
 * / `failed-pull`, it never yields `empty-feed`, and every status carries
 * `failedHours` when a pull failed. The handler re-drives the same contract
 * (G45); these rows pin the pure layer alone.
 *
 * A separate file so `aviation-hazards.test.ts` stays the lock for every
 * no-failure path. The builders below copy that file's shapes; they are not
 * exported from it. Clock anchors are the same: one cycle issued 14:45Z, with
 * snapshots at 15:00Z, 18:00Z and 21:00Z for `fore` 0, 3 and 6, read at 20:09Z.
 */

import { describe, it, expect } from 'vitest';
import { evaluateGAirmets, type GAirmetPullFailure } from '../../src/utils/aviationHazards.js';
import type { AwcCoordinate, GAirmetAdvisory } from '../../src/types/aviationWeather.js';

/** A closed rectangular ring with string coordinates, as `gairmet` sends them. */
function rectStrings(latMin: number, latMax: number, lonMin: number, lonMax: number): AwcCoordinate[] {
  return [
    { lat: String(latMin), lon: String(lonMin) },
    { lat: String(latMin), lon: String(lonMax) },
    { lat: String(latMax), lon: String(lonMax) },
    { lat: String(latMax), lon: String(lonMin) },
    { lat: String(latMin), lon: String(lonMin) }
  ];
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

function failed(forecastHour: number): GAirmetPullFailure {
  return { failed: true, forecastHour };
}

const T15 = '2026-11-28T15:00:00.000Z';
const T18 = '2026-11-28T18:00:00.000Z';
const T21 = '2026-11-28T21:00:00.000Z';
const T00 = '2026-11-29T00:00:00.000Z';
const MS18 = Date.parse(T18);
const MS21 = Date.parse(T21);

const A15 = (): GAirmetAdvisory => gairmet(T15, 0, rectStrings(30, 32, -100, -98), { tag: 'A15' });
const B18 = (): GAirmetAdvisory => gairmet(T18, 3, rectStrings(34, 36, -100, -98), { tag: 'B18' });
const C21 = (): GAirmetAdvisory => gairmet(T21, 6, rectStrings(38, 40, -100, -98), { tag: 'C21' });

const IN_18 = [35, -99] as const;
const IN_21 = [39, -99] as const;
const NOW = new Date('2026-11-28T20:09:00Z');

describe('evaluateGAirmets — a failed pull (rule 6)', () => {
  it('fore=0 failed, an area over the point in fore=3: incomplete / failed-pull, the match with its snapshot, never ok', () => {
    const result = evaluateGAirmets([failed(0), [B18()], [C21()]], IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('failed-pull');
    expect(result.failedHours).toEqual([0]);
    expect(result.snapshotMs).toBe(MS18);
    expect(result.nextSnapshotMs).toBe(MS21);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['B18', MS18]]);
    expect(result.areaCount).toBe(2);
  });

  it('the same pulls with nothing failed are ok (control)', () => {
    const result = evaluateGAirmets([[A15()], [B18()], [C21()]], IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('ok');
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['B18', MS18]]);
  });

  it('a failed pull tests the next snapshot too: a point inside only the 21:00Z area is listed', () => {
    const result = evaluateGAirmets([failed(0), [B18()], [C21()]], IN_21[0], IN_21[1], NOW);
    expect(result.status).toBe('incomplete');
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['C21', MS21]]);
  });

  it('failed + [] + []: incomplete / failed-pull with no matches, never empty-feed', () => {
    expect(evaluateGAirmets([failed(0), [], []], 39, -99, NOW)).toEqual({
      status: 'incomplete',
      incompleteReason: 'failed-pull',
      matches: [],
      areaCount: 0,
      untestable: [],
      failedHours: [0]
    });
  });

  it('all three failed: incomplete / failed-pull, failedHours [0, 3, 6]', () => {
    expect(evaluateGAirmets([failed(0), failed(3), failed(6)], 39, -99, NOW)).toEqual({
      status: 'incomplete',
      incompleteReason: 'failed-pull',
      matches: [],
      areaCount: 0,
      untestable: [],
      failedHours: [0, 3, 6]
    });
  });

  it('two failed pulls are named in pull order', () => {
    const result = evaluateGAirmets([failed(0), [B18()], failed(6)], IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('failed-pull');
    expect(result.failedHours).toEqual([0, 6]);
    expect(result.matches.map((m) => m.advisory.tag)).toEqual(['B18']);
  });

  it('failed + a pull holding two valid times: still cycle-change, with failedHours', () => {
    const pulls = [
      failed(0),
      [
        gairmet(T18, 3, rectStrings(34, 36, -100, -98), { tag: 'P3-OLD' }),
        gairmet(T00, 3, rectStrings(38, 40, -100, -98), { tag: 'P3-NEW' })
      ],
      [gairmet(T21, 6, rectStrings(30, 32, -100, -98), { tag: 'P6' })]
    ];
    const result = evaluateGAirmets(pulls, IN_18[0], IN_18[1], new Date('2026-11-28T20:50:00Z'));
    expect(result.status).toBe('cycle-change');
    expect(result.failedHours).toEqual([0]);
    expect('incompleteReason' in result).toBe(false);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['P3-OLD', MS18]]);
  });

  it('failed + answered pulls over MAX_HAZARD_ITEMS: overflow, no matches, with failedHours', () => {
    const many = (n: number): GAirmetAdvisory[] => Array.from({ length: n }, () => B18());
    // 1,001 + 1,000 = 2,001 answered items, one over the literal cap of 2,000 (G160).
    const result = evaluateGAirmets([failed(0), many(1001), many(1000)], IN_18[0], IN_18[1], NOW);
    expect(result).toEqual({ status: 'overflow', matches: [], areaCount: 0, untestable: [], failedHours: [0] });
  });

  it('failed + old snapshots: stale, nothing listed, with failedHours', () => {
    const result = evaluateGAirmets([[A15()], failed(3)], 31, -99, new Date('2026-11-28T18:16:00Z'));
    expect(result).toEqual({
      status: 'stale',
      snapshotMs: Date.parse(T15),
      matches: [],
      areaCount: 0,
      untestable: [],
      failedHours: [3]
    });
  });

  it('failed + an empty answered pull + a full one: the reason is failed-pull, not empty-pull', () => {
    const result = evaluateGAirmets([[], failed(3), [C21()]], IN_21[0], IN_21[1], NOW);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('failed-pull');
    expect(result.failedHours).toEqual([3]);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['C21', MS21]]);
  });

  it('failed + an item with no forecastHour: the reason is failed-pull, not forecast-hour', () => {
    const pulls = [
      failed(0),
      [gairmet(T18, 3, rectStrings(34, 36, -100, -98), { tag: 'B18', forecastHour: null })],
      [C21()]
    ];
    const result = evaluateGAirmets(pulls, IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('failed-pull');
    expect(result.failedHours).toEqual([0]);
  });
});

describe('evaluateGAirmets — no failure carries no failedHours', () => {
  it('an ok result has no failedHours key (absent, not [])', () => {
    const result = evaluateGAirmets([[A15()], [B18()], [C21()]], IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('ok');
    expect('failedHours' in result).toBe(false);
  });

  it('an empty-feed result has no failedHours key (absent, not [])', () => {
    const result = evaluateGAirmets([[], [], []], 39, -99, NOW);
    expect(result.status).toBe('empty-feed');
    expect('failedHours' in result).toBe(false);
  });
});
