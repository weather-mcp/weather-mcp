/**
 * Open-Meteo Marine modelled sea level (tide) extrema and sea surface temperature section
 * (pure, zero I/O).
 *
 * Three-layer split: `OpenMeteoService.getSeaLevelAndTemperature` fetches, this module parses
 * and renders, the handler composes. The service imports the constants below from here, never
 * the reverse.
 *
 * - Every stamp is a UTC instant (the request names `timezone=GMT`), built with `Date.UTC`,
 *   never `new Date(string)` (G162). `nowMs` is injected; nothing here reads the clock (G67).
 * - A trimmed series is never used (G8): over the cap the parse returns no series.
 * - A null sample is never 0. Bands and thresholds are compared on display values (G69).
 * - The copy never says "surge", "storm surge", "predicts" or "checks".
 */

import { DateTime } from 'luxon';
import type { OpenMeteoSeaLevelResponse } from '../types/openmeteo.js';
import { formatTemperature } from './buoyObs.js';
import { displayValue } from './displayBanding.js';
import { finiteSampleAt } from './finiteSample.js';
import { TIDE_GAP_LINE, TIDE_WINDOW_HOURS } from './tides.js';
import { zoneAtInstant } from './timezone.js';
import { defaultUnitPreferences, type TemperatureUnit } from '../config/units.js';

// ---------------------------------------------------------------------------
// Constants (pinned to literals in tests/unit/modelled-tide.test.ts, G160)
// ---------------------------------------------------------------------------

/** Hours before the current hour requested. */
export const SEA_LEVEL_PAST_HOURS = 1;
/** Hours after the current hour requested: leaves the right neighbour of a late cache read. */
export const SEA_LEVEL_FORECAST_HOURS = 54;
/** Hourly samples kept (52 measured). One past this trims, and a trimmed series is never used. */
export const SEA_LEVEL_MAX_SAMPLES = 120;
/** Adjacent extrema closer than this (display metres) are pruned as noise. */
export const TIDE_PROMINENCE_FLOOR_M = 0.08;
/** A display range strictly below this lists no extrema. */
export const SMALL_TIDE_RANGE_M = 0.2;
/**
 * The most highs and lows that a tide can have in the 48-hour window; with more, the model shows no clear tide and none
 * is listed. A project heuristic. The window holds the starts of 49 hours and the samples are hourly: a semidiurnal or a
 * mixed tide gives 9 at most. Shallow water can split each high water in two (Southampton), which doubles the turns:
 * 17 at most. Off Stavanger the model's noise gave 21 and 22 on 2027-01-01.
 */
export const MAX_TIDE_TURNS = 17;
/** Section heading with both parts. With one part the heading names only that one. */
export const MODELLED_SECTION_HEADING = '## 🌊 Modelled Tide and Sea Temperature';
export const MODELLED_TIDE_HEADING = '## 🌊 Modelled Tide';
export const MODELLED_TEMPERATURE_HEADING = '## 🌊 Modelled Sea Temperature';

const HOUR_MS = 3_600_000;
const M_TO_FT = 3.28084;
const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Hourly series: `stamps[i]` is a UTC instant, `heights[i]` metres against MSL or null. */
export interface SeaLevelSeries {
  stamps: number[];
  heights: (number | null)[];
}

export interface ParsedSeaLevel {
  /** Finite sea surface temperature in °C, else undefined (never 0). */
  sstC?: number;
  /** Usable hourly series, else undefined. */
  series?: SeaLevelSeries;
  /** True when the series exceeded the cap; the series is then never returned (G8). */
  trimmed: boolean;
}

export interface TideExtremum {
  kind: 'high' | 'low';
  /** First stamp of the (plateau) run. */
  startMs: number;
  /** Last stamp of the run; the hour window ends one hour after this. */
  endMs: number;
  /** Metres against mean sea level. */
  height: number;
}

