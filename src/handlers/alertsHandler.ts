/**
 * Handler for get_alerts tool.
 *
 * Routed by country (see .devdocs/archive/completed/international-alerts-plan.md D1):
 *   US, Puerto Rico, Guam, the Northern Mariana Islands, the US Virgin Islands
 *     and American Samoa → NOAA (the original path, byte-identical output),
 *   Canada → MSC GeoMet (Environment and Climate Change Canada),
 *   MeteoAlarm member countries → the country's MeteoAlarm feed, except a point that shares the
 *     code of France, the Netherlands or Norway but lies outside the area their feed covers
 *     (Réunion, Bonaire, Bouvet Island; `overseasArea`), which takes the "elsewhere" route. In Sweden,
 *     Switzerland, the United Kingdom, Estonia, Latvia and mainland Norway (`nearKm`) the warnings drawn over the
 *     point or within 5 km of it come first. In mainland Norway MET Norway's own list is
 *     read beside the feed for the warnings that the feed lacks (`metNorwayParts`). When the feed fails there,
 *     NVE's flood warnings are read too, and the answer is made from that list and NVE's warnings
 *     (`renderMetAlerts`), or from NVE's warnings alone when that list was not read (`renderNveOnly`), if one of
 *     them holds a warning on or near the mainland, never with a ✅,
 *   Svalbard and Jan Mayen, and the sea around them where no country is known → MET Norway's own
 *     list, MetAlerts (`metAlertsPlace`), matched to the point by the areas it draws and never with a ✅,
 *   Indonesia / Mexico / Colombia / Saudi Arabia / New Zealand / Brazil /
 *     Argentina / Thailand → their national CAP feeds (BMKG, SMN-CONAGUA, IDEAM,
 *     NCM, MetService, INMET, SMN, TMD), matched to the requested point by the alert's own polygon, with a
 *     warning drawn within 5 km of the point shown as beside it;
 *     India → NDMA SACHET,
 *     listed at country level, because SACHET serves geometry from a separate
 *     endpoint that returns 403 to server-side clients
 *     (see .devdocs/archive/completed/plan-national-cap-alerts.md D1),
 *   Philippines / Solomon Islands / Turks and Caicos Islands / Botswana /
 *     Belize / Madagascar / Nigeria / Costa Rica / Ecuador / Panama / Paraguay /
 *     Libya / Qatar / Bahrain / Tanzania / Cameroon / Egypt / the
 *     Dominican Republic / Algeria → their national CAP feeds (PAGASA, Solomon
 *     Islands Meteorological Service, TCI Emergency Alerts, Botswana Department
 *     of Meteorological Services, National Meteorological Service of Belize,
 *     Météo Madagascar, NiMet, IMN, INAMHI, IMHPA, DMH-DINAC, Libyan National
 *     Meteorological Center, Qatar Civil Aviation Authority, Bahrain
 *     Meteorological Directorate, Tanzania Meteorological Authority, Cameroon National
 *     Meteorology Department, Egyptian Meteorological Authority, INDOMET, Office
 *     National de la Météorologie), listed at
 *     country level, because the areas they draw leave out places that their
 *     warnings name, or (Libya, Tanzania, Cameroon,
 *     Egypt) were not measured and so are not trusted, or (the Dominican
 *     Republic) can be another province than the warning's headline names,
 *   Japan → JMA's disaster-prevention XML feed, matched to the requested point
 *     by a committed class10 area geometry artifact (src/data/jmaAreas.ts),
 *   Malaysia → MET Malaysia's national warning list on data.gov.my (no CAP), listed at country level, because
 *     its areas stand in free text, and never with a ✅ (`malaysiaWarnings.ts`),
 *   elsewhere → the optional keyed Google Weather API fallback when a
 *     `GOOGLE_WEATHER_API_KEY` is configured, else a clean not-covered
 *     message (see .devdocs/archive/completed/global-alerts-fallback-plan.md D1).
 *
 * The branch order is the invariant: a US (including its territories), Canadian, MeteoAlarm-country,
 * national-CAP-country, Japanese or Malaysian request, or one for Svalbard or Jan Mayen, never contacts Google,
 * key or no key — those
 * are jurisdictional authorities and stay first-choice. Three exceptions. In the Dominican Republic
 * neither list is complete (`GOOGLE_UNCONFIRMED_COUNTRIES`), so with a key both are asked and both are
 * shown, INDOMET's first (`handleNationalCapBesideGoogle`). An overseas
 * place outside its parent's MeteoAlarm feed, with no source of its own here, is asked of Google when a key is set, and
 * neither that answer nor the not-covered one carries an all-clear there. And when the
 * country lookup failed, the bounding-box fallback sent the point to NOAA, and NWS
 * refused it as outside its alert area, a configured Google key is asked — the
 * country is unknown and the refused point is most likely across a border. Without
 * a key the elsewhere branch is byte-identical to before the fallback existed.
 *
 * Country resolution order: a `country_code` already carried by the resolved
 * location (saved location or geocoded city_name), else a cached
 * country-level Nominatim reverse lookup, else the `isInUS` / `isInNwsTerritory` bounding-box
 * fallback (which preserves NOAA marine alerts for US coastal waters, where
 * reverse geocoding returns no country). The reverse answer wins over
 * `isInUS` — the CONUS box deliberately overruns into Canada (Toronto,
 * Vancouver), and alert authority is jurisdictional.
 *
 * Environment Canada's marine warnings (`marineweather-realtime`) are read beside the main answer in
 * two cases only: on the GeoMet arm (`ca`), and for a point whose country is not known inside the
 * Canadian-waters routing box (`isInCanadianWatersBox`), where the section is appended to the NOAA,
 * Google or not-covered answer with its own attribution. The read is contract: a failure is a stated
 * line, never "no warning", never cached and never `isError` (the main answer stands). A known
 * country other than `ca` makes no marine request. Any all-clear line above the section speaks
 * only for its own feed: on the GeoMet arm the ✅ is scoped (or dropped on a failed marine read), and
 * on the unknown-country arms the lines that would claim the area is clear, or that nothing else
 * was checked, are reworded whenever the marine read ran.
 *
 * In mainland Norway and in Svalbard NVE's avalanche danger is read beside the main request, in a section of its
 * own (`avalancheSection.ts`). The read is contract: a failure is a stated line, never `isError`, because the
 * weather answer stands, and a failed weather answer stays the error it is. It can only take the ✅ of the
 * mainland away, when a level is published or something could not be read. No other place asks NVE.
 *
 * In Switzerland SLF's avalanche danger is read in the same way and with the same posture (`slfSection.ts`). No other
 * place asks SLF.
 *
 * In mainland Norway only, NVE's landslide warnings are read beside it too (`landslideSection.ts`), with the same
 * posture. The ✅ goes when a landslide warning is listed anywhere in Norway, or when its list was not read whole.
 * NVE's flood warnings are in MeteoAlarm's list, so they are asked of NVE only after that list failed. One of NVE's
 * flood or landslide warnings is then an answer also when MET Norway's list has none, or was not read.
 *
 * A few places carry the code of a country whose source is not seen to serve them (Fernando de
 * Noronha, Alert, the Golan Heights, Malta, Wake Island and others: `src/utils/unservedAlertPlaces.ts`). On
 * the national CAP, GeoMet, MeteoAlarm and NOAA arms the source is still asked and its warnings are
 * still listed; an empty answer there gives no ✅. In Canada the same holds for every point that no public forecast zone
 * reaches (`src/utils/ecccForecastZones.ts`), 38 % of the land.
 */

import { defaultUnitPreferences, type TimeFormat } from '../config/units.js';
import { errorTextForCaller } from '../errors/ApiError.js';
import { NOAAService, NwsAlertsPointOutOfBoundsError } from '../services/noaa.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import {
  MeteoAlarmService,
  COUNTRY_FEEDS,
  isMeteoAlarmCountry,
  isMeteoAlarmNonWarning,
  meteoAlarmCopySignature,
  newestOfEqual,
  MeteoAlarmRequestError,
  NEAR_OUTLINE_KM
} from '../services/meteoalarm.js';
import type { MeteoAlarmCountryFeed, MeteoAlarmWarning, MeteoAlarmWarningList } from '../types/meteoalarm.js';
import { GeoMetService } from '../services/geomet.js';
import type { GeoMetAlertFeature, GeoMetIncompleteRead, GeoMetMarineFeature } from '../types/geomet.js';
import { NominatimService } from '../services/nominatim.js';
import { GoogleWeatherKeyRejectedError, GoogleWeatherService, type PublicAlertsResult } from '../services/googleWeather.js';
import {
  NationalCapService,
  NATIONAL_CAP_FEEDS,
  hasIndexWindow,
  indexItemLimit,
  isNationalCapCountry,
  isRationed
} from '../services/nationalCap.js';
import type { GoogleWeatherAlert } from '../types/googleWeather.js';
import type { KeptDocument, KeptSelection, NationalCapFeed, NationalCapResult, NationalCapWarning } from '../types/cap.js';
import { filterActiveCapWarnings } from '../utils/capParse.js';
import { capTestWord, type CapTestWord } from '../utils/capTestWord.js';
import { groupCapTranslations } from '../utils/capTranslations.js';
import { largeOutlineCovers } from '../utils/largeOutline.js';
import { geoMetAlertType, geoMetByColourThenType, geoMetColourCounts, arrangeGeoMetAlerts, countsForPoint, geoMetCountLine, geoMetCountScope, geoMetLeftOut, isForPointZone, isKeptForEvent, selectGeoMetAlerts } from '../utils/geoMetAlertOrder.js';
import { distanceToRingAcrossAntimeridianKm, pointInAnyRingAcrossAntimeridian } from '../utils/pointInPolygon.js';
import { JmaService, JMA_SOURCE_URL } from '../services/jma.js';
import { loadJmaAreas, resolveJmaArea } from '../utils/jmaAreaResolver.js';
import {
  classifyJmaTier,
  glossJmaCondition,
  glossJmaNote,
  glossJmaWarningName
} from '../utils/jmaWarningNames.js';
import { jmaSetAsideLine, jmaUrgentWarningBlock, namesJmaUrgentWarning } from '../utils/jmaBulletin.js';
import type { JmaWarningArea, JmaWarningKind } from '../types/jma.js';
import {
  resolveLocationAsync,
  prependLocationLine,
  ResolvedLocation
} from '../utils/locationResolver.js';
import { CacheConfig } from '../config/cache.js';
import { validateOptionalBoolean, validateDetail } from '../utils/validation.js';
import { clockText, formatInTimezoneWithZone, guessTimezoneFromCoords, isValidTimezone } from '../utils/timezone.js';
import { isInUS, isInNwsTerritory } from '../utils/geography.js';
import { capInstantMs } from '../utils/capTime.js';
import {
  mainlandNorwayBox,
  metAlertsPlace,
  overseasArea,
  YR_WARNINGS,
  type OverseasArea,
  type OverseasPlace
} from '../utils/meteoAlarmArea.js';
import type { MetAlertsService } from '../services/metAlerts.js';
import {
  AvalancheForecastError,
  type AvalancheForecast,
  type AvalancheForecastService
} from '../services/avalancheForecast.js';
import {
  FULL_DISPLAY_CAP,
  STANDARD_DISPLAY_CAP,
  UNCERTAIN_AREA_NOTE,
  capSeverityEmoji,
  capitalize,
  colourCounts,
  cutHazardName,
  formatPublishedTime,
  gravestWarnings,
  hasText,
  hazardName,
  leftOutColours,
  lineTime,
  nearAreaNote,
  nearCountLine,
  remainderNote,
  uncertainCountLine,
  type Detail,
  type LineTime
} from './alertText.js';
import { avalancheParts, type AvalancheParts } from './avalancheSection.js';
import { SlfBulletinError, type SlfBulletinService } from '../services/slfBulletin.js';
import type { SlfAnswer } from '../utils/slfBulletin.js';
import { RegionalAvalancheError, type ReadAvalancheServiceId, type RegionalAvalancheService } from '../services/regionalAvalanche.js';
import {
  avalanchePlaceAt,
  isReadService,
  regionalAnswer,
  type AvalanchePlace,
  type AvalancheServiceId,
  type RegionalAnswer,
  type RegionalBulletinList,
  type RegionalRead
} from '../utils/regionalAvalanche.js';
import { handleMalaysiaWarnings, type MalaysiaWarningsReader } from './malaysiaWarnings.js';
import { regionalAvalancheParts } from './regionalAvalancheSection.js';
import { slfParts } from './slfSection.js';
import { LandslideWarningsError, type LandslideWarningsService } from '../services/landslideWarnings.js';
import type { LandslideList, LandslideWarning } from '../types/landslide.js';
import { currentLandslides, type NveHazard } from '../utils/landslideWarnings.js';
import { holdsWarning, landslideParts, type LandslideParts } from './landslideSection.js';
import { SectionWaitExpiredError, withinSectionWait } from '../utils/boundedSection.js';
import { capIdentityKey, capMessageSignature, highestCapColour } from '../utils/capActiveFilter.js';
import { alertNoteOf, warningIds, withAlertNote, type AlertNote, type AlertPart, type ListedWarning, type WarningContent } from '../utils/unreadParts.js';
import { groupMetAlerts, isWithinKm, metAlertsAge, placeOf, touches, type MetAlertsBox, type MetAlertsEntry, type MetAlertsList, type WarningOutline } from '../utils/metAlertsMatch.js';
import { isNwsCountryCode } from '../utils/nwsJurisdiction.js';
import { OUTSIDE_FORECAST_ZONES_REASON, isOutsideForecastZones } from '../utils/ecccForecastZones.js';
import { entrySourceKey, equalTextKey, joinEqualWarnings, unservedAlertPlace, warningNames } from '../utils/unservedAlertPlaces.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { fenceRawText, joinNames, singleLineText } from '../utils/upstreamText.js';
import { awarenessRank, capSeverityRank, compareByColourThenSeverity, compareBySeverityThenExpiry } from '../utils/alertOrder.js';
import { nwsGenericHazardLine } from '../utils/nwsGenericAlert.js';
import { nwsMessageTypeLabel } from '../utils/nwsMessageType.js';
import { isReadableNwsAlert } from '../utils/nwsAlertList.js';
import {
  nwsOnlyCancelledLine,
  nwsOnlyTestsLine,
  nwsTestCountClause,
  nwsTestStatus,
  nwsTestStatusLabel,
} from '../utils/nwsTestStatus.js';
import {
  nwsOutOfBoundsAlertsText,
  nwsOutOfBoundsMarineCheckedText
} from '../utils/nwsOutOfBounds.js';
import {
  formatMarineSection,
  hasMarineSection,
  isInCanadianWatersBox,
  matchMarineZones,
  type MarineReadResult
} from '../utils/ecccMarineZones.js';
import type { EnvironmentAgencyService } from '../services/environmentAgency.js';
import {
  formatEaFloodSection,
  EA_FLOOD_FOOTER,
  EA_FLOOD_MATCH_DIST_KM,
  inForceFloods,
  type EaFloodList
} from '../utils/eaFloodWarnings.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { carryCriticalAlertBannerOnError } from './criticalAlertBanner.js';

interface AlertsArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  active_only?: boolean;
  detail?: 'summary' | 'standard' | 'full';
}

type HandlerResult = { content: Array<{ type: string; text: string }> };

/** The most messages that NWS puts in one answer to `/alerts?point=`, the newest first. */
const NWS_MESSAGE_LIMIT = 500;
/** Most one-line entries in a national CAP list of warnings not drawn over the point; the rest are counted. */
const UNDRAWN_LIST_CAP = 10;
/** Most area names in one line about warnings that are not shown (`nameAreasNotShown`); the rest are counted. */
const AREA_NAMES_CAP = 40;
/** Most characters of the names in the same line of a MeteoAlarm answer, whose lists are longer. */
const AREA_NAMES_CHARS = 1000;

/**
 * How many minutes to wait before asking again for the warnings that a publisher's request limit kept
 * back: 11 minutes of pause after SMN Argentina's last refusal (`documentRefusalPauseMinutes`), up to
 * 5 in which the last list is used again (`CacheConfig.ttl.alerts`), rounded to "about". A feed with
 * another pause needs another figure.
 */
const LIMITED_FEED_RETRY_MINUTES = 15;

/**
 * The one-line note every arm renders when a real country lookup failed and routing fell back to
 * the bounding boxes (the NOAA, Google and not-covered arms; each site keeps its own newlines).
 */
const LOOKUP_FAILED_NOTE =
  '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*';

/**
 * The headline of an empty NWS answer. Exported because the weather summary puts a line above it when its
 * banner says something else.
 */
export const NOAA_NO_ACTIVE_ALERTS_LINE = '✅ **No active weather alerts for this location.**\n\n';

/**
 * Renders on the Google answer when the country of the point is not known (a failed lookup, a
 * lookup that answered with no country, or the NOAA arm's fall-through): below the "no active
 * alerts listed" headline of a covered-and-empty answer, and directly after the count line of an
 * answer with alerts. Google's list does not show that a national feed has nothing more, so the
 * covered-and-empty answer earns no all-clear. Never contains the refusal copy's "No other official
 * alert source was checked", nor the all-clear mark.
 */
const UNKNOWN_COUNTRY_GOOGLE_NOTE =
  '*The country of this point is not known, so the national alert services this server reads directly were not checked. One of them may cover this point, so this is not an all-clear.*';

/**
 * Replaces `UNKNOWN_COUNTRY_GOOGLE_NOTE` whenever the Environment Canada marine read ran for the
 * point (even when no zone matched), because a national service was then asked (R1).
 */
const UNKNOWN_COUNTRY_MARINE_CHECKED_NOTE =
  "*The country is unknown. Google's list may be incomplete. This is not an all-clear.*";

/**
 * The Google answer after the NOAA arm's fall-through names which source refused and which one
 * answered. Never contains the refusal copy's "No other official alert source was checked".
 */
const NWS_REFUSED_GOOGLE_NOTE =
  '*Note: the National Weather Service answered that this point is outside its alert area, so the Google Weather API was asked instead.*';

/**
 * An NWS enum field (severity, urgency, certainty) on one line. Typed as an enum but read from
 * unvalidated JSON, so a string is collapsed like any single-line field. A missing value (absent or
 * `null`) says so; any other non-string (an array or object, whose `String()` can carry a newline) and
 * a blank string render as nothing.
 */
function enumText(value: unknown): string {
  if (typeof value === 'string') {
    return singleLineText(value) ?? '';
  }
  return value === undefined || value === null ? 'not given' : '';
}

/** Whether an NWS field holds something: absent, `null` and an empty text do not; `0` and `false` do. */
function isGiven(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/**
 * A time of an NWS alert, read from unvalidated JSON. A missing time and one that cannot be read each have
 * their own words, and the damaged value itself is never printed: as a date, `null` would be 1 January 1970.
 */
function nwsTime(value: unknown, timezone: string, timeFormat: TimeFormat): string {
  if (!isGiven(value)) {
    return 'not given';
  }
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    return 'could not be read';
  }
  return formatInTimezoneWithZone(value, timezone, 'medium', timeFormat);
}

/**
 * Whether the hazard goes on after `expires`. NWS defines `expires` as the end of the information in the message and
 * `ends` as the expected end of the event (api.weather.gov/openapi.json, read 2026-12-31), and sends a new message in
 * between. False when either time is missing or names no certain moment: then nothing is said.
 */
function endsAfterMessage({ expires, ends }: { expires?: unknown; ends?: unknown }): boolean {
  const [expiresMs, endsMs] = [capInstantMs(expires), capInstantMs(ends)];
  return expiresMs !== undefined && endsMs !== undefined && endsMs > expiresMs;
}

/**
 * How many of the warnings that a headline counts begin after now, as a clause behind the count; '' when none does.
 * `spans` has the start and the end of each. One without a certain start is not counted here, nor one whose own end is
 * not after its start (so also one whose end is over): its two times contradict each other. The count itself never
 * changes. It is used only where the source gives each warning a start that this answer can trust (NWS, MeteoAlarm,
 * MET Norway's list).
 */
function beginLaterClause(spans: readonly { start?: unknown; end?: unknown }[], total: number, nowMs: number): string {
  const later = spans.filter(({ start, end }) => {
    const startMs = capInstantMs(start);
    return startMs !== undefined && startMs > nowMs && (capInstantMs(end) ?? Infinity) > startMs;
  }).length;
  if (later === 0) return '';
  if (later === total) return total === 1 ? ' (it begins later)' : ' (all of them begin later)';
  return ` (${later} of them begin${later === 1 ? 's' : ''} later)`;
}

export async function handleGetAlerts(
  args: unknown,
  noaaService: NOAAService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  meteoAlarmService?: MeteoAlarmService,
  geoMetService?: GeoMetService,
  // Only `reverseCountry` is used, so the summary can pass a stand-in over
  // the one lookup it already started for its banner (weatherSummaryHandler.ts).
  nominatimService?: Pick<NominatimService, 'reverseCountry'>,
  googleWeatherService?: GoogleWeatherService,
  nationalCapService?: NationalCapService,
  // Trailing and optional, so every pre-existing 9-argument call site passes
  // `undefined` here and takes the old path by construction.
  jmaService?: JmaService,
  // A country the caller already resolved but could not pass in `args`:
  // `get_weather_summary` forwards bare coordinates, so a saved location's or
  // geocoded city's `country_code` would otherwise be lost. Read in step 1
  // exactly as a resolved country, so it skips the reverse lookup and the
  // summary routes as `get_alerts` does for the same location. Not a tool
  // input: the parameter is positional, so no caller can supply it in `args`.
  knownCountryCode?: string,
  // Trailing and optional, so every pre-existing 11-argument call site passes
  // `undefined` here and takes the old path by construction. Read only on the
  // MeteoAlarm arm for `gb` points: the Environment Agency flood warnings
  // section. A new dependency here must also be threaded through
  // `get_weather_summary` or the summary loses it (G19).
  environmentAgencyService?: Pick<EnvironmentAgencyService, 'getFloodWarnings'>,
  // Trailing and optional, so every pre-existing 12-argument call site passes
  // `undefined` here and takes the old path by construction. Read only in
  // Norway (alone in Svalbard and on Jan Mayen, beside MeteoAlarm on the mainland), and threaded through `get_weather_summary` (G19).
  metAlertsService?: Pick<MetAlertsService, 'getWarnings'>,
  // Trailing and optional, so every pre-existing 13-argument call site passes
  // `undefined` here and takes the old path by construction. Read only in
  // mainland Norway and Svalbard, for the section on avalanche danger, and
  // threaded through `get_weather_summary` (G19).
  avalancheService?: AvalancheReader,
  // Trailing and optional, so every pre-existing 14-argument call site passes
  // `undefined` here and takes the old path by construction. Read only in
  // mainland Norway, for the section on landslide warnings, and
  // threaded through `get_weather_summary` (G19).
  landslideService?: LandslideReader,
  // Trailing and optional, so every pre-existing 15-argument call site passes
  // `undefined` here and takes the old path by construction. Read only in
  // mainland Norway and only after MeteoAlarm failed, for NVE's flood warnings,
  // and threaded through `get_weather_summary` (G19).
  floodService?: LandslideReader,
  // Trailing and optional, so every pre-existing 16-argument call site passes
  // `undefined` here and takes the old path by construction. Read only in
  // Switzerland, for the section on avalanche danger, and threaded through
  // `get_weather_summary` (G19).
  slfService?: SlfReader,
  // Trailing and optional, so every pre-existing 17-argument call site passes
  // `undefined` here and takes the old path by construction. Read only in
  // Austria and Italy, for the section on avalanche danger, and threaded through
  // `get_weather_summary` (G19).
  regionalAvalancheService?: RegionalAvalancheReader,
  // Trailing and optional, so every pre-existing 18-argument call site passes
  // `undefined` here and takes the old path by construction. Read only in
  // Malaysia, where it is the whole answer, and threaded through
  // `get_weather_summary` (G19).
  malaysiaWarningsService?: MalaysiaWarningsReader,
  // The 12-hour or 24-hour form of the times that this server formats: those of NWS, of Google, of ECCC's
  // marine zones and of the Swiss, Austrian and Italian avalanche bulletins. Every other time prints as published. `get_weather_summary` passes the clock of its call. Not a tool
  // input here: `get_alerts` has no unit parameters, so the server's own setting applies.
  timeFormat: TimeFormat = defaultUnitPreferences.timeFormat
): Promise<HandlerResult> {
  // Resolve location from coordinates, a saved location name, or a geocoded city name
  const resolved = await resolveLocationAsync(args as AlertsArgs, locationStore, geocodingService);
  const { latitude, longitude } = resolved;
  const active_only = validateOptionalBoolean(
    (args as AlertsArgs)?.active_only,
    'active_only',
    true
  );
  // Output verbosity: 'full' includes the complete NWS description text.
  const detail = validateDetail((args as AlertsArgs)?.detail);

  // --- Country routing (D1) ---
  // 1. A country the resolution path already knows (saved location /
  //    geocoded city), or the one `get_weather_summary` resolved and passed
  //    as `knownCountryCode`. Sources vary in casing and padding; trim and
  //    lowercase each candidate once. A blank one (a hand-edited
  //    `locations.json` can hold `"  "`) counts as absent, so it falls through
  //    to the reverse lookup and the box fallback exactly as no code does
  //    (codex-B1).
  const usableCountry = (code: string | undefined): string | null => {
    const trimmed = code?.trim().toLowerCase();
    return trimmed ? trimmed : null;
  };
  let countryCode: string | null =
    usableCountry(resolved.country_code) ?? usableCountry(knownCountryCode);

  // 2. Coordinates only: cached country-level reverse lookup. A missing
  //    service (test harnesses) skips this silently; only a *failed* lookup
  //    earns the one-line fallback note.
  let reverseLookupFailed = false;
  if (!countryCode && nominatimService) {
    try {
      countryCode = await nominatimService.reverseCountry(latitude, longitude);
    } catch (error) {
      reverseLookupFailed = true;
      logger.warn(
        'Reverse country lookup failed; falling back to coordinate routing',
        describeErrorForLogging(error)
      );
    }
  }

  // 2b. Environment Canada's marine warnings for a point whose country is not known and that may be
  //     on Canadian waters (the Beaufort Sea answers no country). Started once, here, before any
  //     provider is chosen, and handed to whichever of the NOAA, Google or not-covered answers the
  //     routing below picks; each awaits it only after its own main request has answered or
  //     established non-coverage, so a main-read failure (or timeout) is still that read's own.
  //     `isInCanadianWatersBox` is routing only: what the reader sees comes from a zone match (G53).
  //     It does not change the routing (G54). A known country never asks here; `ca` asks on the
  //     GeoMet arm.
  const marine: PendingMarine | undefined =
    countryCode === null && geoMetService && isInCanadianWatersBox(latitude, longitude)
      ? settle(geoMetService.getMarineZones(latitude, longitude))
      : undefined;

  // 3. Route. The reverse answer wins over isInUS; "no country" (open
  //    water, absent service, or a failed lookup) falls back to the
  //    bounding boxes so US coastal waters keep their NOAA marine alerts.
  // No coordinate box on a territory code, unlike the banner: NOAA is the authority on what NOAA serves (nwsJurisdiction.ts).
  if (countryCode !== null && isNwsCountryCode(countryCode)) {
    return handleNoaaAlerts(resolved, noaaService, active_only, detail, timeFormat);
  }

  if (countryCode === 'ca' && geoMetService) {
    return handleGeoMetAlerts(resolved, geoMetService, active_only, detail, timeFormat);
  }

  // Svalbard and Jan Mayen, also at sea where no country is known: MET Norway's own list. The service
  // is tested first, so without it nothing here changes.
  const arctic = metAlertsService ? metAlertsPlace(countryCode, latitude, longitude) : undefined;
  if (metAlertsService && arctic) {
    // NVE has no region on Jan Mayen, so that answer asks nothing there.
    const avalanche = arctic.name === 'Svalbard' ? avalancheService : undefined;
    return handleMetAlerts(resolved, metAlertsService, arctic, active_only, detail, reverseLookupFailed, avalanche);
  }

  // A place that shares its parent state's code but lies outside the area the parent's MeteoAlarm
  // feed covers. Read whether or not that service was passed, because the answers below need it.
  // No arm between here and Google serves one of these codes, so it takes the "elsewhere" route.
  const overseas = countryCode ? overseasArea(countryCode, latitude, longitude) : undefined;

  if (countryCode && isMeteoAlarmCountry(countryCode) && !overseas && meteoAlarmService) {
    return handleMeteoAlarmAlerts(
      resolved,
      meteoAlarmService,
      countryCode,
      active_only,
      detail,
      timeFormat,
      environmentAgencyService,
      countryCode === 'no' ? metAlertsService : undefined,
      countryCode === 'no' ? avalancheService : undefined,
      countryCode === 'no' ? landslideService : undefined,
      countryCode === 'no' ? floodService : undefined,
      countryCode === 'ch' ? slfService : undefined,
      countryCode === 'at' || countryCode === 'it' ? regionalAvalancheService : undefined
    );
  }

  if (!countryCode && (isInUS(latitude, longitude) || isInNwsTerritory(latitude, longitude))) {
    // The only route by which the failed-lookup flag reaches NOAA: the code arm above has a
    // country, so its flag is always false.
    return noteParts(
      await handleNoaaAlerts(
        resolved,
        noaaService,
        active_only,
        detail,
        timeFormat,
        reverseLookupFailed,
        googleWeatherService,
        marine
      ),
      [],
      [marinePart(marine, resolved)]
    );
  }

  // 3b. National CAP feeds (India, the Philippines, Indonesia, Mexico, Colombia,
  //     Saudi Arabia, New Zealand, Brazil, Argentina, Thailand, the Solomon Islands,
  //     the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria,
  //     Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania,
  //     Cameroon, Egypt, the Dominican Republic, Algeria):
  //     keyless jurisdictional authorities, so they sit ahead of Google exactly as
  //     NOAA/ECCC/MeteoAlarm do. Unlike Europe many of these carry polygon geometry
  //     that can be used, so warnings are matched to the requested point; the rest
  //     are listed at country level.
  if (countryCode && isNationalCapCountry(countryCode) && nationalCapService) {
    // Where neither the national list nor Google's is complete, a key means that both are shown.
    if (GOOGLE_UNCONFIRMED_COUNTRIES.has(countryCode) && googleWeatherService?.isKeyAvailable()) {
      return handleNationalCapBesideGoogle(
        resolved, nationalCapService, googleWeatherService, countryCode, active_only, detail, timeFormat
      );
    }
    return handleNationalCapAlerts(resolved, nationalCapService, countryCode, active_only, detail, timeFormat);
  }

  // 3c. Japan: JMA's own disaster-prevention feed. Keyless and jurisdictional,
  //     so it sits ahead of Google exactly as NOAA/ECCC/MeteoAlarm/national-CAP
  //     do — a Japanese request never reaches the branch below, key or no key.
  if (countryCode === 'jp' && jmaService) {
    return handleJmaAlerts(resolved, jmaService, active_only, detail, timeFormat);
  }

  // 3d. Malaysia: MET Malaysia's own national list, at country level. Keyless and
  //     jurisdictional, so it too sits ahead of Google, key or no key.
  if (countryCode === 'my' && malaysiaWarningsService) {
    return handleMalaysiaWarnings(resolved, malaysiaWarningsService, active_only, detail);
  }

  // 4. Elsewhere (D1): the optional keyed Google Weather API fallback. No
  //    client-side country allowlist — Google answers the coverage question
  //    per request, and a hardcoded list would drift and mis-gate border
  //    regions. Reaching this line already proves the point is not US or
  //    Canadian, and not in an area a MeteoAlarm feed covers.
  if (googleWeatherService && googleWeatherService.isKeyAvailable()) {
    return noteParts(
      await handleGoogleAlerts(
        resolved,
        googleWeatherService,
        countryCode,
        active_only,
        detail,
        timeFormat,
        reverseLookupFailed,
        undefined,
        marine,
        overseas
      ),
      [],
      [marinePart(marine, resolved)]
    );
  }

  // Non-coverage is established without a request, so the marine read is awaited here.
  return noteParts(
    notCoveredResult(
      resolved,
      countryCode,
      reverseLookupFailed,
      timeFormat,
      marine ? await readMarine(resolved, marine) : undefined,
      overseas
    ),
    [],
    [marinePart(marine, resolved)]
  );
}

/**
 * The original US path — prologue (station timezone side-call) and renderer.
 * Every time it prints (`**Updated:**`, `**Effective:**`, `**Expires:**`,
 * `**Onset:**`, `**Ends:**`) ends in the zone abbreviation for that instant
 * (`formatInTimezoneWithZone`), so a DST straddle labels each end on its own.
 * `timeFormat` changes the form of the clock in them and nothing else: no decision reads the text.
 * Everything else is unchanged; tests/unit/alerts-detail.test.ts, which asserts
 * no time, still passes unedited.
 *
 * Below `full`, an alert whose event is generic (the closed list in
 * `nwsGenericAlert.ts`, e.g. Special Weather Statement) carries one hazard line
 * under its headline: NWS's `NWSheadline`, else a labelled excerpt of the
 * description's first sentence, else none. At `full` the description renders
 * instead.
 *
 * A cancellation or an update is labelled at every detail level, decided by `messageType` alone
 * (never `response` or `urgency`, G77): a cancellation takes the ✖️ marker in place of the severity
 * marker, ` — cancelled` and a one-line note, and sorts after every live alert; an update takes
 * ` (update)`. With `active_only: false` the header counts all alerts, not "active" ones, and names
 * how many are cancellations.
 *
 * A message that NWS marks as not real (`status` Test, Exercise, System or Draft, with no operational
 * VTEC code; `nwsTestStatus.ts`) stays in the list at every detail level: headed `ℹ️ **TEST, not a real
 * alert: …**` with a one-line note, sorted after every real alert and cancellation, and counted apart
 * from them. When every message is marked, one line says so and that it is not an all-clear: the ✅
 * belongs to the empty answer alone. An absent or unreadable status changes nothing.
 *
 * An entry with no readable `properties` (`nwsAlertList.ts`) is not shown: one line at every detail level
 * says how many there are, and the other alerts stand as always. With no readable entry the answer has a
 * line of its own in place of every empty answer, so never a ✅, and it is no error. A body that is no
 * list at all is a failure of the service, which propagates.
 *
 * The empty answer has no ✅ at Wake Island, for both values of `active_only`: NWS answers its shore from
 * a marine zone only (`unservedAlertPlaces.ts`), so an empty list says nothing about the land.
 *
 * A point NWS answers is outside its alert area gets a not-covered answer that
 * is not an all-clear and not an error: NWS is the authority on what it serves
 * (no box decides it, `nwsJurisdiction.ts`), so no other source is tried — except
 * that after a failed country lookup (`reverseLookupFailed`) a configured Google
 * key is asked, and its answer names the refusal. NWS still decides coverage; no
 * box does. A Google failure there propagates (contract).
 *
 * When `reverseLookupFailed` is true, both the served answer and the refusal carry
 * the lookup-failed note. Both trailing parameters absent ⇒ the old path.
 */
