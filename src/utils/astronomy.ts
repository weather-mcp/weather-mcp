/**
 * Astronomy utilities — moon phase, moonrise/moonset, and extended twilight.
 *
 * All computation is local via `astronomy-engine` (±1 arcminute accuracy,
 * zero transitive dependencies) — pure, deterministic, no I/O, no caching.
 * Times are returned as Luxon DateTimes in the zone of the input date, so
 * callers pass the forecast's IANA timezone once and formatting stays simple.
 */

import * as Astronomy from 'astronomy-engine';
import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { formatLuxonTime } from './unitFormat.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Astronomy facts for one calendar day at one location.
 *
 * All ten time fields are nullable: a null means the event does not occur
 * during that calendar day. For the moon this happens routinely (the moon
 * rises ~50 minutes later each day, so about once a month a day has no
 * moonrise or no moonset); for twilight it happens in polar conditions.
 */
export interface DayAstronomy {
  /** One of the 8 standard phase names (New Moon, Waxing Crescent, ...). */
  phaseName: string;
  /** Illuminated fraction of the moon's disc, 0-100. */
  illuminationPct: number;
  moonrise: DateTime | null;
  moonset: DateTime | null;
  civilDawn: DateTime | null;
  civilDusk: DateTime | null;
  nauticalDawn: DateTime | null;
  nauticalDusk: DateTime | null;
  astroDawn: DateTime | null;
  astroDusk: DateTime | null;
  /**
   * Geometric sun altitude (degrees) at local solar noon (approximated as
   * clock noon). No refraction, as in the search for the twilight events: near
   * a threshold it would put the sun on the other side of it.
   * Used by the formatter when a twilight event is missing: the sun never
   * descends to the threshold, or never ascends to it ("polar night").
   */
  sunNoonAltitude: number;
  /** The sun is above the horizon for the whole local day: a polar day. */
  sunStaysUp: boolean;
}

/** The next full and new moon instants after a given time. */
export interface NextMoonQuarters {
  nextFull: DateTime;
  nextNew: DateTime;
}

// ---------------------------------------------------------------------------
// Phase naming
// ---------------------------------------------------------------------------

/**
 * The 8 standard phase names in ecliptic-longitude order starting at 0°.
 * Buckets are centered on the principal phases (New = 0°, First Quarter =
 * 90°, Full = 180°, Third Quarter = 270°), i.e. boundaries at 22.5° + k·45°.
 */
const PHASE_NAMES = [
  'New Moon',
  'Waxing Crescent',
  'First Quarter',
  'Waxing Gibbous',
  'Full Moon',
  'Waning Gibbous',
  'Third Quarter',
  'Waning Crescent',
] as const;

/**
 * Bucket a moon phase angle (0-360°, 0 = new, 180 = full) into one of the 8
 * standard phase names. Buckets are centered on the principal phases, so the
 * date USNO labels "New Moon" reports "New Moon" here (e.g. 350° and 10° are
 * both New Moon; boundaries fall at 22.5°, 67.5°, ..., 337.5°).
 */
export function moonPhaseName(phaseAngle: number): string {
  // Normalize into [0, 360) defensively (astronomy-engine already returns this range)
  const angle = ((phaseAngle % 360) + 360) % 360;
  const index = Math.floor(((angle + 22.5) % 360) / 45);
  return PHASE_NAMES[index] ?? PHASE_NAMES[0];
}

// ---------------------------------------------------------------------------
// Core computation
// ---------------------------------------------------------------------------

/** Twilight sun altitudes: civil −6°, nautical −12°, astronomical −18°. */
const TWILIGHT_ALTITUDES = { civil: -6, nautical: -12, astro: -18 } as const;

/**
 * Search for a rise/set-style event within one calendar day, returning the
 * result in the caller's zone, or null when the event does not occur.
 */
function toZoned(time: Astronomy.AstroTime | null, zone: string): DateTime | null {
  if (!time) {
    return null;
  }
  return DateTime.fromJSDate(time.date, { zone });
}

/**
 * The first instant of the calendar date that holds `date`. Where the clocks go back from 01:00 to
 * midnight (Havana, the Azores) the date has two midnights, and `startOf('day')` can give the second.
 */
function firstInstantOfDay(date: DateTime): number {
  return Math.min(...date.startOf('day').getPossibleOffsets().map(midnight => midnight.toMillis()));
}

/**
 * Compute moon phase, moonrise/moonset, and civil/nautical/astronomical
 * dawn+dusk for the calendar day containing `date` (in `date`'s zone) at the
 * given coordinates.
 *
 * Phase and illumination are evaluated at local noon — a representative
 * instant for "the" phase of a calendar day.
 */
