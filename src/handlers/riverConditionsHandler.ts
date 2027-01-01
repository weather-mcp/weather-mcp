/**
 * Handler for get_river_conditions tool
 */

import { DateTime } from 'luxon';
import { NOAAService } from '../services/noaa.js';
import { OpenMeteoService } from '../services/openmeteo.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import { resolveCountryCode, resolveLocationAsync, prependLocationLine, type CountryLookup } from '../utils/locationResolver.js';
import { NominatimService, type QueueWaitObserver } from '../services/nominatim.js';
import { validateDetail, validatePositiveInteger, validateSource, RIVER_SOURCES } from '../utils/validation.js';
import { formatInTimezone, formatObservationAge, localDateOf, zoneAtInstant, zoneNameFromCoords } from '../utils/timezone.js';
import { calculateDistance } from '../utils/distance.js';
import { KM_PER_ARC_DEGREE, sphericalCapBoxes } from '../utils/tafForecast.js';
import { displayValue } from '../utils/displayBanding.js';
import {
  crestText,
  deriveFloodLevel,
  firstQuantity,
  flowCfsText,
  flowPercentText,
  flowThresholdCfs,
  farApartChange,
  flowTrend,
  hasPlausibleValidTime,
  hasRealThreshold,
  isRealValue,
  isPlaceholderTime,
  isUnreadableValidTime,
  pickTrendWindow,
  publishedThreshold,
  readingAge,
  readNwps,
  readSeriesPoint,
  recentCrests,
  seriesPoints,
  stagePercentText,
  stageThresholdsInFeet,
  thresholdStageText,
  type FloodLevel,
  type NwpsQuantity,
  type NwpsReading
} from '../utils/nwpsReading.js';
import { EA_ATTRIBUTION } from '../utils/eaFloodWarnings.js';
import { isInUS, isInGreatBritain, isInCanadaGaugeBox } from '../utils/geography.js';
import { resolveUnitPreferences, UnitArgs } from '../utils/unitPreferences.js';
import { cubicMetersPerSecondToCubicFeetPerSecond } from '../utils/units.js';
import { UnitPreferences } from '../config/units.js';
import {
  buildProbeGrid,
  pickChannelCell,
  classifyDischargeTrend,
  formatDischargeTrend,
  classifyAgainstRecentMean,
  describeMinorDrainage,
  formatMeanLabel,
  printedForecastRows,
  readRiverGrid,
  type CellDays,
  type ProbePoint,
  type RiverGrid,
  PROBE_GRID_CENTER_INDEX,
  formatPeakAheadNote,
  formatSnapNote,
  formatSurgingNeighborNote,
  formatDischarge,
  formatMeasuredDischarge,
  formatDischargeValue
} from '../utils/riverDischarge.js';
import { EnvironmentAgencyService } from '../services/environmentAgency.js';
import type { EAStationThresholds } from '../services/environmentAgency.js';
import {
  EA_GROUNDWATER_QUALIFIER,
  EA_TIDAL_LEVEL_QUALIFIER,
  filterStationsWithRiverName,
  selectStageMeasure,
  formatStageLevel,
  hasTidalMeasure,
  hasUnusableFirstReading,
  highestOnRecordLine,
  isLakeOrReservoir,
  isTidalQualifier,
  bandRiverLevel,
  selectStationsWithinRadius,
  splitUnnamedStations,
  stationOwnName,
  stationPlaceName,
  stationRiverName,
  summarizeUnnamedStations,
  type EATideOrCoastWithoutLevel,
  type EAUnnamedLevel,
  type EAUnnamedStations
} from '../utils/eaGauges.js';
import { EcccHydrometricService } from '../services/ecccHydrometric.js';
import {
  ECCC_DEFAULT_RADIUS_KM,
  ECCC_MAX_RADIUS_KM,
  ECCC_READING_UNUSABLE_MESSAGE,
  ECCC_UNREAD,
  hasMeasurement,
  hasUsableReadingTime,
  isStaleReading,
  readingAgeMinutes,
  selectNearestStations,
  type EcccReadingResult
} from '../utils/ecccGauges.js';
import type { PegelonlineService } from '../services/pegelonline.js';
import { buildGermanGaugeSection } from './germanGaugeSection.js';
import type { HubeauService } from '../services/hubeau.js';
import type { SmhiHydroService } from '../services/smhiHydro.js';
import type { ChmiRiversService } from '../services/chmiRivers.js';
import { czechGaugeSectionText, fetchCzechGaugeSection, type CzechGaugeParts } from './czechGaugeSection.js';
import { fetchNationalGaugeSection, nationalGaugeSectionText, type NationalGaugeParts } from './nationalGaugeSection.js';
import type { NationalGaugeSource } from '../utils/nationalGauges.js';
import { fetchFrenchGaugeSection, frenchGaugeSectionText, type FrenchGaugeParts } from './frenchGaugeSection.js';
import { fetchSwedishFlowSection, swedishFlowSectionText } from './swedishFlowSection.js';
import type { SmhiFlowStation } from '../utils/smhiFlow.js';
import { singleLineText } from '../utils/upstreamText.js';
import { RateLimitError, errorTextForCaller, formatErrorForUser } from '../errors/ApiError.js';
import { describeErrorForLogging, logger } from '../utils/logger.js';
import type { NWPSGauge, GaugeStatus, NWPSStageFlowResponse, StageFlowDataPoint, StageFlowSeries, FloodCategories } from '../types/noaa.js';
import type { DetailLevel } from '../utils/validation.js';
import { toolText } from '../utils/toolMention.js';

/**
 * Countries NWPS actually gauges. Measured live 2026-08-28 against
 * api.water.noaa.gov/nwps/v1/gauges (with a known-non-zero control in the same
 * batch): Puerto Rico 116 gauges, US Virgin Islands 0, Guam 0.
 *
 * This set alone cannot separate a territory from the mainland, and `pr` is
 * currently unreachable. The live resolver — Nominatim `reverseCountry` at
 * `zoom: 3`, and the forward path's `country_code` on a saved or geocoded
 * location — emits `us` for **every** US territory, because OpenStreetMap's
 * `country_code` is the admin-level-2 relation (measured 2026-08-29 at Guam,
 * St Croix, San Juan and Pago Pago: `us` at both zoom 3 and zoom 5; the
 * territory is visible only as `ISO3166-2-lvl4` at zoom ≥ 5). So `pr` never
 * matches in production and is kept only against OSM ever emitting it at
 * country zoom — Puerto Rico is covered today because it resolves to `us`.
 *
 * What actually separates Guam, the USVI, American Samoa and the Northern
 * Marianas from the mainland and Puerto Rico is the `isInUS` box check below
 * (design D1, issue #86). Coverage requires **both** signals.
 */
const NWPS_COVERED_COUNTRIES = new Set(['us', 'pr']);

/**
 * How long the Canada arm waits for its country lookup before it routes with no
 * country signal (diff review codex-B1). The arm's box holds Detroit, Seattle,
 * Chicago, Boston and Minneapolis, which fetched NWPS first before the arm
 * existed, so an unbounded wait let a slow Nominatim spend the shared tool
 * budget and turn a working NWPS answer into `isError`.
 *
 * Basis: an unqueued cold lookup is one reverse round trip, normally well under
 * a second; 3 s covers it with margin, so a healthy lookup still decides. That
 * holds only when no other Nominatim request is queued ahead of it: under a
 * queue the deadline runs from the lookup's own rate-limit slot, up to
 * `CANADA_ARM_LOOKUP_DEADLINE_CAP_MS`. A late lookup is not cancelled:
 * `reverseCountry` runs it on a budget of its own (`sharedPull`) and caches the
 * answer for the next call.
 */
export const CANADA_ARM_LOOKUP_DEADLINE_MS = 3_000;

/**
 * The most the Canada arm waits for its country lookup, from the call, however
 * long the Nominatim rate-limit queue ahead of it is (row 221). When the shared
 * spacer reports that the lookup's request was queued for `wait` ms, the arm
 * moves its deadline to `wait + CANADA_ARM_LOOKUP_DEADLINE_MS` (3 s after its own
 * slot), never past this cap. With no report (unqueued, or a caller that joined
 * another caller's in-flight pull) the flat 3 s holds.
 *
 * Basis: 15 s covers a queue of twelve Nominatim requests ahead at
 * `NOMINATIM_MIN_INTERVAL_MS` (1 s), i.e. a burst of thirteen concurrent cold
 * lookups, against a live sweep top of eight (7 s wait, deadline 10 s). It
 * leaves the NWPS path at least 40 s of the 55 s `TOOL_BUDGET_FLOOR_MS` (73 %).
 * A slow Nominatim with no queue still yields at 3 s; a US city in the Canada
 * box (Detroit, Seattle) pays at most 15 s before NWPS starts, and only while
 * the queue is that deep.
 */
export const CANADA_ARM_LOOKUP_DEADLINE_CAP_MS = 15_000;

export { isRealValue };

/**
 * A status block (observed or forecast) is worth displaying only if it carries at
 * least one real value AND a plausible timestamp. Otherwise NWPS is returning a
 * placeholder (-999 values, year-0001 time, "fcst_not_current"/"obs_not_current"
 * category) that should be suppressed rather than rendered raw.
 */
export function isUsableForecast(status: GaugeStatus): boolean {
  return (isRealValue(status.primary) || isRealValue(status.secondary)) && hasPlausibleValidTime(status.validTime);
}

/** Below this stage change (ft) over the trend window, the river reads "steady". */
const TREND_STEADY_THRESHOLD_FT = 0.05;
/** Preferred lookback window for the observed trend, in hours. */
const TREND_WINDOW_HOURS = 6;
/** Stageflow fetches per batch — keeps request bursts small; NWPS rate-limits. */
const TREND_FETCH_BATCH = 5;
/**
 * Max forecast-series points rendered at detail="full". Live NWPS forecast series run
 * 20-72 points at ~6h intervals (docs/output-completeness-plan.md D4 probe); 80 is a
 * defensive ceiling that should never bind in practice.
 */
const FORECAST_SERIES_CAP = 80;

/**
 * The flood-category levels, in ascending severity, paired with their rendered
 * labels. Ordering is the render order for `### Flood Stages`; `deriveFloodLevel`
 * (`nwpsReading.ts`) walks the same set in the opposite direction.
 */
const FLOOD_LEVEL_LABELS: ReadonlyArray<readonly [keyof FloodCategories, string]> = [
  ['action', 'Action Stage'],
  ['minor', 'Minor Flood'],
  ['moderate', 'Moderate Flood'],
  ['major', 'Major Flood']
];

/**
 * One settled result from the per-gauge batch. The two calls are tagged and carry
 * their own lid rather than being matched by array position, so one rejection can
 * never be mistaken for the other's result.
 */
type GaugeFetchOutcome =
  | { kind: 'stageflow'; lid: string; stageflow: NWPSStageFlowResponse }
  | { kind: 'detail'; lid: string; detail: NWPSGauge };

export interface StageTrend {
  direction: 'rising' | 'falling' | 'steady';
  delta: number; // ft, latest minus baseline
  windowHours: number; // actual window used (may differ from TREND_WINDOW_HOURS)
  farApartMs?: number; // exact time between the two readings, only when it is more than a day
}

/**
 * Derive a rise/fall trend from an observed stage series: latest real reading
 * vs. the earliest real reading inside the lookback window (or the nearest
 * predecessor when the series is sparse, labeled with the actual window).
 * Sentinel values (-999) and implausible timestamps are excluded per-point.
 * Returns undefined when fewer than two real points exist.
 */
export function computeStageTrend(
  points: StageFlowDataPoint[] | undefined,
  windowHours: number = TREND_WINDOW_HOURS
): StageTrend | undefined {
  if (!points || points.length === 0) {
    return undefined;
  }

  const window = pickTrendWindow(
    points
      .filter(p => isRealValue(p.primary) && hasPlausibleValidTime(p.validTime))
      .map(p => ({ time: Date.parse(p.validTime), value: p.primary as number })),
    windowHours
  );
  if (!window) {
    return undefined;
  }

  const delta = window.latest.value - window.baseline.value;
  const direction: StageTrend['direction'] =
    Math.abs(delta) < TREND_STEADY_THRESHOLD_FT ? 'steady' : delta > 0 ? 'rising' : 'falling';

  return { direction, delta, windowHours: window.hours, farApartMs: window.farApartMs };
}

/**
 * Render a trend as an inline clause, e.g. "↘ falling (-0.4 ft / 6h)".
 * Steady trends omit the near-zero magnitude. Readings more than a day apart get the change without a direction.
 */
export function formatStageTrend(trend: StageTrend): string {
  // The sign is that of the printed number: a fall of 0.04 ft is no `-0.0`.
  const shown = displayValue(trend.delta, 1);
  const signed = `${shown < 0 ? '-' : '+'}${Math.abs(shown).toFixed(1)}`;
  const farApart = farApartChange(`${signed} ft`, trend.farApartMs);
  if (farApart !== undefined) return farApart;
  if (trend.direction === 'steady') {
    return `→ steady (last ${trend.windowHours}h)`;
  }
  const arrow = trend.direction === 'rising' ? '↗' : '↘';
  return `${arrow} ${trend.direction} (${signed} ft / ${trend.windowHours}h)`;
}

interface RiverConditionsArgs extends UnitArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  radius?: number; // search radius in km (default: 50 NOAA; 25 EA and ECCC)
  detail?: 'summary' | 'standard' | 'full';
  source?: 'auto' | 'noaa' | 'openmeteo' | 'ea' | 'eccc';
  forecast_days?: number; // 1-210, default 7 — Open-Meteo path only
}

/** A rendered report plus whether its data fetch failed as a whole. */
type RenderOutcome = { text: string; failed: boolean };

/**
 * Route a river request to gauge observations or to the global discharge model.
 *
 * `auto` sends US coordinates to NOAA's NWPS gauge network (unchanged), Great
 * Britain to the Environment Agency's real gauge network, and everywhere else
 * to the Open-Meteo Flood API. The US boxes hold land of other countries (northern
 * Mexico, the northern Bahamas): where the country is known to be another one and NOAA has no
 * gauge in the radius, the flood model answers there too. An explicit `source` forces the branch. There is
 * deliberately no cross-fallback: an observed river stage in feet against
 * official flood categories, an observed level in metres against a published
 * typical range, and a modeled discharge in m³/s against its own history are
 * three different claims, and silently swapping one for another would
 * misrepresent the data (design D1).
 *
 * **Why the GB arm is gated on a box before a country lookup.** Routing Great
 * Britain on a country code alone would fire a Nominatim reverse-geocode on
 * every `auto` river request on Earth outside the US boxes, against a 1 req/sec
 * server-wide limit, to answer `'gb'` for a fraction of a percent of them.
 * `isInGreatBritain` is the cheap pre-gate that decides whether the lookup is
 * worth making; the country code is what actually decides. The box routes and
 * never renders — no sentence below is derived from it (G53).
 *
 * **The EA arm requires a positively-resolved `'gb'`, never a negative test.**
 * With no country signal at all — no saved `country_code` and no Nominatim
 * service — `resolveCountryCode` returns `{ countryCode: null }`, which is not
 * `'gb'`, so `auto` falls to GloFAS. That is a required behaviour, not an
 * accident: 19 existing tests in `tests/unit/river-conditions-global.test.ts`
 * pass London on `auto` with no Nominatim fake wired and assert the Open-Meteo
 * path, and this condition is the single thing keeping all of them green.
 *
 * **The Canada arm (ECCC) runs before the US box, on the same two signals.**
 * `auto` inside `isInCanadaGaugeBox` asks `resolveCountryCode`, and only a
 * positively resolved `'ca'` routes to Environment and Climate Change Canada's
 * real-time hydrometric stations. It must precede the US box because Toronto
 * and Vancouver are inside `isInUS`, so a US-box-first order would send them
 * to NWPS, which does not gauge there. The Canada box holds most of the
 * northern US by design (Detroit, Buffalo, Seattle): it is a pre-gate for the
 * lookup and never decides alone, and it never renders (G53). A code other
 * than `'ca'` (e.g. `'us'` at Detroit) falls through to the chain below and is
 * handed to the NWPS path, so its empty branch does not look the country up a
 * second time. A null code (no saved `country_code`, no Nominatim service, a
 * failed lookup, or one slower than `CANADA_ARM_LOOKUP_DEADLINE_MS` after its
 * own rate-limit slot, capped at `CANADA_ARM_LOOKUP_DEADLINE_CAP_MS` from the
 * call; a caller that joined another's in-flight pull keeps the flat 3 s) also
 * falls through, with nothing handed down: a point with no country signal
 * behaves exactly as it did before this arm existed. A
 * forced `noaa` never reaches this arm, so a Toronto request forced to NWPS
 * keeps its disclosure and never answers from ECCC (no cross-fallback).
 *
 * **The German gauge section is a supplement, not a route.** On `auto` only, when
 * the model answers, `buildGermanGaugeSection` runs beside the model request and
 * its text goes below the complete model answer; a forced `openmeteo` asked for
 * the model alone. It tests the Germany box and any known country before it asks
 * for gauges, so a point outside the box or known to be in another country costs
 * nothing. With no known country it asks for the gauges before the lookup, so a
 * point with no federal waterway near costs no lookup. It never rejects: a failed model
 * still fails the call, and a failed section leaves the model answer unchanged.
 *
 * **The French gauge section is a supplement too,** below the German one, on `auto` only (`hubeauService`;
 * without it nothing changes). Unlike the German one it needs the country before it asks for
 * gauges, so a point in a French box with no known country costs one lookup and a point outside France sends
 * nothing to Hub'Eau. The Great Britain box holds Dieppe and Calais: a country that arm resolved is handed on,
 * and after a failed lookup, or one that found no country, the section does not start. Its data are fetched beside
 * the model request and its text is made after the last wait, with one clock (G385).
 *
 * **The Swedish flow section is the same kind of supplement,** below the French one, on `auto` only
 * (`smhiHydroService`; without it nothing changes). It reads one national file, with no coordinate, before it asks for a
 * country, so a point with no known country and no station in reach costs no lookup. Each section needs its own
 * country, so no answer has two.
 *
 * **The Czech gauge section is the same kind of supplement,** below the Swedish one, on `auto` only (`chmiRiversService`;
 * without it nothing changes). It reads a national station list, then the country, then the files of a few
 * stations. Its box shares ground with the German one (Prague, Dresden), so both sections take the country from one
 * lookup of this call: one request and one warning when it fails (G401).
 *
 * **The Swiss and the Latvian gauge section are the same kind of supplement,** last, on `auto` only
 * (`nationalGaugeSources`, the last parameter; without it nothing changes). One shared section picks the source by its
 * box, so an answer has one of them at most. It shares the lookup above. It is not waited for when another measured
 * section is there already: that one's country rules it out.
 */