async function handleNoaaAlerts(
  resolved: ResolvedLocation,
  noaaService: NOAAService,
  active_only: boolean,
  detail: Detail,
  timeFormat: TimeFormat,
  reverseLookupFailed?: boolean,
  googleWeatherService?: GoogleWeatherService,
  marine?: PendingMarine
): Promise<HandlerResult> {
  const { latitude, longitude } = resolved;

  // Get timezone for proper time formatting
  const resolveTimezone = async (): Promise<string> => {
    let zone = guessTimezoneFromCoords(latitude, longitude); // fallback
    try {
      // Try to get timezone from station (preferred)
      const stations = await noaaService.getStations(latitude, longitude, 0);
      if (stations.features && stations.features.length > 0) {
        const stationTimezone = stations.features[0].properties.timeZone;
        // A zone that is not a valid IANA name would make every rendered time throw, and the
        // warnings with it; keep the coordinate guess instead.
        if (stationTimezone && isValidTimezone(stationTimezone)) {
          zone = stationTimezone;
        }
      }
    } catch {
      // Use fallback timezone
    }
    return zone;
  };

  // After a failed country lookup the alerts verdict is read first: a refusal may fall through
  // to Google, which never reads the station timezone, so the station lookup must not spend that
  // fallback's tool budget (G220). It runs only for a served collection. Flag absent ⇒ the old
  // order: station lookup, then alerts.
  let earlyTimezone: string | undefined;
  if (reverseLookupFailed !== true) {
    earlyTimezone = await resolveTimezone();
  }

  // Get alerts data. Only NWS's exact out-of-bounds refusal is caught (by class, never by
  // message); every other failure propagates, so the contract stays fail-closed.
  let alertsData: Awaited<ReturnType<NOAAService['getAlerts']>>;
  try {
    alertsData = await noaaService.getAlerts(latitude, longitude, active_only);
  } catch (error) {
    if (error instanceof NwsAlertsPointOutOfBoundsError) {
      // The early return keeps Google unreachable, except after a failed country lookup with a
      // key: the country is unknown and the refused point is most likely across a border. No
      // `try`: a Google failure propagates, as on the Google arm (contract).
      if (reverseLookupFailed === true && googleWeatherService?.isKeyAvailable()) {
        return handleGoogleAlerts(
          resolved,
          googleWeatherService,
          null,
          active_only,
          detail,
          timeFormat,
          true,
          true,
          marine
        );
      }
      // NWS has established non-coverage, so the marine read (when one ran) is awaited now.
      const refusedMarine = marine ? await readMarine(resolved, marine) : undefined;
      // A coverage answer, not an error (no `isError`) and not an all-clear. No `**Status:**`
      // or `**Updated:**` line: no collection arrived. When the marine read ran, the body no
      // longer says no other source was checked (R1).
      let refused = `# Weather Alerts\n\n`;
      refused += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n\n`;
      if (reverseLookupFailed === true) {
        refused += `${LOOKUP_FAILED_NOTE}\n\n`;
      }
      refused += refusedMarine
        ? `${nwsOutOfBoundsMarineCheckedText()}\n\n`
        : `${nwsOutOfBoundsAlertsText()}\n\n`;
      refused += WMO_POINTER;
      refused += `---\n`;
      refused += `*Data source: NOAA National Weather Service*\n`;
      if (refusedMarine) {
        refused += appendedMarineSection(refusedMarine, timeFormat);
      }
      return prependLocationLine({ content: [{ type: 'text', text: refused }] }, resolved);
    }
    throw error;
  }
  // The main read answered, so the marine read (when one ran) is awaited now, never before it.
  const servedMarine = marine ? await readMarine(resolved, marine) : undefined;
  const marineShown = servedMarine !== undefined && hasMarineSection(servedMarine);
  const timezone = earlyTimezone ?? (await resolveTimezone());
  // An entry that cannot be read is left out and counted; it never fails the others, and never gives a ✅.
  const alerts = alertsData.features.filter(isReadableNwsAlert);
  const unreadable = alertsData.features.length - alerts.length;

  // Which messages NWS marks as not real (`nwsTestStatus.ts`). A marked message is never left out;
  // every sentence below that speaks for the whole list counts the real alerts apart from it (G309).
  const testStatuses = alerts.map(alert => nwsTestStatus(alert.properties));
  const markedStatuses = testStatuses.filter(status => status !== undefined);

  // Format the alerts for display
  let output = `# Weather Alerts\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  if (markedStatuses.length > 0) {
    output += `**Status:** ${active_only ? 'Active messages only' : 'Active and ended messages'}\n`;
  } else {
    output += `**Status:** ${active_only ? 'Active alerts only' : 'All alerts'}\n`;
  }
  if (isGiven(alertsData.updated)) {
    output += `**Updated:** ${nwsTime(alertsData.updated, timezone, timeFormat)}\n`;
  }
  output += `\n`;
  if (reverseLookupFailed === true) {
    output += `${LOOKUP_FAILED_NOTE}\n\n`;
  }

  if (unreadable > 0) {
    output += `⚠️ *${unreadable} ${unreadable === 1 ? 'entry' : 'entries'} in the National Weather Service list could not be read and ${unreadable === 1 ? 'is' : 'are'} not shown — this is not an all-clear.*\n\n`;
  }

  // One label per alert, decided by messageType alone (G77).
  const labels = alerts.map(alert => nwsMessageTypeLabel(alert.properties.messageType));
  const cancelledCount = labels.filter((label, index) => label === 'cancel' && testStatuses[index] === undefined).length;
  const realCount = alerts.length - markedStatuses.length;

  // No country code arrives here. A point without one comes through `isInUS` or `isInNwsTerritory`, and
  // neither box holds a listed place, so `us` is right for every point that a row can match.
  const unserved = unservedAlertPlace('us', latitude, longitude);
  const verdictAt = output.length;
  if (alerts.length === 0 && unreadable > 0) {
    // The count line above says why. With a marine section below, the line speaks only for NWS.
    output += marineShown
      ? `ℹ️ **No National Weather Service alert could be read.**\n\n`
      : `ℹ️ **No alert among those that could be read.**\n\n`;
  } else if (alerts.length === 0 && marineShown) {
    // The NWS empty answer speaks only for NWS: the marine section below may list a warning (R1).
    output += `The National Weather Service returned no alerts for this request.\n\n`;
  } else if (alerts.length === 0 && unserved) {
    output += unservedPlaceHeadline('weather alert');
    output += `*Checked against the National Weather Service. ${unserved.reason}*\n\n`;
  } else if (alerts.length === 0) {
    if (active_only) {
      output += NOAA_NO_ACTIVE_ALERTS_LINE;
    } else {
      output += `✅ **No weather alerts for this location.**\n\n`;
    }
    output += `The area is currently clear of weather warnings, watches, and advisories.\n\n`;
  } else {
    const testClause = nwsTestCountClause(markedStatuses);
    if (realCount === 0) {
      // Only marked messages: not "0 alerts", and never the ✅ of the empty answer.
      output += `${nwsOnlyTestsLine(markedStatuses, unreadable > 0)}\n\n`;
    } else if (active_only && realCount === cancelledCount) {
      output += `${nwsOnlyCancelledLine(cancelledCount, unreadable > 0, markedStatuses)}\n\n`;
    } else if (active_only) {
      const activeCount = realCount - cancelledCount;
      const cancelledClause = cancelledCount === 0 ? '' : `, and ${cancelledCount} cancelled`;
      // The end of the hazard, never `expires`: a message can end before its hazard begins.
      const spans = alerts
        .filter((_alert, index) => testStatuses[index] === undefined && labels[index] !== 'cancel')
        .map(({ properties }) => ({ start: properties.onset, end: properties.ends }));
      output += `⚠️ **${activeCount} active alert${activeCount > 1 ? 's' : ''} found**${beginLaterClause(spans, activeCount, Date.now())}${cancelledClause}${testClause}\n\n`;
    } else {
      output += `⚠️ **${realCount} alert${realCount > 1 ? 's' : ''} found**`;
      output += cancelledCount > 0 ? ` (${cancelledCount} cancelled)` : '';
      output += `${testClause}\n\n`;
    }
    if (!active_only && alertsData.features.length >= NWS_MESSAGE_LIMIT) {
      // The number of entries decides, the unreadable ones too. NWS sends a `next` link with short lists too, so the link proves nothing.
      output += `⚠️ *NWS sends at most ${NWS_MESSAGE_LIMIT} messages in one answer, the newest first. Older ones may be missing here, and one of them can still be in force.*\n\n`;
    }

    // Sort alerts by severity (Extreme > Severe > Moderate > Minor > Unknown)
    type SeverityLevel = 'Extreme' | 'Severe' | 'Moderate' | 'Minor' | 'Unknown';
    const severityOrder: Record<SeverityLevel, number> = {
      'Extreme': 0,
      'Severe': 1,
      'Moderate': 2,
      'Minor': 3,
      'Unknown': 4
    };

    // Cache severity values to avoid repeated lookups during sort
    // A cancellation carries no hazard, so it sorts after every live alert (stable sort). A message
    // marked as a test sorts after both, by severity alone.
    const alertsWithSeverity = alerts.map((alert, index) => ({
      alert,
      label: labels[index],
      testStatus: testStatuses[index],
      test: testStatuses[index] !== undefined ? 1 : 0,
      cancelled: labels[index] === 'cancel' && testStatuses[index] === undefined ? 1 : 0,
      // Own keys only (G117): a severity of "constructor" would read Object.prototype and sort as NaN.
      severityValue: typeof alert.properties.severity === 'string' && Object.hasOwn(severityOrder, alert.properties.severity)
        ? severityOrder[alert.properties.severity as SeverityLevel]
        : 4
    }));

    const sortedAlerts = alertsWithSeverity
      .sort((a, b) => (a.test - b.test) || (a.cancelled - b.cancelled) || (a.severityValue - b.severityValue));

    for (const { alert, label, testStatus } of sortedAlerts) {
      const props = alert.properties;

      // Severity emoji
      const severityEmoji = props.severity === 'Extreme' ? '🔴' :
                            props.severity === 'Severe' ? '🟠' :
                            props.severity === 'Moderate' ? '🟡' :
                            props.severity === 'Minor' ? '🔵' : '⚪';

      const eventText = singleLineText(props.event) ?? '';
      // For the title of a real alert only. The hazard line below reads what NWS sent, never this text.
      const titleText = eventText || 'Weather alert (type not given)';
      if (testStatus !== undefined) {
        // No severity marker, and not the cancellation note: that note must speak only of real alerts.
        output += `ℹ️ **${nwsTestStatusLabel(testStatus)}, not a real alert${eventText ? `: ${eventText}` : ''}**`;
        output += label === 'cancel' ? ` (cancellation)` : label === 'update' ? ` (update)` : '';
        output += `\n\n*NWS sent this message with the status ${testStatus}. It is not a real alert.*\n`;
      } else if (label === 'cancel') {
        // Not the severity marker: a cancellation's CAP severity is the cancelled alert's (G77).
        output += `✖️ **${titleText}** — cancelled\n\n`;
        output += `*This NWS message cancels the alert. It is no longer in effect.*\n`;
      } else if (label === 'update') {
        output += `${severityEmoji} **${titleText}** (update)\n`;
      } else {
        output += `${severityEmoji} **${titleText}**\n`;
      }
      output += `\n---\n`;

      const headline = singleLineText(props.headline);
      if (headline) {
        output += `**Headline:** ${headline}\n\n`;
      }

      // A generic event names the product, not the hazard; below full, name it.
      if (detail !== 'full') {
        const hazardLine = nwsGenericHazardLine(props.event, props.parameters, props.description);
        if (hazardLine !== undefined) {
          output += `${hazardLine}\n\n`;
        }
      }

      output += `**Severity:** ${enumText(props.severity)} | **Urgency:** ${enumText(props.urgency)} | **Certainty:** ${enumText(props.certainty)}\n`;
      output += `**Area:** ${singleLineText(props.areaDesc) ?? ''}\n`;
      output += `**Effective:** ${nwsTime(props.effective, timezone, timeFormat)}\n`;
      // A cancellation and a test message keep the plain line: neither has a hazard that goes on.
      const messageOnly = label !== 'cancel' && testStatus === undefined && endsAfterMessage(props)
        ? ' (the end of this message, not of the hazard: see Ends)'
        : '';
      output += `**Expires:** ${nwsTime(props.expires, timezone, timeFormat)}${messageOnly}\n`;

      if (isGiven(props.onset) && props.onset !== props.effective) {
        output += `**Onset:** ${nwsTime(props.onset, timezone, timeFormat)}\n`;
      }

      if (isGiven(props.ends)) {
        output += `**Ends:** ${nwsTime(props.ends, timezone, timeFormat)}\n`;
      }

      // Full NWS description text is verbose; include it only at detail=full.
      if (detail === 'full' && hasText(props.description)) {
        output += `\n**Description:**\n${fenceRawText(props.description)}\n`;
      }

      // Actionable instructions are surfaced at standard and full (not summary).
      if (detail !== 'summary' && hasText(props.instruction)) {
        output += `\n**Instructions:**\n${fenceRawText(props.instruction)}\n`;
      }

      output += `\n**Recommended Response:** ${singleLineText(props.response) ?? ''}\n`;
      output += `**Sender:** ${singleLineText(props.senderName) ?? ''}\n\n`;
    }

    if (detail !== 'full') {
      output += `*Showing ${detail === 'summary' ? 'a condensed summary' : 'standard detail'}. `;
      output += `Use detail="full" for complete alert descriptions.*\n\n`;
    }
  }

  output += `---\n`;
  output += `*Data source: NOAA National Weather Service*\n`;
  if (servedMarine) {
    output += appendedMarineSection(servedMarine, timeFormat);
  }

  return withAlertNote(
    locatedAnswer(output, resolved, verdictAt),
    { parts: [readPart('nws', { shown: warningIds(alerts, ({ properties }) => properties.id), whole: unreadable === 0 })] }
  );
}

/** Human-readable region name from an ISO code ("au" → "Australia"), falling back to the uppercased code. */
function regionDisplayName(countryCode: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(countryCode.toUpperCase());
    return singleLineText(name ?? countryCode.toUpperCase()) ?? '';
  } catch {
    return singleLineText(countryCode.toUpperCase()) ?? '';
  }
}

/** Where the official warnings of an overseas place are, with a leading space; empty when no service is known. */
function officialWarningsSentence(overseas: OverseasArea): string {
  if (!overseas.service) {
    return '';
  }
  // No full stop after a link: it would read as part of the address.
  return overseas.url
    ? ` Official warnings: ${overseas.service}, ${overseas.url}`
    : ` Official warnings: ${overseas.service}.`;
}

/** The note on every Google answer for an overseas place. */
function overseasGoogleNote(overseas: OverseasArea, placeName: string): string {
  return (
    `*This server does not read the official warnings for ${placeName} itself, so this is not an all-clear.` +
    `${officialWarningsSentence(overseas)}*`
  );
}

/** Each element collapsed to one line, blanks dropped (the area lists render joined by `; `). */
function singleLineList(values: readonly unknown[] | undefined): string[] {
  const out: string[] = [];
  for (const value of values ?? []) {
    const line = singleLineText(value);
    if (line !== undefined) {
      out.push(line);
    }
  }
  return out;
}

/** One settled outcome; `settle` never rejects. */
type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };

/**
 * Attach both handlers to `promise` synchronously, so the returned promise never rejects and an
 * abandoned one (a sibling request rejected first) cannot become an unhandled rejection.
 */
function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  return promise.then(
    (value): Settled<T> => ({ ok: true, value }),
    (error: unknown): Settled<T> => ({ ok: false, error })
  );
}

/** What an alerts answer shows of one source; `missing` and `whole` only when a source that was read has a gap. */
interface PartView {
  shown: readonly string[];
  contents?: readonly WarningContent[];
  asStated?: AlertPart['asStated'];
  missing?: number;
  refused?: number;
  whole?: boolean;
  printed?: AlertPart['printed'];
  over?: readonly string[];
  firstDay?: string;
}

/**
 * The content of each CAP warning. `signature` is the one that decides which copies the service joins; a joined copy
 * gives only its areas to the first one. `alsoShown` gives what the renderer prints or decides by and the signature leaves out.
 */
const contentsOf = <T extends { identifier: string; sender?: string; sent?: string; expires?: string; areaDesc: readonly string[] }>(
  warnings: readonly T[],
  signature: (warning: T) => string,
  alsoShown: (warning: T) => unknown
): WarningContent[] =>
  warnings.map(warning => ({
    text: JSON.stringify([warning.identifier, warning.sender, warning.sent, signature(warning)]),
    areas: warning.areaDesc,
    endsMs: capInstantMs(warning.expires),
    alsoShown: alsoShown(warning)
  }));

/** A source that failed, or was not read for another reason. */
const unreadPart = (name: string): AlertPart => ({ name, missing: 1, whole: false, shown: [] });

const readPart = (name: string, { shown, contents, asStated, printed, over = [], firstDay, missing = 0, refused = 0, whole = missing + refused === 0 }: PartView): AlertPart => ({
  name, missing, whole, shown, ...(contents && { contents }), ...(asStated && { asStated }), ...(printed && { printed }), ...(over.length > 0 && { over }),
  ...(firstDay !== undefined && { firstDay }), ...(refused > 0 && { refused })
});

/**
 * The answer with its location line. When the verdict, which starts at `verdictAt` in `output`, is a ✅, its place is noted
 * for the summary. That place holds a line of this server only, so the words of an agency are never searched.
 */
function locatedAnswer(output: string, resolved: ResolvedLocation, verdictAt: number): HandlerResult {
  const answer = prependLocationLine({ content: [{ type: 'text' as const, text: output }] }, resolved);
  const above = answer.content[0].text.length - output.length;
  return output.startsWith('✅', verdictAt) ? withAlertNote(answer, { parts: [], allClearAt: above + verdictAt }) : answer;
}

/**
 * Note on `answer`, for `get_weather_summary` alone, what it shows of each source and what it lacks
 * (`unreadParts.ts`). It changes nothing in the answer. `main` are the parts of the main read. `beside` are the
 * settled reads beside it, undefined where none was asked. `startedAt` is when those started: one that was left
 * at the end of its wait still runs until its request timeout.
 */
async function noteParts(
  answer: HandlerResult,
  main: readonly AlertPart[],
  beside: ReadonlyArray<Promise<BesidePart | undefined>> = [],
  startedAt = performance.now()
): Promise<HandlerResult> {
  const parts = (await Promise.all(beside)).filter(part => part !== undefined);
  return withAlertNote(answer, {
    parts: [...main, ...parts.map(({ part }) => part)],
    ...(parts.some(({ part, busy }) => busy && !part.isAddition) ? { busyUntil: startedAt + CacheConfig.apiTimeoutMs } : {}),
    ...(parts.some(({ part, busy }) => busy && part.isAddition) ? { additionBusy: true as const } : {})
  });
}

interface BesidePart {
  part: AlertPart;
  busy: boolean;
}

async function besidePart<T>(
  name: string,
  read: Promise<Settled<T>> | undefined,
  view: (value: T) => PartView
): Promise<BesidePart | undefined> {
  const outcome = await read;
  return outcome && {
    part: outcome.ok ? readPart(name, view(outcome.value)) : unreadPart(name),
    busy: !outcome.ok && outcome.error instanceof SectionWaitExpiredError
  };
}

const googlePart = ({ alerts }: PublicAlertsResult): AlertPart =>
  readPart('google', { shown: warningIds(alerts, ({ alertId }) => alertId) });

/** The Environment Canada marine warnings near the point. */
const marinePart = (
  read: PendingMarine | undefined,
  { latitude, longitude }: ResolvedLocation
): Promise<BesidePart | undefined> =>
  besidePart('marine', read, features => ({
    shown: warningIds(
      matchMarineZones(latitude, longitude, features).filter(({ parts }) => parts.length > 0),
      ({ name, parts }) => JSON.stringify([name, parts])
    )
  }));

const floodPart = (read: Promise<Settled<EaFloodList>> | undefined): Promise<BesidePart | undefined> =>
  besidePart('ea-floods', read, list => ({
    shown: warningIds(inForceFloods(list), ({ floodAreaId }) => floodAreaId),
    whole: list.unreadable === 0
  }));

/** The mark of a warning that an answer places away from the point: `nearKm` where that answer has a margin. */
function awayMark(warning: WarningOutline, { latitude, longitude }: ResolvedLocation, nearKm?: number): { isAway?: true } {
  const isAway = placeOf(warning, latitude, longitude) === 'elsewhere' && !(nearKm !== undefined && isWithinKm(warning, latitude, longitude, nearKm));
  return isAway ? { isAway } : {};
}

/**
 * MET Norway's warnings in force. Beside MeteoAlarm's list (`listed`) only those that it does not have: by the identifier
 * alone, and one without an identifier always stays.
 */
function metAlertsInForce(list: MetAlertsList, listed: readonly MeteoAlarmWarning[] = []): MetAlertsEntry[] {
  const known = new Set(listed.map(({ identifier }) => identifier));
  return list.entries.filter(({ id, state }) => state === 'inForce' && (id === undefined || !known.has(id)));
}

/**
 * `listed`: MeteoAlarm's warnings, in the answer that has them. That answer prints a warning in another form than one made
 * without them (a block or a line, a line or only a count), so its words never stand for those of the other. It alone has
 * the margin `nearKm`; the other one has a warning beside the point in a line on those elsewhere.
 */
function metAlertsPartView(list: MetAlertsList, resolved: ResolvedLocation, listed?: readonly MeteoAlarmWarning[], nearKm?: number): PartView {
  const idsOf = (entries: readonly MetAlertsEntry[]): string[] => warningIds(entries, ({ id }) => id);
  const printed = metAlertsInForce(list, listed);
  const ids = idsOf(printed);
  return {
    shown: idsOf(metAlertsInForce(list)),
    printed: printed.map((entry, index) => ({
      id: ids[index], words: JSON.stringify([listed !== undefined, entry]), endsMs: capInstantMs(entry.expires), ...awayMark(entry, resolved, nearKm)
    })),
    over: list.entries.flatMap(({ id, state }) => (state === 'inForce' ? [] : id ?? [])),
    whole: !list.trimmed
  };
}

/** NVE's avalanche danger: a level and not a warning, also when it could not be read. */
async function avalanchePart(read: Promise<Settled<AvalancheForecast>> | undefined): Promise<BesidePart | undefined> {
  const beside = await besidePart('avalanche', read, forecast => {
    const days = forecast.state === 'region' ? forecast.days : [];
    return {
      shown: days.flatMap(day => (day.state === 'none' || day.state === 'unreadable' ? [] : `avalanche ${day.date}`)),
      printed: days.flatMap(day => (day.state === 'unreadable' ? [] : { id: day.date, words: JSON.stringify(day) })),
      firstDay: days[0]?.date,
      whole: days.every(day => day.state !== 'unreadable')
    };
  });
  return beside && { ...beside, part: { ...beside.part, isLevel: true } };
}

/** `beside` as an addition: a level that only a later try has must not cost a MeteoAlarm warning that only an earlier one has. */
const asAddition = (beside: BesidePart | undefined): BesidePart | undefined =>
  beside && { ...beside, part: { ...beside.part, isAddition: true } };

/** SLF's avalanche danger. An answer that cannot be known for the place is a failed read. */
async function slfPart(read: Promise<Settled<SlfAnswer>> | undefined): Promise<BesidePart | undefined> {
  return asAddition(await besidePart('slf-avalanche', read, answer => ({
    shown: answer.state === 'rated' ? answer.levels.map(({ level }) => `slf ${answer.startMs} ${level}`) : []
  })));
}

/**
 * The avalanche danger in Austria and Italy. It lacks something when a read failed, today's file of AINEVA too, or when
 * nothing can be known for the place. A level that could not be read inside a file is no reason to ask again, but such an
 * answer is not whole: a level that an earlier try had and this one lacks is not over.
 */
async function regionalAvalanchePart(read: RegionalOutcome | undefined): Promise<BesidePart | undefined> {
  const failures = [...(read?.reads.values() ?? [])].flatMap(one => (one.ok ? [] : one.error));
  const isLacking = failures.length > 0 || read?.answer.state === 'unread' || read?.answer.todayUnread !== undefined;
  const next = read?.answer.next;
  const mayLackLevel =
    (read?.answer.state === 'rated' && read.answer.mayBeHigher) || next?.state === 'unread' || (next?.state === 'rated' && next.mayBeHigher);
  return asAddition(read && {
    part: readPart('regional-avalanche', { shown: read.answer.levelIds, missing: isLacking ? 1 : 0, whole: !isLacking && !mayLackLevel }),
    // One that failed is a reason to ask again, also beside one whose request still runs.
    busy: failures.length > 0 && !read.answer.todayUnread && failures.every(error => error instanceof SectionWaitExpiredError)
  });
}

/** When a warning of NVE ends in every language; undefined when one of those ends is not certain. */
function nveEndMs({ allExpires }: LandslideWarning): number | undefined {
  const ends = allExpires.map(capInstantMs).filter(end => end !== undefined);
  return ends.length > 0 && ends.length === allExpires.length ? Math.max(...ends) : undefined;
}

/** NVE's landslide or flood warnings. A message that could not be read is one more to ask for. */
const nvePart = (
  hazard: NveHazard,
  read: Promise<Settled<LandslideList>> | undefined,
  resolved: ResolvedLocation
): Promise<BesidePart | undefined> =>
  besidePart(`nve-${hazard}`, read, list => {
    const current = currentLandslides(list.warnings, Date.now());
    const unreadIds = warningIds(list.unread, ({ identifier }) => identifier);
    // A number that the list still has is not over, whatever another message says of it.
    const standing = new Set([...list.warnings, ...list.unread].map(({ identifier }) => identifier));
    return {
      shown: warningIds(current, ({ identifier }) => identifier),
      printed: [
        ...current.map(warning => ({
          id: warning.identifier, words: JSON.stringify(warning), endsMs: nveEndMs(warning), ...awayMark(warning, resolved, NEAR_OUTLINE_KM)
        })),
        ...list.unread.map(({ title }, index) => ({ id: unreadIds[index], title: singleLineText(title) }))
      ],
      over: [...list.notCounted.flatMap(({ identifier }) => identifier ?? []), ...(list.withdrawn ?? []).filter(number => !standing.has(number))],
      missing: list.unread.length > 0 ? 1 : 0
    };
  });

/** The Environment Canada marine read, started through `settle` before any main read is awaited. */
type PendingMarine = Promise<Settled<GeoMetMarineFeature[]>>;

/**
 * Await a started marine read and match it to the point. Contract (F2): a failed read is
 * `{ ok: false }`, rendered as the stated failure line, never as "no warning". Logged once here
 * unless the service already logged it (I12).
 */
async function readMarine(resolved: ResolvedLocation, pending: PendingMarine): Promise<MarineReadResult> {
  const outcome = await pending;
  if (!outcome.ok) {
    if (!wasLogged(outcome.error)) {
      logger.warn('Environment Canada marine warnings unavailable', {
        service: 'GeoMet',
        ...describeErrorForLogging(outcome.error)
      });
    }
    return { ok: false };
  }
  return { ok: true, zones: matchMarineZones(resolved.latitude, resolved.longitude, outcome.value) };
}

/**
 * The marine section for an answer whose own renderer has a footer of its own (the unknown-country
 * NOAA, Google and not-covered answers, I10): after a blank line, with MARINE-ATTR as its last line.
 * A failure line carries no attribution: nothing from Environment Canada is shown beside it.
 * `''` when there is no section.
 */
function appendedMarineSection(marine: MarineReadResult, timeFormat: TimeFormat): string {
  const section = formatMarineSection(marine, { attribution: marine.ok, timeFormat });
  return section === '' ? '' : `\n${section.replace(/\n+$/, '')}\n`;
}

/**
 * The link and the disclaimer that MeteoAlarm's terms ask of every redistributor (section 5, read
 * 2026-12-24). The quoted part is MeteoAlarm's own text: do not reword it. Printed under every MeteoAlarm
 * answer.
 */
const METEOALARM_DELAY_NOTICE =
  '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are possible. For the most up-to-date awareness information as published by the participating National Meteorological and Hydrological Services, please refer to www.meteoalarm.org."*';

/** Under a verdict that speaks for MeteoAlarm only, beside the section of the flood warnings. */
const FLOODS_BELOW = '*Flood warnings are reported separately, in the Environment Agency section below.*\n\n';

/** Where a reader finds all warnings of a country that is read from the full feed. */
function whereToLook(feed: MeteoAlarmCountryFeed): string {
  return `see https://www.meteoalarm.org or ${feed.service ?? 'the national weather service'}.`;
}

/**
 * What MeteoAlarm's short list leaves out, on every answer made from it, with or without warnings. For the
 * Netherlands it is the only source; for the others it stands in for a full feed that did not arrive.
 */
function shortListNote(feed: MeteoAlarmCountryFeed, listUpdated: string | undefined): string {
  const time = formatPublishedTime(listUpdated);
  const updated = time ? ` (updated ${time})` : '';
  const country = withArticle(feed.name);
  const source = feed.source === 'atom'
    ? `This answer uses MeteoAlarm's short list for ${country}${updated}.`
    : `MeteoAlarm's full list for ${country} did not arrive, so this answer uses its short list${updated}.`;
  const page = feed.officialPages
    ? `see ${feed.service ?? 'the national weather service'}: ${feed.officialPages}`
    : whereToLook(feed);
  return (
    `*${source} The list covers today and normally tomorrow; warnings that start later and warnings with ` +
    `no end time are not in it. For all warnings, ${page}*\n\n`
  );
}

/**
 * MeteoAlarm's own failure with the sentence that it is no all-clear, and where to look. The Dutch errors have
 * both from the service. Any other error is passed on as the same object, so that its text keeps its own way
 * to the caller (`errorTextForCaller`).
 */
function withWhereToLook(error: unknown, feed: MeteoAlarmCountryFeed | undefined): unknown {
  if (!feed || feed.source === 'atom' || !(error instanceof MeteoAlarmRequestError)) {
    return error;
  }
  return new MeteoAlarmRequestError(
    `${error.message}. This is not an all-clear. For the official warnings, ${whereToLook(feed)}`,
    error.transient,
    error.fault
  );
}

/**
 * The first and the last time of issue of the counted warnings, for `detail: "summary"`: MeteoAlarm's terms ask
 * for the time of issue in every form. One time where the two read the same; a time that names no certain
 * moment is left out.
 */
function issuedRangeLine(warnings: ReadonlyArray<{ sent?: string }>): string {
  const times = warnings
    .map(({ sent }) => ({ ms: capInstantMs(sent), text: formatPublishedTime(sent) }))
    .filter((time): time is { ms: number; text: string } => time.ms !== undefined && time.text !== undefined)
    .sort((a, b) => a.ms - b.ms);
  const first = times[0]?.text;
  const last = times[times.length - 1]?.text;
  return `**Issued:** ${first === undefined ? 'not stated' : first === last ? first : `${first} to ${last}`}\n`;
}

/**
 * One MeteoAlarm warning. `areaNote` is set only where the warnings are matched to the point, for one that stands
 * with those for the point although it is not known to be drawn over it. It says why.
 */
function meteoAlarmBlock(warning: MeteoAlarmWarning, detail: Detail, areaNote?: string): string {
  const colour = singleLineText(warning.colour);
  const severity = singleLineText(warning.severity);
  const colourSuffix = colour
    ? ` — ${capitalize(colour)}${severity ? ` (${severity})` : ''}`
    : '';
  // Yellow never raises the circle here: an answer with no orange or red warning stays as it was.
  const raised = ['red', 'orange'].includes(warning.colour ?? '') ? strongerSeverity(warning.severity, warning.colour) : warning.severity;
  let output = `${capSeverityEmoji(raised)} **${singleLineText(warning.event) ?? 'Weather warning'}**${colourSuffix}\n`;
  output += `\n---\n`;

  const headline = singleLineText(warning.headline);
  if (headline) {
    output += `**Headline:** ${headline}\n`;
  }
  output += `**Severity:** ${severity ?? 'Unknown'} | **Urgency:** ${singleLineText(warning.urgency) ?? 'Unknown'} | **Certainty:** ${singleLineText(warning.certainty) ?? 'Unknown'}\n`;
  const areas = singleLineList(warning.areaDesc);
  if (areas.length > 0) {
    output += `**Area:** ${joinNames(areas)}\n`;
  }
  if (areaNote !== undefined) {
    output += `**Area note:** ${areaNote}\n`;
  }
  // The issue time is always shown — a MeteoAlarm licence term.
  output += `**Issued:** ${formatPublishedTime(warning.sent) ?? 'not stated'}\n`;
  const onset = formatPublishedTime(warning.onset);
  if (onset) {
    output += `**Onset:** ${onset}\n`;
  }
  const expires = formatPublishedTime(warning.expires);
  if (expires) {
    output += `**Expires:** ${expires}\n`;
  }

  // CAP text renders verbatim (licence term): description at full only,
  // instruction at standard+full — the NOAA detail contract.
  if (detail === 'full' && hasText(warning.description)) {
    output += `\n**Description:**\n${fenceRawText(warning.description)}\n`;
  }
  if (hasText(warning.instruction)) {
    output += `\n**Instructions:**\n${fenceRawText(warning.instruction)}\n`;
  }
  const senderName = singleLineText(warning.senderName);
  if (senderName) {
    output += `\n**Sender:** ${senderName}\n`;
  }
  output += `\n`;
  return output;
}

/**
 * Which warnings of one group are shown, in the order of the group, and which are only counted. Each kind has the
 * limit of `detail` for itself: those over the point (no area note), and those with the same area note. So a
 * warning beside the point, or one that may apply there, never takes the place of one over it, and none that
 * stood within one shared limit is left out. `more` is added to each limit.
 */
function splitAtLimits<T>(
  group: readonly T[],
  detail: Detail,
  areaNotes?: ReadonlyMap<T, string>,
  more = 0
): { shown: T[]; remainder: T[] } {
  const cap = (detail === 'full' ? FULL_DISPLAY_CAP : STANDARD_DISPLAY_CAP) + more;
  const shown: T[] = [];
  const remainder: T[] = [];
  const counts = new Map<string | undefined, number>();
  for (const warning of group) {
    const kind = areaNotes?.get(warning);
    const before = counts.get(kind) ?? 0;
    counts.set(kind, before + 1);
    (before < cap ? shown : remainder).push(warning);
  }
  return { shown, remainder };
}

