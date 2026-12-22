/**
 * The rip current section (`src/handlers/ripCurrentSection.ts`): the routing order (candidate gate
 * -> `/points` -> the office's `SRF` -> selection), the failure posture (never rejects, one warn for
 * a failure nobody logged, one info on expiry) and the bounded wait. A plain fake stands in for the
 * NOAA service; no axios.
 *
 * Whole texts from `tests/fixtures/nws-surf-zone/`. The clock is set beside each issue time (G67):
 * `mfl` is issued 2026-12-21T08:11Z, `gum-early` 2026-12-20T19:17Z. Ordinary rows fake `Date` only;
 * deadline rows fake every timer, after the fakes are built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import { AsyncResource } from 'node:async_hooks';
import { Settings } from 'luxon';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import {
  buildRipCurrentBlock,
  type RipCurrentSource
} from '../../src/handlers/ripCurrentSection.js';
import { NWS_PRODUCT_NOT_PUBLISHED } from '../../src/services/noaa.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

interface Product {
  issuanceTime: string;
  productText: string;
}

function fixture(name: string): Product {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/nws-surf-zone/${name}.json`, import.meta.url), 'utf8')
  ) as Product;
}

const MIN = 60_000;
const MFL_NOW = Date.parse('2026-12-21T08:11:00Z') + 5 * MIN;
const GUM_NOW = Date.parse('2026-12-20T19:17:00Z') + 5 * MIN;

type Point = { latitude: number; longitude: number };
const MIAMI: Point = { latitude: 26.7153, longitude: -80.0364 };
const GUAM: Point = { latitude: 13.48, longitude: 144.75 };
const LONDON: Point = { latitude: 51.51, longitude: -0.13 };

type Properties = Record<string, unknown>;
const miamiProperties = (extra: Properties = {}): Properties => ({
  cwa: 'MFL',
  type: 'land',
  forecastZone: 'https://api.weather.gov/zones/forecast/FLZ168',
  timeZone: 'America/New_York',
  ...extra
});
const guamProperties = (extra: Properties = {}): Properties => ({
  cwa: 'GUM',
  type: 'land',
  forecastZone: 'https://api.weather.gov/zones/forecast/GUZ001',
  timeZone: 'Pacific/Guam',
  ...extra
});

type PointsMock = MockInstance<RipCurrentSource['getPointData']>;
type ProductMock = MockInstance<RipCurrentSource['getLatestTextProduct']>;
interface Fake {
  getPointData: PointsMock;
  getLatestTextProduct: ProductMock;
}

function fake(points: () => Promise<unknown>, product: () => Promise<unknown>): Fake {
  return {
    getPointData: vi.fn(points) as unknown as PointsMock,
    getLatestTextProduct: vi.fn(product) as unknown as ProductMock
  };
}
/** A fake that answers with `properties` and the named fixture. */
function answering(properties: Properties, name: string): Fake {
  const product = { id: 'x', ...fixture(name) };
  return fake(async () => ({ properties }), async () => product);
}
function miami(): Fake {
  return answering(miamiProperties(), 'mfl');
}

function build(source: Fake, point: Point, countryCode?: string | null, fallback = 'America/New_York'): Promise<string> {
  return buildRipCurrentBlock(
    source as unknown as RipCurrentSource,
    point.latitude,
    point.longitude,
    countryCode as string | undefined,
    fallback
  );
}

function parked<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const MIAMI_LINE = '**Rip current risk (NWS Miami, FLZ168):** Monday: High. Tuesday: High.';
const GUAM_LINE = '**Rip current risk (NWS Tiyan, GUZ001):** Monday: High. Monday night: High. Tuesday: High.';

let warnSpy: MockInstance<typeof logger.warn>;
let infoSpy: MockInstance<typeof logger.info>;
const SECTION = 'Rip current section omitted';
const sectionWarns = (): unknown[][] => warnSpy.mock.calls.filter((call) => call[0] === SECTION);
const sectionInfos = (): unknown[][] =>
  infoSpy.mock.calls.filter((call) => typeof call[0] === 'string' && call[0].startsWith(SECTION));

beforeEach(() => {
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Settings.defaultZone = 'system';
});

