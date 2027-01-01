/**
 * The SPC storm-report section of `get_historical_weather`.
 *
 * Garnish, and the one place its failure posture lives: `resolveStormReportsSection`
 * never rejects. It renders only for a US point (or the western Aleutians), a range
 * of at most seven SPC report days, and dates from 2011-10-01 on; outside that gate
 * it makes no request and returns `''`. Each day is said: its reports within the
 * radius, an honest-empty line under a fixed not-exhaustive caveat, a not-published
 * line for a 404, or a could-not-be-retrieved line for a failure — never the empty
 * line for a day that was not read (G8). The plain empty line is for a file read in
 * full: with unreadable rows it speaks only for the others, and a line gives their
 * count. A file over the row limit lists nothing and says so. One warn per failed
 * day, class only, and none when the SPC client already logged it (`loggedFailure.ts`).
 * Each day has a wait of its own, 12 s; a day that is late reads as a failed one, and
 * its request goes on, so the file is there for the next call.
 *
 * A report day ends at 12:00 UTC on the next date, so the first hours of the first date asked for, in local
 * time, are in the file of the day before. That file is read too, by the same rules, and gives only the reports
 * whose local date is in the range. Its block stands first and only when it has something to say: a report, or
 * a reason why one may be missing. The empty line of the first date then speaks only for its own file. So does
 * that of a later date, when the block above has a report of that date or its file was not read whole.
 *
 * A day that still runs at the time of the request says so: "so far", and when it ends, with or without a report.
 *
 * Local dates and times are on the clock of the main answer, which can be another than ours near a border (G400).
 * The files do not wait for it: they are asked for at once, and only the text is made after it.
 */

import { DateTime } from 'luxon';
import type { SpcService, StormReportDayResult } from '../services/spc.js';
import type { UnitPreferences } from '../config/units.js';
import {
  STORM_REPORT_ARCHIVE_START,
  STORM_REPORT_MAX_ROWS,
  isStormReportPoint,
  oneLine,
  previousReportDay,
  reportInstantUtc,
  selectNearbyReports,
  stormReportDays,
  stormReportRadiusDisplay,
  type NearbyStormReport,
  type StormReportFile,
} from '../utils/stormReports.js';
import { isNwsCountryCode } from '../utils/nwsJurisdiction.js';
import { guessTimezoneFromCoords, zoneAtInstant } from '../utils/timezone.js';
import { compassPoint } from '../utils/distance.js';
import {
  convertDistanceFromKm,
  convertWindFromMps,
  distanceLabel,
  formatLuxonTime,
  windSpeedLabel,
} from '../utils/unitFormat.js';
import { withinSectionWait } from '../utils/boundedSection.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** Each day's own wait. Two requests in a row have it in the other sections; one file takes about 0.2 s. */
const STORM_REPORTS_WAIT_MS = 12_000;

const MPH_TO_MPS = 0.44704;
const KIND_LABEL = { tornado: 'Tornado', wind: 'Damaging wind', hail: 'Hail' } as const;

function radiusPhrase(prefs: UnitPreferences): string {
  const shown = stormReportRadiusDisplay(prefs);
  const label = distanceLabel(prefs);
  // 25.0 mi reads as "25 miles"; the metric radius keeps its rounded decimal (40.2 km).
  return prefs.distance === 'mi' ? `${Math.round(shown)} miles` : `${shown.toFixed(1)} ${label}`;
}

function magnitudeText(report: NearbyStormReport, prefs: UnitPreferences): string {
  const raw = report.magnitude.trim();
  if (report.kind === 'tornado') {
    if (/^E?F[0-5]$/i.test(raw)) return raw.toUpperCase();
    if (/^[0-5]$/.test(raw)) return `EF${raw}`;
    return 'no rating in the rating field';
  }
  if (report.kind === 'wind') {
    // A whole number of plausible length only: a runaway digit string would be Infinity.
    if (!/^\d{1,4}$/.test(raw)) return 'speed not measured';
    const speed = Math.round(convertWindFromMps(Number(raw) * MPH_TO_MPS, prefs));
    return `${speed} ${windSpeedLabel(prefs)}`;
  }
  if (!/^\d{1,4}$/.test(raw)) return 'size not reported';
  const hundredths = Number(raw);
  return prefs.precipitation === 'mm' ? `${Math.round(hundredths * 0.254)} mm` : `${(hundredths / 100).toFixed(2)} in`;
}

/** The time of a report on the clock that `zone` had then. */
function localTime(reportDay: string, hhmm: string, zone: string): DateTime {
  const instant = reportInstantUtc(reportDay, hhmm);
  return DateTime.fromJSDate(instant).setZone(zoneAtInstant(zone, instant.getTime()));
}

function timeText(reportDay: string, hhmm: string, zone: string, prefs: UnitPreferences): string {
  const utc = `${hhmm.slice(0, 2)}:${hhmm.slice(2)} UTC`;
  const local = localTime(reportDay, hhmm, zone);
  // Luxon's ICU output can carry U+202F / U+00A0 before AM/PM (G75, G188).
  const clock = formatLuxonTime(local, prefs).replace(/[\u202f\u00a0]/g, ' ');
  // A report day ends at 12:00 UTC on the next date, so a night report stands under the date before its own.
  const date = local.toISODate() === reportDay ? '' : ` on ${local.toFormat('MMM d')}`;
  return `${utc} (${clock} ${local.toFormat('ZZZZ')}${date})`;
}

