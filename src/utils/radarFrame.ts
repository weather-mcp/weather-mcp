/**
 * What a RainViewer radar picture can and cannot say: its coverage, and the age of a frame. Pure, no I/O.
 *
 * A radar tile is transparent where no precipitation was seen and also where no radar looks, and the two
 * look the same. So no text of `get_weather_imagery` may call a blank place dry, or the radar global.
 */

import { formatInTimezoneWithZone, zoneAtInstant } from './timezone.js';

/** The `**Coverage:**` value of a radar answer. */
export const RADAR_COVERAGE = 'Partial: only where RainViewer receives a weather radar';

/** What a blank place means, for every text beside a radar tile or map. */
export const RADAR_BLANK_SENTENCE =
  'Blank means no precipitation or no radar there; it does not show that a place is dry.';

/** RainViewer's own words on where it has no radar (rainviewer.com/coverage.html, read 2026-12-30). */
export const RADAR_GAPS_SENTENCE =
  'RainViewer states: "Open ocean and high-latitude polar regions usually lack ground radar entirely and are not covered."';

/** From this age on, a frame is called old. A project limit: RainViewer publishes a frame every 10 minutes. */
export const RADAR_OLD_AFTER_MINUTES = 30;

/** A frame this far ahead of the clock is still read as new, as a satellite scan is (`gibsScanTime.ts`). */
const FUTURE_SKEW_MS = 5 * 60_000;

export type RadarFrameAge =
  | { kind: 'recent' | 'old'; minutes: number }
  | { kind: 'ahead' }
  | { kind: 'unreadable' };

/** The age of a frame at `now`, in whole minutes. */
export function radarFrameAge(at: Date, now: Date): RadarFrameAge {
  const ageMs = now.getTime() - at.getTime();
  if (!Number.isFinite(ageMs)) return { kind: 'unreadable' };
  if (ageMs < -FUTURE_SKEW_MS) return { kind: 'ahead' };
  const minutes = Math.max(0, Math.floor(ageMs / 60_000));
  return { kind: minutes >= RADAR_OLD_AFTER_MINUTES ? 'old' : 'recent', minutes };
}

/** `95 min`, or `7 h 5 min` and `3 days` for longer ages. */
export function pictureAgeText(minutes: number): string {
  if (minutes < 120) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${Math.floor(minutes / 1440)} days`;
}

/** The clock for the time of a frame: the zone name of the place that was asked for, never an offset of now, and the 12-hour or 24-hour form. */
export interface RadarClock {
  timezone: string;
  timeFormat: '12h' | '24h';
}

/** A readable frame time on that clock: `Dec 30, 2026, 7:20 AM GMT+1`. RainViewer gives a number, so the form is this server's. */
export function radarFrameClockTime(at: Date, { timezone, timeFormat }: RadarClock): string {
  return formatInTimezoneWithZone(at.toISOString(), zoneAtInstant(timezone, at.getTime()), 'medium', timeFormat);
}

/** The frame time with its age: `Dec 30, 2026, 7:20 AM GMT+1 (about 5 min old)`. */
export function radarFrameTimeText(at: Date, now: Date, clock: RadarClock): string {
  const age = radarFrameAge(at, now);
  switch (age.kind) {
    case 'unreadable':
      return 'not readable, so the age of this picture is not known';
    case 'ahead':
      return `${radarFrameClockTime(at, clock)} (ahead of this server's clock, so the age of this picture is not known)`;
    default:
      return `${radarFrameClockTime(at, clock)} (about ${pictureAgeText(age.minutes)} old)`;
  }
}

/** The line for a frame that must not be read as the present state, or `undefined` for a recent one. */
export function radarFrameWarning(at: Date, now: Date): string | undefined {
  const age = radarFrameAge(at, now);
  switch (age.kind) {
    case 'recent':
      return undefined;
    case 'old':
      return `⚠️ **This radar picture is old and does not show the present state.** RainViewer normally publishes a frame every 10 minutes; this server calls a frame old from ${RADAR_OLD_AFTER_MINUTES} minutes on.`;
    default:
      return '⚠️ **The age of this radar picture is not known, so do not read it as the present state.**';
  }
}

/**
 * The newest observed frame, by time and not by its place in the list: the one that every text and the map
 * speak of. A forecast frame is never one. A frame ahead of the clock (over the skew) or with no readable
 * time is taken only when there is no other.
 */
export function newestRadarFrame<T extends { timestamp: Date; forecast?: true }>(
  frames: readonly T[],
  now: Date
): T | undefined {
  const published = frames.filter(frame => frame.forecast !== true);
  const dated = published.filter(frame => 'minutes' in radarFrameAge(frame.timestamp, now));
  return (dated.length > 0 ? dated : published).reduce<T | undefined>(
    (newest, frame) => (newest !== undefined && newest.timestamp > frame.timestamp ? newest : frame),
    undefined
  );
}