/** "Area: A" or "Areas: A; B; and 3 more; 1 with no area": at most `AREA_NAMES_CAP` names and `AREA_NAMES_CHARS` characters. */
function boundedAreas(warnings: readonly MeteoAlarmWarning[]): string {
  const names = [...areasOf(warnings).values()].map(({ name }) => cutHazardName(hazardName(name) ?? 'not named'));
  const printed: string[] = [];
  let chars = 0;
  for (const name of names.slice(0, AREA_NAMES_CAP)) {
    chars += name.length;
    if (chars > AREA_NAMES_CHARS) {
      break;
    }
    printed.push(name);
  }
  const withoutArea = warnings.filter(({ areaDesc }) => singleLineList(areaDesc).length === 0).length;
  const parts = [
    ...printed,
    ...(names.length > printed.length ? [`and ${names.length - printed.length} more`] : []),
    ...(withoutArea > 0 ? [`${withoutArea} with no area`] : [])
  ];
  return `Area${warnings.length > 1 ? 's' : ''}: ${joinNames(parts)}`;
}

/**
 * "Onset: A" or "Onset: between A and B", from the first to the last. Only a time that names a certain moment has a place
 * in that order, so one with no time zone is counted apart and never stands for the first or the last. One that is missing
 * or cannot be read is counted too. None of them is printed.
 */
function timeSpan(label: string, values: ReadonlyArray<string | undefined>): string {
  const readable = values.flatMap(value => {
    const { text, isTime } = lineTime(label, value);
    return text !== undefined && isTime ? [{ text, ms: capInstantMs(value) }] : [];
  });
  const times = readable
    .filter((time): time is { text: string; ms: number } => time.ms !== undefined)
    .sort((a, b) => a.ms - b.ms);
  const noZone = readable.length - times.length;
  const unclear = values.length - readable.length;
  if (times.length === 0 && noZone === 0) {
    return `${label}: not given or not clear`;
  }
  const [first, last] = [times[0], times[times.length - 1]];
  const span = first === undefined
    ? 'not clear'
    : first.ms === last.ms || first.text === last.text ? first.text : `between ${first.text} and ${last.text}`;
  const others = [...(noZone > 0 ? [`${noZone} without a time zone`] : []), ...(unclear > 0 ? [`${unclear} not given or not clear`] : [])];
  return `${label}: ${span}${others.length > 0 ? ` (${others.join(', ')})` : ''}`;
}

/**
 * At detail="summary", which shows no warning: the areas and the times of those of the highest colour among `warnings`,
 * as a paragraph. Only red or orange, '' otherwise. With `point` they are the group for the
 * point (`pointGroups`), and the line says so, and how many of them are not drawn over it, by the same `areaNotes` as the
 * blocks; without it they are the list of a whole country, and the line makes no such claim. Like the line of hazards it is never in the private note.
 */
function gravestColourLine(
  warnings: readonly MeteoAlarmWarning[],
  point?: { areaNotes: ReadonlyMap<MeteoAlarmWarning, string>; nearKm: number | undefined }
): string {
  const top = ['red', 'orange'].find(level => warnings.some(({ colour }) => colour === level));
  if (top === undefined) {
    return '';
  }
  const gravest = warnings.filter(({ colour }) => colour === top);
  const notes = gravest.map(warning => point?.areaNotes.get(warning));
  const uncertain = notes.filter(note => note === UNCERTAIN_AREA_NOTE).length;
  const over = notes.filter(note => note === undefined).length;
  const places = [
    [over, 'drawn over it'], [gravest.length - over - uncertain, `within ${point?.nearKm} km, not over it`],
    [uncertain, 'with no usable area published, may apply']
  ] as const;
  const split = places.flatMap(([count, where]) => (count > 0 ? [gravest.length > 1 ? `${count} ${where}` : where] : [])).join('; ');
  const forPoint = point === undefined ? '' : over === gravest.length ? ' for your point' : ` listed for your point (${split})`;
  return (
    `*${gravest.length} ${top} warning${gravest.length > 1 ? 's' : ''}${forPoint}, in force or still to come. ${boundedAreas(gravest)}. ` +
    `${timeSpan('Onset', gravest.map(({ onset }) => onset))}. ${timeSpan('Expires', gravest.map(({ expires }) => expires))}.*\n\n`
  );
}

/**
 * Below the line on the rest of a list for a whole country: the areas of the gravest warnings that are not shown, or a
 * reader takes the shown places for all of them. Only the highest level among them (`awarenessRank`), its names bounded
 * and the others counted (`boundedAreas`). It gives no order and moves nothing.
 */
function gravestNotShownLine(shownCount: number, remainder: readonly MeteoAlarmWarning[], detail: Detail): string {
  const level = Math.min(...remainder.map(awarenessRank));
  const gravest = remainder.filter(warning => awarenessRank(warning) === level);
  const many = gravest.length > 1;
  const [{ colour }] = gravest;
  // A warning with no colour takes the rank of its severity, so a level can hold both kinds.
  const kind = colour !== undefined && ['red', 'orange', 'yellow'].includes(colour) && gravest.every(warning => warning.colour === colour)
    ? `${colour} `
    : '';
  const where = detail !== 'full' && shownCount + gravest.length <= FULL_DISPLAY_CAP
    ? `Use detail="full" to see ${many ? 'them' : 'it'}.`
    : `${detail === 'full' ? 'This answer' : 'detail="full"'} shows ${FULL_DISPLAY_CAP} warnings at most; all are on https://www.meteoalarm.org.`;
  return (
    `*${gravest.length} ${kind}warning${many ? 's' : ''}${kind === '' ? ' of the highest level among these' : ''}, ` +
    `in force or still to come, ${many ? 'are' : 'is'} not shown above. ${boundedAreas(gravest)}. ${where}*\n\n`
  );
}

/**
 * The blocks of one list of MeteoAlarm warnings up to the limits (`splitAtLimits`), then one line on the rest. `wholeCountry`
 * is for a list that is not grouped by the point: a line then names the areas of the gravest ones left out.
 */
function meteoAlarmBlocks(
  warnings: readonly MeteoAlarmWarning[],
  detail: Detail,
  areaNotes?: ReadonlyMap<MeteoAlarmWarning, string>,
  wholeCountry = false
): string {
  const { shown, remainder } = splitAtLimits(warnings, detail, areaNotes);
  return (
    shown.map(warning => meteoAlarmBlock(warning, detail, areaNotes?.get(warning))).join('') +
    (remainder.length > 0
      ? remainderNote(remainder, 'warning', detail, capSeverityRank, leftOutColours(remainder)) +
        (wholeCountry ? gravestNotShownLine(shown.length, remainder, detail) : '')
      : '')
  );
}

/**
 * Under the heading of an answer that puts the warnings for the point first, in Norway. `nearKm` is given only
 * above a warning. `allRead` means what it means in `nearCoverageNote`, and counts for an empty list too: the note
 * then says that a warning can be missing. `nveSections`: the answer has NVE's landslide warnings and its avalanche
 * danger, each in a section.
 */
function matchedCoverageNote(countryName: string, nearKm: number | undefined, allRead: boolean, nveSections: boolean): string {
  const scope = allRead
    ? `All warnings in MeteoAlarm's list for ${countryName} are included, those for your point first. They`
    : nearKm !== undefined
      ? `The MeteoAlarm warnings we could read for ${countryName} are grouped below, those for your point first. They`
      : `MeteoAlarm's list for ${countryName} was not read whole, so a warning in it can be missing here. Warnings`;
  const beside = nearKm !== undefined
    ? `a warning drawn within ${nearKm} km of your point is listed with those for your point, and one farther away can matter too`
    : 'a warning beside your point can matter too';
  const nve = nveSections
    ? 'Landslide and avalanche warnings come from NVE and were not in this list in an earlier check; they have sections of their own below.'
    : 'Avalanche warnings come from NVE (https://www.varsom.no); none was seen in this list in an earlier check.';
  return (
    `**Coverage note:** ${scope} are matched by the areas that the warning services draw. These areas are ` +
    `rough, and coastal warnings are drawn only along the shore, so ${beside}. ${nve}\n\n`
  );
}

/**
 * The same for the other countries with a margin around the drawn areas (`nearKm`). `allRead` is false when an
 * entry could not be read or the short list was used: the note then does not say that all warnings are included.
 * `floods`: the Environment Agency's section follows, with a match rule of its own.
 */
function nearCoverageNote(countryCode: string, countryName: string, nearKm: number, allRead: boolean, floods: boolean): string {
  const country = withArticle(countryName);
  const scope = !allRead
    ? `The MeteoAlarm warnings we could read for ${country} are grouped below, those for your point first.`
    : floods
      ? `This section has all warnings in MeteoAlarm's list for ${country}, those for your point first.`
      : `All warnings in MeteoAlarm's list for ${country} are included, those for your point first.`;
  return (
    `**Coverage note:** ${scope} They are matched by the areas that the warning services draw. These areas are ` +
    `rough, so a warning drawn within ${nearKm} km of your point is listed with those for your point.` +
    // The heights are in the feed, but in a unit that is not confirmed, so they are not printed.
    (countryCode === 'ch'
      ? ' Some Swiss warnings are for certain heights only, for example for the mountains, and this answer does not always say which.'
      : '') +
    (floods
      ? ` Flood warnings from the Environment Agency (England only) are matched separately to flood areas within ${EA_FLOOD_MATCH_DIST_KM} km of the point, in their own section below.`
      : '') +
    '\n\n'
  );
}

/**
 * MeteoAlarm's warnings in two groups: those for the point, then those elsewhere in the country. The first has
 * the warnings drawn over the point, those whose area is not wholly known, which may apply there (G8), and, with
 * `nearKm`, those drawn at most that far from it. The kinds are tested in that order: "not over your point" is
 * said only of a warning whose whole outline was read. The three stand mixed, in the order of `sorted`.
 *
 * **Nothing that the one list showed is lost.** `sorted` is in the order of that list and a split keeps it, so a
 * warning among its first ten is among the first ten of its own group. Each group therefore has the whole
 * display limit for itself, and its own line on the rest. In the first group each of the three
 * kinds has that limit for itself (`splitAtLimits`).
 *
 * `otherListMatches`: another list has a warning that is, or may be, for the point: MET Norway's, or NVE's on
 * landslides.
 * `allRead` as in `nearCoverageNote`; it changes a text only together with one of the other two.
 */
function pointGroups(
  sorted: readonly MeteoAlarmWarning[],
  { latitude, longitude }: ResolvedLocation,
  countryName: string,
  detail: Detail,
  { otherListMatches, nearKm, allRead }: { otherListMatches: boolean; nearKm?: number; allRead: boolean }
): { forPoint: string; elsewhere: string } {
  const forPoint: MeteoAlarmWarning[] = [];
  const elsewhere: MeteoAlarmWarning[] = [];
  const areaNotes = new Map<MeteoAlarmWarning, string>();
  let uncertain = 0;
  let near = 0;
  for (const warning of sorted) {
    const place = placeOf(warning, latitude, longitude);
    if (place === 'over') {
      forPoint.push(warning);
    } else if (place === 'uncertain') {
      uncertain++;
      areaNotes.set(warning, UNCERTAIN_AREA_NOTE);
      forPoint.push(warning);
    } else if (nearKm !== undefined && isWithinKm(warning, latitude, longitude, nearKm)) {
      near++;
      areaNotes.set(warning, nearAreaNote(nearKm));
      forPoint.push(warning);
    } else {
      elsewhere.push(warning);
    }
  }

  const blocks = (group: readonly MeteoAlarmWarning[]): string =>
    detail === 'summary' ? '' : meteoAlarmBlocks(group, detail, areaNotes);
  const country = withArticle(countryName);
  const margin = nearKm === undefined ? '' : ` or within ${nearKm} km${allRead ? '' : ' among the warnings we could read'}`;
  let first = forPoint.length > 0
    ? `**For your point: ${forPoint.length}** (${colourCounts(forPoint)})\n\n` +
      (detail === 'summary' ? paragraph(hazardCountLine(forPoint.map(warning => singleLineText(warning.event)))) : '')
    : otherListMatches
      ? allRead
        ? "**For your point: none in MeteoAlarm's list.**\n\n"
        : '**For your point: none among the MeteoAlarm warnings we could read.**\n\n'
      : `**For your point: none drawn over it${margin}. This is not an all-clear.** The warnings below are elsewhere in ${country}, and one beside your point can matter too.\n\n`;
  first += nearCountLine(near, nearKm);
  first += uncertainCountLine(uncertain);
  first += detail === 'summary'
    ? paragraph(gravestWarnings(forPoint, warning => warning, warning => ({
      name: warning.event,
      note: areaNotes.get(warning),
      times: [lineTime('Onset', warning.onset), lineTime('Expires', warning.expires)]
    })).lines) + gravestColourLine(forPoint, { areaNotes, nearKm })
    : '';
  return {
    forPoint: first + blocks(forPoint),
    elsewhere: elsewhere.length > 0
      ? `**Elsewhere in ${country}: ${elsewhere.length}** (${colourCounts(elsewhere)})\n\n${blocks(elsewhere)}`
      : ''
  };
}

const STANDARD_DETAIL_LINE =
  '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n';

/** How long an answer waits for MET Norway's list, from its start beside MeteoAlarm's request. */
const METALERTS_WAIT_MS = 10_000;

interface MetNorwayParts {
  /** What is wrong with the list, for above the headline; '' for one that is whole and current. */
  notes: string;
  /** Holds a warning that MeteoAlarm lacks and that is, or may be, on the mainland or its coast. */
  hasMainlandWarning: boolean;
  /** Whether an empty MeteoAlarm list may keep its ✅. */
  confirmsQuiet: boolean;
  /** Holds a warning that MeteoAlarm lacks and that is, or may be, for the point. */
  matchesPoint: boolean;
  /** Those over the point or within the margin as blocks, those of uncertain area as lines. */
  onlyHere: string;
  /** Whether `onlyHere` has blocks at a higher detail level. */
  hasBlocks: boolean;
  /** One line on those drawn elsewhere. */
  elsewhere: string;
  /** The credit, for every answer that read the list. */
  footer: string;
  /** The identifiers of the warnings that these texts print by name. */
  named: readonly string[];
}

/** The identifiers of `entries`, all printed; one with neither title nor event is not named by its line. */
const namedIds = (entries: readonly MetAlertsEntry[]): string[] =>
  entries.flatMap(({ id, title, event }) => (id !== undefined && (singleLineText(title) ?? singleLineText(event)) !== undefined ? id : []));

/**
 * What MET Norway's own list adds to MeteoAlarm's answer for mainland Norway: the warnings in force that are
 * not in MeteoAlarm's list. On 21 February 2025 three ice warnings on land, one of them over Oslo, were missing
 * from its short list (the full feed of that day is not archived). A warning counts as missing by its identifier alone, and one without an identifier always does, so that
 * a wrong comparison shows a warning twice and never hides one.
 *
 * With `nearKm` a warning that is drawn whole and at most that far from the point stands with those over it, in one
 * order and with a limit of their own, as in `pointGroups`. It takes the ✅ away too, also when it lies outside the box of the
 * mainland: a ✅ never stands above a warning for the point.
 *
 * **Contract.** A list that failed, came late, was cut or is old says so and takes the ✅ away. It is no error
 * result, because MeteoAlarm's answer stands. Ended and test entries say nothing here.
 */
function metNorwayParts(
  outcome: Settled<MetAlertsList>,
  listed: readonly MeteoAlarmWarning[],
  { latitude, longitude }: ResolvedLocation,
  detail: Detail,
  nearKm: number | undefined,
  nowMs: number
): MetNorwayParts {
  if (!outcome.ok) {
    return {
      notes: "⚠️ *MET Norway's own list could not be read, so a warning that MeteoAlarm lacks may be missing here.*\n\n",
      hasMainlandWarning: false,
      confirmsQuiet: false,
      matchesPoint: false,
      onlyHere: '',
      hasBlocks: false,
      elsewhere: '',
      footer: '',
      named: []
    };
  }

  const list = outcome.value;
  // A new array, so the sort never touches the list that is held for the next call.
  const missing = metAlertsInForce(list, listed).sort(compareByColourThenSeverity);
  const forPoint: MetAlertsEntry[] = [];
  const uncertain: MetAlertsEntry[] = [];
  const elsewhere: MetAlertsEntry[] = [];
  const areaNotes = new Map<MetAlertsEntry, string>();
  for (const entry of missing) {
    const place = placeOf(entry, latitude, longitude);
    if (place === 'over') {
      forPoint.push(entry);
    } else if (place === 'uncertain') {
      uncertain.push(entry);
    } else if (nearKm !== undefined && isWithinKm(entry, latitude, longitude, nearKm)) {
      areaNotes.set(entry, nearAreaNote(nearKm));
      forPoint.push(entry);
    } else {
      elsewhere.push(entry);
    }
  }
  const near = areaNotes.size;

  let onlyHere = '';
  const named: MetAlertsEntry[] = detail === 'summary' ? [] : uncertain.slice(0, METALERTS_LINE_CAP);
  if (forPoint.length > 0) {
    onlyHere += `**Only in MET Norway's own list, ${near > 0 ? 'for' : 'drawn over'} your point: ${forPoint.length}** (${colourCounts(forPoint)})\n\n`;
    onlyHere += detail === 'summary' ? metAlertsHazards(forPoint) : '';
    onlyHere += nearCountLine(near, nearKm);
    onlyHere += detail === 'summary' ? metAlertsGravest(forPoint, areaNotes) : '';
    if (detail !== 'summary') {
      const { shown, remainder } = splitAtLimits(forPoint, detail, areaNotes);
      named.push(...shown);
      onlyHere += shown.map(entry => metAlertsBlock(entry, detail, areaNotes.get(entry))).join('');
      onlyHere += remainder.length > 0
        ? remainderNote(remainder, 'warning', detail, capSeverityRank, leftOutColours(remainder))
        : '';
    }
  }
  if (uncertain.length > 0) {
    onlyHere += `**Only in MET Norway's own list, area uncertain (may apply here):** ${colourCounts(uncertain)}\n\n`;
    onlyHere += detail === 'summary' ? metAlertsHazards(uncertain) : metAlertsLines(uncertain, METALERTS_LINE_CAP, METALERTS_NO_AREA_MARK);
  }

  const box = mainlandNorwayBox();
  const hasMainlandWarning = missing.some(
    entry => !entry.outlineComplete || box === undefined || entry.rings.some(ring => touches(ring, box))
  );
  const updated = metAlertsTime(list.updated);
  return {
    notes: metAlertsListNotes(list, nowMs),
    hasMainlandWarning,
    confirmsQuiet: !hasMainlandWarning && near === 0 && !list.trimmed && metAlertsAge(list.updated, nowMs) === 'current',
    matchesPoint: forPoint.length + uncertain.length > 0,
    onlyHere,
    hasBlocks: forPoint.length > 0,
    elsewhere: elsewhere.length > 0
      ? `*MET Norway's own list has ${elsewhere.length} more ${elsewhere.length === 1 ? 'warning' : 'warnings'} in force or announced that ${elsewhere.length === 1 ? 'is' : 'are'} not in MeteoAlarm's list, ${elsewhere.length === 1 ? 'not' : 'none'} drawn over your point (${colourCounts(elsewhere)}): ${YR_WARNINGS}*\n\n` +
        (detail === 'summary' ? metAlertsHazards(elsewhere) : '')
      : '',
    footer: `*Also read: MET Norway, MetAlerts (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/).${updated ? ` List of ${updated}.` : ''}*\n`,
    named: namedIds(named)
  };
}

/** What this file reads of NVE's avalanche service. */
type AvalancheReader = Pick<AvalancheForecastService, 'getForecastAt'>;

/** How long an answer waits for NVE, both requests together, from their start beside the main request. */
const AVALANCHE_WAIT_MS = 10_000;

/**
 * Start NVE's read before the main request is awaited. `settle` attaches its handlers now, so a failure of the
 * main request leaves no unhandled rejection. A late answer is not stopped: it is held for the next call.
 */
function startAvalancheRead(
  service: AvalancheReader | undefined,
  { latitude, longitude }: ResolvedLocation
): Promise<Settled<AvalancheForecast>> | undefined {
  return service && settle(withinSectionWait(AVALANCHE_WAIT_MS, () => service.getForecastAt(latitude, longitude)));
}

/** The texts for a started read; undefined where NVE is not asked. */
async function avalancheAnswer(
  pending: Promise<Settled<AvalancheForecast>> | undefined,
  detail: Detail
): Promise<AvalancheParts | undefined> {
  const outcome = await pending;
  // The service has logged each of its own failures.
  if (outcome?.ok === false && !(outcome.error instanceof AvalancheForecastError)) {
    if (outcome.error instanceof SectionWaitExpiredError) {
      logger.warn('NVE avalanche forecast not ready in time', { service: 'NVE', limitMs: AVALANCHE_WAIT_MS });
    } else {
      logger.warn('NVE avalanche forecast unavailable', { service: 'NVE', ...describeErrorForLogging(outcome.error) });
    }
  }
  return outcome && avalancheParts(outcome, detail);
}

/** What this file reads of SLF's avalanche service. */
type SlfReader = Pick<SlfBulletinService, 'getBulletinAt'>;

/** Start SLF's read before the main request is awaited, as `startAvalancheRead` does, with the same limit. */
function startSlfRead(
  service: SlfReader | undefined,
  { latitude, longitude }: ResolvedLocation
): Promise<Settled<SlfAnswer>> | undefined {
  return service && settle(withinSectionWait(AVALANCHE_WAIT_MS, () => service.getBulletinAt(latitude, longitude)));
}

/** What this file reads of the avalanche services of Austria and Italy. */
type RegionalAvalancheReader = Pick<RegionalAvalancheService, 'getBulletin'>;
type RegionalReads = ReadonlyMap<AvalancheServiceId, RegionalRead>;
interface RegionalOutcome {
  reads: RegionalReads;
  answer: RegionalAnswer;
}

/** How long an answer waits for each of these services, from its start beside the main request. */
const REGIONAL_AVALANCHE_WAIT_MS = 6_000;

/**
 * Find the avalanche region of the point, and start one read for each of its services before the main request is awaited,
 * as `startAvalancheRead` does. Undefined where there is no such service in the country.
 */
function startRegionalReads(
  service: RegionalAvalancheReader | undefined,
  { latitude, longitude }: ResolvedLocation,
  country: string
): { place: AvalanchePlace; reads: Promise<RegionalReads> } | undefined {
  const place = service && avalanchePlaceAt(latitude, longitude, country);
  if (!service || !place) {
    return undefined;
  }
  const ids = new Set(place.regions.map(region => region.service).filter(isReadService).map(({ id }) => id));
  const read = async (id: ReadAvalancheServiceId): Promise<[AvalancheServiceId, Settled<RegionalBulletinList>]> => {
    const outcome = await settle(withinSectionWait(REGIONAL_AVALANCHE_WAIT_MS, () => service.getBulletin(id)));
    // The service has logged each of its own failures.
    if (!outcome.ok && outcome.error instanceof SectionWaitExpiredError) {
      logger.warn('Regional avalanche bulletin not ready in time', { service: id, limitMs: REGIONAL_AVALANCHE_WAIT_MS });
    } else if (!outcome.ok && !(outcome.error instanceof RegionalAvalancheError)) {
      logger.warn('Regional avalanche bulletin unavailable', { service: id, ...describeErrorForLogging(outcome.error) });
    }
    return [id, outcome];
  };
  return { place, reads: Promise.all([...ids].map(read)).then(outcomes => new Map(outcomes)) };
}

/** The result of a started read. The texts are made later, at the clock after the last wait (`slfParts`). */
async function slfOutcome(pending: Promise<Settled<SlfAnswer>> | undefined): Promise<Settled<SlfAnswer> | undefined> {
  const outcome = await pending;
  // The service has logged each of its own failures.
  if (outcome?.ok === false && !(outcome.error instanceof SlfBulletinError)) {
    if (outcome.error instanceof SectionWaitExpiredError) {
      logger.warn('SLF avalanche bulletin not ready in time', { service: 'SLF', limitMs: AVALANCHE_WAIT_MS });
    } else {
      logger.warn('SLF avalanche bulletin unavailable', { service: 'SLF', ...describeErrorForLogging(outcome.error) });
    }
  }
  return outcome;
}

/** What this file reads of NVE's landslide service, and of its twin for floods. */
type LandslideReader = Pick<LandslideWarningsService, 'getWarnings'>;

/**
 * How long an answer waits for NVE's landslide list and its documents, from their start beside the main request, and
 * for the flood list, from the failure of MeteoAlarm.
 */
const LANDSLIDE_WAIT_MS = 10_000;

/** Start NVE's landslide read before the main request is awaited, as `startAvalancheRead` does. */
function startLandslideRead(service: LandslideReader | undefined): Promise<Settled<LandslideList>> | undefined {
  return service && settle(withinSectionWait(LANDSLIDE_WAIT_MS, () => service.getWarnings()));
}

/** The line on landslides, or on floods, above the headline. `hintsDetail`: another part says how to ask for more detail. */
function landslideTopLine(landslide: LandslideParts | undefined, hintsDetail: boolean): string {
  return (hintsDetail ? landslide?.topLineBesideHint : undefined) ?? landslide?.topLine ?? '';
}

/** In place of the ✅ of an answer without weather warnings (`noneListed`), when the landslide list takes it away. */
function landslideHeadline(reason: Exclude<LandslideParts['allClear'], 'keep'>, noneListed: string): string {
  switch (reason) {
    case 'listed':
      return `ℹ️ **${noneListed}, but NVE has landslide warnings in force or announced. This is not an all-clear.** See below.\n\n`;
    case 'unread':
      return `ℹ️ **${noneListed}. NVE's landslide warnings could not be read whole, so this is not an all-clear.**\n\n`;
    case 'notNormal':
      return `ℹ️ **${noneListed}. NVE's landslide list has a message that is not a normal warning, so this is not an all-clear.** See below.\n\n`;
  }
}

/** The result of a started read. The texts are made later, at the clock after the last wait (`landslideParts`). */
async function landslideOutcome(
  pending: Promise<Settled<LandslideList>> | undefined,
  hazard: NveHazard = 'landslide'
): Promise<Settled<LandslideList> | undefined> {
  const outcome = await pending;
  // The service has logged each of its own failures.
  if (outcome?.ok === false && !(outcome.error instanceof LandslideWarningsError)) {
    if (outcome.error instanceof SectionWaitExpiredError) {
      logger.warn(`NVE ${hazard} warnings not ready in time`, { service: 'NVE', limitMs: LANDSLIDE_WAIT_MS });
    } else {
      logger.warn(`NVE ${hazard} warnings unavailable`, { service: 'NVE', ...describeErrorForLogging(outcome.error) });
    }
  }
  return outcome;
}

/**
 * MeteoAlarm (Europe) renderer — CAP-shaped, so visually close to the NOAA
 * blocks. Licence terms honoured here: CAP text verbatim, the issue time
 * always shown, EUMETNET – MeteoAlarm + national service attribution.
 *
 * For `gb`, when an Environment Agency service is passed, the EA flood
 * warnings request starts beside MeteoAlarm's and renders its own section
 * before the footer: an EA failure is a stated not-an-all-clear line beside
 * MeteoAlarm's intact answer (no `isError`), and a MeteoAlarm failure still
 * propagates exactly as without it. With the EA section present, the page is
 * two sibling `##` sections, one per source, each with its own scope line and
 * verdict: the MeteoAlarm heading, coverage note, verdict and count line name
 * MeteoAlarm, so its all-clear never reads as covering the flood section.
 * Without the EA section (every other country, and `gb` with no service) the
 * page has one part, with the plain heading, verdict and count line.
 *
 * Non-warning entries (green, MeteoAlarm's own "no warning" level, or marked
 * `AllClear` with proof in the entry that it is over; `isMeteoAlarmNonWarning`)
 * are never listed or counted; one line under the verdict states how many there were.
 *
 * Entries that hold a warning, or may hold one, but could not be read (`unreadableCount`) are in
 * neither count. One line above the verdict states how many there were, at
 * every detail level, and an answer that lists nothing then has ℹ️ and never
 * ✅. It is a disclosure on an answer, so there is no `isError`.
 *
 * An answer made from MeteoAlarm's short list **never has a ✅**: that list leaves out some warnings. Each such
 * answer says so above the verdict, with the time of the list and where to look. Two signs, and either is
 * enough: `feed.source === 'atom'` (the Netherlands, always read this way, so a missing time cannot bring the ✅
 * back) and `listUpdated` (any other country, whose full feed did not arrive).
 *
 * At a place that the feed is not seen to serve (the Golan Heights, Malta; `unservedAlertPlaces.ts`) the
 * plain ✅ gives way to a not-an-all-clear line with the reason. An empty answer with an unreadable entry or
 * from a short list keeps its own text, and the reason follows it. Warnings in force are listed as usual.
 *
 * In a country with `nearKm` the warnings for the point come first (`pointGroups`): those drawn over it, within
 * the margin, or with an area that is not wholly known. Every warning of the country stays in the answer, and an
 * empty answer is the same as without the groups: no ✅ comes from them. Only in Norway its note and its headline
 * have words of their own when MeteoAlarm's list was not read whole. With `metAlertsService` (passed for `no`
 * only) MET Norway's own list is read beside MeteoAlarm's, and the warnings that only it holds are added, with the
 * same margin (`metNorwayParts`). The ✅ needs both lists. Without that service Norway has no margin and no groups.
 *
 * **A MeteoAlarm failure there** (a `MeteoAlarmRequestError`, never a fault of the program) is answered from the
 * other official lists when one of them holds a warning. With `floodService` (passed for `no` only) NVE's flood
 * warnings are asked for at that moment, and never otherwise, because MeteoAlarm's list has them. All reads settle,
 * and then:
 * - MET Norway's list was read, and it has a warning in force that is, or may be, on the mainland or its coast, or
 *   NVE has a flood or landslide warning for anywhere in Norway (`holdsWarning`): the answer of MET Norway's list
 *   with NVE's sections (`renderMetAlerts`);
 * - that list was not read, and NVE has such a warning: NVE's warnings alone (`renderNveOnly`);
 * - no list has one: MeteoAlarm's error stands and does not mention the other lists, because "the others are quiet"
 *   would read as good news.
 *
 * The first paragraph after the location says what is missing. It is no error result, because official warnings are
 * the answer, and some clients hide an error result. There is never a ✅ on this way. Without `floodService` only the
 * list of MET Norway can be such an answer, and nothing waits for NVE before the error.
 *
 * With `avalancheService` (passed for `no` only) NVE's avalanche danger is read beside both lists
 * (`avalancheSection.ts`): a line above the headline when a level is published, a section after the warnings, and
 * its credit. **The ✅ needs that read too:** it goes when any level is published, level 1 included, and when any
 * day could not be read. A region with no rating keeps it, with a section that says it is no all-clear. An answer
 * made without MeteoAlarm has the same three parts. A published level alone does not replace MeteoAlarm's error.
 *
 * With `landslideService` (passed for `no` only) NVE's landslide warnings are read in the same way
 * (`landslideSection.ts`), and stand before the avalanche danger in each of the three places. **The ✅ goes** when
 * one is listed anywhere in Norway, when the list or one of its documents could not be read, and for a message
 * that is no normal warning. This read never brings a ✅ back. `alsoListed` is made from the listed warnings only.
 * All reads settle first, and one clock then decides the age of MET Norway's list and which landslide warnings have
 * ended.
 *
 * With `slfService` (passed for `ch` only) SLF's avalanche danger is read beside MeteoAlarm's list (`slfSection.ts`). A
 * country has one avalanche source at most, so it takes the three places and the rule for the ✅ of NVE's: the ✅ goes
 * for any published level, level 1 included, and for a failed read, and nothing brings one back. That clock also decides
 * whether the bulletin is still valid. When MeteoAlarm fails, its error stands and does not wait for SLF.
 *
 * With `regionalAvalancheService` (passed for `at` and `it` only) the bulletin of the point's own avalanche warning service is read
 * in the same way (`regionalAvalancheSection.ts`), with a wait of 6 seconds: one file for the state, two on the edge of
 * two states. The outlines here find the state, so no service gets a place. Outside all regions and in Vorarlberg nothing
 * is asked, and the answer says so. **The ✅ goes** also in Vorarlberg, and when a bulletin ended less than 14 days ago.
 */
