/**
 * Recorded avalanche bulletins (tests/fixtures/caaml-bulletins.json), cut to the fields that are read. Each call gives a
 * fresh copy.
 *
 * Source: the Avalanche Warning Services of Tyrol, Carinthia, South Tyrol and Trentino (https://avalanche.report),
 * Salzburg, Styria and Lower Austria (https://lawinen-warnung.eu), CC BY 4.0, https://creativecommons.org/licenses/by/4.0/. Changed: shortened.
 */

import { readFileSync } from 'node:fs';
import {
  avalanchePlaceAt,
  readRegionalBulletin,
  regionalAnswer,
  type AvalancheServiceId,
  type RegionalAnswer,
  type RegionalRead
} from '../../src/utils/regionalAvalanche.js';

export interface CaamlRow {
  publicationTime?: unknown;
  validTime?: unknown;
  regions?: unknown;
  dangerRatings?: unknown;
  avalancheProblems?: unknown;
  avalancheActivity?: unknown;
}
export interface CaamlBody {
  bulletins: CaamlRow[];
}
type File = 'southTyrol' | 'trentino' | 'tyrol' | 'styria' | 'lowerAustria' | 'salzburg' | 'tyrolApril' | 'salzburgApril' | 'carinthiaDecember24';

const TEXT = readFileSync(new URL('../fixtures/caaml-bulletins.json', import.meta.url), 'utf8');

export const recordedCaaml = (file: File = 'tyrol'): CaamlBody => (JSON.parse(TEXT) as Record<File, CaamlBody>)[file];

/** The bulletin that names a region, to be changed in place. */
export function bulletinOf(body: CaamlBody, regionID: string): CaamlRow {
  const row = body.bulletins.find(({ regions }) => (regions as Array<{ regionID: string }>).some(region => region.regionID === regionID));
  if (!row) throw new Error(`no region ${regionID} in the file`);
  return row;
}

/** A copy of the file of 27 December with changes to the bulletin of one region. */
export function changedCaaml(change: CaamlRow, regionID = 'AT-07-21', file: File = 'tyrol'): CaamlBody {
  const body = recordedCaaml(file);
  Object.assign(bulletinOf(body, regionID), change);
  return body;
}

/** The files of 27 December run from 16:00 to 16:00 UTC; those of 12 April from 15:00 to 15:00. */
export const DECEMBER_START = Date.parse('2026-12-27T16:00:00Z');
export const DECEMBER_END = Date.parse('2026-12-28T16:00:00Z');
export const DECEMBER = Date.parse('2026-12-27T18:00:00Z');
export const APRIL = Date.parse('2026-04-12T09:00:00Z');
export const HOUR = 3_600_000;

interface Point {
  latitude: number;
  longitude: number;
}
/** AT-07-21, Gurgler Group. */
export const OBERGURGL: Point = { latitude: 46.87, longitude: 11.027 };
/** AT-07-07, Lechtal Alps West. */
export const ST_ANTON: Point = { latitude: 47.128, longitude: 10.264 };
/** AT-06-04-01, Schladming Tauern North. */
export const SCHLADMING: Point = { latitude: 47.394, longitude: 13.687 };
/** AT-06-15-02, Graz Highlands West: in no bulletin of the recorded file. */
export const GRAZ_HIGHLANDS: Point = { latitude: 47.169, longitude: 15.238 };
/** AT-08-03-01, Lechtal Alps Vorarlberg. */
export const LECH: Point = { latitude: 47.208, longitude: 10.142 };
/** IT-32-TN-16, Fassa Valley. */
export const CANAZEI: Point = { latitude: 46.477, longitude: 11.771 };
/** IT-32-BZ-08-03, Sarntal Alps South. */
export const BOLZANO: Point = { latitude: 46.498, longitude: 11.354 };
/** A corner of IT-32-BZ-18-02 in South Tyrol and IT-32-TN-16 in Trentino. Every other region is over 0.5 km away. */
export const SOUTH_TYROL_TRENTINO: Point = { latitude: 46.5229, longitude: 11.8234 };
export const VIENNA: Point = { latitude: 48.208, longitude: 16.373 };
/** A corner of AT-05-21 in Salzburg and AT-07-06 in Tyrol. */
export const SALZBURG_TYROL: Point = { latitude: 47.6055, longitude: 12.5739 };
/** A corner of AT-07-07 in Tyrol and AT-08-03-01 in Vorarlberg. */
export const TYROL_VORARLBERG: Point = { latitude: 47.2476, longitude: 10.2204 };

export const readOf = (service: AvalancheServiceId, body: unknown): RegionalRead => {
  const value = readRegionalBulletin(body, service);
  return value === undefined ? { ok: false, error: new Error('no list') } : { ok: true, value };
};

/** The answer for a point in `country`, with the body of each service. */
export function answerAt(point: Point, bodies: Partial<Record<AvalancheServiceId, unknown>>, nowMs = DECEMBER, country = 'at'): RegionalAnswer {
  const reads = new Map((Object.keys(bodies) as AvalancheServiceId[]).map(id => [id, readOf(id, bodies[id])]));
  return regionalAnswer(avalanchePlaceAt(point.latitude, point.longitude, country)!, reads, nowMs);
}
