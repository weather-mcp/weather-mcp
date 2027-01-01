/**
 * Handler for get_weather_summary tool
 *
 * A composite tool that answers broad "what's the weather like?" questions in a
 * single call by aggregating several specialized tools (current conditions,
 * forecast, alerts, and optionally air quality and lightning) for one location.
 * Location is resolved once and the resolved coordinates are passed to each
 * sub-handler so there is no repeated geocoding.
 */

import { NOAAService } from '../services/noaa.js';
import { OpenMeteoService } from '../services/openmeteo.js';
import { NCEIService } from '../services/ncei.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import { MeteoAlarmService } from '../services/meteoalarm.js';
import { GeoMetService } from '../services/geomet.js';
import { NominatimService } from '../services/nominatim.js';
import { GoogleWeatherService } from '../services/googleWeather.js';
import {
  NATIONAL_CAP_FEEDS, NationalCapService, keepRefusedRead, keptDocuments, withKeptDocuments, type EarlierLists
} from '../services/nationalCap.js';
import { resolveLocationAsync, formatLocationLine } from '../utils/locationResolver.js';
import {
  validateDetail,
  validateForecastDays,
  validateSource,
  SUMMARY_SOURCES,
  DetailLevel,
  quoteCallerValueByKind
} from '../utils/validation.js';
import { resolveUnitPreferences, type UnitArgs } from '../utils/unitPreferences.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { ApiError, ServiceUnavailableError, errorTextForCaller, CallerInputError } from '../errors/ApiError.js';
import { handleGetCurrentConditions } from './currentConditionsHandler.js';
import { handleGetForecast } from './forecastHandler.js';
import { handleGetAlerts, NOAA_NO_ACTIVE_ALERTS_LINE } from './alertsHandler.js';
import { withOtherReads } from './otherReads.js';
import { JmaService } from '../services/jma.js';
import { MetnoService } from '../services/metno.js';
import type { AvalancheForecastService } from '../services/avalancheForecast.js';
import type { SlfBulletinService } from '../services/slfBulletin.js';
import type { MetMalaysiaWarningsService } from '../services/metMalaysiaWarnings.js';
import type { RegionalAvalancheService } from '../services/regionalAvalanche.js';
import type { LandslideWarningsService } from '../services/landslideWarnings.js';
import type { MetAlertsService } from '../services/metAlerts.js';
import { EnvironmentAgencyService } from '../services/environmentAgency.js';
import { handleGetAirQuality } from './airQualityHandler.js';
import { handleGetLightningActivity } from './lightningHandler.js';
import { criticalAlertBannerFromError, resolveCriticalAlertBanner, secondLookBanner } from './criticalAlertBanner.js';
import { isCriticalAlertBanner } from '../utils/criticalAlert.js';
import { addToStationLine } from '../utils/officeStations.js';
import { guessTimezoneFromCoords } from '../utils/timezone.js';
import { isInUS, isInNwsTerritory } from '../utils/geography.js';
import { MIN_RETRY_ATTEMPT_MS, remainingToolBudgetMs } from '../utils/toolBudget.js';
import {
  alertNoteOf, hasMoreForPlace, lacksAddition, lacksMoreThanRefused, lacksSomething, missingOf, nextChoice, printsAllOf, withLostWarning,
  withoutAdditions, withoutEarlier,
  type AlertNote, type AlertsChoice, type NotedAnswer
} from '../utils/unreadParts.js';
import { namesOnlyTools } from '../utils/toolMention.js';

/**
 * How long the banner waits for the country pre-check before it falls back to
 * geography. The shared Nominatim spacer allows 1 request/s, so a cold lookup
 * queued behind another can take most of a second; 1.5 s lets it answer in the
 * common case and still leaves NOAA at least 53.5 s of the 55 s tool budget.
 * The wait is also capped by the budget's remainder.
 */
export const BANNER_COUNTRY_HEAD_START_MS = 1500;

/** Above the ✅ of the alerts section when the banner's own read, a moment earlier, had a real alert. */
const LOOKS_DISAGREE_LINE =
  '*The banner above and this list were read a moment apart and do not agree. ' +
  'Do not take this as an all-clear: ask again.*\n\n';

/**
 * The outcome of the summary's one reverse-country lookup. `failed` keeps the
 * error object so the alerts section can rethrow the same one.
 */
type CountryLookupOutcome =
  | { kind: 'code'; code: string }
  | { kind: 'none' }
  | { kind: 'failed'; error: unknown };

/**
 * Wait for `outcome` for at most `ms`. Returns `undefined` when the timer wins.
 * The timer is cleared on either outcome, so it never outlives the race.
 * `outcome` must never reject.
 */
