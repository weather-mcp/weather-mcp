/**
 * Handler for get_historical_weather tool
 */

import { DateTime } from 'luxon';
import { NOAAService } from '../services/noaa.js';
import { OpenMeteoService, noHistoricalDataError } from '../services/openmeteo.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import { resolveCountryCode, resolveLocationAsync, formatLocationLine, prependLocationLine, type CountryLookup } from '../utils/locationResolver.js';
import { findReportGaps } from '../utils/reportGaps.js';
import { quoteCallerValue, validateHistoricalDateRange, validateHistoricalWeatherParams } from '../utils/validation.js';
import { resolveUnitPreferences, UnitArgs } from '../utils/unitPreferences.js';
import {
  temperatureLabel,
  windSpeedLabel,
  precipitationLabel,
  formatElevationFromM,
  formatTemperatureQV,
  formatWindSpeedQV,
  formatPressureFromPa,
  formatAmount,
  formatSnowfallDepth,
} from '../utils/unitFormat.js';
import { ApiConstants, FormatConstants, DisplayThresholds } from '../config/displayThresholds.js';
import { isInUS } from '../utils/geography.js';
import type { SpcService } from '../services/spc.js';
import { resolveStormReportsSection } from './stormReportsSection.js';
import type { AcisService } from '../services/acis.js';
import { resolveObservedDaysSection } from './observedDaysSection.js';
import type { SmhiService } from '../services/smhi.js';
import type { NominatimService } from '../services/nominatim.js';
import { buildSmhiSection } from './smhiSection.js';
import type { MeteoSwissService } from '../services/meteoSwiss.js';
import type { EaRainfallService } from '../services/eaRainfall.js';
import { startMeteoSwissSection } from './meteoSwissSection.js';
import type { DwdDailyService } from '../services/dwdDaily.js';
import type { GeosphereDailyService } from '../services/geosphereDaily.js';
import type { ChmiDailyService } from '../services/chmiDaily.js';
import type { ArsoDailyService } from '../services/arsoDaily.js';
import type { EcccDailyService } from '../services/ecccDaily.js';
import type { JmaDailyService } from '../services/jmaDaily.js';
import type { DmiDailyService } from '../services/dmiDaily.js';
import type { EstonianDailyService } from '../services/estonianDaily.js';
import type { FmiDailyService } from '../services/fmiDaily.js';
import type { RmiDailyService } from '../services/rmiDaily.js';
import {
  austrianStationHistory,
  belgianStationHistory,
  canadianStationHistory,
  czechStationHistory,
  danishStationHistory,
  estonianStationHistory,
  finnishStationHistory,
  germanStationHistory,
  japaneseStationHistory,
  slovenianStationHistory,
  startStationHistory,
  type StationHistoryCountry,
  type StationHistoryHandle
} from './stationHistorySection.js';
import { buildEaRainSection } from './eaRainSection.js';
import { finiteSampleAt } from '../utils/finiteSample.js';
import { coldRainHoursNote, coldRainPastDayLine, isRainInTheCold } from '../utils/precipType.js';
import { pastSnowDepthHeader, pastSnowDepthRow } from '../utils/pastSnowDepth.js';
import { cutToNow, offsetLabel, placeClock, unfinishedDayNote } from '../utils/unfinishedDay.js';
import {
  clockChangeNote,
  dayStart,
  dropOpenDays,
  hoursOfDate,
  keepLocalDays,
  localLabel,
  openDayNote,
  planPastRequest,
  type PastRequest,
  utcHoursOf,
} from '../utils/pastClock.js';
import { withinSectionWait } from '../utils/boundedSection.js';
import { knowsRulesOf } from '../utils/zoneRules.js';
import {
  canHaveOtherClock,
  formatNamedDateTimeInZone,
  formatWallClockDate,
  formatWallClockDateTime,
  clockZoneOfAnswer,
  zoneAtInstant,
  isUsableOffset,
  guessTimezoneFromCoords,
  uncorrectedZoneFromCoords,
  zoneClock,
  zoneNameFromCoords,
  localDateOf,
  startOfLocalDay,
  startOfNextLocalDay,
} from '../utils/timezone.js';
import { ApiError, CallerInputError, DataNotFoundError, InvalidLocationError, errorTextForCaller } from '../errors/ApiError.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { hoursOnPlaceClock, missingRows } from '../utils/answerClock.js';
import { hourEndingNote, isPrecipitationCode, type HourEndingShown } from '../utils/hourEnding.js';
import { isSignificantGust } from '../utils/gustRule.js';
import { isUsableObservationMember, readableObservation } from '../utils/observationCore.js';
import { hasText } from '../utils/noaaForecastPeriod.js';
import { isNoaaProductFailure } from '../utils/noaaProductFailure.js';
import type { TemperatureUnit } from '../config/units.js';
import {
  DEGREE_DAY_BASE,
  computeDegreeDays,
  dailyExtremesFromHourly,
  formatDegreeDaysLine,
  type DegreeDayInput,
} from '../utils/degreeDays.js';

/** What the rows of NOAA's reports leave out, so that a row without rain is not read as a dry hour. */
const NOAA_NOT_SHOWN_NOTE =
  '*These reports are shown without precipitation amounts and wind gusts; that does not mean there were none.*';

/** The most hours without reports that are named; the rest are counted. A station closed at night has one a day. */
const MAX_NAMED_GAPS = 8;

/** Note shown when an auto-routed NOAA request falls back to Open-Meteo. */
const NOAA_FALLBACK_NOTE =
  '*NOAA does not cover this location; showing Open-Meteo model data instead.*';

/**
 * Note shown when a recent-date point resolved at NOAA (`/points` answered)
 * but the station list or the observations request then failed with a 404 or
 * other 4xx, and the Open-Meteo archive answered instead.
 *
 * The point resolved, so NOAA covers it: the coverage note would be a false
 * claim here (G53). Chosen only when `NOAAService` marked the error as a
 * product failure (`src/utils/noaaProductFailure.ts`).
 */
const NOAA_OBSERVATIONS_FAILURE_NOTE =
  '*NOAA could not provide its observations for this location; showing Open-Meteo model data instead.*';

/**
 * Insert a note line directly under the output's top heading (first line),
 * keeping the heading itself as the first thing the client renders.
 */
function insertNoteAfterHeading(text: string, note: string): string {
  const newline = text.indexOf('\n');
  if (newline === -1) {
    return `${text}\n\n${note}\n`;
  }
  // The remainder starts with the original newline(s), so no trailing \n here.
  return `${text.slice(0, newline)}\n\n${note}${text.slice(newline)}`;
}

/**
 * One header line as a list item. A client that renders Markdown runs lines that end in a
 * single line break together. A line that does not apply is '' and stays ''.
 */
function headerItem(line: string): string {
  return line === '' ? '' : `- ${line}`;
}

/**
 * How many of the shown hours have no precipitation value, or '' with none. A dry hour has no precipitation line
 * either, so without this the two look the same.
 */
