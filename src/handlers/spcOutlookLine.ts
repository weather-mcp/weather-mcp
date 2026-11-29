/**
 * The automatic SPC convective outlook line on `get_forecast`.
 *
 * **Positive-assertion-only, like the critical-alert banner, and its failure
 * posture lives here and nowhere else.** A day renders a line only when the
 * point is inside a Marginal-or-higher area whose window overlaps the requested
 * range. Every other case renders nothing: below Marginal, outside every area,
 * outside the SPC's domain, a place whose known country is not the US, a failed
 * fetch, a malformed file. So the line's
 * absence asserts nothing, and no schema, description or doc may say the tool
 * "checks" for severe risk: that would turn absence into an implied all-clear,
 * and the silent omit below would stop being defensible.
 *
 * `resolveSpcOutlookLines` never rejects. A failed or malformed day is logged
 * once and dropped, with no retry: by the SPC client when its request failed (it
 * logs and marks the error, `loggedFailure.ts`), otherwise by one `securityEvent`
 * warn here (day and class only: no coordinate).
 */

import type { SpcService } from '../services/spc.js';
import type { TimeFormat } from '../config/units.js';
import {
  isInSpcDomain,
  spcCategoryAt,
  spcDayInRange,
  formatSpcOutlookLine,
  type SpcCategoryHit,
} from '../utils/spcOutlook.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

const SPC_DAYS = [1, 2, 3] as const;

function errorType(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * The SPC lines for the requested range, one per qualifying day in day order,
 * each followed by a newline; `''` when none qualifies or anything fails.
 *
 * @param rangeStartMs The start of the requested range (now), epoch ms.
 * @param rangeEndMs The end of the requested range, exclusive, epoch ms.
 * @param countryCode The place's country code when the resolver knows it (a saved
 *   location or a geocoded `city_name`), in whatever casing the source gave. A code
 *   can only exclude: a non-US code renders nothing, and a `us` code still has to
 *   pass the domain box.
 */
export async function resolveSpcOutlookLines(
  spcService: SpcService,
  latitude: number,
  longitude: number,
  zone: string,
  timeFormat: TimeFormat,
  rangeStartMs: number,
  rangeEndMs: number,
  countryCode?: string
): Promise<string> {
  try {
    // A known non-US country gets no line and no request. Raw coordinates carry
    // no code, so the box below alone decides for them, and a point just across
    // the border can still get the line.
    if (countryCode && countryCode.toLowerCase() !== 'us') {
      return '';
    }
    // Outside the contiguous-US superset box: no request. The box backs no
    // rendered claim, so a superset is safe.
    if (!isInSpcDomain(latitude, longitude)) {
      return '';
    }
    const outcomes = await Promise.allSettled(SPC_DAYS.map((day) => spcService.getDayOutlook(day)));
    const lines: string[] = [];
    outcomes.forEach((outcome, index) => {
      const day = SPC_DAYS[index];
      try {
        if (outcome.status === 'rejected') {
          throw outcome.reason;
        }
        const hit: SpcCategoryHit | null = spcCategoryAt(outcome.value, latitude, longitude);
        if (hit && spcDayInRange(hit, rangeStartMs, rangeEndMs)) {
          lines.push(formatSpcOutlookLine(hit, zone, timeFormat));
        }
      } catch (error) {
        if (!wasLogged(error)) {
          logger.warn('SPC outlook lookup failed; omitting the line', {
            service: 'SPC',
            day,
            errorType: errorType(error),
            securityEvent: true,
          });
        }
      }
    });
    return lines.map((line) => `${line}\n`).join('');
  } catch (error) {
    if (!wasLogged(error)) {
      logger.warn('SPC outlook lookup failed; omitting the line', {
        service: 'SPC',
        day: 'all',
        errorType: errorType(error),
        securityEvent: true,
      });
    }
    return '';
  }
}
