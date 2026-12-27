/**
 * UK Environment Agency (EA) river gauges — pure, zero-I/O middle layer.
 *
 * Three-layer split for this feature: `src/services/environmentAgency.ts`
 * fetches (station list + national bulk latest-readings map + per-station
 * thresholds), this module computes (river-name filtering, measure
 * selection, level banding, display formatting), and the handler renders.
 * This module owns the constants below; the service — or a future edit to
 * it — imports from here, never the reverse. Accordingly this file makes
 * **no** network call and imports **no** service: the shapes it needs from
 * `EnvironmentAgencyService` (a joined reading's `{ dateTime, value }`, and
 * a station's threshold numbers) are declared locally
 * (`EAJoinedReading`, `EARiverThresholds`) rather than imported, and are
 * structurally identical to that service's `EALatestReading` /
 * `EAStationThresholds` — TypeScript's structural typing means a caller can
 * pass the service's values straight through with no conversion.
 *
 * Every guard in this file — the non-object `stageScale`, the non-object
 * `latestReading`, the missing `riverName`, the reading-less `m` measure on
 * a station whose only live Stage reading is in `mAOD` — was observed live
 * against the real API on 2026-09-02, not written defensively for a shape
 * that might arrive later. See `src/services/environmentAgency.ts` for the
 * fetch side and the verified endpoint behaviour this module relies on.
 *
 * **G8.** A later task bounds *typical-range enrichment* to a handful of
 * gauges per query for cost reasons. That bound must never change which
 * gauges are listed or counted, so the range is deliberately modelled here
 * as an optional enrichment argument to `bandRiverLevel` — never as a filter
 * a station must pass to be listed. `filterStationsWithRiverName` and
 * `selectStageMeasure` never look at thresholds at all.
 *
 * **A name is not always a river.** The Agency writes `Tide`, a sea, a coast or
 * `Groundwater Level` in the river field of some stations. `namesNoRiver` holds
 * those names; such a station is never a river gauge and is shown apart.
 */

import type { EAMeasure, EAStageScale, EAStation } from '../types/environmentAgency.js';
import { capInstantMs } from './capTime.js';
import { displayValue } from './displayBanding.js';
import { calculateDistance } from './distance.js';
import { isCalendarDate } from './noaaForecastPeriod.js';
import { longDate } from './stationHistoryText.js';
import { metersToFeet } from './units.js';
import { singleLineText } from './upstreamText.js';
import type { UnitPreferences } from '../config/units.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * A reading older than this is rejected outright rather than rendered as
 * current. Matches the METAR station picker's existing staleness posture in
 * this repo (`STALE_MAX_AGE_MINUTES` in `src/utils/metarStation.ts`) — six
 * hours is this project's standing bound for "old but still worth surfacing
 * with a caveat" on an observation-based surface; EA's 15-minute publication
 * cadence means anything past it has stopped updating.
 */
export const EA_STAGE_STALE_CUTOFF_MINUTES = 6 * 60;

/** A reading up to this far ahead of the clock is current: two clocks differ a little. */
export const EA_CLOCK_SKEW_MINUTES = 5;

/**
 * A reading further ahead of the clock than this is unusable. Between the two limits it is shown with
 * an unknown time: a logger that sends British summer time marked as `Z` is an hour ahead for the
 * whole summer, and its level must not disappear.
 */
export const EA_MAX_AHEAD_MINUTES = 70;

/** A level further than this from zero, in metres as published, cannot be right: no land in England is so high. */
export const EA_MAX_LEVEL_METERS = 1000;

/**
 * Unit preference order for choosing between multiple readable `Stage`
 * measures on one station, most preferred first. All are metres and differ in
 * the zero point, by the Agency's own reference: `m` has an unspecified datum,
 * `mAOD` is above Ordnance Datum (an elevation), `mASD` is relative to the
 * local stage datum; `'---'` is EA's own placeholder for "no unit published".
 * A unit outside this list ranks after all four.
 *
 * In live data (68 York-area river stations, 2026-09-02) this tier never
 * actually chooses between two *readable* Stage measures — no station
 * published more than one Stage measure with a live reading at once — but it
 * is kept as a deterministic, reproducible tie-break.
 */
export const EA_UNIT_PREFERENCE_ORDER: readonly string[] = ['m', 'mAOD', 'mASD', '---'];

/**
 * Decimal places for a displayed EA stage/level value, and the precision
 * `bandRiverLevel` rounds to before comparing against the published typical
 * range. Matches `deriveFloodLevel`'s stage precision for the NOAA gauge path
 * (`nwpsReading.ts`), scaled down from feet to metres/feet: an EA
 * stage can be well under a metre, where whole-unit rounding (as
 * `formatElevationFromM` uses for elevation) would erase the entire signal.
 */
export const EA_STAGE_DISPLAY_DECIMALS = 2;

/** Most values read from a station's `lat` or `long` array; more is no usable position. Live arrays hold 2. */
export const EA_MAX_POSITION_VALUES = 10;

/** Most members read from a station's `label` or `riverName` array. Live `label` arrays hold 2. */
export const EA_MAX_NAME_VALUES = 10;

/**
 * How far from the point, in radii, a sent station can be. The Agency's square reaches 1.45 radii
 * (measured on 72 live lists, 2026-12-24); the rest is margin for a station's own position error.
 */
export const EA_SQUARE_REACH = 2;

/**
 * Where a station of this network can be: Great Britain with the Channel Islands (Jersey is in the
 * list) and Shetland, in degrees. It only refuses a position and is never a coverage claim (G53).
 */
const EA_STATION_EXTENT = { south: 49, north: 61.5, west: -9, east: 2.5 };

/**
 * The qualifiers of a stage, compared exactly: shown for a station with no river name and no tidal measure,
 * and judged by `hasOffsetTakenTwice`.
 */
const EA_STAGE_QUALIFIERS: ReadonlySet<unknown> = new Set(['Stage', 'Downstream Stage']);

/** The units whose level is shown for a station with no river name, compared exactly: all are metres. */
const EA_UNNAMED_LEVEL_UNITS: ReadonlySet<unknown> = new Set(['m', 'mASD', 'mAOD']);

/** The qualifier of a borehole's level, compared exactly. */
export const EA_GROUNDWATER_QUALIFIER = 'Groundwater';

/**
 * The qualifier of a level that the Agency marks as tidal, compared exactly. The mark does not prove a tide:
 * Teddington Lock Head, above the lock, has it.
 */
export const EA_TIDAL_LEVEL_QUALIFIER = 'Tidal Level';

/**
 * The start of the reference of a record that is the difference between two gauges and no level: eight at the
 * Thames Barrier (2026-12-26), each sent as a `Tidal Level` in `m`. No other field tells them apart.
 */
const EA_DIFFERENCE_REFERENCE = /^\s*DIFF_/i;

