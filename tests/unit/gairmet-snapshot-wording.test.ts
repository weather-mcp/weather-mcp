/**
 * The wording of the G-AIRMET empty-pull and cycle-change sentences, locked in
 * every state that renders them. Neither sentence may say "current snapshot":
 * both render in states with no current snapshot. Design:
 * `.devdocs/plan-gairmet-empty-pull-wording-impl.md` (T2).
 *
 * The builders copy `gairmet-before-first-snapshot.test.ts`, which does not
 * export them. Every instant is a literal (G160).
 */

import { describe, it, expect } from 'vitest';
import {
  renderGAirmetPart,
  GAIRMET_DOMAIN_SENTENCE,
  GAIRMET_EMPTY_PULL_SENTENCE,
  GAIRMET_CYCLE_CHANGE_SENTENCE,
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

// The 21:00Z cycle.
const T21 = '2026-11-28T21:00:00.000Z';
const T00 = '2026-11-29T00:00:00.000Z';
const T03 = '2026-11-29T03:00:00.000Z';

const C21 = (overrides: Partial<GAirmetAdvisory> = {}): GAirmetAdvisory =>
  gairmet(T21, 0, rectStrings(38, 40, -100, -98), { tag: 'C21', ...overrides });
const D00 = (): GAirmetAdvisory => gairmet(T00, 3, rectStrings(38, 40, -100, -98), { tag: 'D00' });
const E03 = (): GAirmetAdvisory => gairmet(T03, 6, rectStrings(38, 40, -100, -98), { tag: 'E03' });

const NOW = new Date('2026-11-28T20:50:00Z');
const NOW_22 = new Date('2026-11-28T22:00:00Z');
// The 15:00Z cycle, read at 20:09Z: 18:00Z is the current snapshot.
const P15 = (): GAirmetAdvisory =>
  gairmet('2026-11-28T15:00:00.000Z', 0, rectStrings(30, 32, -100, -98), { tag: 'P15' });
const P18 = (): GAirmetAdvisory =>
  gairmet('2026-11-28T18:00:00.000Z', 3, rectStrings(34, 36, -100, -98), { tag: 'P18' });
const NOW_P = new Date('2026-11-28T20:09:00Z');

const ok = (rows: GAirmetAdvisory[]): FeedOutcome<GAirmetAdvisory> => ({ kind: 'ok', rows });
const bad: FeedOutcome<GAirmetAdvisory> = { kind: 'failed', error: new Error('boom') };

const NOT_ALL_CLEAR = 'This is not an all-clear';
const NO_MATCH_LAT = 45;
const NO_MATCH_LON = -120;

describe('G-AIRMET empty-pull and cycle-change wording', () => {
  it('(1) empty pull after ok (a current snapshot): the empty-pull sentence, no "current snapshot"', () => {
    const part = renderGAirmetPart([ok([P15()]), ok([P18()]), ok([])], NO_MATCH_LAT, NO_MATCH_LON, NOW_P);
    expect(part).not.toContain('No G-AIRMET snapshot is valid yet');
    expect(part).toBe([GAIRMET_EMPTY_PULL_SENTENCE, GAIRMET_DOMAIN_SENTENCE].join('\n\n'));
    expect(part).not.toContain('current snapshot');
    expect(part).toContain(NOT_ALL_CLEAR);
  });

  it('(2) empty pull after next-snapshot: the opening and the empty-pull sentence agree', () => {
    const part = renderGAirmetPart([ok([]), ok([D00()]), ok([E03()])], NO_MATCH_LAT, NO_MATCH_LON, NOW_22);
    expect(part).toContain(
      'No G-AIRMET snapshot is valid yet. The next one is valid 2026-11-29 00:00Z, and this part reads that one.'
    );
    expect(part).toContain(GAIRMET_EMPTY_PULL_SENTENCE);
    expect(part).not.toContain('current snapshot');
    expect(part).not.toContain('snapshot may be incomplete');
    expect(part).toContain(NOT_ALL_CLEAR);
  });

  it('(3) an empty-pull answer cannot begin as next-snapshot with an untrusted placement', () => {
    // Unreachable for the empty-pull sentence: `failed ? 'failed-pull' : emptyPull ? ...`
    // (aviationHazards.ts, the rule 5 block) gives a failed pull the failed-pull reason, so
    // an empty-pull answer has no failed pull, no placed instant, and its next snapshot
    // (`nextMs`, aviationHazards.ts:~598) comes from an answered row: the marker is always
    // 'answered'. Assert the nearest reachable state instead: failed-pull plus an empty pull
    // at a placement age at or past 5 h 30 min (the (g) clock of the before-first-snapshot file).
    const mismatched = (): GAirmetAdvisory =>
      gairmet('2026-12-05T00:00:00.000Z', 9, [], { tag: 'M09', geometryType: 'LINE' });
    const AT_LIMIT = new Date('2026-12-04T20:30:00.000Z');
    const part = renderGAirmetPart([ok([]), ok([mismatched()]), bad], 39.7392, -104.9903, AT_LIMIT);
    // Exact body: the failed-hour line (hour only, no placed time at the trust limit), then
    // coverage. The not-all-clear clause alone would also pass if the empty-pull sentence
    // replaced the failure (diff review codex-F2).
    expect(part).toBe(
      [
        'G-AIRMET forecast hour +6 could not be retrieved (boom). This is not an all-clear.',
        GAIRMET_DOMAIN_SENTENCE
      ].join('\n\n')
    );
  });

  it('(4) cycle change with a current snapshot: the cycle-change sentence', () => {
    const next = gairmet('2026-11-28T21:00:00.000Z', 3, rectStrings(30, 32, -100, -98), { tag: 'N21' });
    const part = renderGAirmetPart([ok([P18(), next]), ok([]), ok([])], NO_MATCH_LAT, NO_MATCH_LON, NOW_P);
    expect(part).toContain(GAIRMET_CYCLE_CHANGE_SENTENCE);
    expect(part).not.toContain('current snapshot');
    expect(part).toContain(NOT_ALL_CLEAR);
  });

  it('(5) cycle change without a current snapshot: the sentence and coverage, no "current snapshot"', () => {
    const part = renderGAirmetPart(
      [ok([C21(), gairmet(T00, 6, rectStrings(30, 32, -100, -98), { tag: 'X00' })]), ok([]), ok([])],
      NO_MATCH_LAT,
      NO_MATCH_LON,
      NOW
    );
    expect(part).toBe([GAIRMET_CYCLE_CHANGE_SENTENCE, GAIRMET_DOMAIN_SENTENCE].join('\n\n'));
    expect(part).not.toContain('current snapshot');
    expect(part).toContain(NOT_ALL_CLEAR);
  });

  it('(6) the constants are pinned to the T1 text', () => {
    expect(GAIRMET_EMPTY_PULL_SENTENCE).toBe(
      'At least one of the three G-AIRMET forecast pulls returned no advisories while another did, so this part may be missing advisories. Areas not listed here may still apply. This is not an all-clear; ask again in a few minutes.'
    );
    expect(GAIRMET_CYCLE_CHANGE_SENTENCE).toBe(
      'The G-AIRMET feed is changing forecast cycles, so this part may be missing advisories. Areas not listed here may still apply. This is not an all-clear; ask again in a few minutes.'
    );
  });

  it('(7) two pulls empty beside one non-empty: the same sentence, no "current snapshot"', () => {
    const part = renderGAirmetPart([ok([]), ok([D00()]), ok([])], NO_MATCH_LAT, NO_MATCH_LON, NOW_22);
    expect(part).toContain(GAIRMET_EMPTY_PULL_SENTENCE);
    expect(part).not.toContain('current snapshot');
    expect(part).toContain(NOT_ALL_CLEAR);
  });
});
