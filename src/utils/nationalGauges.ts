/**
 * Measured river and lake gauges of national services that share one form: a national station list and rows of values
 * with the station's number. Switzerland (FOEN) and Latvia (LVĢMC). Pure, zero I/O.
 *
 * Three-layer split: the services (`foenRivers.ts`, `lvgmcRivers.ts`) fetch, their parsers give the types below, and
 * this module joins, chooses against a clock it is handed and renders. `NATIONAL_GAUGES` holds everything that differs
 * between the countries. `src/handlers/nationalGaugeSection.ts` decides when a section runs. The German, French, Swedish
 * and Czech sections have modules of their own.
 *
 * Posture (G6, G7, G53, G203, G242, G261, G262, G288, G349, G405):
 * - A box filters requests only. It is never a rendered claim.
 * - The parsed forms hold instants and numbers, never an age, a distance or a choice. The join is made for each call.
 * - The newest row of a series decides, alone, and is found by its own time. When it cannot be shown, no older row takes
 *   its place, and a row with an unreadable time leaves the newest one unknown.
 * - A station with nothing to show is dropped before the choice, so it never keeps its river's place.
 * - A Swiss level is a height above sea level, a Latvian one is counted from the station's own zero. The words never mix.
 * - No river is guessed from a station's name. A station that could not be read can be the nearest one, and the footer
 *   says so.
 * - No flood level, no trend word and no verdict. Absence of a gauge asserts nothing.
 */

import { METRIC_PREFERENCES, type UnitPreferences } from '../config/units.js';
import { calculateDistance, kmToMiles } from './distance.js';
import { formatStageLevel } from './eaGauges.js';
import { LVGMC_BOX, type RequestBox } from './measuredNearby.js';
import { METEOSWISS_BOX } from './meteoSwissObserved.js';
import { formatDischarge } from './riverDischarge.js';
import { formatObservationAge } from './timezone.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Stations farther than this from the true point are left out, in kilometres. */
export const NATIONAL_GAUGE_RADIUS_KM = 25;
/** Gauges shown at the default detail levels. */
export const NATIONAL_GAUGES_SHOWN = 3;
/** Gauges shown at `detail: "full"`. */
export const NATIONAL_GAUGES_SHOWN_FULL = 6;
/** Stations whose values are asked for by number, at every detail level, so that `full` after `standard` asks nothing again. */
export const NATIONAL_GAUGE_STATIONS_ASKED = 12;
/** The oldest reading shown: exactly 6 h is shown, 1 ms more is not. */
export const NATIONAL_GAUGE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** A shown reading older than this is marked stale: exactly 3 h is not, 1 ms more is. */
export const NATIONAL_GAUGE_STALE_MS = 3 * 60 * 60 * 1000;
/** A time this far ahead of the clock reads as just now; one millisecond more is not a reading. */
export const NATIONAL_GAUGE_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** The range line covers the values up to this much older than the newest one, both ends included. */
export const NATIONAL_GAUGE_SPAN_MS = 60 * 60 * 1000;
/** Plausible discharge, m³/s, inclusive. A canal can run backwards: that is not shown. */
export const NATIONAL_GAUGE_DISCHARGE_RANGE_CMS = { min: 0, max: 50_000 } as const;
/** The one wait for the whole section, in milliseconds. */
export const NATIONAL_GAUGE_SECTION_WAIT_MS = 6_000;

/** Below this, and above 0, two decimals would print `0.00 m³/s`, which reads as a dry river. */
const SMALL_FLOW_CMS = 0.005;
const MINUTE_MS = 60_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type NationalGaugeCountry = 'ch' | 'lv';

export interface NationalStation {
  id: string;
  /** One clean line. */
  name: string;
  /** The river or lake, one clean line, or null when the service names none. */
  water: string | null;
  /** The service's own words say that the water is a lake. Absent means not known, never "a river". */
  isLake?: true;
  latitude: number;
  longitude: number;
}

/** One row as sent: raw facts, never an age or a verdict (G6, G7). */
export interface NationalRow {
  /** Milliseconds since the epoch. */
  atMs: number;
  /** A level in the unit of the country's table row, a discharge in m³/s, or null when the row had no usable value. */
  value: number | null;
}

