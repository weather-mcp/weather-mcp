/** The recorded answers of RMI's daily station values, and made ones in the same form. For tests only. */

import { readFileSync } from 'node:fs';

export interface RmiFeature {
  properties: Record<string, unknown>;
  geometry: unknown;
}
export interface RmiAnswer {
  type: string;
  features: RmiFeature[];
  numberMatched: number;
  numberReturned: number;
}

const load = (path: string): RmiAnswer => JSON.parse(readFileSync(new URL(`../fixtures/${path}`, import.meta.url), 'utf8')) as RmiAnswer;

export const rmiStationList = (): RmiAnswer => load('rmi-observations/stations.json');
export const rmiWeek = (): RmiAnswer => load('rmi-daily/week.json');
export const rmiCutAnswer = (): RmiAnswer => load('rmi-daily/cut.json');

/** A whole answer with these features. */
export function rmiAnswerOf(features: RmiFeature[]): RmiAnswer {
  return { type: 'FeatureCollection', features, numberMatched: features.length, numberReturned: features.length };
}

/** The station list without its last stations. */
export const rmiListOf = (count: number): RmiAnswer => rmiAnswerOf(rmiStationList().features.slice(0, count));

/** December 2026 as it was at 23:24Z on the 28th: four stations until the 21st, all 14 from the 22nd on. */
export function rmiDecember(): RmiAnswer {
  const before = load('rmi-daily/december.json').features.filter(({ properties }) => String(properties.timestamp) < '2026-12-22');
  return rmiAnswerOf([...before, ...rmiWeek().features]);
}

const PLUS_DAY = 86_400_000;
export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * PLUS_DAY).toISOString().slice(0, 10);

/** What a validated or a new row says of its values. */
export const flagsOf = (validated: boolean): string =>
  JSON.stringify({ validated: { PRECIP_QUANTITY: validated, TEMP_MAX: validated, TEMP_MIN: validated } });

export interface MadeRow {
  code: number;
  date: string;
  high?: unknown;
  low?: unknown;
  rain?: unknown;
  /** Default: all three validated. */
  flags?: unknown;
}

/** One MADE row in the recorded form. */
export function rmiRow({ code, date, high = 7, low = 2, rain = 1, flags = flagsOf(true) }: MadeRow): RmiFeature {
  return {
    geometry: null,
    properties: { code, timestamp: `${date}T00:00:00Z`, precip_quantity: rain, temp_max: high, temp_min: low, qc_flags: flags }
  };
}

/** MADE rows of one station, one for each amount, from a date on. */
export const rmiRains = (code: number, from: string, rains: readonly unknown[]): RmiFeature[] =>
  rains.map((rain, i) => rmiRow({ code, date: addDays(from, i), rain }));