export async function handleGetRiverConditions(
  args: unknown,
  noaaService: NOAAService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  openMeteoService?: OpenMeteoService,
  nominatimService?: NominatimService,
  eaService?: EnvironmentAgencyService,
  ecccService?: EcccHydrometricService,
  pegelService?: PegelonlineService,
  hubeauService?: HubeauService,
  smhiHydroService?: SmhiHydroService,
  chmiRiversService?: ChmiRiversService,
  nationalGaugeSources?: readonly NationalGaugeSource[]
): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }> {
  // An unknown `source` is refused first, before the location lookup and before
  // any request.
  const validatedSource = validateSource(
    (args as RiverConditionsArgs | undefined)?.source,
    RIVER_SOURCES,
    'get_river_conditions'
  );

  // Resolve location from coordinates, a saved location name, or a geocoded city name
  const resolved = await resolveLocationAsync(args as RiverConditionsArgs, locationStore, geocodingService);
  const { latitude, longitude } = resolved;

  // Output verbosity: 'full' lifts the gauge/crest display caps to 25 (not unbounded).
  const detail = validateDetail((args as RiverConditionsArgs)?.detail);

  const requestedSource = validatedSource ?? 'auto';

  // A four-way decision resolved before any request is made.
  let route: 'noaa' | 'ea' | 'eccc' | 'openmeteo';
  // The country code the Canada arm resolved, handed to the NWPS path (S1).
  let canadaArmCountryCode: string | null = null;
  // The Canada arm's lookup failed after a reported queue wait (codex-B2): the
  // NWPS empty branch must not ask again (see `withinCanadaArmDeadline`).
  let canadaArmFailedAfterQueue = false;
  // The Canada arm's lookup gave no answer, so another source answers for a point that may be in Canada.
  let canadaArmUnanswered = false;
  // The Great Britain lookup failed, so the model answers for a point that may have gauges.
  let gaugesNotRead = false;
  // What the Great Britain lookup gave (null: no country), undefined where that lookup did not run.
  let britainArmCountryCode: string | null | undefined;
  if (requestedSource === 'noaa') {
    route = 'noaa';
  } else if (requestedSource === 'ea') {
    // Honoured anywhere, with a coverage disclosure when it returns nothing.
    route = 'ea';
  } else if (requestedSource === 'eccc') {
    // Honoured anywhere, with the not-found text when it returns nothing.
    route = 'eccc';
  } else if (requestedSource === 'auto') {
    if (isInCanadaGaugeBox(latitude, longitude)) {
      // Only inside the box, and only on `auto`, is the lookup worth making.
      // A saved `country_code` short-circuits it.
      // Bounded: a lookup slower than CANADA_ARM_LOOKUP_DEADLINE_MS after its
      // own rate-limit slot (capped at CANADA_ARM_LOOKUP_DEADLINE_CAP_MS)
      // yields null, which falls through to the chain below unchanged
      // (codex-B1, row 221).
      ({
        countryCode: canadaArmCountryCode,
        failedAfterQueue: canadaArmFailedAfterQueue,
        unanswered: canadaArmUnanswered
      } = await withinCanadaArmDeadline(onQueueWait => resolveCountryCode(
          resolved.country_code,
          latitude,
          longitude,
          nominatimService,
          onQueueWait
        )));
    }
    if (canadaArmCountryCode === 'ca') {
      route = 'eccc';
    } else if (isInUS(latitude, longitude)) {
      route = 'noaa';
    } else if (isInGreatBritain(latitude, longitude)) {
      // Only inside the box, and only on `auto`, is the lookup worth making.
      // `resolveCountryCode` lowercases, and a saved location's stored
      // `country_code` (documented as e.g. `"GB"`) short-circuits it entirely.
      const { countryCode, lookupFailed } = await resolveCountryCode(
        resolved.country_code,
        latitude,
        longitude,
        nominatimService
      );
      gaugesNotRead = lookupFailed;
      britainArmCountryCode = countryCode;
      route = countryCode === 'gb' ? 'ea' : 'openmeteo';
    } else {
      route = 'openmeteo';
    }
  } else {
    // Only 'openmeteo' reaches here: validateSource admits every other
    // allowed value ('auto', 'noaa', 'ea', 'eccc') to a branch above.
    route = 'openmeteo';
  }

  let output: string;
  let failed = false;
  if (route === 'noaa') {
    // S1: a code the Canada arm already resolved ('us' at Detroit) spares the
    // empty-gauge branch a second lookup. Null hands down what it always did,
    // except after a lookup that failed behind a reported queue wait (codex-B2):
    // the empty branch then skips the lookup and renders what joining that
    // failed pull rendered.
    const noaaCountryCode = canadaArmCountryCode ?? resolved.country_code;
    const noaaAnswer = await formatNOAARiverConditions(noaaService, latitude, longitude, args, detail, noaaCountryCode, nominatimService, canadaArmFailedAfterQueue, canadaArmUnanswered);
    if (requestedSource === 'auto' && noaaAnswer.noGaugeAbroad && openMeteoService) {
      try {
        const modelAnswer = await fetchOpenMeteoRiverConditions(
          openMeteoService, latitude, longitude, args, detail, [noaaAnswer.noGaugeAbroad]
        );
        output = modelAnswer(new Date());
      } catch (error) {
        // What NOAA said stays: without it the answer would lose that no gauge is not an all-clear.
        logger.warn('Flood model failed after an empty NOAA answer abroad', { ...describeErrorForLogging(error) });
        output = `${noaaAnswer.text}\n⚠️ **The flood model was asked too and could not answer. That is not an all-clear.**\n\n`;
        output += `${formatErrorForUser(error instanceof Error ? error : new Error('The flood model failed'))}\n`;
        failed = true;
      }
    } else {
      ({ text: output, failed } = noaaAnswer);
    }
  } else if (route === 'ea') {
    output = await formatEARiverConditions(eaService, latitude, longitude, args, detail);
  } else if (route === 'eccc') {
    output = await formatECCCRiverConditions(ecccService, latitude, longitude, args, detail);
  } else {
    // `requestedSource`, not `route`: a forced `openmeteo` reaches this branch too.
    let germanGauges: Promise<string> | undefined;
    let frenchGauges: Promise<FrenchGaugeParts | null> | undefined;
    let swedishFlow: Promise<SmhiFlowStation[] | null> | undefined;
    let czechGauges: Promise<CzechGaugeParts | null> | undefined;
    let nationalGauges: Promise<NationalGaugeParts | null> | undefined;
    let sectionPrefs: UnitPreferences | undefined;
    if (
      requestedSource === 'auto' && openMeteoService &&
      (pegelService || hubeauService || smhiHydroService || chmiRiversService || nationalGaugeSources)
    ) {
      // The renderer's own checks, in its order, so a call it is about to refuse
      // starts no gauge request and throws the same error.
      const forecastDays = (args as RiverConditionsArgs)?.forecast_days;
      if (forecastDays !== undefined) {
        validatePositiveInteger(forecastDays, 'forecast_days', 1, 210);
      }
      sectionPrefs = resolveUnitPreferences(args as UnitArgs);
      // Asked for at the first section's country step, and remembered whatever it gave.
      let country: ReturnType<CountryLookup> | undefined;
      const lookupCountry: CountryLookup = () =>
        (country ??= resolveCountryCode(resolved.country_code, latitude, longitude, nominatimService));
      // None rejects, so all may be left unawaited when the model rejects below.
      if (pegelService) {
        germanGauges = buildGermanGaugeSection(
          pegelService, nominatimService, latitude, longitude, resolved.country_code, sectionPrefs, detail, lookupCountry
        );
      }
      // A null country from the Great Britain arm is a failed lookup or a point in no country: not France.
      if (hubeauService && britainArmCountryCode !== null) {
        frenchGauges = fetchFrenchGaugeSection(
          hubeauService, nominatimService, latitude, longitude, britainArmCountryCode ?? resolved.country_code,
          lookupCountry
        );
      }
      if (smhiHydroService) {
        swedishFlow = fetchSwedishFlowSection(
          smhiHydroService, nominatimService, latitude, longitude, resolved.country_code
        );
      }
      if (chmiRiversService) {
        czechGauges = fetchCzechGaugeSection(
          chmiRiversService, nominatimService, latitude, longitude, resolved.country_code, detail, lookupCountry
        );
      }
      if (nationalGaugeSources) {
        nationalGauges = fetchNationalGaugeSection(
          nationalGaugeSources, nominatimService, latitude, longitude, resolved.country_code, lookupCountry
        );
      }
    }
    const modelAnswer = await fetchOpenMeteoRiverConditions(openMeteoService, latitude, longitude, args, detail, [
      ...(gaugesNotRead ? [EA_GAUGES_NOT_READ_NOTE] : []),
      ...(canadaArmUnanswered ? [ECCC_NOT_ASKED_MODEL_NOTE] : [])
    ]);
    let sections = '';
    const section = await germanGauges;
    if (section) {
      sections += `\n${section}\n`;
    }
    const frenchParts = await frenchGauges;
    if (frenchParts && sectionPrefs) {
      // After the last wait, so that an age is the age of the answer (G385).
      const frenchSection = frenchGaugeSectionText(
        frenchParts, latitude, longitude, sectionPrefs, detail, Date.now()
      );
      if (frenchSection) {
        sections += `\n${frenchSection}\n`;
      }
    }
    const swedishStations = await swedishFlow;
    if (swedishStations && sectionPrefs) {
      // After the last wait, as above (G385).
      const swedishSection = swedishFlowSectionText(
        swedishStations, latitude, longitude, sectionPrefs, detail, Date.now()
      );
      if (swedishSection) {
        sections += `\n${swedishSection}\n`;
      }
    }
    const czechParts = await czechGauges;
    if (czechParts && sectionPrefs) {
      // After the last wait, as above (G385).
      const czechSection = czechGaugeSectionText(
        czechParts, latitude, longitude, sectionPrefs, detail, Date.now()
      );
      if (czechSection) {
        sections += `\n${czechSection}\n`;
      }
    }
    // Each section needs its own country, so one that is there already rules this one out.
    const nationalParts = sections === '' ? await nationalGauges : null;
    if (nationalParts && sectionPrefs) {
      // After the last wait, as above (G385).
      const nationalSection = nationalGaugeSectionText(
        nationalParts, latitude, longitude, sectionPrefs, detail, Date.now()
      );
      if (nationalSection) {
        sections += `\n${nationalSection}\n`;
      }
    }
    // The model's days are split after the last wait too, so that no day that ended meanwhile is "today".
    output = modelAnswer(new Date()) + sections;
  }

  return prependLocationLine({
    content: [
      {
        type: 'text',
        text: output
      }
    ],
    ...(failed ? { isError: true } : {})
  }, resolved);
}

/**
 * The Canada arm's country code, or null when the lookup failed or has not
 * settled within its deadline: `CANADA_ARM_LOOKUP_DEADLINE_MS` from the call, or, when the
 * lookup reports a rate-limit queue wait, that many ms after its own slot, never
 * past `CANADA_ARM_LOOKUP_DEADLINE_CAP_MS` from the call. Only ever extends; a
 * report after the lookup settled, and any second report, are ignored.
 *
 * Never rejects: a rejected lookup is null too (`resolveCountryCode` already
 * catches, so this is belt and braces), and the handler is attached at once, so
 * a lookup that loses the race and rejects later is handled. The timer is armed
 * before `start` runs, so it exists before the observer can fire. The one live
 * timer is ref'd and cleared when the lookup settles first (G114); when it fires
 * it has already ended. Its callback reads no AsyncLocalStorage, so it needs no
 * `AsyncResource.bind` (G201). Elapsed time is read from the monotonic clock
 * (`performance.now`), as the spacer and the tool budget read it (codex-B1).
 *
 * `failedAfterQueue` is true only when the lookup failed (or rejected) before
 * the deadline after a reported queue wait. Only then has the extended deadline
 * held the NWPS path back until the shared pull was gone, so its empty branch
 * would start a second request where joining used to be free (codex-B2). An
 * unqueued failure keeps false: that path re-asked before this arm waited on
 * the queue, and still does.
 *
 * `unanswered` is true when the lookup failed, rejected or passed the deadline, so
 * no Canadian gauge was asked and the answer says so. A lookup that answered with
 * no country (open water) and a server with no lookup give false.
 */
function withinCanadaArmDeadline(
  start: (onQueueWait: QueueWaitObserver) => Promise<{ countryCode: string | null; lookupFailed: boolean }>
): Promise<{ countryCode: string | null; failedAfterQueue: boolean; unanswered: boolean }> {
  return new Promise(resolve => {
    let settled = false;
    let extended = false;
    let deadlineFields: Record<string, number> = { deadlineMs: CANADA_ARM_LOOKUP_DEADLINE_MS };
    const armStart = performance.now();
    const fire = (): void => {
      if (settled) return;
      settled = true;
      logger.info('Canada-arm country lookup exceeded its deadline; routing with no country signal', deadlineFields);
      resolve({ countryCode: null, failedAfterQueue: false, unanswered: true });
    };
    let timer = setTimeout(fire, CANADA_ARM_LOOKUP_DEADLINE_MS);
    const onQueueWait: QueueWaitObserver = waitMs => {
      if (settled || extended) return;
      if (!(waitMs > 0)) return;
      extended = true;
      const target = Math.min(CANADA_ARM_LOOKUP_DEADLINE_MS + waitMs, CANADA_ARM_LOOKUP_DEADLINE_CAP_MS);
      deadlineFields = { deadlineMs: Math.round(target), queueWaitMs: Math.round(waitMs) };
      clearTimeout(timer);
      timer = setTimeout(fire, Math.max(0, target - (performance.now() - armStart)));
    };
    start(onQueueWait).then(
      ({ countryCode, lookupFailed }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ countryCode, failedAfterQueue: extended && lookupFailed, unanswered: lookupFailed });
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ countryCode: null, failedAfterQueue: extended, unanswered: true });
      }
    );
  });
}

/** The line that counts the gauges of NOAA's list that cannot be used; '' when there is none. No value of theirs is given. */
function formatUnusableGauges(count: number, withoutPlace: number, radius: number): string {
  if (count === 0) return '';
  const gauges = `${count} gauge${count > 1 ? 's' : ''}`;
  const which = withoutPlace === 0
    ? `${gauges} within ${radius} km that this server cannot read in NOAA's list`
    : `${gauges} that this server cannot read in NOAA's list, ${withoutPlace === count ? '' : `${withoutPlace} of them `}with no usable place, so perhaps farther away than ${radius} km`;
  return `⚪ **Not shown: ${which}. That is not an all-clear.**\n\n`;
}

/**
 * Country codes for which an empty NOAA answer stays as it is on `auto`: the United States with its territories, and
 * Canada, which has gauges of its own (a lookup that was too slow for the Canada arm can still give `ca` here).
 */
const NOAA_ANSWER_STAYS = new Set([...NWPS_COVERED_COUNTRIES, 'vi', 'gu', 'as', 'mp', 'um', 'ca']);

/** The NOAA answer, and what the flood model says in its place at a point abroad. */
interface NoaaOutcome extends RenderOutcome {
  /**
   * Set only when NOAA answered with no gauge in the radius, not even one that cannot be read, and the point is known
   * to be in another country: the note for the model's answer. A failed lookup or a failed request never sets it.
   */
  noGaugeAbroad?: string;
}

/** Under the model caveat, near the US. The model has no gauge and no flood level, so "no gauge" may not read as calm. */
function noGaugeAbroadNote(radius: number): string {
  return `*Note: NOAA gauges rivers in the United States and Puerto Rico only, and has no gauge within ${radius} km of this point. ` +
    'That is not an all-clear: rivers here may be in flood. This answer comes from the flood model.*';
}

/** How many US gauges `detail="full"` shows. */
const NWPS_FULL_GAUGES = 25;

/**
 * The US path: NWPS gauge observations, flood categories, and crest history.
 * Byte-identical to the pre-global behavior — `radius` and the Search Radius
 * line belong to this path only. Only the whole-list catch sets `failed`: a
 * rejected per-gauge detail or stageflow call never does, because
 * `Promise.allSettled` absorbs it.
 */
