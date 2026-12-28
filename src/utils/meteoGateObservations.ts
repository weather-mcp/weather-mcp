/**
 * The station values of KNMI (Netherlands) and MET Norway in EUMETNET's MeteoGate hub for surface observations: the
 * facts of the two countries, the parsers, the shortlist and the join. Pure, zero I/O. `MeteoGateObservationsService`
 * fetches; `measuredNearby.ts` owns the limits, the choice and the text.
 *
 * Posture (G4, G5, G7, G8, G197, G272, G399, G408, G410):
 * - **A parameter name of the hub can hide another instrument.** In the Netherlands `air_temperature:2.0:point:PT0S`
 *   is the temperature 10 cm above the grass; the air temperature is `…:PT1M`. On 2026-12-28 Schiphol had 7.7 and
 *   8.6 °C, and its METAR 9. So each name is written out for each country and nothing else is read.
 * - **No wind and no gust.** The hub names both as `point:PT0S` and states no averaging period, and the section
 *   always prints one.
 * - **The number of a station tells whose it is.** The list names no owner. Only the numbers for which the hub names
 *   KNMI or MET Norway as the owner are read; the hub has many more series that name none.
 * - One station comes as several coverages, one for each time axis. They are joined by name and time first, and only
 *   then the newest temperature is chosen. Two different values of one name and time are none.
 * - A missing amount can be `-32766`: a value counts only in its plausible range.
 * - The amount is of 10 minutes and ends at its stamp: on 2026-12-28 the six amounts to the full hour gave the hourly
 *   amount in 33 of 38 wet hours at 16 Norwegian stations, and no other six did in more than 6. It is shown only when
 *   its stamp is that of the temperature.
 * - **The hub states no height.** The heights are those of a terrain model, for the station's place, and marked so.
 *   A height of 0 or below is one: much of the Dutch coast is there.
 */

import type { StationInfo, StationReading } from '../types/measuredStation.js';
import { calculateDistance } from './distance.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_MAX_AGE_MS,
  MEASURED_RADIUS_KM,
  MEASURED_RANGES,
  MEASURED_SLOW_MAX_AGE_MS,
  isCurrent,
  isPlausiblePosition,
  isSameSite,
  uniqueStations,
  utcMinuteStampMs,
  valueInRange,
  type ValueRange
} from './measuredNearby.js';

/** Largest station list the service accepts, unpacked (492 kB measured for Norway). */
export const HUB_LIST_MAX_RESPONSE_BYTES = 6 * 1024 * 1024;
/** Largest answer for one station the service accepts, unpacked (8 kB measured with a value for each minute). */
export const HUB_STATION_MAX_RESPONSE_BYTES = 512 * 1024;
/** Largest answer with terrain heights the service accepts (248 bytes measured for 40 places). */
export const HUB_HEIGHTS_MAX_RESPONSE_BYTES = 16 * 1024;
/** Most stations a list may hold. */
export const HUB_MAX_STATIONS = 5_000;
/** Most stations whose terrain height is asked for. */
export const HUB_SHORTLIST = 10;
/** Most stations whose values are asked for. */
export const HUB_MAX_STATIONS_TRIED = 2;

/** What differs between the two countries. */
export interface HubCountry {
  /** The `service` log field. */
  readonly service: string;
  /** The first word of every fixed text. */
  readonly adjective: string;
  /** The first part of every cache key. */
  readonly keyPrefix: string;
  /** The box of the list request: west, south, east, north. */
  readonly bbox: string;
  /** The station numbers of the national service. */
  readonly stationId: RegExp;
  readonly temperature: string;
  readonly humidity: string;
  readonly precipitation?: string;
  /** Fewest usable stations of a list that is used at all (project limit). */
  readonly minStations: number;
  /** The oldest value that is used, in milliseconds. */
  readonly maxAgeMs: number;
}

/** Norway with Svalbard, without Jan Mayen. 1,060 stations were seen; a third of them report once an hour. */
export const HUB_NORWAY: HubCountry = Object.freeze({
  // Not the names of the forecast and the radar nowcast.
  service: 'MetNoStations',
  adjective: 'Norwegian',
  keyPrefix: 'metno',
  bbox: '4,57.9,34,81',
  stationId: /^0-(?:20000-0-01\d{3}|578-0-\d{1,6})$/,
  temperature: 'air_temperature:2.0:point:PT0S',
  humidity: 'relative_humidity:2.0:point:PT0S',
  precipitation: 'precipitation_amount:0.0:sum:PT10M',
  minStations: 500,
  maxAgeMs: MEASURED_SLOW_MAX_AGE_MS
});

/** The Netherlands. 40 stations were seen. */
export const HUB_NETHERLANDS: HubCountry = Object.freeze({
  service: 'KNMI',
  adjective: 'Dutch',
  keyPrefix: 'knmi',
  bbox: '3.3,50.7,7.3,53.7',
  stationId: /^0-(?:20000-0-06[23]\d{2}|528-0-\d{5})$/,
  // Never PT0S: that is the temperature 10 cm above the grass.
  temperature: 'air_temperature:2.0:point:PT1M',
  humidity: 'relative_humidity:2.0:point:PT1M',
  minStations: 20,
  maxAgeMs: MEASURED_MAX_AGE_MS
});