export interface NationalSeries {
  rows: readonly NationalRow[];
  /** A row had an unreadable time, so the newest value is not known. */
  timeUnreadable: boolean;
}

/** The measured series of one station; one that is absent is left out. */
export interface NationalStationSeries {
  level?: NationalSeries;
  flow?: NationalSeries;
}

/** The series by station number. */
export type NationalReadings = ReadonlyMap<string, NationalStationSeries>;

/** One national service: its list and its values, with no coordinate asked for. */
export interface WholeGaugeSource {
  readonly country: NationalGaugeCountry;
  readonly byStation?: false;
  getStations(): Promise<NationalStation[]>;
  getReadings(): Promise<NationalReadings>;
}

/** The same for a service whose national read is too slow: the numbers of a few stations are sent. */
export interface NumberedGaugeSource {
  readonly country: NationalGaugeCountry;
  readonly byStation: true;
  getStations(): Promise<NationalStation[]>;
  getReadings(stationIds: readonly string[]): Promise<NationalReadings>;
}

export type NationalGaugeSource = WholeGaugeSource | NumberedGaugeSource;

export type NationalGauge = NationalStation & NationalStationSeries;

/** A value to show, judged at one clock. */
export interface NationalReading {
  value: number;
  /** Whole minutes, floored, never below 0. */
  ageMinutes: number;
  stale: boolean;
  /** The lowest and highest shown value of the hour up to the newest one, that one included, none over the age limit. */
  lowest: number;
  highest: number;
}

export interface ShownGauge {
  id: string;
  name: string;
  water: string | null;
  distanceKm: number;
  level?: NationalReading;
  flow?: NationalReading;
}

// ---------------------------------------------------------------------------
// What differs between the countries
// ---------------------------------------------------------------------------

interface NationalGaugeRow {
  /** The `service` field of the log lines. */
  service: string;
  /** The section's name in the log lines. */
  label: string;
  heading: string;
  /** A request filter only, never rendered (G53). */
  box: RequestBox;
  /** Plausible level in the unit of the rows, inclusive. */
  levelRange: { readonly min: number; readonly max: number };
  /** Units of the level rows in one metre. */
  levelUnitsPerMetre: number;
  /** Stands after a level, and says from what it is counted. */
  levelScale: string;
  /** Whether a level is shown only for a station whose water is known to be a lake. */
  levelOnLakesOnly: boolean;
  /** What a value stands for, with its age. */
  period: (age: string) => string;
  /** Whether the lowest and highest value of the hour are shown. */
  showsHour: boolean;
  /** Whether the nearest station on each water is chosen, and not the nearest stations. */
  byWater: boolean;
  /** The footer's words for what was chosen. */
  chosen: string;
  /** The footer after its common part. */
  notes: string;
  credit: string;
}

const CONVERTED = 'This server chose the stations and converted the units.';

