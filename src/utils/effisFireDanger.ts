/**
 * Copernicus EFFIS fire danger forecast (Fire Weather Index): pure request params, HTML parse,
 * danger class and section copy (zero I/O).
 *
 * Three-layer split: `services/effis.ts` fetches, this module computes, the handler renders. This
 * module owns the constants the service imports (never the reverse).
 *
 * Contract for the service: call `parseEffisFireDanger(body)` BEFORE the cache write, so an unusable
 * answer is never cached. Cache `value` and `masked`; return `absent` uncached. Contract for the
 * handler: build the day list from `effisForecastDates`, settle each day to a `EffisDay` (a rejected
 * fetch is `{ state: 'failed' }`, built by the handler), then call `formatFireDangerSection`, which
 * returns `null` when no section should show.
 *
 * Four day states exist, none of which is an all-clear: `value`, `masked` (EFFIS publishes no value
 * for the cell), `absent` (an empty answer) and `failed`.
 */

import { DateTime } from 'luxon';
import { displayValue } from './displayBanding.js';
import { formatDayLabel } from './spaceWeather.js';

// ---------------------------------------------------------------------------
// Constants (S1)
// ---------------------------------------------------------------------------

/** The box EFFIS declares for its own European layer. Inclusive. */
export const EFFIS_DOMAIN_BOX = {
  minLatitude: 25,
  maxLatitude: 72,
  minLongitude: -25,
  maxLongitude: 50,
} as const;

/** Days asked for: today and the next two, in the point's local calendar. */
export const EFFIS_FORECAST_DAYS = 3;

/** The number EFFIS writes where it publishes no value. */
export const EFFIS_NO_DATA = -9999;

/** Response size cap. The largest current answer is 560 bytes. */
export const EFFIS_MAX_RESPONSE_BYTES = 64 * 1024;

/** The one fixed text for an answer that is not a usable single-day table. */
export const EFFIS_UNUSABLE_RESPONSE_TEXT = 'EFFIS returned an unusable response';

const FWI_LABEL = 'Fire Weather Index (FWI)';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type EffisParsed =
  | { state: 'value'; fwi: number }
  | { state: 'masked' }
  | { state: 'absent' };

export type EffisDayResult = EffisParsed | { state: 'failed' };

export interface EffisDay {
  /** Local calendar date, `YYYY-MM-DD`. */
  date: string;
  result: EffisDayResult;
}

export interface EffisPoint {
  latitude: number;
  longitude: number;
}

// ---------------------------------------------------------------------------
// Domain and request
// ---------------------------------------------------------------------------

/**
 * True when the point is inside EFFIS's box. A request filter only: it is never a rendered claim
 * about where the forecast is valid.
 */
export function isInEffisDomain(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= EFFIS_DOMAIN_BOX.minLatitude &&
    latitude <= EFFIS_DOMAIN_BOX.maxLatitude &&
    longitude >= EFFIS_DOMAIN_BOX.minLongitude &&
    longitude <= EFFIS_DOMAIN_BOX.maxLongitude
  );
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  // Math.round(-0.001 * 100) is -0. Keep -0 out of every key and URL.
  return rounded === 0 ? 0 : rounded;
}

/** The point at 2 dp, `-0` normalised to `0`. The cache key and the bbox both derive from it. */
export function effisPoint(latitude: number, longitude: number): EffisPoint {
  return { latitude: round2(latitude), longitude: round2(longitude) };
}

function fixed2(value: number): string {
  const text = value.toFixed(2);
  return text === '-0.00' ? '0.00' : text;
}

/** The `GetFeatureInfo` query parameters for one point and one local date. */
export function effisRequestParams(point: EffisPoint, date: string): Record<string, string | number> {
  const p = effisPoint(point.latitude, point.longitude);
  const bbox = [
    fixed2(p.longitude - 0.05),
    fixed2(p.latitude - 0.05),
    fixed2(p.longitude + 0.05),
    fixed2(p.latitude + 0.05),
  ].join(',');
  return {
    service: 'WMS',
    version: '1.1.1',
    request: 'GetFeatureInfo',
    layers: 'ecmwf.query',
    query_layers: 'ecmwf.query',
    styles: '',
    srs: 'EPSG:4326',
    bbox,
    width: 101,
    height: 101,
    x: 50,
    y: 50,
    feature_count: 1,
    info_format: 'text/html',
    format: 'image/png',
    time: date,
  };
}

/**
 * Today and the next two local calendar dates in the point's zone. An unreadable zone or clock gives
 * an empty list, and the section then omits itself.
 */
