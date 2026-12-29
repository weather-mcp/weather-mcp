/**
 * The reading in the raw METAR text of a US station report whose decoded values NWS left empty.
 *
 * All or nothing: the text must be of the same station and minute, and state wind, temperature, dew
 * point and altimeter, each once, in the exact US form. An older raw report of the same list must fit.
 * A report with even one decoded core value is never read: a single empty value there can be one that
 * NWS withheld as bad, and it carries no flag that says so.
 *
 * One exception, `gustFromRawReport`: a gust may be read beside a wind that NWS decoded. NWS loses gusts
 * by time and not by value (nearly all or nearly none in the whole country for some minutes), and the lost
 * ones agree with their neighbours as well as the kept ones do. Every other single value stays unread.
 *
 * The cloud layers are lost in the same way. `cloudsFromRawReport` reads them, for the cloud line alone. Pure.
 */

import type { ObservationProperties, ObservationResponse, QuantitativeValue } from '../types/noaa.js';
import { isCalendarDate } from './noaaForecastPeriod.js';
import { isObservationCoreEmpty, isUsableObservationMember } from './observationCore.js';
import { relativeHumidityFromDewpoint } from './units.js';

/** Largest difference between two raw reports of the station that still fit each other. Project limits. */
export const RAW_REPORT_FIT = { temperatureC: 4, dewpointC: 5, altimeterInHg: 0.1, minutes: 130 } as const;
/** A larger gap between temperature and dew point is taken for a broken humidity sensor: no dew point then. */
export const RAW_MAX_DEWPOINT_SPREAD_C = 35;
/** For differences of decimal numbers: -31.7 - (-35.7) is a little more than 4. */
const FLOAT_MARGIN = 1e-9;
const MAX_TEXT_LENGTH = 2_000;
const MAX_COPIES = 3;
const KNOTS_TO_MPS = 0.514444;
const PA_PER_INHG = 3386.389;
/** Rounding differs by 0.36 km/h at most in recorded reports (17 and 24 kt); one knot is 1.8 km/h. */
const SAME_WIND_KMH = 0.5;

/**
 * The groups of a report up to the altimeter, each in its exact form and in the order of a METAR, with
 * nothing between them that is not known: a damaged cloud group (`SCT20`, `OV999`) fails the whole text.
 * Group 1 holds the cloud groups.
 */
const FALLING = '(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP)';
const WEATHER = '[+-]?(?:VC)?(?:TS|SH|(?:TS|SH)?' + FALLING + '{1,3}|FZ(?:DZ|RA|UP)' + FALLING + '{0,2}|(?:MI|BC|PR)?(?:FZ)?FG|' +
  '(?:BL|DR)(?:SN|SA|DU|PY)|BR|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)';
const VISIBILITY = '(?:[MP]?\\d{1,2}|(?:[1-9] |M)?(?:1/2|[13]/4|[1357]/8|[135]/16))SM';
const CLOUD = 'CLR|VV\\d{3}|(?:FEW|SCT|BKN|OVC)\\d{3}(?:CB|TCU)?';
const REPORT_WITH_CLOUDS = new RegExp(
  '^ (?:(?:AUTO|COR) )*(?:\\d{3}|VRB)\\d{2,3}(?:G\\d{2,3})?KT (?:\\d{3}V\\d{3} )?' +
  `(?:${VISIBILITY} )?` +
  '(?:R\\d{2}[LCR]?/[MP]?\\d{4}(?:V[MP]?\\d{4})?FT )*' +
  `(?:${WEATHER} )*((?:(?:${CLOUD}) )+)M?\\d{2}/M?\\d{2} A\\d{4} (?:\\$ )?$`
);
/** By how much of the sky they cover, which a higher layer never has less of. */
const CLOUD_AMOUNTS = ['FEW', 'SCT', 'BKN', 'OVC'];
const METRES_PER_HUNDRED_FEET = 30.48;

export type CloudLayers = NonNullable<ObservationProperties['cloudLayers']>;

export interface RawReading {
  temperatureC: number;
  dewpointC: number;
  /** `null` for a variable wind. */
  directionDeg: number | null;
  windKt: number;
  gustKt: number | null;
  altimeterInHg: number;
}

interface CopyReading extends RawReading {
  tenths: { temperatureC: number; dewpointC: number } | null;
  /** The cloud groups as written, or `''` when the report states none or they are not certain. */
  clouds: string;
}