export function computeDayAstronomy(
  latitude: number,
  longitude: number,
  date: DateTime
): DayAstronomy {
  const zone = date.zoneName ?? 'utc';
  const dayStart = date.startOf('day');
  const noon = dayStart.plus({ hours: 12 });
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  const dayStartMs = firstInstantOfDay(date);
  const startTime = new Astronomy.AstroTime(new Date(dayStartMs));
  const noonTime = new Astronomy.AstroTime(noon.toJSDate());

  // The searches cover this local day and nothing after it. When the clocks change, a local day has 23, 24.5
  // or 25 hours, so its length comes from the calendar. The library drops an event later than this limit.
  const dayLength = (firstInstantOfDay(dayStart.plus({ days: 1 })) - dayStartMs) / 86_400_000;

  // Moon phase + illumination at local noon
  const phaseAngle = Astronomy.MoonPhase(noonTime);
  const illumination = Astronomy.Illumination(Astronomy.Body.Moon, noonTime);

  // Moonrise / moonset within this calendar day
  const moonrise = Astronomy.SearchRiseSet(Astronomy.Body.Moon, observer, +1, startTime, dayLength);
  const moonset = Astronomy.SearchRiseSet(Astronomy.Body.Moon, observer, -1, startTime, dayLength);

  // Twilight: sun crossing −6° / −12° / −18°, ascending (dawn) and descending (dusk)
  const twilight = (altitude: number): { dawn: Astronomy.AstroTime | null; dusk: Astronomy.AstroTime | null } => ({
    dawn: Astronomy.SearchAltitude(Astronomy.Body.Sun, observer, +1, startTime, dayLength, altitude),
    dusk: Astronomy.SearchAltitude(Astronomy.Body.Sun, observer, -1, startTime, dayLength, altitude),
  });
  const civil = twilight(TWILIGHT_ALTITUDES.civil);
  const nautical = twilight(TWILIGHT_ALTITUDES.nautical);
  const astro = twilight(TWILIGHT_ALTITUDES.astro);

  // Up at noon with no rise and no set: the sun stays up all day
  const sunRiseOrSet = [+1, -1].some(
    direction => Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, direction, startTime, dayLength) !== null
  );

  return {
    phaseName: moonPhaseName(phaseAngle),
    illuminationPct: illumination.phase_fraction * 100,
    moonrise: toZoned(moonrise, zone),
    moonset: toZoned(moonset, zone),
    civilDawn: toZoned(civil.dawn, zone),
    civilDusk: toZoned(civil.dusk, zone),
    nauticalDawn: toZoned(nautical.dawn, zone),
    nauticalDusk: toZoned(nautical.dusk, zone),
    astroDawn: toZoned(astro.dawn, zone),
    astroDusk: toZoned(astro.dusk, zone),
    sunNoonAltitude: sunAltitudeDegrees(latitude, longitude, noon.toJSDate()),
    sunStaysUp: !sunRiseOrSet && isSunUp(latitude, longitude, noon.toJSDate()),
  };
}

/** Sunrise and sunset of one local day, as instants in its zone. */
export interface SunDay {
  /** The rise in the half day before solar noon and the set in the half day after it; null when the sun does neither. */
  sunrise: DateTime | null;
  sunset: DateTime | null;
  /** The sun is above the horizon at solar noon. With no rise and no set it stays there. */
  isUpAtNoon: boolean;
}

/**
 * Sunrise and sunset around the solar noon of the calendar day containing `date` (in `date`'s zone).
 *
 * Counted from solar noon and not from midnight: in the north of Alaska the sun sets after midnight in summer, and that
 * sunset belongs to the day before. Compared with Open-Meteo on 358 days at each of five places in the US (31 December
 * 2026): never more than a minute apart. Only on two days at Utqiagvik, beside the polar day, has Open-Meteo a time
 * where the sun here does not reach the horizon.
 */
export function computeSunDay(latitude: number, longitude: number, date: DateTime): SunDay {
  const zone = date.zoneName ?? 'utc';
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  const start = new Astronomy.AstroTime(new Date(firstInstantOfDay(date)));
  const noon = Astronomy.SearchHourAngle(Astronomy.Body.Sun, observer, 0, start).time;
  return {
    sunrise: toZoned(Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, +1, noon.AddDays(-0.5), 0.5), zone),
    sunset: toZoned(Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, -1, noon, 0.5), zone),
    isUpAtNoon: isSunUp(latitude, longitude, noon.date),
  };
}

