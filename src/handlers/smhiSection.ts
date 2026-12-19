/**
 * The `## Measured by SMHI stations (Sweden)` section of `get_historical_weather`: routing, the
 * order of the SMHI requests and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `buildSmhiSection` never
 * rejects and returns `''` for no section. Its absence asserts nothing, so no schema,
 * description or doc may say the tool "checks" Swedish stations. No retry.
 *
 * **Routing, in this order** (each step ends with `''` when it fails):
 * 1. `isInSmhiBox`, a supplied country code that is not `se` in any casing, and a range with a day
 *    whose window has ended. All three come before the timer: no request, no lookup, no log. The
 *    box is a request filter only, never rendered (G53). An empty or missing code goes on.
 * 2. The station lists, high then precipitation. No candidate for either: no country lookup.
 * 3. The country is `se`: a positive test. Step 1 already passed, so the code always carries the
 *    geography (G99). The resolver logs a failed lookup itself (G244).
 * 4. The files: the high's, then the low's from the high's station, then precipitation.
 * 5. `formatSmhiSection`.
 *
 * **A product stands alone.** A failed list or file ends its own product, with no second station;
 * a failed low drops only the low. A 404 is not a failure: the service answers `null`, and the
 * coverage decides. A station that lacks the days, or stood too far away, is one of the tries.
 *
 * **One request at a time.** SMHI asks for few parallel requests, so each `await` below is
 * deliberate: no two requests of one section overlap.
 *
 * **The wait.** The clock decides; the timer only wakes the wait. Steps 2-5 race one ref'd timer
 * of `SMHI_SECTION_WAIT_MS` (G114), cleared in a `finally`, its callback bound to the scheduling
 * context (G201). A timer callback cannot run during a synchronous parse, and the parse sits
 * inside the service call, so a step can overrun the limit with no timer having fired. So the
 * instant the wait ends is kept (`performance.now()` at arming, plus the limit), and `waitIsOver`
 * answers from the flag or from that clock. `ask` and the other reads call it before each request,
 * so nothing new starts after expiry, and the result is tested once more after the race, so a
 * section that finished late is left out. The request in flight finishes and is cached for the
 * next call. Nothing runs after this section on the tool budget, so it reserves none (G220).
 *
 * **Clock.** Read once for each call and passed down, so midnight cannot split a section.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module
 * warns only for a failure nobody logged, with class and code only, and never after expiry. No
 * coordinate, station name, station number or URL in any log line.
 */

import { AsyncResource } from 'node:async_hooks';
import type { UnitPreferences } from '../config/units.js';
import type { NominatimService } from '../services/nominatim.js';
import type { SmhiListElement, SmhiService } from '../services/smhi.js';
import { expectedDates } from '../utils/acisObserved.js';
import {
  SMHI_SECTION_WAIT_MS,
  chooseSmhiCandidates,
  formatSmhiSection,
  isInSmhiBox,
  selectSmhiDays,
  smhiFirstPeriod,
  smhiHasCoverage,
  smhiPlace,
  smhiRecentNeeded,
  smhiStationPlace,
  smhiUsableDates,
  type SmhiCandidate,
  type SmhiElement,
  type SmhiFile,
  type SmhiPlaceResult,
  type SmhiReadings,
  type SmhiSectionParts,
  type SmhiSectionProduct
} from '../utils/smhiObserved.js';
import { resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** The two readers the section uses; a test hands in a plain fake. */
export type SmhiSource = Pick<SmhiService, 'getStations' | 'getFile'>;

/** Shared between the race and the work: once true, the work asks for nothing and logs nothing. */
interface WaitState {
  expired: boolean;
  /** The `performance.now()` instant at which the wait ends; absent until the timer is armed. */
  endsAtMs?: number;
}

/** True once the flag is set or the clock has reached the end of the wait; sets the flag. No log. */
function waitIsOver(state: WaitState): boolean {
  if (state.expired) return true;
  if (state.endsAtMs !== undefined && performance.now() >= state.endsAtMs) {
    state.expired = true;
    return true;
  }
  return false;
}

/** What one call works on. `usable` holds the dates of the range whose value is due. */
interface SectionContext {
  service: SmhiSource;
  state: WaitState;
  latitude: number;
  longitude: number;
  startDate: string;
  requestedDays: number;
  todayUtc: string;
  usable: Readonly<Record<SmhiElement, readonly string[]>>;
}

interface StationDays {
  readings: SmhiReadings;
  place: SmhiPlaceResult;
}

/** A product as rendered, and the readings its place came from. */
interface FoundProduct {
  product: SmhiSectionProduct;
  readings: SmhiReadings;
}

function warnOmitted(state: WaitState, error: unknown): void {
  if (waitIsOver(state) || wasLogged(error)) return;
  const described = describeErrorForLogging(error);
  logger.warn('Swedish station section omitted', {
    service: 'SMHI',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {}),
  });
}

