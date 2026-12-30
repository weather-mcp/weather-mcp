/**
 * The lines that name an untestable G-AIRMET, in the three branches of `renderGAirmetPart` that no
 * test held (T3 of .devdocs/plan-untested-paths-impl.md; D3 of the design). Each row holds the
 * branch's own text, so a row cannot pass from another branch (G96). The fourth push, in the branch
 * with areas and no match, has its own test elsewhere.
 *
 * The builders copy `gairmet-snapshot-wording.test.ts`, which does not export them. Every instant
 * is a literal (G160).
 */
import { describe, it, expect } from 'vitest';
import { renderGAirmetPart, type FeedOutcome } from '../../src/handlers/aviationWeatherHandler.js';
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

const ok = (rows: GAirmetAdvisory[]): FeedOutcome<GAirmetAdvisory> => ({ kind: 'ok', rows });

// The 15:00Z cycle, read at 20:09Z: 18:00Z is the current snapshot.
const NOW = new Date('2026-11-28T20:09:00Z');
const T15 = '2026-11-28T15:00:00.000Z';
const T18 = '2026-11-28T18:00:00.000Z';
const T21 = '2026-11-28T21:00:00.000Z';
const AREA = rectStrings(34, 36, -100, -98);
const UNREADABLE_RING: AwcCoordinate[] = [{ lat: 'x', lon: 'y' }];

/** The one advisory that cannot be tested: no other item has this product or hazard. */
const ZULU = (validTime: string, coords: AwcCoordinate[]): GAirmetAdvisory =>
  gairmet(validTime, 3, coords, { product: 'ZULU', hazard: 'ICE', tag: 'Z' });

const NAMED = [
  '- G-AIRMET ZULU, ICE',
  'These could not be tested against this point. This is not an all-clear for them.'
];
const COVERAGE = 'G-AIRMETs cover the contiguous United States and its coastal waters only.';

const P15 = gairmet(T15, 0, AREA, { tag: 'P15' });
const P18 = gairmet(T18, 3, AREA, { tag: 'P18' });
const P21 = gairmet(T21, 6, AREA, { tag: 'P21' });

describe('G-AIRMET untestable advisories are named', () => {
  it('during a cycle change with no match', () => {
    // N21 says forecast hour 3 for 21:00Z, so it belongs to the 18:00Z cycle, not the 15:00Z one.
    const next = gairmet(T21, 3, AREA, { tag: 'N21' });
    const part = renderGAirmetPart([ok([P18, ZULU(T18, UNREADABLE_RING), next]), ok([]), ok([])], 45, -120, NOW);

    expect(part).toBe(
      [
        ...NAMED,
        'The G-AIRMET feed is changing forecast cycles, so this part may be missing advisories. Areas not listed here may still apply. This is not an all-clear; ask again in a few minutes.',
        COVERAGE
      ].join('\n\n')
    );
  });

  it('when a pull is empty and there is no match', () => {
    const part = renderGAirmetPart([ok([P15]), ok([P18, ZULU(T18, UNREADABLE_RING)]), ok([])], 45, -120, NOW);

    expect(part).toBe(
      [
        ...NAMED,
        'At least one of the three G-AIRMET forecast pulls returned no advisories while another did, so this part may be missing advisories. Areas not listed here may still apply. This is not an all-clear; ask again in a few minutes.',
        COVERAGE
      ].join('\n\n')
    );
  });

  it('beside a match', () => {
    const part = renderGAirmetPart([ok([P15]), ok([P18, ZULU(T18, UNREADABLE_RING)]), ok([P21])], 35, -99, NOW);

    expect(part).toBe(
      [
        [
          '**IFR (ceiling below 1,000 ft or visibility below 3 SM)** — G-AIRMET SIERRA',
          '**Snapshot valid:** 2026-11-28 18:00Z',
          '**Due to:** CIG BLW 010/VIS BLW 3SM BR'
        ].join('\n'),
        ...NAMED
      ].join('\n\n')
    );
  });

  it('when the current snapshot has no areas', () => {
    // The snapshot holds only a line contour. The area's time has no zone, so it is in no snapshot.
    const line = gairmet(T18, 3, [], { tag: 'L18', geometryType: 'LINE' });
    const part = renderGAirmetPart(
      [ok([P15]), ok([line, ZULU('2026-11-28T18:00:00', AREA)]), ok([P21])],
      35,
      -99,
      NOW
    );

    expect(part).toBe(
      [
        'The G-AIRMET feed returned no areas in the snapshot valid 2026-11-28 18:00Z. Treat this as unconfirmed, not as an all-clear.',
        ...NAMED,
        COVERAGE
      ].join('\n\n')
    );
  });
});

