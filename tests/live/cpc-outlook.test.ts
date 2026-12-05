import { describe, it, expect } from 'vitest';
import axios from 'axios';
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
 * Skips only on the service's own fixed transport strings; rethrows everything else (G9).
 * The freshness check is a test-only direct request: a frozen layer answers 200 with a
 * well-formed body, so only the clock tells it apart (G72).
 */
const TRANSPORT = new Set([
  'CPC outlook request timed out',
  'Unable to connect to the CPC outlook service',
  'CPC outlook unreachable'
]);

function isTransport(err: unknown): boolean {
  return err instanceof Error && TRANSPORT.has(err.message);
}

const DAY_MS = 86_400_000;
const BASE_URL = 'https://mapservices.weather.noaa.gov';

const KANSAS_CITY = { lat: 39.1, lon: -94.58 };
const LONDON = { lat: 51.5, lon: -0.12 };

/** The point's four layers in order; throws the first failed layer's error. */
async function pointLayers(service: CpcOutlookService, lat: number, lon: number): Promise<CpcOutlookLayer[]> {
  const results = await service.getOutlook(lat, lon);
  expect(results.map((r) => `${r.window} ${r.variable}`)).toEqual(
    CPC_OUTLOOK_LAYERS.map((l) => `${l.window} ${l.variable}`)
  );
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

  it('answers all four layers at Kansas City, each a category or an honest empty', async () => {
    const answers: Array<{ key: string; layer: CpcOutlookLayer }> = [];
    try {
      const layers = await pointLayers(service, KANSAS_CITY.lat, KANSAS_CITY.lon);
      CPC_OUTLOOK_LAYERS.forEach((l, i) => answers.push({ key: `${l.window} ${l.variable}`, layer: layers[i] }));
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn(`Live CPC outlook: transport failure, skipped (${(err as Error).message})`);
      return;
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

  it('answers an honest empty for London on at least one layer', async () => {
    const answers: CpcOutlookLayer[] = [];
    try {
      answers.push(...(await pointLayers(service, LONDON.lat, LONDON.lon)));
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn(`Live CPC outlook: transport failure, skipped (${(err as Error).message})`);
      return;
    }
    expect(answers.some((a) => a.kind === 'empty')).toBe(true);
    console.log(`Live CPC outlook EMPTY CONTROL London: ${answers.map(describeLayer).join(' | ')}`);
  });

  it('has a newest fcst_date within 2 UTC days on every layer (G72)', async () => {
    const newest: Array<{ key: string; fcstMs: number }> = [];
    try {
      for (const w of CPC_OUTLOOK_WINDOWS) {
        for (const v of CPC_OUTLOOK_VARIABLES) {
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
          const body = response.data as { features?: Array<{ attributes?: { fcst_date?: unknown } }> };
          const fcst = body.features?.[0]?.attributes?.fcst_date;
          if (typeof fcst !== 'number' || !Number.isFinite(fcst)) {
            throw new Error(`CPC freshness probe: no usable fcst_date on ${w.id} ${v.id}`);
          }
          newest.push({ key: `${w.id} ${v.id}`, fcstMs: fcst });
        }
      }
    } catch (err) {
      // axios errors with no HTTP answer are transport; a status or a shape error is a finding (G9).
      const e = err as { isAxiosError?: boolean; response?: unknown; code?: string };
      if (!(e.isAxiosError === true && e.response === undefined)) throw err;
      console.warn(`Live CPC outlook freshness: transport failure, skipped (${e.code ?? 'no code'})`);
      return;
    }
    expect(newest).toHaveLength(4);
    const now = Date.now();
    for (const { key, fcstMs } of newest) {
      const ageDays = (now - fcstMs) / DAY_MS;
      expect(ageDays, `${key} newest fcst_date age in days`).toBeLessThanOrEqual(CPC_OUTLOOK_MAX_ISSUE_AGE_DAYS);
      console.log(
        `Live CPC outlook FRESHNESS CONTROL ${key}: newest fcst_date ${new Date(fcstMs).toISOString()} (${ageDays.toFixed(2)} days old)`
      );
    }
  });
});