/**
 * One measure with such a qualifier says that a station with no river name does not measure open surface water,
 * so no level is shown for it. A tidal measure is not one of these: it changes which level is shown.
 */
const EA_UNNAMED_REFUSED_QUALIFIERS: ReadonlySet<unknown> = new Set([EA_GROUNDWATER_QUALIFIER, 'Reservoir Level', 'Sump Level']);

/** What the Agency writes as the river name of a borehole (49 stations, 2026-12-24). It names no river. */
const EA_GROUNDWATER_NAME = 'Groundwater Level';

/** What the Agency writes as the river name of a station on the tide or on a sea, compared exactly. */
const EA_TIDE_AND_SEA_NAMES: ReadonlySet<string> = new Set(['Tide', 'North Sea', 'Irish Sea']);

/** The ending of a name that is a coast, with its space: `Coastal Stream` and `Coast Brook` are streams. */
const EA_COAST_ENDING = ' Coast';

/**
 * The river names that are a lake or a reservoir, compared exactly (9 stations, 2026-12-26). A list and no
 * rule on the ending: `Dawlish Water`, `Pendle Water` and `Tadburn Lake` are streams.
 */
const EA_LAKE_AND_RESERVOIR_NAMES: ReadonlySet<string> = new Set([
  'Windermere', 'Bassenthwaite Lake', 'Derwentwater', 'Ullswater', 'Coniston Water',
  'Thirlmere Reservoir', 'Haweswater Reservoir', 'Reservoir'
]);

/** The lowest value of a 16-bit logger, in thousandths. It is never a level, at any station. */
export const EA_LOGGER_FLOOR_VALUE = -32.768;

// ---------------------------------------------------------------------------
// 1. riverName filter
// ---------------------------------------------------------------------------

/** One character that is neither white space nor a code point that Unicode shows as nothing. */
const VISIBLE_CHARACTER = /[^\s\p{Default_Ignorable_Code_Point}]/u;

/**
 * Whether a cleaned name in the river field names no river: a borehole's, the tide, a sea or a coast.
 *
 * Besides `Groundwater Level` these are 13 names on 71 stations (2026-12-26): `Tide` 46, `North Sea` 4,
 * `Irish Sea` 1, and ten that end in ` Coast` on 20. The ending is a rule and not a list, so that a new
 * `Kent Coast` follows; no river has it. The names are exact, and any other name stays a river:
 * `Thames Tideway`, `Exe Estuary` and `River Caen (Tidal)` each name a watercourse.
 *
 * Such a name does not prove salt water. `Tide` at Totnes is on the River Dart and `Suffolk Coast` at
 * Snape on the Alde, so a render says under which name the Agency lists the station, and never what
 * water it is.
 */
function namesNoRiver(name: string): boolean {
  return name === EA_GROUNDWATER_NAME || EA_TIDE_AND_SEA_NAMES.has(name) || name.endsWith(EA_COAST_ENDING);
}

/**
 * The first ten distinct names in a name field, a string or an array, each cleaned to one line (G203).
 * Blank members and those that `isSkipped` names go before the limit, so they never push a real name out.
 */
function publishedNames(field: unknown, isSkipped: (name: string) => boolean = () => false): string[] {
  const members: unknown[] = Array.isArray(field) ? field : [field];
  const names = members
    .map(singleLineText)
    .filter((name): name is string => name !== undefined && !isSkipped(name) && VISIBLE_CHARACTER.test(name));
  return [...new Set(names)].slice(0, EA_MAX_NAME_VALUES);
}

/**
 * The river a station is on, or `undefined` when it names none. Every name is one clean line (G203),
 * and one with no visible character is no name. An array is joined with ` / `: none was seen live
 * (2026-12-24), but the Agency sends an array for each field in which one station record has two
 * values, `label` and `lat` among them, and a gauge must not disappear for that.
 *
 * A name that is no river (`namesNoRiver`: a borehole's, the tide, a sea, a coast) never counts as one,
 * alone or in an array. This is the one place that decides it (G358).
 */
export function stationRiverName(station: EAStation): string | undefined {
  const names = riverNames(station);
  return names.length > 0 ? names.join(' / ') : undefined;
}

/** Whether a record is the difference between two gauges. Either reference is enough, read as it is printed: on one clean line. */
function isDifferenceRecord({ notation, stationReference }: EAStation): boolean {
  return [notation, stationReference].some((id: unknown) => EA_DIFFERENCE_REFERENCE.test(singleLineText(id) ?? ''));
}

/** The names of rivers that a station publishes. */
function riverNames(station: EAStation): string[] {
  return publishedNames(station.riverName, namesNoRiver);
}

/**
 * Whether a river gauge stands on a lake or a reservoir: it has a river name, and every one is in the list.
 * It stays a river gauge in every count, and its level is compared with its own typical range.
 */
export function isLakeOrReservoir(station: EAStation): boolean {
  const names = riverNames(station);
  return names.length > 0 && names.every((name) => EA_LAKE_AND_RESERVOIR_NAMES.has(name));
}

/**
 * The names in the river field of a station whose every name is no river (`namesNoRiver`); none when it
 * names a river, gives no name, or has a member that cannot be read, because that one may be a river.
 * Blank members of an array do not count.
 */
function nonRiverNames(station: EAStation): string[] {
  const field: unknown = station.riverName;
  const members: unknown[] = Array.isArray(field) ? field : [field];
  const isBlank = (member: unknown): boolean =>
    member === undefined || member === null || (typeof member === 'string' && publishedNames(member).length === 0);
  const allNoRiver = members
    .filter((member) => !isBlank(member))
    .map(singleLineText)
    .every((name) => name !== undefined && namesNoRiver(name));
  return allNoRiver ? publishedNames(field) : [];
}

/** Whether a station gives `Groundwater Level`, and nothing else, as its river name. */
function isGroundwaterStation(station: EAStation): boolean {
  const names = nonRiverNames(station);
  return names.length > 0 && names.every((name) => name === EA_GROUNDWATER_NAME);
}

/**
 * The names under which a station on the tide or the coast is listed, joined with ` / `, or `undefined`
 * for any other station. One such name is enough: beside it `Groundwater Level` changes nothing.
 */
function tideOrCoastNames(station: EAStation): string | undefined {
  const names = nonRiverNames(station);
  return names.some((name) => name !== EA_GROUNDWATER_NAME) ? names.join(' / ') : undefined;
}

/**
 * Whether a station sends a `riverName` that gives no name: an object, a number, or an array with
 * nothing usable. It may be a river gauge, so it must not pass for a tidal one. An absent, `null`
 * or blank name is the Agency's way to say that there is none, and so is a string with no visible
 * character. `Groundwater Level`, `Tide` and the other names of `namesNoRiver` can be read, so they are not among these.
 */
