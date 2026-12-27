/**
 * Service for the hourly station values of the Swedish Meteorological and Hydrological Institute: five national
 * lists, one JSON request each, for the temperature, the wind, its direction, the humidity and the precipitation.
 *
 * **Garnish, not contract.** The section is an addition to the primary answer, so a failure here never fails
 * the tool call. The request, the failure mapping, the log line and the shared pull are the shared reader's
 * (`src/utils/garnishJsonReader.ts`, built by `measuredStationReader.ts`). No retry.
 *
 * **Three-layer split.** This module names the source: the base URL, the path, the timeout, the fixed messages,
 * the caches and their keys. `src/utils/smhiCurrent.ts` parses the lists and joins them.
 *
 * **Five readers, each with its own cache and circuit breaker.** The temperature is read first. With no usable
 * and current station near the point, or when the section has stopped waiting, nothing more is asked. Else the other four
 * start together, and one that fails costs its own line and never the section.
 *
 * **Cache.** The parsed values of the whole country, one key for each quantity, for 10 minutes. The join is made
 * for each call and never stored. Reads and writes follow `CacheConfig.enabled` (in the reader). A failure is
 * never cached.
 *
 * No coordinate is sent: every request is for a whole list. No message or log argument carries a URL, a
 * coordinate or a station.
 */

import { CacheConfig } from '../config/cache.js';
import type { MeasuredReadingsSource, StationReading } from '../types/measuredStation.js';
import type { GarnishJsonReader } from '../utils/garnishJsonReader.js';
import { createMeasuredReader } from '../utils/measuredStationReader.js';
import {
  SMHI_CURRENT_MAX_RESPONSE_BYTES,
  SMHI_QUANTITIES,
  hasSmhiStationNear,
  joinSmhiCurrent,
  smhiCurrentParser,
  smhiCurrentUnusableMessage,
  type SmhiQuantity,
  type SmhiValue
} from '../utils/smhiCurrent.js';

/** Base URL of the open data API. */
const SMHI_CURRENT_BASE_URL = 'https://opendata-download-metobs.smhi.se';

/** Per-request cap. A stated failure; applied as the smaller of this and the client timeout. */
export const SMHI_CURRENT_REQUEST_TIMEOUT_MS = 5_000;

export interface SmhiCurrentServiceConfig {
  timeout?: number;
  /** Base URL override, so tests can point at a fixture host. */
  baseUrl?: string;
}

function valuesOrNone(result: PromiseSettledResult<SmhiValue[]>): SmhiValue[] {
  return result.status === 'fulfilled' ? result.value : [];
}

export class SmhiCurrentService implements MeasuredReadingsSource {
  private readers: Record<SmhiQuantity, GarnishJsonReader<SmhiValue[]>>;

  constructor(config: SmhiCurrentServiceConfig = {}) {
    const {
      timeout = Math.min(CacheConfig.apiTimeoutMs, SMHI_CURRENT_REQUEST_TIMEOUT_MS),
      baseUrl = SMHI_CURRENT_BASE_URL
    } = config;
    const reader = (quantity: SmhiQuantity): GarnishJsonReader<SmhiValue[]> =>
      createMeasuredReader({
        service: 'SMHI',
        contact: 'the Swedish station readings service',
        baseUrl,
        timeoutMs: timeout,
        label: SMHI_QUANTITIES[quantity].label,
        maxBytes: SMHI_CURRENT_MAX_RESPONSE_BYTES,
        unusableMessage: smhiCurrentUnusableMessage(quantity),
        parse: smhiCurrentParser(quantity)
      });
    this.readers = {
      temperature: reader('temperature'),
      wind: reader('wind'),
      direction: reader('direction'),
      humidity: reader('humidity'),
      precipitation: reader('precipitation')
    };
  }

  /** The last hourly value of every usable station of the country, for one quantity. */
  async getValues(quantity: SmhiQuantity): Promise<SmhiValue[]> {
    const { parameter } = SMHI_QUANTITIES[quantity];
    const path = `/api/version/latest/parameter/${parameter}/station-set/all/period/latest-hour/data.json`;
    return this.readers[quantity].pull('getValues', `smhi-current-${parameter}`, CacheConfig.ttl.measuredReadings, () =>
      this.readers[quantity].read('getValues', path, {})
    );
  }

  /** One reading for each station of the country, or `[]` when none that can be used is near the point. */
  async getReadingsNear(latitude: number, longitude: number, isOver?: () => boolean): Promise<StationReading[]> {
    const temperatures = await this.getValues('temperature');
    // `isOver` last, so that it speaks for the moment just before the next requests (G293).
    if (!hasSmhiStationNear(temperatures, latitude, longitude, Date.now()) || isOver?.()) return [];
    // A list that fails was logged by its reader; its line is left out and the section stays.
    const [wind, direction, humidity, precipitation] = await Promise.allSettled([
      this.getValues('wind'),
      this.getValues('direction'),
      this.getValues('humidity'),
      this.getValues('precipitation')
    ]);
    return joinSmhiCurrent(temperatures, {
      wind: valuesOrNone(wind),
      direction: valuesOrNone(direction),
      humidity: valuesOrNone(humidity),
      precipitation: valuesOrNone(precipitation)
    });
  }
}
