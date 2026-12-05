/**
 * NWS generic alert events and their one hazard line (pure, I/O-free).
 *
 * Six NWS products carry an event name that says the product type, not the hazard ("Special
 * Weather Statement"). Below full detail the reader sees no hazard for them. This module holds the
 * closed list and builds one line: NWS's own `NWSheadline` parameter, else a labelled excerpt of the
 * description's first sentence, else nothing. Upstream text goes through `singleLineText` and is
 * never escaped (G116) or fenced.
 */
import { singleLineText } from './upstreamText.js';

/** The six generic NWS events, in NWS's published casing. A re-cased or unknown name is not generic. */
export const NWS_GENERIC_EVENTS: ReadonlySet<string> = new Set([
  'Special Weather Statement',
  'Short Term Forecast',
  'Hazardous Weather Outlook',
  'Marine Weather Statement',
  'Severe Weather Statement',
  'Hydrologic Outlook',
]);

/** Bound of the description excerpt, in code points (not UTF-16 units, G81). */
export const NWS_HAZARD_EXCERPT_MAX_CHARS = 200;

/** Abbreviation tokens whose period does not end a sentence. */
const ABBREVIATIONS: ReadonlySet<string> = new Set(['St', 'Mt', 'Ft', 'Pt', 'Hwy', 'Rte', 'Co', 'U.S']);

/** True when the event, cleaned to one line, is one of the six generic events. */
export function isNwsGenericEvent(event: unknown): boolean {
  const name = singleLineText(event);
  return name !== undefined && NWS_GENERIC_EVENTS.has(name);
}

function endsSentenceAt(text: string, index: number): boolean {
  const ch = text[index];
  if (ch !== '.' && ch !== '!' && ch !== '?') {
    return false;
  }
  const next = text[index + 1];
  if (next !== undefined && !/\s/.test(next)) {
    return false;
  }
  if (ch === '.') {
    let start = index;
    while (start > 0 && !/\s/.test(text[start - 1] as string)) {
      start -= 1;
    }
    if (ABBREVIATIONS.has(text.slice(start, index))) {
      return false;
    }
  }
  return true;
}

/**
 * The first sentence of a description as one line, bounded to 200 code points (then `…`);
 * `undefined` when the input is not a string or nothing is left after cleaning.
 */
export function firstSentenceExcerpt(description: unknown): string | undefined {
  const text = singleLineText(description);
  if (text === undefined) {
    return undefined;
  }
  let sentence = text;
  for (let i = 0; i < text.length; i += 1) {
    if (endsSentenceAt(text, i)) {
      sentence = text.slice(0, i + 1);
      break;
    }
  }
  const points = Array.from(sentence);
  if (points.length <= NWS_HAZARD_EXCERPT_MAX_CHARS) {
    return sentence;
  }
  return `${points.slice(0, NWS_HAZARD_EXCERPT_MAX_CHARS).join('').trimEnd()}…`;
}

function publishedHeadline(parameters: unknown): string | undefined {
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters)) {
    return undefined;
  }
  if (!Object.hasOwn(parameters, 'NWSheadline')) {
    return undefined;
  }
  const value = (parameters as Record<string, unknown>)['NWSheadline'];
  if (!Array.isArray(value)) {
    return undefined;
  }
  return singleLineText(value[0]);
}

/**
 * The whole hazard line for an alert, no trailing newline: `**Hazard:** <NWSheadline>`, else
 * `**From the description:** <excerpt>`, else `undefined` (also for a non-generic event).
 */
export function nwsGenericHazardLine(
  event: unknown,
  parameters: unknown,
  description: unknown,
): string | undefined {
  if (!isNwsGenericEvent(event)) {
    return undefined;
  }
  const headline = publishedHeadline(parameters);
  if (headline !== undefined) {
    return `**Hazard:** ${headline}`;
  }
  const excerpt = firstSentenceExcerpt(description);
  return excerpt === undefined ? undefined : `**From the description:** ${excerpt}`;
}
