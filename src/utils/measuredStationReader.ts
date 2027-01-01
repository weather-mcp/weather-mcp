/**
 * One read of a measured-station source (FMI, DMI, GeoSphere Austria, SMHI, MeteoSwiss, DWD, ARSO, CHMI, LVĢMC, RMI,
 * KNMI, MET Norway, South Tyrol, Trentino) or of a station history source (DWD, GeoSphere Austria, RMI, CHMI, FMI, DMI, ARSO, Keskkonnaagentuur, ECCC, JMA): the shared garnish reader with the
 * fixed texts of one subject, a cache of its own and a circuit breaker of its own.
 *
 * A source with two reads builds two of these. With one breaker for both, a station list that answers
 * would clear the failures of the readings, and the one probe after a rest would go to one read while the
 * other was skipped.
 *
 * No text built here carries a URL, a coordinate, a station or a parser's own words.
 * `CIRCUIT_BREAKER.enabled` is read when the reader is built; off, no breaker is built.
 */

import { Cache } from './cache.js';
import { CacheConfig } from '../config/cache.js';
import { CIRCUIT_BREAKER } from '../config/circuitBreaker.js';
import type { StationInfo, StationReading } from '../types/measuredStation.js';
import { createCircuitBreaker } from './circuitBreaker.js';
import { createGarnishJsonReader, type GarnishJsonReader } from './garnishJsonReader.js';

export interface MeasuredReadConfig<T> {
  /** The `service` log field. */
  service: string;
  /** The subject of every fixed text, e.g. `Danish station list`. */
  label: string;
  /** The service in the two connection texts, e.g. `the Danish station readings service`. */
  contact: string;
  baseUrl: string;
  timeoutMs: number;
  /** The measured `<SERVICE>_MAX_RESPONSE_BYTES`. */
  maxBytes: number;
  /** The `Accept` header. Default `application/json`. */
  accept?: string;
  /** Set for a body that is not UTF-8 text or JSON. */
  responseType?: 'arraybuffer';
  /** Set for a source that limits its requests. */
  repeatOnReset?: false;
  /** See `GarnishJsonReaderConfig`. */
  wholeOnly?: true;
  /** Most entries of the cache, for a source whose parsed answers are large. Default `CacheConfig.maxSize`. */
  cacheEntries?: number;
  unusableMessage: string;
  parse: (body: unknown) => T;
}

export function createMeasuredReader<T>(config: MeasuredReadConfig<T>): GarnishJsonReader<T> {
  const { label, contact } = config;
  return createGarnishJsonReader<T>({
    service: config.service,
    failureMessage: `${label} request failed`,
    baseUrl: config.baseUrl,
    timeoutMs: config.timeoutMs,
    maxBytes: config.maxBytes,
    ...(config.accept === undefined ? {} : { accept: config.accept }),
    ...(config.responseType === undefined ? {} : { responseType: config.responseType }),
    ...(config.repeatOnReset === false ? { repeatOnReset: false } : {}),
    ...(config.wholeOnly === true ? { wholeOnly: true } : {}),
    messages: {
      tooLarge: `${label} response too large`,
      status: (s) => {
        if (s === 429) return `${label} rate limit exceeded`;
        if (s >= 500) return `${label} server error (status ${s})`;
        return `${label} returned status ${s}`;
      },
      timedOut: `${label} request timed out`,
      connect: `Unable to connect to ${contact}`,
      unexpected: `Unknown error occurred while contacting ${contact}`
    },
    unusableMessage: config.unusableMessage,
    parse: config.parse,
    cache: new Cache<T>(config.cacheEntries ?? CacheConfig.maxSize),
    ...(CIRCUIT_BREAKER.enabled
      ? {
          breaker: createCircuitBreaker({
            failureThreshold: CIRCUIT_BREAKER.failureThreshold,
            restMs: CIRCUIT_BREAKER.restMs,
            maxRestMs: CIRCUIT_BREAKER.maxRestMs
          }),
          skippedMessage: `${label} request skipped: the source is resting`
        }
      : {})
  });
}

/**
 * The reading of the first of the chosen stations that gives one, as a list, or `[]`: for a provider with one file
 * for each station. The stations are read one after the other, and none once `isOver` is true. A station whose read
 * fails, or that has no reading to show, brings in the next. When none gives a reading and one could not be read,
 * the first failure is thrown, logged already by its reader: that is not "none".
 *
 * @param fits Whether a temperature is near enough to the main answer's. A reading that does not fit brings in the
 *   next station too, and stays in the list, because the caller tests again and logs that it was passed over.
 */
export async function firstStationReading(
  chosen: readonly StationInfo[],
  isOver: (() => boolean) | undefined,
  read: (station: StationInfo) => Promise<StationReading | undefined>,
  fits: (temperatureC: number) => boolean = () => true
): Promise<StationReading[]> {
  const refused: StationReading[] = [];
  let failure: { reason: unknown } | undefined;
  for (const station of chosen) {
    if (isOver?.()) return [];
    try {
      const reading = await read(station);
      if (reading === undefined) continue;
      if (fits(reading.temperatureC)) return [...refused, reading];
      refused.push(reading);
    } catch (reason) {
      failure ??= { reason };
    }
  }
  if (refused.length > 0) return refused;
  if (failure !== undefined) throw failure.reason;
  return [];
}
