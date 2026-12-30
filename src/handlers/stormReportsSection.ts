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
 */

import { DateTime } from 'luxon';
import type { SpcService } from '../services/spc.js';
import type { UnitPreferences } from '../config/units.js';
import {
  STORM_REPORT_MAX_ROWS,
  isStormReportPoint,
  oneLine,
  reportInstantUtc,
  selectNearbyReports,
  stormReportDays,
  stormReportRadiusDisplay,
  type NearbyStormReport,
} from '../utils/stormReports.js';
import { isNwsCountryCode } from '../utils/nwsJurisdiction.js';
import { guessTimezoneFromCoords } from '../utils/timezone.js';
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

function timeText(reportDay: string, hhmm: string, zone: string, prefs: UnitPreferences): string {
  const utc = `${hhmm.slice(0, 2)}:${hhmm.slice(2)} UTC`;
  const local = DateTime.fromJSDate(reportInstantUtc(reportDay, hhmm)).setZone(zone);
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

/** The section text with a leading blank line, or `''` when the gate fails. Never rejects. */
export async function resolveStormReportsSection(
  spcService: SpcService,
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string,
  countryCode: string | undefined,
  prefs: UnitPreferences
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
    const outcomes = await Promise.allSettled(
      days.map((day) =>
        notStarted(day)
          ? Promise.resolve(null)
          : withinSectionWait(STORM_REPORTS_WAIT_MS, () => spcService.getStormReports(day))
      )
    );
    const zone = guessTimezoneFromCoords(latitude, longitude);
    const radius = radiusPhrase(prefs);

    let out =
      `\n## Storm Reports (NOAA SPC, preliminary)\n\n` +
      `*SPC local storm reports within ${radius}, United States only. Each SPC report day runs 12:00 UTC on its date to 12:00 UTC the next day. Preliminary reports, not exhaustive; absence does not mean no severe weather occurred.*\n`;

    outcomes.forEach((outcome, index) => {
      const day = days[index];
      out += `\n### ${day}\n`;
      if (outcome.status === 'rejected') {
        if (!wasLogged(outcome.reason)) {
          logger.warn('SPC storm reports unavailable; day omitted', {
            service: 'SPC',
            errorClass: outcome.reason instanceof Error ? outcome.reason.name : typeof outcome.reason,
          });
        }
        out += `Storm reports could not be retrieved for ${day}.\n`;
        return;
      }
      if (outcome.value === null) {
        out += `The SPC report day for ${day} has not started yet; it begins at 12:00 UTC on ${day}.\n`;
        return;
      }
      if (outcome.value.status === 'not-published') {
        out += `SPC published no storm report file for ${day}.\n`;
        return;
      }
      const file = outcome.value.file;
      if (file.trimmed) {
        // No report of such a file is kept, so nothing below may speak for it (G8).
        out += `*The SPC file for ${day} held more than ${STORM_REPORT_MAX_ROWS.toLocaleString('en-US')} reports, so none of them is listed. This does not mean that there were no reports.*\n`;
        return;
      }
      const { listed, remainder } = selectNearbyReports(file, latitude, longitude, prefs);
      const unread = file.skippedRows;
      if (listed.length === 0) {
        out += `No storm reports within ${radius}${unread > 0 ? ' among the rows that could be read' : ''}.\n`;
      }
      for (const report of listed) out += `${reportLine(report, day, zone, prefs)}\n`;
      if (remainder > 0) out += `- …and ${remainder} more within ${radius}.\n`;
      if (unread > 0) {
        // The blank line keeps this out of the last list item.
        out += `\n*${unread.toLocaleString('en-US')} ${unread === 1 ? 'row' : 'rows'} of the SPC file for ${day} could not be read, so a report near this point may be missing.*\n`;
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
