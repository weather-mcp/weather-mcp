/**
 * Upstream response bounds against the real axios adapter.
 *
 * This file makes NO external network call. Two HTTP servers listen on 127.0.0.1
 * (port 0): `origin`, which the service under test is pointed at, and `target`,
 * which a redirect names. A redirect that is followed shows up as a `target` hit;
 * a retry shows up as a second `origin` hit. No test passes `maxRetries: 0`, so the
 * one-request counts prove the retry ladder is off for these failure classes.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import type { AxiosInstance } from 'axios';
import { NOAAService } from '../../src/services/noaa.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { OpenMeteoService, OPENMETEO_MAX_RESPONSE_BYTES } from '../../src/services/openmeteo.js';
import { NCEIService, NCEI_MAX_RESPONSE_BYTES } from '../../src/services/ncei.js';
import { EcccHydrometricService, ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES } from '../../src/services/ecccHydrometric.js';
import { EcccAqhiService, ECCC_AQHI_MAX_RESPONSE_BYTES } from '../../src/services/ecccAqhi.js';
import { EffisService } from '../../src/services/effis.js';
import { PegelonlineService } from '../../src/services/pegelonline.js';
import { HubeauService } from '../../src/services/hubeau.js';
import { SmhiHydroService } from '../../src/services/smhiHydro.js';
import { EaRainfallService } from '../../src/services/eaRainfall.js';
import { ImosService } from '../../src/services/imos.js';
import { ShomService } from '../../src/services/shom.js';
import { NeaSingaporeService } from '../../src/services/neaSingapore.js';
import { MetMalaysiaWarningsService } from '../../src/services/metMalaysiaWarnings.js';
import { NeaTwoHourForecastService } from '../../src/services/neaTwoHourForecast.js';
import { CpcDroughtOutlookService } from '../../src/services/cpcDroughtOutlook.js';
import { EcccSwobService } from '../../src/services/ecccSwob.js';
import { DmiObservationsService } from '../../src/services/dmiObservations.js';
import { GeosphereDailyService } from '../../src/services/geosphereDaily.js';
import { GeosphereObservationsService } from '../../src/services/geosphereObservations.js';
import { ArsoDailyService } from '../../src/services/arsoDaily.js';
import { EstonianDailyService } from '../../src/services/estonianDaily.js';
import { JmaDailyService } from '../../src/services/jmaDaily.js';
import { DmiDailyService } from '../../src/services/dmiDaily.js';
import { EcccDailyService } from '../../src/services/ecccDaily.js';
import { FmiDailyService } from '../../src/services/fmiDaily.js';
import { FmiObservationsService } from '../../src/services/fmiObservations.js';
import { EcccCityForecastService } from '../../src/services/ecccCityForecast.js';
import { SmokeForecastService } from '../../src/services/smokeForecast.js';
import { SmhiService } from '../../src/services/smhi.js';
import { ArsoObservationsService } from '../../src/services/arsoObservations.js';
import { ChmiDailyService } from '../../src/services/chmiDaily.js';
import { ChmiObservationsService } from '../../src/services/chmiObservations.js';
import { ChmiRiversService } from '../../src/services/chmiRivers.js';
import { LvgmcObservationsService } from '../../src/services/lvgmcObservations.js';
import { SouthTyrolObservationsService } from '../../src/services/southTyrolObservations.js';
import { TrentinoObservationsService } from '../../src/services/trentinoObservations.js';
import { LvgmcRiversService } from '../../src/services/lvgmcRivers.js';
import { FoenRiversService } from '../../src/services/foenRivers.js';
import { RmiDailyService } from '../../src/services/rmiDaily.js';
import { RmiObservationsService } from '../../src/services/rmiObservations.js';
import { Wis2ObservationsService } from '../../src/services/wis2Observations.js';
import { MeteoGateObservationsService } from '../../src/services/meteoGateObservations.js';
import { HUB_NETHERLANDS, HUB_NORWAY } from '../../src/utils/meteoGateObservations.js';
import { DwdDailyService } from '../../src/services/dwdDaily.js';
import { DwdObservationsService } from '../../src/services/dwdObservations.js';
import { SmhiCurrentService } from '../../src/services/smhiCurrent.js';
import { MeteoSwissService } from '../../src/services/meteoSwiss.js';
import { MeteoSwissCurrentService } from '../../src/services/meteoSwissCurrent.js';
import { MetMalaysiaService } from '../../src/services/metMalaysia.js';
import { formatErrorForUser, type ApiError } from '../../src/errors/ApiError.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger, LogLevel } from '../../src/utils/logger.js';

const DANISH_HIGHS = { stationId: '06186', country: 'DNK', element: 'high', startDate: '2026-12-20', endDate: '2026-12-29' } as const;

const PROXY_VARS = [
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'
] as const;

// Synthetic, and spelled so a leak-scan hit on this file is recognisable (G112).
const NCEI_FIXTURE_TOKEN = 'tk-ncei-hyg-7731';

/** The Dutch short list of MeteoAlarm: the list or its first document is over its limit, or is moved. */
type ShortListMode = 'nl-list-oversize' | 'nl-list-redirect' | 'nl-document-oversize' | 'nl-document-redirect';

/** The Swiss full feed: it stops after one byte, is over the limit, or is moved; or the list stops too. */
type SwissFeedMode = 'ch-feed-hangs' | 'ch-feed-oversize' | 'ch-feed-redirect' | 'ch-both-hang';

type Mode = 'redirect' | 'oversize' | 'exact' | 'ncei-oversize' | 'cpc-drought-oversize' | 'eccc-oversize' | 'aqhi-oversize' | 'effis-oversize' | 'pegel-oversize' | 'hubeau-stations-oversize' | 'hubeau-readings-oversize' | 'hubeau-page' | 'ea-rain-stations-oversize' | 'ea-rain-readings-oversize' | 'imos-oversize' | 'nea-oversize' | 'nea-two-hour-oversize' | 'swob-oversize' | 'smoke-oversize' | 'malaysia-oversize' | 'malaysia-warnings-oversize' | 'smhi-oversize' | 'smhi-gzip' | 'smhi-flow-oversize' | 'swiss-oversize' | 'swiss-gzip' | 'city-oversize' | 'fmi-oversize' | 'geosphere-rows-oversize' | 'geosphere-list-oversize' | 'dmi-rows-oversize' | 'dmi-list-oversize' | 'station-oversize' | ShortListMode | SwissFeedMode;