async function settledWithin<T>(outcome: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const headStart = new Promise<undefined>(resolve => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([outcome, headStart]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sections that can be included in a weather summary.
 */
export type SummarySection = 'current' | 'forecast' | 'alerts' | 'air_quality' | 'lightning';

const VALID_SECTIONS: SummarySection[] = ['current', 'forecast', 'alerts', 'air_quality', 'lightning'];
const DEFAULT_SECTIONS: SummarySection[] = ['current', 'forecast', 'alerts'];

/**
 * The unit keys the summary declares and forwards. They mirror
 * `UNIT_SCHEMA_PROPERTIES` in `src/server/weatherServer.ts`, which this module
 * cannot import (that file imports this handler, so the import would be a
 * cycle). `tests/unit/weather-summary-allowlist.test.ts` derives its expected
 * key set from the declared schema, so the two cannot drift apart unnoticed.
 */
const SUMMARY_UNIT_KEYS = [
  'units',
  'temperature_unit',
  'wind_speed_unit',
  'precipitation_unit',
  'pressure_unit',
  'distance_unit',
  'time_format'
] as const;

interface WeatherSummaryArgs extends UnitArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  include?: unknown;
  detail?: DetailLevel;
  days?: number;
  source?: unknown;
}

/**
 * Validate and normalize the `include` array.
 * Defaults to current + forecast + alerts; unknown entries are rejected.
 */
function validateInclude(value: unknown): SummarySection[] {
  if (value === undefined) {
    return DEFAULT_SECTIONS;
  }

  if (!Array.isArray(value)) {
    throw new Error('include must be an array of section names');
  }

  const sections: SummarySection[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !VALID_SECTIONS.includes(entry as SummarySection)) {
      throw new CallerInputError(
        `Invalid include entry "${quoteCallerValueByKind(entry)}". Valid sections: ${VALID_SECTIONS.join(', ')}.`
      );
    }
    if (!sections.includes(entry as SummarySection)) {
      sections.push(entry as SummarySection);
    }
  }

  // Empty array falls back to the default set rather than producing an empty report
  return sections.length > 0 ? sections : DEFAULT_SECTIONS;
}

/**
 * Extract the text payload from a sub-handler result.
 */
function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n');
}

/**
 * A section line reads the same text a standalone tool shows (`ApiError.userMessage`:
 * pre-written, no host detail, and no `remoteMessage` exists on any `ApiError`),
 * without the `<Service> API Error:` prefix and help links. Every other error goes
 * through `errorTextForCaller`, so a remote caller still gets path-free text.
 */
function sectionFailureText(error: unknown): string {
  return error instanceof ApiError ? error.userMessage : errorTextForCaller(error);
}

/**
 * The NOAA client of one summary call: a stand-in that shares the two lookups the sections have in
 * common. Started together on a cold cache, `current`, `forecast` and `alerts` would each ask NWS for
 * the point, and two of them for the station list (G185).
 *
 * A section that asks while the same lookup is running waits for that one. A success is shared. After
 * a failure the waiting section asks for itself, with its own retry count, as it did when the sections
 * ran in a row (G216). A timeout is the exception: it is shared, because a second wait would spend the
 * budget again, and NOAA's own ladder does not repeat a timeout either. An entry goes when its lookup
 * settles; keeping an answer is the cache's work.
 *
 * Not `sharedPull`: that is for pulls shared by different calls, each with a budget of its own (G195).
 * Here all sections belong to one call and one budget. Not in `NOAAService`: other callers have other
 * retry contracts.
 */
function shareNoaaLookups(noaaService: NOAAService): NOAAService {
  const shared = Object.create(noaaService) as NOAAService;
  const running = new Map<string, Promise<unknown>>();
  // No `await` between the read and the write of `running` (G20)
  const join = async <T>(key: string, start: () => Promise<T>): Promise<T> => {
    const present = running.get(key) as Promise<T> | undefined;
    if (present) {
      try {
        return await present;
      } catch (error) {
        if (error instanceof ServiceUnavailableError && error.causeCode === 'ECONNABORTED') {
          throw error;
        }
        return start();
      }
    }
    const started = start().finally(() => running.delete(key));
    running.set(key, started);
    return started;
  };
  // Called with the stand-in as `this`, so that `getStations` finds the shared `getPointData`
  shared.getPointData = (...args) =>
    join(`points:${args[0]}:${args[1]}`, () => noaaService.getPointData.apply(shared, args));
  shared.getStations = (...args) =>
    join(`stations:${args[0]}:${args[1]}`, () => noaaService.getStations.apply(shared, args));
  // On the client itself: this step has a budget of its own (6 s), and a lookup shared with another
  // section would run under the budget of whoever started it (G195)
  shared.getOfficeStations = (...args) => noaaService.getOfficeStations(...args);
  return shared;
}

