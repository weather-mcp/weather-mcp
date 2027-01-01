/**
 * Station reports (SYNOP) of many national weather services through the WMO Information System (WIS2): the
 * countries, the routing, the request, the choice of messages and the text. Pure, zero I/O. `Wis2ObservationsService`
 * fetches from the Global Replay of Environment and Climate Change Canada, `bufrSynop.ts` reads a report, and
 * `measuredNearby.ts` owns the limits and the choice of one station, the same for every measured section.
 *
 * Posture (G8, G53, G99, G197, G203, G208, G233, G283, G284):
 * - **Country by positive test, twice.** The place's country must be in `COUNTRIES`, and the message must come from
 *   that country's own centre. The second test drops relays and stations over the border.
 * - Only core data (`/data/core/` in the topic) are read: WMO's policy lets anybody use them, with no conditions.
 * - Only a message with its whole report is read, and only when the report's bytes match the hash in the message.
 *   A BUFR report has no check of its own, and a changed bit can be a plausible temperature.
 * - The report and its message must agree on the time and on the place.
 * - The global caches send each report about three times. One entry stays for each station and time: the newest
 *   publication with a temperature, so a corrected report wins.
 * - A wind is shown only when the report says that it is a mean of 10 minutes. Precipitation is not read: its
 *   periods run from 1 to 24 hours.
 * - No publisher states a check of its values here, and some stations are read by a person. The text says neither
 *   "automatic" nor "checked".
 */

import { createHash } from 'node:crypto';
import type { UnitPreferences } from '../config/units.js';
import type { StationReading } from '../types/measuredStation.js';
import type { Wis2Answer, Wis2Message, Wis2Properties } from '../types/wis2.js';
import { decodeSynop, type SynopReport } from './bufrSynop.js';
import { isInCanadaGaugeBox, isInUS } from './geography.js';
import {
  MEASURED_ELEVATION_RANGE_M,
  MEASURED_RANGES,
  MEASURED_REQUEST_RADIUS_KM,
  isPlausiblePosition,
  isSameSite,
  measuredPoint,
  measuredProvidersAt,
  valueInRange,
  windKmhFromMps,
  type MeasuredReading
} from './measuredNearby.js';
import { isInSingaporeBox } from './singaporeReadings.js';
import { distanceText, elevationText, fixed, observedText, temperatureText, windLine } from './stationReadingText.js';
import { KM_PER_ARC_DEGREE, sphericalCapBoxes } from './tafForecast.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MINUTE_MS = 60_000;

/**
 * The oldest report shown (inclusive, project limit). Many services send one report an hour that arrives 20 to 60
 * minutes later, and some one every three hours. With 90 minutes about half of the stations gained would be lost.
 */
export const WIS2_MAX_AGE_MS = 120 * MINUTE_MS;
/** How far back the request asks, by the time of **publication**, which is never before the observation. */
export const WIS2_WINDOW_MS = 130 * MINUTE_MS;
/** Most messages of one answer. The newest come first, so a cut leaves out the oldest. */
export const WIS2_MAX_MESSAGES = 200;
/** Largest answer body the service accepts: over 8 times 200 messages of 2.4 kB, the size measured. */
export const WIS2_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Longest report read, in base64 characters. The largest seen has 399 bytes, 532 characters. */
export const WIS2_MAX_CONTENT_CHARS = 4_096;
/** Fixed message: the answer was not a list of messages. */
export const WIS2_UNUSABLE_MESSAGE = 'WIS2 station reports returned an unusable response';

const KELVIN = 273.15;
const TOPIC = /^(?:cache|origin)\/a\/wis2\/([a-z0-9_-]+)\/data\/core\/weather\/surface-based-observations\/synop$/;
/** The hashes that WIS2 allows and Node knows by these names. */
const HASHES: ReadonlyMap<string, string> = new Map([
  ['sha256', 'sha256'],
  ['sha384', 'sha384'],
  ['sha512', 'sha512'],
  ['sha3-256', 'sha3-256'],
  ['sha3-384', 'sha3-384'],
  ['sha3-512', 'sha3-512']
]);

interface CountryFacts {
  /** The publisher's id in the topic. */
  readonly centre: string;
  /** The service as WMO's WIS2 catalogue names it (read 2026-12-30), in its own spelling. */
  readonly service: string;
  readonly country: string;
}

