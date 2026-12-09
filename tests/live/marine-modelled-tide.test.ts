/**
 * Live drift guards for the modelled tide hour windows (get_marine_conditions).
 *
 * The section renders each Open-Meteo `sea_level_height_msl` extremum as an hour window:
 * [startMs, endMs + 1 h]. Open-Meteo does not document what its hourly stamp means, so this
 * file compares the modelled extrema with NOAA CO-OPS official hilo predictions (MSL datum, GMT)
 * at two stations, each guarding one claim the section makes.
 *
 * La Jolla (9410230), 30 min: the stamp-semantics guard. Where the model tracks the tide, the
 * rendering [s, s+1h] holds (2026-12-09 ten-station measurement: 53 of 54 official events inside,
 * worst 4 min outside). A red La Jolla means Open-Meteo's stamp moved: revisit `extremumLine` in
 * `src/utils/modelledTide.ts`, not the tolerance.
 *
 * Honolulu (1612340), 120 min: the stated-band guard. On open coasts the model's own timing
 * error puts the official event outside the window (2026-12-09: up to 102 min), and the section
 * says "up to about two hours". A red Honolulu means that stated band is no longer true: revisit
 * the copy (and STATED_BAND_MS with it), not the tolerance alone. Check the input series before
 * changing any tolerance.
 *
 * G9: report skipped (with a note) only on fixed transport failures; rethrow everything else; every
 * expect sits after the try/catch. An all-null series or an empty extrema list FAILS at either
 * station, and the extrema are computed before the CO-OPS request so a CO-OPS 403 cannot hide
 * them. G187: the CO-OPS body goes through classifyCoopsBody, not CoopsService (which fixes MLLW/english).
 */