async function formatNOAARiverConditions(
  noaaService: NOAAService,
  latitude: number,
  longitude: number,
  args: unknown,
  detail: DetailLevel,
  resolvedCountryCode?: string,
  nominatimService?: NominatimService,
  skipEmptyListLookup?: boolean,
  canadianGaugesNotAsked?: boolean
): Promise<NoaaOutcome> {
  // Validate radius parameter
  let radius = (args as RiverConditionsArgs)?.radius ?? 50; // default 50 km
  if (typeof radius !== 'number' || isNaN(radius) || !isFinite(radius)) {
    radius = 50;
  }
  // Clamp to valid range (1-500 km)
  radius = Math.max(1, Math.min(radius, 500));

  // Get timezone for proper time formatting
  const timezone = zoneNameFromCoords(latitude, longitude);

  let output = `# River Conditions Report\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  output += `**Search Radius:** ${radius} km (${(radius * 0.621371).toFixed(1)} miles)\n\n`;

  let failed = false;
  let noGaugeAbroad: string | undefined;
  try {
    // Calculate bounding box for the search radius
    // 1 degree of latitude ≈ 111 km, 1 degree of longitude varies by latitude
    const latDelta = radius / 111; // Convert radius from km to degrees latitude
    const lonDelta = radius / (111 * Math.cos(latitude * Math.PI / 180)); // Adjust for latitude

    let west = Math.max(-180, longitude - lonDelta);
    let east = Math.min(180, longitude + lonDelta);
    let south = Math.max(-90, latitude - latDelta);
    let north = Math.min(90, latitude + latDelta);

    // A circle is widest away from its centre latitude, so at high latitudes the
    // estimate cuts off its sides. Take the wider edge of the estimate and the box
    // that holds the whole circle. Two boxes mean that the circle crosses 180°,
    // which one request cannot cover: the clamped estimate stays.
    const capBoxes = sphericalCapBoxes(latitude, longitude, radius / KM_PER_ARC_DEGREE);
    if (capBoxes.length === 1) {
      const [cap] = capBoxes;
      west = Math.min(west, cap.minLon);
      east = Math.max(east, cap.maxLon);
      south = Math.min(south, cap.minLat);
      north = Math.max(north, cap.maxLat);
    }

    // Get gauges within bounding box (much more efficient than downloading all gauges)
    const gaugesInBox = await noaaService.getNWPSGaugesInBoundingBox(west, south, east, north);

    // Calculate precise distance to each gauge and filter by radius
    // (bounding box is a square, but we want a circle)
    const gaugesWithDistance = gaugesInBox
      .map(gauge => ({
        gauge,
        distance: calculateDistance(latitude, longitude, gauge.latitude, gauge.longitude)
      }))
      .filter(item => item.distance <= radius)
      .sort((a, b) => a.distance - b.distance); // Sort by nearest first

    // The gauges of the list that cannot be used and are, or may be, in the radius.
    const unusable = (gaugesInBox.unusable ?? []).filter(place =>
      place === null || calculateDistance(latitude, longitude, place.latitude, place.longitude) <= radius
    );
    const unusableLine = formatUnusableGauges(unusable.length, unusable.filter(place => place === null).length, radius);

    if (gaugesWithDistance.length === 0) {
      output += unusableLine;
      const noGauges = unusable.length > 0 ? 'No gauges that can be shown were' : 'No gauges were';
      // Coverage needs both signals: the country set cannot tell a US territory from the
      // mainland (see NWPS_COVERED_COUNTRIES above), and the boxes cannot tell Toronto
      // from Detroit. Outside the boxes the answer is already decided whatever the country
      // says, so the lookup is skipped there entirely — Nominatim is rate-limited to
      // 1 req/sec server-wide (design D2, issue #86). Inside the boxes it stays lazy and
      // local to this branch: the answer only ever chooses between renderings of an
      // empty result.
      //
      // Design D7 discarded `lookupFailed` here on the ground that the `isInUS` fallback
      // "describes a non-event". D7 is reversed (row 238): that fallback is exactly the
      // path that rendered in-coverage advice at Toronto. A failed lookup is an unknown
      // country, and an unknown country backs no coverage claim, so the result is read
      // whole. `skipEmptyListLookup` counts as failed too: the Canada arm's lookup for
      // this point already failed behind a queue, so no second request is made
      // (codex-B2) and that failure decides. A Canada-arm deadline is not a failure: it
      // leaves `skipEmptyListLookup` false, so only this re-ask's outcome decides.
      const inUsBoxes = isInUS(latitude, longitude);
      const lookup = inUsBoxes && !skipEmptyListLookup
        ? await resolveCountryCode(resolvedCountryCode, latitude, longitude, nominatimService)
        : { countryCode: null, lookupFailed: false };
      const { countryCode } = lookup;
      const outsideCoverage = !inUsBoxes
        || (countryCode !== null && !NWPS_COVERED_COUNTRIES.has(countryCode));
      // `inUsBoxes` is redundant while `outsideCoverage` is checked first; it stays as
      // defence in depth so the unconfirmed render can never fire outside the boxes.
      const lookupFailed = inUsBoxes
        && countryCode === null
        && (skipEmptyListLookup === true || lookup.lookupFailed);

      // A saved place can hold any text as its country: only a real code says that the point is abroad.
      const code = countryCode?.trim().toLowerCase() ?? '';
      if (/^[a-z]{2}$/.test(code) && !NOAA_ANSWER_STAYS.has(code) && unusable.length === 0) {
        noGaugeAbroad = noGaugeAbroadNote(radius);
      }

      if (outsideCoverage) {
        // A successful-but-empty NWPS response outside its coverage. "No gauges" here means
        // "this authority does not gauge rivers at this location", which is emphatically not
        // an all-clear — so no ℹ️, and none of the in-coverage advice, which cannot succeed
        // at any radius. The forced source (or the CONUS-box auto route) is honoured as
        // asked: disclose rather than error or silently swap authorities (design D1/D5).
        output += `**NOAA's National Water Prediction Service gauges rivers in the United `;
        output += `States and Puerto Rico only, and this location appears to be outside that `;
        output += `coverage.**\n\n`;
        output += `${noGauges} returned — but that is an absence of coverage, not an `;
        output += `all-clear. Rivers here may be in flood; NWPS simply does not gauge them.\n\n`;
        output += `Use \`source: "openmeteo"\` for Open-Meteo Flood (GloFAS) `;
        output += `modeled river discharge, which is global.\n`;
      } else if (lookupFailed) {
        // Inside the boxes but with no country: the boxes hold Toronto and Vancouver, so
        // NWPS's empty list cannot be read as in-coverage advice (G53). Keep the US reading
        // conditional and name the global source — never "omit source", which on auto
        // re-runs the same failed routing. A disclosure on an answer, not an error (G45).
        output += `**${noGauges} returned within ${radius} km, but this location could not `;
        output += `be confirmed as inside NWPS coverage.**\n\n`;
        output += `The country lookup failed, so the server could not confirm that this point `;
        output += `is in the United States or Puerto Rico, where NOAA's National Water Prediction `;
        output += `Service gauges rivers. An empty answer here is not an all-clear.\n\n`;
        output += `If this location is in the United States, no ${unusable.length > 0 ? 'other ' : ''}NWPS gauge is within ${radius} km, `;
        output += `and a larger \`radius\` may find one.\n\n`;
        output += `Use \`source: "openmeteo"\` for Open-Meteo Flood (GloFAS) `;
        output += `modeled river discharge, which is global.\n`;
      } else {
        // Inside coverage, widening a 50 km radius genuinely can find a gauge, so the
        // advice is actionable here and this output stays byte-identical.
        output += `ℹ️ **No ${unusable.length > 0 ? 'other ' : ''}river gauges found within ${radius} km**\n\n`;
        output += `Try expanding the search radius or choosing a location closer to rivers or streams.\n\n`;
        output += `**Tip:** River gauges are typically located along major rivers and waterways.\n`;
      }
    } else {
      if (canadianGaugesNotAsked) {
        output += `${ECCC_NOT_ASKED_NOAA_LIST_NOTE}\n\n`;
      }
      output += `📊 **Found ${gaugesWithDistance.length} river gauge${gaugesWithDistance.length > 1 ? 's' : ''}**\n\n`;
      output += unusableLine;

      // Show details for nearest gauges. detail="full" lifts the cap to 25 (still
      // capped, not unbounded — see D2 in docs/output-completeness-plan.md); the
      // remainder note stays accurate at every level, including full.
      const maxGaugesToShow = detail === 'full' ? NWPS_FULL_GAUGES : 5;
      const crestCap = detail === 'full' ? 25 : 3;
      const gaugesToShow = gaugesWithDistance.slice(0, maxGaugesToShow);

      // Fetch each shown gauge's stage/flow series for the observed trend (30-min
      // cache in the service) and its per-gauge detail, which is the only endpoint
      // carrying flood-stage thresholds and crests — the bounding-box list response
      // has no `flood` object at all. Both calls go in the same batch so they
      // overlap rather than doubling wall-clock, and they share one rate-limit
      // state: a 429 from either stops asking for both.
      //
      // Nearest-first in small batches; NWPS rate-limits (429s observed live), so
      // stop after the first rate-limit rejection. Thresholds are garnish (D6) — a
      // gauge whose detail call failed renders exactly as it does today: no
      // threshold section, no crest section, and NOAA's own **Flood Category:**
      // line, which comes from the bbox response, intact. No retries: these
      // methods do not route through `makeRequest` and must not gain any.
      const stageflowByLid = new Map<string, NWPSStageFlowResponse>();
      const floodByLid = new Map<string, NWPSGauge['flood']>();
      for (let i = 0; i < gaugesToShow.length; i += TREND_FETCH_BATCH) {
        const batch = gaugesToShow.slice(i, i + TREND_FETCH_BATCH);
        // Each call is settled independently and carries its own lid, so a rejected
        // detail call can never suppress the same gauge's trend, or vice versa. The
        // async wrappers matter: they turn a synchronous throw (a service missing
        // the method) into a rejection this batch swallows, rather than one that
        // escapes into the handler's catch and replaces the whole gauge list with
        // an error block.
        const results = await Promise.allSettled(
          batch.flatMap(({ gauge }) => [
            (async (): Promise<GaugeFetchOutcome> => ({
              kind: 'stageflow',
              lid: gauge.lid,
              stageflow: await noaaService.getNWPSStageFlow(gauge.lid)
            }))(),
            (async (): Promise<GaugeFetchOutcome> => ({
              kind: 'detail',
              lid: gauge.lid,
              detail: await noaaService.getNWPSGauge(gauge.lid)
            }))()
          ])
        );
        let rateLimited = false;
        for (const result of results) {
          if (result.status === 'fulfilled') {
            const outcome = result.value;
            if (outcome.kind === 'stageflow') {
              stageflowByLid.set(outcome.lid, outcome.stageflow);
            } else {
              floodByLid.set(outcome.lid, outcome.detail?.flood);
            }
          } else if (result.reason instanceof RateLimitError) {
            rateLimited = true;
          }
        }
        if (rateLimited) {
          break;
        }
      }

      // One clock for the whole report, read after the last wait: a time can pass while the requests run (G385).
      const now = Date.now();
      output += formatUnshownFloods(gaugesWithDistance, maxGaugesToShow, detail, now);
      for (const { gauge, distance } of gaugesToShow) {
        const stageflow = stageflowByLid.get(gauge.lid);
        // G7 — spread the BBOX gauge and take ONLY `flood` from the detail response.
        // Never `{ ...detail }` and never mutate the gauge in the bbox array. The bbox
        // list and the stage/flow series carry `status.observed`/`status.forecast`,
        // per-refresh state cached on `CacheConfig.ttl.nwpsGaugeStatus` (30 minutes);
        // the detail response carries the same keys but is cached 24h for its
        // thresholds. Importing its status would freeze a reading for a day.
        const enriched: NWPSGauge = { ...gauge, flood: floodByLid.get(gauge.lid) };
        const block = formatGaugeDetails(enriched, distance, timezone, crestCap, stageflow, detail === 'full', now);
        // No ✅ beside a gauge that is missing from the answer: it could be the one in flood.
        output += unusable.length > 0 ? block.replaceAll('✅', '⚪') : block;
      }

      if (gaugesWithDistance.length > maxGaugesToShow) {
        const remaining = gaugesWithDistance.length - maxGaugesToShow;
        const plural = remaining > 1 ? 's' : '';
        if (detail === 'full') {
          output += `\n*Note: ${remaining} additional gauge${plural} found within radius (showing nearest ${maxGaugesToShow})*\n`;
        } else {
          output += `\n*Note: ${remaining} additional gauge${plural} found within radius (showing nearest ${maxGaugesToShow} only — use detail="full" for more)*\n`;
        }
      }
    }
  } catch (error) {
    failed = true;
    output += `❌ **Error retrieving river gauge data**\n\n`;
    output += `Unable to fetch river conditions. This may be due to:\n`;
    output += `- Temporary service unavailability\n`;
    output += `- Network connectivity issues\n`;
    output += `- Location outside NOAA coverage area (US only)\n\n`;
    output += `Error details: ${errorTextForCaller(error)}\n`;
  }

  output += `\n---\n`;
  output += `*Data source: NOAA National Water Prediction Service (NWPS)*\n`;
  output += `*River conditions are updated hourly. Always consult official sources for critical decisions.*\n`;

  return { text: output, failed, noGaugeAbroad };
}

/** Header line naming the authority behind the Great Britain path. */
const EA_SOURCE_LINE =
  '**Source:** Environment Agency real-time river level gauges (observed, 15-minute)';

/**
 * The same line when the level of a borehole, of a station on the tide or the coast, or one marked as tidal
 * is printed: none is given as a river level, and a borehole's can be hourly.
 */
const EA_SOURCE_LINE_WATER_LEVELS = '**Source:** Environment Agency water level observations';

/**
 * How many gauges get their published typical range fetched, regardless of
 * `detail`.
 *
 * Measured parallel fan-out for `/id/stations/{ref}?_view=full` is
 * non-monotonic, with a local worst case at 8 concurrent requests (15.6 s) —
 * not at the top of the sweep. So the bound is 5, and the remaining gauges
 * render without a typical range rather than paying for it.
 *
 * **G8 — this is an enrichment bound and nothing else.** It must never change
 * which gauges are listed, which are counted in the "found N gauges" line, or
 * which are considered. A bound that trims a set used for exclusion is exactly
 * how a defensive limit fabricates an all-clear.
 *
 * Each of these requests runs on its own cap, `EA_STATION_DETAIL_TIMEOUT_MS`
 * (src/services/environmentAgency.ts), so the fan-out costs at most one cap.
 */
const EA_DETAIL_FAN_OUT = 5;

/**
 * The band slot's text for a fan-out gauge whose typical-range lookup
 * **rejected** (timeout, transport, error status, or a 200 body with no usable
 * `items`). Says the range was not
 * retrieved; never reads as "within" or "normal".
 */
const EA_TYPICAL_RANGE_NOT_RETRIEVED =
  "not checked — the Environment Agency's typical range for this gauge could not be retrieved";

/** The `Tidal` line of a river gauge whose shown level is a tidal one. */
const EA_TIDAL_LEVEL_SHOWN =
  'the Environment Agency marks this as a tidal level. It can rise and fall with the tide, so it does not show by itself whether the river is high';

/** The `Tidal` line of a river gauge that shows another level and also has a tidal measure. */
const EA_TIDAL_LEVEL_BESIDE =
  'this station also measures a tidal level, so the level above can rise and fall with the tide';

/** The `Tidal` line of a river gauge with no tidal measure that the Agency classes as `Coastal`. */
const EA_COASTAL_CLASS =
  'the Environment Agency classes this station as coastal, its class for levels at the coast or substantially influenced by tides. ' +
  'The level above may rise and fall with the tide, so it does not show by itself whether the river is high';

/** The `Water body` line of a river gauge whose name is a lake or a reservoir. */
const EA_LAKE_OR_RESERVOIR = 'a lake or reservoir, not a river. It is counted with the river gauges here';

/**
 * Default search radius for the EA path, in km. Deliberately smaller than the
 * NOAA path's 50: the EA network is dense. For 25 km at York the Agency sends
 * a square that holds 80 stations, 68 of them river gauges; 45 of those river
 * gauges are inside the radius (measured live 2026-12-23).
 */
const EA_DEFAULT_RADIUS_KM = 25;

/** The largest radius the EA path searches, in km; a larger one is reduced to it. */
const EA_MAX_RADIUS_KM = 500;

/**
 * What an EA level number is measured *from*, in words, with its own joint: the
 * text starts with a space, or with `, ` after a `clause` when it starts with "above".
 *
 * This is not cosmetic. The EA publishes stage in more than one basis, and 21
 * of the 68 river gauges around York publish theirs only in `mAOD` — metres
 * Above Ordnance Datum, which is a water-surface **elevation above sea level**,
 * not a river depth. Rendering "24.88 ft" for a gauge on the River Foss without
 * saying so invites the reader to conclude the river is twenty-five feet deep.
 * On a safety-critical surface that is the mislabelled-quantity defect this
 * project has produced before, so the basis is always stated beside the number.
 *
 * The published unit alone decides, at every height. By the Agency's reference
 * `mASD` is relative to the local stage datum and `m` has an *unspecified*
 * datum, so no text may name a zero point for `m`. Neither need be a depth:
 * Bugbrooke reads 75.86 in `mASD`, inside its own typical range. The published
 * typical range is in the same basis as the station's own live stage measure,
 * so the comparison stays coherent either way.
 */
function eaLevelBasis(unitName: unknown, clause = false): string {
  const joint = clause ? ', ' : ' ';
  if (unitName === 'mAOD') {
    return `${joint}above Ordnance Datum (a water-surface elevation, not river depth)`;
  }
  if (unitName === 'mASD') {
    return `${joint}above the gauge datum (the gauge's own zero; may not be the water depth)`;
  }
  if (unitName === 'm') {
    return ' (zero point not stated; may not be the water depth)';
  }
  // `---` or no unit: a level in any other unit is never chosen (`selectStageMeasure`).
  return ' (unit and zero point not stated; read here as metres; may not be the water depth)';
}

/**
 * Under the model caveat, when the country lookup failed inside the Great Britain box. The box also
 * holds land that the Agency does not cover, so the reader is told how to ask it, and nothing is claimed.
 */
const EA_GAUGES_NOT_READ_NOTE =
  '*Note: the country lookup failed, so no measured river gauge was read for this point. ' +
  'For a place in England, call again with `source: "ea"` to read the Environment Agency\'s gauges.*';

/** How to ask for the Canadian gauges. The box also holds the northern United States, so nothing is claimed (G53). */
const ECCC_ASK_AGAIN =
  'For a place in Canada, call again with `source: "eccc"` to read the gauges of Environment and Climate Change Canada.*';

/** Under the model caveat, when the Canada arm's country lookup failed or was too slow. */
const ECCC_NOT_ASKED_MODEL_NOTE =
  `*Note: the country lookup gave no answer, so no measured river gauge was read for this point. ${ECCC_ASK_AGAIN}`;

/** The same above a list of NOAA gauges, at Toronto and at Detroit alike: the server cannot tell them apart then. */
const ECCC_NOT_ASKED_NOAA_LIST_NOTE =
  `*Note: the country lookup gave no answer, so this list has NOAA gauges only. ${ECCC_ASK_AGAIN}`;

/** When a level was observed. An unknown age is said as such, so a time ahead of the clock never reads as current. */
function eaObservedWhen(ageMinutes: number | null): string {
  return ageMinutes === null
    ? 'at an unknown time (the time that the Environment Agency gives is ahead of the clock)'
    : formatObservationAge(ageMinutes);
}

/**
 * The sentence for an empty circle when the Agency sent a river gauge from a
 * corner of its square, with a leading space; empty when it sent none. It never
 * says "nearest": a gauge just outside the circle can be missing from the square
 * while one in a corner is sent, so another may be nearer.
 * No figure when the rounded one would not be above the radius, so the text
 * never says "outside the radius, 25.0 km away" for a 25 km search.
 */
function eaNearestOutsideSentence(
  nearestOutsideKm: number | undefined,
  radiusKm: number,
  noun = 'river gauge'
): string {
  if (nearestOutsideKm === undefined) {
    return '';
  }
  if (displayValue(nearestOutsideKm, 1) <= radiusKm) {
    return ` A ${noun} was found just outside the radius.`;
  }
  return (
    ` A ${noun} was found outside the radius, ` +
    `${nearestOutsideKm.toFixed(1)} km (${(nearestOutsideKm * 0.621371).toFixed(1)} mi) away; another may be nearer.`
  );
}

/**
 * The sentence that names the nearest station, of those not listed, with no river name and no tidal
 * measure. Where it is, and nothing about its level: it has none that may be shown.
 * `ofThese` is for a count that the text before it limits to a part of the area, so that "the nearest"
 * never speaks for the stations that were left out.
 */
function eaNearestUnnamedSentence(
  { total, tidal }: EAUnnamedStations,
  { name, distanceKm, groundwater }: NonNullable<EAUnnamedStations['nearestOther']>,
  { ofThese = false }: { ofThese?: boolean } = {}
): string {
  const what = groundwater ? `${name} (a groundwater station)` : name;
  const one = total - tidal === 1;
  if (distanceKm === undefined) {
    const subject = one ? (tidal > 0 ? 'The other one' : 'It') : tidal > 0 ? 'One of the others' : ofThese ? 'One of these' : 'One of them';
    return `${subject} is ${what}, whose position is not known.`;
  }
  const subject = one ? (tidal > 0 ? 'The other one' : 'It') : tidal > 0 ? 'The nearest of the others' : ofThese ? 'The nearest of these' : 'The nearest';
  return `${subject} is ${what}, ${distanceKm.toFixed(1)} km (${(distanceKm * 0.621371).toFixed(1)} mi) away.`;
}

/** Why a station with no river name is not listed; `count` is the number that the sentence before it gives. */
function eaNoStageReadingSentence(count: number): string {
  return `This tool found no current stage reading for ${count > 1 ? 'them' : 'it'} that it can show.`;
}

/** Add a paragraph after exactly one blank line: a gauge block ends with one, a note does not. */
function appendParagraph(output: string, paragraph: string): string {
  return `${output}${output.endsWith('\n\n') ? '' : '\n'}${paragraph}\n`;
}

/** Whether the Agency lists the station of a level under the tide, a sea or a coast. */
function isTideOrCoast({ listedUnder }: EAUnnamedLevel): boolean {
  return listedUnder !== undefined;
}

/** Whether a listed level is a borehole's. Of the other stations only a borehole is listed by a `Groundwater` measure. */
function isGroundwaterLevel(entry: EAUnnamedLevel): boolean {
  return !isTideOrCoast(entry) && entry.selected.qualifier === EA_GROUNDWATER_QUALIFIER;
}

/** Whether a listed level is one that the Agency marks as tidal, at a station with no name in the river field. */
function isMarkedTidal(entry: EAUnnamedLevel): boolean {
  return !isTideOrCoast(entry) && entry.selected.qualifier === EA_TIDAL_LEVEL_QUALIFIER;
}

/** Where a station with no river name is, in both units. */
function eaStationPlace(distanceKm: number | undefined): string {
  return distanceKm === undefined
    ? 'position not known'
    : `${distanceKm.toFixed(1)} km (${(distanceKm * 0.621371).toFixed(1)} mi) away`;
}

