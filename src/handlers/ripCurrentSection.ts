/**
 * The `**Rip current risk**` section of `get_marine_conditions`: routing, the NWS requests and the
 * bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `buildRipCurrentBlock` never
 * rejects and returns `''` for no section. Its absence asserts nothing, so no schema, description
 * or doc may say the tool "checks" rip currents (D6). No retry (the service reads with `0`).
 *
 * **Routing, in this order** (each step ends with `''` when it fails):
 * 1. `isNwsOfficeCandidate`: a request filter only, never rendered (G53). False: no timer, no
 *    request, no log. An empty, `null` or non-string country code is no code (G261).
 * 2. `getPointData(lat, lon, 0)`: the office is `cwa`, the zone `publicZoneOf`. A marine point has
 *    no public zone and ends here. A 404 (Toronto, Nassau) is expected and never logged.
 * 3. `getLatestTextProduct('SRF', office)`. The not-published sentinel ends here.
 * 4. `selectRipCurrentRisk` against `Date.now()` read after the answer, in the point's own zone when
 *    Luxon knows it, else in the caller's fallback zone; the same zone goes to the formatter.
 *    `isValidTimezone` is not used: it accepts a missing zone as the server's own. The selection
 *    logs its own oversize warn, so a `null` is not logged again.
 *
 * **The wait.** Steps 2-4 race one ref'd timer of `RIP_CURRENT_SECTION_WAIT_MS` armed after step 1
 * (G114), cleared in a `finally`, its callback bound to the scheduling context (G201). The end
 * instant (`performance.now()`) is kept beside it and read before step 3's request and once after
 * the race, because synchronous work can pass the limit with no timer callback able to run (G293).
 * On expiry: one `info` and `''`. The work is not cancelled; its rejection handler is attached
 * before the race and its omission log is skipped once the wait is over.
 *
 * **Logs.** The service logs and marks its request failures (`loggedFailure.ts`); this module warns
 * only for a failure nobody logged, with class and code only. No coordinate, office, zone or URL
 * in any log line (G123).
 */

import { AsyncResource } from 'node:async_hooks';
import { IANAZone } from 'luxon';
import { DataNotFoundError } from '../errors/ApiError.js';
import { NWS_PRODUCT_NOT_PUBLISHED, type NOAAService } from '../services/noaa.js';
import { isNwsOfficeCandidate } from '../utils/nwsJurisdiction.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  RIP_CURRENT_SECTION_WAIT_MS,
  formatRipCurrentBlock,
  publicZoneOf,
  selectRipCurrentRisk
} from '../utils/surfZoneForecast.js';

/** What the section needs from the NOAA service (a test hands in a plain fake). */
export type RipCurrentSource = Pick<NOAAService, 'getPointData' | 'getLatestTextProduct'>;

const OFFICE_CODE = /^[A-Z]{3}$/;

/** Shared between the race and the work: once over, the work asks for nothing and logs nothing. */
interface WaitState {
  expired: boolean;
  /** The `performance.now()` instant at which the wait ends. */
  endsAtMs: number;
}

/** True once the flag is set or the clock has reached the end of the wait; sets the flag. No log. */
function waitIsOver(state: WaitState): boolean {
  if (state.expired) return true;
  if (performance.now() >= state.endsAtMs) {
    state.expired = true;
    return true;
  }
  return false;
}

function warnOmitted(state: WaitState, error: unknown): void {
  // The clock too: a failure can land past the limit before the timer can fire (G293).
  if (waitIsOver(state)) return;
  // A 404 is the expected answer for a point outside the NWS.
  if (error instanceof DataNotFoundError) return;
  const described = describeErrorForLogging(error);
  logger.warn('Rip current section omitted', {
    service: 'NOAA',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

function propertiesOf(points: unknown): Record<string, unknown> {
  const properties = typeof points === 'object' && points !== null ? (points as Record<string, unknown>).properties : undefined;
  return typeof properties === 'object' && properties !== null ? (properties as Record<string, unknown>) : {};
}

async function ripCurrentWork(
  source: RipCurrentSource,
  state: WaitState,
  latitude: number,
  longitude: number,
  fallbackTimezone: string
): Promise<string> {
  // 2. The async frame turns a synchronous throw into a rejection.
  const points: unknown = await source.getPointData(latitude, longitude, 0);
  const properties = propertiesOf(points);
  const office = properties.cwa;
  if (typeof office !== 'string' || !OFFICE_CODE.test(office)) return '';
  const zone = publicZoneOf(points);
  if (zone === null) return '';

  // Synchronous work can pass the limit with no timer able to fire (G293).
  if (waitIsOver(state)) return '';

  // 3. The newest surf zone forecast of the office.
  const product = await source.getLatestTextProduct('SRF', office);
  if (product === NWS_PRODUCT_NOT_PUBLISHED) return '';

  // 4. The clock as it is now, after the answer, in a zone Luxon knows.
  const pointZone = properties.timeZone;
  const timeZone = typeof pointZone === 'string' && IANAZone.isValidZone(pointZone) ? pointZone : fallbackTimezone;
  const risk = selectRipCurrentRisk(product, zone, timeZone, Date.now());
  return risk === null ? '' : formatRipCurrentBlock(risk, office);
}

/**
 * The rip current block for a point, without a leading or trailing newline, or `''` when there is
 * none, anything fails or the wait expires. Never rejects.
 *
 * @param countryCode The place's country code when the resolver already knows it, in any casing.
 * @param fallbackTimezone The zone to count days in when `/points` names none Luxon knows.
 */
export async function buildRipCurrentBlock(
  source: RipCurrentSource,
  latitude: number,
  longitude: number,
  countryCode: string | undefined,
  fallbackTimezone: string
): Promise<string> {
  // 1. Routing only, never a rendered claim (G53). Before the timer.
  if (!isNwsOfficeCandidate(latitude, longitude, typeof countryCode === 'string' ? countryCode : undefined)) return '';

  const state: WaitState = { expired: false, endsAtMs: performance.now() + RIP_CURRENT_SECTION_WAIT_MS };
  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
  const expiry = new Promise<typeof EXPIRED>((resolve) => {
    timer = setTimeout(AsyncResource.bind(() => resolve(EXPIRED)), RIP_CURRENT_SECTION_WAIT_MS);
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const work = ripCurrentWork(source, state, latitude, longitude, fallbackTimezone).catch((error: unknown) => {
    if (!wasLogged(error)) warnOmitted(state, error);
    return '';
  });

  try {
    const result = await Promise.race([work, expiry]);
    if (result === EXPIRED || waitIsOver(state)) {
      state.expired = true;
      logger.info('Rip current section omitted: wait expired', { service: 'NOAA' });
      return '';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

/** The report with the block under it, or the report itself when there is no block. Never rejects. */
export async function appendRipCurrentBlock(report: string, pending: Promise<string> | undefined): Promise<string> {
  if (pending === undefined) return report;
  const block = await pending;
  return block === '' ? report : `${report}\n${block}\n`;
}
