/**
 * Handler for get_forecast tool
 * Supports both NOAA (US) and Open-Meteo (global) forecast sources
 */

import { AsyncResource } from 'node:async_hooks';
import { DateTime, Info } from 'luxon';
import { NOAAService } from '../services/noaa.js';
import { OpenMeteoService } from '../services/openmeteo.js';
import { NCEIService } from '../services/ncei.js';
import { AcisService } from '../services/acis.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import type { ForecastPeriod, GridpointProperties, GridpointResponse, PointsResponse } from '../types/noaa.js';
import {
  validateForecastDays,
  validateGranularity,
  validateOptionalBoolean,
  validateDetail,
  validateSource,
  FORECAST_SOURCES,
  DetailLevel,
} from '../utils/validation.js';
import { resolveLocationAsync, formatLocationLine, prependCriticalAlertBanner } from '../utils/locationResolver.js';
import { resolveCriticalAlertBanner, carryCriticalAlertBannerOnError } from './criticalAlertBanner.js';
import { resolveSolarSection } from './solarSection.js';
import { DISCUSSION_OFFICE_UNAVAILABLE_LINE, resolveForecastDiscussion } from './forecastDiscussion.js';
import { resolveSpcOutlookLines } from './spcOutlookLine.js';
import { resolveCpcOutlookSection } from './cpcOutlookSection.js';
import { CPC_OUTLOOK_MIN_DAYS } from '../utils/cpcOutlook.js';
import { buildMalaysiaForecastSection, type MalaysiaForecastDeps } from './malaysiaForecastSection.js';
import { buildCityForecastSection, type CityForecastDeps } from './cityForecastSection.js';
import { buildSingaporeForecastSection, type SingaporeForecastDeps } from './singaporeForecastSection.js';
import { resolveNordicNowcast, type NordicNowcastDeps } from './nordicNowcast.js';
import {
  holdsFrostbiteLine,
  noaaDisplayedDates,
  renderThermalStressByDay,
  resolveForecastThermalStress,
  resolveNoaaForecastThermalStress,
} from './forecastThermalStress.js';
import { dailySkyCode } from '../utils/dailySky.js';
import { coldRainDayLine, coldRainHoursNote, coldRainSpreadLine, isRainCode, isRainInTheCold, precipitationTypeLine } from '../utils/precipType.js';
import { renderSnowAndFreezingLevelByDay } from '../utils/snowAndFreezingLevel.js';
import { SNOW_LEVEL_NOTE, snowLevelLine, wetSnowLevelRangesM } from '../utils/snowLevel.js';
import { hourEndingNote, isPrecipitationCode, type HourEndingShown } from '../utils/hourEnding.js';
import { finiteSampleAt } from '../utils/finiteSample.js';
import {
  NO_FORECAST_VALUES_LINE,
  dailyRowHasValue,
  hourlyRowHasValue,
  missingRowsLine,
  rowsThroughLastValue
} from '../utils/forecastRows.js';
import {
  clockChangeLine,
  endsBeforeLocalMidnight,
  hoursAfterLastRow,
  hoursOnPlaceClock,
  hoursOfRequest,
  missingRows,
  sunOnPlaceClock,
  zoneOfAnswer
} from '../utils/answerClock.js';
import { isReadable, offsetLabel } from '../utils/unfinishedDay.js';
import { addCalendarDays, localHourOf, pastMidnightLine } from '../utils/pastDays.js';
import {
  POOR_VISIBILITY_NOTE,
  poorVisibilityLine,
  pressureTrendLines,
} from '../utils/hourlyForecastLines.js';
import type { SpcService } from '../services/spc.js';
import type { CpcService } from '../services/cpc.js';
import type { CpcOutlookService } from '../services/cpcOutlook.js';
import { renderSeasonalOutlook } from './seasonalOutlookSection.js';
import { toolText } from '../utils/toolMention.js';
import { resolveUnitPreferences, UnitArgs } from '../utils/unitPreferences.js';
import { UnitPreferences } from '../config/units.js';
import {
  temperatureLabel,
  windSpeedLabel,
  precipitationLabel,
  noaaUnitsParam,
  formatElevationFromM,
  formatLuxonTime,
  formatTemperatureFromC,
  formatWindFromMps,
  amountNumber,
  formatAmount,
  formatPrecipFromMm,
  formatWetPrecipFromMm,
  precipitationDisplayValue,
} from '../utils/unitFormat.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { type PercentChance, percentChanceOverlapping, lightningLevelsOverlapping, allocatePeriodPrecipitationMm } from '../utils/gridpointSeries.js';
import {
  extractSnowfallForecast,
  extractIceAccumulation,
  formatSnowData,
  hasWinterWeather
} from '../utils/snow.js';
import { clockZoneOfAnswer, formatInTimezone, formatWallClockDateTime, guessTimezoneFromCoords, readableTimezone, zoneNameFromCoords } from '../utils/timezone.js';
import { presentZone } from '../utils/zoneRules.js';
import { renderNormalsSection, composeClimateSection, getDateComponents } from '../utils/normals.js';
import { getRecordsLine } from '../utils/records.js';
import {
  computeDayAstronomy,
  computeSunDay,
  formatSunDay,
  nextMoonQuarters,
  formatAstronomyBlock,
  polarSunLine,
  formatNextQuarters,
} from '../utils/astronomy.js';
import { isInUS } from '../utils/geography.js';
import {
  COMPARISON_MODELS,
  buildModelComparison,
  precipThreshold,
  weatherCodeBucket
} from '../utils/modelComparison.js';
import type {
  ModelComparisonResult,
  DayComparison,
  WeatherCodeBucket,
} from '../utils/modelComparison.js';
import {
  ENSEMBLE_MODEL_LABEL,
  buildEnsembleSpread,
} from '../utils/ensembleSpread.js';
import type {
  EnsembleSpreadResult,
  EnsembleDay,
} from '../utils/ensembleSpread.js';
import {
  DataNotFoundError,
  InvalidLocationError,
  isRetryableError,
  ServiceUnavailableError
} from '../errors/ApiError.js';
import { remainingToolBudgetMs, skippedBackoffMs } from '../utils/toolBudget.js';
import { MetnoService } from '../services/metno.js';
import {
  hasPeriodStart,
  hasPeriodValue,
  hasReadableTemperature,
  hasText,
  isCalendarDate,
  isPeriodObject,
  periodSpanMs,
  selectPeriods,
  withReadableTimes,
  withoutEndedPeriods,
  type PeriodView
} from '../utils/noaaForecastPeriod.js';
import { alertsToolPointer } from '../utils/alertsToolPointer.js';
import { isNoaaEmptyForecast, isNoaaProductFailure, noaaEmptyForecastError } from '../utils/noaaProductFailure.js';
import { noaaWindText } from '../utils/noaaWindText.js';
import { isSignificantGust } from '../utils/gustRule.js';
import { describeMetnoSymbol, type MetnoDailyForecast } from '../utils/metnoParse.js';
import {
  NOWCAST_MODELS,
  bandForQuarter,
  hourlyProbabilities,
  liveQuarterIndices,
  quarterEpochMs,
  QUARTER_MS,
} from '../utils/nowcast.js';
import {
  RADAR_FAILED_ERROR,
  RADAR_FAILED_NOTE,
  RADAR_NO_COVERAGE_TEXT,
  RADAR_UNAVAILABLE_NOTE,
  RADAR_UNAVAILABLE_TEXT,
} from '../utils/metnoNowcast.js';

/** Note shown when an auto-routed NOAA request falls back to Open-Meteo. */
const NOAA_FALLBACK_NOTE =
  '*NOAA does not cover this location; showing Open-Meteo model data instead.*';

/**
 * Note shown when a transient Open-Meteo failure is answered by MET Norway.
 *
 * Same register as `NOAA_FALLBACK_NOTE` above — it names who failed and who
 * answered — and deliberately says "is not responding" rather than "is down":
 * this fires on one request's transient failure, which is not a claim about the
 * service as a whole.
 */
const METNO_FALLBACK_NOTE =
  '*Open-Meteo is not responding; showing MET Norway model data instead.*';

/**
 * Note shown when an auto-routed point NOAA rejects is then answered by MET
 * Norway, because Open-Meteo failed transiently too.
 *
 * One note naming both steps, in the register of the two above, rather than
 * both of them stacked: `NOAA_FALLBACK_NOTE` says Open-Meteo data is shown,
 * which would be false above a met.no render. Says "is not responding" rather
 * than "is down" for the reason `METNO_FALLBACK_NOTE` gives.
 */
const NOAA_REJECT_METNO_FALLBACK_NOTE =
  '*NOAA does not cover this location and Open-Meteo is not responding; showing MET Norway model data instead.*';

/**
 * Note shown when an auto-routed NOAA forecast was still loading when the
 * handoff point was reached, and MET Norway answered first.
 *
 * NOAA covers this point; it did not answer in time. Never "does not cover":
 * that would be false here. Same register as the notes above.
 */
const NOAA_SLOW_METNO_FALLBACK_NOTE =
  '*NOAA did not answer in time; showing MET Norway model data instead.*';

/**
 * Note shown when an auto-routed point resolved at NOAA (`/points` answered)
 * but its forecast request then failed with a 404 or other 4xx, or answered with
 * no usable period, and Open-Meteo answered instead.
 *
 * The point resolved, so NOAA covers it: the coverage note would be a false
 * claim here (G53). Names who failed and who answered, in the register of the
 * notes above. Chosen only when `NOAAService` marked the error as a product
 * failure (`src/utils/noaaProductFailure.ts`).
 */
const NOAA_PRODUCT_FAILURE_NOTE =
  '*NOAA could not provide its forecast for this location; showing Open-Meteo model data instead.*';

/**
 * Note shown when NOAA's forecast failed after the point resolved, as
 * `NOAA_PRODUCT_FAILURE_NOTE`, and MET Norway answered because Open-Meteo
 * failed transiently too.
 *
 * One note naming both steps, for the reason `NOAA_REJECT_METNO_FALLBACK_NOTE`
 * gives; never the coverage claim, for the reason `NOAA_PRODUCT_FAILURE_NOTE`
 * gives.
 */
const NOAA_PRODUCT_FAILURE_METNO_NOTE =
  '*NOAA could not provide its forecast for this location and Open-Meteo is not responding; showing MET Norway model data instead.*';

/**
 * Shown under a forecast that is not NOAA's when `include_severe_weather` is on: silence would
 * read as "no storm risk". It says who did not answer, never that NOAA does not cover the place
 * (G53), and gives no tip to force `source: "noaa"`, which fails in American Samoa.
 */
function severeNotNoaaNote(): string {
  return `*Severe weather chances (\`include_severe_weather\`) come only with the official forecast of the National Weather Service (NWS), and this answer does not use it, so none are shown. That is not an all-clear. ${alertsToolPointer('notNoaaForecast')}*`;
}

/**
 * Stands above the error when NOAA's forecast is empty and no other forecast replaced it. The
 * sections named in `parts` went with the forecast, and their absence must not read as "no risk".
 * The solar section has a sentence of its own: it is Open-Meteo's, not from NWS.
 */
function notShownWithoutNoaaLine(parts: string[], solar: boolean): string {
  const names = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `*There is no NOAA forecast to show, so any NWS ${names} are not shown either.${solar ? ' The solar section, which comes from Open-Meteo, is not shown either.' : ''} That is not an all-clear. ${alertsToolPointer('emptyNoaaForecast')}*`;
}

/**
 * Under a forecast that took the place of NOAA's: `amounts` names what only the NWS forecast gives
 * there, so that its absence does not read as "none". The server has not read the NWS amounts, so the
 * line never says that there are any.
 */
function noNwsAmountsNote(amounts: string): string {
  return `*This forecast is not from the National Weather Service (NWS), so any NWS ${amounts} are missing here. That does not mean that no ice is expected.*`;
}

/** Stands where the astronomy lines end when one of them had to be left out. */
const ASTRONOMY_INCOMPLETE_LINE =
  '*Some moon and twilight lines can be missing, because a date or time in this forecast cannot be read.*\n\n';

/**
 * Astronomy text, or `null` when it cannot be computed. `astronomy-engine` throws a plain string
 * for a date that cannot be read, and only an object can carry the alert banner, so nothing it
 * throws may leave this garnish.
 */
function astronomyText(render: () => string): string | null {
  try {
    return render();
  } catch {
    return null;
  }
}

/**
 * The handoff offset of an `auto` forecast: MET Norway starts this long before
 * the tool budget ends if the primary (NOAA, or Open-Meteo) has not produced
 * its core forecast by then, and runs beside it (`runWithMetnoHandoff`). The
 * primary is never cut: both run on the dispatch's budget and the first core
 * forecast wins (design §2, plan-forecast-metno-hedged-handoff).
 *
 * Evidence. One uncached met.no request to `/complete` (the endpoint
 * `METNO_FORECAST_URL` names), with no If-Modified-Since, measured 2026-12-02
 * from the workstation at 6 points: 0.37-0.51 s and 4.7-5.9 KB on the wire
 * with gzip (axios's default); 0.60 s and 63-89 KB decoded with identity. The
 * handoff timer does not wait on any retry sleep, so met.no always starts with
 * this whole slice left, over 13x the slowest measured request.
 *
 * Revisit when a logged `fell back to MET Norway` still fails at the deadline.
 */
export const METNO_BUDGET_RESERVE_MS = 8_000;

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
 * How many days an Open-Meteo answer covers, for its header. The days requested,
 * unless the service dropped ended days from a stored body: then the days left.
 * A body that is short for another reason keeps the days requested.
 */
function shownDayCount(pastDaysDropped: number | undefined, daysLeft: number | undefined, days: number): number {
  return pastDaysDropped && daysLeft !== undefined ? Math.min(daysLeft, days) : days;
}

interface ForecastArgs extends UnitArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  days?: number;
  granularity?: 'daily' | 'hourly' | 'minutely' | 'seasonal';
  include_precipitation_probability?: boolean;
  include_severe_weather?: boolean;
  include_normals?: boolean;
  include_astronomy?: boolean;
  include_discussion?: boolean;
  include_solar?: boolean;
  compare_models?: boolean;
  ensemble_spread?: boolean;
  source?: 'auto' | 'noaa' | 'openmeteo';
  detail?: DetailLevel;
}

/**
 * Cap the number of hourly forecast entries by verbosity level.
 * Hourly forecasts can emit up to days*24 entries (384 at 16 days), which is
 * expensive for assistant contexts. Unless the user asks for detail="full",
 * cap to a short horizon. On Open-Meteo the daily view still covers the full
 * requested range; on NOAA it does not — NOAA's own daily and hourly horizons
 * are shorter than `days` can ask for, and formatNOAAForecast discloses that
 * from the response rather than relying on this cap note.
 *
 * @param detail - Requested verbosity
 * @param days - Number of forecast days requested
 * @returns Maximum hourly entries to emit
 */
function hourlyEntryCap(detail: DetailLevel, days: number): number {
  const maxHours = days * 24;
  if (detail === 'full') return maxHours;
  if (detail === 'summary') return Math.min(24, maxHours);
  return Math.min(48, maxHours); // standard default
}

/** The severe weather section looks this far ahead. */
const SEVERE_WINDOW_MS = 48 * 3_600_000;

/**
 * Highest chance in one series among gridpoint intervals overlapping the next 48 h
 * (the interval in progress counts; the module owns the bound and the warns).
 * A `null` percent means NWS gives no usable chance in the window: no value, or only
 * values that cannot be right. It is not 0: NWS sends the wind gust and tropical series
 * with an empty list. `atLeast` marks a chance that can be higher (see the reader).
 */
function getMaxProbabilityFromSeries(
  properties: GridpointProperties,
  key: Exclude<(typeof SEVERE_SERIES_KEYS)[number], 'lightningActivityLevel'>
): PercentChance {
  const nowMs = Date.now();
  return percentChanceOverlapping(properties[key], key, nowMs, nowMs + SEVERE_WINDOW_MS);
}

/**
 * The NWS definitions of lightning activity levels 2 to 5, in NWS's words. Level 1
 * means no thunderstorms and prints no line. Level 6 is dry lightning, on its own line.
 */
const LIGHTNING_LEVEL_WORDS: Readonly<Record<number, string>> = {
  2: 'Isolated thunderstorms',
  3: 'Scattered thunderstorms',
  4: 'Thunderstorms common',
  5: 'Numerous thunderstorms',
};

/**
 * Every gridpoint series formatSevereWeather reads. Keep in step with it.
 */
const SEVERE_SERIES_KEYS = [
  'probabilityOfThunder',
  'potentialOf60mphWindGusts',
  'potentialOf50mphWindGusts',
  'potentialOf40mphWindGusts',
  'potentialOf30mphWindGusts',
  'probabilityOfTropicalStormWinds',
  'probabilityOfHurricaneWinds',
  'lightningActivityLevel'
] as const satisfies ReadonlyArray<keyof GridpointProperties>;

/**
 * True when a severe series is present with `values` that is not an array.
 * The shared reader reads that as no data; the severe section treats it as a
 * failed read, so it keeps its unavailable note (codex-B1). Absent, null and
 * empty-array values stay "no data".
 */
function hasMalformedSevereSeries(properties: GridpointProperties): boolean {
  return SEVERE_SERIES_KEYS.some((key) => {
    const series: unknown = properties[key];
    if (typeof series !== 'object' || series === null) {
      return false;
    }
    const values = (series as { values?: unknown }).values;
    return values !== undefined && values !== null && !Array.isArray(values);
  });
}

/** One chance as printed. */
function chanceText({ percent, atLeast }: PercentChance): string {
  return `${atLeast ? 'at least ' : ''}${percent}% chance`;
}

/**
 * A sure 30+ mph gust chance up to this many percent is named in the note when it would be
 * the only line. It decides only the form, never whether the number is shown.
 */
const LOW_MODERATE_GUST_PERCENT = 20;

/**
 * The limit of a wind tier. NWS defines the tiers in mph, so that number always prints; the
 * caller's wind unit follows it when it is another one.
 */
function windTierLimit(tier: { readonly low: number; readonly high?: number }, prefs: UnitPreferences): string {
  const { low, high } = tier;
  const mph = high === undefined ? `${low}+ mph` : `${low}-${high} mph`;
  const { text, convertedFrom } = noaaWindText(high === undefined ? `${low} mph` : `${low} to ${high} mph`, prefs);
  if (convertedFrom === null) {
    return mph;
  }
  return `${mph}, ${high === undefined ? text.replace(' ', '+ ') : text}`;
}

/** The chance with its article: "an 8% chance", "a 20% chance". For chances of 20 % or less. */
function chanceWithArticle(chance: PercentChance): string {
  const article = [8, 11, 18].includes(Math.trunc(chance.percent ?? 0)) ? 'an' : 'a';
  return `${article} ${chanceText(chance)}`;
}

/**
 * Format severe weather probabilities for display. Every chance above 0 is shown, sure or a
 * lower bound: a 1% chance of a rare wind must not hide a likely weaker one. A chance that NWS
 * does not give, or that cannot be right, is named as unknown, and an answer with no line to
 * show says so: silence would read as "no risk".
 */
