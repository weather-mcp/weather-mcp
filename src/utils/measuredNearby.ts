/**
 * Measured station readings near a point in Finland, Denmark, Greenland, the Faroe Islands, Austria, Sweden,
 * Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands, Norway, South Tyrol and Trentino (Italy): pure,
 * zero-I/O middle layer of the `## Measured nearby (…)` section of `get_current_conditions`.
 *
 * Small readers (`fmiObservations.ts`, `dmiObservations.ts`, `geosphereObservations.ts`, `smhiCurrent.ts`,
 * `meteoSwissCurrent.ts`, `dwdObservations.ts`, `arsoObservations.ts`, `chmiObservations.ts`,
 * `lvgmcObservations.ts`, `rmiObservations.ts`, `meteoGateObservations.ts`,
 * `southTyrolObservations.ts`, `trentinoObservations.ts`) turn their provider's answer into
 * `StationReading[]`. Everything after that is here, once: the limits, the request
 * boxes and country codes of each provider, the choice of one station and the text. The readers, the
 * services and the section import these constants, never the reverse.
 *
 * Posture (G53, G99, G203, G233, G261, G262, G281, G283, G284):
 * - A box is a request filter and never a rendered claim. The section confirms the country with a
 *   positive test in the provider's own set of codes. Boxes overlap; the country picks the one that is asked. Only `it`
 *   belongs to two providers, and `measuredProvidersAt` never gives both of them for one point.
 * - Every test (age, clock skew, temperature range, height, radius) runs before the nearest station is
 *   taken, so a station that cannot be shown never hides one that can.
 * - A station counts only within 200 m of the point's elevation: in the Alps the nearest one can be a
 *   summit 1,800 m higher. With no elevation for the point, no station is chosen. The limit is this
 *   project's own.
 * - A station whose temperature is far from the one in the main answer is not used: the values are raw, and a
 *   broken sensor inside the plausible range would stand there under an official name. The limit is this
 *   project's own.
 * - A height from a terrain model is named as one in the text.
 * - An hourly amount of precipitation has its own age. A too old one is left out here, not in the
 *   formatter.
 * - Age, distance and choice are made for each call and never cached.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import type { MeasuredProvider, StationInfo, StationPrecipitation, StationReading } from '../types/measuredStation.js';
import { displayValue } from './displayBanding.js';
import { calculateDistance } from './distance.js';
import { isWithinElevationLimit } from './elevationLimit.js';
import {
  distanceText,
  elevationText,
  fixed,
  observedText,
  precipitationText,
  temperatureText,
  windLine
} from './stationReadingText.js';
import { SWOB_ELEVATION_RANGE_M, SWOB_RANGES } from './swobReadings.js';
import { KM_PER_ARC_DEGREE, sphericalCapBoxes } from './tafForecast.js';
import { METEOSWISS_BOX } from './meteoSwissObserved.js';
import { avalanchePlaceAt } from './regionalAvalanche.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MINUTE_MS = 60_000;

/** Stations farther than this from the true point are not used, in kilometres (inclusive). */
export const MEASURED_RADIUS_KM = 25;
/** The radius sent upstream: the request point is rounded to 2 dp, up to about 0.8 km from the true one. */
export const MEASURED_REQUEST_RADIUS_KM = 26;
/** Six missed 10-minute reports: exactly 60 min is shown, 1 ms more is not. Hourly amounts share the limit. */
export const MEASURED_MAX_AGE_MS = 60 * MINUTE_MS;
/**
 * The age limit of a provider that publishes slowly, the limit of the Canadian section. SMHI's hourly value is
 * already 23 to 83 min old when SMHI serves it (measured over one full hour on 2026-12-27), and this server's cache
 * adds up to 10. DWD's files are written every 30 min and end 30 min earlier. With 60 min the section would come and go within each hour with no reason in the weather.
 * CHMI writes its files once an hour and LVĢMC's hourly value is up to 79 min old at the portal, so with the cache a
 * reading can be 83 and 89 min old. A third of the Norwegian stations report once an hour and were 61 min old in the hub.
 */
