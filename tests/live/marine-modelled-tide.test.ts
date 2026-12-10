/**
 * Live drift guards for the modelled tide hour windows (get_marine_conditions).
 *
 * The section renders each Open-Meteo `sea_level_height_msl` extremum as an hour window
 * (`tideWindowBounds`, shared with the render). Open-Meteo does not document what its hourly stamp
 * means, so this file compares the modelled extrema with NOAA CO-OPS official hilo predictions
 * (MSL datum, GMT) at two stations, each guarding one claim the section makes. The comparison logic
 * lives in `tests/helpers/modelledTideGuard.ts`; its sensitivity is proven offline in
 * `tests/unit/modelled-tide-guard.test.ts`.
 *
 * La Jolla (9410230): the stamp-semantics guard. Every official event inside the compared span is
 * within 30 min of the nearest same-kind window, and the median of official - modelled vertex lies in
 * 15-45 min. It is red when the stamp's meaning moves by a half hour (the median band) or a whole
 * hour (the distance). `tideWindowBounds` is shared with the render, so a printed window shifted, or
 * narrowed far enough to leave an official event more than 30 min outside it, turns the distance check
 * red; a small trim may not. A widened window only shortens the distances and stays
 * green here; the offline boundary rows in `tests/unit/modelled-tide-guard.test.ts` catch it.
 * Revisit `extremumLine` in `src/utils/modelledTide.ts`, not the tolerance.
 *
 * Honolulu (1612340): the stated-band guard. It checks every window the section lists, from `now`,
 * against the stated "about two hours" band: each has a same-kind official event within 120 min. On
 * open coasts the model's own timing error puts the official event outside the window (2026-12-09:
 * up to 102 min). A red Honolulu means that stated band is no longer true: revisit the copy (and
 * STATED_BAND_MS with it), not the tolerance alone. Check the input series before changing any
 * tolerance.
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
  tideWindowBounds,
  type SeaLevelSeries,
  type TideExtremum,
} from '../../src/utils/modelledTide.js';
import { isDirectAxiosTransportFailure, isOpenMeteoTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import {
  STAMP_TOLERANCE_MS,
  STATED_BAND_MS,
  VERTEX_OFFSET_BAND_MIN,
  stampSemanticsCheck,
  statedBandCheck,
} from '../helpers/modelledTideGuard.js';

const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;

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
  mode: 'stamp' | 'band';
}

async function checkStation(
  ctx: TestContext,
  { station, name, lat, lon, mode }: StationCheck
): Promise<void> {
  let series: SeaLevelSeries | undefined;
  let modelled: TideExtremum[] = [];
  let outcome: CoopsBodyOutcome | undefined;
  let skipped: string | undefined;

  // The handler captures now before its fetch; so does the Honolulu check.
  const nowMs = Date.now();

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

  const predictions = outcome.predictions;
  const iso = (ms: number): string => new Date(ms).toISOString();
  const win = (w: TideExtremum): string => {
    const bounds = tideWindowBounds(w);
    return `${iso(bounds.startMs)}..${iso(bounds.endMs)}`;
  };

  if (mode === 'stamp') {
    const r = stampSemanticsCheck(series, predictions);
    if (r.span !== undefined) console.log(`  ${name}: compared span ${iso(r.span.fromMs)}..${iso(r.span.toMs)}`);
    console.log(
      `Live modelled tide ${name}: ${modelled.length} modelled extrema, ${r.highs} official highs and ` +
        `${r.lows} lows in span`
    );
    for (const p of r.pairs) {
      console.log(
        `  ${name} official ${p.official.kind === 'H' ? 'high' : 'low'} ${iso(p.official.timeMs)} vs window ` +
          `${win(p.window)}: ${Math.round(p.distanceMs / MIN_MS)} min outside, official - vertex ` +
          `${p.vertexOffsetMin === undefined ? 'n/a' : Math.round(p.vertexOffsetMin)} min`
      );
    }
    const worstMin = r.pairs.reduce((m, p) => Math.max(m, Math.round(p.distanceMs / MIN_MS)), 0);
    const med = r.medianVertexOffsetMin;
    console.log(
      `  ${name}: median official - vertex ${med === undefined ? 'n/a' : Math.round(med)} min ` +
        `(band ${VERTEX_OFFSET_BAND_MIN.min}-${VERTEX_OFFSET_BAND_MIN.max}), largest ${worstMin} min outside ` +
        `(tolerance ${Math.round(STAMP_TOLERANCE_MS / MIN_MS)} min)`
    );
    expect(r.highs, `no official high inside the compared span at ${name}`).toBeGreaterThanOrEqual(1);
    expect(r.lows, `no official low inside the compared span at ${name}`).toBeGreaterThanOrEqual(1);
    expect(
      r.distanceFailures.map((f) => f.message),
      `${name}: official events outside tolerance`
    ).toEqual([]);
    expect(
      r.medianInBand,
      `${name}: median official - vertex is ${med === undefined ? 'undefined' : Math.round(med)} min, ` +
        `outside the band ${VERTEX_OFFSET_BAND_MIN.min}-${VERTEX_OFFSET_BAND_MIN.max} min`
    ).toBe(true);
    return;
  }

  const r = statedBandCheck(series, predictions, nowMs);
  expect(r.nowInSeries, `${name}: now is outside the Open-Meteo series`).toBe(true);
  expect(
    r.smallRange,
    `${name}: the section would print the small-range line (range ${r.smallRangeM} m) and list no window: a coverage change`
  ).toBe(false);
  console.log(`Live modelled tide ${name}: ${modelled.length} modelled extrema, ${r.windows.length} listed windows`);
  for (const w of r.windows) {
    console.log(
      `  ${name} listed ${w.window.kind} window ${win(w.window)}: ` +
        (w.nearest === undefined || w.distanceMs === undefined
          ? 'no official event'
          : `nearest official ${iso(w.nearest.timeMs)}, ${Math.round(w.distanceMs / MIN_MS)} min outside`)
    );
  }
  const worstMin = r.windows.reduce((m, w) => Math.max(m, Math.round((w.distanceMs ?? 0) / MIN_MS)), 0);
  console.log(
    `  ${name}: largest ${worstMin} min outside across ${r.windows.length} listed windows ` +
      `(stated band ${Math.round(STATED_BAND_MS / MIN_MS)} min)`
  );
  expect(r.windows.length, `no listed window at ${name}`).toBeGreaterThanOrEqual(1);
  expect(r.failures.map((f) => f.message), `${name}: listed windows outside the stated band`).toEqual([]);
}

describe('Modelled tide hour windows vs CO-OPS', () => {
  it('La Jolla: official highs and lows fall within 30 min of the nearest same-kind window, and the median official - vertex lies in 15-45 min', async (ctx) => {
    await checkStation(ctx, {
      station: '9410230',
      name: 'La Jolla',
      lat: 32.8669,
      lon: -117.2571,
      mode: 'stamp',
    });
  }, 120_000);

  it('Honolulu: every listed window has a same-kind official high or low within 120 min', async (ctx) => {
    await checkStation(ctx, {
      station: '1612340',
      name: 'Honolulu',
      lat: 21.3067,
      lon: -157.8645,
      mode: 'band',
    });
  }, 120_000);
});
