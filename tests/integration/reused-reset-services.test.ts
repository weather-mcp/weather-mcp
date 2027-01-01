/**
 * The seam's one repeat (plan-reused-connection-reset) seen through real services: what a caller gets
 * when the server has closed the reused connection. Loopback only, one server and one service per test.
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import axios from 'axios';
import type { AxiosInstance } from 'axios';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { EcccSwobService } from '../../src/services/ecccSwob.js';
import { DmiObservationsService } from '../../src/services/dmiObservations.js';
import { ArsoDailyService } from '../../src/services/arsoDaily.js';
import { EstonianDailyService } from '../../src/services/estonianDaily.js';
import { DmiDailyService } from '../../src/services/dmiDaily.js';
import { EcccDailyService } from '../../src/services/ecccDaily.js';
import { ecccStationList } from '../helpers/ecccDailyFixture.js';
import { FmiDailyService } from '../../src/services/fmiDaily.js';
import { FmiObservationsService } from '../../src/services/fmiObservations.js';
import { GeosphereDailyService } from '../../src/services/geosphereDaily.js';
import { GeosphereObservationsService } from '../../src/services/geosphereObservations.js';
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
import { MalaysiaWarningsError, MetMalaysiaWarningsService } from '../../src/services/metMalaysiaWarnings.js';
import { GeoMetService } from '../../src/services/geomet.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { logger } from '../../src/utils/logger.js';
import { clearProxyEnv } from '../helpers/sourceProbeEnv.js';
import { startSourceProbeServer } from '../helpers/sourceProbeServer.js';
import { chmiPlaces, libusCsv, libusMonth, monthPage, precipitationPage, temperaturePage } from '../helpers/chmiDailyFixture.js';
import { dwdIndexPage, dwdStationList, recordedZip } from '../helpers/dwdDailyFixture.js';

const TORONTO = readFileSync(new URL('../fixtures/eccc-swob/toronto.json', import.meta.url), 'utf8');
const ENONTEKIO = readFileSync(new URL('../fixtures/fmi-observations/enontekio.xml', import.meta.url), 'utf8');

let restoreEnv: () => void;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  restoreEnv = clearProxyEnv();
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  restoreEnv();
});

const destroy: http.RequestListener = req => void req.socket.destroy();
const answer =
  (body: string | Buffer): http.RequestListener =>
  (_req, res) =>
    void res.end(body);

/**
 * A server that takes one listener per request, in order. One more request than listeners is answered
 * with 418, so it shows. The seam's pool holds one open connection to it.
 */
async function primedServer(...listeners: http.RequestListener[]) {
  const server = await startSourceProbeServer();
  onTestFinished(() => server.close());
  const origin = `http://127.0.0.1:${server.port}`;
  /** The client port of each request: the same one means the same connection. */
  const ports: Array<number | undefined> = [];
  server.reset(answer(''));
  await axios.get(`${origin}/prime`, { adapter: withRequestDeadline(), maxRedirects: 0, timeout: 5_000 });
  await new Promise(resolve => setImmediate(resolve));
  server.reset((req, res) => {
    ports.push(req.socket.remotePort);
    const next = listeners[server.requests.length - 1];
    if (next === undefined) res.writeHead(418).end();
    else next(req, res);
  });
  return { origin, requests: server.requests, ports };
}

