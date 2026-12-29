/**
 * Recorded avalanche bulletins (tests/fixtures/caaml-bulletins.json), cut to the fields that are read. Each call gives a
 * fresh copy.
 *
 * Source: the Avalanche Warning Services of Tyrol, Carinthia, South Tyrol and Trentino (https://avalanche.report),
 * Salzburg, Styria and Lower Austria (https://lawinen-warnung.eu), and AINEVA (https://bollettini.aineva.it) with the owners of its data
 * (Agenzia Regionale per la Prevenzione e Protezione Ambientale del Veneto, Centro Nivometeorologico (CNM) di ARPA Lombardia, Protezione
 * Civile della Regione Autonoma Friuli Venezia Giulia, Regione Autonoma Valle d'Aosta), CC BY 4.0,
 * https://creativecommons.org/licenses/by/4.0/. Changed: shortened.
 *
 * **The `name` of a region in AINEVA's files is not to be used,** and is left out here: the list of names is older than the numbers.
 * In Piedmont `IT-21-CN-01` is "Alpi Cozie Sud di confine" in the file and "Monregalese Valleys" in the outlines. The bulletin of 29
 * December that speaks of places "along the border with France" names the numbers that lie on that border by the outlines, not by
 * the names. In Marche nothing recorded proves which is right, so its service is not read.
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
type File = 'southTyrol' | 'trentino' | 'tyrol' | 'styria' | 'lowerAustria' | 'salzburg' | 'tyrolApril' | 'salzburgApril' | 'carinthiaDecember24' |
  'venetoLatest' | 'venetoDecember28' | 'lombardyLatest' | 'lombardyDecember28' | 'friuliLatest' | 'aostaValleyApril';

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
/**
 * 23:53 in Italy. AINEVA's files run from midnight to midnight there: each `latest` one was then for 29 December, and
 * the one of 28 December was in force. `DECEMBER` is before the start of all of them.
 */
export const ITALY_EVENING = Date.parse('2026-12-28T22:53:00Z');
export const ITALY_MIDNIGHT = Date.parse('2026-12-28T23:00:00Z');
export const ITALY_APRIL = Date.parse('2026-04-12T09:00:00Z');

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
/** IT-34-BL-02, Ampezzo Dolomites. */
export const CORTINA: Point = { latitude: 46.537, longitude: 12.137 };
/** IT-25-SO-03, Eastern Retiche Alps. */
export const LIVIGNO: Point = { latitude: 46.538, longitude: 10.135 };
/** IT-25-LC-01, Lariane Prealps. */
export const LECCO: Point = { latitude: 45.95, longitude: 9.43 };
/** A corner of IT-25-LC-01 and IT-25-SO-04, Valtellina Orobie Alps. */
export const LECCO_VALTELLINA: Point = { latitude: 46.0027, longitude: 9.4782 };
/** IT-36-UD-03, Julian Alps without Canin. */
export const TARVISIO: Point = { latitude: 46.505, longitude: 13.579 };
/** IT-23-AO-20 in the margin: in no outline. */
export const MATTERHORN: Point = { latitude: 45.9763, longitude: 7.6586 };
/** IT-23-AO-12, Cogne Valley. */
export const COGNE: Point = { latitude: 45.608, longitude: 7.357 };
export const ROME: Point = { latitude: 41.89, longitude: 12.49 };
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

/** The read of an evening: today's file, and the latest one after it. */
export const withNext = (service: AvalancheServiceId, today: unknown, next: unknown): RegionalRead =>
  ({ ok: true, value: { ...readRegionalBulletin(today, service)!, next: readRegionalBulletin(next, service)! } });
/** The read of an evening on which today's file could not be read. */
export const withoutToday = (service: AvalancheServiceId, latest: unknown): RegionalRead =>
  ({ ok: true, value: { ...readRegionalBulletin(latest, service)!, todayUnread: 'not available' } });

export function answerInItaly(point: Point, reads: Partial<Record<AvalancheServiceId, RegionalRead>>, nowMs = ITALY_EVENING): RegionalAnswer {
  const byService = new Map(Object.entries(reads) as Array<[AvalancheServiceId, RegionalRead]>);
  return regionalAnswer(avalanchePlaceAt(point.latitude, point.longitude, 'it')!, byService, nowMs);
}

export const ITALIAN_DAY = {
  today: { startTime: '2026-12-27T23:00:00Z', endTime: '2026-12-28T23:00:00Z' },
  next: { startTime: '2026-12-28T23:00:00Z', endTime: '2026-12-29T23:00:00Z' }
} as const;

/** An **edited copy** of the recorded file of Friuli, which has one bulletin: for one of two days, and Tarvisio's region taken out or with a bulletin of its own. */
export function friuli(day: keyof typeof ITALIAN_DAY, region: 'absent' | CaamlRow = 'absent'): CaamlBody {
  const TARVIS = 'IT-36-UD-03';
  const [row] = recordedCaaml('friuliLatest').bulletins;
  const others = { ...row, validTime: ITALIAN_DAY[day], regions: (row.regions as Array<{ regionID: string }>).filter(({ regionID }) => regionID !== TARVIS) };
  return { bulletins: region === 'absent' ? [others] : [others, { ...others, regions: [{ regionID: TARVIS }], ...region }] };
}
