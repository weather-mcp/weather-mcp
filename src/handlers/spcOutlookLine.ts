/**
 * The automatic SPC convective outlook line on `get_forecast`.
 *
 * **Positive-assertion-only, like the critical-alert banner, and its failure
 * posture lives here and nowhere else.** A day renders a line only when the
 * point is inside a Marginal-or-higher area whose window overlaps the requested
 * range. Every other case renders nothing: below Marginal, outside every area,
 * outside the SPC's domain, a failed fetch, a malformed file. So the line's
 * absence asserts nothing, and no schema, description or doc may say the tool
 * "checks" for severe risk: that would turn absence into an implied all-clear,
 * and the silent omit below would stop being defensible.
 *
 * `resolveSpcOutlookLines` never rejects. A failed or malformed day logs one
 * `securityEvent` warn (day and class only: no coordinate) and is dropped, with
 * no retry.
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
 */
export async function resolveSpcOutlookLines(
  spcService: SpcService,
  latitude: number,
  longitude: number,
  zone: string,
  timeFormat: TimeFormat,
  rangeStartMs: number,
  rangeEndMs: number
): Promise<string> {
  try {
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
        logger.warn('SPC outlook lookup failed; omitting the line', {
          service: 'SPC',
          day,
          errorType: errorType(error),
          securityEvent: true,
        });
      }
    });
    return lines.map((line) => `${line}\n`).join('');
  } catch (error) {
    logger.warn('SPC outlook lookup failed; omitting the line', {
      service: 'SPC',
      day: 'all',
      errorType: errorType(error),
      securityEvent: true,
    });
    return '';
  }
}