function formatSevereWeather(properties: GridpointProperties, prefs: UnitPreferences): string {
  const lines: string[] = [];

  // Thunder probability
  const thunder = getMaxProbabilityFromSeries(properties, 'probabilityOfThunder');
  const thunderProb = thunder.percent ?? 0;
  if (thunderProb > 0) {
    const emoji = thunderProb > 50 ? '🌩️' : thunderProb > 20 || thunder.atLeast ? '⚡' : '🌤️';
    lines.push(`${emoji} **Thunderstorms:** ${chanceText(thunder)}`);
  }

  // Wind gust and tropical wind probabilities, strongest first, one line for each tier with
  // a chance above 0. No tier is chosen over another.
  const gust60 = getMaxProbabilityFromSeries(properties, 'potentialOf60mphWindGusts');
  const gust50 = getMaxProbabilityFromSeries(properties, 'potentialOf50mphWindGusts');
  const gust40 = getMaxProbabilityFromSeries(properties, 'potentialOf40mphWindGusts');
  const gust30 = getMaxProbabilityFromSeries(properties, 'potentialOf30mphWindGusts');
  const tropicalStorm = getMaxProbabilityFromSeries(properties, 'probabilityOfTropicalStormWinds');
  const hurricane = getMaxProbabilityFromSeries(properties, 'probabilityOfHurricaneWinds');

  const windTiers = [
    ['💨', 'Very High Wind Gusts', { low: 60 }, gust60],
    ['💨', 'High Wind Gusts', { low: 50 }, gust50],
    ['💨', 'Strong Wind Gusts', { low: 40 }, gust40],
    ['💨', 'Moderate Wind Gusts', { low: 30 }, gust30],
    ['🌀', 'Hurricane-Force Winds', { low: 74 }, hurricane],
    ['🌀', 'Tropical Storm Winds', { low: 39, high: 73 }, tropicalStorm],
  ] as const;
  for (const [emoji, name, tier, chance] of windTiers) {
    if (chance.percent !== null && chance.percent > 0) {
      lines.push(`${emoji} **${name} (${windTierLimit(tier, prefs)}):** ${chanceText(chance)}`);
    }
  }

  // Lightning activity, in NWS's words.
  const nowMs = Date.now();
  const lightning = lightningLevelsOverlapping(properties.lightningActivityLevel, nowMs, nowMs + SEVERE_WINDOW_MS);
  const levelWords = lightning.highest === null ? undefined : LIGHTNING_LEVEL_WORDS[lightning.highest];
  if (levelWords !== undefined) {
    lines.push(`⚡ **Lightning Activity:** ${levelWords} (NWS level ${lightning.highest} of 6)`);
  }
  if (lightning.dry) {
    lines.push('⚡ **Dry Lightning:** Scattered thunderstorms without the rain (NWS level 6 of 6)');
  }

  // Name each chance with no usable value in the window. The lightning level is not a
  // chance: a missing one is not named, and an unreadable one gets its own sentence.
  const gustTiers = [['30+', gust30], ['40+', gust40], ['50+', gust50], ['60+', gust60]] as const;
  const missingTiers = gustTiers.filter(([, chance]) => chance.percent === null).map(([tier]) => tier);
  const missing: string[] = [];
  if (thunder.percent === null) {
    missing.push('thunderstorms');
  }
  if (missingTiers.length === gustTiers.length) {
    missing.push('wind gusts');
  } else if (missingTiers.length > 0) {
    missing.push(`wind gusts of ${missingTiers.join(', ')} mph`);
  }
  if (tropicalStorm.percent === null) {
    missing.push('tropical storm winds');
  }
  if (hurricane.percent === null) {
    missing.push('hurricane-force winds');
  }
  const unknownChances = missing.length > 0
    ? `NWS gives no usable probability here for: ${missing.join('; ')}. That means unknown, not zero. `
    : '';
  const lowerBound = [thunder, gust30, gust40, gust50, gust60, tropicalStorm, hurricane].some(({ atLeast }) => atLeast)
    ? 'Where it says "at least", one or more NWS values could not be read, so the chance can be higher. '
    : '';
  const unreadableLevel = lightning.unreadable
    ? 'At least one NWS lightning activity level could not be read. '
    : '';
  const unknown = unknownChances + lowerBound + unreadableLevel;
  const pointer = `See the wind in the forecast above, and ${alertsToolPointer('severeWeather')}`;

  // A chance above 0 always has a line, so with one line and a 30+ mph chance, that line is its own.
  const onlyLowGust = lines.length === 1 && !gust30.atLeast
    && gust30.percent !== null && gust30.percent > 0 && gust30.percent <= LOW_MODERATE_GUST_PERCENT;
  if (lines.length === 0 || onlyLowGust) {
    const except = onlyLowGust
      ? `, except ${chanceWithArticle(gust30)} of wind gusts of ${windTierLimit({ low: 30 }, prefs)}`
      : '';
    return `*Note: No severe weather probability to show for the next 48 hours${except}. This is not an all-clear. ${unknown}${pointer}*\n`;
  }

  // An empty line between two lines, or Markdown joins them into one paragraph.
  let output = '\n## ⚠️ Severe Weather Probabilities (Next 48 Hours)\n\n';
  output += lines.map((line) => `${line}\n`).join('\n');

  if (unknown !== '') {
    output += `\n*${unknown}${pointer}*\n`;
  }

  output += `\n*Note: These are probabilistic forecasts and may change. Always monitor local weather alerts for official warnings.*\n`;

  return output;
}

/**
 * Every `get_forecast` parameter that `granularity: "seasonal"` cannot honour, in schema order,
 * with its schema default. Exempt: the location keys, the unit keys, `granularity` and `source`.
 * "Set" means "differs from the default" (A1): a client that echoes `days: 7` is not refused.
 * `detail` has no schema default; its value here is `validateDetail`'s own default.
 * Exported for the drift lock against `TOOL_DEFINITIONS` (plan-seasonal-outlook GD6).
 */
export const SEASONAL_CONFLICTS: ReadonlyArray<{ readonly name: string; readonly default: number | boolean | string }> = [
  { name: 'days', default: 7 },
  { name: 'include_precipitation_probability', default: true },
  { name: 'include_severe_weather', default: false },
  { name: 'include_normals', default: false },
  { name: 'include_astronomy', default: false },
  { name: 'include_discussion', default: false },
  { name: 'include_solar', default: false },
  { name: 'compare_models', default: false },
  { name: 'ensemble_spread', default: false },
  { name: 'detail', default: 'standard' },
];

/** The validated value of one `SEASONAL_CONFLICTS` parameter, read through its own validator. */
function seasonalConflictValue(args: unknown, name: string, fallback: number | boolean | string): unknown {
  if (name === 'days') {
    return validateForecastDays(args);
  }
  if (name === 'detail') {
    return validateDetail((args as Record<string, unknown> | undefined)?.detail);
  }
  return validateOptionalBoolean((args as Record<string, unknown> | undefined)?.[name], name, fallback as boolean);
}

/**
 * The seasonal guards, run before the location is resolved, so a refused request makes no
 * request at all, the geocoder included (triage codex-R1). Only the values they read are
 * validated here; the existing guards and validators below keep their place.
 *
 * `compare_models` and `ensemble_spread` are refused here too, with the existing guards' own
 * texts in the existing order, so their messages keep precedence (diff review copilot-F1).
 */
function assertSeasonalRequestValid(args: unknown): void {
  const raw = args as ForecastArgs | undefined;
  if (raw?.granularity !== 'seasonal') {
    return;
  }
  const compareModels = validateOptionalBoolean(raw.compare_models, 'compare_models', false);
  const ensembleSpread = validateOptionalBoolean(raw.ensemble_spread, 'ensemble_spread', false);
  if (compareModels && ensembleSpread) {
    throw new Error('ensemble_spread and compare_models are mutually exclusive; request one view at a time');
  }
  if (compareModels) {
    throw new Error('compare_models requires daily granularity');
  }
  if (ensembleSpread) {
    throw new Error('ensemble_spread requires daily granularity');
  }
  if (raw.source === 'noaa') {
    throw new Error('granularity "seasonal" uses ECMWF SEAS5 seasonal model data from Open-Meteo; use source "auto" or "openmeteo"');
  }
  for (const conflict of SEASONAL_CONFLICTS) {
    if (seasonalConflictValue(args, conflict.name, conflict.default) !== conflict.default) {
      throw new Error(
        `granularity "seasonal" returns monthly anomalies for the next several months and cannot be combined with ${conflict.name}; omit ${conflict.name}`
      );
    }
  }
}

export async function handleGetForecast(
  args: unknown,
  noaaService: NOAAService,
  openMeteoService: OpenMeteoService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  nceiService?: NCEIService,
  acisService?: AcisService,
  criticalAlertBanner?: boolean,
  // Trailing and optional, so all 38 pre-existing call sites across `src/` and
  // `tests/` pass `undefined` and compile unedited. Reordering to put it
  // somewhere more natural would break every one of them.
  //
  // **A caller that forwards a shortened argument list does not get this for
  // free.** `handleGetWeatherSummary` calls this function without
  // `acisService` and `criticalAlertBanner`, so it has to
  // pass `undefined, undefined, metnoService` to reach this slot — appending
  // one argument there would bind the service to `acisService`.
  metnoService?: MetnoService,
  // Tenth and trailing. Only the `get_forecast` dispatch passes it; the summary
  // passes `undefined`, so the SPC line never reaches it (G93).
  spcService?: SpcService,
  // Eleventh and trailing, for the same reason: only the `get_forecast` dispatch
  // passes `true`, so the summary never renders the per-day thermal-stress lines.
  thermalStress?: boolean,
  // Twelfth and trailing (G93): only the `get_forecast` dispatch passes it, so the
  // summary never fetches the CPC page. Without it the seasonal section has no ENSO line.
  cpcService?: CpcService,
  // Thirteenth and trailing (G93): the `get_forecast` dispatch passes `true`, the summary
  // `'amountsOnly'`, so the snow level and the wait for a forecast that prints nothing never reach it.
  periodPrecipitation?: PeriodPrecipitation,
  // Fourteenth and trailing (G93): only the `get_forecast` dispatch passes it; the
  // summary passes `undefined`, so the CPC 6-10 / 8-14 day outlook never reaches it.
  cpcOutlookService?: CpcOutlookService,
  // Fifteenth and trailing (G93): only the `get_forecast` dispatch passes it; the
  // summary passes `undefined`, so the MET Malaysia district forecast never reaches it.
  malaysiaForecast?: MalaysiaForecastDeps,
  // Sixteenth and trailing (G93): only the `get_forecast` dispatch passes it; the summary
  // passes `undefined`, so the Environment Canada city forecast never reaches it.
  cityForecast?: CityForecastDeps,
  // Seventeenth and trailing (G93): only the summary passes `true`. Its forecast starts beside the other
  // sections, so a NOAA timeout (at 30 s, or a connection that never opens) comes before the handoff point.
  // In a row, the forecast was still waiting there, and the handoff timer started MET Norway (G202).
  noaaTimeoutHandsOff?: boolean,
  // Eighteenth and trailing (G93): only the `get_forecast` dispatch passes it; the summary
  // stops at the seventeenth, so NEA's two-hour forecast never reaches it.
  singaporeForecast?: SingaporeForecastDeps,
  // Nineteenth and trailing (G93): only the `get_forecast` dispatch passes it; the summary has no
  // `minutely` view. Without it a minutely answer is the Open-Meteo one everywhere.
  nordicNowcast?: NordicNowcastDeps
): Promise<{ content: Array<{ type: string; text: string }> }> {
  // An unknown `source` is refused first, before the seasonal guards and before any
  // request, the location lookup included.
  const validatedSource = validateSource((args as ForecastArgs | undefined)?.source, FORECAST_SOURCES, 'get_forecast');

  // Seasonal refusals throw before any request, the location lookup included.
  assertSeasonalRequestValid(args);

  // Resolve location from coordinates, a saved location name, or a geocoded city name
  const resolved = await resolveLocationAsync(args as ForecastArgs, locationStore, geocodingService);
  const { latitude, longitude } = resolved;
  const days = validateForecastDays(args);
  const granularity = validateGranularity((args as ForecastArgs)?.granularity);
  const include_precipitation_probability = validateOptionalBoolean(
    (args as ForecastArgs)?.include_precipitation_probability,
    'include_precipitation_probability',
    true
  );
  const include_severe_weather = validateOptionalBoolean(
    (args as ForecastArgs)?.include_severe_weather,
    'include_severe_weather',
    false
  );
  const include_normals = validateOptionalBoolean(
    (args as ForecastArgs)?.include_normals,
    'include_normals',
    false
  );
  // Moon phase, moonrise/set, and twilight blocks (daily granularity only,
  // like include_normals — silently ignored for hourly forecasts)
  const include_astronomy = validateOptionalBoolean(
    (args as ForecastArgs)?.include_astronomy,
    'include_astronomy',
    false
  );
  // Multi-model agreement view (D1). Unlike include_astronomy/include_normals,
  // this is not garnish — it replaces the forecast product entirely, so its
  // parameter conflicts are errors rather than silent no-ops (see below).
  const compare_models = validateOptionalBoolean(
    (args as ForecastArgs)?.compare_models,
    'compare_models',
    false
  );
  // Single-model member spread (D1). Like compare_models — and unlike the
  // include_* garnish flags — this replaces the forecast product entirely,
  // so its parameter conflicts are errors rather than silent no-ops.
  const ensemble_spread = validateOptionalBoolean(
    (args as ForecastArgs)?.ensemble_spread,
    'ensemble_spread',
    false
  );
  // The local NWS office's latest AFD and HWO, verbatim. Garnish, decided by
  // place rather than source: it renders on every forecast path.
  const include_discussion = validateOptionalBoolean(
    (args as ForecastArgs)?.include_discussion,
    'include_discussion',
    false
  );
  // Daily solar irradiation (Open-Meteo), on request, on every standard forecast path.
  const include_solar = validateOptionalBoolean(
    (args as ForecastArgs)?.include_solar,
    'include_solar',
    false
  );
  // Output verbosity: caps hourly output unless detail="full" (see hourlyEntryCap)
  const detail = validateDetail((args as ForecastArgs)?.detail);

  // Resolve unit preferences (per-call params over the server default)
  const prefs = resolveUnitPreferences(args as ForecastArgs);

  // Get source preference or auto-detect
  const requestedSource = validatedSource ?? 'auto';

  // Comparison interactions, thrown before any service call (D1). Silently
  // returning a plain forecast to someone who asked "do the models agree?"
  // would be dishonest, so these conflicts fail loudly instead of degrading.
  // The two spread views answer different questions — "do the models agree?"
  // versus "how confident is this one model?" — from different endpoints, and
  // neither is a superset of the other, so asking for both is a request we
  // cannot honour rather than one we should silently pick a winner for (D1).
  if (compare_models && ensemble_spread) {
    throw new Error('ensemble_spread and compare_models are mutually exclusive; request one view at a time');
  }

  if (compare_models) {
    if (granularity !== 'daily') {
      throw new Error('compare_models requires daily granularity');
    }
    if (requestedSource === 'noaa') {
      throw new Error('compare_models uses Open-Meteo model data; use source "auto" or "openmeteo"');
    }
  }

  // Same posture as the comparison guards above: silently returning a plain
  // forecast to someone who asked how certain the forecast is would be
  // dishonest, so these conflicts fail loudly instead of degrading (D1).
  if (ensemble_spread) {
    if (granularity !== 'daily') {
      throw new Error('ensemble_spread requires daily granularity');
    }
    if (requestedSource === 'noaa') {
      throw new Error('ensemble_spread uses Open-Meteo ensemble data; use source "auto" or "openmeteo"');
    }
  }

  // The nowcast is Open-Meteo model data (HRRR / ICON-D2) or, in the Nordic
  // countries on `auto`, MET Norway's radar nowcast; NOAA publishes no
  // quarter-hour product. Forcing NOAA is a
  // request we cannot honour, so it fails loudly rather than silently
  // answering a different question, the same posture as the guards above.
  if (granularity === 'minutely' && requestedSource === 'noaa') {
    throw new Error('granularity "minutely" uses Open-Meteo 15-minute model data; use source "auto" or "openmeteo"');
  }

  // The solar section is daily totals beside a standard forecast; the views below answer
  // other questions, so the combination fails before any request rather than degrading.
  if (include_solar) {
    if (granularity === 'minutely') {
      throw new Error('include_solar gives daily totals and cannot be combined with granularity "minutely"; use "daily" or "hourly"');
    }
    if (compare_models) {
      throw new Error('include_solar cannot be combined with compare_models; request the solar section with the standard forecast');
    }
    if (ensemble_spread) {
      throw new Error('include_solar cannot be combined with ensemble_spread; request the solar section with the standard forecast');
    }
  }

  // BLOCKER-1 (diff review): a life-threatening warning must not be suppressed
  // by a weather failure. Started here rather than awaited — every validation
  // guard above has already run, so an invalid request still throws before any
  // request is made, and the alert fetch now overlaps the forecast fetch
  // instead of serialising ahead of it. `resolveCriticalAlertBanner` never
  // rejects (it is silent-omit by construction), so this promise is safe to
  // leave in flight across the forecast's own error paths.
  const bannerPromise = criticalAlertBanner
    ? resolveCriticalAlertBanner(
        noaaService,
        resolved,
        guessTimezoneFromCoords(latitude, longitude),
        prefs.timeFormat
      )
    : undefined;

  let useNOAA: boolean;

  if (requestedSource === 'auto') {
    // Auto-detect based on location (US = NOAA, elsewhere = Open-Meteo)
    useNOAA = isInUS(latitude, longitude);
  } else {
    useNOAA = requestedSource === 'noaa';
  }

  // The forecast discussion starts here, beside the banner, and never rejects.
  // On the NOAA primary path the forecast and the discussion share one `/points`
  // request with the forecast's own retry contract (plan-review codex-R2): two
  // concurrent cold calls would each miss the cache. Every other path leaves the
  // discussion to make its own garnish request.
  const noaaPrimary = useNOAA && granularity !== 'minutely' && !ensemble_spread && !compare_models;
  // The forecast's own `/points` request, on the dispatch's budget; the NOAA
  // attempt awaits it. The settled flags let a MET Norway handoff win skip a
  // discussion still waiting on it (triage codex-R2).
  const sharedPointsPromise =
    include_discussion && noaaPrimary ? noaaService.getPointData(latitude, longitude) : undefined;
  let sharedPointsSettled = false;
  sharedPointsPromise?.then(
    () => { sharedPointsSettled = true; },
    () => { sharedPointsSettled = true; }
  );
  const discussionPromise = include_discussion
    ? resolveForecastDiscussion(noaaService, resolved, latitude, longitude, prefs, sharedPointsPromise)
    : undefined;
  let discussionSettled = false;
  void discussionPromise?.then(() => { discussionSettled = true; });

  // The SPC convective outlook line: positive-assertion-only, never rejects.
  // Only days whose window overlaps the requested range qualify: the next 2 h
  // for the nowcast, else from now to the end of the last requested local day.
  // Seasonal has no day range, so it gets no SPC line.
  let spcPromise: Promise<string> | undefined;
  if (spcService && granularity !== 'seasonal') {
    const spcZone = guessTimezoneFromCoords(latitude, longitude);
    const nowMs = Date.now();
    const rangeEndMs =
      granularity === 'minutely'
        ? nowMs + 2 * 60 * 60 * 1000
        : DateTime.fromMillis(nowMs, { zone: spcZone }).startOf('day').plus({ days }).toMillis();
    spcPromise = resolveSpcOutlookLines(
      spcService,
      latitude,
      longitude,
      spcZone,
      prefs.timeFormat,
      nowMs,
      rangeEndMs,
      resolved.country_code
    );
  }

  // The CPC 6-10 and 8-14 day outlook section: garnish, never rejects. Daily and hourly
  // only, and only when the range reaches the 6-10 day window. Not minutely, seasonal,
  // compare_models or ensemble_spread (each a different answer shape).
  const cpcOutlookPromise =
    cpcOutlookService &&
    (granularity === 'daily' || granularity === 'hourly') &&
    !compare_models &&
    !ensemble_spread &&
    days >= CPC_OUTLOOK_MIN_DAYS
      ? resolveCpcOutlookSection(cpcOutlookService, latitude, longitude, resolved.country_code, Date.now())
      : undefined;

  // Requested garnish, never rejects; started after every guard so it overlaps the forecast.
  const solarPromise = include_solar
    ? resolveSolarSection(openMeteoService, latitude, longitude, days)
    : undefined;

  // The MET Malaysia district forecast: garnish, never rejects, so it is safe to leave in flight
  // when the forecast fails. Daily only: it is a day table, and the other views answer other
  // questions. Not on a forced `noaa`, which can only refuse a Malaysian point.
  const malaysiaPromise =
    malaysiaForecast &&
    granularity === 'daily' &&
    !compare_models &&
    !ensemble_spread &&
    requestedSource !== 'noaa'
      ? buildMalaysiaForecastSection(malaysiaForecast, latitude, longitude, resolved.country_code, days, prefs)
      : undefined;

  // The Environment Canada city forecast: garnish, never rejects, under the same conditions. It
  // starts before the provider is known (G270); a NOAA answer never waits for it or shows it.
  const cityForecastPromise =
    cityForecast &&
    granularity === 'daily' &&
    !compare_models &&
    !ensemble_spread &&
    requestedSource !== 'noaa'
      ? buildCityForecastSection(cityForecast, latitude, longitude, resolved.country_code, days, prefs)
      : undefined;

  // NEA's two-hour forecast for Singapore: garnish, never rejects. It is about the next hours, so
  // unlike its two siblings it also stands on the hourly and minutely views.
  const singaporeForecastPromise =
    singaporeForecast &&
    granularity !== 'seasonal' &&
    !compare_models &&
    !ensemble_spread &&
    requestedSource !== 'noaa'
      ? buildSingaporeForecastSection(singaporeForecast, latitude, longitude, resolved.country_code, prefs)
      : undefined;

  // Use NOAA for US locations or if explicitly requested
  let result: { content: Array<{ type: string; text: string }> };
  // True when MET Norway, handed the forecast at the handoff point, answered first.
  let metnoHandoffWon = false;
  // Who answered after NOAA's forecast failed for a point that NOAA covers. Never set after a coverage refusal.
  let productFallback: 'openmeteo' | 'metno' | undefined;
  // The NWS amounts to name as missing, when another source answered in place of NOAA's forecast.
  let missingNwsAmounts: 'ice amounts' | 'snow and ice amounts' | undefined;
  // True when the forecast served is NOAA's own, not Open-Meteo's or MET Norway's.
  let noaaAnswered = false;
  // True when NOAA answered with a forecast that holds no usable period.
  let noaaForecastEmpty = false;
  try {
    if (granularity === 'seasonal') {
      // Seasonal short-circuits routing: ECMWF SEAS5 via Open-Meteo at every point, US
      // included, so NOAA is never called and there is no met.no fallback. First arm, ahead
      // of `useNOAA`. A failure reaches the outer catch, which carries the banner onto it.
      result = await renderSeasonalOutlook(
        openMeteoService, cpcService, latitude, longitude, prefs, resolved.country_code, bannerPromise
      );
    } else if (granularity === 'minutely') {
      // The nowcast short-circuits routing: it is Open-Meteo model data at
      // every point, US included, so NOAA is never called. In the Nordic
      // countries, on `auto`, MET Norway's radar nowcast is asked first and
      // answers alone where it works. It sits outside the Open-Meteo arm's
      // met.no fallback by construction — that one is an hourly forecast, and
      // falling back to it would answer a different question. A failure still
      // reaches the outer catch, which carries the banner onto it. With the
      // seasonal arm above it, `granularity` narrows to daily | hourly for
      // every renderer below.
      result = await answerMinutely(
        openMeteoService,
        latitude,
        longitude,
        include_precipitation_probability,
        prefs,
        // A forced source never changes authority, so `openmeteo` never asks the radar.
        requestedSource === 'auto' ? nordicNowcast : undefined,
        resolved.country_code,
        // Everything this answer waits for below. None of them rejects.
        Promise.all([spcPromise, singaporeForecastPromise, discussionPromise, bannerPromise])
      );
    } else if (ensemble_spread) {
      // The spread short-circuits routing exactly as the comparison does (D2):
      // NOAA is never called, so none of the auto-fallback logic below applies.
      // US points still get a spread, with the NWS-not-the-model-shown
      // disclosure in the footer.
      result = await formatEnsembleSpreadForecast(
        openMeteoService,
        latitude,
        longitude,
        days,
        prefs,
        detail
      );
    } else if (compare_models) {
      // The comparison short-circuits routing entirely (D2): NOAA is never
      // called, so none of the auto-fallback logic below applies — there is
      // nothing to fall back from. US points still get a comparison, with the
      // NWS-not-compared disclosure in the footer.
      result = await formatModelComparisonForecast(
        openMeteoService,
        latitude,
        longitude,
        days,
        include_precipitation_probability,
        prefs,
        detail
      );
    } else if (useNOAA) {
      // Set where the reject guard below goes on to Open-Meteo.
      let noaaRefused = false;
      // On `auto` with met.no wired, MET Norway is handed the forecast at the
      // handoff point while this chain keeps running; the first core forecast
      // wins (design §2, `runWithMetnoHandoff`). Before that point every guard
      // below keeps its contract.
      const outcome = await runAutoForecastChain({
        requestedSource,
        metnoService,
        latitude,
        longitude,
        days,
        granularity,
        include_precipitation_probability,
        prefs,
        noaaTimeoutHandsOff
      }, 'noaa', async handoff => {
        try {
          return await formatNOAAForecast(
            noaaService,
            openMeteoService,
            nceiService,
            latitude,
            longitude,
            days,
            granularity,
            include_precipitation_probability,
            include_severe_weather,
            include_normals,
            include_astronomy,
            prefs,
            detail,
            acisService,
            sharedPointsPromise,
            thermalStress,
            handoff?.markCore,
            periodPrecipitation,
            resolved.country_code
          );
        } catch (error) {
          // The US bounding boxes overrun the border (Toronto, Vancouver, Windsor
          // all sit inside them), so auto-routed points NOAA rejects fall back to
          // Open-Meteo instead of erroring. NOAA maps the coverage 404 ("Unable to
          // provide data for requested point") to DataNotFoundError and other 4xx
          // to InvalidLocationError — both are non-retryable "NOAA can't serve
          // this request" failures, so both fall back. Transient failures
          // (RateLimitError, ServiceUnavailableError, network) still propagate,
          // and explicit source="noaa" keeps its error contract.
          //
          // An error NOAAService marked (`isNoaaProductFailure`) is a product
          // failure, not a coverage rejection: `/points` resolved and the
          // forecast request after it failed with a 404 or other 4xx, or came
          // back with no usable period. It falls back the same way, under the
          // same gate, but its note says NOAA could not provide its forecast —
          // the point resolved, so the coverage note would be false (G53). The
          // log line keeps its text and gains `noaaStage: 'product'`; an
          // unmarked error logs exactly what it did.
          noaaForecastEmpty = isNoaaEmptyForecast(error);
          if (
            requestedSource !== 'auto' ||
            !(error instanceof DataNotFoundError || error instanceof InvalidLocationError)
          ) {
            throw error;
          }
          noaaRefused = true;
          const productFailure = isNoaaProductFailure(error);
          if (handoff) {
            handoff.stage = productFailure ? 'noaa-product' : 'noaa-reject';
          }
          logger.warn('NOAA rejected auto-routed location; falling back to Open-Meteo', {
            ...redactCoordinatesForLogging(latitude, longitude),
            fallback: true,
            ...(productFailure ? { noaaStage: 'product' } : {})
          });
          // The same guarded call as the Open-Meteo arm below, so a transient
          // Open-Meteo failure here reaches MET Norway too. One note, naming
          // whoever actually served: `NOAA_FALLBACK_NOTE` says Open-Meteo data is
          // shown, which would be false above a met.no render.
          const served = await openMeteoWithMetnoFallback({
            openMeteoService,
            nceiService,
            latitude,
            longitude,
            days,
            granularity,
            include_precipitation_probability,
            include_normals,
            include_astronomy,
            prefs,
            detail,
            acisService,
            countryCode: resolved.country_code,
            thermalStress,
            metnoService,
            requestedSource,
            handoff
          });
          const fallbackResult = served.result;
          if (productFailure) {
            productFallback = served.servedBy;
          }
          const note = productFailure
            ? (served.servedBy === 'metno' ? NOAA_PRODUCT_FAILURE_METNO_NOTE : NOAA_PRODUCT_FAILURE_NOTE)
            : (served.servedBy === 'metno' ? NOAA_REJECT_METNO_FALLBACK_NOTE : NOAA_FALLBACK_NOTE);
          if (
            fallbackResult.content.length > 0 &&
            fallbackResult.content[0]?.type === 'text' &&
            fallbackResult.content[0].text
          ) {
            fallbackResult.content[0].text = insertNoteAfterHeading(fallbackResult.content[0].text, note);
          }
          return fallbackResult;
        }
      });
      result = outcome.result;
      metnoHandoffWon = outcome.metnoStage !== undefined;
      noaaAnswered = !noaaRefused && !metnoHandoffWon;
      // Chosen here, once. After a handoff win the NOAA chain can still end and set `productFallback`,
      // so nothing below reads it again.
      if (metnoHandoffWon) {
        if (outcome.metnoStage === 'noaa' || outcome.metnoStage === 'noaa-product') {
          missingNwsAmounts = 'snow and ice amounts';
        }
      } else if (productFallback !== undefined) {
        // Only the daily table of Open-Meteo prints snowfall amounts.
        missingNwsAmounts =
          productFallback === 'openmeteo' && granularity === 'daily' ? 'ice amounts' : 'snow and ice amounts';
      }
    } else {
      // Use Open-Meteo for international locations. MET Norway is handed the
      // forecast at the handoff point as on the NOAA arm (design §2).
      const outcome = await runAutoForecastChain({
        requestedSource,
        metnoService,
        latitude,
        longitude,
        days,
        granularity,
        include_precipitation_probability,
        prefs
      }, 'openmeteo', async handoff => {
        const served = await openMeteoWithMetnoFallback({
          openMeteoService,
          nceiService,
          latitude,
          longitude,
          days,
          granularity,
          include_precipitation_probability,
          include_normals,
          include_astronomy,
          prefs,
          detail,
          acisService,
          countryCode: resolved.country_code,
          thermalStress,
          metnoService,
          requestedSource,
          handoff
        });
        const servedResult = served.result;
        if (served.servedBy === 'metno') {
          if (servedResult.content.length > 0 && servedResult.content[0]?.type === 'text' && servedResult.content[0].text) {
            servedResult.content[0].text = insertNoteAfterHeading(servedResult.content[0].text, METNO_FALLBACK_NOTE);
          }
        }
        return servedResult;
      });
      result = outcome.result;
      metnoHandoffWon = outcome.metnoStage !== undefined;
    }
  } catch (error) {
    // The forecast failed, but the banner may still have resolved. Carry it on
    // the error so the dispatch's single error-rendering site can show the
    // warning above the failure message, with the place that a name was matched
    // to below it. With nothing to show above it, the original error is rethrown
    // untouched: the place alone is never added.
    const errorBanner = bannerPromise ? await bannerPromise : '';
    let above = '';
    // NOAA's forecast was empty and nothing replaced it: NOAA was forced, or every fallback
    // failed too. That used to be an empty page with sections under it. The error keeps the
    // SPC lines and the discussion with its Hazardous Weather Outlook, and names the rest.
    if (noaaForecastEmpty) {
      const spcLines = spcPromise ? await spcPromise : '';
      above += spcLines && `${spcLines}\n`;
      const notShown = ['snow and ice amounts'];
      if (include_severe_weather) notShown.push('severe weather chances');
      if (cpcOutlookPromise && (await cpcOutlookPromise)) notShown.push('the CPC 6-10 and 8-14 day outlook');
      above += `${notShownWithoutNoaaLine(notShown, include_solar)}\n\n`;
      above += discussionPromise ? `${(await discussionPromise).trimStart()}\n` : '';
    }
    throw carryCriticalAlertBannerOnError(
      error,
      errorBanner || above ? errorBanner + formatLocationLine(resolved) + above : ''
    );
  }

  // Appended after the forecast body; the location line and banner below are
  // prepended, so their order is unchanged.
  // The line on missing NWS amounts first, directly under the forecast body, then the severe
  // weather notice, the SPC lines, the CPC outlook, the MET Malaysia district forecast, the
  // Environment Canada city forecast, NEA's two-hour forecast, the solar section and the discussion.
  // No point has both US lines and the Malaysian section, or two of the three national sections:
  // only one of them can pass its country test.
  if (missingNwsAmounts !== undefined && result.content.length > 0 && result.content[0]?.type === 'text') {
    result.content[0].text += `\n${noNwsAmountsNote(missingNwsAmounts)}\n`;
  }
  if (include_severe_weather && !noaaAnswered && result.content.length > 0 && result.content[0]?.type === 'text') {
    result.content[0].text += `\n${severeNotNoaaNote()}\n`;
  }
  if (spcPromise) {
    const spcLines = await spcPromise;
    if (spcLines && result.content.length > 0 && result.content[0]?.type === 'text') {
      result.content[0].text += '\n' + spcLines;
    }
  }
  if (cpcOutlookPromise) {
    const outlook = await cpcOutlookPromise;
    if (outlook && result.content.length > 0 && result.content[0]?.type === 'text') {
      result.content[0].text += outlook;
    }
  }
  if (malaysiaPromise) {
    const section = await malaysiaPromise;
    if (section && result.content.length > 0 && result.content[0]?.type === 'text') {
      result.content[0].text += `\n${section}\n`;
    }
  }
  // Not awaited when NOAA answered: the section would only cost that answer time.
  if (cityForecastPromise && !noaaAnswered) {
    const section = await cityForecastPromise;
    if (section && result.content.length > 0 && result.content[0]?.type === 'text') {
      result.content[0].text += `\n${section}\n`;
    }
  }
  if (singaporeForecastPromise) {
    const section = await singaporeForecastPromise;
    if (section && result.content.length > 0 && result.content[0]?.type === 'text') {
      result.content[0].text += `\n${section}\n`;
    }
  }
  if (solarPromise) {
    const solar = await solarPromise;
    if (result.content.length > 0 && result.content[0]?.type === 'text') {
      result.content[0].text += solar;
    }
  }
  if (discussionPromise) {
    // After a handoff win the answer does not wait for a NOAA `/points` lookup
    // still pending (triage codex-R2): the office is unknown, so say so.
    const discussion =
      metnoHandoffWon && sharedPointsPromise && !sharedPointsSettled && !discussionSettled
        ? `\n## Forecast discussion (NWS)\n\n${DISCUSSION_OFFICE_UNAVAILABLE_LINE}\n`
        : await discussionPromise;
    if (result.content.length > 0 && result.content[0]?.type === 'text') {
      result.content[0].text += discussion;
    }
  }

  // If the location was resolved from a name (saved or geocoded), show the user
  // what it matched so an ambiguous city name is transparent.
  const locationLine = formatLocationLine(resolved);
  if (locationLine && result.content.length > 0 && result.content[0]?.type === 'text') {
    result.content[0].text = locationLine + result.content[0].text;
  }

  // The flag check gated the fetch at the start (before any await), so an
  // absent flag adds no latency to the no-op path. The banner is prepended
  // last — outermost, above the `**Location:**` line just added — because a
  // life-threatening warning outranks knowing which place it is about.
  const banner = bannerPromise ? await bannerPromise : '';

  return prependCriticalAlertBanner(result, banner);
}

