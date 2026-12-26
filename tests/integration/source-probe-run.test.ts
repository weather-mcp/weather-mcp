/**
 * Whole runs through the real services and HTTP client, against loopback servers.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import type { RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { defaultServices } from '../../scripts/sources/probe/probes.js';
import type { ProbeServices } from '../../scripts/sources/probe/probes.js';
import { reportOutput } from '../../scripts/sources/probe/report.js';
import type { ProbeReason, ProbeReport } from '../../scripts/sources/probe/report.js';
import { runProbes, selectProducts } from '../../scripts/sources/probe/run.js';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { SOURCE_PRODUCT_IDS } from '../../src/sources/schema.js';
import type { SourceProductId } from '../../src/sources/schema.js';
import { LogLevel, logger } from '../../src/utils/logger.js';
import { clearProxyEnv } from '../helpers/sourceProbeEnv.js';
import {
  CAP_INDEX_LINKS,
  SWOB_NO_STATION,
  capIndexBody,
  capItem,
  neaStationBody,
  neaWbgtBody,
  nveRegionsBody,
  openMeteoBody,
  pegelBody,
  replyWith,
  startSourceProbeServer,
  swobBody,
} from '../helpers/sourceProbeServer.js';
import type { SourceProbeServer } from '../helpers/sourceProbeServer.js';
import { landslideXml } from '../helpers/landslideFixture.js';

const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);
/** NVE's recorded list without its byte order mark, and with a word that `hostileNames` changes. */
const LANDSLIDE_FEED = landslideXml('feed-october').slice(1).replaceAll('Varsel', 'Warning');

let server: SourceProbeServer;
/** Nothing listens here. */
let closedPort: number;
let restoreEnv: () => void;
let logged: MockInstance<typeof console.error>;

beforeAll(async () => {
  restoreEnv = clearProxyEnv();
  server = await startSourceProbeServer();
  const closed = await startSourceProbeServer();
  closedPort = closed.port;
  closed.close();
});

afterAll(() => {
  server.close();
  restoreEnv();
});

beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

interface Origin {
  readonly host: '127.0.0.1' | 'localhost';
  readonly port: number;
  readonly timeout?: number;
}

/** Runs the products in the given order, each against its own origin. */
async function run(ids: readonly SourceProductId[], originOf: (id: SourceProductId) => Origin): Promise<ProbeReport> {
  const products = ids.flatMap(id => {
    const selection = selectProducts([id], SOURCE_REGISTRY);
    if ('error' in selection) throw new Error(selection.error);
    return selection.products.map(product => ({
      ...product,
      channel: { ...product.channel, hosts: [originOf(id).host] },
    }));
  });
  const settings = (id: SourceProductId): { origin: string; timeout: number } => {
    const { host, port, timeout = 5_000 } = originOf(id);
    return { origin: `http://${host}:${port}`, timeout };
  };
  const only = ({ origin, timeout }: ReturnType<typeof settings>): { baseUrl: string; timeout: number } => ({
    baseUrl: origin,
    timeout,
  });
  const services: ProbeServices = {
    swob: () => defaultServices.swob(only(settings('eccc-swob'))),
    nea: () => defaultServices.nea(only(settings('nea-wbgt'))),
    pegel: () => defaultServices.pegel(only(settings('pegelonline'))),
    openMeteo: () => {
      const { origin, timeout } = settings('open-meteo-forecast');
      return defaultServices.openMeteo({ forecastURL: origin, timeout });
    },
    cap: () => {
      const { origin, timeout } = settings('smn-argentina-cap');
      const feeds = Object.fromEntries(
        Object.entries(NATIONAL_CAP_FEEDS).map(([code, feed]) => [code, { ...feed, indexUrl: `${origin}/${code}` }])
      );
      return defaultServices.cap({ feeds, timeout });
    },
    nve: () => defaultServices.nve(settings('nve-avalanche')),
    landslide: () => defaultServices.landslide(settings('nve-landslide')),
  };
  let waited = 0;
  return runProbes(products, null, {
    now: () => NOW,
    // A wait moves the clock and takes no real time.
    monotonicNow: () => performance.now() + waited,
    wait: async ms => {
      waited += ms;
    },
    services,
  });
}

const reasonsOf = (report: ProbeReport): unknown =>
  Object.fromEntries(report.results.map(({ product, reason }) => [product, reason]));

