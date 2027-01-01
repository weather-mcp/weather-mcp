/**
 * The `## Measured by MeteoSwiss stations (Switzerland)` section of `get_historical_weather`:
 * routing, the order of the MeteoSwiss requests and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `startMeteoSwissSection` never
 * throws, `finish` never rejects, and `''` means no section. Its absence asserts nothing, so no
 * schema, description or doc may say the tool "checks" Swiss stations. No retry.
 *
 * **Two phases,** because a station is used only when its elevation is near the point's, and the
 * main answer carries that elevation. `startMeteoSwissSection` runs the first at once, beside the
 * main lookup. The caller then calls `finish` with the elevation, or `abandon` when the main lookup
 * failed. A caller that does neither leaves no timer and no unhandled rejection.
 *
 * **Routing, in this order** (each step ends with `''` when it fails):
 * 1. `isInMeteoSwissBox`, a supplied country code that is not `ch` in any casing, and a range with
 *    a day before today. No request, no lookup, no log. The box is a request filter only, never
 *    rendered (G53). An empty or missing code goes on.
 * 2. Preparation: the station list, the inventory, then the stations in reach. A failed list ends
 *    the section. No station for either product: no country lookup.
 * 3. The country is `ch`: a positive test. Step 1 already passed, so the code always carries the
 *    geography (G99). The resolver logs a failed lookup itself (G244).
 * 4. `finish`: an elevation that is not a finite number stops everything. Then the elevation test,
 *    at most two stations for each product, the files for temperature and then for precipitation.
 * 5. `formatMeteoSwissSection`.
 *
 * **One file holds the high, the low and the precipitation,** so a file is asked for at most once
 * in a section, whatever the service's cache does. A failed one is remembered too. A failed file
 * ends its product, with no second station. One exception: a `recent` file read only for days of last
 * year is a try (`meteoSwissRecentNeed`), so when it fails the product goes on with the history alone. After a
 * 429 on any file the section sends no further request and reads only what the cache holds (G469). A station whose file lacks the days is one of the tries.
 *
 * **One request at a time.** Each `await` below is deliberate: no two requests of one section overlap.
 *
 * **The wait.** The clock decides, and the timer only wakes the wait. A timer callback cannot run
 * during a synchronous parse, and a station file is parsed synchronously, so a flag that only the
 * callback sets can still read "not expired" after the limit has passed: one more request would
 * start, or the work would win the race and the section would show late. So `finish` records the
 * `performance.now()` instant at which the wait ends, arms one ref'd timer of
 * `METEOSWISS_SECTION_WAIT_MS` (G114) and every read of the flag also tests the clock
 * (`isStopped`). The result is tested once more after the race. The preparation has no timer: each
 * request has its own cap, and a slow main answer uses none of the limit, because there is no end
 * instant before `finish`. Once `finish` has started the wait, the preparation obeys the clock too.
 * The timer covers what is left of the preparation, the files and the render. It is cleared in a
 * `finally`, and its callback is bound to the scheduling context (G201). Expiry and `abandon` set
 * one flag, which is read before every request and before the country lookup. `markExpired` is the
 * only writer of the expiry line, and writes it once; `abandon` writes none. The request in flight
 * finishes and is cached for the next call. Nothing runs after this section on the tool budget, so
 * it reserves none (G220).
 *
 * **Clock.** Read once and used in both phases, so midnight cannot split a section.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module
 * warns only for a failure nobody logged, with class and code only, and never after a stop. No
 * coordinate, station name, station code or URL in any log line.
 */

