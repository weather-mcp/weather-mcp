/**
 * The NWS forecast discussion section of `get_forecast` (`include_discussion`).
 *
 * Garnish, and the one place its failure posture lives: `resolveForecastDiscussion`
 * never rejects. Every failure becomes a one-line note for the product that failed,
 * logged once: by the NOAA client when it already logged that failure (a 429 or a
 * non-404 4xx, marked through `loggedFailure.ts`), otherwise by one warn here (class
 * only: no office, no coordinate, never the `Error`).
 * The caller asked for the section, so a failure is said, never left silent; and a
 * product that is not published is said as that, never as "no hazards".
 *
 * Each product is the office's newest AFD or HWO, rendered verbatim inside the one
 * raw-text fence (`fenceRawText`, G116: nothing escaped or trimmed inside).
 */

import { NOAAService, NWS_PRODUCT_NOT_PUBLISHED } from '../services/noaa.js';
import type { NwsTextProduct, PointsResponse } from '../types/noaa.js';
import type { ResolvedLocation } from '../utils/locationResolver.js';
import type { UnitPreferences } from '../config/units.js';
import { isNwsOfficeCandidate } from '../utils/nwsJurisdiction.js';
import { formatInTimezoneWithZone, guessTimezoneFromCoords } from '../utils/timezone.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { fenceRawText } from './aviationWeatherHandler.js';

type ProductType = 'AFD' | 'HWO';

const PRODUCT_NAMES: Record<ProductType, { name: string; article: string }> = {
  AFD: { name: 'Area Forecast Discussion', article: 'an' },
  HWO: { name: 'Hazardous Weather Outlook', article: 'a' },
};

/** A product text above this many UTF-8 bytes (4× the largest measured) is cut (GD2). */
export const DISCUSSION_TEXT_MAX_BYTES = 32_768;

const OFFICE_PATTERN = /^[A-Z]{3}$/;

export const DISCUSSION_OUTSIDE_LINE =
  'Forecast discussions are published by US National Weather Service offices, and this location is outside the area they serve.';

export const DISCUSSION_OFFICE_UNAVAILABLE_LINE =
  'The NWS office for this location could not be retrieved, so its forecast discussion is not shown.';

function errorType(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/** Luxon's locale output can carry U+202F / U+00A0 before AM/PM (G75); render plain spaces. */
function plainSpaces(text: string): string {
  return text.replace(/[\u202f\u00a0\u2009]/g, ' ');
}

/**
 * Cut a text over `DISCUSSION_TEXT_MAX_BYTES` at the last newline before the bound.
 * Returns the text unchanged when it fits.
 */
export function boundDiscussionText(text: string): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= DISCUSSION_TEXT_MAX_BYTES) {
    return { text, truncated: false };
  }
  // A cut inside a multi-byte character decodes to U+FFFD; the newline cut below
  // drops that tail, and the fallback strips it when the text has no newline.
  const head = bytes.subarray(0, DISCUSSION_TEXT_MAX_BYTES).toString('utf8');
  const lastNewline = head.lastIndexOf('\n');
  const cut = lastNewline > 0 ? head.slice(0, lastNewline + 1) : head.replace(/\uFFFD$/, '');
  return { text: cut, truncated: true };
}

