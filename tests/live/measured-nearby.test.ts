/**
 * Live smoke test for the station services of the measured section: FMI (Finland), DMI (Denmark, Greenland,
 * Faroe Islands), GeoSphere Austria, SMHI (Sweden), MeteoSwiss, DWD (Germany), ARSO (Slovenia), CHMI (Czechia),
 * LVĢMC (Latvia), RMI (Belgium), and KNMI (Netherlands) and MET Norway through EUMETNET's hub. Never in `npm test`; run with `npm run test:live`
 * (read it with `--reporter=verbose --silent=false`, G175).
 *
 * Requests, through the real services: one for FMI, two for DMI, two for GeoSphere, five for SMHI, three for
 * MeteoSwiss, four to seven for DWD, two to four for ARSO, three to five for CHMI, two or three for LVĢMC,
 * two for RMI, three to five each for KNMI and MET Norway (one of them to Open-Meteo). The combined read of SMHI, MeteoSwiss and DWD hides a part that failed, so each part is read by itself first;
 * the combined read then answers from the cache, which must be on. Each test
 * asserts what production parses and shows: the station that is chosen for a town is current and near the
 * town's height. A GeoSphere request may take 30 s, and its two go one after the other, so that test can
 * take a minute. No test retries. A test skips (reported skipped, with the reason as its note) only on the
 * service's own fixed transport messages. An unusable body and a 4xx other than 429 are rethrown (G9).
 * Two answers are known to be normal for some minutes, so each gets one more try after a wait: ARSO's list served in
 * part while it is written (5 minutes) and the 404 while the Latvian portal reloads its table (90 seconds). A real
 * change of the format fails twice. The hub answers 404 for a station with nothing in the time asked for: that one text
 * is no reading, and the service then tries the second station.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { ArsoObservationsService } from '../../src/services/arsoObservations.js';
import { ChmiObservationsService } from '../../src/services/chmiObservations.js';
import { DmiObservationsService } from '../../src/services/dmiObservations.js';
import { FmiObservationsService } from '../../src/services/fmiObservations.js';
import { GeosphereObservationsService } from '../../src/services/geosphereObservations.js';
import { DwdObservationsService } from '../../src/services/dwdObservations.js';
import { LvgmcObservationsService } from '../../src/services/lvgmcObservations.js';
import { SouthTyrolObservationsService } from '../../src/services/southTyrolObservations.js';
import { TrentinoObservationsService } from '../../src/services/trentinoObservations.js';
import { MeteoGateObservationsService } from '../../src/services/meteoGateObservations.js';
import { MeteoSwissService } from '../../src/services/meteoSwiss.js';
import { MeteoSwissCurrentService } from '../../src/services/meteoSwissCurrent.js';
import { RmiObservationsService } from '../../src/services/rmiObservations.js';
import { SmhiCurrentService } from '../../src/services/smhiCurrent.js';
import type { StationInfo, StationReading } from '../../src/types/measuredStation.js';
import { chooseDwdStations, type DwdRow } from '../../src/utils/dwdObservations.js';
import { HUB_NETHERLANDS, HUB_NORWAY, hubShortlist, withHubHeights, type HubHeight } from '../../src/utils/meteoGateObservations.js';
import type { SmhiQuantity, SmhiValue } from '../../src/utils/smhiCurrent.js';
import { joinStations, nearestStations, selectMeasuredReading } from '../../src/utils/measuredNearby.js';

/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const HOUR_MS = 60 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;

const TRANSPORT =
  /^(?:(?:(?:Finnish|Danish|Austrian|Swiss) station (?:readings|list)|Swedish station (?:temperatures|winds|wind directions|humidities|precipitation)|German station (?:list|temperatures|winds|precipitation)|(?:Slovenian|Latvian|Belgian|South Tyrolean|Trentino) station (?:list|readings)|(?:Dutch|Norwegian) station (?:list|heights|readings)|Czech station (?:list|quantities|readings)|MeteoSwiss) (?:request timed out|rate limit exceeded|server error \(status 5\d\d\))|Unable to connect to the (?:(?:Finnish|Danish|Austrian|Swedish|Swiss|German|Slovenian|Czech|Latvian|Belgian|Dutch|Norwegian|South Tyrolean|Trentino) station readings|MeteoSwiss) service)$/;

function isTransportFailure(error: unknown): error is Error {
  return error instanceof Error && TRANSPORT.test(error.message);
}

/** The values of reads that have all settled. Another failure is thrown first; then a transport one skips. */
function valuesOf<T extends unknown[]>(ctx: TestContext, settled: { [K in keyof T]: PromiseSettledResult<T[K]> }): T {
  const failed = settled.flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []));
  for (const reason of failed) if (!isTransportFailure(reason)) throw reason;
  if (failed.length > 0) {
    skipUnverified(ctx, `transport failure (${failed.map((reason) => (reason as Error).message).join('; ')})`);
  }
  return settled.map((result) => (result as PromiseFulfilledResult<unknown>).value) as T;
}

