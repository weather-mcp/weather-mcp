/**
 * Single-model ensemble spread — pure functions, no I/O, no service imports.
 * Mirrors `modelComparison.ts`'s split: fetching the raw ensemble response is
 * the service's job (T2), rendering the confidence narrative is the
 * handler's job (T3); every judgement call about what the suffixed daily
 * member arrays mean lives here, unit-tested without HTTP.
 *
 * See `docs/ensemble-spread-plan.md` D4 (this module's spec), D5 (renderer
 * needs), D6 (control-run exclusion), and the Edge cases table.
 *
 * This module MAY import pure→pure from `./modelComparison.js`
 * plus `finiteOrNull` from `./finiteSample.js` and `displayValue` from
 * `./displayBanding.js` (both zero-import leaves),
 * but never a service, and it never logs — the 64-member defensive ceiling
 * surfaces as a returned meta flag (`truncatedMembers`); the handler is
 * responsible for the `securityEvent` warn (assumption A6).
 */

import {
  classifyTempSpread, weatherCodeBucket, precipThreshold, enoughToCompare, countLightPrecipitation
} from './modelComparison.js';
import { displayValue } from './displayBanding.js';
import { finiteOrNull } from './finiteSample.js';

/** Local re-declaration of the two band/bucket types this module classifies into — kept in sync with modelComparison.ts by construction (both are literal-string unions of the same values), not imported, since this module's import budget is limited to the four named functions above. */
export type TempSpreadBand = 'tight' | 'moderate' | 'divergent';
export type WeatherCodeBucket = 'clear' | 'cloudy' | 'fog' | 'rain' | 'snow' | 'thunderstorm' | 'other';

/**
 * The single fixed ensemble model this feature spreads (design non-goal:
 * caller-selectable models). ECMWF ENS 0.25° — the largest member count and
 * the strongest-regarded global ensemble (design "Upstream verification" b).
 */
export const ENSEMBLE_MODEL = 'ecmwf_ifs025' as const;

/** Display label for the header line. */
export const ENSEMBLE_MODEL_LABEL = 'ECMWF IFS 0.25° ensemble (ENS)';

/**
 * Header-display only. The parser (`ensembleMembers`) always counts
 * members from the actual response — it never trusts this constant, since a
 * live member count can differ from what's documented upstream.
 */
export const ENSEMBLE_MEMBER_COUNT = 50;

/**
 * Local mirror of the service's `OpenMeteoEnsembleResponse.daily` shape
 * (`src/types/openmeteo.ts`, D-types). Deliberately re-declared rather than
 * imported — this module's import budget is limited to the functions named
 * above — but structurally identical, so the service's real response object
 * is assignable here without a cast.
 */