export const NATIONAL_GAUGES: Readonly<Record<NationalGaugeCountry, NationalGaugeRow>> = {
  ch: {
    service: 'FoenRivers',
    label: 'Swiss river gauge section',
    heading: '## Measured Rivers and Lakes (Switzerland)',
    box: METEOSWISS_BOX,
    // Metres. The lowest lake, Lago Maggiore, stands at about 193 m; one canal gauge has a level near 0 on a scale of its own.
    levelRange: { min: 190, max: 4_000 },
    levelUnitsPerMetre: 1,
    levelScale: ' above sea level',
    // On 2026-12-29 the 10-minute level of station 2635 stood 4.81 m, and that of Bern 0.07 m, above the office's own
    // page, while the discharges agreed. Nothing in the data shows which river stations have this fault, and a missing
    // discharge proves nothing: its rows can be late. Lake Zurich agreed with its page. The levels of 30 lakes were within
    // 0.06 m of FOEN's other table (`data_live`, another time), from which 2635 differed by 4.81 m too.
    levelOnLakesOnly: true,
    period: (age) => `10-minute mean, observed ${age}`,
    showsHour: true,
    byWater: true,
    chosen: 'the nearest with a recent reading on each of the nearest rivers and lakes',
    notes:
      "A level is the height of the water surface above sea level, not the depth, and the height of a station's zero can be wrong. " +
      "A level is shown for lakes only, because the levels of some river stations differ from those on the office's own pages. " +
      'Dams and power stations can change a reading within minutes. ' +
      'The values are raw and not checked. ' +
      'No flood level is given here, so a reading is not a flood warning or an all-clear. ' +
      "The office's own flood information is at https://www.hydrodaten.admin.ch/.",
    // The licence asks for author, title and link.
    credit: `*Source: Federal Office for the Environment FOEN (BAFU), "Hydrologische Beobachtungen", https://data.bafu.admin.ch/dataproduct-water-observations. ${CONVERTED}*`
  },
  lv: {
    service: 'LvgmcRivers',
    label: 'Latvian river gauge section',
    heading: '## Measured Water Levels (Latvia)',
    box: LVGMC_BOX,
    // Centimetres; the publisher's own limits.
    levelRange: { min: -300, max: 2_000 },
    levelUnitsPerMetre: 100,
    levelScale: " on the station's own scale",
    levelOnLakesOnly: false,
    period: (age) => `mean of the hour that ended ${age}`,
    showsHour: false,
    byWater: false,
    chosen: 'the nearest with a recent reading',
    notes:
      'LVĢMC names the station, not the river: a station can stand on a river, on a lake, at a dam or where the sea moves the level. ' +
      "Each level is counted from that station's own zero. It is not the water depth, it can be below zero, and levels at two stations cannot be compared. " +
      'The values had only a basic check. ' +
      'No flood level is given here, so a reading is not a flood warning or an all-clear.',
    credit: `*Source: Latvian Environment, Geology and Meteorology Centre (LVĢMC), CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). ${CONVERTED}*`
  }
};

/** True when the point is inside the country's box, `marginDeg` wider on each side. A filter, never a claim (G53). */
export function isInNationalBox(
  country: NationalGaugeCountry,
  latitude: number,
  longitude: number,
  marginDeg = 0
): boolean {
  const { minLat, maxLat, minLon, maxLon } = NATIONAL_GAUGES[country].box;
  return (
    latitude >= minLat - marginDeg &&
    latitude <= maxLat + marginDeg &&
    longitude >= minLon - marginDeg &&
    longitude <= maxLon + marginDeg
  );
}

/** Gauges to show at a detail level. */
export function nationalGaugesShown(detail: string): number {
  return detail === 'full' ? NATIONAL_GAUGES_SHOWN_FULL : NATIONAL_GAUGES_SHOWN;
}

// ---------------------------------------------------------------------------
// Join, readings, choice
// ---------------------------------------------------------------------------

/** The listed stations that have a series. Made for each call and never stored (G288). */
export function joinNationalGauges(stations: readonly NationalStation[], readings: NationalReadings): NationalGauge[] {
  return stations.flatMap((station) => {
    const series = readings.get(station.id);
    return series === undefined ? [] : [{ ...station, ...series }];
  });
}

/** The one value of each time, or `'conflict'` where rows of that time differ, a value beside a null included. */
function valuesByTime(rows: readonly NationalRow[]): Map<number, number | null | 'conflict'> {
  const values = new Map<number, number | null | 'conflict'>();
  for (const { atMs, value } of rows) {
    values.set(atMs, values.has(atMs) && values.get(atMs) !== value ? 'conflict' : value);
  }
  return values;
}

/**
 * What one series shows at `nowMs`, or undefined for nothing: the newest row by its own time decides alone. Nothing
 * when a time was unreadable, when two rows with different values have the newest time, when that time is more than
 * `NATIONAL_GAUGE_FUTURE_SKEW_MS` ahead or `NATIONAL_GAUGE_MAX_AGE_MS` old, or when the value is null or out of `range`.
 * When rows of an older time of the hour differ, the range of the hour is not known: it is the newest value alone, which
 * prints no line.
 */