/**
 * One station with no river name and its level. The line must be true when it is read alone, so it
 * says itself that the water is not known, that a borehole's level is not a river level, or under which
 * name of the tide or a coast the Agency lists the station, and it carries no range, band or word of
 * comparison. That name does not prove salt water, so the line never says what the water is. The mark
 * `Tidal Level` does not prove a tide either, so a station with no such name reads "marked as tidal".
 * The name and the number come after our own words (G203).
 */
function eaUnnamedStationLine(
  entry: EAUnnamedLevel,
  prefs: UnitPreferences
): string {
  const { station, distanceKm, selected, unusableFirst, listedUnder } = entry;
  const number = singleLineText(station.notation) ?? singleLineText(station.stationReference);
  const groundwater = isGroundwaterLevel(entry);
  const quantity = groundwater
    ? 'Groundwater level'
    : selected.qualifier === EA_TIDAL_LEVEL_QUALIFIER
      ? listedUnder === undefined
        ? 'Level marked as tidal'
        : 'Tidal level'
      : selected.qualifier === 'Downstream Stage'
        ? 'Water level downstream of the structure'
        : 'Water level';
  const water =
    listedUnder !== undefined
      ? `listed under "${listedUnder}" and not under a river`
      : groundwater
        ? 'not a river level'
        : 'water body not stated';
  return (
    `- **Station${number === undefined ? '' : ` ${number}`}:** ${stationOwnName(station)}, ${eaStationPlace(distanceKm)}. ` +
    `${quantity} ${formatStageLevel(selected.value, prefs).formatted}${eaLevelBasis(selected.unitName)}, ` +
    `${water}, observed ${eaObservedWhen(selected.ageMinutes)}.` +
    // Only a tide or coast station keeps the measures in other units, so only there can the unit be the reason.
    (unusableFirst
      ? ' A reading that this tool would use first is not shown, because its ' +
        `${listedUnder === undefined ? 'date or value' : 'date, value or unit'} cannot be right.`
      : '')
  );
}

/** Most stations of one kind that the section for stations with no river name prints or names. */
function unnamedLimit(detail: DetailLevel): number {
  return detail === 'full' ? 25 : 5;
}

/**
 * The stations with no river name whose lines the answer prints, in the order of `listed`. The stations on
 * the tide or the coast, those with a level marked as tidal and the others each have the whole limit, so no
 * kind pushes another out.
 */
function printedUnnamed(listed: readonly EAUnnamedLevel[], detail: DetailLevel): readonly EAUnnamedLevel[] {
  const limit = unnamedLimit(detail);
  const printed = new Set([
    ...listed.filter(isTideOrCoast).slice(0, limit),
    ...listed.filter(isMarkedTidal).slice(0, limit),
    ...listed.filter((entry) => !isTideOrCoast(entry) && !isMarkedTidal(entry)).slice(0, limit)
  ]);
  return listed.filter((entry) => printed.has(entry));
}

/**
 * The first words of the section: what a level in it can be, and where the stations are, by the kinds
 * that are printed. With only stations on the tide or the coast nothing is said about other ones. With only
 * those and levels marked as tidal, nothing is said about pumping stations and the like.
 */
function eaUnnamedOpening(printed: readonly EAUnnamedLevel[], besideNamed: boolean): string {
  if (printed.every(isTideOrCoast)) {
    return (
      'Stations on the tide or the coast are identified separately. No level here is given as a river level. ' +
      (besideNamed ? 'One can stand beside a gauge listed above and measure from a different zero. ' : '')
    );
  }
  const marked = printed.some(isMarkedTidal) ? 'A level marked as tidal can rise and fall with the tide. ' : '';
  const others = printed.some((entry) => !isTideOrCoast(entry) && !isMarkedTidal(entry));
  const places = others
    ? 'Some are at pumping stations, ' +
      `boreholes, reservoirs or the coast${besideNamed ? ', and one can stand beside a gauge listed above and measure from a different zero' : ''}. ${marked}`
    : `${besideNamed ? 'One can stand beside a gauge listed above and measure from a different zero. ' : ''}${marked}`;
  const groundwater = printed.some(isGroundwaterLevel);
  const tideOrCoast = printed.some(isTideOrCoast);
  if (!groundwater && !tideOrCoast) {
    return (
      'The Environment Agency gives no river name for these stations, so this tool cannot say which water ' +
      `each one measures, and no level here is given as a river level. ${places}`
    );
  }
  const apart = !tideOrCoast
    ? 'Groundwater levels'
    : groundwater
      ? 'Groundwater levels and stations on the tide or the coast'
      : 'Stations on the tide or the coast';
  return (
    `${apart} are identified separately. For other stations the water body is not stated. ` +
    `No level here is given as a river level. ${places}`
  );
}

/**
 * The note that names the stations on the tide or the coast with no level to show, so that none of them
 * leaves the answer without a word. A reading that was sent and cannot be right is stated on its station (G4).
 * `stations` is the full set, nearest first.
 */
function eaTideOrCoastWithoutLevelNote(stations: readonly EATideOrCoastWithoutLevel[], radius: number, detail: DetailLevel): string {
  const named = stations.slice(0, unnamedLimit(detail));
  const more = stations.length - named.length;
  return (
    `*Note: ${stations.length} station${stations.length > 1 ? 's' : ''} on the tide or the coast within ${radius} km ` +
    `${stations.length > 1 ? 'have' : 'has'} no current level that this tool can show: ` +
    named
      .map(
        ({ station, distanceKm, unusableReading }) =>
          `${stationOwnName(station)}, ${eaStationPlace(distanceKm)}` +
          (unusableReading
            ? ' (the Environment Agency sent a reading for this station, but its date, value or unit cannot be right)'
            : '')
      )
      .join('; ') +
    `${more > 0 ? `; and ${more} more` : ''}. This does not mean that the level is normal.*`
  );
}

/**
 * The words before a count that leaves out the stations on the tide or the coast in the note that follows
 * it; empty when there are none, so that every other answer keeps its text.
 */
function eaApartFromTideOrCoast(count: number): string {
  return count > 0 ? `Apart from the station${count > 1 ? 's' : ''} on the tide or the coast in the note below, ` : '';
}

/**
 * The section for the level stations with no river name, and the notes about those it does not show.
 * Appends nothing when there is nothing to say. Used beside named gauges and without them, so the
 * safety text has one copy.
 *
 * G8: `listed`, `unnamed` and `tideOrCoastWithoutLevel` are full sets. Only the station lines and the
 * names in a note are limited.
 */
function appendUnnamedStations(
  output: string,
  listed: readonly EAUnnamedLevel[],
  unnamed: EAUnnamedStations,
  options: {
    radius: number;
    detail: DetailLevel;
    prefs: UnitPreferences;
    besideNamed: boolean;
    readingsCut: boolean;
    tideOrCoastWithoutLevel: readonly EATideOrCoastWithoutLevel[];
  }
): string {
  const { radius, detail, prefs, besideNamed, readingsCut, tideOrCoastWithoutLevel } = options;
  const printed = printedUnnamed(listed, detail);

  if (listed.length > 0) {
    output = appendParagraph(output, '## Level stations with no river name');
    output = appendParagraph(
      output,
      eaUnnamedOpening(printed, besideNamed) +
        'No level here is compared with a typical range, so none of them shows whether there is a flood.'
    );
    output = appendParagraph(
      output,
      printed.map((entry) => eaUnnamedStationLine(entry, prefs)).join('\n')
    );
  }

  if (listed.length > printed.length) {
    const remaining = listed.length - printed.length;
    const limit = unnamedLimit(detail);
    // With a tide or coast station, or a level marked as tidal, each limit is named. "Up to" is true for every mix:
    // a kind can have fewer, or none.
    const kinds = [
      ...(listed.some(isTideOrCoast) ? [`up to ${limit} tide and coast stations`] : []),
      ...(listed.some(isMarkedTidal) ? [`up to ${limit} stations with a level marked as tidal`] : [])
    ];
    const shown = kinds.length > 0
      ? `${kinds.join(', ')} and up to ${limit} others, the nearest of each${detail === 'full' ? '' : ','}`
      : `nearest ${printed.length}`;
    output = appendParagraph(
      output,
      `*Note: ${remaining} additional level station${remaining > 1 ? 's' : ''} with no river name found within radius ` +
        `(showing ${shown}${detail === 'full' ? '' : ' only — use detail="full" for more'})*`
    );
  }

  // Without a named or a listed station there is nothing to be "more" than: the caller states the count.
  if (unnamed.nearestOther && (besideNamed || listed.length > 0)) {
    const { total, tidal } = unnamed;
    const apart = tideOrCoastWithoutLevel.length;
    output = appendParagraph(
      output,
      `*Note: ${eaApartFromTideOrCoast(apart)}${total} more level station${total > 1 ? 's' : ''} within ${radius} km ` +
        (total > 1 ? 'have no river name and are not listed' : 'has no river name and is not listed') +
        `${tidal > 0 ? `, ${tidal} of them marked as tidal` : ''}. ` +
        `${eaNearestUnnamedSentence(unnamed, unnamed.nearestOther, { ofThese: apart > 0 })} ${eaNoStageReadingSentence(total)}*`
    );
  }
  if (tideOrCoastWithoutLevel.length > 0) {
    output = appendParagraph(output, eaTideOrCoastWithoutLevelNote(tideOrCoastWithoutLevel, radius, detail));
  }
  if (readingsCut && (unnamed.nearestOther || tideOrCoastWithoutLevel.length > 0)) {
    output = appendParagraph(
      output,
      '*Note: the Environment Agency sent more readings than this server reads, so a level station that ' +
        'is not listed may report a level.*'
    );
  }
  return output;
}

/**
 * The Great Britain path: Environment Agency gauge observations.
 *
 * **Contract, not garnish.** A failed EA fetch propagates rather than
 * degrading to an empty gauge list, because an empty gauge list reads as "no
 * flooding here". This function therefore does not wrap the fetch in a
 * catch-all that returns a successful-looking empty render.
 *
 * The coverage claim this renders is **the EA river-gauge network**, and it is
 * made true by construction by the `riverName` filter, not by any geographic
 * box. Level stations with no river name are shown apart, after the river
 * gauges: never counted as one, and never with a level that reads as a river
 * level (`appendUnnamedStations`). A station that names a river (`stationRiverName`;
 * a borehole's `Groundwater Level`, `Tide`, a sea and a coast are no river) is a river
 * gauge wherever it sits — Sprouston on the Tweed is in Scotland and is
 * correctly included; the two at Leith have no river name, so they are no river
 * gauges and their levels, marked as tidal, are listed apart (G53). A river gauge with a tidal measure stays one, and its block says so.
 */
