/**
 * Loopback contract tests for the HTTP app (`createHttpApp`).
 *
 * The app is built with the real token verifier over a local JWKS, listens on
 * 127.0.0.1 port 0, and is driven with Node's fetch. Nothing here leaves the
 * machine, so the file also passes under a dead proxy with NO_PROXY set (G119).
 *
 * Rows 7 and 9 need a foreign `Host`. undici drops a caller-supplied `Host`, so
 * those requests go through node:http, the one client here that honours it.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Server as HttpServer, ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeJwt, errors, type JWTVerifyGetKey } from 'jose';
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { OAuthMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';

// Pinned before the factory import evaluates (tests/unit/log-privacy.test.ts):
// toolConfig is built from ENABLED_TOOLS at import time (G26), and
// ANALYTICS_ENABLED='false' keeps the import off ~/.weather-mcp.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'http-app-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

// Import only the modules under test, never src/index.ts or src/http.ts (G61).
import { createHttpApp, HTTP_MAX_BATCH_TOOL_CALLS } from '../../src/server/httpApp.js';
import { createTokenVerifier } from '../../src/server/tokenVerifier.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { parseHttpConfig, type HttpConfig } from '../../src/config/http.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { logger, LogLevel } from '../../src/utils/logger.js';
import { createTestIssuer, type TestIssuer } from '../helpers/oauthTestIssuer.js';

const ISSUER = 'http://localhost/issuer';
const PUBLIC_URL = 'http://127.0.0.1/mcp';
const MCP_HEADERS = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
const SCOPE = 'weather:read';

const now = (): number => Math.floor(Date.now() / 1000);

function configFor(env: Record<string, string>): HttpConfig {
  const parsed = parseHttpConfig({ WEATHER_HTTP_PUBLIC_URL: PUBLIC_URL, WEATHER_OAUTH_ISSUER: ISSUER, ...env });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.config;
}

function metadataFor(issuer: string): OAuthMetadata {
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    response_types_supported: ['code']
  };
}

let issuer: TestIssuer;
let storeDir: string;
let locationStore: LocationStore;
const listening: HttpServer[] = [];

// Row 5 and row 9 drive the verifier's key resolver through these.
let keyBehavior: JWTVerifyGetKey;
const getKeySpy = vi.fn(((...args: Parameters<JWTVerifyGetKey>) => keyBehavior(...args)) as JWTVerifyGetKey);

// Row 12 counts the Servers the app builds and the ones whose onclose fired.
let built = 0;
let closed = 0;
function countingCreateServer(options: Parameters<typeof createWeatherServer>[0]): McpServer {
  const server = createWeatherServer(options);
  built++;
  const previous = server.onclose;
  server.onclose = () => {
    closed++;
    previous?.();
  };
  return server;
}

function buildApp(config: HttpConfig, key: JWTVerifyGetKey, createServer = countingCreateServer) {
  const verifier = createTokenVerifier({ issuer: ISSUER, audience: config.publicUrl.href, getKey: key });
  return createHttpApp({ config, verifier, oauthMetadata: metadataFor(ISSUER), locationStore, createServer });
}

async function listen(app: ReturnType<typeof createHttpApp>): Promise<{ base: string; port: number }> {
  const srv = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => srv.once('listening', () => resolve()));
  listening.push(srv);
  const { port } = srv.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, port };
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** node:http, because it honours a caller-supplied Host and fetch does not. */
function rawRequest(
  port: number,
  options: { method?: string; path: string; headers?: Record<string, string>; body?: string }
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path, headers: options.headers, agent: false },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

const INITIALIZE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'http-app-test', version: '1' } }
};
const LIST_TOOLS = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
const CALL_LIST_SAVED = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_saved_locations', arguments: {} } };

function goodClaims(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { iss: ISSUER, aud: PUBLIC_URL, sub: 'user-1', exp: now() + 300, ...extra };
}

