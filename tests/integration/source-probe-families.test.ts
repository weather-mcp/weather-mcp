/**
 * Each probe through the real service, HTTP client, parser and selector, against a loopback server.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import type { RequestListener } from 'node:http';
import type { PegelStation } from '../../src/utils/pegelGauges.js';
import { parsePegelStations } from '../../src/utils/pegelGauges.js';
import { PROBE_DEFINITIONS, defaultServices } from '../../scripts/sources/probe/probes.js';
import type { ProbeServices } from '../../scripts/sources/probe/probes.js';
import type { ProbeReason, ProbeResult, ProbeScope } from '../../scripts/sources/probe/report.js';
import { hasProbe, runOneProbe } from '../../scripts/sources/probe/run.js';
import type { ProbeDeps, ProbedProduct } from '../../scripts/sources/probe/run.js';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { PROBE_IDS } from '../../src/sources/schema.js';
import type { SourceProductId } from '../../src/sources/schema.js';
import { logger } from '../../src/utils/logger.js';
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
import { LANDSLIDE_FEED_LINK } from '../../src/utils/landslideWarnings.js';
import { landslideXml } from '../helpers/landslideFixture.js';

/** The bodies are dated from this clock, so they never expire. */
const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let server: SourceProbeServer;
let restoreEnv: () => void;

beforeAll(async () => {
  restoreEnv = clearProxyEnv();
  server = await startSourceProbeServer();
});

afterAll(() => {
  server.close();
  restoreEnv();
});

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A copy of a real product that registers only the loopback address. */
function loopbackProduct(id: SourceProductId): ProbedProduct {
  const product = SOURCE_REGISTRY.products.find(candidate => candidate.id === id);
  if (product === undefined || !hasProbe(product)) throw new Error(`no probe for ${id}`);
  return { ...product, channel: { ...product.channel, hosts: ['127.0.0.1'] } };
}

/** The real constructors, pointed at loopback. The long timeout is for the cases that must not time out. */
function loopbackServices(timeout = 5_000, origin = `http://127.0.0.1:${server.port}`): ProbeServices {
  const feeds = Object.fromEntries(
    Object.entries(NATIONAL_CAP_FEEDS).map(([code, feed]) => [code, { ...feed, indexUrl: `${origin}/${code}` }])
  );
  return {
    swob: () => defaultServices.swob({ baseUrl: origin, timeout }),
    nea: () => defaultServices.nea({ baseUrl: origin, timeout }),
    pegel: () => defaultServices.pegel({ baseUrl: origin, timeout }),
    openMeteo: () => defaultServices.openMeteo({ forecastURL: origin, timeout }),
    cap: () => defaultServices.cap({ feeds, timeout }),
    nve: () => defaultServices.nve({ origin, timeout }),
    landslide: () => defaultServices.landslide({ origin, timeout }),
  };
}

function check(id: SourceProductId, services: ProbeServices = loopbackServices()): Promise<ProbeResult> {
  let waited = 0;
  const deps: ProbeDeps = {
    now: () => NOW,
    // A wait moves the clock and takes no real time.
    monotonicNow: () => performance.now() + waited,
    wait: async ms => {
      waited += ms;
    },
    services,
  };
  return runOneProbe(loopbackProduct(id), deps);
}

interface Family {
  readonly id: SourceProductId;
  /** Requests for one full check. */
  readonly asks: number;
  readonly body: (atMs: number) => string;
  /** Null when the family has no limit on age. */
  readonly tooOldMs: number | null;
  /** Text to change in a good body, and what the changed body gives. */
  readonly renamed: readonly (readonly [from: string, to: string, reason: ProbeReason])[];
  readonly wrongUnit: readonly [from: string, to: string, reason: ProbeReason] | null;
}

