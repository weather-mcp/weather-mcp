/**
 * get_forecast's NOAA CPC 6-10 and 8-14 day outlook section
 * (`src/handlers/cpcOutlookSection.ts`, plan-cpc-extended-outlook T4): the two-signal gate
 * (decision 3, G53, G99, G207), the garnish failure posture (never rejects; one log line per
 * failure, the service's own when it logged it), staleness (decision 10) and the tool-budget
 * skip (decision 6, G220). "No request" is read from a fake that counts calls, never from a
 * missing log line (G213). The budget rows run under the real `runWithToolBudget` with fake
 * timers; the worst-case row goes through a real `CpcOutlookService` whose transport hangs to
 * the per-request cap the service passes.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { resolveCpcOutlookSection, CPC_OUTLOOK_MIN_BUDGET_MS } from '../../src/handlers/cpcOutlookSection.js';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import {
  parseCpcOutlookLayer,
  type CpcOutlookLayer,
  type CpcOutlookVariableId,
  type CpcOutlookWindowId
} from '../../src/utils/cpcOutlook.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { runWithToolBudget, remainingToolBudgetMs } from '../../src/utils/toolBudget.js';
import { cpcOutlookFake, type CpcOutlookFake } from '../helpers/cpcOutlookFake.js';

function fixture(name: string): CpcOutlookLayer {
  const url = new URL(`../fixtures/cpc-outlook/${name}.json`, import.meta.url);
  return parseCpcOutlookLayer(JSON.parse(readFileSync(url, 'utf8')));
}

/** The fixtures' issue day is 2026-12-04; the clock is the day after (G67). */
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const NOW_ISO = '2026-12-05T12:00:00Z';

const KANSAS_CITY = { latitude: 39.1, longitude: -94.58 };
const HONOLULU = { latitude: 21.31, longitude: -157.86 };
const ANCHORAGE = { latitude: 61.22, longitude: -149.9 };
/** Inside the CONUS box; CPC answers it `features: []`. */
const TORONTO = { latitude: 43.65, longitude: -79.38 };
/** OSM resolves both to `us` at country zoom (G207); CPC does not cover them. */
const SAN_JUAN = { latitude: 18.47, longitude: -66.11 };
const GUAM = { latitude: 13.44, longitude: 144.79 };

const HEADING = '## NOAA 6-10 and 8-14 Day Outlooks (CPC)';
const FOOTER =
  '*Issued Dec 4. Probabilities of the most likely category against the 1991-2020 normal; "equal chances" means no tilt.*';

/** The design's §3 block, exact. */
const DESIGN_BLOCK =
  `\n${HEADING}\n` +
  '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal\n' +
  '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal\n' +
  `${FOOTER}\n`;

type Key = `${CpcOutlookWindowId}:${CpcOutlookVariableId}`;
type Answer = CpcOutlookLayer | Error;

const EMPTY: CpcOutlookLayer = { kind: 'empty' };

function kcAnswers(): Record<Key, Answer> {
  return {
    '6-10:temperature': fixture('6-10-temperature-39N95W'),
    '6-10:precipitation': fixture('6-10-precipitation-39N95W'),
    '8-14:temperature': fixture('8-14-temperature-39N95W'),
    '8-14:precipitation': fixture('8-14-precipitation-39N95W')
  };
}

function allEmpty(): Record<Key, Answer> {
  return {
    '6-10:temperature': EMPTY,
    '6-10:precipitation': EMPTY,
    '8-14:temperature': EMPTY,
    '8-14:precipitation': EMPTY
  };
}

type FakeService = CpcOutlookFake;

/** A fake that counts per-layer sends and answers each layer from the table (an Error rejects). */
function fakeService(answers: Record<Key, Answer>): FakeService {
  return cpcOutlookFake((w, v) => {
    const a = answers[`${w}:${v}`];
    return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
  });
}

function section(
  service: FakeService | CpcOutlookService,
  point: { latitude: number; longitude: number },
  countryCode: string | undefined,
  nowMs = NOW
): Promise<string> {
  return resolveCpcOutlookSection(service as unknown as CpcOutlookService, point.latitude, point.longitude, countryCode, nowMs);
}

/** The window's line, by its label, so an assertion names what it checks (G96). */
function line(text: string, window: '6-10' | '8-14'): string | undefined {
  return text.split('\n').find((l) => l.includes(`(${window} day)`) || l.startsWith(`- **${window} day:**`));
}