import { describe, it, expect, type TestContext } from 'vitest';
import axios from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { classifyCoopsBody, type CoopsBodyOutcome } from '../../src/utils/tides.js';
import {
  findTideExtrema,
  parseSeaLevelResponse,
  type SeaLevelSeries,
  type TideExtremum,
} from '../../src/utils/modelledTide.js';
import { isDirectAxiosTransportFailure, isOpenMeteoTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';

const HOUR_MS = 3_600_000;
/** The stamp-semantics bound. La Jolla's measured worst was 4 min outside on 2026-12-09. */
const STAMP_TOLERANCE_MS = 30 * 60_000;
/**
 * The copy's "about two hours" in `src/utils/modelledTide.ts`. Must change together with that
 * sentence.
 */
const STATED_BAND_MS = 120 * 60_000;
/** Series edges cannot carry a detectable extremum; ignore official events this close to them. */
const EDGE_MARGIN_MS = 3 * HOUR_MS;

function yyyymmdd(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
}

/**
 * A CO-OPS 403 is a throttle (G187), a transport failure. Everything else a direct request
 * can fail with is classified by `isDirectAxiosTransportFailure`.
 */
function isCoopsThrottle(err: unknown): boolean {
  return axios.isAxiosError(err) && err.response?.status === 403;
}

interface StationCheck {
  station: string;
  name: string;
  lat: number;
  lon: number;
  toleranceMs: number;
}

async function checkStation(
  ctx: TestContext,
  { station, name, lat, lon, toleranceMs }: StationCheck
): Promise<void> {
  let series: SeaLevelSeries | undefined;
  let modelled: TideExtremum[] = [];
  let outcome: CoopsBodyOutcome | undefined;
  let skipped: string | undefined;

  try {
    const body = await new OpenMeteoService().getSeaLevelAndTemperature(lat, lon);
    series = parseSeaLevelResponse(body).series;
    if (series !== undefined && series.stamps.length > 0) {
      // Extrema first: a CO-OPS skip must never hide an all-null or empty Open-Meteo series.
      modelled = findTideExtrema(series);
    }
    if (series !== undefined && modelled.length > 0) {
      const first = series.stamps[0] as number;
      const last = series.stamps[series.stamps.length - 1] as number;
      const res = await axios.get<unknown>('https://api.tidesandcurrents.noaa.gov/api/prod/datagetter', {
        params: {
          product: 'predictions',
          interval: 'hilo',
          datum: 'MSL',
          time_zone: 'gmt',
          units: 'metric',
          format: 'json',
          application: 'weather-mcp',
          station,
          begin_date: yyyymmdd(first - 24 * HOUR_MS),
          end_date: yyyymmdd(last + 24 * HOUR_MS),
        },
        timeout: 30_000,
        // G187: a 4xx other than a 403/429 throttle carries a body the classifier must read (a
        // datum refusal answers 400 in plain text), so it resolves rather than rejects.
        validateStatus: (status) => status < 500 && status !== 403 && status !== 429,
      });
      outcome = classifyCoopsBody(res.data);
    }
  } catch (err) {
    if (isOpenMeteoTransportFailure(err) || isDirectAxiosTransportFailure(err) || isCoopsThrottle(err)) {
      skipped = axios.isAxiosError(err)
        ? String(err.response?.status ?? err.code)
        : err instanceof Error
          ? err.message
          : 'transport failure';
    } else {
      throw err;
    }
  }

  if (skipped !== undefined) skipUnverified(ctx, `Modelled tide ${name}: transport failure (${skipped})`);

  // An all-null or unusable series, or no extremum, is a coverage change: fail.
  expect(series, `Open-Meteo returned no usable sea level series at ${name}`).toBeDefined();
  expect(modelled.length, `modelled extrema list is empty at ${name}`).toBeGreaterThan(0);
  expect(outcome?.kind, `CO-OPS body at ${name}`).toBe('data');
  if (series === undefined || outcome === undefined || outcome.kind !== 'data') return;
  if (outcome.product !== 'predictions') throw new Error('expected a predictions body');

  const first = series.stamps[0] as number;
  const last = series.stamps[series.stamps.length - 1] as number;
  const official = outcome.predictions.filter(
    (p) => p.timeMs >= first + EDGE_MARGIN_MS && p.timeMs <= last - EDGE_MARGIN_MS
  );
  const highs = official.filter((p) => p.kind === 'H');
  const lows = official.filter((p) => p.kind === 'L');
  console.log(
    `Live modelled tide ${name}: ${modelled.length} modelled extrema, ${highs.length} official highs and ` +
      `${lows.length} lows in span`
  );
  expect(highs.length, `no official high inside the compared span at ${name}`).toBeGreaterThanOrEqual(1);
  expect(lows.length, `no official low inside the compared span at ${name}`).toBeGreaterThanOrEqual(1);

  let worstMin = 0;
  for (const p of official) {
    const kind = p.kind === 'H' ? 'high' : 'low';
    const same = modelled.filter((m) => m.kind === kind);
    expect(same.length, `no modelled ${kind} at ${name}`).toBeGreaterThan(0);
    // Distance from the official instant to the hour window [startMs, endMs + 1 h].
    const dist = (m: TideExtremum): number =>
      p.timeMs < m.startMs
        ? m.startMs - p.timeMs
        : p.timeMs > m.endMs + HOUR_MS
          ? p.timeMs - (m.endMs + HOUR_MS)
          : 0;
    const nearest = same.reduce((a, b) => (dist(b) < dist(a) ? b : a));
    const d = dist(nearest);
    worstMin = Math.max(worstMin, Math.round(d / 60_000));
    console.log(
      `  ${name} official ${kind} ${new Date(p.timeMs).toISOString()} vs window ` +
        `${new Date(nearest.startMs).toISOString()}..${new Date(nearest.endMs + HOUR_MS).toISOString()}: ` +
        `${Math.round(d / 60_000)} min outside`
    );
    expect(
      d,
      `${name}: official ${kind} at ${new Date(p.timeMs).toISOString()} is ${Math.round(d / 60_000)} min from the nearest modelled window`
    ).toBeLessThanOrEqual(toleranceMs);
  }
  console.log(`  ${name}: largest ${worstMin} min outside (tolerance ${Math.round(toleranceMs / 60_000)} min)`);
}

describe('Modelled tide hour windows vs CO-OPS', () => {
  it('La Jolla: official highs and lows fall in or within 30 min of the nearest same-kind modelled window', async (ctx) => {
    await checkStation(ctx, {
      station: '9410230',
      name: 'La Jolla',
      lat: 32.8669,
      lon: -117.2571,
      toleranceMs: STAMP_TOLERANCE_MS,
    });
  }, 120_000);

  it('Honolulu: official highs and lows fall within 120 min of the nearest same-kind modelled window', async (ctx) => {
    await checkStation(ctx, {
      station: '1612340',
      name: 'Honolulu',
      lat: 21.3067,
      lon: -157.8645,
      toleranceMs: STATED_BAND_MS,
    });
  }, 120_000);
});
