/**
 * `get_forecast` `include_solar`: one `getSolarDaily` request, rendered as the `## Solar`
 * section. Requested garnish: it never rejects and never fails the tool. Because the caller
 * asked for it, a failure is stated in one line rather than omitted. The failure is logged
 * once with the error class only, skipped when the service already logged it
 * (`loggedFailure.ts`). No coordinate, URL or message is logged.
 */

import type { OpenMeteoService } from '../services/openmeteo.js';
import { formatSolarSection } from '../utils/solarRadiation.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** The section rendered in place of the solar lines when the request fails. */
export const SOLAR_FAILURE_NOTE = '\n## Solar\n\n*Solar radiation could not be retrieved right now.*\n';

export async function resolveSolarSection(
  openMeteoService: OpenMeteoService,
  latitude: number,
  longitude: number,
  days: number
): Promise<string> {
  try {
    const response = await openMeteoService.getSolarDaily(latitude, longitude, days);
    return formatSolarSection(response.daily, days);
  } catch (error) {
    if (!wasLogged(error)) {
      logger.warn('Solar radiation unavailable; note rendered', {
        service: 'OpenMeteo',
        errorClass: error instanceof Error ? error.name : typeof error,
      });
    }
    return SOLAR_FAILURE_NOTE;
  }
}
