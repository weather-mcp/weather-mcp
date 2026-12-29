/** The recorded answers of GeoSphere Austria's daily values, and a station list of any length. For tests only. */

import { readFileSync } from 'node:fs';

export interface GeosphereEntry {
  type: string;
  id: unknown;
  name: unknown;
  lat: unknown;
  lon: unknown;
  altitude: unknown;
  valid_from: unknown;
  valid_to: unknown;
}
export interface GeosphereSlot {
  unit: string;
  data: unknown[];
}
export interface GeosphereAnswer {
  type: string;
  timestamps: unknown[];
  features: Array<{
    geometry: { coordinates: unknown };
    properties: { station: unknown; parameters: Record<string, GeosphereSlot> };
  }>;
}

const load = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/geosphere-daily/${name}.json`, import.meta.url), 'utf8'));

export const geosphereAnswer = (name: 'vienna-2025-01' | 'vienna-2026-12'): GeosphereAnswer => load(name) as GeosphereAnswer;
export const recordedEntries = (): GeosphereEntry[] => (load('stations') as { stations: GeosphereEntry[] }).stations;

/** A made entry, far from every place in the tests unless `over` moves it. */
export function madeEntry(id: number, over: Partial<GeosphereEntry> = {}): GeosphereEntry {
  return {
    type: 'INDIVIDUAL',
    id,
    name: `Made ${id}`,
    lat: 40,
    lon: 1,
    altitude: 100,
    valid_from: '1900-01-01T00:00:00+00:00',
    valid_to: '2100-12-31T00:00:00+00:00',
    ...over
  };
}

/** `entries`, filled up to `size` with made ones far away. */
export function stationListOf(entries: GeosphereEntry[], size = 1_116): { stations: GeosphereEntry[] } {
  const fill = Array.from({ length: Math.max(0, size - entries.length) }, (_, i) => madeEntry(900_000 + i));
  return { stations: [...entries, ...fill] };
}

/** An answer with the same made values on each day of a range. */
export function madeAnswer(
  startDate: string,
  days: number,
  stations: Record<string, { tlmax: unknown; tlmin: unknown; rr: unknown; mark?: unknown }>
): GeosphereAnswer {
  const first = Date.parse(`${startDate}T00:00:00Z`);
  const fill = (value: unknown): unknown[] => Array.from({ length: days }, () => value);
  return {
    type: 'FeatureCollection',
    timestamps: Array.from({ length: days }, (_, i) => `${new Date(first + i * 86_400_000).toISOString().slice(0, 10)}T00:00+00:00`),
    features: Object.entries(stations).map(([id, { tlmax, tlmin, rr, mark = 20 }]) => ({
      geometry: { coordinates: [0, 0] },
      properties: {
        station: Number(id),
        parameters: {
          tlmax: { unit: '°C', data: fill(tlmax) },
          tlmin: { unit: '°C', data: fill(tlmin) },
          rr: { unit: 'mm', data: fill(rr) },
          tlmax_flag: { unit: 'code', data: fill(mark) },
          tlmin_flag: { unit: 'code', data: fill(mark) },
          rr_flag: { unit: 'code', data: fill(mark) }
        }
      }
    }))
  };
}
