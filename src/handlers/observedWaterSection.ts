/**
 * The observed-water section of `get_marine_conditions`: tide predictions, the current water level,
 * the current water temperature and the nearest buoy observation (NOAA CO-OPS and NDBC), and the
 * nearest Australian wave buoy (IMOS/AODN), or the sea level at a French tide gauge (Shom).
 *
 * Stated garnish (`.devdocs/plan-marine-tides-buoys.md` §2, impl plan GD1-GD3, GD8):
 * - `fetchObservedWaterData` never rejects. Each part runs in its own `try/catch` and resolves to a
 *   typed outcome, so a handler that abandons the promise (the Open-Meteo call threw) leaves no
 *   unhandled rejection. No retry: the services make one request each.
 * - Each of the four NOAA parts has 12 s for all its requests together (`limited`). A part that is
 *   late is `failed`. Its requests go on, so a late list or reading is there for the next call. The
 *   Australian buoy has 20 s of its own, because its good answers can take more than 12 s.
 * - `none-nearby` is a claim and needs a successfully read, complete index. An index failure, or a
 *   trimmed index or one that skipped a row (`isIncompleteIndex`), or a trimmed row set is `failed`,
 *   hit or no hit: a station in a retained prefix, or a skipped row, may be the nearest (G8, G47, G53).
 * - The coverage line renders only when tide, water level and buoy are `none-nearby` and the
 *   water-temperature part is absent or `none-nearby` (plan-coops-water-temperature GD7).
 * - The water-temperature part runs only when its source is supplied (a trailing optional argument
 *   that only the dispatch passes), so a caller with four-method CO-OPS stubs never reaches it.
 * - The Australian wave buoy part runs only when its source is supplied and the point is inside
 *   `isInImosDomain`. The box is a request filter and no country is looked up: the part names one
 *   buoy and its distance, and claims nothing about a country (G53, G99). It states a failure and
 *   never an absence: no buoy in range renders nothing. It takes no part in the coverage-line test,
 *   because that line speaks for NOAA only; when both are due the line comes first
 *   (plan-pacific-marine-observations S8).
 * - The French tide gauge part runs only when its source is supplied and the point is in a French box. Order: a known
 *   other country, the national list, a gauge in reach, the country by a positive test (Pattern 8), then the gauges one
 *   after the other until one has a level to show. Like the Australian part it states a failed reading and never an
 *   absence, and takes no part in the coverage-line test. A failed list or country lookup is silent: nothing then
 *   shows that a gauge is near. The two parts never meet, because no French gauge lies in reach of the other's box.
 * - The render needs the handler's timezone, so it runs after the report exists
 *   (`appendObservedSection`).
 *
 * Logs name the part only: no coordinate, no station id, no site or operator name. `limited` writes
 * the one line of a NOAA part, and the part functions write none. A wave-buoy failure its service
 * already logged is not logged again. After a wait that ended, the section has written its line, and the
 * service can still log its own failed request later.
 */

import type { CoopsService } from '../services/coops.js';
import type { ImosService } from '../services/imos.js';
import type { NdbcService } from '../services/ndbc.js';
import type { ShomService } from '../services/shom.js';
import { SectionWaitExpiredError, withinSectionWait } from '../utils/boundedSection.js';
import type { CountryLookup } from '../utils/locationResolver.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  OBSERVED_NOAA_NONE_NEARBY,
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
import type { TemperatureUnit } from '../config/units.js';
import { formatBuoyLines, selectNearestBuoy, type NearestBuoy } from '../utils/buoyObs.js';
import {
  formatWaterTempFailureBlock,
  formatWaterTempLines,
  formatWaterTempNoRecentBlock,
  nearestWaterTempStation,
  selectWaterTempReading,
  type WaterTempReading,
} from '../utils/coopsWaterTemp.js';
import {
  IMOS_SECTION_INTRO,
  formatImosBuoyBlock,
  formatImosFailureBlock,
  isInImosDomain,
  selectNearestImosBuoy,
  type NearestImosBuoy,
} from '../utils/imosBuoys.js';
import {
  SHOM_SECTION_INTRO,
  SHOM_UNUSABLE_MESSAGE,
  formatShomBlock,
  formatShomFailureBlock,
  isInShomDomain,
  isShomCountry,
  isShomLevelCurrent,
  shomGaugesNear,
  shomLevelNow,
  type NearShomGauge,
  type ShomGauge,
  type ShomLevel,
  type ShomReadings,
} from '../utils/shomTideGauges.js';

/** The CO-OPS methods the section calls. */
export type ObservedCoopsSource = Pick<
  CoopsService,
  'getTideStations' | 'getWaterLevelStations' | 'getTidePredictions' | 'getLatestWaterLevel'