/**
 * The national CAP client of one summary: a stand-in with one map of the lists that each language edition gave to a try of
 * the alerts, so that a later try in which an edition fails can still show, marked, what it gave before. The map goes with
 * the call. It saves no request and moves no try. A country with one feed is asked as before, with one argument.
 *
 * A second map has the documents that each try read. When a later try cannot read one that its list still names, with the
 * same date and link, the answer brings a completed one beside it (`withKeptDocuments`). Each summary fills its own maps.
 * What a try read counts also when its answer was refused (`keepRefusedRead`): a `Cancel` in it ends a kept warning.
 */
function keepEarlierLists(nationalCapService: NationalCapService): NationalCapService {
  const lists: EarlierLists = new Map();
  const own = Object.create(nationalCapService) as NationalCapService;
  const documents = keptDocuments();
  own.getWarnings = async countryCode => {
    try {
      return withKeptDocuments(
        await (NATIONAL_CAP_FEEDS[countryCode]?.languageFeeds
          ? nationalCapService.getWarnings(countryCode, lists)
          : nationalCapService.getWarnings(countryCode)),
        documents
      );
    } catch (error) {
      keepRefusedRead(error, documents);
      throw error;
    }
  };
  return own;
}

type SectionResult = { content: Array<{ type: string; text: string }> };

/** One try of the alerts section. */
type AlertsTry = { lookupFailed: boolean } & ({ result: SectionResult; note?: AlertNote } | { error: unknown });

/** The last try starts this long before the budget ends: about when the forecast is handed on in a row. */
const LAST_ALERTS_TRY_MS = 8_000;

/** Added to the instant at which an abandoned request is over, so that the next try does not join it. */
const REQUEST_OVER_MARGIN_MS = 500;

/** Whether v1.127.0 would ask again after `tried`: it failed, or `lacks` finds a gap that is not in an addition. */
const wouldAskAgain = (tried: AlertsTry, lacks: typeof lacksSomething): boolean => 'error' in tried || lacks(withoutAdditions(tried));

/**
 * Ask for the alerts. When they fail, or a part of them does, ask again at the moment they would have been
 * asked in a row.
 *
 * In a row, the alerts were asked after the sections before them in `include`, so a source that was down
 * for some seconds had often come back, and its warnings were shown. Started with the others, the alerts
 * spend their retries inside the outage. The later try keeps that chance: it starts when the *sum* of the
 * times of those sections has passed, not when the slowest one ends. `earlier` holds one promise per
 * section, settled when that section has ended; all sections start together, so each time counts from here.
 *
 * - A sum too near the end of the budget, or past it (two sections that hang): asked when the sections have
 *   ended, and once more `LAST_ALERTS_TRY_MS` before the end. In a row, the forecast was handed to MET Norway
 *   about then, so the alerts were asked no later.
 * - A try that took a whole request timeout is over later than the sum: asked at once.
 * - A part that was left at the end of its own wait: its request still runs, and a new try would join it
 *   (`sharedPull`), so the later try waits until that request is over.
 * - Every error counts, a refusal (403) too: in a row, that one request came later.
 * - Documents that were refused or came empty are asked for once more, never twice (`lacksMoreThanRefused`).
 *
 * An answer after a failed country lookup is incomplete: it can say "not available here" for a place that has
 * warnings (Germany). Two answers are never mixed. An answer goes before an error, and `nextChoice` chooses
 * between two answers: a warning that only one of them has decides, not the number of missing parts. For a country with
 * one feed per language, a later answer can hold, in a marked block, what an edition that now failed gave to an earlier
 * try (`keepEarlierLists`). It is shown only when it has such a block and prints every live warning that the choice
 * without those blocks prints (`printsAllOf`); else that choice is.
 *
 * The one other exception is a national warning whose own document failed at a later try, while the list of that try still
 * names it with the same date and link. The newest answer then can give a completed one from its note. It is made after the
 * choice, which never sees it, by the clock of that moment and without a warning that any try showed to be over. It is
 * shown when it has a warning for this place that the chosen answer lacks and prints every live warning that the chosen
 * one prints. The kept warning has no mark: with the cache on, the same document would be shown without a request. An
 * older completed answer is not looked at, because a later list can have dropped its warning. When a kept document takes a
 * warning of the chosen answer away (a `Cancel`, an `Update`, a warning that makes a translation line of it), a second form
 * is made without the documents that do so (`withSomeKept`), and has to pass the same two tests.
 *
 * An avalanche bulletin of SLF or of a regional service alone (an addition, `unreadParts.ts`) is a reason to ask again
 * too when its read failed, but not a reason to let a warning go: that try is shown only when it has every warning of the
 * answer before it. When it was left at the end of its wait it is no reason: the summary would stand still until its
 * request is over.
 *
 * In Norway NVE's avalanche level can be left out for a warning that only another try has (`withLostWarning`). That
 * step comes after the last try and moves none.
 *
 * After all of that, a block names the MeteoAlarm warnings that another try had and the chosen answer lacks
 * (`withOtherReads`). It changes no other byte of that answer.
 *
 * Not asked again when no section stands before the alerts (in a row, they would have been asked at once too),
 * or when less than `MIN_RETRY_ATTEMPT_MS` of the budget is left.
 */
