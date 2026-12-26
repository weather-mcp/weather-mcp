/**
 * The routing, the wait and the failure posture of the smoke section (`src/handlers/smokeSection.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { fetchSmokeForecast, smokeSectionText } from '../../src/handlers/smokeSection.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import type { SmokeForecast } from '../../src/utils/smokeForecast.js';

const HOUR = 3_600_000;
const ISSUED = Date.parse('2026-12-26T03:00:00Z');
const NOW = Date.parse('2026-12-26T15:20:00Z');
/** 40 μg/m³ in each of the 52 hours. */
const RUN: SmokeForecast = {
  issuedAtMs: ISSUED,
  hours: Array.from({ length: 52 }, (_, i) => ({ validAtMs: ISSUED + i * HOUR, ugPerM3: 40 }))
};
const DENVER = [39.7392, -104.9903] as const;
const TORONTO = [43.6532, -79.3832] as const;

let warn: MockInstance;
let info: MockInstance;
beforeEach(() => {
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const source = (answer: () => Promise<SmokeForecast> = async () => RUN) => ({ getForecast: vi.fn(answer) });

describe('which points are asked for', () => {
  it.each<[string, readonly [number, number], unknown, string]>([
    ['Denver', DENVER, undefined, 'conus'],
    ['Denver, us', DENVER, 'us', 'conus'],
    ['Denver, US', DENVER, 'US', 'conus'],
    ['Anchorage', [61.2181, -149.9003], undefined, 'alaska'],
    ['Honolulu', [21.3069, -157.8583], undefined, 'hawaii'],
    ['Toronto by raw coordinates', TORONTO, undefined, 'conus'],
    ['a stored code that is null', TORONTO, null, 'conus'],
    ['a stored code that is empty', TORONTO, '', 'conus'],
    ['a stored code that is a number', DENVER, 5, 'conus']
  ])('%s: one request for its sector', async (_name, point, code, sector) => {
    const service = source();
    expect(await fetchSmokeForecast(service, ...point, code as string | undefined)).toBe(RUN);
    expect(service.getForecast.mock.calls).toEqual([[...point, sector]]);
  });

  it.each<[string, readonly [number, number], unknown]>([
    ['Toronto, ca', TORONTO, 'ca'],
    ['Toronto, CA', TORONTO, 'CA'],
    ['Tijuana, mx', [32.5149, -117.0382], 'mx'],
    ['London', [51.5072, -0.1276], undefined],
    ['San Juan', [18.4655, -66.1057], 'us'],
    ['Guam', [13.4443, 144.7937], 'us']
  ])('%s: no request, no timer, no line', async (_name, point, code) => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const service = source();
    expect(await fetchSmokeForecast(service, ...point, code as string | undefined)).toBeNull();
    expect(service.getForecast).not.toHaveBeenCalled();
    expect(timer).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });
});

describe('failures', () => {
  const failed = Object.assign(new Error('at 39.7392 https://x'), { code: 'EX' });

  it.each<[string, () => Promise<SmokeForecast>]>([
    ['a rejection', async () => { throw failed; }],
    ['a synchronous throw', () => { throw failed; }]
  ])('%s that nobody logged gives one line with class and code only', async (_name, answer) => {
    expect(await fetchSmokeForecast(source(answer), ...DENVER, undefined)).toBeNull();
    expect(warn.mock.calls).toEqual([
      ['Smoke forecast section omitted', { service: 'NwsSmoke', errorClass: 'Error', code: 'EX' }]
    ]);
    expect(info).not.toHaveBeenCalled();
  });

  it('a failure that the service logged gives no second line', async () => {
    const logged = new Error('x');
    markLogged(logged);
    expect(await fetchSmokeForecast(source(async () => { throw logged; }), ...DENVER, undefined)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('a request that does not answer ends after 6 seconds, and a late run is not shown', async () => {
    vi.useFakeTimers();
    let release: (run: SmokeForecast) => void = () => undefined;
    const service = source(() => new Promise((resolve) => { release = resolve; }));
    let done: SmokeForecast | null | undefined;
    const pending = fetchSmokeForecast(service, ...DENVER, undefined).then((value) => { done = value; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(done).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toBeNull();
    release(RUN);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBeNull();
    expect(info.mock.calls).toEqual([['Smoke forecast section omitted: wait expired', { service: 'NwsSmoke' }]]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a run that arrives while the wait ends is not shown either', async () => {
    vi.useFakeTimers();
    let release: (run: SmokeForecast) => void = () => undefined;
    info.mockImplementation(() => release(RUN));
    const pending = fetchSmokeForecast(source(() => new Promise((resolve) => { release = resolve; })), ...DENVER, undefined);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await pending).toBeNull();
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('a run that arrives after the wait, before the timer could fire, is not shown', async () => {
    let clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const service = source(async () => { clock += 6_001; return RUN; });
    expect(await fetchSmokeForecast(service, ...DENVER, undefined)).toBeNull();
    expect(info.mock.calls).toEqual([['Smoke forecast section omitted: wait expired', { service: 'NwsSmoke' }]]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a throw while the text is made gives no section and one line', () => {
    const broken = { issuedAtMs: ISSUED, get hours(): never { throw new TypeError('x'); } };
    expect(smokeSectionText(broken, ...DENVER, 'America/Denver', NOW, '12h')).toBe('');
    expect(warn.mock.calls).toEqual([['Smoke forecast section omitted', { service: 'NwsSmoke', errorClass: 'TypeError' }]]);
  });
});

describe('the text', () => {
  it('no run and a run that is too old give nothing, with no line', () => {
    expect(smokeSectionText(null, ...DENVER, 'America/Denver', NOW, '12h')).toBe('');
    expect(smokeSectionText(RUN, ...DENVER, 'America/Denver', ISSUED + 31 * HOUR, '12h')).toBe('');
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  /** The run of 03:00 UTC, as the place says it. */
  const runTime = (point: readonly [number, number], zone: unknown, timeFormat: '12h' | '24h' = '12h'): string | undefined =>
    /weather model of (.*?)\. This/.exec(smokeSectionText(RUN, ...point, zone, NOW, timeFormat))?.[1];

  it.each<[string, readonly [number, number], unknown, string]>([
    ['the zone of the answer', DENVER, 'America/New_York', 'Dec 25, 10 PM'],
    ['no zone: that of the coordinates', DENVER, undefined, 'Dec 25, 8 PM'],
    ['`local`, which Luxon reads as this computer', DENVER, 'local', 'Dec 25, 8 PM'],
    ['a number', DENVER, 123, 'Dec 25, 8 PM'],
    // tz-lookup alone gives Gambell the date of the other side of the date line (G176).
    ['Gambell, Alaska, with no zone', [63.7797, -171.7411], null, 'Dec 25, 6 PM']
  ])('%s', (_name, point, zone, expected) => {
    expect(runTime(point, zone)).toBe(expected);
  });

  it('follows the clock setting', () => {
    expect(runTime(DENVER, 'America/Denver', '24h')).toBe('Dec 25, 20:00');
  });
});