/**
 * The not-covered nowcast answer. Replaces the whole block (G68): no table, no
 * probability, no legend, and it says plainly that it is not a dry forecast.
 */
const NOWCAST_NOT_COVERED_TEXT =
  '# 15-Minute Precipitation Nowcast\n\n' +
  'No 15-minute precipitation model covers this location. Native 15-minute data is available only in the contiguous US and nearby Canada and Mexico (HRRR) and in Central Europe (ICON-D2). This is not a forecast of dry weather. Use granularity "hourly" for an hour-by-hour forecast here.\n\n' +
  '---\n' +
  '*Data source: Open-Meteo*\n';

type ForecastAnswer = { content: Array<{ type: string; text: string }> };

/**
 * One source answers a minutely request, never two: MET Norway's radar nowcast where it works, else the
 * 15-minute model.
 *
 * - `radar`: that text, and Open-Meteo is not asked.
 * - `not-asked`: the model answer exactly as without the radar step.
 * - `no-coverage`: the model answer with no note, or the text that neither covers the place.
 * - `unavailable`: the model answer with a note, or the text that the radar is out.
 * - `failed`: the model answer with a note, or an error, because nothing is then known about the place.
 *
 * Open-Meteo's own errors pass through unchanged. Whether the model covered the place is told by the callback,
 * never read from a text (G45).
 */
async function answerMinutely(
  openMeteoService: OpenMeteoService,
  latitude: number,
  longitude: number,
  include_precipitation_probability: boolean,
  prefs: UnitPreferences,
  nordicNowcast: NordicNowcastDeps | undefined,
  countryCode: string | undefined,
  otherSections: Promise<unknown>
): Promise<ForecastAnswer> {
  const radar = nordicNowcast
    ? await resolveNordicNowcast(nordicNowcast, latitude, longitude, countryCode, prefs)
    : undefined;
  if (radar?.status === 'radar') {
    return { content: [{ type: 'text', text: radar.text }] };
  }
  if (radar === undefined || radar.status === 'not-asked') {
    return formatMinutelyNowcast(openMeteoService, latitude, longitude, include_precipitation_probability, prefs, otherSections);
  }

  const { status } = radar;
  let modelCovers = true;
  const result = await formatMinutelyNowcast(
    openMeteoService,
    latitude,
    longitude,
    include_precipitation_probability,
    prefs,
    otherSections,
    () => {
      modelCovers = false;
      if (status === 'failed') {
        throw new Error(RADAR_FAILED_ERROR);
      }
      const text = status === 'unavailable' ? RADAR_UNAVAILABLE_TEXT : RADAR_NO_COVERAGE_TEXT;
      return { content: [{ type: 'text', text }] };
    }
  );
  if (modelCovers && status !== 'no-coverage') {
    const note = status === 'unavailable' ? RADAR_UNAVAILABLE_NOTE : RADAR_FAILED_NOTE;
    result.content[0].text = insertNoteAfterHeading(result.content[0].text, note);
  }
  return result;
}

/**
 * Render the 15-minute precipitation nowcast (`granularity: "minutely"`).
 *
 * Contract, not garnish: a failed fetch propagates, and "not covered" renders
 * apart from "covered and dry". Quarter rows carry a band only, never an
 * amount; probability is Open-Meteo's hourly figure (interpolated between
 * hours in the quarter series), so it renders once per hour. Bands are
 * computed in mm and no number is shown, so the output is unit-invariant
 * apart from the time format.
 *
 * The rows are chosen after the last wait of the whole answer (`otherSections`), so none is over.
 *
 * `onNotCovered` replaces the not-covered text, where the radar step has already said something about the place.
 */
async function formatMinutelyNowcast(
  openMeteoService: OpenMeteoService,
  latitude: number,
  longitude: number,
  include_precipitation_probability: boolean,
  prefs: UnitPreferences,
  otherSections: Promise<unknown>,
  onNotCovered?: () => ForecastAnswer
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const nowcast = await openMeteoService.getNowcast(latitude, longitude, Date.now());

  if (nowcast.status === 'not-covered') {
    if (onNotCovered) return onNotCovered();
    return { content: [{ type: 'text', text: NOWCAST_NOT_COVERED_TEXT }] };
  }

  await otherSections;
  const nowMs = Date.now();
  const { model, response } = nowcast;
  const live = liveQuarterIndices(response, nowMs);
  if (live.length === 0) {
    throw new DataNotFoundError('OpenMeteo', 'No 15-minute forecast data available for the specified location');
  }
  const times = response.minutely_15?.time ?? [];
  const precipitation = response.minutely_15?.precipitation ?? [];
  const probability = response.minutely_15?.precipitation_probability ?? [];
  const offset = response.utc_offset_seconds ?? 0;

  const { label, cadence } = NOWCAST_MODELS[model];
  const shortName = label.split(' ')[0];
  // Quarters stand in the full offset of the answer, so each is an instant, printed on the clock of that instant.
  // The stamp is the end of the quarter; a row is named by its start.
  const endOf = (index: number): number => quarterEpochMs(times[index], offset);
  const startOf = (index: number): number => endOf(index) - QUARTER_MS;
  // An offset that the zone does not have: the clock is that offset, for the digits and for the name.
  const zoneOf = zoneOfAnswer(offset, response.timezone, startOf(live[0]), endOf(live[live.length - 1]), process.versions.tz);
  const placeTime = (ms: number): DateTime => DateTime.fromMillis(ms, { zone: zoneOf?.(ms) ?? offsetLabel(offset) });
  const timeLabel = (ms: number): string => formatLuxonTime(placeTime(ms), prefs);
  const zoneNameAt = (ms: number): string => (zoneOf && placeTime(ms).offsetNameShort) || offsetLabel(offset);
  const zoneName = zoneNameAt(nowMs);
  const chances = include_precipitation_probability
    ? hourlyProbabilities(times, probability, live).map(({ index, percent }) => ({ from: endOf(index) - 4 * QUARTER_MS, to: endOf(index), percent }))
    : [];
  // The last time that is printed: the start of the last row, or the end of the last hour with a chance.
  const lastName = zoneNameAt(Math.max(startOf(live[live.length - 1]), ...chances.map(({ to }) => to)));
  const zoneNames = lastName === zoneName ? zoneName : `${zoneName}, then ${lastName}`;

  let output = '# 15-Minute Precipitation Nowcast\n\n';
  output += `**Model:** ${label} via Open-Meteo — ${cadence}\n`;
  output += `*Next 2 hours in 15-minute steps, each named by its start, local time (${zoneNames}). Amounts are shown as bands, not figures: consecutive model runs can disagree about individual showers, so read a single quarter as indicative.*\n\n`;
  output += '| Time | Precipitation |\n';
  output += '|------|---------------|\n';
  for (const index of live) {
    output += `| ${timeLabel(startOf(index))} | ${bandForQuarter(precipitation[index]) ?? 'no data'} |\n`;
  }
  output += '\n';

  if (chances.length > 0) {
    const parts = chances.map(({ from, to, percent }) => {
      // Across a clock change the two ends have two clocks, and can read the same.
      const [first, last] = zoneNameAt(from) === zoneNameAt(to) ? ['', ''] : [` ${zoneNameAt(from)}`, ` ${zoneNameAt(to)}`];
      return `${timeLabel(from)}${first}–${timeLabel(to)}${last}: ${percent}%`;
    });
    output += `**Chance of precipitation (hourly figure, not per quarter):** ${parts.join(' · ')}\n\n`;
  }

  output += '*Bands are this server\'s heuristic for the 15-minute amount: none · trace · light · moderate · heavy (thresholds in docs/TOOLS.md).*\n\n';
  output += '---\n';
  output += `*Data source: Open-Meteo (${shortName} model)*\n`;

  return { content: [{ type: 'text', text: output }] };
}

