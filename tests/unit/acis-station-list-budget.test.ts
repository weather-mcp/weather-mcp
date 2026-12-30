/**
 * The ACIS station lists take the tool budget's spare time, up to 20 s
 * (plan-acis-multistn-latency T3). The normals cascade (`src/utils/normals.ts`) and the
 * observed section (`src/handlers/observedDaysSection.ts`) compute the `/MultiStnData` cap
 * from the budget left at their gate: `acisStationListTimeoutMs(remaining, reserve)`, with
 * reserve 25,000 ms (normals: table, Open-Meteo, a 10 s records station pick, records table)
 * and 10,000 ms (observed).
 *
 * G220 is the acceptance: a list that runs to its computed cap leaves every later step
 * admitted with its own attempt. Every row runs under the real `runWithToolBudget` with fake
 * timers and a clock that moves with them (G201), through a real `AcisService` and the real
 * `sharedPull`. The transport has two modes:
 *
 * - raw: `post` is `mockPost`, which hangs each POST to the timeout its own config carries,
 *   as the lock files do. A list that answers at exactly its cap is the worst case only this
 *   mode can express: under the real deadline wrapper the deadline timer is armed first and
 *   wins the tie.
 * - wrapped: the real axios instance with `adapter: withRequestDeadline(inner)`, so every
 *   request, the records requests included, is clamped to the budget as in production. The
 *   list answers 1 ms inside its cap, the latest instant that reaches the normals table.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { readFileSync } from 'node:fs';

const { mode, mockPost, innerRef } = vi.hoisted(() => ({
  mode: { wrapped: false },
  mockPost: vi.fn(),
  innerRef: { current: undefined as undefined | ((config: InternalAxiosRequestConfig) => Promise<unknown>) }
}));

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  const { withRequestDeadline } = await import('../../src/utils/httpDeadline.js');
  const create = (config?: Record<string, unknown>) => {
    const real = actual.default.create({
      ...config,
      adapter: withRequestDeadline(((c: InternalAxiosRequestConfig) =>
        innerRef.current!(c) as Promise<AxiosResponse>) as AxiosAdapter)
    });
    const realPost = real.post.bind(real);
    real.post = ((url: string, data?: unknown, cfg?: unknown) =>
      mode.wrapped
        ? realPost(url, data, cfg as Parameters<typeof realPost>[2])
        : mockPost(url, data, cfg)) as typeof real.post;
    return real;
  };
  return { ...actual, default: Object.assign(Object.create(null), actual.default, { create }) };
});

import { renderNormalsSection, composeClimateSection } from '../../src/utils/normals.js';
import { getRecordsLine } from '../../src/utils/records.js';
import { resolveObservedDaysSection } from '../../src/handlers/observedDaysSection.js';
import { AcisService } from '../../src/services/acis.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget, remainingToolBudgetMs } from '../../src/utils/toolBudget.js';
import { parseNormalsStationList, parseNormalsTable } from '../../src/utils/acisNormals.js';
import {
  formatObservedSection,
  parseObservedDays,
  summarizeObservedDays,
  type AcisObservedCandidate
} from '../../src/utils/acisObserved.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));

// --- normals ------------------------------------------------------------------

const STATIONS_BODY = fixture('acis-multistn-boulder-normals.json');
const TABLE_BODY = fixture('acis-stndata-boulder-normals-2024.json');
const BOULDER = { latitude: 40.015, longitude: -105.27 };
const DEC = 12;
const DAY = 4;
const OM_NORMALS = { tempHigh: 44, tempLow: 18, precipitation: 0.05, source: 'Open-Meteo', month: DEC, day: DAY };

const OM_SECTION =
  '\n## 📊 Climate Context\n\n' +
  '**Normal High:** 44°F\n' +
  '**Normal Low:** 18°F\n' +
  '**Normal Precipitation:** 0.05 in (for one day)\n' +
  '\n*Climate normals based on 1991-2020 data*\n' +
  '\n*Source: Open-Meteo*\n';

const ACIS_SECTION_IMPERIAL =
  '\n## 📊 Climate Context\n\n' +
  '**Normal High:** 48°F\n' +
  '**Normal Low:** 22°F\n' +
  '**Normal Precipitation:** 0.02 in (for one day)\n' +
  '\n*Climate normals based on 1991-2020 data*\n' +
  '\n*Source: NCEI 1991-2020 station normals via RCC ACIS*\n' +
  '\n**Normals station:** BOULDER — 1.5 mi away, elevation 5489ft\n';

const RECORDS_STNMETA_BODY = {
  meta: [{
    name: 'BOULDER',
    sids: ['050848 2', 'BOUthr 9'],
    ll: [-105.2667, 39.9919],
    valid_daterange: [['1893-01-01', '2026-12-03'], ['1893-01-01', '2026-12-03']]
  }]
};
const RECORDS_STNDATA_BODY = {
  smry: [
    Array.from({ length: 366 }, () => ['75', '1939-12-04']),
    Array.from({ length: 366 }, () => ['-10', '1972-12-04'])
  ]
};
const RECORDS_TEXT =
  '\n**Records for Dec 4:** High 75°F (1939) · Low -10°F (1972) — records since 1893\n\n' +
  '**Records station:** BOULDER — 1.6 mi away\n\n' +
  'Records: NOAA Regional Climate Centers (ACIS)\n';

// --- observed -----------------------------------------------------------------

const DCA_BODY = fixture('acis-stndata-dca-observed.json');
const START = '2026-11-28';
const END = '2026-12-04';
const TODAY_ISO = '2026-12-05T12:00:00Z';
const WASHINGTON = { latitude: 38.8951, longitude: -77.0364 };
const DCA: AcisObservedCandidate = {
  sid: 'DCAthr 9',
  name: 'Washington Area',
  latitude: 38.8472,
  longitude: -77.0345,
  elevationFt: 10,
  tempCount: 6,
  precipCount: 6
};
const DCA_LIST_BODY = {
  data: [{ meta: { name: 'Washington Area', sids: ['DCAthr 9'], ll: [-77.0345, 38.8472], elev: 10 }, smry: ['6', '6'] }]
};
const DCA_SECTION = formatObservedSection(
  DCA,
  calculateDistance(WASHINGTON.latitude, WASHINGTON.longitude, DCA.latitude, DCA.longitude),
  false,
  summarizeObservedDays(parseObservedDays(DCA_BODY, START, END), '2026-12-05'),
  7,
  IMPERIAL_PREFERENCES
);

// --- shared -------------------------------------------------------------------

const clock = { now: () => Date.now() };
const SKIP_OBSERVED = 'Skipping ACIS observed section; too little tool budget left';
const NORMALS_FAILED = 'ACIS climate normals failed, falling back to Open-Meteo';

let infoSpy: { mock: { calls: unknown[][] } };
let warnSpy: { mock: { calls: unknown[][] } };
const messages = (spy: { mock: { calls: unknown[][] } }): unknown[] => spy.mock.calls.map(c => c[0]);

const savedEnabled = CacheConfig.enabled;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(TODAY_ISO));
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  (CacheConfig as { enabled: boolean }).enabled = true;
  mode.wrapped = false;
  innerRef.current = undefined;
  mockPost.mockReset();
});
afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function timeoutError(ms: number): Error {
  return Object.assign(new Error(`timeout of ${ms}ms exceeded`), { code: 'ECONNABORTED' });
}

function respond(config: InternalAxiosRequestConfig, data: unknown): AxiosResponse {
  return { data, status: 200, statusText: 'OK', headers: {}, config };
}

interface Sent { kind: string; at: number; remaining: number | undefined; config: unknown }

/** An Open-Meteo fake that takes its whole 5 s attempt and records when it started. */
function slowOm(start: number): { om: OpenMeteoService; at: () => number | undefined; left: () => number | undefined } {
  let at: number | undefined;
  let left: number | undefined;
  const om = {
    getClimateNormals: vi.fn(() => {
      at = Date.now() - start;
      left = remainingToolBudgetMs();
      return new Promise(resolve => setTimeout(() => resolve(OM_NORMALS), 5_000));
    })
  };
  return { om: om as unknown as OpenMeteoService, at: () => at, left: () => left };
}