async function mcpPost(base: string, body: unknown, bearer?: string): Promise<Response> {
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { ...MCP_HEADERS, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

async function waitFor(predicate: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate() && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
}

let main: { base: string; port: number };
let scoped: { base: string; port: number };
let mainConfig: HttpConfig;

beforeAll(async () => {
  issuer = await createTestIssuer();
  keyBehavior = issuer.getKey;
  storeDir = mkdtempSync(join(tmpdir(), 'http-app-test-'));
  locationStore = new LocationStore(join(storeDir, 'locations.json'));

  mainConfig = configFor({});
  main = await listen(buildApp(mainConfig, getKeySpy));
  scoped = await listen(buildApp(configFor({ WEATHER_OAUTH_REQUIRED_SCOPES: SCOPE }), issuer.getKey));
});

afterEach(() => {
  keyBehavior = issuer.getKey;
  getKeySpy.mockClear();
});

afterAll(async () => {
  for (const srv of listening) {
    srv.closeAllConnections();
    await new Promise<void>(resolve => srv.close(() => resolve()));
  }
  rmSync(storeDir, { recursive: true, force: true });
});

describe('http app: authentication', () => {
  it('1. no Authorization header gives 401 naming the protected-resource metadata URL', async () => {
    const res = await mcpPost(main.base, {});
    expect(res.status).toBe(401);
    const challenge = res.headers.get('www-authenticate') ?? '';
    expect(challenge).toContain('resource_metadata="');
    expect(challenge).toContain(getOAuthProtectedResourceMetadataUrl(mainConfig.publicUrl));
  });

  it('2. a non-Bearer Authorization header gives 401', async () => {
    const res = await fetch(`${main.base}/mcp`, {
      method: 'POST',
      headers: { ...MCP_HEADERS, Authorization: 'Basic dXNlcjpwdw==' },
      body: '{}'
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate') ?? '').toContain('resource_metadata="');
  });

  describe('3. each verifier failure arrives as 401 with the header', () => {
    const cases: Array<[string, () => Promise<string>, string[]]> = [
      ['bad signature', () => issuer.sign({ claims: goodClaims(), withOtherKey: true }), []],
      ['wrong iss', () => issuer.sign({ claims: goodClaims({ iss: 'http://localhost/other' }) }), []],
      ['wrong aud', () => issuer.sign({ claims: goodClaims({ aud: 'http://127.0.0.1/elsewhere' }) }), []],
      ['absent aud', () => issuer.sign({ claims: { iss: ISSUER, sub: 'user-1', exp: now() + 300 } }), ['aud']],
      ['expired', () => issuer.sign({ claims: goodClaims({ exp: now() - 600 }) }), []],
      ['absent exp', () => issuer.sign({ claims: { iss: ISSUER, aud: PUBLIC_URL, sub: 'user-1' } }), ['exp']]
    ];
    for (const [name, make, absent] of cases) {
      it(name, async () => {
        const marker = await make();
        // The fixture really lacks the claim; the signer added nothing (G95).
        for (const claim of absent) expect(decodeJwt(marker)).not.toHaveProperty(claim);
        const res = await mcpPost(main.base, INITIALIZE, marker);
        expect(res.status).toBe(401);
        expect(res.headers.get('www-authenticate') ?? '').toContain('resource_metadata="');
      });
    }

    it('control: the same shape with every claim present is accepted', async () => {
      const marker = await issuer.sign({ claims: goodClaims() });
      expect((await mcpPost(main.base, INITIALIZE, marker)).status).toBe(200);
    });
  });

  it('4. a missing required scope gives 403 with scope="..." in the header', async () => {
    const without = await issuer.sign({ claims: goodClaims() });
    const res = await mcpPost(scoped.base, INITIALIZE, without);
    expect(res.status).toBe(403);
    expect(res.headers.get('www-authenticate') ?? '').toContain(`scope="${SCOPE}"`);

    const withScope = await issuer.sign({ claims: goodClaims({ scope: SCOPE }) });
    expect((await mcpPost(scoped.base, INITIALIZE, withScope)).status).toBe(200);
  });

  describe('5. a key resolver that throws gives 500 and no challenge', () => {
    it('a plain Error', async () => {
      keyBehavior = async () => {
        throw new Error('network down');
      };
      const res = await mcpPost(main.base, INITIALIZE, await issuer.sign({ claims: goodClaims() }));
      expect(res.status).toBe(500);
      expect(res.headers.get('www-authenticate')).toBeNull();
    });

    it('a bare JOSEError (a non-200 JWKS)', async () => {
      keyBehavior = async () => {
        throw new errors.JOSEError('unexpected JWKS response');
      };
      const res = await mcpPost(main.base, INITIALIZE, await issuer.sign({ claims: goodClaims() }));
      expect(res.status).toBe(500);
      expect(res.headers.get('www-authenticate')).toBeNull();
    });

    it('JWKSInvalid (a 200 answer that is not a key set)', async () => {
      keyBehavior = async () => {
        throw new errors.JWKSInvalid('JSON Web Key Set malformed');
      };
      const res = await mcpPost(main.base, INITIALIZE, await issuer.sign({ claims: goodClaims() }));
      expect(res.status).toBe(500);
      expect(res.headers.get('www-authenticate')).toBeNull();
    });
  });
});

describe('5a. construction accepts every issuer form the config parser accepts', () => {
  const stubVerifier = {
    verifyAccessToken() {
      return Promise.reject(new Error('unused'));
    }
  };
  function construct(issuerUrl: string): void {
    createHttpApp({
      config: configFor({ WEATHER_OAUTH_ISSUER: issuerUrl }),
      verifier: stubVerifier,
      oauthMetadata: metadataFor(issuerUrl),
      locationStore
    });
  }

  for (const form of ['https://auth.example.test/issuer', 'http://localhost/issuer', 'http://127.0.0.1/issuer']) {
    it(form, () => {
      expect(() => construct(form)).not.toThrow();
    });
  }

  it('negative control: the router itself refuses http://[::1]/issuer', () => {
    // The parser refuses [::1] for the issuer, so it is no wider than the router.
    // This shows the row can go red: construction does throw for a form outside the domain.
    expect(parseHttpConfig({ WEATHER_HTTP_PUBLIC_URL: PUBLIC_URL, WEATHER_OAUTH_ISSUER: 'http://[::1]/issuer' }).ok).toBe(false);
    expect(() =>
      createHttpApp({
        config: mainConfig,
        verifier: stubVerifier,
        oauthMetadata: metadataFor('http://[::1]/issuer'),
        locationStore
      })
    ).toThrow();
  });
});

describe('http app: routes', () => {
  it('6. a valid bearer runs initialize, tools/list and tools/call, statelessly', async () => {
    const marker = await issuer.sign({ claims: goodClaims() });

    const init = await mcpPost(main.base, INITIALIZE, marker);
    expect(init.status).toBe(200);
    expect(init.headers.get('mcp-session-id')).toBeNull();
    const initBody = (await init.json()) as { result?: { serverInfo?: unknown } };
    expect(initBody.result?.serverInfo).toBeDefined();

    const list = await mcpPost(main.base, LIST_TOOLS, marker);
    expect(list.status).toBe(200);
    expect(list.headers.get('mcp-session-id')).toBeNull();
    const listBody = (await list.json()) as { result?: { tools?: Array<{ name: string }> } };
    const names = (listBody.result?.tools ?? []).map(t => t.name);
    expect(names).toContain('list_saved_locations');

    const call = await mcpPost(main.base, CALL_LIST_SAVED, marker);
    expect(call.status).toBe(200);
    expect(call.headers.get('mcp-session-id')).toBeNull();
    const callBody = (await call.json()) as { result?: { content?: unknown[]; isError?: boolean } };
    expect(callBody.result?.isError).not.toBe(true);
    expect(callBody.result?.content?.length ?? 0).toBeGreaterThan(0);
  });

  it('7. GET /healthz needs no bearer and no matching Host', async () => {
    const plain = await fetch(`${main.base}/healthz`);
    expect(plain.status).toBe(200);
    expect(await plain.json()).toEqual({ status: 'ok' });

    const foreign = await rawRequest(main.port, { path: '/healthz', headers: { host: 'evil.example' } });
    expect(foreign.status).toBe(200);
    expect(JSON.parse(foreign.body)).toEqual({ status: 'ok' });
  });

  it('8. the protected-resource document is public and names the public URL', async () => {
    const res = await fetch(`${main.base}/.well-known/oauth-protected-resource/mcp`);
    expect(res.status).toBe(200);
    const doc = (await res.json()) as { resource?: string };
    expect(doc.resource).toBe(mainConfig.publicUrl.href);
  });

  it('9. a foreign Host with a valid bearer is refused before the key resolver runs', async () => {
    const marker = await issuer.sign({ claims: goodClaims() });
    const headers = { ...MCP_HEADERS, Authorization: `Bearer ${marker}` };
    const body = JSON.stringify(INITIALIZE);

    // Control through the same client path, loopback Host: accepted, and the resolver ran.
    const control = await rawRequest(main.port, { method: 'POST', path: '/mcp', headers, body });
    expect(control.status).toBe(200);
    expect(getKeySpy).toHaveBeenCalled();
    getKeySpy.mockClear();

    const foreign = await rawRequest(main.port, { method: 'POST', path: '/mcp', headers: { ...headers, host: 'evil.example' }, body });
    expect(foreign.status).toBe(403);
    expect(getKeySpy).not.toHaveBeenCalled();
  });

  it('10. GET and DELETE on the MCP route: 401 without a bearer, 405 with Allow: POST with one', async () => {
    const marker = await issuer.sign({ claims: goodClaims() });
    for (const method of ['GET', 'DELETE']) {
      const anon = await fetch(`${main.base}/mcp`, { method });
      expect(anon.status).toBe(401);
      const authed = await fetch(`${main.base}/mcp`, { method, headers: { Authorization: `Bearer ${marker}` } });
      expect(authed.status).toBe(405);
      expect(authed.headers.get('allow')).toBe('POST');
    }
  });

  it('11. an oversize body gives 413 and malformed JSON gives 400, neither echoing the body', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const marker = await issuer.sign({ claims: goodClaims() });

      const big = await mcpPost(main.base, JSON.stringify({ x: 'a'.repeat(300_000) }), marker);
      expect(big.status).toBe(413);
      expect(big.headers.get('content-type') ?? '').toContain('application/json');
      expect(await big.text()).not.toContain('zqbody7731');

      const bad = await mcpPost(main.base, '{"zqbody7731": ', marker);
      expect(bad.status).toBe(400);
      expect(bad.headers.get('content-type') ?? '').toContain('application/json');
      const badBody = await bad.text();
      expect(badBody).not.toContain('zqbody7731');
      expect(JSON.parse(badBody)).toMatchObject({ jsonrpc: '2.0', error: { code: -32700 } });

      // Cannot go red under Vitest: NODE_ENV=test already silences express's default
      // logger. The response-body assertions above are the ones a mutation can redden.
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('zqbody7731');
    } finally {
      consoleError.mockRestore();
    }
  });

  it('12. every request builds and closes its own Server, and leaks no handlers', async () => {
    const marker = await issuer.sign({ claims: goodClaims() });
    // Warm-up, so the client's connection pool is already open when counting starts.
    await (await mcpPost(main.base, CALL_LIST_SAVED, marker)).text();
    await waitFor(() => built === closed);

    const events = ['SIGTERM', 'SIGINT', 'exit', 'uncaughtException'] as const;
    const listenersBefore = events.map(e => process.listenerCount(e));
    const builtBefore = built;
    const closedBefore = closed;
    const resourcesBefore = process.getActiveResourcesInfo().length;

    for (let i = 0; i < 20; i++) {
      const res = await mcpPost(main.base, { ...CALL_LIST_SAVED, id: 100 + i }, marker);
      expect(res.status).toBe(200);
      await res.text();
    }

    // res.on('close') closes the Server asynchronously.
    await waitFor(() => closed - closedBefore >= 20);
    expect(built - builtBefore).toBe(20);
    expect(closed - closedBefore).toBe(20);
    expect(events.map(e => process.listenerCount(e))).toEqual(listenersBefore);
    // Give or take the test client's own sockets and timers.
    expect(Math.abs(process.getActiveResourcesInfo().length - resourcesBefore)).toBeLessThanOrEqual(3);
  });
});

describe('http app: exact route and access log', () => {
  it('14. the route is case-sensitive and strict: /MCP and /mcp/ answer 404 with a valid bearer', async () => {
    const marker = await issuer.sign({ claims: goodClaims() });
    const control = await mcpPost(main.base, INITIALIZE, marker);
    expect(control.status).toBe(200);
    await control.text();
    for (const path of ['/MCP', '/mcp/']) {
      const res = await fetch(`${main.base}${path}`, {
        method: 'POST',
        headers: { ...MCP_HEADERS, Authorization: `Bearer ${marker}` },
        body: JSON.stringify(INITIALIZE)
      });
      expect(res.status).toBe(404);
      await res.text();
    }
  });

  it('15. a client that hangs up before the response still gets one access line, status aborted', async () => {
    const marker = await issuer.sign({ claims: goodClaims() });
    const info = vi.spyOn(logger, 'info');
    try {
      // Promise a body it never finishes, so express.json is still reading when the socket dies.
      await new Promise<void>(resolve => {
        const req = http.request({
          host: '127.0.0.1',
          port: main.port,
          method: 'POST',
          path: '/mcp',
          agent: false,
          headers: { ...MCP_HEADERS, Authorization: `Bearer ${marker}`, 'Content-Length': '1000' }
        });
        req.on('error', () => resolve());
        req.on('close', () => resolve());
        req.write('{"jsonrpc":');
        setTimeout(() => req.destroy(), 150);
      });
      const accessLines = () => info.mock.calls.filter(call => call[0] === 'HTTP request');
      await waitFor(() => accessLines().length > 0);
      expect(accessLines()).toHaveLength(1);
      expect(accessLines()[0][1]).toMatchObject({ method: 'POST', status: 'aborted' });
    } finally {
      info.mockRestore();
    }
  });
});

describe('13. whole-path log sentinel (G123)', () => {
  let spies: Array<ReturnType<typeof vi.spyOn>> = [];
  const PATH_MARKER = 'zqpath7731';
  let base = '';

  beforeAll(async () => {
    // Installed here, not at collection time (Vitest rebinds console after collection),
    // and before createHttpApp runs. No mockClear afterwards (G123).
    spies = (['error', 'warn', 'log', 'info', 'debug'] as const).map(name =>
      vi.spyOn(console, name).mockImplementation(() => undefined)
    );
    vi.stubEnv('LOG_PII', 'true');
    logger.setLevel(LogLevel.DEBUG);
    const config = configFor({ WEATHER_HTTP_PUBLIC_URL: `http://127.0.0.1/${PATH_MARKER}` });
    ({ base } = await listen(buildApp(config, issuer.getKey)));
  });

  afterAll(() => {
    logger.setLevel(LogLevel.INFO);
    vi.unstubAllEnvs();
    for (const spy of spies) spy.mockRestore();
  });

  it('no console argument carries a claim, a bearer, or the route path', async () => {
    const audience = `http://127.0.0.1/${PATH_MARKER}`;
    const claims = { iss: ISSUER, aud: audience, sub: 'zqsub7731', client_id: 'zqclient7731', exp: now() + 300 };
    const valid = await issuer.sign({ claims });
    const wrongAudience = await issuer.sign({ claims: { ...claims, aud: 'http://127.0.0.1/elsewhere' } });
    const badSignature = await issuer.sign({ claims, withOtherKey: true });
    const send = (path: string, authorization?: string) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { ...MCP_HEADERS, ...(authorization ? { Authorization: authorization } : {}) },
        body: JSON.stringify(INITIALIZE)
      }).then(r => r.text());

    await send(`/${PATH_MARKER}`, `Bearer ${valid}`);
    await send(`/${PATH_MARKER}`, `Bearer ${wrongAudience}`);
    await send(`/${PATH_MARKER}`, `Bearer ${badSignature}`);
    await send(`/${PATH_MARKER}`, 'Bearer zqraw7731');
    await send(`/${PATH_MARKER}`);

    const everything = spies.flatMap(spy => spy.mock.calls.map((call: unknown[]) => JSON.stringify(call))).join('\n');

    // Non-vacuous: the rejection and access lines did log.
    expect(everything).toContain('Access token rejected');
    expect(everything).toContain('HTTP request');

    const forbidden = [
      'zqsub7731',
      'zqclient7731',
      'zqraw7731',
      PATH_MARKER,
      valid,
      wrongAudience,
      badSignature,
      valid.split('.')[1] ?? 'unreachable-payload-segment'
    ];
    for (const needle of forbidden) expect(everything).not.toContain(needle);
  });
});

