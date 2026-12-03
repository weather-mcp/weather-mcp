/**
 * Live drift guard for the modelled tide hour windows (get_marine_conditions).
 *
 * The section renders each Open-Meteo `sea_level_height_msl` extremum as an hour window:
 * [startMs, endMs + 1 h]. That rendering is honest only while Open-Meteo's hourly stamp means
 * what we assume. Open-Meteo does not document the stamp semantics, so this test compares the
 * modelled extrema with NOAA CO-OPS official hilo predictions at Honolulu (station 1612340,
 * open ocean, MSL datum, GMT).
 *
 * REVISIT TRIGGER: Open-Meteo documents or changes the hourly stamp. This test failing is the
 * signal that the hour-window rendering is no longer honest; revisit
 * `src/utils/modelledTide.ts` (extremumLine) and the section copy, not the tolerance.
 *
 * G9: skip (log and pass) only on fixed transport failures; rethrow everything else; every
 * expect sits after the try/catch. An all-null series at Honolulu FAILS on purpose. G187:
 * the CO-OPS body goes through classifyCoopsBody, not CoopsService (which fixes MLLW/english).
 */

import { describe, it, expect } from 'vitest';
import axios from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { classifyCoopsBody, type CoopsBodyOutcome } from '../../src/utils/tides.js';
import {
  findTideExtrema,
  parseSeaLevelResponse,
  type SeaLevelSeries,
  type TideExtremum,
} from '../../src/utils/modelledTide.js';
import { isOpenMeteoTransportFailure } from '../helpers/liveServiceTransport.js';
import { isConnectionFailureCode } from '../../src/utils/connectionFailure.js';

const STATION = '1612340';
const LAT = 21.3067;
const LON = -157.8645;
const HOUR_MS = 3_600_000;
const TOLERANCE_MS = 30 * 60_000;
/** Series edges cannot carry a detectable extremum; ignore official events this close to them. */
const EDGE_MARGIN_MS = 3 * HOUR_MS;

function yyyymmdd(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
}

/**
 * CO-OPS transport failure: a known connection or timeout code with no answer, a 403 throttle
 * (G187), 429 or 5xx. An axios error with no response and any other code (a bad option value, a
 * malformed URL) is a test fault, not a skip (G9).
 */
function isCoopsTransportFailure(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  if (err.response === undefined) {
    const code = err.code;
    return (
      isConnectionFailureCode(code) ||
      code === 'ECONNABORTED' ||
      code === 'ETIMEDOUT' ||
      code === 'ERR_NETWORK'
    );
  }
  const s = err.response.status;
  return s === 403 || s === 429 || s >= 500;
}

describe('Modelled tide hour windows vs CO-OPS (Honolulu)', () => {
  it('official highs and lows fall in or within 30 min of the nearest same-kind modelled window', async () => {
    let series: SeaLevelSeries | undefined;
    let outcome: CoopsBodyOutcome | undefined;
    let skipped: string | undefined;

    try {
      const body = await new OpenMeteoService().getSeaLevelAndTemperature(LAT, LON);
      const parsed = parseSeaLevelResponse(body);
      series = parsed.series;
      if (series !== undefined && series.stamps.length > 0) {
        const first = series.stamps[0] as number;
        const last = series.stamps[series.stamps.length - 1] as number;
        const res = await axios.get<unknown>(
          'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter',
          {
            params: {
              product: 'predictions',
              interval: 'hilo',
              datum: 'MSL',
              time_zone: 'gmt',
              units: 'metric',
              format: 'json',
              application: 'weather-mcp',
              station: STATION,
              begin_date: yyyymmdd(first - 24 * HOUR_MS),
              end_date: yyyymmdd(last + 24 * HOUR_MS),
            },
            timeout: 30_000,
          }
        );
        outcome = classifyCoopsBody(res.data);
      }
    } catch (err) {
      if (isOpenMeteoTransportFailure(err) || isCoopsTransportFailure(err)) {
        skipped = err instanceof Error ? err.message : 'transport failure';
        console.log(`Live modelled tide: skipped on transport failure (${skipped})`);
      } else {
        throw err;
      }
    }

    if (skipped !== undefined) return;

    // An all-null or unusable series at Honolulu is a coverage change: fail.
    expect(series, 'Open-Meteo returned no usable sea level series at Honolulu').toBeDefined();
    expect(outcome?.kind).toBe('data');
    if (series === undefined || outcome === undefined || outcome.kind !== 'data') return;
    if (outcome.product !== 'predictions') throw new Error('expected a predictions body');

    const modelled: TideExtremum[] = findTideExtrema(series);
    expect(modelled.length, 'modelled extrema list is empty').toBeGreaterThan(0);

    const first = series.stamps[0] as number;
    const last = series.stamps[series.stamps.length - 1] as number;
    const official = outcome.predictions.filter(
      (p) => p.timeMs >= first + EDGE_MARGIN_MS && p.timeMs <= last - EDGE_MARGIN_MS
    );
    const highs = official.filter((p) => p.kind === 'H');
    const lows = official.filter((p) => p.kind === 'L');
    console.log(
      `Live modelled tide: ${modelled.length} modelled extrema, ${highs.length} official highs and ` +
        `${lows.length} lows in span`
    );
    expect(highs.length, 'no official high inside the compared span').toBeGreaterThanOrEqual(1);
    expect(lows.length, 'no official low inside the compared span').toBeGreaterThanOrEqual(1);

    for (const p of official) {
      const kind = p.kind === 'H' ? 'high' : 'low';
      const same = modelled.filter((m) => m.kind === kind);
      expect(same.length, `no modelled ${kind}`).toBeGreaterThan(0);
      // Distance from the official instant to the hour window [startMs, endMs + 1 h].
      const dist = (m: TideExtremum): number =>
        p.timeMs < m.startMs
          ? m.startMs - p.timeMs
          : p.timeMs > m.endMs + HOUR_MS
            ? p.timeMs - (m.endMs + HOUR_MS)
            : 0;
      const nearest = same.reduce((a, b) => (dist(b) < dist(a) ? b : a));
      const d = dist(nearest);
      console.log(
        `  official ${kind} ${new Date(p.timeMs).toISOString()} vs window ` +
          `${new Date(nearest.startMs).toISOString()}..${new Date(nearest.endMs + HOUR_MS).toISOString()}: ` +
          `${Math.round(d / 60_000)} min outside`
      );
      expect(
        d,
        `official ${kind} at ${new Date(p.timeMs).toISOString()} is ${Math.round(d / 60_000)} min from the nearest modelled window`
      ).toBeLessThanOrEqual(TOLERANCE_MS);
    }
  }, 120_000);
});
