/**
 * Hand-maintained declarations for scripts/lib/jma-stations.mjs.
 * Nothing checks this file against the .mjs (the project does not enable allowJs), so a
 * changed export signature there must change this file too.
 */

/** Opaque here: made by a reader and handed to `buildJmaStations`. */
export type JmaListed = ReadonlyArray<Record<string, unknown>>;
export type JmaHistory = ReadonlyArray<Record<string, unknown>> | ReadonlyMap<string, unknown>;

export interface BuiltJmaPlace {
  lat: number;
  lon: number;
  elevationM: number;
  what: 'tp' | 't' | 'p';
  from: string;
  to: string;
}

export interface BuiltJmaStation {
  block: string;
  area: string;
  name: string;
  roman: string;
  places: BuiltJmaPlace[];
}

export const MAIN_FIRST_DATE: string;
export const AMEDAS_FIRST_DATE: string;
export function titleCase(name: string): string;
export function readSelectionPage(html: string, area: string): JmaListed;
export function readAmedasHistory(text: string): JmaHistory;
export function readMainHistory(bytes: Uint8Array): JmaHistory;
export function buildJmaStations(
  listed: JmaListed,
  history: { amedas: JmaHistory; main: JmaHistory }
): { stations: BuiltJmaStation[]; leftOut: string[] };