function missingPrecipitationHeader(values: (number | null)[] | undefined, shown: number): string {
  // Open-Meteo always sends the series it was asked for; the fault seen is single hours without a value.
  if (!Array.isArray(values)) return '';
  let missing = 0;
  for (let i = 0; i < shown; i++) {
    if (finiteSampleAt(values, i) === undefined) missing++;
  }
  if (missing === 0) return '';
  return `**Precipitation not known:** no value for ${missing} of the ${shown} hours shown. An hour with no precipitation line is dry only if it has a value.\n`;
}

/** The degree-day header line for the given per-day extremes, or '' when no day is usable. */
function degreeDaysHeader(days: readonly DegreeDayInput[], unit: TemperatureUnit): string {
  return formatDegreeDaysLine(computeDegreeDays(days, DEGREE_DAY_BASE[unit]), unit) ?? '';
}

/**
 * The strongest-gust header line over the whole fetched series, or '' when no gust is finite.
 * Compares the values as published and replaces the best only on strictly greater, so equal
 * highest values name the first. The disclosure is part of the line: a peak gust is the number
 * most likely to be quoted as a measurement.
 */
function strongestGustHeader(
  times: readonly string[],
  gusts: (number | null)[] | undefined,
  formatTime: (time: string) => string,
  windU: string
): string {
  let bestIndex = -1;
  let best = -Infinity;
  for (let i = 0; i < times.length; i++) {
    const gust = finiteSampleAt(gusts, i);
    if (gust !== undefined && gust > best) {
      best = gust;
      bestIndex = i;
    }
  }
  if (bestIndex === -1) return '';
  return `**Strongest gust:** ${Math.round(best)} ${windU}, ${formatTime(times[bestIndex])} (model value for the grid cell, not a measured peak)\n`;
}

/** How long the hours of today near a zone border wait for the zone of the archive. Then they are on our clock, as before. */
const BORDER_ZONE_WAIT_MS = 5_000;

/** How far ahead of ours the clock across a zone border can be. The most is 3.5 hours (Afghanistan and China). */
const MOST_CLOCK_AHEAD_MS = 4 * 60 * 60 * 1000;

/** How long after its local midnight a day with no station report is called new, not missing. */
const NEW_DAY_MS = 2 * 60 * 60 * 1000;

/** The instants of a range of calendar days in one zone, the end no later than `now`. */
function localRange(
  startDate: string,
  endDate: string,
  timeZone: string,
  now: Date
): { start: Date; end: Date; timeZone: string } {
  const lastMs = startOfNextLocalDay(endDate, timeZone).getTime() - 1;
  return {
    start: startOfLocalDay(startDate, timeZone),
    end: new Date(Math.min(lastMs, now.getTime())),
    timeZone,
  };
}

/** Format signed coordinates with hemisphere labels (e.g. "32.8647°S, 70.1714°W"). */
function formatCoordinates(latitude: number, longitude: number): string {
  const lat = `${Math.abs(latitude).toFixed(4)}°${latitude >= 0 ? 'N' : 'S'}`;
  const lon = `${Math.abs(longitude).toFixed(4)}°${longitude >= 0 ? 'E' : 'W'}`;
  return `${lat}, ${lon}`;
}