async function handleMeteoAlarmAlerts(
  resolved: ResolvedLocation,
  meteoAlarmService: MeteoAlarmService,
  countryCode: string,
  active_only: boolean,
  detail: Detail,
  timeFormat: TimeFormat,
  environmentAgencyService?: Pick<EnvironmentAgencyService, 'getFloodWarnings'>,
  metAlertsService?: Pick<MetAlertsService, 'getWarnings'>,
  avalancheService?: AvalancheReader,
  landslideService?: LandslideReader,
  floodService?: LandslideReader,
  slfService?: SlfReader,
  regionalAvalancheService?: RegionalAvalancheReader
): Promise<HandlerResult> {
  const feed = COUNTRY_FEEDS[countryCode];
  const countryName = feed?.name ?? regionDisplayName(countryCode);

  const startedAt = performance.now();
  // Started before MeteoAlarm's request, so the two run concurrently; `settle` attaches its
  // handlers now, so a MeteoAlarm rejection below leaves no unhandled rejection behind.
  const floods: Promise<Settled<EaFloodList>> | undefined =
    countryCode === 'gb' && environmentAgencyService
      ? settle(environmentAgencyService.getFloodWarnings(resolved.latitude, resolved.longitude))
      : undefined;
  // The same for MET Norway's own list. A late one is not stopped: it is held for the next call.
  const metNorway: Promise<Settled<MetAlertsList>> | undefined = metAlertsService
    ? settle(withinSectionWait(METALERTS_WAIT_MS, () => metAlertsService.getWarnings()))
    : undefined;

  const pendingAvalanche = startAvalancheRead(avalancheService, resolved);
  const pendingLandslides = startLandslideRead(landslideService);
  const pendingSlf = startSlfRead(slfService, resolved);
  const pendingRegional = startRegionalReads(regionalAvalancheService, resolved, countryCode);
  // The numbers of NVE's warnings that this answer prints by name, for the summary alone
  const nveNamed: string[] = [];
  const landslideAnswer = (
    outcome: Settled<LandslideList> | undefined,
    alsoListed: ReadonlySet<string>,
    nowMs: number,
    hazard: NveHazard = 'landslide'
  ): LandslideParts | undefined =>
    outcome && landslideParts(outcome, { latitude: resolved.latitude, longitude: resolved.longitude, detail, hazard, alsoListed, nowMs, named: nveNamed });

  let warnings: MeteoAlarmWarningList;
  try {
    warnings = await meteoAlarmService.getWarnings(countryCode);
  } catch (error) {
    if (floodService && error instanceof MeteoAlarmRequestError) {
      // Started before anything is awaited here, so that no other wait is added to this one.
      const pendingNveFloods = startLandslideRead(floodService);
      const metNorwayRead = await metNorway;
      const avalanche = await avalancheAnswer(pendingAvalanche, detail);
      const landslides = await landslideOutcome(pendingLandslides);
      const nveFloods = await landslideOutcome(pendingNveFloods, 'flood');
      // Read after the last wait, and once, so that what decides and what is shown are the same (G385).
      const nowMs = Date.now();
      const box = mainlandNorwayBox();
      const list = metNorwayRead?.ok ? metNorwayRead.value : undefined;
      const nveHoldsOne = [nveFloods, landslides].some(outcome => outcome !== undefined && holdsWarning(outcome, nowMs));
      if (nveHoldsOne || (list && box && hasWarningInBox(list.entries, box))) {
        if (metNorwayRead?.ok === false && metNorwayRead.error instanceof SectionWaitExpiredError) {
          logger.warn('MET Norway warning list not ready in time', { service: 'MetAlerts', limitMs: METALERTS_WAIT_MS });
        }
        logger.warn(`MeteoAlarm unavailable, answered from the ${list ? 'list of MET Norway' : 'warnings of NVE'}`, {
          service: 'MeteoAlarm',
          ...describeErrorForLogging(error)
        });
        const nve: NveParts = {
          avalanche,
          landslide: landslideAnswer(landslides, new Set(), nowMs),
          flood: landslideAnswer(nveFloods, new Set(), nowMs, 'flood')
        };
        const reason = errorTextForCaller(error);
        const metNorwayView = (read: MetAlertsList): PartView => metAlertsPartView(read, resolved);
        if (!list || !box) {
          return noteParts(
            withAlertNote(renderNveOnly(resolved, countryName, active_only, nve, reason), { parts: [], named: nveNamed }),
            [unreadPart('meteoalarm')],
            [
              besidePart('metalerts', metNorway, metNorwayView), avalanchePart(pendingAvalanche),
              nvePart('landslide', pendingLandslides, resolved), nvePart('flood', pendingNveFloods, resolved)
            ],
            startedAt
          );
        }
        const floodsBelow = nveFloods?.ok
          ? "NVE's flood warnings have a section of their own below."
          : "NVE's flood warnings could not be read either, see below.";
        const answer = renderMetAlerts(resolved, list, { name: countryName, ...box }, active_only, detail, {
          lead:
            `⚠️ **MeteoAlarm's list for ${countryName} could not be read, so this answer uses MET Norway's own list for the weather warnings. ` +
            `This is not an all-clear.** ${floodsBelow} Reason: ${reason}. ` +
            'For all warnings, see https://www.meteoalarm.org.\n\n',
          around: `elsewhere in ${countryName} or off its coast`,
          countsAway: true,
          nveNamed,
          ...nve
        });
        return noteParts(
          answer,
          [unreadPart('meteoalarm'), readPart('metalerts', metNorwayView(list))],
          [avalanchePart(pendingAvalanche), nvePart('landslide', pendingLandslides, resolved), nvePart('flood', pendingNveFloods, resolved)],
          startedAt
        );
      }
      throw withWhereToLook(error, feed);
    }
    // Any other error is a fault of the program: it passes on as it is, and nothing waits for the second list.
    const outcome = error instanceof MeteoAlarmRequestError ? await metNorway : undefined;
    const box = mainlandNorwayBox();
    if (outcome?.ok && box && hasWarningInBox(outcome.value.entries, box)) {
      logger.warn('MeteoAlarm unavailable, answered from the list of MET Norway', {
        service: 'MeteoAlarm',
        ...describeErrorForLogging(error)
      });
      const avalanche = await avalancheAnswer(pendingAvalanche, detail);
      const landslides = await landslideOutcome(pendingLandslides);
      const scope = landslides
        ? "the weather warnings below come from MET Norway's own list"
        : "this answer has only MET Norway's own warnings";
      const answer = renderMetAlerts(resolved, outcome.value, { name: countryName, ...box }, active_only, detail, {
        lead:
          `⚠️ **MeteoAlarm's list for ${countryName} could not be read, so ${scope}. This is not an all-clear.** ` +
          `NVE's flood warnings are only in MeteoAlarm's list. Reason: ${errorTextForCaller(error)}. For all warnings, see https://www.meteoalarm.org.\n\n`,
        around: `elsewhere in ${countryName} or off its coast`,
        countsAway: true,
        nveNamed,
        avalanche,
        landslide: landslideAnswer(landslides, new Set(), Date.now())
      });
      return noteParts(
        answer,
        [unreadPart('meteoalarm'), readPart('metalerts', metAlertsPartView(outcome.value, resolved))],
        [avalanchePart(pendingAvalanche), nvePart('landslide', pendingLandslides, resolved)],
        startedAt
      );
    }
    throw withWhereToLook(error, feed);
  }
  const unreadableCount = warnings.unreadableCount ?? 0;
  const unserved = unservedAlertPlace(countryCode, resolved.latitude, resolved.longitude);
  const shortList = feed !== undefined && (feed.source === 'atom' || warnings.listUpdated !== undefined);

  // Partition once, before any cap: only warnings are listed or counted. The
  // service keeps every active entry (its cache stays unfiltered, G6), so the
  // disclosure below has its count.
  const messages: MeteoAlarmWarning[] = [];
  let nonWarningCount = 0;
  for (const warning of warnings) {
    if (isMeteoAlarmNonWarning(warning)) {
      nonWarningCount++;
    } else {
      messages.push(warning);
    }
  }
  // Listed and counted. By identifier and for the private note, `messages` has each one.
  const listed = newestOfEqual(messages);
  const metOutcome = await metNorway;
  // The service has logged every other failure itself.
  if (metOutcome?.ok === false && metOutcome.error instanceof SectionWaitExpiredError) {
    logger.warn('MET Norway warning list not ready in time', { service: 'MetAlerts', limitMs: METALERTS_WAIT_MS });
  }
  const nearKm = countryCode === 'no' && !metAlertsService ? undefined : feed?.nearKm;
  const nveAvalanche = await avalancheAnswer(pendingAvalanche, detail);
  const landslides = await landslideOutcome(pendingLandslides);
  const slf = await slfOutcome(pendingSlf);
  const regionalReads = await pendingRegional?.reads;
  // Read after the last wait, so that nothing ends or grows old between the clock and the text.
  const nowMs = Date.now();
  const regional = pendingRegional && regionalReads
    ? { reads: regionalReads, answer: regionalAnswer(pendingRegional.place, regionalReads, nowMs) }
    : undefined;
  const avalanche = nveAvalanche ?? (slf && slfParts(slf, detail, nowMs, timeFormat)) ?? (regional && regionalAvalancheParts(regional.answer, detail, nowMs, timeFormat));
  const met = metOutcome && metNorwayParts(metOutcome, messages, resolved, detail, nearKm, nowMs);
  const landslide = landslideAnswer(
    landslides,
    new Set(messages.flatMap(({ identifier }) => identifier ?? [])),
    nowMs
  );

  // Rendered only when an entry was left out, so a feed with none renders as before.
  const publisher = feed?.service ?? 'the national weather service';
  const nonWarningLine = nonWarningCount > 0
    ? `*${nonWarningCount} ${nonWarningCount === 1 ? 'entry' : 'entries'} not listed: ${publisher} marks ${nonWarningCount === 1 ? 'it' : 'them'} as no warning (green on MeteoAlarm's scale) or as over.*\n\n`
    : '';

  // With the EA section (`floods` set), the MeteoAlarm head is scoped to its own source: a
  // heading, a note naming both sources' match rules, and a verdict that names MeteoAlarm.
  const place = singleLineText(resolved.location_name) ?? 'your exact location';
  let output = `# Weather Alerts — ${countryName}\n\n`;
  output += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n`;
  const allRead = unreadableCount === 0 && !shortList;
  // Only above a warning: an empty answer keeps the country-level note, because its verdict is for the country.
  const margin = listed.length > 0 ? nearKm : undefined;
  const nearNote = margin === undefined
    ? undefined
    : nearCoverageNote(countryCode, countryName, margin, allRead, floods !== undefined);
  if (floods !== undefined) {
    output += `\n## Weather warnings — MeteoAlarm${feed?.service ? ` (${feed.service})` : ''}\n\n`;
    output += nearNote ?? `**Coverage note:** MeteoAlarm warnings are matched at country level — regional filtering is not yet available — so the warnings in this section may not affect ${place}. Flood warnings from the Environment Agency (England only) are matched separately to flood areas within ${EA_FLOOD_MATCH_DIST_KM} km of the point, in their own section below.\n\n`;
  } else if (met) {
    output += `\n${matchedCoverageNote(countryName, margin, allRead, avalanche !== undefined && landslide !== undefined)}`;
  } else if (nearNote !== undefined) {
    output += `\n${nearNote}`;
  } else {
    output += `**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. Warnings below may not affect ${place}.\n\n`;
  }

  if (!active_only) {
    output += `*Note: historical alerts are not available for this region — showing current warnings only.*\n\n`;
  }

  if (unreadableCount > 0) {
    output += `⚠️ *${unreadableCount} ${unreadableCount === 1 ? 'entry' : 'entries'} in the MeteoAlarm feed could not be read and ${unreadableCount === 1 ? 'is' : 'are'} not shown — this is not an all-clear.*\n\n`;
  }

  if (shortList) {
    output += shortListNote(feed, warnings.listUpdated);
  }
  output += met?.notes ?? '';
  // At "summary" the hint to ask for more detail stands once: in the weather part, or else in this line.
  const hintsDetail = detail === 'summary' && (listed.length > 0 || (met?.matchesPoint ?? false));
  output += landslideTopLine(landslide, hintsDetail);
  output += avalanche?.topLine ?? '';

  const verdictAt = output.length;
  if (listed.length === 0) {
    const noneListed = `No active weather alert for ${countryName} in ${met ? 'the lists of MeteoAlarm and MET Norway' : "MeteoAlarm's list"}`;
    if (shortList && unreadableCount === 0) {
      output += `ℹ️ **MeteoAlarm's short list has no active weather warning for ${withArticle(countryName)}.** This is not an all-clear.\n`;
      output += floods !== undefined ? FLOODS_BELOW : '\n';
    } else if (floods !== undefined) {
      output += unreadableCount > 0
        ? `ℹ️ **No active MeteoAlarm weather warning for ${countryName} among the entries that could be read.**\n`
        : `✅ **No active MeteoAlarm weather warnings for ${countryName}.**\n`;
      output += FLOODS_BELOW;
    } else if (unserved && unreadableCount === 0) {
      output += unservedPlaceHeadline('weather alert');
      output += `*Checked against MeteoAlarm's feed for ${withArticle(countryName)}. ${unserved.reason}*\n\n`;
    } else if (met && !met.confirmsQuiet && unreadableCount === 0) {
      output += met.hasMainlandWarning
        ? `ℹ️ **MeteoAlarm lists no active weather alert for ${countryName}, but MET Norway's own list does. This is not an all-clear.**\n\n`
        : `ℹ️ **No active weather alert for ${countryName} in MeteoAlarm's list. This is not an all-clear.**\n\n`;
    } else if (landslide && landslide.allClear !== 'keep' && unreadableCount === 0) {
      // This branch and the next stand only in place of the plain ✅ below. The other empty answers have no ✅ to take away.
      output += landslideHeadline(landslide.allClear, noneListed);
    } else if (avalanche && avalanche.allClear !== 'keep' && unreadableCount === 0) {
      const quiet = `${noneListed}.`;
      output += avalanche.allClear === 'rated'
        ? `ℹ️ **${quiet}** For avalanche danger see below.\n\n`
        : `ℹ️ **${quiet} ${avalanche.quietText ?? `${avalanche.unreadText ?? "NVE's avalanche forecast"} could not be read, so this is not an all-clear.`}**\n\n`;
    } else if (met && unreadableCount > 0) {
      // MET Norway's warnings can follow, so the line speaks of MeteoAlarm's list alone.
      const noneRead = `No active weather alert for ${countryName} among the entries of MeteoAlarm's list that could be read`;
      output += met.hasMainlandWarning
        ? `ℹ️ **${noneRead}, but MET Norway's own list has a warning. This is not an all-clear.**\n\n`
        : `ℹ️ **${noneRead}. This is not an all-clear.**\n\n`;
    } else {
      output += unreadableCount > 0
        ? `ℹ️ **No active weather alert for ${countryName} among the entries that could be read.**\n\n`
        : `✅ **No active weather alerts for ${countryName}.**\n\n`;
    }
    // The plain answer above has the reason already; the two other empty answers have their own headline.
    if (unserved && (shortList || unreadableCount > 0)) {
      output += `*${unserved.reason}*\n\n`;
    }
    output += nonWarningLine;
    if (met) {
      output += met.onlyHere + met.elsewhere;
      if (detail === 'summary' ? met.matchesPoint : detail === 'standard' && met.hasBlocks) {
        output += detail === 'summary' ? COUNTS_ONLY_LINE : STANDARD_DETAIL_LINE;
      }
    }
  } else {
    const warningPlural = listed.length > 1 ? 's' : '';
    // A message with a second part can have begun with that part, so its own start is not certain.
    const spans = listed.map(({ onset, expires, otherBlocks }) => ({ start: otherBlocks === undefined ? onset : undefined, end: expires }));
    output += `⚠️ **${listed.length} active ${floods !== undefined ? 'MeteoAlarm ' : ''}warning${warningPlural} for ${countryName}**`;
    output += `${beginLaterClause(spans, listed.length, nowMs)}\n\n`;
    output += nonWarningLine;

    // The highest awareness colour first, then CAP severity, then expiry (`compareByColourThenSeverity`).
    const sorted = [...listed].sort(compareByColourThenSeverity);
    const groups = nearKm !== undefined
      ? pointGroups(sorted, resolved, countryName, detail, {
        otherListMatches: (met?.matchesPoint ?? false) || Boolean(landslide?.topLine),
        nearKm,
        allRead
      })
      : undefined;
    const matched = groups && groups.forPoint + (met?.onlyHere ?? '') + groups.elsewhere + (met?.elsewhere ?? '');

    if (detail === 'summary') {
      // Counts by severity and colour only, each in its own order.
      const bySeverity = new Map<string, number>();
      const byColour = new Map<string, number>();
      for (const warning of [...listed].sort(compareBySeverityThenExpiry)) {
        const severity = singleLineText(warning.severity) ?? 'Unknown';
        bySeverity.set(severity, (bySeverity.get(severity) ?? 0) + 1);
      }
      for (const warning of sorted) {
        const colour = singleLineText(warning.colour);
        if (colour) {
          byColour.set(colour, (byColour.get(colour) ?? 0) + 1);
        }
      }
      output += `**By severity:** ${[...bySeverity.entries()]
        .map(([severity, count]) => `${severity}: ${count}`)
        .join(' | ')}\n`;
      if (byColour.size > 0) {
        output += `**By colour:** ${[...byColour.entries()]
          .map(([colour, count]) => `${capitalize(colour)}: ${count}`)
          .join(' | ')}\n`;
      }
      output += hazardCountLine(sorted.map(warning => singleLineText(warning.event)));
      output += issuedRangeLine(listed);
      output += `\n${matched ?? gravestColourLine(sorted)}${COUNTS_ONLY_LINE}`;
    } else {
      output += matched ?? meteoAlarmBlocks(sorted, detail, undefined, true);
      if (detail !== 'full') {
        output += STANDARD_DETAIL_LINE;
      }
    }
  }

  if (floods) {
    const outcome = await floods;
    if (!outcome.ok && !wasLogged(outcome.error)) {
      logger.warn('Environment Agency flood warnings unavailable', {
        service: 'EnvironmentAgency',
        ...describeErrorForLogging(outcome.error)
      });
    }
    const cap = detail === 'full' ? FULL_DISPLAY_CAP : STANDARD_DISPLAY_CAP;
    output += formatEaFloodSection(
      outcome.ok ? { ok: true, value: outcome.value } : { ok: false },
      detail,
      cap
    );
    output += `\n`;
  }
  output += landslide?.section ?? '';
  output += avalanche?.section ?? '';

  const serviceSuffix = feed?.service ? ` (national warnings: ${feed.service})` : '';
  output += `---\n`;
  output += `*Data source: EUMETNET – MeteoAlarm${serviceSuffix}. Alerts shown unmodified as issued; times as published.*\n`;
  output += `${METEOALARM_DELAY_NOTICE}\n`;
  output += met?.footer ?? '';
  output += landslide?.footer ?? '';
  output += avalanche?.footer ?? '';
  if (floods) {
    output += `${EA_FLOOD_FOOTER}\n`;
  }

  return noteParts(
    withAlertNote(locatedAnswer(output, resolved, verdictAt), { parts: [], meteoAlarm: messages, named: [...(met?.named ?? []), ...nveNamed] }),
    [
      readPart('meteoalarm', {
        shown: warningIds(messages, ({ identifier }) => identifier),
        contents: contentsOf(messages, warning =>
          JSON.stringify([meteoAlarmCopySignature(warning), warning.headline, warning.description]),
          ({ rings, outlineComplete, instruction, urgency, certainty, senderName }) =>
            [rings, outlineComplete, instruction, urgency, certainty, senderName]
        ).map((content, index) => ({ ...content, ...awayMark(messages[index], resolved, nearKm) })),
        over: [
          ...(warnings.ended ?? []),
          ...warnings.filter(isMeteoAlarmNonWarning).flatMap(({ identifier, references }) => [identifier, ...references])
        ],
        ...warnings.askAgain,
        whole: allRead
      }),
      // NVE's flood warnings are in this list too
      ...(floodService ? [readPart('nve-flood', { shown: [], whole: allRead })] : [])
    ],
    [
      floodPart(floods), besidePart('metalerts', metNorway, list => metAlertsPartView(list, resolved, messages, nearKm)),
      avalanchePart(pendingAvalanche), nvePart('landslide', pendingLandslides, resolved), slfPart(pendingSlf),
      regionalAvalanchePart(regional)
    ],
    startedAt
  );
}

/** Most one-line entries beside a point in Svalbard or on Jan Mayen, at every detail level; the rest are counted. */
const METALERTS_LINE_CAP = 10;

const METALERTS_NO_AREA_MARK = ' (no usable area published; it may apply here)';

/**
 * What to know about this list's land warnings, by place name. Svalbard and Jan Mayen: what an earlier check
 * saw. Norway is here for the answer made when MeteoAlarm failed; NVE warns for the mainland and Svalbard, and its
 * warnings are never in this list, whether or not they have sections of their own in the answer.
 */
const METALERTS_LAND_NOTE: Record<string, string> = {
  Svalbard:
    'In an earlier check of this list, the only land warnings for Svalbard were for Nordenskiöld Land, the area around ' +
    'Longyearbyen. Avalanche warnings come from NVE (https://www.varsom.no) and are not in this list.',
  Norway:
    'These areas are rough, and coastal warnings are drawn only along the shore, so a warning beside your point can ' +
    'matter too. Flood, landslide and avalanche warnings come from NVE (https://www.varsom.no) and are not in this list.',
  'Jan Mayen': 'In an earlier check of this list, no land warning for Jan Mayen was found.'
};

/** A published time; MET Norway writes a zero offset as `+00:00`, which is UTC. */
function metAlertsTime(iso: string | undefined): string | undefined {
  return formatPublishedTime(iso?.replace(/(T[\d:.]+)\+00:?00$/, '$1Z'));
}

/**
 * The published title; without one, the event, the area and the times, so that no entry is a blank line.
 * An entry that is in force although it was sent as a cancellation is marked.
 */
function metAlertsTitle(entry: MetAlertsEntry): string {
  const mark = entry.sentAsCancel ? ' (sent as a cancellation)' : '';
  const title = singleLineText(entry.title);
  if (title) {
    return title + mark;
  }
  const from = metAlertsTime(entry.from);
  const until = metAlertsTime(entry.expires);
  return [
    singleLineText(entry.event) ?? 'Weather warning',
    singleLineText(entry.area),
    from && `from ${from}`,
    until && `until ${until}`
  ].filter(Boolean).join(', ') + mark;
}

/**
 * One line for each shown entry, then the rest with its levels (G372). The limit does not grow at
 * detail="full", so the rest never carries the hint to ask for it.
 */
function metAlertsLines(entries: readonly MetAlertsEntry[], shown: number, mark = ''): string {
  const rest = entries.slice(shown);
  const lines = entries
    .slice(0, shown)
    .map(entry => `- ${entry.colour ? capitalize(entry.colour) : 'Warning'}: ${metAlertsTitle(entry)}${mark}\n`)
    .join('');
  return (
    (lines === '' ? '' : `${lines}\n`) +
    (rest.length > 0 ? remainderNote(rest, 'warning', 'full', capSeverityRank, leftOutColours(rest)) : '')
  );
}

/**
 * One warning for the point. The mark follows the colour, not the severity (G372). `areaNote` is for a warning
 * that is drawn beside the point.
 */
function metAlertsBlock(entry: MetAlertsEntry, detail: Detail, areaNote?: string): string {
  const severity = singleLineText(entry.severity);
  const mark =
    entry.colour === 'red' ? '🔴' :
    entry.colour === 'orange' ? '🟠' :
    entry.colour === 'yellow' ? '🟡' : capSeverityEmoji(entry.severity);
  const level = entry.colour ? ` — ${capitalize(entry.colour)}${severity ? ` (${severity})` : ''}` : '';
  let output = `${mark} **${singleLineText(entry.event) ?? 'Weather warning'}**${level}\n\n---\n`;

  const line = (label: string, value: string | undefined): string => (value ? `**${label}:** ${value}\n` : '');
  output += line('Headline', singleLineText(entry.title) || entry.sentAsCancel ? metAlertsTitle(entry) : undefined);
  output += `**Severity:** ${severity ?? 'Unknown'} | **Certainty:** ${singleLineText(entry.certainty) ?? 'Unknown'}\n`;
  output += line('Area', singleLineText(entry.area));
  output += line('Area note', areaNote);
  output += line('From', metAlertsTime(entry.from));
  output += line('Until', metAlertsTime(entry.expires));

  const prose = (label: string, value: string | undefined): string =>
    hasText(value) ? `\n**${label}:**\n${fenceRawText(value)}\n` : '';
  // The description is short, and the title alone says little, so it prints at standard too.
  output += prose('Description', entry.description);
  output += detail === 'full' ? prose('Consequences', entry.consequences) : '';
  output += prose('Instructions', entry.instruction);
  return `${output}\n`;
}

/**
 * What the reader must know about a list of MET Norway that was read: it was cut, it is no longer renewed, or
 * its age is not known. A paragraph for each, or '' for a whole and current list.
 */
function metAlertsListNotes(list: MetAlertsList, nowMs: number): string {
  let output = list.trimmed
    ? `⚠️ *MET Norway's list was longer than this server reads, so some warnings may be missing here.*\n\n`
    : '';
  const age = metAlertsAge(list.updated, nowMs);
  if (age === 'old') {
    output += `⚠️ *MET Norway's list was made at ${metAlertsTime(list.updated)}, more than 3 hours ago. It is normally renewed within minutes, so newer warnings may be missing here.*\n\n`;
  } else if (age === 'unknown') {
    output += `⚠️ *MET Norway's list does not say when it was made, so it may be old and newer warnings may be missing here.*\n\n`;
  }
  return output;
}

/**
 * Svalbard and Jan Mayen: MET Norway's own list, where no other list is read.
 *
 * **Contract:** nothing here catches the service's error, so a list that could not be read is an error result,
 * never a quiet answer. NVE's avalanche danger is read beside it for Svalbard, and does not change that.
 */
async function handleMetAlerts(
  resolved: ResolvedLocation,
  metAlertsService: Pick<MetAlertsService, 'getWarnings'>,
  place: OverseasPlace,
  active_only: boolean,
  detail: Detail,
  reverseLookupFailed: boolean,
  avalancheService: AvalancheReader | undefined
): Promise<HandlerResult> {
  const startedAt = performance.now();
  const pendingAvalanche = startAvalancheRead(avalancheService, resolved);
  const list = await metAlertsService.getWarnings();
  const answer = renderMetAlerts(resolved, list, place, active_only, detail, {
    lead: reverseLookupFailed ? `${LOOKUP_FAILED_NOTE}\n\n` : '',
    around: `around ${place.name}`,
    avalanche: await avalancheAnswer(pendingAvalanche, detail)
  });
  return noteParts(answer, [readPart('metalerts', metAlertsPartView(list, resolved))], [avalanchePart(pendingAvalanche)], startedAt);
}

/**
 * Whether a warning in force is, or may be, in the box: one with no usable outline may be anywhere. An entry of
 * which nothing could be read is no official warning, so it alone does not replace MeteoAlarm's error. Beside a
 * real one it is still listed.
 */
function hasWarningInBox(entries: readonly MetAlertsEntry[], box: MetAlertsBox): boolean {
  return entries.some(
    entry =>
      entry.state === 'inForce' &&
      [entry.colour, entry.title, entry.event, entry.area, entry.description].some(text => text !== undefined && text !== '') &&
      (!entry.outlineComplete || entry.rings.some(ring => touches(ring, box)))
  );
}

/** NVE's texts in an answer that is made without MeteoAlarm's list. A part that was not asked for is absent. */
interface NveParts {
  flood?: LandslideParts;
  landslide?: LandslideParts;
  avalanche?: AvalancheParts;
}

/** The lines above the headline, floods first. How to see the texts is said once at `summary`, by the first that can. */
function nveTopLines({ flood, landslide, avalanche }: NveParts, hintsDetail: boolean): string {
  return (
    landslideTopLine(flood, hintsDetail) +
    landslideTopLine(landslide, hintsDetail || Boolean(flood?.topLine)) +
    (avalanche?.topLine ?? '')
  );
}

const nveSections = ({ flood, landslide, avalanche }: NveParts): string =>
  (flood?.section ?? '') + (landslide?.section ?? '') + (avalanche?.section ?? '');

const nveFooters = ({ flood, landslide, avalanche }: NveParts): string =>
  (flood?.footer ?? '') + (landslide?.footer ?? '') + (avalanche?.footer ?? '');

const NO_HISTORY_NOTE = '*Note: historical alerts are not available for this region — showing current warnings only.*\n\n';

/**
 * Mainland Norway when neither MeteoAlarm's list nor MET Norway's was read, and NVE has a flood or landslide warning.
 *
 * **Never a ✅**, and nothing here speaks of what MET Norway's list has, because nobody read it (G383). The first
 * paragraph says that the weather warnings are missing.
 */
function renderNveOnly(
  resolved: ResolvedLocation,
  name: string,
  active_only: boolean,
  nve: NveParts,
  reason: string
): HandlerResult {
  let output = `# Weather Alerts — ${name}\n\n`;
  output += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n\n`;
  output +=
    `⚠️ **Neither MeteoAlarm's list for ${name} nor MET Norway's own list could be read, so this answer has only NVE's warnings. ` +
    'Warnings for wind, rain, snow or ice may be in force. This is not an all-clear.** ' +
    `Reason (MeteoAlarm): ${reason}. For all warnings, see https://www.meteoalarm.org and ${YR_WARNINGS}.\n\n`;
  if (!active_only) {
    output += NO_HISTORY_NOTE;
  }
  output += nveTopLines(nve, false);
  output += nveSections(nve);
  output += `---\n${nveFooters(nve)}`;

  return prependLocationLine({
    content: [{ type: 'text', text: output }]
  }, resolved);
}

/**
 * The answer made from MET Norway's own warnings (MetAlerts), with NVE's beside them. Two callers: `handleMetAlerts` for Svalbard and
 * Jan Mayen, and `handleMeteoAlarmAlerts` for mainland Norway when MeteoAlarm failed.
 *
 * **Never a ✅.** For Svalbard land warnings were seen for Nordenskiöld Land only, so an empty list says nothing
 * about the rest; on the mainland MeteoAlarm's list is missing, and the floods of NVE are not in this list.
 *
 * Nothing in force is dropped without a word. A warning drawn over the point is a full block. One beside
 * it is a line, because the sea areas are drawn with few points and Longyearbyen lies just outside them.
 * One with no usable outline may apply to the point, so it is counted under a heading of its own at every
 * detail level and stands before the others in the ten lines. Cancelled, downgraded and test messages are
 * named apart and never counted as in force.
 *
 * The list has no time of issue, so none is printed; the footer gives the time of the list. A list that is
 * no longer renewed, or that does not say when it was made, is named above the headline at every detail level.
 *
 * `lead` is printed first after the location, and `around` names where the warnings beside the point are.
 * `countsAway` is for a caller whose text says that these are all of MET Norway's warnings: those in force and
 * drawn away from the box of the place are then counted in one line. Svalbard's answer leaves them out, since
 * they are on the mainland. `nveNamed` has the numbers of NVE's warnings that its texts print by name.
 *
 * `avalanche` has NVE's texts (`avalancheSection.ts`), for Svalbard and the mainland. Without it, as on Jan Mayen,
 * nothing is said about that read. `landslide` and `flood` are the same for NVE's landslide and flood warnings, on the
 * mainland only. With `flood`, which has a verdict of its own, the headline names MET Norway's list, so that its count is not read as the total.
 */
function renderMetAlerts(
  resolved: ResolvedLocation,
  list: MetAlertsList,
  place: MetAlertsBox & { name: string },
  active_only: boolean,
  detail: Detail,
  { lead, around: aroundPhrase, countsAway = false, nveNamed = [], ...nve }: {
    lead: string;
    around: string;
    countsAway?: boolean;
    nveNamed?: readonly string[];
  } & NveParts
): HandlerResult {
  const { latitude, longitude } = resolved;
  const groups = groupMetAlerts(list.entries, place, latitude, longitude);
  const over = groups.over.sort(compareByColourThenSeverity);
  const uncertain = groups.uncertain.sort(compareByColourThenSeverity);
  const around = groups.around.sort(compareByColourThenSeverity);
  const { ended } = groups;
  const away = countsAway
    ? list.entries
        .filter(entry =>
          entry.state === 'inForce' &&
          placeOf(entry, latitude, longitude) === 'elsewhere' &&
          !entry.rings.some(ring => touches(ring, place)))
        .sort(compareByColourThenSeverity)
    : [];
  const awayLine = away.length > 0
    ? `*MET Norway's list has ${away.length} more ${away.length === 1 ? 'warning' : 'warnings'} in force or announced, drawn away from the mainland (${colourCounts(away)}): ${YR_WARNINGS}*\n\n`
    : '';

  let output = `# Weather Alerts — ${place.name}\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n\n`;
  output += lead;
  output += `**Coverage note:** These are MET Norway's own warnings, matched to your point by the areas it draws. ${METALERTS_LAND_NOTE[place.name] ?? ''}\n\n`;
  if (!active_only) {
    output += NO_HISTORY_NOTE;
  }
  output += metAlertsListNotes(list, Date.now());
  const hintsDetail = detail === 'summary' && over.length + uncertain.length + around.length + ended.length > 0;
  output += nveTopLines(nve, hintsDetail);
  const named = [...nveNamed];

  output += over.length > 0
    ? `⚠️ **${over.length} active warning${over.length > 1 ? 's' : ''} for this point${nve.flood ? " in MET Norway's list" : ''}**${beginLaterClause(over.map(({ from, expires }) => ({ start: from, end: expires })), over.length, Date.now())}\n\n`
    : list.trimmed
      // The entries that were not read could be the ones for this point, so the cut never says "none found" (G8).
      ? `⚠️ **MET Norway's list could not be read whole for this point. This is not an all-clear.**\n\n`
      : nve.landslide?.topLine || nve.flood
        // The usual line speaks of the point, and NVE can have a warning for it.
        ? "ℹ️ **No warning drawn over this point in MET Norway's list. This is not an all-clear.**\n\n"
        : unservedPlaceHeadline('weather alert');

  if (uncertain.length > 0) {
    output += `**Area uncertain (may apply here):** ${colourCounts(uncertain)}\n\n`;
  }

  if (detail === 'summary') {
    output += metAlertsHazards(uncertain);
    if (over.length > 0) {
      output += `**For this point:** ${colourCounts(over)}\n\n`;
      output += metAlertsHazards(over);
      output += metAlertsGravest(over);
    }
    if (around.length > 0) {
      output += `**${capitalize(aroundPhrase)}:** ${colourCounts(around)}\n\n`;
      output += metAlertsHazards(around);
    }
    if (ended.length > 0) {
      output += `**Cancelled, downgraded or test messages:** ${ended.length}\n\n`;
    }
    output += awayLine;
    if (hintsDetail) {
      output += COUNTS_ONLY_LINE;
    }
  } else {
    const uncertainShown = Math.min(uncertain.length, METALERTS_LINE_CAP);
    output += metAlertsLines(uncertain, uncertainShown, METALERTS_NO_AREA_MARK);

    const cap = detail === 'full' ? FULL_DISPLAY_CAP : STANDARD_DISPLAY_CAP;
    output += over.slice(0, cap).map(entry => metAlertsBlock(entry, detail)).join('');
    named.push(...namedIds([
      ...uncertain.slice(0, uncertainShown), ...over.slice(0, cap), ...around.slice(0, METALERTS_LINE_CAP - uncertainShown)
    ]));
    const rest = over.slice(cap);
    if (rest.length > 0) {
      output += remainderNote(rest, 'warning', detail, capSeverityRank, leftOutColours(rest));
    }

    if (around.length > 0) {
      output += `**In force or announced ${aroundPhrase}, not drawn over this point:**\n`;
      output += metAlertsLines(around, METALERTS_LINE_CAP - uncertainShown);
    }
    if (ended.length > 0) {
      output += `**Cancelled, downgraded or test messages:**\n`;
      output += ended.slice(0, METALERTS_LINE_CAP).map(entry =>
        entry.state === 'test'
          ? `- Test: ${metAlertsTitle(entry)} (test)\n`
          : `- Cancelled or downgraded: ${metAlertsTitle(entry)}\n`
      ).join('');
      output += '\n';
      if (ended.length > METALERTS_LINE_CAP) {
        output += `*…and ${ended.length - METALERTS_LINE_CAP} more such messages, not listed here.*\n\n`;
      }
    }
    output += awayLine;
    // On the mainland only: the answers for Svalbard and Jan Mayen have never had the hint.
    if (countsAway && detail === 'standard' && over.length > 0) {
      output += STANDARD_DETAIL_LINE;
    }
  }

  output += nveSections(nve);

  const updated = metAlertsTime(list.updated);
  output += `---\n`;
  output += `*Data source: MET Norway, MetAlerts (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Warning texts as published, not all fields shown.${updated ? ` List of ${updated}.` : ''} Official page: ${YR_WARNINGS}*\n`;
  output += nveFooters(nve);

  return withAlertNote(prependLocationLine({
    content: [{ type: 'text', text: output }]
  }, resolved), { parts: [], named });
}