const FAMILIES: readonly Family[] = [
  {
    id: 'eccc-swob',
    asks: 3,
    body: swobBody,
    tooOldMs: 91 * MINUTE,
    renamed: [
      ['"date_tm-value"', '"date_tm"', 'unusable-body'],
      ['"air_temp"', '"temp"', 'no-usable-reading'],
    ],
    wrongUnit: ['"°C"', '"K"', 'no-usable-reading'],
  },
  {
    id: 'nea-wbgt',
    asks: 1,
    body: neaWbgtBody,
    tooOldMs: 61 * MINUTE,
    renamed: [
      ['"datetime"', '"timestamp"', 'unusable-body'],
      ['"wbgt"', '"wbgtValue"', 'no-usable-reading'],
    ],
    wrongUnit: null,
  },
  {
    id: 'nea-rain',
    asks: 1,
    body: atMs => neaStationBody('nea-rain', atMs),
    tooOldMs: 61 * MINUTE,
    renamed: [
      ['"stationId"', '"station"', 'unusable-body'],
      ['"value"', '"reading"', 'no-usable-reading'],
    ],
    wrongUnit: ['"mm"', '"in"', 'unusable-body'],
  },
  {
    id: 'pegelonline',
    asks: 1,
    body: pegelBody,
    tooOldMs: 25 * HOUR,
    renamed: [
      ['"timeseries"', '"series"', 'unusable-body'],
      ['"currentMeasurement"', '"measurement"', 'no-usable-reading'],
    ],
    wrongUnit: ['"cm"', '"ft"', 'no-usable-reading'],
  },
  {
    id: 'open-meteo-forecast',
    asks: 1,
    body: openMeteoBody,
    tooOldMs: 48 * HOUR,
    renamed: [
      ['"daily"', '"days"', 'unusable-body'],
      ['"temperature_2m_max"', '"temperature_max"', 'unusable-body'],
    ],
    wrongUnit: ['"°C"', '"°F"', 'unusable-body'],
  },
  {
    id: 'smn-argentina-cap',
    asks: 1,
    body: atMs => capIndexBody(CAP_INDEX_LINKS.ar, capItem('ar', atMs)),
    tooOldMs: null,
    renamed: [['channel>', 'feed>', 'unusable-body']],
    wrongUnit: null,
  },
  {
    id: 'nve-avalanche',
    asks: 1,
    body: nveRegionsBody,
    tooOldMs: null,
    renamed: [
      ['"Polygon"', '"Outline"', 'unusable-body'],
      ['"TypeName":"B"', '"TypeName":"A"', 'unusable-body'],
    ],
    wrongUnit: null,
  },
  {
    id: 'nve-landslide',
    asks: 1,
    body: () => landslideXml('feed-october'),
    tooOldMs: null,
    renamed: [['channel>', 'feed>', 'unusable-body']],
    wrongUnit: null,
  },
];

function changed(body: string, from: string, to: string): string {
  const result = body.replaceAll(from, to);
  // Otherwise the case would test a good body.
  expect(result).not.toBe(body);
  return result;
}