/** The handler's order: the normals section, then the records line. */
async function normalsThenRecords(om: OpenMeteoService, service: AcisService): Promise<string> {
  const section = await renderNormalsSection(
    om, undefined, BOULDER.latitude, BOULDER.longitude, DEC, DAY, {}, IMPERIAL_PREFERENCES, service
  );
  const recordsLine = await getRecordsLine(service, BOULDER.latitude, BOULDER.longitude, DEC, DAY);
  return composeClimateSection(section, recordsLine);
}

function normalsKind(url: string, body: { sdate?: string }): string {
  return url === '/StnData' ? (body.sdate === 'por' ? 'records-table' : 'normals-table') : url;
}

/**
 * Raw mode. The station list answers at exactly the timeout its config carries, the normals
 * table rejects at its own, Open-Meteo takes 5 s, the records POSTs answer at once.
 */
async function rawNormalsCascade(budgetMs: number): Promise<{ text: string; sent: Sent[]; omAt: number | undefined; omLeft: number | undefined }> {
  const start = Date.now();
  const sent: Sent[] = [];
  mockPost.mockImplementation((url: string, body: { sdate?: string }, config?: { timeout?: number }) => {
    const kind = normalsKind(url, body);
    sent.push({ kind, at: Date.now() - start, remaining: remainingToolBudgetMs(), config });
    if (kind === '/StnMeta') return Promise.resolve({ data: RECORDS_STNMETA_BODY });
    if (kind === 'records-table') return Promise.resolve({ data: RECORDS_STNDATA_BODY });
    const cap = config?.timeout ?? 30_000;
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (kind === '/MultiStnData') resolve({ data: STATIONS_BODY });
        else reject(timeoutError(cap));
      }, cap);
    });
  });
  const service = new AcisService();
  const om = slowOm(start);
  const pending = runWithToolBudget(budgetMs, () => normalsThenRecords(om.om, service), clock);
  await vi.advanceTimersByTimeAsync(60_000);
  return { text: await pending, sent, omAt: om.at(), omLeft: om.left() };
}