>;
/** The CO-OPS water-temperature methods the fourth part calls (GD7). */
export type ObservedWaterTempSource = Pick<CoopsService, 'getWaterTempStations' | 'getLatestWaterTemperature'>;
/** The NDBC method the section calls. */
export type ObservedNdbcSource = Pick<NdbcService, 'getLatestObservations'>;
/** The IMOS method the Australian wave buoy part calls. */
export type ObservedWaveBuoySource = Pick<ImosService, 'getRecentWaves'>;
/** The Shom methods the French tide gauge part calls. */
export type ObservedTideGaugeSource = Pick<ShomService, 'getGauges' | 'getReadings'>;

/** What the French tide gauge part needs. The lookup runs only when a gauge is in reach and no country is known. */
export interface TideGaugeRequest {
  source: ObservedTideGaugeSource;
  knownCountry: string | undefined;
  lookupCountry: CountryLookup;
}

/** Outcomes every part can have. `failed` covers a fetch failure, a throttle, an unusable body and an incomplete set. */
type CommonOutcome =
  | { kind: 'none-nearby' }
  | { kind: 'failed' };

export type TideOutcome =
  | CommonOutcome
  | { kind: 'shown'; near: NearestStation; predictions: TidePrediction[]; rowsSkipped?: true }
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

export type WaveBuoyAuOutcome =
  | CommonOutcome
  | { kind: 'shown'; near: NearestImosBuoy };

export type TideGaugeFrOutcome =
  | CommonOutcome
  | { kind: 'shown'; near: NearShomGauge; level: ShomLevel; operators?: string };

export interface ObservedWaterData {
  /** The instant every part was judged against (window, staleness). */
  nowMs: number;
  tide: TideOutcome;
  waterLevel: WaterLevelOutcome;
  buoy: BuoyOutcome;
  /** Present only when the water-temperature source was supplied; absent means not requested. */
  waterTemp?: WaterTempOutcome;
  /** Present only when the wave-buoy source was supplied and the point is inside the request box. */
  waveBuoyAu?: WaveBuoyAuOutcome;
  /** Present only when the tide gauge source was supplied and the point is in a French box. */
  tideGaugeFr?: TideGaugeFrOutcome;
}

const FAILED = { kind: 'failed' } as const;
const NONE_NEARBY = { kind: 'none-nearby' } as const;

/** One wait for all requests of a NOAA part. A list and its reading together take about 0.4 s. */
const OBSERVED_PART_WAIT_MS = 12_000;

/**
 * The wait for the Australian buoy list. Of 24 requests on 2026-12-26, two needed more than 20 s. The
 * request goes on after the wait and fills the cache for the next call.
 */
const WAVE_BUOY_AU_WAIT_MS = 20_000;

/** One wait for the list and up to four gauges, which start at least 1 s apart and answer in about 0.4 s. */
const TIDE_GAUGE_FR_WAIT_MS = 12_000;

function logPartFailure(part: ObservedPart | 'waterTemp' | 'waveBuoyAu' | 'tideGaugeFr'): void {
  logger.warn('Observed water section part failed', { part, securityEvent: false });
}

/**
 * One NOAA part under its wait. The one place that logs its failure, whatever the reason: a part that
 * fails after the wait ended must not log a second time.
 */
async function limited<T extends { kind: string }>(
  part: ObservedPart | 'waterTemp',
  work: () => Promise<T>
): Promise<T | typeof FAILED> {
  const outcome = await withinSectionWait(OBSERVED_PART_WAIT_MS, work).catch(() => FAILED);
  if (outcome.kind === 'failed') logPartFailure(part);
  return outcome;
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
      return FAILED;
    }
    const near = nearestWithin(index.stations, lat, lon, TIDE_CAP_KM);
    if (near === null) return NONE_NEARBY;
    const outcome = await coops.getTidePredictions(near.station.id, nowMs);
    if (outcome.kind === 'data' && outcome.product === 'predictions') {
      return { kind: 'shown', near, predictions: outcome.predictions, ...(outcome.rowsSkipped && { rowsSkipped: true }) };
    }
    if (outcome.kind === 'no-data') return { kind: 'no-data', station: near.station };
    if (outcome.kind === 'datum-unavailable') return { kind: 'datum-unavailable' };
    // A water-level body on a predictions call is not an answer to the question asked.
    return FAILED;
  } catch {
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
    return FAILED;
  } catch {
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
      return FAILED;
    }
    const near = selectNearestBuoy(obs.rows, lat, lon, nowMs);
    return near === null ? NONE_NEARBY : { kind: 'shown', near };
  } catch {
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
    return FAILED;
  }
}

