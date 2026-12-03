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
import {
  evaluateGAirmets,
  GAIRMET_PLACEMENT_MAX_AGE_MS,
  type GAirmetPullFailure
} from '../../src/utils/aviationHazards.js';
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

  it('failed + old snapshots (the failed hour snapshot old too): stale, nothing listed, with failedHours', () => {
    const result = evaluateGAirmets([[A15()], failed(3)], 31, -99, new Date('2026-11-28T21:16:00Z'));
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

/**
 * The live feed's shape (QA gairmet-hour-failure E6): the three pulls are one 6-hourly cycle C,
 * `fore` 0 → C, 3 → C+3h, 6 → C+6h, with `forecastHour` 0/3/6, and C holds until the next issue.
 * Which pull holds the current snapshot depends on where now falls in the cycle. A failed hour's
 * snapshot is placed at C + forecastHour hours (rule 6), so a failed current snapshot never reads
 * as stale. Every answered pull holds one area over the point.
 */
describe('evaluateGAirmets — a failed pull in the live cycle shape (rule 6)', () => {
  const C = Date.parse('2026-12-02T21:00:00Z');
  const H = 3_600_000;
  const at = (hour: 0 | 3 | 6): GAirmetAdvisory =>
    gairmet(new Date(C + hour * H).toISOString(), hour, rectStrings(40, 41, -74, -73), { tag: `F${hour}` });
  const pulls = (failing: 0 | 3 | 6) =>
    ([0, 3, 6] as const).map((hour) => (hour === failing ? failed(hour) : [at(hour)]));
  const FIRST_HALF = new Date(C + 1.5 * H);
  const SECOND_HALF = new Date(C + 4.5 * H);

  const cases: Array<{ now: Date; failing: 0 | 3 | 6; snapshot: number; next: number; matched: Array<[string, number]> }> = [
    { now: FIRST_HALF, failing: 0, snapshot: C, next: C + 3 * H, matched: [['F3', C + 3 * H]] },
    { now: FIRST_HALF, failing: 3, snapshot: C, next: C + 3 * H, matched: [['F0', C]] },
    { now: FIRST_HALF, failing: 6, snapshot: C, next: C + 3 * H, matched: [['F0', C], ['F3', C + 3 * H]] },
    { now: SECOND_HALF, failing: 0, snapshot: C + 3 * H, next: C + 6 * H, matched: [['F3', C + 3 * H], ['F6', C + 6 * H]] },
    { now: SECOND_HALF, failing: 3, snapshot: C + 3 * H, next: C + 6 * H, matched: [['F6', C + 6 * H]] },
    { now: SECOND_HALF, failing: 6, snapshot: C + 3 * H, next: C + 6 * H, matched: [['F3', C + 3 * H]] }
  ];

  for (const { now, failing, snapshot, next, matched } of cases) {
    it(`fore=${failing} failed at ${now.toISOString()}: incomplete / failed-pull, never stale`, () => {
      const result = evaluateGAirmets(pulls(failing), 40.64, -73.76, now);
      expect(result.status).toBe('incomplete');
      expect(result.incompleteReason).toBe('failed-pull');
      expect(result.failedHours).toEqual([failing]);
      expect(result.snapshotMs).toBe(snapshot);
      expect(result.nextSnapshotMs).toBe(next);
      expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual(matched);
    });
  }

  it('the same pulls with nothing failed at C+4h30 are ok at C+3h (control)', () => {
    const result = evaluateGAirmets([[at(0)], [at(3)], [at(6)]], 40.64, -73.76, SECOND_HALF);
    expect(result.status).toBe('ok');
    expect(result.snapshotMs).toBe(C + 3 * H);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['F3', C + 3 * H]]);
  });

  it('with no cycle known nothing is inferred: fore=3 failed beside items without forecastHour stays stale', () => {
    const noHour = (hour: 0 | 6): GAirmetAdvisory => ({ ...at(hour), forecastHour: null });
    const result = evaluateGAirmets([[noHour(0)], failed(3), []], 40.64, -73.76, new Date(C + 4.5 * H));
    expect(result.status).toBe('stale');
    expect(result.failedHours).toEqual([3]);
  });

  const placedAt: Record<0 | 3 | 6, string> = {
    0: '2026-12-02T21:00:00.000Z',
    3: '2026-12-03T00:00:00.000Z',
    6: '2026-12-03T03:00:00.000Z'
  };
  for (const failing of [0, 3, 6] as const) {
    it(`fore=${failing} failed at C+4h30: failedSnapshotMs is the placed instant ${placedAt[failing]}`, () => {
      const result = evaluateGAirmets(pulls(failing), 40.64, -73.76, SECOND_HALF);
      expect(result.failedSnapshotMs).toEqual([Date.parse(placedAt[failing])]);
    });
  }
});

