/**
 * Live smoke test for the ECCC MSC GeoMet AQHI collections (GOTCHAS G9, G47, R4).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * Two kinds of request:
 * - through `EcccAqhiService` and the pure parsers, asserting what production parses;
 * - a few bounded raw requests that read wire fields the parsed types do not carry
 *   (`numberMatched`, `latest`) and the upstream's refusal of `properties=forecast_period`.
 *
 * Skips (reported skipped, with the reason as its note) only on the service's own fixed transport messages, or on a raw axios
 * transport failure (`isDirectAxiosTransportFailure`). Anything else is rethrown. Every `expect`
 * sits after its `try/catch`.
 */
import { describe, it, expect } from 'vitest';
import axios, { type AxiosResponse } from 'axios';
import { isDirectAxiosTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { EcccAqhiService, type AqhiStationList } from '../../src/services/ecccAqhi.js';
import {
  AQHI_STATION_LIST_LIMIT,
  parseAqhiObservation,
  parseAqhiPeriodForecast,
} from '../../src/utils/ecccAqhi.js';

const BASE = 'https://api.weather.gc.ca/collections';
/** Positive control: Toronto Downtown publishes observations and period forecasts (G47). */
const TORONTO = 'FCWYG';
/** Montréal: a forecast community with no observation feed (Québec publishes none to ECCC). */
const MONTREAL = 'EHHUN';

/** The service's fixed transport messages, matched exactly (G9). */
const AQHI_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'ECCC AQHI request timed out',
  'Unable to connect to the ECCC AQHI API',
  'ECCC AQHI rate limit exceeded',
]);
const AQHI_SERVER_ERROR = /^ECCC AQHI server error \(status 5\d\d\)$/;

function isAqhiTransportFailure(err: unknown): boolean {
  return (
    err instanceof Error &&
    (AQHI_TRANSPORT_MESSAGES.has(err.message) || AQHI_SERVER_ERROR.test(err.message))
  );
}