export async function handleGetHistoricalWeather(
  args: unknown,
  noaaService: NOAAService,
  openMeteoService: OpenMeteoService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  // Sixth to twenty-first, trailing: only the get_historical_weather dispatch passes
  // them, so every other caller gets no storm-report, observed-days, Swedish, Swiss,
  // Austrian, German, Belgian, Czech, Finnish, Danish, Slovenian, Estonian, Canadian or Japanese station section and no English rain section by construction (G93). The
  // Nominatim service only answers the country for the sections outside the US.
  spcService?: SpcService,
  acisService?: AcisService,
  smhiService?: SmhiService,
  nominatimService?: NominatimService,
  meteoSwissService?: MeteoSwissService,
  eaRainfallService?: EaRainfallService,
  geosphereDailyService?: GeosphereDailyService,
  dwdDailyService?: DwdDailyService,
  rmiDailyService?: RmiDailyService,
  chmiDailyService?: ChmiDailyService,
  fmiDailyService?: FmiDailyService,
  dmiDailyService?: DmiDailyService,
  arsoDailyService?: ArsoDailyService,
  estonianDailyService?: EstonianDailyService,
  ecccDailyService?: EcccDailyService,
  jmaDailyService?: JmaDailyService
): Promise<{ content: Array<{ type: string; text: string }> }> {
  // A date that no place can have costs no lookup and a geocoder failure cannot hide it:
  // these refusals (format, calendar, floor, order, future, span) run on the raw
  // dates before the location is resolved. No place is more than a day ahead of UTC, so
  // "future" is a date after tomorrow in UTC here, and the place's own date decides below.
  // validationNow is read first and passed to both validators, so the pre-lookup and the
  // post-resolution checks agree on one instant. validateHistoricalWeatherParams re-runs the
  // same check on the resolved coordinates; routing reads its own clock (routingNow) below.
  const validationNow = new Date();
  const latestDate = new Date(validationNow.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const rawDates = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>;
  validateHistoricalDateRange(rawDates.start_date, rawDates.end_date, validationNow, latestDate);

  // Resolve location (coordinates, saved name, or geocoded city), then validate
  // the date range. Coordinates from resolution are re-validated by
  // validateHistoricalWeatherParams alongside the dates.
  const resolved = await resolveLocationAsync(args as { latitude?: number; longitude?: number; location_name?: string; city_name?: string }, locationStore, geocodingService);
  const { latitude, longitude, start_date, end_date, limit = FormatConstants.defaultHistoricalLimit } = validateHistoricalWeatherParams({
    ...(args as Record<string, unknown>),
    latitude: resolved.latitude,
    longitude: resolved.longitude
  }, validationNow, latestDate);
  const prefs = resolveUnitPreferences(args as UnitArgs);
  const tempU = temperatureLabel(prefs);
  const windU = windSpeedLabel(prefs);
  const precipU = precipitationLabel(prefs);

  // The requested dates as UTC days. They only count the dates of the range, both
  // included (dateCount below); a US point's instants come from its own zone.
  const startTime = new Date(start_date);
  const endTime = new Date(end_date);

  // Routing clock: read after resolution, used for the refusals of a start or an end that has
  // not begun, the US local range (the NOAA end clamp and the archive threshold), the last date
  // that the archive takes and the cut of its answer at the present hour.
  const routingNow = new Date();
  const utcDate = routingNow.toISOString().slice(0, 10);

  // A date is a day of the place, everywhere. A start that has not begun there is refused
  // before any section or weather request, and so is an end that has begun neither there nor in
  // UTC. The refusal names only the date and the zone, never a country (G53).
  let placeZone = guessTimezoneFromCoords(latitude, longitude);
  const notBegunError = (today: string, zone: string, label = 'Start', date = start_date): CallerInputError => new CallerInputError(
    `${label} date (${quoteCallerValue(date)}) cannot be in the future. The current date at this location is ${today} (${zone}).`
  );
  // `placeZone` has the present rules, so this refusal is right on an old Node too. `knowsRulesOf` still guards a
  // zone whose correction has not begun: there the archive's own offset decides, in the late refusal below.
  let placeDate = localDateOf(routingNow, placeZone);
  // Near a border our zone can be the wrong one, and the date can have begun on the clock of the archive (Xinjiang, two
  // hours a day). So the archive is asked before a refusal, when a clock some hours ahead has that date. Its zone counts
  // only when the date has begun there; with no answer in time the refusal stands.
  const wouldRefuse = start_date.split('T')[0] > placeDate || (end_date > placeDate && end_date > utcDate);
  if (wouldRefuse && canHaveOtherClock(latitude, longitude, routingNow.getTime())
    && end_date.split('T')[0] <= localDateOf(new Date(routingNow.getTime() + MOST_CLOCK_AHEAD_MS), placeZone)) {
    const question = (): Promise<string | undefined> => openMeteoService.getArchiveZone(latitude, longitude, utcDate);
    const zone = await withinSectionWait(BORDER_ZONE_WAIT_MS, question).catch(() => undefined);
    const clock = zone === undefined ? placeZone : zoneAtInstant(zone, routingNow.getTime());
    if (localDateOf(routingNow, clock) >= end_date.split('T')[0]) {
      placeZone = clock;
      placeDate = localDateOf(routingNow, clock);
    }
  }
  if (start_date.split('T')[0] > placeDate && knowsRulesOf(placeZone, process.versions.tz)) {
    throw notBegunError(placeDate, placeZone);
  }
  // Tomorrow's date at a place behind UTC stays accepted once UTC has reached it: the rows end now.
  if (end_date > placeDate && end_date > utcDate) {
    throw notBegunError(placeDate, placeZone, 'End', end_date);
  }

  // For a point in the US box the dates are also instants, in the zone that the rows
  // print in: from the local midnight to 1 ms before the next one, or to now (NOAA
  // rejects a future end). The box also holds places outside the US (G53).
  const usRange = isInUS(latitude, longitude)
    ? localRange(start_date.split('T')[0], end_date.split('T')[0], placeZone, routingNow)
    : undefined;

  // The SPC storm-report section starts now, beside the main lookup, and never
  // rejects; it is appended to a successful result only. No spcService, no section.
  // Its local dates and times are on the clock of the main answer, so it gets that zone when the lookup is over.
  let settleStormZone: (zone: string | undefined) => void = () => undefined;
  const stormZone = new Promise<string | undefined>((resolve) => {
    settleStormZone = resolve;
  });
  const stormSection = spcService
    ? resolveStormReportsSection(
        spcService,
        latitude,
        longitude,
        start_date.split('T')[0],
        end_date.split('T')[0],
        resolved.country_code,
        prefs,
        stormZone
      )
    : Promise.resolve('');

  // The RCC ACIS observed station-days section starts beside it, on the same terms:
  // never rejects, appended to a successful result only. No acisService, no section.
  const observedSection = acisService
    ? resolveObservedDaysSection(
        acisService,
        latitude,
        longitude,
        start_date.split('T')[0],
        end_date.split('T')[0],
        resolved.country_code,
        prefs
      )
    : Promise.resolve('');

  // The country of the point, looked up at most once for all sections that share it (G401): a place can be in
  // several of their boxes, and near Tornio in the Swedish and the Finnish one.
  // A saved file can hold anything as its code (G261).
  const suppliedCode = typeof resolved.country_code === 'string' ? resolved.country_code : undefined;
  let country: ReturnType<CountryLookup> | undefined;
  const lookupCountry: CountryLookup = () =>
    (country ??= resolveCountryCode(suppliedCode, latitude, longitude, nominatimService));

  // The Swedish station section (SMHI) starts beside them, on the same terms: never
  // rejects, appended to a successful result only. No smhiService, no section.
  const swedishSection = smhiService
    ? buildSmhiSection(
        smhiService,
        nominatimService,
        latitude,
        longitude,
        start_date.split('T')[0],
        end_date.split('T')[0],
        resolved.country_code,
        prefs,
        lookupCountry
      )
    : Promise.resolve('');

  // The Swiss station section (MeteoSwiss) starts beside them and never throws. Its files
  // wait for the point's elevation, which only the archive answer carries, so every way out
  // of main() below ends in finish() or abandon(). No meteoSwissService, no section.
  const swissSection = meteoSwissService
    ? startMeteoSwissSection(
        meteoSwissService,
        nominatimService,
        latitude,
        longitude,
        start_date.split('T')[0],
        end_date.split('T')[0],
        resolved.country_code,
        prefs
      )
    : undefined;
  // The station sections of Austria (GeoSphere Austria), Germany (DWD), Belgium (RMI), Czechia (CHMI), Finland (FMI), Denmark with
  // Greenland (DMI), Slovenia (ARSO), Estonia (Keskkonnaagentuur), Canada (ECCC) and Japan (JMA)
  // start beside them on the terms of the Swiss one: they never throw, they wait for the elevation, and they end in finish()
  // or abandon(). They ask for the country before the station list, by the shared lookup above. A service that is not passed has no section.
  const startHistory = <P>(historyCountry: StationHistoryCountry<P>): StationHistoryHandle =>
    startStationHistory(
      historyCountry,
      { latitude, longitude, countryCode: resolved.country_code },
      { startDate: start_date.split('T')[0], endDate: end_date.split('T')[0] },
      lookupCountry,
      prefs
    );
  const stationHistories: StationHistoryHandle[] = [
    ...(geosphereDailyService ? [startHistory(austrianStationHistory(geosphereDailyService))] : []),
    ...(dwdDailyService ? [startHistory(germanStationHistory(dwdDailyService))] : []),
    ...(rmiDailyService ? [startHistory(belgianStationHistory(rmiDailyService))] : []),
    ...(chmiDailyService ? [startHistory(czechStationHistory(chmiDailyService))] : []),
    ...(fmiDailyService ? [startHistory(finnishStationHistory(fmiDailyService))] : []),
    ...(dmiDailyService ? [startHistory(danishStationHistory(dmiDailyService))] : []),
    ...(arsoDailyService ? [startHistory(slovenianStationHistory(arsoDailyService))] : []),
    ...(estonianDailyService ? [startHistory(estonianStationHistory(estonianDailyService))] : []),
    ...(ecccDailyService ? [startHistory(canadianStationHistory(ecccDailyService))] : []),
    ...(jmaDailyService ? [startHistory(japaneseStationHistory(jmaDailyService))] : [])
  ];
  // The English rain section (Environment Agency) starts beside them: never rejects, appended to
  // a successful result only, and only for a range that includes today or yesterday. No
  // eaRainfallService, no section.
  const rainSection = eaRainfallService
    ? buildEaRainSection(
        eaRainfallService,
        nominatimService,
        latitude,
        longitude,
        resolved.country_code,
        start_date.split('T')[0],
        end_date.split('T')[0],
        prefs
      )
    : Promise.resolve('');
  // Set by the archive answer of this call. The NOAA path leaves it unset: no section of these countries, nor a Swiss one.
  let archiveElevationM: unknown;
  // The zone of the archive rows. The NOAA path leaves it unset: its rows are in the zone of the coordinates.
  let archiveRowZone: string | undefined;
  // Set when the answer lists NOAA station reports: the official daily table then stands above that long list.
  let listsStationReports = false;

  const main = async (): Promise<{ content: Array<{ type: string; text: string }> }> => {
    // NOAA's observation API only covers US stations, so recent dates route there
    // only for US points. Everywhere else uses the Open-Meteo archive, which has a value
    // for every hour of today with no 5-day gap (verified live 2026-12-24): the newest
    // hours are values of a weather model, and those after now are its forecast, so
    // fetchFromOpenMeteo cuts them. NOAA keeps a rolling 7 x 24 hours, so the
    // rule reads the local start of the range: a day that NOAA still has whole
    // comes from NOAA, an older one from the archive.
    const thresholdMs = routingNow.getTime() - ApiConstants.historicalDataThresholdDays * 24 * 60 * 60 * 1000;
    // A start after now is only possible where the refusal above did not decide; NOAA would refuse such a range.
    const noaaRange = usRange && usRange.start.getTime() >= thresholdMs && usRange.start.getTime() <= routingNow.getTime()
      ? usRange
      : undefined;

    const fetchFromOpenMeteo = async (
      fallbackNote?: string
    ): Promise<{ content: Array<{ type: string; text: string }> }> => {
      // Use Open-Meteo API for historical/archival data
      try {
        // Hourly or daily data, by the number of dates asked for, both included
        const dateCount = Math.ceil((endTime.getTime() - startTime.getTime()) / (1000 * 60 * 60 * 24)) + 1;
        const useHourly = dateCount <= ApiConstants.maxHourlyHistoricalDays;

        const firstDate = start_date.split('T')[0]; // Ensure YYYY-MM-DD format
        const lastDate = end_date.split('T')[0];

        // The archive prints a whole answer in the offset of today. A range that had another one is
        // asked for in UTC (hourly) or in the offsets that its days had (daily). `past` is unset, and
        // the request, its cache key and the text are as ever, when the whole range has today's offset and does not
        // end after the UTC date. The archive refuses a later date, so the hours of such a day are asked for in UTC.
        // Our zone can be a wrong one near a border, so only the zone that the archive names moves a range to
        // another clock. With no usable name the archive's own labels stay, except for hours that end after the UTC
        // date: those are on our clock. The zone name decides here, never the fixed offset that `placeZone` can be:
        // an offset would hide a clock change in the range.
        const planIn = (zone: string): PastRequest =>
          planPastRequest(firstDate, lastDate, zone, routingNow.getTime(), useHourly, process.versions.tz);
        // Where a cell or a newer box corrects the zone of the library, the archive can still have that zone, with a clock
        // change that ours does not have (Aysén in Chile): then it is asked too.
        const ourZone = zoneNameFromCoords(latitude, longitude);
        const earlierZone = uncorrectedZoneFromCoords(latitude, longitude);
        const oursIsToday = planIn(ourZone).form === 'today';
        const askArchive = !oursIsToday ||
          (earlierZone !== undefined && earlierZone !== ourZone && planIn(earlierZone).form !== 'today');
        const zoneQuestion = (): Promise<string | undefined> =>
          openMeteoService.getArchiveZone(latitude, longitude, firstDate < utcDate ? firstDate : utcDate);
        const offsetNow = (zone: string): number => DateTime.fromJSDate(routingNow, { zone: zoneClock(zone, process.versions.tz) }).offset;
        // Hours of a day that UTC has not reached are asked for in UTC and put on the clock of our zone. Where that can be
        // the wrong one, the archive is asked, and only another clock counts. With no answer in time, ours stays, and the
        // text names it.
        const otherClock = async (): Promise<string | undefined> => {
          if (!useHourly || lastDate <= utcDate || !canHaveOtherClock(latitude, longitude, routingNow.getTime())) return undefined;
          const zone = await withinSectionWait(BORDER_ZONE_WAIT_MS, zoneQuestion).catch(() => undefined);
          return zone !== undefined && offsetNow(zone) !== offsetNow(ourZone) ? zone : undefined;
        };
        const archiveZone = askArchive ? await zoneQuestion() : await otherClock();
        // With our zone unchanged in the range and the archive on the same offset today, its own labels are right.
        const labelsAreOurs = oursIsToday && archiveZone !== undefined &&
          offsetNow(archiveZone) === offsetNow(ourZone);
        const plan: PastRequest = archiveZone === undefined || labelsAreOurs ? { form: 'today' } : planIn(archiveZone);
        // The zone of all that the changed form prints: the archive's where it was asked, else ours.
        const rangeZone = archiveZone ?? placeZone;
        // The clock of that zone: its present rules, also where this Node has older ones (Havana).
        const rangeClock = zoneClock(rangeZone, process.versions.tz);
        if (plan.form === 'none') throw noHistoricalDataError(firstDate, lastDate, useHourly);
        // At a place ahead of UTC the hours of today so far are hours of the UTC dates up to now.
        // The archive's own labels lack the part hour of an offset such as UTC+5:30 or UTC-3:30 (G354). Ahead of UTC they are
        // corrected below; behind it the first row is of the day before and the last hour is missing, so UTC is asked for too.
        const partHour = offsetNow(rangeZone) % 60;
        const endsAheadOfUtc = lastDate > utcDate;
        const hoursInUtc = useHourly && (endsAheadOfUtc || partHour < 0) ? utcHoursOf(firstDate, lastDate, rangeClock, routingNow.getTime()) : undefined;
        const past = plan.form === 'today' ? hoursInUtc : plan;
        // The refusal above read our zone. Here the archive's zone can still be on the day before.
        if (past && firstDate > localDateOf(routingNow, rangeClock)) {
          throw notBegunError(localDateOf(routingNow, rangeClock), rangeZone);
        }

        const received = await openMeteoService.getHistoricalWeather(
          latitude,
          longitude,
          firstDate,
          // By day the date after the UTC date is not over, so its row would be cut below.
          endsAheadOfUtc && !past ? utcDate : lastDate,
          useHourly,
          prefs,
          ...(past ? [past] as const : [])
        );
        archiveElevationM = received.elevation;

        // The archive fills the hours still to come with a forecast. All that follows reads
        // the answer cut at routingNow, on the clock that the rows are printed in; the
        // service's cache keeps the whole answer.
        // With `past` that clock is the archive zone's, and the hourly rows are still in UTC, so they are compared with UTC.
        const place = past
          ? { ...placeClock(routingNow.getTime(), offsetNow(rangeZone) * 60, rangeZone, rangeZone), rowClock: routingNow.toISOString().slice(0, 16) }
          : placeClock(routingNow.getTime(), received.utc_offset_seconds, received.timezone, placeZone);
        // Without `past` the rows have one offset, that of the answer. A named zone is their clock only when it has that
        // offset now and in the whole range; else the offset itself is.
        const rowOffset: unknown = received.utc_offset_seconds;
        const isRowClock = (zone: string): boolean => planIn(zone).form === 'today' && offsetNow(zone) * 60 === rowOffset;
        const answerZone = clockZoneOfAnswer(received.timezone, rowOffset, latitude, longitude, routingNow.getTime());
        archiveRowZone = past
          ? rangeZone
          : [ourZone, answerZone].find(isRowClock) ?? (isUsableOffset(rowOffset) ? offsetLabel(rowOffset) : answerZone);
        // Only where the answer's own offset disagrees with our zone; else refused above. Never with `past`.
        if (firstDate > place.date) {
          throw notBegunError(place.date, place.zone);
        }
        // The daily values of a day of 23 hours reach into the next day, so its date can be over before they are.
        const { body: answer, open } = past?.form === 'periods'
          ? dropOpenDays(received, past.periods, routingNow.getTime())
          : { body: received, open: [] };
        const { body: untilNow, unfinished } = cutToNow(answer, lastDate, place);
        const weatherData = past?.form === 'utc'
          ? keepLocalDays(untilNow, firstDate, lastDate, rangeClock)
          : !past && partHour > 0 && untilNow.hourly
            ? { ...untilNow, hourly: hoursOnPlaceClock(untilNow.hourly, received.utc_offset_seconds, labelsAreOurs ? ourZone : place.zone, process.versions.tz).block }
            : untilNow;
        // The start of a day at a place with a part-hour offset (ahead of UTC, or St John's when the clocks
        // change): the whole UTC hours fall at 12:30 or 12:45, so the day has begun and none of its rows has
        // passed. Nothing is wrong. An empty list later in the day is a fault, so the clock is read too.
        if (past?.form === 'utc' && unfinished && firstDate === place.date && weatherData.hourly?.time.length === 0
          && routingNow.getTime() - dayStart(firstDate, rangeClock) < 60 * 60 * 1000) {
          const clock = formatNamedDateTimeInZone(routingNow, prefs.timeFormat, rangeClock);
          return prependLocationLine({
            content: [
              {
                type: 'text',
                text: `No hourly values yet for ${firstDate}. That day began less than an hour ago at this location (it is ${clock} there, ${rangeZone}), and the weather archive has no value for it yet. Ask again in an hour.`
              }
            ]
          }, resolved);
        }
        // An answer for other dates than asked leaves no row.
        if ((unfinished || past) && (weatherData.hourly ?? weatherData.daily)?.time.length === 0) {
          throw new Error('No weather data available in response');
        }
        const inUtc = past?.form === 'utc';
        /** An hour of the answer on the clock of the place, with the zone's short name in a repeated hour. */
        const hourText = (time: string): string => inUtc
          ? formatNamedDateTimeInZone(new Date(`${time}Z`), prefs.timeFormat, rangeClock)
          : formatWallClockDateTime(time, prefs.timeFormat);
        // The clock is not that of today, so the answer names it.
        const zoneItem = past ? `- **Timezone:** ${rangeZone}\n` : '';

        // Format the response based on data granularity
        if (useHourly && weatherData.hourly) {
          // Format hourly observations. `limit` (default 168, ceiling 744 = 31
          // days x 24h) applies only to this hourly branch; the daily-summary
          // branch below always renders the full range.
          const hourlyTimes = weatherData.hourly.time;
          const maxObservations = Math.min(limit, hourlyTimes.length);
          const isCut = maxObservations < hourlyTimes.length;
          // The rows of an unfinished day are model values, so that answer never says "observations".
          let output = unfinished ? `# Historical Weather (Hourly)\n\n` : `# Historical Weather Observations (Hourly)\n\n`;
          // Use the requested date strings directly; constructing a Date and calling
          // toLocaleDateString() would shift the displayed day in non-UTC server zones.
          // The same holds for the per-observation headings below: Open-Meteo's
          // archive times are naive wall-clock strings, so they print through
          // formatWallClockDateTime / formatWallClockDate, never `new Date(s)`.
          output += `- **Period:** ${start_date.split('T')[0]} to ${end_date.split('T')[0]}\n`;
          output += `- **Location:** ${formatCoordinates(weatherData.latitude, weatherData.longitude)} (${formatElevationFromM(weatherData.elevation, prefs)} elevation)\n`;
          output += `- **Number of ${unfinished ? 'hours' : 'observations'}:** ${maxObservations}${isCut ? ` (of ${hourlyTimes.length} available)` : ''}\n`;
          if (isCut || unfinished) {
            const at = (index: number): string => hourText(hourlyTimes[index]);
            output += `- **Rows cover:** ${at(0)} to ${at(maxObservations - 1)}\n`;
          }
          output += headerItem(missingPrecipitationHeader(weatherData.hourly.precipitation, maxObservations));
          // From 11 PM on the present day has all its 24 hours, and it is still not over: its
          // temperatures are blanked, so that it counts as a day of the range and never as a complete one.
          // A UTC row is labelled with its local time and offset, so that the two 1 AM hours of autumn differ.
          const labels = inUtc ? hourlyTimes.map(time => localLabel(time, rangeClock)) : hourlyTimes;
          const temperatures = unfinished
            ? labels.map((time, i) => (time.startsWith(place.date) ? null : weatherData.hourly?.temperature_2m?.[i] ?? null))
            : weatherData.hourly.temperature_2m;
          output += headerItem(degreeDaysHeader(
            dailyExtremesFromHourly(labels, temperatures, inUtc ? date => hoursOfDate(date, rangeClock) : undefined),
            prefs.temperature
          ));
          // By the list as received, before any change of clock. Hours after now are cut, so they are not due. An answer in
          // UTC is refused when it is not whole, so it has no dates to compare with.
          if (missingRows(received.hourly?.time ?? [], past ? [] : [firstDate, endsAheadOfUtc ? utcDate : lastDate], { until: place.rowClock }).any) {
            output += '- **Hours missing:** some hours are missing from the answer of the source, so a stronger gust, or less or more snow on the ground, is possible\n';
          }
          output += headerItem(strongestGustHeader(
            weatherData.hourly.time,
            weatherData.hourly.wind_gusts_10m,
            // A gust is the highest of the hour before its time, so the one at midnight blew on the day before.
            time => `in the hour to ${hourText(time)}`,
            windU
          ));
          // The whole series, not only the hours that `limit` shows.
          output += headerItem(pastSnowDepthHeader(
            weatherData.hourly.snow_depth,
            weatherData.hourly_units?.snow_depth,
            weatherData.hourly.time.length,
            'hours',
            prefs
          ));
          output += `- **Data source:** Open-Meteo Historical Weather API (${unfinished ? 'weather model, newest hours not final' : 'Reanalysis'})\n${zoneItem}\n`;
          if (unfinished) {
            output += `${unfinishedDayNote(place, 'hourly', prefs.timeFormat)}\n\n`;
          }

          const { weather_code: codes, temperature_2m: degrees } = weatherData.hourly;
          const amountOfHour = (i: number): number | undefined => finiteSampleAt(weatherData.hourly?.precipitation, i);
          output += coldRainHoursNote(
            Array.from({ length: maxObservations }, (_, i) => i).filter(i => (amountOfHour(i) ?? 0) > 0 && isRainInTheCold(codes?.[i], degrees?.[i], prefs)).length,
            prefs,
            true
          );

          // As in the hourly forecast: the note names only what the rows print.
          const head = output;
          const shownForHour: HourEndingShown = {};
          output = '';
          for (let i = 0; i < maxObservations; i++) {
            output += `## ${hourText(weatherData.hourly.time[i])}\n`;

            const temperature = weatherData.hourly.temperature_2m?.[i];
            if (temperature != null) {
              output += `- **Temperature:** ${Math.round(temperature)}${tempU}\n`;
            }

            const apparentTemperature = weatherData.hourly.apparent_temperature?.[i];
            if (apparentTemperature != null) {
              output += `- **Feels Like:** ${Math.round(apparentTemperature)}${tempU}\n`;
            }

            const weatherCode = weatherData.hourly.weather_code?.[i];
            if (weatherCode != null) {
              output += `- **Conditions:** ${openMeteoService.getWeatherDescription(weatherCode)}\n`;
              shownForHour.wetConditions ||= isPrecipitationCode(weatherCode);
            }

            const precipitation = amountOfHour(i);
            if (precipitation !== undefined && precipitation > 0) {
              output += `- **Precipitation:** ${formatAmount(precipitation, precipU, 2)}\n`;
              shownForHour.precipitation = true;
            }

            const snowfall = finiteSampleAt(weatherData.hourly.snowfall, i);
            if (snowfall !== undefined && snowfall > 0) {
              output += `- **Snowfall:** ${formatSnowfallDepth(snowfall, prefs)}\n`;
              shownForHour.snowfall = true;
            }

            const windSpeed = weatherData.hourly.wind_speed_10m?.[i];
            if (windSpeed != null) {
              output += `- **Wind:** ${Math.round(windSpeed)} ${windU}`;
              const windDirection = weatherData.hourly.wind_direction_10m?.[i];
              if (windDirection != null) {
                output += ` from ${Math.round(windDirection)}°`;
              }
              output += `\n`;
              const windGust = finiteSampleAt(weatherData.hourly.wind_gusts_10m, i);
              if (windGust !== undefined && isSignificantGust(windGust, windSpeed)) {
                output += `- **Wind Gusts:** ${Math.round(windGust)} ${windU}\n`;
                shownForHour.gusts = true;
              }
            }

            const relativeHumidity = weatherData.hourly.relative_humidity_2m?.[i];
            if (relativeHumidity != null) {
              output += `- **Humidity:** ${Math.round(relativeHumidity)}%\n`;
            }

            const pressureMsl = weatherData.hourly.pressure_msl?.[i];
            if (pressureMsl != null) {
              // Open-Meteo returns pressure_msl in hPa regardless of unit params
              output += `- **Pressure:** ${formatPressureFromPa(pressureMsl * 100, prefs)} (sea level)\n`;
            }

            const cloudCover = weatherData.hourly.cloud_cover?.[i];
            if (cloudCover != null) {
              output += `- **Cloud Cover:** ${cloudCover}%\n`;
            }

            output += `\n`;
          }
          output = head + hourEndingNote(shownForHour) + output;

          return prependLocationLine({
            content: [
              {
                type: 'text',
                text: fallbackNote ? insertNoteAfterHeading(output, fallbackNote) : output
              }
            ]
          }, resolved);
        } else if (weatherData.daily) {
          // Format daily summaries
          let output = `# Historical Weather Data (Daily Summaries)\n\n`;
          output += `- **Period:** ${start_date.split('T')[0]} to ${end_date.split('T')[0]}\n`;
          output += `- **Location:** ${formatCoordinates(weatherData.latitude, weatherData.longitude)} (${formatElevationFromM(weatherData.elevation, prefs)} elevation)\n`;
          output += `- **Number of days:** ${weatherData.daily.time.length}\n`;
          output += headerItem(degreeDaysHeader(
            weatherData.daily.time.map((_, i) => ({
              max: weatherData.daily?.temperature_2m_max?.[i],
              min: weatherData.daily?.temperature_2m_min?.[i],
            })),
            prefs.temperature
          ));
          output += headerItem(strongestGustHeader(
            weatherData.daily.time,
            weatherData.daily.wind_gusts_10m_max,
            formatWallClockDate,
            windU
          ));
          output += headerItem(pastSnowDepthHeader(
            weatherData.daily.snow_depth_max,
            weatherData.daily_units?.snow_depth_max,
            weatherData.daily.time.length,
            'days',
            prefs
          ));
          output += `- **Data source:** Open-Meteo Historical Weather API (Reanalysis)\n${zoneItem}\n`;
          if (unfinished) {
            const lastDay = weatherData.daily.time[weatherData.daily.time.length - 1];
            output += `${unfinishedDayNote(place, lastDay, prefs.timeFormat)}\n\n`;
          }
          if (past) {
            const notes = [openDayNote(open.filter(date => date < place.date)), clockChangeNote(weatherData.daily.time, rangeClock)];
            for (const note of notes) if (note) output += `${note}\n\n`;
          }

          for (let i = 0; i < weatherData.daily.time.length; i++) {
            output += `## ${formatWallClockDate(weatherData.daily.time[i])}\n`;

            const highTemp = weatherData.daily.temperature_2m_max?.[i];
            if (highTemp != null) {
              output += `- **High Temperature:** ${Math.round(highTemp)}${tempU}\n`;
            }

            const lowTemp = weatherData.daily.temperature_2m_min?.[i];
            if (lowTemp != null) {
              output += `- **Low Temperature:** ${Math.round(lowTemp)}${tempU}\n`;
            }

            const meanTemp = weatherData.daily.temperature_2m_mean?.[i];
            if (meanTemp != null) {
              output += `- **Average Temperature:** ${Math.round(meanTemp)}${tempU}\n`;
            }

            const precipitationSum = finiteSampleAt(weatherData.daily.precipitation_sum, i);
            const dailyWeatherCode = weatherData.daily.weather_code?.[i];
            if (dailyWeatherCode != null) {
              output += `- **Conditions:** ${openMeteoService.getWeatherDescription(dailyWeatherCode)}\n`;
              // Only beside an amount above zero, as in the hourly rows.
              const coldRain = (precipitationSum ?? 0) > 0 ? coldRainPastDayLine(dailyWeatherCode, highTemp, prefs) : '';
              if (coldRain) output += `- ${coldRain}`;
            }

            if (precipitationSum !== undefined) {
              output += `- **Precipitation:** ${formatAmount(precipitationSum, precipU, 2)}\n`;
            }

            const snowfallSum = finiteSampleAt(weatherData.daily.snowfall_sum, i);
            if (snowfallSum !== undefined && snowfallSum > 0) {
              output += `- **Snowfall:** ${formatSnowfallDepth(snowfallSum, prefs)}\n`;
            }
            output += pastSnowDepthRow(
              finiteSampleAt(weatherData.daily.snow_depth_max, i),
              weatherData.daily_units?.snow_depth_max,
              prefs
            );

            const maxWindSpeed = weatherData.daily.wind_speed_10m_max?.[i];
            if (maxWindSpeed != null) {
              output += `- **Max Wind Speed:** ${Math.round(maxWindSpeed)} ${windU}\n`;
            }

            const maxWindGust = finiteSampleAt(weatherData.daily.wind_gusts_10m_max, i);
            if (maxWindGust !== undefined) {
              output += `- **Max Wind Gust:** ${Math.round(maxWindGust)} ${windU}\n`;
            }

            output += `\n`;
          }

          return prependLocationLine({
            content: [
              {
                type: 'text',
                text: fallbackNote ? insertNoteAfterHeading(output, fallbackNote) : output
              }
            ]
          }, resolved);
        } else {
          throw new Error('No weather data available in response');
        }
      } catch (error) {
        // Typed API errors and a refusal pass through so the dispatch renders their own
        // message; anything else is wrapped with the historical prefix.
        if (error instanceof ApiError || error instanceof CallerInputError) throw error;
        const errorMessage = error instanceof Error ? errorTextForCaller(error) : 'Unknown error';
        throw new Error(`Unable to retrieve historical data: ${errorMessage}`);
      }
    };

    if (!noaaRange) {
      return fetchFromOpenMeteo();
    }

    try {
      // Use real-time NOAA API for recent US data (last 7 days)
      const observations = await noaaService.getHistoricalObservations(
        latitude,
        longitude,
        noaaRange.start,
        noaaRange.end,
        limit
      );

      const noObservationsResult = () => prependLocationLine({
        content: [
          {
            type: 'text' as const,
            text: `No historical observations found for the specified date range (${start_date} to ${end_date}).\n\nThis may occur because:\n- The dates are outside the station's available data range\n- There are gaps in the observation records for this location\n- The weather station near this location may not have archived data for these dates\n\nNote: Historical weather data availability varies by location and weather station. Some stations have limited historical records.`
          }
        ]
      }, resolved);

      if (!observations.features || observations.features.length === 0) {
        // Just after local midnight the station has often sent nothing yet: the reasons above do not apply.
        if (routingNow.getTime() - noaaRange.start.getTime() < NEW_DAY_MS) {
          const clock = formatNamedDateTimeInZone(routingNow, prefs.timeFormat, noaaRange.timeZone);
          return prependLocationLine({
            content: [
              {
                type: 'text' as const,
                text: `No observations yet for ${start_date.split('T')[0]}. That day began less than 2 hours ago at this location (it is ${clock} there, ${noaaRange.timeZone}), and NOAA has no report from the station for it yet. Most stations report about once an hour, so try again later.`
              }
            ]
          }, resolved);
        }
        return noObservationsResult();
      }

      // A member without a readable timestamp cannot be shown or dated. Skip it
      // and say how many were skipped; an all-bad list is no data, not an error.
      const members = observations.features.filter(isUsableObservationMember);
      const dropped = observations.features.length - members.length;
      // A field of the wrong type is read as absent on a copy; the cached list
      // is never changed (G7). One warn covers the whole list.
      const badFields = new Set<string>();
      const usable = members.map(member => {
        const checked = readableObservation(member);
        for (const field of checked.unreadable) badFields.add(field);
        return checked.observation;
      });
      if (badFields.size > 0) {
        logger.warn('NOAA observation fields could not be read; treated as absent', {
          service: 'NOAA',
          fields: [...badFields],
        });
      }
      // NOAA sends the newest rows first, so a full answer can have lost the start of the
      // range. The count is NOAA's own, before unreadable members are dropped.
      const rowLimit = Math.min(limit, FormatConstants.maxNoaaObservations);
      const isFull = observations.features.length >= rowLimit;
      if (usable.length === 0) {
        // The station did send reports, so the reasons of an empty answer do not apply.
        let text = `No observation can be shown for the specified date range (${start_date} to ${end_date}). `;
        text += dropped === 1
          ? `NOAA sent 1 observation, but it could not be read.`
          : `NOAA sent ${dropped} observations, but none of them could be read.`;
        if (isFull) {
          text += `\n\nThe limit of ${rowLimit} observation${rowLimit === 1 ? '' : 's'} was reached, so there may be older ones in the range. To see them, ask for fewer days at a time`;
          text += rowLimit < FormatConstants.maxNoaaObservations
            ? ` or raise \`limit\` (at most ${FormatConstants.maxNoaaObservations} for recent US dates).`
            : `.`;
        }
        return prependLocationLine({ content: [{ type: 'text' as const, text }] }, resolved);
      }

      // NOAA timestamps are instants: print them in the location's zone. `new Date` is the
      // parse that isUsableObservationMember checked, so formatInTimezone is not used here.
      const { timeZone } = noaaRange;

      // Format the observations
      let output = `# Historical Weather Observations\n\n`;
      output += `- **Period:** ${start_date.split('T')[0]} to ${end_date.split('T')[0]}\n`;
      output += `- **Number of observations:** ${usable.length}\n`;
      output += `- **Data source:** NOAA Real-time API\n`;
      output += `- **Timezone:** ${timeZone}\n\n`;
      if (dropped > 0) {
        output += dropped === 1
          ? `*1 observation in NOAA's answer could not be read and is not shown.*\n\n`
          : `*${dropped} observations in NOAA's answer could not be read and are not shown.*\n\n`;
      }

      if (isFull) {
        const times = usable.map(obs => new Date(obs.properties.timestamp).getTime());
        const at = (ms: number): string => formatNamedDateTimeInZone(new Date(ms), prefs.timeFormat, timeZone);
        output += `**Rows cover:** ${at(Math.min(...times))} to ${at(Math.max(...times))}\n\n`;
        output += rowLimit === 1
          ? `*The limit of 1 observation was reached. The newest is shown, so `
          : `*The limit of ${rowLimit} observations was reached. The newest are shown, so `;
        output += `earlier ones in the range may be missing. To see them, ask for fewer days at a time`;
        output += rowLimit < FormatConstants.maxNoaaObservations
          ? ` or raise \`limit\` (at most ${FormatConstants.maxNoaaObservations} for recent US dates).*\n\n`
          : `.*\n\n`;
      }

      output += `${NOAA_NOT_SHOWN_NOTE}\n\n`;

      for (const obs of usable) {
        const props = obs.properties;
        output += `## ${formatNamedDateTimeInZone(new Date(props.timestamp), prefs.timeFormat, timeZone)}\n`;
        const headingEnd = output.length;

        if (props.temperature?.value != null) {
          output += `- **Temperature:** ${formatTemperatureQV(props.temperature, prefs)}\n`;
        }

        if (hasText(props.textDescription)) {
          output += `- **Conditions:** ${props.textDescription}\n`;
        }

        if (props.windSpeed?.value != null) {
          output += `- **Wind:** ${formatWindSpeedQV(props.windSpeed, prefs)}\n`;
        }

        // `readableObservation` has removed a number that is not finite (1e400); this is the second guard.
        if (props.relativeHumidity?.value != null && Number.isFinite(props.relativeHumidity.value)) {
          output += `- **Humidity:** ${Math.round(props.relativeHumidity.value)}%\n`;
        }

        // Sea-level pressure, as in the Open-Meteo rows; NOAA sends it in pascals. Never
        // `barometricPressure`, which is the altimeter setting. The line names it, because the current
        // conditions print that one.
        if (props.seaLevelPressure?.value != null && Number.isFinite(props.seaLevelPressure.value)) {
          output += `- **Pressure:** ${formatPressureFromPa(props.seaLevelPressure.value, prefs)} (sea level)\n`;
        }

        // The report can hold other values, so the line names the five that this list prints
        if (output.length === headingEnd) {
          output += `- *This report gives no temperature, conditions, wind, humidity or pressure.*\n`;
        }
        output += `\n`;
      }

      // Older rows can have been cut from a full answer, and the note above says so. The end has its own line below.
      // A row outside the range is shown, but it says nothing about the hours that were asked for.
      const [startMs, endMs] = [noaaRange.start.getTime(), noaaRange.end.getTime()];
      const timesToEnd = usable.map(obs => new Date(obs.properties.timestamp).getTime()).filter(ms => ms <= endMs);
      const gaps = findReportGaps(timesToEnd.filter(ms => ms >= startMs), isFull ? undefined : startMs);
      if (gaps.length > 0) {
        const at = (ms: number): string => formatNamedDateTimeInZone(new Date(ms), prefs.timeFormat, timeZone);
        const named = gaps.slice(0, MAX_NAMED_GAPS).map(gap => `${at(gap.fromMs)} to ${at(gap.toMs)}`).join('; ');
        const more = gaps.length > MAX_NAMED_GAPS ? `; and ${gaps.length - MAX_NAMED_GAPS} more` : '';
        output += `**Hours without ${dropped > 0 ? 'readable ' : ''}reports:** ${named}${more}. *The weather of these hours is not known.*\n\n`;
      }

      // NOAA's response gives no indication when the reporting station stopped
      // updating mid-window — the observations simply stop. Find the newest
      // timestamp up to the requested (already-now-capped) end time (the API does
      // not guarantee sort order) and flag a gap against that end. A row after it
      // must not hide one; a row before the start still counts here.
      const newestMs = Math.max(...timesToEnd);
      const gapMinutes = (endMs - newestMs) / (60 * 1000);
      if (timesToEnd.length > 0 && gapMinutes > DisplayThresholds.currentConditions.staleWarningMinutes) {
        output += `*Observations end ${formatNamedDateTimeInZone(new Date(newestMs), prefs.timeFormat, timeZone)}; the reporting station may have gone offline.*\n\n`;
      }

      listsStationReports = true;
      return prependLocationLine({
        content: [
          {
            type: 'text',
            text: output
          }
        ]
      }, resolved);
    } catch (error) {
      // The US bounding boxes overrun the border (Toronto, Vancouver, Windsor
      // all sit inside them), so recent-date points NOAA rejects fall back to
      // the Open-Meteo archive instead of erroring — the same contract as
      // get_current_conditions/get_forecast. NOAA maps the coverage 404 to
      // DataNotFoundError and other 4xx to InvalidLocationError; both are
      // non-retryable "NOAA can't serve this request" failures. Transient
      // failures (RateLimitError, ServiceUnavailableError, network) propagate.
      //
      // An error NOAAService marked (`isNoaaProductFailure`) is a product
      // failure, not a coverage rejection: the point resolved and the
      // observations request failed, or its station list was damaged or empty. It falls back the same way, but its note
      // says NOAA could not provide its observations (G53), and the log line
      // gains `noaaStage: 'product'`; an unmarked error logs exactly what it did.
      if (!(error instanceof DataNotFoundError || error instanceof InvalidLocationError)) {
        throw error;
      }
      const productFailure = isNoaaProductFailure(error);
      logger.warn('NOAA rejected recent-date historical location; falling back to Open-Meteo', {
        ...redactCoordinatesForLogging(latitude, longitude),
        fallback: true,
        ...(productFailure ? { noaaStage: 'product' } : {})
      });
      return fetchFromOpenMeteo(productFailure ? NOAA_OBSERVATIONS_FAILURE_NOTE : NOAA_FALLBACK_NOTE);
    }
  };

  let result: Awaited<ReturnType<typeof main>>;
  try {
    result = await main();
    settleStormZone(archiveRowZone);
  } catch (error) {
    settleStormZone(undefined);
    swissSection?.abandon();
    stationHistories.forEach((history) => history.abandon());
    throw error;
  }
  // Called before the other sections are awaited, so that they do not delay it. Never rejects.
  const swissText = swissSection?.finish(archiveElevationM);
  const historyTexts = stationHistories.map((history) => history.finish(archiveElevationM));
  const section = await stormSection;
  if (section && result.content.length > 0 && result.content[0]?.type === 'text') {
    result.content[0].text += section;
  }
  const observed = await observedSection;
  if (observed && result.content.length > 0 && result.content[0]?.type === 'text') {
    if (listsStationReports) {
      // Above the heading of the reports, so that their source, counts and notes stay with them.
      const { text } = result.content[0];
      const top = formatLocationLine(resolved).length;
      result.content[0].text = `${text.slice(0, top)}${observed.trimStart()}\n\n${text.slice(top)}`;
    } else {
      result.content[0].text += observed;
    }
  }
  // Awaited after them: it can take longer. Both Open-Meteo branches end with a blank
  // line and the section starts with its heading, so nothing goes between them. A
  // Swedish point never has the storm or observed section, which are for US points.
  const swedish = await swedishSection;
  if (swedish && result.content.length > 0 && result.content[0]?.type === 'text') {
    result.content[0].text += swedish;
  }
  // Joined in the same way. The Swedish and Swiss boxes do not overlap.
  const swiss = await swissText;
  if (swiss && result.content.length > 0 && result.content[0]?.type === 'text') {
    result.content[0].text += swiss;
  }
  // Joined in the same way. A place has the section of one country at most.
  for (const historyText of historyTexts) {
    const text = await historyText;
    if (text && result.content.length > 0 && result.content[0]?.type === 'text') {
      result.content[0].text += text;
    }
  }
  // Last, and joined in the same way. No place has this section and one of the others.
  const rain = await rainSection;
  if (rain && result.content.length > 0 && result.content[0]?.type === 'text') {
    result.content[0].text += rain;
  }
  return result;
}