describe('a fresh answer is healthy, from the file that the product names', () => {
  it.each<[SourceProductId, ProbeScope, string, number | null, readonly string[]]>([
    ['eccc-swob', 'sample', swobBody(NOW - 7 * MINUTE), 7, ['/collections/swob-realtime/items?']],
    ['nea-wbgt', 'file', neaWbgtBody(NOW - 7 * MINUTE), 7, ['/v2/real-time/api/weather?api=wbgt']],
    ['nea-rain', 'file', neaStationBody('nea-rain', NOW - 7 * MINUTE), 7, ['/v2/real-time/api/rainfall']],
    ['nea-air-temperature', 'file', neaStationBody('nea-air-temperature', NOW), 0, ['/v2/real-time/api/air-temperature']],
    ['nea-humidity', 'file', neaStationBody('nea-humidity', NOW), 0, ['/v2/real-time/api/relative-humidity']],
    ['pegelonline', 'point', pegelBody(NOW - 7 * MINUTE), 7, ['/stations.json?', 'latitude=50.94&longitude=6.96&']],
    ['open-meteo-forecast', 'point', openMeteoBody(NOW), null, ['/forecast?latitude=52.52&longitude=13.41&', 'forecast_days=1&', 'temperature_unit=celsius&']],
    ['smn-argentina-cap', 'index-only', capIndexBody(CAP_INDEX_LINKS.ar, capItem('ar', NOW)), null, ['/ar']],
    ['tci-emergency-alerts-cap', 'index-only', capIndexBody(CAP_INDEX_LINKS.tc, capItem('tc', NOW)), null, ['/tc']],
    ['nve-avalanche', 'file', nveRegionsBody(), null, ['/hydrology/forecast/avalanche/v6.3.2/api/Region/0']],
    // From yesterday to the day after tomorrow, by the clock of the check.
    ['nve-landslide', 'index-only', landslideXml('feed-october'), null, ['/hydrology/forecast/landslide/v1.0.10/api/Cap/Feed/2026-12-13/2026-12-16']],
  ])('%s', async (id, scope, body, dataAgeMinutes, urlParts) => {
    server.reset(replyWith(200, body));
    const product = loopbackProduct(id);
    const asks = id === 'eccc-swob' ? 3 : 1;
    const result = await check(id);
    expect(result).toEqual({
      product: id,
      probe: product.probe.id,
      probeVersion: 1,
      scope,
      outcome: 'healthy',
      reason: 'ok',
      httpStatus: 200,
      retryAfterSeconds: null,
      requests: asks,
      elapsedMs: expect.any(Number) as number,
      checkedAt: '2026-12-14T10:00:00.000Z',
      sample: id === 'eccc-swob' ? { asked: 3, usable: 3 } : null,
      dataAgeMinutes,
    });
    expect(Number.isInteger(result.elapsedMs)).toBe(true);
    expect(server.requests).toHaveLength(asks);
    for (const part of urlParts) expect(server.requests[0]).toContain(part);
  });
});

describe.each(FAMILIES)('$id', ({ id, asks, body, tooOldMs, renamed, wrongUnit }) => {
  const good = body(NOW);

  async function expectFailure(
    answer: RequestListener,
    reason: ProbeReason,
    httpStatus: number | null,
    services?: ProbeServices
  ): Promise<void> {
    server.reset(answer);
    const result = await check(id, services);
    expect(result).toMatchObject({ outcome: 'failed', reason, httpStatus, requests: asks, dataAgeMinutes: null });
    expect(server.requests).toHaveLength(asks);
  }

  if (tooOldMs !== null) {
    it('too old', async () => {
      await expectFailure(replyWith(200, body(NOW - tooOldMs)), 'stale-data', 200);
    });
  }

  it.each([['malformed', '{"data": nope'], ['empty', '']])('%s body', async (_name, text) => {
    await expectFailure(replyWith(200, text), 'unusable-body', 200);
  });

  it.each(renamed)('%s renamed to %s is %s', async (from, to, reason) => {
    await expectFailure(replyWith(200, changed(good, from, to)), reason, 200);
  });

  if (wrongUnit !== null) {
    it('wrong unit', async () => {
      const [from, to, reason] = wrongUnit;
      await expectFailure(replyWith(200, changed(good, from, to)), reason, 200);
    });
  }

  it('no answer', async () => {
    await expectFailure(() => undefined, 'timeout', null, loopbackServices(300));
  });

  it('stalled body', async () => {
    const stall: RequestListener = (_req, res) => void res.writeHead(200).write('{');
    await expectFailure(stall, 'timeout', 200, loopbackServices(500));
  });

  it('connection refused', async () => {
    const closed = await startSourceProbeServer();
    closed.close();
    server.reset(replyWith(200, good));
    const result = await check(id, loopbackServices(5_000, `http://127.0.0.1:${closed.port}`));
    expect(result).toMatchObject({ outcome: 'failed', reason: 'connection-failed', httpStatus: null, requests: asks });
    expect(server.requests).toEqual([]);
  });

  it.each([200, 206])('body that breaks off after %i', async status => {
    const cut: RequestListener = (_req, res) => {
      res.writeHead(status, { 'content-length': '100' });
      res.write('{', () => res.destroy());
    };
    await expectFailure(cut, 'connection-failed', status);
  });

  it.each<[number, ProbeReason]>([
    [302, 'redirected'],
    [404, 'http-refused'],
    [500, 'server-error'],
  ])('HTTP %i', async (status, reason) => {
    await expectFailure(replyWith(status, good, { location: '/elsewhere' }), reason, status);
    expect(server.requests).not.toContain('/elsewhere');
  });

  it.each([
    ['digits', { 'retry-after': '7' }, 7],
    ['a date', { 'retry-after': new Date(NOW + 90_000).toUTCString() }, 90],
    ['no Retry-After', {}, null],
  ])('429 with %s is one request', async (_name, headers, retryAfterSeconds) => {
    server.reset(replyWith(429, good, headers));
    const result = await check(id);
    expect(result).toMatchObject({
      outcome: 'rate-limited',
      reason: 'rate-limited',
      httpStatus: 429,
      retryAfterSeconds,
      requests: 1,
      sample: asks === 1 ? null : { asked: 1, usable: 0 },
    });
    expect(server.requests).toHaveLength(1);
  });

  it('too large', async () => {
    const { maxResponseBytes } = loopbackProduct(id).budget;
    await expectFailure(replyWith(200, good.padEnd(maxResponseBytes + 1)), 'too-large', 200);
  });
});

