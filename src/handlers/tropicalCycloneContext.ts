/**
 * The tropical cyclone context block (NOAA National Hurricane Center).
 *
 * **Positive-assertion-only, like the SPC outlook line and the critical-alert
 * banner, and its failure posture lives here and nowhere else.** A storm
 * renders one line only when its centre is within 1,000 km of the point or its
 * 5-day forecast cone contains the point. Every other case renders nothing: an
 * empty feed, no qualifying storm, a failed or malformed feed, a stale record.
 * A storm whose cone could not be read or tested still renders when its centre
 * is near, without the cone sentence and without any "outside" wording. So the
 * block's absence asserts nothing, and no description, schema or doc may say
 * the tools "check" for tropical cyclones: that would turn absence into an
 * implied all-clear, and the silent omit below would stop being defensible.
 * No sentence here ever says that no storm exists or that a point is outside
 * a cone.
 *
 * `resolveTropicalCycloneLines` never rejects. Each failure logs one
 * `securityEvent` warn (class only: no coordinate, no storm id) with no retry:
 * a failed feed omits the block, a failed cone omits only its sentence, and a
 * stale record omits only its line.
 */

import type { NhcService } from '../services/nhc.js';
import type { TimeFormat } from '../config/units.js';
import type { NhcStorm } from '../types/nhc.js';
import {
  formatTropicalCycloneLine,
  isFresh,
  orderTropicalCycloneHits,
  pointInCone,
  qualifies,
  type ConeOutcome,
  type TropicalCycloneHit,
} from '../utils/tropicalCyclones.js';
import { logger } from '../utils/logger.js';

function errorType(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

function warn(message: string, type: string): void {
  logger.warn(message, {
    service: 'NHC',
    errorType: type,
    securityEvent: true,
  });
}

const FEED_FAILED = 'NHC storm feed lookup failed; omitting tropical cyclone context';
const CONE_FAILED = 'NHC forecast cone lookup failed; omitting the cone sentence';
const RECORD_STALE = 'NHC storm record stale; omitting it';

/**
 * The cone test for one storm. Rejects (rather than throws) on any failure,
 * including a synchronous throw from the service, so `allSettled` sees it.
 */
async function coneOutcome(
  nhcService: NhcService,
  storm: NhcStorm,
  latitude: number,
  longitude: number
): Promise<ConeOutcome> {
  if (storm.coneUrl === undefined) {
    // A post-tropical or potential cyclone publishes no cone: untestable, not outside.
    return 'unknown';
  }
  const rings = await nhcService.getCone(storm.coneUrl);
  return pointInCone(latitude, longitude, rings) ? 'inside' : 'outside';
}

/**
 * The tropical cyclone lines for the point, nearest storm first (ties by id),
 * each followed by a newline; `''` when none qualifies or the feed fails.
 *
 * @param zone IANA zone of the point, for the advisory issue time.
 * @param nowMs The current time, epoch ms; records older than 24 h are skipped.
 */
export async function resolveTropicalCycloneLines(
  nhcService: NhcService,
  latitude: number,
  longitude: number,
  zone: string,
  timeFormat: TimeFormat,
  nowMs: number
): Promise<string> {
  try {
    const { storms } = await nhcService.getActiveStorms();

    const fresh: NhcStorm[] = [];
    for (const storm of storms) {
      if (isFresh(storm, nowMs)) {
        fresh.push(storm);
      } else {
        warn(RECORD_STALE, 'StaleRecord');
      }
    }
    if (fresh.length === 0) {
      return '';
    }

    // Every fresh storm's cone at once: a cone can qualify a storm whose
    // centre is beyond the radius, so none is skipped by distance first.
    const outcomes = await Promise.allSettled(
      fresh.map((storm) => coneOutcome(nhcService, storm, latitude, longitude))
    );

    const hits: { storm: NhcStorm; hit: TropicalCycloneHit }[] = [];
    outcomes.forEach((outcome, index) => {
      const storm = fresh[index];
      let cone: ConeOutcome;
      if (outcome.status === 'fulfilled') {
        cone = outcome.value;
      } else {
        warn(CONE_FAILED, errorType(outcome.reason));
        cone = 'unknown';
      }
      const hit = qualifies(storm, latitude, longitude, cone);
      if (hit !== null) {
        hits.push({ storm, hit });
      }
    });

    return orderTropicalCycloneHits(hits)
      .map(({ storm, hit }) =>
        formatTropicalCycloneLine(storm, hit, zone, timeFormat, latitude, longitude)
      )
      .join('');
  } catch (error) {
    warn(FEED_FAILED, errorType(error));
    return '';
  }
}