describe('buildRipCurrentBlock: routing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: MFL_NOW });
  });

  it('prints the Miami block (the control for every silent row)', async () => {
    const source = miami();
    const block = await build(source, MIAMI, 'us');
    expect(block).toContain(`${MIAMI_LINE}\n\n*Issued Dec 21, 2026, 3:11 AM EST`);
    expect(block.endsWith('\n')).toBe(false);
    // The retry argument is 0, and the product is the office's SRF.
    expect(source.getPointData).toHaveBeenCalledTimes(1);
    expect(source.getPointData).toHaveBeenCalledWith(MIAMI.latitude, MIAMI.longitude, 0);
    expect(source.getLatestTextProduct).toHaveBeenCalledTimes(1);
    expect(source.getLatestTextProduct).toHaveBeenCalledWith('SRF', 'MFL');
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['London', LONDON, undefined],
    ['Miami with mx', MIAMI, 'mx'],
    ['Miami with MX', MIAMI, 'MX']
  ])('%s: no call, no timer, no log', async (_name, point, code) => {
    vi.useFakeTimers({ now: MFL_NOW });
    const source = miami();
    const pending = build(source, point, code);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(source.getPointData).not.toHaveBeenCalled();
    expect(source.getLatestTextProduct).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it.each([['null', null], ['empty', ''], ['undefined', undefined], ['a number', 5 as unknown as string]])(
    'a country code of %s is no code and the box decides (G261)',
    async (_name, code) => {
      expect(await build(miami(), MIAMI, code)).toContain(MIAMI_LINE);
      // ...and London has no box.
      const none = miami();
      expect(await build(none, LONDON, code)).toBe('');
      expect(none.getPointData).not.toHaveBeenCalled();
    }
  );

  it('Guam by box with no country code', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: GUM_NOW });
    const block = await build(answering(guamProperties(), 'gum-early'), GUAM, undefined, 'Pacific/Guam');
    expect(block).toContain(GUAM_LINE);
  });

  it('Guam with a supplied gu', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: GUM_NOW });
    expect(await build(answering(guamProperties(), 'gum-early'), GUAM, 'GU', 'Pacific/Guam')).toContain(GUAM_LINE);
  });

  it('a marine point (by type) ends after /points', async () => {
    const source = answering(
      miamiProperties({ type: 'marine', forecastZone: 'https://api.weather.gov/zones/forecast/AMZ651' }),
      'mfl'
    );
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(source.getPointData).toHaveBeenCalledTimes(1);
    expect(source.getLatestTextProduct).not.toHaveBeenCalled();
  });

  it('a marine zone prefix alone (type land) ends it too', async () => {
    const source = answering(
      miamiProperties({ forecastZone: 'https://api.weather.gov/zones/forecast/AMZ651' }),
      'mfl'
    );
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(source.getLatestTextProduct).not.toHaveBeenCalled();
  });

  it.each([
    ['no cwa', { cwa: undefined }],
    ['a lower-case cwa', { cwa: 'mfl' }],
    ['a four-letter cwa', { cwa: 'MFLX' }],
    ['a numeric cwa', { cwa: 5 }],
    ['no forecastZone', { forecastZone: undefined }],
    ['an odd forecastZone', { forecastZone: 'https://api.weather.gov/zones/forecast/' }],
    ['a numeric forecastZone', { forecastZone: 7 }]
  ])('%s: "" and no product request', async (_name, extra) => {
    const source = answering(miamiProperties(extra), 'mfl');
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(source.getLatestTextProduct).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each([['an empty string', ''], ['null', null], ['an array', []], ['no properties', {}], ['odd properties', { properties: 5 }]])(
    'points as %s: ""',
    async (_name, answer) => {
      const source = fake(async () => answer, async () => ({ id: 'x', ...fixture('mfl') }));
      expect(await build(source, MIAMI, 'us')).toBe('');
      expect(source.getLatestTextProduct).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    }
  );

  it('the not-published sentinel gives "" and no log', async () => {
    const source = fake(async () => ({ properties: miamiProperties() }), async () => NWS_PRODUCT_NOT_PUBLISHED);
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('a text with nothing for the zone gives "" and no log', async () => {
    const source = answering(
      miamiProperties({ forecastZone: 'https://api.weather.gov/zones/forecast/FLZ999' }),
      'mfl'
    );
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the clock is read after the answer: a text that expired meanwhile gives ""', async () => {
    const product = { id: 'x', ...fixture('mfl') };
    const source = fake(
      async () => ({ properties: miamiProperties() }),
      async () => {
        // The zone line expires at 22:00Z on the 21st.
        vi.setSystemTime(Date.parse('2026-12-22T01:00:00Z'));
        return product;
      }
    );
    expect(await build(source, MIAMI, 'us')).toBe('');
  });
});

describe('buildRipCurrentBlock: the point zone, not the server zone (codex-R1)', () => {
  // 19:17Z on Sunday is 05:17 on Monday in Guam; counted in UTC the days would be one off.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: GUM_NOW });
    Settings.defaultZone = 'UTC';
  });

  it.each([
    ['the point zone', { timeZone: 'Pacific/Guam' }],
    ['no point zone', { timeZone: undefined }],
    ['a null point zone', { timeZone: null }],
    ['a zero point zone', { timeZone: 0 }],
    ['the word local', { timeZone: 'local' }],
    ['a name Luxon does not know', { timeZone: 'Not/AZone' }]
  ])('%s: Monday, Monday night and Tuesday', async (_name, extra) => {
    const block = await build(answering(guamProperties(extra), 'gum-early'), GUAM, 'gu', 'Pacific/Guam');
    expect(block).toContain(GUAM_LINE);
    expect(block).toContain('*Issued Dec 21, 2026, 5:17 AM GMT+10');
  });

  it('no valid zone anywhere gives ""', async () => {
    expect(await build(answering(guamProperties({ timeZone: null }), 'gum-early'), GUAM, 'gu', 'Not/AZone')).toBe('');
  });
});