const FRANCE: CountryFacts = { centre: 'fr-meteofrance', service: 'Meteo France', country: 'France' };

/**
 * The countries, by lower-case country code. Each of the first 48 had, in a census of 2026-12-30, at least 3
 * stations with no airport report within 25 km, a report that was read, and a record in WMO's catalogue. Romania and
 * Mauritania have no such record, and no report was read from Burkina Faso, Rwanda and Libya. A
 * country that a section of its own serves is never here.
 *
 * Niue and Tokelau joined on 2027-01-01 with the one station that each sends: 24 reports in 24 hours.
 * New Zealand's MetService publishes them, under a centre of their own. Papua New Guinea is left out: its best
 * station sent three usable reports in that day, so the section would have been there for about 5 hours of 24.
 */
const COUNTRIES: ReadonlyMap<string, CountryFacts> = new Map([
  ['ar', { centre: 'ar-smn', service: 'Servicio Meteorologico Nacional', country: 'Argentina' }],
  ['bd', { centre: 'bd-bmd', service: 'Bangladesh Meteorological Department', country: 'Bangladesh' }],
  ['bg', { centre: 'bg-nimh', service: 'National Institute of Meteorology and Hydrology', country: 'Bulgaria' }],
  ['br', { centre: 'br-inmet', service: 'Instituto Nacional de Meteorologia - INMET', country: 'Brazil' }],
  ['by', { centre: 'by-belgidromet', service: 'Belhydromet', country: 'Belarus' }],
  ['bz', { centre: 'bz-nms', service: 'National Meteorological Service of Belize', country: 'Belize' }],
  ['ci', { centre: 'ci-sodexam', service: 'SODEXAM', country: "Côte d'Ivoire" }],
  ['cl', { centre: 'cl-meteochile', service: 'Dirección Meteorológica de Chile', country: 'Chile' }],
  ['cn', { centre: 'cn-cma', service: 'China Meteorological Administration (CMA)', country: 'China' }],
  ['co', { centre: 'co-ideam', service: 'IDEAM', country: 'Colombia' }],
  ['cr', { centre: 'cr-imn', service: 'Instituto Meteorológico Nacional de Costa Rica', country: 'Costa Rica' }],
  ['dj', { centre: 'dj-anm', service: 'Agence National de La Meteorologie de Djibouti', country: 'Djibouti' }],
  ['dz', { centre: 'dz-meteoalgerie', service: 'MeteoAlgerie', country: 'Algeria' }],
  ['et', { centre: 'et-ethiomet', service: 'Ethiopian Meteorological Institute', country: 'Ethiopia' }],
  ['fr', FRANCE],
  // Overseas departments. Nominatim answers `fr` there; another geocoder can give the code of its own.
  ['gf', FRANCE],
  ['gp', FRANCE],
  ['mq', FRANCE],
  ['re', FRANCE],
  ['yt', FRANCE],
  ['gh', { centre: 'gh-gmet', service: 'Ghana Meteorological Agency', country: 'Ghana' }],
  ['hn', { centre: 'hn-cenaos', service: 'CENAOS COPECO', country: 'Honduras' }],
  ['id', { centre: 'id-bmkg', service: 'BMKG', country: 'Indonesia' }],
  ['in', { centre: 'in-imd', service: 'India Meteorological Department', country: 'India' }],
  ['ir', { centre: 'ir-irimo', service: 'Iran Meteorological Organization (IRIMO)', country: 'Iran' }],
  ['jp', { centre: 'jp-jma', service: 'JMA', country: 'Japan' }],
  ['ke', { centre: 'ke-meteo', service: 'Kenya Meteorological Service', country: 'Kenya' }],
  [
    'kg',
    {
      centre: 'kg-kyrgyzhydromet',
      service: 'Hydrometeorological Service of the Ministry of Emergency Situations of the Kyrgyz Republic',
      country: 'Kyrgyzstan'
    }
  ],
  [
    'km',
    {
      centre: 'km-anacm',
      service: "Agence Nationale de l'Aviation Civile et de la Météorologie de l'Union des Comores (ANACM)",
      country: 'Comoros'
    }
  ],
  ['kr', { centre: 'kr-kma', service: 'Korea Meteorological Administration', country: 'South Korea' }],
  ['kz', { centre: 'kz-kazhydromet', service: 'RSE Kazhydromet', country: 'Kazakhstan' }],
  ['ma', { centre: 'ma-marocmeteo', service: 'DGM', country: 'Morocco' }],
  ['ml', { centre: 'ml-malimeteo', service: 'Mali METEO', country: 'Mali' }],
  ['mx', { centre: 'mx-smn', service: 'Servicio Meteorológico Nacional', country: 'Mexico' }],
  ['na', { centre: 'na-meteona', service: 'Namibia Meteorological Service', country: 'Namibia' }],
  ['ng', { centre: 'ng-nimet', service: 'Nigeria Meteorological Agency', country: 'Nigeria' }],
  ['nu', { centre: 'nu-metservice', service: 'MetService (NZ)', country: 'Niue' }],
  ['nz', { centre: 'nz-metservice', service: 'MetService (NZ)', country: 'New Zealand' }],
  ['pe', { centre: 'pe-senamhi', service: 'SENAMHI', country: 'Peru' }],
  ['ph', { centre: 'ph-pagasa', service: 'PAGASA', country: 'Philippines' }],
  ['pk', { centre: 'pk-pmd', service: 'Pakistan Meteorological Department', country: 'Pakistan' }],
  ['pl', { centre: 'pl-imgw', service: 'IMGW - PIB', country: 'Poland' }],
  ['py', { centre: 'py-dinac-dmh', service: 'DINAC-DMH', country: 'Paraguay' }],
  ['rs', { centre: 'rs-rhmz', service: 'Republic Hydrometeorological Institute', country: 'Serbia' }],
  ['ru', { centre: 'ru-roshydromet', service: 'Roshydromet', country: 'Russia' }],
  ['sz', { centre: 'sz-swazimet', service: 'Eswatini Meteorological Service', country: 'Eswatini' }],
  ['td', { centre: 'td-anam', service: 'Agence Nationale de la Météorologie', country: 'Chad' }],
  ['th', { centre: 'th-tmd', service: 'Thai Meteorological Department', country: 'Thailand' }],
  ['tk', { centre: 'tk-metservice', service: 'MetService (NZ)', country: 'Tokelau' }],
  ['tz', { centre: 'tz-tma', service: 'Tanzania Meteorological Authority', country: 'Tanzania' }],
  ['ua', { centre: 'ua-hmc', service: 'UHMC', country: 'Ukraine' }],
  ['uy', { centre: 'uy-inumet', service: 'Instituto Uruguayo de Meteorologia', country: 'Uruguay' }],
  ['ve', { centre: 've-inameh', service: 'inameh', country: 'Venezuela' }],
  ['za', { centre: 'za-weathersa', service: 'South African Weather Service', country: 'South Africa' }],
  ['zm', { centre: 'zm-zmd', service: 'Zambia Meteorological Department', country: 'Zambia' }]
]);