/** Raw mode. The list answers at exactly its cap; the days POST answers or rejects at its cap. */
async function rawObserved(
  budgetMs: number,
  daysOutcome: 'answer' | 'timeout'
): Promise<{ text: string; sent: Sent[]; after: number | undefined }> {
  const start = Date.now();
  const sent: Sent[] = [];
  mockPost.mockImplementation((url: string, _body: unknown, config?: { timeout?: number }) => {
    sent.push({ kind: url, at: Date.now() - start, remaining: remainingToolBudgetMs(), config });
    const cap = config?.timeout ?? 30_000;
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (url === '/MultiStnData') resolve({ data: DCA_LIST_BODY });
        else if (daysOutcome === 'answer') resolve({ data: DCA_BODY });
        else reject(timeoutError(cap));
      }, cap);
    });
  });
  const service = new AcisService();
  const pending = runWithToolBudget(budgetMs, async () => {
    const text = await resolveObservedDaysSection(
      service, WASHINGTON.latitude, WASHINGTON.longitude, START, END, undefined, IMPERIAL_PREFERENCES
    );
    return { text, after: remainingToolBudgetMs() };
  }, clock);
  await vi.advanceTimersByTimeAsync(60_000);
  const { text, after } = await pending;
  return { text, sent, after };
}

describe('the cap the station-list POST carries', () => {
  const normalsRows: Array<[number, number]> = [
    [20_001, 5_000], [30_000, 5_000], [31_000, 5_000], [31_001, 5_001], [40_000, 14_000], [45_999, 19_999], [46_000, 20_000], [55_000, 20_000]
  ];
  for (const [budgetMs, cap] of normalsRows) {
    it(`normals at ${budgetMs} ms left: { timeout: ${cap} }`, async () => {
      const { sent } = await rawNormalsCascade(budgetMs);
      expect(sent[0]!.kind).toBe('/MultiStnData');
      expect(sent[0]!.config).toEqual({ timeout: cap });
    });
  }

  const observedRows: Array<[number, number]> = [[15_001, 5_000], [25_000, 14_000], [55_000, 20_000]];
  for (const [budgetMs, cap] of observedRows) {
    it(`observed at ${budgetMs} ms left: { timeout: ${cap} }`, async () => {
      const { sent } = await rawObserved(budgetMs, 'answer');
      expect(sent[0]!.kind).toBe('/MultiStnData');
      expect(sent[0]!.config).toEqual({ timeout: cap });
    });
  }
});