/**
 * `true` (`get_forecast`): the amount line, the snow level, and an extra wait for the amounts of a forecast that prints
 * nothing else. `'amountsOnly'` (`get_weather_summary`): the amount line alone, from the gridpoint read that the winter
 * section makes anyway. It adds no request and no wait, so the alerts of a summary are never later for it.
 */
type PeriodPrecipitation = boolean | 'amountsOnly';

/** The settled gridpoint read `formatNOAAForecast` shares across its sections. */
type GridpointRead =
  | { ok: true; data: GridpointResponse }
  | { ok: false };

/**
 * Format NOAA forecast data for display
 */
async function formatNOAAForecast(
  noaaService: NOAAService,
  openMeteoService: OpenMeteoService,
  nceiService: NCEIService | undefined,
  latitude: number,
  longitude: number,
  days: number,
  granularity: 'daily' | 'hourly',
  include_precipitation_probability: boolean,
  include_severe_weather: boolean,
  include_normals: boolean,
  include_astronomy: boolean,
  prefs: UnitPreferences,
  detail: DetailLevel,
  acisService?: AcisService,
  // The handler's shared `/points` request when the discussion also needs it
  // (codex-R2); absent, this renderer makes its own exactly as before.
  pointsPromise?: Promise<PointsResponse>,
  // Per-day heat-stress and frostbite lines; `get_weather_summary` never passes it.
  thermalStress?: boolean,
  // The handoff's core instant (design §2); absent, this is the old path.
  onCore?: () => void,
  // Per-period liquid precipitation amounts on the daily path
  periodPrecipitation?: PeriodPrecipitation,
  // The place's resolved country, when it was named; picks the normals and records station country (D3).
  countryCode?: string
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const noaaUnits = noaaUnitsParam(prefs);
  // Fetch point data once. It yields both the timezone AND the grid coordinates,
  // so downstream forecast/gridpoint calls use the grid-based methods directly
  // instead of re-resolving the point (avoids duplicate upstream lookups on a
  // cold cache). A point-data failure here propagates — the forecast can't be
  // built without it anyway.
  const points = await (pointsPromise ?? noaaService.getPointData(latitude, longitude));
  const { gridId, gridX, gridY } = points.properties;
  const timezone = readableTimezone(points.properties.timeZone, latitude, longitude);

  // Get forecast data based on granularity (units=us|si controls NWS output units)
  const forecast = granularity === 'hourly'
    ? await noaaService.getHourlyForecast(gridId, gridX, gridY, noaaUnits)
    : await noaaService.getForecast(gridId, gridX, gridY, noaaUnits);

  // The entries to show: hourly output is capped by verbosity (see hourlyEntryCap) unless
  // full, daily shows up to days * 2 (day/night periods). When not one of them holds a value
  // that this call prints, the forecast is empty for this request, whatever comes after it:
  // refused before `onCore`, so another source can still answer. The NWS prose under a period
  // is printed for daily only, and not at `summary`. The service keeps the answer whole for 2 hours,
  // so the periods at its start that have ended since are left out here, at read, before the limit.
  const showsProse = granularity === 'daily' && detail !== 'summary';
  const view: PeriodView = { prose: showsProse, rainChance: include_precipitation_probability };
  const published = forecast.properties.periods.map(withReadableTimes);
  const entries = withoutEndedPeriods(published, Date.now());
  const entryLimit = granularity === 'hourly' ? hourlyEntryCap(detail, days) : days * 2;
  const { shown: periods, leftOut, notPrinted } = selectPeriods(entries, entryLimit, view);
  // One gridpoint read for the period amounts, the severe section and the winter
  // section (the same cached key the thermal resolver reads). Settled here and
  // never rethrown: a failure must not reach the caller's catch, which would turn it
  // into a false Open-Meteo fallback. A falsy body counts as a failure. The helper
  // holds the only service call, so the winter section can repeat it below.
  const readGridpoint = async (): Promise<GridpointRead> => {
    try {
      const data = await noaaService.getGridpointData(gridId, gridX, gridY, 0);
      return data ? { ok: true, data } : { ok: false };
    } catch {
      return { ok: false };
    }
  };

  // Garnish: liquid amount per rendered daily period, mapped by index. The
  // allocator is total; the catch is defense in depth for the outer catch above.
  const periodAmounts = (read: GridpointRead): (number | null)[] => {
    if (!periodPrecipitation || granularity !== 'daily' || !read.ok) {
      return [];
    }
    try {
      return allocatePeriodPrecipitationMm(read.data.properties?.quantitativePrecipitation, periods);
    } catch {
      return [];
    }
  };
  const isPrintedAmount = (mm: number | null | undefined): mm is number =>
    mm != null && precipitationDisplayValue(mm, prefs) > 0;

  // The rain amounts come from the gridpoint, so they are asked for here only when the
  // forecast itself prints nothing, and only when a period can get one: a wait for them could
  // otherwise lose the race to another source. The read that decides is the one printed below,
  // because with the cache off a second read can fail. The summary never makes this read: its
  // second try for the alerts starts when the sections before them have ended, so a slow one
  // would cost the alerts their time. Another source answers there instead, where one can.
  let decidingRead: GridpointRead | undefined;
  if (leftOut + notPrinted + periods.length > 0 && !periods.some(period => hasPeriodValue(period, view))) {
    if (periodPrecipitation === true && granularity === 'daily' && periods.some(period => period.startTime && period.endTime)) {
      decidingRead = await readGridpoint();
    }
    if (!decidingRead || !periodAmounts(decidingRead).some(isPrintedAmount)) {
      throw noaaEmptyForecastError();
    }
  }
  onCore?.();

  // Read what NOAA actually published from the *unsliced* response, before the
  // display cap below narrows it. NOAA's daily product is fixed at 7 day/night
  // pairs and its hourly product at ~156 hours, both shorter than the 16 days
  // `days` accepts — so a request can exceed the source's horizon, and the
  // disclosure line below reports that from the response rather than from a
  // constant. Only `isDaytime: true` counts as a day, so the line needs a day.
  // An entry that is no object is no period.
  // Days and hours are counted before the ended periods were left out: a day or hour that is over was
  // published too, and without it the line would say that NOAA publishes less than it does.
  const aheadPeriods = entries.filter(isPeriodObject);
  const countDays = (list: readonly unknown[]): number =>
    list.filter(entry => isPeriodObject(entry) && entry.isDaytime === true).length;
  const deliveredDays = countDays(published);
  const deliveredHours = published.filter(isPeriodObject).length;

  // Before the thermal lines, whose clock is read after their own read of the same key: no wait follows them here.
  const gridpointRead = decidingRead ?? await readGridpoint();

  // Garnish, never rejects: a gridpoint failure here must not reach the caller's
  // catch, which would turn it into a false Open-Meteo fallback. Hourly gates on the
  // requested range, not the display cap, as the Open-Meteo hourly block does. The
  // resolver reads the gridpoint on every call, mild or not, for NWS HeatRisk (the
  // same cached read the winter section makes below).
  const thermalLines = thermalStress
    ? await resolveNoaaForecastThermalStress(
        noaaService,
        { gridId, gridX, gridY },
        latitude,
        longitude,
        timezone,
        granularity === 'hourly' ? aheadPeriods.slice(0, days * 24) : periods,
        prefs
      )
    : new Map<string, string>();
  /** The index of the period that prints the lines of a local date. */
  const thermalPeriodOf = new Map<string, number>();
  const shownDates = noaaDisplayedDates(periods, timezone);

  const amounts = periodAmounts(gridpointRead);

  // Garnish: the snow level of each period that prints an amount, '' for none, mapped by index. Only
  // the hours that are wet and still ahead count: a stored forecast can be two hours old, so the clock
  // is read here, after the waits for the forecast and the gridpoint. NWS's own sentence wins where it is
  // printed. The catch covers all of it: a fault must not reach the outer catch above.
  const periodSnowLevels = (read: GridpointRead): string[] => {
    if (periodPrecipitation !== true || !read.ok) {
      return [];
    }
    try {
      // The level is compared with the height of the point, so that height must be in metres too
      const { value: height, unitCode } = forecast.properties.elevation ?? {};
      const pointM = unitCode === 'wmoUnit:m' ? height : undefined;
      const now = Date.now();
      const windows = periods.map((period, index) => {
        const namedByNws = showsProse && hasText(period.detailedForecast) && /\bsnow levels?\b/i.test(period.detailedForecast);
        return isPrintedAmount(amounts[index]) && Number.isFinite(pointM) && !namedByNws
          ? { fromMs: Math.max(Date.parse(period.startTime), now), toMs: Date.parse(period.endTime) }
          : null;
      });
      const { snowLevel, quantitativePrecipitation } = read.data.properties;
      return wetSnowLevelRangesM(snowLevel, quantitativePrecipitation, windows).map(range => snowLevelLine(range, pointM, prefs));
    } catch {
      return [];
    }
  };
  const snowLevels = periodSnowLevels(gridpointRead);

  // Format the forecast for display
  let output = `# Weather Forecast (${granularity === 'hourly' ? 'Hourly' : 'Daily'})\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  // NWS may omit the elevation, send null, or send a null value: print the line only for a finite number.
  const elevationM = forecast.properties.elevation?.value;
  if (typeof elevationM === 'number' && Number.isFinite(elevationM)) {
    output += `**Elevation:** ${formatElevationFromM(elevationM, prefs)}\n`;
  }
  // Names the zone that formats `**Updated:**` and every period time, so the label cannot
  // disagree with them. Unconditional: `timezone` is always a non-empty string.
  output += `**Timezone:** ${timezone}\n`;
  // Truthiness alone is not enough: `formatInTimezone` returns the literal
  // string "Invalid Date" for a non-empty value `Date.parse` cannot read, and
  // the hourly note below points at this line as the forecaster's cadence — so
  // a garbage tick would be a contradiction, not just noise. Newly reachable
  // in production: the field read here used to be `properties.updated`, which
  // the live NWS API never sends, so the branch never ran; `updateTime` always
  // does. Never observed malformed from NWS, but "never trust the HTTP 200
  // alone" is this project's own rule, and omitting the line is the honest
  // failure — the header simply carries no tick, exactly as when the field is
  // absent.
  const updateTime = forecast.properties.updateTime;
  if (updateTime && !Number.isNaN(Date.parse(updateTime))) {
    output += `**Updated:** ${formatInTimezone(updateTime, timezone, 'medium', prefs.timeFormat)}\n`;
  }
  output += `**Showing:** ${periods.length} ${granularity === 'hourly' ? 'hours' : 'periods'}\n\n`;
  // Say what NOAA's hourly product *is*, so `source: "auto"` is not a silent
  // meteorological choice. At hourly resolution the two authorities answer
  // differently enough that the caller needs to know which one spoke: NOAA's
  // gridded *PoP* is a human-adjusted probability over the whole grid box on
  // the forecaster's publish cadence (the `**Updated:**` line above is that
  // cadence), while Open-Meteo serves a model view on the model's own faster
  // cadence. Neither is wrong, so this discloses rather than re-routes.
  //
  // The probability claim is scoped to precipitation on purpose. It is the
  // only value in the response that IS a probability, and the line renders
  // directly above a temperature and a wind speed — an unscoped "each value"
  // would be false of the two lines under it. Nor does this name a model on
  // the Open-Meteo side: `buildForecastParams` sends no `models` parameter,
  // so that path serves Best Match (a blend chosen per location), not HRRR.
  //
  // Hourly only — the daily product is the forecaster's own on a cadence that
  // suits a day-ahead question, and nothing about it is misleading. Not gated
  // on `detail`, for the same reason the horizon lines below are not: it is a
  // fact about the upstream product, invariant under verbosity. It lives here
  // inside `formatNOAAForecast` rather than beside the `isInUS` routing
  // predicate so it can only render when NOAA actually answered — `isInUS` is
  // true for Toronto, Vancouver and Windsor, which NOAA rejects and which fall
  // back to Open-Meteo above (GOTCHAS G53).
  if (granularity === 'hourly') {
    output += `*NOAA's hourly forecast is a human-adjusted grid product: its precipitation probability is a chance over the whole grid box, republished on the forecaster's cadence rather than the model's. For a faster-cadence model view use source: "openmeteo".*\n\n`;
  }
  // Disclose NOAA's own horizon when the request asked for more than NOAA
  // published. Not gated on `detail` — the horizon is a fact about the upstream
  // product, invariant under verbosity — and every number comes from the
  // response, so if NOAA ever extends either product the line says the new
  // number with no code change. With no day flag at all there is no number to give.
  const hourlyHorizonShort = granularity === 'hourly' && deliveredHours < days * 24;
  if (granularity !== 'hourly' && deliveredDays > 0 && deliveredDays < days) {
    const shown = countDays(entries) < deliveredDays ? `${countDays(periods)}` : `all ${deliveredDays}`;
    output += `*NOAA publishes a ${deliveredDays}-day forecast; showing ${shown} of the ${days} days requested. For a longer horizon use source: "openmeteo".*\n\n`;
  } else if (hourlyHorizonShort) {
    const deliveredDayEquivalent = Number((deliveredHours / 24).toFixed(1));
    output += `*NOAA publishes ${deliveredHours} hours (about ${deliveredDayEquivalent} days) of hourly forecast; showing ${periods.length} of the ${days * 24} hours requested. For a longer horizon use source: "openmeteo".*\n\n`;
  }
  // Only when `full` would show more hours, which is what this selection counts: `full` lists at most the
  // hours asked for, and an entry left out below is no reason to ask for more.
  const fullHours = granularity === 'hourly' && detail !== 'full'
    ? selectPeriods(entries, days * 24, view).shown.length
    : 0;
  if (fullHours > periods.length) {
    // When the horizon line rendered, the cap note must not promise a full
    // `days`-day hourly forecast NOAA never published. After an hour turn `full` has
    // fewer hours than NOAA published, so the note counts those still ahead.
    const aheadHours = aheadPeriods.length;
    const remedy = aheadHours < days * 24
      ? `Use detail="full" for ${fullHours < aheadHours ? `${fullHours} of the` : 'all'} ${aheadHours} hours ${aheadHours < deliveredHours ? 'still ahead' : 'NOAA published'}.`
      : `Use detail="full" for the full ${days}-day hourly forecast.`;
    output += `*Hourly output capped at ${entryLimit} hours (detail="${detail}"). ${remedy}*\n\n`;
  }

  // NOAA daily output renders day/night *periods* and has no sun times, so the
  // astronomy block brings them and anchors to calendar dates: one block per date,
  // emitted at the end of the first period belonging to that date (which
  // handles a "Tonight"-first response cleanly).
  const astronomyDatesRendered = new Set<string>();
  let astronomyIncomplete = false;

  if (leftOut > 0) {
    output += `*${leftOut} ${leftOut === 1 ? 'entry' : 'entries'} of NOAA's forecast held nothing that can be read, so ${leftOut === 1 ? 'it is' : 'they are'} not shown.*\n\n`;
  }
  if (notPrinted > 0) {
    output += `*${notPrinted} ${notPrinted === 1 ? 'entry' : 'entries'} of NOAA's forecast ${notPrinted === 1 ? 'has' : 'have'} no name, no time and no value that this request shows, so ${notPrinted === 1 ? 'it is' : 'they are'} left out.*\n\n`;
  }

  // An absent wind line writes nothing. When every period lacks one, NWS has most likely
  // changed the field, so say it once in the log, with no upstream text.
  if (aheadPeriods.length > 0 && !aheadPeriods.some(period => hasText(period.windSpeed))) {
    logger.warn('NOAA forecast has no readable wind in any period', {
      service: 'NOAA',
      product: granularity,
      periods: aheadPeriods.length,
      securityEvent: true
    });
  }

  // The wind of every shown period in the caller's unit, or null where NWS sent no text.
  const winds = periods.map(period =>
    hasText(period.windSpeed) ? noaaWindText(period.windSpeed, prefs) : null
  );
  // The NWS prose under a daily period names the wind in the unit NWS wrote, and stays
  // verbatim. When a wind line above it was converted, say so once, above the periods.
  const convertedFrom = new Set(winds.flatMap(wind => wind?.convertedFrom ?? []));
  if (convertedFrom.size > 0 && showsProse && periods.some(period => hasText(period.detailedForecast))) {
    output += `*The wind lines are converted to ${windSpeedLabel(prefs)}. The text under each period is as NWS wrote it, in ${convertedFrom.size === 1 ? [...convertedFrom][0] : 'its own unit'}.*\n\n`;
  }

  // Each line below prints only what its field holds: a missing or unreadable field
  // leaves out its own line, never `undefined` or `[object Object]` in it.
  for (const [periodIndex, period] of periods.entries()) {
    // Hourly periods have an empty name, so their start time is the header
    const periodHeader = hasText(period.name)
      ? period.name
      : hasPeriodStart(period)
        ? formatInTimezone(period.startTime, timezone, 'medium', prefs.timeFormat)
        : 'Time not given';
    output += `## ${periodHeader}\n`;

    // A number with no readable unit could be wrong by a whole scale, so it is left out (G242)
    if (hasReadableTemperature(period)) {
      output += `**Temperature:** ${period.temperature}°${period.temperatureUnit}`;

      // Add temperature trend if available
      if (hasText(period.temperatureTrend)) {
        output += ` (${period.temperatureTrend})`;
      }
      output += `\n`;
    }

    // Add precipitation probability if requested and available
    if (include_precipitation_probability && Number.isFinite(period.probabilityOfPrecipitation?.value)) {
      output += `**Precipitation Chance:** ${period.probabilityOfPrecipitation.value}%\n`;
    }

    // NWS liquid amount (QPF) for the period. Gated on the number the reader sees, so a
    // period that displays as zero gets no line; no line never means "no rain".
    const periodMm = amounts[periodIndex];
    if (isPrintedAmount(periodMm)) {
      output += `**Precipitation:** ${formatPrecipFromMm(periodMm, prefs)}\n`;
    }
    const snowLevel = snowLevels[periodIndex];
    if (snowLevel) {
      output += `${snowLevel}\n`;
    }

    // An empty direction keeps its space, as it always printed
    const wind = winds[periodIndex];
    if (wind) {
      const direction: unknown = period.windDirection;
      output += `**Wind:** ${wind.text}${typeof direction === 'string' ? ` ${direction}` : ''}\n`;
    }

    // Add humidity if available (more common in hourly forecasts)
    if (Number.isFinite(period.relativeHumidity?.value)) {
      output += `**Humidity:** ${period.relativeHumidity.value}%\n`;
    }

    // The empty line after the block stays without the line itself (G233)
    output += hasText(period.shortForecast) ? `**Forecast:** ${period.shortForecast}\n\n` : `\n`;

    // For daily forecasts, include the long detailed forecast (omitted at summary)
    if (showsProse && hasText(period.detailedForecast)) {
      output += `${period.detailedForecast}\n\n`;
    }

    // Thermal-stress lines: once per local date, after the date's first period, or after its day
    if (thermalLines.size > 0 && granularity === 'daily' && period.startTime) {
      const thermalDate = DateTime.fromISO(period.startTime, { zone: timezone }).toISODate();
      const text = thermalDate ? thermalLines.get(thermalDate) : undefined;
      if (thermalDate && text) {
        // The place is chosen once, at the first period of the date. After midnight that is the end of
        // a night, and the heat comes in the first day below it.
        if (!thermalPeriodOf.has(thermalDate)) {
          const day = period.isDaytime === false && !holdsFrostbiteLine(text)
            ? periods.findIndex((later, index) => index > periodIndex && later.isDaytime === true && hasPeriodStart(later) &&
                DateTime.fromISO(later.startTime, { zone: timezone }).toISODate() === thermalDate)
            : -1;
          thermalPeriodOf.set(thermalDate, day === -1 ? periodIndex : day);
        }
        if (thermalPeriodOf.get(thermalDate) === periodIndex) {
          output += `${text}\n`;
        }
      }
    }

    // The hours after midnight of a night whose next day is not listed: their frostbite line stands under the night.
    const span = thermalLines.size > 0 && granularity === 'daily' ? periodSpanMs(period) : null;
    const morningAfter = span ? DateTime.fromMillis(span.to - 1, { zone: timezone }).toISODate() : null;
    if (morningAfter && !shownDates.includes(morningAfter)) {
      const text = thermalLines.get(morningAfter);
      output += text ? `${text}\n` : '';
    }

    // Astronomy block: once per calendar date, after the date's first period
    if (include_astronomy && granularity === 'daily') {
      const periodDate = DateTime.fromISO(period.startTime, { zone: timezone });
      const isoDate = periodDate.toISODate();
      if (!isoDate) {
        astronomyIncomplete = true;
      } else if (!astronomyDatesRendered.has(isoDate)) {
        astronomyDatesRendered.add(isoDate);
        const day = astronomyText(() => {
          const { sun, daylight } = formatSunDay(computeSunDay(latitude, longitude, periodDate), isoDate, prefs);
          return sun + formatAstronomyBlock(computeDayAstronomy(latitude, longitude, periodDate), prefs) + daylight;
        });
        output += day === null ? '' : `${day}\n`;
        astronomyIncomplete ||= day === null;
      }
    }
  }

  // Next full/new moon: once per response, anchored at the first forecast day
  if (include_astronomy && granularity === 'daily' && periods.length > 0) {
    const firstDay = DateTime.fromISO(periods[0].startTime, { zone: timezone });
    const quarters = astronomyText(() => formatNextQuarters(nextMoonQuarters(firstDay), timezone));
    output += quarters === null ? '' : `${quarters}\n`;
    output += astronomyIncomplete || quarters === null ? ASTRONOMY_INCOMPLETE_LINE : '';
  }

  if (granularity === 'hourly') {
    output += renderThermalStressByDay(thermalLines, timezone);
  }

  output += `---\n`;
  output += `*Data source: NOAA National Weather Service (US)*\n`;
  if (snowLevels.some(line => line !== '')) {
    output += `${SNOW_LEVEL_NOTE}\n`;
  }

  // Add severe weather probabilities if requested
  if (include_severe_weather) {
    let severeWeatherSection: string | null = null;
    let severeFailed = !gridpointRead.ok;
    if (gridpointRead.ok) {
      try {
        if (hasMalformedSevereSeries(gridpointRead.data.properties)) {
          severeFailed = true;
        } else {
          severeWeatherSection = formatSevereWeather(gridpointRead.data.properties, prefs);
        }
      } catch {
        severeFailed = true;
      }
    }
    if (severeFailed) {
      // If severe weather data is unavailable, just note it without failing the whole request
      output += `\n*Note: Severe weather probability data could not be retrieved right now; try again later. This is not an all-clear. ${alertsToolPointer('severeWeatherFailed')}*\n`;
    } else if (severeWeatherSection) {
      output += `\n${severeWeatherSection}`;
    }
  }

  // Add winter weather (snowfall/ice) if available. After a failed read with the
  // severe section on, winter reads once more, as it did before the shared read:
  // the service caches successes only, so the retry can recover snow or ice the
  // severe note already gave up on (codex-R1). Severe off, a failed read stays one read.
  const winterRead = gridpointRead.ok || !include_severe_weather
    ? gridpointRead
    : await readGridpoint();
  if (winterRead.ok) {
    const gridpointData = winterRead.data;
    try {
      // Calculate time range for forecast period
      const now = new Date();
      const endTime = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

      // Extract snowfall and ice accumulation
      const snowfall = extractSnowfallForecast(gridpointData.properties, now, endTime, timezone);
      const ice = extractIceAccumulation(gridpointData.properties, now, endTime, timezone);

      const winterData = {
        snowfallAmount: snowfall,
        iceAccumulation: ice
      };

      if (hasWinterWeather(winterData)) {
        output += formatSnowData(winterData, prefs);
      }
    } catch {
      // Winter weather data is optional, silently skip if unavailable
    }
  }

  // Add climate normals if requested and for daily forecasts only
  if (include_normals && granularity === 'daily') {
    // Get the first forecast day to determine the date
    const firstPeriod = periods[0];
    // The period's local day at the point, not the server's day.
    const normalsDay = firstPeriod && firstPeriod.startTime
      ? getDateComponents(firstPeriod.startTime, timezone)
      : null;
    if (normalsDay) {
      const { month, day } = normalsDay;

      // NOAA gives day/night periods, so we need to find high (day) and low (night)
      // The normals are in the caller's unit, so a temperature that is not readable in that
      // same unit gives no departure.
      // A period counts only when it starts on the date of the normals: in the evening the list starts
      // with tonight, and the next day is of another date. The period is chosen before its temperature
      // is read, so no later one stands in for a day or a night without a temperature.
      const localDate = (period: ForecastPeriod): string | null =>
        period.startTime ? DateTime.fromISO(period.startTime, { zone: timezone }).toISODate() : null;
      // Never null here: `normalsDay` was read from the same start time in the same zone.
      const normalsDate = localDate(firstPeriod);
      const sameDate = entries.filter(isPeriodObject).filter(period => localDate(period) === normalsDate);
      const temperatureOf = (isDaytime: boolean): number | undefined => {
        const period = sameDate.find(candidate => candidate.isDaytime === isDaytime);
        return period && Number.isFinite(period.temperature) && period.temperatureUnit === prefs.temperature
          ? period.temperature
          : undefined;
      };
      const forecastHigh = temperatureOf(true);
      const forecastLow = temperatureOf(false);

      const normalsSection = await renderNormalsSection(
        openMeteoService,
        nceiService,
        latitude,
        longitude,
        month,
        day,
        { high: forecastHigh, low: forecastLow },
        prefs,
        acisService,
        countryCode
      );

      // US temperature records: independent of the normals fetch above (D4/A5)
      // — a records line can render even if normals failed, and vice versa.
      let recordsLine: string | undefined;
      if (isInUS(latitude, longitude) && acisService) {
        try {
          recordsLine = await getRecordsLine(acisService, latitude, longitude, month, day, prefs, countryCode);
        } catch {
          // getRecordsLine never throws, but stay defensive per D4 — records
          // must never fail the primary forecast response.
        }
      }
      output += composeClimateSection(normalsSection, recordsLine);
    }
  }

  return {
    content: [
      {
        type: 'text',
        text: output
      }
    ]
  };
}

