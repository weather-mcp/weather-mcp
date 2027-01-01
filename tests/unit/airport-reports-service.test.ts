/**
 * `AviationWeatherService.getAirportReportsNear`: one request with a cap of its own, no retry, the stored answer, two
 * boxes at the date line, and a breaker that the contract search of `source: "metar"` never meets.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

const ROW = { icaoId: 'NFNA', name: 'Nausori', lat: -18.043, lon: 178.559, obsTime: 1798786800, rawOb: 'METAR NFNA 010700Z', temp: 26 };
const SUVA = [-18.1416, 178.4419] as const;

/** A service whose transport is `answer`; the service's own error mapper stays in place. */
function serviceWith(answer: () => Promise<unknown>, timeout?: number) {
  const service = new AviationWeatherService({ timeout });
  const inner = service as unknown as {
    client: { get: unknown };
    handleError: (error: unknown) => Promise<never>;
  };
  const get = vi.fn<(path: string, config: { params: Record<string, string>; timeout?: number }) => Promise<unknown>>(() =>
    answer().then((data) => ({ data }), (error: unknown) => inner.handleError(error)));
  inner.client.get = get;
  return { service, get };
}
const status = (code: number) => (): Promise<never> => Promise.reject({ response: { status: code, data: '', headers: {} } });
const box = { minLat: 0, minLon: 0, maxLat: 1, maxLon: 1 };

beforeEach(() => {
  for (const level of ['debug', 'info', 'warn', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('getAirportReportsNear', () => {
  it('one box of 26 km round the 2 dp point, with its own cap; a second call near by is served from the cache', async () => {
    const { service, get } = serviceWith(async () => [ROW]);
    expect((await service.getAirportReportsNear(...SUVA)).map((row) => row.icaoId)).toEqual(['NFNA']);
    expect(get.mock.calls).toEqual([['/metar', { params: { bbox: '-18.38,178.19,-17.9,178.69', format: 'json' }, timeout: 5_000 }]]);
    // An empty list is kept too.
    const whole = serviceWith(async () => '');
    expect(await whole.service.getAirportReportsNear(...SUVA)).toEqual([]);
    expect(await whole.service.getAirportReportsNear(-18.1412, 178.4401)).toEqual([]);
    expect(whole.get).toHaveBeenCalledTimes(1);
    // M2: the box has the caller's place in its middle.
    expect(vi.mocked(logger.info).mock.calls).toEqual([['METAR bbox cache hit']]);
  });

  const newer = { ...ROW, obsTime: ROW.obsTime + 600 };
  it.each([[{ ...newer, rawOb: null }], [{ ...newer, lat: undefined }]])('a damaged row keeps its station and time (%#)', async (damaged) => {
    const { service } = serviceWith(async () => [damaged, ROW]);
    const rows = await service.getAirportReportsNear(...SUVA);
    expect(rows.map(({ icaoId, obsTime, report }) => [icaoId, obsTime, report === null])).toEqual([['NFNA', newer.obsTime, true], ['NFNA', ROW.obsTime, false]]);
  });

  // B1, B3: such a row can be the newest of any station.
  it.each([
    [{ ...newer, obsTime: -1e20 }], [{ ...newer, obsTime: 1e20 }], [{ ...newer, obsTime: -8.65e12 }], [{ ...newer, obsTime: 'soon' }], [{ ...newer, obsTime: null }], [{ ...newer, icaoId: undefined }], [null],
    [{ ...newer, icaoId: 'NFNA\n## Extra\n' }], [{ ...newer, icaoId: 'NFNA\n## Extra\n', name: null }]
  ])('a row of no known station or time: no report at all, also from the cache (%#)', async (damaged) => {
    const { service } = serviceWith(async () => [ROW, damaged]);
    for (let i = 0; i < 2; i++) await expect(service.getAirportReportsNear(...SUVA)).rejects.toThrow('no known station or time');
    expect(await service.getMetarsInBoundingBox(box)).toHaveLength(2);
  });

  it('two boxes at the date line', async () => {
    const { service, get } = serviceWith(async () => []);
    await service.getAirportReportsNear(-16.8, 179.95);
    expect(get.mock.calls.map(([, config]) => config.params.bbox.split(',').filter((_, i) => i % 2 === 1))).toEqual([['179.7', '180'], ['-180', '-179.8']]);
  });

  it.each([[100, 100], [4_999, 4_999], [5_001, 5_000], [30_000, 5_000], [0, 5_000]])('with a client timeout of %i ms the cap is %i ms', async (timeout, cap) => {
    const { service, get } = serviceWith(async () => [], timeout);
    await service.getAirportReportsNear(...SUVA);
    expect(get.mock.calls[0][1].timeout).toBe(cap);
  });

  it('a failure is not tried again, and its one log line is marked', async () => {
    const { service, get } = serviceWith(status(503));
    const error = await service.getAirportReportsNear(...SUVA).catch((e: unknown) => e);
    expect(wasLogged(error)).toBe(true);
    expect(get).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('rests after three failures; a stored answer and the contract search are still served', async () => {
    let answer: () => Promise<unknown> = async () => [ROW];
    const { service, get } = serviceWith(() => answer());
    await service.getAirportReportsNear(...SUVA);
    answer = status(500);
    for (const latitude of [10, 11, 12, 13]) await expect(service.getAirportReportsNear(latitude, 10)).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(4);
    expect(await service.getAirportReportsNear(...SUVA)).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(4);
    answer = async () => [ROW];
    expect(await service.getMetarsInBoundingBox(box)).toHaveLength(1);
    expect(get.mock.calls[4][1]).not.toHaveProperty('timeout');
  });

  it('a refusal of a box does not rest the source', async () => {
    const { service, get } = serviceWith(status(400));
    for (const latitude of [10, 11, 12, 13]) await expect(service.getAirportReportsNear(latitude, 10)).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(4);
  });
});