export function hasUnreadableRiverName(station: EAStation): boolean {
  const riverName: unknown = station.riverName;
  if (riverName === undefined || riverName === null || typeof riverName === 'string') return false;
  return stationRiverName(station) === undefined && nonRiverNames(station).length === 0;
}

/**
 * Keep only stations that name a river (`stationRiverName`).
 *
 * This is what makes the claim about **river gauges** true by construction:
 * only these stations are listed, counted or named as river gauges. A level
 * station with no river name can still be shown, in a section of its own
 * that says so (`splitUnnamedStations`), and so is one that the Agency lists under the tide, a sea,
 * a coast or `Groundwater Level` (`namesNoRiver`). A gauge on the tidal part of a named river stays:
 * its block says that the level is tidal (`hasTidalMeasure`). Measured at York (2026-09-02): of 80 stations sent for a
 * 25 km search, 68 carry `riverName` and the same 68 carry `stageScale`;
 * every tidal hit in Wales, Scotland and Northern Ireland carries neither.
 * Sprouston on the Tweed (55.611 N, -2.395, in Scotland) is correctly kept
 * by this filter; Leith is correctly dropped.
 */
export function filterStationsWithRiverName(stations: readonly EAStation[]): EAStation[] {
  return stations.filter((station) => stationRiverName(station) !== undefined);
}

/**
 * The place a station names in its `label`, or `undefined` when it names none.
 *
 * Three live stations publish an array of names (2026-12-23): `L2105` Knaresborough, `0018` Erith
 * and `E85123` Ilfracombe. Those are joined with ` / ` in the order published. Every name, a string
 * label included, is cleaned to one line (G203), without repeats and without the rivers that
 * `stationRiverName` gives, which the heading already holds. A coast is not in the heading, so it stays here.
 */
export function stationPlaceName(station: EAStation): string | undefined {
  const rivers = new Set(riverNames(station));
  const names = publishedNames(station.label).filter((name) => !rivers.has(name));
  return names.length > 0 ? names.join(' / ') : undefined;
}

// ---------------------------------------------------------------------------
// 2. Measure selection
// ---------------------------------------------------------------------------

/** Whether a measure states no unit: the field is absent, `null` or blank, or the Agency's own `'---'`. */
function hasNoStatedUnit(unitName: unknown): boolean {
  if (unitName === undefined || unitName === null || unitName === '---') return true;
  return typeof unitName === 'string' && unitName.trim().length === 0;
}

/** The usable values of a `lat` or `long` field: finite numbers within the limit, or none. */
function positionValues(field: unknown, limitDegrees: number): number[] {
  const values: unknown[] = Array.isArray(field) ? field : [field];
  if (values.length > EA_MAX_POSITION_VALUES) return [];
  return values.filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limitDegrees
  );
}

/**
 * Distance from a point to a station in kilometres, or `undefined` when the station publishes no
 * usable position. Never `NaN`: one `NaN` in the caller's sort puts the whole list out of order.
 *
 * Two live stations publish `lat` and `long` as arrays (2026-12-23): River Nidd at Knaresborough
 * (`L2105`) and East Wilder Brook at Ilfracombe (`E85123`). Each array is sorted on its own, so
 * `lat[i]` with `long[i]` is not a proven position. The result is therefore the smallest distance
 * over every combination: the gauge is then listed as near as it can be, and never lost. The live
 * spread is under 0.4 km.
 */
export function stationDistanceKm(station: EAStation, latitude: number, longitude: number): number | undefined {
  const longitudes = positionValues(station.long, 180);
  let nearest: number | undefined;
  for (const lat of positionValues(station.lat, 90)) {
    for (const long of longitudes) {
      const distance = calculateDistance(latitude, longitude, lat, long);
      // `calculateDistance` is a number for every finite position; a second guard for the sort.
      if (!Number.isFinite(distance)) continue;
      if (nearest === undefined || distance < nearest) nearest = distance;
    }
  }
  return nearest;
}

/**
 * Whether a station publishes a position that cannot be right for this request: none of its
 * positions is both in Great Britain and within `EA_SQUARE_REACH` radii. The Agency placed the
 * station near the point, so "outside the radius" would be a guess from a bad position. A station
 * with no usable position is not one of these: it stays in the search (`selectStationsWithinRadius`).
 */
export function hasImpossiblePosition(
  station: EAStation,
  latitude: number,
  longitude: number,
  radiusKm: number
): boolean {
  const latitudes = positionValues(station.lat, 90);
  const longitudes = positionValues(station.long, 180);
  if (latitudes.length === 0 || longitudes.length === 0) return false;
  const { south, north, west, east } = EA_STATION_EXTENT;
  return !latitudes.some((lat) =>
    longitudes.some(
      (long) =>
        lat >= south && lat <= north && long >= west && long <= east &&
        calculateDistance(latitude, longitude, lat, long) <= EA_SQUARE_REACH * radiusKm
    )
  );
}

/** A station the search keeps, with its distance; `undefined` when it publishes no usable position. */
export interface EAStationInRadius {
  station: EAStation;
  distanceKm: number | undefined;
}

export interface EARadiusSelection {
  /** The stations the search keeps, in the order sent. */
  stations: EAStationInRadius[];
  /** Distance to the nearest **river gauge** that was sent and left out; absent when none was. */
  nearestRiverGaugeOutsideKm?: number;
}

/**
 * The stations inside the search circle, from the unfiltered list the Agency sent (G6).
 *
 * The Agency's `dist` is a square: it also sends stations from the corners, up to 1.4 times the
 * radius away (measured 2026-12-23). A station whose unrounded distance is above the radius is left
 * out. A station with no usable position stays, because the Agency placed it in the square and it
 * may be inside.
 *
 * This says nothing about a gauge the Agency did not send: at 200 km one station just inside the
 * radius was missing, so no text may claim that every gauge inside the radius is listed.
 */
export function selectStationsWithinRadius(
  stations: readonly EAStation[],
  latitude: number,
  longitude: number,
  radiusKm: number
): EARadiusSelection {
  const kept: EAStationInRadius[] = [];
  let nearestRiverGaugeOutsideKm: number | undefined;
  for (const station of stations) {
    const distanceKm = stationDistanceKm(station, latitude, longitude);
    if (distanceKm === undefined || distanceKm <= radiusKm) {
      kept.push({ station, distanceKm });
    } else if (
      filterStationsWithRiverName([station]).length > 0 &&
      (nearestRiverGaugeOutsideKm === undefined || distanceKm < nearestRiverGaugeOutsideKm)
    ) {
      nearestRiverGaugeOutsideKm = distanceKm;
    }
  }
  return nearestRiverGaugeOutsideKm === undefined
    ? { stations: kept }
    : { stations: kept, nearestRiverGaugeOutsideKm };
}

/** Counts over the stations with no river name that `summarizeUnnamedStations` was given: those that are not listed. */
export interface EAUnnamedStations {
  total: number;
  /** How many of them have a tidal measure. */
  tidal: number;
  /** The nearest one with no tidal measure; absent when each has one. */
  nearestOther?: { name: string; distanceKm: number | undefined; groundwater?: true };
}

