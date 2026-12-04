/**
 * A G-AIRMET answer read before the first snapshot of a cycle, made
 * `incomplete` by rule 5 (`src/utils/aviationHazards.ts`, `evaluateGAirmets`).
 * Design: `.devdocs/plan-gairmet-next-snapshot-failed-hour.md` (rev 1: the
 * field is `'answered' | 'unavailable'`).
 *
 * A separate file, so the three locks stay unedited:
 * `aviation-hazards.test.ts`, `aviation-hazards-failed-pull.test.ts` and
 * `aviation-weather-handler.test.ts`. The builders copy the failed-pull
 * file's shapes; that file does not export them.
 *
 * Clock: one cycle at 21:00Z, snapshots C21 (fore 0, 21:00Z), D00 (fore 3,
 * 00:00Z) and E03 (fore 6, 03:00Z), read at 20:50Z, 10 min before the first.
 * Every instant and boundary is a literal (G160).
 */

import { describe, it, expect } from 'vitest';
import { evaluateGAirmets, type GAirmetPullFailure } from '../../src/utils/aviationHazards.js';
import {
  renderGAirmetPart,
  gairmetFailedHourLine,
  GAIRMET_DOMAIN_SENTENCE,
  GAIRMET_EMPTY_PULL_SENTENCE,
  GAIRMET_NO_FORECAST_HOUR_SENTENCE,
  GAIRMET_CYCLE_CHANGE_SENTENCE,
  GAIRMET_NO_SNAPSHOT_YET_SENTENCE,
  type FeedOutcome
} from '../../src/handlers/aviationWeatherHandler.js';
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

// The 21:00Z cycle.
const T21 = '2026-11-28T21:00:00.000Z';
const T00 = '2026-11-29T00:00:00.000Z';
const T03 = '2026-11-29T03:00:00.000Z';
const MS21 = Date.parse('2026-11-28T21:00:00.000Z');
const MS00 = Date.parse('2026-11-29T00:00:00.000Z');
const MS03 = Date.parse('2026-11-29T03:00:00.000Z');

const C21 = (overrides: Partial<GAirmetAdvisory> = {}): GAirmetAdvisory =>
  gairmet(T21, 0, rectStrings(38, 40, -100, -98), { tag: 'C21', ...overrides });
const D00 = (): GAirmetAdvisory => gairmet(T00, 3, rectStrings(38, 40, -100, -98), { tag: 'D00' });
const E03 = (): GAirmetAdvisory => gairmet(T03, 6, rectStrings(38, 40, -100, -98), { tag: 'E03' });

const IN_C21 = [39, -99] as const;
const NOW = new Date('2026-11-28T20:50:00Z');
const NOW_22 = new Date('2026-11-28T22:00:00Z');

// The 15:00Z cycle, for the ok-converted control (the failed-pull file's shape,
// read at 20:09Z). Named apart from the 21:00Z cycle's builders: its 21:00Z item is fore 6.
const P15 = (): GAirmetAdvisory =>
  gairmet('2026-11-28T15:00:00.000Z', 0, rectStrings(30, 32, -100, -98), { tag: 'P15' });
const P18 = (): GAirmetAdvisory =>
  gairmet('2026-11-28T18:00:00.000Z', 3, rectStrings(34, 36, -100, -98), { tag: 'P18' });
const P21 = (): GAirmetAdvisory =>
  gairmet('2026-11-28T21:00:00.000Z', 6, rectStrings(38, 40, -100, -98), { tag: 'P21' });
const NOW_P = new Date('2026-11-28T20:09:00Z');