async function formatEARiverConditions(
  eaService: EnvironmentAgencyService | undefined,
  latitude: number,
  longitude: number,
  args: unknown,
  detail: DetailLevel
): Promise<string> {
  // A missing service is a wiring fault, not an empty result. Reporting "no
  // gauges" here would be the fabricated all-clear this whole path is built to
  // avoid, so it is a contract failure with a message that names the cause.
  if (!eaService) {
    throw new Error(
      'Environment Agency river gauge data is unavailable: the service is not configured'
    );
  }

  let radius = (args as RiverConditionsArgs)?.radius ?? EA_DEFAULT_RADIUS_KM;
  if (typeof radius !== 'number' || isNaN(radius) || !isFinite(radius)) {
    radius = EA_DEFAULT_RADIUS_KM;
  }
  radius = Math.max(1, Math.min(radius, EA_MAX_RADIUS_KM));

  const prefs = resolveUnitPreferences(args as UnitArgs);

  let output = `# River Conditions Report\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  output += `**Search Radius:** ${radius} km (${(radius * 0.621371).toFixed(1)} miles)\n`;

  // Both fetches propagate on failure — see the contract note above.
  const [stationsResult, readingsResult] = await Promise.all([
    eaService.getStationsNear(latitude, longitude, radius),
    eaService.getLatestLevelReadings()
  ]);

  if (stationsResult.truncated) {
    // G8 — an incomplete list names no gauge and gives no count, and it is never "none".
    output += `${EA_SOURCE_LINE}\n\n`;
    output += `**The Environment Agency returned more stations than this server reads, so this report `;
    output += `cannot name the nearest river gauges or count them.**\n\n`;
    output += `River gauges may be present within ${radius} km. That is not an all-clear: rivers here may `;
    output += `be in flood. Try a smaller \`radius\`, or use \`source: "openmeteo"\` for Open-Meteo `;
    output += `Flood (GloFAS) modeled river discharge, which is global.\n`;
    output += `\n---\n`;
    output += `*${EA_ATTRIBUTION}*\n`;
    return output;
  }

  // G6 — the list is cached unfiltered; both filters run here, at read time, on
  // every return. The Agency answers for a square, so the radius comes first and
  // everything below, every count included, reads `selection` and never the list
  // as sent. The river filter then establishes the coverage claim.
  const selection = selectStationsWithinRadius(stationsResult.stations, latitude, longitude, radius);

  // One clock for the whole answer: two could disagree at a limit.
  const now = new Date();
  const { readings } = readingsResult;
  const withReadings = selection.stations
    .filter(({ station }) => filterStationsWithRiverName([station]).length > 0)
    .map(({ station, distanceKm }) => ({
      station,
      selected: selectStageMeasure(station, readings, now),
      unusableFirst: hasUnusableFirstReading(station, readings, now),
      distance: distanceKm
    }))
    .sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));

  const { listed, notListed, tideOrCoastWithoutLevel } = splitUnnamedStations(selection.stations, readings, now);
  const waterLevels = printedUnnamed(listed, detail).some(
    (entry) => isGroundwaterLevel(entry) || isTideOrCoast(entry) || isMarkedTidal(entry)
  );
  output += `${waterLevels ? EA_SOURCE_LINE_WATER_LEVELS : EA_SOURCE_LINE}\n\n`;
  const unnamed = summarizeUnnamedStations(notListed);
  const unnamedOptions = {
    radius,
    detail,
    prefs,
    besideNamed: withReadings.length > 0,
    readingsCut: readingsResult.truncated,
    tideOrCoastWithoutLevel
  };

  if (withReadings.length === 0) {
    // Five different answers with no river gauge, told apart by the DATA rather
    // than by any geographic box — the box routes and must never decide a rendered
    // claim (G53). Zero stations inside the radius means the network does not reach
    // here; stations with no name at all that all have a tidal measure, and none with a
    // level to show, means it reaches here but publishes no river gauge; a station listed under the tide or a
    // coast proves nothing about the water (Totnes is on the River Dart), so with one
    // of those nothing may say that there is no river gauging; any other station may well be on a river, and the
    // Agency just gives no river name for it, so nothing here may say that there
    // is no gauge. Such a station is listed when it has a level to show, and that
    // is asked first: beside a listed station the others may all be tidal. Those
    // are different statements and a reader can act on the difference. In each, a
    // river gauge the Agency sent from outside the radius is stated, so the reader
    // knows that a larger radius finds one.
    //
    // G47 — a zero here is a real zero, not a throttled one: this service
    // throws on any non-2xx and on a 200 body with no usable list, and both
    // propagate, so neither a rate limit nor a maintenance page can arrive at
    // this branch looking like an empty result.
    const nearestOutside = eaNearestOutsideSentence(
      selection.nearestRiverGaugeOutsideKm,
      radius,
      listed.length > 0 || unnamed.nearestOther || tideOrCoastWithoutLevel.length > 0 ? 'station with a river name' : undefined
    );
    const tidalCount = selection.stations.length;
    // At the limit a larger radius cannot be asked for, so the advice is left out.
    const advice = radius < EA_MAX_RADIUS_KM ? 'Try a larger `radius`, or use' : 'Use';
    const notAllClear =
      `This is not an all-clear: rivers here may be in flood.${nearestOutside} ${advice} ` +
      `\`source: "openmeteo"\` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.`;
    if (listed.length > 0) {
      output += `**No gauge with a river name was found within ${radius} km, but ${listed.length} level `;
      output += `${listed.length > 1 ? 'stations without one report' : 'station without one reports'} a level.**\n`;
      output = appendUnnamedStations(output, listed, unnamed, unnamedOptions);
      output = appendParagraph(output, notAllClear);
    } else if (unnamed.nearestOther) {
      const { total, tidal } = unnamed;
      const many = total > 1;
      // `unnamed` leaves out the stations on the tide or the coast that the note names. With one of those
      // here, its count and its "nearest" are not the area's, so the words say which stations they are for.
      const apart = tideOrCoastWithoutLevel.length;
      if (apart > 0) {
        output += `**No gauge with a river name was found within ${radius} km.**\n\n`;
        output += eaApartFromTideOrCoast(apart);
      } else {
        output += `**The Environment Agency has ${many ? 'level stations' : 'a level station'} within ${radius} km, `;
        output += `but gives no river name for ${many ? 'them' : 'it'}.**\n\n`;
      }
      output += many
        ? `${total} level stations were found, ${tidal > 0 ? tidal : 'none'} of them marked as tidal. `
        : `1 level station was found, and it is not marked as tidal. `;
      output += `${eaNearestUnnamedSentence(unnamed, unnamed.nearestOther, { ofThese: apart > 0 })} ${eaNoStageReadingSentence(total)}\n`;
      output = appendUnnamedStations(output, listed, unnamed, unnamedOptions);
      output = appendParagraph(output, notAllClear);
    } else if (tideOrCoastWithoutLevel.length > 0) {
      // The rest of the stations, if any, have no name in the river field and a tidal measure.
      const { total } = unnamed;
      output += `**No gauge with a river name was found within ${radius} km.**\n\n`;
      if (total > 0) {
        output += `The Environment Agency has ${total} level station${total > 1 ? 's' : ''} here that it marks as tidal and `;
        output += `does not list under the name of any water.\n\n`;
      }
      output += `${notAllClear}\n`;
      output = appendUnnamedStations(output, listed, unnamed, unnamedOptions);
    } else if (tidalCount === 0) {
      output += `**No Environment Agency monitoring stations were found within ${radius} km.**\n\n`;
      output += `That is an absence of coverage, not an all-clear. Rivers here may be in `;
      output += `flood; the Environment Agency simply does not monitor them at this `;
      output += `location.${nearestOutside}\n\n`;
      output += `${advice} \`source: "openmeteo"\` for Open-Meteo `;
      output += `Flood (GloFAS) modeled river discharge, which is global.\n`;
    } else {
      output += `**No Environment Agency river gauges were found within ${radius} km.**\n\n`;
      output += `${tidalCount} Environment Agency monitoring `;
      output += `station${tidalCount > 1 ? 's were' : ' was'} found nearby, but `;
      output += `${tidalCount > 1 ? 'none of them publish' : 'it does not publish'} `;
      output += `a river name — they are tidal or coastal gauges, which this tool does not `;
      output += `report as river levels.\n\n`;
      output += `That is an absence of river gauging, not an all-clear.${nearestOutside} ${advice} `;
      output += `\`source: "openmeteo"\` for Open-Meteo Flood (GloFAS) `;
      output += `modeled river discharge, which is global.\n`;
    }
    output += `\n---\n`;
    output += `*${EA_ATTRIBUTION}*\n`;
    if (listed.length > 0) {
      output += `*These are observed levels, not a forecast, and they do not show whether there is a flood. `;
      output += `Always consult official flood warnings for critical decisions.*\n`;
    }
    return output;
  }

  const maxGaugesToShow = detail === 'full' ? 25 : 5;
  const gaugesToShow = withReadings.slice(0, maxGaugesToShow);

  // G8 — the count is derived from the full filtered set, never from the
  // display slice or the enrichment slice. A cap that changed the reported
  // number would be a defensive limit quietly rewriting what the reader is
  // told.
  output += `📊 **Found ${withReadings.length} river gauge${withReadings.length > 1 ? 's' : ''}**\n\n`;

  // Only here: with no gauge inside the radius the service refuses a list with a dropped entry.
  const unreadable = stationsResult.unreadable ?? 0;
  if (unreadable > 0) {
    output += `*Note: ${unreadable} ${unreadable > 1 ? 'entries' : 'entry'} in the Environment Agency's list could `;
    output += `not be read, so a nearer river gauge may be missing here.*\n\n`;
  }

  if (listed.length > 0) {
    // The nearest station can be in the second list, so the reader is told here, above the gauges.
    const one = listed.length === 1;
    const [{ distanceKm }] = listed;
    output += `Also ${listed.length} level station${one ? '' : 's'} with no river name that report${one ? 's' : ''} a level, `;
    output += `listed below the river gauges.`;
    if (distanceKm !== undefined) {
      output += ` ${one ? 'It' : 'The nearest'} is ${distanceKm.toFixed(1)} km (${(distanceKm * 0.621371).toFixed(1)} mi) away.`;
    }
    output += `\n\n`;
  }

  // The typical range is GARNISH inside a contract. It is fetched for at most
  // EA_DETAIL_FAN_OUT of the *displayed* gauges, in parallel, with no retries,
  // each on its own capped request (EA_STATION_DETAIL_TIMEOUT_MS in
  // environmentAgency.ts), and it never fails the request. A **rejected** fetch
  // is stated on that gauge ("not checked — … could not be retrieved"), so a
  // failure never reads as "nothing to compare". The same answer says whether the
  // Agency classes the station as coastal. A `null` answer (no range published, and
  // not coastal) and a non-comparable measure stay silent, so silence still
  // means "none published" or "not comparable". Every gauge is still listed
  // and still counted.
  const enrichTargets = gaugesToShow.slice(0, EA_DETAIL_FAN_OUT);
  const thresholdsByRef = new Map<string, EAStationThresholds>();
  // Refs whose detail fetch rejected on this call. Per call, filled inside the
  // Promise.all callbacks; read only after it settles (G20). No log here: the
  // service already logged the failed or refused answer.
  const detailFailedRefs = new Set<string>();
  await Promise.all(
    enrichTargets.map(async ({ station }) => {
      const ref = station.notation ?? station.stationReference;
      if (!ref) {
        return;
      }
      try {
        const thresholds = await eaService.getStationDetail(ref);
        if (thresholds) {
          thresholdsByRef.set(ref, thresholds);
        }
      } catch {
        // Garnish: degrade to no range for this gauge, without retrying. The
        // level itself is already in hand; the render states the failure.
        detailFailedRefs.add(ref);
      }
    })
  );

  for (const { station, selected, unusableFirst, distance } of gaugesToShow) {
    const riverName = stationRiverName(station);
    const label = stationPlaceName(station);
    output += `### ${riverName}${label && label !== riverName ? ` — ${label}` : ''}\n`;
    if (distance !== undefined) {
      // Both units unconditionally, matching the NWPS gauge block below.
      output += `- **Distance:** ${distance.toFixed(1)} km (${(distance * 0.621371).toFixed(1)} mi)\n`;
    }
    if (isLakeOrReservoir(station)) {
      output += `- **Water body:** ${EA_LAKE_OR_RESERVOIR}\n`;
    }

    if (!selected) {
      // Honest absence: the station exists and is a river gauge, but there is no
      // level to show. A reading that was sent and cannot be right is not "not
      // reported" (G4). Never a value, and never anything that could read as
      // "the river is fine".
      output += unusableFirst
        ? `- **Level:** not shown. The Environment Agency sent a reading for this gauge, but its date, value or ` +
          `unit cannot be right. This does not mean that the level is normal.\n`
        : `- **Level:** not currently reported by this gauge\n`;
      output += `\n`;
      continue;
    }

    const level = formatStageLevel(selected.value, prefs);
    const downstream = selected.qualifier === 'Downstream Stage';
    output += `- **Level:** ${level.formatted}${downstream ? ', downstream of the structure' : ''}`;
    output += `${eaLevelBasis(selected.unitName, downstream)}\n`;
    output += `- **Observed:** ${eaObservedWhen(selected.ageMinutes)}\n`;
    const ref = station.notation ?? station.stationReference;
    const thresholds = ref ? thresholdsByRef.get(ref) : undefined;
    const tidal = hasTidalMeasure(station);
    // Known only for the gauges whose detail was fetched, and those are the only ones ever compared.
    const coastal = !tidal && thresholds?.coastal === true;
    if (tidal) {
      output += `- **Tidal:** ${isTidalQualifier(selected.qualifier) ? EA_TIDAL_LEVEL_SHOWN : EA_TIDAL_LEVEL_BESIDE}\n`;
    } else if (coastal) {
      output += `- **Tidal:** ${EA_COASTAL_CLASS}\n`;
    }
    if (unusableFirst) {
      output += `- **Not shown:** a reading that this tool would use first, because its date, value or unit cannot be right\n`;
    }

    // The range belongs to a current reading in the unit of the station's usual Stage
    // measure. A level with an unknown time may not be current, and one that took the
    // place of a reading that is left out can have another zero point. A level at a
    // station that also measures the tide can move with it, a Stage included, so
    // "within the range" would say nothing about the river (Keadby on the Trent
    // publishes such a range). The same holds at a station that the Agency classes as
    // coastal. None of these is set beside the range.
    const comparable = selected.ageMinutes !== null && !unusableFirst && !tidal && !coastal;

    // Banded in display space with the same prefs used to print the level
    // above, so the words and the figures cannot disagree at a rounding edge.
    // A position report against the published range — never a flood category;
    // the EA publishes no action/minor/moderate/major equivalent on this API
    // and `typicalRangeHigh` is not a flood threshold.
    const band = comparable && thresholds ? bandRiverLevel(selected, thresholds, prefs) : null;

    // **The range is printed only when it is comparable to the level above it.**
    // `bandRiverLevel` refuses a measure whose qualifier is not `Stage`, because
    // `stageScale` belongs to the station's Stage measure — and some stations
    // carry a `riverName` while publishing only a `Tidal Level` measure (the
    // River Tweed at Berwick is one, live). Printing the range anyway and
    // merely withholding our own verdict would be worse than useless: the two
    // numbers sit adjacent and the reader makes the unsafe comparison instead
    // of us. So when there is no band, there is no range either.
    if (band && thresholds) {
      const low =
        thresholds.typicalRangeLow === undefined
          ? undefined
          : formatStageLevel(thresholds.typicalRangeLow, prefs);
      const high =
        thresholds.typicalRangeHigh === undefined
          ? undefined
          : formatStageLevel(thresholds.typicalRangeHigh, prefs);
      if (low && high) {
        output += `- **Typical range:** ${low.formatted} to ${high.formatted}\n`;
      } else if (high) {
        output += `- **Typical range:** up to ${high.formatted}\n`;
      } else if (low) {
        output += `- **Typical range:** from ${low.formatted}\n`;
      }
      output += `- **Against typical range:** ${band.description}\n`;
      output += highestOnRecordLine(selected, thresholds, prefs, localDateOf(new Date(), 'Europe/London'));
    } else if (comparable && !thresholds && ref && detailFailedRefs.has(ref) && selected.qualifier === 'Stage') {
      // The lookup failed for a gauge whose level would have been compared
      // (`bandRiverLevel` compares only a `Stage` measure). Say so in the
      // band's slot, so "could not check" never looks like "nothing to check".
      output += `- **Against typical range:** ${EA_TYPICAL_RANGE_NOT_RETRIEVED}\n`;
    }
    output += `\n`;
  }

  if (gaugesToShow.length > EA_DETAIL_FAN_OUT) {
    // Say plainly why some gauges carry a range and others do not, so a
    // missing range reads as "not fetched" rather than "none published".
    const without = gaugesToShow.length - EA_DETAIL_FAN_OUT;
    output += `*Note: typical ranges were fetched for the nearest ${EA_DETAIL_FAN_OUT} gauges only; `;
    output += `the other ${without} are listed without one.*\n`;
  }

  if (withReadings.length > maxGaugesToShow) {
    const remaining = withReadings.length - maxGaugesToShow;
    const plural = remaining > 1 ? 's' : '';
    if (detail === 'full') {
      output += `*Note: ${remaining} additional gauge${plural} found within radius (showing nearest ${maxGaugesToShow})*\n`;
    } else {
      output += `*Note: ${remaining} additional gauge${plural} found within radius (showing nearest ${maxGaugesToShow} only — use detail="full" for more)*\n`;
    }
  }

  output = appendUnnamedStations(output, listed, unnamed, unnamedOptions);

  if (readingsResult.truncated) {
    // The station list is complete here; only a level can be missing.
    output += `\n*Note: the Environment Agency sent more readings than this server reads, so a gauge `;
    output += `listed without a level may have one.*\n`;
  }

  output += `\n---\n`;
  output += `*${EA_ATTRIBUTION}*\n`;
  // The flood-monitoring API publishes observations only — no forecast. Say so,
  // rather than letting the absence of a forecast section imply one was checked.
  output += `*These are observed levels, not a forecast. The Environment Agency publishes `;
  output += `no flood-stage categories on this API, so the typical range is a normal-conditions `;
  output += `reference and not a flood threshold. Always consult official flood warnings for `;
  output += `critical decisions.*\n`;

  return output;
}

/** Header line naming the authority behind the Canada path (S9). */
const ECCC_SOURCE_LINE =
  '**Source:** Environment and Climate Change Canada real-time hydrometric data (observed, 5-minute)';

/**
 * The attribution the ECCC Data Server End-use Licence requires, quoted
 * exactly. A licence-mandated string is not ours to reword; copy it.
 */
const ECCC_ATTRIBUTION =
  'Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada.';

/**
 * What the network holds (R3). ECCC's real-time hydrometric stations include
 * lake and coastal stations, and a few sit outside Canada, so the copy names
 * the network rather than claiming "river gauges in Canada only". It still
 * states where the network is, so a forced `eccc` search outside Canada reads
 * as out of coverage (T7). A fixed sentence, never derived from a box (G53).
 */
const ECCC_NETWORK_SENTENCE =
  'This search uses the ECCC hydrometric network: river, lake and coastal stations in Canada, plus a few near its border.';

/**
 * The design's sentence: readings only, no flood bands (design § 4). The datum
 * clause keeps a geodetic-datum level (e.g. 730 ft on the Red River) from
 * reading as a depth (T7).
 */
const ECCC_UNBANDED_SENTENCE =
  'ECCC publishes readings, not flood thresholds: these levels are not banded. ' +
  'Each level is a height above that station\'s own reference datum (at some stations an elevation ' +
  'above sea level), not a water depth. ' +
  'Check your provincial river forecast centre for flood status.';

/**
 * The Canada path: ECCC real-time hydrometric observations (level and
 * discharge), unbanded.
 *
 * **Contract, not garnish.** Both service calls propagate on failure, and a
 * missing service throws, so a failed fetch is never rendered as "no station"
 * (G4). The dispatch catch sets `isError: true`. A reading that cannot be read
 * beside one that can is no failure of the call: its station keeps its block,
 * which says so, and a line above the blocks counts them.
 *
 * **The empty text is decided by the data, never by a box (G53).** Zero
 * stations in radius from a complete list is one sentence, true both inside
 * Canada and for a forced `eccc` anywhere else. An incomplete national list is
 * a different answer, whatever the radius: it names no station and gives no
 * count, because a partial list cannot say which stations are nearest, how
 * many there are, or that there is none (G8).
 *
 * **Rows that could not be read are always stated.** When the list held any, one
 * line above the answer says how many, with or without a station in range, and
 * the empty text claims only the rows that could be read.
 */
async function formatECCCRiverConditions(
  ecccService: EcccHydrometricService | undefined,
  latitude: number,
  longitude: number,
  args: unknown,
  detail: DetailLevel
): Promise<string> {
  if (!ecccService) {
    throw new Error('ECCC river gauge data is unavailable: the service is not configured');
  }

  let radius = (args as RiverConditionsArgs)?.radius ?? ECCC_DEFAULT_RADIUS_KM;
  if (typeof radius !== 'number' || isNaN(radius) || !isFinite(radius)) {
    radius = ECCC_DEFAULT_RADIUS_KM;
  }
  radius = Math.max(1, Math.min(radius, ECCC_MAX_RADIUS_KM));

  const prefs = resolveUnitPreferences(args as UnitArgs);

  let output = `# River Conditions Report\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  output += `**Search Radius:** ${radius} km (${(radius * 0.621371).toFixed(1)} miles)\n`;
  output += `${ECCC_SOURCE_LINE}\n\n`;

  // Propagates on failure — see the contract note above.
  const stationList = await ecccService.getStations();

  if (stationList.truncated) {
    // G8 — an incomplete list names no station and gives no count.
    output += `**ECCC returned a partial station list, so this report cannot name the nearest `;
    output += `stations or count them.**\n\n`;
    output += `Stations may be present within ${radius} km. That is not an all-clear: rivers here may `;
    output += `be in flood. Consult your provincial river forecast centre, or use \`source: "openmeteo"\` `;
    output += `for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.\n`;
    output += `\n---\n`;
    output += `*${ECCC_ATTRIBUTION}*\n`;
    return output;
  }

  const unreadableRows = stationList.unreadableRows ?? 0;
  if (unreadableRows > 0) {
    output += `⚠️ *${unreadableRows} row${unreadableRows > 1 ? 's' : ''} of ECCC's station list could not be read, `;
    output += `so a station near this point may be missing — this is not an all-clear.*\n\n`;
  }

  const maxGaugesToShow = detail === 'full' ? 25 : 5;
  // G6 — the national list is cached unfiltered; the radius filter and the
  // nearest selection run here over every station. G8 — the count comes from
  // the full in-radius set, never from the display slice.
  const { stations: stationsToShow, inRadiusCount } = selectNearestStations(
    stationList.stations,
    latitude,
    longitude,
    radius,
    maxGaugesToShow
  );

  if (inRadiusCount === 0) {
    output += `**No ECCC real-time hydrometric station was found within ${radius} km`;
    output += unreadableRows > 0 ? ` among the rows that could be read.**\n\n` : `.**\n\n`;
    output += `${ECCC_NETWORK_SENTENCE} `;
    // With unreadable rows, a station may be here and only its row is lost.
    output += unreadableRows > 0 ? `That is not an ` : `Finding no station is an absence of gauging, not an `;
    // At the clamp a larger radius cannot be asked for, so the advice is left out.
    output += radius < ECCC_MAX_RADIUS_KM
      ? `all-clear: rivers here may be in flood. Try a larger \`radius\`, or use `
      : `all-clear: rivers here may be in flood. Use `;
    output += `\`source: "openmeteo"\` for Open-Meteo Flood (GloFAS) modeled river discharge, `;
    output += `which is global.\n`;
    output += `\n---\n`;
    output += `*${ECCC_ATTRIBUTION}*\n`;
    return output;
  }

  // Nearest first, fanned out in the service. It rejects when a call failed and no station has a reading.
  const readings = await ecccService.getLatestReadings(stationsToShow.map(station => station.stationNumber));
  const now = new Date();
  // A reading that this server cannot place in time is not read either. One missing from the map is not "no reading".
  const results = stationsToShow.map((station): EcccReadingResult => {
    const reading = readings.get(station.stationNumber);
    if (reading === undefined) return ECCC_UNREAD;
    return reading === null || reading === ECCC_UNREAD || hasUsableReadingTime(reading.observedAt, now) ? reading : ECCC_UNREAD;
  });
  const unread = results.filter(result => result === ECCC_UNREAD).length;
  if (unread > 0 && !results.some(hasMeasurement)) {
    throw new Error(ECCC_READING_UNUSABLE_MESSAGE);
  }

  output += `📊 **Found ${inRadiusCount} ECCC hydrometric station${inRadiusCount > 1 ? 's' : ''}**\n\n`;
  if (unread > 0) {
    output += `⚠️ *The latest reading of ${unread} of the ${stationsToShow.length} stations below could not be read. `;
    output += `The water there may be high — this is not an all-clear.*\n\n`;
  }

  for (const [index, station] of stationsToShow.entries()) {
    // Upstream text never renders as Markdown structure (R6, S9).
    const stationNumber = singleLineText(station.stationNumber) ?? 'unnumbered';
    const name = singleLineText(station.name);
    const province = singleLineText(station.province);
    const title = name ? `${name} (${stationNumber})` : stationNumber;
    output += `### ${title}${province ? ` — ${province}` : ''}\n`;
    output += `- **Distance:** ${station.distanceKm.toFixed(1)} km (${(station.distanceKm * 0.621371).toFixed(1)} mi)\n`;

    const reading = results[index];
    if (reading === ECCC_UNREAD) {
      output += `- **Level and discharge:** could not be read, so not known. That is not an all-clear.\n\n`;
      continue;
    }
    if (!reading) {
      // Listed and counted, never a value (a null reading is common in winter).
      output += `- **Level:** not currently reported by this station\n`;
      output += `\n`;
      continue;
    }

    const level = reading.level != null ? `${formatStageLevel(reading.level, prefs).formatted} above the station datum` : 'not reported';
    const discharge = reading.discharge != null ? formatMeasuredDischarge(reading.discharge, prefs) : 'not reported';
    output += `- **Level:** ${level}\n`;
    output += `- **Discharge:** ${discharge}\n`;

    const ageMinutes = readingAgeMinutes(reading.observedAt, now);
    const stale = isStaleReading(reading.observedAt, now) ? ' — stale (older than 3 hours)' : '';
    output += `- **Observed:** ${formatObservationAge(ageMinutes)}${stale}\n`;

    const levelQualifier = singleLineText(reading.levelQualifier);
    if (levelQualifier) {
      output += `- **Level qualifier:** ${levelQualifier}\n`;
    }
    const dischargeQualifier = singleLineText(reading.dischargeQualifier);
    if (dischargeQualifier) {
      output += `- **Discharge qualifier:** ${dischargeQualifier}\n`;
    }
    output += `\n`;
  }

  output += `*${ECCC_UNBANDED_SENTENCE}*\n`;

  if (inRadiusCount > maxGaugesToShow) {
    const remaining = inRadiusCount - maxGaugesToShow;
    const plural = remaining > 1 ? 's' : '';
    if (detail === 'full') {
      output += `*Note: ${remaining} additional station${plural} found within radius (showing nearest ${maxGaugesToShow})*\n`;
    } else {
      output += `*Note: ${remaining} additional station${plural} found within radius (showing nearest ${maxGaugesToShow} only — use detail="full" for more)*\n`;
    }
  }

  output += `\n---\n`;
  output += `*${ECCC_ATTRIBUTION}*\n`;
  output += `*${ECCC_NETWORK_SENTENCE} These are observed readings, not a forecast. Always `;
  output += `consult official flood warnings for critical decisions.*\n`;

  return output;
}

/** Header line naming the model behind the global path. */
const OPENMETEO_SOURCE_LINE =
  '**Source:** Open-Meteo Flood API (GloFAS v4, ~5 km model grid)';