/** The country codes served, lower case. */
export const WIS2_COUNTRY_CODES: readonly string[] = [...COUNTRIES.keys()];
const CENTRES: ReadonlySet<string> = new Set([...COUNTRIES.values()].map((facts) => facts.centre));

/** The centre that publishes for a country, in any casing of its code, or `undefined` for one not served. */
export function wis2CentreOf(countryCode: unknown): string | undefined {
  return typeof countryCode === 'string' ? COUNTRIES.get(countryCode.toLowerCase())?.centre : undefined;
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

/** The zones of the countries whose own section reads the boxes of `measuredNearby.ts`. */
const ZONES_SERVED_ELSEWHERE: ReadonlySet<string> = new Set([
  'America/Danmarkshavn',
  'America/Godthab',
  'America/Nuuk',
  'America/Scoresbysund',
  'America/Thule',
  'Arctic/Longyearbyen',
  'Atlantic/Faeroe',
  'Atlantic/Faroe',
  'Europe/Amsterdam',
  'Europe/Berlin',
  'Europe/Brussels',
  'Europe/Busingen',
  'Europe/Copenhagen',
  'Europe/Helsinki',
  'Europe/Ljubljana',
  'Europe/Mariehamn',
  'Europe/Oslo',
  'Europe/Prague',
  'Europe/Riga',
  'Europe/Stockholm',
  'Europe/Vienna',
  'Europe/Zurich'
]);

/**
 * What to do first for a point:
 * - `none`: nothing is sent.
 * - `ask`: the request starts beside the main one.
 * - `country-first`: the country is looked up, and the request is sent only for a country served here.
 *
 * A known country decides alone. With no known country: nothing at open sea (a zone `Etc/…`), in the boxes of the US,
 * Canada and Singapore, and where the point's zone belongs to a country with a section of its own. In the rest of
 * that section's boxes (Lille, Szczecin) the country comes first. Everywhere else the request does.
 *
 * @param zone The point's zone name. Coarse at a border, so it only ever leaves something out.
 */
export function wis2Route(
  latitude: number,
  longitude: number,
  countryCode: unknown,
  zone: string
): 'none' | 'ask' | 'country-first' {
  if (wis2Box(latitude, longitude) === undefined) return 'none';
  if (typeof countryCode === 'string' && countryCode !== '') {
    return wis2CentreOf(countryCode) === undefined ? 'none' : 'ask';
  }
  if (zone.startsWith('Etc/')) return 'none';
  if (isInUS(latitude, longitude) || isInCanadaGaugeBox(latitude, longitude) || isInSingaporeBox(latitude, longitude)) {
    return 'none';
  }
  if (measuredProvidersAt(latitude, longitude).length === 0) return 'ask';
  return ZONES_SERVED_ELSEWHERE.has(zone) ? 'none' : 'country-first';
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

/**
 * The box of 26 km around the 2 dp point, `minLon,minLat,maxLon,maxLat`, or `undefined` where one box cannot hold
 * it: across 180° and near a pole.
 */
export function wis2Box(latitude: number, longitude: number): string | undefined {
  if (!isPlausiblePosition(latitude, longitude)) return undefined;
  const point = measuredPoint(latitude, longitude);
  const boxes = sphericalCapBoxes(point.latitude, point.longitude, MEASURED_REQUEST_RADIUS_KM / KM_PER_ARC_DEGREE);
  const [box] = boxes;
  if (boxes.length !== 1 || box.maxLon - box.minLon >= 180) return undefined;
  return [box.minLon, box.minLat, box.maxLon, box.maxLat].join(',');
}

/** The query for a box at one clock. `datetime` is compared with the time of publication. */
export function wis2RequestParams(box: string, nowMs: number): Record<string, string | number> {
  const start = new Date(Math.floor(nowMs / 1000) * 1000 - WIS2_WINDOW_MS).toISOString().replace('.000Z', 'Z');
  return {
    f: 'json',
    q: 'synop',
    bbox: box,
    datetime: `${start}/..`,
    sortby: '-pubtime',
    limit: WIS2_MAX_MESSAGES
  };
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** One station's report with the centre that published it. */
export interface Wis2Reading extends StationReading {
  centre: string;
}

const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function utcMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !UTC_TIME.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** The report's bytes, only when the message has all of them and they match its hash. */
function reportBytes(properties: Wis2Properties): Uint8Array | undefined {
  const { content, integrity } = properties;
  if (content?.encoding !== 'base64' || typeof content.value !== 'string') return undefined;
  if (content.value.length > WIS2_MAX_CONTENT_CHARS) return undefined;
  const hash = typeof integrity?.method === 'string' ? HASHES.get(integrity.method) : undefined;
  if (hash === undefined) return undefined;
  const bytes = Buffer.from(content.value, 'base64');
  return createHash(hash).update(bytes).digest('base64') === integrity?.value ? bytes : undefined;
}

/** UTF-8 when it is that, else one character for each byte, which every byte sequence is. */
function textOf(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString('latin1');
  }
}

/** Without a last character that the fixed length of the field cut through. */
function withoutCutCharacter(bytes: Uint8Array): Uint8Array {
  for (let back = 1; back <= 3 && back <= bytes.length; back++) {
    const byte = bytes[bytes.length - back];
    if ((byte & 0xc0) === 0x80) continue;
    const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return length > back ? bytes.subarray(0, bytes.length - back) : bytes;
  }
  return bytes;
}

/** What stands for every letter with an accent in Chile's names, four bytes long, or its first half where the field ends. */
const LOST_LETTER = /\u06d2\u06f6?/g;

/**
 * The station's name, or `undefined` for an empty one or one with fewer than 3 letters (`EL`, `IM.`), which names
 * nothing. The field is 20 bytes, so a long name is cut. In Chile's names one and the same sequence stands for each
 * letter with an accent. The letter is lost, so a `?` marks its place (`Vi?a del Mar`).
 */
export function stationName(bytes: Uint8Array | undefined): string | undefined {
  if (bytes === undefined) return undefined;
  // 0xFF is "missing", 0x00 fills up.
  const kept = bytes.filter((byte) => byte !== 0xff && byte !== 0);
  const name = singleLineText(textOf(withoutCutCharacter(kept)).replace(LOST_LETTER, '?'));
  return name !== undefined && (name.match(/\p{L}/gu)?.length ?? 0) >= 3 ? name : undefined;
}

interface MessagePlace {
  latitude: number;
  longitude: number;
  heightM: number | undefined;
}

function placeOf(message: Wis2Message): MessagePlace | undefined {
  const { geometry } = message;
  if (geometry?.type !== 'Point' || !Array.isArray(geometry.coordinates)) return undefined;
  const [longitude, latitude, heightM] = geometry.coordinates as unknown[];
  if (!isPlausiblePosition(latitude, longitude) || (latitude === 0 && longitude === 0)) return undefined;
  return {
    latitude: latitude as number,
    longitude: longitude as number,
    heightM: valueInRange(heightM, MEASURED_ELEVATION_RANGE_M)
  };
}

/** Whether the report says the same time, to the minute, and the same place, when it gives one. */
function agrees(report: SynopReport, observedAtMs: number, place: MessagePlace): boolean {
  if (Math.floor(observedAtMs / MINUTE_MS) * MINUTE_MS !== report.observedAtMs) return false;
  const { latitude, longitude } = report;
  if (latitude === undefined && longitude === undefined) return true;
  return latitude !== undefined && longitude !== undefined && isSameSite({ latitude, longitude }, place);
}

function celsius(kelvin: number): number {
  return Math.round((kelvin - KELVIN) * 100) / 100;
}

/** Humidity, or the dew point when there is none. Nothing is computed. A dew point above the temperature is a fault. */
function moistureOf(report: SynopReport): Pick<StationReading, 'humidityPct' | 'dewPointC'> {
  const humidityPct = valueInRange(report.humidityPct, MEASURED_RANGES.humidity);
  if (humidityPct !== undefined) return { humidityPct };
  if (report.dewPointK === undefined || report.temperatureK === undefined) return {};
  if (report.dewPointK > report.temperatureK) return {};
  const dewPointC = valueInRange(celsius(report.dewPointK), { min: -90, max: MEASURED_RANGES.temperature.max });
  return dewPointC === undefined ? {} : { dewPointC };
}

function windOf(report: SynopReport): Pick<StationReading, 'windKmh' | 'windDirectionDeg'> {
  const windKmh = report.windPeriodMinutes === -10 ? windKmhFromMps(report.windMps) : undefined;
  if (windKmh === undefined) return {};
  const windDirectionDeg = valueInRange(report.windDirectionDeg, MEASURED_RANGES.direction);
  return windDirectionDeg === undefined ? { windKmh } : { windKmh, windDirectionDeg };
}

interface Candidate {
  reading: Wis2Reading;
  publishedAtMs: number;
}

function candidateOf(message: Wis2Message | null | undefined): Candidate | undefined {
  const properties = message?.properties;
  if (message === null || message === undefined || properties === null || properties === undefined) return undefined;
  const centre = typeof properties.topic === 'string' ? TOPIC.exec(properties.topic)?.[1] : undefined;
  if (centre === undefined || !CENTRES.has(centre)) return undefined;
  const observedAtMs = utcMs(properties.datetime);
  const publishedAtMs = utcMs(properties.pubtime);
  const place = placeOf(message);
  if (observedAtMs === undefined || publishedAtMs === undefined || place === undefined) return undefined;

  const bytes = reportBytes(properties);
  const report = bytes === undefined ? null : decodeSynop(bytes);
  if (report === null || report.temperatureK === undefined || !agrees(report, observedAtMs, place)) return undefined;

  const number = singleLineText(properties.wigos_station_identifier);
  const elevationM = valueInRange(report.groundHeightM, MEASURED_ELEVATION_RANGE_M) ?? place.heightM;
  return {
    publishedAtMs,
    reading: {
      centre,
      // Japan sends no number: the place stands for the station.
      stationId: number ?? `${place.latitude},${place.longitude}`,
      name: stationName(report.nameBytes) ?? (number === undefined ? '' : `station ${number}`),
      latitude: place.latitude,
      longitude: place.longitude,
      ...(elevationM === undefined ? {} : { elevationM }),
      observedAtMs: report.observedAtMs,
      temperatureC: celsius(report.temperatureK),
      ...moistureOf(report),
      ...windOf(report)
    }
  };
}

/**
 * The reports in an answer, one for each station: its newest one with a temperature, and of several with one time the
 * one published last. A temperature out of range stays, so that no older one stands in for it; the choice refuses it.
 * Throws when the answer is no list of messages or holds more than were asked for.
 */
export function parseWis2Readings(body: unknown): Wis2Reading[] {
  const answer = body as Wis2Answer | null | undefined;
  if (typeof answer !== 'object' || answer === null || answer.type !== 'FeatureCollection' || !Array.isArray(answer.features)) {
    throw new Error(WIS2_UNUSABLE_MESSAGE);
  }
  if (answer.features.length > WIS2_MAX_MESSAGES) throw new Error(WIS2_UNUSABLE_MESSAGE);

  const best = new Map<string, Candidate>();
  for (const message of answer.features as (Wis2Message | null | undefined)[]) {
    const candidate = candidateOf(message);
    if (candidate === undefined) continue;
    const key = JSON.stringify([candidate.reading.centre, candidate.reading.stationId]);
    const held = best.get(key);
    const isNewer =
      held === undefined ||
      candidate.reading.observedAtMs > held.reading.observedAtMs ||
      (candidate.reading.observedAtMs === held.reading.observedAtMs && candidate.publishedAtMs > held.publishedAtMs);
    if (isNewer) best.set(key, candidate);
  }
  return [...best.values()].map(({ reading }) => reading);
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

/**
 * The section text, with no blank line at either end. Every line is a list item (G233). A value that the
 * report did not give gets no line, and no line ever says that nothing was measured.
 *
 * @param countryCode The confirmed country, in any casing.
 * @returns `''` for a country that is not served.
 */
export function formatWis2Section(
  countryCode: string,
  reading: MeasuredReading,
  prefs: UnitPreferences,
  timezone: string
): string {
  const facts = COUNTRIES.get(countryCode.toLowerCase());
  if (facts === undefined) return '';
  // The country too, unless the service's own name has it.
  const publisher = facts.service.includes(facts.country) ? facts.service : `${facts.service}, ${facts.country}`;
  const name = singleLineText(reading.name) ?? 'station with no name given';
  const height = reading.elevationM === undefined ? '' : `, elevation ${elevationText(reading.elevationM, prefs)}`;
  const lines = [
    `- **Station:** ${name}, ${distanceText(reading.distanceKm, prefs)}${height}`,
    `- **Time of the report:** ${observedText(reading, prefs, timezone)}`,
    `- **Temperature:** ${temperatureText(reading.temperatureC, prefs)}`
  ];
  if (reading.humidityPct !== undefined) lines.push(`- **Humidity:** ${fixed(reading.humidityPct, 0)}%`);
  if (reading.dewPointC !== undefined) lines.push(`- **Dew point:** ${temperatureText(reading.dewPointC, prefs)}`);
  const wind = windLine(reading, prefs);
  if (wind !== undefined) lines.push(`- **Wind:** ${wind}`);
  return [
    `## Measured nearby (${publisher})`,
    lines.join('\n'),
    "*One station's report, separate from the main report above. The time is the one that the report states, in local time; the station can have measured some minutes earlier. This server did not check the values, and a nearer station can be missing here. It can differ from conditions at your point.*",
    `*Source: ${publisher}, through the WMO Information System (WIS2). This server chose the station and converted the units.*`
  ].join('\n\n');
}