export interface ModelledSectionInput {
  sstC?: number;
  tide?: SeaLevelSeries;
  suppressTideList: boolean;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseStamp(s: unknown): number | undefined {
  if (typeof s !== 'string') return undefined;
  const m = STAMP_RE.exec(s);
  if (m === null) return undefined;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (!Number.isFinite(ms)) return undefined;
  // Date.UTC normalises impossible fields (25:00, Feb 30) into a believable instant: refuse any
  // stamp that does not round-trip.
  return new Date(ms).toISOString().slice(0, 16) === s ? ms : undefined;
}

/** Parse the response body by field name. Never throws; an unusable slot is simply absent. */
export function parseSeaLevelResponse(body: unknown): ParsedSeaLevel {
  const out: ParsedSeaLevel = { trimmed: false };
  if (!isRecord(body)) return out;
  const resp = body as OpenMeteoSeaLevelResponse;

  const current: unknown = resp.current;
  if (isRecord(current)) {
    const sst = current['sea_surface_temperature'];
    if (typeof sst === 'number' && Number.isFinite(sst)) out.sstC = sst;
  }

  const hourly: unknown = resp.hourly;
  if (!isRecord(hourly)) return out;
  const time = hourly['time'];
  const heights = hourly['sea_level_height_msl'];
  if (!Array.isArray(time) || !Array.isArray(heights) || time.length !== heights.length) return out;
  if (time.length === 0) return out;
  if (time.length > SEA_LEVEL_MAX_SAMPLES) {
    out.trimmed = true;
    return out;
  }

  const stamps: number[] = [];
  for (const t of time) {
    const ms = parseStamp(t);
    if (ms === undefined) return out;
    stamps.push(ms);
  }
  // Extrema need adjacent hours: an unordered or gappy series is unusable.
  for (let i = 1; i < stamps.length; i++) {
    const prev = stamps[i - 1];
    const cur = stamps[i];
    if (prev === undefined || cur === undefined || cur - prev !== HOUR_MS) return out;
  }
  const samples = heights as (number | null)[];
  out.series = {
    stamps,
    heights: stamps.map((_, i) => finiteSampleAt(samples, i) ?? null),
  };
  return out;
}

// ---------------------------------------------------------------------------
// Extrema
// ---------------------------------------------------------------------------

function rawExtrema(series: SeaLevelSeries): TideExtremum[] {
  const { stamps, heights } = series;
  const out: TideExtremum[] = [];
  const n = heights.length;
  let i = 1;
  while (i < n - 1) {
    const b = heights[i];
    const a = heights[i - 1];
    if (b === null || b === undefined || a === null || a === undefined) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < n && heights[j + 1] === b) j++;
    const c = j + 1 < n ? heights[j + 1] : null;
    if (c === null || c === undefined) {
      i = j + 1;
      continue;
    }
    const start = stamps[i];
    const end = stamps[j];
    if (start !== undefined && end !== undefined) {
      if (b > a && b > c) out.push({ kind: 'high', startMs: start, endMs: end, height: b });
      else if (b < a && b < c) out.push({ kind: 'low', startMs: start, endMs: end, height: b });
    }
    i = j + 1;
  }
  return out;
}

function pruneExtrema(raw: TideExtremum[], floor: number): TideExtremum[] {
  const list = raw.slice();
  while (list.length >= 2) {
    let bestK = -1;
    let bestDiff = Infinity;
    for (let k = 0; k < list.length - 1; k++) {
      const x = list[k];
      const y = list[k + 1];
      if (x === undefined || y === undefined) continue;
      const diff = displayValue(Math.abs(displayValue(y.height, 2) - displayValue(x.height, 2)), 2);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestK = k;
      }
    }
    if (bestK < 0 || bestDiff >= floor) break;
    const x = list[bestK];
    const y = list[bestK + 1];
    if (x === undefined || y === undefined) break;
    if (x.kind === y.kind) {
      // Two same-kind neighbours (a null gap hid the low between them): keep the more extreme.
      const dropFirst = x.kind === 'high' ? x.height < y.height : x.height > y.height;
      list.splice(dropFirst ? bestK : bestK + 1, 1);
    } else {
      list.splice(bestK, 2);
    }
  }
  return list;
}

/**
 * Highs and lows of an hourly series. `prune: false` returns the raw extrema. A sample is an
 * extremum only with a finite neighbour on both sides; an equal-valued run is one candidate.
 */
export function findTideExtrema(
  series: SeaLevelSeries,
  options: { prune?: boolean } = {}
): TideExtremum[] {
  const raw = rawExtrema(series);
  return options.prune === false ? raw : pruneExtrema(raw, TIDE_PROMINENCE_FLOOR_M);
}