/** Whether a qualifier marks a tidal measure. One rule for a station and for the measure that is shown. */
export function isTidalQualifier(qualifier: unknown): boolean {
  return typeof qualifier === 'string' && /tidal/i.test(qualifier);
}

/**
 * Whether a station has a tidal measure. This, and not a missing river name, makes a station tidal:
 * of 1,067 live stations with no river name, 142 have one (2026-12-24). The River Wey at Unstead
 * Sluice has none. Neither does the river name `Tide` prove one: Totnes has only a `Stage`.
 *
 * It also decides two things for a river gauge (47 have one, 2026-12-26): its block says that the
 * level can move with the tide, and its level is never set beside a typical range, a `Stage` included.
 * For a station with no river name it decides which level is shown: the tidal one alone.
 */
export function hasTidalMeasure(station: EAStation): boolean {
  return normalizeMeasures(station.measures).some(({ qualifier }) => isTidalQualifier(qualifier));
}

/** What a station calls itself, on one line (G203), or its identifier when it publishes no name. */
export function stationOwnName(station: EAStation): string {
  const names = publishedNames(station.label);
  if (names.length > 0) return names.join(' / ');
  const id = singleLineText(station.notation) ?? singleLineText(station.stationReference);
  return id === undefined ? 'a station with no name' : `a station with no name (${id})`;
}

/** Order by distance, nearest first and no position last. The sort is stable, so ties stay in the order sent. */
function nearestFirst(a: EAStationInRadius, b: EAStationInRadius): number {
  const [first, second] = [a.distanceKm ?? Infinity, b.distanceKm ?? Infinity];
  return first === second ? 0 : first - second;
}

/**
 * Count the stations of a selection that name no river, and find the nearest one that is not tidal.
 * It speaks only for the stations it is given: the caller leaves out those on the tide or the coast
 * (`splitUnnamedStations`), so an answer must not say "none" or "all" of the whole area from these counts.
 */
export function summarizeUnnamedStations(stations: readonly EAStationInRadius[]): EAUnnamedStations {
  const unnamed = stations.filter(({ station }) => stationRiverName(station) === undefined);
  const others = unnamed.filter(({ station }) => !hasTidalMeasure(station));
  const [nearest] = [...others].sort(nearestFirst);
  const counts = { total: unnamed.length, tidal: unnamed.length - others.length };
  return nearest === undefined
    ? counts
    : {
        ...counts,
        nearestOther: {
          name: stationOwnName(nearest.station),
          distanceKm: nearest.distanceKm,
          ...(isGroundwaterStation(nearest.station) ? { groundwater: true as const } : {})
        }
      };
}

/** A station with no river name, and the level it reports. Never a river level: the water is not known. */
export interface EAUnnamedLevel extends EAStationInRadius {
  selected: EASelectedMeasure;
  /** Whether a reading that would come first is left out (`hasUnusableFirstReading`), among the allowed measures. */
  unusableFirst: boolean;
  /**
   * The names under which the Agency lists a station on the tide or the coast (`Tide`, `Suffolk Coast`);
   * absent for every other station. This, and never the qualifier, says which kind a level is.
   */
  listedUnder?: string;
}

/** A station on the tide or the coast with no level to show. */
export interface EATideOrCoastWithoutLevel extends EAStationInRadius {
  /** Whether the Agency sent a reading that is not old and cannot be right: that is never "not reported" (G4). */
  unusableReading: boolean;
}

/**
 * Split the stations with no river name into those with a level to show and those without.
 *
 * Takes the whole radius selection and leaves the named stations out itself. A station is listed
 * when it has a current `Stage` or `Downstream Stage` reading in metres, and no measure that says it
 * measures other water (groundwater, reservoir, sump). With a tidal measure it is listed for its
 * `Tidal Level` reading alone, never for a `Stage`. The label never decides, so a listed
 * station can still be at a pumping station, a borehole, a reservoir or the coast: a render must say that the
 * water is not known. A record that is the difference between two gauges (`DIFF_`) has no level to show. A station with the river name `Groundwater Level` is listed for its `Groundwater`
 * reading alone, and a render says what that is. A station whose river name cannot be read may be a river gauge and is not listed.
 *
 * A station on the tide or the coast (`Tide`, a sea, a coast) is listed for the reading that a river
 * gauge would show, whatever its qualifier, and `listedUnder` names the kind. Without one it is in
 * `tideOrCoastWithoutLevel` and never in `notListed`, so that an answer can name each one.
 *
 * `listed` and `tideOrCoastWithoutLevel` are sorted nearest first, a station with no position last, ties
 * in the order sent. `notListed` keeps the order sent. The three together hold every station of the
 * selection that names no river.
 */
export function splitUnnamedStations(
  stations: readonly EAStationInRadius[],
  readings: ReadonlyMap<string, EAJoinedReading>,
  now: Date = new Date()
): { listed: EAUnnamedLevel[]; notListed: EAStationInRadius[]; tideOrCoastWithoutLevel: EATideOrCoastWithoutLevel[] } {
  const listed: EAUnnamedLevel[] = [];
  const notListed: EAStationInRadius[] = [];
  const tideOrCoastWithoutLevel: EATideOrCoastWithoutLevel[] = [];
  for (const entry of stations) {
    if (stationRiverName(entry.station) !== undefined) continue;
    const listedUnder = tideOrCoastNames(entry.station);
    const allowed = listedUnder === undefined ? unnamedLevelMeasures(entry.station) : entry.station;
    const selected = selectStageMeasure(allowed, readings, now);
    if (selected !== null) {
      const unusableFirst = hasUnusableFirstReading(allowed, readings, now);
      listed.push({ ...entry, selected, unusableFirst, ...(listedUnder === undefined ? {} : { listedUnder }) });
    } else if (listedUnder === undefined) {
      notListed.push(entry);
    } else {
      tideOrCoastWithoutLevel.push({ ...entry, unusableReading: hasUnusableFirstReading(allowed, readings, now) });
    }
  }
  listed.sort(nearestFirst);
  tideOrCoastWithoutLevel.sort(nearestFirst);
  return { listed, notListed, tideOrCoastWithoutLevel };
}

/**
 * A station with no river name, reduced to the measures whose level may be shown for it; none when no
 * level may be. Not for a station on the tide or the coast: there every measure takes part.
 * A tidal measure with another qualifier than `Tidal Level` still keeps a `Stage` out, and is not shown itself.
 */
