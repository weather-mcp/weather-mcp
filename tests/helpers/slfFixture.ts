/**
 * SLF's recorded bulletin (tests/fixtures/slf-bulletin.json): some regions of four moments of 2026, with their real
 * outlines, without the station weather and the long texts that are not read. Each call gives a fresh copy.
 */

import { readFileSync } from 'node:fs';

export interface SlfRow {
  type: string;
  id?: unknown;
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown>;
}
export interface SlfBody {
  type: string;
  features: SlfRow[];
}
type Moment = 'december' | 'april12' | 'april13' | 'august';

const TEXT = readFileSync(new URL('../fixtures/slf-bulletin.json', import.meta.url), 'utf8');

/** The body as SLF sends it, with the recorded regions only. */
export const recordedSlf = (moment: Moment = 'december'): SlfBody => ({
  type: 'FeatureCollection',
  features: (JSON.parse(TEXT) as Record<Moment, SlfRow[]>)[moment]
});

export const DAVOS_ID = '5123';
export const ZERMATT_ID = '4222';
export const URSEREN_ID = '2224';
export const PLATEAU_ID = '9311';
export const TOGGENBURG_ID = '3221';

/** One recorded region of a body, to be changed in place. */
export function rowOf(body: SlfBody, id: string): SlfRow {
  const row = body.features.find(feature => feature.id === id);
  if (!row) throw new Error(`no region ${id} in the fixture`);
  return row;
}

/** The moment at which each body was in force. */
export const MOMENTS: Record<Moment, number> = {
  december: Date.parse('2026-12-27T17:44:00Z'),
  april12: Date.parse('2026-04-12T12:00:00Z'),
  april13: Date.parse('2026-04-13T18:00:00Z'),
  august: Date.parse('2026-08-05T12:00:00Z')
};

/** Points in the recorded regions, and one outside all of them. */
export const DAVOS = { latitude: 46.8, longitude: 9.84 };
export const ZERMATT = { latitude: 46.02, longitude: 7.75 };
export const ZURICH = { latitude: 47.37, longitude: 8.54 };
export const VADUZ = { latitude: 47.14, longitude: 9.52 };
export const BASEL = { latitude: 47.56, longitude: 7.59 };
export const CHAMONIX = { latitude: 45.92, longitude: 6.87 };
/** Half way on an edge that Toggenburg (1 Low) and the Eastern Swiss plateau (no level) share. */
export const SHARED_EDGE = { latitude: (47.176729 + 47.18992) / 2, longitude: (8.773863 + 8.775001) / 2 };
