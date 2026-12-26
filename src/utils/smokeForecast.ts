/**
 * NOAA's model forecast of smoke near the ground, from the NWS image service (pure, zero I/O).
 *
 * Three-layer split: `src/services/smokeForecast.ts` fetches, this module chooses the sector, builds the
 * request, reads the answer and writes the text, `src/handlers/smokeSection.ts` composes. The service imports
 * the constants from here, never the reverse.
 *
 * - The model is NOAA's RAP: smoke from fires, at about 8 m, one instantaneous value an hour.
 * - A `0` can mean "no smoke", "outside the grid" or "the model does not know the fire", and the source does not
 *   tell them apart. So a zero is never printed, and nothing here says or suggests that the air is free of smoke.
 * - The parsed value holds no age, no day and no verdict (G7): those are worked out per call.
 */

import type { SmokeCatalogAttributes, SmokeIdentifyResponse } from '../types/smokeForecast.js';

// ---------------------------------------------------------------------------
// Constants (pinned to literals in the tests, G160)
// ---------------------------------------------------------------------------

/** Per-request cap. */
export const SMOKE_REQUEST_TIMEOUT_MS = 5_000;
/** The section's own wait. */
export const SMOKE_SECTION_WAIT_MS = 6_000;
/** More than 8 times the largest answer seen (19 KB). */
export const SMOKE_MAX_RESPONSE_BYTES = 262_144;
/** Hours in one answer: 52 seen. One more than this and the answer is unusable (G8). */
export const SMOKE_MAX_VALUES = 200;
/** kg/m³ to μg/m³. The service's own text names another unit, which is wrong. */
export const SMOKE_UNIT_FACTOR = 1e9;
/** kg/m³. A higher value is no reading; it also catches a silent change of unit to μg/m³. */
export const SMOKE_MAX_PLAUSIBLE_KG_M3 = 1e-4;

export const SMOKE_UNUSABLE_MESSAGE = 'NWS smoke forecast returned an unusable response';

// ---------------------------------------------------------------------------
// Sector and request
// ---------------------------------------------------------------------------

export type SmokeSector = 'conus' | 'alaska' | 'hawaii';

export interface SmokePoint {
  latitude: number;
  longitude: number;
}

/**
 * The sector of the source to ask for a point, or `null` for no request. Routing only, never rendered (G53).
 *
 * The numbers are those of the first three boxes of `isInUS` (`src/utils/geography.ts`). That function also holds
 * Puerto Rico, which the source does not cover, so it is not called here; a test compares the two along the edges.
 */
export function smokeSector(latitude: number, longitude: number): SmokeSector | null {
  if (latitude >= 24.5 && latitude <= 49.4 && longitude >= -125 && longitude <= -66.9) return 'conus';
  if (latitude >= 51 && latitude <= 71.4 && longitude >= -180 && longitude <= -129.9) return 'alaska';
  if (latitude >= 18.9 && latitude <= 28.5 && longitude >= -178.4 && longitude <= -154.8) return 'hawaii';
  return null;
}

/** The point at 2 dp. The cache key and the request both derive from it (G284). */
export function smokePoint(latitude: number, longitude: number): SmokePoint {
  return { latitude: Math.round(latitude * 100) / 100, longitude: Math.round(longitude * 100) / 100 };
}

/** The `identify` parameters. The sector comes from the closed list, never from the caller's text. */
export function smokeRequestParams(point: SmokePoint, sector: SmokeSector): Record<string, string> {
  return {
    geometry: JSON.stringify({ x: point.longitude, y: point.latitude, spatialReference: { wkid: 4326 } }),
    geometryType: 'esriGeometryPoint',
    returnGeometry: 'false',
    returnCatalogItems: 'true',
    mosaicRule: JSON.stringify({ mosaicMethod: 'esriMosaicNone', where: `category=1 AND idp_subset='${sector}'` }),
    f: 'json'
  };
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

export interface SmokeHour {
  validAtMs: number;
  /** μg/m³, or `null` for a missing value. The row stays, so that a day can say that an hour is missing. */
  ugPerM3: number | null;
}

export interface SmokeForecast {
  issuedAtMs: number;
  /** Sorted by time, no time twice. */
  hours: SmokeHour[];
}

const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
/** The range of a JavaScript date. */
const MAX_DATE_MS = 8.64e15;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unusable(): never {
  throw new Error(SMOKE_UNUSABLE_MESSAGE);
}

function readTime(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || Math.abs(value) > MAX_DATE_MS) return unusable();
  return value;
}

/** μg/m³, or `null`. `Number('')` and `Number(null)` are 0, so only a number or a decimal text is read. */
function readValue(value: unknown): number | null {
  const kg = typeof value === 'number' ? value : typeof value === 'string' && DECIMAL_RE.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(kg) || kg < 0 || kg > SMOKE_MAX_PLAUSIBLE_KG_M3) return null;
  return kg * SMOKE_UNIT_FACTOR;
}

/**
 * One `identify` answer. Throws one fixed text when the values cannot be paired with their hours for certain: an
 * `error` body, unequal or empty or too long lists, more than one sector or issue time, a repeated or unreadable
 * time. One bad value is only a missing hour.
 */
export function parseSmokeForecast(body: unknown): SmokeForecast {
  if (!isRecord(body)) return unusable();
  const answer = body as SmokeIdentifyResponse;
  if (answer.error !== undefined) return unusable();
  const values = isRecord(answer.properties) ? answer.properties.Values : undefined;
  const features = isRecord(answer.catalogItems) ? answer.catalogItems.features : undefined;
  if (!Array.isArray(values) || !Array.isArray(features)) return unusable();
  if (values.length !== features.length || values.length > SMOKE_MAX_VALUES) return unusable();

  const sectors = new Set<string>();
  const issued = new Set<number>();
  const hours = new Map<number, SmokeHour>();
  features.forEach((feature: unknown, i) => {
    if (!isRecord(feature) || !isRecord(feature.attributes)) return unusable();
    const attributes = feature.attributes as SmokeCatalogAttributes;
    if (typeof attributes.idp_subset !== 'string') return unusable();
    sectors.add(attributes.idp_subset);
    issued.add(readTime(attributes.idp_issueddate));
    const validAtMs = readTime(attributes.idp_validtime);
    if (hours.has(validAtMs)) return unusable();
    hours.set(validAtMs, { validAtMs, ugPerM3: readValue(values[i]) });
  });
  // Also the empty lists of a point outside every raster: no sector and no issue time.
  const [issuedAtMs] = issued;
  if (sectors.size !== 1 || issued.size !== 1 || issuedAtMs === undefined) return unusable();
  return { issuedAtMs, hours: [...hours.values()].sort((a, b) => a.validAtMs - b.validAtMs) };
}