function unnamedLevelMeasures(station: EAStation): EAStation {
  const measures = normalizeMeasures(station.measures);
  if (isGroundwaterStation(station)) {
    return {
      ...station,
      measures: measures.filter(
        ({ qualifier, unitName }) => qualifier === EA_GROUNDWATER_QUALIFIER && EA_UNNAMED_LEVEL_UNITS.has(unitName)
      )
    };
  }
  const refused =
    hasUnreadableRiverName(station) ||
    measures.some(({ qualifier }) => EA_UNNAMED_REFUSED_QUALIFIERS.has(qualifier));
  const tidal = hasTidalMeasure(station);
  const allowed = refused
    ? []
    : measures.filter(
        ({ qualifier, unitName }) =>
          (tidal ? qualifier === EA_TIDAL_LEVEL_QUALIFIER : EA_STAGE_QUALIFIERS.has(qualifier)) &&
          EA_UNNAMED_LEVEL_UNITS.has(unitName)
      );
  return { ...station, measures: allowed };
}

/**
 * One latest level reading, joined to a station's measure. Structurally
 * identical to `EnvironmentAgencyService`'s `EALatestReading` — see the file
 * header for why this module declares its own copy instead of importing it.
 */
export interface EAJoinedReading {
  /** ISO 8601 observation time, as published. */
  dateTime: string;
  /** Level in the measure's own `unitName`. */
  value: number;
}

/**
 * The measure `selectStageMeasure` chose, with everything a caller needs to
 * render and to band it.
 */
export interface EASelectedMeasure {
  /** The measure's own `@id` — the join key into a readings map, and the cache/debug identifier. */
  measureId?: string;
  /** As published: `'Stage'`, `'Downstream Stage'`, etc. `bandRiverLevel` only bands `'Stage'`. */
  qualifier?: string;
  /** As published: `'m'`, `'mAOD'`, `'mASD'`, or the placeholder `'---'`. */
  unitName?: string;
  /** The reading, always read as metres. `unitName` gives the zero point, which `m` and `'---'` leave unstated. */
  value: number;
  /** ISO 8601 observation time, as published. */
  dateTime: string;
  /**
   * Observation age in whole minutes, at the `now` `selectStageMeasure` was given. `null` when it is not
   * known, because the published time is more than `EA_CLOCK_SKEW_MINUTES` ahead: never render that as current.
   */
  ageMinutes: number | null;
}

/**
 * Normalise `measures`, which is a single object on some stations and an array on others.
 * An array member that is not an object is dropped, so one bad member costs only itself.
 */
function normalizeMeasures(measures: EAMeasure | EAMeasure[] | undefined): EAMeasure[] {
  if (measures === undefined || measures === null) {
    return [];
  }
  if (!Array.isArray(measures)) {
    return [measures];
  }
  return measures.filter((measure: unknown) => typeof measure === 'object' && measure !== null);
}

interface ResolvedMeasureReading {
  value: number;
  dateTime: string;
}

/**
 * Resolve one measure's reading, from whichever of the two live shapes it
 * carries: an inline `EAReading` object (only present via the
 * `?_view=full` station-detail endpoint), or a lookup into the separately
 * fetched national bulk-readings map by the measure's own `@id` (the shape
 * every station-*list* measure requires, since that endpoint carries no
 * `latestReading` at all).
 *
 * An inline object, when present, is treated as authoritative for this
 * measure and is not cross-checked against the map — a caller build a raw
 * detail-endpoint response deliberately wants that fetch's own number. An
 * inline object missing a usable `value`/`dateTime`, or a bare URL string,
 * yields no reading rather than falling back to the map or fabricating one.
 */
function resolveMeasureReading(
  measure: EAMeasure,
  readings: ReadonlyMap<string, EAJoinedReading>
): ResolvedMeasureReading | null {
  const inline = measure.latestReading;

  if (typeof inline === 'object' && inline !== null) {
    // Guard on `!= null`, not `!== undefined`: JSON `null` survives the
    // stricter check and then coerces to 0 in arithmetic, which here would
    // be a fabricated river level of zero.
    if (inline.value != null && typeof inline.value === 'number' && Number.isFinite(inline.value) && typeof inline.dateTime === 'string') {
      return { value: inline.value, dateTime: inline.dateTime };
    }
    return null;
  }

  // `inline` is either `undefined` or a URL string here — neither carries a
  // value, so the join is the only remaining path.
  const id = measure['@id'];
  if (typeof id !== 'string') {
    return null;
  }

  const joined = readings.get(id);
  if (joined === undefined) {
    return null;
  }
  // A `NaN` passes: the service joins it for a value that was sent and is not a number, and
  // `isPossibleLevel` refuses it, so the gauge reads "not shown" and never "not reported".
  if (joined.value == null || typeof joined.value !== 'number' || typeof joined.dateTime !== 'string') {
    return null;
  }
  return { value: joined.value, dateTime: joined.dateTime };
}

/** Sort rank for a measure's `unitName`: lower is more preferred. Unknown units rank worst. */
function unitRank(unitName: string | undefined): number {
  if (unitName === undefined) {
    return EA_UNIT_PREFERENCE_ORDER.length;
  }
  const index = EA_UNIT_PREFERENCE_ORDER.indexOf(unitName);
  return index === -1 ? EA_UNIT_PREFERENCE_ORDER.length : index;
}

/** One measure with a reading that is not old, as `rankReadings` puts it in order. */
interface RankedReading extends ResolvedMeasureReading {
  measure: EAMeasure;
  /** The moment the time names, or `-Infinity` when it names none: the last tie-break, newest first. */
  observedMs: number;
  /** Unrounded, never below 0; `null` when the time names no moment, or one too far ahead to be current. */
  ageMinutes: number | null;
  usable: boolean;
}

/** Whether a unit is one whose number is read as metres; any other published unit is not a level in metres. */
function isLevelUnit(unitName: unknown): boolean {
  return hasNoStatedUnit(unitName) || (typeof unitName === 'string' && EA_UNIT_PREFERENCE_ORDER.includes(unitName));
}

/** Whether a value, in metres as published, can be a level. `NaN` (sent, and not a number) cannot. */
function isPossibleLevel(value: number): boolean {
  return Math.abs(value) <= EA_MAX_LEVEL_METERS && value !== EA_LOGGER_FLOOR_VALUE;
}

/**
 * Whether the station's own zero was probably taken off a level twice: the level is relative to that
 * zero (`mASD`), the zero is over 1 m above Ordnance Datum, and the level is below minus half of it.
 * Three gauges are like that (2026-12-24), at -1.00, -0.99 and -0.79 of the offset; the next lowest
 * of the 229 levels with such an offset is at -0.004. A level in another unit is never judged, and
 * neither is a tidal or groundwater one: there a level far below the station's zero can be real.
 */
function hasOffsetTakenTwice(value: number, { qualifier, unitName }: EAMeasure, datumOffset: unknown): boolean {
  return EA_STAGE_QUALIFIERS.has(qualifier) && unitName === 'mASD' && typeof datumOffset === 'number' && datumOffset > 1 && value < -datumOffset / 2;
}

