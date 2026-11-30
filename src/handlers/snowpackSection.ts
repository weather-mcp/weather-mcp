/**
 * The `## Mountain Snowpack (SNOTEL)` section of `get_current_conditions`, on
 * every source path (NOAA, the NOAA → Open-Meteo fallback, Open-Meteo, METAR
 * and the METAR no-station answer). `get_weather_summary` does not reach it.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** The
 * section depends only on the place, so the handler starts it once, after
 * validation, and appends it at its single return. `fetchSnowpackSection`
 * never rejects: any failure gives `''` and at most one warn. The service
 * warns and marks a request failure (`loggedFailure.ts`); this module warns
 * only for a failure nobody logged. No retry. The section's absence asserts
 * nothing, so there is no "no snow" or "no site" line, and no schema,
 * description or doc may say the tool "checks snowpack".
 *
 * Gates, in order: the superset box (no request outside it), an active site
 * within 25 km of the point (no data request otherwise), usable snow water
 * equivalent, and snow or a median of snow on the latest day.
 *
 * Logs carry `{ service, errorClass }` or `{ service, reason }`: no
 * coordinate, triplet, site name or error message.
 */

import type { SnotelService } from '../services/snotel.js';
import type { UnitPreferences } from '../config/units.js';
import {
  formatSnowpackSection,
  hasSnowToReport,
  inSnotelSupersetBox,
  nearestSnotelStation,
  type SnotelSiteData,
  type SnotelStationList,
} from '../utils/snowpack.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

export type SnowpackSource = Pick<SnotelService, 'getStations' | 'getSiteData'>;

const OMITTED = 'SNOTEL snowpack unavailable; section omitted';

function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/** One warn for a failure, unless the service already logged it. */
function warnUnlessLogged(error: unknown): void {
  if (!wasLogged(error)) {
    logger.warn(OMITTED, { service: 'SNOTEL', errorClass: errorClass(error) });
  }
}

/**
 * The snowpack section for the nearest SNOTEL site, beginning with a blank
 * line and without a trailing newline, or `''` when the gate fails or anything
 * fails. Never rejects.
 *
 * @param nowMs The clock the 8-day data window reads.
 */
export async function fetchSnowpackSection(
  snotel: SnowpackSource,
  latitude: number,
  longitude: number,
  prefs: UnitPreferences,
  nowMs: number
): Promise<string> {
  try {
    // Request gate: no request for a point no SNOTEL site can be near.
    if (!inSnotelSupersetBox(latitude, longitude)) {
      return '';
    }

    let list: SnotelStationList;
    try {
      list = await snotel.getStations();
    } catch (error) {
      warnUnlessLogged(error);
      return '';
    }

    const nearest = nearestSnotelStation(list, latitude, longitude);
    if (nearest === undefined) {
      // No site within the radius (or a trimmed list, which names none): an answer.
      return '';
    }

    let data: SnotelSiteData | undefined;
    try {
      data = await snotel.getSiteData(nearest.station.triplet, nowMs);
    } catch (error) {
      warnUnlessLogged(error);
      return '';
    }
    if (data === undefined) {
      logger.warn(OMITTED, { service: 'SNOTEL', reason: 'no-data' });
      return '';
    }

    if (data.swe === undefined) {
      logger.warn(OMITTED, { service: 'SNOTEL', reason: data.unknownUnit ? 'unknown-unit' : 'no-swe' });
      return '';
    }
    if (data.unknownUnit) {
      // Usable WTEQ, so the unknown unit was SNWD's: the depth clause is dropped.
      logger.warn('SNOTEL snow depth unit not recognised; depth omitted', {
        service: 'SNOTEL',
        reason: 'unknown-unit',
      });
    }

    if (!hasSnowToReport(data)) {
      // No snow and no median of snow: an answer, not a failure.
      return '';
    }

    return formatSnowpackSection(nearest.station, nearest.distanceKm, nearest.bearingDeg, data, prefs);
  } catch (error) {
    // A formatter throw, or anything else unforeseen.
    warnUnlessLogged(error);
    return '';
  }
}
