/** NVE's recorded landslide feeds and CAP documents (tests/fixtures/landslide-nve/), bytes as they came. */

import { readFileSync } from 'node:fs';

/**
 * `feed-october`: 24 October 2025 (584699 yellow, 584701 orange). `feed-december`: 25 December 2025 (584776).
 * `feed-quiet`: no item. The numbers are CAP documents. 584691 has two rings and an English description that is blank.
 */
export type LandslideFile = 'feed-october' | 'feed-december' | 'feed-quiet' | '584691' | '584699' | '584701' | '584776' | '585006';

/** The text of a file, with each `[from, to]` replaced once. A text that is not there is an error, never a silent no-op. */
export function landslideXml(file: LandslideFile, ...changes: ReadonlyArray<readonly [from: string, to: string]>): string {
  let xml = readFileSync(new URL(`../fixtures/landslide-nve/${file}.xml`, import.meta.url), 'utf8');
  for (const [from, to] of changes) {
    if (!xml.includes(from)) throw new Error(`"${from.slice(0, 60)}" is not in ${file}.xml`);
    xml = xml.replace(from, () => to);
  }
  return xml;
}

/** The same for every place where `from` stands. */
export function landslideXmlAll(file: LandslideFile, from: string, to: string): string {
  const xml = landslideXml(file);
  if (!xml.includes(from)) throw new Error(`"${from.slice(0, 60)}" is not in ${file}.xml`);
  return xml.replaceAll(from, () => to);
}

export const ID = {
  yellow: '2.49.0.1.578.1.251024151227.584699',
  orange: '2.49.0.1.578.1.251024151227.584701',
  december: '2.49.0.1.578.1.251225102018.584776'
} as const;

/** Over 584701 and far from 584699. */
export const DOKKA = { latitude: 60.835, longitude: 10.071 };
/** Over 584776 and 585006. */
export const BODO = { latitude: 67.2804, longitude: 14.4049 };
export const BERGEN = { latitude: 60.3913, longitude: 5.3221 };
