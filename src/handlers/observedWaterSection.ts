/**
 * The observed-water section of `get_marine_conditions`: tide predictions, the current water level,
 * the current water temperature and the nearest buoy observation (NOAA CO-OPS and NDBC).
 *
 * Stated garnish (`.devdocs/plan-marine-tides-buoys.md` §2, impl plan GD1-GD3, GD8):
 * - `fetchObservedWaterData` never rejects. Each part runs in its own `try/catch` and resolves to a
 *   typed outcome, so a handler that abandons the promise (the Open-Meteo call threw) leaves no
 *   unhandled rejection. No retry: the services make one request each.
 * - `none-nearby` is a claim and needs a successfully read, complete index. An index failure, or a
 *   trimmed index or one that skipped a row (`isIncompleteIndex`), or a trimmed row set is `failed`,
 *   hit or no hit: a station in a retained prefix, or a skipped row, may be the nearest (G8, G47, G53).
 * - The coverage line renders only when tide, water level and buoy are `none-nearby` and the
 *   water-temperature part is absent or `none-nearby` (plan-coops-water-temperature GD7).
 * - The water-temperature part runs only when its source is supplied (a trailing optional argument
 *   that only the dispatch passes), so a caller with four-method CO-OPS stubs never reaches it.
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
  isIncompleteIndex,
  nearestWithin,
  type CoopsDatum,
  type CoopsStationRow,
  type NearestStation,
  type ObservedPart,
  type TidePrediction,
  type WaterLevelReading,
} from '../utils/tides.js';
import { formatBuoyLines, selectNearestBuoy, type NearestBuoy } from '../utils/buoyObs.js';
import {
  formatWaterTempFailureBlock,
  formatWaterTempLines,
  formatWaterTempNoRecentBlock,
  nearestWaterTempStation,
  selectWaterTempReading,
  type WaterTempReading,
} from '../utils/coopsWaterTemp.js';

/** The CO-OPS methods the section calls. */
export type ObservedCoopsSource = Pick<
  CoopsService,
  'getTideStations' | 'getWaterLevelStations' | 'getTidePredictions' | 'getLatestWaterLevel'
>;
/** The CO-OPS water-temperature methods the fourth part calls (GD7). */
export type ObservedWaterTempSource = Pick<CoopsService, 'getWaterTempStations' | 'getLatestWaterTemperature'>;
/** The NDBC method the section calls. */
export type ObservedNdbcSource = Pick<NdbcService, 'getLatestObservations'>;

/** Outcomes every part can have. `failed` covers a fetch failure, a throttle, an unusable body and an incomplete set. */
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
  | {
      kind: 'shown';
      near: NearestStation;
      readings: WaterLevelReading[];
      datum: CoopsDatum;
      /** The newest instant whose row had a time but no usable value; absent when none (A6). */
      unusableAtMs?: number;
    }
  | { kind: 'no-data'; station: CoopsStationRow }
  | { kind: 'datum-unavailable' };

export type BuoyOutcome =
  | CommonOutcome
  | { kind: 'shown'; near: NearestBuoy };

export type WaterTempOutcome =
  | CommonOutcome
  | { kind: 'shown'; near: NearestStation; reading: WaterTempReading }
  | { kind: 'no-data'; station: CoopsStationRow };

export interface ObservedWaterData {
  /** The instant every part was judged against (window, staleness). */
  nowMs: number;
  tide: TideOutcome;
  waterLevel: WaterLevelOutcome;
  buoy: BuoyOutcome;
  /** Present only when the water-temperature source was supplied; absent means not requested. */
  waterTemp?: WaterTempOutcome;
}

const FAILED = { kind: 'failed' } as const;
const NONE_NEARBY = { kind: 'none-nearby' } as const;