function renderProduct(
  type: ProductType,
  office: string,
  outcome: PromiseSettledResult<NwsTextProduct | typeof NWS_PRODUCT_NOT_PUBLISHED>,
  zone: string,
  prefs: UnitPreferences
): string {
  const { name, article } = PRODUCT_NAMES[type];
  if (outcome.status === 'rejected') {
    if (!wasLogged(outcome.reason)) {
      logger.warn('Forecast discussion lookup failed; rendering a note', {
        service: 'NOAA',
        product: type,
        errorType: errorType(outcome.reason),
        securityEvent: false,
      });
    }
    return `### ${name}\n\nThe latest ${name} could not be retrieved.\n`;
  }
  const product = outcome.value;
  if (product === NWS_PRODUCT_NOT_PUBLISHED) {
    return `### ${name}\n\n${office} does not publish ${article} ${name} through the NWS API.\n`;
  }
  const issued = plainSpaces(formatInTimezoneWithZone(product.issuanceTime, zone, 'medium', prefs.timeFormat));
  const bounded = boundDiscussionText(product.productText);
  let section = `### ${name} — issued ${issued}\n\n${fenceRawText(bounded.text)}\n`;
  if (bounded.truncated) {
    logger.warn('Forecast discussion product exceeds the text bound; truncated', {
      service: 'NOAA',
      product: type,
      maxBytes: DISCUSSION_TEXT_MAX_BYTES,
      securityEvent: true,
    });
    section += `\n*(Truncated at 32 KB; the full product is at https://api.weather.gov/products/${product.id}.)*\n`;
  }
  return section;
}

/**
 * The whole discussion section, starting with a blank line. Never rejects.
 *
 * @param pointsPromise The forecast's own NOAA `/points` request, when the forecast
 *   is on the NOAA path, so a cold call makes one `/points` request rather than two
 *   (plan-review codex-R2). On every other path the discussion makes its own, with
 *   no retry (garnish, G132).
 */
export async function resolveForecastDiscussion(
  noaaService: NOAAService,
  resolved: ResolvedLocation,
  latitude: number,
  longitude: number,
  prefs: UnitPreferences,
  pointsPromise?: Promise<PointsResponse>
): Promise<string> {
  try {
    // A false here is rendered as a negative claim, so the predicate errs wide
    // (codex-R1). A true asserts nothing: the office is still resolved below.
    if (!isNwsOfficeCandidate(latitude, longitude, resolved.country_code)) {
      return `\n## Forecast discussion\n\n${DISCUSSION_OUTSIDE_LINE}\n`;
    }

    let points: PointsResponse;
    try {
      points = await (pointsPromise ?? noaaService.getPointData(latitude, longitude, 0));
    } catch (error) {
      if (!wasLogged(error)) {
        logger.warn('Forecast discussion lookup failed; rendering a note', {
          service: 'NOAA',
          product: 'office',
          errorType: errorType(error),
          securityEvent: false,
        });
      }
      return `\n## Forecast discussion (NWS)\n\n${DISCUSSION_OFFICE_UNAVAILABLE_LINE}\n`;
    }

    const properties: Partial<PointsResponse['properties']> | undefined = points?.properties;
    const office = properties?.cwa;
    if (typeof office !== 'string' || !OFFICE_PATTERN.test(office)) {
      logger.warn('Forecast discussion lookup failed; rendering a note', {
        service: 'NOAA',
        product: 'office',
        errorType: 'UnusableOffice',
        securityEvent: false,
      });
      return `\n## Forecast discussion (NWS)\n\n${DISCUSSION_OFFICE_UNAVAILABLE_LINE}\n`;
    }
    const zone =
      typeof properties?.timeZone === 'string' && properties.timeZone.length > 0
        ? properties.timeZone
        : guessTimezoneFromCoords(latitude, longitude);

    const [afd, hwo] = await Promise.allSettled([
      noaaService.getLatestTextProduct('AFD', office),
      noaaService.getLatestTextProduct('HWO', office),
    ]);

    return (
      `\n## Forecast discussion (NWS ${office})\n\n` +
      renderProduct('AFD', office, afd, zone, prefs) +
      '\n' +
      renderProduct('HWO', office, hwo, zone, prefs)
    );
  } catch (error) {
    // Nothing above should throw; this keeps the never-rejects contract if it does.
    if (!wasLogged(error)) {
      logger.warn('Forecast discussion lookup failed; rendering a note', {
        service: 'NOAA',
        product: 'section',
        errorType: errorType(error),
        securityEvent: false,
      });
    }
    return `\n## Forecast discussion (NWS)\n\n${DISCUSSION_OFFICE_UNAVAILABLE_LINE}\n`;
  }
}