/** One SMHI request, unless the wait has expired. */
async function ask<T>(state: WaitState, request: () => Promise<T>): Promise<T> {
  if (waitIsOver(state)) throw new Error('Swedish station section wait expired');
  return await request();
}

/** Runs one part of the section. A failure is logged once and leaves that part out. */
async function partOrNothing<T>(state: WaitState, part: () => Promise<T | undefined>): Promise<T | undefined> {
  try {
    return await part();
  } catch (error) {
    warnOmitted(state, error);
    return undefined;
  }
}

/** The stations to try for a product, for the range through yesterday. */
async function candidatesFor(context: SectionContext, element: SmhiListElement): Promise<SmhiCandidate[]> {
  const lastDate = context.usable.high.at(-1);
  if (lastDate === undefined) return [];
  const stations = await ask(context.state, () => context.service.getStations(element));
  return chooseSmhiCandidates(stations, context.latitude, context.longitude, context.startDate, lastDate);
}

/**
 * One station's days in the range, and where it stood. The latest months are read alone for a
 * recent range, and otherwise only when the archive ends before the range does. Undefined when the
 * station has no value in the range, or stood too far away on the last day with one.
 */
async function readStation(
  context: SectionContext,
  element: SmhiElement,
  stationId: number
): Promise<StationDays | undefined> {
  const { service, state, startDate, latitude, longitude } = context;
  // Read through yesterday for each element. Precipitation for yesterday counts as due only from
  // 08:00 UTC, but a value that SMHI has already published is shown before that.
  const lastDate = context.usable.high.at(-1);
  if (lastDate === undefined) return undefined;

  let archive: SmhiFile | null = null;
  let recent: SmhiFile | null = null;
  const recentOnly = smhiFirstPeriod(startDate, context.todayUtc) === 'latest-months';
  if (!recentOnly) {
    archive = await ask(state, () => service.getFile(element, stationId, 'corrected-archive'));
  }
  if (recentOnly || smhiRecentNeeded(archive, lastDate, context.todayUtc)) {
    recent = await ask(state, () => service.getFile(element, stationId, 'latest-months'));
  }

  const days = selectSmhiDays(archive, recent, startDate, lastDate);
  const place = smhiPlace(days, archive, recent, latitude, longitude);
  return place === null ? undefined : { readings: { days, archive, recent }, place };
}

/**
 * The first candidate with enough days, in order. A failure leaves the loop: no second station.
 * When no day is due yet (yesterday's precipitation, early in the day), a published value is enough.
 */
async function findProduct(
  context: SectionContext,
  element: SmhiListElement,
  candidates: readonly SmhiCandidate[]
): Promise<FoundProduct | undefined> {
  const due = context.usable[element];
  for (const { station } of candidates) {
    const found = await readStation(context, element, station.id);
    if (found !== undefined && (due.length === 0 || smhiHasCoverage(found.readings.days, due))) {
      const { readings, place } = found;
      return {
        product: { stationId: station.id, stationName: station.name, days: readings.days, place },
        readings,
      };
    }
  }
  return undefined;
}

