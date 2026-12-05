/**
 * Environment Agency flood warnings and alerts (`/id/floods`) — pure, zero-I/O middle layer.
 *
 * Three-layer split: `src/services/environmentAgency.ts` fetches one point request and caches this
 * module's parsed projection; this module parses, filters, orders and renders; the alerts handler
 * places the section on the MeteoAlarm arm for `gb` points. No network call, no service import.
 *
 * The safety posture, in one place:
 * - **Envelope (G4).** A body that is not a plain object, or whose `items` is not an array, is
 *   refused (`EaFloodShapeError`), never read as an empty list. An empty `items` array is a real
 *   empty.
 * - **Cap (G8).** More than `EA_FLOOD_MAX_ITEMS` entries refuses the whole answer; it never trims,
 *   because a trimmed list would be used to say "nothing here".
 * - **Unreadable entries.** A non-object entry is counted, not dropped and not a refusal, and the
 *   section says so: silence would be an all-clear.
 * - **Levels.** 1-3 are in force; 4 ("Warning no longer in force") is never listed. A level that is
 *   not an integer 1-4 is listed first, under its published severity text and "level not stated"
 *   (G56: a string `"3"`, `null`, `0`, `5` and `2.5` are all unknown).
 * - **Times (G162).** EA publishes wall-clock strings with no zone. They render as published,
 *   date and minute, with no zone suffix and no conversion; this module never calls `new Date`.
 * - **Upstream text (G203, G116).** Every single-line field goes through `singleLineText` after a
 *   server-owned label; the message goes verbatim inside `fenceRawText`.
 *
 * Shapes verified against captured bodies (`tests/fixtures/ea-floods-*-20261204.json`, G206).
 */

import type { EAFloodArea, EAFloodItem } from '../types/environmentAgency.js';
import { fenceRawText, singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * The `dist` (km) sent with the point request: EA matches flood areas by polygon, and this small
 * radius tells a point a few metres outside an area's edge. Interpolated into the section copy.
 */
export const EA_FLOOD_MATCH_DIST_KM = 1;

/**
 * More entries than this refuses the answer (G8). Measured: 43 items nationally on 2026-12-03, 17
 * on 2026-12-04; a 1 km point query sees a handful.
 */
export const EA_FLOOD_MAX_ITEMS = 200;

/**
 * The attribution the Open Government Licence requires for this API, quoted
 * **exactly** as the Environment Agency publishes it at
 * `environment.data.gov.uk/flood-monitoring/doc/reference` (fetched
 * 2026-09-02): "If you make use of this data please acknowledge this with the
 * following attribution statement".
 *
 * A licence-mandated string is not ours to reword, reflow, or capitalise
 * differently. Copy it, do not retype it.
 */
export const EA_ATTRIBUTION =
  'this uses Environment Agency flood and river level data from the real-time data API (Beta)';

/** The footer line the alerts answer gains when the flood section is present. */
export const EA_FLOOD_FOOTER = `*Flood warnings: Environment Agency, Open Government Licence v3.0; ${EA_ATTRIBUTION}*`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type EaFloodLevel = 1 | 2 | 3 | 4 | 'unknown';

/** One parsed flood item: the fields the section renders, each kept only when well-typed. */
export interface EaFlood {
  level: EaFloodLevel;
  severity?: string;
  description?: string;
  riverOrSea?: string;
  county?: string;
  floodAreaId?: string;
  isTidal?: boolean;
  message?: string;
  timeRaised?: string;
  timeMessageChanged?: string;
  timeSeverityChanged?: string;
}

/** The parsed, unfiltered answer (G6: the in-force filter runs at read). */
export interface EaFloodList {
  items: EaFlood[];
  /** Entries that were not objects: counted and named, never dropped silently. */
  unreadable: number;
}

/** The section's input: the parsed list, or a failure of any kind (transport, shape, cap). */
export type EaFloodPart = { ok: true; value: EaFloodList } | { ok: false };

export type EaFloodDetail = 'summary' | 'standard' | 'full';

/** A body the parser refuses: no usable envelope, or more entries than the cap. */
export class EaFloodShapeError extends Error {
  constructor() {
    super('Environment Agency flood warnings response is not usable');
    this.name = 'EaFloodShapeError';
  }
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: keyof EAFloodItem | keyof EAFloodArea): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function readLevel(value: unknown): EaFloodLevel {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 4) {
    return value as 1 | 2 | 3 | 4;
  }
  return 'unknown';
}