/** The parameter names that are asked for and read. */
export function hubParameterNames(country: HubCountry): string {
  const { temperature, humidity, precipitation } = country;
  return [temperature, humidity, ...(precipitation === undefined ? [] : [precipitation])].join(',');
}

/** The open interval of a request, from `windowMs` before the clock, cut to the minute. */
export function hubSince(nowMs: number, windowMs: number): string {
  return `${new Date(nowMs - windowMs).toISOString().slice(0, 16)}:00Z/..`;
}

/** Fixed messages: an answer was not usable. */
export function hubListUnusable(country: HubCountry): string {
  return `${country.adjective} station list returned an unusable response`;
}
export function hubValuesUnusable(country: HubCountry): string {
  return `${country.adjective} station readings returned an unusable response`;
}
export function hubHeightsUnusable(country: HubCountry): string {
  return `${country.adjective} station heights returned an unusable response`;
}

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether an answer says itself that it is only a part: another page, or a count of another size than what came.
 * The hub sent neither on 2026-12-28, and an answer without them is taken as whole. The link is never followed.
 */
function isPart({ links, numberMatched, numberReturned }: Node, received: number): boolean {
  if (Array.isArray(links) && links.some((link) => isNode(link) && link.rel === 'next')) return true;
  return [numberMatched, numberReturned].some((count) => typeof count === 'number' && count !== received);
}

/** A station number of the country's own service. It goes into a URL and a key, so it is tested before both (G5). */
export function isHubStationId(country: HubCountry, id: unknown): id is string {
  return typeof id === 'string' && country.stationId.test(id);
}

/**
 * The parser of a country's list: number, name and place, never a reading and no height. It throws a fixed error
 * when the body is no list or only a part of one, or holds too many entries or too few usable stations.
 */
export function hubListParser(country: HubCountry): (body: unknown) => StationInfo[] {
  return (body) => {
    const features = isNode(body) && body.type === 'FeatureCollection' ? body.features : undefined;
    if (!Array.isArray(features) || features.length > HUB_MAX_STATIONS || isPart(body as Node, features.length)) {
      throw new Error(hubListUnusable(country));
    }
    const stations: StationInfo[] = [];
    for (const feature of features as unknown[]) {
      if (!isNode(feature) || !isNode(feature.properties) || !isNode(feature.geometry)) continue;
      const { id: stationId, properties, geometry } = feature;
      const { name } = properties;
      const parameters = properties['parameter-name'];
      // A station that has the temperature at another level or of another instrument only.
      if (!Array.isArray(parameters) || !parameters.includes(country.temperature)) continue;
      if (!isHubStationId(country, stationId) || typeof name !== 'string' || name === '') continue;
      const [longitude, latitude] = Array.isArray(geometry.coordinates) ? (geometry.coordinates as unknown[]) : [];
      if (!isPlausiblePosition(latitude, longitude)) continue;
      stations.push({ stationId, name, latitude: Number(latitude), longitude: Number(longitude) });
    }
    const unique = uniqueStations(stations);
    if (unique.length < country.minStations) throw new Error(hubListUnusable(country));
    return unique;
  };
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * The stations whose terrain height is worth asking for: within `MEASURED_RADIUS_KM` of the true point, the nearest
 * first, then by number, `HUB_SHORTLIST` at most. By distance alone, because no height is known yet.
 */
export function hubShortlist(stations: readonly StationInfo[], latitude: number, longitude: number): StationInfo[] {
  return stations
    .map((station) => ({
      station,
      distanceKm: calculateDistance(latitude, longitude, station.latitude, station.longitude)
    }))
    .filter(({ distanceKm }) => distanceKm <= MEASURED_RADIUS_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm || compareText(a.station.stationId, b.station.stationId))
    .slice(0, HUB_SHORTLIST)
    .map(({ station }) => station);
}

/** The one order of a height request and of its key, whatever the order of the caller. */
export function inHeightOrder(stations: readonly StationInfo[]): StationInfo[] {
  return [...stations].sort((a, b) => compareText(a.stationId, b.stationId));
}

/** The terrain height at one station. */
export interface HubHeight {
  stationId: string;
  elevationM: number;
}

/**
 * The parser of the terrain heights of `stations`, in the order that was asked for. Each height is tied to its
 * station here: another caller can have the same stations in another order. A height that cannot be true is left
 * out; an answer of another length is refused, because nothing says whose the heights are.
 */
export function hubHeightsParser(country: HubCountry, stations: readonly StationInfo[]): (body: unknown) => HubHeight[] {
  return (body) => {
    const heights = isNode(body) ? body.elevation : undefined;
    if (!Array.isArray(heights) || heights.length !== stations.length) throw new Error(hubHeightsUnusable(country));
    return stations.flatMap(({ stationId }, index) => {
      const elevationM = valueInRange(heights[index], MEASURED_ELEVATION_RANGE_M);
      return elevationM === undefined ? [] : [{ stationId, elevationM }];
    });
  };
}

/** The stations with their terrain heights, by number. One without a height keeps none, so it is never chosen. */
export function withHubHeights(stations: readonly StationInfo[], heights: readonly HubHeight[]): StationInfo[] {
  const byId = new Map(heights.map(({ stationId, elevationM }) => [stationId, elevationM]));
  return stations.map((station) => {
    const elevationM = byId.get(station.stationId);
    return elevationM === undefined ? station : { ...station, elevationM, elevationSource: 'terrain' };
  });
}

/** The newest values of one station. */
export type HubValues = Pick<StationReading, 'observedAtMs' | 'temperatureC' | 'humidityPct' | 'precipitation'>;

const STAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):00Z$/;