interface Fixture {
  server: http.Server;
  url: string;
  hits: number;
}

let origin: Fixture;
let target: Fixture;
let mode: Mode = 'redirect';
/** The size of the answer in the mode `station-oversize`. */
let stationBytes = 0;
let savedEnv: Record<string, string | undefined> = {};
let savedCache = true;
let savedLevel: LogLevel;

function jsonPadded(totalBytes: number): string {
  const head = '{"pad":0}';
  return head + ' '.repeat(totalBytes - head.length);
}

/** Three made warnings and their list, stamped now. Links name the real host; the service asks by path. */
function dutchList(): string {
  const entries = [0, 1, 2]
    .map(i => `<entry><cap:identifier>doc-${i}</cap:identifier><link type="application/cap+xml" href="https://feeds.meteoalarm.org/api/v1/warnings/feeds-netherlands/doc-${i}"/><id>doc-${i}</id></entry>`)
    .join('');
  return `<feed xmlns="http://www.w3.org/2005/Atom"><id>tag:meteoalarm.org,2021-02-19:NL</id><title>MeteoAlarm</title><updated>${new Date().toISOString()}</updated>${entries}</feed>`;
}

function dutchDocument(name: string): string {
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  return `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${name}</identifier><status>Actual</status><msgType>Alert</msgType><info><language>en</language><event>Wind</event><expires>${expires}</expires></info></alert>`;
}

function answerShortList(path: string, answer: ShortListMode, res: http.ServerResponse): void {
  const isList = path === '/feeds/meteoalarm-legacy-atom-netherlands';
  const isFirst = path === '/api/v1/warnings/feeds-netherlands/doc-0';
  if ((answer === 'nl-list-redirect' && isList) || (answer === 'nl-document-redirect' && isFirst)) {
    res.writeHead(301, { location: `${target.url}${path}` });
    res.end();
    return;
  }
  const body = isList ? dutchList() : dutchDocument(path.slice(path.lastIndexOf('/') + 1));
  res.writeHead(200, { 'content-type': 'application/xml' });
  if (answer === 'nl-list-oversize' && isList) {
    res.end(body.padEnd(20 * 1024 * 1024 + 1));
  } else if (answer === 'nl-document-oversize' && isFirst) {
    // One byte over and then no end: only the limit of the request can finish this one.
    res.write(body.padEnd(2_000_001));
  } else {
    res.end(body);
  }
}

/** The paths asked in a Swiss mode, in order, and how many hanging answers the client ended. */
let swissPaths: string[] = [];
let swissCuts = 0;

function answerSwiss(path: string, answer: SwissFeedMode, res: http.ServerResponse): void {
  swissPaths.push(path);
  const isFeed = path === '/api/v1/warnings/feeds-switzerland';
  const isList = path === '/feeds/meteoalarm-legacy-atom-switzerland';
  if ((isFeed && answer !== 'ch-feed-oversize' && answer !== 'ch-feed-redirect') || (isList && answer === 'ch-both-hang')) {
    res.on('close', () => swissCuts++);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{');
  } else if (isFeed && answer === 'ch-feed-redirect') {
    res.writeHead(301, { location: `${target.url}${path}` });
    res.end();
  } else if (isFeed) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(jsonPadded(2_000));
  } else if (isList) {
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.end(dutchList().replaceAll('feeds-netherlands', 'feeds-switzerland').replace(':NL<', ':CH<'));
  } else if (path.startsWith('/api/v1/warnings/feeds-switzerland/doc-')) {
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.end(dutchDocument(path.slice(path.lastIndexOf('/') + 1)));
  } else {
    res.writeHead(404);
    res.end();
  }
}

async function listen(handler: http.RequestListener): Promise<Fixture> {
  const fixture = { hits: 0, url: '' } as Fixture;
  fixture.server = http.createServer((req, res) => {
    fixture.hits++;
    handler(req, res);
  });
  await new Promise<void>((resolve) => fixture.server.listen(0, '127.0.0.1', resolve));
  fixture.url = `http://127.0.0.1:${(fixture.server.address() as AddressInfo).port}`;
  return fixture;
}

async function close(fixture: Fixture): Promise<void> {
  fixture.server.closeAllConnections();
  await new Promise<void>((resolve) => fixture.server.close(() => resolve()));
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a rejection, the call resolved');
}

function expectCleanRender(error: Error, fixed: string): void {
  const rendered = formatErrorForUser(error);
  expect(rendered).toContain(fixed);
  expect(rendered).not.toContain('maxContentLength');
  expect(rendered).not.toContain('127.0.0.1');
}