export const MEASURED_SLOW_MAX_AGE_MS = 90 * MINUTE_MS;
/** A stamp this far ahead of the clock reads as just now; one millisecond more is not a reading. */
export const MEASURED_FUTURE_SKEW_MS = 5 * MINUTE_MS;
/** Largest difference between the station's height and the point's, in metres (inclusive, project limit). */
export const MEASURED_ELEVATION_DIFFERENCE_M = 200;
/**
 * Largest difference between the station's temperature and the one in the main answer, in °C (inclusive, project
 * limit, no rule of any provider). On 2026-12-27 Station Nord sent -59.7 °C, 0.3 km from a point with -31 °C in
 * the model and with the same pressure: most likely a sensor fault, and inside the plausible range. The largest
 * honest difference seen that day was 4.1 °C. 20 °C would be too tight: in a strong valley inversion in Lapland a
 * true reading can be some 20 °C below a model.
 */
export const MEASURED_TEMPERATURE_DIFFERENCE_C = 25;
/**
 * The margin for the rounding error of a binary difference, in °C: -31.7 - -56.7 is 25.000000000000004. Far below the
 * step of any published value, also of one converted from °F.
 */
const TEMPERATURE_ROUNDING_MARGIN_C = 1e-6;
/** Whether a station's temperature is near enough to the main answer's, both unrounded in °C. No number there: true. */
export function fitsMainTemperature(temperatureC: number, mainTemperatureC: unknown): boolean {
  if (typeof mainTemperatureC !== 'number' || !Number.isFinite(mainTemperatureC)) return true;
  return Math.abs(temperatureC - mainTemperatureC) <= MEASURED_TEMPERATURE_DIFFERENCE_C + TEMPERATURE_ROUNDING_MARGIN_C;
}
/** A station whose own position is farther than this from its listed one has moved: its height is not trusted. */
export const MEASURED_SITE_TOLERANCE_KM = 1;
/** The one wait for the whole section, in milliseconds. */
export const MEASURED_SECTION_WAIT_MS = 6_000;
/** Plausible values, inclusive: the ranges of the Canadian section. */
export const MEASURED_RANGES = SWOB_RANGES;
/** Plausible station heights, in metres, inclusive. */
export const MEASURED_ELEVATION_RANGE_M = SWOB_ELEVATION_RANGE_M;

const CC_BY = 'CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)';
const CC0 = 'CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/)';

export interface RequestBox {
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLon: number;
  readonly maxLon: number;
}

/**
 * The box around Czechia: the measured station readings and the river gauges of CHMI are asked for inside it only.
 * A request filter, never a claim: it holds parts of all four neighbours (G53).
 */
export const CHMI_BOX: RequestBox = { minLat: 48.5, maxLat: 51.1, minLon: 12.0, maxLon: 18.9 };
/** Latvia. The river section uses it too. */
export const LVGMC_BOX: RequestBox = { minLat: 55.6, maxLat: 58.1, minLon: 20.9, maxLon: 28.3 };
/** The Faroe Islands, a part of DMI's area. The daily station history has no section there. */
export const FAROE_BOX: RequestBox = { minLat: 61.3, maxLat: 62.5, minLon: -7.8, maxLon: -6.2 };

interface ProviderFacts {
  /** Where the provider is asked at all. Routing only (G53). Boxes of two providers can overlap. */
  readonly boxes: readonly RequestBox[];
  /** The country codes the section accepts, lower case. */
  readonly countryCodes: ReadonlySet<string>;
  /** The name in the heading. */
  readonly name: string;
  /** The whole first sentence of the credit line, with the licence. */
  readonly credit: string;
  /** The oldest reading shown, in milliseconds (inclusive). An hourly amount has the same limit. */
  readonly maxAgeMs: number;
  /** What the provider says about the check of its values: a sentence with a space before it, or nothing. */
  readonly checkNote: string;
}

const RAW_VALUES = ' The values are raw and not checked.';
/** For the values of EUMETNET's hub, which has no quality flag. */
const NO_CHECK_STATED = ' The service states no quality check for the values.';