/** The licence of MET Norway's data. CC BY 4.0 asks for a link to it beside the credit. */
const METNO_LICENCE_URL = 'https://creativecommons.org/licenses/by/4.0/';

/**
 * Render a MET Norway forecast, for the Open-Meteo outage fallback only.
 *
 * **This never routes through `formatOpenMeteoForecast`**, which hard-codes
 * `*Data source: Open-Meteo (Global)*` in its footer. Feeding met.no data
 * through it would misattribute the source and breach CC BY at the same time.
 *
 * It matches that formatter's register closely — the same heading, the same
 * `**Location:**` / `**Elevation:**` / `**Timezone:**` / `**Forecast Days:**`
 * block, one `## <weekday, month day>` per day — and carries three things it
 * does not:
 *
 * - **The CC BY attribution footer**, which the licence requires: the credit, a
 *   link to the licence, and what this server changed.
 * - **A short-horizon disclosure.** `days` validates to 1-16 and Open-Meteo
 *   serves all 16; met.no serves nine or ten, so a `days: 14` request answered
 *   here is short by a third. The number comes from the aggregate, never from a
 *   constant, so if met.no extends its horizon the line says the new number
 *   with no code change. Silently returning 9 days for 14 is the failure
 *   v1.25.18 already fixed once on the NOAA path.
 * - **Unit conversion.** Open-Meteo is *asked* in the caller's display units
 *   and its formatter therefore rounds without converting. met.no serves SI
 *   unconditionally, so this is the only formatter in this file that must
 *   convert — and it converts before it rounds, through the shared helpers,
 *   rather than hand-rolling arithmetic (G69).
 *
 * Normals and astronomy are not rendered. Both are garnish, and garnish that is
 * absent degrades to no section at all rather than to an apology.
 */
async function formatMetnoForecast(
  metnoService: MetnoService,
  latitude: number,
  longitude: number,
  days: number,
  granularity: 'daily' | 'hourly',
  include_precipitation_probability: boolean,
  prefs: UnitPreferences
): Promise<{ content: Array<{ type: string; text: string }> }> {
  // met.no publishes UTC timestamps and no timezone of its own, and on this
  // path Open-Meteo — which normally supplies one — is the thing that just
  // failed. `tz-lookup` resolves the real IANA zone from the coordinates, so
  // the days are bucketed in the caller's own local time and the header names
  // the zone exactly as the Open-Meteo path does.
  const timezone = guessTimezoneFromCoords(latitude, longitude);
  const aggregate = await metnoService.getForecast(latitude, longitude, timezone);

  const served = aggregate.days.slice(0, days);

  let output = `# Weather Forecast (Daily)\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  if (aggregate.elevationM != null) {
    output += `**Elevation:** ${formatElevationFromM(aggregate.elevationM, prefs)}\n`;
  }
  output += `**Timezone:** ${aggregate.timezone}\n`;
  output += `**Forecast Days:** ${served.length}\n\n`;

  // An hourly request answered here renders the daily view and says so. met.no
  // publishes six-hourly steps beyond about two and a half days, so a
  // fabricated hourly series off that tail would be an invention; a downgrade
  // the caller is told about is the honest answer.
  if (granularity === 'hourly') {
    output += `*MET Norway publishes no hourly product through this fallback; showing the daily forecast instead.*\n\n`;
  }

  // Computed from what was served, never from a constant — same rule as the
  // NOAA horizon disclosure this mirrors, minus its `source: "openmeteo"`
  // pointer, which would be wrong advice when Open-Meteo is what just failed.
  // After a local midnight the count left is no longer MET Norway's horizon: the
  // horizon is named with the dropped days, or not at all when it was long enough.
  const dropped = aggregate.pastDaysDropped ?? 0;
  const horizon = served.length + dropped;
  if (dropped > 0 && served.length < days && horizon < days) {
    output += `*MET Norway publishes a ${horizon}-day forecast, and this one was loaded before midnight local time; showing ${served.length} of the ${days} days requested.*\n\n`;
  } else if (dropped > 0) {
    output += pastMidnightLine(dropped, served.length, days);
  } else if (served.length < days) {
    output += `*MET Norway publishes a ${served.length}-day forecast; showing all ${served.length} of the ${days} days requested.*\n\n`;
  }

  for (const day of served) {
    const dt = DateTime.fromISO(day.date, { zone: aggregate.timezone });
    output += `## ${dt.toLocaleString({ weekday: 'long', month: 'long', day: 'numeric' })}\n`;
    output += partOfDayLine(day, aggregate.timezone, prefs);

    // A day the model did not publish a half of drops only that half; the
    // survivor still renders, matching the Open-Meteo formatter's behaviour.
    if (day.temperatureMaxC != null || day.temperatureMinC != null) {
      let line = `**Temperature:**`;
      if (day.temperatureMaxC != null) {
        line += ` High ${formatTemperatureFromC(day.temperatureMaxC, prefs)}`;
      }
      if (day.temperatureMaxC != null && day.temperatureMinC != null) line += ` /`;
      if (day.temperatureMinC != null) {
        line += ` Low ${formatTemperatureFromC(day.temperatureMinC, prefs)}`;
      }
      output += `${line}\n`;
    }

    if (include_precipitation_probability && day.precipitationProbabilityMaxPct != null) {
      output += `**Precipitation Chance:** ${Math.round(day.precipitationProbabilityMaxPct)}%\n`;
    }

    if (day.precipitationMm != null && day.precipitationMm > 0) {
      output += `**Precipitation:** ${formatWetPrecipFromMm(day.precipitationMm, prefs)}\n`;
    }

    if (day.windSpeedMaxMps != null) {
      const windDir = day.windFromDirectionDeg != null
        ? ` ${getWindDirection(day.windFromDirectionDeg)}`
        : '';
      output += `**Wind:** ${formatWindFromMps(day.windSpeedMaxMps, prefs)}${windDir}\n`;
    }

    if (day.symbolCode != null) {
      output += `**Conditions:** ${describeMetnoSymbol(day.symbolCode)}\n`;
    }

    output += `\n`;
  }

  output += `---\n`;
  // Two paragraphs: one newline would join them into one line when rendered (G233).
  output += `*Forecast data by MET Norway (CC BY 4.0)*\n\n`;
  output += `*Licence: CC BY 4.0 (${METNO_LICENCE_URL}). This server calculated the daily values from MET Norway's forecast and converted the units where needed.*\n`;

  return { content: [{ type: 'text', text: output }] };
}

/**
 * The line for a MET Norway day that does not have all its hours, or `''`. The series starts at the running hour, so
 * the values of today are those of the hours left. `complete` does not decide this: it means 24 hours.
 */
function partOfDayLine(day: MetnoDailyForecast, timezone: string, prefs: UnitPreferences): string {
  if (day.missing === undefined) return '';
  const start = DateTime.fromISO(day.startsAt, { zone: timezone });
  return day.missing === 'start' && start.isValid
    ? `*Only for the hours from ${formatLuxonTime(start, prefs)} on, not for the whole day.*\n`
    : '*Some hours of this day are missing from these values.*\n';
}

/** Everything one Open-Meteo forecast call and its MET Norway fallback need. */
interface OpenMeteoWithMetnoFallbackContext {
  openMeteoService: OpenMeteoService;
  nceiService: NCEIService | undefined;
  latitude: number;
  longitude: number;
  days: number;
  granularity: 'daily' | 'hourly';
  include_precipitation_probability: boolean;
  include_normals: boolean;
  include_astronomy: boolean;
  prefs: UnitPreferences;
  detail: DetailLevel;
  acisService: AcisService | undefined;
  /** The resolved country of a named place; undefined for raw coordinates (D3). */
  countryCode: string | undefined;
  thermalStress: boolean | undefined;
  metnoService: MetnoService | undefined;
  requestedSource: string;
  /** The call's MET Norway handoff, when one is armed (`runWithMetnoHandoff`). */
  handoff?: MetnoHandoff;
}

type ForecastResult = { content: Array<{ type: string; text: string }> };

/**
 * How far the primary chain of an `auto` forecast had got, read when MET
 * Norway's answer is served after the handoff: it picks the note (design §3).
 * The international arm starts at `'openmeteo'`; the NOAA arm starts at
 * `'noaa'` and moves on when the reject guard falls back to Open-Meteo.
 */
type HandoffStage = 'noaa' | 'noaa-reject' | 'noaa-product' | 'openmeteo';

/**
 * The per-call MET Norway handoff (design §1). One object per `auto` forecast
 * call that runs inside a tool budget with met.no wired; never shared across
 * calls.
 */
interface MetnoHandoff {
  /** Set by the primary chain as it moves (see `HandoffStage`). */
  stage: HandoffStage;
  /** True only when the handoff timer made the first `start()` call. */
  readonly startedByTimer: boolean;
  /**
   * Memoised: the first call starts met.no, every later call returns the same
   * promise, so the timer and the early immediate path never ask twice. The
   * promise carries a no-op rejection handler from creation, so an abandoned
   * met.no never surfaces as an unhandled rejection.
   */
  start(): Promise<ForecastResult>;
  /** The primary's core forecast resolved: the race is the primary's (rule 5); clears the timer. */
  markCore(): void;
}

/** What the handoff race served, and how far the chain had got if met.no served it. */
interface HandoffOutcome {
  result: ForecastResult;
  /** Present only when a timer-started met.no answer was served. */
  metnoStage?: HandoffStage;
}

/** The met.no notes, by the stage the primary chain had reached (design §3). */
const HANDOFF_STAGE_NOTES: Record<HandoffStage, string> = {
  noaa: NOAA_SLOW_METNO_FALLBACK_NOTE,
  'noaa-reject': NOAA_REJECT_METNO_FALLBACK_NOTE,
  'noaa-product': NOAA_PRODUCT_FAILURE_METNO_NOTE,
  openmeteo: METNO_FALLBACK_NOTE
};

/**
 * Run the primary chain of an `auto` forecast with MET Norway handed the
 * forecast at the handoff point (design §1-§2,
 * `.devdocs/plan-forecast-metno-hedged-handoff.md`).
 *
 * One ref'd timer (G114) is armed here, before the chain's first await, for
 * `METNO_BUDGET_RESERVE_MS` before the tool budget ends. It reads the budget
 * once and bounds nothing (G154): every request still takes its deadline from
 * the seam. Its callback keeps this call's async context (G171), so met.no's
 * requests read the dispatch budget. When it fires and the primary's core
 * forecast has not resolved, met.no starts beside the primary. The outcome, at
 * one decision site:
 *
 * 1. The chain resolves first: it is served; a pending met.no is ignored.
 * 2. A timer-started met.no answers while the core is pending: met.no is served.
 * 3. The chain rejects: a timer-started met.no is awaited; it serves, or the
 *    **chain's** error propagates. A rejection that lands at or past the
 *    handoff instant before the timer callback has run starts met.no itself,
 *    as the timer would have. So does a rejection whose retry ladder ended
 *    early on a backoff the budget could not fit (`skippedBackoffMs`), when
 *    that backoff would have reached the handoff instant. Before that instant
 *    the chain's error propagates at once (the contract before the handoff point),
 *    with one exception: with `noaaTimeoutHandsOff` (the summary), a NOAA request
 *    that reached its deadline, or whose connection never opened in any attempt,
 *    before the core forecast starts met.no at once.
 * 4. A timer-started met.no fails: the chain's outcome is final.
 * 5. The core resolved before met.no answered: the chain is served.
 *
 * The loser is never awaited and never aborted. `MetnoService.getForecast`
 * goes through `sharedPull`, which runs the pull on a fresh budget of its own
 * (`runWithFreshToolBudget`): only this call's wait ends at the dispatch
 * budget, and a losing met.no pull can outlive the call and still writes its
 * cache (G195). The timer is cleared on every exit.
 */
async function runWithMetnoHandoff(
  initialStage: HandoffStage,
  remainingMs: number,
  startMetno: () => Promise<ForecastResult>,
  chain: (handoff: MetnoHandoff) => Promise<ForecastResult>,
  noaaTimeoutHandsOff = false
): Promise<HandoffOutcome> {
  let metnoPromise: Promise<ForecastResult> | undefined;
  let startedByTimer = false;
  let coreResolved = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Set by the race below before any timer can fire (both are synchronous here).
  let onTimerStart: ((metno: Promise<ForecastResult>) => void) | undefined;

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const handoff: MetnoHandoff = {
    stage: initialStage,
    get startedByTimer() {
      return startedByTimer;
    },
    start() {
      if (!metnoPromise) {
        metnoPromise = startMetno();
        metnoPromise.catch(() => undefined);
      }
      return metnoPromise;
    },
    // An arrow, so it can be passed on detached as `onCore`.
    markCore: () => {
      coreResolved = true;
      clearTimer();
    }
  };

  // Flags are read and acted on in one synchronous run (G20). The callback is
  // bound to this call's async context explicitly (G171), so met.no reads the
  // dispatch budget whatever timer implementation runs it.
  timer = setTimeout(AsyncResource.bind(() => {
    timer = undefined;
    if (coreResolved || metnoPromise) return;
    startedByTimer = true;
    onTimerStart?.(handoff.start());
  }), Math.max(0, remainingMs - METNO_BUDGET_RESERVE_MS));

  try {
    const primary = chain(handoff);
    return await new Promise<HandoffOutcome>((resolve, reject) => {
      let settled = false;
      const serveMetno = (result: ForecastResult): void => {
        settled = true;
        resolve({ result, metnoStage: handoff.stage });
      };
      onTimerStart = metno => {
        metno.then(
          result => {
            // Rule 2; rule 5 when the core resolved first.
            if (!settled && !coreResolved) serveMetno(result);
          },
          () => undefined // Rule 4: the chain decides.
        );
      };
      primary.then(
        result => {
          if (settled) return;
          settled = true;
          resolve({ result });
        },
        (error: unknown) => {
          if (settled) return;
          // Past the handoff instant, but ahead of a due (or 0 ms) timer
          // callback: the rejection is a microtask and can land first. The
          // monotonic remainder, not the timer, says which side of the handoff
          // point this is (diff-review codex-DR-1). A ladder that ended early
          // because the budget could not fit its backoff counts as having
          // waited that backoff (`skippedBackoffMs`): had it slept, it would
          // still be pending at the handoff instant, as on a ladder that sleeps
          // (triage codex-R1). The flag write and the start are one
          // synchronous run with the timer's (G20).
          if (!startedByTimer && !metnoPromise) {
            const remaining = remainingToolBudgetMs();
            const skipped = skippedBackoffMs(error) ?? 0;
            const noaaTimedOut =
              noaaTimeoutHandsOff &&
              !coreResolved &&
              handoff.stage === 'noaa' &&
              error instanceof ServiceUnavailableError &&
              (error.causeCode === 'ECONNABORTED' || error.causeCode === 'ETIMEDOUT');
            if (noaaTimedOut || (remaining !== undefined && remaining - skipped <= METNO_BUDGET_RESERVE_MS)) {
              clearTimer();
              startedByTimer = true;
              // Rule 3 below awaits it; `start()` carries its own rejection handler.
              void handoff.start();
            }
          }
          if (!startedByTimer) {
            settled = true;
            reject(error);
            return;
          }
          // Rule 3: met.no was handed the forecast; its answer, or the chain's error.
          handoff.start().then(
            result => {
              if (!settled) serveMetno(result);
            },
            () => {
              if (settled) return;
              settled = true;
              reject(error);
            }
          );
        }
      );
    });
  } finally {
    clearTimer();
  }
}

