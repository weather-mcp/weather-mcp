/**
 * Hand-maintained declarations for scripts/lib/zone-cells.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export interface ZoneTown {
  latitude: number;
  longitude: number;
  /** The zone that GeoNames gives the town. */
  zone: string;
  population: number;
}

export interface ZoneSources {
  /** The zone that the server gives today, without the squares. */
  baseZone: (latitude: number, longitude: number) => string;
  /** The zones of the polygons at a point. */
  zonesAt: (latitude: number, longitude: number) => string[];
  /** A text that is equal for two zones with the same rules. */
  rulesOf: (zone: string) => string;
}

export interface ZoneCellCounts {
  towns: number;
  wrong: number;
  leftOut: number;
  disputed: number;
  repairable: number;
  cured: number;
  curedPeople: number;
  unresolved: number;
  unresolvedPeople: number;
  betterPoints: number;
  worsePoints: number;
  points: number;
}

export interface BuiltZoneCells {
  zones: { zone: string; cells: [number, number, number][] }[];
  cells: number;
  counts: ZoneCellCounts;
}

export const UNITS_PER_DEGREE: number;
export const LARGEST_CELL: number;
export const MAX_WORSE_POINTS: number;

export interface RulesSource {
  /** `presentZone` of `src/utils/zoneRules.ts`. */
  presentZone: (zone: string, ms: number, zoneData: string | undefined) => string;
  /** The version of the zone data that `offsetAt` reads (`process.versions.tz`). */
  zoneData: string | undefined;
  /** The offset in minutes of a zone name or a fixed offset, `NaN` for a zone that is not known. */
  offsetAt: (zone: string, ms: number) => number;
  firstYear: number;
  lastYear: number;
}

export function rulesReader(source: RulesSource): (zone: string) => string;
export function isLeftOut(townZone: string, base: string): boolean;
export function needsBothSources(townZone: string, base: string): boolean;
export function buildZoneCells(towns: readonly ZoneTown[], sources: ZoneSources): BuiltZoneCells;