describe('normals: a list that runs to its cap leaves the table, Open-Meteo and the records admitted (G220)', () => {
  const rows: Array<{ budgetMs: number; cap: number }> = [
    { budgetMs: 30_000, cap: 5_000 },
    { budgetMs: 40_000, cap: 14_000 },
    { budgetMs: 55_000, cap: 20_000 }
  ];
  for (const { budgetMs, cap } of rows) {
    it(`raw, at ${budgetMs} ms: the list answers at ${cap} ms, the table hangs to 5 s, records render`, async () => {
      const { text, sent, omAt, omLeft } = await rawNormalsCascade(budgetMs);
      expect(sent.map(r => [r.kind, r.at])).toEqual([
        ['/MultiStnData', 0],
        ['normals-table', cap],
        ['/StnMeta', cap + 10_000],
        ['records-table', cap + 10_000]
      ]);
      expect(sent[1]!.config).toEqual({ timeout: 5_000 });
      expect(omAt).toBe(cap + 5_000);
      expect(omLeft).toBeGreaterThanOrEqual(5_000);
      for (const r of sent.slice(2)) {
        expect(r.remaining).toBeGreaterThanOrEqual(5_000);
      }
      expect(text).toBe(`${OM_SECTION}${RECORDS_TEXT}`);
      expect(messages(warnSpy)).toContain(NORMALS_FAILED);
    });
  }

  // codex-R2: a cold records line is two serial requests. Under the real deadline wrapper the
  // list answers 1 ms inside its cap, the table hangs until the wrapper rejects it at 5 s,
  // Open-Meteo takes 5 s, then /StnMeta takes 4 s and the records /StnData 3 s.
  for (const { budgetMs, cap } of rows) {
    it(`wrapped, at ${budgetMs} ms: the cold records chain (4 s + 3 s) still renders`, async () => {
      mode.wrapped = true;
      const start = Date.now();
      const sent: Sent[] = [];
      innerRef.current = (config: InternalAxiosRequestConfig) => {
        const body = JSON.parse(config.data as string) as { sdate?: string };
        const kind = normalsKind(config.url ?? '', body);
        sent.push({ kind, at: Date.now() - start, remaining: remainingToolBudgetMs(), config: config.timeout });
        if (kind === '/MultiStnData') {
          return new Promise(resolve => setTimeout(() => resolve(respond(config, STATIONS_BODY)), (config.timeout ?? 0) - 1));
        }
        if (kind === 'normals-table') return new Promise(() => undefined);
        if (kind === '/StnMeta') {
          return new Promise(resolve => setTimeout(() => resolve(respond(config, RECORDS_STNMETA_BODY)), 4_000));
        }
        return new Promise(resolve => setTimeout(() => resolve(respond(config, RECORDS_STNDATA_BODY)), 3_000));
      };
      const service = new AcisService();
      const om = slowOm(start);
      const pending = runWithToolBudget(budgetMs, () => normalsThenRecords(om.om, service), clock);
      await vi.advanceTimersByTimeAsync(60_000);
      const text = await pending;

      expect(sent.map(r => [r.kind, r.at, r.config])).toEqual([
        ['/MultiStnData', 0, cap],
        ['normals-table', cap - 1, 5_000],
        ['/StnMeta', cap + 9_999, 30_000],
        ['records-table', cap + 13_999, 30_000]
      ]);
      expect(om.at()).toBe(cap + 4_999);
      expect(om.left()).toBeGreaterThanOrEqual(5_000);
      for (const r of sent.slice(2)) {
        expect(r.remaining).toBeGreaterThanOrEqual(5_000);
      }
      expect(text).toBe(`${OM_SECTION}${RECORDS_TEXT}`);
    });
  }

  // codex-B1: the records station pick at its measured tail. Entry with 30,000 ms left on a
  // 55,000 ms budget, the real deadline wrapper; the list answers 1 ms inside its cap (the
  // 5 s floor here), the normals table hangs its whole 5 s, Open-Meteo takes 5 s.
  const EMPTY_STNMETA_BODY = { meta: [] };
  const schedules: Array<{ name: string; meta: Array<[number, unknown]>; tableMs: number; sent: Array<[string, number]> }> = [
    {
      name: 'slow metadata: /StnMeta 8,620 ms, records /StnData 4,000 ms',
      meta: [[8_620, RECORDS_STNMETA_BODY]],
      tableMs: 4_000,
      sent: [['/MultiStnData', 0], ['normals-table', 4_999], ['/StnMeta', 14_999], ['records-table', 23_619]]
    },
    {
      name: 'empty then wider box: /StnMeta 4,000 ms twice, records /StnData 4,000 ms',
      meta: [[4_000, EMPTY_STNMETA_BODY], [4_000, RECORDS_STNMETA_BODY]],
      tableMs: 4_000,
      sent: [
        ['/MultiStnData', 0], ['normals-table', 4_999], ['/StnMeta', 14_999], ['/StnMeta', 18_999], ['records-table', 22_999]
      ]
    }
  ];
  for (const schedule of schedules) {
    it(`wrapped, 30,000 ms left, ${schedule.name}: the records line renders`, async () => {
      mode.wrapped = true;
      let entry = 0;
      const sent: Sent[] = [];
      let metaCalls = 0;
      innerRef.current = (config: InternalAxiosRequestConfig) => {
        const body = JSON.parse(config.data as string) as { sdate?: string };
        const kind = normalsKind(config.url ?? '', body);
        sent.push({ kind, at: Date.now() - entry, remaining: remainingToolBudgetMs(), config: config.timeout });
        if (kind === '/MultiStnData') {
          return new Promise(resolve => setTimeout(() => resolve(respond(config, STATIONS_BODY)), (config.timeout ?? 0) - 1));
        }
        if (kind === 'normals-table') return new Promise(() => undefined);
        if (kind === '/StnMeta') {
          const [delayMs, answer] = schedule.meta[metaCalls++]!;
          return new Promise(resolve => setTimeout(() => resolve(respond(config, answer)), delayMs));
        }
        return new Promise(resolve => setTimeout(() => resolve(respond(config, RECORDS_STNDATA_BODY)), schedule.tableMs));
      };
      const service = new AcisService();
      let om: ReturnType<typeof slowOm> | undefined;
      let entered: number | undefined;
      const pending = runWithToolBudget(55_000, async () => {
        await sleep(25_000);
        entry = Date.now();
        entered = remainingToolBudgetMs();
        om = slowOm(entry);
        return normalsThenRecords(om.om, service);
      }, clock);
      await vi.advanceTimersByTimeAsync(60_000);
      const text = await pending;

      expect(entered).toBe(30_000);
      expect(sent.map(r => [r.kind, r.at])).toEqual(schedule.sent);
      expect(sent[0]!.config).toBe(5_000);
      expect(om!.at()).toBe(9_999);
      expect(sent.at(-1)!.remaining).toBeGreaterThanOrEqual(schedule.tableMs);
      expect(text).toBe(`${OM_SECTION}${RECORDS_TEXT}`);
    });
  }
});

