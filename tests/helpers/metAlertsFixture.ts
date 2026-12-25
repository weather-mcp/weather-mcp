/**
 * MET Norway's recorded warnings (tests/fixtures/metalerts-arctic.json), by the name of each entry, and one
 * whole answer exactly as it was served (tests/fixtures/metalerts-current.json, `current.json?lang=en`).
 */

import { readFileSync } from 'node:fs';

export interface RecordedMetAlert {
  geometry: { type: string; coordinates: unknown[] };
  properties: Record<string, string>;
  when: { interval: string[] };
}

type Name = 'a4' | 'a5' | 'b4' | 'skagerrak' | 'd2' | 'nordenskioldLand' | 'a3Cancelled' | 'icingCancelled';

export const RECORDED_MET_ALERTS = (
  JSON.parse(readFileSync(new URL('../fixtures/metalerts-arctic.json', import.meta.url), 'utf8')) as {
    features: Record<Name, RecordedMetAlert>;
  }
).features;

export const recordedMetAlertsBody = (): unknown =>
  JSON.parse(readFileSync(new URL('../fixtures/metalerts-current.json', import.meta.url), 'utf8'));