function logPartFailure(part: ObservedPart | 'waterTemp'): void {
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
    if (isIncompleteIndex(index)) {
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
    if (isIncompleteIndex(index)) {
      logPartFailure('waterLevel');
      return FAILED;
    }
    const near = nearestWithin(index.stations, lat, lon, TIDE_CAP_KM);
    if (near === null) return NONE_NEARBY;
    const datum = datumForStation(near.station);
    const outcome = await coops.getLatestWaterLevel(near.station.id, datum);
    if (outcome.kind === 'data' && outcome.product === 'water_level') {
      return {
        kind: 'shown',
        near,
        readings: outcome.readings,
        datum,
        // Only when defined, so a result compared with toEqual stays exact.
        ...(outcome.unusableAtMs !== undefined ? { unusableAtMs: outcome.unusableAtMs } : {}),
      };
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

async function fetchWaterTemp(
  lat: number,
  lon: number,
  source: ObservedWaterTempSource,
  nowMs: number
): Promise<WaterTempOutcome> {
  try {
    const index = await source.getWaterTempStations();
    if (isIncompleteIndex(index)) {
      logPartFailure('waterTemp');
      return FAILED;
    }
    const near = nearestWaterTempStation(index.stations, lat, lon);
    if (near === null) return NONE_NEARBY;
    // One request: no farther station is tried after a no-data or a failure.
    const outcome = await source.getLatestWaterTemperature(near.station.id);
    if (outcome.kind === 'no-data') return { kind: 'no-data', station: near.station };
    // GD5: a cached answer is judged against this call's clock. An unusable newest row refuses an older value.
    const reading = selectWaterTempReading(outcome.readings, nowMs, outcome.unusableAtMs);
    return reading === null ? { kind: 'no-data', station: near.station } : { kind: 'shown', near, reading };
  } catch {
    logPartFailure('waterTemp');
    return FAILED;
  }
}

/**
 * Fetch the parts concurrently: three always, the water temperature only when its source is given. Never rejects: every part resolves to an outcome (GD2).
 */
export async function fetchObservedWaterData(
  lat: number,
  lon: number,
  coops: ObservedCoopsSource,
  ndbc: ObservedNdbcSource,
  nowMs: number,
  waterTemp?: ObservedWaterTempSource
): Promise<ObservedWaterData> {
  const [tide, waterLevel, buoy, waterTempOutcome] = await Promise.all([
    fetchTide(lat, lon, coops, nowMs),
    fetchWaterLevel(lat, lon, coops),
    fetchBuoy(lat, lon, ndbc, nowMs),
    waterTemp === undefined ? undefined : fetchWaterTemp(lat, lon, waterTemp, nowMs),
  ]);
  // The key only when the part was requested, so a result compared with toEqual stays exact.
  return waterTempOutcome === undefined
    ? { nowMs, tide, waterLevel, buoy }
    : { nowMs, tide, waterLevel, buoy, waterTemp: waterTempOutcome };
}

/**
 * Render the section. The coverage line only when tide, water level and buoy are `none-nearby` and
 * the water temperature is absent or `none-nearby`; otherwise the heading, the not-for-navigation
 * line and each part that has something to say, in the order tide, water level, water temperature,
 * buoy. `none-nearby` and `datum-unavailable` render nothing for their part.
 * Returns `''` only when no part has anything to say and the coverage line is not earned (a
 * `datum-unavailable` part beside two `none-nearby` parts).
 */
export function renderObservedSection(data: ObservedWaterData, timezone: string): string {
  const { nowMs, tide, waterLevel, buoy, waterTemp } = data;
  if (
    tide.kind === 'none-nearby' &&
    waterLevel.kind === 'none-nearby' &&
    buoy.kind === 'none-nearby' &&
    (waterTemp === undefined || waterTemp.kind === 'none-nearby')
  ) {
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
      blocks.push(
        formatWaterLevelLines(
          waterLevel.near,
          waterLevel.readings,
          waterLevel.datum,
          nowMs,
          timezone,
          waterLevel.unusableAtMs
        )
      );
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

  switch (waterTemp?.kind) {
    case 'shown':
      blocks.push(formatWaterTempLines(waterTemp.near, waterTemp.reading, nowMs, timezone));
      break;
    case 'no-data':
      blocks.push(formatWaterTempNoRecentBlock(waterTemp.station));
      break;
    case 'failed':
      blocks.push(formatWaterTempFailureBlock());
      break;
    case 'none-nearby':
    case undefined:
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