describe('observed: a list that runs to its cap leaves the days step admitted (G220)', () => {
  const rows: Array<{ budgetMs: number; cap: number }> = [
    { budgetMs: 25_000, cap: 14_000 },
    { budgetMs: 55_000, cap: 20_000 }
  ];
  for (const { budgetMs, cap } of rows) {
    for (const daysOutcome of ['answer', 'timeout'] as const) {
      it(`at ${budgetMs} ms, days ${daysOutcome}: the days POST is sent at ${cap} ms with a 5 s cap`, async () => {
        const { text, sent, after } = await rawObserved(budgetMs, daysOutcome);
        expect(sent.map(r => [r.kind, r.at])).toEqual([['/MultiStnData', 0], ['/StnData', cap]]);
        expect(sent[1]!.config).toEqual({ timeout: 5_000 });
        expect(messages(infoSpy)).not.toContain(SKIP_OBSERVED);
        expect(after).toBe(budgetMs - cap - 5_000);
        expect(after).toBeGreaterThanOrEqual(5_000);
        expect(text).toBe(daysOutcome === 'answer' ? DCA_SECTION : '');
      });
    }
  }
});

describe('a short-budget joiner waits no longer than its own cap (codex-R1)', () => {
  it('normals: one POST at 20 s; the joiner leaves at 5 s with its 20 s reserve, falls to Open-Meteo and renders records', async () => {
    mode.wrapped = true;
    const start = Date.now();
    const sent: Sent[] = [];
    innerRef.current = (config: InternalAxiosRequestConfig) => {
      const body = JSON.parse(config.data as string) as { sdate?: string };
      const kind = normalsKind(config.url ?? '', body);
      sent.push({ kind, at: Date.now() - start, remaining: remainingToolBudgetMs(), config: config.timeout });
      if (kind === '/MultiStnData') {
        // Held past the joiner's 5 s cap; inside the leader's 20 s.
        return new Promise(resolve => setTimeout(() => resolve(respond(config, STATIONS_BODY)), 19_000));
      }
      if (kind === 'normals-table') return Promise.resolve(respond(config, TABLE_BODY));
      if (kind === '/StnMeta') return Promise.resolve(respond(config, RECORDS_STNMETA_BODY));
      return Promise.resolve(respond(config, RECORDS_STNDATA_BODY));
    };
    const service = new AcisService();
    const listSpy = vi.spyOn(service, 'findNormalsStations');
    const joinerOm = slowOm(start);
    const leaderOm = slowOm(start);

    let joinerEntered: number | undefined;
    const joiner = runWithToolBudget(55_000, async () => {
      await sleep(30_000);
      joinerEntered = remainingToolBudgetMs();
      return normalsThenRecords(joinerOm.om, service);
    }, clock);
    await vi.advanceTimersByTimeAsync(29_000);
    const leader = runWithToolBudget(55_000, () => normalsThenRecords(leaderOm.om, service), clock);
    await vi.advanceTimersByTimeAsync(60_000);
    const [joinerText, leaderText] = await Promise.all([joiner, leader]);

    // The leader's POST is the only list request, and it carries the leader's cap.
    const lists = sent.filter(r => r.kind === '/MultiStnData');
    expect(lists.map(r => [r.at, r.config])).toEqual([[29_000, 20_000]]);
    expect(listSpy.mock.calls).toEqual([
      [BOULDER.latitude, BOULDER.longitude, 20_000],
      [BOULDER.latitude, BOULDER.longitude, 5_000]
    ]);

    // The joiner entered with 25,000 ms and left at the 5 s floor with 20,000 ms: what the
    // 5 s list it had before the cap was budget-aware would have left it.
    expect(joinerEntered).toBe(25_000);
    expect(joinerOm.at()).toBe(35_000);
    expect(joinerOm.left()).toBe(20_000);
    expect(joinerText).toBe(`${OM_SECTION}${RECORDS_TEXT}`);
    expect(messages(warnSpy).filter(m => m === NORMALS_FAILED)).toHaveLength(1);

    // The leader completed from the shared answer and never needed Open-Meteo.
    expect(leaderOm.at()).toBeUndefined();
    expect(leaderText).toBe(`${ACIS_SECTION_IMPERIAL}${RECORDS_TEXT}`);

    // The list was cached: a later call sends no POST.
    expect(await service.findNormalsStations(BOULDER.latitude, BOULDER.longitude)).toEqual(
      parseNormalsStationList(STATIONS_BODY)
    );
    expect(sent.filter(r => r.kind === '/MultiStnData')).toHaveLength(1);
  });

  it('observed: one POST at 20 s; the joiner leaves at 14 s with its 10 s reserve, the leader renders', async () => {
    const start = Date.now();
    const sent: Sent[] = [];
    mockPost.mockImplementation((url: string, _body: unknown, config?: { timeout?: number }) => {
      sent.push({ kind: url, at: Date.now() - start, remaining: remainingToolBudgetMs(), config });
      if (url === '/MultiStnData') {
        // Held past the joiner's 14 s cap; inside the leader's 20 s.
        return new Promise(resolve => setTimeout(() => resolve({ data: DCA_LIST_BODY }), 19_000));
      }
      return Promise.resolve({ data: DCA_BODY });
    });
    const service = new AcisService();
    const listSpy = vi.spyOn(service, 'findObservedStations');
    const run = (): Promise<{ text: string; after: number | undefined }> =>
      resolveObservedDaysSection(
        service, WASHINGTON.latitude, WASHINGTON.longitude, START, END, undefined, IMPERIAL_PREFERENCES
      ).then(text => ({ text, after: remainingToolBudgetMs() }));

    let joinerEntered: number | undefined;
    let joinerLeftAt: number | undefined;
    const joiner = runWithToolBudget(55_000, async () => {
      await sleep(30_000);
      joinerEntered = remainingToolBudgetMs();
      const result = await run();
      joinerLeftAt = Date.now() - start;
      return result;
    }, clock);
    await vi.advanceTimersByTimeAsync(29_000);
    const leader = runWithToolBudget(55_000, run, clock);
    await vi.advanceTimersByTimeAsync(60_000);
    const [joinerResult, leaderResult] = await Promise.all([joiner, leader]);

    expect(sent.filter(r => r.kind === '/MultiStnData').map(r => [r.at, r.config])).toEqual([
      [29_000, { timeout: 20_000 }]
    ]);
    expect(listSpy.mock.calls).toEqual([
      [WASHINGTON.latitude, WASHINGTON.longitude, START, END, 20_000],
      [WASHINGTON.latitude, WASHINGTON.longitude, START, END, 14_000]
    ]);

    // The joiner entered with 25,000 ms and left at its 14 s cap with 11,000 ms: above the
    // 10,000 ms days gate, so a step after the list would still be admitted.
    expect(joinerEntered).toBe(25_000);
    expect(joinerLeftAt).toBe(44_000);
    expect(joinerResult).toEqual({ text: '', after: 11_000 });

    // The leader completed from the shared answer.
    expect(leaderResult.text).toBe(DCA_SECTION);
    expect(sent.map(r => [r.kind, r.at])).toEqual([['/MultiStnData', 29_000], ['/StnData', 48_000]]);

    // The list was cached: a later call sends no POST.
    await service.findObservedStations(WASHINGTON.latitude, WASHINGTON.longitude, START, END);
    expect(sent.filter(r => r.kind === '/MultiStnData')).toHaveLength(1);
  });
});

