/**
 * `AviationWeatherService.getAirportReportsNear`: one request with a cap of its own, no retry, the stored answer, two
 * boxes at the date line, and a breaker that the contract search of `source: "metar"` never meets.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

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
    // M2: a box has the caller's place in its middle.
    expect(logger.info).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) await whole.service.getMetarsInBoundingBox(box);
    expect(vi.mocked(logger.info).mock.calls).toEqual([['METAR bbox cache hit']]);
  });

  const newer = { ...ROW, obsTime: ROW.obsTime + 600 };
  it.each([[{ ...newer, rawOb: null }], [{ ...newer, lat: undefined }]])('a damaged row keeps its station and time (%#)', async (damaged) => {
    const { service, get } = serviceWith(async () => [damaged, ROW]);
    const rows = await service.getAirportReportsNear(...SUVA);
    // Such a list is not kept, so the next call sees a repaired one.
    await service.getAirportReportsNear(...SUVA);
    expect(get).toHaveBeenCalledTimes(2);
    expect(rows.map(({ icaoId, obsTime, report }) => [icaoId, obsTime, report === null])).toEqual([['NFNA', newer.obsTime, true], ['NFNA', ROW.obsTime, false]]);
  });

  // B1, B3: such a row can be the newest of any station.
  it.each([
    [{ ...newer, obsTime: -1e20 }], [{ ...newer, obsTime: 1e20 }], [{ ...newer, obsTime: -8.65e12 }], [{ ...newer, obsTime: 'soon' }], [{ ...newer, obsTime: null }], [{ ...newer, icaoId: undefined }], [null],
    [{ ...newer, icaoId: 'NFNA\n## Extra\n' }], [{ ...newer, icaoId: 'NFNA\n## Extra\n', name: null }]
  ])('a row of no known station or time: no report at all, and the next call asks again (%#)', async (damaged) => {
    let list: unknown[] = [ROW, damaged];
    const { service, get } = serviceWith(async () => list);
    for (let i = 0; i < 2; i++) await expect(service.getAirportReportsNear(...SUVA)).rejects.toThrow('no known station or time');
    list = [ROW];
    for (let i = 0; i < 2; i++) expect(await service.getAirportReportsNear(...SUVA)).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(3);
    list = [ROW, damaged];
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

  it('a good answer ends the count of failures, and after a rest the source is asked again', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    let answer: () => Promise<unknown> = async () => [ROW];
    const { service, get } = serviceWith(() => answer());
    let latitude = 0;
    const ask = async (next: () => Promise<unknown>): Promise<string> => {
      answer = next;
      return service.getAirportReportsNear(latitude++, 10).then(() => 'rows', () => 'failed');
    };
    const good = async (): Promise<unknown> => [ROW];
    for (const next of [status(500), status(500), good, status(500), status(500), good]) await ask(next);
    expect(get).toHaveBeenCalledTimes(6);

    for (let i = 0; i < 3; i++) await ask(status(500));
    expect(await ask(good)).toBe('failed');
    expect(get).toHaveBeenCalledTimes(9);
    clock.mockReturnValue(1_000 + 60_000);
    expect([await ask(good), await ask(good)]).toEqual(['rows', 'rows']);
    expect(get).toHaveBeenCalledTimes(11);
  });

  it('source: "metar" with the same box never reads the rows of the section, nor the section those', async () => {
    // Rounded outward it is the section's box.
    const same = { minLat: -18.375, minLon: 178.195, maxLat: -17.905, maxLon: 178.685 };
    for (const sectionFirst of [true, false]) {
      const { service, get } = serviceWith(async () => [ROW]);
      if (sectionFirst) await service.getAirportReportsNear(...SUVA);
      expect(await service.getMetarsInBoundingBox(same)).toEqual([expect.objectContaining({ rawOb: ROW.rawOb })]);
      expect(await service.getAirportReportsNear(...SUVA)).toEqual([expect.objectContaining({ report: expect.objectContaining({ rawOb: ROW.rawOb }) })]);
      expect(get.mock.calls.map(([, config]) => config.params.bbox)).toEqual(['-18.38,178.19,-17.9,178.69', '-18.38,178.19,-17.9,178.69']);
    }
  });

  it('calls for one box share its request, so an older answer never replaces a newer one', async () => {
    const answers: ((rows: unknown[]) => void)[] = [];
    const { service, get } = serviceWith(() => new Promise((resolve) => { answers.push(resolve); }));
    const both = [service.getAirportReportsNear(...SUVA), service.getAirportReportsNear(...SUVA)];
    await new Promise((resolve) => setImmediate(resolve));
    answers.reverse().forEach((answer, i) => answer([{ ...ROW, obsTime: ROW.obsTime - 600 * i }]));
    const all = [...(await Promise.all(both)), await service.getAirportReportsNear(...SUVA)];
    expect(all.map((rows) => rows[0].obsTime)).toEqual([ROW.obsTime, ROW.obsTime, ROW.obsTime]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each([['a row of no known station', async () => [null]], ['no list', async () => ({})]])('rests after three answers with %s', async (_name, answer) => {
    const { service, get } = serviceWith(answer);
    for (const latitude of [10, 11, 12, 13]) await expect(service.getAirportReportsNear(latitude, 10)).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(3);
    expect(vi.mocked(logger.warn).mock.calls).toEqual([[expect.stringContaining('resting'), expect.objectContaining({ failure: 'payload' })]]);
  });

  it.each([[[503, 503], 1], [[200, 503], 2], [[503, 200], 1]])('at the date line, answers %j: no report and one log line', async (codes, requests) => {
    const answers = codes.map((code) => (code === 200 ? async (): Promise<unknown> => [ROW] : status(code)));
    const { service, get } = serviceWith(() => answers.shift()!());
    const error = await service.getAirportReportsNear(-16.8, 179.95).catch((e: unknown) => e);
    expect(wasLogged(error)).toBe(true);
    expect(get).toHaveBeenCalledTimes(requests);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  /** A 429 as the proxy's refusal looks (not encrypted), or as the source sends it. */
  const quota = (encrypted: boolean) => (): Promise<never> => Promise.reject({
    response: {
      status: 429, statusText: 'Proxy refused CONNECT', headers: { 'retry-after': '300' }, request: { protocol: 'https:', socket: { encrypted } }
    }
  });
  it.each([[true, 3, [300_000]], [false, 4, []]])('three times 429, over an encrypted socket: %s', async (encrypted, requests, rests) => {
    const { service, get } = serviceWith(quota(encrypted));
    for (const latitude of [10, 11, 12, 13]) await expect(service.getAirportReportsNear(latitude, 10)).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(requests);
    const resting = vi.mocked(logger.warn).mock.calls.filter(([text]) => text.includes('resting'));
    expect(resting.map(([, fields]) => (fields as { restMs: number }).restMs)).toEqual(rests);
  });

  it('a caller with no time left sends nothing, and the source does not rest for it', async () => {
    const { service, get } = serviceWith(async () => [ROW]);
    for (let i = 0; i < 4; i++) {
      await expect(runWithToolBudget(0, () => service.getAirportReportsNear(...SUVA))).rejects.toThrow('timeout of 0ms exceeded');
    }
    expect(get).not.toHaveBeenCalled();
    expect(await service.getAirportReportsNear(...SUVA)).toHaveLength(1);
  });

  it('a refusal of a box does not rest the source', async () => {
    const { service, get } = serviceWith(status(400));
    for (const latitude of [10, 11, 12, 13]) await expect(service.getAirportReportsNear(latitude, 10)).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(4);
  });
});