/**
 * The caveat that has to lead this path: GloFAS publishes no flood-stage
 * thresholds, so there is no "minor/moderate/major" to report and nothing here
 * should be read as a gauge reading.
 */
const OPENMETEO_MODEL_CAVEAT =
  '⚠️ Model-estimated river discharge — not gauge observations. No official ' +
  'flood-stage thresholds exist for this data; levels are shown relative to ' +
  'recent history and the forecast ensemble.';

/**
 * The global path: GloFAS modeled discharge, snapped to the river channel and
 * presented against its own recent history (design D3/D4/D6). The request is made here; the text is made by the
 * returned function, for the clock that it is given.
 */
async function fetchOpenMeteoRiverConditions(
  openMeteoService: OpenMeteoService | undefined,
  latitude: number,
  longitude: number,
  args: unknown,
  detail: DetailLevel,
  notes: readonly string[] = []
): Promise<(now: Date) => string> {
  if (!openMeteoService) {
    throw new Error('Open-Meteo service is required for river conditions outside the US');
  }

  // Validation errors propagate — this path has no try/catch swallowing them.
  const rawForecastDays = (args as RiverConditionsArgs)?.forecast_days;
  const forecastDays = rawForecastDays === undefined
    ? 7
    : validatePositiveInteger(rawForecastDays, 'forecast_days', 1, 210);

  const prefs = resolveUnitPreferences(args as UnitArgs);

  // One multi-point request covers the whole 3x3 neighborhood (design D3).
  const grid = buildProbeGrid(latitude, longitude);
  const cells = await openMeteoService.getRiverDischarge(
    grid.map(p => p.latitude),
    grid.map(p => p.longitude),
    forecastDays
  );
  const checked = readRiverGrid(cells, grid.length);
  return now => formatOpenMeteoRiverConditions(
    checked, now, { latitude, longitude }, detail === 'full', prefs, notes
  );
}

/** Said beside whatever else the answer has, and in place of every "no river": a cell not read may hold one. */
const MODEL_PARTLY_UNREAD_NOTE =
  '⚠️ **A part of the model data for this place could not be read.** A river or a rise nearby can be missing here.';

function formatOpenMeteoRiverConditions(
  { cells, isWhole }: RiverGrid,
  now: Date,
  { latitude, longitude }: ProbePoint,
  isFull: boolean,
  prefs: UnitPreferences,
  notes: readonly string[]
): string {
  let output = `# River Conditions Report\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  output += `${OPENMETEO_SOURCE_LINE}\n\n`;
  output += `${OPENMETEO_MODEL_CAVEAT}\n\n`;
  for (const note of notes) {
    output += `${note}\n\n`;
  }

  if (!isWhole) {
    output += `${MODEL_PARTLY_UNREAD_NOTE}\n\n`;
  }

  const pick = pickChannelCell(cells, PROBE_GRID_CENTER_INDEX, now, { latitude, longitude }, isFull);

  if (!pick && !isWhole) {
    return output + formatOpenMeteoFooter();
  }
  if (!pick) {
    // Ocean, desert, or anywhere else GloFAS models no channel. The API returns
    // HTTP 200 with null-filled arrays here, so this is a result, not an error.
    output += `ℹ️ **No river data for this location**\n\n`;
    output += `The flood model has no river channel within ~8 km of this point. `;
    output += `This is expected over open ocean, arid regions, and small islands.\n\n`;
    output += `**Tip:** Try a point closer to a named river`;
    output += `${toolText(', or use get_marine_conditions for coastal and open-water conditions')}.\n`;
    return output + formatOpenMeteoFooter();
  }

  // From here on only `days` speaks: the choice above and the text below share one split and one clock.
  const { days } = pick;

  const snapNote = formatSnapNote(pick.snapDistanceKm, pick.snapBearing);
  if (snapNote) {
    output += `${snapNote}\n\n`;
  }

  // A bed that was dry in the past window and has water from today on is never called minor drainage.
  const minorDrainage = describeMinorDrainage(pick.meanDischarge);
  if (pick.peakAhead) {
    output += `${formatPeakAheadNote(pick.peakAhead, days.history, prefs)}\n\n`;
  } else if (minorDrainage && isWhole) {
    output += `⚠️ **${minorDrainage}**\n\n`;
  }
  if (pick.surgingNeighbor) {
    output += `${formatSurgingNeighborNote(pick.surgingNeighbor, pick.peakAhead === undefined, prefs)}\n\n`;
  }

  output += `## Current Discharge\n\n`;

  if (!days.current) {
    output += `*No current discharge value available for this cell.*\n\n`;
  } else {
    // The trend looks back only, so beside a peak ahead it would describe the wrong days.
    const trend = pick.peakAhead ? undefined : classifyDischargeTrend(days.recent);
    const trendClause = trend ? `  ${formatDischargeTrend(trend)}` : '';
    output += `**Discharge:** ${formatDischarge(days.current.value, prefs)}${trendClause}\n`;

    // A null value for today falls back to the latest real day — say which.
    if (days.current.date !== days.today) {
      output += `**As of:** ${days.current.date} (most recent modeled day)\n`;
    }

    const mean31 = days.history.mean;
    const context = classifyAgainstRecentMean(days.current.value, mean31);
    if (context && mean31 !== undefined) {
      // Em-dash rather than parentheses: the discharge value already carries its
      // own imperial parenthetical, and nesting them reads badly.
      output += `**vs. recent history:** ${context.label} `;
      output += `— ${formatMeanLabel(days.history.days)} ${formatDischarge(mean31, prefs)}\n`;
    }
    output += `\n`;
  }

  output += formatEnsembleForecast(days, isFull, prefs);

  return output + formatOpenMeteoFooter();
}

/** Discharge in whichever unit the resolved preferences call for. */
function dischargeInPrefUnit(cms: number, prefs: UnitPreferences): number {
  return prefs.distance === 'mi' ? cubicMetersPerSecondToCubicFeetPerSecond(cms) : cms;
}

/** Label for the unit `dischargeInPrefUnit` returns. */
function dischargeUnitLabel(prefs: UnitPreferences): string {
  return prefs.distance === 'mi' ? 'ft³/s' : 'm³/s';
}

/** Render one value in the preferred unit, without repeating the unit label. */
function forecastValue(cms: number, prefs: UnitPreferences): string {
  return formatDischargeValue(dischargeInPrefUnit(cms, prefs));
}

/** "2026-08-13" -> "Aug 13", without dragging the local timezone into it. */
function formatDayLabel(iso: string): string {
  const parts = iso.split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) {
    return iso;
  }
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/**
 * The GloFAS ensemble forecast (design D4). There are no flood categories to
 * report, so the forecast is expressed as a daily median inside its p25-p75
 * band. Ensemble members stay tightly clustered for the first few days and only
 * diverge from about day 4 — the band is shown from day 1 regardless, with the
 * section wording carrying the caveat rather than hiding the early rows.
 *
 * Rows use a single unit (the resolved preference, named once in the header):
 * repeating a dual-unit parenthetical on every median, band, and envelope value
 * would be unreadable. The headline Current Discharge line keeps both.
 */
function formatEnsembleForecast(days: CellDays, isFull: boolean, prefs: UnitPreferences): string {
  // `forecast_days=N` returns N days starting with the location's local today
  // (live-verified: forecast_days=1 returns today and nothing else), so day 1
  // of the ensemble is today. Today therefore appears both here and under
  // Current Discharge — and legitimately differs, since the current level is
  // the deterministic run while this row is the ensemble median.
  const { rows, trimmedDays } = days.forecast;

  if (rows.length === 0) {
    // Reachable when the whole horizon is null, or when local "today" has
    // rolled past the model run's issue date and consumed a short horizon.
    // Say so rather than dropping the section without explanation.
    let empty = `## Ensemble Forecast\n\n`;
    empty += trimmedDays > 0
      ? `*The model returned no median for the ${trimmedDays} requested forecast day${trimmedDays > 1 ? 's' : ''}.*\n`
      : `*No modeled forecast days were returned for this location.*\n`;
    return empty;
  }

  const shown = printedForecastRows(rows, isFull);
  const lines = shown.map(({ date, median, p25, p75, min, max }) => {
    let line = `- **${formatDayLabel(date)}:** ${forecastValue(median, prefs)}`;
    if (p25 !== undefined && p75 !== undefined) {
      line += ` · p25–p75 ${forecastValue(p25, prefs)}–${forecastValue(p75, prefs)}`;
    }
    // The full min/max envelope is detail="full" only — it is much wider than
    // the interquartile band and would swamp the summary view.
    if (isFull && min !== undefined && max !== undefined) {
      line += ` · range ${forecastValue(min, prefs)}–${forecastValue(max, prefs)}`;
    }
    return line;
  });

  const first = rows[0].date;
  const start = first === days.today ? 'today' : `${formatDayLabel(first)}, the first day that has a value`;
  let output = `## Ensemble Forecast\n\n`;
  output += `Daily median with the p25–p75 ensemble band, in ${dischargeUnitLabel(prefs)}, starting ${start}. `;
  output += `Members stay tightly clustered for the first few days and diverge from about `;
  output += `day 4, so a near-zero band early on reflects that clustering, not certainty.\n\n`;
  output += `${lines.join('\n')}\n`;

  if (rows.length > shown.length) {
    const remaining = rows.length - shown.length;
    output += `\n*Note: ${remaining} more forecast day${remaining > 1 ? 's' : ''} available — use detail="full" for the full range and the min/max envelope*\n`;
  }

  if (trimmedDays > 0) {
    output += `\n*Note: ${trimmedDays} further day${trimmedDays > 1 ? 's' : ''} returned no median and ${trimmedDays > 1 ? 'were' : 'was'} omitted*\n`;
  }

  return output;
}

/**
 * Footer for the global path. The CC-BY credit replaces the NWPS credit here
 * and only here — the US path keeps its own attribution.
 */
function formatOpenMeteoFooter(): string {
  let output = `\n---\n`;
  output += `*River discharge data by Open-Meteo.com (CC-BY 4.0)*\n`;
  output += `*Always consult official sources for flood-critical decisions.*\n`;
  return output;
}

/** A gauge time in the clock that the place had at that time, in the server's 12-hour or 24-hour form. */
function formatStamp(validTime: string, timezone: string): string {
  return formatInTimezone(validTime, zoneAtInstant(timezone, Date.parse(validTime)), 'medium', resolveUnitPreferences(undefined).timeFormat);
}

/**
 * What follows the category of an old reading. It must not say that the category is over: an old MINOR may still be
 * true, and nobody has measured since.
 */
const OLD_CATEGORY_SCOPE = ' (at the time of the reading; the state now is not known)';
/** The same for a reading that is stamped later than now. */
const AHEAD_CATEGORY_SCOPE = ' (in a reading with a time that is still ahead)';

/**
 * What follows the category of a single forecast whose time has passed. It says nothing about now: the observed
 * category above can be fresh.
 */
const PASSED_CATEGORY_SCOPE = ' (for a time that has passed)';

/** A trend, and the quantity whose line it stands on. */
interface GaugeTrend {
  quantity: NwpsQuantity;
  text: string;
  /** The time of the newest reading that the trend compares. */
  latestTime: string;
}

function newestStamp(times: readonly number[]): string {
  return new Date(times.reduce((newest, time) => Math.max(newest, time), -Infinity)).toISOString();
}

/** The trend line of a gauge with no usable current reading. An old newest reading gets its time. */
function trendWithoutReading(trend: GaugeTrend, timezone: string, now: number): string {
  const isOld = readingAge(trend.latestTime, now) !== null;
  const newest = isOld ? `; newest reading in the series: ${formatStamp(trend.latestTime, timezone)}` : '';
  return `**Trend:** ${trend.text}${newest}\n`;
}

/**
 * The trend of what an observed series sends first, read by the units of that series. `undefined` when its first
 * unit cannot be read: a number with no name has no trend.
 */
function gaugeTrend(series: StageFlowSeries | undefined): GaugeTrend | undefined {
  const quantity = firstQuantity(series?.primaryUnits);
  if (!series || quantity === null) return undefined;
  const { points } = seriesPoints(series);
  if (quantity === 'stage') {
    const trend = computeStageTrend(points);
    const times = points
      .filter(p => isRealValue(p.primary) && hasPlausibleValidTime(p.validTime))
      .map(p => Date.parse(p.validTime));
    return trend && { quantity, text: formatStageTrend(trend), latestTime: newestStamp(times) };
  }
  const flows = points.flatMap(point => {
    const { flowKcfs } = readSeriesPoint(point, series);
    return flowKcfs !== undefined && hasPlausibleValidTime(point.validTime)
      ? [{ time: Date.parse(point.validTime), value: flowKcfs }]
      : [];
  });
  const text = flowTrend(flows, TREND_WINDOW_HOURS);
  return text === undefined ? undefined : { quantity, text, latestTime: newestStamp(flows.map(flow => flow.time)) };
}

/**
 * How many points of a series cannot be used because the unit of its first number cannot be read. Its numbers have no
 * name, so none is listed, compared or guessed at from its position; the count is said. Points with no value or no
 * time are NOAA's "nothing here" and do not count.
 */
function countPointsWithoutUnit(series: StageFlowSeries | undefined): number {
  if (!series || firstQuantity(series.primaryUnits) !== null) return 0;
  return seriesPoints(series).points.filter(point =>
    (isRealValue(point.primary) || isRealValue(point.secondary)) && !isPlaceholderTime(point.validTime)
  ).length;
}

/** The lines that stand for what cannot be read of an observed series: its shape, its points or its unit. */
function formatObservedSeriesNote(series: StageFlowSeries | undefined): string {
  const { unreadable, damagedPoints } = seriesPoints(series);
  if (unreadable) {
    return `*NOAA sent an observed series that this server cannot read, so no trend is given. That is not an all-clear.*\n`;
  }
  const damaged = damagedPoints === 0
    ? ''
    : `*NOAA sent ${damagedPoints === 1 ? '1 observed point that this server cannot read. It is' : `${damagedPoints} observed points that this server cannot read. They are`} left out. That is not an all-clear.*\n`;
  const count = countPointsWithoutUnit(series);
  if (count === 0) return damaged;
  const what = count === 1 ? '1 observed point with a unit that this server cannot read. It is' : `${count} observed points with a unit that this server cannot read. They are`;
  return `${damaged}*NOAA sent ${what} not listed, and no trend is given. That is not an all-clear.*\n`;
}

/** The two numbers of a status that is worth displaying, by their units; `undefined` for a placeholder. */
function readUsableStatus(status: GaugeStatus | undefined): NwpsReading | undefined {
  return status && isUsableForecast(status)
    ? readNwps(status.primary, status.primaryUnit, status.secondary, status.secondaryUnit)
    : undefined;
}

/**
 * True for a status with a real value and a time that names no moment. Its values are not shown, because nobody can
 * say when they hold, but NOAA's flood category is.
 */
function hasUnreadableTime(status: GaugeStatus | undefined): status is GaugeStatus {
  return status !== undefined && status !== null &&
    (isRealValue(status.primary) || isRealValue(status.secondary)) && isUnreadableValidTime(status.validTime);
}

/** A category with no known time: its words and its mark stay, but it is not called current and never has a ✅. */
function formatUndatedCategory(category: FloodCategoryDisplay): string {
  const marker = category.marker === '✅' ? '⚪' : category.marker;
  return `${marker} ${category.text}${category.published ? ' (it is not known for what time)' : ''}`;
}

/** One line per real value that has no name, because NOAA's unit for it cannot be read. */
function formatUnnamedValues(label: string, reading: NwpsReading): string {
  return reading.unnamed
    .map(value => `**${label}:** ${value.toFixed(2)} (NOAA gives no unit that this server can read, so it is not named as a stage or a flow)\n`)
    .join('');
}

/** The published unit of a threshold as text for one line, or a note that there is none. */
function thresholdUnitText(unit: unknown): string {
  return singleLineText(unit) ?? '(no unit given)';
}

/** A field of the gauge as it was sent. An object or a list is no text, and turning it into one can throw. */
function fieldText(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
}

/** The unit as it was sent, `usual` when there is none, or a note when it is no text. */
function unitText(unit: unknown, usual: string): string {
  return unit === undefined || unit === null ? usual : fieldText(unit) ?? '(no unit given)';
}

/**
 * Format detailed information for a single river gauge.
 *
 * NWPS sends a stage and a flow in either order, so every number here is named by its unit (`nwpsReading.ts`), and
 * the observation, the forecast and each series are read apart: one gauge can mix the orders.
 */