/** Geometric altitude of the Sun's centre at sunrise/sunset: 34′ refraction + 16′ semidiameter. */
const SUNRISE_GEOMETRIC_ALTITUDE_DEG = -0.833;

/**
 * Is the Sun up at this place and instant? Uses the conventional sunrise/sunset
 * definition (centre of the Sun 0.833° below the geometric horizon), the same
 * one the almanac's Sunrise/Sunset lines use. Pure; does not validate its
 * inputs — callers pass validated coordinates and a finite `Date`.
 */
export function isSunUp(latitude: number, longitude: number, instant: Date): boolean {
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  const time = new Astronomy.AstroTime(instant);
  const equator = Astronomy.Equator(Astronomy.Body.Sun, time, observer, true, true);
  const horizon = Astronomy.Horizon(time, observer, equator.ra, equator.dec);
  return horizon.altitude > SUNRISE_GEOMETRIC_ALTITUDE_DEG;
}

/**
 * Altitude of the Sun's centre above the geometric horizon, in degrees (negative below),
 * at this place and instant. Same `Observer` / `Equator` / `Horizon` calls as `isSunUp`;
 * `isSunUp` is deliberately not rebuilt on it. Pure; does not validate its inputs.
 */
export function sunAltitudeDegrees(latitude: number, longitude: number, instant: Date): number {
  const observer = new Astronomy.Observer(latitude, longitude, 0);
  const time = new Astronomy.AstroTime(instant);
  const equator = Astronomy.Equator(Astronomy.Body.Sun, time, observer, true, true);
  return Astronomy.Horizon(time, observer, equator.ra, equator.dec).altitude;
}

/**
 * Find the next full moon and next new moon after `from`.
 * Iterates the lunar quarter sequence (new=0, first=1, full=2, third=3);
 * both are always found within one synodic month (4-5 iterations).
 */
export function nextMoonQuarters(from: DateTime): NextMoonQuarters {
  const zone = from.zoneName ?? 'utc';
  let quarter = Astronomy.SearchMoonQuarter(new Astronomy.AstroTime(from.toJSDate()));
  let nextFull: DateTime | undefined;
  let nextNew: DateTime | undefined;

  while (nextFull === undefined || nextNew === undefined) {
    if (quarter.quarter === 2 && nextFull === undefined) {
      nextFull = DateTime.fromJSDate(quarter.time.date, { zone });
    }
    if (quarter.quarter === 0 && nextNew === undefined) {
      nextNew = DateTime.fromJSDate(quarter.time.date, { zone });
    }
    quarter = Astronomy.NextMoonQuarter(quarter);
  }

  return { nextFull, nextNew };
}

// ---------------------------------------------------------------------------
// Formatting (shared by both forecast provider paths — keep the strings here)
// ---------------------------------------------------------------------------

/**
 * Render a nullable event time, or `noneLabel` when the event does not occur.
 */
function renderTime(time: DateTime | null, prefs: UnitPreferences, noneLabel: string): string {
  return time ? formatLuxonTime(time, prefs) : noneLabel;
}

/**
 * Render one twilight dawn/dusk pair. When both events are missing the pair
 * collapses to a single explicit label, never a silent omission. When the sun
 * never descends to the threshold: "none (polar day)" if it stays up all day,
 * else that it does not get dark enough, as in London in June. When it never
 * ascends to it: "none (polar night)". One missing event is a plain "none":
 * the other one shows that the sun did cross the threshold that day.
 */
function renderTwilightPair(
  dawn: DateTime | null,
  dusk: DateTime | null,
  thresholdAltitude: number,
  { sunNoonAltitude, sunStaysUp }: Pick<DayAstronomy, 'sunNoonAltitude' | 'sunStaysUp'>,
  prefs: UnitPreferences
): string {
  if (!dawn && !dusk) {
    if (sunNoonAltitude <= thresholdAltitude) return 'none (polar night)';
    return sunStaysUp ? 'none (polar day)' : 'none (it does not get dark enough)';
  }
  return `${renderTime(dawn, prefs, 'none')} / ${renderTime(dusk, prefs, 'none')}`;
}

/**
 * Format the per-day astronomy block — the two lines added to each daily
 * forecast entry when `include_astronomy` is set:
 *
 *   **Moon:** Waxing Gibbous (78% illuminated) · Rise 3:42 PM · Set 1:15 AM
 *   **Twilight:** Civil 5:29 AM / 9:02 PM · Nautical 4:47 AM / 9:44 PM · Astronomical 3:58 AM / 10:33 PM
 *
 * Every field always renders: missing moon rise/set shows "none" (a normal
 * monthly occurrence at any latitude), a missing twilight pair shows the polar
 * wording, and half a pair shows "none". Ends with a trailing newline.
 */