describe('buildRipCurrentBlock: failure posture', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: MFL_NOW });
  });

  const product = (): Promise<unknown> => Promise.resolve({ id: 'x', ...fixture('mfl') });

  it.each(['points', 'product'])('a marked %s failure gives "" and no section warn', async (which) => {
    const marked = new Error('NOAA request timed out');
    markLogged(marked);
    const source =
      which === 'points'
        ? fake(async () => { throw marked; }, product)
        : fake(async () => ({ properties: miamiProperties() }), async () => { throw marked; });
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(sectionWarns()).toHaveLength(0);
  });

  it.each(['points', 'product'])('an unmarked %s failure gives "" and one warn with class and code only', async (which) => {
    const error = Object.assign(new Error('boom'), { code: 'EFAIL' });
    const source =
      which === 'points'
        ? fake(async () => { throw error; }, product)
        : fake(async () => ({ properties: miamiProperties() }), async () => { throw error; });
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(sectionWarns()).toEqual([
      [SECTION, { service: 'NOAA', reason: 'section', errorClass: 'Error', code: 'EFAIL' }]
    ]);
  });

  it.each(['points', 'product'])('a 404 from %s is never logged', async (which) => {
    const error = new DataNotFoundError('NOAA', 'No data available');
    const source =
      which === 'points'
        ? fake(async () => { throw error; }, product)
        : fake(async () => ({ properties: miamiProperties() }), async () => { throw error; });
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it.each(['points', 'product'])('a synchronous throw from %s does not reject', async (which) => {
    const source = answering(miamiProperties(), 'mfl');
    const thrower = (): never => {
      throw new Error('sync');
    };
    if (which === 'points') source.getPointData.mockImplementation(thrower);
    else source.getLatestTextProduct.mockImplementation(thrower);
    await expect(build(source, MIAMI, 'us')).resolves.toBe('');
    expect(sectionWarns()).toHaveLength(1);
  });

  it('no logged argument carries a coordinate, an office, a zone or the error text (G123)', async () => {
    const source = fake(
      async () => {
        throw Object.assign(new Error('failed SENTINEL-7 near 26.7153,-80.0364 MFL FLZ168 https://api.weather.gov'), {
          code: 'EFAIL'
        });
      },
      product
    );
    expect(await build(source, MIAMI, 'us')).toBe('');
    const text = JSON.stringify([warnSpy, infoSpy].flatMap((spy) => spy.mock.calls));
    expect(text.length).toBeGreaterThan(10);
    for (const needle of ['SENTINEL', '26.71', '80.03', 'MFL', 'FLZ168', 'weather.gov', 'https']) {
      expect(text).not.toContain(needle);
    }
  });
});