/** One bounded raw request: 10 s, no redirects, 1 MiB, every status resolved (the test reads it). */
function rawGet(path: string, params: Record<string, unknown>): Promise<AxiosResponse<unknown>> {
  return axios.get<unknown>(`${BASE}${path}`, {
    params,
    timeout: 10_000,
    maxRedirects: 0,
    maxContentLength: 1024 * 1024,
    headers: { Accept: 'application/json', 'User-Agent': 'weather-mcp-live-test' },
    validateStatus: () => true,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The properties of the first feature of a raw body, or undefined. */
function firstProperties(body: unknown): Record<string, unknown> | undefined {
  if (!isRecord(body) || !Array.isArray(body.features)) return undefined;
  const first: unknown = body.features[0];
  if (!isRecord(first) || !isRecord(first.properties)) return undefined;
  return first.properties;
}

describe('Live ECCC AQHI', () => {
  it('the community list parses complete and contains Toronto Downtown', async (ctx) => {
    const service = new EcccAqhiService();
    // Two independent legs (D3): each asserts when it answered, then the test skips naming the rest.
    const unverified: string[] = [];
    let list: AqhiStationList | undefined;
    let raw: AxiosResponse<unknown> | undefined;
    try {
      list = await service.getStations();
    } catch (err) {
      if (!isAqhiTransportFailure(err)) throw err;
      unverified.push(`ECCC AQHI station list (service): transport failure (${(err as Error).message})`);
    }
    try {
      raw = await rawGet('/aqhi-stations/items', {
        f: 'json',
        limit: AQHI_STATION_LIST_LIMIT,
        properties: 'location_id,location_name_en',
      });
    } catch (err) {
      if (!isDirectAxiosTransportFailure(err)) throw err;
      unverified.push(`ECCC AQHI station list (raw): transport failure (${(err as Error).message})`);
    }
    if (list !== undefined) {
      console.log(`ECCC AQHI live: ${list.stations.length} communities parsed, ${list.dropped} dropped`);
      expect(list.stations.length).toBeGreaterThan(0);
      expect(list.dropped).toBe(0);
      expect(list.stations.some((s) => s.id === TORONTO)).toBe(true);
    }
    if (raw !== undefined && raw.status !== 429 && raw.status < 500) {
      expect(raw.status).toBe(200);
      const body = raw.data;
      expect(isRecord(body)).toBe(true);
      const features = isRecord(body) && Array.isArray(body.features) ? body.features : [];
      const matched = isRecord(body) ? body.numberMatched : undefined;
      console.log(`ECCC AQHI live: numberMatched ${String(matched)}, features ${features.length}`);
      expect(typeof matched).toBe('number');
      expect(matched).toBe(features.length);
      if (list !== undefined) expect(list.stations.length + list.dropped).toBe(features.length);
    } else if (raw !== undefined) {
      unverified.push(`ECCC AQHI station list (raw): HTTP ${raw.status}`);
    }
    if (unverified.length > 0) skipUnverified(ctx, unverified.join('; '));
  });

  it("Toronto's latest observation is current and carries latest: true on the wire", async (ctx) => {
    const service = new EcccAqhiService();
    const unverified: string[] = [];
    let body: unknown;
    let raw: AxiosResponse<unknown> | undefined;
    try {
      body = await service.getLatestObservation(TORONTO);
    } catch (err) {
      if (!isAqhiTransportFailure(err)) throw err;
      unverified.push(`ECCC AQHI Toronto observation (service): transport failure (${(err as Error).message})`);
    }
    try {
      raw = await rawGet('/aqhi-observations-realtime/items', { f: 'json', location_id: TORONTO, latest: true });
    } catch (err) {
      if (!isDirectAxiosTransportFailure(err)) throw err;
      unverified.push(`ECCC AQHI Toronto observation (raw): transport failure (${(err as Error).message})`);
    }
    if (body !== undefined) {
      const part = parseAqhiObservation(body, TORONTO, Date.now());
      console.log('ECCC AQHI live: Toronto observation', JSON.stringify(part));
      expect(['value', 'stale']).toContain(part.state);
      if (part.state === 'value' || part.state === 'stale') {
        expect(Number.isFinite(part.observation.aqhi)).toBe(true);
        expect(part.observation.observedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      }
    }
    if (raw !== undefined && raw.status !== 429 && raw.status < 500) {
      expect(raw.status).toBe(200);
      const props = firstProperties(raw.data);
      expect(props).toBeDefined();
      expect(typeof props?.observation_datetime).toBe('string');
      expect(typeof props?.aqhi).toBe('number');
      expect(props?.latest).toBe(true);
    } else if (raw !== undefined) {
      unverified.push(`ECCC AQHI Toronto observation (raw): HTTP ${raw.status}`);
    }
    if (unverified.length > 0) skipUnverified(ctx, unverified.join('; '));
  });

  it('Montréal answers an honest empty observation page', async (ctx) => {
    const service = new EcccAqhiService();
    let body: unknown;
    try {
      body = await service.getLatestObservation(MONTREAL);
    } catch (err) {
      if (!isAqhiTransportFailure(err)) throw err;
      skipUnverified(ctx, `ECCC AQHI Montréal observation: transport failure (${(err as Error).message})`);
    }
    if (body !== undefined) {
      const features = isRecord(body) && Array.isArray(body.features) ? body.features : undefined;
      console.log(`ECCC AQHI live: Montréal observation features ${String(features?.length)}`);
      expect(features).toEqual([]);
      expect(parseAqhiObservation(body, MONTREAL, Date.now())).toEqual({ state: 'none' });
    }
  });

  it("Toronto's latest period forecast has period keys and a forecast_type", async (ctx) => {
    const service = new EcccAqhiService();
    let body: unknown;
    try {
      body = await service.getLatestPeriodForecast(TORONTO);
    } catch (err) {
      if (!isAqhiTransportFailure(err)) throw err;
      skipUnverified(ctx, `ECCC AQHI Toronto forecast: transport failure (${(err as Error).message})`);
    }
    if (body !== undefined) {
      const props = firstProperties(body);
      expect(props).toBeDefined();
      expect(typeof props?.forecast_type).toBe('string');
      const periods = props?.forecast_period;
      expect(isRecord(periods)).toBe(true);
      const keys = isRecord(periods) ? Object.keys(periods).filter((k) => /^period_\d+$/.test(k)) : [];
      console.log(`ECCC AQHI live: Toronto forecast_type ${String(props?.forecast_type)}, periods ${keys.join(',')}`);
      expect(keys.length).toBeGreaterThan(0);
      const part = parseAqhiPeriodForecast(body, TORONTO, Date.now());
      expect(['value', 'stale']).toContain(part.state);
      if (part.state === 'value' || part.state === 'stale') {
        expect(part.forecast.periods.length).toBe(keys.length);
      }
    }
  });

  it('properties=forecast_period answers 400 (why the service sends no properties= there)', async (ctx) => {
    let raw: AxiosResponse<unknown> | undefined;
    try {
      raw = await rawGet('/aqhi-forecasts-realtime/items', {
        f: 'json',
        location_id: TORONTO,
        aqhi_type: 'AQHI-Forecast-Period',
        properties: 'forecast_period',
        limit: 1,
      });
    } catch (err) {
      if (!isDirectAxiosTransportFailure(err)) throw err;
      skipUnverified(ctx, `ECCC AQHI forecast_period probe: transport failure (${(err as Error).message})`);
    }
    if (raw !== undefined && raw.status !== 429 && raw.status < 500) {
      console.log(`ECCC AQHI live: properties=forecast_period status ${raw.status}`);
      expect(raw.status).toBe(400);
    } else if (raw !== undefined) {
      skipUnverified(ctx, `ECCC AQHI forecast_period probe: HTTP ${raw.status}`);
    }
  });
});