/** "a", "a and b", "a, b and c". */
function joinWithAnd(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** "Haitian Creole edition", "Haitian Creole and Spanish editions". */
function editionsPhrase(languages: readonly string[]): string {
  return `${joinWithAnd(languages)} edition${languages.length > 1 ? 's' : ''}`;
}

/** "the end time of 1 warning is not certain", "the end times of 2 warnings are not certain". */
function uncertainEndClause(count: number, where: string): string {
  return count > 1
    ? `the end times of ${count} warnings${where} are not certain`
    : `the end time of 1 warning${where} is not certain`;
}

/**
 * The closing sentence of a national CAP answer that shows no warning while
 * something could not be read: a language edition, some alerts, or the part of
 * the index past the item cap; or while the end of a warning elsewhere is not
 * certain. One sentence carries every reason, rather than lines that restate
 * each other. `trimmedPart` says what was not checked, and is absent when the
 * index was read whole. Shared by the two branches that print
 * it, so they cannot drift. Each caller has an unread edition, an unread
 * alert or an uncertain end, so there is always a reason to name.
 */
function notFullAllClearSentence(
  unavailableCount: number,
  trimmedPart: string | undefined,
  unreadLanguages: readonly string[],
  uncertainEndCount: number
): string {
  const reasons: string[] = [];
  if (unreadLanguages.length > 0) {
    reasons.push(`the ${editionsPhrase(unreadLanguages)} ${unreadLanguages.length > 1 ? 'were' : 'was'} not read`);
  }
  if (unavailableCount > 0) {
    reasons.push(`the ${unavailableCount} alert${unavailableCount > 1 ? 's' : ''} above could not be read`);
  }
  if (uncertainEndCount > 0) {
    reasons.push(uncertainEndClause(uncertainEndCount, ''));
  }
  if (trimmedPart !== undefined) {
    reasons.push(`${trimmedPart} were not checked`);
  }
  return `${capitalize(joinWithAnd(reasons))}, so this is not a full all-clear.`;
}

/**
 * The headline at a place that the alert source is not seen to serve: never a ✅. It speaks for
 * the requested point only, because a warning can be in force over another part of the same place.
 */
function unservedPlaceHeadline(alertKind: 'weather alert' | 'public weather alert'): string {
  return `ℹ️ **No active ${alertKind} found for this point. This is not an all-clear.**\n\n`;
}

/** What a service calls a message that is not real, by its CAP status. */
const TEST_KINDS: Record<CapTestWord, string> = {
  Test: 'a test',
  Exercise: 'an exercise',
  System: 'a system message',
  Draft: 'a draft'
};

/** `as a test`, or `as a test or an exercise`, for these messages. */
function testKinds(messages: readonly NationalCapWarning[]): string {
  const words = new Set(messages.map(({ status }) => capTestWord(status) ?? 'Test'));
  return `as ${[...words].map(word => TEST_KINDS[word]).join(' or ')}`;
}

/** How many messages marked as a test the line names. */
const TEST_NAMES_CAP = 3;

/**
 * The line on messages that the service marked as a test and that would be in force now if they were real. It gives
 * their headlines, without which a reader could not look the matter up, as a line of hazards prints a name. Those that
 * read the same after the cut are named once.
 */
function testMessagesLine(messages: readonly NationalCapWarning[], publisher: string, hasEditions: boolean): string {
  const many = messages.length > 1;
  const names = [...new Set(messages.flatMap(({ headline, event }) => hazardName(headline) ?? hazardName(event) ?? []).map(cutHazardName))];
  const further = names.length - TEST_NAMES_CAP;
  const named = names.slice(0, TEST_NAMES_CAP).map(name => `"${name}"`).join(', ');
  let line = `⚠️ *${messages.length} message${many ? 's' : ''} in the ${publisher} feed ${many ? 'are' : 'is'} marked ${testKinds(messages)}, `;
  line += `so ${many ? 'they are' : 'it is'} not listed as ${many ? 'warnings' : 'a warning'}`;
  line += named === '' ? '. ' : `: ${named}${further > 0 ? ` and ${further} more` : ''}. `;
  line += many && hasEditions ? "Each language's message is counted on its own. " : '';
  return `${line}Some services have sent real warnings marked this way — this is not an all-clear.*\n\n`;
}

/** The headline when nothing is drawn over the point, but `count` warnings name the place in their text. */
function namingHeadline(count: number, name: string): string {
  return count > 1
    ? `⚠️ **${count} active warnings name ${name}, but their drawn areas do not cover this point. They may apply here. This is not an all-clear.**\n\n`
    : `⚠️ **1 active warning names ${name}, but its drawn area does not cover this point. It may apply here. This is not an all-clear.**\n\n`;
}

/**
 * How many warnings the joined entries stand for, so that "1 active warning names" does not seem to
 * contradict the number of messages. Entries that stand for one warning are not in it; '' for none.
 */
function joinedWarningsLine(counts: readonly number[]): string {
  const joined = counts.filter(count => count > 1);
  return joined.length > 0
    ? `*${joined.reduce((sum, count) => sum + count, 0)} warnings with the same text are shown as ${joined.length}.*\n\n`
    : '';
}

const COUNTS_ONLY_LINE =
  '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n';

/** For counts beside those of an earlier read (`NationalCapResult.earlierRead`), which are never joined as translations. */
const EARLIER_COUNTED_APART = 'Each earlier message counts separately, so the same warning can appear more than once.';

/**
 * What detail="full" adds to a national CAP answer; descriptions only when they are not printed already, and its limit only
 * when this answer does not list more warnings (`shownCount`), as one with kept warnings can.
 */
function standardDetailHint(descriptionsShown: boolean, hasTranslation: boolean, shownCount: number): string {
  const listsMore = shownCount > FULL_DISPLAY_CAP ? '' : `list up to ${FULL_DISPLAY_CAP} warnings and to `;
  return descriptionsShown
    ? `*Showing standard detail. Use detail="full" to ${listsMore}add any web link${hasTranslation ? ' and the full text of each translation' : ''}.*\n\n`
    : `*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n`;
}

/**
 * Whether a whole outline that does not hold the point has an edge at most `NEAR_OUTLINE_KM` from it, measured across
 * the 180° line too: a New Zealand area can cross it or lie on its other side.
 */
function isDrawnNear(polygons: NationalCapWarning['polygons'], latitude: number, longitude: number): boolean {
  return polygons.some(ring => distanceToRingAcrossAntimeridianKm(latitude, longitude, ring) <= NEAR_OUTLINE_KM);
}

/** The warnings of a list in another order. The blocks are sorted by severity and end after it, so it decides between equal ones. */
type WarningOrder = (warnings: readonly NationalCapWarning[]) => NationalCapWarning[];

/**
 * What an answer from a national feed notes of `list`. An `issued` that is printed and decides nothing
 * (`sentUtcStampedAs`) is left out: its proof can end between two tries of a summary, and the warning is the same one.
 * So is `colour`: a copy that only an earlier try read can raise it (`mergeCapCopies`), and the answer with that copy
 * would count as one that lacks the warning. `ListedWarning` has it.
 */
const notedWarnings = (list: readonly NationalCapWarning[], feed: NationalCapFeed | undefined): Pick<PartView, 'shown' | 'contents'> => ({
  shown: warningIds(list, ({ identifier }) => identifier),
  contents: contentsOf(
    list, capMessageSignature,
    ({ polygons, polygonUnavailable, senderName, web, issued }) => [
      polygons, polygonUnavailable, senderName, web, feed?.sentUtcStampedAs === undefined ? issued : undefined
    ]
  )
});

/**
 * `list` with the higher colour that the answer to be replaced has for the same warning. Its copy can be gone from the list
 * of the newest try, and without this the circle would sink, or that answer stay and a warning that was added be lost.
 * A colour that the publisher lowered in the same message stays high for that one answer, because it looks like another copy.
 * A warning without its whole identity is no copy of any other, so it keeps its own.
 */
function withColoursOf(
  inPlaceOf: AlertNote | undefined,
  list: readonly NationalCapWarning[],
  feed: NationalCapFeed | undefined
): readonly NationalCapWarning[] {
  const held = (inPlaceOf?.forPlace ?? []).filter(({ colour }) => colour !== undefined);
  return held.length === 0 ? list : list.map(warning => {
    if (capIdentityKey(warning) === undefined) {
      return warning;
    }
    const text = notedWarnings([warning], feed).contents?.[0]?.text;
    const colour = highestCapColour([warning.colour, ...held.filter(entry => entry.text === text).map(entry => entry.colour)]);
    return colour === warning.colour ? warning : { ...warning, colour };
  });
}

/**
 * National CAP renderer (India, the Philippines, Indonesia, Mexico, Colombia,
 * Saudi Arabia, New Zealand, Brazil, Argentina, Thailand, the Solomon Islands,
 * the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica,
 * Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt,
 * the Dominican Republic, Algeria) — the
 * fifth CAP-shaped renderer, built from the same helpers as the MeteoAlarm and
 * Google ones rather than forking them.
 *
 * What is different here: many of these feeds publish **polygon geometry**, so
 * warnings are split into those whose rings contain the requested point,
 * those with no usable geometry at all, and those drawn beside the point. A
 * warning whose whole outline excludes the point is for somewhere else and is
 * not shown, except within `NEAR_OUTLINE_KM` of it: drawn edges are rough, so
 * such a warning has a block of its own, with a display limit of its own and an
 * area note, and there is no ✅. A warning with no rings is
 * never dropped — it falls back to a country-level block carrying the same
 * caveat Europe gets, because dropping it would be a fabricated all-clear.
 * The Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana,
 * Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya,
 * Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria always take that block: their geometry is skipped on purpose
 * (`polygonSource: 'none'`), because the areas they draw leave out places that
 * their warnings name, so a point outside every ring could still be under a
 * warning. The areas of Libya, Tanzania, Cameroon and Egypt were not measured, so they are not
 * trusted either. In the Dominican Republic the area can be another province than the headline names.
 *
 * A feed with `languageFeeds` (the Turks and Caicos Islands, Qatar, Bahrain,
 * Tanzania, Cameroon and Egypt) is read in several language editions, and a warning can be in force
 * in one of them only. An edition that could not be read is named under the header and takes the ✅ away,
 * because a warning sent only there is missing from this answer. Where the feed
 * also sets `matchTranslations`, messages that are safely the same warning
 * become one block (`groupCapTranslations`), and each translation still prints
 * its own headline. The sort, the display cap and every count then work on
 * blocks. Without it each message is an entry of its own with its language,
 * because equal times can mean two warnings at that publisher.
 * `earlierRead` is there only in a summary, for an edition that was read in an earlier try of that call and failed in
 * this one: its warnings stand in a marked block at the end, each edition with a display limit of its own. They never
 * lead to a ✅, because that edition is still in `unreadLanguages`.
 * Every other feed skips all of this.
 *
 * Times print as published, in the offset they were published with. The one exception is a warning
 * whose times were corrected (`utcStampedAs`): its `issued` is printed in place of `sent`, one line
 * above the warnings says that the times are corrected, and the footer says the same.
 *
 * At a remote place that the feed is not seen to serve (`unservedAlertPlace`), the
 * feed is read and its warnings are listed as anywhere else, but an answer with
 * nothing for the point gives no ✅: it says that this is not an all-clear, and why.
 * The reason stands also where part of the feed was not read, because that is a second cause for a
 * missing warning. So does Mexico's sentence on the areas it draws; there it takes the reason's place.
 * Where nothing loaded at all, neither is printed: that answer says nothing about any place.
 * Where the place has a `namedAs` (Tierra del Fuego), a warning that names it but draws another place
 * is shown too, once for each text, always with its description, because that is where the name is.
 *
 * A feed with `withholdAllClear` never gives a ✅ for any place. Its sentence is printed once in every
 * answer: as the reason in the scope line of an empty answer that was fully read, else in a note under
 * the header, also above a list of warnings, which must not look complete either. With `scopeEmptyAnswerToFeed`
 * an answer with no warning speaks for the feed alone, because an
 * alert of Google can stand below it, or a warning in force is known to be missing in the feed. With `nameAreasNotShown` (the Dominican Republic, Algeria) the warnings beyond the display
 * limit are named by area, and so are all of them at `summary`.
 *
 * A message that the service marked as a test is no warning here, and is in no list or count. One that would be in force
 * for this point if it were real is named in a line above the headline (`testMessagesLine`), and then there is no ✅,
 * because some services have sent real warnings so.
 *
 * Failures propagate (contract, D9): `getWarnings` is deliberately not
 * wrapped in a try/catch. A ✅ produced by a failed fetch is a dangerous lie
 * on safety data.
 *
 * `beside` is set only by `handleNationalCapBesideGoogle`, which has read both sources: one line under the
 * header says that Google lists an alert too, and Google's section follows the footer. Absent ⇒ the
 * feed is read here and the answer is the feed's alone. `timeFormat` reaches the times of Google's section only.
 *
 * In a summary the read can be completed (`withKept`: documents that failed now and that an earlier try had). The private
 * note then has a function that calls this one with the completed read of that moment, the same Google answer and
 * `moreShown`, by which each display limit grows, so that a kept warning takes no place from one that is printed without
 * it. For the same reason an entry for several warnings keeps the time, sender and link of the one that stands for them
 * here (`leads`). The summary alone calls it, and decides (`askAlertsAgainAfter`). It costs no request and no log line,
 * and the answer returned is the one without it, byte for byte.
 */
async function handleNationalCapAlerts(
  resolved: ResolvedLocation,
  nationalCapService: NationalCapService,
  countryCode: string,
  active_only: boolean,
  detail: Detail,
  timeFormat: TimeFormat,
  beside?: { national: NationalCapResult; google?: Settled<PublicAlertsResult>; moreShown?: number; leads?: readonly NationalCapWarning[]; inPlaceOf?: AlertNote; order?: WarningOrder }
): Promise<HandlerResult> {
  const feed = NATIONAL_CAP_FEEDS[countryCode];
  const countryName = feed?.name ?? regionDisplayName(countryCode);
  // Prose needs the article ("in the Philippines"); the header does not.
  const countryPhrase = withArticle(countryName);
  const publisher = feed?.publisher ?? countryName;
  // A windowed feed (SMN) drops provably old index entries before the item cap,
  // so a trim keeps the first entries *within the window*, not of the feed as
  // published. An unwindowed feed (IN, PH, ID) keeps its original copy.
  const windowed = hasIndexWindow(feed);
  // How many index entries this feed reads. Every sentence about a trimmed list names this number.
  const itemLimit = indexItemLimit(feed);
  // The feed names whole areas but draws only parts of them, so a warning drawn elsewhere is listed,
  // not called elsewhere, and no ✅ is given while one is in force.
  const listUndrawn = feed?.listUndrawnWarnings === true;

  const national = beside?.national ?? (await nationalCapService.getWarnings(countryCode));
  const standing = withColoursOf(beside?.inPlaceOf, national.warnings, feed);
  const warnings = beside?.order?.(standing) ?? standing;
  const {
    unavailableCount,
    limitedCount = 0,
    uncertainEndCount = 0,
    testMessages = [],
    indexTrimmed,
    documentOutcomes,
    unreadLanguages = [],
    earlierRead: earlierEditions = []
  } = national;
  // One that is over is printed only where the answer that this one would replace prints it. Without it that answer would
  // stay (`printsAllOf`), and a warning in force that was added here would be lost
  const isPrintedNow = (warning: NationalCapWarning): boolean =>
    notedWarnings([warning], feed).contents?.some(({ text }) => beside?.inPlaceOf?.listed?.some(entry => entry.text === text)) ?? false;
  const earlierRead = earlierEditions
    .map(entry => {
      const over = (entry.over ?? []).filter(({ warning }) => isPrintedNow(warning));
      const overAt = (index: number): NationalCapWarning[] => over.flatMap(({ at, warning }) => (at === index ? warning : []));
      const merged = [...entry.warnings.flatMap((warning, index) => [...overAt(index), warning]), ...overAt(entry.warnings.length)];
      return { ...entry, warnings: beside?.order?.(merged) ?? merged };
    })
    .filter(entry => entry.warnings.length > 0);
  // 0 but for the second answer of a summary; every display limit below grows by it
  const moreShown = beside?.moreShown ?? 0;
  // One warning can have any number of areas, so no sum would keep each name that the first answer has: the second names all
  const areaNamesCap = moreShown > 0 ? Infinity : AREA_NAMES_CAP;
  const areasNamed: Array<{ area: string; warnings: NationalCapWarning[] }> = [];
  const nameAreas = (of: readonly NationalCapWarning[]): string => {
    const printed = [...areasOf(of)].slice(0, areaNamesCap);
    areasNamed.push(...printed.map(([area, { warnings: having }]) => ({ area, warnings: having })));
    return areaNames(of, areaNamesCap);
  };
  const displayCap = (detail === 'full' ? FULL_DISPLAY_CAP : STANDARD_DISPLAY_CAP) + moreShown;

  // The language editions of this feed in display order; empty for a feed read in one language.
  const languages = feed?.languageFeeds?.length
    ? [feed.languageName ?? feed.preferLanguage, ...feed.languageFeeds.map(edition => edition.languageName)]
    : [];
  const hasEditions = languages.length > 0;
  // Translations are joined only for a publisher whose own history proved the match.
  const joinsTranslations = hasEditions && feed?.matchTranslations === true;
  // What an answer with no warning was checked against: only the editions that were read.
  const readLanguages = languages.filter(language => !unreadLanguages.includes(language));
  const checkedAgainst = hasEditions
    ? `${publisher}'s public CAP feed${readLanguages.length > 1 ? 's' : ''} in ${joinWithAnd(readLanguages)}`
    : `${publisher}'s public CAP feed`;
  // The item cap applies to each edition's index on its own.
  const beyondCap = hasEditions
    ? `alerts beyond the first ${itemLimit} of each edition`
    : `alerts beyond the first ${itemLimit} ${windowed ? 'entries within the index window' : 'in the feed'}`;
  const trimmedPart = indexTrimmed ? beyondCap : undefined;

  // The translations of each original. It stays empty for a feed whose translations are not joined.
  const translationsOf = new Map<NationalCapWarning, NationalCapWarning[]>();
  const toOriginals = (list: NationalCapWarning[]): NationalCapWarning[] => {
    if (!joinsTranslations) {
      return list;
    }
    return groupCapTranslations(list, languages).map(({ original, translations }) => {
      translationsOf.set(original, translations);
      return original;
    });
  };

  // Split by geometry, in the one order that is safe on safety data:
  //   1. inside a published ring        -> matched, however partial the set;
  //   2. no usable/complete geometry    -> country-level, with the caveat;
  //   3. outside a *complete* ring set, at most `NEAR_OUTLINE_KM` from an edge
  //                                     -> near: "beside, not over it" is proved only here;
  //   4. farther from a complete set    -> elsewhere; listed in one line when the feed sets
  //                                        `listUndrawnWarnings`. One whose area file was damaged
  //                                        (`isReread`) stays at country level instead, also when the
  //                                        file was repaired: it never leaves the answer by its drawing.
  //
  // Only a ring set that parsed in full may answer "this does not cover you".
  // `polygonUnavailable` marks a set that lost rings (unparseable siblings, a
  // failed linked fetch, or the ring cap), and such a warning falls to the
  // country-level block rather than being dropped — dropping it would be a
  // fabricated all-clear for a point the publisher may well have drawn inside.
  //
  // A drawing over the size limit (`largeOutline`) can only put a warning in the first group. Its record
  // keeps `polygonUnavailable`, so a warning that it draws elsewhere stays listed in the second.
  const matchedMessages: NationalCapWarning[] = [];
  const countryLevelMessages: NationalCapWarning[] = [];
  const nearMessages: NationalCapWarning[] = [];
  const undrawnMessages: NationalCapWarning[] = [];
  const matchedByLargeDrawing = new Set<NationalCapWarning>();
  for (const warning of warnings) {
    if (
      warning.polygons.length > 0 &&
      pointInAnyRingAcrossAntimeridian(resolved.latitude, resolved.longitude, warning.polygons)
    ) {
      matchedMessages.push(warning);
    } else if (
      warning.largeOutline !== undefined &&
      largeOutlineCovers(warning.largeOutline, resolved.latitude, resolved.longitude)
    ) {
      matchedMessages.push(warning);
      matchedByLargeDrawing.add(warning);
    } else if (warning.polygonUnavailable || warning.polygons.length === 0) {
      countryLevelMessages.push(warning);
    } else if (isDrawnNear(warning.polygons, resolved.latitude, resolved.longitude)) {
      nearMessages.push(warning);
    } else if (warning.isReread) {
      countryLevelMessages.push(warning);
    } else {
      undrawnMessages.push(warning);
    }
  }
  // Grouped after the split, so a translation never moves its original to the other list.
  const matched = toOriginals(matchedMessages);
  const countryLevel = toOriginals(countryLevelMessages);
  const near = toOriginals(nearMessages);
  const undrawn = toOriginals(undrawnMessages);

  // Country-level warnings with a very large drawing that was read whole: it does not cover this point.
  const isDrawnElsewhere = (warning: NationalCapWarning): boolean => warning.largeOutline?.isComplete === true;
  const drawnElsewhere = countryLevel.filter(isDrawnElsewhere).length;
  // Those with a usual drawing that was read whole and does not cover this point either: their file was damaged.
  const wasDamaged = countryLevel.filter(warning => !warning.polygonUnavailable && warning.polygons.length > 0).length;

  matched.sort(compareBySeverityThenExpiry);
  countryLevel.sort(compareBySeverityThenExpiry);
  near.sort(compareBySeverityThenExpiry);
  // The near block has a display limit of its own, so it takes no place from the other blocks. What is over
  // it goes back to the list where the warning would stand without the margin (Mexico's list of lines here,
  // the naming block below), and only the rest is counted under the near block. "summary" counts all of `near`.
  // One whose area file was damaged (`isReread`) is always printed and takes no place, as in the other blocks.
  const { shown: nearInLimit, remainder: nearOverLimit } = splitAtLimits(
    near.filter(warning => !warning.isReread), detail, undefined, moreShown
  );
  const shownNear = near.filter(warning => warning.isReread || nearInLimit.includes(warning));
  if (listUndrawn && detail !== 'summary') {
    undrawn.push(...nearOverLimit.splice(0));
  }
  undrawn.sort(compareBySeverityThenExpiry);
  // Read only when the feed sets `listUndrawnWarnings`; otherwise every branch takes its old text.
  const showUndrawn = listUndrawn && undrawn.length > 0;
  // The warnings that this answer prints as lines, for the private note.
  let printedLines: NationalCapWarning[] = [];
  const undrawnBlock = (heading: string): string => {
    printedLines = undrawn.slice(0, UNDRAWN_LIST_CAP + moreShown);
    return `**${heading} ${countryPhrase}, not drawn over this point:**\n${renderUndrawnWarningList(undrawn, countryPhrase, UNDRAWN_LIST_CAP + moreShown)}\n`;
  };
  const notDrawnScope = `${undrawn.length} active warning${undrawn.length > 1 ? 's' : ''} in ${countryPhrase}, none drawn over this point`;

  // A remote place that this feed is not seen to serve: an empty answer is no all-clear there.
  const unserved = unservedAlertPlace(countryCode, resolved.latitude, resolved.longitude);

  // The two hints why a warning may be missing here, the last sentence of a scope line. One text each for
  // the full, the partial and the cut read. An answer with the undrawn list prints the first, never both.
  const statesHint = `${publisher}'s warnings name whole states but draw only parts of them, so a warning below may still apply here: check the states it names.`;
  const placeHint = unserved ? ` ${unserved.reason}` : '';

  // Printed only where nothing covers the point, so there it is the number of warnings elsewhere. It
  // is counted apart from the two lists, whose translations must not change.
  const elsewhere = joinsTranslations ? groupCapTranslations(warnings, languages).length : warnings.length;
  // Not "elsewhere" at a listed place: a warning can name the place in its text and draw another one (G337).
  const othersScope = unserved
    ? notDrawnScope
    : `${elsewhere} active warning${elsewhere > 1 ? 's' : ''} elsewhere in ${countryPhrase}`;

  // Warnings that name this place in their text and draw another one. They may apply here, so they
  // are shown. Empty everywhere but at a place with `namedAs`, and then every text is the usual one.
  const namedAs = unserved?.namedAs;
  const namesThisPlace = (warning: NationalCapWarning): boolean => namedAs !== undefined && warningNames(warning, namedAs);
  const nearBackToNaming = detail === 'summary' ? [] : nearOverLimit.filter(namesThisPlace);
  const nearRemainder = nearOverLimit.filter(warning => !nearBackToNaming.includes(warning));
  // In the order of the feed before the sort, so that at a tie each keeps the place that it had without the margin.
  const namingCandidates = new Set([...undrawn.filter(namesThisPlace), ...nearBackToNaming]);
  const namingMessages = warnings.filter(warning => namingCandidates.has(warning)).sort(compareBySeverityThenExpiry);
  const leads = new Set(beside?.leads?.map(entrySourceKey));
  const joinedNaming = joinEqualWarnings(namingMessages, warning => leads.has(entrySourceKey(warning)));
  const naming = joinedNaming.map(entry => entry.warning);
  const joinedLine = joinedWarningsLine(joinedNaming.map(entry => entry.count));

  // Messages marked as a test that could be a real warning for this point. One that is wholly drawn elsewhere is left
  // out where a real warning drawn there would leave the ✅ too. A linked area file is never fetched for a test, so the
  // area of such a test is not known.
  const testsHere = testMessages.filter(
    message =>
      listUndrawn ||
      message.polygons.length === 0 ||
      message.polygonUnavailable === true ||
      message.isReread === true ||
      pointInAnyRingAcrossAntimeridian(resolved.latitude, resolved.longitude, message.polygons) ||
      isDrawnNear(message.polygons, resolved.latitude, resolved.longitude) ||
      namesThisPlace(message)
  );

  // Why no answer of this feed is an all-clear. It is printed once: in the scope line where everything
  // was read and nothing is listed, else in the note under the header.
  const withheldReason = feed?.withholdAllClear;
  const emptyAndFullyRead =
    matched.length === 0 &&
    countryLevel.length === 0 &&
    near.length === 0 &&
    naming.length === 0 &&
    !showUndrawn &&
    !indexTrimmed &&
    unavailableCount === 0 &&
    unreadLanguages.length === 0 &&
    uncertainEndCount === 0;

  let output = `# Weather Alerts — ${countryName}\n\n`;
  output += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n\n`;
  if (withheldReason !== undefined && !emptyAndFullyRead) {
    output += `⚠️ *${withheldReason} This is not a complete list.*\n\n`;
  }
  if (beside?.google?.ok && beside.google.value.alerts.length > 0) {
    // Above everything that says what this feed holds, so that no line below reads as a denial.
    output += googleListsTooLine(beside.google.value.alerts.length, publisher, warnings.length > 0);
  }
  // What is printed, not only counted, for the private note.
  const printedBlocks: NationalCapWarning[] = [];
  const printedEarlier: NationalCapWarning[] = [];
  // Set where the line about corrected times is printed; the footer reads it.
  let saysTimesCorrected = false;

  if (!active_only) {
    output += `*Note: historical alerts are not available for this region — showing current warnings only.*\n\n`;
  }

  for (const { language, warnings: { length: count } } of earlierRead) {
    output += `⚠️ *The ${language} edition of the ${publisher} feed could not be read again. `;
    output += `${count} warning message${count > 1 ? 's' : ''} from a read of it shortly before ${count > 1 ? 'stand' : 'stands'} at the end: `;
    output += `${count > 1 ? 'they' : 'it'} can have been withdrawn since, and another one can be missing — this is not an all-clear.*\n\n`;
  }
  const notShownLanguages = unreadLanguages.filter(name => !earlierRead.some(({ language }) => language === name));
  if (notShownLanguages.length > 0) {
    output += `⚠️ *The ${editionsPhrase(notShownLanguages)} of the ${publisher} feed could not be read. `;
    output += `A warning sent only in ${notShownLanguages.length > 1 ? 'those languages' : 'that language'} is not shown — this is not an all-clear.*\n\n`;
  }
  if (indexTrimmed) {
    if (hasEditions) {
      output += `*Note: at least one language edition of the ${publisher} feed listed more than ${itemLimit} alerts; only the first ${itemLimit} of each edition were checked.*\n\n`;
    } else {
      output += windowed
        ? `*Note: the ${publisher} feed listed more than ${itemLimit} alerts within the index window; only the first ${itemLimit} entries within the index window were checked.*\n\n`
        : `*Note: the ${publisher} feed listed more than ${itemLimit} alerts; only the first ${itemLimit} were checked.*\n\n`;
    }
  }
  if (unavailableCount > 0) {
    output += `⚠️ *${unavailableCount} alert${unavailableCount > 1 ? 's' : ''} in the ${publisher} feed `;
    output += `could not be loaded and ${unavailableCount > 1 ? 'are' : 'is'} not shown — this is not an all-clear for those alerts.*\n\n`;
  }
  if (limitedCount > 0) {
    // The part of the line above that a later question can read. With the cache off no document is
    // kept, so every question starts again at the first one and never reads the rest.
    output += `*${publisher} limits how many warnings can be read in a short time.`;
    output += CacheConfig.enabled
      ? ` Ask again in about ${LIMITED_FEED_RETRY_MINUTES} minutes to read the rest.*\n\n`
      : '*\n\n';
  }
  if (uncertainEndCount > 0) {
    // These warnings are in the list, so the line above about alerts that are not shown is not for
    // them. It stands here also when their drawn areas leave out this point.
    output += `⚠️ *${capitalize(uncertainEndClause(uncertainEndCount, ` in the ${publisher} feed`))}, `;
    output += `so the ${uncertainEndCount > 1 ? 'warnings count' : 'warning counts'} as still in force — this is not an all-clear.*\n\n`;
  }

  if (testsHere.length > 0) {
    // One line at every detail level: none of them is a warning of this answer, and none is in a count.
    output += testMessagesLine(testsHere, publisher, hasEditions);
  }

  // The naming warnings where nothing else is shown: they follow the scope sentence.
  const appendNamingOnly = (): void => {
    if (namedAs === undefined || naming.length === 0) {
      return;
    }
    if (detail === 'summary') {
      output += renderNationalCapCounts(`Naming ${namedAs}, not drawn over this point`, naming);
      output += `\n${COUNTS_ONLY_LINE}`;
      return;
    }
    const shown = naming.slice(0, displayCap);
    printedBlocks.push(...shown);
    const remainder = naming.slice(shown.length);
    const corrected = shown.filter(warning => warning.issued !== undefined).length;
    if (corrected > 0) {
      output += correctedTimesLine(corrected, shown.length, feed);
      saysTimesCorrected = true;
    }
    for (const warning of shown) {
      output += renderNationalCapWarning(warning, detail, true);
    }
    if (remainder.length > 0) {
      output += remainderNote(remainder, 'warning', detail, capSeverityRank);
    }
    if (detail !== 'full') {
      output += standardDetailHint(true, false, shown.length);
    }
  };

  const verdictAt = output.length;
  if (warnings.length === 0 && earlierRead.length > 0) {
    // Nothing of the new read is in force. "No alert in force" would contradict the block at the end.
    const count = earlierRead.reduce((sum, entry) => sum + entry.warnings.length, 0);
    output += `⚠️ **${count} active warning message${count > 1 ? 's' : ''} from a read shortly before**\n\n`;
  } else if (
    warnings.length === 0 &&
    (unavailableCount > 0 ? (documentOutcomes?.loaded ?? 0) > 0 : unreadLanguages.length > 0)
  ) {
    // Either documents loaded, none of them is in force, and others could not be
    // read; or every alert was read and a whole language edition was not.
    // The list did not fail, so the nothing-loaded text below would name the
    // wrong fault. The headline does not say "covering your location": nothing
    // read is in force, so location was never tested. It does not say
    // "expired": a cancelled or superseded alert is not expired. No ✅, because
    // the alerts that could not be read, or a warning sent only in the unread
    // edition, may be in force. At a listed place its reason ends the line.
    output += feed?.scopeEmptyAnswerToFeed === true
      ? `ℹ️ **No alert in force among those of ${publisher}'s feed that could be read.**\n\n`
      : `ℹ️ **No alert in force among those that could be read.**\n\n`;
    output += `*Checked against ${checkedAgainst}. `;
    output += `${notFullAllClearSentence(unavailableCount, trimmedPart, unreadLanguages, uncertainEndCount)}${placeHint}*\n\n`;
  } else if (warnings.length === 0 && unavailableCount > 0) {
    // Nothing loaded at all. A ✅ here would be a green check contradicted by
    // the caveat directly above it, so there is deliberately no ✅.
    output += `ℹ️ **The ${publisher} alert list could not be loaded for your location.**\n\n`;
  } else if (
    matched.length === 0 &&
    countryLevel.length === 0 &&
    near.length === 0 &&
    (unavailableCount > 0 || unreadLanguages.length > 0 || uncertainEndCount > 0)
  ) {
    // A *partial* load with nothing covering this point. The alerts that
    // could not be read (those of an unread language edition included) have
    // unknown areas, so a green check would claim an all-clear the feed never
    // supported — the same contradiction the nothing-loaded branch above avoids,
    // one threshold further along. The same holds when everything was read and the end of a warning
    // elsewhere is not certain; then the headline does not say that something was not read. The hint
    // for this place, or Mexico's, ends the scope line, or what was not read would look like the only doubt.
    if (namedAs !== undefined && naming.length > 0) {
      output += namingHeadline(naming.length, namedAs) + joinedLine;
    } else {
      output += unavailableCount > 0 || unreadLanguages.length > 0
        ? `ℹ️ **No alert covering your location among those that could be read.**\n\n`
        : `ℹ️ **No alert covering your location among those checked — this is not an all-clear.**\n\n`;
    }
    if (showUndrawn) {
      output += `*Checked against ${checkedAgainst} — ${notDrawnScope}. `;
      output += `${notFullAllClearSentence(unavailableCount, trimmedPart, unreadLanguages, uncertainEndCount)} ${statesHint}*\n\n`;
      output += undrawnBlock('In force in');
    } else {
      output += `*Checked against ${checkedAgainst} — ${othersScope}. `;
      output += `${notFullAllClearSentence(unavailableCount, trimmedPart, unreadLanguages, uncertainEndCount)}${placeHint}*\n\n`;
      appendNamingOnly();
    }
  } else if (matched.length === 0 && countryLevel.length === 0 && near.length === 0 && indexTrimmed) {
    // A trimmed index with nothing covering this point. The alerts past the
    // cut were never read, and unlike JMA's one-bulletin-per-office index a
    // CAP index item is an independent alert — item 201 can be a live warning
    // for this point. A trimmed set is never used for exclusion (G8), so no ✅.
    // Its own sentence: the unavailable one above would print a zero count. It ends in the same hint.
    output += namedAs !== undefined && naming.length > 0
      ? namingHeadline(naming.length, namedAs) + joinedLine
      : `ℹ️ **No alert covering your location among those checked — this is not an all-clear.**\n\n`;
    if (showUndrawn) {
      output += `*Checked against ${checkedAgainst} — ${notDrawnScope}; ${beyondCap} were not checked. ${statesHint}*\n\n`;
      output += undrawnBlock('In force in');
    } else {
      output += warnings.length > 0
        ? `*Checked against ${checkedAgainst} — ${othersScope}; ${beyondCap} were not checked.${placeHint}*\n\n`
        : hasEditions
          ? `*Checked against ${checkedAgainst} — no active warnings among the first ${itemLimit} alerts of each edition; the rest was not checked.${placeHint}*\n\n`
          : windowed
            ? `*Checked against ${checkedAgainst} — no active warnings among the first ${itemLimit} entries within the index window; the rest of the window was not checked.${placeHint}*\n\n`
            : `*Checked against ${checkedAgainst} — no active warnings among the first ${itemLimit} alerts; the rest of the feed was not checked.${placeHint}*\n\n`;
      appendNamingOnly();
    }
  } else if (matched.length === 0 && countryLevel.length === 0 && near.length === 0) {
    // Honest empty: the whole feed was read (untrimmed, nothing unavailable,
    // every language edition, no uncertain end), nothing covers this point. The
    // scope line says what was actually checked. The ✅ still goes at a
    // place that the feed is not seen to serve (`unservedAlertPlace`), and everywhere for a feed
    // whose empty list proves nothing (`withholdAllClear`).
    if (showUndrawn) {
      // The feed draws only parts of the areas it names, so a warning drawn elsewhere may still
      // apply here: no ✅ while any is in force, and each is listed.
      output += `ℹ️ **No drawn warning area covers your location in ${countryPhrase}.**\n\n`;
      output += `*Checked against ${checkedAgainst} — ${notDrawnScope}. ${statesHint}*\n\n`;
      output += undrawnBlock('In force in');
    } else {
      const quiet = testsHere.length > 0
        ? `no active warnings nationwide apart from the message${testsHere.length > 1 ? 's' : ''} above marked ${testKinds(testsHere)}`
        : 'no active warnings nationwide';
      if (unserved) {
        const scope = warnings.length > 0 ? notDrawnScope : quiet;
        output += namedAs !== undefined && naming.length > 0
          ? namingHeadline(naming.length, namedAs) + joinedLine
          : unservedPlaceHeadline('weather alert');
        // With a warning listed by name, the reason of the feed is in the note under the header.
        const reasons = withheldReason === undefined || !emptyAndFullyRead ? unserved.reason : `${unserved.reason} ${withheldReason}`;
        // Isla del Coco: "none nationwide" is not said of a feed that is known to leave warnings out.
        const scopeClause = feed?.scopeEmptyAnswerToFeed === true && warnings.length === 0 ? '' : ` — ${scope}`;
        output += `*Checked against ${checkedAgainst}${scopeClause}. ${reasons}*\n\n`;
        appendNamingOnly();
      } else if (withheldReason !== undefined && feed?.scopeEmptyAnswerToFeed === true && warnings.length === 0) {
        output += `ℹ️ **No active warning found in ${publisher}'s feed. This is not an all-clear.**\n\n`;
        output += `*Checked against ${checkedAgainst}. ${withheldReason}*\n\n`;
      } else if (withheldReason !== undefined) {
        const scope = warnings.length > 0 ? `${othersScope}, none covering this point` : quiet;
        output += unservedPlaceHeadline('weather alert');
        output += `*Checked against ${checkedAgainst} — ${scope}. ${withheldReason}*\n\n`;
      } else {
        const scope = warnings.length > 0 ? `${othersScope}, none covering this point` : quiet;
        output += testsHere.length > 0
          ? unservedPlaceHeadline('weather alert')
          : `✅ **No active weather alerts for your location in ${countryPhrase}.**\n\n`;
        output += `*Checked against ${checkedAgainst} — ${scope}.*\n\n`;
      }
    }
  } else {
    if (matched.length > 0) {
      output += `⚠️ **${matched.length} active warning${matched.length > 1 ? 's' : ''} matched to your location**\n\n`;
    } else if (countryLevel.length === 0) {
      output += near.length > 1
        ? `⚠️ **${near.length} active warnings drawn within ${NEAR_OUTLINE_KM} km of your location, none over it**\n\n`
        : `⚠️ **1 active warning drawn within ${NEAR_OUTLINE_KM} km of your location, not over it**\n\n`;
    }
    if (near.length > 0 && matched.length + countryLevel.length > 0 && detail !== 'summary') {
      // The near block stands last, so the top names it where the headline does not. "summary" has its count.
      output += `⚠️ *${near.length} more warning${near.length > 1 ? 's are' : ' is'} drawn within ${NEAR_OUTLINE_KM} km of this point, listed below.*\n\n`;
    }
    // Only country-level warnings below: nothing else says that the feed holds others. Those that name this place are
    // listed or counted below, and Mexico lists all others. One that could not be read has its own line above.
    const notListed = matched.length + near.length === 0 && !listUndrawn
      ? undrawn.filter(warning => !namingCandidates.has(warning)).length
      : 0;
    if (notListed > 0) {
      const many = notListed > 1;
      output += `⚠️ *${notListed} more active warning${many ? 's' : ''} in ${countryPhrase} ${many ? 'are' : 'is'} drawn elsewhere, not over your location, `;
      output += `and ${many ? 'are' : 'is'} not listed here. This is not an all-clear.*\n\n`;
    }

    if (detail === 'summary') {
      output += renderNationalCapCounts('Matched to your location', matched);
      const usual = gravestNational(matched);
      const coloured = gravestOfOwnColour(matched, usual.printed);
      // Without those of the list above. The ones that had a line before come first, so none of them loses it.
      const gravest = coloured.printed.length === 0
        ? usual
        : gravestNational(
          [...new Set([...usual.printed, ...matched])].filter(warning =>
            !coloured.printed.includes(warning) && (usual.printed.includes(warning) || !isOrangeOrRed(warning))),
          usual.lines !== ''
        );
      const printed = [...coloured.printed, ...gravest.printed];
      if (printed.length > 0) {
        // Where only the issue time is corrected (Brazil), no corrected time stands here.
        const corrected = feed?.sentUtcStampedAs === undefined ? printed.filter(({ issued }) => issued !== undefined).length : 0;
        output += `\n${corrected > 0 ? correctedTimesLine(corrected, printed.length, feed) : ''}${coloured.lines}${gravest.lines}`;
        output += countryLevel.length > 0 ? '\n' : '';
        saysTimesCorrected ||= corrected > 0;
      }
      output += renderNationalCapCounts(
        wasDamaged > 0
          ? 'Country-level (no usable geometry, or a drawing that does not cover your point and is very large or was damaged)'
          : drawnElsewhere > 0
            ? 'Country-level (no usable geometry, or a very large area drawing that does not cover your point)'
            : 'Country-level (no usable geometry)',
        countryLevel
      );
      if (naming.length > 0) {
        // Paragraphs of their own: Markdown would run the lines together (G233).
        output += `\n${renderNationalCapCounts(`Naming ${namedAs}, not drawn over this point`, naming)}`;
        output += joinedLine === '' ? '' : `\n${joinedLine.trimEnd()}\n`;
      }
      // With nothing for the place, "summary" prints these as lines. A kept warning for the place must not leave only a
      // count of them, so an answer with kept ones has the lines too. The count stays, because the lines have a limit.
      const listsUndrawn = showUndrawn && moreShown > 0;
      if (showUndrawn) {
        output += `\n${renderNationalCapCounts('In force, not drawn over this point', undrawn)}`;
      }
      if (near.length > 0) {
        // Its own paragraph, like the groups above; directly under the headline there is an empty line already.
        output += output.endsWith('\n\n') ? '' : '\n';
        output += `${renderNationalCapCounts(`Drawn within ${NEAR_OUTLINE_KM} km, not over your point`, near)}`;
      }
      if (hasEditions) {
        const joinedCounts = earlierRead.length > 0
          ? `Matching translations count as one within the new read. ${EARLIER_COUNTED_APART}`
          : 'A warning and its translations count as one where their times and severity agree; otherwise each is counted.';
        output += joinsTranslations
          ? `\n*${joinedCounts}*\n`
          : `\n*Each language's message is counted on its own, so one warning can be counted more than once.*\n`;
      }
      if (feed?.nameAreasNotShown === true) {
        // Nothing but counts is shown here, so every warning is named by its area.
        output += `\n**Areas named:** ${nameAreas([...matched, ...countryLevel])}\n`;
      }
      output += `\n${COUNTS_ONLY_LINE}`;
      if (listsUndrawn) {
        output += `*${statesHint}*\n\n${undrawnBlock('Also in force in')}`;
      }
    } else {
      // The display cap is combined across the blocks, so a long
      // country-level list cannot push the matched warnings off the page.
      // The naming block takes what the other two leave. The near block has a limit of its own.
      // A warning that only a large drawing puts over the point is always shown and takes no place. Else it would push
      // out one that stands before it at country level, and the answer would hide a warning because a drawing was read.
      // The same holds for one whose damaged linked file was read again (`isReread`), in both blocks: that can move it
      // here from the near block, or from the matched one.
      const isExtra = (warning: NationalCapWarning): boolean =>
        matchedByLargeDrawing.has(warning) || warning.isReread === true;
      const takingPlace = new Set(matched.filter(warning => !isExtra(warning)).slice(0, displayCap));
      const shownMatched = matched.filter(warning => takingPlace.has(warning) || isExtra(warning));
      const countryLevelBudget = displayCap - takingPlace.size;
      const takingCountryPlace = new Set(countryLevel.filter(warning => !isExtra(warning)).slice(0, countryLevelBudget));
      const shownCountryLevel = countryLevel.filter(warning => takingCountryPlace.has(warning) || isExtra(warning));
      const shownNaming = naming.slice(0, Math.max(0, countryLevelBudget - takingCountryPlace.size));
      const remainder = [
        ...matched.filter(warning => !shownMatched.includes(warning)),
        ...countryLevel.filter(warning => !shownCountryLevel.includes(warning)),
        ...naming.slice(shownNaming.length)
      ];

      const showDescription = detail === 'full' || feed?.descriptionAtStandard === true;
      // The language is stated only where it is not the feed's main one.
      const editionOf = (warning: NationalCapWarning): WarningEdition | undefined =>
        hasEditions
          ? {
              language: warning.editionLanguage === languages[0] ? undefined : singleLineText(warning.editionLanguage),
              translations: translationsOf.get(warning) ?? []
            }
          : undefined;
      // Counted over the blocks printed below, never over the remainder, whose times are not shown.
      const shown = [...shownMatched, ...shownCountryLevel, ...shownNaming, ...shownNear];
      printedBlocks.push(...shown);
      // A warning that names the place in its description keeps it at standard in every block but the matched one,
      // where it is over the point whatever its text says.
      const describes = (warning: NationalCapWarning): boolean =>
        showDescription ||
        shownNaming.includes(warning) ||
        (((warning.polygonUnavailable === true && !shownMatched.includes(warning)) || shownNear.includes(warning)) &&
          namesThisPlace(warning));
      const corrected = shown.filter(warning => warning.issued !== undefined).length;
      if (corrected > 0) {
        output += correctedTimesLine(corrected, shown.length, feed);
        saysTimesCorrected = true;
      }
      for (const warning of shownMatched) {
        output += renderNationalCapWarning(warning, detail, showDescription, editionOf(warning));
      }

      // The count is computed from the block itself, never from the service's
      // total, so this line can never disagree with the warnings printed
      // beneath it. The country-level *block* is the whole `countryLevel` set —
      // the alerts the display cap pushed into the remainder are part of the
      // block this sentence describes, not separate from it. Computing over
      // `shownCountryLevel` made the number change with `detail` and contradict
      // the remainder line beneath it.
      const lostGeometry = countryLevel.filter(warning => warning.polygonUnavailable).length - drawnElsewhere;
      // The sentence on a large drawing says where the warning stands, so the printed and the counted ones are apart.
      const listedElsewhere = shownCountryLevel.filter(isDrawnElsewhere).length;
      const countedElsewhere = drawnElsewhere - listedElsewhere;
      const countedElsewhereLine = countedElsewhere === 0
        ? ''
        : `*${countedElsewhere} further alert${countedElsewhere > 1 ? 's have' : ' has'} a very large area drawing that does not cover ` +
          `your point and ${countedElsewhere > 1 ? 'are' : 'is'} counted in the remainder below.*\n\n`;

      if (shownCountryLevel.length > 0) {
        if (lostGeometry > 0) {
          // "treated as", not "listed at": the claim is about how the alert was
          // routed — country-level rather than matched — and stays true for the
          // ones the display cap pushed into the remainder, which are counted
          // here but printed nowhere on this page.
          output += `*Area geometry for ${lostGeometry} alert${lostGeometry > 1 ? 's' : ''} could not be loaded or parsed, `;
          output += `so ${lostGeometry > 1 ? 'they are' : 'it is'} treated as country-level rather than matched to your point.*\n\n`;
        }
        if (listedElsewhere > 0) {
          const many = listedElsewhere > 1;
          output += `*${listedElsewhere} alert${many ? 's have' : ' has'} a very large area drawing that does not cover your point. `;
          output += `${many ? 'They are' : 'It is'} still listed here, because this server uses such drawings only to find warnings over a point.*\n\n`;
        }
        output += countedElsewhereLine;
        if (wasDamaged > 0) {
          // All of them are printed, because each has the mark.
          const many = wasDamaged > 1;
          output += `*${wasDamaged} alert${many ? 's have' : ' has'} an area drawing that does not cover your point. `;
          output += `${many ? 'They are' : 'It is'} still listed here, because ${many ? 'their area files were' : 'its area file was'} damaged when this server read ${many ? 'them' : 'it'}.*\n\n`;
        }
        const noGeometry = wasDamaged === shownCountryLevel.length
          ? 'the area drawings do not cover your point'
          : (listedElsewhere > 0
              ? 'no usable area geometry for these alerts, or a very large drawing that does not cover your point'
              : 'no usable area geometry for these alerts') + (wasDamaged > 0 ? ', or a drawing from a file that was damaged' : '');
        output += `**Country-level warnings** — *matched at country level (${noGeometry}) — they may not affect your exact location:*\n\n`;
        for (const warning of shownCountryLevel) {
          output += renderNationalCapWarning(warning, detail, describes(warning), editionOf(warning));
        }
      } else if (countryLevel.length > 0) {
        // The matched block consumed the whole display cap, so the
        // country-level block never renders. Its alerts are still counted in
        // the remainder note below, but without this line the fact that they
        // have no usable geometry would vanish silently.
        if (lostGeometry > 0) {
          output += `*${lostGeometry} further alert${lostGeometry > 1 ? 's' : ''} had no usable area geometry `;
          output += `and ${lostGeometry > 1 ? 'are' : 'is'} counted in the remainder below rather than matched to your point.*\n\n`;
        }
        output += countedElsewhereLine;
      }

      if (shownNaming.length > 0) {
        output += `**Also in force, naming ${namedAs} but not drawn over this point:**\n\n${joinedLine}`;
        for (const warning of shownNaming) {
          // The description is where these warnings name the place, so it is printed at standard too.
          output += renderNationalCapWarning(warning, detail, true);
        }
      } else if (naming.length > 0) {
        // The other two blocks used the whole display cap; without this line the fact would be lost.
        output += `*${naming.length} further warning${naming.length > 1 ? 's' : ''} naming ${namedAs}, not drawn over this point, `;
        output += `${naming.length > 1 ? 'are' : 'is'} counted in the remainder below.*\n\n`;
      }

      if (remainder.length > 0) {
        output += remainderNote(remainder, 'warning', detail, capSeverityRank);
        if (feed?.nameAreasNotShown === true) {
          const many = remainder.length > 1;
          output += `*Area${many ? 's' : ''} of the ${remainder.length} warning${many ? 's' : ''} not shown: ${nameAreas(remainder)}. `;
          output += `The area can differ from the place in a warning's headline.*\n\n`;
        }
      }
      if (shownNear.length > 0) {
        // Below the note on the remainder: two sentences above point down to that note.
        // The 5 km stand above the blocks and in the area note of each warning, so not a third time here.
        output += `**Drawn beside your point:**\n\n`;
        for (const warning of shownNear) {
          output += renderNationalCapWarning(warning, detail, describes(warning), editionOf(warning), nearAreaNote(NEAR_OUTLINE_KM));
        }
        if (nearRemainder.length > 0) {
          output += remainderNote(nearRemainder, 'warning', detail, capSeverityRank);
        }
      }
      if (showUndrawn) {
        // Outside the display cap above: the matched and country-level blocks render as without the flag.
        output += undrawnBlock('Also in force in');
      }
      if (detail !== 'full') {
        // A feed whose descriptions are already printed above must not point to "full" for them. A
        // translation prints its headline only, so there "full" has more to give.
        const hasTranslation = shown.some(
          warning => (translationsOf.get(warning)?.length ?? 0) > 0
        );
        output += standardDetailHint(shown.every(describes), hasTranslation, shown.length);
      }
    }
  }

  // What an edition that failed now gave to an earlier read of the same call. Each edition has a display limit of its
  // own, so it takes no place from a new warning, and nothing here is joined with one as its translation.
  for (const { language, warnings: earlier, added = moreShown } of earlierRead) {
    output += `**Read shortly before, from the ${language} edition** — *it could not be read again, so these can have been withdrawn since; `;
    output += `matched at country level, so they may not affect your exact location:*\n\n`;
    const sorted = [...earlier].sort(compareBySeverityThenExpiry);
    if (detail === 'summary') {
      output += `${renderNationalCapCounts('Read shortly before', sorted)}\n`;
      continue;
    }
    const { shown, remainder } = splitAtLimits(sorted, detail, undefined, Math.min(added, moreShown));
    printedEarlier.push(...shown);
    for (const warning of shown) {
      output += renderNationalCapWarning(warning, detail, true, {
        language: warning.editionLanguage === language ? undefined : singleLineText(warning.editionLanguage),
        translations: []
      });
    }
    if (remainder.length > 0) {
      output += remainderNote(remainder, 'warning', detail, capSeverityRank);
    }
  }
  if (detail === 'summary' && warnings.length === 0 && earlierRead.length > 0) {
    // With a new warning, both lines stand above already.
    output += earlierRead.length > 1 ? `*${EARLIER_COUNTED_APART}*\n\n` : '';
    output += COUNTS_ONLY_LINE;
  }

  output += `---\n`;
  const accessed = feed?.appendAccessDate === true
    ? `, accessed ${new Date().toISOString().slice(0, 10)} (UTC)`
    : '';
  // The licence (CC BY 4.0) asks for a change to be stated.
  const asShown = saysTimesCorrected
    ? `alert text shown unmodified as issued, ${feed?.sentUtcStampedAs === undefined ? 'times' : 'issue times'} corrected as stated above`
    : 'alerts shown unmodified as issued, times as published';
  output += `*Data source: ${feed?.attribution ?? publisher}${accessed}; ${asShown}.*\n`;
  if (beside?.google) {
    output += googleSection(beside.google, countryCode, detail, timeFormat);
  }

  // Only what another try can bring: a document that the publisher's request limit kept back is not asked for
  // sooner, and a feed that is rationed is not asked again for one that it refused.
  const notReached = Math.max(0, (documentOutcomes?.unreachable ?? 0) + (documentOutcomes?.unsettled ?? 0) - limitedCount);
  const refused = feed && !isRationed(feed) ? (documentOutcomes?.refused ?? 0) + (documentOutcomes?.unusable ?? 0) : 0;
  // One part for each language edition, so that a warning of one that was not read again is not taken as over.
  // By the feed it was read from: a document that states another language came with that feed, and is gone with it
  const editions = hasEditions ? languages : [undefined];
  // Such an edition is still unread, but with what the answer shows of it. Nothing marks a warning as earlier in
  // `alsoShown`: the answer that had it new would then hold one that this answer lacks, and win. The view that sets the
  // times of the tries (`asStated`) stays empty, so they are the same as without the earlier warnings (G406).
  const notedEarlier = (name: string): Partial<AlertPart> | undefined => {
    const earlier = earlierEditions.find(({ language }) => language === name);
    // One that is over is held here though it may not be printed, as one over the display limit is
    return earlier && { ...notedWarnings([...earlier.warnings, ...(earlier.over ?? []).map(({ warning }) => warning)], feed), asStated: { shown: [], contents: [] }, isEarlier: true };
  };
  const listedOf = (list: readonly NationalCapWarning[]): ListedWarning[] =>
    (notedWarnings(list, feed).contents ?? []).map(({ text, areas, endsMs }, index) => {
      const { colour } = list[index];
      return { text, areas, endsMs, ...(colour && { colour }) };
    });
  // An entry of the naming block stands for each message with its text, and prints the areas of all. Which of them is
  // the first one can change when a message is added, so each is noted, with what the entry prints.
  const messagesOf = (printed: NationalCapWarning): NationalCapWarning[] =>
    naming.includes(printed)
      ? namingMessages
          .filter(message => equalTextKey(message) === equalTextKey(printed))
          .map(({ identifier, sender, sent }) => ({ ...printed, identifier, sender, sent }))
      : [printed];
  // Every group but the warnings elsewhere. Each of these takes the ✅ away.
  const forPlace = [...matched, ...countryLevel, ...near, ...namingMessages, ...(showUndrawn ? undrawn : [])];
  const complete = national.withKept;
  const isInForce = ({ warning }: KeptDocument): boolean => filterActiveCapWarnings([warning], new Date()).length > 0;
  const completedWith = async (
    inPlaceOf?: AlertNote,
    only?: KeptSelection,
    order?: WarningOrder
  ): Promise<HandlerResult | undefined> => {
    const completed = complete?.(only);
    // In the reduced answer a document that is over needs no room. With room to spare, one that is only counted would be printed
    const count = completed && (only ? (completed.added ?? []).filter(isInForce).length : completed.count);
    return completed && handleNationalCapAlerts(resolved, nationalCapService, countryCode, active_only, detail, timeFormat, {
      national: completed.read, google: beside?.google, moreShown: Math.min(count ?? 0, FULL_DISPLAY_CAP), leads: naming, inPlaceOf, order
    });
  };
  const withKept = complete && ((inPlaceOf?: AlertNote) => completedWith(inPlaceOf));
  const withSomeKept = complete && (async (inPlaceOf: AlertNote, printsAll: (answer: HandlerResult) => boolean): Promise<HandlerResult | undefined> => {
    const textOf = (warning: NationalCapWarning): string => notedWarnings([warning], feed).contents?.[0]?.text ?? '';
    const textsShown = new Set(inPlaceOf.parts.flatMap(({ contents = [] }) => contents.map(({ text }) => text)));
    const ended = new Set<string>();
    const isShown = (warning: NationalCapWarning): boolean => {
      ended.add(textOf(warning));
      return textsShown.has(textOf(warning));
    };
    // One that a read ended stays as the other answer has it: not printed where that one counts it, and no entry where it is a line
    const printsMoreOfEnded = (answer: HandlerResult): boolean => (alertNoteOf(answer)?.listed ?? []).some(({ text, isLine }) =>
      ended.has(text) && !inPlaceOf.listed?.some(other => other.text === text && (isLine || !other.isLine)));
    // Nor is its area named for the first time: this answer names all areas, and the other one only the first of them
    const namesMoreOfEnded = (answer: HandlerResult): boolean => (alertNoteOf(answer)?.areasNamed ?? []).some(({ area, texts }) =>
      texts.every(text => ended.has(text) && !inPlaceOf.listed?.some(other => other.text === text && !other.isLine)) &&
      !inPlaceOf.areasNamed?.some(other => other.area === area));
    const kept = complete()?.added ?? [];
    const shownIds = kept.filter(({ warning }) => textsShown.has(textOf(warning))).map(({ id }) => id);
    // Among equal ones the order of the index would decide which are over a display limit: what the other answer prints
    // goes first, then what is added, then the rest, and last what a read ended, which would refuse the whole answer
    const textsPrinted = new Set(inPlaceOf.listed?.map(({ text }) => text));
    // An identifier alone does not name a record: two editions, and two warnings of one batch, can share it. The signature
    // has all that a reader sees of the text, the instruction too
    const keyOf = (warning: NationalCapWarning): string =>
      JSON.stringify([warning.sourceEdition, warning.identifier, warning.sender, warning.sent, capMessageSignature(warning)]);
    // Last the whole record, with its areas and outlines. When that is equal too, no reader can tell the two apart
    const byKey = (a: { warning: NationalCapWarning; key: string }, b: typeof a): number => {
      const [one, other] = a.key === b.key ? [JSON.stringify(a.warning), JSON.stringify(b.warning)] : [a.key, b.key];
      return one === other ? 0 : one < other ? -1 : 1;
    };
    const printed = new Set([...warnings, ...earlierRead.flatMap(entry => entry.warnings), ...kept.map(({ warning }) => warning)]
      .filter(warning => textsPrinted.has(textOf(warning))).map(keyOf));
    const addable = new Set(kept.filter(({ id }) => !shownIds.includes(id)).map(({ warning }) => keyOf(warning)));
    const order: WarningOrder = list => list
      .map(warning => ({ warning, key: keyOf(warning) }))
      .map(one => ({ ...one, rank: printed.has(one.key) ? 0 : addable.has(one.key) ? 1 : ended.has(textOf(one.warning)) ? 3 : 2 }))
      .sort((a, b) => a.rank - b.rank || (a.rank === 0 ? 0 : byKey(a, b)))
      .map(({ warning }) => warning);
    const answerWith = (documents: readonly KeptDocument[]): Promise<HandlerResult | undefined> =>
      completedWith(inPlaceOf, { ids: new Set([...shownIds, ...documents.map(({ id }) => id)]), isShown }, order);
    // Each one alone beside those that the other answer shows, so that the order of the documents decides nothing
    const harmless: KeptDocument[] = [];
    for (const document of kept) {
      const one = shownIds.includes(document.id) ? undefined : await answerWith([document]);
      if (one && printsAll(one)) {
        harmless.push(document);
      }
    }
    // Together no more than the limits grow by, or they would push out what the other answer shows. The rest stays not read
    // One that is over takes no room, but it was read, and it counts for the others as in every answer
    const added = harmless
      .sort((a, b) => Number(isInForce(b)) - Number(isInForce(a)) || compareBySeverityThenExpiry(a.warning, b.warning) || (a.id < b.id ? -1 : 1))
      .filter((document, index) => index < FULL_DISPLAY_CAP || !isInForce(document));
    const some = added.some(isInForce) ? await answerWith(added) : undefined;
    return some && !printsMoreOfEnded(some) && !namesMoreOfEnded(some) ? some : undefined;
  });
  return withAlertNote(
    locatedAnswer(output, resolved, verdictAt),
    {
      parts: [
        ...editions.map((language, index) =>
          language !== undefined && unreadLanguages.includes(language)
            ? { ...unreadPart(`${countryCode} ${language}`), ...notedEarlier(language) }
            : readPart(`${countryCode} ${language ?? ''}`, {
                ...notedWarnings(warnings.filter(({ sourceEdition }) => language === undefined || sourceEdition === language), feed),
                ...(language !== undefined && {
                  asStated: notedWarnings(warnings.filter(({ editionLanguage }) => editionLanguage === language), feed)
                }),
                missing: index === 0 ? notReached : 0,
                refused: index === 0 ? refused : 0,
                whole: unavailableCount === 0 && !indexTrimmed
              })
        ),
        ...(beside?.google ? [beside.google.ok ? googlePart(beside.google.value) : unreadPart('google')] : [])
      ],
      listed: [
        ...printedBlocks.flatMap(printed => {
          const byline = JSON.stringify([printed.issued ?? printed.sent, printed.senderName, ...(detail === 'full' ? [printed.web] : [])]);
          return listedOf(messagesOf(printed)).map(entry => (naming.includes(printed) ? { ...entry, byline } : entry));
        }),
        ...listedOf([
          ...printedBlocks.flatMap(warning => translationsOf.get(warning) ?? []),
          // Mexico's list of lines, as far as it is printed
          ...printedLines
        ]).map(entry => ({ ...entry, isLine: true as const })),
        ...listedOf(printedEarlier).map(entry => ({ ...entry, isEarlier: true as const }))
      ],
      forPlace: listedOf([
        ...forPlace,
        ...forPlace.flatMap(warning => translationsOf.get(warning) ?? []),
        ...earlierEditions.flatMap(({ warnings: earlier }) => earlier)
      ]),
      ...(areasNamed.length > 0 && {
        areasNamed: areasNamed.map(({ area, warnings: having }) => ({ area, texts: listedOf(having).map(({ text }) => text) }))
      }),
      ...(withKept && { withKept }),
      ...(withSomeKept && { withSomeKept }),
      ...(notReached + refused > 0 ? { prepareAgain: () => nationalCapService.askAgainForDocuments(countryCode) } : {})
    }
  );
}


