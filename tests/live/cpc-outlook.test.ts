import { describe, it, expect } from 'vitest';
import axios, { type AxiosInstance } from 'axios';
import {
  askCpcLayers,
  cpcAnswersOrThrow,
  cpcNoteLines,
  cpcServiceAnswers,
  recordCpcBodies,
  CPC_LAYER_KEYS,
  CPC_UNUSABLE_ANSWER,
  type CpcAnswer,
  type CpcAskResult
} from '../helpers/liveCpcAsk.js';
import {
  isCpcOutlookTransportFailure,
  isDirectAxiosTransportFailure
} from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import {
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
 *
 * The map server sometimes answers HTTP 200 with an error body, and a wrong query gets the same
 * body. So an unusable answer is asked again (`tests/helpers/liveCpcAsk.ts`, at most 5 asks in one
 * attempt, 3 s apart), and it never makes the run unverified: a layer with no good answer is red.
 * Vitest tries a red test once more, with 5 new asks. A pass then shows as `(retry x1)`, with no
 * `NOTE`. When it stays red, run the file again some minutes later. Red again means that the query
 * is broken.
 */

const DAY_MS = 86_400_000;
const BASE_URL = 'https://mapservices.weather.noaa.gov';

const KANSAS_CITY = { lat: 39.1, lon: -94.58 };
const LONDON = { lat: 51.5, lon: -0.12 };

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function printNotes(result: CpcAskResult<unknown>): void {
  for (const line of cpcNoteLines(result)) console.log(line);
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
  const lastServiceBody = recordCpcBodies((service as unknown as { client: AxiosInstance }).client);

  /**
   * The point's four layers, asked again while an answer is unusable. A failure that the CPC
   * classifier refuses is thrown, so a 503 on one layer cannot hide a 404 or a shape error on
   * another (G9 fan-out clause). A wrong order is thrown too.
   */
  async function pointLayers(lat: number, lon: number): Promise<CpcAskResult<CpcOutlookLayer>> {
    const result = await askCpcLayers<CpcOutlookLayer>({
      ask: async () => cpcServiceAnswers(await service.getOutlook(lat, lon)),
      wait,
      isTransport: isCpcOutlookTransportFailure,
      lastBody: lastServiceBody
    });
    printNotes(result);
    return result;
  }

  it('answers all four layers at Kansas City, each a category or an honest empty', async (ctx) => {
    let result: CpcAskResult<CpcOutlookLayer>;
    try {
      result = await pointLayers(KANSAS_CITY.lat, KANSAS_CITY.lon);
    } catch (err) {
      // Only a spent tool budget gets here as transport; a layer's own failure is in the result.
      if (!isCpcOutlookTransportFailure(err)) throw err;
      skipUnverified(ctx, `CPC outlook Kansas City: transport failure (${(err as Error).message})`);
    }
    // Every layer that answered is checked first, also when another one did not.
    const answers = [...result.good].map(([key, { value }]) => ({ key, layer: value }));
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
    try {
      cpcAnswersOrThrow(result);
    } catch (err) {
      if (!isCpcOutlookTransportFailure(err)) throw err;
      skipUnverified(ctx, `CPC outlook Kansas City: transport failure (${(err as Error).message})`);
    }
    expect(answers).toHaveLength(4);
  });

  it('answers an honest empty for London on at least one layer', async (ctx) => {
    const answers: CpcOutlookLayer[] = [];
    try {
      answers.push(...cpcAnswersOrThrow(await pointLayers(LONDON.lat, LONDON.lon)));
    } catch (err) {
      if (!isCpcOutlookTransportFailure(err)) throw err;
      skipUnverified(ctx, `CPC outlook London: transport failure (${(err as Error).message})`);
    }
    expect(answers.some((a) => a.kind === 'empty')).toBe(true);
    console.log(`Live CPC outlook EMPTY CONTROL London: ${answers.map(describeLayer).join(' | ')}`);
  });

  it('has a newest fcst_date within 2 UTC days on every layer (G72)', async (ctx) => {
    // Each layer answers, is unverified (transport), or is a finding (D-accumulate).
    const client = axios.create({
      baseURL: BASE_URL,
      timeout: 10_000,
      maxRedirects: 0,
      // A wall-clock limit: axios's own timeout is an inactivity timer.
      adapter: withRequestDeadline()
    });
    const askLayer = async (key: string): Promise<CpcAnswer<unknown>> => {
      const layer = CPC_OUTLOOK_WINDOWS.flatMap((w) =>
        CPC_OUTLOOK_VARIABLES.map((v) => ({ key: `${w.id} ${v.id}`, service: w.service, id: v.layer }))
      ).find((l) => l.key === key);
      if (layer === undefined) throw new Error(`Unknown CPC outlook layer ${key}`);
      let data: unknown;
      try {
        const response = await client.get<unknown>(
          `/vector/rest/services/outlooks/${layer.service}/MapServer/${layer.id}/query`,
          {
            params: {
              where: '1=1',
              outFields: 'fcst_date',
              orderByFields: 'fcst_date DESC',
              resultRecordCount: '1',
              returnGeometry: 'false',
              f: 'json'
            }
          }
        );
        data = response.data;
      } catch (error) {
        return { error };
      }
      // Not the service's parser: this asks for one row of many, so a transfer-limited answer is right here.
      const body = typeof data === 'object' && data !== null ? (data as { error?: unknown; features?: unknown }) : {};
      if ('error' in body || !Array.isArray(body.features)) return { error: new Error(CPC_UNUSABLE_ANSWER) };
      return { value: (body.features[0] as { attributes?: { fcst_date?: unknown } } | undefined)?.attributes?.fcst_date };
    };
    // A timeout, a connection failure, a 429 or a 5xx is transport; any other status, a bad option
    // or another error is a finding, thrown by the loop (G9).
    const result = await askCpcLayers<unknown>({
      ask: async (openKeys) =>
        new Map(
          await Promise.all(openKeys.map(async (key): Promise<[string, CpcAnswer<unknown>]> => [key, await askLayer(key)]))
        ),
      wait,
      isTransport: isDirectAxiosTransportFailure,
      lastBody: recordCpcBodies(client)
    });
    printNotes(result);

    const newest: Array<{ key: string; fcstMs: number }> = [];
    const findings = [...result.neverAnswered.values()];
    for (const [key, { value }] of result.good) {
      if (typeof value === 'number' && Number.isFinite(value)) newest.push({ key, fcstMs: value });
      else findings.push(`no usable fcst_date on ${key}`);
    }
    const unverified = [...result.transport].map(([key, err]) => {
      const e = err as { response?: { status?: number }; code?: string };
      return `CPC freshness ${key}: transport failure (${e.response?.status ?? e.code ?? 'no code'})`;
    });
    const now = Date.now();
    // Log every answered layer first, so a failing run still shows what it read.
    for (const { key, fcstMs } of newest) {
      const ageDays = (now - fcstMs) / DAY_MS;
      console.log(
        `Live CPC outlook FRESHNESS CONTROL ${key}: newest fcst_date ${new Date(fcstMs).toISOString()} (${ageDays.toFixed(2)} days old)`
      );
    }
    expect(findings, 'CPC freshness: layers with no good answer or no usable fcst_date').toEqual([]);
    expect(newest.length + findings.length + unverified.length, 'every layer accounted for exactly once').toBe(
      CPC_LAYER_KEYS.length
    );
    for (const { key, fcstMs } of newest) {
      const ageDays = (now - fcstMs) / DAY_MS;
      expect(ageDays, `${key} newest fcst_date age in days`).toBeLessThanOrEqual(CPC_OUTLOOK_MAX_ISSUE_AGE_DAYS);
    }
    if (unverified.length > 0) skipUnverified(ctx, unverified.join('; '));
  });
});