describe('buildRipCurrentBlock: the wait', () => {
  it.each(['points', 'product'])(
    'a parked %s request: unsettled at 5,999 ms, "" and one info at 6,000 ms; a late success or rejection is silent',
    async (which) => {
      const answer = parked<unknown>();
      const source =
        which === 'points'
          ? fake(() => answer.promise, async () => ({ id: 'x', ...fixture('mfl') }))
          : fake(async () => ({ properties: miamiProperties() }), () => answer.promise);
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        vi.useFakeTimers({ now: MFL_NOW });
        let settled: string | undefined;
        const pending = build(source, MIAMI, 'us').then((value) => {
          settled = value;
          return value;
        });
        expect(vi.getTimerCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(5_999);
        expect(settled).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(await pending).toBe('');
        expect(infoSpy.mock.calls).toEqual([[`${SECTION}: wait expired`, { service: 'NOAA' }]]);

        answer.reject(new Error('NOAA request timed out'));
        await vi.advanceTimersByTimeAsync(0);
        await realHop();
        await realHop();
        expect(unhandled).toEqual([]);
        expect(sectionWarns()).toHaveLength(0);
        expect(sectionInfos()).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    }
  );

  it('a late success after expiry is silent too', async () => {
    const answer = parked<unknown>();
    const source = fake(() => answer.promise, async () => ({ id: 'x', ...fixture('mfl') }));
    vi.useFakeTimers({ now: MFL_NOW });
    const pending = build(source, MIAMI, 'us');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await pending).toBe('');
    answer.resolve({ properties: miamiProperties() });
    await vi.advanceTimersByTimeAsync(0);
    await realHop();
    expect(sectionInfos()).toHaveLength(1);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an oversize text that arrives late is not parsed: one info line, no warning', async () => {
    const oversize = { id: 'x', ...fixture('mfl'), productText: 'a'.repeat(262_145) };
    // The control: in time, it is parsed and warned of.
    vi.useFakeTimers({ now: MFL_NOW });
    const inTime = fake(async () => ({ properties: miamiProperties() }), async () => oversize);
    expect(await build(inTime, MIAMI, 'us')).toBe('');
    expect(warnSpy.mock.calls.map((call) => call[0])).toEqual(['Surf zone forecast text exceeds the size limit']);
    expect(sectionInfos()).toHaveLength(0);
    warnSpy.mockClear();

    const answer = parked<unknown>();
    const late = fake(async () => ({ properties: miamiProperties() }), () => answer.promise);
    const pending = build(late, MIAMI, 'us');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await pending).toBe('');
    expect(late.getLatestTextProduct).toHaveBeenCalledTimes(1);
    answer.resolve(oversize);
    await vi.advanceTimersByTimeAsync(0);
    await realHop();
    expect(sectionInfos()).toHaveLength(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the timer is ref\'d (G114) and its callback is bound to the scheduling context (G201)', async () => {
    vi.useFakeTimers({ now: MFL_NOW });
    const timers: { hasRef: () => boolean }[] = [];
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      const timer = real(...args) as unknown as { hasRef: () => boolean };
      if (args[1] === 6_000) timers.push(timer);
      return timer as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);
    const bind = vi.spyOn(AsyncResource, 'bind');
    const pending = build(miami(), MIAMI, 'us');
    expect(timers).toHaveLength(1);
    expect(timers[0].hasRef()).toBe(true);
    expect(bind).toHaveBeenCalledTimes(1);
    expect(await pending).toContain(MIAMI_LINE);
  });

  it('a section that settles at 100 ms renders and leaves no pending timer (G114)', async () => {
    const source = fake(
      () => new Promise((resolve) => setTimeout(() => resolve({ properties: miamiProperties() }), 100)),
      async () => ({ id: 'x', ...fixture('mfl') })
    );
    vi.useFakeTimers({ now: MFL_NOW });
    const pending = build(source, MIAMI, 'us');
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toContain(MIAMI_LINE);
    expect(vi.getTimerCount()).toBe(0);
    expect(sectionInfos()).toHaveLength(0);
  });
});

describe('buildRipCurrentBlock: the wait follows the clock, not the timer (G293)', () => {
  let clock: number;

  beforeEach(() => {
    clock = 5_000;
    vi.useFakeTimers({ toFake: ['Date'], now: MFL_NOW });
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  });

  it('the limit passes inside /points: no product request and ""', async () => {
    const source = fake(
      async () => {
        clock += 6_000;
        return { properties: miamiProperties() };
      },
      async () => ({ id: 'x', ...fixture('mfl') })
    );
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(source.getLatestTextProduct).not.toHaveBeenCalled();
    expect(infoSpy.mock.calls).toEqual([[`${SECTION}: wait expired`, { service: 'NOAA' }]]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the limit passes inside the product request: "" although it answered', async () => {
    const source = fake(
      async () => ({ properties: miamiProperties() }),
      async () => {
        clock += 6_000;
        return { id: 'x', ...fixture('mfl') };
      }
    );
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(infoSpy.mock.calls).toEqual([[`${SECTION}: wait expired`, { service: 'NOAA' }]]);
  });

  it('a failure that lands past the limit writes the info line alone', async () => {
    const source = fake(
      async () => {
        clock += 6_000;
        throw new Error('late');
      },
      async () => ({ id: 'x', ...fixture('mfl') })
    );
    expect(await build(source, MIAMI, 'us')).toBe('');
    expect(infoSpy.mock.calls).toEqual([[`${SECTION}: wait expired`, { service: 'NOAA' }]]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('5,999 ms is still in time', async () => {
    const source = fake(
      async () => ({ properties: miamiProperties() }),
      async () => {
        clock += 5_999;
        return { id: 'x', ...fixture('mfl') };
      }
    );
    expect(await build(source, MIAMI, 'us')).toContain(MIAMI_LINE);
    expect(infoSpy).not.toHaveBeenCalled();
  });
});