const PROVIDERS: Readonly<Record<MeasuredProvider, ProviderFacts>> = {
  fmi: {
    boxes: [{ minLat: 59.6, maxLat: 70.2, minLon: 19.0, maxLon: 31.7 }],
    // `ax` is Åland. Nominatim answers `fi` there; another geocoder can give the code of its own.
    countryCodes: new Set(['fi', 'ax']),
    name: 'Finnish Meteorological Institute',
    credit: `Source: Finnish Meteorological Institute, ${CC_BY}.`,
    maxAgeMs: MEASURED_MAX_AGE_MS,
    // FMI says nothing on the pages read.
    checkNote: ''
  },
  dmi: {
    boxes: [
      { minLat: 54.5, maxLat: 57.9, minLon: 7.9, maxLon: 15.3 }, // Denmark
      { minLat: 59.7, maxLat: 83.8, minLon: -73.3, maxLon: -11.2 }, // Greenland
      FAROE_BOX
    ],
    countryCodes: new Set(['dk', 'gl', 'fo']),
    name: 'Danish Meteorological Institute',
    credit: `Source: Danish Meteorological Institute (DMI), ${CC_BY}.`,
    maxAgeMs: MEASURED_MAX_AGE_MS,
    checkNote: RAW_VALUES
  },
  geosphere: {
    boxes: [{ minLat: 46.3, maxLat: 49.1, minLon: 9.4, maxLon: 17.3 }],
    countryCodes: new Set(['at']),
    name: 'GeoSphere Austria',
    credit: `Source: GeoSphere Austria, ${CC_BY}.`,
    maxAgeMs: MEASURED_MAX_AGE_MS,
    checkNote: RAW_VALUES
  },
  smhi: {
    // Without Oslo. Narrower than the box of the Swedish station history.
    boxes: [{ minLat: 55.3, maxLat: 69.1, minLon: 10.9, maxLon: 24.2 }],
    countryCodes: new Set(['se']),
    name: 'SMHI',
    credit: `Source: SMHI, ${CC_BY}.`,
    maxAgeMs: MEASURED_SLOW_MAX_AGE_MS,
    // Only values that SMHI marks as good are read.
    checkNote: ''
  },
  meteoswiss: {
    boxes: [METEOSWISS_BOX],
    // Liechtenstein is another country, and no station was checked there.
    countryCodes: new Set(['ch']),
    name: 'MeteoSwiss',
    credit: `Source: MeteoSwiss, ${CC_BY}.`,
    maxAgeMs: MEASURED_MAX_AGE_MS,
    checkNote: RAW_VALUES
  },
  dwd: {
    boxes: [{ minLat: 47.2, maxLat: 55.1, minLon: 5.8, maxLon: 15.1 }],
    countryCodes: new Set(['de']),
    name: 'Deutscher Wetterdienst',
    credit: `Source: Deutscher Wetterdienst (DWD), ${CC_BY}.`,
    maxAgeMs: MEASURED_SLOW_MAX_AGE_MS,
    checkNote: ' The quality check of the values is not complete.'
  },
  arso: {
    boxes: [{ minLat: 45.4, maxLat: 46.9, minLon: 13.3, maxLon: 16.7 }],
    countryCodes: new Set(['si']),
    name: 'Slovenian Environment Agency',
    // ARSO's terms ask for the words "Vir: Agencija Republike Slovenije za okolje". It names no CC licence.
    credit: 'Vir: Agencija Republike Slovenije za okolje (Slovenian Environment Agency, https://meteo.arso.gov.si/).',
    maxAgeMs: MEASURED_MAX_AGE_MS,
    // ARSO says nothing on the pages read.
    checkNote: ''
  },
  chmi: {
    boxes: [CHMI_BOX],
    countryCodes: new Set(['cz']),
    name: 'Czech Hydrometeorological Institute',
    credit: `Source: Czech Hydrometeorological Institute (ČHMÚ), ${CC_BY}.`,
    maxAgeMs: MEASURED_SLOW_MAX_AGE_MS,
    checkNote:
      ' The quality check of the values is not complete, and some stations belong to partners of the institute.'
  },
  lvgmc: {
    // Riga is in the Swedish box too, so a bare point there is looked up first.
    boxes: [LVGMC_BOX],
    countryCodes: new Set(['lv']),
    name: 'Latvian Environment, Geology and Meteorology Centre',
    credit: `Source: Latvian Environment, Geology and Meteorology Centre (LVĢMC), ${CC0}.`,
    maxAgeMs: MEASURED_SLOW_MAX_AGE_MS,
    checkNote: ' The values had only a basic check.'
  },
  rmi: {
    // Holds Luxembourg, Lille and Aachen too.
    boxes: [{ minLat: 49.4, maxLat: 51.6, minLon: 2.5, maxLon: 6.5 }],
    countryCodes: new Set(['be']),
    name: 'Royal Meteorological Institute of Belgium',
    // RMI's terms ask to be named as the official source of the raw data. They name no CC licence for these values.
    credit:
      'Source: Royal Meteorological Institute of Belgium (RMI), the official source of the raw data (https://opendata.meteo.be/).',
    maxAgeMs: MEASURED_MAX_AGE_MS,
    checkNote: ' The values are not validated yet.'
  },
  knmi: {
    boxes: [{ minLat: 50.7, maxLat: 53.7, minLon: 3.3, maxLon: 7.3 }],
    // The European part. Nominatim answers `nl` in the Caribbean too, which the box leaves out.
    countryCodes: new Set(['nl']),
    name: 'Royal Netherlands Meteorological Institute',
    credit: `Source: Royal Netherlands Meteorological Institute (KNMI), through EUMETNET MeteoGate, ${CC_BY}.`,
    maxAgeMs: MEASURED_MAX_AGE_MS,
    checkNote: NO_CHECK_STATED
  },
  metno: {
    boxes: [
      { minLat: 57.9, maxLat: 71.3, minLon: 4.0, maxLon: 31.2 }, // The mainland
      { minLat: 76.0, maxLat: 81.0, minLon: 10.0, maxLon: 34.0 } // Svalbard
    ],
    // Nominatim answers `no` in Svalbard; another geocoder can give the code of its own.
    countryCodes: new Set(['no', 'sj']),
    name: 'Norwegian Meteorological Institute',
    credit: `Source: Norwegian Meteorological Institute (MET Norway), through EUMETNET MeteoGate, ${CC_BY}.`,
    maxAgeMs: MEASURED_SLOW_MAX_AGE_MS,
    checkNote: NO_CHECK_STATED
  },
  southtyrol: {
    // Every place in Italy within 25 km of a station, so a part of Trentino, Belluno and Lombardy too. Two boxes,
    // because one would hold more of the Engadine, the Ötztal and East Tyrol. The rest of Italy is in no box of this one.
    boxes: [
      { minLat: 46.0, maxLat: 46.8, minLon: 10.1, maxLon: 12.7 },
      { minLat: 46.8, maxLat: 47.1, minLon: 10.4, maxLon: 12.31 }
    ],
    // The code is that of the whole country. The heading and the credit name the province, whose stations these are.
    countryCodes: new Set(['it']),
    name: 'Autonomous Province of Bolzano – South Tyrol',
    credit: `Source: Autonomous Province of Bolzano – South Tyrol, Agency for Civil Protection, ${CC0}.`,
    maxAgeMs: MEASURED_MAX_AGE_MS,
    checkNote: RAW_VALUES
  },
  trentino: {
    // Every place within 25 km of a station of the list, north to the end of the province. Where the boxes of South Tyrol
    // hold the point too, `measuredProvidersAt` leaves one of the two.
    boxes: [{ minLat: 45.51, maxLat: 46.54, minLon: 10.19, maxLon: 12.25 }],
    countryCodes: new Set(['it']),
    name: 'Meteotrentino, Autonomous Province of Trento',
    credit: `Source: Autonomous Province of Trento, Meteotrentino, ${CC_BY}.`,
    maxAgeMs: MEASURED_MAX_AGE_MS,
    checkNote: RAW_VALUES
  }
};

