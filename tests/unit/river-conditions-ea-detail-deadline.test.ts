/**
 * A hung Environment Agency station-detail request settles at its own cap, not at the tool budget
 * (ea-typical-range-failure T3).
 *
 * Drives the real `handleGetRiverConditions` and a real `EnvironmentAgencyService` through the real
 * `withRequestDeadline` seam. No socket: `axios.create` is wrapped so the service's instance gets
 * `adapter: withRequestDeadline(inner)`, where `inner` answers the station list and the bulk
 * readings at once and the `/id/stations/<ref>` detail request either hangs ignoring the abort
 * signal or answers after a set delay. The assertion that the inner adapter saw the detail request
 * is the proof the mock sits on the seam that runs (G70).
 *
 * Fake `Date`, `performance`, `setTimeout` and `clearTimeout`, installed after the service is built
 * (G133: its cache-cleanup interval stays real). Start, advance, await; never `runAllTimersAsync`.
 * The call is made outside a tool budget, so the only deadline in play is the request's own
 * `timeout`: the cap (30,000 ms, written as a literal) against a 60 s configured client timeout, so the cap binds.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

// Pinned before the static imports evaluate (G61, G26).
vi.hoisted(() => {
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

// The adapter the wrapped client's seam delegates to; set per test.
const { innerRef } = vi.hoisted(() => ({
  innerRef: { current: undefined as undefined | ((config: unknown) => Promise<unknown>) }
}));

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  const { withRequestDeadline } = await import('../../src/utils/httpDeadline.js');
  const create = (config?: Record<string, unknown>) =>
    actual.default.create({
      ...config,
      adapter: withRequestDeadline(((c: InternalAxiosRequestConfig) =>
        innerRef.current!(c) as Promise<AxiosResponse>) as AxiosAdapter)
    });
  return { ...actual, default: Object.assign(Object.create(null), actual.default, { create }) };
});

import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const NOT_RETRIEVED_LINE =
  "- **Against typical range:** not checked — the Environment Agency's typical range for this gauge could not be retrieved";
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const MEASURE = 'https://environment.data.gov.uk/flood-monitoring/id/measures/DET1-level-stage-m';
/** Margin past a deadline for the routed call to finish under fake timers. */
const MARGIN_MS = 50;

function respond(config: InternalAxiosRequestConfig, data: unknown): AxiosResponse {
  return { data, status: 200, statusText: 'OK', headers: {}, config };
}

interface Seen {
  detail: InternalAxiosRequestConfig[];
  other: string[];
}

/** Station list and readings answer at once; the detail request hangs (delayMs null) or answers late. */
function installInner(delayMs: number | null): Seen {
  const seen: Seen = { detail: [], other: [] };
  innerRef.current = (c: unknown) => {
    const config = c as InternalAxiosRequestConfig;
    const url = config.url ?? '';
    if (url.endsWith('/id/stations')) {
      seen.other.push('stations');
      return Promise.resolve(
        respond(config, {
          items: [
            {
              notation: 'DET1',
              stationReference: 'DET1',
              riverName: 'River Detail',
              label: 'River Detail',
              lat: LONDON.latitude + 0.01,
              long: LONDON.longitude,
              measures: [
                {
                  '@id': MEASURE,
                  qualifier: 'Stage',
                  unitName: 'm',
                  parameter: 'level',
                  parameterName: 'Water Level',
                  period: 900,
                  latestReading: MEASURE + '/reading-latest'
                }
              ]
            }
          ]
        })
      );
    }
    if (url.endsWith('/data/readings')) {
      seen.other.push('readings');
      return Promise.resolve(
        respond(config, { items: [{ measure: MEASURE, dateTime: new Date().toISOString(), value: 1.5 }] })
      );
    }
    if (url.includes('/id/stations/DET1')) {
      seen.detail.push(config);
      if (delayMs === null) {
        // Never settles and never reads its signal: only the wrapper's own race can end it.
        return new Promise<AxiosResponse>(() => {});
      }
      return new Promise<AxiosResponse>(resolve => {
        setTimeout(
          () =>
            resolve(
              respond(config, {
                items: { stageScale: { typicalRangeLow: 0.4, typicalRangeHigh: 2.0, datum: 0, scaleMax: 3 } }
              })
            ),
          delayMs
        );
      });
    }
    return Promise.reject(new Error('unexpected request'));
  };
  return seen;
}

function track<T>(p: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
  p.then(
    value => {
      state.settled = true;
      state.value = value;
    },
    (error: unknown) => {
      state.settled = true;
      state.error = error;
    }
  );
  return state;
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

function gaugeBlock(text: string, riverName: string): string {
  const heading = `### ${riverName}\n`;
  const start = text.indexOf(heading);
  expect(start, `no block for ${riverName}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + heading.length);
  const ends = [rest.indexOf('\n### '), rest.indexOf('\n---')].filter(i => i >= 0);
  return heading + rest.slice(0, ends.length > 0 ? Math.min(...ends) : rest.length);
}

let service: EnvironmentAgencyService;
let perfBase: number;
let dateBase: number;

function startCall() {
  return handleGetRiverConditions(
    { ...LONDON, source: 'ea', units: 'metric' },
    { getNWPSGaugesInBoundingBox: vi.fn().mockResolvedValue([]) } as unknown as NOAAService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    { getRiverDischarge: vi.fn().mockResolvedValue([]) } as unknown as OpenMeteoService,
    undefined,
    service
  );
}

describe('EA detail request deadline through the real seam', () => {
  beforeEach(() => {
    // Built before the fake timers: its cache-cleanup interval stays real (G133).
    service = new EnvironmentAgencyService({ timeout: 60_000 });
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    // G155: one monotonic clock that moves with the faked Date.
    perfBase = performance.now();
    dateBase = Date.now();
    vi.spyOn(performance, 'now').mockImplementation(() => perfBase + (Date.now() - dateBase));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    innerRef.current = undefined;
  });

  it('a. a hung detail request is unsettled at 29,999 ms and settled by 30,000 ms plus margin, with the stated line', async () => {
    const seen = installInner(null);
    const state = track(startCall());

    await vi.advanceTimersByTimeAsync(29_999);
    // G70: the detail request reached the inner adapter, through the real seam.
    expect(seen.other).toEqual(['stations', 'readings']);
    expect(seen.detail).toHaveLength(1);
    expect(seen.detail[0].timeout).toBe(30_000);
    expect(state.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1 + MARGIN_MS);
    expect(state.settled).toBe(true);
    expect(state.error).toBeUndefined();

    const result = state.value!;
    const block = gaugeBlock(textOf(result), 'River Detail');
    expect(block).toContain('- **Level:** 1.50 m');
    expect(block).toContain(NOT_RETRIEVED_LINE + '\n');
    expect(block).not.toContain('**Typical range:**');
    expect(result.isError).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('b. a detail answer at 29,000 ms is still served: range and band render', async () => {
    const seen = installInner(29_000);
    const state = track(startCall());

    await vi.advanceTimersByTimeAsync(28_999);
    expect(seen.detail).toHaveLength(1);
    expect(state.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1 + MARGIN_MS);
    expect(state.settled).toBe(true);
    expect(state.error).toBeUndefined();

    const result = state.value!;
    const block = gaugeBlock(textOf(result), 'River Detail');
    expect(block).toContain('- **Typical range:** 0.40 m to 2.00 m\n');
    expect(block).toMatch(/- \*\*Against typical range:\*\* [^\n]+\n/);
    expect(block).not.toContain('could not be retrieved');
    expect(result.isError).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
