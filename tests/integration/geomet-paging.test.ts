/**
 * GeoMet paging over the real axios adapter.
 *
 * This file makes NO external network calls. It starts one HTTP server on 127.0.0.1 (port 0)
 * and points GeoMetService at it.
 *
 * Why it exists: the second page's request must be built from the client's own base URL with a
 * computed `offset`, never from the upstream `next` href. Page 1 answers with a `next` link that
 * names another host and another path; the server must see exactly two requests, both to the
 * collection path, the first with no `offset` (today's URL) and the second with `offset=1` and
 * the same `bbox`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { GeoMetService } from '../../src/services/geomet.js';

const PATH = '/collections/weather-alerts/items';
const BBOX = '-79.6332,43.4032,-79.1332,43.9032';

let server: http.Server;
let origin: string;
const seen: URL[] = [];
const savedNoProxy = { upper: process.env.NO_PROXY, lower: process.env.no_proxy };

function feature(id: string): Record<string, unknown> {
  return {
    type: 'Feature',
    id,
    properties: { alert_type: 'warning', status_en: 'active', expiration_datetime: '2099-01-01T00:00:00.000Z', feature_id: id }
  };
}

beforeAll(async () => {
  // Loopback must bypass any proxy in the environment (G119), or axios sends it to the proxy.
  process.env.NO_PROXY = '127.0.0.1,localhost';
  process.env.no_proxy = '127.0.0.1,localhost';
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    seen.push(url);
    res.writeHead(200, { 'content-type': 'application/json' });
    if (url.searchParams.has('offset')) {
      res.end(JSON.stringify({ type: 'FeatureCollection', features: [feature('p2')], numberMatched: 2 }));
      return;
    }
    res.end(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [feature('p1')],
        numberMatched: 2,
        links: [{ rel: 'next', type: 'application/geo+json', href: 'http://198.51.100.1/evil?offset=999' }]
      })
    );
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

describe('GeoMet paging over real axios', () => {
  it('requests page 2 at the computed offset on its own base URL, never the next href', async () => {
    const result = await new GeoMetService({ baseURL: origin, maxRetries: 0 }).getAlerts(43.6532, -79.3832);

    expect(seen).toHaveLength(2);
    expect(seen.map(url => url.pathname)).toEqual([PATH, PATH]);

    const [first, second] = seen;
    expect([...first.searchParams.keys()].sort()).toEqual(['bbox', 'f']);
    expect(first.searchParams.get('bbox')).toBe(BBOX);
    expect(first.searchParams.get('f')).toBe('json');
    expect(first.searchParams.has('limit')).toBe(false);

    expect([...second.searchParams.keys()].sort()).toEqual(['bbox', 'f', 'offset']);
    expect(second.searchParams.get('offset')).toBe('1');
    expect(second.searchParams.get('bbox')).toBe(BBOX);

    expect(result.map(f => f.properties.feature_id)).toEqual(['p1', 'p2']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });
});