function stampMs(text: unknown): number | undefined {
  const match = typeof text === 'string' ? STAMP.exec(text) : null;
  return match === null ? undefined : utcMinuteStampMs(match.slice(1).join(''));
}

/** The one place of a coverage, when it can exist. */
function placeOf(axes: Node): { latitude: number; longitude: number } | undefined {
  const one = (axis: unknown): unknown =>
    isNode(axis) && Array.isArray(axis.values) && axis.values.length === 1 ? (axis.values as unknown[])[0] : undefined;
  const latitude = one(axes.y);
  const longitude = one(axes.x);
  return isPlausiblePosition(latitude, longitude)
    ? { latitude: Number(latitude), longitude: Number(longitude) }
    : undefined;
}

/** The values of one quantity by time. `null` marks a time with two different values. */
type Series = Map<number, number | null>;

/**
 * The parser of the answer for one listed station: its newest temperature with what has the same time, or `null`
 * when it gave none. It throws one fixed error when the body is no coverage or only a part, a coverage is of another station or
 * more than 1 km from the listed place, or a list of values is not as long as its list of times.
 */
export function hubStationParser(country: HubCountry, station: StationInfo): (body: unknown) => HubValues | null {
  const refuse = (): never => {
    throw new Error(hubValuesUnusable(country));
  };
  return (body) => {
    if (!isNode(body)) return refuse();
    const coverages = body.type === 'CoverageCollection' ? body.coverages : body.type === 'Coverage' ? [body] : undefined;
    if (!Array.isArray(coverages) || coverages.length === 0 || isPart(body, coverages.length)) return refuse();

    const ranges: ReadonlyArray<readonly [string | undefined, ValueRange]> = [
      [country.temperature, MEASURED_RANGES.temperature],
      [country.humidity, MEASURED_RANGES.humidity],
      [country.precipitation, MEASURED_RANGES.precipitation]
    ];
    const [temperature, humidity, precipitation] = ranges.map((): Series => new Map());
    const series = [temperature, humidity, precipitation];

    for (const coverage of coverages as unknown[]) {
      if (!isNode(coverage) || coverage['metocean:wigosId'] !== station.stationId) return refuse();
      const axes = isNode(coverage.domain) ? coverage.domain.axes : undefined;
      if (!isNode(axes) || !isNode(axes.t) || !Array.isArray(axes.t.values) || !isNode(coverage.ranges)) return refuse();
      const place = placeOf(axes);
      if (place === undefined || !isSameSite(place, station)) return refuse();
      const times = (axes.t.values as unknown[]).map(stampMs);
      for (const range of Object.values(coverage.ranges)) {
        if (!isNode(range) || !Array.isArray(range.values) || range.values.length !== times.length) return refuse();
      }
      ranges.forEach(([name, plausible], quantity) => {
        const range = name === undefined ? undefined : (coverage.ranges as Node)[name];
        if (range === undefined) return;
        const held = series[quantity];
        ((range as Node).values as unknown[]).forEach((raw, index) => {
          const atMs = times[index];
          const value = valueInRange(raw, plausible);
          if (atMs === undefined || value === undefined) return;
          const before = held.get(atMs);
          held.set(atMs, before === undefined || before === value ? value : null);
        });
      });
    }

    let newest: { atMs: number; temperatureC: number } | undefined;
    for (const [atMs, temperatureC] of temperature) {
      if (temperatureC !== null && (newest === undefined || atMs > newest.atMs)) newest = { atMs, temperatureC };
    }
    if (newest === undefined) return null;
    const { atMs: observedAtMs, temperatureC } = newest;
    const humidityPct = humidity.get(observedAtMs) ?? undefined;
    const mm = precipitation.get(observedAtMs) ?? undefined;
    return {
      observedAtMs,
      temperatureC,
      ...(humidityPct === undefined ? {} : { humidityPct }),
      ...(mm === undefined ? {} : { precipitation: { mm, periodMinutes: 10, endMs: observedAtMs } })
    };
  };
}

/** One station's reading, or `undefined` when it has no temperature or its time cannot be shown at `nowMs`. */
export function hubReading(
  country: HubCountry,
  station: StationInfo,
  values: HubValues | null,
  nowMs: number
): StationReading | undefined {
  if (values === null || !isCurrent(values.observedAtMs, nowMs, country.maxAgeMs)) return undefined;
  return { ...station, ...values };
}
