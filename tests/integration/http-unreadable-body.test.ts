/**
 * A POST whose headers do not fit its body is the caller's fault, so its answer is no 500.
 * Loopback only: the app of src/server/httpApp.ts behind a verifier that accepts every token.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Pinned before the factory import evaluates (G26)
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'http-unreadable-body-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { createHttpApp, type HttpAppDeps } from '../../src/server/httpApp.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { parseHttpConfig } from '../../src/config/http.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { logger } from '../../src/utils/logger.js';

const ISSUER = 'http://localhost/issuer';
const PUBLIC_URL = 'http://127.0.0.1/mcp';
const LIST_TOOLS = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
const answer = (code: number, message: string): string => JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null });

let dir: string;
const servers: http.Server[] = [];
let createServer: NonNullable<HttpAppDeps['createServer']>;
let built = 0;
let port: number;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'http-unreadable-body-'));
  const config = parseHttpConfig({ WEATHER_HTTP_PUBLIC_URL: PUBLIC_URL, WEATHER_OAUTH_ISSUER: ISSUER });
  if (!config.ok) throw new Error(config.error);
  const app = createHttpApp({
    config: config.config,
    verifier: {
      verifyAccessToken: async token => ({
        token, clientId: 'c', scopes: [], expiresAt: Math.floor(Date.now() / 1000) + 300, resource: new URL(PUBLIC_URL)
      })
    },
    oauthMetadata: {
      issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, response_types_supported: ['code']
    },
    locationStore: new LocationStore(join(dir, 'locations.json')),
    createServer: options => { built++; return createServer(options); }
  });
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  ({ port } = server.address() as AddressInfo);
  createServer = createWeatherServer;
});
afterEach(() => {
  createServer = createWeatherServer;
  built = 0;
  vi.restoreAllMocks();
});
afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  rmSync(dir, { recursive: true, force: true });
});

/** node:http, because fetch refuses or repairs a bad header. */
function post(headers: Record<string, string>, body: string | Buffer): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/mcp', agent: false,
      headers: {
        Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json', Authorization: 'Bearer t',
        'Content-Length': String(Buffer.byteLength(body)), ...headers
      }
    }, res => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('a request that the body parser cannot read', () => {
  it('a Content-Type that cannot be read gives 415', async () => {
    expect(await post({ 'Content-Type': ';application/json' }, LIST_TOOLS)).toEqual({ status: 415, body: answer(-32600, 'Invalid request') });
    expect(built).toBe(0);
  });

  it.each(['gzip', 'deflate', 'br', 'zstd'])('a plain body marked %s gives 400', async encoding => {
    expect(await post({ 'Content-Encoding': encoding }, LIST_TOOLS)).toEqual({ status: 400, body: answer(-32700, 'Parse error') });
    expect(built).toBe(0);
  });

  it('logs the status, the class and the code, and none of the caller\'s text', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    await post({ 'Content-Type': ';zq7731/json' }, LIST_TOOLS);
    await post({ 'Content-Encoding': 'gzip' }, '{"zq7731":1}');
    expect(warn.mock.calls.map(([text, fields]) => [text, (fields as { status: number }).status])).toEqual([
      ['HTTP request rejected', 415], ['HTTP request rejected', 400]
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('zq7731');
  });
});

describe('what does not change', () => {
  it('a good gzip body is answered', async () => {
    const { status, body } = await post({ 'Content-Encoding': 'gzip' }, gzipSync(LIST_TOOLS));
    expect(status).toBe(200);
    expect(body).toContain('"get_forecast"');
  });

  it.each([
    ['an unknown encoding', { 'Content-Encoding': 'nope' }, LIST_TOOLS, 415],
    ['an unknown charset', { 'Content-Type': 'application/json; charset=nope' }, LIST_TOOLS, 415],
    ['bad JSON', {}, '{', 400],
    ['a body over the limit', {}, `"${'x'.repeat(300 * 1024)}"`, 413],
    ['a gzip body over the limit once unpacked', { 'Content-Encoding': 'gzip' }, gzipSync(`"${'x'.repeat(300 * 1024)}"`), 413],
    ['a bad Content-Type with no token', { 'Content-Type': ';application/json', Authorization: '' }, LIST_TOOLS, 401]
  ])('%s', async (_name, headers, body, status) => {
    expect((await post(headers as Record<string, string>, body)).status).toBe(status);
  });

  it.each<[string, () => unknown]>([
    ['with a 4xx status', () => Object.assign(new Error('ours'), { status: 404 })],
    ['that is a TypeError', () => new TypeError('ours')],
    ['with a type and a 5xx status', () => Object.assign(new Error('ours'), { type: 'ours', status: 503 })],
    ['that is no object', () => 'ours']
  ])('an error of ours %s stays a 500', async (_name, make) => {
    createServer = () => { throw make(); };
    expect(await post({}, LIST_TOOLS)).toEqual({ status: 500, body: answer(-32603, 'Internal server error') });
    expect(built).toBe(1);
  });
});
