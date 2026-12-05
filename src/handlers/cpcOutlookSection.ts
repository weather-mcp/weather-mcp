/**
 * The NOAA CPC 6-10 and 8-14 day outlook section of `get_forecast`.
 *
 * Garnish, and the one place its failure posture lives: `resolveCpcOutlookSection`
 * never rejects. It returns the section with a leading newline, or `''`. A variable
 * whose request failed, whose answer was unusable or whose map is stale reads "not
 * available"; a window with nothing to say renders no line; all four failing renders
 * no section. Each failure is one log line (the service's own when it logged it,
 * `loggedFailure.ts`) and is never retried. **The section's absence asserts
 * nothing**: no description or doc may say the forecast checks the outlook.
 *
 * **"Equal chances" is the one claim this section makes, and it needs both signals**
 * (CLAUDE.md design pattern 8, G53, G99). CPC answers `features: []` both for an
 * unshaded point inside its domain (equal chances) and for any point outside it (no
 * outlook at all). So:
 *   - a known country that is not `us` → no section, no request;
 *   - a point outside the CPC domain boxes (CONUS, Alaska, Hawaii) → no section, no
 *     request. OSM resolves Puerto Rico and Guam to `us` (G207); the boxes exclude
 *     them, so the code never decides alone;
 *   - country `us` and in a box → an empty variable reads "equal chances";
 *   - no country (raw coordinates) and in a box → the requests run and every
 *     category renders, but an empty variable says nothing: the CONUS box holds
 *     Toronto and Windsor, where "equal chances" would be a false claim;
 *   - the Aleutians east of 180 (`isInCpcEastAleutians`) → as raw coordinates, even
 *     with country `us`: CPC answered `[]` at every point probed there, so an empty
 *     answer is not known to mean equal chances (diff review codex-M5).
 *
 * The four answers come from one service pull (cached as one entry only when all four
 * parse), so a render never mixes an empty from one issue with a category from another.
 *
 * Budget (G220): the four requests start together beside the forecast fetch, each
 * capped at `CPC_OUTLOOK_REQUEST_TIMEOUT_MS` by the service, so the section waits at
 * most one cap. They are skipped when a tool budget is in force and holds less than
 * one cap plus one `MIN_RETRY_ATTEMPT_MS` (10,000 ms); a skip logs one `info`, never
 * a `warn`. The sections that run beside it start before it and do not wait on it.
 * No timer is armed here and no other step's deadline moves (G200).
 *
 * Nothing is shared with another section: no other section reads this upstream (G216).
 */

import type { CpcOutlookService } from '../services/cpcOutlook.js';
import {
  CPC_OUTLOOK_REQUEST_TIMEOUT_MS,
  formatCpcOutlookSection,
  isInCpcDomain,
  isInCpcEastAleutians,
  type CpcEmptyMeans,
  type CpcOutlookOutcome,
  type CpcOutlookResultEntry
} from '../utils/cpcOutlook.js';
import { MIN_RETRY_ATTEMPT_MS, remainingToolBudgetMs } from '../utils/toolBudget.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** The four requests at their cap (they run together), plus one attempt's worth: 10,000 ms. */
export const CPC_OUTLOOK_MIN_BUDGET_MS = CPC_OUTLOOK_REQUEST_TIMEOUT_MS + MIN_RETRY_ATTEMPT_MS;

function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * The section text with a leading newline, or `''`. Never rejects.
 *
 * @param countryCode The place's country code when the resolver knows it (a saved
 *   location or a geocoded `city_name`), in any casing. Absent or empty means unknown.
 * @param nowMs The clock the staleness rule reads (epoch ms).
 */
export async function resolveCpcOutlookSection(
  service: CpcOutlookService,
  latitude: number,
  longitude: number,
  countryCode: string | undefined,
  nowMs: number
): Promise<string> {
  try {
    const country = typeof countryCode === 'string' ? countryCode.toLowerCase() : '';
    if (country.length > 0 && country !== 'us') return '';
    if (!isInCpcDomain(latitude, longitude)) return '';
    const emptyMeans: CpcEmptyMeans =
      country === 'us' && !isInCpcEastAleutians(latitude, longitude) ? 'equal-chances' : 'nothing';

    const remaining = remainingToolBudgetMs();
    if (remaining !== undefined && remaining < CPC_OUTLOOK_MIN_BUDGET_MS) {
      logger.info('Skipping CPC outlook section; too little tool budget left', {
        ...redactCoordinatesForLogging(latitude, longitude),
        remainingMs: Math.round(remaining)
      });
      return '';
    }

    const pulled = await service.getOutlook(latitude, longitude);
    const results: CpcOutlookResultEntry[] = pulled.map((entry) => {
      const { window, variable } = entry;
      if ('layer' in entry) {
        return { window, variable, outcome: entry.layer };
      }
      if (!wasLogged(entry.error)) {
        logger.warn('CPC outlook variable failed; not available', {
          service: 'CPC',
          window,
          variable,
          errorClass: errorClass(entry.error)
        });
      }
      const failed: CpcOutlookOutcome = { kind: 'failed' };
      return { window, variable, outcome: failed };
    });

    const rendered = formatCpcOutlookSection(results, emptyMeans, nowMs);
    for (const { window, variable } of rendered.stale) {
      logger.warn('CPC outlook is stale; variable omitted', { service: 'CPC', window, variable });
    }
    for (const { window, variable } of rendered.misdated) {
      logger.warn('CPC outlook dates disagree; variable omitted', { service: 'CPC', window, variable });
    }
    return rendered.text;
  } catch (error) {
    if (!wasLogged(error)) {
      logger.warn('CPC outlook section failed; omitted', {
        service: 'CPC',
        errorClass: errorClass(error)
      });
    }
    return '';
  }
}
