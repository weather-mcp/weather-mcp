/**
 * Hand-maintained declarations for scripts/lib/avalanche-regions.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

export interface BuiltAvalancheRegion {
  id: string;
  name: string;
  /** One delta-coded integer list for each part. */
  rings: number[][];
}

export const COORD_SCALE: number;

export function encodeRing(ring: ReadonlyArray<readonly [number, number]>): number[];

export function buildAvalancheRegions(
  files: ReadonlyArray<{ service: string; collection: unknown }>,
  names: Readonly<Record<string, unknown>>,
  today: string,
  report?: (text: string) => void
): BuiltAvalancheRegion[];

export function renderAvalancheRegions(
  regions: readonly BuiltAvalancheRegion[],
  services: readonly string[],
  today: string
): string;