describe('SWOB, a source with no retry', () => {
  const read = (baseUrl: string) => new EcccSwobService({ baseUrl }).getReadingsNear(43.65, -79.38);

  it('gives its readings, with no warning in the log', async () => {
    const { origin, requests } = await primedServer(destroy, answer(TORONTO));
    expect(await read(origin)).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toBe(requests[0]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('fails when the repeat is closed too, and is never an empty list', async () => {
    const { origin, requests } = await primedServer(destroy, destroy);
    await expect(read(origin)).rejects.toThrow('Unable to connect to the ECCC station readings API');
    expect(requests).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('Finnish station readings, a source with no retry', () => {
  const read = (baseUrl: string) => new FmiObservationsService({ baseUrl }).getReadingsNear(69.05, 20.79);

  it('gives its readings, with no warning in the log', async () => {
    const { origin, requests } = await primedServer(destroy, answer(ENONTEKIO));
    expect(await read(origin)).toHaveLength(3);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toBe(requests[0]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('fails when the repeat is closed too, and is never an empty list', async () => {
    const { origin, requests } = await primedServer(destroy, destroy);
    await expect(read(origin)).rejects.toThrow('Unable to connect to the Finnish station readings service');
    expect(requests).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ['readings', 'nuuk', 1, (s: DmiObservationsService) => s.getRowsNear(64.18, -51.69)],
  ['list', 'stations', 10, (s: DmiObservationsService) => s.getStations()]
] as const)('Danish station %s, a read with no retry', (_name, fixture, count, call) => {
  const body = readFileSync(new URL(`../fixtures/dmi-observations/${fixture}.json`, import.meta.url), 'utf8');
  const read = (baseUrl: string) => call(new DmiObservationsService({ baseUrl }));

  it('gives its rows, with no warning in the log', async () => {
    const { origin, requests } = await primedServer(destroy, answer(body));
    expect(await read(origin)).toHaveLength(count);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toBe(requests[0]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('fails when the repeat is closed too, and is never an empty list', async () => {
    const { origin, requests } = await primedServer(destroy, destroy);
    await expect(read(origin)).rejects.toThrow('Unable to connect to the Danish station readings service');
    expect(requests).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

const fixture = (name: string): Buffer => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
const BLINDERN = { stationId: '0-20000-0-01492', name: 'OSLO - BLINDERN', latitude: 59.9423, longitude: 10.72 };
const DANISH_HIGHS = { stationId: '06186', country: 'DNK', element: 'high', startDate: '2026-12-20', endDate: '2026-12-29' } as const;
const LJUBLJANA = { stationId: 'LJUBL-ANA_BEZIGRAD_', name: 'Ljubljana', latitude: 46.0655, longitude: 14.5124 };
/** The Latvian list keeps stations by their dates, and its fixture was recorded at this instant (G408). */
const LVGMC_RECORDED = Date.UTC(2026, 11, 28, 0, 38);
const LVGMC_RIVERS_RECORDED = Date.UTC(2026, 11, 28, 23, 14);
/** The same for the Belgian list. */
const RMI_RECORDED = Date.UTC(2026, 11, 28, 19, 3);
/** `read` with `Date.now` held at `nowMs`; the timers of the sockets stay real. */
async function atClock<T>(nowMs: number, read: () => Promise<T>): Promise<T> {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
  try {
    return await read();
  } finally {
    clock.mockRestore();
  }
}
/** The rows of a read that gives one or none, so that none is an empty list. */
const one = (value: unknown): unknown[] => (value === null || value === undefined ? [] : [value]);
/** Name, the subject of its connection text, a usable body, one read. */
const STATION_READS: Array<[string, string, () => Buffer, (baseUrl: string) => Promise<unknown>]> = [
  ['Swiss station readings', 'the Swiss station readings service', () => fixture('meteoswiss-current/vqha80.csv'),
    baseUrl => new MeteoSwissCurrentService(new MeteoSwissService({ baseUrl }), { baseUrl }).getRows()],
  ['Swedish station temperatures', 'the Swedish station readings service', () => fixture('smhi-current/1.json'),
    baseUrl => new SmhiCurrentService({ baseUrl }).getValues('temperature')],
  ['Swedish station winds', 'the Swedish station readings service', () => fixture('smhi-current/4.json'),
    baseUrl => new SmhiCurrentService({ baseUrl }).getValues('wind')],
  ['Swedish station wind directions', 'the Swedish station readings service', () => fixture('smhi-current/3.json'),
    baseUrl => new SmhiCurrentService({ baseUrl }).getValues('direction')],
  ['Swedish station humidities', 'the Swedish station readings service', () => fixture('smhi-current/6.json'),
    baseUrl => new SmhiCurrentService({ baseUrl }).getValues('humidity')],
  ['Swedish station precipitation', 'the Swedish station readings service', () => fixture('smhi-current/7.json'),
    baseUrl => new SmhiCurrentService({ baseUrl }).getValues('precipitation')],
  ['German station temperatures', 'the German station readings service', () => fixture('dwd-observations/tu_00433.zip'),
    baseUrl => new DwdObservationsService({ baseUrl }).getFile('temperature', '00433')],
  ['German station winds', 'the German station readings service', () => fixture('dwd-observations/ff_00433.zip'),
    baseUrl => new DwdObservationsService({ baseUrl }).getFile('wind', '00433')],
  ['German station precipitation', 'the German station readings service', () => fixture('dwd-observations/rr_00433.zip'),
    baseUrl => new DwdObservationsService({ baseUrl }).getFile('precipitation', '00433')],
  ['German daily stations', 'the German station history service', () => dwdStationList(),
    async baseUrl => (await new DwdDailyService({ baseUrl }).getStations()).stations],
  ['German daily files', 'the German station history service', () => dwdIndexPage(),
    async baseUrl => [...(await new DwdDailyService({ baseUrl }).getIndex()).files]],
  ['German daily values', 'the German station history service', () => recordedZip('recent-00433'),
    async baseUrl => [...(await new DwdDailyService({ baseUrl }).getRecent('00433')).days]],
  ['German checked daily values', 'the German station history service', () => recordedZip('historical-00433'),
    async baseUrl => [...(await new DwdDailyService({ baseUrl }).getHistorical({ stationId: '00433', firstDay: -8036, lastDay: 20_453 })).days]],
  ['Finnish daily stations', 'the Finnish station history service', () => fixture('fmi-daily/national-2026-12-26.xml'),
    async baseUrl => (await new FmiDailyService({ baseUrl }).getStations('2026-12-26')).stations],
  ['Finnish daily values', 'the Finnish station history service', () => fixture('fmi-daily/june-1995.xml'),
    async baseUrl => [...await new FmiDailyService({ baseUrl }).getDays(['100968', '100971', '100976', '101004'], '1995-06-01', '1995-06-10')]],
  ['Danish daily stations', 'the Danish station history service', () => fixture('dmi-daily/stations-2026-12.json'),
    baseUrl => new DmiDailyService({ baseUrl }).getStations('2026-12-20', '2026-12-29')],
  ['Danish hourly values', 'the Danish station history service', () => fixture('dmi-daily/hourly-high.json'),
    async baseUrl => [...await new DmiDailyService({ baseUrl }).getHours(DANISH_HIGHS)]],
  ['Danish daily values', 'the Danish station history service', () => fixture('dmi-daily/daily-high.json'),
    async baseUrl => [...await new DmiDailyService({ baseUrl }).getDays(DANISH_HIGHS)]],
  ['Slovenian daily stations', 'the Slovenian station history service', () => fixture('arso-daily/stations-2026-12.xml'),
    baseUrl => new ArsoDailyService({ baseUrl }).getStations('2026-12-28', '2026-12-29')],
  ['Slovenian daily values', 'the Slovenian station history service', () => fixture('arso-daily/new-year-2026.xml'),
    async baseUrl => [...await new ArsoDailyService({ baseUrl }).getDays(['1895'], '2025-12-30', '2026-01-03')]],
  ['Canadian daily stations', 'the Canadian station history service', () => Buffer.from(JSON.stringify(ecccStationList())),
    baseUrl => new EcccDailyService({ baseUrl }).getStations()],
  ['Canadian daily values', 'the Canadian station history service', () => fixture('eccc-daily/halifax-1960-01.json'),
    baseUrl => new EcccDailyService({ baseUrl }).getDays({ stationId: '8202200', startDate: '1960-01-01', endDate: '1960-01-31' })],
  ['Estonian daily stations', 'the Estonian station history service', () => fixture('estonian-daily/stations.json'),
    baseUrl => new EstonianDailyService({ baseUrl }).getStations()],
  ['Estonian daily values', 'the Estonian station history service', () => fixture('estonian-daily/voru-precip-2026-11-to-12.json'),
    baseUrl => new EstonianDailyService({ baseUrl }).getDays({ stationId: 'AJVORU01', product: 'precip', startDate: '2026-11-01', endDate: '2026-12-29' })],
  ['Belgian daily stations', 'the Belgian station history service', () => fixture('rmi-observations/stations.json'),
    baseUrl => atClock(RMI_RECORDED, () => new RmiDailyService({ baseUrl }).getStations())],
  ['Belgian daily values', 'the Belgian station history service', () => fixture('rmi-daily/week.json'),
    baseUrl => atClock(RMI_RECORDED, async () => [...await new RmiDailyService({ baseUrl }).getDays('2026-12-22', '2026-12-27')])],
  ['Slovenian station list', 'the Slovenian station readings service', () => fixture('arso-observations/list.xml'),
    baseUrl => new ArsoObservationsService({ baseUrl }).getStations()],
  ['Slovenian station readings', 'the Slovenian station readings service', () => fixture('arso-observations/ljubljana.xml'),
    async baseUrl => one(await new ArsoObservationsService({ baseUrl }).getValues(LJUBLJANA))],
  ['Czech daily station places', 'the Czech station history service', () => Buffer.from(JSON.stringify(chmiPlaces())),
    async baseUrl => [await new ChmiDailyService({ baseUrl }).getPlaces()]],
  ['Czech daily temperature file list', 'the Czech station history service', () => Buffer.from(temperaturePage()),
    async baseUrl => [await new ChmiDailyService({ baseUrl }).getTemperatureStations()]],
  ['Czech daily precipitation file list', 'the Czech station history service', () => Buffer.from(precipitationPage()),
    async baseUrl => [await new ChmiDailyService({ baseUrl }).getPrecipitationStations()]],
  ['Czech daily month file list', 'the Czech station history service', () => Buffer.from(monthPage()),
    async baseUrl => [await new ChmiDailyService({ baseUrl }).getMonthFiles()]],
  ['Czech daily history file', 'the Czech station history service', () => Buffer.from(libusCsv('SRA')),
    async baseUrl => [await new ChmiDailyService({ baseUrl }).getHistory('0-20000-0-11520', 'SRA')]],
  ['Czech daily month file', 'the Czech station history service', () => Buffer.from(JSON.stringify(libusMonth())),
    async baseUrl => [await new ChmiDailyService({ baseUrl }).getMonth('0-20000-0-11520', '202612', '')]],
  ['Czech station list', 'the Czech station readings service', () => fixture('chmi-observations/stations.json'),
    baseUrl => new ChmiObservationsService({ baseUrl }).getStations()],
  ['Czech station quantities', 'the Czech station readings service', () => fixture('chmi-observations/quantities.json'),
    baseUrl => new ChmiObservationsService({ baseUrl }).getQuantities()],
  ['Czech station readings', 'the Czech station readings service', () => fixture('chmi-observations/libus-20261227.json'),
    async baseUrl => one(await new ChmiObservationsService({ baseUrl }).getValues('0-20000-0-11520'))],
  ['Czech river station list', 'the Czech river gauge service', () => fixture('chmi-rivers/stations-cut.json'),
    baseUrl => new ChmiRiversService({ baseUrl }).getStations()],
  ['Czech river readings', 'the Czech river gauge service', () => fixture('chmi-rivers/200600.json'),
    async baseUrl => one(await new ChmiRiversService({ baseUrl }).getReadings('0-203-1-200600'))],
  ['Latvian station readings', 'the Latvian station readings service', () => fixture('lvgmc-observations/readings.json'),
    baseUrl => new LvgmcObservationsService({ baseUrl }).getRows()],
  ['Latvian station list', 'the Latvian station readings service', () => fixture('lvgmc-observations/stations.json'),
    baseUrl => atClock(LVGMC_RECORDED, () => new LvgmcObservationsService({ baseUrl }).getStations())],
  ['South Tyrolean station readings', 'the South Tyrolean station readings service', () => fixture('south-tyrol-observations/sensors.json'),
    baseUrl => new SouthTyrolObservationsService({ baseUrl }).getRows()],
  ['South Tyrolean station list', 'the South Tyrolean station readings service', () => fixture('south-tyrol-observations/stations.json'),
    baseUrl => new SouthTyrolObservationsService({ baseUrl }).getStations()],
  ['Trentino station list', 'the Trentino station readings service', () => fixture('trentino-observations/stations.xml'),
    baseUrl => new TrentinoObservationsService({ baseUrl }).getStations()],
  ['Trentino station readings', 'the Trentino station readings service', () => fixture('trentino-observations/trento-laste.xml'),
    async baseUrl => one(await new TrentinoObservationsService({ baseUrl }).getValues('T0129'))],
  ['Latvian river station list', 'the Latvian river gauge service', () => fixture('lvgmc-rivers/stations.json'),
    baseUrl => atClock(LVGMC_RIVERS_RECORDED, () => new LvgmcRiversService({ baseUrl }).getStations())],
  ['Latvian river readings', 'the Latvian river gauge service', () => fixture('lvgmc-rivers/readings.json'),
    async baseUrl => [...(await new LvgmcRiversService({ baseUrl }).getReadings()).values()]],
  ['Belgian station readings', 'the Belgian station readings service', () => fixture('rmi-observations/readings.json'),
    baseUrl => atClock(RMI_RECORDED, () => new RmiObservationsService({ baseUrl }).getRows())],
  ['Belgian station list', 'the Belgian station readings service', () => fixture('rmi-observations/stations.json'),
    baseUrl => atClock(RMI_RECORDED, () => new RmiObservationsService({ baseUrl }).getStations())],
  ['WIS2 station reports', 'the WIS2 station reports service', () => fixture('wis2/south-africa.json'),
    baseUrl => new Wis2ObservationsService({ baseUrl }).getReadingsNear(-28.42, 21.26)],
  ['Dutch station list', 'the Dutch station readings service', () => fixture('meteogate-observations/netherlands.json'),
    baseUrl => new MeteoGateObservationsService(HUB_NETHERLANDS, { baseUrl }).getStations()],
  ['Norwegian station heights', 'the Norwegian station readings service', () => Buffer.from('{"elevation":[90]}'),
    elevationBaseUrl => new MeteoGateObservationsService(HUB_NORWAY, { elevationBaseUrl }).getHeights([BLINDERN])],
  ['Norwegian station readings', 'the Norwegian station readings service', () => fixture('meteogate-observations/blindern.json'),
    async baseUrl => one(await new MeteoGateObservationsService(HUB_NORWAY, { baseUrl }).getValues(BLINDERN))]
];

describe.each(STATION_READS)('%s, a read with no retry', (_name, contact, body, read) => {
  it('gives its rows, with no warning in the log', async () => {
    const { origin, requests } = await primedServer(destroy, answer(body()));
    expect((await read(origin) as unknown[]).length).toBeGreaterThan(0);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toBe(requests[0]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('fails when the repeat is closed too, and is never an empty list', async () => {
    const { origin, requests } = await primedServer(destroy, destroy);
    await expect(read(origin)).rejects.toThrow(`Unable to connect to ${contact}`);
    expect(requests).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('what goes out for the Finnish daily values', () => {
  it('has the name `fmisid` once for each number, and no coordinate', async () => {
    const { origin, requests } = await primedServer(answer(fixture('fmi-daily/june-1995.xml')));
    await new FmiDailyService({ baseUrl: origin }).getDays(['101004', '100968', '100976', '100971'], '1995-06-01', '1995-06-10');
    expect(requests).toEqual([
      '/wfs?fmisid=100968&fmisid=100971&fmisid=100976&fmisid=101004&service=WFS&version=2.0.0&request=getFeature' +
        '&storedquery_id=fmi::observations::weather::daily::multipointcoverage&parameters=tmax,tmin,rrday,elevation' +
        '&starttime=1995-06-01T00:00:00Z&endtime=1995-06-10T00:00:00Z'
    ]);
  });

  it('has one box around the whole country for the station list', async () => {
    const { origin, requests } = await primedServer(answer(fixture('fmi-daily/national-2026-12-26.xml')));
    await new FmiDailyService({ baseUrl: origin }).getStations('2026-12-26');
    expect(requests).toEqual([
      '/wfs?service=WFS&version=2.0.0&request=getFeature&storedquery_id=fmi::observations::weather::daily::multipointcoverage' +
        '&parameters=tmax,tmin,rrday,elevation&starttime=2026-12-26T00:00:00Z&endtime=2026-12-26T00:00:00Z&bbox=19,59,32,71'
    ]);
  });
});

describe.each([
  ['readings', (s: GeosphereObservationsService) => s.getRows(['11200'])],
  ['list', (s: GeosphereObservationsService) => s.getStations()]
] as const)('Austrian station %s, a source that limits its requests', (_name, call) => {
  it('sends one request and fails: it is not repeated', async () => {
    const { origin, requests } = await primedServer(destroy, answer('{}'));
    await expect(call(new GeosphereObservationsService({ baseUrl: origin }))).rejects.toThrow(
      'Unable to connect to the Austrian station readings service'
    );
    expect(requests).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ['values', (s: GeosphereDailyService) => s.getDays(['5904'], '2025-01-01', '2025-01-10')],
  ['list', (s: GeosphereDailyService) => s.getStations()]
] as const)('Austrian daily station %s, a source that limits its requests', (_name, call) => {
  it('sends one request and fails: it is not repeated', async () => {
    const { origin, requests } = await primedServer(destroy, answer('{}'));
    await expect(call(new GeosphereDailyService({ baseUrl: origin }))).rejects.toThrow(
      'Unable to connect to the Austrian station history service'
    );
    expect(requests).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ['station list', (s: FoenRiversService) => s.getStations()],
  ['readings', (s: FoenRiversService) => s.getReadings(['2135'])]
] as const)('Swiss river %s, a POST', (_name, call) => {
  it('sends one request and fails: it is not repeated', async () => {
    const { origin, requests } = await primedServer(destroy, answer('{}'));
    await expect(call(new FoenRiversService({ baseUrl: origin }))).rejects.toThrow(
      'Unable to connect to the Swiss river gauge service'
    );
    expect(requests).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('GeoMet alerts, with their own retries off', () => {
  const read = (baseURL: string) => new GeoMetService({ baseURL, maxRetries: 0 }).getAlerts(43.65, -79.38);
  const ONE_ALERT = JSON.stringify({
    type: 'FeatureCollection',
    numberMatched: 1,
    features: [
      {
        type: 'Feature',
        id: 'a1',
        properties: {
          alert_type: 'warning',
          status_en: 'active',
          expiration_datetime: '2099-01-01T00:00:00.000Z',
          feature_id: 'a1'
        }
      }
    ]
  });

  it('are read by the repeat', async () => {
    const { origin, requests } = await primedServer(destroy, answer(ONE_ALERT));
    expect((await read(origin)).map(({ properties }) => properties.feature_id)).toEqual(['a1']);
    expect(requests).toHaveLength(2);
  });

  it('fail when the repeat is closed too, and are never an empty list', async () => {
    const { origin, requests } = await primedServer(destroy, destroy);
    await expect(read(origin)).rejects.toThrow();
    expect(requests).toHaveLength(2);
  });
});

describe('national CAP', () => {
  const DOCUMENT_PATH = '/feeds/CAP/oladecalor/87148_cap_es.xml';
  const INDEX_PATH = '/CAP/AR.php';
  const INDEX =
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Ultimos Avisos</title>` +
    `<link>https://ssl.smn.gob.ar${INDEX_PATH}</link><item><title>Aviso</title>` +
    `<link>https://ssl.smn.gob.ar${DOCUMENT_PATH}</link><guid>https://ssl.smn.gob.ar${DOCUMENT_PATH}</guid>` +
    `<pubDate>Wed, 23 Dec 2026 21:43:00 GMT</pubDate></item></channel></rss>`;
  /** Argentina's feed as shipped, and the same feed with nothing that rations it. */
  const RATIONED = NATIONAL_CAP_FEEDS.ar;
  const FREE: NationalCapFeed = { ...RATIONED, documentRefusalPauseMinutes: undefined };

  /** The allowlist needs `https:` links on SMN's hosts, so an interceptor sends them to the server. */
  function read(feed: NationalCapFeed, origin: string) {
    const service = new NationalCapService({ feeds: { ar: feed }, now: () => new Date('2026-12-24T04:00:00Z') });
    const { client } = service as unknown as { client: AxiosInstance };
    client.interceptors.request.use(config => {
      config.url = config.url?.replace(/^https:\/\/(?:ssl|www3)\.smn\.gob\.ar/, origin);
      return config;
    });
    return service.getWarnings('ar');
  }

  it('a document whose repeat is closed too counts as not loaded', async () => {
    const { origin, requests, ports } = await primedServer(answer(INDEX), destroy, destroy);
    expect(await read(FREE, origin)).toMatchObject({ warnings: [], unavailableCount: 1 });
    expect(requests).toEqual([INDEX_PATH, DOCUMENT_PATH, DOCUMENT_PATH]);
    // The document's first try was on the reused connection, and its repeat was not.
    expect(ports[1]).toBe(ports[0]);
    expect(ports[2]).not.toBe(ports[0]);
  });

  it('a document of a rationed feed is asked for once, and counts as not loaded', async () => {
    const { origin, requests, ports } = await primedServer(answer(INDEX), destroy);
    expect(await read(RATIONED, origin)).toMatchObject({ warnings: [], unavailableCount: 1 });
    expect(requests).toEqual([INDEX_PATH, DOCUMENT_PATH]);
    expect(ports[1]).toBe(ports[0]);
  });

  it('an index whose repeat is closed too is an error, never "no warnings"', async () => {
    const { origin, requests } = await primedServer(destroy, destroy);
    await expect(read(FREE, origin)).rejects.toThrow(/^Unable to connect to the .+ alert feed$/);
    expect(requests).toEqual([INDEX_PATH, INDEX_PATH]);
  });
});

describe("MET Malaysia's warnings, a rationed source", () => {
  it('are not asked for again: one request, and an error', async () => {
    const { origin, requests } = await primedServer(destroy, answer('[{"heading_en":"X"}]'));
    const error = await new MetMalaysiaWarningsService({ baseUrl: origin }).getWarnings().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MalaysiaWarningsError);
    expect(error).toMatchObject({ reason: 'could not connect' });
    expect(requests).toEqual(['/weather/warning/']);
  });
});
