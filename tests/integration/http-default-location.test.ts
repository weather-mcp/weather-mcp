/**
 * End to end over HTTP: a remote caller never reads the operator's WEATHER_DEFAULT_LOCATION.
 *
 * Its own file because the tools/list hint is computed at module load, and every other
 * HTTP test pins the default to '' (tests/integration/http-app.test.ts). Here the default
 * is a sentinel the geocoder cannot match, so row 2 reaches the not-geocodable variant.
 * The harness is a minimal copy of http-app.test.ts's; loopback only (G119). The app is
 * reached by its own 127.0.0.1 Host, which PUBLIC_URL names (undici drops a caller Host, G139).
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OAuthMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';

const SENTINEL = 'Sentinelton 4K8R';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'http-default-location-test';
  process.env.WEATHER_DEFAULT_LOCATION = 'Sentinelton 4K8R';
});

// Import only the modules under test, never src/index.ts or src/http.ts (G61).
import { createHttpApp } from '../../src/server/httpApp.js';
import { createTokenVerifier } from '../../src/server/tokenVerifier.js';
import { parseHttpConfig, type HttpConfig } from '../../src/config/http.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { createTestIssuer, type TestIssuer } from '../helpers/oauthTestIssuer.js';

const ISSUER = 'http://localhost/issuer';
const PUBLIC_URL = 'http://127.0.0.1/mcp';
const MCP_HEADERS = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };

const REMOTE_HINT =
  ' If the user does not specify a location, omit all location parameters — the server\'s configured default location is used.';
const REMOTE_NOT_GEOCODABLE =
  'The server\'s configured default location (WEATHER_DEFAULT_LOCATION) could not be resolved: ' +
  'it is not a saved location alias, a "lat,lon" pair, or a geocodable place name. ' +
  'The server\'s operator must correct it.';

let issuer: TestIssuer;
let storeDir: string;
let server: HttpServer;
let base: string;

function configFor(): HttpConfig {
  const parsed = parseHttpConfig({ WEATHER_HTTP_PUBLIC_URL: PUBLIC_URL, WEATHER_OAUTH_ISSUER: ISSUER });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.config;
}

function metadataFor(iss: string): OAuthMetadata {
  return {
    issuer: iss,
    authorization_endpoint: `${iss}/authorize`,
    token_endpoint: `${iss}/token`,
    response_types_supported: ['code']
  };
}

async function post(body: unknown): Promise<Response> {
  const marker = await issuer.sign({
    claims: { iss: ISSUER, aud: PUBLIC_URL, sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 300 }
  });
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${marker}` },
    body: JSON.stringify(body)
  });
}

beforeAll(async () => {
  issuer = await createTestIssuer();
  storeDir = mkdtempSync(join(tmpdir(), 'http-default-location-'));
  const config = configFor();
  const verifier = createTokenVerifier({ issuer: ISSUER, audience: config.publicUrl.href, getKey: issuer.getKey });
  const app = createHttpApp({
    config,
    verifier,
    oauthMetadata: metadataFor(ISSUER),
    locationStore: new LocationStore(join(storeDir, 'locations.json'))
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(storeDir, { recursive: true, force: true });
});

describe('http app: the configured default location stays off the wire', () => {
  it('1. tools/list carries the remote hint and not the configured value', async () => {
    const res = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SENTINEL);
    const parsed = JSON.parse(text) as {
      result: { tools: Array<{ name: string; inputSchema: { properties?: Record<string, { description?: string }> } }> };
    };
    const forecast = parsed.result.tools.find(t => t.name === 'get_forecast');
    const description = forecast?.inputSchema.properties?.latitude?.description ?? '';
    expect(description.endsWith(REMOTE_HINT)).toBe(true);
  });

  it('2. a call with no location and an unresolvable default fails without naming the value', async () => {
    // Prototype stub: without it the loopback guard turns the geocode into ENONLOOPBACK,
    // the geocoder-down variant, which is not the row under test (G70).
    const geocode = vi.spyOn(GeocodingService.prototype, 'geocode').mockResolvedValue([]);
    const res = await post({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'get_forecast', arguments: {} }
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(SENTINEL);
    const body = JSON.parse(text) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0]?.text).toBe(`Error: ${REMOTE_NOT_GEOCODABLE}`);
  });
});