/**
 * JMA's four tiers, in the order a reader should see them. `解除` (lifted) is
 * not a tier — a lifted kind is not an active warning at all and never reaches
 * this ranking.
 */
const JMA_TIER_RANK: Record<string, number> = { emergency: 0, urgent: 1, warning: 2, advisory: 3 };

/**
 * Statuses that mean a kind is **not in force**.
 *
 * Deliberately a list of what is *not in force* rather than a list of what is
 * active, so the default for anything unrecognised is to **show** the warning.
 * The observed vocabulary is `継続` (continuing), `発表` (newly issued),
 * `警報から注意報` (downgraded to advisory), `解除` (lifted) and
 * `発表警報・注意報はなし` (no warnings or advisories issued); a status JMA
 * adds later would be shown with its own text beside it rather than silently
 * dropped. On safety data the safe direction is a warning we are unsure about,
 * never a warning we quietly discarded.
 *
 * `発表警報・注意報はなし` is JMA's **explicit quiet marker**, not a
 * warning: an office publishes it for an area that currently carries nothing.
 * It is routine — over one week 65 of Tokyo's 132 area blocks carried it — and
 * treating it as active rendered a fabricated `⚠️ 1 active warning`, the mirror
 * image of the fabricated all-clear this branch exists to prevent.
 */
const JMA_NOT_IN_FORCE_STATUSES = new Set(['解除', '発表警報・注意報はなし']);

/**
 * Statuses that mean "in force, nothing unusual about how it got there", and so
 * need no status line of their own at `standard` detail. Everything else —
 * including a downgrade and anything unrecognised — is shown.
 */
const JMA_PLAIN_ACTIVE_STATUSES = new Set(['継続', '発表']);

/**
 * Is this kind a warning that is currently in force?
 *
 * Two ways to be `false`, and both matter. The **status** test is the
 * vocabulary one above. The **structural** test is that a kind carrying neither
 * a name nor a code names no hazard at all — there is nothing a reader could
 * act on and nothing to render but `(unnamed warning)`, so it is a marker
 * however its status reads. Anything that names a hazard stays active, so an
 * unrecognised status still shows.
 */
function isJmaKindActive(kind: JmaWarningKind): boolean {
  if (kind.status !== undefined && JMA_NOT_IN_FORCE_STATUSES.has(kind.status)) {
    return false;
  }
  return kind.name !== undefined || kind.code !== undefined;
}

/** A kind paired with the display severity `remainderNote` groups on. */
interface JmaRenderableKind {
  kind: JmaWarningKind;
  severity: string;
}

const JMA_TIER_LABEL: Record<string, string> = {
  emergency: 'Emergency Warning',
  urgent: 'Urgent Warning',
  warning: 'Warning',
  advisory: 'Advisory'
};

/** Rank of a `JMA_TIER_LABEL` word for the remainder line; lower is more severe. Read by own key. */
const JMA_LABEL_RANK: Record<string, number> = { 'Emergency Warning': 0, 'Urgent Warning': 1, 'Warning': 2, 'Advisory': 3 };

function jmaSeverityRank(severity: string): number {
  return Object.prototype.hasOwnProperty.call(JMA_LABEL_RANK, severity) ? JMA_LABEL_RANK[severity] : 4;
}

function toRenderable(kind: JmaWarningKind): JmaRenderableKind {
  const tier = kind.name ? classifyJmaTier(kind.name) : undefined;
  return { kind, severity: tier ? JMA_TIER_LABEL[tier] : 'Unknown' };
}

function byJmaTier(a: JmaRenderableKind, b: JmaRenderableKind): number {
  const rank = (r: JmaRenderableKind): number => {
    const tier = r.kind.name ? classifyJmaTier(r.kind.name) : undefined;
    return tier ? JMA_TIER_RANK[tier] : 4;
  };
  return rank(a) - rank(b);
}

/**
 * One warning line.
 *
 * The Japanese name renders **verbatim, always**, and the English gloss is
 * added only where the table knows it — an unknown code degrades to "Japanese
 * name, no English" and is never dropped. The status renders beside it, so a
 * downgraded or unrecognised state is visible rather than flattened into
 * "active".
 */
