/**
 * Environment Agency gauge body-shape refusal against the real axios adapter.
 *
 * This file makes NO external network calls. It starts one HTTP server on
 * 127.0.0.1 (port 0) and points EnvironmentAgencyService at it.
 *
 * Why it exists: a real bodiless 200 reaches the check as '' (G111), not null, and
 * an HTML page reaches it as a string; no stubbed adapter proves that. Each refusal
 * asserts the exact fixed message after exactly one request, then that the same
 * service instance answers correctly once the server recovers.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// The cache must be on, or the recovery step could not show that a refusal is not kept.
vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'true';
});

import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';

type Mode = 'empty' | 'html' | 'good';

const MESSAGE = 'Environment Agency flood-monitoring response is not usable';
const MEASURE = 'https://environment.data.gov.uk/flood-monitoring/id/measures/DET1-level-stage-m';
const STATION = { notation: 'DET1', riverName: 'River Detail' };
const DATE_TIME = '2026-01-01T00:00:00Z';

let server: http.Server;
let origin: string;
let mode: Mode = 'good';
let requests: string[] = [];
const savedNoProxy = { upper: process.env.NO_PROXY, lower: process.env.no_proxy };

function goodBody(path: string): unknown {
  switch (path) {
    case '/id/stations':
      return { items: [STATION] };
    case '/data/readings':
      return { items: [{ measure: MEASURE, dateTime: DATE_TIME, value: 1.5 }] };
    default:
      return { items: { stageScale: { typicalRangeLow: 0.4, typicalRangeHigh: 2 } } };
  }
}

beforeAll(async () => {
  // Loopback must bypass any proxy in the environment (G119), or axios sends it to the proxy.
  process.env.NO_PROXY = '127.0.0.1,localhost';
  process.env.no_proxy = '127.0.0.1,localhost';
  server = http.createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    requests.push(path);
    switch (mode) {
      case 'empty':
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end();
        return;
      case 'html':
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body>Maintenance</body></html>');
        return;
      case 'good':
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(goodBody(path)));
        return;
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const [key, value] of [['NO_PROXY', savedNoProxy.upper], ['no_proxy', savedNoProxy.lower]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

beforeEach(() => {
  requests = [];
});

const fetchers: Array<{
  name: string;
  path: string;
  call: (service: EnvironmentAgencyService) => Promise<unknown>;
  answer: unknown;
}> = [
  {
    name: 'station list',
    path: '/id/stations',
    call: (service) => service.getStationsNear(53.96, -1.08, 25),
    answer: { stations: [STATION], truncated: false }
  },
  {
    name: 'latest readings',
    path: '/data/readings',
    call: (service) => service.getLatestLevelReadings(),
    answer: { readings: new Map([[MEASURE, { dateTime: DATE_TIME, value: 1.5 }]]), truncated: false }
  },
  {
    name: 'station detail',
    path: '/id/stations/DET1',
    call: (service) => service.getStationDetail('DET1'),
    answer: { typicalRangeLow: 0.4, typicalRangeHigh: 2 }
  }
];

describe('Environment Agency gauges refuse a wrong-shaped 200 over real axios', () => {
  for (const fetcher of fetchers) {
    for (const bad of ['html', 'empty'] as const) {
      it(`${fetcher.name}: ${bad} 200 is refused after one request, and the next good answer is used`, async () => {
        const service = new EnvironmentAgencyService({ baseUrl: origin });

        mode = bad;
        await expect(fetcher.call(service)).rejects.toThrow(new Error(MESSAGE));
        expect(requests).toEqual([fetcher.path]);

        mode = 'good';
        await expect(fetcher.call(service)).resolves.toEqual(fetcher.answer);
        expect(requests).toEqual([fetcher.path, fetcher.path]);
      });
    }
  }
});