// A remote caller never reads where the saved-location store lives: not in an
// error, and not in a successful saved-location response (plan-http-entry-hardening).
describe('16. remote callers never receive the store path', () => {
  const dirs: string[] = [];

  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  async function appOver(prepare: (storePath: string) => void): Promise<{ base: string; dir: string }> {
    const dir = mkdtempSync(join(tmpdir(), 'http-app-remote-'));
    dirs.push(dir);
    const storePath = join(dir, 'locations.json');
    prepare(storePath);
    const verifier = createTokenVerifier({ issuer: ISSUER, audience: mainConfig.publicUrl.href, getKey: issuer.getKey });
    const app = createHttpApp({
      config: mainConfig,
      verifier,
      oauthMetadata: metadataFor(ISSUER),
      locationStore: new LocationStore(storePath)
    });
    const { base } = await listen(app);
    return { base, dir };
  }

  async function callTool(
    base: string,
    name: string,
    args: Record<string, unknown>
  ): Promise<{ status: number; isError: boolean; text: string; raw: string }> {
    const bearer = await issuer.sign({ claims: goodClaims() });
    const response = await mcpPost(base, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }, bearer);
    const raw = await response.text();
    const body = JSON.parse(raw) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    return {
      status: response.status,
      isError: body.result?.isError === true,
      text: (body.result?.content ?? []).map(block => block.text ?? '').join(''),
      raw
    };
  }

  function expectNoPath(raw: string, dir: string): void {
    expect(raw).not.toContain(dir);
    expect(raw).not.toContain(tmpdir());
    expect(raw).not.toContain('locations.json');
    expect(raw).not.toContain('Storage location');
  }

  it('an unreadable store answers with the path-free message', async () => {
    const { base, dir } = await appOver(storePath => writeFileSync(storePath, 'not json'));

    const listed = await callTool(base, 'list_saved_locations', {});
    expect(listed.status).toBe(200);
    expect(listed.isError).toBe(true);
    expect(listed.text).toContain('The saved locations file on the server could not be read.');
    expectNoPath(listed.raw, dir);

    // A weather tool reaching the store through location_name takes the same path.
    const forecast = await callTool(base, 'get_forecast', { location_name: 'home' });
    expect(forecast.isError).toBe(true);
    expect(forecast.text).toContain('The saved locations file on the server could not be read.');
    expectNoPath(forecast.raw, dir);
  });

  it('a healthy store lists and saves without printing where it is', async () => {
    const { base, dir } = await appOver(() => undefined);

    const empty = await callTool(base, 'list_saved_locations', {});
    expect(empty.isError).toBe(false);
    expect(empty.text).toContain('No saved locations yet.');
    expectNoPath(empty.raw, dir);

    const saved = await callTool(base, 'save_location', {
      alias: 'home',
      latitude: 47.6062,
      longitude: -122.3321,
      name: 'Seattle, WA'
    });
    expect(saved.isError).toBe(false);
    expect(saved.text).toContain('home');
    expectNoPath(saved.raw, dir);

    const populated = await callTool(base, 'list_saved_locations', {});
    expect(populated.isError).toBe(false);
    expect(populated.text).toContain('Seattle, WA');
    expectNoPath(populated.raw, dir);
  });
});