async function askAlertsAgainAfter(
  earlier: readonly Promise<unknown>[],
  ask: () => Promise<AlertsTry>
): Promise<SectionResult> {
  const startedAt = performance.now();
  const elapsed = (): number => performance.now() - startedAt;
  // The sections never reject. A lookup that two of them shared counts for both, on purpose: a try that starts
  // too early falls into the outage and loses the warning, and one that starts late costs only seconds
  const inARow = Promise.all(earlier.map(section => section.then(elapsed))).then(times =>
    times.reduce((sum, time) => sum + time, 0)
  );

  let last = await ask();
  const tries = [last];
  let choice: AlertsChoice<AlertsTry> = { asBefore: last, shown: last, isFinal: !wouldAskAgain(last, lacksSomething) };
  // The same choice without what a try shows of an earlier one, and each try as that choice sees it
  const plainTries = [withoutEarlier(last)];
  let plainChoice: AlertsChoice<AlertsTry> = { asBefore: plainTries[0], shown: plainTries[0], isFinal: choice.isFinal };
  const askAgainAt = async (atMs: number): Promise<void> => {
    const waitMs = atMs - elapsed();
    if (waitMs > 0) {
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }
    if ((remainingToolBudgetMs() ?? Infinity) < MIN_RETRY_ATTEMPT_MS) {
      return;
    }
    logger.info(
      'Weather summary asks for the alerts again',
      'error' in choice.asBefore
        ? describeErrorForLogging(choice.asBefore.error)
        : { missingParts: missingOf(choice.isFinal ? choice.shown : choice.asBefore), countryLookupFailed: choice.asBefore.lookupFailed }
    );
    if ('result' in last) {
      last.note?.prepareAgain?.();
    }
    last = await ask();
    tries.push(last);
    const nowMs = Date.now();
    choice = nextChoice(choice, last, nowMs);
    const plain = withoutEarlier(last);
    plainTries.push(plain);
    plainChoice = nextChoice(plainChoice, plain, nowMs);
  };

  if (earlier.length > 0 && (!choice.isFinal || lacksAddition(last))) {
    const sumMs = await inARow;
    const note = 'result' in last ? last.note : undefined;
    const requestOverMs = note?.busyUntil === undefined ? 0 : note.busyUntil + REQUEST_OVER_MARGIN_MS - startedAt;
    const lastMs = elapsed() + (remainingToolBudgetMs() ?? Infinity) - LAST_ALERTS_TRY_MS;
    const asksEarly = sumMs > lastMs && requestOverMs < elapsed() && elapsed() < lastMs;
    if (asksEarly) {
      await askAgainAt(0);
      // Whether to ask once more does not depend on a warning that ended meanwhile
      choice.isFinal ||= !wouldAskAgain(choice.asBefore, lacksMoreThanRefused);
      plainChoice.isFinal = choice.isFinal;
    }
    if (!choice.isFinal || lacksAddition(choice.shown)) {
      await askAgainAt(Math.min(Math.max(sumMs, requestOverMs), lastMs));
    }
  }

  const plainShown = tries[plainTries.indexOf(plainChoice.shown)];
  const hasEarlier = withoutEarlier(choice.shown) !== choice.shown;
  const chosen = hasEarlier && printsAllOf(choice.shown, plainChoice.shown, Date.now()) ? choice.shown : plainShown;
  const newest = tries.filter(tried => 'result' in tried).at(-1);
  // Made now, not when that try ended: a kept warning can have ended since, or a later try read what ended it
  const completed = await newest?.note?.withKept?.('result' in chosen ? chosen.note : undefined);
  if (newest && completed && 'result' in chosen) {
    const noted = (result: SectionResult): NotedAnswer => ({ note: alertNoteOf(result), lookupFailed: newest.lookupFailed });
    const printsAll = (result: SectionResult): boolean => printsAllOf(noted(result), chosen, Date.now(), true);
    const canReplace = (result: SectionResult): boolean => hasMoreForPlace(noted(result), chosen, Date.now()) && printsAll(result);
    if (canReplace(completed)) {
      // No national answer has a level, so `withLostWarning` has nothing to add
      return completed;
    }
    // One of the kept documents takes a warning away, so only the others are added
    const some = chosen.note && !printsAll(completed) ? await newest.note?.withSomeKept?.(chosen.note, printsAll) : undefined;
    if (some && canReplace(some)) {
      return some;
    }
  }
  const shown = withLostWarning(chosen, tries, Date.now());
  if ('error' in shown) {
    throw shown.error;
  }
  const notes = tries.map(tried => ('result' in tried ? tried.note : undefined));
  const [first, ...rest] = shown.result.content;
  return { content: [{ ...first, text: withOtherReads(first.text, notes, tries.indexOf(shown), Date.now()) }, ...rest] };
}