function reportLine(report: NearbyStormReport, reportDay: string, zone: string, prefs: UnitPreferences): string {
  const place = [oneLine(report.location, 80), `${oneLine(report.county, 80)} County`, oneLine(report.state, 80)].join(', ');
  const distance = `${convertDistanceFromKm(report.distanceKm, prefs).toFixed(1)} ${distanceLabel(prefs)} ${compassPoint(report.bearingDeg)}`;
  const comment = oneLine(report.comments, 240);
  return (
    `- **${KIND_LABEL[report.kind]}** (${magnitudeText(report, prefs)}) — ${timeText(reportDay, report.hhmm, zone, prefs)}, ` +
    `${place} · ${distance}${comment ? ` — ${comment}` : ''}`
  );
}

/** What the lines of every day block share. */
interface SectionContext {
  latitude: number;
  longitude: number;
  zone: string;
  radius: string;
  prefs: UnitPreferences;
  /** The time at which the files were asked for. */
  askedAtMs: number;
}

/** When a report day ends, for a day that was still open when its file was asked for; `undefined` for a finished one. */
function openDayEnd(day: string, askedAtMs: number): string | undefined {
  const end = DateTime.fromISO(`${day}T12:00:00Z`, { zone: 'utc' }).plus({ days: 1 });
  return askedAtMs < end.toMillis() ? `this report day ends at 12:00 UTC on ${end.toISODate()}` : undefined;
}

/** The same for a day of which no report can be told: nothing about how many there are. */
function openDaySentence(day: string, askedAtMs: number): string {
  const openEnd = openDayEnd(day, askedAtMs);
  return openEnd === undefined ? '' : ` The day is still in progress: ${openEnd}.`;
}

/** The line of a day whose file was not read. One warn for a failure, unless the SPC client logged it. */
function failedDayText(reason: unknown, day: string, askedAtMs: number): string {
  if (!wasLogged(reason)) {
    logger.warn('SPC storm reports unavailable; day omitted', {
      service: 'SPC',
      errorClass: reason instanceof Error ? reason.name : typeof reason,
    });
  }
  return `Storm reports could not be retrieved for ${day}.${openDaySentence(day, askedAtMs)}\n`;
}

/** The lines under a day's heading. `emptyScope` limits the sentence that nothing was reported nearby. */
function dayText(result: StormReportDayResult, day: string, emptyScope: string, context: SectionContext): string {
  const { latitude, longitude, zone, radius, prefs, askedAtMs } = context;
  const openEnd = openDayEnd(day, askedAtMs);
  const [soFar, ending] = openEnd === undefined ? ['', ''] : [' so far', `; ${openEnd}`];
  if (result.status === 'not-published') return `SPC published no storm report file for ${day}${soFar}${ending}.\n`;
  const { file } = result;
  if (file.trimmed) {
    // No report of such a file is kept, so nothing below may speak for it (G8).
    return `*The SPC file for ${day} held more than ${STORM_REPORT_MAX_ROWS.toLocaleString('en-US')} reports, so none of them is listed. This does not mean that there were no reports.${openDaySentence(day, askedAtMs)}*\n`;
  }
  let out = '';
  const { listed, remainder } = selectNearbyReports(file, latitude, longitude, prefs);
  const unread = file.skippedRows;
  if (listed.length === 0) {
    out += `No storm reports within ${radius}${unread > 0 ? ' among the rows that could be read' : ''}${soFar}${emptyScope}${ending}.\n`;
  }
  for (const report of listed) out += `${reportLine(report, day, zone, prefs)}\n`;
  if (remainder > 0) out += `- …and ${remainder} more within ${radius}.\n`;
  if (unread > 0) {
    // The blank line keeps this out of the last list item.
    out += `\n*${unread.toLocaleString('en-US')} ${unread === 1 ? 'row' : 'rows'} of the SPC file for ${day} could not be read, so a report near this point may be missing.*\n`;
  }
  if (listed.length > 0 && openEnd !== undefined) {
    out += `\n*These are the reports so far; ${openEnd}.*\n`;
  }
  return out;
}

/** The file with only the reports whose local date is from `first` to `last`. */
function onLocalDates(file: StormReportFile, day: string, first: string, last: string, zone: string): StormReportFile {
  const reports = file.reports.filter((report) => {
    const date = localTime(day, report.hhmm, zone).toISODate();
    return date !== null && date >= first && date <= last;
  });
  return { ...file, reports };
}