describe('evaluateGAirmets — beforeFirstSnapshot (rule 5 on a next-snapshot result)', () => {
  it('(a) fore 0 failed: the next snapshot is the placed failed hour, unavailable, nothing tested', () => {
    const result = evaluateGAirmets([failed(0), [D00()], [E03()]], IN_C21[0], IN_C21[1], NOW);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('failed-pull');
    expect(result.beforeFirstSnapshot).toBe('unavailable');
    expect(result.snapshotMs).toBe(MS21);
    expect('nextSnapshotMs' in result).toBe(false);
    expect(result.failedSnapshotMs).toEqual([MS21]);
    expect(result.failedHours).toEqual([0]);
    expect(result.matches).toEqual([]);
    expect(result.areaCount).toBe(0);
  });

  it('(b) fore 3 failed: the next snapshot was read, answered, and its area is matched', () => {
    const result = evaluateGAirmets([[C21()], failed(3), [E03()]], IN_C21[0], IN_C21[1], NOW);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('failed-pull');
    expect(result.beforeFirstSnapshot).toBe('answered');
    expect(result.snapshotMs).toBe(MS21);
    expect('nextSnapshotMs' in result).toBe(false);
    expect(result.failedSnapshotMs).toEqual([MS00]);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['C21', MS21]]);
    expect(result.areaCount).toBe(1);
  });

  it('(c) empty fore 0 at 22:00Z: D00 itself is read, answered', () => {
    const result = evaluateGAirmets([[], [D00()], [E03()]], 45, -120, NOW_22);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('empty-pull');
    expect(result.beforeFirstSnapshot).toBe('answered');
    expect(result.snapshotMs).toBe(MS00);
    expect('nextSnapshotMs' in result).toBe(false);
    expect(result.matches).toEqual([]);
    expect(result.areaCount).toBe(1);
  });

  it('(d) an item with no forecastHour: the other two still fix one cycle, forecast-hour, answered', () => {
    const pulls = [[C21({ forecastHour: null as unknown as number })], [D00()], [E03()]];
    const result = evaluateGAirmets(pulls, IN_C21[0], IN_C21[1], NOW);
    expect(result.status).toBe('incomplete');
    expect(result.incompleteReason).toBe('forecast-hour');
    expect(result.beforeFirstSnapshot).toBe('answered');
    expect(result.snapshotMs).toBe(MS21);
    expect(result.matches.map((m) => [m.advisory.tag, m.snapshotMs])).toEqual([['C21', MS21]]);
  });

  describe('(g) an unavailable next snapshot needs a trusted placement (5 h 30 min after the cycle)', () => {
    // 15:00Z cycle fixed by one LINE row at fore 3 reporting hour +9 (valid
    // 2026-12-05T00:00Z); fore 0 empty, fore 6 failed, so +6 is placed at 21:00Z.
    const mismatched = (): GAirmetAdvisory =>
      gairmet('2026-12-05T00:00:00.000Z', 9, [], { tag: 'M09', geometryType: 'LINE' });
    const pulls = (): (GAirmetAdvisory[] | GAirmetPullFailure)[] => [[], [mismatched()], failed(6)];
    // 2026-12-04T15:00Z + 5 h 30 min = 20:30Z.
    const JUST_BEFORE = new Date('2026-12-04T20:29:59.999Z');
    const AT_LIMIT = new Date('2026-12-04T20:30:00.000Z');

    it('5 h 30 min - 1 ms: unavailable, and the failed time is named', () => {
      const result = evaluateGAirmets(pulls(), 39.7392, -104.9903, JUST_BEFORE);
      expect(result.status).toBe('incomplete');
      expect(result.beforeFirstSnapshot).toBe('unavailable');
      expect(result.failedSnapshotMs).toEqual([Date.parse('2026-12-04T21:00:00.000Z')]);
    });

    it('exactly 5 h 30 min: the field is absent, and so is the failed time', () => {
      const result = evaluateGAirmets(pulls(), 39.7392, -104.9903, AT_LIMIT);
      expect(result.status).toBe('incomplete');
      expect('beforeFirstSnapshot' in result).toBe(false);
      expect('failedSnapshotMs' in result).toBe(false);
    });

    it('render at exactly 5 h 30 min: no opening sentence', () => {
      const ok = (rows: GAirmetAdvisory[]): FeedOutcome<GAirmetAdvisory> => ({ kind: 'ok', rows });
      const bad: FeedOutcome<GAirmetAdvisory> = { kind: 'failed', error: new Error('boom') };
      const part = renderGAirmetPart([ok([]), ok([mismatched()]), bad], 39.7392, -104.9903, AT_LIMIT);
      expect(part).not.toContain('No G-AIRMET snapshot is valid yet');
      expect(part).toContain('This is not an all-clear.');
    });
  });

  it('(e) boundary: the next snapshot exactly 3 h ahead is converted; 3 h 1 min ahead is stale', () => {
    const atLimit = evaluateGAirmets([[], [D00()], [E03()]], 45, -120, new Date(MS00 - 10_800_000));
    expect(atLimit.status).toBe('incomplete');
    expect(atLimit.incompleteReason).toBe('empty-pull');
    expect(atLimit.beforeFirstSnapshot).toBe('answered');
    expect(atLimit.snapshotMs).toBe(MS00);

    const past = evaluateGAirmets([[], [D00()], [E03()]], 45, -120, new Date(MS00 - 10_860_000));
    expect(past.status).toBe('stale');
    expect('beforeFirstSnapshot' in past).toBe(false);
    expect(past.snapshotMs).toBe(MS03);
  });

  describe('(f) absent on every other result', () => {
    it('an ok result made incomplete by a failed fore 0 (control)', () => {
      const result = evaluateGAirmets([failed(0), [P18()], [P21()]], 35, -99, NOW_P);
      expect(result.status).toBe('incomplete');
      expect(result.incompleteReason).toBe('failed-pull');
      expect('beforeFirstSnapshot' in result).toBe(false);
    });

    it('a complete next-snapshot', () => {
      const result = evaluateGAirmets([[C21()], [D00()], [E03()]], IN_C21[0], IN_C21[1], NOW);
      expect(result.status).toBe('next-snapshot');
      expect('beforeFirstSnapshot' in result).toBe(false);
    });

    it('a plain ok', () => {
      const result = evaluateGAirmets([[P15()], [P18()], [P21()]], 35, -99, NOW_P);
      expect(result.status).toBe('ok');
      expect('beforeFirstSnapshot' in result).toBe(false);
    });

    it('stale', () => {
      const result = evaluateGAirmets([[P15()], [P18()], [P21()]], 35, -99, new Date('2026-11-29T02:00:00Z'));
      expect(result.status).toBe('stale');
      expect('beforeFirstSnapshot' in result).toBe(false);
    });

    it('all three failed', () => {
      const result = evaluateGAirmets([failed(0), failed(3), failed(6)], IN_C21[0], IN_C21[1], NOW);
      expect(result.status).toBe('incomplete');
      expect('beforeFirstSnapshot' in result).toBe(false);
    });

    it('failed + [] + []', () => {
      const result = evaluateGAirmets([failed(0), [], []], IN_C21[0], IN_C21[1], NOW);
      expect(result.status).toBe('incomplete');
      expect('beforeFirstSnapshot' in result).toBe(false);
    });

    it('a cycle-change with no current snapshot (out of scope: unchanged)', () => {
      // One pull holding 21:00Z (cycle 21:00Z) and 00:00Z at fore 6 (cycle 18:00Z).
      const pulls = [[C21(), gairmet(T00, 6, rectStrings(30, 32, -100, -98), { tag: 'X00' })]];
      const result = evaluateGAirmets(pulls, IN_C21[0], IN_C21[1], NOW);
      expect(result.status).toBe('cycle-change');
      expect(result.snapshotMs).toBe(MS21);
      expect('beforeFirstSnapshot' in result).toBe(false);
    });
  });
});

