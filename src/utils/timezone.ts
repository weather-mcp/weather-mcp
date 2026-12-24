/**
 * Utility functions for timezone-aware time formatting
 * Uses Luxon for timezone support with native Intl API
 */

import { DateTime, IANAZone } from 'luxon';
import tzLookup from 'tz-lookup';
import { logger } from './logger.js';
import { timezoneOverrideFor } from './timezoneOverrides.js';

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

/**
 * `formatNamedDateTime` in `timeZone`, with the zone's short name when that wall clock occurs twice:
 * when daylight time ends, `Nov 7, 2027, 1:05 AM MDT`, then `Nov 7, 2027, 1:05 AM MST`. The label comes
 * from the instant, never from the wall clock (G182), and is always `en-US` text.
 */
export function formatNamedDateTimeInZone(date: Date, timeFormat: '12h' | '24h', timeZone: string): string {
  const clock = formatNamedDateTime(date, timeFormat, timeZone);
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
export function localDateOf(date: Date, timeZone: string): string {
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
 * Format a date-only ISO string in the specified timezone
 * @param isoString - ISO 8601 datetime string
 * @param timezone - IANA timezone identifier
 * @returns Formatted date string (e.g., "Nov 7, 2025")
 */
export function formatDateInTimezone(isoString: string, timezone: string): string {
  try {
    // See formatInTimezone: naive strings are location-local, parse in target zone
    const zonedDt = DateTime.fromISO(isoString, { zone: timezone });

    if (!zonedDt.isValid) {
      return formatNamedDate(new Date(isoString), timezone);
    }

    return zonedDt.toLocaleString(DateTime.DATE_MED);
  } catch {
    return formatNamedDate(new Date(isoString), timezone);
  }
}

/**
 * Format a time-only ISO string in the specified timezone
 * @param isoString - ISO 8601 datetime string
 * @param timezone - IANA timezone identifier
 * @returns Formatted time string (e.g., "2:30 PM EST")
 */
export function formatTimeInTimezone(isoString: string, timezone: string): string {
  try {
    // See formatInTimezone: naive strings are location-local, parse in target zone
    const zonedDt = DateTime.fromISO(isoString, { zone: timezone });

    if (!zonedDt.isValid) {
      return new Date(isoString).toLocaleTimeString('en-US', {
        timeZone: timezone,
        timeZoneName: 'short'
      });
    }

    return zonedDt.toLocaleString(DateTime.TIME_WITH_SHORT_OFFSET);
  } catch {
    return new Date(isoString).toLocaleTimeString('en-US', {
      timeZone: timezone,
      timeZoneName: 'short'
    });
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

/**
 * Detect the IANA timezone for a coordinate.
 *
 * Uses `tz-lookup` for accurate global coordinate→timezone resolution (handles
 * international locations, US territories, and no-DST zones like Arizona). Falls
 * back to a coarse US longitude heuristic and finally UTC if the lookup fails
 * (e.g. invalid coordinates).
 *
 * A handful of areas where `tz-lookup` is wrong — a calendar day at the date line
 * (American Samoa, Tokelau, St Lawrence Island), an hour at Umnak (Adak/Nome line) —
 * are answered first by the override boxes in `./timezoneOverrides.ts`.
 *
 * @param latitude - Latitude
 * @param longitude - Longitude
 * @returns IANA timezone identifier
 */
export function guessTimezoneFromCoords(latitude: number, longitude: number): string {
  try {
    return timezoneOverrideFor(latitude, longitude) ?? tzLookup(latitude, longitude);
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
 * The zone an upstream answer names, or the zone of the coordinates when it names none that can be read.
 * Luxon reads a missing zone and `local` as the zone of this computer, so only a real IANA name counts (G297).
 */
export function readableTimezone(timezone: unknown, latitude: number, longitude: number): string {
  return typeof timezone === 'string' && IANAZone.isValidZone(timezone)
    ? timezone
    : guessTimezoneFromCoords(latitude, longitude);
}

/**
 * Format a time range with timezone context
 * @param startTime - Start time ISO string
 * @param endTime - End time ISO string
 * @param timezone - IANA timezone identifier
 * @returns Formatted range (e.g., "Nov 7, 2:00 PM - 5:00 PM EST")
 */
export function formatTimeRangeInTimezone(
  startTime: string,
  endTime: string,
  timezone: string
): string {
  try {
    const start = DateTime.fromISO(startTime, { zone: timezone });
    const end = DateTime.fromISO(endTime, { zone: timezone });

    if (!start.isValid || !end.isValid) {
      return `${formatInTimezone(startTime, timezone)} - ${formatInTimezone(endTime, timezone)}`;
    }

    // If same day, show: "Nov 7, 2:00 PM - 5:00 PM EST"
    if (start.hasSame(end, 'day')) {
      return `${start.toLocaleString(DateTime.DATE_MED)}, ${start.toLocaleString(DateTime.TIME_SIMPLE)} - ${end.toLocaleString(DateTime.TIME_SIMPLE)} ${start.offsetNameShort}`;
    }

    // Different days: "Nov 7, 2:00 PM - Nov 8, 5:00 PM EST"
    return `${start.toLocaleString(DateTime.DATETIME_MED)} - ${end.toLocaleString(DateTime.DATETIME_MED)}`;
  } catch {
    return `${formatInTimezone(startTime, timezone)} - ${formatInTimezone(endTime, timezone)}`;
  }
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
 * Check if a timezone is valid IANA timezone identifier
 * @param timezone - Timezone string to validate
 * @returns true if valid, false otherwise
 */
export function isValidTimezone(timezone: string): boolean {
  try {
    DateTime.now().setZone(timezone);
    return DateTime.now().setZone(timezone).isValid;
  } catch {
    return false;
  }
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