describe('whose fault a failed connection is', () => {
  const answering = (): Origin => ({ host: '127.0.0.1', port: server.port });
  const refusing = (): Origin => ({ host: 'localhost', port: closedPort });

  it('no host answers: every product is unverified', async () => {
    server.reset(() => undefined);
    const report = await run(SOURCE_PRODUCT_IDS, id =>
      id === 'pegelonline' ? { ...answering(), timeout: 300 } : refusing()
    );
    expect(report.results.map(result => result.product)).toEqual(SOURCE_PRODUCT_IDS);
    for (const result of report.results) {
      expect(result).toMatchObject({ outcome: 'unverified', reason: 'no-host-answered', httpStatus: null });
    }
    expect(server.requests).toHaveLength(1);
    expect(reportOutput(report, 'text').exitCode).toBe(1);
  });

  // An error status is an answer too.
  it.each([
    [200, 'ok'],
    [404, 'http-refused'],
  ])('one of two hosts answers %i: the other one has failed, asked before or after it', async (status, reason) => {
    server.reset(replyWith(status, pegelBody(NOW)));
    const originOf = (id: SourceProductId): Origin => (id === 'pegelonline' ? answering() : refusing());
    const expected = {
      'open-meteo-forecast': 'connection-failed',
      pegelonline: reason,
      'nea-rain': 'connection-failed',
    };
    expect(reasonsOf(await run(['open-meteo-forecast', 'pegelonline', 'nea-rain'], originOf))).toEqual(expected);
  });

  it('a place that answered counts, also when the result of its product shows no status', async () => {
    // A server of its own: the first connection must be new, because the HTTP seam repeats a request that a reused one loses.
    const fresh = await startSourceProbeServer();
    onTestFinished(() => fresh.close());
    fresh.reset((req, res) => {
      if (fresh.requests.length === 1) req.socket.destroy();
      else replyWith(200, SWOB_NO_STATION)(req, res);
    });
    const report = await run(['eccc-swob', 'pegelonline'], id =>
      id === 'eccc-swob' ? { host: '127.0.0.1', port: fresh.port } : refusing()
    );
    expect(report.results).toMatchObject([
      { outcome: 'failed', reason: 'connection-failed', httpStatus: null, requests: 3 },
      { outcome: 'failed', reason: 'connection-failed', httpStatus: null, requests: 1 },
    ]);
  });
});

it('a 429 on the first NEA file stops the other three', async () => {
  server.reset(replyWith(429, '', { 'retry-after': '10' }));
  const ids = ['nea-wbgt', 'nea-rain', 'nea-air-temperature', 'nea-humidity'] as const;
  const report = await run(ids, () => ({ host: '127.0.0.1', port: server.port }));
  expect(report.results.map(({ outcome, reason, requests }) => [outcome, reason, requests])).toEqual([
    ['rate-limited', 'rate-limited', 1],
    ['unverified', 'host-rate-limited', 0],
    ['unverified', 'host-rate-limited', 0],
    ['unverified', 'host-rate-limited', 0],
  ]);
  expect(server.requests).toHaveLength(1);
});