describe('evaluateGAirmets — failedSnapshotMs (rule 6 placement)', () => {
  it('one failed hour beside one answered cycle: the instant cycle + forecastHour', () => {
    const result = evaluateGAirmets([failed(0), [B18()], [C21()]], IN_18[0], IN_18[1], NOW);
    expect(result.failedHours).toEqual([0]);
    expect(result.failedSnapshotMs).toEqual([Date.parse('2026-11-28T15:00:00.000Z')]);
  });

  it('two failed hours: one instant each, in the order of failedHours', () => {
    const result = evaluateGAirmets([failed(0), [B18()], failed(6)], IN_18[0], IN_18[1], NOW);
    expect(result.failedHours).toEqual([0, 6]);
    expect(result.failedSnapshotMs).toEqual([
      Date.parse('2026-11-28T15:00:00.000Z'),
      Date.parse('2026-11-28T21:00:00.000Z')
    ]);
  });

  it('cycle-change by one pull holding two valid times of one cycle: still placed', () => {
    const result = evaluateGAirmets([failed(0), [B18(), C21()]], IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('cycle-change');
    expect(result.failedHours).toEqual([0]);
    expect(result.failedSnapshotMs).toEqual([Date.parse('2026-11-28T15:00:00.000Z')]);
  });

  it('failed + [] + []: no items, no cycle, the field is absent', () => {
    const result = evaluateGAirmets([failed(0), [], []], 39, -99, NOW);
    expect(result.failedHours).toEqual([0]);
    expect('failedSnapshotMs' in result).toBe(false);
  });

  it('all three failed: the field is absent', () => {
    const result = evaluateGAirmets([failed(0), failed(3), failed(6)], 39, -99, NOW);
    expect(result.failedHours).toEqual([0, 3, 6]);
    expect('failedSnapshotMs' in result).toBe(false);
  });

  it('overflow returns before placement: the field is absent', () => {
    const many = (n: number): GAirmetAdvisory[] => Array.from({ length: n }, () => B18());
    const result = evaluateGAirmets([failed(0), many(1001), many(1000)], IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('overflow');
    expect(result.failedHours).toEqual([0]);
    expect('failedSnapshotMs' in result).toBe(false);
  });

  it('answered items of two cycles (15:00Z and 18:00Z): the field is absent', () => {
    const cycle18 = gairmet(T21, 3, rectStrings(38, 40, -100, -98), { tag: 'C21-CYCLE18' });
    const result = evaluateGAirmets([failed(0), [B18()], [cycle18]], IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('cycle-change');
    expect(result.failedHours).toEqual([0]);
    expect('failedSnapshotMs' in result).toBe(false);
  });

  it('answered items with no forecastHour only: no cycle, the field is absent', () => {
    const noHour = (item: GAirmetAdvisory): GAirmetAdvisory => ({ ...item, forecastHour: null });
    const result = evaluateGAirmets([[noHour(A15())], failed(3), []], 31, -99, NOW);
    expect(result.failedHours).toEqual([3]);
    expect('failedSnapshotMs' in result).toBe(false);
  });

  it('no failed pull: an ok result has no failedSnapshotMs key', () => {
    const result = evaluateGAirmets([[A15()], [B18()], [C21()]], IN_18[0], IN_18[1], NOW);
    expect(result.status).toBe('ok');
    expect('failedSnapshotMs' in result).toBe(false);
  });
});

/**
 * The placement age gate (diff review codex-B1). The service sends a bare `fore` and caches each
 * hour for 5 min, so just after an issue the answered hours can all be cached copies of the old
 * cycle while the failed request was for the new one. A placed time is named only while the
 * answered cycle is younger than 5 h 30 min; the placement still decides the status. Cycle
 * 03:00Z, `fore` 0 and 6 answered (03:00Z, 09:00Z), `fore` 3 failed, one area over KJFK.
 * Boundary rows are built from the literal 19,800,000 ms, not the constant (G160).
 */
describe('evaluateGAirmets — failedSnapshotMs age gate (codex-B1)', () => {
  const C = Date.parse('2026-12-03T03:00:00Z');
  const H = 3_600_000;
  const at = (hour: 0 | 6): GAirmetAdvisory =>
    gairmet(new Date(C + hour * H).toISOString(), hour, rectStrings(40, 41, -74, -73), { tag: `F${hour}` });
  const oldCycle = () => [[at(0)], failed(3), [at(6)]];

  it('pins the constant to its literal (5 h 30 min)', () => {
    expect(GAIRMET_PLACEMENT_MAX_AGE_MS).toBe(19_800_000);
  });

  it('primed-cache turnover: siblings all on the old cycle, failed hour at cycle + 6h02: the field is absent', () => {
    const result = evaluateGAirmets(oldCycle(), 40.64, -73.76, new Date('2026-12-03T09:02:00Z'));
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('failed-pull');
    expect(result.failedHours).toEqual([3]);
    expect(result.snapshotMs).toBe(Date.parse('2026-12-03T09:00:00Z'));
    expect('nextSnapshotMs' in result).toBe(false);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['F6', Date.parse('2026-12-03T09:00:00Z')]]);
    expect('failedSnapshotMs' in result).toBe(false);
  });

  it('cycle + 5h30m - 1 ms: placed', () => {
    const result = evaluateGAirmets(oldCycle(), 40.64, -73.76, new Date(Date.parse('2026-12-03T03:00:00Z') + 19_799_999));
    expect(result.failedSnapshotMs).toEqual([Date.parse('2026-12-03T06:00:00Z')]);
  });

  it('cycle + 5h30m exactly: the field is absent, and status, snapshots and matches are those of the row before', () => {
    const before = evaluateGAirmets(oldCycle(), 40.64, -73.76, new Date(Date.parse('2026-12-03T03:00:00Z') + 19_799_999));
    const result = evaluateGAirmets(oldCycle(), 40.64, -73.76, new Date(Date.parse('2026-12-03T03:00:00Z') + 19_800_000));
    expect('failedSnapshotMs' in result).toBe(false);
    expect(result.failedHours).toEqual([3]);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('failed-pull');
    expect(result.snapshotMs).toBe(Date.parse('2026-12-03T06:00:00Z'));
    expect(result.nextSnapshotMs).toBe(Date.parse('2026-12-03T09:00:00Z'));
    expect(before.failedSnapshotMs).toEqual([Date.parse('2026-12-03T06:00:00Z')]);
    expect(result).toEqual({ ...before, failedSnapshotMs: undefined });
  });
});
