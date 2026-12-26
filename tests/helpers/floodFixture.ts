/** NVE's recorded flood feeds and CAP documents (tests/fixtures/flood-nve/), bytes as they came. */

import { readFileSync } from 'node:fs';
import { readLandslideDocument } from '../../src/services/landslideWarnings.js';
import type { LandslideWarning } from '../../src/types/landslide.js';

/**
 * `feed-august`: 7 to 10 August 2023, twelve items. `feed-quiet`: no item, with a byte order mark. The numbers are CAP
 * documents, all for 7 August to 9 August 2023 at 06:59: 525543 red, 525537 orange, and 525535 yellow with an English
 * description that is blank.
 */
export type FloodFile = 'feed-august' | 'feed-quiet' | '525543' | '525537' | '525535';

/** The text of a file, with each `[from, to]` replaced once. A text that is not there is an error, never a silent no-op. */
export function floodXml(file: FloodFile, ...changes: ReadonlyArray<readonly [from: string, to: string]>): string {
  let xml = readFileSync(new URL(`../fixtures/flood-nve/${file}.xml`, import.meta.url), 'utf8');
  for (const [from, to] of changes) {
    if (!xml.includes(from)) throw new Error(`"${from.slice(0, 60)}" is not in ${file}.xml`);
    xml = xml.replace(from, () => to);
  }
  return xml;
}

export const FLOOD_ID = {
  red: '2.49.0.1.578.1.230808194500.525543',
  orange: '2.49.0.1.578.1.230808180800.525537',
  yellow: '2.49.0.1.578.1.230808180800.525535'
} as const;

export const FLOOD_TITLE = {
  red: 'Varsel om flomfare, rødt nivå for Deler av Sør-Norge 08.08.2023',
  orange: 'Varsel om flomfare, oransje nivå for deler av Sør-Norge 08.08.2023',
  yellow: 'Varsel om flomfare, gult nivå for deler av Sør-Norge 08.08.2023'
} as const;

const FILE = { red: '525543', orange: '525537', yellow: '525535' } as const satisfies Record<keyof typeof FLOOD_ID, FloodFile>;

/** A recorded flood warning, as the service reads it, with other values for some fields. */
export function recordedFlood(level: keyof typeof FLOOD_ID, fields: Partial<LandslideWarning> = {}): LandslideWarning {
  const warning = readLandslideDocument(floodXml(FILE[level]), { identifier: FLOOD_ID[level], title: FLOOD_TITLE[level] });
  if (typeof warning === 'string') throw new Error(`${level} is ${warning}`);
  return { ...warning, ...fields };
}

/** The feed of August, cut to the three items that have a recorded document. */
export function threeFloods(): string {
  const wanted: readonly string[] = Object.values(FLOOD_ID);
  return floodXml('feed-august').replace(/<item>.*?<\/item>/gs, item => (wanted.some(id => item.includes(`>${id}<`)) ? item : ''));
}

/** Under the red one, and outside the orange and the yellow one. */
export const HONEFOSS = { latitude: 60.168, longitude: 10.256 };