function formatGaugeDetails(
  gauge: NWPSGauge,
  distance: number,
  timezone: string,
  crestCap: number,
  stageflow: NWPSStageFlowResponse | undefined,
  showForecastSeries: boolean,
  now: number
): string {
  const trend = gaugeTrend(stageflow?.observed);
  const stageTrend = trend?.quantity === 'stage' ? trend.text : undefined;
  const flowTrendText = trend?.quantity === 'flow' ? trend.text : undefined;
  const isFlowFirst = [
    gauge.status.observed?.primaryUnit,
    gauge.status.forecast?.primaryUnit,
    stageflow?.observed?.primaryUnits,
    stageflow?.forecast?.primaryUnits
  ].some(unit => firstQuantity(unit) === 'flow');

  let output = `## ${gauge.name}\n\n`;
  output += `**Distance:** ${distance.toFixed(1)} km (${(distance * 0.621371).toFixed(1)} mi)\n`;
  output += `**Location:** ${fieldText(gauge.state?.abbreviation) ?? 'Unknown'}${fieldText(gauge.county) ? `, ${fieldText(gauge.county)} County` : ''}\n`;
  output += `**Coordinates:** ${gauge.latitude.toFixed(4)}, ${gauge.longitude.toFixed(4)}\n`;
  output += `**Gauge ID:** ${gauge.lid}${fieldText(gauge.usgsId) ? ` (USGS: ${fieldText(gauge.usgsId)})` : ''}\n`;
  // The service state comes from the bounding-box list's own observed category, which
  // NWPS sets to `out_of_service` for a gauge it has taken out of service, and which is
  // at most 30 minutes old (CacheConfig.ttl.nwpsGaugeStatus). The detail endpoint's
  // `inService` object is deliberately not read: that entry is cached 24h, so a gauge
  // restored to service would read out of service for a day, and it is absent whenever
  // the detail fetch fails (G7, RF-27 D4).
  const outOfService = normalizeFloodCategory(gauge.status.observed?.floodCategory) === 'out of service';
  // A category that cannot be read could say "out of service", so then the state is not known.
  const isObservedCategoryUnreadable = isUnreadableCategory(gauge.status.observed?.floodCategory);
  output += isObservedCategoryUnreadable
    ? `**Status:** ⚪ Not known (NOAA sent a status that this server cannot read)\n\n`
    : `**Status:** ${outOfService ? '❌ Out of Service' : '✅ Active'}\n\n`;
  // What the lines on missing thresholds say when no category stands above them.
  const noCategoryText = isObservedCategoryUnreadable
    ? 'It sent a flood category that this server cannot read.'
    : 'It publishes no flood category for it either.';

  // Whether this gauge block printed a **Flood Category:** line carrying a category
  // NOAA actually published. The no-thresholds line below cites that line only when
  // it did; otherwise it would point the reader at a line that is absent or empty.
  let observedCategoryPublished = false;

  // Current conditions. An observed status can be a placeholder too (year-0001
  // validTime, no real values, "obs_not_current" category) — treat it exactly
  // like an absent observation instead of rendering the raw sentinel row.
  const observed = readUsableStatus(gauge.status.observed);
  const oldAge = observed ? readingAge(gauge.status.observed?.validTime, now) : null;
  const isAhead = observed !== undefined && Date.parse(gauge.status.observed?.validTime ?? '') > now;
  const readingName = (quantity: 'flow' | 'stage'): string =>
    isAhead ? `The ${quantity} of this reading is` : oldAge === null ? `Current ${quantity} is` : `This old ${quantity} was`;
  if (gauge.status.observed && observed) {
    const obs = gauge.status.observed;
    output += `### Current Conditions\n`;
    output += `**Observed:** ${formatStamp(obs.validTime, timezone)}\n`;
    if (oldAge !== null) {
      output += `**Age:** ${oldAge}. This reading is old and does not show the river now.\n`;
    }

    if (observed.stageFt !== undefined) {
      output += `**River Stage:** ${observed.stageFt.toFixed(2)} ft${stageTrend ? `  ${stageTrend}` : ''}\n`;
    } else if (stageTrend) {
      output += `**Trend:** ${stageTrend}\n`;
    }

    if (observed.flowKcfs !== undefined) {
      output += `**Flow Rate:** ${observed.flowKcfs.toFixed(2)} kcfs (${flowCfsText(observed.flowKcfs)})${flowTrendText ? `  ${flowTrendText}` : ''}\n`;
    } else if (flowTrendText) {
      output += `**Trend:** ${flowTrendText}\n`;
    }
    output += formatUnnamedValues('Reading', observed);
    output += formatObservedSeriesNote(stageflow?.observed);

    const observedCategory = describeFloodCategory(obs.floodCategory);
    observedCategoryPublished = observedCategory.published;
    // A "no flooding" that is old or stamped ahead is no all-clear, so it loses its check. Every category word and
    // every other marker stays.
    const isNow = oldAge === null && !isAhead;
    const marker = !isNow && observedCategory.marker === '✅' ? '⚪' : observedCategory.marker;
    const scope = isNow || !observedCategory.published ? '' : isAhead ? AHEAD_CATEGORY_SCOPE : OLD_CATEGORY_SCOPE;
    output += `**Flood Category:** ${marker} ${observedCategory.text}${scope}\n\n`;
  } else if (hasUnreadableTime(gauge.status.observed)) {
    const observedCategory = describeFloodCategory(gauge.status.observed.floodCategory);
    observedCategoryPublished = observedCategory.published;
    output += `### Current Conditions\n`;
    output += `*NOAA sent a reading with a time that this server cannot read, so its values are not shown.*\n`;
    if (trend) {
      output += trendWithoutReading(trend, timezone, now);
    }
    output += formatObservedSeriesNote(stageflow?.observed);
    output += `**Flood Category:** ${formatUndatedCategory(observedCategory)}\n\n`;
  } else {
    output += `### Current Conditions\n`;
    output += `*No current observations available*\n`;
    if (trend) {
      output += trendWithoutReading(trend, timezone, now);
    }
    output += formatObservedSeriesNote(stageflow?.observed);
    const category = readBareCategory(gauge.status.observed, 'observed', now);
    observedCategoryPublished = category?.isReadable === true;
    output += `${formatBareCategory(category, 'Flood Category')}\n`;
  }

  // Flood stages. The section is gated on having a per-gauge detail response at all
  // (`gauge.flood`), not on the thresholds being real: a gauge NOAA publishes nothing
  // for gets an explicit line (D5), while a gauge whose detail fetch failed or was
  // rate-limited has no `flood` and renders no section at all (D6). Those are
  // different statements and a reader on a rising river needs to tell them apart.
  if (gauge.flood) {
    const cat = gauge.flood.categories;
    // On a flow-first gauge the unit of a stage threshold is read, not taken for granted.
    const stageUnits = isFlowFirst ? thresholdUnitText(gauge.flood.stageUnits) : unitText(gauge.flood.stageUnits, 'ft');
    // The flow of a level is shown where a reading can be compared with it, or where it is all that NOAA publishes.
    const showFlowLevels = isFlowFirst || !hasRealThreshold(cat, 'stage');

    // One row per level NOAA actually publishes, in ascending severity. Thresholds
    // print unrounded, a stage with one decimal or with two where NOAA gives two: they are
    // NOAA's published gauge metadata, and the flood marks compare with these numbers
    // (the v1.25.6 contract rounds the *reading*, never the threshold).
    const publishedLevels: string[] = [];
    for (const [key, label] of FLOOD_LEVEL_LABELS) {
      const levelStage = publishedThreshold(cat, key, 'stage');
      const levelFlow = showFlowLevels ? publishedThreshold(cat, key, 'flow') : undefined;
      const values = [
        ...(levelStage === undefined ? [] : [`${thresholdStageText(levelStage)} ${stageUnits}`]),
        ...(levelFlow === undefined ? [] : [`${levelFlow} ${thresholdUnitText(gauge.flood.flowUnits)}`])
      ];
      if (values.length > 0) {
        publishedLevels.push(`**${label}:** ${values.join(' / ')}\n`);
      }
    }

    output += `### Flood Stages\n`;
    if (publishedLevels.length > 0) {
      output += `${publishedLevels.join('')}\n`;

      // Levels in flow alone say nothing about a stage, so the caution of a gauge with no levels stays.
      if (!isFlowFirst && !hasRealThreshold(cat, 'stage')) {
        output += `*NOAA publishes these levels as flows only, so the stage of this gauge is not compared with them. `;
        output += observedCategoryPublished
          ? `That is not an absence of flood risk — the **Flood Category:** line above comes from NOAA's own status.*\n\n`
          : `${noCategoryText} That is not an all-clear: nothing here says whether this river is in flood.*\n\n`;
      }

      // The reading relative to the action level, of the kind that NOAA sends first: a stage over the action stage,
      // a flow over the action flow, never one over the other. A sentinel action level yields no line rather than
      // `NaN%`, and neither does one at or below 0, which no percentage can be taken of. Nor does a stage below 0: the
      // zero of a gauge is a chosen height, not the river bed.
      if (observed?.first === 'flow') {
        const actionFlow = flowThresholdCfs(gauge.flood, 'action');
        if (observed.flowKcfs !== undefined && actionFlow !== undefined) {
          const pctToAction = flowPercentText(observed.flowKcfs, actionFlow);
          output += `**${readingName('flow')} ${pctToAction} of action flow**\n\n`;
        }
      } else if (observed?.first === 'stage') {
        const actionStage = publishedThreshold(cat, 'action', 'stage');
        const unitKnown = !isFlowFirst || stageThresholdsInFeet(gauge.flood);
        if (observed.stageFt !== undefined && observed.stageFt >= 0 && actionStage !== undefined && actionStage > 0 && unitKnown) {
          const pctToAction = stagePercentText(observed.stageFt, actionStage);
          output += `**${readingName('stage')} ${pctToAction} of action stage**\n\n`;
        }
      }
    } else {
      // Two forms (RF-27 D3). The first cites the category line, so it renders only
      // when that line was printed in this block with a category NOAA published. The
      // second covers a gauge with neither, and still refuses to read as an all-clear.
      if (observedCategoryPublished) {
        output += `*NOAA publishes no flood-stage thresholds for this gauge. That is an absence of published thresholds, not an absence of flood risk — the **Flood Category:** line above comes from NOAA's own status.*\n\n`;
      } else {
        output += `*NOAA publishes no flood-stage thresholds for this gauge. ${noCategoryText} ${isObservedCategoryUnreadable ? 'That is not' : 'Neither absence is'} an all-clear: nothing here says whether this river is in flood.*\n\n`;
      }
    }
  }

  // Forecast (only when NWPS returns a real, current forecast — placeholder rows with
  // -999 values and a year-0001 validTime are suppressed rather than rendered raw).
  let forecastCategoryPublished = false;
  const forecastReading = readUsableStatus(gauge.status.forecast);
  // A level is said at every `detail`; a bare count only where the section of the series, which has it too, is not shown.
  const undated = readUndatedPoints(stageflow?.forecast, gauge.flood);
  const undatedLevel = undated.level;
  const undatedCount = undated.count === 0 || showForecastSeries
    ? ''
    : `${undated.count === 1 ? '1 forecast point has' : `${undated.count} forecast points have`} no time that can be used; not an all-clear`;
  const undatedText = undatedLevel === null
    ? undatedCount
    : `a forecast point whose time cannot be used has the level ${describeFloodCategory(undatedLevel).marker} ${undatedLevel.toUpperCase()}; not an all-clear`;
  const inBrackets = (text: string): string => (text === '' ? '' : ` (${text})`);
  const undatedClause = inBrackets(undatedText);
  if (gauge.status.forecast && forecastReading) {
    const forecast = gauge.status.forecast;
    output += `### Forecast\n`;
    const hasPassed = Date.parse(forecast.validTime) < now;
    const passed = hasPassed ? ' (this time has passed)' : '';
    output += `**Valid Time:** ${formatStamp(forecast.validTime, timezone)}${passed}\n`;

    if (forecastReading.stageFt !== undefined) {
      output += `**Forecasted Stage:** ${forecastReading.stageFt.toFixed(2)} ft\n`;
    }

    if (forecastReading.flowKcfs !== undefined) {
      // A small stream would read as no flow at all.
      const kcfsText = forecastReading.flowKcfs.toFixed(2);
      output += `**Forecasted Flow:** ${kcfsText} kcfs${kcfsText === '0.00' && forecastReading.flowKcfs > 0 ? ` (${flowCfsText(forecastReading.flowKcfs)})` : ''}\n`;
    }
    output += formatUnnamedValues('Forecasted Reading', forecastReading);

    const forecastCategory = describeFloodCategory(forecast.floodCategory);
    forecastCategoryPublished = forecastCategory.published;
    // A passed "no flooding" is no all-clear, and neither is one beside a point that cannot be placed in time and has a
    // flood level or an unknown one, so it loses its check. Every category word and every other marker stays.
    const losesCheck = hasPassed || undatedLevel !== null || !undated.isCompared;
    const marker = losesCheck && forecastCategory.marker === '✅' ? '⚪' : forecastCategory.marker;
    const scope = hasPassed && forecastCategory.published ? PASSED_CATEGORY_SCOPE : '';
    // Only a category that lies ahead and is as high already says what the point would add.
    const categoryRank = hasPassed ? 0 : FLOOD_WORDS.indexOf(normalizeFloodCategory(forecast.floodCategory)) + 1;
    const clause = undatedLevel === null || FLOOD_LEVEL_RANK[undatedLevel] > categoryRank ? undatedClause : inBrackets(undatedCount);
    output += `**Forecasted Category:** ${marker} ${forecastCategory.text}${scope}${clause}\n\n`;
  } else if (hasUnreadableTime(gauge.status.forecast)) {
    const forecastCategory = describeFloodCategory(gauge.status.forecast.floodCategory);
    forecastCategoryPublished = forecastCategory.published;
    output += `### Forecast\n`;
    output += `*NOAA sent a forecast with a time that this server cannot read, so its values are not shown.*\n`;
    output += `**Forecasted Category:** ${formatUndatedCategory(forecastCategory)}${undatedClause}\n\n`;
  } else {
    const category = readBareCategory(gauge.status.forecast, 'forecast', now);
    if (category !== undefined) {
      forecastCategoryPublished = category.isReadable;
      output += `### Forecast\n`;
      output += `*NOAA sent no forecast value that can be shown.*\n`;
      output += `${formatBareCategory(category, 'Forecasted Category').trimEnd()}${undatedClause}\n\n`;
    } else if (undatedText !== '') {
      output += `### Forecast\n*No forecast category is shown for this gauge, but ${undatedText}.*\n\n`;
    }
  }

  // Multi-point NWPS forecast series (detail="full" only — see D4). Most gauges have
  // no forecast series at all (~4/5 in the live probe); when that's true, render
  // nothing — no header, no empty section — so the vast majority of gauges are
  // visually unchanged even at full detail.
  if (showForecastSeries) {
    output += formatForecastSeries(stageflow?.forecast, gauge.flood, timezone, observedCategoryPublished || forecastCategoryPublished, now);
  } else if (hasMoreForecast(stageflow?.forecast, gauge.flood, forecastReading && gauge.status.forecast?.validTime, timezone, now)) {
    output += `*NOAA's forecast for more times: use detail="full".*\n\n`;
  }

  // Historic crests (if available and significant). A crest with nothing to print, or
  // with an unparseable date, is skipped rather than rendered as a row with a missing
  // number — the cap counts rows actually printed. `crestText` knows NOAA's marks for
  // a height and a flow that were not recorded. An entry that is no object is left out by
  // `recentCrests`, and nothing is said about it, because a crest carries no flood level.
  const crests = recentCrests(gauge.flood);
  if (gauge.flood && crests.length > 0) {
    const stageUnits = unitText(gauge.flood.stageUnits, 'ft');
    const flowUnits = unitText(gauge.flood.flowUnits, 'cfs');
    const crestRows: string[] = [];
    for (const crest of crests) {
      if (crestRows.length >= crestCap) break;
      const text = crestText(crest, stageUnits, flowUnits);
      if (text === null) continue;
      // A time that is no text is no date, and turning it into text can throw.
      if (typeof crest.occurredTime !== 'string') continue;
      // Luxon fills a missing date from today's, so "12" or "12:30:00" would print the
      // current year: the text must start with a year. The year is the one at the search
      // point, never the server's (a time with no offset is that zone's wall clock).
      if (!/^\d{4}(?:-|$)/.test(crest.occurredTime)) continue;
      const crestDate = DateTime.fromISO(crest.occurredTime, { zone: timezone });
      if (!crestDate.isValid) continue;

      crestRows.push(`- **${crestDate.year}:** ${text}`);
    }
    if (crestRows.length > 0) {
      output += `### Recent Historic Crests\n`;
      output += `${crestRows.join('\n')}\n\n`;
    }
  }

  output += `---\n\n`;
  return output;
}

/** One point of a forecast series, ready to print. */
interface SeriesPoint {
  validTime: string;
  /** `null` when the time cannot be used: the point is counted, never placed. */
  time: number | null;
  /** The value or values, with the flood mark where there is one. */
  text: string;
  hasFlow: boolean;
  comparedAs: NwpsQuantity | null;
  level: FloodLevel | null;
}

/**
 * Read one series point by the units of its series, with its flood level. `undefined` when it has no time at all
 * (absent, or the year-0001 placeholder) or no value of the kind that the series sends. A flow-first point with no flow stays when it has a stage, because
 * its flood mark comes from that stage.
 */
function readForecastPoint(
  point: StageFlowDataPoint,
  series: StageFlowSeries,
  flood: NWPSGauge['flood']
): SeriesPoint | undefined {
  if (isPlaceholderTime(point.validTime)) return undefined;
  const isDated = hasPlausibleValidTime(point.validTime);
  const reading = readSeriesPoint(point, series);
  const { comparedAs, level } = deriveFloodLevel(reading, flood);
  const stageText = reading.stageFt === undefined ? undefined : `${reading.stageFt.toFixed(2)} ft`;
  const flowText = reading.flowKcfs === undefined ? undefined : flowCfsText(reading.flowKcfs);

  let value: string | undefined;
  if (reading.first === 'stage') {
    value = stageText;
  } else if (reading.first === 'flow') {
    // A mark stands beside the number that it was made from.
    const markIsFromStage = comparedAs === 'stage' && level !== null;
    value = flowText !== undefined && markIsFromStage ? `${flowText}, ${stageText}` : flowText ?? stageText;
  }
  if (value === undefined) return undefined;

  const mark = level === null ? '' : ` ${describeFloodCategory(level).marker} ${level.toUpperCase()}`;
  return { validTime: point.validTime, time: isDated ? Date.parse(point.validTime) : null, text: `${value}${mark}`, hasFlow: flowText !== undefined, comparedAs, level };
}

/** What follows a listed point that was not compared, where other points of the same series were. */
const NOT_COMPARED = ' (not compared)';

/**
 * Say that points carry no flood mark because they could not be compared, so that the missing marks do not read as
 * "below action". Every point counts, listed or not: a passed point that was compared must not hide a listed one that
 * was not. Empty when every point was compared, or the gauge has no real threshold.
 */
function formatNoMarksNote(
  first: NwpsQuantity | null,
  points: SeriesPoint[],
  flood: NWPSGauge['flood'],
  categoryPrinted: boolean,
  isLevelBelow: boolean
): string {
  const count = points.filter(point => point.comparedAs === null).length;
  if (count === 0) return '';
  const hasFlowLevels = hasRealThreshold(flood?.categories, 'flow');
  if (!hasFlowLevels && !hasRealThreshold(flood?.categories, 'stage')) return '';
  const seeCategory = categoryPrinted ? ": see NOAA's category above" : '';
  if (count < points.length) {
    const them = count === 1 ? 'it' : 'them';
    return `*This server could not compare ${count} of these ${points.length} forecast points with NOAA's thresholds for this gauge, so no flood level is given for ${them}. That is not an all-clear${seeCategory}.*\n`;
  }
  if (first === 'stage' && isLevelBelow) {
    return `*The points with a stage have no flood level marked here, because NOAA's thresholds for this gauge are flows. That is not an all-clear${seeCategory}.*\n`;
  }
  let reason = "This server cannot compare this forecast with NOAA's thresholds for this gauge";
  if (first === 'stage') {
    reason = "This forecast is a stage and NOAA's thresholds for this gauge are flows";
  } else if (!hasFlowLevels && points.some(point => point.hasFlow)) {
    reason = "This forecast is a flow and NOAA's thresholds for this gauge are stages";
  }
  return `*${reason}, so no flood level is marked here. That is not an all-clear${seeCategory}.*\n`;
}

/** How high a level is, for the choice of the highest one. */
const FLOOD_LEVEL_RANK: Readonly<Record<FloodLevel, number>> = { action: 1, minor: 2, moderate: 3, major: 4 };

const levelRank = (point: SeriesPoint): number => (point.level === null ? 0 : FLOOD_LEVEL_RANK[point.level]);

/** The forecast points that cannot be placed in time. They can lie ahead. */
interface UndatedPoints {
  count: number;
  /** The highest flood level among them. */
  level: FloodLevel | null;
  /** False when one could not be compared with NOAA's thresholds, so that a higher level is possible. */
  isCompared: boolean;
}

/**
 * Every point with a real value and a time that cannot be used, also one whose value has no line of its own: a stage-first
 * point with no stage is compared by its flow.
 */
function readUndatedPoints(series: StageFlowSeries | undefined, flood: NWPSGauge['flood']): UndatedPoints {
  const undated: UndatedPoints = { count: 0, level: null, isCompared: true };
  if (series === undefined) return undated;
  for (const point of seriesPoints(series).points) {
    if (!isRealValue(point.primary) && !isRealValue(point.secondary)) continue;
    if (isPlaceholderTime(point.validTime) || hasPlausibleValidTime(point.validTime)) continue;
    const reading = readSeriesPoint(point, series);
    const isFlowOnly = reading.first === 'stage' && reading.stageFt === undefined;
    const { comparedAs, level } = deriveFloodLevel(isFlowOnly ? { ...reading, first: 'flow' } : reading, flood);
    undated.count += 1;
    if (comparedAs === null) undated.isCompared = false;
    if (level !== null && (undated.level === null || FLOOD_LEVEL_RANK[level] > FLOOD_LEVEL_RANK[undated.level])) undated.level = level;
  }
  return undated;
}

/** A series point that can be placed in time. */
type DatedPoint = SeriesPoint & { time: number };