/** The rendered hour window of an extremum: [first stamp, last stamp + 1 h]. */
export function tideWindowBounds(e: TideExtremum): { startMs: number; endMs: number } {
  return { startMs: e.startMs, endMs: e.endMs + HOUR_MS };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function noNegativeZero(s: string): string {
  return /^-0(?:\.0+)?$/.test(s) ? s.slice(1) : s;
}

function signed(s: string): string {
  const cleaned = noNegativeZero(s);
  return Number(cleaned) > 0 ? `+${cleaned}` : cleaned;
}

/** `+0.45 m (+1.5 ft)`; metres in, feet computed. */
function formatTideHeight(metres: number): string {
  return `${signed(metres.toFixed(2))} m (${signed((metres * M_TO_FT).toFixed(1))} ft)`;
}

function zoned(ms: number, timezone: string): DateTime {
  const dt = DateTime.fromMillis(ms, { zone: zoneAtInstant(timezone, ms), locale: 'en-US' });
  return dt.isValid ? dt : DateTime.fromMillis(ms, { zone: 'UTC', locale: 'en-US' });
}

/** U+202F / U+00A0 before AM/PM vary by zone (G75): normalise to one space. The 24-hour form is the server's setting. */
function clock(dt: DateTime): string {
  if (defaultUnitPreferences.timeFormat === '24h') return dt.toFormat('HH:mm');
  return dt.toLocaleString(DateTime.TIME_SIMPLE).replace(/[\u202F\u00A0]/g, ' ');
}

function zoneLabel(dt: DateTime): string {
  return dt.offsetNameShort ?? 'UTC';
}

/**
 * `- High: Thu Dec 3, between 2:00 PM and 3:00 PM HST, +0.45 m (+1.5 ft)`. Each end carries its
 * own facts: across a clock change both ends are labelled with their own zone, and a window that
 * ends on a later date after midnight names the end's date. A window that ends exactly at
 * midnight reads "and 12:00 AM" with no second date.
 */
function extremumLine(e: TideExtremum, timezone: string): string {
  const bounds = tideWindowBounds(e);
  const start = zoned(bounds.startMs, timezone);
  const end = zoned(bounds.endMs, timezone);
  const kind = e.kind === 'high' ? 'High' : 'Low';
  const startDate = start.toFormat('ccc LLL d');
  const endDate = end.toFormat('ccc LLL d');
  const endsAtMidnight = end.hour === 0 && end.minute === 0;
  const endDatePrefix = endDate !== startDate && !endsAtMidnight ? `${endDate}, ` : '';
  const startZone = zoneLabel(start);
  const endZone = zoneLabel(end);
  const startPart = startZone === endZone ? clock(start) : `${clock(start)} ${startZone}`;
  return (
    `- ${kind}: ${startDate}, between ${startPart} and ${endDatePrefix}${clock(end)} ` +
    `${endZone}, ${formatTideHeight(e.height)}`
  );
}

function tidePart(series: SeaLevelSeries, nowMs: number, timezone: string): string | undefined {
  const { stamps, heights } = series;
  const first = stamps[0];
  const last = stamps[stamps.length - 1];
  if (first === undefined || last === undefined || nowMs < first || nowMs > last) return undefined;

  const horizonMs = nowMs + TIDE_WINDOW_HOURS * HOUR_MS;
  const inWindow: number[] = [];
  let windowComplete = last >= horizonMs - HOUR_MS;
  stamps.forEach((s, i) => {
    if (s + HOUR_MS <= nowMs || s > horizonMs) return;
    const h = heights[i];
    if (h === null || h === undefined) {
      windowComplete = false;
      return;
    }
    inWindow.push(displayValue(h, 2));
  });
  if (inWindow.length === 0) return undefined;
  const range = displayValue(Math.max(...inWindow) - Math.min(...inWindow), 2);
  // The small-range line claims the whole window's range, so it needs every sample in the window:
  // a null or a short tail falls through to the list (G8).
  if (windowComplete && range < SMALL_TIDE_RANGE_M) {
    return (
      `The modelled tidal range here over the next 48 hours is small, ` +
      `${range.toFixed(2)} m (${(range * M_TO_FT).toFixed(1)} ft), so highs and lows are not listed.`
    );
  }

  const listed = findTideExtrema(series).filter((e) => {
    const bounds = tideWindowBounds(e);
    return bounds.endMs > nowMs && bounds.startMs <= horizonMs;
  });
  if (listed.length === 0) return undefined;
  if (listed.length > MAX_TIDE_TURNS) {
    return (
      `The model shows no clear tide here: it gives ${listed.length} highs and lows for the next 48 hours, ` +
      `more than a tide has, so they are not listed. For tide times, use an official tide table.`
    );
  }
  // An hour is a high or a low only beside two others, so a gap just outside the window counts too, and an hour that
  // the series does not have counts as one without a value (G478).
  const hasNeighbours = first <= nowMs - HOUR_MS && last > horizonMs;
  const hasGap = !windowComplete || !hasNeighbours || stamps.some((s, i) =>
    (heights[i] ?? null) === null && s + 2 * HOUR_MS > nowMs && s <= horizonMs + HOUR_MS);
  return [
    '### Modelled high and low tide',
    'Hour windows over the next 48 hours. On open coasts the official high or low can fall up to about two hours outside its window. Heights are against global mean sea level, not chart datum; local mean sea level can differ from it by about half a metre.',
    ...listed.map((e) => extremumLine(e, timezone)),
    ...(hasGap ? [TIDE_GAP_LINE] : []),
    '*In straits, sounds, estuaries and behind islands these times can be wrong by several hours.*',
  ].join('\n');
}

/** The whole section, or `''` when neither part renders. `temperatureUnit` is the one that stands first. */
export function formatModelledSection(
  input: ModelledSectionInput,
  nowMs: number,
  timezone: string,
  temperatureUnit?: TemperatureUnit
): string {
  const temperature = input.sstC !== undefined && Number.isFinite(input.sstC)
    ? `**Sea surface temperature (modelled):** ${formatTemperature(input.sstC, temperatureUnit)}`
    : undefined;
  const tide = !input.suppressTideList && input.tide !== undefined ? tidePart(input.tide, nowMs, timezone) : undefined;
  const parts = [temperature, tide].filter((part) => part !== undefined);
  if (parts.length === 0) return '';
  const oneHeading = tide === undefined ? MODELLED_TEMPERATURE_HEADING : MODELLED_TIDE_HEADING;
  return [
    parts.length === 2 ? MODELLED_SECTION_HEADING : oneHeading,
    '*Modelled by Open-Meteo Marine from Copernicus Marine Service ocean models (about 8 km grid), not observed. Not for navigation.*',
    '',
    parts.join('\n\n'),
  ].join('\n');
}