function renderJmaKind(kind: JmaWarningKind, detail: Detail): string {
  const name = singleLineText(kind.name) ?? '(unnamed warning)';
  const gloss = kind.name ? glossJmaWarningName(kind.name) : undefined;
  let output = gloss ? `### ${name} — ${gloss}\n` : `### ${name}\n`;

  const condition = singleLineText(kind.condition);
  if (condition) {
    const conditionGloss = kind.condition ? glossJmaCondition(kind.condition) : undefined;
    output += conditionGloss
      ? `- **For:** ${condition} (${conditionGloss})\n`
      : `- **For:** ${condition}\n`;
  }
  const notes = (kind.notes ?? []).map(note => {
    const noteGloss = glossJmaNote(note);
    const text = hazardName(note);
    return noteGloss && text !== undefined ? `${text} (${noteGloss})` : text;
  }).filter(note => note !== undefined);
  if (notes.length > 0) {
    output += `- **Notes:** ${notes.join(', ')}\n`;
  }
  // At `full`, every status shows. At `standard`, only a status that is *not*
  // one of the two plain in-force values does — so a downgrade, or a status
  // this server does not recognise, is visible rather than flattened into
  // "active", while an ordinary 継続 does not add a line to every warning.
  const plainlyActive = kind.status !== undefined && JMA_PLAIN_ACTIVE_STATUSES.has(kind.status);
  const status = singleLineText(kind.status);
  if (status && (detail === 'full' || !plainlyActive)) {
    output += `- **Status:** ${status}\n`;
  }
  const code = singleLineText(kind.code);
  if (detail === 'full' && code) {
    output += `- **JMA code:** ${code}\n`;
  }
  return output + '\n';
}

/**
 * How a resolved area is named in prose.
 *
 * Always the Japanese name with its English beside it, and **always** the
 * issuing office in the same sentence, because a class10 name is not unique:
 * `北部` / "Northern Region" labels 17 different areas and `南部` / "Southern
 * Region" 18. They are prefecture sub-region labels and mean nothing on their
 * own, so this never returns a bare name.
 */
function jmaAreaLabel(area: { name: string; enName: string }): string {
  const name = singleLineText(area.name) ?? '';
  const enName = singleLineText(area.enName) ?? '';
  return name === enName ? name : `${name} (${enName})`;
}

/** The licence-mandated attribution, reproduced exactly, plus its English gloss and the source URL. */
function jmaAttribution(): string {
  let output = `---\n`;
  output += `*出典：気象庁ホームページ (Source: Japan Meteorological Agency Homepage) — ${JMA_SOURCE_URL}*\n`;
  output += `*Warning names are shown as published; English glosses are added for convenience.*\n`;
  return output;
}

/**
 * Japan — JMA's disaster-prevention XML feed, matched to the requested point
 * through the committed class10 geometry artifact.
 *
 * **Contract, not garnish.** Every upstream call below is a bare `await` with
 * no try/catch, matching all five sibling renderers in this file: a failed
 * geometry load, index fetch or document fetch **propagates**. A fabricated
 * "no warnings" assembled from a failed fetch is the worst output this file can
 * produce.
 *
 * There are four distinct not-an-all-clear states here, and each renders as its
 * own sentence with **no ✅**, because they are different claims:
 *
 *   1. the point is in Japan but inside no published warning area (offshore);
 *   2. the area has **no issuing office** — it resolves normally and simply has
 *      nobody publishing warnings for it;
 *   3. the office publishes no bulletin in the index at all;
 *   4. the area resolved from our artifact does **not appear** in the office's
 *      document, meaning the committed geometry has drifted from the live feed.
 *
 * State 4 is the per-request cross-check the design is built around: JMA's own
 * documented `bosai` warning endpoint has been answering HTTP 200 with
 * well-formed but frozen content since May 2026, and a check that the answer
 * actually covers the point asked about is the only mechanism here that catches
 * that class of failure.
 */
async function handleJmaAlerts(
  resolved: ResolvedLocation,
  jmaService: JmaService,
  active_only: boolean,
  detail: Detail,
  timeFormat: TimeFormat
): Promise<HandlerResult> {
  const areas = await loadJmaAreas();
  const area = resolveJmaArea(resolved.latitude, resolved.longitude, areas);

  let output = `# Weather Alerts — Japan\n\n`;
  output += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n\n`;
  if (!active_only) {
    output += `*Note: historical alerts are not available for this region — showing current warnings only.*\n\n`;
  }

  // State 1. Inside Japan by country, outside every published warning area —
  // coastal water just offshore is the usual cause. Not an all-clear: JMA
  // publishes nothing for this point either way, so we cannot speak for it.
  if (!area) {
    output += `ℹ️ **This point is not inside any JMA warning area.**\n\n`;
    output += `*JMA publishes warnings for named land areas; a point offshore or outside those areas has no warning area to check. This is not an all-clear.*\n\n`;
    output += jmaAttribution();
    return prependLocationLine({ content: [{ type: 'text', text: output }] }, resolved);
  }

  // State 2. The area resolves but no office issues warnings for it. Rendered
  // without the area's name on purpose: this area's upstream map label is
  // byte-identical to a *different*, real area that does have an office, so
  // printing it here would state something false about that other area. The
  // note says only what is true — that nobody publishes warnings for this
  // point — and says nothing about why.
  if (!area.officeCode) {
    output += `ℹ️ **No JMA office issues weather warnings for this location.**\n\n`;
    output += `*The location falls inside a mapped area that no Japan Meteorological Agency office publishes warnings for, so there is nothing to report — this is not an all-clear.*\n\n`;
    output += jmaAttribution();
    return prependLocationLine({ content: [{ type: 'text', text: output }] }, resolved);
  }

  const result = await jmaService.getWarnings(area.officeCode);
  const label = jmaAreaLabel(area);

  // A trimmed index is a caveat, never an exclusion (G8) — the office may well
  // have a bulletin among the entries that were not scanned.
  if (result.indexTrimmed) {
    output += `*Note: the JMA feed listed more bulletins than could be scanned; only the most recent were checked. This may not be the complete picture.*\n\n`;
  }
  if (result.indexUnparsedEntries > 0) {
    output += `*Note: ${result.indexUnparsedEntries} entr${result.indexUnparsedEntries > 1 ? 'ies' : 'y'} in the JMA feed could not be identified and ${result.indexUnparsedEntries > 1 ? 'were' : 'was'} not checked.*\n\n`;
  }
  if (result.indexStale) {
    output += `⚠️ *The JMA feed's most recent bulletin nationwide is unusually old, so this may not reflect current conditions — this is not an all-clear.*\n\n`;
  }
  if (result.indexClockUnknown) {
    output += `⚠️ *The JMA feed's most recent bulletin carries no readable timestamp, so how current this is could not be checked — this is not an all-clear.*\n\n`;
  }

  const setAside = result.setAside ?? [];
  output += jmaSetAsideLine(setAside, result.document !== undefined, result.olderUnchecked);
  const isUnclear = result.document?.hasUnclearField === true;
  if (isUnclear) {
    output += `⚠️ *The status, the type, the headline or the notice of this JMA bulletin is repeated or damaged, so it is not certain that the bulletin is in force as it stands. This is not an all-clear.*\n\n`;
  }

  // Which of the caveats above, if any, contradict a ✅.
  //
  // A caveat saying "this may not be the current picture" and a ✅ saying "no
  // warnings here" are two claims in one output, and the second is the one a
  // reader acts on (G11). So where such a caveat is present and this area
  // carries nothing, the empty is reported as *unconfirmed* rather than clear.
  //
  // `indexTrimmed` is deliberately NOT in this set: the scan is newest-first,
  // so the entries the cap dropped are older than the one used, and a trimmed
  // index cannot be hiding a newer bulletin for this office. `indexUnparsedEntries`
  // is, because an entry whose filename could not be read might be exactly that.
  // An area whose own warning entries could not all be read is unconfirmed for
  // that area only (`areaUnconfirmed`, below), never for the whole bulletin.
  const unconfirmed = result.indexStale || result.indexClockUnknown || result.indexUnparsedEntries > 0 || setAside.length > 0 || isUnclear;

  // State 3. Every office publishes this bulletin type continuously, so an
  // office with no entry means the answer is unknown rather than negative.
  if (!result.document) {
    output += result.olderUnchecked
      ? `ℹ️ **None of the ${setAside.length} newest JMA warning bulletins for ${label} could be used.**\n\n`
      : `ℹ️ **No current JMA warning bulletin was found for ${label}.**\n\n`;
    output += `*The Japan Meteorological Agency publishes warnings for this area, but ${result.olderUnchecked
      ? 'this server does not read more of its bulletins than these'
      : `no current bulletin for it ${setAside.length > 0 ? 'that could be used ' : ''}appeared in the feed`}, so its status could not be confirmed — this is not an all-clear.*\n\n`;
    output += jmaAttribution();
    return prependLocationLine({ content: [{ type: 'text', text: output }] }, resolved);
  }

  // Above every branch below: the level stands in the texts of the bulletin only, and speaks for the whole area of the office.
  output += jmaUrgentWarningBlock(result.document);
  const urgentNamed = namesJmaUrgentWarning(result.document);

  const office = singleLineText(result.document.publishingOffice) ?? 'the Japan Meteorological Agency';
  const matchedArea: JmaWarningArea | undefined = result.document.areas.find(
    documentArea => documentArea.code === area.code
  );

  // State 4. The cross-check. Our committed geometry says this point is in area
  // X; the office's own current bulletin does not mention X. Either the
  // artifact has drifted from the live feed or the feed has changed shape, and
  // in both cases we do not know this point's warning status.
  if (!matchedArea) {
    output += `ℹ️ **The warning area for this location could not be matched in ${office}'s current bulletin.**\n\n`;
    output += `*This server resolved the location to ${label}, which does not appear in the bulletin that office published, so its warning status could not be confirmed — this is not an all-clear. The area list may have changed since this server's copy was generated.*\n\n`;
    output += jmaAttribution();
    return prependLocationLine({ content: [{ type: 'text', text: output }] }, resolved);
  }

  // Entries the parser kept out of this area's kinds (unreadable, or past the
  // per-area cap). A trimmed list is never "none" (G8): the note renders on
  // every branch below, and with nothing active this area is unconfirmed.
  const unreadHere = matchedArea.unreadKinds ?? 0;
  if (unreadHere > 0) {
    output += `*Note: ${unreadHere} warning entr${unreadHere > 1 ? 'ies' : 'y'} for ${label} in this bulletin could not be read and ${unreadHere > 1 ? 'are' : 'is'} not shown.*\n\n`;
  }
  const areaUnconfirmed = unconfirmed || unreadHere > 0 || urgentNamed;

  // `解除` means lifted. Rendering a lifted warning as active is a fabricated
  // warning — the mirror image of a fabricated all-clear, and just as wrong.
  // Anything unrecognised counts as active and shows its own status text.
  const activeKinds = matchedArea.kinds.filter(isJmaKindActive).map(toRenderable);
  activeKinds.sort(byJmaTier);

  // Scope context: what else this office currently has in force, so the reader
  // can tell "nothing anywhere" from "nothing here". Counted over the office's
  // other areas in the same bulletin.
  const elsewhere = result.document.areas
    .filter(documentArea => documentArea.code !== area.code)
    .reduce((total, documentArea) => total + documentArea.kinds.filter(isJmaKindActive).length, 0);
  // Unread entries in the other areas make no claim about this one, but they do
  // stop the ✅ line from saying the whole bulletin is quiet.
  const unreadElsewhere = result.document.areas.some(
    documentArea => documentArea.code !== area.code && (documentArea.unreadKinds ?? 0) > 0
  );

  const issued = singleLineText(result.document.reportDateTime);
  // The stamp stays as published: JMA's licence terms require its content to be reproduced unmodified.
  // Beside it, the same moment on the clock of Japan, where the stamp names one.
  const issuedClock = capInstantMs(issued) === undefined || issued === undefined
    ? ''
    : ` (${formatInTimezoneWithZone(issued, 'Asia/Tokyo', 'medium', timeFormat)})`;
  const issuedPhrase = issued ? ` at ${issued}${issuedClock}` : '';

  const verdictAt = output.length;
  if (activeKinds.length === 0 && areaUnconfirmed) {
    // State 5. The bulletin was fetched and names this area, and the area
    // carries nothing — but a caveat above says the feed may not be the
    // current picture. No ✅: an all-clear that its own output contradicts is
    // worse than no answer.
    output += `ℹ️ **No warnings are in force for ${label} in the bulletin that could be read.**\n\n`;
    output += `*The bulletin from ${office}${issuedPhrase} carries nothing for this area, but ${urgentNamed ? 'the text above names a higher level in the area of this office' : 'the caveat above means it may not be the current picture'}, so this could not be confirmed — this is not an all-clear.*\n\n`;
  } else if (activeKinds.length === 0) {
    // An honest empty: the bulletin was fetched, it names this area, the area
    // carries nothing in force, and nothing above casts doubt on the feed.
    // This is the one branch that earns a ✅.
    output += `✅ **No active weather warnings for ${label}.**\n\n`;
    // With unread entries elsewhere, a positive count is only the count of what could be read.
    output += elsewhere > 0 && unreadElsewhere
      ? `*Checked against the current bulletin from ${office}${issuedPhrase} — ${elsewhere} warning${elsewhere > 1 ? 's' : ''} in force in the other areas that could be read, none for this one; some warning entries elsewhere in that bulletin could not be read.*\n\n`
      : elsewhere > 0
        ? `*Checked against the current bulletin from ${office}${issuedPhrase} — ${elsewhere} warning${elsewhere > 1 ? 's' : ''} in force in other areas of that bulletin, none for this one.*\n\n`
        : unreadElsewhere
          ? `*Checked against the current bulletin from ${office}${issuedPhrase} — none for this area, and none in the other areas that could be read; some warning entries elsewhere in that bulletin could not be read.*\n\n`
          : `*Checked against the current bulletin from ${office}${issuedPhrase} — no warnings in force in any area of that bulletin.*\n\n`;
  } else {
    output += `⚠️ **${activeKinds.length} active warning${activeKinds.length > 1 ? 's' : ''} for ${label}**\n\n`;
    output += `*Issued by ${office}${issuedPhrase}.*\n\n`;

    if (detail === 'summary') {
      const counts = new Map<string, number>();
      for (const renderable of activeKinds) {
        counts.set(renderable.severity, (counts.get(renderable.severity) ?? 0) + 1);
      }
      for (const [severity, count] of counts) {
        output += `- **${severity}:** ${count}\n`;
      }
      output += hazardCountLine(activeKinds.map(({ kind }) => {
        const name = singleLineText(kind.name);
        const gloss = kind.name ? glossJmaWarningName(kind.name) : undefined;
        return name !== undefined && gloss ? `${name} (${gloss})` : name;
      })).replace(/^(?=.)/, '- ');
      output += `\n*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n`;
    } else {
      const cap = detail === 'full' ? FULL_DISPLAY_CAP : STANDARD_DISPLAY_CAP;
      const shown = activeKinds.slice(0, cap);
      const remainder = activeKinds.slice(shown.length);

      for (const renderable of shown) {
        output += renderJmaKind(renderable.kind, detail);
      }
      if (remainder.length > 0) {
        output += remainderNote(remainder, 'warning', detail, jmaSeverityRank);
      }
      if (elsewhere > 0) {
        output += unreadElsewhere
          ? `*${elsewhere} further warning${elsewhere > 1 ? 's' : ''} in force in the other areas of the same bulletin that could be read, not covering this location; some warning entries elsewhere in that bulletin could not be read.*\n\n`
          : `*${elsewhere} further warning${elsewhere > 1 ? 's' : ''} in force in other areas of the same bulletin, not covering this location.*\n\n`;
      }
      if (detail !== 'full') {
        output += `*Showing standard detail. Use detail="full" for warning status and JMA codes.*\n\n`;
      }
    }
  }

  output += jmaAttribution();
  return locatedAnswer(output, resolved, verdictAt);
}

/**
 * Country names that read naturally only with a definite article, so prose
 * says "in the Philippines" rather than "in Philippines". The block headers
 * keep the bare name, which is correct in title position.
 */
const COUNTRY_NAMES_NEEDING_ARTICLE = new Set([
  'Philippines',
  'Netherlands',
  'United States',
  'United Kingdom',
  'Czech Republic',
  'Solomon Islands',
  'Turks and Caicos Islands',
  'Dominican Republic'
]);

function withArticle(countryName: string): string {
  return COUNTRY_NAMES_NEEDING_ARTICLE.has(countryName) ? `the ${countryName}` : countryName;
}

/**
 * One line per national CAP warning not drawn over the point, for a feed that sets
 * `listUndrawnWarnings`: event and severity, then the areas as published. Never the headline. At most
 * `limit` lines (`UNDRAWN_LIST_CAP`), then one note counting the rest from the whole list.
 */
function renderUndrawnWarningList(warnings: readonly NationalCapWarning[], countryPhrase: string, limit: number): string {
  let out = '';
  for (const warning of warnings.slice(0, limit)) {
    const head = [singleLineText(warning.event), singleLineText(warning.severity)]
      .filter((part): part is string => part !== undefined)
      .join(', ');
    const areas = joinNames(singleLineList(warning.areaDesc));
    const parts = head && areas ? `${head}: ${areas}` : head || areas;
    out += parts
      ? `- **Warning:** ${parts}\n`
      : `- **Warning:** no event, severity or area published\n`;
  }
  const more = warnings.length - limit;
  if (more > 0) {
    out += `\n*${more} more warning${more > 1 ? 's' : ''} in force in ${countryPhrase} not listed here.*\n`;
  }
  return out;
}

/**
 * The line above national-CAP warnings when `corrected` of the `shown` blocks have corrected times.
 * The words name the one feed with each setting, Argentina with `utcStampedAs` and Brazil with
 * `sentUtcStampedAs`; a second such feed needs its own.
 */
function correctedTimesLine(corrected: number, shown: number, feed: NationalCapFeed | undefined): string {
  if (feed?.sentUtcStampedAs !== undefined) {
    const issues = corrected === shown
      ? `The issue time${shown > 1 ? 's' : ''} below ${shown > 1 ? 'are' : 'is'} corrected to Brasília time.`
      : `The issue times of ${corrected} of the ${shown} warnings below are corrected to Brasília time; the others are shown as published.`;
    return `*INMET's feed labels the UTC time of issue as Brasília time. ${issues} All other times are as published.*\n\n`;
  }
  const times = corrected === shown
    ? 'The times below are corrected to Argentine time.'
    : `The times of ${corrected} of the ${shown} warnings below are corrected to Argentine time; the others are shown as published.`;
  return `*SMN Argentina's feed labels UTC times as Argentine time. ${times}*\n\n`;
}

/** `line` with an empty line after it, or nothing. */
const paragraph = (line: string): string => (line === '' ? '' : `${line}\n`);

/** The hazards of one group of MET Norway's list, as a paragraph below the count of the group. */
const metAlertsHazards = (entries: readonly MetAlertsEntry[]): string =>
  paragraph(hazardCountLine(entries.map(entry => singleLineText(entry.event))));

/** The gravest of the warnings of MET Norway's list for the point, as a paragraph below their hazards. */
const metAlertsGravest = (entries: readonly MetAlertsEntry[], areaNotes?: ReadonlyMap<MetAlertsEntry, string>): string =>
  paragraph(gravestWarnings(entries, entry => entry, entry => ({
    name: singleLineText(entry.event) ?? 'Weather warning',
    mark: entry.sentAsCancel ? 'sent as a cancellation' : undefined,
    note: areaNotes?.get(entry),
    times: [lineTime('From', entry.from, metAlertsTime), lineTime('Until', entry.expires, metAlertsTime)]
  })).lines);

/** How many hazards a line of counts names. */
const HAZARD_NAMES_CAP = 10;

/**
 * The hazards of `names` with their counts, for an answer at detail="summary". The caller gives the most severe first, so
 * that `others` never hides one of them behind milder ones. A name is printed once for all its spellings in upper and
 * lower case, as published but for `hazardName`; two long names that differ only after the cut stand twice. An entry with
 * no name is counted as `not named`, so that the counts add up. It says only what the warnings are called: every count,
 * note and ✅ stands beside it as before. The names of `groups` have the places each group for itself, so that one group
 * never moves a name of another into `others`; by default all names are one group.
 */
function hazardCountLine(
  published: ReadonlyArray<string | undefined>,
  groups: ReadonlyArray<ReadonlyArray<string | undefined>> = [published]
): string {
  const byName = new Map<string, { name: string; count: number }>();
  for (const name of published.map(hazardName)) {
    const key = name?.toLowerCase() ?? '';
    const known = byName.get(key);
    if (known) {
      known.count++;
    } else {
      byName.set(key, { name: name ?? 'not named', count: 1 });
    }
  }
  const hazards = [...byName.values()];
  if (hazards.length === 0 || (hazards.length === 1 && byName.has(''))) {
    return '';
  }
  const named = new Set(groups.flatMap(group =>
    [...new Set(group.map(name => hazardName(name)?.toLowerCase() ?? ''))].slice(0, HAZARD_NAMES_CAP)));
  const rest = [...byName].reduce((sum, [key, { count }]) => (named.has(key) ? sum : sum + count), 0);
  const shown = [...byName].filter(([key]) => named.has(key)).map(([, { name, count }]) => `${cutHazardName(name)}: ${count}`);
  return `**By hazard:** ${[...shown, ...(rest > 0 ? [`others: ${rest}`] : [])].join(' | ')}\n`;
}

/**
 * Severity counts for one national-CAP block at detail="summary", and below them its hazards. Between them the counts of
 * the publisher's own colour, the highest first, when one is orange or red. `warnings` is sorted, the worst first.
 */
function renderNationalCapCounts(label: string, warnings: NationalCapWarning[]): string {
  if (warnings.length === 0) {
    return '';
  }
  const bySeverity = new Map<string, number>();
  for (const warning of warnings) {
    const severity = singleLineText(warning.severity) ?? 'Unknown';
    bySeverity.set(severity, (bySeverity.get(severity) ?? 0) + 1);
  }
  const colours = warnings.some(isOrangeOrRed)
    ? `**By colour:** ${colourCounts([...warnings].sort((a, b) => colourRank(a.colour) - colourRank(b.colour)))}\n`
    : '';
  return `**${label}:** ${[...bySeverity.entries()]
    .map(([severity, count]) => `${severity}: ${count}`)
    .join(' | ')}\n${colours}${hazardCountLine(warnings.map(({ event, headline }) => singleLineText(event) ?? singleLineText(headline)))}`;
}

/** The areas of `warnings` by their spelling with case ignored: the first spelling, and the warnings that have the area. */
function areasOf<T extends { areaDesc: string[] }>(warnings: readonly T[]): Map<string, { name: string; warnings: T[] }> {
  const areas = new Map<string, { name: string; warnings: T[] }>();
  for (const warning of warnings) {
    for (const name of singleLineList(warning.areaDesc)) {
      const known = areas.get(name.toLowerCase());
      if (known) {
        known.warnings.push(warning);
      } else {
        areas.set(name.toLowerCase(), { name, warnings: [warning] });
      }
    }
  }
  return areas;
}

/**
 * The areas of `warnings` as published, for a line of names: each spelling once (case ignored, the first one
 * kept), in the order of the list, `limit` at most (`AREA_NAMES_CAP`) and then `N more`, and last the number of warnings
 * that name no area.
 */
function areaNames(warnings: readonly NationalCapWarning[], limit: number): string {
  const names = [...areasOf(warnings).values()].map(({ name }) => name);
  const withoutArea = warnings.filter(warning => singleLineList(warning.areaDesc).length === 0).length;
  const parts = names.slice(0, limit);
  if (names.length > limit) {
    parts.push(`and ${names.length - limit} more`);
  }
  if (withoutArea > 0) {
    parts.push(`${withoutArea} with no area`);
  }
  return joinNames(parts);
}

/** The CAP severity whose circle has the colour. */
const SEVERITY_OF_COLOUR: Readonly<Record<string, string>> = { red: 'Extreme', orange: 'Severe', yellow: 'Moderate' };

/** The rank of the severity that stands for a colour, in upper or lower case; any other word ranks last. */
function colourRank(colour: string | undefined): number {
  const key = colour?.toLowerCase() ?? '';
  return capSeverityRank(Object.hasOwn(SEVERITY_OF_COLOUR, key) ? SEVERITY_OF_COLOUR[key] : undefined);
}

/** The severity, or the one that stands for the publisher's own colour when that is the stronger one. Never milder than `severity`. */
function strongerSeverity(severity: string | undefined, colour: string | undefined): string | undefined {
  return colourRank(colour) < capSeverityRank(severity) ? SEVERITY_OF_COLOUR[colour?.toLowerCase() ?? ''] : severity;
}

/** Whether the publisher's own colour is one of the two that have a count and lines at detail="summary". */
const isOrangeOrRed = ({ colour }: NationalCapWarning): boolean => colour === 'Red' || colour === 'Orange';

/** Start, or the time of effect where it is missing, and end of a national warning. */
function nationalCapTimes({ onset, effective, expires }: NationalCapWarning): LineTime[] {
  const start = lineTime('Onset', onset);
  return [start.text === undefined ? lineTime('Effective', effective) : start, lineTime('Expires', expires)];
}

/** The lines of the gravest by severity. `named`: also where none of `warnings` has a time, as in the list that they are taken from. */
const gravestNational = (warnings: readonly NationalCapWarning[], named = false): ReturnType<typeof gravestWarnings<NationalCapWarning>> =>
  gravestWarnings(warnings, ({ severity }) => ({ severity }), warning => ({
    name: singleLineText(warning.event) ?? warning.headline,
    times: nationalCapTimes(warning).map(time => ({ ...time, isTime: time.isTime || named }))
  }));

/**
 * At detail="summary": the warnings with the publisher's own red or orange, by `gravestWarnings`: red first, then in the order
 * of `matched` (by severity). Each has its headline, also where no time is given; the event stands in for one without a letter
 * or a digit, and a severity above the colour is named too. The count of the rest leaves out `below`, which have a line in
 * the list by severity: the second call has the same lines, and only those to count are fewer.
 */
function gravestOfOwnColour(matched: readonly NationalCapWarning[], below: readonly NationalCapWarning[]): ReturnType<typeof gravestNational> {
  const own = matched.filter(isOrangeOrRed).sort((a, b) => colourRank(a.colour) - colourRank(b.colour));
  const linesOf = (warnings: readonly NationalCapWarning[]): ReturnType<typeof gravestNational> =>
    gravestWarnings(warnings, () => ({ severity: 'Extreme' }), warning => ({
      level: capSeverityRank(warning.severity) < colourRank(warning.colour) ? `${warning.colour} (${warning.severity})` : warning.colour,
      name: [warning.headline, warning.event].find(text => /[\p{L}\p{N}]/u.test(hazardName(singleLineText(text)) ?? '')),
      times: nationalCapTimes(warning).map(({ label, text }) =>
        ({ label: text === undefined && label === 'Effective' ? 'Onset' : label, text: text ?? 'not given', isTime: true }))
    }));
  const { printed } = linesOf(own);
  return linesOf(own.filter(warning => printed.includes(warning) || !below.includes(warning)));
}

/** What a feed with `languageFeeds` adds to a warning block. */
interface WarningEdition {
  /** The language of the main message, in the server's own words; absent when it is the feed's main one. */
  language?: string;
  translations: readonly NationalCapWarning[];
}

/**
 * One national-CAP warning block, shared by the matched and country-level lists. `showDescription` is
 * the caller's decision, because it depends on the feed as well as on `detail`. `edition` is passed
 * for a feed with `languageFeeds` only. Each translation then ends the block with a paragraph of its
 * own: the language and its headline at `standard`, and at `full` its description and instruction too.
 * `areaNote` is for a warning that is drawn beside the point.
 */
function renderNationalCapWarning(
  warning: NationalCapWarning,
  detail: Detail,
  showDescription: boolean,
  edition?: WarningEdition,
  areaNote?: string
): string {
  const event = singleLineText(warning.event);
  const headline = singleLineText(warning.headline);
  const severity = singleLineText(warning.severity);
  const urgency = singleLineText(warning.urgency);
  const certainty = singleLineText(warning.certainty);
  let output = `${capSeverityEmoji(strongerSeverity(warning.severity, warning.colour))} **${event ?? headline ?? 'Weather warning'}**\n`;
  output += `\n---\n`;

  if (edition?.language) {
    output += `**Language:** ${edition.language}\n`;
  }
  if (headline && headline !== event) {
    output += `**Headline:** ${headline}\n`;
  }
  // Publishers that omit all three CAP fields would otherwise render
  // "Unknown | Unknown | Unknown", which is noise (the Google precedent).
  if (severity || urgency || certainty) {
    output += `**Severity:** ${severity ?? 'Unknown'} | **Urgency:** ${urgency ?? 'Unknown'} | **Certainty:** ${certainty ?? 'Unknown'}\n`;
  }
  const areas = singleLineList(warning.areaDesc);
  if (areas.length > 0) {
    output += `**Area:** ${joinNames(areas)}\n`;
  }
  if (areaNote !== undefined) {
    output += `**Area note:** ${areaNote}\n`;
  }
  // `issued` is there only when the times were corrected; `sent` then still holds the published text.
  output += `**Issued:** ${formatPublishedTime(warning.issued ?? warning.sent) ?? 'not stated'}\n`;
  const onset = formatPublishedTime(warning.onset);
  if (onset) {
    output += `**Onset:** ${onset}\n`;
  }
  const effective = formatPublishedTime(warning.effective);
  if (effective && warning.effective !== warning.onset) {
    output += `**Effective:** ${effective}\n`;
  }
  const expires = formatPublishedTime(warning.expires);
  if (expires) {
    output += `**Expires:** ${expires}\n`;
  }

  // CAP text renders verbatim: description at full only, instruction at
  // standard and full — the NOAA detail contract. A feed that sets
  // `descriptionAtStandard` prints its description at standard as well.
  if (showDescription && hasText(warning.description)) {
    output += `\n**Description:**\n${fenceRawText(warning.description)}\n`;
  }
  if (hasText(warning.instruction)) {
    output += `\n**Instructions:**\n${fenceRawText(warning.instruction)}\n`;
  }
  const web = singleLineText(warning.web);
  if (detail === 'full' && web) {
    output += `\n**More info:** ${web}\n`;
  }
  const senderName = singleLineText(warning.senderName);
  if (senderName) {
    output += `\n**Sender:** ${senderName}\n`;
  }
  for (const translation of edition?.translations ?? []) {
    const language = translation.editionLanguage;
    output += `\n**${language}:** ${singleLineText(translation.headline) ?? singleLineText(translation.event)}\n`;
    if (detail === 'full' && hasText(translation.description)) {
      output += `\n**Description (${language}):**\n${fenceRawText(translation.description)}\n`;
    }
    if (detail === 'full' && hasText(translation.instruction)) {
      output += `\n**Instructions (${language}):**\n${fenceRawText(translation.instruction)}\n`;
    }
  }
  return output + `\n`;
}

function geoMetTypeEmoji(alert: GeoMetAlertFeature): string {
  switch (geoMetAlertType(alert)) {
    case 'warning':
      return '🔶';
    case 'watch':
      return '🟡';
    case 'advisory':
      return '🔵';
    default:
      return '⚪';
  }
}

/**
 * The unconfirmed pair that replaces the GeoMet ✅ when the read was incomplete
 * and no active alert was among the features read. Each line is its own paragraph.
 */
function geoMetIncompleteEmptyText(incomplete: GeoMetIncompleteRead): string {
  const n = incomplete.read;
  const m = incomplete.matched;
  let text = `ℹ️ **No active alerts were found in the part of the GeoMet feed that could be read.**\n\n`;
  if (m !== undefined) {
    text += `*GeoMet lists ${m} alert${m === 1 ? '' : 's'} for this area and ${n === 0 ? 'none' : `only ${n}`} could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n`;
  } else if (n === 0) {
    text += `*GeoMet has alerts for this area that could not be read, so an alert in force may be among them — this is not an all-clear.*\n\n`;
  } else {
    text += `*GeoMet has more alerts for this area than the ${n} that could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n`;
  }
  return text;
}

/**
 * The note under the GeoMet `⚠️ … found` line when the read was incomplete.
 * It sits before the summary / list branch, so it renders at every `detail`.
 */
function geoMetIncompleteNoteText(incomplete: GeoMetIncompleteRead): string {
  const n = incomplete.read;
  const m = incomplete.matched;
  if (m !== undefined) {
    const unread = m - n;
    return `*Note: GeoMet lists ${m} alerts for this area and only ${n} could be read; ${unread} more ${unread === 1 ? 'was' : 'were'} not read, so more alerts may be in force.*\n\n`;
  }
  return `*Note: GeoMet has more alerts for this area than the ${n} that could be read, so more alerts may be in force.*\n\n`;
}

/** One Canadian public alert: its name, area, colour, times and the text of Environment Canada, unaltered. */
function renderGeoMetAlert(alert: GeoMetAlertFeature): string {
  let output = '';
  const props = alert.properties;
  const name =
    singleLineText(props.alert_name_en) ??
    singleLineText(props.alert_short_name_en) ??
    'Weather alert';
  const alertTypeText = singleLineText(props.alert_type);
  const typeSuffix = alertTypeText ? ` (${alertTypeText})` : '';
  output += `${geoMetTypeEmoji(alert)} **${name}**${typeSuffix}\n`;
  output += `\n---\n`;

  const featureName = singleLineText(props.feature_name_en);
  const province = singleLineText(props.province);
  if (featureName) {
    output += `**Area:** ${featureName}${province ? `, ${province}` : ''}\n`;
  }
  const riskParts: string[] = [];
  const riskColour = singleLineText(props.risk_colour_en);
  if (riskColour) {
    riskParts.push(`**Risk:** ${riskColour}`);
  }
  const confidence = singleLineText(props.confidence_en);
  if (confidence) {
    riskParts.push(`**Confidence:** ${confidence}`);
  }
  if (riskParts.length > 0) {
    output += `${riskParts.join(' | ')}\n`;
  }
  const timeParts: string[] = [];
  const issued = formatPublishedTime(props.publication_datetime);
  const ends = formatPublishedTime(props.event_end_datetime);
  if (issued) {
    timeParts.push(`**Issued:** ${issued}`);
  }
  if (ends) {
    timeParts.push(`**Ends:** ${ends}`);
  }
  if (timeParts.length > 0) {
    output += `${timeParts.join(' | ')}\n`;
  }

  // The alert body renders verbatim at standard and full (ECCC terms:
  // content unaltered).
  if (hasText(props.alert_text_en)) {
    output += `\n${fenceRawText(props.alert_text_en)}\n`;
  }
  output += `\n`;
  return output;
}