async function fetchWaveBuoyAu(
  lat: number,
  lon: number,
  source: ObservedWaveBuoySource,
  nowMs: number
): Promise<WaveBuoyAuOutcome> {
  try {
    const rows = await withinSectionWait(WAVE_BUOY_AU_WAIT_MS, () => source.getRecentWaves(nowMs));
    const near = selectNearestImosBuoy(rows, lat, lon, nowMs);
    return near === null ? NONE_NEARBY : { kind: 'shown', near };
  } catch (error) {
    // One warn per failure: the service owns it when it logged.
    if (!wasLogged(error)) logPartFailure('waveBuoyAu');
    return FAILED;
  }
}

async function fetchTideGaugeFr(
  lat: number,
  lon: number,
  request: TideGaugeRequest,
  nowMs: number
): Promise<TideGaugeFrOutcome> {
  const { source, lookupCountry } = request;
  const known = typeof request.knownCountry === 'string' && request.knownCountry !== '' ? request.knownCountry : undefined;
  if (known !== undefined && !isShomCountry(known)) return NONE_NEARBY;

  // True once a gauge is in reach of a place in France: only then may a failure be stated.
  let gaugeInReach = false;
  try {
    return await withinSectionWait(TIDE_GAUGE_FR_WAIT_MS, async (remainingMs): Promise<TideGaugeFrOutcome> => {
      // The clock decides before each step: the timer cannot fire while other work holds the event loop (G293).
      const nextStep = (): void => {
        if (remainingMs() <= 0) throw new SectionWaitExpiredError();
      };
      const gauges: ShomGauge[] = await source.getGauges(remainingMs);
      const candidates = shomGaugesNear(gauges, lat, lon);
      if (candidates.length === 0) return NONE_NEARBY;
      if (known === undefined) {
        nextStep();
        if (!isShomCountry((await lookupCountry()).countryCode)) return NONE_NEARBY;
      }
      gaugeInReach = true;
      let refused: Error | undefined;
      for (const near of candidates) {
        nextStep();
        let readings: ShomReadings;
        try {
          readings = await source.getReadings(near.gauge.id, remainingMs);
        } catch (error) {
          // The service answered, but with a file that cannot be used (such as one from a clock that runs ahead): a fault
          // of this gauge alone, so the next one is asked. Any other failure ends the part.
          if (!(error instanceof Error) || error.message !== SHOM_UNUSABLE_MESSAGE) throw error;
          refused = error;
          continue;
        }
        const level = shomLevelNow(near.gauge, readings, nowMs);
        if (level !== null) {
          return { kind: 'shown', near, level, ...(readings.operators !== undefined ? { operators: readings.operators } : {}) };
        }
      }
      if (refused !== undefined) throw refused;
      return NONE_NEARBY;
    });
  } catch (error) {
    if (!wasLogged(error)) logPartFailure('tideGaugeFr');
    return gaugeInReach ? FAILED : NONE_NEARBY;
  }
}

/**
 * Fetch the parts concurrently: three always, the water temperature only when its source is given,
 * the Australian wave buoy and the French tide gauge only when the source is given and the point is inside its box.
 * Never rejects: every part resolves to an outcome (GD2).
 */
export async function fetchObservedWaterData(
  lat: number,
  lon: number,
  coops: ObservedCoopsSource,
  ndbc: ObservedNdbcSource,
  nowMs: number,
  waterTemp?: ObservedWaterTempSource,
  waveBuoys?: ObservedWaveBuoySource,
  tideGauges?: TideGaugeRequest
): Promise<ObservedWaterData> {
  const [tide, waterLevel, buoy, waterTempOutcome, waveBuoyAu, tideGaugeFr] = await Promise.all([
    limited('tide', () => fetchTide(lat, lon, coops, nowMs)),
    limited('waterLevel', () => fetchWaterLevel(lat, lon, coops)),
    limited('buoy', () => fetchBuoy(lat, lon, ndbc, nowMs)),
    waterTemp === undefined ? undefined : limited('waterTemp', () => fetchWaterTemp(lat, lon, waterTemp, nowMs)),
    waveBuoys === undefined || !isInImosDomain(lat, lon) ? undefined : fetchWaveBuoyAu(lat, lon, waveBuoys, nowMs),
    tideGauges === undefined || !isInShomDomain(lat, lon) ? undefined : fetchTideGaugeFr(lat, lon, tideGauges, nowMs),
  ]);
  // Each optional key only when its part was requested, so a result compared with toEqual stays exact.
  return {
    nowMs,
    tide,
    waterLevel,
    buoy,
    ...(waterTempOutcome !== undefined ? { waterTemp: waterTempOutcome } : {}),
    ...(waveBuoyAu !== undefined ? { waveBuoyAu } : {}),
    ...(tideGaugeFr !== undefined ? { tideGaugeFr } : {}),
  };
}

