/**
 * The shared runner of the measured station history (`src/handlers/stationHistorySection.ts`): the routing order
 * (box, supplied country, a day before today, lookup, lists, then `finish` and the files), one request at a time,
 * what a failure does, the stop rules and the bounded wait.
 *
 * A made country stands in for Germany: two lists in its preparation, then two files. Ordinary rows fake `Date`
 * only; deadline rows fake every timer, after the fakes are built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setImmediate as realHop } from 'node:timers/promises';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  STATION_HISTORY_WAIT_MS,
  startStationHistory,
  type StationHistoryContext,
  type StationHistoryCountry,
  type StationHistoryHandle
} from '../../src/handlers/stationHistorySection.js';
import type { MeasuredProvider } from '../../src/types/measuredStation.js';
import { resolveCountryCode, type CountryLookup } from '../../src/utils/locationResolver.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimFrom } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-28T17:00:00.000Z');
const BERLIN = { latitude: 52.52, longitude: 13.405 };
const SALZBURG = { latitude: 47.8, longitude: 13.045 }; // In the German and the Austrian box
const DENVER = { latitude: 39.74, longitude: -104.99 };
const RANGE = { startDate: '2026-12-01', endDate: '2026-12-10' };
const TEXT = 'list index at 34 m, first second';
const EXPIRY_INFO = ['Test station section omitted: wait expired', { service: 'TEST' }];
const SECTION_WARN = 'Test station section omitted';
const RESOLVER_WARN = 'Reverse country lookup failed; falling back to coordinate routing';

type Reply = () => Promise<unknown>;

const ORDER = ['lookup', 'list', 'index', 'first', 'second'];
const PREPARED = ORDER.slice(0, 3);

interface Fake {
  country: StationHistoryCountry<string>;
  lookup: CountryLookup;
  calls: string[];
  contexts: StationHistoryContext[];
  mostAtOnce: () => number;
}

function fakeCountry(answers: Record<string, Reply> = {}, code: string | null = 'de', provider: MeasuredProvider = 'dwd'): Fake {
  const calls: string[] = [];
  const contexts: StationHistoryContext[] = [];
  let running = 0;
  let most = 0;
  const respond = async (name: string, value: unknown = name): Promise<unknown> => {
    calls.push(name);
    running++;
    most = Math.max(most, running);
    try {
      // Some turns between start and end, so two steps sent together are seen to overlap.
      for (let turn = 0; turn < 5; turn++) await Promise.resolve();
      const answer = answers[name];
      return answer === undefined ? value : await answer();
    } finally {
      running--;
    }
  };
  const nominatim = nominatimFrom(() => respond('lookup', code) as Promise<string | null>);
  return {
    country: {
      provider,
      service: 'TEST',
      label: 'Test station section',
      async prepare(context) {
        contexts.push(context);
        const list = await respond('list');
        if (context.isStopped()) return undefined;
        return `${String(list)} ${String(await respond('index'))}`;
      },
      async read(context, prepared, elevationM) {
        const files: unknown[] = [];
        // The second product asks for both files again.
        for (const name of ['first', 'second', 'first', 'second']) files.push(await context.once(name, () => respond(name)));
        if (files[0] === null && files[1] === null) return '';
        return `${prepared} at ${elevationM} m, ${files.slice(0, 2).join(' ')}`;
      }
    },
    lookup: () => resolveCountryCode(undefined, 52.52, 13.405, nominatim),
    calls,
    contexts,
    mostAtOnce: () => most
  };
}

function start(fake: Fake, place = BERLIN, range = RANGE, countryCode?: unknown): StationHistoryHandle {
  return startStationHistory(fake.country, { ...place, countryCode }, range, fake.lookup, METRIC_PREFERENCES);
}

const build = (fake: Fake): Promise<string> => start(fake).finish(34);

const failing = (message = 'boom', code?: string): Reply => () =>
  Promise.reject(Object.assign(new Error(message), code === undefined ? {} : { code }));
const failingLogged: Reply = () => {
  const error = new Error('German daily station list request timed out');
  markLogged(error);
  return Promise.reject(error);
};

function parked(value: unknown): { reply: Reply; answer: () => void; reject: (error: unknown) => void } {
  let answer!: () => void;
  let reject!: (error: unknown) => void;
  const gate = new Promise<void>((res, rej) => {
    answer = res;
    reject = rej;
  });
  return { reply: () => gate.then(() => value), answer, reject };
}
const valueOf = (step: string): string => (step === 'lookup' ? 'de' : step);

async function settle(): Promise<void> {
  for (let hop = 0; hop < 4; hop++) await realHop();
}

let warnSpy: MockInstance<typeof logger.warn>;
let infoSpy: MockInstance<typeof logger.info>;
let unhandled: unknown[];
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};
const warnTexts = (): unknown[] => warnSpy.mock.calls.map((call) => call[0]);
const noLog = (): void => {
  expect(warnSpy).not.toHaveBeenCalled();
  expect(infoSpy).not.toHaveBeenCalled();
};

beforeEach(() => {
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});

afterEach(async () => {
  vi.useRealTimers();
  await settle();
  process.off('unhandledRejection', onUnhandled);
  vi.restoreAllMocks();
  expect(unhandled).toEqual([]);
});

const dateOnly = (): void => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
};

describe('startStationHistory: routing', () => {
  it('asks for the country, the lists and each file once, one at a time', async () => {
    dateOnly();
    const fake = fakeCountry();
    expect(await build(fake)).toBe(TEXT);
    expect(fake.calls).toEqual(ORDER);
    expect(fake.mostAtOnce()).toBe(1);
    noLog();
  });

  it('hands the country the range up to yesterday and one clock', async () => {
    dateOnly();
    const fake = fakeCountry();
    await start(fake, BERLIN, { startDate: '2026-12-26', endDate: '2026-12-28' }).finish(34);
    expect(fake.contexts[0]).toMatchObject({
      ...BERLIN,
      startDate: '2026-12-26',
      lastDate: '2026-12-27',
      tableDates: ['2026-12-26', '2026-12-27'],
      requestedDays: 3,
      nowMs: NOW,
      prefs: METRIC_PREFERENCES
    });
  });

  it.each<[string, typeof BERLIN, typeof RANGE, unknown]>([
    ['a supplied AT', BERLIN, RANGE, 'AT'],
    ['Denver with a supplied de', DENVER, RANGE, 'de'],
    ['a point that is no number', { latitude: NaN, longitude: 13 }, RANGE, 'de'],
    ['a range of today only', BERLIN, { startDate: '2026-12-28', endDate: '2026-12-28' }, 'de']
  ])('%s: no call, no timer, no log', async (_name, place, range, code) => {
    const fake = fakeCountry();
    vi.useFakeTimers({ now: NOW });
    const section = start(fake, place, range, code);
    const pending = section.finish(34);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    section.abandon();
    expect(fake.calls).toEqual([]);
    noLog();
  });

  it.each([['at'], ['pl'], [null]])('a lookup that answers %j: no list', async (code) => {
    dateOnly();
    const fake = fakeCountry({}, code);
    expect(await build(fake)).toBe('');
    expect(fake.calls).toEqual(['lookup']);
    noLog();
  });

  it('a failed lookup: no list, and the resolver alone warns', async () => {
    dateOnly();
    const fake = fakeCountry({ lookup: failing() });
    expect(await build(fake)).toBe('');
    expect(fake.calls).toEqual(['lookup']);
    expect(warnTexts()).toEqual([RESOLVER_WARN]);
  });

  it.each([[null], [''], [7], ['DE']])('a supplied %j does not throw and goes on', async (code) => {
    dateOnly();
    const fake = fakeCountry();
    expect(await start(fake, BERLIN, RANGE, code).finish(34)).toBe(TEXT);
    noLog();
  });

  it('two sections with one lazy lookup: one lookup, one provider, and one warning when it fails', async () => {
    dateOnly();
    for (const [answers, texts, calls, warns] of [
      [{}, ['', TEXT], [['lookup'], ORDER.slice(1)], []],
      [{ lookup: failing() }, ['', ''], [['lookup'], []], [RESOLVER_WARN]]
    ] as const) {
      const german = fakeCountry(answers, 'at');
      const austrian = fakeCountry({}, 'at', 'geosphere');
      let country: ReturnType<CountryLookup> | undefined;
      const shared: CountryLookup = () => (country ??= german.lookup());
      const handles = [german, austrian].map((fake) =>
        startStationHistory(fake.country, { ...SALZBURG, countryCode: undefined }, RANGE, shared, METRIC_PREFERENCES)
      );
      expect(await Promise.all(handles.map((handle) => handle.finish(424)))).toEqual(
        texts.map((text) => text.replace('34', '424'))
      );
      expect([german.calls, austrian.calls]).toEqual(calls);
      expect(warnTexts()).toEqual(warns);
    }
  });

  it('a preparation that finds no station: no file', async () => {
    dateOnly();
    const fake = fakeCountry();
    const country = { ...fake.country, prepare: () => Promise.resolve(undefined) };
    expect(await start({ ...fake, country }).finish(34)).toBe('');
    expect(fake.calls).toEqual(['lookup']);
    noLog();
  });
});

describe('startStationHistory: failures', () => {
  beforeEach(dateOnly);

  it.each([
    ['list', failingLogged, ['lookup', 'list'], []],
    ['list', failing(), ['lookup', 'list'], [SECTION_WARN]],
    ['index', failingLogged, PREPARED, []],
    ['index', failing(), PREPARED, [SECTION_WARN]]
  ])('a failed %s ends the section', async (step, reply, calls, warns) => {
    const fake = fakeCountry({ [step]: reply });
    expect(await build(fake)).toBe('');
    expect(fake.calls).toEqual(calls);
    expect(warnTexts()).toEqual(warns);
  });

  it('a failed file is asked for once, reads as null, and warns once with class and code only', async () => {
    const fake = fakeCountry({ first: failing('52.52 Berlin 00433 https://opendata.dwd.de', 'EFAIL') });
    expect(await build(fake)).toBe('list index at 34 m,  second');
    expect(fake.calls).toEqual(ORDER);
    expect(warnSpy.mock.calls).toEqual([
      [SECTION_WARN, { service: 'TEST', reason: 'section', errorClass: 'Error', code: 'EFAIL' }]
    ]);
  });

  it('a failed file that its service logged adds no line', async () => {
    expect(await build(fakeCountry({ first: failingLogged, second: failingLogged }))).toBe('');
    noLog();
  });

  it('a synchronous throw from any step neither throws nor rejects', async () => {
    const thrower = (): never => {
      throw new Error('sync');
    };
    const { country, lookup } = fakeCountry();
    for (const [broken, asked] of [
      [country, thrower],
      [{ ...country, prepare: thrower }, lookup],
      [{ ...country, read: thrower }, lookup],
      [{ ...country, read: (context: StationHistoryContext) => context.once('x', thrower).then(() => '') }, lookup]
    ] as Array<[StationHistoryCountry<string>, CountryLookup]>) {
      warnSpy.mockClear();
      const handle = startStationHistory(broken, { ...BERLIN, countryCode: 'de' }, RANGE, asked, METRIC_PREFERENCES);
      await expect(handle.finish(34)).resolves.toBe('');
      expect(warnTexts()).toEqual([SECTION_WARN]);
    }
  });

  it('a date that cannot be read: "" and one warn, not a throw', async () => {
    const fake = fakeCountry();
    expect(await start(fake, BERLIN, { startDate: 'soon', endDate: '2026-12-05' }).finish(34)).toBe('');
    expect(fake.calls).toEqual([]);
    expect(warnTexts()).toEqual([SECTION_WARN]);
  });
});

describe('startStationHistory: the two phases', () => {
  it('asks for no file before finish, whatever time passes, and arms no timer', async () => {
    const fake = fakeCountry();
    vi.useFakeTimers({ now: NOW });
    const section = start(fake);
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(fake.calls).toEqual(PREPARED);
    expect(vi.getTimerCount()).toBe(0);
    expect(await section.finish(34)).toBe(TEXT);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(PREPARED)('finish waits for a parked "%s"', async (step) => {
    dateOnly();
    const gate = parked(valueOf(step));
    const fake = fakeCountry({ [step]: gate.reply });
    let text: string | undefined;
    const pending = build(fake).then((value) => (text = value));
    await settle();
    expect(text).toBeUndefined();
    expect(fake.calls).toEqual(PREPARED.slice(0, PREPARED.indexOf(step) + 1));
    gate.answer();
    expect(await pending).toBe(TEXT);
    expect(fake.mostAtOnce()).toBe(1);
  });

  it.each([[undefined], [null], [NaN], [Infinity], ['48']])('finish(%j) stops everything', async (elevation) => {
    dateOnly();
    const gate = parked('list');
    const fake = fakeCountry({ list: gate.reply });
    const section = start(fake);
    await settle();
    expect(await section.finish(elevation)).toBe('');
    gate.answer();
    await settle();
    expect(fake.calls).toEqual(['lookup', 'list']);
    noLog();
  });

  it('only the first finish gives text', async () => {
    dateOnly();
    const fake = fakeCountry();
    const section = start(fake);
    const first = section.finish(34);
    expect(await section.finish(34)).toBe('');
    expect(await first).toBe(TEXT);
    expect(await section.finish(34)).toBe('');
    expect(fake.calls).toEqual(ORDER);
  });

  it('a preparation that rejects with no finish leaves no unhandled rejection', async () => {
    dateOnly();
    start(fakeCountry({ list: failing() }));
    await settle();
    expect(warnTexts()).toEqual([SECTION_WARN]);
    expect(unhandled).toEqual([]);
  });
});

describe('startStationHistory: abandon', () => {
  it.each(ORDER)('while "%s" is parked: a late answer or a late failure starts nothing and logs nothing', async (step) => {
    dateOnly();
    for (const late of ['answer', 'reject'] as const) {
      const gate = parked(valueOf(step));
      const fake = fakeCountry({ [step]: gate.reply });
      const section = start(fake);
      const pending = ORDER.indexOf(step) >= PREPARED.length ? section.finish(34) : undefined;
      await settle();
      section.abandon();
      gate[late](new Error('late'));
      expect((await pending) ?? '').toBe('');
      await settle();
      expect(await section.finish(34)).toBe('');
      expect(fake.calls).toEqual(ORDER.slice(0, ORDER.indexOf(step) + 1));
      // The country resolver keeps its own log of a failed lookup (G244).
      expect(warnTexts()).toEqual(step === 'lookup' && late === 'reject' ? [RESOLVER_WARN] : []);
      expect(infoSpy).not.toHaveBeenCalled();
    }
  });

  it('finish after abandon arms no timer, and a timer that fires after abandon writes no line', async () => {
    const gate = parked('first');
    vi.useFakeTimers({ now: NOW });
    const over = start(fakeCountry());
    over.abandon();
    const none = over.finish(34);
    expect(vi.getTimerCount()).toBe(0);
    expect(await none).toBe('');

    const section = start(fakeCountry({ first: gate.reply }));
    const pending = section.finish(34);
    await settle();
    section.abandon();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await pending).toBe('');
    gate.answer();
    await settle();
    noLog();
  });
});

describe('startStationHistory: the wait', () => {
  it('is 12 seconds', () => {
    expect(STATION_HISTORY_WAIT_MS).toBe(12_000);
  });

  async function runToExpiry(step: string): Promise<{ fake: Fake; gate: ReturnType<typeof parked> }> {
    const gate = parked(valueOf(step));
    const fake = fakeCountry({ [step]: gate.reply });
    vi.useFakeTimers({ now: NOW });
    let settled: string | undefined;
    const pending = build(fake).then((value) => (settled = value));
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled).toBeUndefined();
    expect(infoSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe('');
    await pending;
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(vi.getTimerCount()).toBe(0);
    return { fake, gate };
  }

  it.each(ORDER)('parked at "%s": "" and one info at 12,000 ms, and a late answer starts nothing', async (step) => {
    const { fake, gate } = await runToExpiry(step);
    gate.answer();
    await settle();
    expect(fake.calls).toEqual(ORDER.slice(0, ORDER.indexOf(step) + 1));
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledTimes(1);
  });

  it.each(ORDER)('parked at "%s": a late failure writes no second line', async (step) => {
    const { fake, gate } = await runToExpiry(step);
    gate.reject(new Error('late'));
    await settle();
    expect(fake.calls).toEqual(ORDER.slice(0, ORDER.indexOf(step) + 1));
    expect(warnTexts()).toEqual(step === 'lookup' ? [RESOLVER_WARN] : []);
    expect(infoSpy).toHaveBeenCalledTimes(1);
  });

  it('a main answer that takes 20 s uses none of the 12 s', async () => {
    const gate = parked('first');
    const fake = fakeCountry({ first: gate.reply });
    vi.useFakeTimers({ now: NOW });
    const section = start(fake);
    await vi.advanceTimersByTimeAsync(20_000);
    const pending = section.finish(34);
    await vi.advanceTimersByTimeAsync(11_999);
    gate.answer();
    expect(await pending).toBe(TEXT);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the expiry callback keeps the scheduling context (G201)', async () => {
    const store = new AsyncLocalStorage<string>();
    const seen: Array<string | undefined> = [];
    infoSpy.mockImplementation(() => {
      seen.push(store.getStore());
    });
    vi.useFakeTimers({ now: NOW });
    const pending = store.run('call', () => build(fakeCountry({ first: parked('first').reply })));
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await pending).toBe('');
    expect(seen).toEqual(['call']);
  });
});

describe('startStationHistory: the clock decides the wait', () => {
  let clock: number;

  beforeEach(() => {
    // Starts at 5,000, not 0, so a limit taken as an absolute instant fails.
    clock = 5_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    dateOnly();
  });

  /** Moves the monotonic clock just before the step answers, with no timer in between. */
  const after = (ms: number, step: string): Record<string, Reply> => ({
    [step]: () => {
      clock += ms;
      return Promise.resolve(valueOf(step));
    }
  });

  it.each(ORDER)('the limit passes inside "%s": "", nothing after it and one info', async (step) => {
    const fake = fakeCountry(after(12_000, step));
    expect(await build(fake)).toBe('');
    await settle();
    expect(fake.calls).toEqual(ORDER.slice(0, ORDER.indexOf(step) + 1));
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('one millisecond before the limit the text is there, and two steps add up', async () => {
    expect(await build(fakeCountry(after(11_999, 'second')))).toBe(TEXT);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(await build(fakeCountry({ ...after(6_000, 'first'), ...after(6_000, 'second') }))).toBe('');
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
  });

  it('a slow preparation before finish uses none of the limit', async () => {
    const fake = fakeCountry({ ...after(20_000, 'list'), ...after(20_000, 'index') });
    const section = start(fake);
    await settle();
    expect(fake.calls).toEqual(PREPARED);
    expect(await section.finish(34)).toBe(TEXT);
    noLog();
  });

  it('a step that fails past the limit: one info, no warning', async () => {
    const fake = fakeCountry({
      first: () => {
        clock += 12_000;
        return Promise.reject(new Error('boom'));
      }
    });
    expect(await build(fake)).toBe('');
    expect(fake.calls).toEqual([...PREPARED, 'first']);
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