/**
 * MSC GeoMet (Canada) renderer — not CAP-shaped; renders what ECCC provides
 * and invents nothing (no severity/urgency/certainty lines). `alert_text_en`
 * renders verbatim — an ECCC licence term.
 *
 * The ✅ all-clear is earned only by a complete, empty read, and never at a place without a public
 * forecast zone (three named places, `unservedAlertPlace`, then the committed table of the zones,
 * `isOutsideForecastZones`): there the same read prints that it is not an all-clear, and why. When
 * the service marks the read `incomplete` (it stopped short of the whole collection), an empty list
 * renders as unconfirmed — not an all-clear — and a non-empty list renders its alerts with one note
 * that the rest were not read.
 *
 * Environment Canada's marine zones are read beside the alerts (started before the alert read is
 * awaited) and render as their own section before the footer. The unscoped ✅ line prints only when
 * there is no marine section (a successful read with no zone within `MARINE_ZONE_MATCH_KM`), so a
 * Canadian land point is byte-identical to before. With a matched zone the ✅ gains the SCOPE line
 * (at a place without a forecast zone there is no ✅, and only the marine half of that line prints);
 * with a failed marine read the ✅ is replaced by the NO-CHECK line and the section states the
 * failure (contract, not `isError`, not cached). A failed alert read still fails the call,
 * whatever the marine read gave.
 */
async function handleGeoMetAlerts(
  resolved: ResolvedLocation,
  geoMetService: GeoMetService,
  active_only: boolean,
  detail: Detail,
  timeFormat: TimeFormat
): Promise<HandlerResult> {
  // Started before the alert read so the two run at once; `settle` attaches its handlers now, so an
  // alert-read rejection below (which still fails the call) leaves no unhandled rejection (I11).
  const marine = settle(geoMetService.getMarineZones(resolved.latitude, resolved.longitude));
  const alerts = await geoMetService.getAlerts(resolved.latitude, resolved.longitude);
  // Read the marker here: `sorted` below is a spread copy and does not carry it.
  const incomplete = alerts.incomplete;
  const nowMs = Date.now();
  const marineResult = await readMarine(resolved, marine);

  let output = `# Weather Alerts — Canada\n\n`;
  output += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n\n`;

  if (!active_only) {
    output += `*Note: historical alerts are not available for this region — showing current alerts only.*\n\n`;
  }

  const verdictAt = output.length;
  if (alerts.length === 0) {
    // Reached for the code `ca` only, so the geometry alone never makes the claim (G53, G99).
    const noAllClearReason =
      unservedAlertPlace('ca', resolved.latitude, resolved.longitude)?.reason ??
      (isOutsideForecastZones(resolved.latitude, resolved.longitude) ? OUTSIDE_FORECAST_ZONES_REASON : undefined);
    if (incomplete) {
      output += geoMetIncompleteEmptyText(incomplete);
    } else if (!marineResult.ok) {
      // NO-CHECK: the marine read failed, so the public-alert answer earns no ✅ (D5).
      output += `No active weather alerts were found in Environment Canada's public weather alerts.\n\n`;
    } else if (noAllClearReason !== undefined) {
      // No public forecast zone here, so an empty list is no all-clear. "public", because a marine
      // warning can follow in its own section.
      output += unservedPlaceHeadline('public weather alert');
      output += `*Checked against Environment Canada's public weather alerts. ${noAllClearReason}*\n\n`;
      if (marineResult.zones.length > 0) {
        output += `Marine warnings are listed separately below.\n\n`;
      }
    } else if (marineResult.zones.length > 0) {
      // SCOPE: the ✅ speaks for the public-alert feed only; the marine section follows (D4).
      output += `✅ **No active weather alerts for this area.**\n\n`;
      output += `This covers Environment Canada's public weather alerts. Marine warnings are listed separately below.\n\n`;
    } else {
      output += `✅ **No active weather alerts for this area.**\n\n`;
    }
  } else {
    output += `${geoMetCountLine(alerts, resolved.latitude, resolved.longitude)}\n\n`;
    if (incomplete) {
      output += geoMetIncompleteNoteText(incomplete);
    }

    if (detail === 'summary') {
      const { shown: sorted } = selectGeoMetAlerts(alerts, resolved.latitude, resolved.longitude, Infinity);
      const byType = new Map<string, number>();
      for (const alert of sorted) {
        const alertType = geoMetAlertType(alert) || 'other';
        byType.set(alertType, (byType.get(alertType) ?? 0) + 1);
      }
      output += geoMetCountScope(alerts, resolved.latitude, resolved.longitude);
      output += `**By type:** ${[...byType.entries()]
        .map(([alertType, count]) => `${capitalize(alertType)}: ${count}`)
        .join(' | ')}\n`;
      const colours = geoMetColourCounts(sorted);
      if (colours.length > 0) {
        output += `\n**By colour:** ${colours.map(({ colour, count }) => `${capitalize(colour)}: ${count}`).join(' | ')}\n`;
      }
      const byColour = geoMetByColourThenType(sorted);
      const nameOf = ({ properties }: GeoMetAlertFeature): string | undefined =>
        singleLineText(properties.alert_name_en) ?? singleLineText(properties.alert_short_name_en);
      // The alerts that are kept for their event have lines and places of their own (G477).
      const open = byColour.filter(alert => !isKeptForEvent(alert, nowMs));
      const late = byColour.filter(alert => isKeptForEvent(alert, nowMs));
      const own = byColour.filter(alert => countsForPoint(alert, resolved.latitude, resolved.longitude));
      const hazards = hazardCountLine(byColour.map(nameOf), [open, late, own].map(group => group.map(nameOf)));
      output += hazards === '' ? '' : `\n${hazards}`;
      const [openLines, lateLines] = [open, late].map(group => gravestWarnings(
        group,
        // The list is for a box around the point.
        alert => isForPointZone(alert, resolved.latitude, resolved.longitude)
          ? { colour: singleLineText(alert.properties.risk_colour_en)?.toLowerCase() }
          : undefined,
        ({ properties }) => ({
          name: singleLineText(properties.alert_name_en) ?? singleLineText(properties.alert_short_name_en),
          times: [lineTime('Issued', properties.publication_datetime), lineTime('Ends', properties.event_end_datetime)]
        })
      ).lines);
      output += openLines === '' ? '' : `\n${openLines}`;
      output += lateLines === '' ? '' : `\nMessage ended, event goes on:\n\n${lateLines}`;
      output += `\n*Counts only at detail="summary". Use detail="standard" or detail="full" for the alerts themselves.*\n\n`;
    } else {
      const cap = detail === 'full' ? FULL_DISPLAY_CAP : STANDARD_DISPLAY_CAP;
      const { first, more, leftOut } = arrangeGeoMetAlerts(alerts, resolved.latitude, resolved.longitude, cap, nowMs);

      output += first.map(renderGeoMetAlert).join('');
      if (more.length > 0) {
        output += `**More alerts:**\n\n${more.map(renderGeoMetAlert).join('')}`;
      }

      if (leftOut.length > 0) {
        const hint = detail !== 'full' ? ` Use detail="full" to see more.` : '';
        const what = geoMetLeftOut(leftOut);
        output += `*…and ${leftOut.length} more alert${leftOut.length > 1 ? 's' : ''}${what}.${hint}*\n\n`;
      }
    }
  }

  // The marine section, before the footer that already credits MSC GeoMet; `''` when no zone matched
  // and the read succeeded, so a Canadian land point renders exactly as before.
  output += formatMarineSection(marineResult, { attribution: false, timeFormat });

  output += `---\n`;
  output += `*Data source: Environment and Climate Change Canada (MSC GeoMet). Alert content shown unaltered.*\n`;

  return noteParts(
    locatedAnswer(output, resolved, verdictAt),
    [
      readPart('geomet', {
        shown: warningIds(alerts, ({ id }) => id),
        whole: !incomplete
      })
    ],
    [marinePart(marine, resolved)]
  );
}

/**
 * Coverage caveat shown on **both** empty and non-empty Google results (D5/D6).
 * One constant serves both so the two paths cannot drift apart, and it does
 * double duty: it explains why an alert may not match the exact point, and why
 * an empty answer is "none found" rather than a guarantee of coverage.
 */
const GOOGLE_COVERAGE_CAVEAT =
  `*Coverage note: Google aggregates official national alert feeds across ~45+ territories and ` +
  `matches them by provider polygon, so country and region coverage alignment may not be exact — ` +
  `warnings may not correspond to your exact point, and an empty result means no alerts were ` +
  `found rather than a guarantee that this location is covered.*\n\n`;

/**
 * Coverage caveat for the uncovered-region answer (HTTP 404). The shared
 * caveat above is written for a location Google *does* serve, and its closing
 * clause ("an empty result means no alerts were found") would be actively
 * misleading here — nothing was searched at all.
 */
const GOOGLE_UNCOVERED_CAVEAT =
  `*Coverage note: Google aggregates official national alert feeds across ~45+ territories, ` +
  `and this location falls outside that aggregation. Alerts for this area may still be ` +
  `published directly by the responsible national weather service.*\n\n`;

/**
 * Google Weather API footer. The final sentence is the **exact mandatory
 * attribution string** required by the Weather API policies — do not reword it
 * (layer 1 of the two-layer attribution; layer 2 is the per-alert `dataSource`
 * line rendered above).
 */
const GOOGLE_FOOTER =
  `---\n` +
  `*Data source: official national weather services, aggregated by the Google Weather API. ` +
  `Alert text is shown in its source language, as issued. ` +
  `Source: Includes weather data from Google*\n`;

/**
 * `alertTitle` is documented as an object but its exact shape is a live
 * to-verify (design upstream (g)), so both a plain string and a `{ text }`
 * object are accepted. Anything else falls through to the caller's fallback.
 */
function googleAlertTitle(alert: GoogleWeatherAlert): string {
  const title = alert.alertTitle;
  const plain = singleLineText(title);
  if (plain) {
    return plain;
  }
  const objectTitle = title && typeof title === 'object' ? singleLineText(title.text) : undefined;
  if (objectTitle) {
    return objectTitle;
  }
  return humanizeEventType(alert.eventType) ?? 'Weather alert';
}

/**
 * Google publishes CAP-family enums in SCREAMING_CASE (`"MINOR"`,
 * `"EXPECTED"`, `"POSSIBLE"`) — **live-verified 2026-08-18**, and contrary to
 * the design's assumption that "Google's severity enum is exactly NOAA's".
 * It is the same vocabulary in different casing, so it is normalized to the
 * project's title-case form once, here, before it reaches the sort rank
 * or `capSeverityEmoji` — which would otherwise rank every alert `Unknown`
 * and mark every one ⚪.
 */
function capEnumValue(value: string | undefined): string | undefined {
  const collapsed = singleLineText(value);
  if (collapsed === undefined) {
    return undefined;
  }
  const cleaned = collapsed.toLowerCase().replace(/_/g, ' ');
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/** `FLASH_FLOOD` → `Flash Flood`. Returns undefined for an absent/blank enum value. */
function humanizeEventType(eventType: string | undefined): string | undefined {
  const collapsed = singleLineText(eventType);
  if (collapsed === undefined) {
    return undefined;
  }
  return collapsed
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(part => part.length > 0)
    .map(capitalize)
    .join(' ');
}

/**
 * Parse Google's `timezoneOffset` into minutes east of UTC.
 *
 * **Live-verified 2026-08-18:** it is a protobuf *Duration in seconds*
 * (`"28800s"` for UTC+08:00), not the `±HH:MM` the design plan assumed. The
 * `±HH:MM` form is still accepted defensively, since misreading an offset
 * silently shifts a safety-critical expiry time rather than failing loudly.
 * A value that is not text counts as absent: a throw here would lose the whole answer, and with it the
 * warnings of a national feed shown above.
 */
function parseTimezoneOffsetMinutes(timezoneOffset: unknown): number | undefined {
  if (typeof timezoneOffset !== 'string') {
    return undefined;
  }
  const raw = timezoneOffset.trim();

  const secondsMatch = /^(-?\d+)s$/.exec(raw);
  if (secondsMatch) {
    return Number(secondsMatch[1]) / 60;
  }

  const hhmmMatch = /^([+-])(\d{2}):?(\d{2})$/.exec(raw);
  if (hhmmMatch) {
    const [, sign, hours, minutes] = hhmmMatch;
    return (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
  }

  return undefined;
}

/**
 * Render a UTC instant in the alert's own timezone offset — the "times as
 * issued" doctrine applied to a source that publishes the instant and the
 * offset in separate fields. Falls back to `formatPublishedTime` (which
 * renders the instant as published, so on the 24-hour clock) when the offset is absent or unparseable.
 * Deliberately does all arithmetic in UTC so the rendered string never depends
 * on the server's own timezone.
 * An offset that no clock has counts as absent, and text that names no certain moment stays as published. A value that
 * is not text is `not clear`, as in `lineTime`: a throw here would lose the whole answer.
 */
function formatGoogleAlertTime(
  value: unknown,
  timezoneOffset: string | undefined,
  timeFormat: TimeFormat
): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return typeof value === 'string' ? shiftGoogleTime(value, timezoneOffset, timeFormat) : 'not clear';
}

function shiftGoogleTime(iso: string, timezoneOffset: string | undefined, timeFormat: TimeFormat): string | undefined {
  const offsetMinutes = parseTimezoneOffsetMinutes(timezoneOffset);
  const instant = capInstantMs(iso);
  if (offsetMinutes === undefined || !Number.isInteger(offsetMinutes) || Math.abs(offsetMinutes) > 18 * 60 || instant === undefined) {
    return formatPublishedTime(iso);
  }

  const shifted = new Date(instant + offsetMinutes * 60_000);
  const pad = (value: number): string => String(value).padStart(2, '0');

  const sign = offsetMinutes < 0 ? '-' : '+';
  const absolute = Math.abs(offsetMinutes);
  const label = `${sign}${pad(Math.floor(absolute / 60))}:${pad(absolute % 60)}`;

  const date = `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
  const time = clockText(`${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`, timeFormat);
  return `${date} ${time} (${label})`;
}

/**
 * Countries where Google answers "covered, no alert" although its own page lists no weather alerts for them:
 * the code, with the note that takes the place of the ✅, and what an error says when the national service
 * could not be read and Google lists nothing. Where this server also reads the country's own feed, a key
 * means that both lists are asked for and shown (`handleNationalCapBesideGoogle`).
 *
 * `do`: https://developers.google.com/maps/documentation/weather/coverage, read 2026-12-25, has the country
 * without alerts, while the API answers 200 with an empty list (G370). Remove a row once an alert of the
 * country's own service was seen in Google's answer. INDOMET's page was opened the same day.
 */
const GOOGLE_UNCONFIRMED_COUNTRIES: ReadonlyMap<string, { emptyNote: string; errorNote: string }> = new Map([
  [
    'do',
    {
      emptyNote:
        "*Google's own coverage page lists no weather alerts for the Dominican Republic, so an empty list here is not an all-clear. The national weather service is INDOMET (https://indomet.gob.do).*",
      errorNote: 'This is not an all-clear. Check INDOMET at https://indomet.gob.do.\n\n'
    }
  ]
]);

/** The line under a national feed's header that points to Google's alerts below it. */
function googleListsTooLine(count: number, publisher: string, nationalHasWarnings: boolean): string {
  const lists = `The Google Weather API lists ${count} alert${count > 1 ? 's' : ''} for this location`;
  const below = `${count > 1 ? 'They are' : 'It is'} below ${publisher}'s answer`;
  return nationalHasWarnings
    ? `⚠️ *${lists} too. ${below}, and the same warning can be in both.*\n\n`
    : `⚠️ *${lists}. ${below}.*\n\n`;
}

/**
 * Google's part below a national feed's answer: its list with the credit, or one line when it does not cover
 * the place or could not be read. That line shows nothing of Google's, so it has no credit. The service has
 * logged its own failure.
 */
function googleSection(google: Settled<PublicAlertsResult>, countryCode: string, detail: Detail, timeFormat: TimeFormat): string {
  const heading = '\n## Google Weather API\n\n';
  if (!google.ok) {
    return google.error instanceof GoogleWeatherKeyRejectedError
      ? `${heading}*${errorTextForCaller(google.error)} This is not an all-clear.*\n`
      : `${heading}*The Google Weather API could not be checked. This is not an all-clear.*\n`;
  }
  if (!google.value.covered && google.value.alerts.length === 0) {
    return `${heading}*The Google Weather API does not cover this location.*\n`;
  }
  return heading + renderGoogleAlerts(google.value, countryCode, detail, timeFormat);
}

/**
 * A country where neither the national feed nor Google's list is complete, with a Google key: both are asked
 * at once and both are shown, the national service first, because it is the authority. Neither can hide what
 * the other lists, and neither gives a ✅.
 *
 * Contract: when the national feed fails, its error is the answer, unless Google lists an alert. That alert
 * must not be lost, so then Google's list is the answer and one line says what is missing. The error keeps
 * the caution and the address of the national service that Google's empty answer had before (G333), through
 * `carryCriticalAlertBannerOnError`.
 */
async function handleNationalCapBesideGoogle(
  resolved: ResolvedLocation,
  nationalCapService: NationalCapService,
  googleWeatherService: GoogleWeatherService,
  countryCode: string,
  active_only: boolean,
  detail: Detail,
  timeFormat: TimeFormat
): Promise<HandlerResult> {
  // Both requests start here, with no `await` between them, on the budget of this call.
  const nationalPending = settle(nationalCapService.getWarnings(countryCode));
  const googlePending = settle(googleWeatherService.getPublicAlerts(resolved.latitude, resolved.longitude));
  const [national, google] = await Promise.all([nationalPending, googlePending]);

  if (national.ok) {
    return handleNationalCapAlerts(resolved, nationalCapService, countryCode, active_only, detail, timeFormat, {
      national: national.value,
      google
    });
  }
  if (!google.ok || google.value.alerts.length === 0) {
    throw carryCriticalAlertBannerOnError(
      national.error,
      GOOGLE_UNCONFIRMED_COUNTRIES.get(countryCode)?.errorNote ?? ''
    );
  }

  // The error does not reach the dispatch, so it is logged here unless the service did.
  if (!wasLogged(national.error)) {
    logger.warn('National CAP feed unavailable, only Google alerts shown', {
      country: countryCode,
      securityEvent: true,
      ...describeErrorForLogging(national.error)
    });
  }
  let output = `# Weather Alerts — ${regionDisplayName(countryCode)}\n\n`;
  output += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n\n`;
  if (!active_only) {
    output += `*Note: historical alerts are not available for this region — showing current alerts only.*\n\n`;
  }
  output += `⚠️ *${NATIONAL_CAP_FEEDS[countryCode].publisher}'s warning list could not be read, so only Google's alerts are shown. This is not a complete list.*\n\n`;
  output += renderGoogleAlerts(google.value, countryCode, detail, timeFormat);
  return withAlertNote(prependLocationLine({ content: [{ type: 'text', text: output }] }, resolved), {
    parts: [unreadPart(`${countryCode} `), googlePart(google.value)]
  });
}

/**
 * Google Weather API renderer (D5) — the fourth CAP-shaped renderer, kept
 * deliberately close to the MeteoAlarm one and reusing the same severity rank,
 * emoji, display caps, and remainder note (Google's severity enum is exactly
 * NOAA's).
 *
 * **Failure posture is contract, not garnish (D6):** alerts *are* this tool's
 * whole answer, so nothing here catches a service error. A rejected key, a
 * timeout, a 429, or a network failure propagates with the service's fixed
 * sanitized message, exactly as a GeoMet or MeteoAlarm failure surfaces today.
 * A silent "✅ no alerts" produced by a failed fetch would be a dangerous lie
 * on safety data.
 *
 * `nwsRefused` is set only by the NOAA arm's fall-through (a failed country lookup,
 * then an NWS out-of-bounds refusal): the answer then says NWS refused the point
 * and Google was asked instead. Absent ⇒ the old render.
 *
 * `countryCode` is read for the claim as well as the header name: `null` (country not known, for
 * any reason) means the national services were not checked, so a covered-and-empty answer prints
 * no all-clear and an answer with alerts carries one fixed note after its count line. The
 * not-covered answer has no such note.
 *
 * `overseas` is set for a place outside the feed of its parent state (`overseasArea`). The country is
 * known, but this server does not read the official warnings there and Google may treat the point as the
 * parent state, so every answer names the place and carries `overseasGoogleNote`, and none has a ✅.
 * A country in `GOOGLE_UNCONFIRMED_COUNTRIES` has no ✅ on a covered, empty answer either; its other answers
 * are as anywhere else. Any other known country keeps the ✅ on a covered, empty answer and carries no note.
 */
async function handleGoogleAlerts(
  resolved: ResolvedLocation,
  googleWeatherService: GoogleWeatherService,
  countryCode: string | null,
  active_only: boolean,
  detail: Detail,
  timeFormat: TimeFormat,
  reverseLookupFailed: boolean,
  nwsRefused?: boolean,
  marine?: PendingMarine,
  overseas?: OverseasArea
): Promise<HandlerResult> {
  const { alerts, covered } = await googleWeatherService.getPublicAlerts(
    resolved.latitude,
    resolved.longitude
  );
  // Google answered, so the marine read (when one ran) is awaited now, never before it. When it ran,
  // the unknown-country note no longer says the national services were not checked (R1).
  const marineResult = marine ? await readMarine(resolved, marine) : undefined;
  const marineShown = marineResult !== undefined && hasMarineSection(marineResult);
  const unknownCountryNote = marineResult ? UNKNOWN_COUNTRY_MARINE_CHECKED_NOTE : UNKNOWN_COUNTRY_GOOGLE_NOTE;

  const regionName = countryCode ? (overseas?.name ?? regionDisplayName(countryCode)) : null;
  const countryUnknown = countryCode === null;
  // Why this answer earns no all-clear; absent when it earns one.
  const noAllClearNote = countryUnknown
    ? unknownCountryNote
    : overseas
      ? overseasGoogleNote(overseas, regionName ?? '')
      : undefined;

  let output = regionName ? `# Weather Alerts — ${regionName}\n\n` : `# Weather Alerts\n\n`;
  output += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n\n`;

  if (reverseLookupFailed) {
    output += `${LOOKUP_FAILED_NOTE}\n\n`;
  }

  if (nwsRefused === true) {
    output += `${NWS_REFUSED_GOOGLE_NOTE}\n\n`;
  }

  if (!active_only) {
    output += `*Note: historical alerts are not available for this region — showing current alerts only.*\n\n`;
  }

  const verdictAt = output.length;
  output += renderGoogleAlerts({ alerts, covered }, countryCode, detail, timeFormat, noAllClearNote, overseas, marineShown);
  if (marineResult) {
    output += appendedMarineSection(marineResult, timeFormat);
  }

  return withAlertNote(
    locatedAnswer(output, resolved, verdictAt),
    { parts: [googlePart({ alerts, covered })] }
  );
}

/**
 * Google's answer from the verdict to the mandatory credit, shared by `handleGoogleAlerts` and the section
 * below a national feed's answer (`googleSection`). The header and the notes above the verdict are the caller's.
 */
function renderGoogleAlerts(
  { alerts, covered }: PublicAlertsResult,
  countryCode: string | null,
  detail: Detail,
  timeFormat: TimeFormat,
  noAllClearNote?: string,
  overseas?: OverseasArea,
  marineShown = false
): string {
  let output = '';
  const notCovered = alerts.length === 0 && !covered;
  if (notCovered && marineShown) {
    // Google's 404 beside a marine section: "no check could be made here" would contradict it (R1).
    output += `Google Weather does not cover this location. This is not an all-clear.\n\n`;
  } else if (notCovered) {
    // Google answered "I do not cover this place" (HTTP 404). Nothing was
    // checked, so there is nothing to be reassured by: no ✅, and the text
    // says out loud that this is not an all-clear. The premise behind the
    // original single message — that Google returns the same shape for
    // "quiet" and "uncovered" — was falsified by live testing.
    output += `ℹ️ **No alert coverage for this location.**\n\n`;
    output += `The Google Weather API does not cover this area, so **this is not an all-clear** — `;
    output += `no check for active weather could be made here. A national or local weather service `;
    output += `may still be issuing warnings.\n\n`;
    if (overseas) {
      output += `${noAllClearNote}\n\n`;
    }
  } else if (alerts.length === 0) {
    // Honest empty (D6): a covered region with nothing active. The message
    // still credits the source rather than claiming a bare all-clear — the
    // FIRMS empty-result framing.
    const emptyNote = noAllClearNote ?? (countryCode ? GOOGLE_UNCONFIRMED_COUNTRIES.get(countryCode)?.emptyNote : undefined);
    if (emptyNote) {
      output += `ℹ️ **No active alerts listed for this location via the Google Weather API.**\n\n`;
      output += `${emptyNote}\n\n`;
    } else {
      output += `✅ **No active weather alerts found for this location via the Google Weather API.**\n\n`;
    }
  } else {
    output += `⚠️ **${alerts.length} active alert${alerts.length > 1 ? 's' : ''} found**\n\n`;
    if (noAllClearNote) {
      output += `${noAllClearNote}\n\n`;
    }

    // Sort by CAP severity (the NOAA Extreme→Unknown order), then by expiry.
    const sortKey = (alert: GoogleWeatherAlert) => ({
      severity: capEnumValue(alert.severity),
      expires: alert.expirationTime ?? undefined
    });
    const sorted = [...alerts].sort((a, b) => compareBySeverityThenExpiry(sortKey(a), sortKey(b)));

    if (detail === 'summary') {
      const bySeverity = new Map<string, number>();
      const byEvent = new Map<string, number>();
      for (const alert of sorted) {
        const severity = capEnumValue(alert.severity) ?? 'Unknown';
        bySeverity.set(severity, (bySeverity.get(severity) ?? 0) + 1);
        const event = humanizeEventType(alert.eventType);
        if (event) {
          byEvent.set(event, (byEvent.get(event) ?? 0) + 1);
        }
      }
      output += `**By severity:** ${[...bySeverity.entries()]
        .map(([severity, count]) => `${severity}: ${count}`)
        .join(' | ')}\n`;
      if (byEvent.size > 0) {
        output += `**By type:** ${[...byEvent.entries()]
          .map(([event, count]) => `${event}: ${count}`)
          .join(' | ')}\n`;
      }
      const { lines } = gravestWarnings(sorted, alert => ({ severity: capEnumValue(alert.severity) }), alert => {
        const clock = (iso: string): string | undefined =>
          capInstantMs(iso) === undefined ? undefined : shiftGoogleTime(iso, alert.timezoneOffset, timeFormat);
        return { name: googleAlertTitle(alert), times: [lineTime('Effective', alert.startTime, clock), lineTime('Expires', alert.expirationTime, clock)] };
      });
      output += lines === '' ? '' : `\n${lines}`;
      output += `\n*Counts only at detail="summary". Use detail="standard" or detail="full" for the alerts themselves.*\n\n`;
    } else {
      const cap = detail === 'full' ? FULL_DISPLAY_CAP : STANDARD_DISPLAY_CAP;
      const shown = sorted.slice(0, cap);
      const remainder = sorted.slice(cap);

      for (const alert of shown) {
        // The event-type suffix renders only when it says something the title
        // does not already say — publishers routinely title an alert
        // "Severe Thunderstorm Warning", and "(Severe Thunderstorm)" beside it
        // is noise. (Found by reading real rendered output, not a failing test.)
        const title = googleAlertTitle(alert);
        const event = humanizeEventType(alert.eventType);
        const eventSuffix =
          event && !title.toLowerCase().includes(event.toLowerCase()) ? ` (${event})` : '';
        const severity = capEnumValue(alert.severity);
        const urgency = capEnumValue(alert.urgency);
        const certainty = capEnumValue(alert.certainty);

        output += `${capSeverityEmoji(severity)} **${title}**${eventSuffix}\n`;
        output += `\n---\n`;

        // Live sampling found publishers that omit all three CAP fields; a line
        // reading "Unknown | Unknown | Unknown" is noise, so it renders only
        // when at least one is actually supplied.
        if (severity || urgency || certainty) {
          output += `**Severity:** ${severity ?? 'Unknown'} | **Urgency:** ${urgency ?? 'Unknown'} | **Certainty:** ${certainty ?? 'Unknown'}\n`;
        }
        const areaName = singleLineText(alert.areaName);
        if (areaName) {
          output += `**Area:** ${areaName}\n`;
        }

        // Times render in the alert's own offset; a null expirationTime
        // (documented as possible) simply omits its line.
        const effective = formatGoogleAlertTime(alert.startTime, alert.timezoneOffset, timeFormat);
        const expires = formatGoogleAlertTime(alert.expirationTime, alert.timezoneOffset, timeFormat);
        if (effective) {
          output += `**Effective:** ${effective}\n`;
        }
        if (expires) {
          output += `**Expires:** ${expires}\n`;
        }

        // Source text renders verbatim, in the publisher's language: the full
        // description at full only, instructions at standard+full, safety
        // recommendations at full — the NOAA detail contract.
        if (detail === 'full' && hasText(alert.description)) {
          output += `\n**Description:**\n${fenceRawText(alert.description)}\n`;
        }
        // One fence holds the string elements, one per line, with no list prefix:
        // the fenced text is the upstream text (contract 2).
        const instructionText = Array.isArray(alert.instruction)
          ? alert.instruction.filter((line): line is string => typeof line === 'string').join('\n')
          : undefined;
        if (hasText(instructionText)) {
          output += `\n**Instructions:**\n${fenceRawText(instructionText)}\n`;
        }
        // Live-verified as objects (`{ directive, subtext }`), not strings.
        // The subtext is the publisher's own expansion of the directive, so it
        // renders alongside rather than being dropped.
        // A non-array (a string has a length and no `.map`) reads as absent (G197).
        if (
          detail === 'full' &&
          Array.isArray(alert.safetyRecommendations) &&
          alert.safetyRecommendations.length > 0
        ) {
          const recommendations = alert.safetyRecommendations
            .map(item => {
              // Text after a bare `- ` parses as blocks, so each item carries a fixed
              // label and the collapsed text follows it (codex-R1).
              const directive = singleLineText(item?.directive);
              const subtext = singleLineText(item?.subtext);
              const text = [directive, subtext].filter((part): part is string => part !== undefined).join(' ');
              return text.length > 0 ? `- **Recommendation:** ${text}` : undefined;
            })
            .filter((line): line is string => line !== undefined);
          if (recommendations.length > 0) {
            output += `\n**Safety recommendations:**\n${recommendations.join('\n')}\n`;
          }
        }

        // Layer 2 of the mandatory attribution (upstream (d)): the original
        // publisher of this alert, with its authority URI.
        // Live-verified shape: `{ publisher, name, authorityUri }` — there is no
        // `fullName`. `name` is the human-readable short form ("PAGASA");
        // `publisher` is the enum form, used only as a fallback.
        const publisher =
          singleLineText(alert.dataSource?.name) ?? singleLineText(alert.dataSource?.publisher);
        if (publisher) {
          const authorityUri = singleLineText(alert.dataSource?.authorityUri);
          const uri = authorityUri ? ` (${authorityUri})` : '';
          output += `\n**Source:** ${publisher}${uri}\n`;
        }
        output += `\n`;
      }

      if (remainder.length > 0) {
        // Normalized here too, so the remainder line reads "mostly Minor"
        // rather than echoing Google's raw "MINOR".
        output += remainderNote(
          remainder.map(alert => ({ severity: capEnumValue(alert.severity) })),
          'alert',
          detail,
          capSeverityRank
        );
      }
      if (detail !== 'full') {
        output += `*Showing standard detail. Use detail="full" for complete alert descriptions.*\n\n`;
      }
    }
  }

  output += notCovered ? WMO_POINTER : '';
  output += covered ? GOOGLE_COVERAGE_CAVEAT : GOOGLE_UNCOVERED_CAVEAT;
  output += GOOGLE_FOOTER;
  return output;
}

/**
 * In every answer that says that a place is not covered, after the link to a service of its own where one is known, and
 * never where a source was read. True for every country, and a link only: the server never asks this site. It is a map
 * of the WMO members that take part and not a list of services, so its silence proves nothing either.
 */
const WMO_POINTER =
  'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. ' +
  'Not every country takes part, so an empty map is not an all-clear.\n\n';

/**
 * Links the full list of covered countries in place of printing it: it was the longest part of the answer. A new source
 * gets its row in that table; `tests/unit/alerts-coverage-page.test.ts` compares the table with the routing above.
 */
const COVERED_COUNTRIES_LINE =
  'The countries whose official warnings this server reads are listed here: ' +
  'https://github.com/weather-mcp/weather-mcp/blob/main/docs/COVERAGE.md#countries-with-official-warnings\n';

/**
 * The clean not-covered message (D1): names the region, links the list of covered
 * countries, and never surfaces a wrong-country upstream error. The one-line
 * note appears only when a real reverse lookup *failed* — an absent lookup
 * service falls back silently. The answer always says that nothing was checked and that it is no
 * all-clear; after a failed lookup also that asking again can help, because the point can lie in a
 * country that this server does cover.
 *
 * `overseas` (a place outside the feed of its parent state) gives the place its own name and adds
 * one paragraph: what that feed covers, that nothing was checked here, and the official service.
 * Absent ⇒ the general sentence stands there.
 */
function notCoveredResult(
  resolved: ResolvedLocation,
  countryCode: string | null,
  reverseLookupFailed: boolean,
  timeFormat: TimeFormat,
  marine?: MarineReadResult,
  overseas?: OverseasArea
): HandlerResult {
  // A whitespace-only code (a hand-edited saved `country_code`) is truthy but has no
  // display name; it falls back rather than reading "not yet available for .".
  const displayName = countryCode ? (overseas?.name ?? regionDisplayName(countryCode)) : '';
  const region = displayName.length > 0 ? displayName : 'this location';

  let output = `# Weather Alerts\n\n`;
  output += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n\n`;
  // Beside a marine section, "not yet available" would contradict it (R1).
  output +=
    marine !== undefined && hasMarineSection(marine)
      ? `Public weather alerts are unavailable for ${region}.\n\n`
      : `Weather alerts are not yet available for ${region}.\n\n`;
  if (overseas) {
    output += `The MeteoAlarm feed for ${overseas.parentName} covers only ${overseas.feedCovers}, so no warnings `;
    output += `were checked here. **This is not an all-clear.**${officialWarningsSentence(overseas)}\n\n`;
  } else {
    // "Public", because a marine section can follow.
    output += `No public weather warnings were checked here. **This is not an all-clear.**`;
    output += reverseLookupFailed
      ? ` The country of this point could not be looked up. Ask again in a few minutes: the point may be in a country whose warnings this server reads.\n\n`
      : `\n\n`;
  }
  output += WMO_POINTER;
  output += COVERED_COUNTRIES_LINE;

  if (reverseLookupFailed) {
    output += `\n${LOOKUP_FAILED_NOTE}\n`;
  }
  if (marine) {
    output += appendedMarineSection(marine, timeFormat);
  }

  return prependLocationLine({
    content: [{ type: 'text', text: output }]
  }, resolved);
}