it('a proxy that refuses every tunnel is our own network, and its 429 stops no host', async () => {
  const targets: (string | undefined)[] = [];
  const proxy = http.createServer();
  proxy.on('connect', (req, socket) => {
    targets.push(req.url);
    socket.on('error', () => undefined);
    socket.end('HTTP/1.1 429 No\r\nRetry-After: 9\r\nContent-Length: 0\r\n\r\n');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const childPath = fileURLToPath(new URL('../helpers/sourceProbeRunChild.ts', import.meta.url));
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), childPath], {
    env: {
      ...process.env,
      HTTPS_PROXY: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
      NODE_USE_ENV_PROXY: undefined,
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    const report = JSON.parse(await text(child.stdout)) as ProbeReport;
    const unreached = {
      outcome: 'unverified', reason: 'no-host-answered', httpStatus: null, retryAfterSeconds: null, requests: 1,
    };
    expect(report.results).toMatchObject([
      { product: 'nea-wbgt', ...unreached },
      { product: 'nea-rain', ...unreached },
      { product: 'pegelonline', ...unreached },
    ]);
    expect(targets).toEqual(['nea.invalid:443', 'nea.invalid:443', 'pegel.invalid:443']);
    // The child used the real wait, which alone kept it alive between the two NEA files.
    expect(report.elapsedMs).toBeGreaterThanOrEqual(2_000);
  } finally {
    child.kill('SIGKILL');
    proxy.close();
  }
}, 20_000);

describe('hostile text from a source leaves no trace', () => {
  const PLACE = 'Atlantis';
  const URL_HOST = 'leak.invalid';
  const FAKE_KEY = ['sk', 'hyg', '9f3a71'].join('-');
  const HOSTILE = `${PLACE} https://${URL_HOST}/${FAKE_KEY}`;

  function goodBody(url: string): string {
    if (url.includes('/swob-realtime/')) return swobBody(NOW);
    if (url.startsWith('/forecast?')) return openMeteoBody(NOW);
    if (url.includes('/stations.json?')) return pegelBody(NOW);
    if (url.includes('/rainfall')) return neaStationBody('nea-rain', NOW);
    if (url.includes('/air-temperature')) return neaStationBody('nea-air-temperature', NOW);
    if (url.includes('/relative-humidity')) return neaStationBody('nea-humidity', NOW);
    if (url.includes('/weather?api=wbgt')) return neaWbgtBody(NOW);
    if (url.endsWith('/v6.3.2/api/Region/0')) return nveRegionsBody();
    if (url.includes('/v1.0.10/api/Cap/Feed/')) return LANDSLIDE_FEED;
    if (url === '/ar' || url === '/tc') {
      const feed = url === '/ar' ? 'ar' : 'tc';
      return capIndexBody(CAP_INDEX_LINKS[feed], capItem(feed, NOW));
    }
    throw new Error(`no body for ${url}`);
  }

  /** The names only, so each answer stays usable. */
  const hostileNames = (url: string): string =>
    goodBody(url)
      .replace(/STATION \d|Station One|KÖLN|WSA RHEIN|"(?=RHEIN")|Warning|Latest alerts/g, match =>
        match === '"' ? `"${HOSTILE} ` : HOSTILE
      )
      .replace('"latitude":52.52', `"timezone":"${HOSTILE}","latitude":52.52`);

  const everyText = (url: string): string => {
    const body = goodBody(url);
    if (body.startsWith('<')) return body.replace(/>[^<>]+</g, `>${HOSTILE}<`);
    return JSON.stringify(JSON.parse(body, (_key, value: unknown) => (typeof value === 'string' ? HOSTILE : value)));
  };
  const faults = JSON.stringify({ error: true, reason: HOSTILE, message: HOSTILE, errorMsg: HOSTILE });

  const answerWith =
    (status: number, bodyOf: (url: string) => string, headers: http.OutgoingHttpHeaders = {}): RequestListener =>
    (req, res) => {
      const body = bodyOf(req.url ?? '');
      // Otherwise the case would prove nothing.
      if (!body.includes(FAKE_KEY)) throw new Error(`no hostile text for ${req.url}`);
      res.writeHead(status, HOSTILE, { 'x-request-id': HOSTILE, ...headers }).end(body);
    };

  it.each<[string, RequestListener, ProbeReason, Partial<Record<SourceProductId, ProbeReason>>?]>([
    ['names', answerWith(200, hostileNames), 'ok'],
    [
      'every text field',
      answerWith(200, everyText),
      'unusable-body',
      // An index entry with an odd title is still an entry.
      { pegelonline: 'no-usable-reading', 'smn-argentina-cap': 'ok', 'tci-emergency-alerts-cap': 'ok' },
    ],
    ['a body in no format', answerWith(200, () => HOSTILE), 'unusable-body'],
    ['400', answerWith(400, () => faults), 'http-refused'],
    ['404', answerWith(404, () => faults), 'http-refused'],
    ['429', answerWith(429, () => faults, { 'retry-after': HOSTILE }), 'rate-limited'],
    ['503', answerWith(503, () => faults, { 'retry-after': HOSTILE }), 'server-error'],
    ['a redirect', answerWith(302, () => faults, { location: `https://${URL_HOST}/${FAKE_KEY}` }), 'redirected'],
  ])('%s', async (_name, answer, reason, exceptions = {}) => {
    // This option adds upstream text to the log on purpose, and a developer can have it set.
    vi.stubEnv('LOG_PII', undefined);
    // The warnings must be printed, whatever LOG_LEVEL the shell sets.
    const level = logger.getLevel();
    onTestFinished(() => logger.setLevel(level));
    logger.setLevel(LogLevel.WARN);
    server.reset(answer);
    const output: string[] = [];
    // One run for each, so that a 429 does not keep the next product from asking.
    for (const id of SOURCE_PRODUCT_IDS) {
      const report = await run([id], () => ({ host: '127.0.0.1', port: server.port }));
      expect(reasonsOf(report)).toEqual({ [id]: exceptions[id] ?? reason });
      output.push(reportOutput(report, 'json').text, reportOutput(report, 'text').text);
    }
    const logLines = logged.mock.calls.map(call => call.map(String).join(' '));
    if (reason !== 'ok') expect(logLines.length).toBeGreaterThan(0);
    for (const trace of [PLACE, URL_HOST, FAKE_KEY]) expect([...output, ...logLines].join('\n')).not.toContain(trace);
  });
});
