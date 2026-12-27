/**
 * One read of a measured-station source (FMI, DMI, GeoSphere Austria, SMHI, MeteoSwiss, DWD): the shared
 * garnish reader with the fixed texts of one subject, a cache of its own and a circuit breaker of its own.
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
    cache: new Cache<T>(CacheConfig.maxSize),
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