describe('a valid time on a day that the calendar does not have', () => {
  // `Date.parse` reads 29 February 2026 as 1 March, so the area at the point was shown as current.
  const now = new Date('2026-03-01T04:00:00Z');
  const here = rectStrings(44, 46, -121, -119);

  it('beside a snapshot that can be read: the advisory is named as not tested, never "none"', () => {
    const part = renderGAirmetPart([
      ok([gairmet('2026-02-29T03:00:00Z', 0, here, { product: 'ZULU', hazard: 'ICE' }), gairmet('2026-03-01T03:00:00Z', 0, AREA)]),
      ok([gairmet('2026-03-01T06:00:00Z', 3, AREA)]),
      ok([gairmet('2026-03-01T09:00:00Z', 6, AREA)])
    ], 45, -120, now);
    for (const line of NAMED) expect(part).toContain(line);
    expect(part).not.toContain('No G-AIRMET contains this point');
    expect(part).not.toContain('**Snapshot valid:**');
  });

  it('on every item: the feed is not current, and the advisories are named', () => {
    const part = renderGAirmetPart([
      ok([gairmet('2026-02-29T03:00:00Z', 0, here, { product: 'ZULU', hazard: 'ICE' })]),
      ok([gairmet('2026-02-29T06:00:00Z', 3, here, { product: 'TANGO', hazard: 'TURB-LO' })]),
      ok([])
    ], 45, -120, now);
    expect(part).toBe(
      [
        'The G-AIRMET feed is not current: no snapshot has a usable valid time. This is not an all-clear.',
        '- G-AIRMET ZULU, ICE\n- G-AIRMET TANGO, TURB-LO',
        NAMED[1],
        COVERAGE
      ].join('\n\n')
    );
  });

  const TANGO = [
    '**TURB-HI (turbulence at or above FL180)** — G-AIRMET TANGO',
    '**Snapshot valid:** 2026-03-01 06:00Z',
    '**Due to:** CIG BLW 010/VIS BLW 3SM BR'
  ].join('\n');
  const UNCONFIRMED =
    'Some G-AIRMET advisories have a valid time that does not exist, so this tool cannot confirm that the feed is not changing forecast cycles. Areas not listed here may still apply. This is not an all-clear.';
  const tango = gairmet('2026-03-01T06:00:00Z', 3, here, { product: 'TANGO', hazard: 'TURB-HI' });
  const bad = (day: string, geometryType: string): GAirmetAdvisory =>
    gairmet(day, 0, here, { product: 'ZULU', hazard: 'ICE', geometryType });

  it.each(['2026-02-29T00:00:00Z', '2026-02-29T03:00:00Z', '2026-02-32T00:00:00Z'])(
    'in a mixed pull (%s): the area of the next snapshot is still shown', day => {
      const good = gairmet('2026-03-01T03:00:00Z', 0, AREA);
      for (const first of [[good, bad(day, 'AREA')], [bad(day, 'AREA'), good]]) {
        const part = renderGAirmetPart([ok(first), ok([tango]), ok([gairmet('2026-03-01T09:00:00Z', 6, AREA)])], 45, -120, now);
        expect(part).toBe([TANGO, ...NAMED, UNCONFIRMED].join('\n\n'));
      }
    });

  it('on a contour line, which is not named: the area of the next snapshot is still shown', () => {
    const part = renderGAirmetPart([
      ok([gairmet('2026-03-01T03:00:00Z', 0, AREA), bad('2026-02-29T00:00:00Z', 'LINE')]),
      ok([tango]),
      ok([gairmet('2026-03-01T09:00:00Z', 6, AREA)])
    ], 45, -120, now);
    expect(part).toBe([TANGO, UNCONFIRMED].join('\n\n'));
  });

  it('beside a snapshot that is too old: the next area is shown, and the feed is still called not current', () => {
    // The 00:00Z cycle: the 03:00Z snapshot, the one in force, has the damaged times.
    const part = renderGAirmetPart([
      ok([gairmet('2026-03-01T00:00:00Z', 0, AREA)]),
      ok([bad('2026-02-29T03:00:00Z', 'AREA')]),
      ok([{ ...tango, forecastHour: 6 }])
    ], 45, -120, now);
    expect(part).toBe(
      [
        'The G-AIRMET feed is not current: its latest snapshot is valid 2026-03-01 06:00Z. This is not an all-clear.',
        TANGO,
        ...NAMED,
        UNCONFIRMED
      ].join('\n\n')
    );
  });
});