/**
 * The line that stands for the points whose time cannot be used: one that names no moment, or one
 * before 2000. They can lie ahead, so the highest flood level
 * among them is named, with no value and no time.
 */
function formatUndatedPointsNote({ count: total, level, isCompared }: UndatedPoints): string {
  if (total === 0) return '';
  const one = total === 1;
  const count = one
    ? '1 forecast point has no time that this server can use and is not listed. That is not an all-clear.'
    : `${total} forecast points have no time that this server can use and are not listed. That is not an all-clear.`;
  const whose = one ? 'Its level' : isCompared ? 'The highest level among them' : 'The highest level among those that could be compared';
  const mark = level === null ? '' : ` ${whose}: ${describeFloodCategory(level).marker} ${level.toUpperCase()}.`;
  return `*${count}${mark}*\n`;
}

/**
 * The line that stands for the points whose time has passed. They are not listed, because they are no forecast any
 * more, but none goes without a word: they are counted, and the highest flood level among them is named, the latest
 * one where two points share it.
 */
function formatPassedPointsNote(passed: DatedPoint[], timezone: string): string {
  if (passed.length === 0) return '';
  let highest: DatedPoint | undefined;
  let highestRank = 0;
  for (const point of passed) {
    const rank = levelRank(point);
    if (rank > highestRank || (rank > 0 && rank === highestRank && highest && point.time > highest.time)) {
      highest = point;
      highestRank = rank;
    }
  }
  const one = passed.length === 1;
  const count = one ? '1 forecast point whose time has passed is not listed.' : `${passed.length} forecast points whose time has passed are not listed.`;
  const level = highest
    ? ` ${one ? 'Its level' : 'The highest level among them'}: ${formatStamp(highest.validTime, timezone)}, ${highest.text}.`
    : '';
  return `*${count}${level}*\n`;
}

/**
 * The line that stands for the points beyond the display limit. They lie ahead, so the highest flood level among
 * them is named, with the time at which it is first forecast.
 */
function formatCutPointsNote(cut: DatedPoint[], timezone: string): string {
  if (cut.length === 0) return '';
  const highest = cut.reduce((best, point) =>
    levelRank(point) > levelRank(best) || (levelRank(point) === levelRank(best) && point.time < best.time) ? point : best);
  const level = highest.level === null
    ? ''
    : `. ${cut.length === 1 ? 'It is' : 'The highest level among them is first'} forecast for ${formatStamp(highest.validTime, timezone)}: ${highest.text}.`;
  return `*…${cut.length} more forecast points${level}*\n`;
}

/** A point of a stage-first series with a usable time and a flow, not listed because it has no stage. */
interface UnlistedPoint {
  validTime: string;
  time: number;
  flowText: string;
  comparedAs: NwpsQuantity | null;
  level: FloodLevel | null;
}

/**
 * The points of a stage-first series with a usable time, a flow and no stage, which `readForecastPoint` leaves out.
 * Compared by the flow, as `readUndatedPoints` does, so all points of one gauge are compared or none is. One with
 * text where a number belongs is counted among the damaged points.
 */
function readUnlistedPoints(series: StageFlowSeries, sent: StageFlowDataPoint[], flood: NWPSGauge['flood']): UnlistedPoint[] {
  const unlisted: UnlistedPoint[] = [];
  for (const point of sent) {
    const values: unknown[] = [point.primary, point.secondary];
    if (values.some(value => value !== undefined && value !== null && typeof value !== 'number')) continue;
    if (!hasPlausibleValidTime(point.validTime)) continue;
    const reading = readSeriesPoint(point, series);
    if (reading.first !== 'stage' || reading.stageFt !== undefined || reading.flowKcfs === undefined) continue;
    unlisted.push({
      validTime: point.validTime,
      time: Date.parse(point.validTime),
      flowText: flowCfsText(reading.flowKcfs),
      ...deriveFloodLevel({ ...reading, first: 'flow' }, flood)
    });
  }
  return unlisted;
}

/**
 * The lines that stand for them: one for the times ahead, one for those that have passed, so that a passed level never
 * hides one that is still to come. Each names the highest flood level, at the time when it is first forecast, or says that
 * the flows could not be compared.
 */
function formatUnlistedPointsNote(points: UnlistedPoint[], timezone: string, now: number): string {
  const rank = (level: FloodLevel | null): number => (level === null ? 0 : FLOOD_LEVEL_RANK[level]);
  return [false, true].map(hasPassed => {
    const group = points.filter(point => point.time < now === hasPassed);
    if (group.length === 0) return '';
    const highest = group.reduce((best, point) =>
      rank(point.level) > rank(best.level) || (rank(point.level) === rank(best.level) && point.time < best.time) ? point : best);
    const one = group.length === 1;
    const notCompared = group.some(point => point.comparedAs === null)
      ? ` This server could not compare ${one ? 'its flow' : 'their flows'} with NOAA's thresholds for this gauge.`
      : '';
    const level = highest.level === null
      ? notCompared
      : ` ${one ? 'Its level' : 'The highest level among them'}: ${formatStamp(highest.validTime, timezone)}, ${highest.flowText} ${describeFloodCategory(highest.level).marker} ${highest.level.toUpperCase()}.`;
    const passed = hasPassed ? ' whose time has passed' : '';
    const count = one
      ? `1 forecast point${passed} has no stage and is not listed.`
      : `${group.length} forecast points${passed} have no stage and are not listed.`;
    return `*${count} That is not an all-clear.${level}*\n`;
  }).join('');
}

/** The points that lie ahead: those that the series section lists, and those that its limit cuts. */
function splitAhead(points: SeriesPoint[], now: number): { listed: DatedPoint[]; cut: DatedPoint[] } {
  const ahead = points.filter((point): point is DatedPoint => point.time !== null && point.time >= now);
  return { listed: ahead.slice(0, FORECAST_SERIES_CAP), cut: ahead.slice(FORECAST_SERIES_CAP) };
}

/** The `### Forecast Series` section, or nothing when NOAA sent no point with a value. */
function formatForecastSeries(
  series: StageFlowSeries | undefined,
  flood: NWPSGauge['flood'],
  timezone: string,
  categoryPrinted: boolean,
  now: number
): string {
  const { points: sent, unreadable, damagedPoints } = seriesPoints(series);
  const seeCategory = categoryPrinted ? ": see NOAA's category above" : '';
  if (unreadable) {
    return `### Forecast Series\n*NOAA sent a forecast series that this server cannot read, so none of it is listed and no flood level is marked. That is not an all-clear${seeCategory}.*\n\n`;
  }
  const damaged = damagedPoints === 0
    ? ''
    : `*NOAA sent ${damagedPoints === 1 ? '1 forecast point that this server cannot read. It is' : `${damagedPoints} forecast points that this server cannot read. They are`} not listed. That is not an all-clear${seeCategory}.*\n`;
  const points = series ? sent.flatMap(point => readForecastPoint(point, series, flood) ?? []) : [];
  const withoutUnit = countPointsWithoutUnit(series);
  if (withoutUnit > 0) {
    const what = withoutUnit === 1 ? '1 forecast point with a unit that this server cannot read. It is' : `${withoutUnit} forecast points with a unit that this server cannot read. They are`;
    return `### Forecast Series\n*NOAA sent ${what} not listed, and no flood level is marked. That is not an all-clear${seeCategory}.*\n${damaged}\n`;
  }
  const undated = readUndatedPoints(series, flood);
  const unlisted = series ? readUnlistedPoints(series, sent, flood) : [];
  if (points.length === 0 && unlisted.length === 0 && undated.count === 0 && damaged === '') return '';

  let output = `### Forecast Series\n`;
  const isLevelBelow = undated.level !== null || unlisted.some(point => point.level !== null);
  const noMarksNote = formatNoMarksNote(firstQuantity(series?.primaryUnits), points, flood, categoryPrinted, isLevelBelow);
  output += noMarksNote;
  const isMixed = noMarksNote !== '' && points.some(point => point.comparedAs !== null);
  const dated = points.filter((point): point is DatedPoint => point.time !== null);
  const { listed, cut } = splitAhead(points, now);
  for (const point of listed) {
    output += `- **${formatStamp(point.validTime, timezone)}:** ${point.text}${isMixed && point.comparedAs === null ? NOT_COMPARED : ''}\n`;
  }
  output += formatCutPointsNote(cut, timezone);
  output += formatPassedPointsNote(dated.filter(point => point.time < now), timezone);
  output += formatUnlistedPointsNote(unlisted, timezone, now);
  output += formatUndatedPointsNote(undated);
  output += damaged;
  return `${output}\n`;
}

/** Whether `formatForecastSeries` lists a time ahead that is printed otherwise than the one that is shown already. */
function hasMoreForecast(
  series: StageFlowSeries | undefined,
  flood: NWPSGauge['flood'],
  shownTime: string | undefined,
  timezone: string,
  now: number
): boolean {
  if (!series) return false;
  const shown = shownTime === undefined ? undefined : formatStamp(shownTime, timezone);
  const points = seriesPoints(series).points.flatMap(point => readForecastPoint(point, series, flood) ?? []);
  return splitAhead(points, now).listed.some(point => formatStamp(point.validTime, timezone) !== shown);
}

/**
 * True for a category that was sent and is no text (a number, an object). It is not "no category": NOAA sent a finding
 * that this server cannot read.
 */
function isUnreadableCategory(category: unknown): boolean {
  return category !== undefined && category !== null && typeof category !== 'string';
}

/** NWPS uses underscore-delimited categories (e.g. "no_flooding", "not_defined"). A value that is no text gives ''. */
function normalizeFloodCategory(category: unknown): string {
  return (typeof category === 'string' ? category : '').toLowerCase().replace(/_/g, ' ').trim();
}

/** The marker and text a flood category renders as, and whether NOAA published one. */
interface FloodCategoryDisplay {
  marker: string;
  text: string;
  published: boolean;
}

/**
 * Classify an NWPS flood category for display — the one place both category lines
 * and the forecast-series clause read, so they cannot drift.
 *
 * An unpublished category (absent, null, empty, or NWPS's `not_defined`) renders a
 * neutral marker and the lower-case words `no category published`: NOAA sent no
 * finding, so this must never render `✅` or the words `NO FLOODING` (RF-27 D3). The
 * lower case keeps the words from reading as one of NOAA's own upper-cased codes.
 * A value that is no text says so instead, with the same neutral marker.
 * Every other value keeps its marker and its upper-cased NOAA name.
 */
function describeFloodCategory(category: string | null | undefined): FloodCategoryDisplay {
  if (isUnreadableCategory(category)) {
    return { marker: '⚪', text: 'NOAA sent a category that this server cannot read. That is not an all-clear', published: false };
  }
  const normalized = normalizeFloodCategory(category);
  if (normalized === '' || normalized === 'not defined') {
    return { marker: '⚪', text: 'no category published', published: false };
  }
  const text = (category as string).replace(/_/g, ' ').toUpperCase();
  if (normalized === 'no flooding') return { marker: '✅', text, published: true };
  if (normalized === 'action') return { marker: '🟡', text, published: true };
  if (normalized === 'minor') return { marker: '🟠', text, published: true };
  if (normalized === 'moderate') return { marker: '🔴', text, published: true };
  if (normalized === 'major') return { marker: '🔴🔴', text, published: true };
  return { marker: '⚪', text, published: true };
}

/** The flood words of NOAA, from the lowest up. */
const FLOOD_WORDS: readonly string[] = ['action', 'minor', 'moderate', 'major'];

/**
 * The words that name no flood: NOAA's whole list without the flood words (all 12,970 gauges on 2026-11-11, and
 * 2,905 again on 2026-12-29). `low threshold` is low water. The list of NOAA is not closed, so any other word is
 * said to be unknown and never taken for "no flood".
 */
const WORDS_WITHOUT_FLOOD: ReadonlySet<string> = new Set([
  '', 'not defined', 'no flooding', 'low threshold', 'out of service', 'obs not current', 'fcst not current'
]);

/** What the category of one status says when no numbers carry it. */
interface BareCategory {
  /** The place of the word in `FLOOD_WORDS`, from 1 up; 0 for a word that this server cannot read or does not know. */
  rank: number;
  /** False when NOAA sent no text for the category. */
  isReadable: boolean;
  text: string;
}

/** The one time that NOAA writes for "no time": all 2,619 rows with a year under 0100 in 2,905 gauges (2026-12-29). */
const NO_TIME_STAMP = '0001-01-01T00:00:00Z';

/**
 * NOAA's row for "nothing here": no number, and exactly `NO_TIME_STAMP`. A row with a number or with any other
 * time (1970, a damaged one, another day of the year 0001) is a finding, and so is its category, because the category alone can say that a river is in flood.
 */
function isStatusPlaceholder(status: GaugeStatus): boolean {
  return status.validTime === NO_TIME_STAMP && !isRealValue(status.primary) && !isRealValue(status.secondary);
}

/** When the category of a status holds. A reading is "now" only from its own time until it is old. */
function categoryTimeText(status: GaugeStatus, kind: 'observed' | 'forecast', now: number): string {
  if (!hasPlausibleValidTime(status.validTime)) {
    return kind === 'observed' ? '(it is not known for what time)' : 'in a forecast (it is not known for what time)';
  }
  const time = Date.parse(status.validTime);
  if (kind === 'forecast') return time < now ? 'in a forecast whose time has passed' : 'in the forecast';
  if (time > now) return 'in a reading with a time that is still ahead';
  const age = readingAge(status.validTime, now);
  return age === null ? 'now' : `in a reading that is ${age} old`;
}

/**
 * Read one status of a gauge with no block, or of one whose block cannot show the numbers of that status. Only NOAA's own placeholder has no category; a missing number, a missing
 * time, an old reading, a passed forecast and a time that does not fit are said. `undefined` when there is nothing to say.
 */
function readBareCategory(
  status: GaugeStatus | undefined,
  kind: 'observed' | 'forecast',
  now: number
): BareCategory | undefined {
  if (typeof status !== 'object' || status === null) return undefined;
  if (isUnreadableCategory(status.floodCategory)) {
    // The block of a gauge says so for the observation even when the rest of it is a placeholder.
    return isStatusPlaceholder(status) && kind === 'forecast'
      ? undefined
      : { rank: 0, isReadable: false, text: `${kind === 'observed' ? 'a category' : 'a forecast category'} that cannot be read` };
  }
  const word = normalizeFloodCategory(status.floodCategory);
  if (WORDS_WITHOUT_FLOOD.has(word) || isStatusPlaceholder(status)) return undefined;

  const rank = FLOOD_WORDS.indexOf(word) + 1;
  const name = rank > 0 ? word.toUpperCase() : `"${shortLine(word)}"`;
  const hasNumber = isRealValue(status.primary) || isRealValue(status.secondary);
  return { rank, isReadable: true, text: `${name} ${categoryTimeText(status, kind, now)}${hasNumber ? '' : ' (NOAA sent no level or flow with it)'}` };
}

/**
 * The category line of a gauge's block for a status whose numbers it cannot show. The gauge would be named above the
 * blocks if it had none, so its own block may not be silent. '' when there is nothing to say.
 */
function formatBareCategory(category: BareCategory | undefined, label: string): string {
  if (category === undefined) return '';
  const marker = category.rank > 0 ? describeFloodCategory(FLOOD_WORDS[category.rank - 1]).marker : '⚪';
  return `**${label}:** ${marker} ${category.text}${category.rank > 0 ? '' : '. That is not an all-clear'}\n`;
}

/** Upstream text of one line, short enough for a list of names. */
function shortLine(value: unknown): string {
  const text = singleLineText(value) ?? '';
  // By code point, so that the cut is never inside a character.
  const points = Array.from(text);
  return points.length > 100 ? `${points.slice(0, 99).join('')}…` : text;
}

/**
 * The lines above the gauge blocks that name the gauges in the radius with a flood category and no block. The list
 * of NOAA has the category of every gauge, so without them five blocks with a ✅ can stand above a cut that hides a
 * gauge in major flood. Empty when there is none. The worst category goes first and then the nearest; the names are
 * limited, and what the limit leaves out is counted by category. A gauge with a flood category and another category
 * that is unknown stands in both lines: a known level never hides that something could not be read.
 */
function formatUnshownFloods(
  gauges: ReadonlyArray<{ gauge: NWPSGauge; distance: number }>,
  shownCount: number,
  detail: DetailLevel,
  now: number
): string {
  const unshown = gauges.slice(shownCount);
  const found = unshown.flatMap(({ gauge, distance }, index) => {
    const categories = [
      readBareCategory(gauge.status.observed, 'observed', now),
      readBareCategory(gauge.status.forecast, 'forecast', now)
    ].filter(category => category !== undefined);
    if (categories.length === 0) return [];
    const place = `${shortLine(gauge.name) || shortLine(gauge.lid)}, ${distance.toFixed(1)} km (${(distance * 0.621371).toFixed(1)} mi)`;
    return [{
      rank: Math.max(...categories.map(({ rank }) => rank)),
      atFull: shownCount + index < NWPS_FULL_GAUGES,
      line: `${place}: ${categories.map(({ text }) => text).join(', ')}`,
      unknownLine: `${place}: ${categories.filter(({ rank }) => rank === 0).map(({ text }) => text).join(', ')}`,
      hasUnknown: categories.some(({ rank }) => rank === 0)
    }];
  });
  if (found.length === 0) return '';

  const limit = detail === 'full' ? 10 : 5;
  // A stable sort: the gauges are sorted by distance already.
  const floods = found.filter(({ rank }) => rank > 0).sort((a, b) => b.rank - a.rank);
  const unknown = found.filter(({ hasUnknown }) => hasUnknown);
  const list = (lines: string[]): string => lines.slice(0, limit).join('; ');
  const total = `${unshown.length} gauge${unshown.length > 1 ? 's' : ''}`;
  const ofTotal = (count: number): string => count === unshown.length ? `the ${total}` : `${count} of the ${total}`;

  let output = '';
  if (floods.length > 0) {
    const cut = floods.slice(limit);
    const counts = [...FLOOD_WORDS.keys()].reverse()
      .map(index => ({ word: FLOOD_WORDS[index].toUpperCase(), count: cut.filter(({ rank }) => rank === index + 1).length }))
      .filter(({ count }) => count > 0)
      .map(({ word, count }) => `${count} ${word}`);
    output += `${describeFloodCategory(FLOOD_WORDS[floods[0].rank - 1]).marker} **Not shown below: NOAA gives a flood category of ACTION or higher for ${ofTotal(floods.length)} further away.** `;
    output += `${floods.length > 1 ? 'The worst first: ' : ''}${list(floods.map(({ line }) => line))}${cut.length > 0 ? `; and ${cut.length} more (${counts.join(', ')})` : ''}.\n\n`;
  }
  if (unknown.length > 0) {
    const more = unknown.length - limit;
    output += `⚪ **Not shown below: for ${ofTotal(unknown.length)} further away NOAA sent a flood category that this server cannot read or does not know. That is not an all-clear.** `;
    output += `${list(unknown.map(({ unknownLine }) => unknownLine))}${more > 0 ? `; and ${more} more` : ''}.\n\n`;
  }
  const advice = detail !== 'full' && found.some(({ atFull }) => atFull)
    ? `Use \`detail="full"\` to show the nearest ${NWPS_FULL_GAUGES} gauges.`
    : 'To see such a gauge, ask for a place nearer to it.';
  return `${output}*${advice}*\n\n`;
}