/** What the gated handoff needs besides the chain itself. */
interface AutoForecastChainContext {
  requestedSource: string;
  metnoService: MetnoService | undefined;
  latitude: number;
  longitude: number;
  days: number;
  granularity: 'daily' | 'hourly';
  include_precipitation_probability: boolean;
  prefs: UnitPreferences;
  /** Set by the summary only; see the last parameter of `runWithMetnoHandoff`. */
  noaaTimeoutHandsOff?: boolean;
}

/**
 * Run the daily or hourly primary chain, with the MET Norway handoff armed
 * when the gate holds: an `auto` request, `metnoService` wired, and a tool
 * budget to read. Otherwise the chain runs alone, exactly as before the
 * handoff (forced `source`, no met.no client, a direct call outside a budget
 * run). On a met.no handoff win this inserts the stage's note and logs the one
 * `fell back to MET Norway` warn, with `handoff: true`.
 */
async function runAutoForecastChain(
  ctx: AutoForecastChainContext,
  initialStage: HandoffStage,
  chain: (handoff?: MetnoHandoff) => Promise<ForecastResult>
): Promise<HandoffOutcome> {
  const { requestedSource, metnoService, latitude, longitude } = ctx;
  const remaining = requestedSource === 'auto' && metnoService ? remainingToolBudgetMs() : undefined;
  if (!metnoService || remaining === undefined) {
    return { result: await chain(undefined) };
  }
  const outcome = await runWithMetnoHandoff(
    initialStage,
    remaining,
    () =>
      formatMetnoForecast(
        metnoService,
        latitude,
        longitude,
        ctx.days,
        ctx.granularity,
        ctx.include_precipitation_probability,
        ctx.prefs
      ),
    chain,
    ctx.noaaTimeoutHandsOff
  );
  if (outcome.metnoStage === undefined) {
    return outcome;
  }
  // Logged after met.no served. The text keeps the `fell back to MET Norway`
  // suffix the revisit trigger greps; `handoff: true` separates the timer
  // start from the early immediate path (triage codex-R4).
  logger.warn(
    outcome.metnoStage === 'noaa'
      ? 'NOAA did not answer in time; fell back to MET Norway'
      : 'Open-Meteo did not answer in time; fell back to MET Norway',
    {
      ...redactCoordinatesForLogging(latitude, longitude),
      fallback: true,
      handoff: true
    }
  );
  const { result } = outcome;
  if (result.content.length > 0 && result.content[0]?.type === 'text' && result.content[0].text) {
    result.content[0].text = insertNoteAfterHeading(result.content[0].text, HANDOFF_STAGE_NOTES[outcome.metnoStage]);
  }
  return outcome;
}

/**
 * The one guarded Open-Meteo forecast call, shared by the Open-Meteo arm and
 * the NOAA-reject arm of `handleGetForecast`, so both answer the same
 * Open-Meteo failure the same way. On a transient failure of an `auto` request
 * it answers from MET Norway; otherwise, and when met.no fails too, the
 * original Open-Meteo error propagates.
 *
 * Inserts no note: each arm owns its note, chosen from `servedBy`.
 */
async function openMeteoWithMetnoFallback(
  ctx: OpenMeteoWithMetnoFallbackContext
): Promise<{ result: { content: Array<{ type: string; text: string }> }; servedBy: 'openmeteo' | 'metno' }> {
  const {
    openMeteoService,
    nceiService,
    latitude,
    longitude,
    days,
    granularity,
    include_precipitation_probability,
    include_normals,
    include_astronomy,
    prefs,
    detail,
    acisService,
    countryCode,
    thermalStress,
    metnoService,
    requestedSource,
    handoff
  } = ctx;
  try {
    const result = await formatOpenMeteoForecast(
      openMeteoService,
      nceiService,
      latitude,
      longitude,
      days,
      granularity,
      include_precipitation_probability,
      include_normals,
      include_astronomy,
      prefs,
      detail,
      acisService,
      thermalStress,
      handoff?.markCore,
      countryCode
    );
    return { result, servedBy: 'openmeteo' };
  } catch (error) {
    // **The complement of the NOAA fallback's guard in `handleGetForecast`,
    // and getting it backwards is the whole failure mode.** That one answers "NOAA does
    // not cover this point" — a permanent rejection. This one answers
    // "Open-Meteo is not answering right now" — a transient failure. Swap
    // them and we would fall back on a bad coordinate, hiding our own 400
    // forever, while propagating the outage this exists to cover.
    //
    // Keyed on `isRetryableError`, **not** on `instanceof
    // ServiceUnavailableError || instanceof RateLimitError`: the
    // `instanceof` pair reads as the obvious choice and misses the
    // unclassified-network case, which Open-Meteo maps to a plain
    // `ApiError` with `isRetryable: true`.
    //
    // The `requestedSource !== 'auto'` arm is a copy of the NOAA
    // fallback's own line: a forced `source: "openmeteo"` keeps its error
    // contract, because the caller named that authority.
    if (
      requestedSource !== 'auto' ||
      !metnoService ||
      !(error instanceof Error) ||
      !isRetryableError(error)
    ) {
      throw error;
    }

    // After the handoff point the race in `runWithMetnoHandoff` owns met.no's
    // answer (rule 3): one decision site, one warn.
    if (handoff?.startedByTimer) {
      throw error;
    }

    let fallback: { content: Array<{ type: string; text: string }> };
    try {
      // The handoff's memoised start when one is armed, so a timer firing
      // during this await finds met.no started and asks nothing more.
      fallback = await (handoff
        ? handoff.start()
        : formatMetnoForecast(
            metnoService,
            latitude,
            longitude,
            days,
            granularity,
            include_precipitation_probability,
            prefs
          ));
    } catch {
      // Both down. The **original Open-Meteo error** propagates, not
      // met.no's: the user's error contract is unchanged and met.no's
      // message never surfaces. No fabricated forecast, no
      // empty-but-cheerful render.
      throw error;
    }

    // Logged after the fallback succeeded, so a `fallback: true` warn
    // naming MET Norway means it was actually served — which is the signal
    // the design's revisit trigger reads.
    logger.warn('Open-Meteo failed transiently; fell back to MET Norway', {
      ...redactCoordinatesForLogging(latitude, longitude),
      fallback: true
    });
    return { result: fallback, servedBy: 'metno' };
  }
}

/** From this local hour on, today's block of the daily list says that its values are for the whole day (project limit). */
const LATE_IN_THE_DAY_HOUR = 18;

async function formatOpenMeteoForecast(
  openMeteoService: OpenMeteoService,
  nceiService: NCEIService | undefined,
  latitude: number,
  longitude: number,
  days: number,
  granularity: 'daily' | 'hourly',
  include_precipitation_probability: boolean,
  include_normals: boolean,
  include_astronomy: boolean,
  prefs: UnitPreferences,
  detail: DetailLevel,
  acisService?: AcisService,
  thermalStress?: boolean,
  // The handoff's core instant (design §2); absent, this is the old path.
  onCore?: () => void,
  countryCode?: string
): Promise<{ content: Array<{ type: string; text: string }> }> {
  // Unit labels for output (Open-Meteo returns values already in requested units)
  const tempU = temperatureLabel(prefs);
  const windU = windSpeedLabel(prefs);
  const precipU = precipitationLabel(prefs);

  // Get forecast data from Open-Meteo in the requested units. In a zone with a part hour the last hour of the last
  // day can be in the source's next day, and in every zone after the clock went back inside the range, so an hourly list
  // asks for that day too. The source has 16 days at most.
  const askedMs = Date.now();
  const daysAsked = granularity === 'hourly' && days < 16 &&
    endsBeforeLocalMidnight(zoneNameFromCoords(latitude, longitude), askedMs, days, process.versions.tz)
    ? days + 1
    : days;
  const forecast = await openMeteoService.getForecast(
    latitude,
    longitude,
    daysAsked,
    granularity === 'hourly',
    prefs
  );
  onCore?.();

  const listsHours = granularity === 'hourly' && !!forecast.hourly;

  // Per-day heat-stress / frostbite lines: gated, garnish, never rejects. Empty
  // (and no extra request) unless a day's high or low passes its gate.
  // One clock for these lines and the rows below, read after the last wait.
  let readAtMs: number | undefined;
  const clock = (): number => (readAtMs ??= Date.now());
  const thermalLines = thermalStress
    ? await resolveForecastThermalStress(openMeteoService, latitude, longitude, days, forecast, prefs, clock, { askedMs, daysAsked })
    : new Map<string, string>();

  let output = `# Weather Forecast (${granularity === 'hourly' ? 'Hourly' : 'Daily'})\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  // As on the NOAA path: a missing elevation or a null would print as `NaN` or as sea level.
  if (Number.isFinite(forecast.elevation)) {
    output += `**Elevation:** ${formatElevationFromM(forecast.elevation, prefs)}\n`;
  }
  // One zone for the whole answer, always one that can be read. The hourly list starts at the running hour, so there
  // the offset of the answer decides where the name cannot be read. The heat and cold resolver above does the same for
  // its own answer. The offset of a stored answer is the one of its arrival. The clock is read after the wait.
  const nowMs = clock();
  const timezone = listsHours
    ? clockZoneOfAnswer(forecast.timezone, forecast.utc_offset_seconds, latitude, longitude, forecast.receivedAt ?? nowMs)
    : readableTimezone(forecast.timezone, latitude, longitude);
  // The hourly header prints a name that cannot be read as it came.
  output += `**Timezone:** ${listsHours && hasText(forecast.timezone) ? forecast.timezone : timezone}\n`;
  // The rows of the list: from the running local hour to the end of the days asked for.
  const requested = granularity === 'hourly' && forecast.hourly
    ? hoursOfRequest(
      hoursOnPlaceClock(forecast.hourly, forecast.utc_offset_seconds, timezone, process.versions.tz),
      { zone: timezone, askedMs, nowMs, days, daysAsked }
    )
    : undefined;
  // A stored answer has lost its ended days already. In one that was on its way over midnight they are still there.
  const endedDays = requested?.endedDays ?? 0;
  const daysDropped = (forecast.pastDaysDropped ?? 0) + endedDays;
  const daysLeft = requested && endedDays > 0
    ? new Set(requested.hours.block.time.slice(requested.start).map(time => String(time).slice(0, 10))).size
    : forecast.daily?.time.length;
  const shown = shownDayCount(daysDropped, daysLeft, days);
  output += `**Forecast Days:** ${shown}\n\n`;
  output += pastMidnightLine(daysDropped, shown, days);

  if (requested && forecast.hourly) {
    // Format hourly data (capped by verbosity unless detail="full")
    const { hours: placeHours, start, lastDate } = requested;
    const hourly = placeHours.block;
    // It ends at the last hour with a value: below that the model has run out.
    const end = rowsThroughLastValue(
      hourly.time.length,
      row => hourlyRowHasValue(hourly, row, include_precipitation_probability)
    );
    const remaining = Math.max(0, end - start);
    // `full` has every row: the day on which the clock goes back has 25.
    const numHours = Math.min(remaining, detail === 'full' ? Infinity : detail === 'summary' ? 24 : 48);
    if (detail !== 'full' && remaining > numHours) {
      output += `*Hourly output capped at ${numHours} hours (detail="${detail}"). Use detail="full" for the full ${shown}-day hourly forecast.*\n\n`;
    }

    const missing = missingRows(forecast.hourly.time, forecast.daily?.time, {
      offsetSeconds: forecast.utc_offset_seconds, zone: timezone, zoneData: process.versions.tz,
      ...(daysAsked > days && lastDate && { until: `${addCalendarDays(lastDate, 1)}T00:00` })
    });
    if (missing.any) output += '*Hours are missing from this list: the source left them out, or sent a time that cannot be read.*\n\n';
    output += pressureTrendLines(placeHours.sourceTime, hourly.pressure_msl, start, prefs);
    const visibilityLines = Array.from({ length: numHours }, (_, row) =>
      poorVisibilityLine(finiteSampleAt(hourly.visibility, start + row), forecast.hourly_units?.visibility, prefs)
    );
    if (visibilityLines.some((line) => line !== '')) output += `${POOR_VISIBILITY_NOTE}\n\n`;

    output += coldRainHoursNote(
      Array.from({ length: numHours }, (_, row) => start + row)
        .filter(row => isRainInTheCold(hourly.weather_code?.[row], hourly.temperature_2m?.[row], prefs)).length,
      prefs
    );

    // The note on the values of the hour before stands above the rows and names only what they print.
    const head = output;
    const shownForHour: HourEndingShown = {};
    output = '';
    const hasFixedOffset = Info.normalizeZone(timezone).isUniversal;
    for (let i = start; i < start + numHours; i++) {
      // The label is the clock of the place already. Read again in the zone it could move: old zone data can have a
      // clock change that no longer happens. `UTC` and `GMT` have none, and keep the space that Luxon prints before AM and
      // PM.
      const heading = !isCalendarDate(hourly.time[i])
        ? 'Time not given'
        : !hasFixedOffset && isReadable(hourly.time[i], 'YYYY-MM-DDTHH:MM')
        ? formatWallClockDateTime(hourly.time[i], prefs.timeFormat)
        : formatInTimezone(hourly.time[i], timezone, 'medium', prefs.timeFormat);
      // The hour that comes twice names its zone: 1:00 AM MDT, then 1:00 AM MST.
      const zoneName = placeHours.corrected?.zoneNames[i];
      output += `## ${heading}${zoneName ? ` ${zoneName}` : ''}\n`;

      const temperature = hourly.temperature_2m?.[i];
      if (temperature != null) {
        output += `**Temperature:** ${Math.round(temperature)}${tempU}`;
        const apparentTemperature = hourly.apparent_temperature?.[i];
        if (apparentTemperature != null) {
          output += ` (feels like ${Math.round(apparentTemperature)}${tempU})`;
        }
        output += `\n`;
      }

      const precipitationProbability = hourly.precipitation_probability?.[i];
      if (include_precipitation_probability && precipitationProbability != null) {
        output += `**Precipitation Chance:** ${precipitationProbability}%\n`;
        shownForHour.chance = true;
      }

      const precipitation = hourly.precipitation?.[i];
      if (precipitation != null && precipitation > 0) {
        output += `**Precipitation:** ${formatAmount(precipitation, precipU, 2)}\n`;
        shownForHour.precipitation = true;
      }

      const windSpeed = hourly.wind_speed_10m?.[i];
      if (windSpeed != null) {
        const windDirection = hourly.wind_direction_10m?.[i];
        const windDir = windDirection != null
          ? ` ${getWindDirection(windDirection)}`
          : '';
        output += `**Wind:** ${Math.round(windSpeed)} ${windU}${windDir}\n`;

        const windGusts = hourly.wind_gusts_10m?.[i];
        if (windGusts != null && isSignificantGust(windGusts, windSpeed)) {
          output += `**Wind Gusts:** ${Math.round(windGusts)} ${windU}\n`;
          shownForHour.gusts = true;
        }
      }

      const relativeHumidity = hourly.relative_humidity_2m?.[i];
      if (relativeHumidity != null) {
        output += `**Humidity:** ${relativeHumidity}%\n`;
      }

      output += visibilityLines[i - start];

      const weatherCode = hourly.weather_code?.[i];
      if (weatherCode != null) {
        output += `**Conditions:** ${openMeteoService.getWeatherDescription(weatherCode)}\n`;
        shownForHour.wetConditions ||= isPrecipitationCode(weatherCode);
      }

      output += `\n`;
    }
    output = head + hourEndingNote(shownForHour) + output;

    if (remaining === 0) {
      // The line above says it when every day has ended.
      if (shown > 0) output += NO_FORECAST_VALUES_LINE;
    } else if (numHours === remaining) {
      // Only below a list that reaches the cut, counted against the hours that `full` would list.
      output += missingRowsLine(hourly.time.length - start - remaining + hoursAfterLastRow(placeHours), 'hour');
    }

    // Hourly has no day headings, so both day blocks stand after the rows. Each covers the whole requested
    // range, not only the hours the display cap shows. The snow block counts today from the first row; the
    // heat and cold block counts all of today.
    output += renderSnowAndFreezingLevelByDay(hourly, forecast.hourly_units, forecast.elevation, start, prefs, missing.on);
    const today = endedDays > 0 ? localHourOf(nowMs, timezone)?.slice(0, 10) ?? '' : '';
    output += renderThermalStressByDay(new Map([...thermalLines].filter(([date]) => date >= today)), timezone);
  } else if (forecast.daily) {
    // Format daily data with sunrise/sunset
    const daily = forecast.daily;
    const listedDays = Math.min(daily.time.length, days);
    // Below the last day with a value the model has run out.
    const numDays = rowsThroughLastValue(
      listedDays,
      row => dailyRowHasValue(daily, row, include_precipitation_probability)
    );
    // '' for a date that cannot be read, so that no other date is made up for it
    const dates = daily.time.map(date => (isCalendarDate(date) ? date : ''));
    output += clockChangeLine(dates.slice(0, numDays), forecast.utc_offset_seconds, forecast.timezone, process.versions.tz, true);
    // Printed in the zone of the place: for the zone `UTC` Luxon puts another space (U+202F) before AM and PM.
    const sunTime = (time: string): DateTime => DateTime.fromISO(
      sunOnPlaceClock(time, dates, forecast.utc_offset_seconds, forecast.timezone, process.versions.tz),
      { zone: timezone }
    );

    // The moon and twilight times are instants, so they need the zone's present rules (`zoneRules.ts`), taken at
    // noon of the day. The sun times beside them come from Open-Meteo as wall clock.
    const astronomyZone = (date: string): string =>
      presentZone(timezone, DateTime.fromISO(`${date}T12:00`, { zone: timezone }).toMillis(), process.versions.tz);
    let astronomyIncomplete = false;
    const clockHour = localHourOf(nowMs, timezone) ?? '';
    for (let i = 0; i < numDays; i++) {
      // Open-Meteo returns location-local naive timestamps; parse directly in the
      // forecast timezone to avoid a double offset shift via the server's zone
      const dt = DateTime.fromISO(dates[i], { zone: timezone });
      output += `## ${dates[i] ? dt.toLocaleString({ weekday: 'long', month: 'long', day: 'numeric' }) : DATE_NOT_GIVEN}\n`;
      if (dates[i] !== '' && dates[i] === clockHour.slice(0, 10) && Number(clockHour.slice(11)) >= LATE_IN_THE_DAY_HOUR) {
        const ahead = toolText(' For the hours ahead, use `get_forecast` with `granularity: "hourly"`.');
        output += `*These values are for the whole day, and part of it is over.${ahead}*\n`;
      }

      // A day the model did not publish drops only its own half; the survivor
      // still renders, and the separator appears only when both are present.
      const tempHigh = daily.temperature_2m_max?.[i];
      const tempLow = daily.temperature_2m_min?.[i];
      if (tempHigh != null || tempLow != null) {
        let line = `**Temperature:**`;
        if (tempHigh != null) line += ` High ${Math.round(tempHigh)}${tempU}`;
        if (tempHigh != null && tempLow != null) line += ` /`;
        if (tempLow != null) line += ` Low ${Math.round(tempLow)}${tempU}`;
        output += `${line}\n`;
      }

      const feelsHigh = daily.apparent_temperature_max?.[i];
      const feelsLow = daily.apparent_temperature_min?.[i];
      if (feelsHigh != null || feelsLow != null) {
        let line = `**Feels Like:**`;
        if (feelsHigh != null) line += ` High ${Math.round(feelsHigh)}${tempU}`;
        if (feelsHigh != null && feelsLow != null) line += ` /`;
        if (feelsLow != null) line += ` Low ${Math.round(feelsLow)}${tempU}`;
        output += `${line}\n`;
      }

      // Include sunrise/sunset data with timezone
      const noSunTimes = polarSunLine(dates[i], daily.sunrise?.[i], daily.sunset?.[i]);
      if (noSunTimes !== null) {
        output += noSunTimes;
      }
      if (noSunTimes === null && daily.sunrise?.[i]) {
        const sunrise = sunTime(daily.sunrise[i]);
        output += `**Sunrise:** ${formatLuxonTime(sunrise, prefs)}\n`;
      }

      if (noSunTimes === null && daily.sunset?.[i]) {
        const sunset = sunTime(daily.sunset[i]);
        // Open-Meteo gives a sunset after midnight the date of the next day. Read from the printed time, which the clock
        // of the place can move back over midnight. Two dates that cannot be read are both null, so they are not compared.
        const nextDay = dates[i] !== '' && sunset.toISODate() === dt.plus({ days: 1 }).toISODate();
        output += `**Sunset:** ${formatLuxonTime(sunset, prefs)}${nextDay ? ' (next day)' : ''}\n`;
      }

      // Astronomy block: moon phase/rise/set and twilight, right after the sun lines
      if (include_astronomy) {
        const localDay = DateTime.fromISO(dates[i], { zone: astronomyZone(dates[i]) });
        const day = astronomyText(() => formatAstronomyBlock(computeDayAstronomy(latitude, longitude, localDay), prefs));
        output += day ?? '';
        astronomyIncomplete ||= day === null;
      }

      const daylightDuration = daily.daylight_duration?.[i];
      if (daylightDuration != null) {
        const hours = Math.floor(daylightDuration / 3600);
        const minutes = Math.floor((daylightDuration % 3600) / 60);
        output += `**Daylight Duration:** ${hours}h ${minutes}m\n`;
      }

      const precipitationProbabilityMax = daily.precipitation_probability_max?.[i];
      if (include_precipitation_probability && precipitationProbabilityMax != null) {
        output += `**Precipitation Chance:** ${precipitationProbabilityMax}%\n`;
      }

      const precipitationSum = daily.precipitation_sum?.[i];
      if (precipitationSum != null && precipitationSum > 0) {
        output += `**Precipitation:** ${formatAmount(precipitationSum, precipU, 2)}\n`;
        const wetHours = finiteSampleAt(daily.precipitation_hours, i);
        if (wetHours !== undefined && Math.round(wetHours) >= 1) {
          output += `**Hours with Precipitation:** ${Math.round(wetHours)}\n`;
        }
      }

      output += precipitationTypeLine(daily, i, prefs) ?? '';

      const maxWindSpeed = daily.wind_speed_10m_max?.[i];
      if (maxWindSpeed != null) {
        const dominantWindDirection = daily.wind_direction_10m_dominant?.[i];
        const windDir = dominantWindDirection != null
          ? ` ${getWindDirection(dominantWindDirection)}`
          : '';
        output += `**Wind:** ${Math.round(maxWindSpeed)} ${windU}${windDir}\n`;

        const maxWindGusts = daily.wind_gusts_10m_max?.[i];
        if (maxWindGusts != null && isSignificantGust(maxWindGusts, maxWindSpeed)) {
          output += `**Wind Gusts:** ${Math.round(maxWindGusts)} ${windU}\n`;
        }
      }

      const dailyWeatherCode = daily.weather_code?.[i];
      if (dailyWeatherCode != null) {
        const skyCode = dailySkyCode(dailyWeatherCode, finiteSampleAt(daily.cloud_cover_mean, i), {
          sunshine: finiteSampleAt(daily.sunshine_duration, i),
          daylight: finiteSampleAt(daily.daylight_duration, i)
        });
        output += `**Conditions:** ${openMeteoService.getWeatherDescription(skyCode)}\n`;
      }
      output += coldRainDayLine(daily, i, prefs);

      const uvIndexMax = daily.uv_index_max?.[i];
      if (uvIndexMax != null) {
        output += `**UV Index:** ${uvIndexMax.toFixed(1)}\n`;
      }

      output += thermalLines.get(daily.time[i]) ?? '';

      output += `\n`;
    }

    output += numDays === 0 ? NO_FORECAST_VALUES_LINE : missingRowsLine(listedDays - numDays, 'day');

    // Next full/new moon: once per response, anchored at the first forecast day
    if (include_astronomy && numDays > 0) {
      const firstZone = astronomyZone(dates[0]);
      const firstDay = DateTime.fromISO(dates[0], { zone: firstZone });
      const quarters = astronomyText(() => formatNextQuarters(nextMoonQuarters(firstDay), firstZone));
      output += quarters === null ? '' : `${quarters}\n`;
      output += astronomyIncomplete || quarters === null ? ASTRONOMY_INCOMPLETE_LINE : '';
    }
  }

  output += `---\n`;
  output += `*Data source: Open-Meteo (Global)*\n`;

  // Add climate normals if requested and for daily forecasts only
  if (include_normals && granularity === 'daily' && forecast.daily) {
    // Get the first forecast day
    const firstDay = forecast.daily.time[0];
    // A date-only string names the location's day; read it in that zone.
    const normalsDay = isCalendarDate(firstDay) ? getDateComponents(firstDay, timezone) : null;
    if (normalsDay) {
      const { month, day } = normalsDay;

      // Get forecasted high/low for comparison (first day)
      const firstDayHigh = forecast.daily.temperature_2m_max?.[0];
      const firstDayLow = forecast.daily.temperature_2m_min?.[0];
      const currentTemps = {
        high: firstDayHigh != null ? Math.round(firstDayHigh) : undefined,
        low: firstDayLow != null ? Math.round(firstDayLow) : undefined
      };

      const normalsSection = await renderNormalsSection(
        openMeteoService,
        nceiService,
        latitude,
        longitude,
        month,
        day,
        currentTemps,
        prefs,
        acisService,
        countryCode
      );

      // US temperature records: independent of the normals fetch above (D4/A5)
      // — a records line can render even if normals failed, and vice versa.
      let recordsLine: string | undefined;
      if (isInUS(latitude, longitude) && acisService) {
        try {
          recordsLine = await getRecordsLine(acisService, latitude, longitude, month, day, prefs, countryCode);
        } catch {
          // getRecordsLine never throws, but stay defensive per D4 — records
          // must never fail the primary forecast response.
        }
      }
      output += composeClimateSection(normalsSection, recordsLine);
    }
  }

  return {
    content: [
      {
        type: 'text',
        text: output
      }
    ]
  };
}

