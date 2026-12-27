/**
 * The drought outlook line's section module: the filter, the county before the maps, the wait and the log
 * lines. The exact texts are in `cpc-drought-outlook.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

/** The transport of a real service: the client's own timeout, and the URL. */
const transport = vi.hoisted(() => ({
  get: (() => Promise.reject(new Error('no transport'))) as (timeout: number, url: string) => Promise<unknown>
}));
vi.mock('axios', () => ({
  default: { create: (config: { timeout: number }) => ({ get: (url: string) => transport.get(config.timeout, url) }) }
}));

import { resolveDroughtOutlookLine } from '../../src/handlers/droughtOutlookLine.js';
import { CpcDroughtOutlookService, type DroughtOutlookSource } from '../../src/services/cpcDroughtOutlook.js';
import type { UsdmService } from '../../src/services/usdm.js';
import type { MonthlyDroughtOutlook, SeasonalDroughtOutlook } from '../../src/utils/cpcDroughtOutlook.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';

const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const NOW = Date.parse('2026-12-27T07:15:00Z');
const SERVICE = { service: 'CpcDroughtOutlook' };
const LABEL = '**Drought outlook (NOAA Climate Prediction Center, at this point, not the whole county):**';
const MONTH_TEXT = 'Forecast for December 2026: drought unchanged (issued 2026-11-30).';
const SEASON_TEXT = 'Forecast through 2027-03-31: drought improves (issued 2026-12-17).';
const LINE = `${LABEL} ${MONTH_TEXT} ${SEASON_TEXT}`;

const MONTH: MonthlyDroughtOutlook = { kind: 'area', word: 'Persistence', issued: '2026-11-30', validTo: '2026-12-31', month: 'December', year: 2026 };
const SEASON: SeasonalDroughtOutlook = { kind: 'area', word: 'Improvement', issued: '2026-12-17', validTo: '2027-03-31' };
const OLD_SEASON: SeasonalDroughtOutlook = { ...SEASON, issued: '2026-11-14' } as SeasonalDroughtOutlook;
const GAP = { kind: 'gap' } as const;

interface Answers {
  county?: () => Promise<string | null>;
  monthly?: () => Promise<MonthlyDroughtOutlook>;
  seasonal?: () => Promise<SeasonalDroughtOutlook>;
}
function setUp({ county = async () => '08031', monthly = async () => MONTH, seasonal = async () => SEASON }: Answers = {}) {
  const usdm = { getCountyFips: vi.fn<UsdmService['getCountyFips']>(() => county()) };
  const outlook = {
    getMonthly: vi.fn<DroughtOutlookSource['getMonthly']>(() => monthly()),
    getSeasonal: vi.fn<DroughtOutlookSource['getSeasonal']>(() => seasonal())
  };
  const ask = (point = DENVER, code?: unknown): Promise<string> =>
    resolveDroughtOutlookLine(outlook, usdm, point.latitude, point.longitude, code as string | undefined);
  return { usdm, outlook, ask };
}
const never = (): Promise<never> => new Promise(() => undefined);
const after = <T>(ms: number, value: T) => (): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms));