import { AsyncResource } from 'node:async_hooks';
import type { UnitPreferences } from '../config/units.js';
import type { MeteoSwissService } from '../services/meteoSwiss.js';
import type { NominatimService } from '../services/nominatim.js';
import { expectedDates } from '../utils/acisObserved.js';
import {
  METEOSWISS_RATE_LIMITED_MESSAGE,
  METEOSWISS_SECTION_WAIT_MS,
  formatMeteoSwissSection,
  isInMeteoSwissBox,
  limitMeteoSwissCandidates,
  listMeteoSwissCandidates,
  meteoSwissFirstPeriod,
  meteoSwissHasCoverage,
  meteoSwissRecentNeed,
  meteoSwissTableDates,
  selectMeteoSwissDays,
  type MeteoSwissCandidate,
  type MeteoSwissFile,
  type MeteoSwissPeriod,
  type MeteoSwissProduct,
  type MeteoSwissSectionParts,
  type MeteoSwissSectionProduct
} from '../utils/meteoSwissObserved.js';
import { isKnownOtherCountry, resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** The three readers the section uses; a test hands in a plain fake. */
export type MeteoSwissSource = Pick<MeteoSwissService, 'getStations' | 'getInventory' | 'getFile'>;

/** A section whose preparation is running. */
export interface MeteoSwissSectionHandle {
  /**
   * The section's text without a leading or trailing newline, or `''` for none. Never rejects.
   * Only the first call can give text; a later one, or one after `abandon`, gives `''`.
   *
   * @param elevationM The point's elevation in metres from the main answer. Anything that is not a
   *   finite number means no section.
   */
  finish(elevationM: unknown): Promise<string>;
  /** Stops the section: no further request, lookup or log line of its own. */
  abandon(): void;
}

/** Shared by both phases. Once `stopped`, the section asks for nothing and logs nothing. */
interface SectionState {
  stopped: boolean;
  /** The `performance.now()` instant at which the wait ends. Absent until `finish` arms the timer. */
  endsAtMs?: number;
}

/** What one call works on. */
interface SectionContext {
  service: MeteoSwissSource;
  state: SectionState;
  latitude: number;
  longitude: number;
  startDate: string;
  /** The earlier of the range's end and yesterday, UTC. Every read ends here, never at the raw end. */
  lastDate: string;
  tableDates: readonly string[];
  requestedDays: number;
  nowMs: number;
}

/** The stations in reach of each product, nearest first, before the elevation test. */
type Prepared = Readonly<Record<MeteoSwissProduct, readonly MeteoSwissCandidate[]>>;

/** Gives a station's file, or null when it failed or the section has stopped. */
type FileReader = (code: string, period: MeteoSwissPeriod) => Promise<MeteoSwissFile | null>;

/** Stops the section for an expiry and writes the one expiry line. A stopped section writes nothing. */
function markExpired(state: SectionState): void {
  if (state.stopped) return;
  state.stopped = true;
  logger.info('Swiss station section omitted: wait expired', { service: 'MeteoSwiss' });
}

/** True once the section is stopped, or once the clock has reached the end of the wait. */
function isStopped(state: SectionState): boolean {
  if (state.stopped) return true;
  if (state.endsAtMs !== undefined && performance.now() >= state.endsAtMs) {
    markExpired(state);
    return true;
  }
  return false;
}

function warnOmitted(state: SectionState, error: unknown): void {
  if (isStopped(state) || wasLogged(error)) return;
  const described = describeErrorForLogging(error);
  logger.warn('Swiss station section omitted', {
    service: 'MeteoSwiss',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {}),
  });
}

/** Phase one: the two lists, the stations in reach and the country. Undefined means no section. */
async function prepare(
  context: SectionContext,
  nominatimService: NominatimService | undefined,
  suppliedCountryCode: string | undefined
): Promise<Prepared | undefined> {
  const { service, state, latitude, longitude, startDate, lastDate } = context;

  const stations = await service.getStations();
  if (isStopped(state)) return undefined;
  const inventory = await service.getInventory();

  const inReach = (product: MeteoSwissProduct): MeteoSwissCandidate[] =>
    listMeteoSwissCandidates(stations, inventory, product, latitude, longitude, startDate, lastDate);
  const prepared: Prepared = { temperature: inReach('temperature'), precip: inReach('precip') };
  if (isStopped(state) || (prepared.temperature.length === 0 && prepared.precip.length === 0)) return undefined;

  const { countryCode } = await resolveCountryCode(suppliedCountryCode, latitude, longitude, nominatimService);
  return countryCode?.toLowerCase() === 'ch' ? prepared : undefined;
}

/**
 * A reader that asks for each file once in the section and warns once for one that fails. After a 429
 * it takes files from the service's cache only, for both products.
 */
function fileReader({ service, state }: SectionContext): FileReader {
  let rateLimited = false;
  const read = async (code: string, period: MeteoSwissPeriod): Promise<MeteoSwissFile | null> => {
    if (isStopped(state)) return null;
    try {
      return await service.getFile(code, period, rateLimited);
    } catch (error) {
      if (error instanceof Error && error.message === METEOSWISS_RATE_LIMITED_MESSAGE) rateLimited = true;
      warnOmitted(state, error);
      return null;
    }
  };
  const asked = new Map<string, Promise<MeteoSwissFile | null>>();
  return (code, period) => {
    const key = `${code} ${period}`;
    let file = asked.get(key);
    if (file === undefined) {
      file = read(code, period);
      asked.set(key, file);
    }
    return file;
  };
}

/** The first candidate with enough days, in order. A file that fails ends it: no second station. */
async function findProduct(
  context: SectionContext,
  product: MeteoSwissProduct,
  candidates: readonly MeteoSwissCandidate[],
  readFile: FileReader
): Promise<MeteoSwissSectionProduct | undefined> {
  const { startDate, lastDate, nowMs } = context;
  for (const { station, distanceKm, span } of candidates) {
    const first = meteoSwissFirstPeriod(span, startDate, lastDate, nowMs);
    if (first === null) continue;

    const file = await readFile(station.code, first);
    if (file === null) return undefined;
    const historical = first === 'historical' ? file : null;
    let recent = first === 'recent' ? file : null;
    const need = historical === null ? 'none' : meteoSwissRecentNeed(historical, span, lastDate, nowMs);
    if (need !== 'none') {
      recent = await readFile(station.code, 'recent');
      // Without a file that was only a try, the history decides.
      if (recent === null && need === 'needed') return undefined;
    }

    const days = selectMeteoSwissDays(historical, recent, startDate, lastDate);
    if (meteoSwissHasCoverage(days, product, startDate, lastDate, nowMs)) {
      return { station, distanceKm, days };
    }
  }
  return undefined;
}

