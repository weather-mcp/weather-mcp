/**
 * Argentina's bytes over real axios and a loopback server.
 *
 * A stub of axios answers with text that is already decoded, so it cannot show what the transport does
 * with a byte that is not UTF-8 (G70). Here the shipped `ar` feed reads raw bytes from a server. The
 * allowlist needs `https:` links on SMN's hosts, so a request interceptor on the service's own client
 * sends them to the server.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AxiosInstance } from 'axios';
import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

const PROXY_VARS = [
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
  'HTTP_PROXY',
  'http_proxy'
] as const;

const NOW = new Date('2026-12-24T04:00:00Z');
const INDEX_PATH = '/CAP/AR.php';
const HEAT_PATH = '/feeds/CAP/oladecalor/87148_cap_es.xml';
const TOO_LARGE = 'SMN Argentina alert feed response too large';

const AR_UNREPAIRED: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, repairLatin1Bytes: false };

const savedEnv: Record<string, string | undefined> = {};
let server: http.Server;
let origin: string;
let bodies: Record<string, Buffer>;
let asked: string[];

/** Bytes from text (as UTF-8) and byte numbers. */
function bytes(...parts: Array<number | string>): Buffer {
  return Buffer.concat(parts.map(part => (typeof part === 'number' ? Buffer.of(part) : Buffer.from(part, 'utf8'))));
}

const INDEX = bytes(
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Ultimos Avisos</title>` +
    `<link>https://ssl.smn.gob.ar${INDEX_PATH}</link><item><title>Aviso</title>` +
    `<link>https://ssl.smn.gob.ar${HEAT_PATH}</link><guid>https://ssl.smn.gob.ar${HEAT_PATH}</guid>` +
    `<pubDate>Wed, 23 Dec 2026 21:43:00 GMT</pubDate></item></channel></rss>`
);

const HEAT = bytes(
  `<?xml version = "1.0" encoding = "UTF-8"?>\n<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">` +
    `<cap:identifier>urn:oid:2.49.0.1.32.0.2026.12.23.21.43.00</cap:identifier><cap:sender>smn@smn.gob.ar</cap:sender>` +
    `<cap:sent>2026-12-23T21:43:00-03:00</cap:sent><cap:status>Actual</cap:status><cap:msgType>Alert</cap:msgType>` +
    `<cap:scope>Public</cap:scope><cap:info><cap:category>Met</cap:category><cap:event>CALOR</cap:event>` +
    `<cap:urgency>Immediate</cap:urgency><cap:severity>Severe</cap:severity><cap:certainty>Observed</cap:certainty>` +
    `<cap:expires>2026-12-24T21:43:00-03:00</cap:expires><cap:headline>ALERTA NARANJA</cap:headline>` +
    `<cap:instruction>Evit\u00E1 el sol.</cap:instruction><cap:area><cap:areaDesc>A`,
  0xd1,
  `atuya</cap:areaDesc><cap:polygon>-28,-63 -28,-62 -29,-62 -29,-63 -28,-63</cap:polygon></cap:area></cap:info></cap:alert>`
);

/** The `ar` feed, with SMN's hosts sent to the loopback server. */
function serviceFor(feed: NationalCapFeed): NationalCapService {
  const service = new NationalCapService({ feeds: { ar: feed }, now: () => NOW, backoffJitter: () => 0.5 });
  const { client } = service as unknown as { client: AxiosInstance };
  client.interceptors.request.use(config => {
    config.url = config.url?.replace(/^https:\/\/(?:ssl|www3)\.smn\.gob\.ar/, origin);
    return config;
  });
  return service;
}

beforeAll(async () => {
  for (const name of PROXY_VARS) {
    savedEnv[name] = process.env[name];
    delete process.env[name];
  }
  server = http.createServer((req, res) => {
    const path = req.url ?? '';
    asked.push(path);
    const body = bodies[path];
    // As SMN does: no charset.
    res.writeHead(body === undefined ? 404 : 200, { 'Content-Type': 'text/xml' });
    res.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const name of PROXY_VARS) {
    const value = savedEnv[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

describe('national CAP: Argentina over real axios', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    bodies = { [INDEX_PATH]: INDEX, [HEAT_PATH]: HEAT };
    asked = [];
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the broken byte as the letter, and without the setting it does not', async () => {
    const repaired = await serviceFor(NATIONAL_CAP_FEEDS.ar).getWarnings('ar');
    expect(repaired.warnings.map(warning => [...warning.areaDesc, warning.instruction])).toEqual([
      ['A\u00D1atuya', 'Evit\u00E1 el sol.']
    ]);

    const plain = await serviceFor(AR_UNREPAIRED).getWarnings('ar');
    expect(plain.warnings.map(warning => [...warning.areaDesc, warning.instruction])).toEqual([
      ['A\uFFFDatuya', 'Evit\u00E1 el sol.']
    ]);
    expect(asked).toEqual([INDEX_PATH, HEAT_PATH, INDEX_PATH, HEAT_PATH]);
  });

  it('refuses a document over the size limit at the transport, after one request', async () => {
    const limit = INDEX.length + 100;
    bodies[HEAT_PATH] = Buffer.concat([HEAT, Buffer.alloc(limit, 0x20)]);

    const result = await serviceFor({ ...NATIONAL_CAP_FEEDS.ar, maxDocumentBytes: limit }).getWarnings('ar');
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(1);
    expect(asked).toEqual([INDEX_PATH, HEAT_PATH]);
    expect(JSON.stringify(warn.mock.calls)).toContain(TOO_LARGE);
  });

  it('refuses an index over the size limit, and never reads it as no warnings', async () => {
    // The byte order mark puts the body one byte over the limit. The decoder drops it, and the index that
    // is left is legal, so only the transport can refuse this body.
    bodies[INDEX_PATH] = bytes(0xef, 0xbb, 0xbf, ...INDEX);
    const service = serviceFor({ ...NATIONAL_CAP_FEEDS.ar, maxDocumentBytes: INDEX.length + 2 });
    await expect(service.getWarnings('ar')).rejects.toThrow(TOO_LARGE);
    expect(asked).toEqual([INDEX_PATH]);
  });
});