export function effisForecastDates(nowMs: number, timezone: string): string[] {
  const dates: string[] = [];
  for (let i = 0; i < EFFIS_FORECAST_DAYS; i++) {
    const date = DateTime.fromMillis(nowMs, { zone: timezone }).plus({ days: i }).toISODate();
    if (date === null) {
      return [];
    }
    dates.push(date);
  }
  return dates;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

const ROW = /<tr>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>\s*<\/tr>/gi;
// Sign, integer or fraction, optional exponent. EFFIS answers 4.8962727e-05 for a calm winter day.
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * The body without its HTML comments, so a commented-out row is never read. One linear pass; a
 * comment that never closes makes the body unusable.
 */
function withoutComments(body: string): string {
  const [head, ...rest] = body.split('<!--');
  return rest.reduce((visible, part) => {
    const end = part.indexOf('-->');
    if (end === -1) {
      throw new Error(EFFIS_UNUSABLE_RESPONSE_TEXT);
    }
    return visible + part.slice(end + 3);
  }, head);
}

/**
 * Parse one single-day answer. A body that is empty after trimming is `absent`. Rows are read by
 * label, never by position, and exactly one FWI row is required: two or more mean the answer holds
 * several unlabelled days. The label itself must also occur once, so a second FWI row whose markup
 * the row pattern does not match still refuses the body. Anything else throws the fixed unusable-response text.
 */
export function parseEffisFireDanger(body: unknown): EffisParsed {
  if (typeof body !== 'string') {
    throw new Error(EFFIS_UNUSABLE_RESPONSE_TEXT);
  }
  if (body.trim() === '') {
    return { state: 'absent' };
  }

  const visible = withoutComments(body);
  const values: string[] = [];
  for (const match of visible.matchAll(ROW)) {
    if (match[1].trim() === FWI_LABEL) {
      values.push(match[2].trim());
    }
  }
  const labelCount = visible.split(FWI_LABEL).length - 1;
  if (labelCount !== 1 || values.length !== 1 || !NUMBER.test(values[0])) {
    throw new Error(EFFIS_UNUSABLE_RESPONSE_TEXT);
  }

  const fwi = Number(values[0]);
  if (!Number.isFinite(fwi)) {
    throw new Error(EFFIS_UNUSABLE_RESPONSE_TEXT);
  }
  if (fwi === EFFIS_NO_DATA) {
    return { state: 'masked' };
  }
  if (fwi < 0) {
    throw new Error(EFFIS_UNUSABLE_RESPONSE_TEXT);
  }
  return { state: 'value', fwi };
}

// ---------------------------------------------------------------------------
// Class and copy
// ---------------------------------------------------------------------------

/** EFFIS's own class for an FWI already rounded to the one decimal the section prints. */
export function fireDangerClass(shown: number): string {
  if (shown > 70) return 'Very Extreme';
  if (shown >= 50) return 'Extreme';
  if (shown >= 38) return 'Very High';
  if (shown >= 21.3) return 'High';
  if (shown >= 11.2) return 'Moderate';
  return 'Low';
}

const HEADING = '## Fire Danger Forecast (EFFIS)';

const DESCRIPTION =
  "*Fire Weather Index from the ECMWF forecast for the grid cell (about 8 km), with EFFIS's danger classes. It rates how readily a fire would start and spread in the forecast weather. It does not say whether a fire is burning, and EFFIS's answer carries no issue time.*";

const SOURCE_BASE =
  'Source: European Forest Fire Information System (EFFIS), Copernicus Emergency Management Service, © European Union, CC BY 4.0.';

const MASKED_LINE =
  'EFFIS publishes no fire danger value for this grid cell for today or the next two days. That is not a low-danger rating.';

function dayLine(day: EffisDay): string {
  const label = formatDayLabel(day.date);
  if (day.result.state !== 'value') {
    return `- **${label}:** not available`;
  }
  const shown = displayValue(day.result.fwi, 1);
  return `- **${label}:** ${fireDangerClass(shown)} (FWI ${shown.toFixed(1)})`;
}

/**
 * The section text, or `null` when no section should show. At least one `value` gives the list
 * (every other day reads `not available`). No `value`, at least one `masked` and nothing `absent` or
 * `failed` gives the masked form. Anything else gives `null`.
 */
export function formatFireDangerSection(days: readonly EffisDay[]): string | null {
  if (days.some((d) => d.result.state === 'value')) {
    return [
      HEADING,
      // Above the list: a low class can follow a high fire-detection tier in the same report.
      DESCRIPTION,
      days.map(dayLine).join('\n'),
      `*${SOURCE_BASE} FWI rounded to one decimal.*`,
    ].join('\n\n');
  }
  const onlyMasked = days.length > 0 && days.every((d) => d.result.state === 'masked');
  if (onlyMasked) {
    return [HEADING, MASKED_LINE, `*${SOURCE_BASE}*`].join('\n\n');
  }
  return null;
}
