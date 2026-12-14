/**
 * Hand-maintained declarations for scripts/lib/malaysia-districts.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export interface MetDistrict {
  id: string;
  name: string;
}

export interface MalaysiaTables {
  /** DOSM name to MET id, where the two sources spell one district differently. */
  spelling: Record<string, string>;
  /** DOSM districts for which MET Malaysia has no forecast. */
  noMetDistrict: string[];
  /** Parent MET id to the MET districts inside it that have no polygon. */
  separate: Record<string, MetDistrict[]>;
  /** MET ids that are an old name of another one. */
  retired: MetDistrict[];
}

export interface BuildOptions {
  tables?: MalaysiaTables;
  minimums?: { districts: number; points: number; metIds: number };
  toleranceKm?: number;
}

export interface BuiltDistrict {
  id?: string;
  name: string;
  /** `[outer, ...holes]` per polygon; each ring is a delta-coded integer list. */
  polygons: number[][][];
}

export interface BuiltMalaysiaDistricts {
  districts: BuiltDistrict[];
  separateDistricts: Record<string, MetDistrict[]>;
  retiredIds: string[];
}

export const TOLERANCE_KM: number;
export const MALAYSIA_TABLES: MalaysiaTables;

export function buildMalaysiaDistricts(
  featureCollection: unknown,
  metDistricts: readonly MetDistrict[],
  options?: BuildOptions
): BuiltMalaysiaDistricts;