/** One read, and once more after `waitMs` when it failed with exactly `message`. */
async function readAgainAfter<T>(message: string, waitMs: number, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof Error) || error.message !== message) throw error;
    console.log(`Live: "${message}"; one more try in ${waitMs / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    return read();
  }
}

interface Town {
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number;
}

function expectShown(readings: StationReading[], town: Town, maxAgeMs = HOUR_MS): void {
  const nowMs = Date.now();
  const chosen = selectMeasuredReading(readings, town.latitude, town.longitude, town.elevationM, nowMs, undefined, maxAgeMs);
  console.log(`Live ${town.name}: ${readings.length} readings; chosen ${JSON.stringify(chosen)}`);
  expect(chosen, `${town.name}: a station is chosen`).not.toBeNull();
  if (chosen === null) return;
  expect(nowMs - chosen.observedAtMs).toBeLessThanOrEqual(maxAgeMs);
  expect(nowMs - chosen.observedAtMs).toBeGreaterThanOrEqual(-FUTURE_SKEW_MS);
  expect(chosen.distanceKm).toBeLessThanOrEqual(25);
  expect(Math.abs((chosen.elevationM ?? NaN) - town.elevationM)).toBeLessThanOrEqual(200);
  expect(chosen.temperatureC).toBeGreaterThan(-60);
  expect(chosen.temperatureC).toBeLessThan(45);
}

describe('Live measured station readings', () => {
  it('FMI: Helsinki has a current station', { retry: 0 }, async (ctx) => {
    const town = { name: 'Helsinki', latitude: 60.17, longitude: 24.94, elevationM: 10 };
    const settled = await Promise.allSettled([new FmiObservationsService().getReadingsNear(town.latitude, town.longitude)]);
    const [readings] = valuesOf<[StationReading[]]>(ctx, settled);
    expectShown(readings, town);
  });

  it('DMI: Copenhagen has a current station, and the list has one entry for each number', { retry: 0 }, async (ctx) => {
    const town = { name: 'Copenhagen', latitude: 55.68, longitude: 12.57, elevationM: 7 };
    const service = new DmiObservationsService();
    const settled = await Promise.allSettled([service.getRowsNear(town.latitude, town.longitude), service.getStations()]);
    const [rows, stations] = valuesOf<[Awaited<ReturnType<typeof service.getRowsNear>>, Awaited<ReturnType<typeof service.getStations>>]>(ctx, settled);
    expect(stations.length).toBeGreaterThan(100);
    expect(new Set(stations.map((station) => station.stationId)).size).toBe(stations.length);
    expectShown(joinStations(rows, stations, Date.now()), town);
  });

  it('GeoSphere: Vienna has a current station in the national answer', { retry: 0, timeout: 90_000 }, async (ctx) => {
    const town = { name: 'Vienna', latitude: 48.21, longitude: 16.37, elevationM: 171 };
    const settled = await Promise.allSettled([new GeosphereObservationsService().getReadingsNear()]);
    const [readings] = valuesOf<[StationReading[]]>(ctx, settled);
    expect(readings.length).toBeGreaterThan(100);
    expectShown(readings, town);
  });

  it('SMHI: Stockholm has a current station, and each of the five lists is readable', { retry: 0, timeout: 60_000 }, async (ctx) => {
    const town = { name: 'Stockholm', latitude: 59.33, longitude: 18.07, elevationM: 17 };
    const service = new SmhiCurrentService();
    const quantities: SmhiQuantity[] = ['temperature', 'wind', 'direction', 'humidity', 'precipitation'];
    const settled = await Promise.allSettled(quantities.map((quantity) => service.getValues(quantity)));
    for (const values of valuesOf<SmhiValue[][]>(ctx, settled)) expect(values.length).toBeGreaterThan(50);
    expectShown(await service.getReadingsNear(town.latitude, town.longitude), town, 90 * 60 * 1000);
  });

  it('MeteoSwiss: Zurich has a current station in the national file', { retry: 0, timeout: 60_000 }, async (ctx) => {
    const town = { name: 'Zurich', latitude: 47.38, longitude: 8.54, elevationM: 408 };
    const lists = new MeteoSwissService();
    const service = new MeteoSwissCurrentService(lists);
    const settled = await Promise.allSettled([service.getRows(), lists.getStations(), lists.getInventory()]);
    const [rows] = valuesOf<[unknown[], unknown[], unknown]>(ctx, settled as never);
    expect(rows.length).toBeGreaterThan(100);
    expectShown(await service.getReadingsNear(), town);
  });

  it('DWD: Berlin has a current station, and each of its three files is readable', { retry: 0, timeout: 60_000 }, async (ctx) => {
    const town = { name: 'Berlin', latitude: 52.52, longitude: 13.405, elevationM: 38 };
    const service = new DwdObservationsService();
    const [stations] = valuesOf<[StationInfo[]]>(ctx, (await Promise.allSettled([service.getStations()])) as never);
    expect(stations.length).toBeGreaterThan(300);
    const [first] = chooseDwdStations(stations, town.latitude, town.longitude, town.elevationM);
    const settled = await Promise.allSettled([
      service.getFile('temperature', first.stationId),
      service.getFile('wind', first.stationId),
      service.getFile('precipitation', first.stationId)
    ]);
    for (const rows of valuesOf<DwdRow[][]>(ctx, settled)) expect(rows.length).toBeGreaterThan(0);
    const readings = await service.getReadingsNear(town.latitude, town.longitude, undefined, Promise.resolve(town.elevationM));
    expectShown(readings, town, 90 * 60 * 1000);
  });

  it('ARSO: Ljubljana has a current station, and the list and its file are readable', { retry: 0, timeout: 360_000 }, async (ctx) => {
    const town = { name: 'Ljubljana', latitude: 46.05, longitude: 14.51, elevationM: 299 };
    const service = new ArsoObservationsService();
    const part = 'Slovenian station list returned an unusable response';
    const [stations] = valuesOf<[StationInfo[]]>(ctx, (await Promise.allSettled([
      readAgainAfter(part, 5 * 60_000, () => service.getStations())
    ])) as never);
    expect(stations.length).toBeGreaterThanOrEqual(80);
    const [first] = nearestStations(stations, town.latitude, town.longitude, town.elevationM, 1);
    const [values] = valuesOf<[unknown]>(ctx, (await Promise.allSettled([service.getValues(first)])) as never);
    expect(values).toBeDefined();
    expectShown(await service.getReadingsNear(town.latitude, town.longitude, undefined, Promise.resolve(town.elevationM)), town);
  });

  it('CHMI: Prague has a current station, and its two lists are readable', { retry: 0, timeout: 60_000 }, async (ctx) => {
    const town = { name: 'Prague', latitude: 50.08, longitude: 14.44, elevationM: 200 };
    const service = new ChmiObservationsService();
    const settled = await Promise.allSettled([service.getStations(), service.getQuantities()]);
    const [stations, numbers] = valuesOf<[StationInfo[], readonly string[]]>(ctx, settled as never);
    expect(stations.length).toBeGreaterThan(500);
    expect(numbers.length).toBeGreaterThan(200);
    const usable = stations.filter((station) => numbers.includes(station.stationId));
    const [first] = nearestStations(usable, town.latitude, town.longitude, town.elevationM, 1);
    const [values] = valuesOf<[unknown]>(ctx, (await Promise.allSettled([service.getValues(first.stationId)])) as never);
    expect(values).toBeDefined();
    const readings = await service.getReadingsNear(town.latitude, town.longitude, undefined, Promise.resolve(town.elevationM));
    expectShown(readings, town, 90 * 60 * 1000);
  });

  it('LVĢMC: Riga has a current station in the national answer', { retry: 0, timeout: 120_000 }, async (ctx) => {
    const town = { name: 'Riga', latitude: 56.95, longitude: 24.11, elevationM: 7 };
    const service = new LvgmcObservationsService();
    const settled = await Promise.allSettled([
      readAgainAfter('Latvian station readings returned status 404', 90_000, () => service.getRows()),
      service.getStations()
    ]);
    const [rows, stations] = valuesOf<[unknown[], StationInfo[]]>(ctx, settled as never);
    expect(rows.length).toBeGreaterThan(20);
    expect(stations.length).toBeGreaterThan(25);
    expectShown(await service.getReadingsNear(), town, 90 * 60 * 1000);
  });

  it('South Tyrol: Bolzano has a current station in the answer for the province', { retry: 0, timeout: 60_000 }, async (ctx) => {
    const town = { name: 'Bolzano', latitude: 46.4983, longitude: 11.3548, elevationM: 262 };
    const service = new SouthTyrolObservationsService();
    const settled = await Promise.allSettled([service.getRows(), service.getStations()]);
    const [rows, stations] = valuesOf<[unknown[], StationInfo[]]>(ctx, settled as never);
    expect(rows.length).toBeGreaterThan(70);
    expect(stations.length).toBeGreaterThan(150);
    expectShown(await service.getReadingsNear(), town);
  });

  it('Trentino: Trento has a current station, and the list and its values are readable', { retry: 0, timeout: 60_000 }, async (ctx) => {
    const town = { name: 'Trento', latitude: 46.0679, longitude: 11.1211, elevationM: 194 };
    const service = new TrentinoObservationsService();
    const [stations] = valuesOf<[StationInfo[]]>(ctx, (await Promise.allSettled([service.getStations()])) as never);
    expect(stations.length).toBeGreaterThan(90);
    const [first] = nearestStations(stations, town.latitude, town.longitude, town.elevationM, 1);
    const [values] = valuesOf<[unknown]>(ctx, (await Promise.allSettled([service.getValues(first.stationId)])) as never);
    expect(values).toBeDefined();
    expectShown(await service.getReadingsNear(town.latitude, town.longitude, undefined, Promise.resolve(town.elevationM)), town);
  });

  it('RMI: Brussels has a current station, and its two answers are readable', { retry: 0, timeout: 60_000 }, async (ctx) => {
    const town = { name: 'Brussels', latitude: 50.85, longitude: 4.35, elevationM: 30 };
    const service = new RmiObservationsService();
    const settled = await Promise.allSettled([service.getRows(), service.getStations()]);
    const [rows, stations] = valuesOf<[unknown[], StationInfo[]]>(ctx, settled as never);
    expect(rows.length).toBeGreaterThan(10);
    expect(stations.length).toBeGreaterThan(10);
    expectShown(await service.getReadingsNear(), town);
  });

  const HUB_TOWNS = [
    { country: HUB_NETHERLANDS, name: 'Amsterdam', latitude: 52.37, longitude: 4.9, elevationM: 12, least: 30, maxAgeMs: HOUR_MS },
    { country: HUB_NORWAY, name: 'Oslo', latitude: 59.91, longitude: 10.75, elevationM: 26, least: 500, maxAgeMs: 90 * 60 * 1000 }
  ];
  for (const { country, least, maxAgeMs, ...town } of HUB_TOWNS) {
    it(`${country.service}: ${town.name} has a current station, and the list, the heights and the values are readable`, { retry: 0, timeout: 60_000 }, async (ctx) => {
      const service = new MeteoGateObservationsService(country);
      const [stations] = valuesOf<[StationInfo[]]>(ctx, (await Promise.allSettled([service.getStations()])) as never);
      expect(stations.length).toBeGreaterThan(least);
      const near = hubShortlist(stations, town.latitude, town.longitude);
      const [heights] = valuesOf<[HubHeight[]]>(ctx, (await Promise.allSettled([service.getHeights(near)])) as never);
      expect(heights).toHaveLength(near.length);
      const [first] = nearestStations(withHubHeights(near, heights), town.latitude, town.longitude, town.elevationM, 1);
      const nothing = `${country.adjective} station readings returned status 404`;
      const read = service.getValues(first).catch((error: unknown) => {
        if (error instanceof Error && error.message === nothing) return null;
        throw error;
      });
      const [values] = valuesOf<[unknown]>(ctx, (await Promise.allSettled([read])) as never);
      if (values === null) console.log(`Live ${town.name}: ${first.name} gave no reading`);
      // The first station answers from the cache; a 404 is asked again, and then the second one.
      const readings = await service.getReadingsNear(town.latitude, town.longitude, undefined, Promise.resolve(town.elevationM));
      expectShown(readings, town, maxAgeMs);
    });
  }
});
