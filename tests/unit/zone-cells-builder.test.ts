/**
 * The builder of `src/data/zoneCells.ts`, with made-up towns and zones: no file, no network.
 *
 * The rules of a made-up zone are its first letter: `A1` and `A2` have the same rules under two names. The server
 * gives `Old` everywhere unless a test says otherwise, and the polygons agree with GeoNames.
 */
import { describe, it, expect } from 'vitest';
import { DateTime } from 'luxon';
import { buildZoneCells, isLeftOut, needsBothSources, rulesReader, type ZoneSources, type ZoneTown } from '../../scripts/lib/zone-cells.mjs';
import { presentZone } from '../../src/utils/zoneRules.js';

const town = (latitude: number, longitude: number, zone: string, population = 1000): ZoneTown => ({
  latitude, longitude, zone, population,
});

const build = (towns: ZoneTown[], sources: Partial<ZoneSources> = {}) =>
  buildZoneCells(towns, {
    baseZone: () => 'Old',
    zonesAt: () => ['A1'],
    rulesOf: zone => (zone.includes('/') ? zone : zone.charAt(0)),
    ...sources,
  });
const cellsOf = (towns: ZoneTown[], sources?: Partial<ZoneSources>) => build(towns, sources).zones;

describe('buildZoneCells', () => {
  it('a wrong town alone gives one square of 0.1 degrees', () => {
    const built = build([town(10.03, 20.03, 'A1', 500)]);
    expect(built.zones).toEqual([{ zone: 'A1', cells: [[800, 1600, 8]] }]);
    expect(built.counts).toMatchObject({ towns: 1, wrong: 1, repairable: 1, cured: 1, curedPeople: 500, betterPoints: 25, worsePoints: 0 });
  });

  it('a right town beside it forces the cut', () => {
    // 0.07 degrees north: the other half of the square.
    expect(cellsOf([town(10.03, 20.03, 'A1'), town(10.08, 20.03, 'Old')])).toEqual([{ zone: 'A1', cells: [[800, 1600, 4]] }]);
  });

  it('two towns in one smallest square give none', () => {
    const built = build([town(10.001, 20.001, 'A1', 700), town(10.002, 20.002, 'Old')]);
    expect(built.zones).toEqual([]);
    expect(built.counts).toMatchObject({ cured: 0, unresolved: 1, unresolvedPeople: 700 });
  });

  it('another name with the same rules stops a square too (El Paso and Ciudad Juárez)', () => {
    expect(cellsOf([town(10.03, 20.03, 'A1'), town(10.08, 20.03, 'A2')], { baseZone: a => (a > 10.05 ? 'A2' : 'Old') })).toEqual([
      { zone: 'A1', cells: [[800, 1600, 4]] },
    ]);
  });

  it('two wrong towns with two names of the same rules each get their own', () => {
    expect(cellsOf([town(10.03, 20.03, 'A1'), town(10.08, 20.03, 'A2')])).toEqual([
      { zone: 'A1', cells: [[800, 1600, 4]] },
      { zone: 'A2', cells: [[804, 1600, 4]] },
    ]);
  });

  it('accepts 2 sample points that get worse, and not 3', () => {
    // The south row of the 0.1 degree square: five points at latitude 10.01, by their longitude.
    const worse = (count: number) => (a: number, b: number): string[] =>
      a < 10.015 && b < 20 + 0.02 * count - 0.001 ? ['Old'] : ['A1'];
    const two = build([town(10.03, 20.03, 'A1')], { zonesAt: worse(2) });
    expect(two.zones).toEqual([{ zone: 'A1', cells: [[800, 1600, 8]] }]);
    expect(two.counts).toMatchObject({ betterPoints: 23, worsePoints: 2, points: 25 });
    expect(cellsOf([town(10.03, 20.03, 'A1')], { zonesAt: worse(3) })).not.toEqual([{ zone: 'A1', cells: [[800, 1600, 8]] }]);
  });

  it('a town that only GeoNames calls wrong gives none, and stops a square of a neighbour', () => {
    const disputed = town(10.08, 20.03, 'A1');
    const zonesAt = (a: number): string[] => (a > 10.05 ? ['Old'] : ['A1']);
    const built = build([disputed], { zonesAt });
    expect(built.zones).toEqual([]);
    expect(built.counts).toMatchObject({ wrong: 1, disputed: 1, repairable: 0 });
    // Polygons that say A1 at every sample point but not at the disputed town itself.
    const atTown = (a: number, b: number): string[] => (a === 10.08 && b === 20.03 ? ['Old'] : ['A1']);
    expect(cellsOf([town(10.03, 20.03, 'A1'), disputed], { zonesAt: atTown })).toEqual([{ zone: 'A1', cells: [[800, 1600, 4]] }]);
  });

  it.each([
    ['Asia/Urumqi', 'Asia/Shanghai'],
    ['Asia/Shanghai', 'Asia/Urumqi'],
  ])('%s where the server gives %s is left out, and stops a square of a neighbour', (zone, base) => {
    expect(isLeftOut(zone, base)).toBe(true);
    const sources = { baseZone: (a: number): string => (a > 10.05 ? base : 'Old'), zonesAt: (): string[] => [zone, 'A1'] };
    const built = build([town(10.08, 20.03, zone)], sources);
    expect(built.zones).toEqual([]);
    expect(built.counts).toMatchObject({ wrong: 1, leftOut: 1, repairable: 0 });
    expect(cellsOf([town(10.08, 20.03, zone), town(10.03, 20.03, 'A1')], sources)).toEqual([{ zone: 'A1', cells: [[800, 1600, 4]] }]);
  });

  describe.each([
    ['Asia/Hebron', 'Asia/Jerusalem'],
    ['Asia/Jerusalem', 'Asia/Hebron'],
    ['Asia/Hebron', 'Asia/Amman'],
    ['Asia/Gaza', 'Asia/Jerusalem'],
    ['Asia/Jerusalem', 'Asia/Gaza'],
  ])('%s where the server gives %s', (zone, base) => {
    const baseZone = (a: number): string => (a > 10.05 ? base : 'Old');

    it('is left out where the polygons accept both, and stops a square of a neighbour', () => {
      expect(isLeftOut(zone, base)).toBe(false);
      expect(needsBothSources(zone, base)).toBe(true);
      const sources = { baseZone, zonesAt: (): string[] => [zone, base, 'A1'] };
      const built = build([town(10.08, 20.03, zone)], sources);
      expect(built.zones).toEqual([]);
      expect(built.counts).toMatchObject({ wrong: 1, leftOut: 1, repairable: 0 });
      expect(cellsOf([town(10.08, 20.03, zone), town(10.03, 20.03, 'A1')], sources)).toEqual([{ zone: 'A1', cells: [[800, 1600, 4]] }]);
    });

    it('is corrected where the polygons accept its own zone only', () => {
      const built = build([town(10.08, 20.03, zone)], { baseZone, zonesAt: () => [zone] });
      expect(built.zones).toEqual([{ zone, cells: [[800, 1600, 8]] }]);
      expect(built.counts).toMatchObject({ wrong: 1, leftOut: 0, repairable: 1, cured: 1 });
    });

    it('is a town where the sources disagree when the polygons accept neither', () => {
      const built = build([town(10.08, 20.03, zone)], { baseZone, zonesAt: () => ['Other/Zone'] });
      expect(built.zones).toEqual([]);
      expect(built.counts).toMatchObject({ leftOut: 0, disputed: 1 });
    });
  });

  describe('a sample point where both zones are accepted', () => {
    // The town's own point has its zone only. Of the south row of the square, `count` points have both.
    const both = (zone: string, base: string, count: number) => (a: number, b: number): string[] =>
      a < 10.015 && b < 20 + 0.02 * count - 0.001 ? [zone, base] : [zone];
    const cells = (zone: string, base: string, count: number) =>
      build([town(10.03, 20.03, zone)], { baseZone: () => base, zonesAt: both(zone, base, count) });

    it('counts as worse beside the West Bank: 2 are taken, and not 3', () => {
      const two = cells('Asia/Hebron', 'Asia/Jerusalem', 2);
      expect(two.zones).toEqual([{ zone: 'Asia/Hebron', cells: [[800, 1600, 8]] }]);
      expect(two.counts).toMatchObject({ betterPoints: 23, worsePoints: 2 });
      expect(cells('Asia/Hebron', 'Asia/Jerusalem', 3).zones).not.toEqual([{ zone: 'Asia/Hebron', cells: [[800, 1600, 8]] }]);
    });

    it('does not count for any other pair', () => {
      const three = cells('A1', 'Old', 3);
      expect(three.zones).toEqual([{ zone: 'A1', cells: [[800, 1600, 8]] }]);
      expect(three.counts).toMatchObject({ betterPoints: 22, worsePoints: 0 });
    });

    it('does not count where the zone of today is the new one already', () => {
      const built = build([town(10.03, 20.03, 'Asia/Hebron')], {
        baseZone: a => (a > 10.05 ? 'Asia/Hebron' : 'Asia/Jerusalem'), zonesAt: () => ['Asia/Hebron'],
      });
      expect(built.zones).toEqual([{ zone: 'Asia/Hebron', cells: [[800, 1600, 8]] }]);
      expect(built.counts).toMatchObject({ worsePoints: 0 });
    });
  });

  it('other pairs with these zones are not left out: Jordan, and the borders of Egypt and Jordan', () => {
    expect(isLeftOut('Asia/Amman', 'Asia/Hebron')).toBe(false);
    expect(isLeftOut('Asia/Gaza', 'Africa/Cairo')).toBe(false);
    expect(isLeftOut('Asia/Jerusalem', 'Asia/Amman')).toBe(false);
  });

  it('and they need no second look: the polygons may accept the zone of today there', () => {
    expect(needsBothSources('Asia/Amman', 'Asia/Hebron')).toBe(false);
    expect(needsBothSources('Asia/Gaza', 'Africa/Cairo')).toBe(false);
    expect(needsBothSources('Asia/Jerusalem', 'Asia/Amman')).toBe(false);
  });

  it('gives the same output for any order of the towns', () => {
    const towns = [town(-33.21, -70.44, 'B1'), town(10.03, 20.03, 'A1'), town(10.33, 20.03, 'A1'), town(10.33, 19.03, 'A1'), town(10.08, 20.03, 'A2')];
    const sources = { zonesAt: (a: number): string[] => (a < 0 ? ['B1'] : ['A1']) };
    const built = cellsOf(towns, sources);
    expect(built).toEqual([
      { zone: 'A1', cells: [[800, 1600, 4], [824, 1520, 8], [824, 1600, 8]] },
      { zone: 'A2', cells: [[804, 1600, 4]] },
      { zone: 'B1', cells: [[-2664, -5640, 8]] },
    ]);
    expect(cellsOf([...towns].reverse(), sources)).toEqual(built);
  });

  it('a town exactly on an edge belongs to the square north and east of it', () => {
    expect(cellsOf([town(10.1, 20.1, 'A1')])).toEqual([{ zone: 'A1', cells: [[808, 1608, 8]] }]);
    expect(cellsOf([town(-10.1, -20.1, 'A1')])).toEqual([{ zone: 'A1', cells: [[-808, -1608, 8]] }]);
  });

  it('a town with the rules of the server gives none', () => {
    expect(build([town(10, 20, 'Other')]).counts).toMatchObject({ wrong: 0, cured: 0 });
  });
});