function projectItem(entry: Record<string, unknown>): EaFlood {
  const flood: EaFlood = { level: readLevel(entry['severityLevel' satisfies keyof EAFloodItem]) };
  const area = entry['floodArea' satisfies keyof EAFloodItem];
  const areaRecord = isPlainObject(area) ? area : undefined;

  const severity = readString(entry, 'severity');
  if (severity !== undefined) flood.severity = severity;
  const description = readString(entry, 'description');
  if (description !== undefined) flood.description = description;
  const riverOrSea = areaRecord ? readString(areaRecord, 'riverOrSea') : undefined;
  if (riverOrSea !== undefined) flood.riverOrSea = riverOrSea;
  const county = areaRecord ? readString(areaRecord, 'county') : undefined;
  if (county !== undefined) flood.county = county;
  const floodAreaId =
    readString(entry, 'floodAreaID') ?? (areaRecord ? readString(areaRecord, 'notation') : undefined);
  if (floodAreaId !== undefined) flood.floodAreaId = floodAreaId;
  const isTidal = entry['isTidal' satisfies keyof EAFloodItem];
  if (typeof isTidal === 'boolean') flood.isTidal = isTidal;
  const message = readString(entry, 'message');
  if (message !== undefined) flood.message = message;
  const timeRaised = readString(entry, 'timeRaised');
  if (timeRaised !== undefined) flood.timeRaised = timeRaised;
  const timeMessageChanged = readString(entry, 'timeMessageChanged');
  if (timeMessageChanged !== undefined) flood.timeMessageChanged = timeMessageChanged;
  const timeSeverityChanged = readString(entry, 'timeSeverityChanged');
  if (timeSeverityChanged !== undefined) flood.timeSeverityChanged = timeSeverityChanged;
  return flood;
}

/**
 * Parse an `/id/floods` body by field name. Throws `EaFloodShapeError` for a body that is not a
 * plain object, an `items` that is not an array (G4), or more than `EA_FLOOD_MAX_ITEMS` entries
 * (G8). A non-object entry is counted in `unreadable`. The `polygon`, `envelope` and `@id` URLs
 * are not projected.
 */
export function parseEaFloods(body: unknown): EaFloodList {
  if (!isPlainObject(body)) {
    throw new EaFloodShapeError();
  }
  const entries = body.items;
  if (!Array.isArray(entries)) {
    throw new EaFloodShapeError();
  }
  if (entries.length > EA_FLOOD_MAX_ITEMS) {
    throw new EaFloodShapeError();
  }
  const items: EaFlood[] = [];
  let unreadable = 0;
  for (const entry of entries as unknown[]) {
    if (isPlainObject(entry)) {
      items.push(projectItem(entry));
    } else {
      unreadable += 1;
    }
  }
  return { items, unreadable };
}

// ---------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------

const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:\.(\d+))?)?$/;

/**
 * An EA time as published: `YYYY-MM-DDTHH:MM[:SS[.fff]]` renders `YYYY-MM-DD HH:MM`; any other
 * string renders through `singleLineText` unchanged; `undefined` or blank renders nothing. Never
 * `new Date`, never a zone suffix, never a conversion (G162).
 */
export function formatEaPublishedTime(s: string | undefined): string | undefined {
  if (s === undefined) {
    return undefined;
  }
  const match = WALL_CLOCK.exec(s);
  if (match) {
    return `${match[1]} ${match[2]}`;
  }
  return singleLineText(s);
}

// ---------------------------------------------------------------------------
// Filter and order
// ---------------------------------------------------------------------------

function levelRank(level: EaFloodLevel): number {
  return level === 'unknown' ? 0 : level;
}

/**
 * The sort key for `timeMessageChanged`: the wall-clock string with seconds and fraction (missing
 * seconds read as `00`, the fraction padded to nine digits), or undefined. Display stays at the
 * minute; the order does not.
 */
function messageTimeKey(flood: EaFlood): string | undefined {
  const s = flood.timeMessageChanged;
  if (s === undefined) {
    return undefined;
  }
  const match = WALL_CLOCK.exec(s);
  if (!match) {
    return undefined;
  }
  return `${match[1]} ${match[2]}:${match[3] ?? '00'}.${(match[4] ?? '').slice(0, 9).padEnd(9, '0')}`;
}

/**
 * Order (A2): unknown level first, then 1, 2, 3, 4; inside a level, `timeMessageChanged` newest
 * first; a time that does not normalise sorts after those that do; ties keep upstream order
 * (`Array.prototype.sort` is stable). Returns a new array.
 */
export function sortEaFloods(items: readonly EaFlood[]): EaFlood[] {
  return [...items].sort((a, b) => {
    const byLevel = levelRank(a.level) - levelRank(b.level);
    if (byLevel !== 0) {
      return byLevel;
    }
    const ta = messageTimeKey(a);
    const tb = messageTimeKey(b);
    if (ta === undefined || tb === undefined) {
      if (ta === tb) return 0;
      return ta === undefined ? 1 : -1;
    }
    return ta === tb ? 0 : ta > tb ? -1 : 1;
  });
}

/** Every item whose level is not 4, in section order. Level 4 is never listed; unknown always is. */
export function inForceFloods(list: EaFloodList): EaFlood[] {
  return sortEaFloods(list.items.filter((item) => item.level !== 4));
}

// ---------------------------------------------------------------------------
// Copy (GD3)
// ---------------------------------------------------------------------------

const SEVERITY_NAMES: Record<1 | 2 | 3, string> = {
  1: 'Severe Flood Warning',
  2: 'Flood Warning',
  3: 'Flood Alert',
};

const SEVERITY_MARKERS: Record<1 | 2 | 3, string> = {
  1: '🔴',
  2: '🟠',
  3: '🟡',
};

