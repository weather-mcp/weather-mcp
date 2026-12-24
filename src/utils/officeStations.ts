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
import type { ListedStation } from '../types/noaa.js';
import { calculateDistance } from './distance.js';
import { MIN_RETRY_ATTEMPT_MS } from './toolBudget.js';
import { singleLineText } from './upstreamText.js';

/** Farthest office station that may stand for the point, inclusive. The limit of the other station sections. */
export const OFFICE_STATION_RADIUS_KM = 25;

/** Most station codes asked for in one request. The largest of nine offices asked had 160. More is refused, never cut (G8). */
export const OFFICE_STATION_MAX_CODES = 200;

/** Time for the whole step, all its requests together. */
export const OFFICE_STATION_BUDGET_MS = 6_000;

/**
 * Time of the tool call that the office step and the reads of its stations leave alone: one attempt
 * for the model and one for each of four later summary sections, or the model and the 20 s ACIS
 * normals gate (G220).
 */
export const OFFICE_STATION_RESERVE_MS = 5 * MIN_RETRY_ATTEMPT_MS;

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
    const { name, timeZone } = properties ?? {};
    const station: ListedStation = {
      geometry: asObject(entry?.geometry) as ListedStation['geometry'],
      properties: {
        stationIdentifier: code,
        name: typeof name === 'string' ? name : '',
        // A zone that is no zone would make every printed time throw; '' lets the reader's own guess answer
        timeZone: typeof timeZone === 'string' && IANAZone.isValidZone(timeZone) ? timeZone : ''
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

/** The line that says whose reading an answer shows. The caller formats the distance in its own unit. */
export function officeStationNote(
  station: { name: string; stationIdentifier: string },
  distanceText: string
): string {
  const name = singleLineText(station.name);
  const shown = name === undefined ? station.stationIdentifier : `${name} (${station.stationIdentifier})`;
  return `*NWS gives no station list for this point. Showing ${shown}, ${distanceText} from the requested point.*`;
}