// ---------------------------------------------------------------------------
// Multi-model comparison rendering (D5)
// ---------------------------------------------------------------------------

/**
 * Short display names for the curated comparison models, used in per-day
 * lines and dissenter callouts. Keyed by the Open-Meteo model id.
 */
const MODEL_SHORT_NAMES: Record<string, string> = {
  gfs_seamless: 'GFS',
  ecmwf_ifs025: 'ECMWF',
  icon_seamless: 'ICON',
  gem_seamless: 'GEM',
  ukmo_seamless: 'UKMO'
};

/** Long-form model names with their issuing centre, for the header line. */
const MODEL_LONG_NAMES: Record<string, string> = {
  gfs_seamless: 'GFS (NOAA)',
  ecmwf_ifs025: 'ECMWF IFS',
  icon_seamless: 'ICON (DWD)',
  gem_seamless: 'GEM (Canada)',
  ukmo_seamless: 'UKMO (UK Met Office)'
};

function modelShortName(model: string): string {
  return MODEL_SHORT_NAMES[model] ?? model;
}

/** Human label for a coarse weather-code bucket (see `weatherCodeBucket`). */
const BUCKET_LABELS: Record<WeatherCodeBucket, string> = {
  clear: 'clear',
  cloudy: 'cloudy',
  fog: 'fog',
  rain: 'rain',
  snow: 'snow',
  thunderstorm: 'thunderstorms',
  other: 'mixed conditions'
};

/** Round a displayed temperature/wind figure the way the standard views do. */
function r0(value: number): string {
  return `${Math.round(value)}`;
}

/**
 * Render a min–max range, collapsing to a single figure when every model
 * agreed exactly — "82–82°F" reads as a formatting bug, "82°F" reads as
 * unanimity.
 */
function rangeText(min: number, max: number, unit: string): string {
  return Math.round(min) === Math.round(max)
    ? `${r0(min)}${unit}`
    : `${r0(min)}–${r0(max)}${unit}`;
}

function precipRangeText(min: number, max: number, unit: string): string {
  return min.toFixed(2) === max.toFixed(2)
    ? `${min.toFixed(2)} ${unit}`
    : `${min.toFixed(2)}–${max.toFixed(2)} ${unit}`;
}

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? singular : pluralForm;
}

/** `1 member`, `5 members`. */
function countOf(count: number, noun: string): string {
  return `${count} ${plural(count, noun, `${noun}s`)}`;
}

/** The count behind a range, when fewer gave a value than the line or heading says; else nothing. */
function shortCount(count: number, of: number, noun: string): string {
  return count < of ? ` (${countOf(count, noun)})` : '';
}

/** `2 of 10 members gave an amount`. */
function gaveAnAmount(count: number, of: number, noun: string): string {
  return `${count} of ${of} ${noun}s gave an amount`;
}

/** The same for the models whose amounts count for the agreement: those that gave a high. */
function modelsWithAmount({ comparedAmounts, participantCount, totalModels }: DayComparison): string {
  return participantCount < totalModels
    ? `${comparedAmounts} of the ${participantCount} models with a daily high gave an amount`
    : gaveAnAmount(comparedAmounts, totalModels, 'model');
}

/** The end of a day's short line: nothing, or that the word is for the temperature only, and why. */
function shortBasis(compared: boolean, reason: string): string {
  return compared ? '' : ` on temperature only, precipitation not known (${reason})`;
}

/** Said beside the agreement word of a day on which all models are wet with amounts far apart. */
const AMOUNTS_DIFFER = 'precipitation amounts differ widely';

/** What the agreement word of a day says about its precipitation: amounts far apart, rain against snow, both, or `''`. */
function precipitationDifference({ amountsDiffer, kindsDiffer }: DayComparison['precipitation']): string {
  return [amountsDiffer && AMOUNTS_DIFFER, kindsDiffer && 'some models give rain and others snow'].filter(Boolean).join('; ');
}

/**
 * The end of a precipitation line when at least a tenth of the models or members have rain or snow in their
 * weather code but too little to count: without it the line contradicts the Conditions line below it.
 */
function lightPrecipitationText(lightCount: number, of: number, prefs: UnitPreferences): string {
  if (lightCount === 0 || lightCount * 10 < of) return '';
  return `; ${lightCount} ${plural(lightCount, 'shows', 'show')} rain or snow of less than ` +
    `${precipThreshold(prefs.precipitation)} ${precipitationLabel(prefs)}, not counted here`;
}

/** Words for a day with no weather code from any model or member. */
const NO_CONDITIONS = 'conditions not given';

/** Capitalize the first character, for a label that opens a rendered line. */
function sentenceCase(text: string): string {
  return text.length === 0 ? text : text[0].toUpperCase() + text.slice(1);
}

/**
 * Overall-agreement sentence shown under the header. Built deterministically
 * from the per-day labels: a leading run of good days is called out where one
 * exists, otherwise the day counts are stated plainly. The maximum daily-high
 * spread is always given so the reader can size the disagreement themselves.
 * `shown` is the header's count of days: days cut at the end are not "all" either.
 */
function overallAgreementLine(
  result: ModelComparisonResult,
  shown: number,
  timezone: string,
  tempU: string,
  withDate: boolean
): string {
  const days = result.days;
  const assessable = days.filter(d => d.participantCount >= 2);
  const good = assessable.filter(d => d.agreement === 'Good').length;
  const moderate = assessable.filter(d => d.agreement === 'Moderate').length;
  const low = assessable.filter(d => d.agreement === 'Low').length;

  if (assessable.length === 0) {
    return `**Model agreement:** Not assessable — too few models returned data for these days.\n`;
  }

  const maxSpread = Math.max(...assessable.map(d => d.temperature.high.range));
  const spreadText = `temperature spread up to ${r0(maxSpread)}${tempU}`;

  // Days whose word rests on the temperature alone are never counted as agreement on the whole.
  const partial = assessable.filter(d => !d.precipitationCompared).length;
  if (partial > 0) {
    return `**Model agreement:** ${partialBasisSummary('models', partial, assessable.length,
      `${good} good, ${moderate} moderate, ${low} low`,
      assessable.some(d => !d.precipitationCompared && d.precipitation.kindsDiffer))} (${spreadText}).\n`;
  }

  let summary: string;
  if (good === assessable.length) {
    summary = assessable.length === shown
      ? `Good across all ${assessable.length} ${plural(assessable.length, 'day', 'days')}`
      : `Good on the ${assessable.length} of ${shown} days that could be compared`;
  } else {
    // Leading run of good days — the practically useful shape of the answer
    // ("trust the next three days, watch the weekend").
    let run = 0;
    while (run < days.length && days[run].participantCount >= 2 && days[run].agreement === 'Good' && isCalendarDate(days[run].date)) {
      run++;
    }
    if (run > 0) {
      summary = `Good through ${shortDayLabel(days[run - 1].date, timezone, withDate)}, then `;
      summary += low > 0
        ? `diverging — ${low} low-agreement ${plural(low, 'day', 'days')}`
        : `less certain — ${moderate} moderate ${plural(moderate, 'day', 'days')}`;
    } else {
      summary = `Mixed across ${assessable.length} ${plural(assessable.length, 'day', 'days')} — `;
      summary += `${good} good, ${moderate} moderate, ${low} low`;
    }
  }

  return `**Model agreement:** ${summary} (${spreadText}).\n`;
}

/** The summary of a range in which some or all days could be compared on temperature alone. */
function partialBasisSummary(who: string, partial: number, total: number, counts: string, countsKinds = false): string {
  return `Not known for the whole. Precipitation could not be compared on ${partial} of ${total} ${plural(total, 'day', 'days')} ` +
    `because too few ${who} gave an amount; there the word ${countsKinds ? 'does not count the amounts' : 'is for temperature only'}. By day: ${counts}`;
}

/** The label of a day whose date cannot be read, as in the daily forecast. The day's values stay. */
const DATE_NOT_GIVEN = 'Date not given';

function fullDayLabel(date: string, timezone: string): string {
  if (!isCalendarDate(date)) return DATE_NOT_GIVEN;
  return DateTime.fromISO(date, { zone: timezone }).toLocaleString({
    weekday: 'long',
    month: 'long',
    day: 'numeric'
  });
}

/** Past this many listed days a weekday stands for two dates. */
const WEEKDAY_ONLY_MAX_DAYS = 7;

/** `Wed`, or `Wed, Dec 30` with the date. */
function shortDayLabel(date: string, timezone: string, withDate: boolean): string {
  if (!isCalendarDate(date)) return DATE_NOT_GIVEN;
  return DateTime.fromISO(date, { zone: timezone }).toLocaleString(
    withDate ? { weekday: 'short', month: 'short', day: 'numeric' } : { weekday: 'short' }
  );
}

/**
 * One compact line per day for `detail: "summary"`.
 */
function summaryDayLine(
  day: DayComparison,
  timezone: string,
  tempU: string,
  describeCode: (code: number) => string,
  withDate: boolean
): string {
  const label = shortDayLabel(day.date, timezone, withDate);
  if (day.participantCount < 2) {
    return `- **${label}:** only ${day.participantCount} ${plural(day.participantCount, 'model', 'models')} with data\n`;
  }
  const blend = day.bestMatch?.code ?? null;
  const conditions = day.conditions.participantCount === 0
    ? NO_CONDITIONS
    : blend !== null ? describeCode(blend) : BUCKET_LABELS[day.conditions.bucket];
  const highs = rangeText(day.temperature.high.min, day.temperature.high.max, tempU);
  const models = shortCount(day.participantCount, day.totalModels, 'model');
  const difference = precipitationDifference(day.precipitation);
  const basis = !difference
    ? shortBasis(day.precipitationCompared, modelsWithAmount(day))
    : `, ${difference}${day.precipitationCompared ? '' : `; amounts not known (${modelsWithAmount(day)})`}`;
  return `- **${label}:** ${conditions}, high ${highs}${models} — ${day.agreement} agreement${basis}\n`;
}

/**
 * Full per-day block for `detail: "standard"` and `"full"` (the D5 sketch).
 */
function standardDayBlock(
  day: DayComparison,
  timezone: string,
  detail: DetailLevel,
  includeProbability: boolean,
  prefs: UnitPreferences,
  describeCode: (code: number) => string
): string {
  const tempU = temperatureLabel(prefs);
  const windU = windSpeedLabel(prefs);
  const precipU = precipitationLabel(prefs);

  // Reduced participation is stated in the heading so a shorter spread is
  // never mistaken for stronger agreement.
  const countSuffix = day.participantCount < day.totalModels
    ? ` (${day.participantCount} of ${day.totalModels} models)`
    : '';
  let output = `## ${fullDayLabel(day.date, timezone)}${countSuffix}\n`;

  if (day.bestMatch) {
    const low = day.bestMatch.low !== null ? ` / Low ${r0(day.bestMatch.low)}${tempU}` : '';
    const conditions = day.bestMatch.code !== null ? ` — ${describeCode(day.bestMatch.code)}` : '';
    output += `**Best match:** High ${r0(day.bestMatch.high)}${tempU}${low}${conditions}\n`;
  }

  // A single model is not a spread. Say so rather than rendering a zero-width
  // range that would read as perfect agreement.
  if (day.participantCount < 2) {
    output += `*Only ${day.participantCount} ${plural(day.participantCount, 'model', 'models')} returned data for this day — no spread to compare.*\n\n`;
    return output;
  }

  let agreementLine = `**Agreement:** ${day.agreement}`;
  if (day.temperature.outlierModel) {
    agreementLine += ` — driven by ${modelShortName(day.temperature.outlierModel)}`;
  } else if (day.temperature.outlierUnnamed) {
    agreementLine += ` — models broadly split`;
  }
  const difference = precipitationDifference(day.precipitation);
  if (difference) {
    const named = day.temperature.outlierModel !== undefined || day.temperature.outlierUnnamed;
    agreementLine += `${named ? ';' : ' —'} ${difference}`;
  }
  if (!day.precipitationCompared) {
    agreementLine += ` (${difference ? 'agreement on the amounts' : 'temperature only; agreement on precipitation'} is not known, because ${modelsWithAmount(day)})`;
  }
  output += `${agreementLine}\n`;

  const high = day.temperature.high;
  let tempLine = `**Temperature (${high.count} ${plural(high.count, 'model', 'models')}):** `;
  tempLine += `high ${rangeText(high.min, high.max, tempU)} (spread ${r0(high.range)}${tempU} — ${day.temperature.band})`;
  if (day.temperature.low.count > 0) {
    tempLine += `, low ${rangeText(day.temperature.low.min, day.temperature.low.max, tempU)}`;
    tempLine += shortCount(day.temperature.low.count, high.count, 'model');
  } else {
    tempLine += ', low not given';
  }
  output += `${tempLine}\n`;

  const precip = day.precipitation;
  if (precip.wetParticipantCount > 0) {
    let precipLine = `**Precipitation:** ${precip.wetCount} of ${precip.wetParticipantCount} models `;
    precipLine += `${plural(precip.wetCount, 'predicts', 'predict')} measurable precipitation`;
    if (precip.wetCount > 0) {
      // The amount range covers only the models predicting precipitation.
      // Including the dry ones would pin every minimum to 0.00 and make a
      // confident 0.20–0.31 in forecast read as "anywhere from nothing".
      // "Wet" is a >= threshold test, so the wetCount largest values are
      // exactly the wet set.
      const wetValues = precip.perModelSum
        .map(v => v.value)
        .sort((a, b) => b - a)
        .slice(0, precip.wetCount);
      precipLine += ` (${precipRangeText(Math.min(...wetValues), Math.max(...wetValues), precipU)})`;
    }
    precipLine += lightPrecipitationText(precip.lightCount, precip.wetParticipantCount, prefs);
    if (includeProbability && precip.probability && precip.probability.count > 0) {
      precipLine += `; probability ${r0(precip.probability.min)}–${r0(precip.probability.max)}%`;
      precipLine += ` (${precip.probability.count} ${plural(precip.probability.count, 'model', 'models')})`;
    }
    output += `${precipLine}\n`;
  }

  if (day.wind.max.count > 0) {
    const models = shortCount(day.wind.max.count, day.participantCount, 'model');
    output += `**Wind:** max ${rangeText(day.wind.max.min, day.wind.max.max, ` ${windU}`)}${models}\n`;
  } else {
    output += '**Wind:** not given\n';
  }

  if (day.conditions.participantCount > 0) {
    let conditionsLine = `**Conditions:** ${day.conditions.count} of ${day.conditions.participantCount} models `;
    conditionsLine += BUCKET_LABELS[day.conditions.bucket];
    if (day.conditions.dissenters.length > 0) {
      const named = day.conditions.dissenters
        .map(d => `${modelShortName(d.model)}: ${describeCode(d.code)}`)
        .join('; ');
      conditionsLine += `; ${named}`;
    }
    output += `${conditionsLine}\n`;
  } else {
    output += '**Conditions:** not given\n';
  }
  // Only beside an amount above zero, here and in the ensemble view.
  output += coldRainSpreadLine(
    precip.wetCount > 0 && (isRainCode(day.bestMatch?.code) || day.conditions.perModel.some(({ code }) => isRainCode(code))),
    Math.max(high.max, day.bestMatch?.high ?? -Infinity),
    prefs
  );

  // detail="full" adds the per-model values behind each range — still one
  // compact line per variable group, never six full forecasts (D1).
  if (detail === 'full') {
    if (day.temperature.perModelHigh.length > 0) {
      const highs = day.temperature.perModelHigh.map(v => `${modelShortName(v.model)} ${r0(v.value)}`).join(', ');
      output += `**Per-model highs:** ${highs} ${tempU}\n`;
    }
    if (day.temperature.perModelLow.length > 0) {
      const lows = day.temperature.perModelLow.map(v => `${modelShortName(v.model)} ${r0(v.value)}`).join(', ');
      output += `**Per-model lows:** ${lows} ${tempU}\n`;
    }
    if (day.precipitation.perModelSum.length > 0) {
      const sums = day.precipitation.perModelSum.map(v => `${modelShortName(v.model)} ${amountNumber(v.value, 2)}`).join(', ');
      output += `**Per-model precipitation:** ${sums} ${precipU}\n`;
    }
    if (day.wind.perModel.length > 0) {
      const winds = day.wind.perModel.map(v => `${modelShortName(v.model)} ${r0(v.value)}`).join(', ');
      output += `**Per-model wind:** ${winds} ${windU}\n`;
    }
  }

  output += `\n`;
  return output;
}

