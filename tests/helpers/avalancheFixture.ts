/** NVE's recorded regions and daily rows (tests/fixtures/avalanche-nve.json). Each call gives a fresh copy. */

import { readFileSync } from 'node:fs';

export type NveRow = Record<string, unknown>;

interface Recorded {
  regions: NveRow[];
  /** 26 to 28 December 2026: 3 full, 3 outlook, no rating. */
  nordenskioldLand: NveRow[];
  /** 14 to 16 April 2026: no rating, 4 full, 3 outlook. */
  svalbardVestApril: NveRow[];
  /** 26 to 28 December 2026: 1 full, 1 outlook, no rating. */
  tromso: NveRow[];
  /** 26 to 28 December 2026: 3 full, 2 outlook, no rating. */
  jotunheimen: NveRow[];
  /** 26 to 28 December 2026: no rating at all. */
  oslo: NveRow[];
}

const TEXT = readFileSync(new URL('../fixtures/avalanche-nve.json', import.meta.url), 'utf8');

export const recordedNve = (): Recorded => JSON.parse(TEXT) as Recorded;

/** One of the recorded regions, as a row. */
export const nveRegion = (id: number): NveRow => {
  const row = recordedNve().regions.find(region => region.Id === id);
  if (!row) throw new Error(`no region ${id} in the fixture`);
  return row;
};

export const DECEMBER = ['2026-12-26', '2026-12-27', '2026-12-28'] as const;
export const APRIL = ['2026-04-14', '2026-04-15', '2026-04-16'] as const;

/** Points in the recorded regions. */
export const LONGYEARBYEN = { latitude: 78.2232, longitude: 15.6267 };
export const NY_ALESUND = { latitude: 78.9235, longitude: 11.9099 };
export const TROMSO = { latitude: 69.6492, longitude: 18.9553 };
export const OSLO = { latitude: 59.9139, longitude: 10.7522 };