beforeAll(async () => {
  savedEnv = {};
  for (const name of PROXY_VARS) {
    savedEnv[name] = process.env[name];
    delete process.env[name];
  }
  savedCache = CacheConfig.enabled;
  (CacheConfig as { enabled: boolean }).enabled = false;
  savedLevel = logger.getLevel();
  logger.setLevel(LogLevel.ERROR + 1);

  target = await listen((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  origin = await listen((req, res) => {
    if (mode === 'nl-list-oversize' || mode === 'nl-list-redirect' || mode === 'nl-document-oversize' || mode === 'nl-document-redirect') {
      answerShortList(req.url ?? '', mode, res);
      return;
    }
    if (mode === 'ch-feed-hangs' || mode === 'ch-feed-oversize' || mode === 'ch-feed-redirect' || mode === 'ch-both-hang') {
      answerSwiss(req.url ?? '', mode, res);
      return;
    }
    if (mode === 'redirect') {
      res.writeHead(301, { location: `${target.url}/points/39.7456,-97.0892` });
      res.end();
      return;
    }
    if (mode === 'smhi-gzip') {
      // Small on the wire, one byte over the limit once decoded.
      const body = gzipSync(Buffer.alloc(33_554_433, 0x20));
      res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip', 'content-length': body.length });
      res.end(body);
      return;
    }
    if (mode === 'swiss-gzip') {
      // Small on the wire, one byte over the limit once decoded.
      const body = gzipSync(Buffer.alloc(67_108_865, 0x20));
      res.writeHead(200, { 'content-type': 'text/csv', 'content-encoding': 'gzip', 'content-length': body.length });
      res.end(body);
      return;
    }
    if (mode === 'swiss-oversize') {
      res.writeHead(200, { 'content-type': 'text/csv' });
      res.end(Buffer.alloc(67_108_865, 0x20));
      return;
    }
    if (mode === 'smhi-oversize') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(Buffer.alloc(33_554_433, 0x20));
      return;
    }
    if (mode === 'hubeau-page') {
      res.writeHead(206, { 'content-type': 'application/json' });
      res.end(readFileSync(new URL('../fixtures/hubeau/readings-page-206.json', import.meta.url)));
      return;
    }
    const size = mode === 'station-oversize' ? stationBytes : mode === 'cpc-drought-oversize' || mode === 'nea-two-hour-oversize' ? 65_537 : mode === 'geosphere-rows-oversize' ? 2_097_153 : mode === 'geosphere-list-oversize' ? 1_048_577 : mode === 'dmi-rows-oversize' ? 1_572_865 : mode === 'dmi-list-oversize' ? 8_388_609 : mode === 'ea-rain-stations-oversize' ? 8_388_609 : mode === 'ea-rain-readings-oversize' ? 1_048_577 : mode === 'hubeau-stations-oversize' ? 1_048_577 : mode === 'hubeau-readings-oversize' ? 4_194_305 : mode === 'city-oversize' ? 2_621_441 : mode === 'malaysia-oversize' ? 3_145_729 : mode === 'malaysia-warnings-oversize' ? 524_289 : mode === 'swob-oversize' || mode === 'smoke-oversize' || mode === 'fmi-oversize' ? 262_145 : mode === 'nea-oversize' ? 262_145 : mode === 'pegel-oversize' || mode === 'smhi-flow-oversize' ? 1_048_577 : mode === 'imos-oversize' ? 1_048_577 : mode === 'effis-oversize' ? 65_537 : mode === 'aqhi-oversize' ? ECCC_AQHI_MAX_RESPONSE_BYTES + 1 : mode === 'eccc-oversize' ? ECCC_HYDROMETRIC_MAX_RESPONSE_BYTES + 1 : mode === 'ncei-oversize' ? NCEI_MAX_RESPONSE_BYTES + 1 : mode === 'oversize' ? OPENMETEO_MAX_RESPONSE_BYTES + 1 : OPENMETEO_MAX_RESPONSE_BYTES;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(jsonPadded(size));
  });
});

afterAll(async () => {
  await close(origin);
  await close(target);
  for (const name of PROXY_VARS) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  (CacheConfig as { enabled: boolean }).enabled = savedCache;
  logger.setLevel(savedLevel);
});

beforeEach(() => {
  origin.hits = 0;
  target.hits = 0;
});

describe('upstream response bounds on the real transport', () => {
  it('(a) NOAA does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new NOAAService({ baseURL: origin.url });
    const error = await rejection(service.getPointData(39.7456, -97.0892));
    expect(error.message).toBe('NOAA returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'NOAA returned status 301');
  });

  it('(b) MeteoAlarm does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new MeteoAlarmService({ baseURL: origin.url });
    const error = await rejection(service.getWarnings('de'));
    expect(error.message).toBe('MeteoAlarm API returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'MeteoAlarm API returned status 301');
  });

  it('(c) Open-Meteo rejects a body one byte over the cap, once', async () => {
    mode = 'oversize';
    const service = new OpenMeteoService({ forecastURL: origin.url });
    const error = await rejection(service.getForecast(39.7456, -97.0892));
    expect(error.message).toContain('Open-Meteo response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'Open-Meteo response too large');
  });

  it('(d) Open-Meteo does not call a body of exactly the cap too large', async () => {
    mode = 'exact';
    const service = new OpenMeteoService({ forecastURL: origin.url });
    const outcome = await service.getForecast(39.7456, -97.0892).then(
      () => null,
      (error: Error) => error
    );
    if (outcome !== null) {
      expect(outcome.message).not.toContain('too large');
    }
    expect(origin.hits).toBe(1);
  });

  it('(e) NCEI does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new NCEIService({ baseURL: origin.url, token: NCEI_FIXTURE_TOKEN });
    const error = await rejection(service.getClimateNormals(39.7456, -97.0892, 7, 15));
    expect((error as ApiError).userMessage).toBe('NCEI API returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'NCEI API returned status 301');
    expect(formatErrorForUser(error)).not.toContain(NCEI_FIXTURE_TOKEN);
  });

  it('(f) NCEI rejects a body one byte over its cap, once', async () => {
    mode = 'ncei-oversize';
    const service = new NCEIService({ baseURL: origin.url, token: NCEI_FIXTURE_TOKEN });
    const error = await rejection(service.getClimateNormals(39.7456, -97.0892, 7, 15));
    expect((error as ApiError).userMessage).toBe('NCEI response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'NCEI response too large');
    expect(formatErrorForUser(error)).not.toContain(NCEI_FIXTURE_TOKEN);
  });

  it('(g) ECCC hydrometric rejects a body one byte over its cap, once', async () => {
    mode = 'eccc-oversize';
    const service = new EcccHydrometricService({ baseUrl: origin.url });
    const error = await rejection(service.getStations());
    expect(error.message).toBe('ECCC hydrometric response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'ECCC hydrometric response too large');
  });

  it('(h) ECCC hydrometric does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new EcccHydrometricService({ baseUrl: origin.url });
    const error = await rejection(service.getStations());
    expect(error.message).toBe('ECCC hydrometric returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'ECCC hydrometric returned status 301');
  });

  it('(i) ECCC AQHI rejects a body one byte over its cap, once', async () => {
    mode = 'aqhi-oversize';
    const service = new EcccAqhiService({ baseUrl: origin.url });
    const error = await rejection(service.getStations());
    expect(error.message).toBe('ECCC AQHI response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'ECCC AQHI response too large');
  });

  it('(j) ECCC AQHI does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new EcccAqhiService({ baseUrl: origin.url });
    const error = await rejection(service.getStations());
    expect(error.message).toBe('ECCC AQHI returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'ECCC AQHI returned status 301');
  });

  it('(k) EFFIS rejects a body one byte over its cap, once', async () => {
    mode = 'effis-oversize';
    const service = new EffisService({ baseUrl: origin.url });
    const error = await rejection(service.getFireDanger(37.39, -5.99, '2026-12-12'));
    expect(error.message).toBe('EFFIS response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'EFFIS response too large');
  });

  it('(l) EFFIS does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new EffisService({ baseUrl: origin.url });
    const error = await rejection(service.getFireDanger(37.39, -5.99, '2026-12-12'));
    expect(error.message).toBe('EFFIS returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'EFFIS returned status 301');
  });

  it('(m) PEGELONLINE rejects a body one byte over its cap, once', async () => {
    mode = 'pegel-oversize';
    const service = new PegelonlineService({ baseUrl: origin.url });
    const error = await rejection(service.getStationsNear(51.43, 6.77));
    expect(error.message).toBe('PEGELONLINE response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'PEGELONLINE response too large');
  });

  it('(n) PEGELONLINE does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new PegelonlineService({ baseUrl: origin.url });
    const error = await rejection(service.getStationsNear(51.43, 6.77));
    expect(error.message).toBe('PEGELONLINE returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'PEGELONLINE returned status 301');
  });

  it('(o) IMOS rejects a body one byte over its cap, once', async () => {
    mode = 'imos-oversize';
    const service = new ImosService({ baseUrl: origin.url });
    const error = await rejection(service.getRecentWaves(Date.UTC(2026, 11, 12, 20, 14)));
    expect(error.message).toBe('IMOS wave buoy response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'IMOS wave buoy response too large');
  });

  it('(p) IMOS does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new ImosService({ baseUrl: origin.url });
    const error = await rejection(service.getRecentWaves(Date.UTC(2026, 11, 12, 20, 14)));
    expect(error.message).toBe('IMOS wave buoy service returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'IMOS wave buoy service returned status 301');
  });

  it('Shom rejects an oversize list and reading, and does not follow a 301', async () => {
    const service = new ShomService({ baseUrl: origin.url, minIntervalMs: 0 });
    // 1 MiB and one byte: over both of its limits.
    mode = 'imos-oversize';
    for (const call of [() => service.getGauges(), () => service.getReadings('3')]) {
      expectCleanRender(await rejection(call()), 'Shom tide gauge response too large');
    }
    expect(origin.hits).toBe(2);
    mode = 'redirect';
    expectCleanRender(await rejection(service.getReadings('3')), 'Shom tide gauge service returned status 301');
    expect(origin.hits).toBe(3);
    expect(target.hits).toBe(0);
  });

  it('(q) NEA Singapore rejects a body one byte over its cap, once', async () => {
    mode = 'nea-oversize';
    const service = new NeaSingaporeService({ baseUrl: origin.url });
    const error = await rejection(service.getRainfall());
    expect(error.message).toBe('NEA Singapore response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'NEA Singapore response too large');
  });

  it('(r) NEA Singapore does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new NeaSingaporeService({ baseUrl: origin.url });
    const error = await rejection(service.getWbgt());
    expect(error.message).toBe('NEA Singapore returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'NEA Singapore returned status 301');
  });

  it('(s) ECCC station readings reject a body one byte over their cap, once', async () => {
    mode = 'swob-oversize';
    const service = new EcccSwobService({ baseUrl: origin.url });
    const error = await rejection(service.getReadingsNear(51.18, -115.57));
    expect(error.message).toBe('ECCC station readings response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'ECCC station readings response too large');
  });

  it('(s2) the NWS smoke forecast rejects a body one byte over its cap, once', async () => {
    mode = 'smoke-oversize';
    const service = new SmokeForecastService({ baseUrl: origin.url });
    const error = await rejection(service.getForecast(29.78, -93.78, 'conus'));
    expect(error.message).toBe('NWS smoke forecast response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'NWS smoke forecast response too large');
  });

  it('(t) ECCC station readings do not follow a 301 and end in the fixed status text', async () => {
    mode = 'redirect';
    const service = new EcccSwobService({ baseUrl: origin.url });
    const error = await rejection(service.getReadingsNear(51.18, -115.57));
    expect(error.message).toBe('ECCC station readings returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'ECCC station readings returned status 301');
  });

  it('(t2) Finnish station readings reject a body one byte over their cap, once', async () => {
    mode = 'fmi-oversize';
    const service = new FmiObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getReadingsNear(69.05, 20.79));
    expect(error.message).toBe('Finnish station readings response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'Finnish station readings response too large');
  });

  it('(t3) Finnish station readings do not follow a 301 and end in the fixed status text', async () => {
    mode = 'redirect';
    const service = new FmiObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getReadingsNear(69.05, 20.79));
    expect(error.message).toBe('Finnish station readings returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'Finnish station readings returned status 301');
  });

  it('(dmi readings) Danish station readings: a body one byte over the cap is refused, once', async () => {
    mode = 'dmi-rows-oversize';
    const service = new DmiObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getRowsNear(64.18, -51.69));
    expect(error.message).toBe('Danish station readings response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'Danish station readings response too large');
  });

  it('(dmi readings) Danish station readings: a 301 is not followed', async () => {
    mode = 'redirect';
    const service = new DmiObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getRowsNear(64.18, -51.69));
    expect(error.message).toBe('Danish station readings returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'Danish station readings returned status 301');
  });

  it('(dmi list) Danish station list: a body one byte over the cap is refused, once', async () => {
    mode = 'dmi-list-oversize';
    const service = new DmiObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getStations());
    expect(error.message).toBe('Danish station list response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'Danish station list response too large');
  });

  it('(dmi list) Danish station list: a 301 is not followed', async () => {
    mode = 'redirect';
    const service = new DmiObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getStations());
    expect(error.message).toBe('Danish station list returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'Danish station list returned status 301');
  });

  it('(geosphere readings) Austrian station readings: a body one byte over the cap is refused, once', async () => {
    mode = 'geosphere-rows-oversize';
    const service = new GeosphereObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getRows(['11200']));
    expect(error.message).toBe('Austrian station readings response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'Austrian station readings response too large');
  });

  it('(geosphere readings) Austrian station readings: a 301 is not followed', async () => {
    mode = 'redirect';
    const service = new GeosphereObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getRows(['11200']));
    expect(error.message).toBe('Austrian station readings returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'Austrian station readings returned status 301');
  });

  it('(geosphere list) Austrian station list: a body one byte over the cap is refused, once', async () => {
    mode = 'geosphere-list-oversize';
    const service = new GeosphereObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getStations());
    expect(error.message).toBe('Austrian station list response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'Austrian station list response too large');
  });

  it('(geosphere list) Austrian station list: a 301 is not followed', async () => {
    mode = 'redirect';
    const service = new GeosphereObservationsService({ baseUrl: origin.url });
    const error = await rejection(service.getStations());
    expect(error.message).toBe('Austrian station list returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'Austrian station list returned status 301');
  });

  /** The label in the fixed texts, the byte limit as a literal, one read against the local server. */
  const LJUBLJANA = { stationId: 'LJUBL-ANA_BEZIGRAD_', name: 'Ljubljana', latitude: 46.0655, longitude: 14.5124 };
  const BLINDERN = { stationId: '0-20000-0-01492', name: 'OSLO - BLINDERN', latitude: 59.9423, longitude: 10.72 };
  const STATION_READS: Array<[string, number, (baseUrl: string) => Promise<unknown>]> = [
    ['Swiss station readings', 262_144, baseUrl => new MeteoSwissCurrentService(new MeteoSwissService({ baseUrl }), { baseUrl }).getRows()],
    ['Swedish station temperatures', 1_048_576, baseUrl => new SmhiCurrentService({ baseUrl }).getValues('temperature')],
    ['Swedish station winds', 1_048_576, baseUrl => new SmhiCurrentService({ baseUrl }).getValues('wind')],
    ['Swedish station wind directions', 1_048_576, baseUrl => new SmhiCurrentService({ baseUrl }).getValues('direction')],
    ['Swedish station humidities', 1_048_576, baseUrl => new SmhiCurrentService({ baseUrl }).getValues('humidity')],
    ['Swedish station precipitation', 1_048_576, baseUrl => new SmhiCurrentService({ baseUrl }).getValues('precipitation')],
    ['German station list', 4_194_304, baseUrl => new DwdObservationsService({ baseUrl }).getStations()],
    ['German station temperatures', 65_536, baseUrl => new DwdObservationsService({ baseUrl }).getFile('temperature', '00433')],
    ['German station winds', 65_536, baseUrl => new DwdObservationsService({ baseUrl }).getFile('wind', '00433')],
    ['German station precipitation', 65_536, baseUrl => new DwdObservationsService({ baseUrl }).getFile('precipitation', '00433')],
    ['German daily station list', 16_777_216, baseUrl => new DwdDailyService({ baseUrl }).getStations()],
    ['German daily file index', 2_097_152, baseUrl => new DwdDailyService({ baseUrl }).getIndex()],
    ['German daily station file (recent)', 16_777_216, baseUrl => new DwdDailyService({ baseUrl }).getRecent('00433')],
    ['German daily station file (historical)', 16_777_216, baseUrl => new DwdDailyService({ baseUrl }).getHistorical({ stationId: '00433', firstDay: -8036, lastDay: 20_453 })],
    ['Austrian daily station list', 4_194_304, baseUrl => new GeosphereDailyService({ baseUrl }).getStations()],
    ['Austrian daily station values', 1_048_576, baseUrl => new GeosphereDailyService({ baseUrl }).getDays(['5904'], '2025-01-01', '2025-01-10')],
    ['Finnish daily station list', 4_194_304, baseUrl => new FmiDailyService({ baseUrl }).getStations('2026-12-26')],
    ['Finnish daily station values', 2_097_152, baseUrl => new FmiDailyService({ baseUrl }).getDays(['100968'], '2026-12-19', '2026-12-27')],
    ['Danish daily station list', 8_388_608, baseUrl => new DmiDailyService({ baseUrl }).getStations('2026-12-20', '2026-12-29')],
    ['Danish daily station values', 2_097_152, baseUrl => new DmiDailyService({ baseUrl }).getDays(DANISH_HIGHS)],
    ['Danish hourly station values', 20_971_520, baseUrl => new DmiDailyService({ baseUrl }).getHours(DANISH_HIGHS)],
    ['Slovenian daily station list', 524_288, baseUrl => new ArsoDailyService({ baseUrl }).getStations('2026-12-20', '2026-12-29')],
    ['Slovenian daily station values', 524_288, baseUrl => new ArsoDailyService({ baseUrl }).getDays(['1895'], '2026-12-20', '2026-12-29')],
    ['Canadian daily station list', 25_165_824, baseUrl => new EcccDailyService({ baseUrl }).getStations()],
    ['Canadian daily station values', 2_097_152, baseUrl => new EcccDailyService({ baseUrl }).getDays({ stationId: '6158355', startDate: '2026-11-01', endDate: '2026-11-30' })],
    ['Estonian daily station list', 524_288, baseUrl => new EstonianDailyService({ baseUrl }).getStations()],
    ['Estonian daily station values', 2_097_152, baseUrl => new EstonianDailyService({ baseUrl }).getDays({ stationId: 'AJVORU01', product: 'precip', startDate: '2026-11-01', endDate: '2026-12-29' })],
    ['Japanese daily station values', 524_288, baseUrl => new JmaDailyService({ baseUrl }).getMonth({ stationId: '47772', area: '62', month: '2026-12' })],
    ['Belgian daily station list', 131_072, baseUrl => new RmiDailyService({ baseUrl }).getStations()],
    ['Belgian daily station values', 33_554_432, baseUrl => new RmiDailyService({ baseUrl }).getDays('2026-12-22', '2026-12-27')],
    ['Slovenian station list', 8_388_608, baseUrl => new ArsoObservationsService({ baseUrl }).getStations()],
    ['Slovenian station readings', 131_072, baseUrl => new ArsoObservationsService({ baseUrl }).getValues(LJUBLJANA)],
    ['Czech daily station places', 8_388_608, baseUrl => new ChmiDailyService({ baseUrl }).getPlaces()],
    ['Czech daily temperature file list', 4_194_304, baseUrl => new ChmiDailyService({ baseUrl }).getTemperatureStations()],
    ['Czech daily precipitation file list', 4_194_304, baseUrl => new ChmiDailyService({ baseUrl }).getPrecipitationStations()],
    ['Czech daily month file list', 4_194_304, baseUrl => new ChmiDailyService({ baseUrl }).getMonthFiles()],
    ['Czech daily history file', 41_943_040, baseUrl => new ChmiDailyService({ baseUrl }).getHistory('0-20000-0-11520', 'SRA')],
    ['Czech daily month file', 2_097_152, baseUrl => new ChmiDailyService({ baseUrl }).getMonth('0-20000-0-11520', '202612', '')],
    ['Czech station list', 1_048_576, baseUrl => new ChmiObservationsService({ baseUrl }).getStations()],
    ['Czech station quantities', 4_194_304, baseUrl => new ChmiObservationsService({ baseUrl }).getQuantities()],
    ['Czech station readings', 2_097_152, baseUrl => new ChmiObservationsService({ baseUrl }).getValues('0-20000-0-11520')],
    ['Czech river station list', 1_048_576, baseUrl => new ChmiRiversService({ baseUrl }).getStations()],
    ['Czech river readings', 524_288, baseUrl => new ChmiRiversService({ baseUrl }).getReadings('0-203-1-200600')],
    ['Latvian station readings', 524_288, baseUrl => new LvgmcObservationsService({ baseUrl }).getRows()],
    ['Latvian station list', 524_288, baseUrl => new LvgmcObservationsService({ baseUrl }).getStations()],
    ['Latvian river station list', 1_048_576, baseUrl => new LvgmcRiversService({ baseUrl }).getStations()],
    ['Latvian river readings', 1_048_576, baseUrl => new LvgmcRiversService({ baseUrl }).getReadings()],
    ['Swiss river station list', 2_097_152, baseUrl => new FoenRiversService({ baseUrl }).getStations()],
    ['Swiss river readings', 1_048_576, baseUrl => new FoenRiversService({ baseUrl }).getReadings(['2135'])],
    ['South Tyrolean station readings', 2_097_152, baseUrl => new SouthTyrolObservationsService({ baseUrl }).getRows()],
    ['South Tyrolean station list', 1_048_576, baseUrl => new SouthTyrolObservationsService({ baseUrl }).getStations()],
    ['Trentino station list', 1_048_576, baseUrl => new TrentinoObservationsService({ baseUrl }).getStations()],
    ['Trentino station readings', 2_097_152, baseUrl => new TrentinoObservationsService({ baseUrl }).getValues('T0129')],
    ['Belgian station readings', 1_048_576, baseUrl => new RmiObservationsService({ baseUrl }).getRows()],
    ['Belgian station list', 131_072, baseUrl => new RmiObservationsService({ baseUrl }).getStations()],
    ['WIS2 station reports', 4_194_304, baseUrl => new Wis2ObservationsService({ baseUrl }).getReadingsNear(-28.42, 21.26)],
    ['Dutch station list', 6_291_456, baseUrl => new MeteoGateObservationsService(HUB_NETHERLANDS, { baseUrl }).getStations()],
    ['Norwegian station heights', 16_384, elevationBaseUrl => new MeteoGateObservationsService(HUB_NORWAY, { elevationBaseUrl }).getHeights([BLINDERN])],
    ['Norwegian station readings', 524_288, baseUrl => new MeteoGateObservationsService(HUB_NORWAY, { baseUrl }).getValues(BLINDERN)]
  ];

  it.each(STATION_READS)('(measured stations) %s: a body one byte over the cap of %i is refused, once', async (label, cap, read) => {
    mode = 'station-oversize';
    stationBytes = cap + 1;
    const error = await rejection(read(origin.url));
    expect(error.message).toBe(`${label} response too large`);
    expect(origin.hits).toBe(1);
    expectCleanRender(error, `${label} response too large`);
  });

  it.each(STATION_READS)('(measured stations) %s: a 301 is not followed', async (label, _cap, read) => {
    mode = 'redirect';
    const error = await rejection(read(origin.url));
    expect(error.message).toBe(`${label} returned status 301`);
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, `${label} returned status 301`);
  });

  it.each(['monthly', 'seasonal'] as const)('(cpc drought) the %s drought outlook: a body one byte over the cap is refused, once', async (map) => {
    mode = 'cpc-drought-oversize';
    const service = new CpcDroughtOutlookService({ baseUrl: origin.url });
    const error = await rejection(map === 'monthly' ? service.getMonthly(39.74, -104.99) : service.getSeasonal(39.74, -104.99));
    expect(error.message).toBe(`NOAA ${map} drought outlook response too large`);
    expect(origin.hits).toBe(1);
    expectCleanRender(error, `NOAA ${map} drought outlook response too large`);
  });

  it.each(['monthly', 'seasonal'] as const)('(cpc drought) the %s drought outlook: a 301 is not followed', async (map) => {
    mode = 'redirect';
    const service = new CpcDroughtOutlookService({ baseUrl: origin.url });
    const error = await rejection(map === 'monthly' ? service.getMonthly(39.74, -104.99) : service.getSeasonal(39.74, -104.99));
    expect(error.message).toBe(`NOAA ${map} drought outlook returned status 301`);
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, `NOAA ${map} drought outlook returned status 301`);
  });

  it('(u) MET Malaysia rejects a body one byte over its cap, once', async () => {
    mode = 'malaysia-oversize';
    const service = new MetMalaysiaService({ baseUrl: origin.url });
    const error = await rejection(service.getDistrictForecasts());
    expect(error.message).toBe('MET Malaysia response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'MET Malaysia response too large');
  });

  it('(v) MET Malaysia does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new MetMalaysiaService({ baseUrl: origin.url });
    const error = await rejection(service.getDistrictForecasts());
    expect(error.message).toBe('MET Malaysia returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'MET Malaysia returned status 301');
  });

  it('(w) SMHI rejects a file body one byte over its cap, once', async () => {
    mode = 'smhi-oversize';
    const service = new SmhiService({ baseUrl: origin.url });
    const error = await rejection(service.getFile('high', 98230, 'latest-months'));
    expect(error.message).toBe('SMHI response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'SMHI response too large');
  });

  it('(x) SMHI does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new SmhiService({ baseUrl: origin.url });
    const error = await rejection(service.getStations('high'));
    expect(error.message).toBe('SMHI returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'SMHI returned status 301');
  });

  it('(y) SMHI refuses a gzip body that is small on the wire and over the cap once decoded', async () => {
    mode = 'smhi-gzip';
    const service = new SmhiService({ baseUrl: origin.url });
    const error = await rejection(service.getFile('precip', 98230, 'corrected-archive'));
    expect(error.message).toBe('SMHI response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'SMHI response too large');
  });

  it('(z) MeteoSwiss rejects a file body one byte over its cap, once', async () => {
    mode = 'swiss-oversize';
    const service = new MeteoSwissService({ baseUrl: origin.url });
    const error = await rejection(service.getFile('BER', 'recent'));
    expect(error.message).toBe('MeteoSwiss response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'MeteoSwiss response too large');
  });

  it('(aa) MeteoSwiss does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new MeteoSwissService({ baseUrl: origin.url });
    const error = await rejection(service.getStations());
    expect(error.message).toBe('MeteoSwiss returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'MeteoSwiss returned status 301');
  });

  it('(ab) MeteoSwiss refuses a gzip body that is small on the wire and over the cap once decoded', async () => {
    mode = 'swiss-gzip';
    const service = new MeteoSwissService({ baseUrl: origin.url });
    const error = await rejection(service.getFile('BER', 'historical'));
    expect(error.message).toBe('MeteoSwiss response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'MeteoSwiss response too large');
  });

  it('(ac) ECCC city forecast rejects a body one byte over its cap, once', async () => {
    mode = 'city-oversize';
    const service = new EcccCityForecastService({ baseUrl: origin.url });
    const error = await rejection(service.getForecastsNear(45.42, -75.7));
    expect(error.message).toBe('ECCC city forecast response too large');
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'ECCC city forecast response too large');
  });

  it('(ad) ECCC city forecast does not follow a 301 and ends in the fixed status text', async () => {
    mode = 'redirect';
    const service = new EcccCityForecastService({ baseUrl: origin.url });
    const error = await rejection(service.getForecastsNear(45.42, -75.7));
    expect(error.message).toBe('ECCC city forecast returned status 301');
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'ECCC city forecast returned status 301');
  });

  const DUTCH_ENDING =
    ' This is not an all-clear. See the official warnings of KNMI: https://www.knmi.nl/nederland-nu/weer/waarschuwingen (land) ' +
  'and https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/waarschuwingen-kust-en-noordzee (coast and North Sea)';

  it('(ae) MeteoAlarm rejects a Dutch list one byte over its cap, once', async () => {
    mode = 'nl-list-oversize';
    const service = new MeteoAlarmService({ baseURL: `${origin.url}/api/v1/warnings` });
    const error = await rejection(service.getWarnings('nl'));
    expect(error.message).toBe(`MeteoAlarm response too large.${DUTCH_ENDING}`);
    expect(origin.hits).toBe(1);
    expectCleanRender(error, 'MeteoAlarm response too large');
  });

  it('(af) MeteoAlarm does not follow a 301 of the Dutch list', async () => {
    mode = 'nl-list-redirect';
    const service = new MeteoAlarmService({ baseURL: `${origin.url}/api/v1/warnings` });
    const error = await rejection(service.getWarnings('nl'));
    expect(error.message).toBe(`MeteoAlarm API returned status 301.${DUTCH_ENDING}`);
    expect(origin.hits).toBe(1);
    expect(target.hits).toBe(0);
    expectCleanRender(error, 'MeteoAlarm API returned status 301');
  });

  it.each([
    ['(ag) one byte over its cap', 'nl-document-oversize', 'unusable'],
    ['(ah) moved with a 301', 'nl-document-redirect', 'refused']
  ] as const)('%s: a Dutch document is counted, and the others are shown', async (_label, answer, fault) => {
    mode = answer;
    const service = new MeteoAlarmService({ baseURL: `${origin.url}/api/v1/warnings` });
    const list = await service.getWarnings('nl');
    expect(list.map(warning => warning.identifier)).toEqual(['doc-1', 'doc-2']);
    expect(list.unreadableCount).toBe(1);
    expect(list.documentOutcomes).toMatchObject({ loaded: 2, [fault]: 1 });
    expect(origin.hits).toBe(4);
    expect(target.hits).toBe(0);
  });

  describe('MeteoAlarm: the short list of Switzerland in place of its full feed', () => {
    const SWISS_FEED = '/api/v1/warnings/feeds-switzerland';
    const SWISS_LIST = '/feeds/meteoalarm-legacy-atom-switzerland';
    const swissService = (): MeteoAlarmService =>
      new MeteoAlarmService({ baseURL: `${origin.url}/api/v1/warnings`, timeout: 1_000 });

    beforeEach(() => {
      swissPaths = [];
      swissCuts = 0;
    });

    function expectShortList(list: Awaited<ReturnType<MeteoAlarmService['getWarnings']>>): void {
      expect(list.map(warning => warning.identifier)).toEqual(['doc-0', 'doc-1', 'doc-2']);
      expect(list.listUpdated).toBeDefined();
      expect(list).not.toHaveProperty('unreadableCount');
      expect(swissPaths.slice(0, 2)).toEqual([SWISS_FEED, SWISS_LIST]);
      expect(swissPaths.slice(2).sort()).toEqual([0, 1, 2].map(i => `${SWISS_FEED}/doc-${i}`));
    }

    it('(ai) a feed that stops after one byte: the list answers, and the feed\'s connection is closed', async () => {
      mode = 'ch-feed-hangs';
      expectShortList(await swissService().getWarnings('ch'));
      await vi.waitFor(() => expect(swissCuts).toBe(1));
    });

    it('(aj) a feed over its limit: the list answers', async () => {
      mode = 'ch-feed-oversize';
      const service = swissService();
      // A small limit in place of the 68 MiB of the service.
      (service as unknown as { client: AxiosInstance }).client.defaults.maxContentLength = 1_000;
      expectShortList(await service.getWarnings('ch'));
    });

    it('(ak) a feed that is moved with a 301: its own error, and no list', async () => {
      mode = 'ch-feed-redirect';
      const error = await rejection(swissService().getWarnings('ch'));
      expect(error.message).toBe('MeteoAlarm API returned status 301');
      expect(swissPaths).toEqual([SWISS_FEED]);
      expect(target.hits).toBe(0);
    });

    it('(al) both stop: the feed\'s timeout, and both connections are closed', async () => {
      mode = 'ch-both-hang';
      const error = await rejection(swissService().getWarnings('ch'));
      expect(error.message).toBe('MeteoAlarm request timed out');
      expect(swissPaths).toEqual([SWISS_FEED, SWISS_LIST]);
      await vi.waitFor(() => expect(swissCuts).toBe(2));
    });
  });

  describe("Hub'Eau, both requests", () => {
    const hubeau = (): HubeauService => new HubeauService({ baseUrl: origin.url });

    it('(am) a station list one byte over its cap is refused, once', async () => {
      mode = 'hubeau-stations-oversize';
      const error = await rejection(hubeau().getStationsNear(48.86, 2.35));
      expect(error.message).toBe("Hub'Eau response too large");
      expect(origin.hits).toBe(1);
      expectCleanRender(error, "Hub'Eau response too large");
    });

    it('(an) a page of readings one byte over its cap is refused, once', async () => {
      mode = 'hubeau-readings-oversize';
      const error = await rejection(hubeau().getLatestReadings(48.86, 2.35, ['F700000103']));
      expect(error.message).toBe("Hub'Eau response too large");
      expect(origin.hits).toBe(1);
      expectCleanRender(error, "Hub'Eau response too large");
    });

    it('(ao) neither request follows a 301', async () => {
      mode = 'redirect';
      const first = await rejection(hubeau().getStationsNear(48.86, 2.35));
      const second = await rejection(hubeau().getLatestReadings(48.86, 2.35, ['F700000103']));
      expect([first.message, second.message]).toEqual(["Hub'Eau returned status 301", "Hub'Eau returned status 301"]);
      expect(origin.hits).toBe(2);
      expect(target.hits).toBe(0);
    });

    it('(ap) one page of more readings, HTTP 206, is a good answer', async () => {
      mode = 'hubeau-page';
      const readings = await hubeau().getLatestReadings(48.86, 2.35, ['V300002001']);
      expect(readings.get('V300002001')?.H).toMatchObject({ quality: 16 });
      expect(origin.hits).toBe(1);
    });
  });

  describe('Environment Agency rain, both requests', () => {
    const rain = (): EaRainfallService => new EaRainfallService({ baseUrl: origin.url });
    const gauge = { ref: '592860', measureId: 'm' };
    const TOO_LARGE = 'Environment Agency rainfall response too large';

    it('(aq) a gauge list one byte over its cap is refused, once', async () => {
      mode = 'ea-rain-stations-oversize';
      const error = await rejection(rain().getStations());
      expect(error.message).toBe(TOO_LARGE);
      expect(origin.hits).toBe(1);
      expectCleanRender(error, TOO_LARGE);
    });

    it('(ar) the readings of a gauge one byte over their cap are refused, once', async () => {
      mode = 'ea-rain-readings-oversize';
      const error = await rejection(rain().getReadings(gauge));
      expect(error.message).toBe(TOO_LARGE);
      expect(origin.hits).toBe(1);
      expectCleanRender(error, TOO_LARGE);
    });

    it('(as) neither request follows a 301', async () => {
      mode = 'redirect';
      const first = await rejection(rain().getStations());
      const second = await rejection(rain().getReadings(gauge));
      const text = 'Environment Agency rainfall returned status 301';
      expect([first.message, second.message]).toEqual([text, text]);
      expect(origin.hits).toBe(2);
      expect(target.hits).toBe(0);
    });
  });

  describe("NEA's two-hour forecast", () => {
    it('(at) a file one byte over its cap is refused, once', async () => {
      mode = 'nea-two-hour-oversize';
      const error = await rejection(new NeaTwoHourForecastService({ baseUrl: origin.url }).getForecast());
      expect(error.message).toBe('NEA two-hour forecast response too large');
      expect(origin.hits).toBe(1);
      expectCleanRender(error, 'NEA two-hour forecast response too large');
    });

    it('(au) a 301 is not followed', async () => {
      mode = 'redirect';
      const error = await rejection(new NeaTwoHourForecastService({ baseUrl: origin.url }).getForecast());
      expect(error.message).toBe('NEA two-hour forecast returned status 301');
      expect(origin.hits).toBe(1);
      expect(target.hits).toBe(0);
    });
  });

  describe("SMHI's river flow", () => {
    it('(av) a file one byte over its cap is refused, once', async () => {
      mode = 'smhi-flow-oversize';
      const error = await rejection(new SmhiHydroService({ baseUrl: origin.url }).getLatestFlow());
      expect(error.message).toBe('SMHI river flow response too large');
      expect(origin.hits).toBe(1);
      expectCleanRender(error, 'SMHI river flow response too large');
    });

    it('(aw) a 301 is not followed', async () => {
      mode = 'redirect';
      const error = await rejection(new SmhiHydroService({ baseUrl: origin.url }).getLatestFlow());
      expect(error.message).toBe('SMHI river flow returned status 301');
      expect(origin.hits).toBe(1);
      expect(target.hits).toBe(0);
    });
  });

  describe("MET Malaysia's warnings", () => {
    const text = (reason: string): string =>
      `MET Malaysia's warnings could not be read (${reason}), so a warning may be in force. This is not an all-clear. Look here: https://www.met.gov.my`;

    it('(ax) a list one byte over its cap is refused, once', async () => {
      mode = 'malaysia-warnings-oversize';
      const error = await rejection(new MetMalaysiaWarningsService({ baseUrl: origin.url }).getWarnings());
      expect(error.message).toBe(text('too large'));
      expect(origin.hits).toBe(1);
      expectCleanRender(error, text('too large'));
    });

    it('(ay) a 301 is not followed', async () => {
      mode = 'redirect';
      const error = await rejection(new MetMalaysiaWarningsService({ baseUrl: origin.url }).getWarnings());
      expect(error.message).toBe(text('not available'));
      expect(origin.hits).toBe(1);
      expect(target.hits).toBe(0);
    });
  });
});