export function formatAstronomyBlock(astro: DayAstronomy, prefs: UnitPreferences): string {
  const moonLine =
    `**Moon:** ${astro.phaseName} (${Math.round(astro.illuminationPct)}% illuminated)` +
    ` · Rise ${renderTime(astro.moonrise, prefs, 'none')}` +
    ` · Set ${renderTime(astro.moonset, prefs, 'none')}`;

  const twilightLine =
    `**Twilight:** Civil ${renderTwilightPair(astro.civilDawn, astro.civilDusk, TWILIGHT_ALTITUDES.civil, astro, prefs)}` +
    ` · Nautical ${renderTwilightPair(astro.nauticalDawn, astro.nauticalDusk, TWILIGHT_ALTITUDES.nautical, astro, prefs)}` +
    ` · Astronomical ${renderTwilightPair(astro.astroDawn, astro.astroDusk, TWILIGHT_ALTITUDES.astro, astro, prefs)}`;

  return `${moonLine}\n${twilightLine}\n`;
}

const SUN_STAYS_DOWN_LINE = '**Sunrise / Sunset:** none, the sun stays below the horizon all day\n';
const SUN_STAYS_UP_LINE = '**Sunrise / Sunset:** none, the sun stays above the horizon all day\n';

/**
 * The sun lines of a day whose source has none (NOAA), in the words of the Open-Meteo path: `sun` stands above the
 * moon and twilight lines, `daylight` below them. `date` is the calendar day (`YYYY-MM-DD`). Beside a polar day the sun
 * can rise and then not set; that side says so, and the day has no length.
 */
export function formatSunDay({ sunrise, sunset, isUpAtNoon }: SunDay, date: string, prefs: UnitPreferences): { sun: string; daylight: string } {
  if (!sunrise && !sunset) {
    return isUpAtNoon
      ? { sun: SUN_STAYS_UP_LINE, daylight: '**Daylight Duration:** 24h 0m\n' }
      : { sun: SUN_STAYS_DOWN_LINE, daylight: '**Daylight Duration:** 0h 0m\n' };
  }
  const clock = (time: DateTime): string => {
    const day = time.toISODate() ?? date;
    return `${formatLuxonTime(time, prefs)}${day > date ? ' (next day)' : day < date ? ' (previous day)' : ''}`;
  };
  const minutes = sunrise && sunset ? Math.floor((sunset.toMillis() - sunrise.toMillis()) / 60_000) : undefined;
  return {
    sun:
      `**Sunrise:** ${sunrise ? clock(sunrise) : 'none, the sun is up since the day before'}\n` +
      `**Sunset:** ${sunset ? clock(sunset) : 'none, the sun stays up into the next day'}\n`,
    daylight: minutes === undefined ? '' : `**Daylight Duration:** ${Math.floor(minutes / 60)}h ${minutes % 60}m\n`,
  };
}

/**
 * Format the once-per-response next-quarters line:
 *
 *   **Next full moon:** Aug 27 · **Next new moon:** Sep 11
 *
 * Dates are rendered in the forecast's IANA timezone. Ends with a trailing
 * newline.
 */
export function formatNextQuarters(quarters: NextMoonQuarters, timezone: string): string {
  const fmt = (dt: DateTime): string =>
    dt.setZone(timezone).toLocaleString({ month: 'short', day: 'numeric' });
  return `**Next full moon:** ${fmt(quarters.nextFull)} · **Next new moon:** ${fmt(quarters.nextNew)}\n`;
}

/**
 * The one sun line of a day on which the sun does not cross the horizon, or null for every other day.
 *
 * Open-Meteo sends no "none" there, but local midnights: `00:00` of the date twice when the sun stays
 * down, and `00:00` of the date and of the next date when it stays up (339 polar days of five places,
 * 2026-12-24). Any other pair is not such a day: one time missing or unreadable, a date that the calendar
 * does not have, or the midnights of another date than `date`, the row's own (`YYYY-MM-DD`).
 */
export function polarSunLine(date: string, sunrise: unknown, sunset: unknown): string | null {
  const day = DateTime.fromFormat(date, 'yyyy-MM-dd', { zone: 'UTC' });
  if (!day.isValid || sunrise !== `${date}T00:00`) {
    return null;
  }
  if (sunset === sunrise) {
    return SUN_STAYS_DOWN_LINE;
  }
  return sunset === `${day.plus({ days: 1 }).toISODate()}T00:00`
    ? SUN_STAYS_UP_LINE
    : null;
}