/**
 * Render the section. The coverage line only when tide, water level and buoy are `none-nearby` and
 * the water temperature is absent or `none-nearby`; otherwise the heading, the not-for-navigation
 * line and each part that has something to say, in the order tide, water level, water temperature,
 * buoy. `none-nearby` and `datum-unavailable` render nothing for their part.
 * An Australian wave buoy or French tide gauge block (a reading or a failure) comes last, under its own intro, and below
 * the coverage line when that line is earned; with no such block the text is the same as without the part.
 * The French level is judged and aged at `french.atMs`, because the main report can take longer than the section: a
 * level that is too old by then is left out. Its time is in `french.timezone`, the zone of the main report. The other
 * parts keep the clock of their fetch and `timezone`.
 * Returns `''` only when no part has anything to say and the coverage line is not earned (a
 * `datum-unavailable` part beside two `none-nearby` parts).
 */
export function renderObservedSection(
  data: ObservedWaterData,
  timezone: string,
  temperatureUnit?: TemperatureUnit,
  french: { atMs: number; timezone: string } = { atMs: data.nowMs, timezone }
): string {
  const { nowMs, tide, waterLevel, buoy, waterTemp, waveBuoyAu } = data;
  const tideGaugeFr =
    data.tideGaugeFr?.kind === 'shown' && !isShomLevelCurrent(data.tideGaugeFr.level, french.atMs)
      ? NONE_NEARBY
      : data.tideGaugeFr;
  // The line names NOAA stations only, so the Australian and French parts are not in this test (S8).
  const coverage =
    tide.kind === 'none-nearby' &&
    waterLevel.kind === 'none-nearby' &&
    buoy.kind === 'none-nearby' &&
    (waterTemp === undefined || waterTemp.kind === 'none-nearby');

  const blocks: string[] = [];

  switch (tide.kind) {
    case 'shown':
      blocks.push(formatTideLines(tide.near, tide.predictions, nowMs, timezone, tide.rowsSkipped));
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
      blocks.push(formatWaterTempLines(waterTemp.near, waterTemp.reading, nowMs, timezone, temperatureUnit));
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
      blocks.push(formatBuoyLines(buoy.near, nowMs, timezone, temperatureUnit));
      break;
    case 'failed':
      blocks.push(formatPartFailureBlock('buoy'));
      break;
    case 'none-nearby':
      break;
  }

  // Like the Australian part below: the NOAA line stands without its sentence that the data is US-centred.
  if (tideGaugeFr !== undefined && tideGaugeFr.kind !== 'none-nearby') {
    if (coverage) blocks.push(OBSERVED_NOAA_NONE_NEARBY);
    blocks.push(
      tideGaugeFr.kind === 'shown'
        ? formatShomBlock(tideGaugeFr.near, tideGaugeFr.level, tideGaugeFr.operators, french.atMs, french.timezone)
        : formatShomFailureBlock()
    );
    return formatObservedSection(blocks, false, SHOM_SECTION_INTRO);
  }
  if (waveBuoyAu === undefined || waveBuoyAu.kind === 'none-nearby') {
    return formatObservedSection(blocks, coverage);
  }
  // `formatObservedSection` drops its coverage line when a block renders, so it goes in as a block,
  // without its sentence that buoys are US-centred, which an Australian part directly below would contradict.
  if (coverage) blocks.push(OBSERVED_NOAA_NONE_NEARBY);
  blocks.push(
    waveBuoyAu.kind === 'shown' ? formatImosBuoyBlock(waveBuoyAu.near, timezone) : formatImosFailureBlock()
  );
  return formatObservedSection(blocks, false, IMOS_SECTION_INTRO);
}

/**
 * Append the section to a finished report (GD1). No pending fetch (a service was not supplied) or
 * an empty section leaves the report byte-identical. `reportTimezone` is the zone that the main report prints, where it
 * is another one than `timezone`; only the French part takes it.
 */
export async function appendObservedSection(
  report: string,
  pending: Promise<ObservedWaterData> | undefined,
  timezone: string,
  temperatureUnit?: TemperatureUnit,
  reportTimezone: string = timezone
): Promise<string> {
  if (pending === undefined) return report;
  // The section is garnish and must never fail the tool (design §2): a render that throws (an
  // unusable zone, a formatter fault) leaves the report as it was, with one warn (codex-B2).
  let section: string;
  try {
    section = renderObservedSection(await pending, timezone, temperatureUnit, { atMs: Date.now(), timezone: reportTimezone });
  } catch (error) {
    logger.warn('Observed water section render failed; omitting it', {
      errorType: error instanceof Error ? error.constructor.name : typeof error,
      securityEvent: false,
    });
    return report;
  }
  return section === '' ? report : `${report}\n${section}`;
}