function plural(n: number, singular: string, pluralForm: string): string {
  return n === 1 ? singular : pluralForm;
}

function warningsOrAlerts(n: number): string {
  return `flood ${plural(n, 'warning', 'warnings')} or ${plural(n, 'alert', 'alerts')}`;
}

function itemName(flood: EaFlood): string {
  if (flood.level === 'unknown' || flood.level === 4) {
    return `${singleLineText(flood.severity) ?? 'Flood warning'} (level not stated)`;
  }
  return SEVERITY_NAMES[flood.level];
}

function itemMarker(flood: EaFlood): string {
  if (flood.level === 'unknown' || flood.level === 4) {
    return '⚠️';
  }
  return SEVERITY_MARKERS[flood.level];
}

function renderItem(flood: EaFlood, detail: EaFloodDetail): string {
  const description = singleLineText(flood.description);
  let out = `${itemMarker(flood)} **${itemName(flood)}**${description ? ` — ${description}` : ''}\n`;

  const riverParts: string[] = [];
  const riverOrSea = singleLineText(flood.riverOrSea);
  if (riverOrSea) riverParts.push(`**River or sea:** ${riverOrSea}`);
  if (flood.isTidal !== undefined) riverParts.push(`**Tidal:** ${flood.isTidal ? 'yes' : 'no'}`);
  if (riverParts.length > 0) out += `${riverParts.join(' · ')}\n`;

  const county = singleLineText(flood.county);
  if (county) out += `**County:** ${county}\n`;

  const timeParts: string[] = [];
  const reviewed = formatEaPublishedTime(flood.timeRaised);
  if (reviewed) timeParts.push(`**Last reviewed:** ${reviewed}`);
  const severityChanged = formatEaPublishedTime(flood.timeSeverityChanged);
  if (severityChanged) timeParts.push(`**Severity changed:** ${severityChanged}`);
  const messageChanged = formatEaPublishedTime(flood.timeMessageChanged);
  if (messageChanged) timeParts.push(`**Message changed:** ${messageChanged}`);
  if (timeParts.length > 0) out += `${timeParts.join(' · ')}\n`;

  const areaId = singleLineText(flood.floodAreaId);
  if (areaId) out += `**Flood area:** ${areaId}\n`;

  if (detail === 'full' && flood.message !== undefined && singleLineText(flood.message) !== undefined) {
    out += `\n**Message:**\n${fenceRawText(flood.message)}\n`;
  }
  return out;
}

function severityCounts(items: readonly EaFlood[]): string {
  const order: EaFloodLevel[] = ['unknown', 1, 2, 3];
  const parts: string[] = [];
  for (const level of order) {
    const n = items.filter((item) => item.level === level).length;
    if (n === 0) continue;
    const label = level === 'unknown' || level === 4 ? 'Level not stated' : SEVERITY_NAMES[level];
    parts.push(`${label}: ${n}`);
  }
  return parts.join(' | ');
}

/**
 * The `## Flood warnings — Environment Agency (England)` section, ending in one newline. `cap` is
 * the handler's display cap for `standard` / `full`; it is not read at `summary`.
 */
export function formatEaFloodSection(part: EaFloodPart, detail: EaFloodDetail, cap: number): string {
  let out = `## Flood warnings — Environment Agency (England)\n\n`;
  out += `*Flood areas within ${EA_FLOOD_MATCH_DIST_KM} km of this point, as matched by the Environment Agency. Times are as published by the Environment Agency, which states no time zone.*\n\n`;

  if (!part.ok) {
    return `${out}⚠️ Environment Agency flood warnings could not be retrieved — this is not an all-clear.\n`;
  }

  const inForce = inForceFloods(part.value);
  const unreadable = part.value.unreadable;
  const unreadableLine =
    unreadable > 0
      ? `⚠️ ${unreadable} ${plural(unreadable, 'entry', 'entries')} in the Environment Agency answer could not be read — this is not an all-clear.\n`
      : '';

  if (inForce.length === 0) {
    if (unreadable > 0) {
      return out + unreadableLine;
    }
    return `${out}No Environment Agency flood warning or alert is in force for flood areas within ${EA_FLOOD_MATCH_DIST_KM} km of this point. The Environment Agency covers England only; Wales, Scotland and Northern Ireland have their own flood warning services (Natural Resources Wales, SEPA, the Department for Infrastructure).\n`;
  }

  out += `⚠️ **${inForce.length} ${warningsOrAlerts(inForce.length)} in force**\n\n`;

  if (detail === 'summary') {
    out += `**By severity:** ${severityCounts(inForce)}\n\n`;
    out += `*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n`;
  } else {
    const shown = inForce.slice(0, cap);
    const remaining = inForce.length - shown.length;
    out += shown.map((flood) => renderItem(flood, detail)).join('\n');
    if (remaining > 0) {
      const hint = detail === 'full' ? '' : ' Use detail="full" to see more.';
      out += `\n*…and ${remaining} more ${warningsOrAlerts(remaining)}.${hint}*\n`;
    }
  }

  if (unreadable > 0) {
    out += `\n${unreadableLine}`;
  }
  return out;
}
