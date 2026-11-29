/**
 * The observed-water section of `get_marine_conditions`: tide predictions, the current water level
 * and the nearest buoy observation (NOAA CO-OPS and NDBC).
 *
 * Stated garnish (`.devdocs/plan-marine-tides-buoys.md` §2, impl plan GD1-GD3, GD8):
 * - `fetchObservedWaterData` never rejects. Each part runs in its own `try/catch` and resolves to a
 *   typed outcome, so a handler that abandons the promise (the Open-Meteo call threw) leaves no
 *   unhandled rejection. No retry: the services make one request each.
 * - `none-nearby` is a claim and needs a successfully read, untrimmed index. An index failure or a
 *   trimmed index or row set is `failed`, hit or no hit: a station in a retained prefix may not be
 *   the nearest (G8, G47, G53).
 * - The coverage line renders only when all three parts are `none-nearby`.
 * - The render needs the handler's timezone, so it runs after the report exists
 *   (`appendObservedSection`).
 *
 * Logs name the part only: no coordinate, no station id.
 */

import type { CoopsService } from '../services/coops.js';
import type { NdbcService } from '../services/ndbc.js';
import { logger } from '../utils/logger.js';
import {
  TIDE_CAP_KM,
  datumForStation,
  formatNoRecentReadingBlock,
  formatObservedSection,
  formatPartFailureBlock,
  formatTideLines,
  formatWaterLevelLines,
  nearestWithin,
  type CoopsDatum,
  type CoopsStationRow,
  type NearestStation,
  type ObservedPart,
  type TidePrediction,
  type WaterLevelReading,
} from '../utils/tides.js';
import { formatBuoyLines, selectNearestBuoy, type NearestBuoy } from '../utils/buoyObs.js';

/** The CO-OPS methods the section calls. */
export type ObservedCoopsSource = Pick<
  CoopsService,
  'getTideStations' | 'getWaterLevelStations' | 'getTidePredictions' | 'getLatestWaterLevel'
>;
/** The NDBC method the section calls. */
export type ObservedNdbcSource = Pick<NdbcService, 'getLatestObservations'>;

/** Outcomes every part can have. `failed` covers a fetch failure, a throttle, an unusable body and a trimmed set. */
type CommonOutcome =
  | { kind: 'none-nearby' }
  | { kind: 'failed' };

export type TideOutcome =
  | CommonOutcome
  | { kind: 'shown'; near: NearestStation; predictions: TidePrediction[] }
  | { kind: 'no-data'; station: CoopsStationRow }
  | { kind: 'datum-unavailable' };

export type WaterLevelOutcome =
  | CommonOutcome
  | { kind: 'shown'; near: NearestStation; readings: WaterLevelReading[]; datum: CoopsDatum }
  | { kind: 'no-data'; station: CoopsStationRow }
  | { kind: 'datum-unavailable' };

export type BuoyOutcome =
  | CommonOutcome
  | { kind: 'shown'; near: NearestBuoy };

export interface ObservedWaterData {
  /** The instant every part was judged against (window, staleness). */
  nowMs: number;
  tide: TideOutcome;
  waterLevel: WaterLevelOutcome;
  buoy: BuoyOutcome;
}

const FAILED = { kind: 'failed' } as const;
const NONE_NEARBY = { kind: 'none-nearby' } as const;

function logPartFailure(part: ObservedPart): void {
  logger.warn('Observed water section part failed', { part, securityEvent: false });
}

async function fetchTide(
  lat: number,
  lon: number,
  coops: ObservedCoopsSource,
  nowMs: number
): Promise<TideOutcome> {
  try {
    const index = await coops.getTideStations();
    if (index.trimmed) {
      logPartFailure('tide');
      return FAILED;
    }
    const near = nearestWithin(index.stations, lat, lon, TIDE_CAP_KM);
    if (near === null) return NONE_NEARBY;
    const outcome = await coops.getTidePredictions(near.station.id, nowMs);
    if (outcome.kind === 'data' && outcome.product === 'predictions') {
      return { kind: 'shown', near, predictions: outcome.predictions };
    }
    if (outcome.kind === 'no-data') return { kind: 'no-data', station: near.station };
    if (outcome.kind === 'datum-unavailable') return { kind: 'datum-unavailable' };
    // A water-level body on a predictions call is not an answer to the question asked.
    logPartFailure('tide');
    return FAILED;
  } catch {
    logPartFailure('tide');
    return FAILED;
  }
}

