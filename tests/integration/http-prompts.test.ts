/**
 * The HTTP entry serves the instructions and the prompts behind the same bearer auth as
 * the tools (T3 of .devdocs/plan-mcp-prompts-impl.md). Loopback only (G119): the app
 * listens on 127.0.0.1 port 0 over a local JWKS and is driven with Node's fetch.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OAuthMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'standard';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'http-prompts-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { createHttpApp } from '../../src/server/httpApp.js';
import { createTokenVerifier } from '../../src/server/tokenVerifier.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { SERVER_INSTRUCTIONS } from '../../src/server/prompts.js';
import { parseHttpConfig, type HttpConfig } from '../../src/config/http.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { createTestIssuer, type TestIssuer } from '../helpers/oauthTestIssuer.js';

const ISSUER = 'http://localhost/issuer';
const PUBLIC_URL = 'http://127.0.0.1/mcp';
const MCP_HEADERS = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
const now = (): number => Math.floor(Date.now() / 1000);

let issuer: TestIssuer;
let storeDir: string;
let server: HttpServer;
let base: string;
let bearer: string;

function configFor(): HttpConfig {
  const parsed = parseHttpConfig({ WEATHER_HTTP_PUBLIC_URL: PUBLIC_URL, WEATHER_OAUTH_ISSUER: ISSUER });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.config;
}

const metadata: OAuthMetadata = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  response_types_supported: ['code']
};

async function post(body: unknown, token?: string): Promise<Response> {
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { ...MCP_HEADERS, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body)
  });
}

interface Rpc {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function rpc(method: string, params?: unknown): Promise<{ status: number; body: Rpc }> {
  const res = await post({ jsonrpc: '2.0', id: 1, method, ...(params !== undefined ? { params } : {}) }, bearer);
  return { status: res.status, body: (await res.json()) as Rpc };
}

beforeAll(async () => {
  issuer = await createTestIssuer();
  storeDir = mkdtempSync(join(tmpdir(), 'http-prompts-test-'));
  const config = configFor();
  const verifier = createTokenVerifier({ issuer: ISSUER, audience: config.publicUrl.href, getKey: issuer.getKey });
  const app = createHttpApp({
    config,
    verifier,
    oauthMetadata: metadata,
    locationStore: new LocationStore(join(storeDir, 'locations.json')),
    createServer: createWeatherServer
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  bearer = await issuer.sign({ claims: { iss: ISSUER, aud: PUBLIC_URL, sub: 'user-1', exp: now() + 300 } });
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(storeDir, { recursive: true, force: true });
});

describe('http entry: prompts and instructions', () => {
  it('initialize carries the instructions and the prompts capability', async () => {
    const { status, body } = await rpc('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'http-prompts-test', version: '1' }
    });
    expect(status).toBe(200);
    expect(body.result?.instructions).toBe(SERVER_INSTRUCTIONS);
    expect((body.result?.capabilities as Record<string, unknown>).prompts).toBeDefined();
  });

  it('prompts/list returns the three prompts', async () => {
    const { status, body } = await rpc('prompts/list');
    expect(status).toBe(200);
    const names = (body.result?.prompts as Array<{ name: string }>).map(p => p.name);
    expect(names).toEqual(['severe_weather_briefing', 'trip_weather_check', 'compare_places']);
  });

  it('prompts/get compare_places returns one user message', async () => {
    const { status, body } = await rpc('prompts/get', { name: 'compare_places', arguments: { place_1: 'Lyon', place_2: 'Nice' } });
    expect(status).toBe(200);
    const messages = body.result?.messages as Array<{ role: string; content: { type: string; text: string } }>;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe('user');
    expect(messages[0].content.type).toBe('text');
    expect(messages[0].content.text.length).toBeGreaterThan(0);
  });

  it('a refused argument is HTTP 200 with JSON-RPC error -32602', async () => {
    const { status, body } = await rpc('prompts/get', { name: 'compare_places', arguments: { place_1: 'Lyon' } });
    expect(status).toBe(200);
    expect(body.result).toBeUndefined();
    expect(body.error?.code).toBe(-32602);
  });

  it('prompts/list without a bearer is 401', async () => {
    const res = await post({ jsonrpc: '2.0', id: 1, method: 'prompts/list' });
    expect(res.status).toBe(401);
    await res.text();
  });
});
