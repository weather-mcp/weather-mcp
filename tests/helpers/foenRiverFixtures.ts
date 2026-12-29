/** FOEN's recorded answers (2026-12-28 and 2026-12-29), cut, and a stand-in for the platform that answers by station. */

import { readFileSync } from 'node:fs';

export interface FoenRow {
  parameterName: unknown;
  tsName: unknown;
  unitSymbol: unknown;
  timestamp: unknown;
  value: unknown;
  station: unknown;
}
export type FoenListRow = Record<'no' | 'name' | 'riverName' | 'latitude' | 'longitude' | 'status', unknown>;

function fixture(name: string): { data: { water: { observations: Record<string, unknown[]> } } } {
  return JSON.parse(readFileSync(new URL(`../fixtures/foen-rivers/${name}.json`, import.meta.url), 'utf8')) as never;
}

/** Fresh copies each time, so a test may change them. */
export const foenListRows = (): FoenListRow[] => fixture('stations').data.water.observations.stations as FoenListRow[];
/** The rows at 23:16Z for stations near Bern, Geneva and Bürglen and the odd ones, recorded with a wider query. */
export const foenRows = (): FoenRow[] => fixture('readings-2316z').data.water.observations.data_10min_mean as FoenRow[];
/** An answer to the query of the service, as sent at 01:51Z for 12 stations near Zurich; only the older rows are cut. */
export const foenZurichRows = (): FoenRow[] => fixture('readings-zurich').data.water.observations.data_10min_mean as FoenRow[];

export const foenList = (stations: readonly unknown[] = foenListRows()): unknown => ({ data: { water: { observations: { stations } } } });
export const foenReadings = (rows: readonly unknown[]): unknown => ({ data: { water: { observations: { data_10min_mean: rows } } } });

/** The answer of the platform to a query of this server: the list, or the recorded rows of the stations asked for. */
export function foenAnswer(query: string): unknown {
  if (query.includes('stations(limit')) return foenList();
  const ids = JSON.parse(/_in:(\["\d{4}".*?\])/.exec(query)![1]!) as string[];
  return foenReadings(foenRows().filter(row => ids.includes((row.station as { no: string }).no)));
}