async function fetchWaterLevel(
  lat: number,
  lon: number,
  coops: ObservedCoopsSource
): Promise<WaterLevelOutcome> {
  try {
    const index = await coops.getWaterLevelStations();
    if (index.trimmed) {
      logPartFailure('waterLevel');
      return FAILED;
    }
    const near = nearestWithin(index.stations, lat, lon, TIDE_CAP_KM);
    if (near === null) return NONE_NEARBY;
    const datum = datumForStation(near.station);
    const outcome = await coops.getLatestWaterLevel(near.station.id, datum);
    if (outcome.kind === 'data' && outcome.product === 'water_level') {
      return { kind: 'shown', near, readings: outcome.readings, datum };
    }
    if (outcome.kind === 'no-data') return { kind: 'no-data', station: near.station };
    // GD4: the nearest station cannot give this datum; no line, and no farther station.
    if (outcome.kind === 'datum-unavailable') return { kind: 'datum-unavailable' };
    logPartFailure('waterLevel');
    return FAILED;
  } catch {
    logPartFailure('waterLevel');
    return FAILED;
  }
}

async function fetchBuoy(
  lat: number,
  lon: number,
  ndbc: ObservedNdbcSource,
  nowMs: number
): Promise<BuoyOutcome> {
  try {
    const obs = await ndbc.getLatestObservations();
    if (obs.trimmed) {
      logPartFailure('buoy');
      return FAILED;
    }
    const near = selectNearestBuoy(obs.rows, lat, lon, nowMs);
    return near === null ? NONE_NEARBY : { kind: 'shown', near };
  } catch {
    logPartFailure('buoy');
    return FAILED;
  }
}

/**
 * Fetch all three parts concurrently. Never rejects: every part resolves to an outcome (GD2).
 */
export async function fetchObservedWaterData(
  lat: number,
  lon: number,
  coops: ObservedCoopsSource,
  ndbc: ObservedNdbcSource,
  nowMs: number
): Promise<ObservedWaterData> {
  const [tide, waterLevel, buoy] = await Promise.all([
    fetchTide(lat, lon, coops, nowMs),
    fetchWaterLevel(lat, lon, coops),
    fetchBuoy(lat, lon, ndbc, nowMs),
  ]);
  return { nowMs, tide, waterLevel, buoy };
}

/**
 * Render the section. The coverage line only when all three parts are `none-nearby`; otherwise the
 * heading, the not-for-navigation line and each part that has something to say, in the order tide,
 * water level, buoy. `none-nearby` and `datum-unavailable` render nothing for their part.
 * Returns `''` only when no part has anything to say and the coverage line is not earned (a
 * `datum-unavailable` part beside two `none-nearby` parts).
 */
export function renderObservedSection(data: ObservedWaterData, timezone: string): string {
  const { nowMs, tide, waterLevel, buoy } = data;
  if (tide.kind === 'none-nearby' && waterLevel.kind === 'none-nearby' && buoy.kind === 'none-nearby') {
    return formatObservedSection([], true);
  }

  const blocks: string[] = [];

  switch (tide.kind) {
    case 'shown':
      blocks.push(formatTideLines(tide.near, tide.predictions, nowMs, timezone));
      break;
    case 'no-data':
      blocks.push(formatNoRecentReadingBlock('tide', tide.station));
      break;
    case 'failed':
      blocks.push(formatPartFailureBlock('tide'));
      break;
    case 'none-nearby':
    case 'datum-unavailable':
      break;
  }

  switch (waterLevel.kind) {
    case 'shown':
      blocks.push(formatWaterLevelLines(waterLevel.near, waterLevel.readings, waterLevel.datum, nowMs, timezone));
      break;
    case 'no-data':
      blocks.push(formatNoRecentReadingBlock('waterLevel', waterLevel.station));
      break;
    case 'failed':
      blocks.push(formatPartFailureBlock('waterLevel'));
      break;
    case 'none-nearby':
    case 'datum-unavailable':
      break;
  }

  switch (buoy.kind) {
    case 'shown':
      blocks.push(formatBuoyLines(buoy.near, nowMs, timezone));
      break;
    case 'failed':
      blocks.push(formatPartFailureBlock('buoy'));
      break;
    case 'none-nearby':
      break;
  }

  return formatObservedSection(blocks);
}

/**
 * Append the section to a finished report (GD1). No pending fetch (a service was not supplied) or
 * an empty section leaves the report byte-identical.
 */
export async function appendObservedSection(
  report: string,
  pending: Promise<ObservedWaterData> | undefined,
  timezone: string
): Promise<string> {
  if (pending === undefined) return report;
  // The section is garnish and must never fail the tool (design §2): a render that throws (an
  // unusable zone, a formatter fault) leaves the report as it was, with one warn (codex-B2).
  let section: string;
  try {
    section = renderObservedSection(await pending, timezone);
  } catch (error) {
    logger.warn('Observed water section render failed; omitting it', {
      errorType: error instanceof Error ? error.constructor.name : typeof error,
      securityEvent: false,
    });
    return report;
  }
  return section === '' ? report : `${report}\n${section}`;
}
