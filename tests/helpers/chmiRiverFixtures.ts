/** CHMI's river list (cut) and station files (whole), as recorded on 2026-12-28 between 01:32Z and 01:36Z. */

import { readFileSync } from 'node:fs';

/** The clock of every test on these files (G67, G408). */
export const CHMI_RIVER_NOW = Date.parse('2026-12-28T01:36:00Z');

/** The design's sample point. */
export const PRAGUE = [50.0755, 14.4378] as const;

export const riverId = (number: string): string => `0-203-1-${number}`;

/** A fresh copy each time, so a test may change it. */
export function riverFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/chmi-rivers/${name}.json`, import.meta.url), 'utf8'));
}

export interface RawSeries {
  tsConID: string;
  unit: unknown;
  tsData: unknown;
}

/** A station file in CHMI's envelope. */
export function riverFile(number: string, tsList: RawSeries[]): unknown {
  return { objList: [{ objID: riverId(number), tsList }] };
}

export const stamp = (atMs: number): string => new Date(atMs).toISOString().replace('.000Z', 'Z');

export const rawRow = (atMs: number, value: unknown, affected: unknown = 0): Record<string, unknown> => ({
  dt: stamp(atMs),
  value,
  affected
});

/** A made file with one level, read `minutesAgo` before the clock of the recorded files. */
export function levelFile(number: string, cm: number, minutesAgo = 20): unknown {
  return riverFile(number, [{ tsConID: 'H', unit: 'CM', tsData: [rawRow(CHMI_RIVER_NOW - minutesAgo * 60_000, cm)] }]);
}