async function smhiWork(
  context: SectionContext,
  nominatimService: NominatimService | undefined,
  suppliedCountryCode: string | undefined,
  prefs: UnitPreferences
): Promise<string> {
  const { state, latitude, longitude } = context;

  // 2. The lists, one after the other.
  const highCandidates = (await partOrNothing(state, () => candidatesFor(context, 'high'))) ?? [];
  const precipCandidates = (await partOrNothing(state, () => candidatesFor(context, 'precip'))) ?? [];
  if (waitIsOver(state) || (highCandidates.length === 0 && precipCandidates.length === 0)) return '';

  // 3. Country is `se`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(suppliedCountryCode, latitude, longitude, nominatimService);
  if (countryCode?.toLowerCase() !== 'se') return '';

  // 4. The files, one after the other.
  const parts: SmhiSectionParts = {};
  const high = await partOrNothing(state, () => findProduct(context, 'high', highCandidates));
  if (high !== undefined) {
    parts.high = high.product;
    const low = await partOrNothing(state, () => readStation(context, 'low', high.product.stationId));
    if (low !== undefined) {
      // One station, one place: the days of both decide where it stood last and whether it moved.
      const place = smhiStationPlace([high.readings, low.readings], latitude, longitude) ?? high.product.place;
      parts.high = { ...high.product, place };
      parts.low = { days: low.readings.days, place };
    }
  }
  const precip = await partOrNothing(state, () => findProduct(context, 'precip', precipCandidates));
  if (precip !== undefined) parts.precip = precip.product;

  // 5. Render. The table runs through yesterday, which is the high's last usable day.
  return formatSmhiSection(parts, { tableDates: context.usable.high, requestedDays: context.requestedDays }, prefs);
}

/**
 * The Swedish station section for a point and a range, without a leading or trailing newline, or
 * `''` when there is none, anything fails or the wait expires. Never rejects.
 *
 * @param startDate First day of the range, `YYYY-MM-DD`.
 * @param endDate Last day of the range, `YYYY-MM-DD`, inclusive.
 * @param resolvedCountryCode The place's country code when the resolver already knows it (saved
 *   or geocoded location), in any casing.
 */
export async function buildSmhiSection(
  service: SmhiSource,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences
): Promise<string> {
  const state: WaitState = { expired: false };

  // 1. The gates before the timer. They are outside the catch of the work, so none may throw:
  // the code is tested by type (G261), and the date reader has its own catch.
  if (!isInSmhiBox(latitude, longitude)) return '';
  const supplied =
    typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' ? resolvedCountryCode : undefined;
  if (supplied !== undefined && supplied.toLowerCase() !== 'se') return '';

  let context: SectionContext;
  try {
    const nowMs = Date.now();
    const usableDates = (element: SmhiElement): string[] => smhiUsableDates(element, startDate, endDate, nowMs);
    const usable = { high: usableDates('high'), low: usableDates('low'), precip: usableDates('precip') };
    if (usable.high.length === 0 && usable.precip.length === 0) return '';
    context = {
      service,
      state,
      latitude,
      longitude,
      startDate,
      requestedDays: expectedDates(startDate, endDate).length,
      todayUtc: new Date(nowMs).toISOString().slice(0, 10),
      usable,
    };
  } catch (error) {
    warnOmitted(state, error);
    return '';
  }

  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
  const expiry = new Promise<typeof EXPIRED>((resolve) => {
    // Set in the same run as the arming, so the instant and the timer start together.
    state.endsAtMs = performance.now() + SMHI_SECTION_WAIT_MS;
    timer = setTimeout(
      AsyncResource.bind(() => {
        state.expired = true;
        resolve(EXPIRED);
      }),
      SMHI_SECTION_WAIT_MS
    );
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const work = smhiWork(context, nominatimService, supplied, prefs).catch((error: unknown) => {
    warnOmitted(state, error);
    return '';
  });

  try {
    const result = await Promise.race([work, expiry]);
    if (result === EXPIRED || waitIsOver(state)) {
      logger.info('Swedish station section omitted: wait expired', { service: 'SMHI' });
      return '';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}