/**
 * Every reading of a station that is not old, best first, each marked usable or not.
 *
 * A reading that names a moment past `EA_STAGE_STALE_CUTOFF_MINUTES` is old and nothing else, whatever
 * its value or unit. A reading that names no moment is not old: its time cannot be right, so it is
 * unusable. The time is read with `capInstantMs`, because `new Date` reads 31 November as 1 December
 * and a time with no zone in the zone of the server (G162, G272).
 *
 * A record that is the difference between two gauges has none: its number is no level. The check is here, so
 * that it holds for every kind of station, a river gauge and one on the tide or the coast included.
 */
function rankReadings(
  station: EAStation,
  readings: ReadonlyMap<string, EAJoinedReading>,
  now: Date
): RankedReading[] {
  if (isDifferenceRecord(station)) {
    return [];
  }
  const ranked: RankedReading[] = [];
  for (const measure of normalizeMeasures(station.measures)) {
    const resolved = resolveMeasureReading(measure, readings);
    if (resolved === null) {
      continue;
    }
    const observedMs = capInstantMs(resolved.dateTime);
    const age = observedMs === undefined ? undefined : (now.getTime() - observedMs) / 60000;
    if (age !== undefined && age > EA_STAGE_STALE_CUTOFF_MINUTES) {
      continue;
    }
    ranked.push({
      ...resolved,
      measure,
      observedMs: observedMs ?? -Infinity,
      ageMinutes: age === undefined || age < -EA_CLOCK_SKEW_MINUTES ? null : Math.max(0, age),
      usable:
        age !== undefined &&
        age >= -EA_MAX_AHEAD_MINUTES &&
        isPossibleLevel(resolved.value) &&
        !hasOffsetTakenTwice(resolved.value, measure, station.datumOffset) &&
        isLevelUnit(measure.unitName)
    });
  }

  const stageRank = (measure: EAMeasure) => (measure.qualifier === 'Stage' ? 0 : 1);
  return ranked.sort(
    (a, b) =>
      stageRank(a.measure) - stageRank(b.measure) ||
      unitRank(a.measure.unitName) - unitRank(b.measure.unitName) ||
      Number(a.ageMinutes === null) - Number(b.ageMinutes === null) ||
      (a.observedMs === b.observedMs ? 0 : b.observedMs - a.observedMs)
  );
}

/**
 * Choose the one measure that answers "what is the current level at this
 * station" — or `null` when nothing qualifies.
 *
 * **Order matters, and the obvious order is wrong.** This filters to
 * measures that actually resolve to a fresh-enough, usable reading **first**,
 * and only *then* applies preference. Applying the unit preference first would
 * drop 31% of British river gauges: of 68 York-area river stations
 * (2026-09-02), 21 publish a live Stage reading only in `mAOD`, not `m`, and
 * the worked case is station L2011 (Nun Appleton, River Wharfe), which
 * publishes three Stage measures — `'---'`, `'m'` and `'mAOD'` — and only the
 * `mAOD` one has a reading. A preference applied before the has-a-reading
 * filter would pick the `m` measure and render no level for a gauge
 * reporting normally.
 *
 * Selection, in order:
 * 1. Discard every measure with no reading (inline or joined — see
 *    `resolveMeasureReading`) or whose reading is older than
 *    `EA_STAGE_STALE_CUTOFF_MINUTES`.
 * 2. Discard every unusable reading: a time that names no moment or one more
 *    than `EA_MAX_AHEAD_MINUTES` ahead, a value that cannot be a level, or a
 *    published unit that is not metres. `hasUnusableFirstReading` says whether
 *    the caller must state it.
 * 3. Prefer `qualifier === 'Stage'`.
 * 4. Then prefer by `unitName`, via `EA_UNIT_PREFERENCE_ORDER`.
 * 5. Then prefer a known age, and then the freshest `dateTime`.
 *
 * Steps 4-5 are deterministic tie-breaks that make the selection total and
 * reproducible; live data never actually needs them to choose (no station
 * observed publishes two readable Stage measures at once).
 *
 * @param station A station that names a river, or one that `splitUnnamedStations` reduced to the
 *   measures it allows.
 * @param readings The national bulk latest-readings map, keyed by measure `@id`.
 * @param now Injectable clock, for deterministic tests.
 */
export function selectStageMeasure(
  station: EAStation,
  readings: ReadonlyMap<string, EAJoinedReading>,
  now: Date = new Date()
): EASelectedMeasure | null {
  const best = rankReadings(station, readings, now).find(({ usable }) => usable);
  if (best === undefined) {
    return null;
  }
  return {
    measureId: best.measure['@id'],
    qualifier: best.measure.qualifier,
    unitName: best.measure.unitName,
    value: best.value,
    dateTime: best.dateTime,
    ageMinutes: best.ageMinutes === null ? null : Math.round(best.ageMinutes)
  };
}

/**
 * Whether the reading that comes first for a station is unusable, so that `selectStageMeasure` passed
 * over it. The answer must then say so: it is never "not reported" (G4). An unusable reading further
 * down the order, such as a battery voltage beside a good level, is not stated.
 */
export function hasUnusableFirstReading(
  station: EAStation,
  readings: ReadonlyMap<string, EAJoinedReading>,
  now: Date = new Date()
): boolean {
  const [first] = rankReadings(station, readings, now);
  return first !== undefined && !first.usable;
}

// ---------------------------------------------------------------------------
// 3. stageScale narrowing
// ---------------------------------------------------------------------------

/**
 * A station's published typical range, reduced to finite numbers only.
 * Structurally identical to `EnvironmentAgencyService`'s
 * `EAStationThresholds` — see the file header for why this module declares
 * its own copy instead of importing it.
 */
export interface EARiverThresholds {
  /** Datum the stage is measured against, metres. Metadata only — never apply this to a reading; see `bandRiverLevel`. */
  datum?: number;
  /** Top of the gauge's published typical range, metres. */
  typicalRangeHigh?: number;
  /** Bottom of the gauge's published typical range, metres. */
  typicalRangeLow?: number;
  /** Top of the gauge's published scale, metres. */
  scaleMax?: number;
  /**
   * The highest level on record at the station's `Stage` measure: a past extreme with its own date, never a current
   * reading. Absent when the Agency's own numbers contradict it (`readHighestOnRecord`).
   */
  highestOnRecord?: EAHighestOnRecord;
}

/** The highest level on record at a gauge. */
export interface EAHighestOnRecord {
  /** Metres, on the scale of the station's `Stage` measure. */
  value: number;
  /** The calendar date as published, `YYYY-MM-DD`. */
  date: string;
  /** The year the gauge opened, only when it opened on or before `date`. */
  openedYear?: number;
  /** The Agency's recent high, only when it is above the record and of a later date: the record was not updated yet. */
  laterHigher?: { value: number; date: string };
}