let info: MockInstance;
let warn: MockInstance;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'], now: NOW });
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('which points are asked for', () => {
  it('Denver: the county, then both maps, all at the point', async () => {
    const { usdm, outlook, ask } = setUp();
    expect(await ask()).toBe(LINE);
    for (const read of [usdm.getCountyFips, outlook.getMonthly, outlook.getSeasonal]) {
      expect(read.mock.calls).toEqual([[DENVER.latitude, DENVER.longitude]]);
    }
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('Toronto: no county, so no map is asked for', async () => {
    const { usdm, outlook, ask } = setUp({ county: async () => null });
    expect(await ask(TORONTO)).toBe('');
    expect(usdm.getCountyFips).toHaveBeenCalledTimes(1);
    expect(outlook.getMonthly).not.toHaveBeenCalled();
    expect(outlook.getSeasonal).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('no map is asked for before the county has answered', async () => {
    let release: (fips: string) => void = () => undefined;
    const { outlook, ask } = setUp({ county: () => new Promise((resolve) => { release = resolve; }) });
    const pending = ask();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(outlook.getMonthly).not.toHaveBeenCalled();
    expect(outlook.getSeasonal).not.toHaveBeenCalled();
    release('08031');
    expect(await pending).toBe(LINE);
  });

  it('the two maps are asked for together', async () => {
    const { outlook, ask } = setUp({ monthly: never });
    void ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(outlook.getMonthly).toHaveBeenCalledTimes(1);
    expect(outlook.getSeasonal).toHaveBeenCalledTimes(1);
  });

  it.each<[string, { latitude: number; longitude: number }, unknown]>([
    ['Athens', { latitude: 37.98, longitude: 23.73 }, undefined],
    ['Denver with the code of Canada', DENVER, 'ca'],
    ['Denver with the code of Canada in capitals', DENVER, 'CA']
  ])('%s: no timer, no request, no log line', async (_name, point, code) => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const { usdm, outlook, ask } = setUp();
    expect(await ask(point, code)).toBe('');
    expect(timer).not.toHaveBeenCalled();
    expect(usdm.getCountyFips).not.toHaveBeenCalled();
    expect(outlook.getMonthly).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(await ask()).toBe(LINE);
    // One for the section and one for each map.
    expect(timer).toHaveBeenCalledTimes(3);
  });

  it.each<[string, unknown]>([['null', null], ['a number', 5], ['an object', { code: 'ca' }]])(
    'a stored country code that is %s counts as absent (G261)',
    async (_name, code) => {
      expect(await setUp().ask(DENVER, code)).toBe(LINE);
    }
  );
});

describe('failures', () => {
  const failed = async (): Promise<never> => { throw new TypeError('https://x/39.74'); };
  const logged = async (): Promise<never> => {
    const error = new Error('logged');
    markLogged(error);
    throw error;
  };

  it('a county failure ends the line and is not logged here: the county line has the warning', async () => {
    const { outlook, ask } = setUp({ county: failed });
    expect(await ask()).toBe('');
    expect(outlook.getMonthly).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it.each<[string, Answers, string, string]>([
    ['monthly', { monthly: failed }, `${LABEL} Monthly outlook: not available here. ${SEASON_TEXT}`, 'monthly'],
    ['seasonal', { seasonal: failed }, `${LABEL} ${MONTH_TEXT} Seasonal outlook: not available here.`, 'seasonal']
  ])('a failed %s map leaves the other one, with one warn', async (_name, answers, line, stage) => {
    expect(await setUp(answers).ask()).toBe(line);
    expect(warn.mock.calls).toEqual([['Drought outlook line incomplete', { ...SERVICE, stage, errorType: 'TypeError' }]]);
  });

  it('both maps failed: no line, one warn for each', async () => {
    expect(await setUp({ monthly: failed, seasonal: failed }).ask()).toBe('');
    expect(warn.mock.calls).toEqual([
      ['Drought outlook line omitted', { ...SERVICE, stage: 'monthly', errorType: 'TypeError' }],
      ['Drought outlook line omitted', { ...SERVICE, stage: 'seasonal', errorType: 'TypeError' }]
    ]);
  });

  it('a failure that the service logged is not logged again', async () => {
    expect(await setUp({ monthly: logged, seasonal: logged }).ask()).toBe('');
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('a map that throws before it gives a promise does not reject the line', async () => {
    const throws = (): never => { throw new RangeError('now'); };
    expect(await setUp({ monthly: throws }).ask()).toBe('');
    expect(warn.mock.calls).toEqual([['Drought outlook line omitted', { ...SERVICE, stage: 'line', errorType: 'RangeError' }]]);
  });

  it('an old map has one warn that names it', async () => {
    expect(await setUp({ seasonal: async () => OLD_SEASON }).ask()).toBe(`${LABEL} ${MONTH_TEXT} Seasonal outlook: not available here.`);
    expect(warn.mock.calls).toEqual([['Drought outlook map is out of date', { ...SERVICE, stage: 'seasonal', errorType: 'out-of-date' }]]);
  });

  it.each<[string, Answers]>([
    ['two gaps', { monthly: async () => GAP, seasonal: async () => GAP }],
    ['two maps that say No drought', {
      monthly: async () => ({ ...MONTH, word: 'No_Drought' }) as MonthlyDroughtOutlook,
      seasonal: async () => ({ ...SEASON, word: 'No_Drought' }) as SeasonalDroughtOutlook
    }]
  ])('%s: no line and no log line', async (_name, answers) => {
    expect(await setUp(answers).ask()).toBe('');
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });
});

describe('the wait', () => {
  const EXPIRED = [['Drought outlook line omitted: wait expired', SERVICE]];

  /** The answer and the fake time at which it came. */
  function track(pending: Promise<string>): { text?: string; afterMs?: number } {
    const call: { text?: string; afterMs?: number } = {};
    void pending.then((text) => { call.text = text; call.afterMs = Date.now() - NOW; });
    return call;
  }

  it.each<[string, Answers]>([
    ['the county never answers', { county: never }],
    ['the county answers at the limit', { county: after(6_000, '08031') }]
  ])('%s: over at 6 s, with one line in the log', async (_name, answers) => {
    const call = track(setUp(answers).ask());
    await vi.advanceTimersByTimeAsync(5_999);
    expect(call).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toEqual({ text: '', afterMs: 6_000 });
    expect(info.mock.calls).toEqual(EXPIRED);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, Answers, string, string]>([
    ['monthly', { monthly: never }, `${LABEL} Monthly outlook: not available here. ${SEASON_TEXT}`, 'monthly'],
    ['seasonal', { seasonal: never }, `${LABEL} ${MONTH_TEXT} Seasonal outlook: not available here.`, 'seasonal']
  ])('a slow %s map does not hide the other one: the line comes at 5 s', async (_name, answers, line, stage) => {
    const call = track(setUp(answers).ask());
    await vi.advanceTimersByTimeAsync(4_999);
    expect(call).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toEqual({ text: line, afterMs: 5_000 });
    expect(call.text).not.toMatch(/no drought/i);
    expect(info.mock.calls).toEqual([['Drought outlook line incomplete: wait expired', { ...SERVICE, stage }]]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, Answers]>([
    ['both maps are slow', { monthly: never, seasonal: never }],
    ['a slow map stands beside "No drought"', { monthly: never, seasonal: async () => ({ ...SEASON, word: 'No_Drought' }) as SeasonalDroughtOutlook }],
    ['a slow map stands beside a gap', { monthly: async () => GAP, seasonal: never }]
  ])('%s: no line at 5 s, with one line in the log', async (_name, answers) => {
    const call = track(setUp(answers).ask());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(call).toEqual({ text: '', afterMs: 5_000 });
    expect(info.mock.calls).toEqual(EXPIRED);
    expect(warn).not.toHaveBeenCalled();
  });

  it('the moment counts from the start of the section, not from the county answer', async () => {
    const call = track(setUp({ county: after(3_000, '08031'), monthly: never }).ask());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(call).toEqual({ text: `${LABEL} Monthly outlook: not available here. ${SEASON_TEXT}`, afterMs: 5_000 });
  });

  it('a county that answers after 5 s: maps in hand are shown, and slower ones are still asked for', async () => {
    const inHand = track(setUp({ county: after(5_500, '08031') }).ask());
    const slow = setUp({ county: after(5_500, '08031'), monthly: after(100, MONTH), seasonal: after(100, SEASON) });
    const late = track(slow.ask());
    await vi.advanceTimersByTimeAsync(5_501);
    expect(inHand.text).toBe(LINE);
    expect(late.text).toBe('');
    expect(slow.outlook.getMonthly).toHaveBeenCalledTimes(1);
    expect(slow.outlook.getSeasonal).toHaveBeenCalledTimes(1);
  });

  it('a slow map that fails later is handled, and writes nothing here', async () => {
    const lateFailure = (): Promise<never> => new Promise((_, reject) => { setTimeout(() => reject(new Error('late')), 9_000); });
    const call = track(setUp({ monthly: lateFailure }).ask());
    await vi.advanceTimersByTimeAsync(20_000);
    expect(call.text).toContain(SEASON_TEXT);
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('answers that end 1 ms before that moment are shown', async () => {
    const call = track(setUp({ county: after(3_000, '08031'), monthly: after(1_999, MONTH) }).ask());
    await vi.advanceTimersByTimeAsync(4_999);
    expect(call).toEqual({ text: LINE, afterMs: 4_999 });
    expect(info).not.toHaveBeenCalled();
  });

  it('a county that answers after the limit starts no map request', async () => {
    const { usdm, outlook, ask } = setUp({ county: after(7_000, '08031') });
    const call = track(ask());
    await vi.advanceTimersByTimeAsync(20_000);
    expect(call.afterMs).toBe(6_000);
    expect(usdm.getCountyFips).toHaveBeenCalledTimes(1);
    expect(outlook.getMonthly).not.toHaveBeenCalled();
    expect(outlook.getSeasonal).not.toHaveBeenCalled();
  });

  /** Moves the clock without firing a timer, as a parse does (G293). */
  const jump = (): void => {
    const past = performance.now() + 6_000;
    vi.spyOn(performance, 'now').mockReturnValue(past);
  };

  it('the limit passes inside the county answer: no map request', async () => {
    const { outlook, ask } = setUp({ county: async () => { jump(); return '08031'; } });
    expect(await ask()).toBe('');
    expect(outlook.getMonthly).not.toHaveBeenCalled();
    expect(info.mock.calls).toEqual(EXPIRED);
  });

  it('the limit passes inside the last map answer: the finished text is dropped', async () => {
    expect(await setUp({ seasonal: async () => { jump(); return SEASON; } }).ask()).toBe('');
    expect(info.mock.calls).toEqual(EXPIRED);
    expect(warn).not.toHaveBeenCalled();
  });

  it('the date is read after the answers, not before', async () => {
    const lastSecond = Date.parse('2026-12-31T23:59:59Z');
    vi.setSystemTime(lastSecond);
    const pending = setUp({ monthly: after(2_000, MONTH) }).ask();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await pending).toBe(`${LABEL} Monthly outlook: not available here. ${SEASON_TEXT}`);
  });

  it('a map answer that comes after the wait is kept, and serves the next call', async () => {
    const urls: string[] = [];
    // Obeys the client's own time limit, so that a shorter one would lose the late answer.
    transport.get = (timeout, url) =>
      new Promise((resolve, reject) => {
        const monthly = url.endsWith('/1/query');
        urls.push(monthly ? 'monthly' : 'seasonal');
        const takes = monthly ? 25_000 : 25;
        const attributes = monthly
          ? { outlook: 'Persistence', fcst_date: '11/30/2026', target: 'Dec 2026' }
          : { outlook: 'Improvement', fcst_date: '12/17/2026', target: 'March 31' };
        if (timeout < takes) setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' })), timeout);
        else setTimeout(() => resolve({ data: { features: [{ attributes }] }, status: 200 }), takes);
      });
    const service = new CpcDroughtOutlookService();
    const usdm = { getCountyFips: async () => '08031' };
    const ask = () => track(resolveDroughtOutlookLine(service, usdm, DENVER.latitude, DENVER.longitude));

    const first = ask();
    await vi.advanceTimersByTimeAsync(26_000);
    expect(first).toEqual({ text: `${LABEL} Monthly outlook: not available here. ${SEASON_TEXT}`, afterMs: 5_000 });
    const second = ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.text).toBe(LINE);
    expect(urls).toEqual(['monthly', 'seasonal']);
  });
});