describe('the three SWOB places', () => {
  /** One answer for each place, in order. */
  const inOrder =
    (...answers: readonly RequestListener[]): RequestListener =>
    (req, res) =>
      answers[server.requests.length - 1]?.(req, res);
  const noStation = replyWith(200, SWOB_NO_STATION);
  const good = replyWith(200, swobBody(NOW));

  it.each<[string, readonly RequestListener[], Partial<ProbeResult>]>([
    ['none has a reading', [noStation, noStation, noStation], {
      outcome: 'failed', reason: 'no-usable-reading', httpStatus: 200, sample: { asked: 3, usable: 0 },
    }],
    ['one of three', [noStation, noStation, good], {
      outcome: 'healthy', reason: 'ok', httpStatus: 200, sample: { asked: 3, usable: 1 },
    }],
    ['one of three beside a fault', [noStation, replyWith(500), good], {
      outcome: 'degraded', reason: 'partial-answer', httpStatus: 500, sample: { asked: 3, usable: 1 },
    }],
  ])('%s', async (_name, answers, expected) => {
    server.reset(inOrder(...answers));
    expect(await check('eccc-swob')).toMatchObject({ ...expected, requests: 3 });
    // Three different places, so no answer came from the cache.
    expect(new Set(server.requests.map(url => new URL(url, 'http://a.invalid').searchParams.get('bbox'))).size).toBe(3);
  });

  it('a 429 at the second place stops the third', async () => {
    server.reset(inOrder(good, replyWith(429), good));
    expect(await check('eccc-swob')).toMatchObject({
      outcome: 'rate-limited', requests: 2, sample: { asked: 2, usable: 1 },
    });
  });
});

describe('a warning index', () => {
  it.each<[SourceProductId, string]>([
    ['smn-argentina-cap', CAP_INDEX_LINKS.ar],
    ['tci-emergency-alerts-cap', CAP_INDEX_LINKS.tc],
  ])('%s: an empty list is healthy only with its own link', async (id, link) => {
    server.reset(replyWith(200, capIndexBody(link)));
    expect(await check(id)).toMatchObject({ outcome: 'healthy', reason: 'quiet-index', scope: 'index-only', requests: 1 });

    server.reset(replyWith(200, capIndexBody('')));
    expect(await check(id)).toMatchObject({ outcome: 'failed', reason: 'unusable-body', requests: 1 });
  });

  it("nve-landslide: NVE's recorded quiet list is healthy, and one with another link is not", async () => {
    const quiet = landslideXml('feed-quiet');
    server.reset(replyWith(200, quiet));
    expect(await check('nve-landslide')).toMatchObject({ outcome: 'healthy', reason: 'quiet-index', scope: 'index-only', requests: 1 });

    server.reset(replyWith(200, changed(quiet, LANDSLIDE_FEED_LINK, 'https://example.org')));
    expect(await check('nve-landslide')).toMatchObject({ outcome: 'failed', reason: 'unusable-body', requests: 1 });
  });

  it("another publisher's empty list on the shared host is refused", async () => {
    server.reset(replyWith(200, capIndexBody('https://cap-sources.s3.amazonaws.com/sb-met-en/rss.xml')));
    expect(await check('tci-emergency-alerts-cap')).toMatchObject({ outcome: 'failed', reason: 'unusable-body' });
  });

  it('an entry that the reader drops makes it degraded', async () => {
    server.reset(replyWith(200, capIndexBody(CAP_INDEX_LINKS.ar, `${capItem('ar', NOW)}<item/>`)));
    expect(await check('smn-argentina-cap')).toMatchObject({ outcome: 'degraded', reason: 'partial-answer', httpStatus: 200 });
  });
});

