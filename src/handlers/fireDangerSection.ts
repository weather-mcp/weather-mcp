/**
 * The `## Fire Danger Forecast (EFFIS)` section of `get_wildfire_info`, appended after a
 * successful FIRMS render only.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `buildFireDangerSection` never
 * rejects: any failure gives `''` and at most one warn. The service warns once per failed request
 * and marks the error (`loggedFailure.ts`); this module warns only for a failure nobody logged.
 * No retry, no extra wait timer: each request carries its own deadline, and `sharedPull` bounds a
 * joiner. The section's absence asserts nothing, so no schema, description or doc may say the tool
 * "checks fire danger".
 *
 * Logs carry `{ service, reason, errorClass?, code? }`: no coordinate, no date, no error message.
 */

import type { EffisService } from '../services/effis.js';
import {
  effisForecastDates,
  formatFireDangerSection,
  isInEffisDomain,
  type EffisDay,
} from '../utils/effisFireDanger.js';
import { guessTimezoneFromCoords } from '../utils/timezone.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

export type FireDangerSource = Pick<EffisService, 'getFireDanger'>;

const OMITTED = 'EFFIS fire danger section omitted';

function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

/**
 * The fire danger section for today and the next two local days, or `''` outside the EFFIS box
 * or when anything fails. No leading or trailing newline. Never rejects.
 *
 * @param nowMs The clock the three local dates read.
 */
export async function buildFireDangerSection(
  service: FireDangerSource,
  latitude: number,
  longitude: number,
  nowMs: number = Date.now()
): Promise<string> {
  try {
    // Request gate: no request, and no log, for a point outside the box.
    if (!isInEffisDomain(latitude, longitude)) {
      return '';
    }

    const dates = effisForecastDates(nowMs, guessTimezoneFromCoords(latitude, longitude));
    if (dates.length === 0) {
      logger.warn(OMITTED, { service: 'EFFIS', reason: 'section' });
      return '';
    }

    const settled = await Promise.allSettled(
      dates.map((date) => service.getFireDanger(latitude, longitude, date))
    );

    let anyFailureLogged = false;
    let anyAbsent = false;
    let anyValue = false;
    let firstFailure: unknown;
    let hasFailure = false;
    const days: EffisDay[] = settled.map((outcome, i): EffisDay => {
      const date = dates[i] as string;
      if (outcome.status === 'rejected') {
        if (!hasFailure) {
          hasFailure = true;
          firstFailure = outcome.reason;
        }
        if (wasLogged(outcome.reason)) {
          anyFailureLogged = true;
        }
        return { date, result: { state: 'failed' } };
      }
      if (outcome.value.state === 'absent') {
        anyAbsent = true;
      } else if (outcome.value.state === 'value') {
        anyValue = true;
      }
      return { date, result: outcome.value };
    });

    const section = formatFireDangerSection(days);
    if (section === null) {
      if (!anyFailureLogged) {
        const reason = !anyValue && anyAbsent ? 'no_forecast' : 'section';
        if (hasFailure) {
          logger.warn(OMITTED, {
            service: 'EFFIS',
            reason,
            errorClass: errorClass(firstFailure),
            code: errorCode(firstFailure),
          });
        } else {
          logger.warn(OMITTED, { service: 'EFFIS', reason });
        }
      }
      return '';
    }
    return section;
  } catch (error) {
    // A synchronous throw, a formatter throw, or anything else unforeseen.
    if (!wasLogged(error)) {
      logger.warn(OMITTED, {
        service: 'EFFIS',
        reason: 'section',
        errorClass: errorClass(error),
        code: errorCode(error),
      });
    }
    return '';
  }
}