/** Phase two: what is left of the preparation, the elevation test, the files and the render. */
async function finishWork(
  context: SectionContext,
  preparation: Promise<Prepared | undefined>,
  elevationM: number,
  prefs: UnitPreferences
): Promise<string> {
  const prepared = await preparation;
  if (prepared === undefined) return '';

  const readFile = fileReader(context);
  const find = (product: MeteoSwissProduct): Promise<MeteoSwissSectionProduct | undefined> =>
    findProduct(context, product, limitMeteoSwissCandidates(prepared[product], elevationM), readFile);

  const parts: MeteoSwissSectionParts = {};
  const temperature = await find('temperature');
  if (temperature !== undefined) parts.temperature = temperature;
  const precip = await find('precip');
  if (precip !== undefined) parts.precip = precip;
  if (isStopped(context.state)) return '';

  return formatMeteoSwissSection(
    parts,
    {
      tableDates: context.tableDates,
      requestedDays: context.requestedDays,
      today: new Date(context.nowMs).toISOString().slice(0, 10),
    },
    prefs
  );
}

/** Runs phase two against the section's one timer. */
async function finishInTime(
  context: SectionContext,
  preparation: Promise<Prepared | undefined>,
  elevationM: number,
  prefs: UnitPreferences
): Promise<string> {
  const { state } = context;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The end instant is set in the same run as the timer, so the clock and the timer start together.
  state.endsAtMs = performance.now() + METEOSWISS_SECTION_WAIT_MS;
  // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
  const expiry = new Promise<string>((resolve) => {
    timer = setTimeout(
      AsyncResource.bind(() => {
        markExpired(state);
        resolve('');
      }),
      METEOSWISS_SECTION_WAIT_MS
    );
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const work = finishWork(context, preparation, elevationM, prefs).catch((error: unknown) => {
    warnOmitted(state, error);
    return '';
  });

  try {
    const result = await Promise.race([work, expiry]);
    // One test for every way the race can end: the last parse and the render can pass the limit.
    return isStopped(state) ? '' : result;
  } finally {
    clearTimeout(timer);
  }
}

function noSection(): MeteoSwissSectionHandle {
  return { finish: () => Promise.resolve(''), abandon: () => undefined };
}

/**
 * Starts the Swiss station section for a point and a range, and returns at once. Never throws.
 *
 * @param startDate First day of the range, `YYYY-MM-DD`.
 * @param endDate Last day of the range, `YYYY-MM-DD`, inclusive.
 * @param resolvedCountryCode The place's country code when the resolver already knows it (saved
 *   or geocoded location), in any casing.
 */
export function startMeteoSwissSection(
  service: MeteoSwissSource,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences
): MeteoSwissSectionHandle {
  const state: SectionState = { stopped: false };

  // 1. The gates. None may throw: the code is tested by type (G261), and the dates have a catch.
  if (!isInMeteoSwissBox(latitude, longitude)) return noSection();
  const supplied =
    typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' ? resolvedCountryCode : undefined;
  if (isKnownOtherCountry(supplied, 'ch')) return noSection();

  let context: SectionContext;
  try {
    const nowMs = Date.now();
    const tableDates = meteoSwissTableDates(startDate, endDate, nowMs);
    const lastDate = tableDates.at(-1);
    if (lastDate === undefined) return noSection();
    const requestedDays = expectedDates(startDate, endDate).length;
    context = { service, state, latitude, longitude, startDate, lastDate, tableDates, requestedDays, nowMs };
  } catch (error) {
    warnOmitted(state, error);
    return noSection();
  }

  // 2-3. The rejection handler is attached here, so a caller that never finishes leaves none unhandled.
  const preparation = prepare(context, nominatimService, supplied).catch((error: unknown) => {
    warnOmitted(state, error);
    return undefined;
  });

  let finished = false;
  return {
    async finish(elevationM: unknown): Promise<string> {
      // Read and set in one synchronous run (G20).
      if (finished || isStopped(state)) return '';
      finished = true;
      if (typeof elevationM !== 'number' || !Number.isFinite(elevationM)) {
        state.stopped = true;
        return '';
      }
      return await finishInTime(context, preparation, elevationM, prefs);
    },
    abandon(): void {
      state.stopped = true;
    },
  };
}
