/**
 * Live smoke test for the station services of the measured section: FMI (Finland), DMI (Denmark, Greenland,
 * Faroe Islands), GeoSphere Austria, SMHI (Sweden), MeteoSwiss and DWD (Germany). Never in `npm test`; run with `npm run test:live`
 * (read it with `--reporter=verbose --silent=false`, G175).
 *
 * Requests, through the real services: one for FMI, two for DMI, two for GeoSphere, five for SMHI, three for
 * MeteoSwiss, four to seven for DWD. The combined read of the last three hides a part that failed, so each part is read by itself first;
 * the combined read then answers from the cache, which must be on. Each test
 * asserts what production parses and shows: the station that is chosen for a town is current and near the
 * town's height. A GeoSphere request may take 30 s, and its two go one after the other, so that test can
 * take a minute. No test retries. A test skips (reported skipped, with the reason as its note) only on the
 * service's own fixed transport messages. An unusable body and a 4xx other than 429 are rethrown (G9).
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { DmiObservationsService } from '../../src/services/dmiObservations.js';
import { FmiObservationsService } from '../../src/services/fmiObservations.js';
import { GeosphereObservationsService } from '../../src/services/geosphereObservations.js';
import { DwdObservationsService } from '../../src/services/dwdObservations.js';
import { MeteoSwissService } from '../../src/services/meteoSwiss.js';
import { MeteoSwissCurrentService } from '../../src/services/meteoSwissCurrent.js';
import { SmhiCurrentService } from '../../src/services/smhiCurrent.js';
import type { StationInfo, StationReading } from '../../src/types/measuredStation.js';
import { chooseDwdStations, type DwdRow } from '../../src/utils/dwdObservations.js';
import type { SmhiQuantity, SmhiValue } from '../../src/utils/smhiCurrent.js';
import { joinStations, selectMeasuredReading } from '../../src/utils/measuredNearby.js';

/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const HOUR_MS = 60 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;

const TRANSPORT =
  /^(?:(?:(?:Finnish|Danish|Austrian|Swiss) station (?:readings|list)|Swedish station (?:temperatures|winds|wind directions|humidities|precipitation)|German station (?:list|temperatures|winds|precipitation)|MeteoSwiss) (?:request timed out|rate limit exceeded|server error \(status 5\d\d\))|Unable to connect to the (?:(?:Finnish|Danish|Austrian|Swedish|Swiss|German) station readings|MeteoSwiss) service)$/;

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
});