/** The block of the day before the range, or `''` when its file was read whole and has no such report nearby. */
function nightBlock(
  outcome: PromiseSettledResult<StormReportDayResult>,
  night: string,
  first: string,
  last: string,
  context: SectionContext
): string {
  const heading = `\n### ${night} (only reports from after midnight local time on ${first})\n`;
  if (outcome.status === 'rejected') return heading + failedDayText(outcome.reason, night, context.askedAtMs);
  let result = outcome.value;
  if (result.status === 'published') {
    const file = onLocalDates(result.file, night, first, last, context.zone);
    const { listed } = selectNearbyReports(file, context.latitude, context.longitude, context.prefs);
    if (listed.length === 0 && file.skippedRows === 0 && !file.trimmed) return '';
    result = { ...result, file };
  }
  return heading + dayText(result, night, '', context);
}

/** True when the file of `day` has a report nearby whose local date is `next`, or was not read whole. */
function mayHaveReportOf(
  outcome: PromiseSettledResult<StormReportDayResult | null>,
  day: string,
  next: string,
  context: SectionContext
): boolean {
  if (outcome.status === 'rejected') return true;
  if (outcome.value === null) return false;
  if (outcome.value.status === 'not-published') return true;
  const { file } = outcome.value;
  if (file.trimmed || file.skippedRows > 0) return true;
  const ofNext = onLocalDates(file, day, next, next, context.zone);
  return selectNearbyReports(ofNext, context.latitude, context.longitude, context.prefs).listed.length > 0;
}

/** The section text with a leading blank line, or `''` when the gate fails. Never rejects. */
export async function resolveStormReportsSection(
  spcService: SpcService,
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string,
  countryCode: string | undefined,
  prefs: UnitPreferences,
  /** Settles with the zone of the rows of the main answer, or with none: then the zone of the coordinates holds. */
  mainZone?: Promise<string | undefined>
): Promise<string> {
  try {
    if (!isStormReportPoint(latitude, longitude)) return '';
    if (typeof countryCode === 'string' && countryCode.length > 0 && !isNwsCountryCode(countryCode.toLowerCase())) {
      return '';
    }
    const days = stormReportDays(startDate, endDate);
    if (days === null || days.length === 0) return '';

    // A report day starts at 12:00 UTC on its date. One that has not started has no
    // file yet, so it is said as that and never requested (a 404 there would read as
    // "published nothing").
    const nowMs = Date.now();
    const notStarted = (day: string): boolean => Date.parse(`${day}T12:00:00Z`) > nowMs;
    const read = (day: string): Promise<StormReportDayResult> =>
      withinSectionWait(STORM_REPORTS_WAIT_MS, () => spcService.getStormReports(day));

    // The night before 12:00 UTC on the first date. Its file is asked for without a look at the zone, which is not known yet.
    const first = days[0];
    const night = previousReportDay(first);
    const isNightInArchive = night >= STORM_REPORT_ARCHIVE_START;

    const [nightOutcomes, outcomes, answerZone] = await Promise.all([
      Promise.allSettled(isNightInArchive && !notStarted(night) ? [read(night)] : []),
      Promise.allSettled(days.map((day) => (notStarted(day) ? Promise.resolve(null) : read(day)))),
      mainZone,
    ]);
    const zone = answerZone ?? guessTimezoneFromCoords(latitude, longitude);
    const radius = radiusPhrase(prefs);
    const context: SectionContext = { latitude, longitude, zone, radius, prefs, askedAtMs: nowMs };
    // Nothing is said of a night that has not begun.
    const hasNight = !notStarted(night) && DateTime.fromISO(first, { zone }).startOf('day').toMillis() <= nowMs;

    let out =
      `\n## Storm Reports (NOAA SPC, preliminary)\n\n` +
      `*SPC local storm reports within ${radius}, United States only. Each SPC report day runs 12:00 UTC on its date to 12:00 UTC the next day. Preliminary reports, not exhaustive; absence does not mean no severe weather occurred.*\n`;

    let nightText = (hasNight ? nightOutcomes : []).map((outcome) => nightBlock(outcome, night, first, days[days.length - 1], context)).join('');
    if (hasNight && !isNightInArchive) {
      nightText = `\n### ${night} (only reports from after midnight local time on ${first})\nStorm reports are read from ${STORM_REPORT_ARCHIVE_START} on, so this night is not covered.\n`;
    }
    out += nightText;

    outcomes.forEach((outcome, index) => {
      const day = days[index];
      out += `\n### ${day}\n`;
      if (outcome.status === 'rejected') {
        out += failedDayText(outcome.reason, day, nowMs);
      } else if (outcome.value === null) {
        out += `The SPC report day for ${day} has not started yet; it begins at 12:00 UTC on ${day}.\n`;
      } else {
        // With its first hours in the block above, "none" must not read as said for the whole date.
        const above = index === 0 ? night : days[index - 1];
        const isSplit = index === 0 ? nightText !== '' : mayHaveReportOf(outcomes[index - 1], above, day, context);
        const emptyScope = isSplit ? ` from 12:00 UTC on; for the hours before it, see ${above} above` : '';
        out += dayText(outcome.value, day, emptyScope, context);
      }
    });
    return out;
  } catch (error) {
    logger.warn('SPC storm report section failed; omitted', {
      service: 'SPC',
      errorClass: error instanceof Error ? error.name : typeof error,
    });
    return '';
  }
}