/** Every provider, so that a new one cannot be left out of the routing. */
export const MEASURED_PROVIDERS = Object.keys(PROVIDERS) as readonly MeasuredProvider[];

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

/**
 * The providers whose box holds the point: none, one, or several where boxes overlap. The country decides
 * between several, and at most one of them is ever asked.
 *
 * The two Italian provinces share a country, so where both boxes hold the point one is left out here: South Tyrol inside
 * the outline of Trentino, Trentino everywhere else.
 */
export function measuredProvidersAt(latitude: number, longitude: number): MeasuredProvider[] {
  const found = MEASURED_PROVIDERS.filter((id) => PROVIDERS[id].boxes.some((box) => isInRequestBox(box, latitude, longitude)));
  if (!found.includes('southtyrol') || !found.includes('trentino')) return found;
  const other = isInTrentino(latitude, longitude) ? 'southtyrol' : 'trentino';
  return found.filter((id) => id !== other);
}

/**
 * Whether only outlines of Trentino hold the point; on the common edge, no. The avalanche regions cover the whole
 * province, the valley floors included. For routing only: the country is confirmed later.
 */
function isInTrentino(latitude: number, longitude: number): boolean {
  const regions = avalanchePlaceAt(latitude, longitude, 'it')?.regions ?? [];
  return regions.length > 0 && regions.every(({ service }) => service.id === 'IT-32-TN');
}

