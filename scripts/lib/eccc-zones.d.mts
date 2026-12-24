/**
 * Hand-maintained declarations for scripts/lib/eccc-zones.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export interface EcccZoneBuildOptions {
  minimumZones?: number;
  toleranceKm?: number;
}

export interface BuiltEcccForecastZones {
  version: string;
  /** Each outline is a delta-coded integer list. */
  outlines: number[][];
  points: number;
  /** The largest distance from a source corner north of 50 degrees to its own outline. */
  errorKm: number;
}

export const TOLERANCE_KM: number;
export const NORTH_OF: number;

export function buildEcccForecastZones(collection: unknown, options?: EcccZoneBuildOptions): BuiltEcccForecastZones;
