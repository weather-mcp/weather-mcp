/**
 * The office station step with a long API timeout. `auto` keeps time for its fallback, and at
 * API_TIMEOUT_MS=50000 none is left for the step. `source: "noaa"` has no fallback, so it keeps none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosAdapter, AxiosResponse } from 'axios';

// Read by src/config/cache.ts when it is imported
vi.hoisted(() => { process.env.API_TIMEOUT_MS = '50000'; });

import { CacheConfig } from '../../src/config/cache.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import { logger } from '../../src/utils/logger.js';
import { OFFICE_STATION_RESERVE_MS } from '../../src/utils/officeStations.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const ANCHORAGE = { latitude: 61.2181, longitude: -149.9003 };
const BUDGET_MS = 55_000;
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/nws-office/${name}`, import.meta.url), 'utf8'));
const ROUTES: Array<[RegExp, () => unknown]> = [
  [/^\/points\//, () => ({ properties: { cwa: 'AFC', gridId: 'AER', gridX: 143, gridY: 236, timeZone: 'America/Anchorage' } })],
  [/^\/gridpoints\/AER\/143,236\/stations$/, () => ({ type: 'FeatureCollection', features: [] })],
  [/^\/offices\/AFC$/, () => fixture('afc-office.json')],
  [/^\/stations\?id=/, () => fixture('afc-stations.json')],
  [/^\/stations\/PAMR\/observations\/latest$/, () => ({
    properties: {
      station: 'https://api.weather.gov/stations/PAMR', timestamp: new Date().toISOString(), textDescription: 'Cloudy',
      temperature: { unitCode: 'wmoUnit:degC', value: -4 }
    }
  })]
];

let urls: string[];
let noaa: NOAAService;
const officeRequests = (): number => urls.filter(url => url.startsWith('/offices/') || url.startsWith('/stations?id=')).length;

beforeEach(() => {
  urls = [];
  noaa = new NOAAService({ maxRetries: 0 });
  const adapter: AxiosAdapter = async config => {
    const url = config.url ?? '';
    urls.push(url);
    const body = ROUTES.find(([pattern]) => pattern.test(url))?.[1];
    if (body === undefined) throw new Error(`unrouted request ${url}`);
    return { status: 200, statusText: 'OK', headers: {}, config, data: body() } as AxiosResponse;
  };
  (noaa as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;
  for (const level of ['warn', 'info', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

const current = (source: string, openMeteo: unknown): Promise<string> => runWithToolBudget(BUDGET_MS, async () => textOf(
  await handleGetCurrentConditions({ ...ANCHORAGE, source }, noaa, openMeteo as never, { isAvailable: () => false } as never, NONE, NONE)
));

describe('a budget of 55 s at an API timeout of 50 s', () => {
  it('the setting took effect', () => {
    expect(CacheConfig.apiTimeoutMs).toBe(50_000);
    expect(OFFICE_STATION_RESERVE_MS).toBeGreaterThanOrEqual(BUDGET_MS);
  });

  it('getOfficeStations: no request with the reserve, both with none', async () => {
    const ask = (reserve?: number) => runWithToolBudget(BUDGET_MS, () => noaa.getOfficeStations(ANCHORAGE.latitude, ANCHORAGE.longitude, reserve));
    expect(await ask()).toEqual({ stations: [], failed: true });
    expect(officeRequests()).toBe(0);
    const answer = await ask(0);
    expect(answer.failed).toBe(false);
    expect(answer.stations.length).toBeGreaterThan(0);
    expect(officeRequests()).toBe(2);
  });

  it('source "noaa" answers from the office station', async () => {
    const text = await current('noaa', {});
    expect(text).toContain('**Station:** Anchorage, Merrill Field Airport (PAMR), 1.7 mi away, elevation 138ft\n');
    expect(officeRequests()).toBe(2);
  });

  it('get_weather_summary passes source "noaa" on, so its current section has the station too', async () => {
    const text = await runWithToolBudget(BUDGET_MS, async () => textOf(await handleGetWeatherSummary(
      { ...ANCHORAGE, source: 'noaa', include: ['current'] }, noaa, NONE, { isAvailable: () => false } as never, NONE, NONE
    )));
    expect(text).toContain('**Station:** Anchorage, Merrill Field Airport (PAMR), 1.7 mi away, elevation 138ft\n');
    expect(text).not.toContain('(unavailable)');
    expect(officeRequests()).toBe(2);
  });

  it('source "auto" leaves the time to its fallback', async () => {
    const getCurrentConditions = vi.fn().mockRejectedValue(new Error('the fallback was asked'));
    await expect(current('auto', { getCurrentConditions })).rejects.toThrow();
    expect(getCurrentConditions).toHaveBeenCalledTimes(1);
    expect(officeRequests()).toBe(0);
  });
});