export interface RawEnsembleDaily {
  time: string[];
  [key: string]: string[] | (number | null)[] | undefined;
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

/** Defensive ceiling on parsed members (verified member count: 50; see D4). */
const MAX_MEMBER_SERIES = 64;

/**
 * Absolute scan ceiling on the member-index probe below. Defends against a
 * pathological response object whose `_memberNN` keys never run out; far
 * above any real ensemble's member count.
 */
const MEMBER_SCAN_CEILING = 1000;

/** The daily variables a member is known by: one that gives any of them is a member of the ensemble. */
const MEMBER_VARIABLES = [
  'temperature_2m_max', 'temperature_2m_min', 'precipitation_sum', 'wind_speed_10m_max', 'weather_code'
] as const;
type MemberVariable = (typeof MEMBER_VARIABLES)[number];

/** The key of one member's series, zero-padded to two digits at least (verified upstream shape b). */
export function memberKey(variable: MemberVariable, member: number): string {
  return `${variable}_member${String(member).padStart(2, '0')}`;
}

/**
 * The perturbed members of an answer: every number up to `MEMBER_SCAN_CEILING` that has a series for any
 * variable, the lowest `MAX_MEMBER_SERIES` of them. One set serves the headline and every count, so a
 * series that is left out for one variable is a missing value and never a smaller ensemble. A hole in the
 * numbers ends nothing. The module never logs; the handler warns about `truncated` (A6).
 */
export function ensembleMembers(daily: RawEnsembleDaily): { members: number[]; truncated: boolean } {
  const found: number[] = [];
  for (let member = 1; member <= MEMBER_SCAN_CEILING; member++) {
    if (MEMBER_VARIABLES.some(variable => Array.isArray(daily[memberKey(variable, member)]))) {
      found.push(member);
    }
  }
  return { members: found.slice(0, MAX_MEMBER_SERIES), truncated: found.length > MAX_MEMBER_SERIES };
}

/** One member's finite value of one variable on one day, else null. */
function memberValue(daily: RawEnsembleDaily, variable: MemberVariable, member: number, index: number): number | null {
  const series = daily[memberKey(variable, member)];
  const value = Array.isArray(series) ? series[index] : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The finite values of one variable on one day, over the members that gave one. */
function valuesAtDay(daily: RawEnsembleDaily, variable: MemberVariable, members: number[], index: number): number[] {
  return members.flatMap(member => {
    const value = memberValue(daily, variable, member, index);
    return value === null ? [] : [value];
  });
}

/**
 * Extract the control run's series for one variable — the unsuffixed key.
 * Entries that are not finite numbers read as null. The control run is a
 * headline reference only (D6): it is never merged into the member values and
 * so is structurally excluded from every statistic below without any
 * special-case filtering.
 */
function extractControlSeries(daily: RawEnsembleDaily, variable: string): (number | null)[] | undefined {
  const raw = daily[variable];
  if (!Array.isArray(raw)) {
    return undefined;
  }
  return raw.map(entry => (typeof entry === 'number' && Number.isFinite(entry) ? entry : null));
}

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

export interface SpreadStatSummary {
  min: number;
  max: number;
  median: number;
  p25: number;
  p75: number;
  /** Number of participating (non-null) values this summary was computed from. */
  count: number;
}

/**
 * Percentile via linear interpolation between closest ranks — the
 * numpy-default convention: `rank = q * (n - 1)`, interpolate between the
 * `floor` and `ceil` ranks. Pinned for determinism; locked by unit tests in
 * `ensembleSpread.test.ts`. `sorted` must already be ascending.
 */
function percentileOf(sorted: number[], q: number): number {
  const n = sorted.length;
  if (n === 0) {
    return 0;
  }
  const rank = q * (n - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) {
    return sorted[lower];
  }
  const weight = rank - lower;
  return sorted[lower] + (sorted[upper] - sorted[lower]) * weight;
}

/**
 * min/max/median/p25/p75 across a set of participating values (perturbed
 * members only — the control run is never included; see module doc).
 * Returns a zeroed, `count: 0` summary for an empty input rather than
 * throwing — an interior day can legitimately have zero participating
 * members for one variable while still rendering (mirrors
 * `computeStatSummary` in `modelComparison.ts`).
 */
export function computeSpreadStats(values: number[]): SpreadStatSummary {
  if (values.length === 0) {
    return { min: 0, max: 0, median: 0, p25: 0, p75: 0, count: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const median = finiteOrNull(percentileOf(sorted, 0.5));
  const p25 = finiteOrNull(percentileOf(sorted, 0.25));
  const p75 = finiteOrNull(percentileOf(sorted, 0.75));
  // A percentile that is not finite (huge but finite members overflow the interpolation) gives the
  // empty summary, so the day reads as having no participants rather than printing Infinity.
  if (median === null || p25 === null || p75 === null) {
    return { min: 0, max: 0, median: 0, p25: 0, p75: 0, count: 0 };
  }
  return {
    min: sorted[0],
    max: sorted[sorted.length - 1],
    median,
    p25,
    p75,
    count: sorted.length
  };
}

// ---------------------------------------------------------------------------
// Precipitation (project heuristic — disclosed, not a published standard)
// ---------------------------------------------------------------------------

export interface PrecipitationSpread {
  /** Members with a non-null `precipitation_sum` this day whose value meets `precipThreshold` — "predicts measurable precipitation". */
  wetCount: number;
  /** Members with a non-null `precipitation_sum` this day. */
  participantCount: number;
  /** `wetCount / participantCount`, or 0 when no member reported. */
  fraction: number;
  /**
   * Amount stats over **wet members only** — a deliberate inherited gotcha
   * from `compare_models`: including dry members pins every minimum to
   * 0.00, which misreads a confident "0.05-0.31 in" as "anywhere from
   * nothing".
   */
  amounts: SpreadStatSummary;
}

export function computePrecipitationSpread(values: number[], precipUnit: 'inch' | 'mm'): PrecipitationSpread {
  const threshold = precipThreshold(precipUnit);
  const wetValues = values.filter(value => value >= threshold);
  return {
    wetCount: wetValues.length,
    participantCount: values.length,
    fraction: values.length > 0 ? wetValues.length / values.length : 0,
    amounts: computeSpreadStats(wetValues)
  };
}

// ---------------------------------------------------------------------------
// Conditions (project heuristic — disclosed, not a WMO-published taxonomy)
// ---------------------------------------------------------------------------

const BUCKET_ORDER: WeatherCodeBucket[] = ['clear', 'cloudy', 'fog', 'rain', 'snow', 'thunderstorm', 'other'];

export interface ConditionsSpread {
  /** Modal (most common) weather-code bucket among participating members. */
  bucket: WeatherCodeBucket;
  count: number;
  participantCount: number;
  /** `count / participantCount * 100`, or 0 when no member reported. */
  percentage: number;
  /** Named only when the runner-up bucket holds >= 25% of participating members. */
  runnerUp?: { bucket: WeatherCodeBucket; count: number; percentage: number };
}

/**
 * Modal `weatherCodeBucket` across participating members, with a runner-up
 * bucket named only when it holds `>= 25%` of participants (project
 * heuristic, D4). Deterministic tie-break: `BUCKET_ORDER` is scanned in a
 * fixed order so the first bucket at the max count wins ties, mirroring
 * `buildConditionsConsensus` in `modelComparison.ts`.
 */
export function computeConditionsSpread(codes: number[]): ConditionsSpread {
  const counts = new Map<WeatherCodeBucket, number>();
  for (const code of codes) {
    const bucket = weatherCodeBucket(code);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }

  let bucket: WeatherCodeBucket = 'other';
  let count = -1;
  for (const candidate of BUCKET_ORDER) {
    const candidateCount = counts.get(candidate) ?? 0;
    if (candidateCount > count) {
      count = candidateCount;
      bucket = candidate;
    }
  }
  if (count < 0) {
    count = 0;
  }

  let runnerUpBucket: WeatherCodeBucket | undefined;
  let runnerUpCount = -1;
  for (const candidate of BUCKET_ORDER) {
    if (candidate === bucket) {
      continue;
    }
    const candidateCount = counts.get(candidate) ?? 0;
    if (candidateCount > runnerUpCount) {
      runnerUpCount = candidateCount;
      runnerUpBucket = candidate;
    }
  }

  const participantCount = codes.length;
  let runnerUp: ConditionsSpread['runnerUp'];
  if (runnerUpBucket !== undefined && participantCount > 0 && runnerUpCount / participantCount >= 0.25) {
    runnerUp = { bucket: runnerUpBucket, count: runnerUpCount, percentage: (runnerUpCount / participantCount) * 100 };
  }

  return {
    bucket,
    count,
    participantCount,
    percentage: participantCount > 0 ? (count / participantCount) * 100 : 0,
    runnerUp
  };
}

// ---------------------------------------------------------------------------
// Confidence (project heuristic — disclosed; this is the model's own
// certainty about itself, not cross-model agreement — hence "Confidence",
// not "Agreement" as in modelComparison.ts)
// ---------------------------------------------------------------------------

export type EnsembleConfidence = 'High' | 'Moderate' | 'Low';

/**
 * Day-level confidence label (D4). Project heuristic combination rule,
 * evaluated Low-first for consistency with `computeAgreement`'s evaluation
 * order in `modelComparison.ts` (the two branches below are mutually
 * exclusive by construction — a fraction can't be both in [0.35, 0.65] and
 * at or beyond [0.2, 0.8] — but the ordering mirrors the precedent anyway):
 *
 * - **Low**: temperature band is `divergent`, OR the wet-member fraction
 *   falls in `[0.35, 0.65]` inclusive (members roughly split on rain).
 * - **High**: temperature band is `tight` AND the wet fraction is `<= 0.2`
 *   or `>= 0.8` (members agree on both temperature and precipitation).
 * - **Moderate**: otherwise.
 */
export function computeConfidence(band: TempSpreadBand, wetFraction: number): EnsembleConfidence {
  if (band === 'divergent' || (wetFraction >= 0.35 && wetFraction <= 0.65)) {
    return 'Low';
  }
  if (band === 'tight' && (wetFraction <= 0.2 || wetFraction >= 0.8)) {
    return 'High';
  }
  return 'Moderate';
}

// ---------------------------------------------------------------------------
// Per-day assembly
// ---------------------------------------------------------------------------

export interface TemperatureSpread {
  high: SpreadStatSummary;
  low: SpreadStatSummary;
  /** Band classification of the daily-high **p25-p75 interquartile range** — not min-max (D4: the IQR is what gets rendered, so it's what gets classified), rounded to the whole degree that is printed. */
  band: TempSpreadBand;
}

export interface WindSpread {
  max: SpreadStatSummary;
}

/**
 * The control run's values for one day. `null` when the control's daily
 * high is null for that day — mirroring `BestMatchDay`'s null rule in
 * `modelComparison.ts` (the whole entry is omitted, not just one field).
 * `code` is the raw WMO code, never a description — the handler maps it via
 * `getWeatherDescription` at render time (assumption A5, keeps this module
 * import-lean).
 */
export interface EnsembleControlDay {
  high: number;
  low: number | null;
  code: number | null;
}

export interface EnsembleDay {
  date: string;
  control: EnsembleControlDay | null;
  /** Members reporting a non-null `temperature_2m_max` this day — the trimming anchor (mirrors modelComparison's `participantCount`). */
  participantCount: number;
  /** All members of the answer, those with no value for this day included. */
  totalMembers: number;
  temperature: TemperatureSpread;
  precipitation: PrecipitationSpread;
  /** Members with precipitation in their weather code and an amount under the threshold. */
  lightCount: number;
  /** The weather codes of the members that gave one. */
  codes: number[];
  wind: WindSpread;
  conditions: ConditionsSpread;
  /** Based on the daily high and precipitation, or on the high alone when `precipitationCompared` is false. */
  confidence: EnsembleConfidence;
  /** False when too few members gave an amount (`enoughToCompare`); the renders then name the basis. */
  precipitationCompared: boolean;
  /** False when too few members gave a daily high: the day then has no confidence word. */
  temperatureCompared: boolean;
}

function buildDay(
  daily: RawEnsembleDaily,
  members: number[],
  index: number,
  tempUnit: 'F' | 'C',
  precipUnit: 'inch' | 'mm',
  controlHigh: (number | null)[] | undefined,
  controlLow: (number | null)[] | undefined,
  controlCode: (number | null)[] | undefined
): EnsembleDay {
  const values = (variable: MemberVariable): number[] => valuesAtDay(daily, variable, members, index);

  const rawHighStats = computeSpreadStats(values('temperature_2m_max'));
  // A finite p25 and p75 can still overflow their difference: treat that day as having no spread.
  const highStats =
    finiteOrNull(rawHighStats.p75 - rawHighStats.p25) === null
      ? { min: 0, max: 0, median: 0, p25: 0, p75: 0, count: 0 }
      : rawHighStats;
  const lowStats = computeSpreadStats(values('temperature_2m_min'));
  const band = classifyTempSpread(displayValue(highStats.p75 - highStats.p25, 0), tempUnit);

  const precipitation = computePrecipitationSpread(values('precipitation_sum'), precipUnit);
  const wind: WindSpread = { max: computeSpreadStats(values('wind_speed_10m_max')) };
  const codes = values('weather_code');
  const conditions = computeConditionsSpread(codes);
  const precipitationCompared = enoughToCompare(precipitation.participantCount, members.length);
  const confidence = computeConfidence(band, precipitationCompared ? precipitation.fraction : 0);

  const controlHighVal = controlHigh?.[index];
  const control: EnsembleControlDay | null =
    controlHighVal === null || controlHighVal === undefined
      ? null
      : { high: controlHighVal, low: controlLow?.[index] ?? null, code: controlCode?.[index] ?? null };

  return {
    date: daily.time[index],
    control,
    participantCount: highStats.count,
    totalMembers: members.length,
    temperature: { high: highStats, low: lowStats, band },
    precipitation,
    lightCount: countLightPrecipitation(
      members.map(member => ({
        code: memberValue(daily, 'weather_code', member, index),
        amount: memberValue(daily, 'precipitation_sum', member, index)
      })),
      precipUnit
    ),
    codes,
    wind,
    conditions,
    confidence,
    precipitationCompared,
    temperatureCompared: enoughToCompare(highStats.count, members.length)
  };
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

export interface EnsembleSpreadResult {
  days: EnsembleDay[];
  /** Perturbed members found for any variable (post-truncation), never trusted from `ENSEMBLE_MEMBER_COUNT`. */
  memberCount: number;
  /** Trailing days dropped because fewer than 2 members had a non-null `temperature_2m_max` (D4). */
  trimmedDays: number;
  /** True when more than `MAX_MEMBER_SERIES` members were present and had to be truncated (A6: the handler logs, this module does not). */
  truncatedMembers: boolean;
}

/**
 * Build a full single-model ensemble spread from a raw ensemble `daily`
 * block (the service's `OpenMeteoEnsembleResponse.daily`, structurally
 * matching `RawEnsembleDaily`) plus the caller's temperature and
 * precipitation unit preferences.
 *
 * The control run (unsuffixed series) is extracted separately from the
 * perturbed members and carried through per day as a reference value
 * only (D6, mirror of `best_match` in `modelComparison.ts`) — it is never
 * one of the members, so it is structurally excluded
 * from every statistic, fraction, band, and trimming decision without any
 * special-case filtering.
 *
 * Trimming mirrors `modelComparison.ts`'s D4 level 3: trailing days with
 * fewer than 2 members reporting `temperature_2m_max` are trimmed and
 * counted (`trimmedDays`); interior gaps are retained and render with their
 * reduced participant count. Callers (the handler) are responsible for
 * treating an all-trimmed result, or a `memberCount < 2`, as unavailable
 * (D7) — this function never throws.
 */
export function buildEnsembleSpread(daily: RawEnsembleDaily, tempUnit: 'F' | 'C', precipUnit: 'inch' | 'mm'): EnsembleSpreadResult {
  const dayCount = daily.time.length;

  const { members, truncated: truncatedMembers } = ensembleMembers(daily);

  const controlHigh = extractControlSeries(daily, 'temperature_2m_max');
  const controlLow = extractControlSeries(daily, 'temperature_2m_min');
  const controlCode = extractControlSeries(daily, 'weather_code');

  // Trim only from the end: interior gaps (fewer than 2 participants in the
  // middle of the range, with valid days after) are retained per D4.
  let lastValidIndex = dayCount - 1;
  while (lastValidIndex >= 0 && valuesAtDay(daily, 'temperature_2m_max', members, lastValidIndex).length < 2) {
    lastValidIndex--;
  }
  const trimmedDays = dayCount - 1 - lastValidIndex;

  const days: EnsembleDay[] = [];
  for (let i = 0; i <= lastValidIndex; i++) {
    days.push(buildDay(daily, members, i, tempUnit, precipUnit, controlHigh, controlLow, controlCode));
  }

  return {
    days,
    memberCount: members.length,
    trimmedDays,
    truncatedMembers
  };
}
