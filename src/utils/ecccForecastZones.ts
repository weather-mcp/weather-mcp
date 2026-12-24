/**
 * Whether a point lies in no public forecast zone of Environment Canada (`src/data/ecccForecastZones.ts`).
 *
 * Alerts stay in those zones, and about 38 % of Canada's land has none, most of it in the north. An
 * empty list of alerts there is no all-clear. `get_alerts` then prints `OUTSIDE_FORECAST_ZONES_REASON`.
 *
 * GEOMETRY ONLY. The caller must hold the country code `ca` first (GOTCHAS G53, G99): the answer is
 * also `true` in Alaska, Greenland and Norway, where Environment Canada makes no forecast at all.
 *
 * `true` means: no zone in the list of `ECCC_FORECAST_ZONES_DATE` reaches the point. The outlines are
 * simplified, so a point needs a margin: no corner of a real zone north of 50 degrees is more than
 * 1.5 km from the table. With the 5 km here, a point that has a zone never gets `true`. The strip of
 * 5 km along the zones keeps the usual answer. South of 50 degrees there is no real gap, so the
 * answer there is always `false`.
 *
 * Pure: no I/O. The table is decoded once, on the first call that needs it.
 */

import { ECCC_FORECAST_ZONES, ECCC_FORECAST_ZONES_DATE } from '../data/ecccForecastZones.js';
import { KM_PER_DEGREE, distanceToRingKm, pointInRing, type Ring } from './pointInPolygon.js';

const MIN_LATITUDE = 50;
const MARGIN_KM = 5;

/** Why an empty list of alerts is no all-clear at such a point: the last sentence of the answer. */
export const OUTSIDE_FORECAST_ZONES_REASON =
  `Environment Canada's public forecast zones (list of ${ECCC_FORECAST_ZONES_DATE}) do not reach this point, ` +
  'so a warning for it may be missing here.';

interface Outline {
  ring: Ring;
  south: number;
  north: number;
  west: number;
  east: number;
}

function decodeOutline(coded: readonly number[]): Outline {
  const ring: Array<[number, number]> = [];
  let lat = 0;
  let lon = 0;
  for (let i = 0; i + 1 < coded.length; i += 2) {
    lat += coded[i];
    lon += coded[i + 1];
    ring.push([lat / 100, lon / 100]);
  }
  const lats = ring.map(point => point[0]);
  const lons = ring.map(point => point[1]);
  return {
    ring,
    south: Math.min(...lats),
    north: Math.max(...lats),
    west: Math.min(...lons),
    east: Math.max(...lons)
  };
}

let decoded: readonly Outline[] | undefined;

/** `true` at 50 degrees north or more, 5 km or more from every zone. See the header. */
export function isOutsideForecastZones(latitude: number, longitude: number): boolean {
  if (!(latitude >= MIN_LATITUDE)) {
    return false;
  }
  decoded ??= ECCC_FORECAST_ZONES.map(decodeOutline);
  const latMargin = MARGIN_KM / KM_PER_DEGREE;
  // Degrees of longitude are shorter here, so the same distance is more of them.
  const lonMargin = latMargin / Math.cos((latitude * Math.PI) / 180);
  return !decoded.some(({ ring, south, north, west, east }) => {
    if (
      latitude < south - latMargin ||
      latitude > north + latMargin ||
      longitude < west - lonMargin ||
      longitude > east + lonMargin
    ) {
      return false;
    }
    return pointInRing(latitude, longitude, ring) || distanceToRingKm(latitude, longitude, ring) < MARGIN_KM;
  });
}