describe('renderGAirmetPart — next-snapshot sentence on an incomplete answer', () => {
  const ok = (rows: GAirmetAdvisory[]): FeedOutcome<GAirmetAdvisory> => ({ kind: 'ok', rows });
  const bad: FeedOutcome<GAirmetAdvisory> = { kind: 'failed', error: new Error('boom') };
  const FULL_21 =
    'No G-AIRMET snapshot is valid yet. The next one is valid 2026-11-28 21:00Z, and this part reads that one.';
  const FAILED_0 =
    'G-AIRMET snapshot valid 2026-11-28 21:00Z (forecast hour +0) could not be retrieved (boom). This is not an all-clear.';

  it('(a) fore 0 failed: the short opening, the failed line for 21:00Z (+0), then coverage', () => {
    const part = renderGAirmetPart([bad, ok([D00()]), ok([E03()])], 45, -120, NOW);
    expect(GAIRMET_NO_SNAPSHOT_YET_SENTENCE).toBe('No G-AIRMET snapshot is valid yet.');
    expect(gairmetFailedHourLine(0, new Error('boom'), MS21)).toBe(FAILED_0);
    expect(part).toBe(
      [
        'No G-AIRMET snapshot is valid yet.',
        FAILED_0,
        GAIRMET_DOMAIN_SENTENCE
      ].join('\n\n')
    );
    expect(part).not.toContain('this part reads that one');
    expect(part).toContain('This is not an all-clear.');
  });

  it('(b) fore 3 failed: the full sentence, the match block, then the failed line for +3, no coverage', () => {
    const part = renderGAirmetPart([ok([C21()]), bad, ok([E03()])], IN_C21[0], IN_C21[1], NOW);
    expect(part).toBe(
      [
        FULL_21,
        [
          '**IFR (ceiling below 1,000 ft or visibility below 3 SM)** — G-AIRMET SIERRA',
          '**Snapshot valid:** 2026-11-28 21:00Z',
          '**Due to:** CIG BLW 010/VIS BLW 3SM BR'
        ].join('\n'),
        gairmetFailedHourLine(3, new Error('boom'), MS00)
      ].join('\n\n')
    );
    expect(part).not.toContain(GAIRMET_DOMAIN_SENTENCE);
  });

  it('(c) empty pull (22:00Z): the full sentence names 00:00Z, then the empty-pull sentence, then coverage', () => {
    const part = renderGAirmetPart([ok([]), ok([D00()]), ok([E03()])], 45, -120, NOW_22);
    expect(part).toBe(
      [
        'No G-AIRMET snapshot is valid yet. The next one is valid 2026-11-29 00:00Z, and this part reads that one.',
        GAIRMET_EMPTY_PULL_SENTENCE,
        GAIRMET_DOMAIN_SENTENCE
      ].join('\n\n')
    );
  });

  it('(d) missing forecastHour: the full sentence, the no-forecast-hour sentence, then coverage', () => {
    const part = renderGAirmetPart(
      [ok([C21({ forecastHour: null as unknown as number })]), ok([D00()]), ok([E03()])],
      45,
      -120,
      NOW
    );
    expect(part).toBe([FULL_21, GAIRMET_NO_FORECAST_HOUR_SENTENCE, GAIRMET_DOMAIN_SENTENCE].join('\n\n'));
    expect(part).toContain('This is not an all-clear.');
  });

  it('(e) control: an ok result made incomplete by a failed fore 0 has no opening sentence', () => {
    const part = renderGAirmetPart([bad, ok([P18()]), ok([P21()])], 35, -99, NOW_P);
    expect(part).not.toContain('No G-AIRMET snapshot is valid yet');
    expect(part).toContain(
      'G-AIRMET snapshot valid 2026-11-28 15:00Z (forecast hour +0) could not be retrieved (boom). This is not an all-clear.'
    );
  });

  it('(f) cycle-change with no current snapshot: no opening sentence (out of scope, unchanged)', () => {
    const part = renderGAirmetPart(
      [ok([C21(), gairmet(T00, 6, rectStrings(30, 32, -100, -98), { tag: 'X00' })]), ok([]), ok([])],
      45,
      -120,
      NOW
    );
    expect(part).not.toContain('No G-AIRMET snapshot is valid yet');
    expect(part).toBe([GAIRMET_CYCLE_CHANGE_SENTENCE, GAIRMET_DOMAIN_SENTENCE].join('\n\n'));
  });
});