export function readNationalSeries(
  series: NationalSeries | undefined,
  range: { readonly min: number; readonly max: number },
  nowMs: number
): NationalReading | undefined {
  if (series === undefined || series.timeUnreadable || series.rows.length === 0 || !Number.isFinite(nowMs)) {
    return undefined;
  }
  const values = valuesByTime(series.rows);
  const inRange = (value: number | null | 'conflict' | undefined): value is number =>
    typeof value === 'number' && value >= range.min && value <= range.max;
  const newestAt = [...values.keys()].reduce((newest, atMs) => Math.max(newest, atMs), -Infinity);
  const value = values.get(newestAt);
  if (!inRange(value)) return undefined;
  const elapsedMs = nowMs - newestAt;
  if (-elapsedMs > NATIONAL_GAUGE_FUTURE_SKEW_MS || elapsedMs > NATIONAL_GAUGE_MAX_AGE_MS) return undefined;

  // The age limit holds for each value of the range, at this clock.
  const hour = [...values]
    .filter(([atMs]) => newestAt - atMs <= NATIONAL_GAUGE_SPAN_MS && nowMs - atMs <= NATIONAL_GAUGE_MAX_AGE_MS)
    .map(([, each]) => each);
  const span = hour.includes('conflict') ? [value] : hour.filter(inRange);
  return {
    value,
    ageMinutes: Math.max(0, Math.floor(elapsedMs / MINUTE_MS)),
    stale: elapsedMs > NATIONAL_GAUGE_STALE_MS,
    lowest: Math.min(...span),
    highest: Math.max(...span)
  };
}

type Placed<T> = T & { distanceKm: number };

function compareStations(a: Placed<NationalStation>, b: Placed<NationalStation>): number {
  return a.distanceKm - b.distanceKm || (a.id < b.id ? -1 : 1);
}

/** The stations at most `NATIONAL_GAUGE_RADIUS_KM` from the true point, the nearest first, ties by number. */
export function nationalStationsInReach<T extends NationalStation>(
  stations: readonly T[],
  latitude: number,
  longitude: number
): Array<Placed<T>> {
  return stations
    .map((station) => ({
      ...station,
      distanceKm: calculateDistance(latitude, longitude, station.latitude, station.longitude)
    }))
    .filter(({ distanceKm }) => distanceKm <= NATIONAL_GAUGE_RADIUS_KM)
    .sort(compareStations);
}