export async function handleGetWeatherSummary(
  args: unknown,
  noaaService: NOAAService,
  openMeteoService: OpenMeteoService,
  nceiService: NCEIService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  meteoAlarmService?: MeteoAlarmService,
  geoMetService?: GeoMetService,
  nominatimService?: NominatimService,
  googleWeatherService?: GoogleWeatherService,
  nationalCapService?: NationalCapService,
  // Trailing and optional, exactly as on `handleGetAlerts`, so every
  // pre-existing 11-argument call site passes `undefined` and is unchanged.
  //
  // Routing reaches the summary automatically; the *dependency* does not. A new
  // service parameter on `handleGetAlerts` arrives `undefined` from here unless
  // it is threaded explicitly, which would silently render a Japanese point
  // through Google or the not-covered sentence — a fabricated all-clear on
  // safety data (G19, and both prep-review legs filed it).
  jmaService?: JmaService,
  // The critical-alert banner runs the hazard the other way round. Every other
  // trailing parameter here has to be threaded *down* or its feature is missing
  // from the summary; this one must NOT be, because the summary already renders
  // the forecast and current-conditions sections through the same handlers that
  // now carry the flag. Thread it into either of those two calls below and the
  // banner renders three times in one response — a safety element repeated is a
  // safety element people stop reading.
  //
  // The summary therefore resolves the banner **once, here**, and prepends it to
  // its own assembled body. Two facts already keep the sub-handlers quiet: the
  // two calls below never pass the banner flag positionally; and `subArgs` is
  // built from a fixed allowlist of declared keys, while this is a function
  // parameter and not on that list. Neither survives a future edit
  // unnoticed, which is why `tests/unit/critical-alert-summary.test.ts` counts
  // the banner's occurrences rather than merely asserting it is present.
  criticalAlertBanner?: boolean,
  // Threaded *down*, like every trailing parameter above except the banner: the
  // summary renders its forecast section through `handleGetForecast`, so the
  // Open-Meteo outage fallback is dead on this path unless the service arrives
  // here and is forwarded. This is the path a default install actually
  // exercises, so "the summary inherits it through the shared formatter" is the
  // exact assumption G19 exists to refuse.
  metnoService?: MetnoService,
  // Threaded *down* to `handleGetAlerts`, which reads it only for `gb` points:
  // the Environment Agency flood warnings section. Left out here, a point in
  // England would lose the section through the summary while `get_alerts`
  // still showed it (G19). Trailing and optional, so every pre-existing
  // 14-argument call site is unchanged.
  environmentAgencyService?: EnvironmentAgencyService,
  // Threaded *down* to `handleGetAlerts`: MET Norway's own warnings for Norway.
  // Left out here, Svalbard and Jan Mayen would read as not covered, and the mainland would lose the
  // warnings that MeteoAlarm lacks and the order by point (G19).
  metAlertsService?: MetAlertsService,
  // Threaded *down* to `handleGetAlerts`: NVE's avalanche danger in Norway and Svalbard. Left out here, the
  // summary would keep a ✅ that get_alerts does not give (G19).
  avalancheService?: Pick<AvalancheForecastService, 'getForecastAt'>,
  // Threaded *down* to `handleGetAlerts`: NVE's landslide warnings in mainland Norway. Left out here, the
  // summary would show a ✅ that `get_alerts` does not (G19).
  landslideService?: Pick<LandslideWarningsService, 'getWarnings'>,
  // Threaded *down* to `handleGetAlerts`: NVE's flood warnings there, asked only when MeteoAlarm failed. Left out
  // here, the summary would say "unavailable" where `get_alerts` has official warnings (G19).
  floodService?: Pick<LandslideWarningsService, 'getWarnings'>,
  // Threaded *down* to `handleGetAlerts`: SLF's avalanche danger in Switzerland. Left out here, the summary would
  // keep a ✅ that `get_alerts` does not give (G19).
  slfService?: Pick<SlfBulletinService, 'getBulletinAt'>,
  // Threaded *down* to `handleGetAlerts`: the avalanche danger in Austria, South Tyrol and Trentino. Left out here,
  // the summary would keep a ✅ that `get_alerts` does not give (G19).
  regionalAvalancheService?: Pick<RegionalAvalancheService, 'getBulletin'>,
  // Threaded *down* to `handleGetAlerts`: MET Malaysia's warnings. Left out here, the summary would say "not yet
  // available" in Malaysia, or ask Google, where `get_alerts` has official warnings (G19).
  malaysiaWarningsService?: Pick<MetMalaysiaWarningsService, 'getWarnings'>
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const typedArgs = (args ?? {}) as WeatherSummaryArgs;

  // First, before resolveLocationAsync: a `city_name` is geocoded there, which
  // is itself an upstream call, and a refused source must cost none. Absent
  // stays absent: both sub-handlers apply their own default. `metar` is
  // deliberately not allowed (the forecast has no METAR arm).
  const source = validateSource(typedArgs.source, SUMMARY_SOURCES, 'get_weather_summary');
  // A refused unit must cost none either, and it is one error for the whole summary: a
  // section that met it first would only read "unavailable".
  const { timeFormat, distance: distanceUnit } = resolveUnitPreferences(typedArgs);

  // Resolve location once; sub-handlers receive the resolved coordinates so they
  // never re-geocode (coordinates take precedence in resolveLocationAsync).
  const resolved = await resolveLocationAsync(typedArgs, locationStore, geocodingService);
  const include = validateInclude(typedArgs.include);
  const detail = validateDetail(typedArgs.detail, 'summary');
  const days = validateForecastDays(typedArgs);

  // The invariant: the summary forwards only what it declares. A sub-tool
  // parameter reaches a section only if it is declared on get_weather_summary
  // (G85). This is an allowlist, not a spread, so a parameter added to a
  // sub-handler later does not leak through by default.
  //
  // - Resolved coordinates, so no sub-handler re-geocodes. `location_name` and
  //   `city_name` are consumed here and never copied.
  // - `detail`, as validated for the summary.
  // - The declared unit keys and `source`, each copied only when the caller
  //   sent it, so no key arrives with an `undefined` value.
  //
  // Deliberately not forwarded: `granularity` (an hourly table is the wrong
  // shape inside a one-call overview; use get_forecast), and `compare_models` /
  // `ensemble_spread` (D9: a comparison or spread view is the wrong shape inside
  // a summary). `days` goes to the forecast section only, below.
  const subArgs: Record<string, unknown> = {
    latitude: resolved.latitude,
    longitude: resolved.longitude,
    detail
  };
  for (const key of SUMMARY_UNIT_KEYS) {
    if (typedArgs[key] !== undefined) {
      subArgs[key] = typedArgs[key];
    }
  }
  if (source !== undefined) {
    subArgs.source = source;
  }

  // Shown once for the whole summary and prepended outermost, so the reader
  // meets the warning before the heading.
  //
  // **Two looks.** The first is here, with one request and no retry. The second
  // is at the end, only when this one gave no real banner: it reads the list that
  // the alerts section got, with no request (`secondLookBanner`). The section
  // reads the list beside the other sections, and with retries, so with the cache off, or after a
  // failure here, it can show a tornado warning that this look did not see. The
  // two reads are not made one: the banner must not wait for retries, and the
  // section must not lose them (G216).
  //
  // The summary builds a string rather than mutating `content[0].text`, so the
  // banner goes in front by plain concatenation and
  // `prependCriticalAlertBanner` is not used at this site.
  //
  // The falsy flag short-circuits before the `await`, so the no-flag path gains
  // no latency at all.
  //
  // **The country pre-check.** For bare coordinates the banner gates on
  // geography, and the CONUS and Hawaii boxes cover northern Mexico, southern
  // Ontario and Midway. NOAA answers such a point with HTTP 400, which the NOAA
  // client logs as a `securityEvent`: a false security line on every call. The
  // alerts section looks the country up anyway, so when it will run, the
  // summary starts that one lookup here, before the banner, and shares it:
  // this moves the alerts section's own lookup earlier, it does not add one.
  //
  // It runs only when the flag is on, the summary renders alerts, the location
  // carries no country (the banner's own test, so a blank saved code stays
  // "known" to the banner as today), and the banner's geography admits the
  // point — so a code can only remove a banner fetch (`mx`, `ca`, `um`) or keep
  // it (`us`, `pr`), never add one (G53, G99).
  //
  // The banner waits at most `BANNER_COUNTRY_HEAD_START_MS` (capped by the
  // budget's remainder) and never serialises behind a hanging lookup (G200):
  // a pending, `null` or failed lookup keeps today's geography. Only a
  // well-formed code may veto the banner (positive-assertion-only). The outcome is
  // a handled promise that never rejects, and logs nothing here; the alerts
  // section awaits the same promise and rethrows the same error, so its own
  // `Reverse country lookup failed` warn is the one log line (G185).
  let countryLookup: Promise<CountryLookupOutcome> | undefined;
  if (
    criticalAlertBanner &&
    nominatimService &&
    include.includes('alerts') &&
    !(typeof resolved.country_code === 'string' && resolved.country_code.length > 0) &&
    (isInUS(resolved.latitude, resolved.longitude) ||
      isInNwsTerritory(resolved.latitude, resolved.longitude))
  ) {
    const lookupService = nominatimService;
    countryLookup = (async (): Promise<CountryLookupOutcome> => {
      try {
        const answer = await lookupService.reverseCountry(resolved.latitude, resolved.longitude);
        const code = typeof answer === 'string' ? answer.trim().toLowerCase() : '';
        return /^[a-z]{2}$/.test(code) ? { kind: 'code', code } : { kind: 'none' };
      } catch (error) {
        return { kind: 'failed', error };
      }
    })();
  }

  let headStartOutcome: CountryLookupOutcome | undefined;
  if (countryLookup) {
    const remaining = remainingToolBudgetMs();
    headStartOutcome = await settledWithin(
      countryLookup,
      Math.min(BANNER_COUNTRY_HEAD_START_MS, remaining ?? BANNER_COUNTRY_HEAD_START_MS)
    );
  }

  const bannerPlace =
    headStartOutcome?.kind === 'code' ? { ...resolved, country_code: headStartOutcome.code } : resolved;
  const bannerTimezone = criticalAlertBanner
    ? guessTimezoneFromCoords(resolved.latitude, resolved.longitude)
    : undefined;
  const firstBanner = criticalAlertBanner
    ? await resolveCriticalAlertBanner(noaaService, bannerPlace, bannerTimezone, timeFormat)
    : '';

  // The alerts section's NOAA client: a stand-in that passes every call on and
  // keeps the last list that `getAlerts` gave, for the second look. It inherits
  // everything else from `sectionNoaa`, the client of the sections. With no banner or no
  // alerts section, it is `sectionNoaa` itself.
  const sectionNoaa = shareNoaaLookups(noaaService);
  // Taken after all sections, never by a wait inside one: the time that the sections take decides when the alerts are
  // asked again.
  let heightNote = (): string => '';
  sectionNoaa.takeHeightNote = note => { heightNote = note; };
  let sectionAlerts: Awaited<ReturnType<NOAAService['getAlerts']>> | undefined;
  let alertsNoaa = sectionNoaa;
  if (criticalAlertBanner && include.includes('alerts')) {
    alertsNoaa = Object.create(sectionNoaa) as NOAAService;
    alertsNoaa.getAlerts = async (...args) => {
      const alerts = await noaaService.getAlerts(...args);
      sectionAlerts = alerts;
      return alerts;
    };
  }

  // The alerts section's view of the same lookup: a one-shot stand-in that
  // awaits the shared promise, then answers the code or `null`, or rethrows
  // the same error object. With no pre-check, the real service, as before.
  const sharedLookup = countryLookup;
  const alertsNominatim: Pick<NominatimService, 'reverseCountry'> | undefined = sharedLookup
    ? {
        reverseCountry: async () => {
          const outcome = await sharedLookup;
          if (outcome.kind === 'failed') {
            throw outcome.error;
          }
          return outcome.kind === 'code' ? outcome.code : null;
        }
      }
    : nominatimService;
  // Made once for all tries of the alerts
  const alertsNationalCap = nationalCapService && keepEarlierLists(nationalCapService);
  const alertsKnownCountry =
    headStartOutcome?.kind === 'code' ? headStartOutcome.code : resolved.country_code;

  let body = `# Weather Summary\n\n`;
  const locationLine = formatLocationLine(resolved);
  if (locationLine) {
    body += locationLine;
  } else {
    body += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n\n`;
  }
  body += `**Includes:** ${include.join(', ')}\n\n`;
  body += `---\n\n`;

  // Run the requested sections at the same time, and join their pieces in the order
  // of `include`. In a row, a source that never answered spent the time of every
  // section after it, and official warnings read "unavailable" although their source
  // answered. The `try` is inside each section, so none can reject the others (G261).
  // A section failure (e.g. an upstream error)
  // degrades to a note instead of failing the whole summary. Alerts are no
  // longer US-only here — handleGetAlerts routes by country itself and
  // produces its own graceful "not covered" message where needed.
  const runSection = async (section: SummarySection, earlier: readonly Promise<string>[]): Promise<string> => {
    try {
      let sectionResult: { content: Array<{ type: string; text: string }> };
      switch (section) {
        case 'current':
          sectionResult = await handleGetCurrentConditions(
            subArgs, sectionNoaa, openMeteoService, nceiService, locationStore, geocodingService
          );
          break;
        case 'forecast':
          // **The `undefined`s are load-bearing and are not padding.**
          // This call deliberately drops `acisService` (7th) and
          // `criticalAlertBanner` (8th) — the banner because the summary
          // renders it once itself, above its own header. `metnoService` is
          // the 9th parameter, so appending it here would bind it to
          // `acisService` instead: a strict-type failure at best, and a
          // service handed to the wrong slot at worst. Count the omitted
          // parameters rather than trusting the tail. The ones left out after `metnoService`
          // (10th to 12th, 14th to 16th) are sections and lines that the summary does not show. The
          // 13th prints the NWS rain amounts from the read that the forecast makes anyway; the 17th
          // hands a NOAA timeout to MET Norway at once.
          sectionResult = await handleGetForecast(
            { ...subArgs, days }, sectionNoaa, openMeteoService, locationStore, geocodingService,
            nceiService, undefined, undefined, metnoService,
            undefined, undefined, undefined, 'amountsOnly', undefined, undefined, undefined, true
          );
          break;
        case 'alerts':
          // The resolved country is known, not a fallback: it routes as in `get_alerts`.
          // After the banner's country pre-check, the Nominatim slot holds the
          // stand-in over its one shared lookup, and a code that arrived inside
          // the head start is passed as known; otherwise both are as before.
          sectionResult = await askAlertsAgainAfter(earlier, async () => {
            let lookupFailed = false;
            // Notes a failed lookup for the second try, and passes the same error on. After the pre-check
            // there is one shared lookup, which a second try could not repeat.
            const nominatim: typeof alertsNominatim =
              sharedLookup || !nominatimService
                ? alertsNominatim
                : {
                    reverseCountry: async (...lookupArgs) => {
                      try {
                        return await nominatimService.reverseCountry(...lookupArgs);
                      } catch (error) {
                        lookupFailed = true;
                        throw error;
                      }
                    }
                  };
            try {
              const result = await handleGetAlerts(
                subArgs, alertsNoaa, locationStore, geocodingService,
                meteoAlarmService, geoMetService, nominatim, googleWeatherService,
                alertsNationalCap, jmaService, alertsKnownCountry,
                environmentAgencyService, metAlertsService, avalancheService, landslideService, floodService, slfService,
                regionalAvalancheService, malaysiaWarningsService,
                // The clock that this call asked for, the same at every try.
                timeFormat
              );
              return { result, note: alertNoteOf(result), lookupFailed };
            } catch (error) {
              return { error, lookupFailed };
            }
          });
          break;
        case 'air_quality':
          sectionResult = await handleGetAirQuality(
            subArgs, openMeteoService, locationStore, geocodingService,
            // Google Pollen, AQHI and Nominatim slots stay empty (raw coordinates keep the box).
            undefined, undefined, undefined,
            // The location's own country (saved or geocoded); not `alertsKnownCountry`.
            resolved.country_code,
            // No NEA or smoke section in the summary; the clock and the elevation unit are the ones this call asked for.
            undefined,
            timeFormat,
            undefined,
            distanceUnit
          );
          break;
        case 'lightning':
          sectionResult = await handleGetLightningActivity(subArgs, locationStore, geocodingService);
          break;
        default:
          return '';
      }
      let sectionText = textOf(sectionResult).trim();
      if (section === 'alerts' && sectionAlerts?.features?.length === 0 && isCriticalAlertBanner(firstBanner)) {
        // The banner stays, so the all-clear must not stand without a word about it. The line that is
        // looked for is the handler's own constant; with no ✅ there is nothing to add.
        sectionText = sectionText.replace(
          NOAA_NO_ACTIVE_ALERTS_LINE,
          () => `${LOOKS_DISAGREE_LINE}${NOAA_NO_ACTIVE_ALERTS_LINE}`
        );
      }
      return `${sectionText}\n\n---\n\n`;
    } catch (error) {
      const message = sectionFailureText(error);
      logger.warn('Weather summary section failed', { section, ...describeErrorForLogging(error) });
      return (
        `## ${section} (unavailable)\n\n` +
        // What the section kept for its error; never the banner, which stands above the summary.
        criticalAlertBannerFromError(error) +
        `⚠️ Could not retrieve ${section} data for this location: ${message}\n\n` +
        `---\n\n`
      );
    }
  };
  const pieces: Promise<string>[] = [];
  for (const section of include) {
    pieces.push(runSection(section, [...pieces]));
  }
  body += (await Promise.all(pieces))
    .map((piece, index) => include[index] === 'current' ? addToStationLine(piece, heightNote()) : piece)
    .join('');

  const tools = ['get_forecast', 'get_current_conditions', 'get_alerts'].filter(namesOnlyTools);
  body += `*Composite summary.${tools.length > 0 ? ` Use the individual tools (${tools.join(', ')}, ...) for deeper detail.` : ''}*\n`;

  const banner =
    sectionAlerts === undefined
      ? firstBanner
      : await secondLookBanner(firstBanner, sectionAlerts, bannerPlace, bannerTimezone, timeFormat);

  return {
    content: [
      {
        type: 'text',
        text: banner + body
      }
    ]
  };
}