/** The cloud groups of `body` (what stands between the time and the remarks), when they fit each other. */
function readClouds(body: string): string {
  const groups = REPORT_WITH_CLOUDS.exec(body)?.[1].trim() ?? '';
  const layers = groups.split(' ').map(group => ({ amount: group.slice(0, 3), hundredFeet: Number(group.slice(3, 6)) }));
  if (layers.length === 1 && /^(?:CLR|VV)/.test(groups)) {
    return groups;
  }
  const isInOrder = layers.every(({ amount, hundredFeet }, index) => {
    const below = layers[index - 1];
    return CLOUD_AMOUNTS.includes(amount) &&
      // 000 is something on the ground that hides a part of the sky, not a cloud (NWS decodes `FEW000` as clear)
      hundredFeet > (below?.hundredFeet ?? 0) &&
      (below === undefined || (below.amount !== 'OVC' && CLOUD_AMOUNTS.indexOf(amount) >= CLOUD_AMOUNTS.indexOf(below.amount)));
  });
  return isInOrder ? groups : '';
}

/** A zero with a minus sign is a plain 0. */
const signed = (minus: boolean, value: number): number => (minus && value !== 0 ? -value : value);

function readCopy(copy: string, head: RegExp, at: Date): CopyReading | null {
  const start = head.exec(copy);
  if (
    start === null || Number(start[1]) !== at.getUTCDate() ||
    Number(start[2]) !== at.getUTCHours() || Number(start[3]) !== at.getUTCMinutes()
  ) {
    return null;
  }
  const text = ` ${copy.slice(start[0].length)} `;
  // The header of another report, also one with no space before it: its values could differ from these
  if (/[A-Z][A-Z0-9]{3} ?\d{6}Z/.test(text)) {
    return null;
  }
  const remarksAt = text.indexOf(' RMK ');
  const body = remarksAt < 0 ? text : text.slice(0, remarksAt + 1);
  const remarks = remarksAt < 0 ? '' : text.slice(remarksAt);
  // A marker for a missing group: the station did not measure in full, so nothing of it is taken
  if (/ (?:M|NIL|\/{2,})(?= )/.test(body)) {
    return null;
  }
  const winds = [...body.matchAll(/ (\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT(?= )/g)];
  const values = [...body.matchAll(/ (M?)(\d{2})\/(M?)(\d{2}) A(\d{4})(?= )/g)];
  const tenthsGroups = [...remarks.matchAll(/ T([01])(\d{3})([01])(\d{3})(?= )/g)];
  // A second group of one kind, also a damaged one, leaves open which of them is right
  const isStatedOnce = [
    / (?:\S*KT|\d{5}|VRB\d)\S*(?= )/g,
    // Visibility (`1/2SM`) and runway range (`R08L/2600FT`) hold a slash too
    / (?!\S*SM |R\d{2})\S*\/\S*(?= )/g,
    / A\S*\d\S*(?= )/g
  ]
    .every(group => body.match(group)?.length === 1);
  if (!isStatedOnce || winds.length !== 1 || values.length !== 1 || tenthsGroups.length > 1) {
    return null;
  }
  const [, direction, speed, gust] = winds[0];
  const [, tMinus, t, dMinus, d, altimeter] = values[0];
  const directionDeg = direction === 'VRB' ? null : Number(direction);
  const windKt = Number(speed);
  const gustKt = gust === undefined ? null : Number(gust);
  const temperatureC = signed(tMinus !== '', Number(t));
  const dewpointC = signed(dMinus !== '', Number(d));
  const altimeterInHg = Number(altimeter) / 100;
  if (
    (directionDeg !== null && (directionDeg > 360 || directionDeg % 10 !== 0)) || windKt > 150 ||
    // 000 is the direction of calm air only
    (directionDeg === 0 && (windKt !== 0 || gustKt !== null)) ||
    (gustKt !== null && (gustKt <= windKt || gustKt > 200)) ||
    altimeterInHg < 25 || altimeterInHg > 32.5
  ) {
    return null;
  }
  let tenths: CopyReading['tenths'] = null;
  if (tenthsGroups.length === 1) {
    const [, tSign, tTenths, dSign, dTenths] = tenthsGroups[0];
    tenths = {
      temperatureC: signed(tSign === '1', Number(tTenths) / 10),
      dewpointC: signed(dSign === '1', Number(dTenths) / 10)
    };
    if (
      Math.abs(tenths.temperatureC - temperatureC) > 0.51 || Math.abs(tenths.dewpointC - dewpointC) > 0.51 ||
      tenths.dewpointC > tenths.temperatureC
    ) {
      return null;
    }
  } else if (dewpointC > temperatureC + 1) {
    // Each whole degree is rounded, so 1 °C is possible
    return null;
  }
  // The limits hold for the value that is used, so for the tenths where they are stated
  const usedC = tenths?.temperatureC ?? temperatureC;
  if (usedC < -65 || usedC > 57) {
    return null;
  }
  return { temperatureC, dewpointC, directionDeg, windKt, gustKt, altimeterInHg, tenths, clouds: readClouds(body) };
}

interface RawReport {
  reading: RawReading;
  /** As in `CopyReading`; `''` also when the copies differ. */
  clouds: string;
}

function readReport(raw: unknown, stationId: string, timestamp: string): RawReport | null {
  if (
    typeof raw !== 'string' || raw.length > MAX_TEXT_LENGTH || !/^[A-Z][A-Z0-9]{3}$/.test(stationId) ||
    // `Date.parse` rolls 31 November to 1 December (G355)
    !isCalendarDate(timestamp.slice(0, 10))
  ) {
    return null;
  }
  const start = `(?:(?:METAR|SPECI) )?${stationId} `;
  const copies = raw.replace(/\s+/g, ' ').trim().split(new RegExp(`(?<!^METAR|^SPECI| METAR| SPECI) (?=${start}\\d{6}Z)`));
  if (copies.length > MAX_COPIES) {
    return null;
  }
  const head = new RegExp(`^${start}(\\d{2})(\\d{2})(\\d{2})Z `);
  const at = new Date(timestamp);
  let first: CopyReading | null = null;
  let tenths: CopyReading['tenths'] = null;
  let sameClouds = true;
  for (const copy of copies) {
    const read = readCopy(copy, head, at);
    if (read === null) {
      return null;
    }
    first ??= read;
    sameClouds &&= read.clouds === first.clouds;
    if (
      read.temperatureC !== first.temperatureC || read.dewpointC !== first.dewpointC ||
      read.directionDeg !== first.directionDeg || read.windKt !== first.windKt ||
      read.gustKt !== first.gustKt || read.altimeterInHg !== first.altimeterInHg
    ) {
      return null;
    }
    if (read.tenths !== null) {
      if (
        tenths !== null &&
        (tenths.temperatureC !== read.tenths.temperatureC || tenths.dewpointC !== read.tenths.dewpointC)
      ) {
        return null;
      }
      tenths = read.tenths;
    }
  }
  if (first === null) {
    return null;
  }
  const { directionDeg, windKt, gustKt, altimeterInHg } = first;
  const { temperatureC, dewpointC } = tenths ?? first;
  return {
    reading: { temperatureC, dewpointC, directionDeg, windKt, gustKt, altimeterInHg },
    clouds: sameClouds ? first.clouds : ''
  };
}

/**
 * The reading in `raw`, or `null` when anything about it is not certain. NWS often sends the report
 * twice in one text: every copy must read, and state the same values.
 */
export function readRawReport(raw: unknown, stationId: string, timestamp: string): RawReading | null {
  return readReport(raw, stationId, timestamp)?.reading ?? null;
}

/**
 * `body` with the values of `read`, a result of `observationFromRawReport`: for another body of the same
 * report, because two NWS servers can hold different fields of one report. The caller compares station and time.
 */
export function withRawValues(body: ObservationResponse, read: ObservationResponse): ObservationResponse {
  const {
    temperature, dewpoint, relativeHumidity, windDirection, windSpeed, windGust, barometricPressure
  } = read.properties;
  return {
    ...body,
    properties: {
      ...body.properties,
      temperature, dewpoint, relativeHumidity, windDirection, windSpeed, windGust, barometricPressure,
      // Worked out by NWS from values that this report does not have, so they can contradict the ones above
      windChill: undefined,
      heatIndex: undefined
    }
  };
}

const quantity = (value: number | null, unitCode: string): QuantitativeValue => ({ value, unitCode: `wmoUnit:${unitCode}` });

const kmh = (kt: number): number => Math.round(kt * KNOTS_TO_MPS * 10) / 10 * 3.6;

interface ReadEntry {
  entry: ObservationResponse;
  reading: RawReading;
  at: number;
}

const within = (a: number, b: number, limit: number): boolean => Math.abs(a - b) <= limit + FLOAT_MARGIN;

const minuteOf = (at: number): number => Math.floor(at / 60_000);

/**
 * Is `other` an older report that is near enough in time and values? Older by the minute, as the text has it:
 * a copy of one report with other seconds is no second report.
 */
const fits = (shown: ReadEntry, other: ReadEntry): boolean =>
  minuteOf(other.at) < minuteOf(shown.at) && shown.at - other.at <= RAW_REPORT_FIT.minutes * 60_000 &&
  within(shown.reading.temperatureC, other.reading.temperatureC, RAW_REPORT_FIT.temperatureC) &&
  within(shown.reading.dewpointC, other.reading.dewpointC, RAW_REPORT_FIT.dewpointC) &&
  within(shown.reading.altimeterInHg, other.reading.altimeterInHg, RAW_REPORT_FIT.altimeterInHg);

/**
 * The newest report of `entries` (newest first, all of them with an empty core) that can be read from
 * its raw text, when an older one fits it, as a copy with the values filled in; else `null`, also when
 * the ones that read are in another order. The values have NWS's own units and rounding. The caller
 * passes reports of this station only.
 */
export function observationFromRawReport(
  entries: readonly ObservationResponse[],
  stationId: string,
  nowMs: number,
  maxAgeMinutes: number
): ObservationResponse | null {
  if (entries.some(entry => !isObservationCoreEmpty(entry?.properties))) {
    return null;
  }
  const read = entries.filter(isUsableObservationMember).flatMap((entry): ReadEntry[] => {
    const { rawMessage, timestamp } = entry.properties;
    const at = Date.parse(timestamp);
    const reading = nowMs - at <= maxAgeMinutes * 60_000 ? readRawReport(rawMessage, stationId, timestamp) : null;
    return reading === null ? [] : [{ entry, reading, at }];
  });
  // Only the newest one that reads may be shown: an older pair that agrees must not hide a change
  const [shown, ...others] = read;
  const isNewestFirst = read.every((one, index) => index === 0 || one.at <= read[index - 1].at);
  if (shown === undefined || !isNewestFirst || !others.some(other => fits(shown, other))) {
    return null;
  }
  const { temperatureC, dewpointC, directionDeg, windKt, gustKt, altimeterInHg } = shown.reading;
  const dry = temperatureC - dewpointC > RAW_MAX_DEWPOINT_SPREAD_C + FLOAT_MARGIN;
  return withRawValues(shown.entry, {
    ...shown.entry,
    properties: {
      ...shown.entry.properties,
      temperature: quantity(temperatureC, 'degC'),
      dewpoint: quantity(dry ? null : dewpointC, 'degC'),
      relativeHumidity: quantity(dry ? null : relativeHumidityFromDewpoint(temperatureC, dewpointC), 'percent'),
      windDirection: quantity(directionDeg, 'degree_(angle)'),
      windSpeed: quantity(kmh(windKt), 'km_h-1'),
      windGust: quantity(gustKt === null ? null : kmh(gustKt), 'km_h-1'),
      barometricPressure: quantity(Math.round(altimeterInHg * PA_PER_INHG / 10) * 10, 'Pa')
    }
  });
}

/**
 * The gust in the raw text of a report whose wind NWS decoded and whose gust it left out (`null` with the
 * flag `Z`), or `null`. The text must read in full and state the same wind. The entry is not changed.
 */
export function gustFromRawReport(entry: ObservationResponse, stationId: string): QuantitativeValue | null {
  if (!isUsableObservationMember(entry)) {
    return null;
  }
  const { rawMessage, timestamp, windDirection, windGust, windSpeed } = entry.properties;
  // An absent gust is not a dropped one, and another flag can mean that NWS rejected the value
  if (windGust?.value !== null || windGust.qualityControl !== 'Z') {
    return null;
  }
  // A missing wind is never filled in, so there is no gust beside it either. A wind of 0 is a reading.
  if (typeof windSpeed?.value !== 'number' || windSpeed.unitCode !== 'wmoUnit:km_h-1') {
    return null;
  }
  const reading = readRawReport(rawMessage, stationId, timestamp);
  if (
    reading === null || reading.gustKt === null ||
    Math.abs(kmh(reading.windKt) - windSpeed.value) > SAME_WIND_KMH ||
    // `null` on both sides is a variable wind; an absent direction does not pass
    windDirection?.value !== reading.directionDeg
  ) {
    return null;
  }
  return quantity(kmh(reading.gustKt), 'km_h-1');
}

/**
 * The cloud layers in the raw text of a report for which NWS gives an empty list of them, or `null`. In
 * NWS's own form and rounding (10 m), so that they print as NWS's would; like NWS, without `CB` or `TCU`.
 * All or nothing: the text must read in full, and every cloud group must be certain. For the cloud line
 * only. The heat line asks the report itself, so a sky that NWS did not decode stays unknown there.
 * The caller makes sure that NWS sent the empty list, not one whose members this server removed.
 */
export function cloudsFromRawReport(entry: ObservationResponse, stationId: string): CloudLayers | null {
  if (!isUsableObservationMember(entry)) {
    return null;
  }
  const { cloudLayers, rawMessage, timestamp } = entry.properties;
  if (!Array.isArray(cloudLayers) || cloudLayers.length > 0) {
    return null;
  }
  const clouds = readReport(rawMessage, stationId, timestamp)?.clouds ?? '';
  if (clouds === '') {
    return null;
  }
  return clouds.split(' ').map(group => {
    const height = /\d{3}/.exec(group)?.[0];
    return {
      base: quantity(height === undefined ? null : Math.round(Number(height) * METRES_PER_HUNDRED_FEET / 10) * 10, 'm'),
      amount: group.startsWith('VV') ? 'VV' : group.slice(0, 3)
    };
  });
}