/**
 * Narrow a raw `stageScale` field to its usable range, or `null`.
 *
 * `stageScale` is `string | EAStageScale` on the wire: a URL string on the
 * station-list endpoint, an inlined object only via `?_view=full`. A string
 * is not a range and must not throw — this returns `null` for it rather than
 * attempting to read through it. `EnvironmentAgencyService.getStationDetail`
 * already performs this narrowing for its own return value
 * (`EAStationThresholds | null`); this function exists so a caller holding a
 * raw `EAStation.stageScale` (e.g. from a station fetched directly rather
 * than through that method) can narrow it the same way, and so a caller can
 * pass either shape into `bandRiverLevel`.
 *
 * Returns `null` when neither `typicalRangeHigh` nor `typicalRangeLow` is a
 * finite number — a range with neither bound is not a usable range.
 */
export function narrowStageScale(stageScale: string | EAStageScale | null | undefined): EARiverThresholds | null {
  if (typeof stageScale !== 'object' || stageScale === null) {
    return null;
  }

  const thresholds: EARiverThresholds = {
    datum: finiteOrUndefined(stageScale.datum),
    typicalRangeHigh: finiteOrUndefined(stageScale.typicalRangeHigh),
    typicalRangeLow: finiteOrUndefined(stageScale.typicalRangeLow),
    scaleMax: finiteOrUndefined(stageScale.scaleMax)
  };

  if (thresholds.typicalRangeHigh === undefined && thresholds.typicalRangeLow === undefined) {
    return null;
  }
  return thresholds;
}

/**
 * A record more than this many times the top of the gauge's own scale is taken as a fault. A limit of this
 * project: it takes away one gauge of 475 (Medbourne Brook, 11.5 m on a scale to 6 m, 2026-12-27).
 */
export const EA_RECORD_MAX_SCALE_RATIO = 1.5;

/** The calendar date at the start of a published time, or `undefined`. No time zone is applied. */
function publishedDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(T|$)/.test(value)) {
    return undefined;
  }
  const date = value.slice(0, 10);
  return isCalendarDate(date) ? date : undefined;
}

/**
 * The highest level on record of a raw station detail, or `undefined` when there is none that can be trusted.
 *
 * Read from `stageScale` alone: `downstageScale` has another zero. The Agency's own numbers contradict some records,
 * so there is none when: the value is not a number or the date does not exist; the station has no top of the typical
 * range, so the record cannot be checked; `highestRecent` is higher and not of a later date; or the record is far above
 * the gauge's own scale. Whether it is above the typical range, and whether its date has come, is decided in
 * `highestOnRecordLine`.
 *
 * A higher `highestRecent` of a later date can be a flood that the record does not have yet, so it is kept beside the
 * record (`laterHigher`), under the same limit of the scale. On 2026-12-27 a recent high was above the record at 30 of
 * 2,441 stations. At 24 it was not later, and some of those are plain faults (18.3 m on a scale to 5 m).
 *
 * `openedYear` is there only for a gauge that opened on or before the date of the record. At 13 of 498 gauges
 * (2026-12-27) it opened later, and then the year says nothing about the start of the record.
 */
export function readHighestOnRecord(station: EAStation): EAHighestOnRecord | undefined {
  const { stageScale } = station;
  if (typeof stageScale !== 'object' || stageScale === null) {
    return undefined;
  }
  // Each of the two can be a URL string instead of an object (G4).
  const record: unknown = stageScale.maxOnRecord;
  if (typeof record !== 'object' || record === null) {
    return undefined;
  }
  const { value: rawValue, dateTime } = record as { value?: unknown; dateTime?: unknown };
  const value = finiteOrUndefined(rawValue);
  const date = publishedDate(dateTime);
  if (value === undefined || date === undefined || finiteOrUndefined(stageScale.typicalRangeHigh) === undefined) {
    return undefined;
  }
  const recent: unknown = stageScale.highestRecent;
  const { value: rawRecent, dateTime: recentTime } = (typeof recent === 'object' && recent !== null ? recent : {}) as {
    value?: unknown;
    dateTime?: unknown;
  };
  const recentValue = finiteOrUndefined(rawRecent);
  const higher = recentValue !== undefined && recentValue > value ? recentValue : undefined;
  const higherDate = higher === undefined ? undefined : publishedDate(recentTime);
  if (higher !== undefined && (higherDate === undefined || higherDate <= date)) {
    return undefined;
  }
  const scaleMax = finiteOrUndefined(stageScale.scaleMax);
  if (scaleMax !== undefined && scaleMax > 0 && (higher ?? value) > EA_RECORD_MAX_SCALE_RATIO * scaleMax) {
    return undefined;
  }
  const opened = publishedDate(station.dateOpened);
  return {
    value,
    date,
    ...(opened !== undefined && opened <= date ? { openedYear: Number(opened.slice(0, 4)) } : {}),
    ...(higher !== undefined && higherDate !== undefined ? { laterHigher: { value: higher, date: higherDate } } : {})
  };
}

/** A finite number, or `undefined`. JSON `null` survives `!== undefined` and then coerces to 0 in arithmetic. */
function finiteOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

// ---------------------------------------------------------------------------
// 4. Level banding
// ---------------------------------------------------------------------------

/** A plain position report against a station's published typical range. Never a flood category — see `bandRiverLevel`. */
export interface RiverLevelBand {
  position: 'below' | 'within' | 'above';
  /** Human-readable phrase, e.g. `"within the published typical range"`. */
  description: string;
}

/**
 * Band a selected measure's reading against its station's published typical
 * range — a plain position report ("below" / "within" / "above the published
 * typical range"), **never a flood category**. `typicalRangeHigh` is not a
 * flood threshold, and the EA publishes no action/minor/moderate/major
 * equivalent on this API; word any rendering of this result accordingly.
 *
 * **Refuses (returns `null`) when the measure is not a `'Stage'` measure.**
 * `stageScale` belongs to a station's `Stage` measure specifically. Banding
 * any other measure against it is wrong even though the units match:
 * observed live on station L2402, the `'Downstream Stage'` measure reads
 * 2.613 mAOD against that station's `typicalRangeHigh` of 2.247 — comparing
 * the two renders a false "above typical range" on a river-safety surface.
 * Also refuses when `thresholds` is absent or carries neither bound.
 *
 * **Never applies `thresholds.datum` to the reading.** The published range is
 * in the same units as the station's own live Stage measure, so the reading
 * and the range are directly comparable with no conversion. Falsified live
 * on station L2011: reading 2.019 mAOD against `typicalRangeLow: 2` and
 * `minOnRecord: 1.54`, `datum: 0.868` — subtracting the datum from the
 * reading gives 1.151, which is below the station's own all-time minimum and
 * therefore impossible. `datum` is metadata only.
 *
 * **Bands in display space — all three numbers, not just the reading.** The
 * reading *and* both range bounds are put through `formatStageLevel` with the
 * caller's own `prefs` before they are compared, so the band is decided on
 * exactly the numbers the reader sees. Rounding the reading alone is not
 * enough here, because the renderer prints the typical range too: at
 * imperial preferences a reading of 2.2475 m and a `typicalRangeHigh` of
 * 2.247 m both display as `7.37 ft`, and banding on the raw metric pair
 * would print "above the published typical range" directly underneath two
 * identical numbers. Converting first and rounding both sides makes that
 * contradiction unrepresentable rather than unlikely.
 *
 * Rounding happens inside this function, per the `marine.ts` convention,
 * since more than one call site shares it.
 *
 * The caller **must** pass the same `prefs` it renders with. A band computed
 * under one unit system and printed under another reintroduces exactly the
 * seam this function closes.
 */