/** Of stations with the nearest first: the first one on each water, by its name in lower case. One with no water stands for itself. */
function firstOnEachWater<T extends { water: string | null }>(stations: readonly T[]): T[] {
  const seen = new Set<string>();
  return stations.filter(({ water }) => {
    if (water === null) return true;
    const key = water.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The station numbers to ask values for: the nearest station on each of the nearest waters, as many as are ever shown,
 * then the nearest others, because a listed station need not measure. Empty when none is in reach.
 */
export function nationalStationsToAsk(stations: readonly NationalStation[], latitude: number, longitude: number): string[] {
  const inReach = nationalStationsInReach(stations, latitude, longitude);
  const first = firstOnEachWater(inReach).slice(0, NATIONAL_GAUGES_SHOWN_FULL);
  const others = inReach.filter((station) => !first.includes(station));
  return [...first, ...others].slice(0, NATIONAL_GAUGE_STATIONS_ASKED).map(({ id }) => id);
}

/**
 * The gauges to show, the nearest first: only stations with a value at `nowMs`, so that a dead one never takes the
 * place of a farther good one (G262); then, where the service names the water, the nearest on each; then `max` of them.
 * Where `levelOnLakesOnly` is set, a level needs `isLake` and no discharge series beside it. A missing discharge alone is
 * no reason to show one.
 */
export function selectNationalGauges(
  gauges: readonly NationalGauge[],
  country: NationalGaugeCountry,
  latitude: number,
  longitude: number,
  max: number,
  nowMs: number
): ShownGauge[] {
  const { byWater, levelRange, levelOnLakesOnly } = NATIONAL_GAUGES[country];
  const showable = nationalStationsInReach(gauges, latitude, longitude).flatMap((gauge) => {
    const { id, name, water, distanceKm } = gauge;
    const hasLevel = !levelOnLakesOnly || (gauge.isLake === true && gauge.flow === undefined);
    const level = hasLevel ? readNationalSeries(gauge.level, levelRange, nowMs) : undefined;
    const flow = readNationalSeries(gauge.flow, NATIONAL_GAUGE_DISCHARGE_RANGE_CMS, nowMs);
    if (level === undefined && flow === undefined) return [];
    return [{ id, name, water, distanceKm, ...(level && { level }), ...(flow && { flow }) }];
  });
  return (byWater ? firstOnEachWater(showable) : showable).slice(0, Math.max(0, max));
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

/** A level in metres, on the sign of the displayed value. */
function levelText(metres: number, prefs: UnitPreferences): string {
  const shown = formatStageLevel(metres, prefs);
  return shown.value < 0 ? `${formatStageLevel(-metres, prefs).formatted} below zero` : shown.formatted;
}

/** `formatDischarge`, with words for a flow too small for two decimals. A true 0 stays `0.00 m³/s`. */
function flowText(cms: number, prefs: UnitPreferences): string {
  if (cms > 0 && cms < SMALL_FLOW_CMS) {
    return prefs.distance === 'mi' ? 'less than 0.01 m³/s (less than 0.2 ft³/s)' : 'less than 0.01 m³/s';
  }
  return formatDischarge(cms, prefs);
}

/** Whether two texts print the same number: `1.00` and `1.0` do, `less than 0.01` and `0.01` do not. */
function printAlike(first: string, second: string): boolean {
  const [a, b] = [first, second].map((text) => parseFloat(text.replaceAll(',', '')));
  return first === second || a === b;
}

function readingLines(
  quantity: 'Level' | 'Discharge',
  { value, ageMinutes, stale, lowest, highest }: NationalReading,
  row: NationalGaugeRow,
  prefs: UnitPreferences
): string[] {
  const isLevel = quantity === 'Level';
  const text = (raw: number, units: UnitPreferences): string =>
    isLevel ? levelText(raw / row.levelUnitsPerMetre, units) : flowText(raw, units);
  const staleText = stale ? ` — stale, older than ${NATIONAL_GAUGE_STALE_MS / 3_600_000} hours` : '';
  const when = `${row.period(formatObservationAge(ageMinutes))}${staleText}`;
  const lines = [
    `- **${isLevel ? 'Water level' : quantity}:** ${text(value, prefs)}${isLevel ? row.levelScale : ''} (${when})`
  ];
  const [low, high] = [text(lowest, prefs), text(highest, prefs)];
  // Both unit systems must print two numbers. "Between", not "from … to": a range has no direction (G405).
  if (
    row.showsHour &&
    low !== high &&
    !printAlike(text(lowest, METRIC_PREFERENCES), text(highest, METRIC_PREFERENCES))
  ) {
    lines.push(`- **${quantity} in the values of the hour up to that reading:** between ${low} and ${high}`);
  }
  return lines;
}

function gaugeBlock(gauge: ShownGauge, row: NationalGaugeRow, prefs: UnitPreferences): string {
  const { name, water, distanceKm, level, flow } = gauge;
  return [
    // Both names went through singleLineText in the parser and stand after a prefix of ours (G203).
    water === null ? `### Station ${name}` : `### ${water}, station ${name}`,
    `- **Distance:** ${distanceKm.toFixed(1)} km (${kmToMiles(distanceKm).toFixed(1)} mi)`,
    ...(level ? readingLines('Level', level, row, prefs) : []),
    ...(flow ? readingLines('Discharge', flow, row, prefs) : [])
  ].join('\n');
}

function footer(row: NationalGaugeRow, detail: string): string {
  const shown =
    detail === 'full'
      ? `at most ${NATIONAL_GAUGES_SHOWN_FULL}`
      : `at most ${NATIONAL_GAUGES_SHOWN}; \`detail: "full"\` shows up to ${NATIONAL_GAUGES_SHOWN_FULL}`;
  return (
    // A row that could not be read can be the nearest station (G349).
    `*Of the stations that could be read, ${row.chosen} within ${NATIONAL_GAUGE_RADIUS_KM} km (${shown}). ` +
    'A nearer station can be missing. ' +
    'These are measured readings, separate from the modeled answer above, which may be for a different river. ' +
    `${row.notes}*`
  );
}

/**
 * The section text, or `''` when there is no gauge to show. Blocks are separated by blank lines so each renders as its
 * own list (G233). `detail` only picks the footer's wording: the caller passes the matching `max` to
 * `selectNationalGauges`.
 */
export function formatNationalGaugeSection(
  gauges: readonly ShownGauge[],
  country: NationalGaugeCountry,
  prefs: UnitPreferences,
  detail: string
): string {
  if (gauges.length === 0) return '';
  const row = NATIONAL_GAUGES[country];
  return [row.heading, ...gauges.map((gauge) => gaugeBlock(gauge, row, prefs)), footer(row, detail), row.credit].join('\n\n');
}
