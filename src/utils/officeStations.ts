/**
 * The stations of an NWS forecast office, for a point whose own station list is empty.
 *
 * NWS answers 200 with an empty station list for points it covers (both grids of the Anchorage
 * office, December 2026), while the stations there report normally. The office's page
 * (`/offices/{cwa}`) names its approved stations, and `/stations?id=…` gives their positions.
 * This module reads those two bodies and picks the near stations; `NOAAService.getOfficeStations`
 * makes the requests. Both bodies are read as `unknown` (G197).
 *
 * Each parser says whether its body was read whole. A body with a bad member still gives the good
 * ones, but "nothing near" may then not be claimed from it.
 *
 * Pure, zero I/O, no logging. The service imports the constants from here, never the reverse.
 */

import { IANAZone } from 'luxon';
import { CacheConfig } from '../config/cache.js';
import { DisplayThresholds } from '../config/displayThresholds.js';
import type { ListedStation } from '../types/noaa.js';
import type { UnitPreferences } from '../config/units.js';
import { calculateDistance } from './distance.js';
import { isWithinElevationLimit } from './elevationLimit.js';
import { MEASURED_ELEVATION_DIFFERENCE_M } from './measuredNearby.js';
import { MIN_RETRY_ATTEMPT_MS } from './toolBudget.js';
import { formatElevationFromM } from './unitFormat.js';
import { celsiusToFahrenheit, metersToFeet } from './units.js';
import { singleLineText } from './upstreamText.js';

/** Farthest office station that may stand for the point, inclusive. The limit of the other station sections. */
export const OFFICE_STATION_RADIUS_KM = 25;

/** Most station codes asked for in one request. The largest of nine offices asked had 160. More is refused, never cut (G8). */
export const OFFICE_STATION_MAX_CODES = 200;

/** Time for finding the stations, all requests together, and again for reading their reports. */
export const OFFICE_STATION_BUDGET_MS = 6_000;

/**
 * Time of the tool call that the office step and the reads of its stations leave alone: the whole
 * timeout of one fallback request, so a slow model answer that worked without this step still
 * arrives, and one more attempt for a retry (G220). With an `API_TIMEOUT_MS` of
 * 50 s or more nothing is left for the step, and it is skipped. A caller with no fallback
 * (`source: "noaa"`) passes a reserve of 0 instead.
 */
export const OFFICE_STATION_RESERVE_MS = CacheConfig.apiTimeoutMs + MIN_RETRY_ATTEMPT_MS;

/** How far ahead of our clock a report may be dated: clock skew, not a report from the future. */
export const OFFICE_REPORT_MAX_SKEW_MS = 5 * 60_000;

const STATION_CODE_PATTERN = /^[A-Z0-9]{3,10}$/;