export function bandRiverLevel(
  measure: EASelectedMeasure,
  thresholds: EARiverThresholds | null | undefined,
  prefs: UnitPreferences
): RiverLevelBand | null {
  if (measure.qualifier !== 'Stage') {
    return null;
  }
  if (thresholds === null || thresholds === undefined) {
    return null;
  }

  const { typicalRangeLow, typicalRangeHigh } = thresholds;
  if (typicalRangeLow === undefined && typicalRangeHigh === undefined) {
    return null;
  }

  // Display space: convert and round the reading and both bounds identically,
  // through the same helper the renderer uses to print them.
  const shown = formatStageLevel(measure.value, prefs).value;
  const low =
    typicalRangeLow === undefined ? undefined : formatStageLevel(typicalRangeLow, prefs).value;
  const high =
    typicalRangeHigh === undefined ? undefined : formatStageLevel(typicalRangeHigh, prefs).value;

  if (low !== undefined && shown < low) {
    return { position: 'below', description: 'below the published typical range' };
  }
  if (high !== undefined && shown > high) {
    return { position: 'above', description: 'above the published typical range' };
  }
  return { position: 'within', description: 'within the published typical range' };
}

/**
 * The line with the highest level on record, or `''`. Ends with a line break.
 *
 * The caller prints it only below a level that was compared with the typical range, so it never stands beside a
 * level on another scale. Both comparisons are made on the displayed numbers, in the unit of the caller (G36): no
 * line when the record is not above the top of the range, and another ending when the level is at or above the record.
 * That ending does not call the level a record, because the published record can be out of date. It names the number
 * when a later and higher level stands between, so that "this record" cannot be read as that level.
 *
 * A record or a later high with a date after `today` (`YYYY-MM-DD` in Great Britain) is a fault: no line. A later high
 * of more than a year ago takes the line away too: a record that was not corrected in that time contradicts it. On
 * 2026-12-27 all six in the national data were 12 to 14 years old, one of them 6.59 m over a range to 1.65 m.
 */
export function highestOnRecordLine(
  selected: EASelectedMeasure,
  thresholds: EARiverThresholds,
  prefs: UnitPreferences,
  today: string
): string {
  const { highestOnRecord, typicalRangeHigh } = thresholds;
  if (highestOnRecord === undefined || typicalRangeHigh === undefined) {
    return '';
  }
  const record = formatStageLevel(highestOnRecord.value, prefs);
  if (record.value <= formatStageLevel(typicalRangeHigh, prefs).value) {
    return '';
  }
  const { date, openedYear, laterHigher } = highestOnRecord;
  const yearAgo = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
  if (date > today || (laterHigher !== undefined && (laterHigher.date > today || laterHigher.date < yearAgo))) {
    return '';
  }
  const start = openedYear === undefined ? 'start of the record not stated' : `gauge opened in ${openedYear}`;
  const later = laterHigher === undefined ? undefined : formatStageLevel(laterHigher.value, prefs);
  const newer =
    laterHigher !== undefined && later !== undefined && later.value > record.value
      ? ` The Agency also has a later and higher level: ${later.formatted} on ${longDate(laterHigher.date)}.`
      : '';
  const ending =
    formatStageLevel(selected.value, prefs).value >= record.value
      ? `The level above is at or above ${newer === '' ? 'this record' : `the record of ${record.formatted}`}, which may not be up to date`
      : 'A past high and not a flood level: flooding can start well below it';
  return `- **Highest on record:** ${record.formatted} on ${longDate(date)} (${start}).${newer} ${ending}\n`;
}

// ---------------------------------------------------------------------------
// 5. Metres/feet formatting
// ---------------------------------------------------------------------------

/** A formatted EA stage/level value, at `EA_STAGE_DISPLAY_DECIMALS`. */
export interface FormattedStageValue {
  /** The numeric value, in `unitLabel`, rounded to `EA_STAGE_DISPLAY_DECIMALS`. */
  value: number;
  /** `'ft'` for `prefs.distance === 'mi'`, `'m'` for `prefs.distance === 'km'`. */
  unitLabel: 'ft' | 'm';
  /** Pre-formatted, e.g. `"0.56 m"` / `"1.84 ft"`. */
  formatted: string;
}

/**
 * Format an EA level reading to two decimal places, keyed on
 * `prefs.distance`.
 *
 * Deliberately a **local** formatter rather than reusing
 * `formatElevationFromM` (`src/utils/unitFormat.ts`), which rounds to whole
 * units — correct for elevation, wrong for a river stage where 0.56 m
 * against a 1.2 m typical range is the whole signal and whole-metre rounding
 * would erase it. Not added to `unitFormat.ts` itself, to avoid putting that
 * file's five existing `formatElevationFromM` call sites at risk for no
 * gain; this also matches `riverConditionsHandler.ts`, which already keeps
 * its own local formatters (`dischargeInPrefUnit`/`dischargeUnitLabel`)
 * rather than importing from `unitFormat.ts`.
 *
 * `valueMeters` is always metres regardless of the source measure's
 * `unitName` — `'m'`, `'mAOD'` and `'mASD'` are all metres and differ only in
 * the zero point (not stated, Ordnance Datum, the gauge's own datum), so
 * `metersToFeet` applies correctly to any of the three; `'---'` states no unit
 * and is read as metres. `unitName` is not an input to this function; carry it
 * separately (`EASelectedMeasure.unitName`) so the caller can label what the
 * number represents.
 */
export function formatStageLevel(valueMeters: number, prefs: UnitPreferences): FormattedStageValue {
  if (prefs.distance === 'km') {
    const value = displayValue(valueMeters, EA_STAGE_DISPLAY_DECIMALS);
    return { value, unitLabel: 'm', formatted: `${value.toFixed(EA_STAGE_DISPLAY_DECIMALS)} m` };
  }

  const value = displayValue(metersToFeet(valueMeters), EA_STAGE_DISPLAY_DECIMALS);
  return { value, unitLabel: 'ft', formatted: `${value.toFixed(EA_STAGE_DISPLAY_DECIMALS)} ft` };
}