describe('outside a tool budget the callers keep the old arity (G93)', () => {
  it('normals: findNormalsStations(lat, lon)', async () => {
    const acis = {
      findNormalsStations: vi.fn(() => Promise.resolve(parseNormalsStationList(STATIONS_BODY))),
      getNormalsTable: vi.fn(() => Promise.resolve(parseNormalsTable(TABLE_BODY)))
    };
    const om = { getClimateNormals: vi.fn(() => Promise.resolve(OM_NORMALS)) };
    const text = await renderNormalsSection(
      om as unknown as OpenMeteoService, undefined, BOULDER.latitude, BOULDER.longitude, DEC, DAY, {},
      IMPERIAL_PREFERENCES, acis as unknown as AcisService
    );
    expect(text).toBe(ACIS_SECTION_IMPERIAL);
    expect(acis.findNormalsStations.mock.calls[0]).toHaveLength(2);
    expect(acis.findNormalsStations.mock.calls[0]).toEqual([BOULDER.latitude, BOULDER.longitude]);
  });

  it('observed: findObservedStations(lat, lon, start, end)', async () => {
    const acis = {
      findObservedStations: vi.fn(() => Promise.resolve([DCA])),
      getObservedDays: vi.fn(() => Promise.resolve(parseObservedDays(DCA_BODY, START, END)))
    };
    const text = await resolveObservedDaysSection(
      acis as unknown as AcisService, WASHINGTON.latitude, WASHINGTON.longitude, START, END, undefined, IMPERIAL_PREFERENCES
    );
    expect(text).toBe(DCA_SECTION);
    expect(acis.findObservedStations.mock.calls[0]).toHaveLength(4);
    expect(acis.findObservedStations.mock.calls[0]).toEqual([WASHINGTON.latitude, WASHINGTON.longitude, START, END]);
  });
});