/** What a body gave, and whether every member of it could be read. */
export interface OfficeStationRead<T> {
  items: T[];
  complete: boolean;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Distance from the requested point to a station, or `null` when the station
 * list gives no usable position. The body is not type-checked (G197), so the
 * `[longitude, latitude]` pair is read as unknown.
 */
export function stationDistanceKm(station: ListedStation, latitude: number, longitude: number): number | null {
  const coordinates: unknown = station.geometry?.coordinates;
  if (!Array.isArray(coordinates)) {
    return null;
  }
  const [stationLongitude, stationLatitude] = coordinates as unknown[];
  if (
    typeof stationLongitude !== 'number' || !Number.isFinite(stationLongitude) || Math.abs(stationLongitude) > 180 ||
    typeof stationLatitude !== 'number' || !Number.isFinite(stationLatitude) || Math.abs(stationLatitude) > 90
  ) {
    return null;
  }
  return calculateDistance(latitude, longitude, stationLatitude, stationLongitude);
}

/**
 * The station codes on an office's page (`approvedObservationStations`, full URLs), each once.
 * `null` when there is no such array, no usable code, or more codes than one request may ask for.
 */
export function parseOfficeStationCodes(body: unknown): OfficeStationRead<string> | null {
  const listed = asObject(body)?.approvedObservationStations;
  if (!Array.isArray(listed)) {
    return null;
  }
  const codes = new Set<string>();
  let complete = true;
  for (const entry of listed as unknown[]) {
    const code = typeof entry === 'string' ? entry.slice(entry.lastIndexOf('/') + 1) : '';
    if (STATION_CODE_PATTERN.test(code)) {
      codes.add(code);
    } else {
      complete = false;
    }
  }
  if (codes.size === 0 || codes.size > OFFICE_STATION_MAX_CODES) {
    return null;
  }
  return { items: [...codes], complete };
}

/**
 * The stations of a `/stations?id=…` answer that were asked for and have a usable position.
 * `null` when there is no list or no usable station. `complete` is false when a code that was asked
 * for has no usable station here: its position is not known, so it could be the nearest one.
 */
export function parseOfficeStations(body: unknown, codes: readonly string[]): OfficeStationRead<ListedStation> | null {
  const features = asObject(body)?.features;
  if (!Array.isArray(features)) {
    return null;
  }
  const missing = new Set(codes);
  const stations: ListedStation[] = [];
  for (const feature of features as unknown[]) {
    const entry = asObject(feature);
    const properties = asObject(entry?.properties);
    const code = properties?.stationIdentifier;
    if (typeof code !== 'string' || !missing.has(code)) {
      continue;
    }
    const { name, timeZone, elevation } = properties ?? {};
    const station: ListedStation = {
      geometry: asObject(entry?.geometry) as ListedStation['geometry'],
      properties: {
        stationIdentifier: code,
        name: typeof name === 'string' ? name : '',
        // A zone that is no zone would make every printed time throw; '' lets the reader's own guess answer
        timeZone: typeof timeZone === 'string' && IANAZone.isValidZone(timeZone) ? timeZone : '',
        elevation: asObject(elevation) as ListedStation['properties']['elevation']
      }
    };
    if (stationDistanceKm(station, 0, 0) === null) {
      continue;
    }
    missing.delete(code);
    stations.push(station);
  }
  return stations.length === 0 ? null : { items: stations, complete: missing.size === 0 };
}

/** The stations within `OFFICE_STATION_RADIUS_KM` of the point, nearest first. Always a new array. */
export function nearestOfficeStations(
  stations: readonly ListedStation[],
  latitude: number,
  longitude: number
): ListedStation[] {
  return stations
    .map(station => ({ station, km: stationDistanceKm(station, latitude, longitude) }))
    .filter((entry): entry is { station: ListedStation; km: number } =>
      entry.km !== null && entry.km <= OFFICE_STATION_RADIUS_KM)
    .sort((a, b) => a.km - b.km)
    .map(entry => entry.station);
}

/** The code that a report gives for its own station, from the URL in `station` or from a bare code. */
function lastSegment(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  return value.trim().replace(/\/+$/, '').split('/').pop();
}

/**
 * Does this report belong to the station that was asked? A report that names no station does. The
 * name and distance beside a reading come from the station asked, so another station's report must
 * never stand under them.
 */
export function isReportOfStation(properties: unknown, code: string): boolean {
  const { station, stationId } = asObject(properties) ?? {};
  return [lastSegment(station), lastSegment(stationId)].every(given => given === undefined || given === code);
}

/**
 * Whose report it is when it is not that of the station asked: what it names itself, in `station` or `stationId`.
 * Two fields that name different stations leave it open.
 */
export function otherStationOf(properties: unknown): string {
  const { station, stationId } = asObject(properties) ?? {};
  const [url, code] = [lastSegment(station), lastSegment(stationId)];
  if (url !== undefined && code !== undefined && url !== code) return 'not certain, because the report names two different stations';
  return singleLineText(url === undefined ? stationId : station) ?? 'not known';
}

/** How a report's exact age reads: `future` is past the allowed clock skew, `old` past 6 hours. Milliseconds, never rounded. */
export function officeReportAge(timestamp: string, nowMs: number): 'fresh' | 'old' | 'future' {
  const ageMs = nowMs - Date.parse(timestamp);
  if (ageMs < -OFFICE_REPORT_MAX_SKEW_MS) return 'future';
  return ageMs <= DisplayThresholds.currentConditions.staleAcceptanceMinutes * 60_000 ? 'fresh' : 'old';
}

/**
 * Is this a temperature that an office station's report may be shown for? A finite number in °C or
 * °F that stays finite in both display units. 0 is one. A blank or unknown unit is not: the
 * formatters would read it as °C.
 */
export function isUsableOfficeTemperature(temperature: unknown): boolean {
  const { value, unitCode } = asObject(temperature) ?? {};
  if (typeof value !== 'number' || typeof unitCode !== 'string') return false;
  const unit = /^(?:(?:wmoUnit|unit):)?deg([CF])$/.exec(unitCode)?.[1];
  if (unit === undefined) return false;
  const celsius = unit === 'F' ? ((value - 32) * 5) / 9 : value;
  return Number.isFinite(celsius) && Number.isFinite(celsiusToFahrenheit(celsius));
}

/** A height of NWS in metres, or `null` when none can be read or it is not finite in feet too. */
export function nwsElevationM(elevation: unknown): number | null {
  const { value, unitCode } = asObject(elevation) ?? {};
  return typeof value === 'number' && Number.isFinite(metersToFeet(value)) && (unitCode === 'wmoUnit:m' || unitCode === 'unit:m')
    ? value
    : null;
}

/** A station's height above sea level in metres, or `null` when the list gives none that can be read. */
export function stationElevationM(station: ListedStation): number | null {
  return nwsElevationM(station.properties.elevation);
}

/**
 * What follows the height of a station that stands much higher or lower than the point, else ''. The limit is the one
 * beyond which the measured station sections show no station. Both heights are given; nothing is corrected by them.
 * "About", because the point's height is that of its forecast cell of 2.5 km.
 */
export function stationHeightNote(stationM: number, pointM: number | null, prefs: UnitPreferences): string {
  if (pointM === null || isWithinElevationLimit(stationM, pointM, MEASURED_ELEVATION_DIFFERENCE_M)) return '';
  return `, much ${stationM < pointM ? 'lower' : 'higher'} than your point (about ${formatElevationFromM(pointM, prefs)})`;
}

/** Puts that note at the end of the station line of an answer on current conditions. */
export function addToStationLine(answer: string, note: string): string {
  return answer.replace(/^\*\*Station:\*\* .*$/m, line => line + note);
}

/** The line that says whose reading an answer shows. The caller formats the place (distance, elevation) in its own unit. */
export function officeStationNote(
  station: { name: string; stationIdentifier: string },
  placeText: string
): string {
  const name = singleLineText(station.name);
  const shown = name === undefined ? station.stationIdentifier : `${name} (${station.stationIdentifier})`;
  return `*NWS gives no station list for this point. Showing ${shown}, ${placeText}.*`;
}