/** Whether the point is in the box, edges included. A NaN is in none. */
export function isInRequestBox(box: RequestBox, latitude: number, longitude: number): boolean {
  return latitude >= box.minLat && latitude <= box.maxLat && longitude >= box.minLon && longitude <= box.maxLon;
}

/** True when `code` is one of the provider's own country codes, in any casing. The positive test. */
export function isCodeOfProvider(code: unknown, provider: MeasuredProvider): boolean {
  return typeof code === 'string' && PROVIDERS[provider].countryCodes.has(code.toLowerCase());
}

/**
 * True only when a supplied country code names a country outside the provider's set. An empty code is no
 * code, and so is anything that is not a string, so it never throws (G261).
 */
export function isCodeOutside(code: unknown, provider: MeasuredProvider): boolean {
  return typeof code === 'string' && code !== '' && !isCodeOfProvider(code, provider);
}

/** The oldest reading of a provider that is shown, in milliseconds. */
export function measuredMaxAgeMs(provider: MeasuredProvider): number {
  return PROVIDERS[provider].maxAgeMs;
}

// ---------------------------------------------------------------------------
// Request point and box
// ---------------------------------------------------------------------------

export interface MeasuredPoint {
  latitude: number;
  longitude: number;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  // Math.round(-0.001 * 100) is -0. Keep -0 out of every key and URL.
  return rounded === 0 ? 0 : rounded;
}

/** The point at 2 dp, `-0` normalised to `0`. The cache key and the request both derive from it (G284). */
export function measuredPoint(latitude: number, longitude: number): MeasuredPoint {
  return { latitude: round2(latitude), longitude: round2(longitude) };
}

/**
 * The request box around the 2 dp point, `minLon,minLat,maxLon,maxLat`, edges rounded outward. It holds
 * the whole circle (G283). No provider box comes near a pole or 180°, so there is always exactly one.
 */
export function measuredBox(latitude: number, longitude: number): string {
  const point = measuredPoint(latitude, longitude);
  const [box] = sphericalCapBoxes(
    point.latitude,
    point.longitude,
    MEASURED_REQUEST_RADIUS_KM / KM_PER_ARC_DEGREE
  );
  return [box.minLon, box.minLat, box.maxLon, box.maxLat].join(',');
}

// ---------------------------------------------------------------------------
// What the parsers share
// ---------------------------------------------------------------------------

export interface ValueRange {
  readonly min: number;
  readonly max: number;
}

/** A finite number in range, else `undefined`. A string or a `null` is never a number, and 0 is one. */
export function valueInRange(value: unknown, range: ValueRange): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value >= range.min && value <= range.max ? value : undefined;
}

/** A wind speed in metres per second as km/h, when it is in range after the conversion. */
export function windKmhFromMps(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return valueInRange(value * 3.6, MEASURED_RANGES.wind);
}

const DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** A plain decimal in text form as a number. `''`, `-`, a sign alone and every other text give `undefined`, never 0. */
export function decimalOf(text: unknown): number | undefined {
  return typeof text === 'string' && DECIMAL.test(text) ? Number(text) : undefined;
}