describe('rulesReader', () => {
  const reader = (zoneData: string) => rulesReader({
    presentZone, zoneData, offsetAt: (zone, ms) => DateTime.fromMillis(ms, { zone }).offset, firstYear: 2025, lastYear: 2027,
  });

  it("uses the server's own rules: Cuba differs from its neighbours in the winter of 2026/27", () => {
    // 2026e is the newest data that does not know the change, so the row of zoneRules.ts decides.
    const rulesOf = reader('2026e');
    for (const other of ['America/New_York', 'America/Port-au-Prince', 'America/Nassau']) {
      expect(rulesOf('America/Havana'), other).not.toBe(rulesOf(other));
    }
    expect(rulesOf('America/New_York')).toBe(rulesOf('America/Nassau'));
  });

  it('reads every day: a zone that differs for one day only has other rules', () => {
    const day = Date.UTC(2026, 2, 11, 12);
    const rulesOf = rulesReader({
      presentZone: zone => zone, zoneData: undefined, offsetAt: (zone, ms) => (zone === 'B' && ms === day ? 60 : 0), firstYear: 2025, lastYear: 2027,
    });
    expect(rulesOf('A')).not.toBe(rulesOf('B'));
    expect(rulesOf('A').split(',')).toHaveLength(1095);
  });

  it('a zone that is not known has rules of its own', () => {
    expect(reader('2026e')('Not/A_Zone')).toBe('unknown Not/A_Zone');
  });
});