/**
 * Format a multi-model agreement comparison for `get_forecast`'s
 * `compare_models` flag (design D5). Summarizes agreement and divergence
 * across the curated global model set — deliberately never N full forecasts.
 *
 * The honest-framing footer follows the FIRMS hotspots-not-incidents / GloFAS
 * model-not-gauge / Fosberg derived-not-official precedents: a tight spread is
 * a proxy for confidence, not a guarantee of accuracy.
 */
async function formatModelComparisonForecast(
  openMeteoService: OpenMeteoService,
  latitude: number,
  longitude: number,
  days: number,
  includeProbability: boolean,
  prefs: UnitPreferences,
  detail: DetailLevel
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const tempU = temperatureLabel(prefs);

  // Contract, not garnish (D7) — a transport failure propagates sanitized
  // rather than degrading to a plain single-model forecast.
  const response = await openMeteoService.getModelComparison(latitude, longitude, days, prefs);

  const comparison = buildModelComparison(response.daily, prefs.temperature, prefs.precipitation);

  // Fewer than 2 surviving comparison models, or nothing left after trimming,
  // is not a comparison — say so rather than render a one-model "spread" (D7).
  const survivingModels = comparison.totalModels - comparison.droppedModels.length;
  if (survivingModels < 2 || comparison.days.length === 0) {
    throw new DataNotFoundError('OpenMeteo', 'Model comparison data is unavailable for this location');
  }

  const timezone = readableTimezone(response.timezone, latitude, longitude);
  const describeCode = (code: number): string => openMeteoService.getWeatherDescription(code);

  const comparedModels = COMPARISON_MODELS.filter(
    m => m !== 'best_match' && !comparison.droppedModels.includes(m)
  );

  let output = `# Weather Forecast (Model Comparison)\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  output += `**Timezone:** ${timezone}\n`;
  // Counted before the trailing trim, which has its own note below.
  const shown = shownDayCount(response.pastDaysDropped, response.daily.time.length, days);
  output += `**Forecast Days:** ${shown}\n`;
  output += `**Models compared:** ${comparedModels.map(m => MODEL_LONG_NAMES[m] ?? m).join(', ')}\n`;
  output += `**Reference:** Open-Meteo best_match blend\n\n`;
  output += pastMidnightLine(response.pastDaysDropped, shown, days);
  output += clockChangeLine(comparison.days.map(day => day.date), response.utc_offset_seconds, response.timezone, process.versions.tz, false);

  // Never trust the HTTP 200 — a model can return all-null arrays at a given
  // location (live-verified), and silently comparing four models under a
  // "5 models" heading would overstate the sample.
  if (comparison.droppedModels.length > 0) {
    const dropped = comparison.droppedModels.map(modelShortName).join(', ');
    output += `*${dropped} returned no data for this location and ${plural(comparison.droppedModels.length, 'was', 'were')} excluded.*\n\n`;
  }

  const withDate = comparison.days.length > WEEKDAY_ONLY_MAX_DAYS;
  output += overallAgreementLine(comparison, shown, timezone, tempU, withDate);
  output += `\n`;

  if (detail === 'summary') {
    for (const day of comparison.days) {
      output += summaryDayLine(day, timezone, tempU, describeCode, withDate);
    }
    output += `\n`;
  } else {
    for (const day of comparison.days) {
      output += standardDayBlock(day, timezone, detail, includeProbability, prefs, describeCode);
    }
  }

  if (comparison.trimmedDays > 0) {
    output += `*Note: ${comparison.trimmedDays} further ${plural(comparison.trimmedDays, 'day', 'days')} beyond most models' horizon ${plural(comparison.trimmedDays, 'was', 'were')} omitted*\n\n`;
  }

  // Not every model publishes every product — UKMO has no precipitation
  // probability at all, so a short probability count is expected, not a fault.
  const probabilityShort = comparison.days.some(
    d => d.precipitation.wetParticipantCount > 0 &&
      (d.precipitation.probability?.count ?? 0) < d.precipitation.wetParticipantCount
  );
  if (includeProbability && probabilityShort) {
    output += `*Not every model publishes a precipitation probability (UKMO does not), so probability counts can be lower than the model count.*\n\n`;
  }

  output += `---\n`;
  let footer = `*Data source: Open-Meteo (Global). Compared models: `;
  footer += `${comparedModels.map(modelShortName).join(', ')}; reference line is Open-Meteo's `;
  footer += `best_match blend (not counted in spreads). Forecast spread across models is a proxy `;
  footer += `for uncertainty, not a guarantee — a tight spread can still be wrong. Model run times `;
  footer += `differ and are not shown.`;
  if (isInUS(latitude, longitude)) {
    footer += ` The NOAA/NWS point forecast is not among the compared models.`;
  }
  footer += `*\n`;
  output += footer;

  return { content: [{ type: 'text', text: output }] };
}

/**
 * Overall-confidence sentence shown under the ensemble header. Built
 * deterministically from the per-day labels, mirroring
 * `overallAgreementLine`'s shape: a leading run of high-confidence days is
 * called out where one exists, otherwise the day counts are stated plainly.
 * The widest daily-high interquartile spread is always given so the reader
 * can size the uncertainty themselves.
 */
function ensembleOverallLine(
  result: EnsembleSpreadResult,
  shown: number,
  timezone: string,
  tempU: string,
  withDate: boolean
): string {
  const days = result.days;
  const assessable = days.filter(d => d.temperatureCompared);
  const high = assessable.filter(d => d.confidence === 'High').length;
  const moderate = assessable.filter(d => d.confidence === 'Moderate').length;
  const low = assessable.filter(d => d.confidence === 'Low').length;

  if (assessable.length === 0) {
    return `**Forecast confidence:** Not assessable — too few members returned data for these days.\n`;
  }

  const maxSpread = Math.max(...assessable.map(d => d.temperature.high.p75 - d.temperature.high.p25));
  const spreadText = `temperature spread up to ${r0(maxSpread)}${tempU}`;

  const partial = assessable.filter(d => !d.precipitationCompared).length;
  if (partial > 0) {
    return `**Forecast confidence:** ${partialBasisSummary('members', partial, assessable.length,
      `${high} high, ${moderate} moderate, ${low} low`)} (${spreadText}).\n`;
  }

  let summary: string;
  if (high === assessable.length) {
    summary = assessable.length === shown
      ? `High across all ${assessable.length} ${plural(assessable.length, 'day', 'days')}`
      : `High on the ${assessable.length} of ${shown} days that could be compared`;
  } else {
    // Leading run of high-confidence days — the practically useful shape of
    // the answer ("trust the next three days, watch the weekend").
    let run = 0;
    while (run < days.length && days[run].temperatureCompared && days[run].confidence === 'High' && isCalendarDate(days[run].date)) {
      run++;
    }
    if (run > 0) {
      summary = `High through ${shortDayLabel(days[run - 1].date, timezone, withDate)}, then `;
      summary += low > 0
        ? `decreasing — ${low} low-confidence ${plural(low, 'day', 'days')}`
        : `less certain — ${moderate} moderate ${plural(moderate, 'day', 'days')}`;
    } else {
      summary = `Mixed across ${assessable.length} ${plural(assessable.length, 'day', 'days')} — `;
      summary += `${high} high, ${moderate} moderate, ${low} low`;
    }
  }

  return `**Forecast confidence:** ${summary} (${spreadText}).\n`;
}

/** Whom a share of the weather codes counts: the members, or only those that gave a code. */
function codeMembers(day: EnsembleDay): string {
  const given = day.conditions.participantCount;
  return given < day.totalMembers ? `the ${given} of ${day.totalMembers} members with a weather code` : 'members';
}

/**
 * One compact line per day for `detail: "summary"`.
 */
function ensembleSummaryDayLine(
  day: EnsembleDay,
  timezone: string,
  tempU: string,
  describeCode: (code: number) => string,
  withDate: boolean
): string {
  const label = shortDayLabel(day.date, timezone, withDate);
  if (day.participantCount < 2) {
    return `- **${label}:** only ${day.participantCount} ${plural(day.participantCount, 'member', 'members')} with data\n`;
  }
  // The percentage counts members in the MODAL bucket, so the words it is
  // attached to have to be that bucket's. The control run's nicer wording is
  // borrowed only when the control falls in the modal bucket too — otherwise
  // the line would read "Slight rain (74% of members)" on a day when 74% of
  // members are cloudy and only 26% forecast rain.
  const controlBucket = day.control?.code != null ? weatherCodeBucket(day.control.code) : undefined;
  // Bucket labels are written lowercase because their other use is mid-sentence
  // ("74% of members cloudy"); here the label opens the line beside capitalized
  // control descriptions, so it is sentence-cased to match.
  const words = controlBucket === day.conditions.bucket && day.control?.code != null
    ? describeCode(day.control.code)
    : sentenceCase(BUCKET_LABELS[day.conditions.bucket]);
  // With no code from any member the first bucket is `clear`: missing is not a clear sky.
  const conditions = day.conditions.participantCount === 0
    ? sentenceCase(NO_CONDITIONS)
    : `${words} (${Math.round(day.conditions.percentage)}% of ${codeMembers(day)})`;
  const highs = rangeText(day.temperature.high.p25, day.temperature.high.p75, tempU);
  const basis = shortBasis(day.precipitationCompared, gaveAnAmount(day.precipitation.participantCount, day.totalMembers, 'member'));
  const confidence = day.temperatureCompared
    ? `${day.confidence} confidence${basis}`
    : `confidence not known, only ${day.participantCount} of ${day.totalMembers} members gave a temperature`;
  const members = day.temperatureCompared ? shortCount(day.participantCount, day.totalMembers, 'member') : '';
  return `- **${label}:** ${conditions}, high ${highs}${members} — ${confidence}\n`;
}

/**
 * Full per-day block for `detail: "standard"` and `"full"` (the D5 sketch).
 *
 * Every range shown is the p25-p75 interquartile band rather than the
 * absolute envelope: with 50 members the extremes are single outlying runs,
 * so min-max would read as far more uncertainty than the ensemble actually
 * carries. `detail: "full"` adds the absolute envelope as its own line for
 * readers who want it.
 */
function ensembleDayBlock(
  day: EnsembleDay,
  timezone: string,
  detail: DetailLevel,
  prefs: UnitPreferences,
  describeCode: (code: number) => string
): string {
  const tempU = temperatureLabel(prefs);
  const windU = windSpeedLabel(prefs);
  const precipU = precipitationLabel(prefs);

  let output = `## ${fullDayLabel(day.date, timezone)}\n`;

  // The control run is the unperturbed reference, never counted in any
  // spread below (D6). A day whose control is null simply omits the line.
  if (day.control) {
    const low = day.control.low !== null ? ` / Low ${r0(day.control.low)}${tempU}` : '';
    const conditions = day.control.code !== null ? ` — ${describeCode(day.control.code)}` : '';
    output += `**Control run:** High ${r0(day.control.high)}${tempU}${low}${conditions}\n`;
  }

  // One member is not a spread. Say so rather than rendering a zero-width
  // band that would read as perfect confidence.
  if (day.participantCount < 2) {
    output += `*Only ${day.participantCount} ${plural(day.participantCount, 'member', 'members')} returned data for this day — no spread to summarize.*\n\n`;
    return output;
  }

  let confidence: string = day.confidence;
  if (!day.temperatureCompared) {
    confidence = `Not known (only ${day.participantCount} of ${day.totalMembers} members gave a temperature for this day)`;
  } else if (!day.precipitationCompared) {
    confidence += ` (temperature only; confidence in precipitation is not known, because ${gaveAnAmount(day.precipitation.participantCount, day.totalMembers, 'member')})`;
  }
  output += `**Confidence:** ${confidence}\n`;

  const high = day.temperature.high;
  let tempLine = `**Temperature (${high.count} ${plural(high.count, 'member', 'members')}):** `;
  tempLine += `high ${rangeText(high.p25, high.p75, tempU)} likely (p25–p75), median ${r0(high.median)}${tempU}`;
  if (day.temperature.low.count > 0) {
    tempLine += `; low ${rangeText(day.temperature.low.p25, day.temperature.low.p75, tempU)} likely`;
    tempLine += shortCount(day.temperature.low.count, high.count, 'member');
  } else {
    tempLine += '; low not given';
  }
  output += `${tempLine}\n`;

  const precip = day.precipitation;
  if (precip.participantCount > 0) {
    const pct = Math.round(precip.fraction * 100);
    let precipLine = `**Precipitation:** ${precip.wetCount} of ${precip.participantCount} members (${pct}%) `;
    precipLine += `produce measurable precipitation`;
    if (precip.wetCount > 0) {
      // Wet members only — including the dry ones would pin every minimum to
      // 0.00 and make a confident 0.05–0.31 in forecast read as "anywhere
      // from nothing" (the inherited compare_models gotcha).
      precipLine += `; ${precipRangeText(precip.amounts.min, precip.amounts.max, precipU)} among those`;
    }
    precipLine += lightPrecipitationText(day.lightCount, precip.participantCount, prefs);
    output += `${precipLine}\n`;
  }

  if (day.wind.max.count > 0) {
    const members = shortCount(day.wind.max.count, high.count, 'member');
    output += `**Wind:** max typically ${rangeText(day.wind.max.p25, day.wind.max.p75, ` ${windU}`)}${members}\n`;
  } else {
    output += '**Wind:** not given\n';
  }

  if (day.conditions.participantCount > 0) {
    const pct = Math.round(day.conditions.percentage);
    let conditionsLine = `**Conditions:** ${pct}% of ${codeMembers(day)} ${BUCKET_LABELS[day.conditions.bucket]}`;
    if (day.conditions.runnerUp) {
      conditionsLine += `; ${Math.round(day.conditions.runnerUp.percentage)}% ${BUCKET_LABELS[day.conditions.runnerUp.bucket]}`;
    }
    output += `${conditionsLine}\n`;
  } else {
    output += '**Conditions:** not given\n';
  }
  // Only where the lines above name rain: for the control run, or as the first or second kind of the members. That kind
  // holds freezing rain too, whose words say it already.
  const { bucket, runnerUp } = day.conditions;
  output += coldRainSpreadLine(
    precip.wetCount > 0 &&
      (isRainCode(day.control?.code) || ([bucket, runnerUp?.bucket].includes('rain') && day.codes.some(isRainCode))),
    Math.max(high.max, day.control?.high ?? -Infinity),
    prefs
  );

  // detail="full" adds the absolute envelope behind the interquartile bands —
  // still one compact line, never fifty member forecasts (D1).
  if (detail === 'full') {
    const parts: string[] = [`high ${rangeText(high.min, high.max, tempU)}`];
    if (day.temperature.low.count > 0) {
      parts.push(`low ${rangeText(day.temperature.low.min, day.temperature.low.max, tempU)}`);
    }
    if (day.wind.max.count > 0) {
      parts.push(`wind up to ${r0(day.wind.max.max)} ${windU}`);
    }
    if (day.precipitation.wetCount > 0) {
      parts.push(`precipitation up to ${day.precipitation.amounts.max.toFixed(2)} ${precipU}`);
    }
    output += `**Full range:** ${parts.join(', ')}\n`;
  }

  output += `\n`;
  return output;
}

/**
 * Format a single-model ensemble spread for `get_forecast`'s
 * `ensemble_spread` flag (design D5). Summarizes the distribution of the
 * model's perturbed members — deliberately never N member forecasts.
 *
 * The honest-framing footer follows the same precedents as the model
 * comparison (FIRMS hotspots-not-incidents, GloFAS model-not-gauge, Fosberg
 * derived-not-official): member fractions are raw model output, not
 * calibrated probabilities, and a confident ensemble can still be wrong.
 */
async function formatEnsembleSpreadForecast(
  openMeteoService: OpenMeteoService,
  latitude: number,
  longitude: number,
  days: number,
  prefs: UnitPreferences,
  detail: DetailLevel
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const tempU = temperatureLabel(prefs);

  // Contract, not garnish (D7) — a transport failure propagates sanitized
  // rather than degrading to a plain single-model forecast.
  const response = await openMeteoService.getEnsembleSpread(latitude, longitude, days, prefs);

  const spread = buildEnsembleSpread(response.daily, prefs.temperature, prefs.precipitation);

  // The pure module stays logger-free, so the defensive member ceiling it
  // reports is logged here (assumption A6).
  if (spread.truncatedMembers) {
    logger.warn('Ensemble member series exceeded the parse ceiling', {
      ...redactCoordinatesForLogging(latitude, longitude),
      memberCount: spread.memberCount,
      securityEvent: true
    });
  }

  // Fewer than 2 perturbed members, or nothing left after trimming, is not a
  // spread — say so rather than render a one-member "distribution" (D7).
  if (spread.memberCount < 2 || spread.days.length === 0) {
    throw new DataNotFoundError('OpenMeteo', 'Ensemble spread data is unavailable for this location');
  }

  const timezone = readableTimezone(response.timezone, latitude, longitude);
  const describeCode = (code: number): string => openMeteoService.getWeatherDescription(code);

  let output = `# Weather Forecast (Ensemble Spread)\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  output += `**Timezone:** ${timezone}\n`;
  // Counted before the trailing trim, which has its own note below.
  const shown = shownDayCount(response.pastDaysDropped, response.daily.time.length, days);
  output += `**Forecast Days:** ${shown}\n`;
  // Member count comes from the response, never from ENSEMBLE_MEMBER_COUNT —
  // a live run can publish a different number than the documentation does.
  output += `**Model:** ${ENSEMBLE_MODEL_LABEL} — ${spread.memberCount} perturbed members + control run\n\n`;
  output += pastMidnightLine(response.pastDaysDropped, shown, days);
  output += clockChangeLine(spread.days.map(day => day.date), response.utc_offset_seconds, response.timezone, process.versions.tz, false);

  const withDate = spread.days.length > WEEKDAY_ONLY_MAX_DAYS;
  output += ensembleOverallLine(spread, shown, timezone, tempU, withDate);
  output += `\n`;

  if (detail === 'summary') {
    for (const day of spread.days) {
      output += ensembleSummaryDayLine(day, timezone, tempU, describeCode, withDate);
    }
    output += `\n`;
  } else {
    for (const day of spread.days) {
      output += ensembleDayBlock(day, timezone, detail, prefs, describeCode);
    }
  }

  if (spread.trimmedDays > 0) {
    output += `*Note: ${spread.trimmedDays} further ${plural(spread.trimmedDays, 'day', 'days')} beyond the model's horizon ${plural(spread.trimmedDays, 'was', 'were')} omitted*\n\n`;
  }

  output += `---\n`;
  let footer = `*Data source: Open-Meteo (Ensemble API). Single-model spread: `;
  footer += `${ENSEMBLE_MODEL_LABEL}, ${spread.memberCount} perturbed members; the control run is `;
  footer += `shown as reference and not counted in spreads. Member fractions are raw model output, `;
  footer += `not calibrated probabilities — a confident ensemble can still be wrong. Confidence `;
  footer += `labels and spread bands are project heuristics.`;
  if (isInUS(latitude, longitude)) {
    footer += ` The NOAA/NWS point forecast is not the model shown.`;
  }
  footer += `*\n`;
  output += footer;

  return { content: [{ type: 'text', text: output }] };
}

/**
 * Convert wind direction degrees to cardinal direction
 */
function getWindDirection(degrees: number): string {
  const directions = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const index = Math.round(degrees / 22.5) % 16;
  return directions[index];
}