// One POST counts as one request at the proxy, so the entry limits the calls in it.
// 10, 11 and the refusal are written out, so a changed constant turns a row red (G160).
describe('17. a POST holds at most 10 tool calls', () => {
  const REFUSAL =
    '{"jsonrpc":"2.0","error":{"code":-32600,"message":"A batch may hold at most 10 tool calls"},"id":null}';
  const calls = (count: number): Array<Record<string, unknown>> =>
    Array.from({ length: count }, (_, i) => ({ ...CALL_LIST_SAVED, id: 200 + i }));
  let bearer = '';

  beforeAll(async () => {
    bearer = await issuer.sign({ claims: goodClaims() });
  });

  /** Post a batch that must be refused whole: D1's exact body, and no Server built. */
  async function expectRefused(send: () => Promise<{ status: number; body: string }>): Promise<void> {
    await waitFor(() => built === closed);
    const builtBefore = built;
    const { status, body } = await send();
    expect(status).toBe(400);
    expect(body).toBe(REFUSAL);
    expect(built).toBe(builtBefore);
  }

  const post = async (body: unknown): Promise<{ status: number; body: string }> => {
    const res = await mcpPost(main.base, body, bearer);
    return { status: res.status, body: await res.text() };
  };

  it('the limit is 10', () => {
    expect(HTTP_MAX_BATCH_TOOL_CALLS).toBe(10);
  });

  it('10 calls all run, on one Server', async () => {
    await waitFor(() => built === closed);
    const builtBefore = built;
    const { status, body } = await post(calls(10));
    expect(status).toBe(200);
    const answers = JSON.parse(body) as Array<{ id: number; error?: unknown; result?: { isError?: boolean } }>;
    expect(answers.map(a => a.id).sort((a, b) => a - b)).toEqual([200, 201, 202, 203, 204, 205, 206, 207, 208, 209]);
    for (const answer of answers) {
      expect(answer.error).toBeUndefined();
      expect(answer.result).toBeDefined();
      expect(answer.result?.isError).not.toBe(true);
    }
    expect(built - builtBefore).toBe(1);
  });

  it('11 calls are refused whole', async () => {
    await expectRefused(() => post(calls(11)));
  });

  it('10 calls beside a tools/list all run', async () => {
    const { status, body } = await post([...calls(10), LIST_TOOLS]);
    expect(status).toBe(200);
    type Answer = { id: number; error?: unknown; result?: { isError?: boolean; content?: unknown; tools?: unknown[] } };
    const answers = JSON.parse(body) as Answer[];
    expect(answers.map(a => a.id).sort((a, b) => a - b)).toEqual([2, 200, 201, 202, 203, 204, 205, 206, 207, 208, 209]);
    for (const answer of answers) {
      expect(answer.error).toBeUndefined();
      if (answer.id === LIST_TOOLS.id) {
        expect(answer.result?.tools?.length).toBeGreaterThan(0);
      } else {
        expect(answer.result?.content).toBeDefined();
        expect(answer.result?.isError).not.toBe(true);
      }
    }
  });

  it('11 calls with no id are refused', async () => {
    const withoutId = calls(11).map(({ jsonrpc, method, params }) => ({ jsonrpc, method, params }));
    await expectRefused(() => post(withoutId));
  });

  it('11 calls with no bearer get the 401, and nothing about the limit', async () => {
    const warn = vi.spyOn(logger, 'warn');
    try {
      const res = await mcpPost(main.base, calls(11));
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate') ?? '').toContain('resource_metadata="');
      expect(await res.text()).not.toContain('batch');
      const messages = warn.mock.calls.map(call => call[0]);
      expect(messages).toContain('Access token rejected');
      expect(messages).not.toContain('Batch refused');
    } finally {
      warn.mockRestore();
    }
  });

  it('one call that is not in an array runs', async () => {
    const { status, body } = await post(CALL_LIST_SAVED);
    expect(status).toBe(200);
    const answer = JSON.parse(body) as { id: number; result?: { isError?: boolean } };
    expect(answer).toMatchObject({ id: 3, result: {} });
    expect(answer.result?.isError).not.toBe(true);
  });

  // The SDK reads the body itself when express did not, so no header form may go around the check.
  for (const contentType of ['application/json;', 'Application/JSON', 'application/json; charset']) {
    it(`11 calls under Content-Type "${contentType}" are refused`, async () => {
      await expectRefused(() =>
        rawRequest(main.port, {
          method: 'POST',
          path: '/mcp',
          headers: { ...MCP_HEADERS, 'Content-Type': contentType, Authorization: `Bearer ${bearer}` },
          body: JSON.stringify(calls(11))
        })
      );
    });
  }

  it('elements that are not objects reach the SDK, which answers 400', async () => {
    const { status, body } = await post([null, 1, 'x', []]);
    expect(status).toBe(400);
    expect(JSON.parse(body)).toMatchObject({ jsonrpc: '2.0', error: { code: -32700 } });
  });

  it('a refusal logs one warning with the count, and no tool name or argument', async () => {
    const spies = (['debug', 'info', 'warn', 'error'] as const).map(level => vi.spyOn(logger, level));
    try {
      // 12 calls and one other message: the count is of calls, and of these calls.
      const marked = calls(12).map(call => ({
        ...call,
        params: { name: 'zqtool8842', arguments: { city_name: 'zqplace8842' } }
      }));
      await expectRefused(() => post([...marked, LIST_TOOLS]));

      const recorded = (): unknown[][] => spies.flatMap(spy => spy.mock.calls as unknown[][]);
      const named = (message: string): unknown[][] => recorded().filter(call => call[0] === message);
      // The access line is written when the response closes, just after the client has it.
      await waitFor(() => named('HTTP request').length > 0);

      const refused = [['Batch refused', { toolCalls: 12, limit: 10, securityEvent: true }]];
      expect(named('Batch refused')).toEqual(refused);
      const warned = vi.mocked(logger.warn).mock.calls as unknown[][];
      expect(warned.filter(call => call[0] === 'Batch refused')).toEqual(refused);
      expect(named('HTTP request')).toHaveLength(1);
      expect(named('HTTP request')[0][1]).toMatchObject({ method: 'POST', status: 400 });
      const everything = JSON.stringify(recorded());
      expect(everything).not.toContain('zqtool8842');
      expect(everything).not.toContain('zqplace8842');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

// Two code paths answer 500: a createServer that throws reaches the final error
// handler, and a failure after it is caught in the route. The log claim is about
// the default logs: LOG_PII adds an error's message and stack on purpose.
describe('18. neither 500 answer prints an error text, a path or a stack', () => {
  const FAILURE = 'cannot read /opt/app/zqpath8842/store.json';
  const BODY = '{"jsonrpc":"2.0","error":{"code":-32603,"message":"Internal server error"},"id":null}';
  let spies: Array<ReturnType<typeof vi.spyOn>> = [];
  let savedLevel: LogLevel;

  beforeEach(() => {
    // The logger reads LOG_LEVEL once, at import, so an inherited level could drop the lines below.
    savedLevel = logger.getLevel();
    logger.setLevel(LogLevel.DEBUG);
    vi.stubEnv('LOG_PII', 'false');
    // console identities, never process.stderr.write (G34).
    spies = (['error', 'warn', 'log', 'info', 'debug'] as const).map(name =>
      vi.spyOn(console, name).mockImplementation(() => undefined)
    );
  });

  afterEach(() => {
    for (const spy of spies) spy.mockRestore();
    vi.unstubAllEnvs();
    logger.setLevel(savedLevel);
  });

  async function expectPlain500(
    createServer: typeof countingCreateServer,
    ownLine: string,
    otherLine: string
  ): Promise<void> {
    const { base } = await listen(buildApp(mainConfig, issuer.getKey, createServer));
    const res = await mcpPost(base, INITIALIZE, await issuer.sign({ claims: goodClaims() }));
    expect(res.status).toBe(500);
    expect(await res.text()).toBe(BODY);

    const recorded = (): string =>
      spies.flatMap(spy => spy.mock.calls.map((call: unknown[]) => JSON.stringify(call))).join('\n');
    await waitFor(() => recorded().includes('HTTP request\\"'));
    // This app took its own path, so the two rows do not prove the same thing (G45).
    expect(recorded()).toContain(ownLine);
    expect(recorded()).not.toContain(otherLine);
    expect(recorded()).not.toContain('zqpath8842');
  }

  it('a createServer that throws', async () => {
    await expectPlain500(
      () => {
        throw new Error(FAILURE);
      },
      'HTTP request rejected',
      'HTTP request failed'
    );
  });

  it('a Server whose connect rejects', async () => {
    await expectPlain500(
      options => {
        const server = createWeatherServer(options);
        server.connect = () => Promise.reject(new Error(FAILURE));
        return server;
      },
      'HTTP request failed',
      'HTTP request rejected'
    );
  });
});

// The SDK reads the request itself when it is given no parsed body, past the limit
// of 10 calls and the 256 KB limit. So it must never be given none. Raw sockets,
// because every header byte and the moment of the close matter here.
describe('19. a body that express did not parse runs nothing', () => {
  const NOT_A_MESSAGE =
    '{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error: Invalid JSON-RPC message"},"id":null}';
  const NBSP = '\u00a0';
  let bearer = '';
  let port = 0;
  let ran = 0;
  let builtHere = 0;
  let closedHere = 0;
  let serverSide: net.Socket | undefined;
  let responseClosed = false;
  const serverReads = (): boolean | undefined => serverSide?.readable;

  beforeAll(async () => {
    bearer = await issuer.sign({ claims: goodClaims() });
    // A Server that only counts the tool calls the transport hands to it.
    const createServer = (): McpServer => {
      const server = new McpServer({ name: 'counting', version: '1' }, { capabilities: { tools: {} } });
      server.setRequestHandler(CallToolRequestSchema, () => {
        ran++;
        return { content: [] };
      });
      builtHere++;
      server.onclose = () => {
        closedHere++;
      };
      return server;
    };
    ({ port } = await listen(buildApp(mainConfig, getKeySpy, createServer)));
    listening[listening.length - 1].on('connection', socket => {
      serverSide = socket;
    });
    listening[listening.length - 1].on('request', (_req: unknown, res: ServerResponse) => {
      res.on('close', () => {
        responseClosed = true;
      });
    });
  });

  beforeEach(() => {
    ran = 0;
    builtHere = 0;
    closedHere = 0;
  });

  const callsOf = (count: number): string =>
    JSON.stringify(Array.from({ length: count }, (_, i) => ({ ...CALL_LIST_SAVED, id: i + 1 })));

  /** One POST as exact bytes. A null header is left out. */
  function postBytes(body: string, headers: Record<string, string | null> = {}): Buffer {
    const all = {
      Host: `127.0.0.1:${port}`,
      Authorization: `Bearer ${bearer}`,
      ...MCP_HEADERS,
      'Content-Length': String(Buffer.byteLength(body)),
      Connection: 'close',
      ...headers
    };
    const lines = Object.entries(all).flatMap(([name, value]) => (value === null ? [] : [`${name}: ${value}\r\n`]));
    return Buffer.concat([Buffer.from(`POST /mcp HTTP/1.1\r\n${lines.join('')}\r\n`, 'latin1'), Buffer.from(body)]);
  }

  /** Send the bytes and read to the end of the connection. */
  function exchange(bytes: Buffer): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      const socket = net.connect(port, '127.0.0.1', () => socket.write(bytes));
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.on('error', reject);
      socket.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const split = text.indexOf('\r\n\r\n');
        resolve({ status: Number(text.split(' ')[1]), body: text.slice(split + 4) });
      });
    });
  }

  it('control: 10 calls sent the same way all run', async () => {
    const { status } = await exchange(postBytes(callsOf(10)));
    expect(status).toBe(200);
    expect(ran).toBe(10);
  });

  describe('a no-break space beside the media type', () => {
    const forms: Array<[string, string]> = [
      ['before', `${NBSP}application/json`],
      ['after', `application/json${NBSP}`],
      ['after, then a charset', `application/json${NBSP};charset=utf-8`]
    ];
    const over256Kb = callsOf(11).slice(0, -1) + ' '.repeat(300_000) + ']';
    for (const [where, contentType] of forms) {
      const bodies: Array<[string, string]> = [
        ['11 calls', callsOf(11)],
        ['100 calls', callsOf(100)],
        ['11 calls in over 256 KB', over256Kb]
      ];
      for (const [what, body] of bodies) {
        it(`${where}: ${what}`, async () => {
          const answer = await exchange(postBytes(body, { 'Content-Type': contentType }));
          expect(ran).toBe(0);
          expect(answer).toEqual({ status: 400, body: NOT_A_MESSAGE });
        });
      }
    }

    it('logs only the access line, with no caller text', async () => {
      const spies = (['debug', 'info', 'warn', 'error'] as const).map(level => vi.spyOn(logger, level));
      try {
        const marked = JSON.stringify({ ...CALL_LIST_SAVED, params: { name: 'zqtool8842', arguments: { city_name: 'zqplace8842' } } });
        const type = `application/json${NBSP};a=zqtype8842`;
        expect((await exchange(postBytes(marked, { 'Content-Type': type }))).status).toBe(400);
        const recorded = (): unknown[][] => spies.flatMap(spy => spy.mock.calls as unknown[][]);
        await waitFor(() => recorded().length > 0);
        expect(recorded().map(call => call[0])).toEqual(['HTTP request']);
        expect(recorded()[0][1]).toMatchObject({ method: 'POST', status: 400 });
        expect(JSON.stringify(recorded())).not.toMatch(/zq\w+8842/);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });
  });

  describe('a client that closes during the token check', () => {
    /** Hold the token check open until the server has seen the client's close, then let it pass. */
    async function closeDuringTokenCheck(
      body: string,
      close: (socket: net.Socket) => void,
      beforeClose?: () => void
    ): Promise<void> {
      let release: () => void = () => undefined;
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      let passed = false;
      keyBehavior = async (...args) => {
        await held;
        passed = true;
        return issuer.getKey(...args);
      };
      serverSide = undefined;
      responseClosed = false;
      const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true }, () => socket.write(postBytes(body)));
      socket.on('error', () => undefined);
      socket.resume();
      await waitFor(() => getKeySpy.mock.calls.length > 0);
      expect(serverReads()).toBe(true);
      beforeClose?.();
      close(socket);
      // What body-parser looks at: a socket that is no longer readable.
      await waitFor(() => serverReads() === false);
      expect(serverReads()).toBe(false);
      // The route looks at the response, which closes after the socket stops being readable.
      if (!beforeClose) await waitFor(() => responseClosed);
      expect(responseClosed).toBe(beforeClose === undefined);
      release();
      await waitFor(() => passed);
      // Time for calls that should not run: against the old code all of them have run by then.
      await new Promise(resolve => setTimeout(resolve, 150));
      socket.destroy();
      expect(passed).toBe(true);
    }

    const closes: Array<[string, (socket: net.Socket) => void]> = [
      ['ends', socket => void socket.end()],
      ['resets', socket => void socket.resetAndDestroy()]
    ];
    for (const [how, close] of closes) {
      for (const count of [1, 11, 100]) {
        it(`${how} the connection: ${count} call(s)`, async () => {
          await closeDuringTokenCheck(callsOf(count), close);
          expect(ran).toBe(0);
          expect(builtHere).toBe(0);
          expect(closedHere).toBe(0);
        });
      }
    }

    // The moment between the client's end and the server's own close: the response
    // still looks open, so only the body rule stands between the SDK and the bytes.
    it('ends the connection, and the response is not closed yet: 11 calls', async () => {
      let closeServerSide: () => void = () => undefined;
      await closeDuringTokenCheck(callsOf(11), socket => void socket.end(), () => {
        const socket = serverSide;
        if (!socket) throw new Error('no server socket');
        const end = vi.spyOn(socket, 'end').mockReturnValue(socket);
        const destroy = vi.spyOn(socket, 'destroy').mockReturnValue(socket);
        closeServerSide = () => {
          end.mockRestore();
          destroy.mockRestore();
          socket.destroy();
        };
      });
      expect(builtHere).toBe(1);
      expect(ran).toBe(0);
      closeServerSide();
      await waitFor(() => closedHere === 1);
      expect(closedHere).toBe(1);
    });

    it('control: the same held check with no close runs the calls', async () => {
      keyBehavior = async (...args) => {
        await new Promise(resolve => setTimeout(resolve, 50));
        return issuer.getKey(...args);
      };
      expect((await exchange(postBytes(callsOf(10)))).status).toBe(200);
      expect(ran).toBe(10);
    });
  });

  // The SDK's own answers for a POST that express did not parse stay as they were.
  describe('the 406 and 415 answers are unchanged', () => {
    const NOT_ACCEPTABLE =
      '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Not Acceptable: Client must accept both application/json and text/event-stream"},"id":null}';
    const UNSUPPORTED =
      '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Unsupported Media Type: Content-Type must be application/json"},"id":null}';
    const rows: Array<[string, Record<string, string | null>, number, string]> = [
      ['no Content-Type', { 'Content-Type': null }, 415, UNSUPPORTED],
      ['text/plain', { 'Content-Type': 'text/plain' }, 415, UNSUPPORTED],
      ['text/plain and a wrong Accept', { 'Content-Type': 'text/plain', Accept: 'application/json' }, 406, NOT_ACCEPTABLE],
      ['no body and a wrong Accept', { 'Content-Length': null, Accept: '*/*' }, 406, NOT_ACCEPTABLE]
    ];
    for (const [name, headers, status, body] of rows) {
      it(name, async () => {
        const sent = headers['Content-Length'] === null ? '' : callsOf(11);
        expect(await exchange(postBytes(sent, headers))).toEqual({ status, body });
        expect(ran).toBe(0);
      });
    }
  });

  it.each([
    ['no length and no body', { 'Content-Length': null }, ''],
    ['Content-Length: 0', {}, ''],
    ['an empty chunked body', { 'Content-Length': null, 'Transfer-Encoding': 'chunked' }, '0\r\n\r\n']
  ] as Array<[string, Record<string, string | null>, string]>)('an empty POST is a 400: %s', async (_name, headers, body) => {
    expect(await exchange(postBytes(body, headers))).toEqual({ status: 400, body: NOT_A_MESSAGE });
    expect(ran).toBe(0);
  });
});