describe('a fault in our own code is internal-error', () => {
  const fault = { outcome: 'failed', reason: 'internal-error' };

  it('Open-Meteo: the service throws on a null body', async () => {
    server.reset(replyWith(200, 'null'));
    expect(await check('open-meteo-forecast')).toMatchObject({ ...fault, httpStatus: 200, requests: 1 });
  });

  it('an answer with no request behind it, however good it looks', async () => {
    const getStationsNear = (): Promise<PegelStation[]> => Promise.resolve(parsePegelStations(JSON.parse(pegelBody(NOW))));
    const result = await check('pegelonline', { ...loopbackServices(), pegel: () => ({ getStationsNear }) });
    expect(result).toMatchObject({ ...fault, httpStatus: null, requests: 0, dataAgeMinutes: null });
  });

  it('a judge that throws', async () => {
    server.reset(replyWith(200, pegelBody(NOW)));
    const getStationsNear = async (): Promise<PegelStation[]> => {
      await axios.get(`http://127.0.0.1:${server.port}`);
      return null as unknown as PegelStation[];
    };
    const result = await check('pegelonline', { ...loopbackServices(), pegel: () => ({ getStationsNear }) });
    expect(result).toMatchObject({ ...fault, httpStatus: 200, requests: 1 });
  });

  it.each<SourceProductId>(['eccc-swob', 'pegelonline'])('a constructor that throws, for %s', async id => {
    const fail = (): never => {
      throw new Error('boom');
    };
    const result = await check(id, { ...loopbackServices(), swob: fail, pegel: fail });
    expect(result).toMatchObject({ ...fault, httpStatus: null, requests: 0, sample: null });
  });
});

it('a request to a host that the product does not register is named, also when the answer is good', async () => {
  server.reset(replyWith(200, pegelBody(NOW)));
  const result = await check('pegelonline', loopbackServices(5_000, `http://localhost:${server.port}`));
  expect(result).toMatchObject({ outcome: 'failed', reason: 'unexpected-host', httpStatus: 200, requests: 1 });
});

describe('the registry and the probes agree', () => {
  it('each probe ID has a definition', () => {
    expect(Object.keys(PROBE_DEFINITIONS).sort()).toEqual([...PROBE_IDS].sort());
  });

  it('each approved product has a probe, which asks a host that the product registers', () => {
    const approved = SOURCE_REGISTRY.products.filter(product => product.approval.state === 'approved');
    expect(approved.filter(product => !hasProbe(product))).toEqual([]);
    const hosts = approved.filter(hasProbe).map(product => {
      const host = PROBE_DEFINITIONS[product.probe.id].host(product);
      expect(product.channel.hosts).toContain(host);
      return [product.id, host];
    });
    expect(Object.fromEntries(hosts)).toMatchObject({
      'eccc-swob': 'api.weather.gc.ca',
      'smn-argentina-cap': 'ssl.smn.gob.ar',
      'tci-emergency-alerts-cap': 'cap-sources.s3.amazonaws.com',
    });
  });
});
