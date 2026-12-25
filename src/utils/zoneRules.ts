/**
 * Zones whose clock rules changed not long ago.
 *
 * A Node carries the zone data of its build (`process.versions.tz`, `2026a`), and one that supports this server
 * can be older than a change. This is the one list of such zones. **When a zone changes its rules, add a row
 * here**, with the first data version that has the change. Vancouver, Edmonton and Winnipeg stayed on summer time
 * after 1 November 2026, Morocco went to UTC in September 2026, Paraguay stayed on summer time from October 2024
 * (Node's old data goes back in March 2025), and Cuba stayed on summer time in November 2026.
 *
 * Pure: no import, no clock read, no logger. The instant and the data version are arguments.
 */

interface ZoneRule {
  /** The first zone data that has the present rules. */
  readonly knownFrom: string;
  /** The offset in force, in a form that Luxon and `Intl` take as a zone. */
  readonly offset: string;
  /** The first instant at which the offset is used. */
  readonly fromMs: number;
  /** The instant at which its use ends. Unset: no end is known. */
  readonly untilMs?: number;
  /** For `presentZone` only. `knowsRulesOf` answers `true`. */
  readonly presentOnly?: boolean;
}

const ALBERTA: ZoneRule = { knownFrom: '2026e', offset: '-06:00', fromMs: Date.UTC(2026, 10, 1, 8) };
const MANITOBA: ZoneRule = { knownFrom: '2026e', offset: '-05:00', fromMs: Date.UTC(2026, 10, 1, 7) };
const MOROCCO: ZoneRule = { knownFrom: '2026e', offset: '+00:00', fromMs: Date.UTC(2026, 8, 20, 1) };

const ZONE_RULES: Readonly<Record<string, ZoneRule>> = {
  'America/Vancouver': { knownFrom: '2026e', offset: '-07:00', fromMs: Date.UTC(2026, 10, 1, 9) },
  'America/Edmonton': ALBERTA,
  'America/Yellowknife': ALBERTA,
  'America/Inuvik': ALBERTA,
  'America/Winnipeg': MANITOBA,
  'America/Rainy_River': MANITOBA,
  'Africa/Casablanca': MOROCCO,
  'Africa/El_Aaiun': MOROCCO,
  'America/Asuncion': { knownFrom: '2025a', offset: '-03:00', fromMs: Date.UTC(2024, 9, 15, 3) },
  // The next change is on 7 November 2027, so the offset has an end. Past weather reads it through `zoneClock` and
  // keeps its split of older ranges.
  'America/Havana': {
    knownFrom: '2026f',
    offset: '-04:00',
    fromMs: Date.UTC(2026, 10, 1, 5),
    untilMs: Date.UTC(2027, 10, 7, 5),
    presentOnly: true,
  },
};

/** The row of a zone by own key: a zone name can come from an upstream answer. */
function ruleOf(zone: string): ZoneRule | undefined {
  return Object.hasOwn(ZONE_RULES, zone) ? ZONE_RULES[zone] : undefined;
}

/** Whether zone data of this version has the rules of the row. A missing or unreadable version counts as older. */
function hasRule(rule: ZoneRule, zoneData: string | undefined): boolean {
  return zoneData !== undefined && /^\d{4}[a-z]$/.test(zoneData) && zoneData >= rule.knownFrom;
}

/** Whether zone data of this version (`process.versions.tz`, `2026a`) has the present rules of the zone. */
export function knowsRulesOf(zone: string, zoneData: string | undefined): boolean {
  const rule = ruleOf(zone);
  return rule === undefined || rule.presentOnly === true || hasRule(rule, zoneData);
}

/** Whether `presentZone` can answer with another zone for some instant. */
export function isCorrected(zone: string, zoneData: string | undefined): boolean {
  const rule = ruleOf(zone);
  return rule !== undefined && !hasRule(rule, zoneData);
}

/**
 * The zone to read the clock in at the instant `nowMs`: the zone itself, or the fixed offset in force there
 * (`-07:00`) when zone data of this version is older than the zone's present rules.
 */
export function presentZone(zone: string, nowMs: number, zoneData: string | undefined): string {
  const rule = ruleOf(zone);
  if (rule === undefined || hasRule(rule, zoneData)) return zone;
  return nowMs >= rule.fromMs && (rule.untilMs === undefined || nowMs < rule.untilMs) ? rule.offset : zone;
}
