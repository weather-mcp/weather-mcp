/**
 * Utility functions for timezone-aware time formatting
 * Uses Luxon for timezone support with native Intl API
 */

import { DateTime, IANAZone, Zone, type ZoneOffsetFormat, type ZoneOffsetOptions } from 'luxon';
import tzLookup from 'tz-lookup';
import { logger } from './logger.js';
import { timezoneOverrideFor, zoneCellFor } from './timezoneOverrides.js';
import { isCorrected, presentZone } from './zoneRules.js';

/**
 * Print a date with the month as a word (`Dec 21, 2026`), so no reader can swap day and month.
 * Always en-US text. No `timeZone` means this computer's own zone. An unreadable date gives `Invalid Date`.
 */
export function formatNamedDate(date: Date, timeZone?: string): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone });
}

/** `formatNamedDate` with the time to the minute: `Dec 21, 2026, 11:00 AM`, or `Dec 21, 2026, 11:00` for `24h`. */
export function formatNamedDateTime(date: Date, timeFormat: '12h' | '24h' = '12h', timeZone?: string): string {
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeFormat === '24h' ? { hour12: false } : {}),
    timeZone
  });
}

/** `HH:MM` of a 24-hour clock in the form that is set: `17:05` stays, or becomes `5:05 PM`. The caller must name the form. */
export function clockText(time: string, timeFormat: '12h' | '24h'): string {
  if (timeFormat === '24h') return time;
  const hour = Number(time.slice(0, 2));
  return `${hour % 12 === 0 ? 12 : hour % 12}${time.slice(2)} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** A named zone read with its present rules at every instant, so that a range can cross the start or end of a correction. */
class CorrectedZone extends Zone {
  constructor(private readonly zone: string, private readonly zoneData: string | undefined) { super(); }
  get type(): string { return 'corrected'; }
  get name(): string { return this.zone; }
  get isUniversal(): boolean { return false; }
  get isValid(): boolean { return true; }
  private at(ms: number): IANAZone { return IANAZone.create(presentZone(this.zone, ms, this.zoneData)); }
  offset(ms: number): number { return this.at(ms).offset(ms); }
  offsetName(ms: number, options: ZoneOffsetOptions): string | null { return this.at(ms).offsetName(ms, options); }
  formatOffset(ms: number, format: ZoneOffsetFormat): string { return this.at(ms).formatOffset(ms, format); }
  equals(other: Zone): boolean { return other instanceof CorrectedZone && other.zone === this.zone; }
}

/** A zone name, or the clock of a zone whose rules this Node's zone data does not have. Its `name` is the zone. */
export type ZoneClock = string | Zone;

/** The clock of a named zone over a range of instants: the name itself where zone data of this version has its rules. */
export function zoneClock(zone: string, zoneData: string | undefined): ZoneClock {
  return isCorrected(zone, zoneData) ? new CorrectedZone(zone, zoneData) : zone;
}

/**
 * `formatNamedDateTime` in `timeZone`, with the zone's short name when that wall clock occurs twice:
 * when daylight time ends, `Nov 7, 2027, 1:05 AM MDT`, then `Nov 7, 2027, 1:05 AM MST`. The label comes
 * from the instant, never from the wall clock (G182), and is always `en-US` text.
 */
export function formatNamedDateTimeInZone(date: Date, timeFormat: '12h' | '24h', timeZone: ZoneClock): string {
  const printed = typeof timeZone === 'string' ? timeZone : timeZone.formatOffset(date.getTime(), 'short');
  const clock = formatNamedDateTime(date, timeFormat, printed);
  const zoned = DateTime.fromJSDate(date, { zone: timeZone }).setLocale('en-US');
  if (!zoned.isValid || zoned.getPossibleOffsets().length < 2) return clock;
  const label = zoned.offsetNameShort;
  return label ? `${clock} ${label}` : clock;
}

/**
 * The instant at which a calendar date (`YYYY-MM-DD`) starts in `timeZone`. The date is a wall-clock
 * name, so it is read in that zone and never through `new Date` (G162).
 */
export function startOfLocalDay(date: string, timeZone: string): Date {
  return DateTime.fromISO(date, { zone: timeZone }).startOf('day').toJSDate();
}

/** The instant at which the day after `date` starts. From the calendar: a local day can have 23 or 25 hours. */
export function startOfNextLocalDay(date: string, timeZone: string): Date {
  return DateTime.fromISO(date, { zone: timeZone }).plus({ days: 1 }).startOf('day').toJSDate();
}

/** The calendar date (`YYYY-MM-DD`) of an instant in `timeZone`. */
export function localDateOf(date: Date, timeZone: ZoneClock): string {
  return DateTime.fromJSDate(date, { zone: timeZone }).toISODate() ?? date.toISOString().slice(0, 10);
}

/**
 * Format an ISO 8601 datetime string in the specified timezone
 * @param isoString - ISO 8601 datetime string (e.g., "2025-11-07T14:30:00+00:00")
 * @param timezone - IANA timezone identifier (e.g., "America/New_York", "Asia/Tokyo")
 * @param format - Optional format style ('full', 'long', 'medium'); each one names the month
 * @returns Formatted datetime string in local timezone
 */
export function formatInTimezone(
  isoString: string,
  timezone: string,
  format: 'full' | 'long' | 'medium' = 'medium',
  timeFormat: '12h' | '24h' = '12h'
): string {
  try {
    // Timezone-naive strings (e.g. Open-Meteo's "2026-07-07T04:32") are already
    // location-local, so they must be interpreted in the target zone — parsing them
    // in the server's zone and converting would apply the offset twice. Strings with
    // an explicit offset keep their instant and are converted for display.
    const zonedDt = DateTime.fromISO(isoString, { zone: timezone });

    if (!zonedDt.isValid) {
      // Fallback to JavaScript Date if Luxon can't parse
      return formatNamedDateTime(new Date(isoString), timeFormat, timezone);
    }

    // hour12 override lets callers honor a 24-hour preference; undefined keeps
    // the locale default (12-hour for en-US).
    const hourOpt = timeFormat === '24h' ? { hour12: false } : {};

    // Format based on requested style
    switch (format) {
      case 'full':
        return zonedDt.toLocaleString({ ...DateTime.DATETIME_FULL, ...hourOpt });
      case 'long':
        return zonedDt.toLocaleString({ ...DateTime.DATETIME_MED_WITH_SECONDS, ...hourOpt });
      case 'medium':
      default:
        return zonedDt.toLocaleString({ ...DateTime.DATETIME_MED, ...hourOpt });
    }
  } catch {
    // Fallback to standard Date formatting if anything goes wrong
    return formatNamedDateTime(new Date(isoString), timeFormat, timezone);
  }
}

/**
 * Format an ISO 8601 datetime string in the specified timezone and name the zone.
 * Returns `formatInTimezone(...)`, a single space (U+0020), then the short zone name
 * (e.g. "CDT") at the instant being formatted.
 *
 * The label is per instant: an alert that straddles a DST change labels each end
 * differently (CDT, then CST). A naive wall-clock string is read in the target zone,
 * as `formatInTimezone` reads it, so it gets the abbreviation of that local moment.
 * 'full' and 'long' are excluded from the type: 'full' (DATETIME_FULL) already carries
 * a zone, so it would print twice. Many non-US zones have no short name in ICU's en-US
 * data and print an offset (e.g. "GMT+10" for Pacific/Guam). That is correct output.
 * If the parse is invalid or the label is empty, the clock comes back unlabelled.
 * @param isoString - ISO 8601 datetime string
 * @param timezone - IANA timezone identifier
 * @param format - 'medium', the only style that carries no zone and no seconds
 * @param timeFormat - '12h' or '24h'
 * @returns Formatted datetime followed by the zone abbreviation, or the bare clock
 */
export function formatInTimezoneWithZone(
  isoString: string,
  timezone: string,
  format: 'medium' = 'medium',
  timeFormat: '12h' | '24h' = '12h'
): string {
  const clock = formatInTimezone(isoString, timezone, format, timeFormat);
  try {
    const zonedDt = DateTime.fromISO(isoString, { zone: timezone });
    if (!zonedDt.isValid) {
      return clock;
    }
    const label = zonedDt.offsetNameShort;
    if (!label) {
      return clock;
    }
    return `${clock} ${label}`;
  } catch {
    return clock;
  }
}

/**
 * Get timezone abbreviation from IANA timezone identifier
 * @param timezone - IANA timezone identifier (e.g., "America/New_York")
 * @param datetime - Optional datetime to determine DST status
 * @returns Timezone abbreviation (e.g., "EST" or "EDT")
 */
export function getTimezoneAbbreviation(timezone: string, datetime?: Date): string {
  try {
    const dt = datetime
      ? DateTime.fromJSDate(datetime).setZone(timezone)
      : DateTime.now().setZone(timezone);

    return dt.offsetNameShort || dt.toFormat('ZZZZ');
  } catch {
    return timezone;
  }
}

/** A corrected zone, or `undefined` when there is none or this Node's zone data does not know its name. */
function knownZone(zone: string | undefined): string | undefined {
  return zone !== undefined && IANAZone.isValidZone(zone) ? zone : undefined;
}

/**
 * The name of the time zone at a coordinate.
 *
 * Uses `tz-lookup` for coordinate→timezone resolution (international locations, US
 * territories, and no-DST zones like Arizona). Where it is known to be wrong, the override
 * boxes and then the cells of border towns in `./timezoneOverrides.ts` answer first; a zone
 * that this Node does not know is skipped there. Falls back to a coarse US longitude
 * heuristic and finally UTC if the lookup fails (e.g. invalid coordinates).
 *
 * To print a time or to find the local date, use `guessTimezoneFromCoords`.
 *
 * @param latitude - Latitude
 * @param longitude - Longitude
 * @returns IANA timezone identifier
 */
export function zoneNameFromCoords(latitude: number, longitude: number): string {
  try {
    return knownZone(timezoneOverrideFor(latitude, longitude))
      ?? knownZone(zoneCellFor(latitude, longitude))
      ?? tzLookup(latitude, longitude);
  } catch (error) {
    logger.warn('tz-lookup failed; falling back to coarse timezone heuristic', {
      error: error instanceof Error ? error.message : String(error)
    });
  }

  // Fallback: coarse US longitude bands, then UTC for everything else.
  // The Central zone is geographically wide (Great Lakes to roughly the
  // Kansas/Colorado border), so its band is much wider than Eastern's —
  // boundaries are tuned against known city coordinates (see
  // timezone-fallback.test.ts), not an even four-way split of the continent.
  if (latitude >= 24 && latitude <= 50 && longitude >= -125 && longitude <= -66) {
    if (longitude >= -85) return 'America/New_York';
    if (longitude >= -101) return 'America/Chicago';
    if (longitude >= -115) return 'America/Denver';
    return 'America/Los_Angeles';
  }

  return 'UTC';
}

/**
 * The time zone at a coordinate, for the present clock: `zoneNameFromCoords`, or the fixed
 * offset in force there now (`-07:00`) when this Node's zone data is older than the zone's
 * present rules (`./zoneRules.ts`). A range of past dates needs `zoneNameFromCoords`: a
 * fixed offset hides a clock change.
 *
 * @param latitude - Latitude
 * @param longitude - Longitude
 * @returns IANA timezone identifier, or a fixed offset
 */
export function guessTimezoneFromCoords(latitude: number, longitude: number): string {
  return presentZone(zoneNameFromCoords(latitude, longitude), Date.now(), process.versions.tz);
}

/**
 * The zone to print one instant in: `zone`, or the fixed offset that was in force there at that instant when this
 * Node's zone data is older than the zone's present rules. For an instant that is not now, with a zone name:
 * the offset of now would move an older time.
 */
export function zoneAtInstant(zone: string, ms: number): string {
  return presentZone(zone, ms, process.versions.tz);
}

/**
 * The zone without the corrections of border places: `tz-lookup`, and before it the settled override boxes, whose
 * zones the archive has too. `undefined` when there is none.
 */
export function uncorrectedZoneFromCoords(latitude: number, longitude: number): string | undefined {
  try {
    return timezoneOverrideFor(latitude, longitude, true) ?? tzLookup(latitude, longitude);
  } catch {
    return undefined;
  }
}

/** How far around a place other clocks are looked for, in degrees of latitude (11 and 28 km). A project choice. */
const BORDER_RADII_DEG = [0.1, 0.25];

/**
 * Whether our zone for a place can have the wrong clock at `nowMs`, so that a source that knows its own zone is worth a
 * question: where another clock is in force close by, and in all of Xinjiang, where two clocks are in use and Open-Meteo
 * has `Asia/Shanghai`. Measured 2026-12-30 with the towns of GeoNames ahead of UTC: true for 7,334 of 165,234 (4.4 %),
 * among them all 433 in Xinjiang and 36 of the 76 others whose clock the polygons of geo-tz reject. Nearly all of the
 * other 40 are in western Mongolia, where the sources disagree. No I/O.
 */
export function canHaveOtherClock(latitude: number, longitude: number, nowMs: number): boolean {
  const zone = zoneNameFromCoords(latitude, longitude);
  if (zone === 'Asia/Urumqi') return true;
  const offsetOf = (name: string): number => DateTime.fromMillis(nowMs, { zone: presentZone(name, nowMs, process.versions.tz) }).offset;
  const ours = offsetOf(zone);
  const widening = 1 / Math.max(0.2, Math.cos((latitude * Math.PI) / 180));
  return BORDER_RADII_DEG.some(radius =>
    [0, 45, 90, 135, 180, 225, 270, 315].some(degrees => {
      const angle = (degrees * Math.PI) / 180;
      const lat = Math.max(-90, Math.min(90, latitude + radius * Math.sin(angle)));
      const lon = ((longitude + radius * widening * Math.cos(angle) + 540) % 360) - 180;
      const near = zoneNameFromCoords(lat, lon);
      return near !== zone && offsetOf(near) !== ours;
    })
  );
}

/**
 * The zone an upstream answer names, or the zone of the coordinates when it names none that can be read.
 * Luxon reads a missing zone and `local` as the zone of this computer, so only a real IANA name counts (G297).
 */
export function readableTimezone(timezone: unknown, latitude: number, longitude: number): string {
  return typeof timezone === 'string' && IANAZone.isValidZone(timezone)
    ? timezone
    : guessTimezoneFromCoords(latitude, longitude);
}

/** The most hours that a zone is from UTC. An offset beyond it is no offset. */
const MAX_OFFSET_MINUTES = 14 * 60;

/** True for an offset that a clock can be read by: whole minutes, 14 hours at most. */
export function isUsableOffset(offsetSeconds: unknown): offsetSeconds is number {
  // The remainder before any division: a tiny number divided by 60 is 0. NaN and Infinity have none.
  return typeof offsetSeconds === 'number' && offsetSeconds % 60 === 0 && Math.abs(offsetSeconds) <= MAX_OFFSET_MINUTES * 60;
}

/**
 * The zone to read the clock of an upstream answer in, also when this Node does not know the name that it gives.
 * The result is a clock and not a name: where the source gave a text, print that text.
 *
 * 1. The name of the answer, when it is a real one.
 * 2. The zone of the coordinates (as in `readableTimezone`), when it has the answer's offset at `nowMs`, or when the
 *    answer has no usable offset: whole minutes, 14 hours at most.
 * 3. The answer's offset as a fixed zone (`-03:00`).
 *
 * The offset wins over the zone of the coordinates because that can be the wrong one. The one name that a supported Node
 * can lack is `America/Coyhaique` (zone data 2025b): `tz-lookup` gives `America/Santiago` there, an hour behind in winter.
 * (On 2026-12-25 Open-Meteo did not send that name yet: it said `America/Santiago` there.) In summer the two have one
 * offset, but only Santiago changes its clock in April, so for that name step 3 comes before step 2: one equal offset
 * does not prove equal rules (G368).
 *
 * @param nowMs the instant at which the offset of the answer was in force: now, or when a stored answer arrived
 */
export function clockZoneOfAnswer(
  timezone: unknown,
  offsetSeconds: unknown,
  latitude: number,
  longitude: number,
  nowMs: number
): string {
  if (typeof timezone === 'string' && IANAZone.isValidZone(timezone)) return timezone;
  const guess = presentZone(zoneNameFromCoords(latitude, longitude), nowMs, process.versions.tz);
  if (!isUsableOffset(offsetSeconds)) return guess;
  const minutes = offsetSeconds / 60;
  const guessHasOtherRules = timezone === 'America/Coyhaique' && minutes === -180;
  if (!guessHasOtherRules && IANAZone.create(guess).offset(nowMs) === minutes) return guess;
  // Sign and digits apart: rounding a negative number down would make -03:30 of it -04:30.
  const size = Math.abs(minutes);
  const twoDigits = (n: number): string => String(n).padStart(2, '0');
  return `${minutes < 0 ? '-' : '+'}${twoDigits(Math.floor(size / 60))}:${twoDigits(size % 60)}`;
}

/**
 * Format an observation age (in minutes) as a human-readable "N ago" string.
 *
 * Bands: 'just now' at 0, whole minutes under an hour, one-decimal hours
 * under 48 h, and whole days beyond that. Each band uses the singular when
 * its displayed number is exactly 1 (so 60 to 62 minutes read "1 hour ago").
 * METAR's picker rejects anything over 6 h, so the days band is unreachable
 * from that call site.
 *
 * @param ageMinutes - Observation age in minutes (non-negative)
 * @returns Human-readable age string (e.g., "just now", "5 minutes ago", "2.5 hours ago", "3 days ago")
 */
export function formatObservationAge(ageMinutes: number): string {
  if (ageMinutes === 0) {
    return 'just now';
  }

  if (ageMinutes < 60) {
    return `${ageMinutes} minute${ageMinutes === 1 ? '' : 's'} ago`;
  }

  if (ageMinutes < 48 * 60) {
    const hours = Math.round((ageMinutes / 60) * 10) / 10;
    return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  }

  const days = Math.round(ageMinutes / 1440);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/**
 * Whether `timezone` is a zone name that this Node can read: an IANA name, or an offset such as `-07:00`.
 * Everything that is no text is refused, and so are the words of Luxon's own that are no zone names: it reads a missing
 * zone, `local`, `system` and `default` as the zone of this computer, and a number as an offset in minutes (G297).
 */
export function isValidTimezone(timezone: unknown): boolean {
  return typeof timezone === 'string' && IANAZone.isValidZone(timezone);
}

/** Format an Open-Meteo `YYYY-MM-DD` as a calendar date (`Jan 5, 2025`). The string names a wall-clock
 *  day, not an instant, so it is read and printed in UTC and the process zone cannot move it. */
export function formatWallClockDate(date: string): string {
  return formatNamedDate(new Date(`${date}T00:00:00Z`), 'UTC');
}

/** Format an Open-Meteo naive `YYYY-MM-DDTHH:MM` the same way, with its time (`Jan 5, 2025, 5:00 AM`).
 *  Precondition: no offset or `Z` in the input. */
export function formatWallClockDateTime(dateTime: string, timeFormat: '12h' | '24h' = '12h'): string {
  return formatNamedDateTime(new Date(`${dateTime}Z`), timeFormat, 'UTC');
}