/** `YYYYMMDDHHMM` in UTC, when it is a time that exists (G272). */
export function utcMinuteStampMs(text: unknown): number | undefined {
  if (typeof text !== 'string') return undefined;
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(text);
  if (match === null) return undefined;
  const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:00.000Z`;
  const ms = Date.parse(iso);
  // An impossible date is another one, or none, when it is printed back.
  return Number.isFinite(ms) && new Date(ms).toISOString() === iso ? ms : undefined;
}

/**
 * The instant of an Italian clock time, `YYYYMMDDHHMM`, that states its offset, or `undefined` when the time does not
 * exist or the offset is not the one in force in Italy at that instant. In the hour that the October night repeats both
 * are, so a wrong one is not caught there.
 */
export function italianClockMs(text: string, offsetHours: 1 | 2): number | undefined {
  const clockMs = utcMinuteStampMs(text);
  if (clockMs === undefined) return undefined;
  const ms = clockMs - offsetHours * 60 * MINUTE_MS;
  return DateTime.fromMillis(ms, { zone: 'Europe/Rome' }).offset === offsetHours * 60 ? ms : undefined;
}

/** One value of a series, for `newestSample`. */
export interface StationSample {
  /** `undefined` for a time that cannot be read: it can be the newest. */
  atMs: number | undefined;
  /** `undefined` for a value that cannot be used. */
  value: number | undefined;
}

/**
 * The newest value of one quantity at a station, or `undefined` when it cannot be told or used: an older one never
 * stands in. Two rows of one time must agree: one South Tyrolean station lists its temperature twice.
 */
export function newestSample(samples: readonly StationSample[]): { atMs: number; value: number } | undefined {
  let atMs = -Infinity;
  for (const sample of samples) {
    if (sample.atMs === undefined) return undefined;
    atMs = Math.max(atMs, sample.atMs);
  }
  const [value, ...others] = new Set(samples.filter((sample) => sample.atMs === atMs).map((sample) => sample.value));
  return value === undefined || others.length > 0 ? undefined : { atMs, value };
}

/** A latitude and longitude that can exist. */
export function isPlausiblePosition(latitude: unknown, longitude: unknown): boolean {
  return (
    valueInRange(latitude, { min: -90, max: 90 }) !== undefined &&
    valueInRange(longitude, { min: -180, max: 180 }) !== undefined
  );
}

/** Whether a row's own position is that of the listed station, within `MEASURED_SITE_TOLERANCE_KM`. */
export function isSameSite(row: MeasuredPoint, listed: MeasuredPoint): boolean {
  const km = calculateDistance(row.latitude, row.longitude, listed.latitude, listed.longitude);
  return Number.isFinite(km) && km <= MEASURED_SITE_TOLERANCE_KM;
}

/** A reading of a provider whose rows name the station by its number only. */
export type StationRow = Omit<StationReading, 'name' | 'elevationM' | 'elevationSource'>;

/**
 * The stations of a list by number. A number that stands there twice with the same content counts once;
 * with different content it is left out, because nothing says which entry holds.
 */
export function uniqueStations(entries: readonly StationInfo[]): StationInfo[] {
  const byId = new Map<string, StationInfo>();
  const contradictory = new Set<string>();
  for (const entry of entries) {
    const held = byId.get(entry.stationId);
    if (held === undefined) byId.set(entry.stationId, entry);
    else if (JSON.stringify(held) !== JSON.stringify(entry)) contradictory.add(entry.stationId);
  }
  return [...byId.values()].filter((entry) => !contradictory.has(entry.stationId));
}

/**
 * The rows with the name and height of their station. Made for each call and never stored, so a join with
 * an old list never outlives it (G6, G7). A row is dropped when its station is not listed, is listed from a
 * later instant, or is listed more than `MEASURED_SITE_TOLERANCE_KM` away.
 */
export function joinStations(
  rows: readonly StationRow[],
  stations: readonly StationInfo[],
  nowMs: number
): StationReading[] {
  const byId = new Map(stations.map((station) => [station.stationId, station]));
  const readings: StationReading[] = [];
  for (const row of rows) {
    const station = byId.get(row.stationId);
    if (station === undefined || !isSameSite(row, station)) continue;
    if (station.validFromMs !== undefined && station.validFromMs > nowMs) continue;
    readings.push({
      ...row,
      name: station.name,
      ...(station.elevationM === undefined ? {} : { elevationM: station.elevationM }),
      ...(station.elevationSource === undefined ? {} : { elevationSource: station.elevationSource })
    });
  }
  return readings;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * The stations whose files are worth asking for, for a provider with one file for each station: within
 * `MEASURED_RADIUS_KM` of the true point and `MEASURED_ELEVATION_DIFFERENCE_M` of its elevation, the nearest
 * first, then by number, and `max` at most. Both limits come before the cut, so a summit never uses up a place.
 * A station with no height never counts.
 *
 * @param elevation The elevation of the main answer, untrusted. Without a finite number there is no choice.
 */
export function nearestStations(
  stations: readonly StationInfo[],
  latitude: number,
  longitude: number,
  elevation: unknown,
  max: number
): StationInfo[] {
  if (typeof elevation !== 'number' || !Number.isFinite(elevation)) return [];
  return stations
    .map((station) => ({
      station,
      distanceKm: calculateDistance(latitude, longitude, station.latitude, station.longitude)
    }))
    .filter(
      ({ station, distanceKm }) =>
        distanceKm <= MEASURED_RADIUS_KM &&
        station.elevationM !== undefined &&
        isWithinElevationLimit(station.elevationM, elevation, MEASURED_ELEVATION_DIFFERENCE_M)
    )
    .sort((a, b) => a.distanceKm - b.distanceKm || compareText(a.station.stationId, b.station.stationId))
    .slice(0, max)
    .map(({ station }) => station);
}

export interface MeasuredReading extends StationReading {
  distanceKm: number;
  /** Whole minutes, floored, never below 0. */
  ageMinutes: number;
}

/** Whether an instant is at most `maxAgeMs` before the clock and at most `MEASURED_FUTURE_SKEW_MS` after it. A NaN is neither. */
export function isCurrent(instantMs: number, nowMs: number, maxAgeMs: number): boolean {
  const elapsedMs = nowMs - instantMs;
  return elapsedMs <= maxAgeMs && -elapsedMs <= MEASURED_FUTURE_SKEW_MS;
}

/** An hourly amount has its own end; a 10-minute one belongs to the row of the temperature. */
function isShown(amount: StationPrecipitation, nowMs: number, maxAgeMs: number): boolean {
  return amount.periodMinutes === 10 || isCurrent(amount.endMs, nowMs, maxAgeMs);
}

/**
 * The reading to show, or `null`: the nearest station within `MEASURED_RADIUS_KM` of the true point whose
 * reading is at most `maxAgeMs` old and whose height is within
 * `MEASURED_ELEVATION_DIFFERENCE_M` of `elevationM`, the point's elevation from the main answer. A station
 * whose temperature is more than `MEASURED_TEMPERATURE_DIFFERENCE_C` from the main answer's is passed over. Ties
 * break by name, then number, so the input order changes nothing. A missing humidity, wind or amount
 * never brings in a second station.
 *
 * @param elevationM Untrusted: anything that is not a finite number gives `null`.
 * @param mainTemperatureC The unrounded temperature of the main answer in °C, whatever unit it is shown in.
 *   Untrusted: anything that is not a finite number switches that one rule off.
 * @param maxAgeMs The provider's own limit, `measuredMaxAgeMs`.
 */
export function selectMeasuredReading(
  readings: readonly StationReading[],
  latitude: number,
  longitude: number,
  elevationM: unknown,
  nowMs: number,
  mainTemperatureC?: unknown,
  maxAgeMs: number = MEASURED_MAX_AGE_MS
): MeasuredReading | null {
  if (typeof elevationM !== 'number' || !Number.isFinite(elevationM)) return null;
  if (!Number.isFinite(nowMs) || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  let best: { reading: StationReading; distanceKm: number } | undefined;
  for (const reading of readings) {
    // Written so that a NaN fails every one of them.
    if (!isCurrent(reading.observedAtMs, nowMs, maxAgeMs)) continue;
    if (valueInRange(reading.temperatureC, MEASURED_RANGES.temperature) === undefined) continue;
    if (!fitsMainTemperature(reading.temperatureC, mainTemperatureC)) continue;
    const height = valueInRange(reading.elevationM, MEASURED_ELEVATION_RANGE_M);
    if (height === undefined || !isWithinElevationLimit(height, elevationM, MEASURED_ELEVATION_DIFFERENCE_M)) continue;
    const distanceKm = calculateDistance(latitude, longitude, reading.latitude, reading.longitude);
    if (!Number.isFinite(distanceKm) || distanceKm > MEASURED_RADIUS_KM) continue;
    if (
      best === undefined ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm &&
        (compareText(reading.name, best.reading.name) < 0 ||
          (reading.name === best.reading.name && compareText(reading.stationId, best.reading.stationId) < 0)))
    ) {
      best = { reading, distanceKm };
    }
  }
  if (best === undefined) return null;

  const { precipitation, ...rest } = best.reading;
  return {
    ...rest,
    ...(precipitation !== undefined && isShown(precipitation, nowMs, maxAgeMs) ? { precipitation } : {}),
    distanceKm: best.distanceKm,
    ageMinutes: Math.max(0, Math.floor((nowMs - best.reading.observedAtMs) / MINUTE_MS))
  };
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

/** The clock time of an instant in the point's zone, UTC when the zone is unknown. */
function clockText(instantMs: number, prefs: UnitPreferences, timezone: string): string {
  let zoned = DateTime.fromMillis(instantMs, { zone: timezone, locale: 'en-US' });
  if (!zoned.isValid) zoned = DateTime.fromMillis(instantMs, { zone: 'UTC', locale: 'en-US' });
  return zoned.toFormat(prefs.timeFormat === '24h' ? 'HH:mm' : 'h:mm a');
}

function precipitationLabel(amount: StationPrecipitation, prefs: UnitPreferences, timezone: string): string {
  // The end of the period, never "last": the reading itself can be an hour old.
  const period = amount.periodMinutes === 10 ? '10 minutes' : 'hour';
  return `Precipitation, ${period} to ${clockText(amount.endMs, prefs, timezone)}`;
}

/** What follows an amount that prints as 0 although the station says that precipitation fell. */
function detectedText(mm: number): string {
  // An amount above 0 was measured; only the print rounds it away.
  return mm > 0
    ? ', but the station measured a trace of precipitation, less than 0.05 mm'
    : ', but the station detected precipitation too light to measure';
}

/** The end of the station line. A height from a terrain model is named as one: it is not the station's own. */
function heightText(reading: MeasuredReading, prefs: UnitPreferences): string {
  if (reading.elevationM === undefined) return '';
  const height = elevationText(reading.elevationM, prefs);
  return reading.elevationSource === 'terrain'
    ? `, ground elevation about ${height}, from a terrain model`
    : `, elevation ${height}`;
}

/**
 * The section text, with no blank line at either end. Every line is a list item (G233), and the station
 * name goes through `singleLineText` after a server-owned label (G203). A value that the station did not
 * give, or that failed its range, gets no line. An amount of 0 prints as a number and is never worded as
 * "no rain"; the note then says that this is the station's amount. When the station itself says that
 * precipitation fell, the line says so instead.
 *
 * @param timezone The point's IANA zone; an unknown one falls back to UTC.
 */
export function formatMeasuredSection(
  provider: MeasuredProvider,
  reading: MeasuredReading,
  prefs: UnitPreferences,
  timezone: string
): string {
  const facts = PROVIDERS[provider];
  const name = singleLineText(reading.name) ?? 'unnamed station';
  const lines = [
    `- **Station:** ${name}, ${distanceText(reading.distanceKm, prefs)}${heightText(reading, prefs)}`,
    `- **Observed:** ${observedText(reading, prefs, timezone)}`,
    `- **Temperature:** ${temperatureText(reading.temperatureC, prefs)}`
  ];
  if (reading.humidityPct !== undefined) lines.push(`- **Humidity:** ${fixed(reading.humidityPct, 0)}%`);
  const wind = windLine(reading, prefs);
  if (wind !== undefined) lines.push(`- **Wind:** ${wind}`);
  // By the printed millimetres, which stand in the line in every unit setting.
  const isZero = reading.precipitation !== undefined && displayValue(reading.precipitation.mm, 1) === 0;
  const isDetectedZero = isZero && reading.precipitation?.detected === true;
  if (reading.precipitation !== undefined) {
    const label = precipitationLabel(reading.precipitation, prefs, timezone);
    const detected = isDetectedZero ? detectedText(reading.precipitation.mm) : '';
    lines.push(`- **${label}:** ${precipitationText(reading.precipitation.mm, prefs)}${detected}`);
  }
  const zero = isZero && !isDetectedZero ? ': a precipitation of 0 at the station does not mean that it is dry at your point' : '';
  return [
    `## Measured nearby (${facts.name})`,
    lines.join('\n'),
    `*One station's automatic reading, separate from the main report above.${facts.checkNote} It can differ from conditions at your point${zero}.*`,
    `*${facts.credit} This server chose the station and converted the units.*`
  ].join('\n\n');
}
