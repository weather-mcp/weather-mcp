import { describe, it, expect } from 'vitest';
import axios from 'axios';
import {
  fanOutFailureToThrow,
  isCpcOutlookTransportFailure,
  isDirectAxiosTransportFailure
} from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import {
  CPC_OUTLOOK_LAYERS,
  CPC_OUTLOOK_MAX_ISSUE_AGE_DAYS,
  CPC_OUTLOOK_VARIABLES,
  CPC_OUTLOOK_WINDOWS,
  type CpcOutlookLayer
} from '../../src/utils/cpcOutlook.js';

/**
 * Live CPC 6-10 and 8-14 day outlooks (never in `npm test`). Read with
 * `--reporter=verbose --silent=false` (G175) and require the POSITIVE CONTROL lines.
 * Skips only on the classifiers in `tests/helpers/liveServiceTransport.ts`; rethrows everything else (G9).
 * The service tests use `isCpcOutlookTransportFailure`. The freshness check is a test-only
 * direct request (no service mapper), so it uses `isDirectAxiosTransportFailure`: a frozen
 * layer answers 200 with a well-formed body, so only the clock tells it apart (G72).
 */

const DAY_MS = 86_400_000;
const BASE_URL = 'https://mapservices.weather.noaa.gov';

const KANSAS_CITY = { lat: 39.1, lon: -94.58 };
const LONDON = { lat: 51.5, lon: -0.12 };

/** The window and variable order the service must answer in. */
const EXPECTED_ORDER = CPC_OUTLOOK_LAYERS.map((l) => `${l.window} ${l.variable}`);

/**
 * The point's four layers in order. When any layer failed, it throws the first failure the CPC
 * classifier refuses, else the first (all transport) failure, so a skippable 503 on one layer
 * cannot hide a 404 or a shape error on another (G9 fan-out clause). A wrong order throws a plain
 * Error, which no classifier accepts, so it is rethrown and fails the test (G9).
 */
async function pointLayers(service: CpcOutlookService, lat: number, lon: number): Promise<CpcOutlookLayer[]> {
  const results = await service.getOutlook(lat, lon);
  const order = results.map((r) => `${r.window} ${r.variable}`);
  if (order.join('|') !== EXPECTED_ORDER.join('|')) {
    throw new Error(`CPC outlook layer order changed: ${order.join(' | ')}`);
  }
  const failures = results.flatMap((r) => ('error' in r ? [r.error] : []));
  if (failures.length > 0) {
    throw fanOutFailureToThrow(failures, isCpcOutlookTransportFailure);
  }
  return results.map((r) => {
    if ('error' in r) throw r.error;
    return r.layer;
  });
}

function describeLayer(layer: CpcOutlookLayer): string {
  if (layer.kind === 'empty') return 'empty';
  return (
    `${layer.cat} ${Math.round(layer.prob)}% ` +
    `${new Date(layer.startMs).toISOString().slice(0, 10)}..${new Date(layer.endMs).toISOString().slice(0, 10)} ` +
    `issued ${new Date(layer.issuedMs).toISOString().slice(0, 10)}`
  );
}