let warnSpy: MockInstance;
let infoSpy: MockInstance;
const calls = (spy: MockInstance, message: string): unknown[][] => spy.mock.calls.filter((c) => c[0] === message);
const VARIABLE_WARN = 'CPC outlook variable failed; not available';
const STALE_WARN = 'CPC outlook is stale; variable omitted';
const OUTER_WARN = 'CPC outlook section failed; omitted';
const SKIP = 'Skipping CPC outlook section; too little tool budget left';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(NOW_ISO));
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the gate: country and CPC domain together (decision 3)', () => {
  it('Kansas City with us: the design block, four calls with the raw coordinate', async () => {
    const service = fakeService(kcAnswers());
    expect(await section(service, KANSAS_CITY, 'us')).toBe(DESIGN_BLOCK);
    expect(service.getOutlookLayer.mock.calls).toEqual([
      ['6-10', 'temperature', 39.1, -94.58],
      ['6-10', 'precipitation', 39.1, -94.58],
      ['8-14', 'temperature', 39.1, -94.58],
      ['8-14', 'precipitation', 39.1, -94.58]
    ]);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('the country code is read in any case', async () => {
    const answers = { ...kcAnswers(), '8-14:precipitation': EMPTY };
    const text = await section(fakeService(answers), KANSAS_CITY, 'US');
    expect(line(text, '8-14')).toBe(
      '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation equal chances'
    );
  });

  describe('an empty variable: "equal chances" only with country us (control) and nothing without a country', () => {
    const answers = (): Record<Key, Answer> => ({ ...kcAnswers(), '6-10:precipitation': EMPTY });

    it('us: the control renders "equal chances"', async () => {
      const text = await section(fakeService(answers()), KANSAS_CITY, 'us');
      expect(line(text, '6-10')).toBe('- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation equal chances');
    });

    for (const country of [undefined, '']) {
      it(`country ${JSON.stringify(country)}: the categories render and the empty variable is dropped with its ·`, async () => {
        const service = fakeService(answers());
        const text = await section(service, KANSAS_CITY, country);
        expect(service.getOutlookLayer).toHaveBeenCalledTimes(4);
        expect(line(text, '6-10')).toBe('- **Dec 10-14 (6-10 day):** temperature 50% chance above normal');
        expect(text).not.toContain('precipitation equal chances');
        expect(text).not.toContain(' · \n');
        expect(line(text, '8-14')).toBe(
          '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal'
        );
      });
    }
  });

  it('Toronto with ca: no call, no section', async () => {
    const service = fakeService(allEmpty());
    expect(await section(service, TORONTO, 'ca')).toBe('');
    expect(service.getOutlookLayer).not.toHaveBeenCalled();
  });

  it('Kansas City with ca: the code refuses inside the box (no call)', async () => {
    const service = fakeService(kcAnswers());
    expect(await section(service, KANSAS_CITY, 'ca')).toBe('');
    expect(service.getOutlookLayer).not.toHaveBeenCalled();
  });

  it('Toronto with no country, all four empty: four calls and no section (no "equal chances" over Canada)', async () => {
    const service = fakeService(allEmpty());
    expect(await section(service, TORONTO, undefined)).toBe('');
    expect(service.getOutlookLayer).toHaveBeenCalledTimes(4);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('control: the same all-empty answers at Kansas City with us render "equal chances" on both lines', async () => {
    const text = await section(fakeService(allEmpty()), KANSAS_CITY, 'us');
    expect(line(text, '6-10')).toBe('- **6-10 day:** temperature equal chances · precipitation equal chances');
    expect(line(text, '8-14')).toBe('- **8-14 day:** temperature equal chances · precipitation equal chances');
  });

  for (const [name, point] of [['San Juan', SAN_JUAN], ['Guam', GUAM]] as const) {
    for (const country of ['us', undefined]) {
      it(`${name} with ${String(country)}: outside the CPC boxes, no call`, async () => {
        const service = fakeService(allEmpty());
        expect(await section(service, point, country)).toBe('');
        expect(service.getOutlookLayer).not.toHaveBeenCalled();
      });
    }
  }

  for (const [name, point] of [['Honolulu', HONOLULU], ['Anchorage', ANCHORAGE]] as const) {
    it(`${name} with us: renders`, async () => {
      const service = fakeService(kcAnswers());
      const text = await section(service, point, 'us');
      expect(text.startsWith(`\n${HEADING}\n`)).toBe(true);
      expect(service.getOutlookLayer).toHaveBeenCalledTimes(4);
    });
  }
});

describe('failures (garnish: one log line each, never rejects)', () => {
  it('one variable rejects unlogged: "not available" for it only, one warn without a coordinate', async () => {
    const answers = { ...kcAnswers(), '8-14:temperature': new TypeError('boom') };
    const text = await section(fakeService(answers), KANSAS_CITY, 'us');
    expect(line(text, '8-14')).toBe(
      '- **Dec 12-18 (8-14 day):** temperature not available · precipitation 33% chance above normal'
    );
    expect(line(text, '6-10')).toBe(
      '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal'
    );
    expect(warnSpy.mock.calls).toEqual([
      [VARIABLE_WARN, { service: 'CPC', window: '8-14', variable: 'temperature', errorClass: 'TypeError' }]
    ]);
  });

  it('a rejection the service already logged adds no warn', async () => {
    const logged = new Error('CPC outlook request timed out');
    markLogged(logged);
    const answers = { ...kcAnswers(), '6-10:precipitation': logged };
    const text = await section(fakeService(answers), KANSAS_CITY, 'us');
    expect(line(text, '6-10')).toBe('- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation not available');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('both variables of one window fail: that window renders no line', async () => {
    const answers = { ...kcAnswers(), '6-10:temperature': new Error('a'), '6-10:precipitation': new Error('b') };
    const text = await section(fakeService(answers), KANSAS_CITY, 'us');
    expect(line(text, '6-10')).toBeUndefined();
    expect(line(text, '8-14')).toBeDefined();
    expect(calls(warnSpy, VARIABLE_WARN)).toHaveLength(2);
  });

  it('all four reject: no section, one warn per unlogged failure', async () => {
    const logged = new Error('x');
    markLogged(logged);
    const answers: Record<Key, Answer> = {
      '6-10:temperature': new Error('a'),
      '6-10:precipitation': logged,
      '8-14:temperature': new Error('c'),
      '8-14:precipitation': new Error('d')
    };
    expect(await section(fakeService(answers), KANSAS_CITY, 'us')).toBe('');
    expect(calls(warnSpy, VARIABLE_WARN).map((c) => c[1])).toEqual([
      { service: 'CPC', window: '6-10', variable: 'temperature', errorClass: 'Error' },
      { service: 'CPC', window: '8-14', variable: 'temperature', errorClass: 'Error' },
      { service: 'CPC', window: '8-14', variable: 'precipitation', errorClass: 'Error' }
    ]);
  });

  it('a synchronous throw from the service: no section, one warn, never rejects', async () => {
    const service: FakeService = cpcOutlookFake(() => {
      throw new RangeError('sync');
    });
    await expect(section(service, KANSAS_CITY, 'us')).resolves.toBe('');
    expect(warnSpy.mock.calls).toEqual([[OUTER_WARN, { service: 'CPC', errorClass: 'RangeError' }]]);
  });

  it('a synchronous throw already logged: no section and no warn', async () => {
    const logged = new Error('sync');
    markLogged(logged);
    const service: FakeService = cpcOutlookFake(() => {
      throw logged;
    });
    expect(await section(service, KANSAS_CITY, 'us')).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the four requests start together and each settles alone', async () => {
    const resolvers: (() => void)[] = [];
    const answers = kcAnswers();
    const service: FakeService = cpcOutlookFake((w, v) =>
      new Promise<CpcOutlookLayer>((resolve, reject) => {
        const a = answers[`${w}:${v}`];
        resolvers.push(() => (v === 'precipitation' && w === '8-14' ? reject(new Error('late')) : resolve(a as CpcOutlookLayer)));
      })
    );
    const pending = section(service, KANSAS_CITY, 'us');
    await Promise.resolve();
    // All four started before any settled.
    expect(service.getOutlookLayer).toHaveBeenCalledTimes(4);
    // Settle out of order: the failure first.
    for (const settle of [...resolvers].reverse()) settle();
    const text = await pending;
    expect(line(text, '8-14')).toBe('- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation not available');
    expect(line(text, '6-10')).toBe(
      '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal'
    );
  });
});

describe('staleness (decision 10)', () => {
  it('on 2026-12-20 every fixture category is stale: no section, one warn per variable', async () => {
    const text = await section(fakeService(kcAnswers()), KANSAS_CITY, 'us', Date.UTC(2026, 11, 20, 12));
    expect(text).toBe('');
    expect(calls(warnSpy, STALE_WARN).map((c) => c[1])).toEqual([
      { service: 'CPC', window: '6-10', variable: 'temperature' },
      { service: 'CPC', window: '6-10', variable: 'precipitation' },
      { service: 'CPC', window: '8-14', variable: 'temperature' },
      { service: 'CPC', window: '8-14', variable: 'precipitation' }
    ]);
  });

  it('control: the same answers on 2026-12-05 render and warn nothing', async () => {
    expect(await section(fakeService(kcAnswers()), KANSAS_CITY, 'us', NOW)).toBe(DESIGN_BLOCK);
    expect(calls(warnSpy, STALE_WARN)).toEqual([]);
  });

  it('one stale variable beside an empty one under us: "not available" and "equal chances" on the same line', async () => {
    const stale: CpcOutlookLayer = {
      kind: 'category',
      cat: 'Below',
      prob: 40,
      startMs: Date.UTC(2026, 10, 20),
      endMs: Date.UTC(2026, 10, 24),
      issuedMs: Date.UTC(2026, 10, 14)
    };
    const answers: Record<Key, Answer> = { ...allEmpty(), '6-10:temperature': stale };
    const text = await section(fakeService(answers), KANSAS_CITY, 'us');
    expect(line(text, '6-10')).toBe('- **6-10 day:** temperature not available · precipitation equal chances');
    expect(text).not.toContain('Issued');
    expect(calls(warnSpy, STALE_WARN)).toEqual([[STALE_WARN, { service: 'CPC', window: '6-10', variable: 'temperature' }]]);
  });
});

describe('the tool budget (decision 6, G220)', () => {
  async function underBudget(
    budgetMs: number,
    service: FakeService | CpcOutlookService
  ): Promise<{ text: string; after: number | undefined }> {
    const pending = runWithToolBudget(
      budgetMs,
      async () => {
        const text = await section(service, KANSAS_CITY, 'us');
        return { text, after: remainingToolBudgetMs() };
      },
      { now: () => Date.now() }
    );
    await vi.advanceTimersByTimeAsync(30_000);
    return pending;
  }

  it('the threshold is one request cap plus one attempt: 10,000 ms', () => {
    expect(CPC_OUTLOOK_MIN_BUDGET_MS).toBe(10_000);
  });

  for (const budgetMs of [9_000, 9_999]) {
    it(`${budgetMs} ms left: skipped, one info, no call, no warn`, async () => {
      const service = fakeService(kcAnswers());
      const { text } = await underBudget(budgetMs, service);
      expect(text).toBe('');
      expect(service.getOutlookLayer).not.toHaveBeenCalled();
      expect(infoSpy.mock.calls).toEqual([[SKIP, { lat: 39.1, lon: -94.58, remainingMs: budgetMs }]]);
      expect(warnSpy).not.toHaveBeenCalled();
    });
  }

  for (const budgetMs of [10_000, 10_001]) {
    it(`${budgetMs} ms left: runs`, async () => {
      const service = fakeService(kcAnswers());
      const { text } = await underBudget(budgetMs, service);
      expect(text).toBe(DESIGN_BLOCK);
      expect(service.getOutlookLayer).toHaveBeenCalledTimes(4);
      expect(calls(infoSpy, SKIP)).toEqual([]);
    });
  }

  it('outside a tool budget: runs', async () => {
    expect(await section(fakeService(kcAnswers()), KANSAS_CITY, 'us')).toBe(DESIGN_BLOCK);
  });

  describe('worst case through the real CpcOutlookService (transport hangs to the cap it is given)', () => {
    const savedEnabled = CacheConfig.enabled;
    beforeEach(() => {
      (CacheConfig as { enabled: boolean }).enabled = true;
    });
    afterEach(() => {
      (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    });

    interface Sent { url: string | undefined; at: number; timeout: number | undefined }

    function hangingService(start: number, sent: Sent[]): CpcOutlookService {
      const adapter: AxiosAdapter = (config: InternalAxiosRequestConfig) => {
        sent.push({ url: config.url, at: Date.now() - start, timeout: config.timeout });
        const cap = config.timeout ?? 30_000;
        return new Promise((_resolve, reject) => {
          setTimeout(() => {
            reject(Object.assign(new Error(`timeout of ${cap}ms exceeded`), { code: 'ECONNABORTED' }));
          }, cap);
        });
      };
      const service = new CpcOutlookService();
      (service as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;
      return service;
    }

    it('admitted at 10,000 ms: four GETs start together capped at 5 s, and 5 s is left after the section', async () => {
      const start = Date.now();
      const sent: Sent[] = [];
      const { text, after } = await underBudget(10_000, hangingService(start, sent));
      expect(sent.map((r) => [r.at, r.timeout])).toEqual([
        [0, 5_000],
        [0, 5_000],
        [0, 5_000],
        [0, 5_000]
      ]);
      expect(sent.map((r) => r.url)).toEqual([
        '/vector/rest/services/outlooks/cpc_6_10_day_outlk/MapServer/0/query',
        '/vector/rest/services/outlooks/cpc_6_10_day_outlk/MapServer/1/query',
        '/vector/rest/services/outlooks/cpc_8_14_day_outlk/MapServer/0/query',
        '/vector/rest/services/outlooks/cpc_8_14_day_outlk/MapServer/1/query'
      ]);
      expect(text).toBe('');
      // Whatever runs after the section starts with at least one full attempt left.
      expect(after).toBe(5_000);
      // The service logged each failure; the section adds none.
      expect(calls(warnSpy, 'CPC outlook request failed')).toHaveLength(4);
      expect(calls(warnSpy, VARIABLE_WARN)).toEqual([]);
    });

    it('at 9,999 ms: no GET at all, and the whole budget is left', async () => {
      const sent: Sent[] = [];
      const { text, after } = await underBudget(9_999, hangingService(Date.now(), sent));
      expect(text).toBe('');
      expect(sent).toEqual([]);
      expect(after).toBe(9_999);
    });
  });
});

describe('the Aleutians east of 180: an empty claims nothing even with us (codex-M5)', () => {
  const ATTU = { latitude: 52.93, longitude: 173.18 };
  const DATE_LINE_WEST_SPELLING = { latitude: 52.0, longitude: -180 };
  const ADAK = { latitude: 51.88, longitude: -176.66 };

  for (const [name, point] of [['Attu', ATTU], ['52, -180', DATE_LINE_WEST_SPELLING]] as const) {
    it(`${name} with us, all four empty: four calls and no section`, async () => {
      const service = fakeService(allEmpty());
      expect(await section(service, point, 'us')).toBe('');
      expect(service.getOutlookLayer).toHaveBeenCalledTimes(4);
    });
  }

  it('Attu with us: a category still renders, and the empty beside it says nothing', async () => {
    const answers: Record<Key, Answer> = { ...allEmpty(), '8-14:temperature': fixture('8-14-temperature-39N95W') };
    const text = await section(fakeService(answers), ATTU, 'us');
    expect(line(text, '8-14')).toBe('- **Dec 12-18 (8-14 day):** temperature 40% chance above normal');
    expect(line(text, '6-10')).toBeUndefined();
  });

  it('control: Adak (west of 180) with us, all four empty, reads equal chances', async () => {
    const text = await section(fakeService(allEmpty()), ADAK, 'us');
    expect(line(text, '6-10')).toBe('- **6-10 day:** temperature equal chances · precipitation equal chances');
  });
});

describe('a variable whose dates differ from its window (codex-B2)', () => {
  it('reads not available, with one warn naming it', async () => {
    const shifted: CpcOutlookLayer = {
      kind: 'category',
      cat: 'Normal',
      prob: 36,
      startMs: Date.UTC(2026, 11, 11),
      endMs: Date.UTC(2026, 11, 15),
      issuedMs: Date.UTC(2026, 11, 4)
    };
    const text = await section(fakeService({ ...kcAnswers(), '6-10:precipitation': shifted }), KANSAS_CITY, 'us');
    expect(line(text, '6-10')).toBe('- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation not available');
    expect(warnSpy.mock.calls).toEqual([
      ['CPC outlook dates disagree; variable omitted', { service: 'CPC', window: '6-10', variable: 'precipitation' }]
    ]);
  });
});

describe('log privacy', () => {
  it('no warn or info field carries a coordinate finer than 2 dp', async () => {
    const point = { latitude: 39.123456, longitude: -94.587654 };
    const answers = { ...kcAnswers(), '6-10:temperature': new Error('a') };
    await section(fakeService(answers), point, 'us');
    await runWithToolBudget(1_000, () => section(fakeService(answers), point, 'us'), { now: () => Date.now() });
    const logged = JSON.stringify([...warnSpy.mock.calls, ...infoSpy.mock.calls]);
    expect(warnSpy).toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalled();
    expect(logged).not.toContain('39.12345');
    expect(logged).not.toContain('94.58765');
    for (const [, fields] of warnSpy.mock.calls) {
      expect(Object.keys(fields as object).sort()).toEqual(['errorClass', 'service', 'variable', 'window']);
    }
  });
});