describe('Live CPC extended outlooks', () => {
  const service = new CpcOutlookService();

  it('answers all four layers at Kansas City, each a category or an honest empty', async (ctx) => {
    const answers: Array<{ key: string; layer: CpcOutlookLayer }> = [];
    try {
      const layers = await pointLayers(service, KANSAS_CITY.lat, KANSAS_CITY.lon);
      CPC_OUTLOOK_LAYERS.forEach((l, i) => answers.push({ key: `${l.window} ${l.variable}`, layer: layers[i] }));
    } catch (err) {
      if (!isCpcOutlookTransportFailure(err)) throw err;
      skipUnverified(ctx, `CPC outlook Kansas City: transport failure (${(err as Error).message})`);
    }
    expect(answers).toHaveLength(4);
    const todayUtcMs = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    for (const { key, layer } of answers) {
      expect(['category', 'empty'], key).toContain(layer.kind);
      if (layer.kind === 'category') {
        expect(layer.endMs, `${key} end_date not before today`).toBeGreaterThanOrEqual(todayUtcMs);
        expect(layer.startMs).toBeLessThanOrEqual(layer.endMs);
      }
    }
    for (const { key, layer } of answers) {
      console.log(`Live CPC outlook POSITIVE CONTROL Kansas City ${key}: ${describeLayer(layer)}`);
    }
  });

  it('answers an honest empty for London on at least one layer', async (ctx) => {
    const answers: CpcOutlookLayer[] = [];
    try {
      answers.push(...(await pointLayers(service, LONDON.lat, LONDON.lon)));
    } catch (err) {
      if (!isCpcOutlookTransportFailure(err)) throw err;
      skipUnverified(ctx, `CPC outlook London: transport failure (${(err as Error).message})`);
    }
    expect(answers.some((a) => a.kind === 'empty')).toBe(true);
    console.log(`Live CPC outlook EMPTY CONTROL London: ${answers.map(describeLayer).join(' | ')}`);
  });

  it('has a newest fcst_date within 2 UTC days on every layer (G72)', async (ctx) => {
    // One try per layer (D-accumulate): each layer answers, is unverified (transport), or is a finding.
    const newest: Array<{ key: string; fcstMs: number }> = [];
    const unverified: string[] = [];
    const findings: string[] = [];
    for (const w of CPC_OUTLOOK_WINDOWS) {
      for (const v of CPC_OUTLOOK_VARIABLES) {
        const key = `${w.id} ${v.id}`;
        let data: unknown;
        try {
          const response = await axios.get(
            `${BASE_URL}/vector/rest/services/outlooks/${w.service}/MapServer/${v.layer}/query`,
            {
              params: {
                where: '1=1',
                outFields: 'fcst_date',
                orderByFields: 'fcst_date DESC',
                resultRecordCount: '1',
                returnGeometry: 'false',
                f: 'json'
              },
              timeout: 10_000,
              maxRedirects: 0
            }
          );
          data = response.data;
        } catch (err) {
          // A timeout, a connection failure, a 429 or a 5xx is transport; any other status, a bad option
          // or a shape error is a finding (G9).
          if (!isDirectAxiosTransportFailure(err)) throw err;
          const e = err as unknown as { response?: { status?: number }; code?: string };
          unverified.push(`CPC freshness ${key}: transport failure (${e.response?.status ?? e.code ?? 'no code'})`);
          continue;
        }
        const body = data as { features?: Array<{ attributes?: { fcst_date?: unknown } }> };
        const fcst = body.features?.[0]?.attributes?.fcst_date;
        if (typeof fcst !== 'number' || !Number.isFinite(fcst)) {
          findings.push(`no usable fcst_date on ${w.id} ${v.id}`);
          continue;
        }
        newest.push({ key, fcstMs: fcst });
      }
    }
    const now = Date.now();
    // Log every answered layer first, so a failing run still shows what it read.
    for (const { key, fcstMs } of newest) {
      const ageDays = (now - fcstMs) / DAY_MS;
      console.log(
        `Live CPC outlook FRESHNESS CONTROL ${key}: newest fcst_date ${new Date(fcstMs).toISOString()} (${ageDays.toFixed(2)} days old)`
      );
    }
    expect(findings, 'CPC freshness: layers that answered with no usable fcst_date').toEqual([]);
    expect(newest.length + findings.length + unverified.length, 'every layer accounted for exactly once').toBe(4);
    for (const { key, fcstMs } of newest) {
      const ageDays = (now - fcstMs) / DAY_MS;
      expect(ageDays, `${key} newest fcst_date age in days`).toBeLessThanOrEqual(CPC_OUTLOOK_MAX_ISSUE_AGE_DAYS);
    }
    if (unverified.length > 0) skipUnverified(ctx, unverified.join('; '));
  });
});
