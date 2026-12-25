/**
 * The parts that say in the answer that they failed wait at most 12 s for their source
 * (plan-small-faults-1225b D2): each storm report day, the four NOAA parts of the observed water, and the
 * solar section. The Australian wave buoy has no such limit.
 *
 * Fake timers, so 12 s pass at once. Real services are built before the fake clock starts (G133).
 * The clock text of the marine blocks differs between Node versions, so its spaces are made plain (G75, G365).
 */

import { readFileSync } from 'node:fs';
import { setImmediate as eventLoopTurn } from 'node:timers/promises';
import type { AxiosAdapter, AxiosInstance } from 'axios';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
// axios's own unsafe subpath export
import settle from 'axios/unsafe/core/settle.js';
import { systemPreferences } from '../../src/config/units.js';
import {
  fetchObservedWaterData,
  renderObservedSection,
  type ObservedCoopsSource,
  type ObservedNdbcSource,
  type ObservedWaterTempSource,
  type ObservedWaveBuoySource,
} from '../../src/handlers/observedWaterSection.js';
import { resolveSolarSection } from '../../src/handlers/solarSection.js';
import { resolveStormReportsSection } from '../../src/handlers/stormReportsSection.js';
import { CoopsService } from '../../src/services/coops.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { SpcService, StormReportDayResult } from '../../src/services/spc.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { parseImosWaves } from '../../src/utils/imosBuoys.js';
import { logger } from '../../src/utils/logger.js';
import { parseStormReportCsv } from '../../src/utils/stormReports.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const plain = (text: string): string => text.replace(/[\u202F\u00A0](?=AM\b|PM\b)/g, ' ');

const unhandled = vi.fn();
let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  unhandled.mockClear();
  process.on('unhandledRejection', unhandled);
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.useRealTimers();
  await eventLoopTurn();
  process.off('unhandledRejection', unhandled);
  vi.restoreAllMocks();
  expect(unhandled).not.toHaveBeenCalled();
});

const fakeTimers = (): void => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
const never = (): Promise<never> => new Promise(() => undefined);
const later = <T>(ms: number, value: T): Promise<T> => new Promise(resolve => setTimeout(() => resolve(value), ms));
const failsLater = (ms: number): Promise<never> =>
  new Promise((_, reject) => setTimeout(() => reject(new Error('down')), ms));

/** The text of `work`, which must come at `atMs` and not 1 ms before. */
async function textAt(atMs: number, work: () => Promise<string>): Promise<string> {
  let text: string | undefined;
  void work().then(value => (text = value));
  await vi.advanceTimersByTimeAsync(atMs - 1);
  expect(text).toBeUndefined();
  await vi.advanceTimersByTimeAsync(1);
  if (text === undefined) throw new Error(`no answer at ${atMs} ms`);
  return text;
}

// ---------------------------------------------------------------------------
// Observed water
// ---------------------------------------------------------------------------

const NOW = Date.UTC(2026, 11, 12, 20, 14);
const SYDNEY = { lat: -33.87, lon: 151.21 };
const STATION = { id: '9999901', name: 'Test Wharf', lat: -33.861, lng: 151.21, greatlakes: false };
const WAVE_ROWS = parseImosWaves(JSON.parse(fixture('imos/recent-waves.json')));

const NOAA_INTRO = '*Observed and preliminary data from NOAA CO-OPS and NDBC — not for navigation.*';
const AU_INTRO =
  '*Observed and preliminary data from NOAA CO-OPS, NOAA NDBC and Australian wave buoys (IMOS/AODN) — not for navigation.*';

const SHOWN = {
  tide: `### Tide predictions
**Station:** Test Wharf (9999901), 1.0 km (0.6 mi) N of this point
**Datum:** MLLW (mean lower low water). High and low tides over the next 48 hours:
- High: Dec 13, 2026, 10:14 AM GMT+11, 4.5 ft (1.37 m)`,
  waterLevel: `### Water level now
**Station:** Test Wharf (9999901), 1.0 km (0.6 mi) N of this point
**Water level:** 2.5 ft (0.76 m) above MLLW (preliminary, not quality-controlled)
**Observed:** Dec 13, 2026, 7:02 AM GMT+11 (12 minutes ago)`,
  waterTemp: `### Water temperature
**Station:** Test Wharf (9999901), 1.0 km (0.6 mi) N of this point
**Water temperature:** 68.0°F (20.0°C)
**Observed:** Dec 13, 2026, 7:02 AM GMT+11 (12 minutes ago)`,
  buoy: `### Buoy observation
**Station:** NDBC station 55099, 4.3 km (2.7 mi) NE of this point
**Observed:** Dec 13, 2026, 7:00 AM GMT+11 (14 minutes ago)
**Waves:** height 1.2m (3.9ft)`,
};
type Part = keyof typeof SHOWN;
const FAILED: Record<Part, string> = {
  tide: '### Tide predictions\nTide predictions could not be retrieved.',
  waterLevel: '### Water level now\nThe current water level could not be retrieved.',
  waterTemp: '### Water temperature\nThe water temperature could not be retrieved.',
  buoy: '### Buoy observation\nBuoy observations could not be retrieved.',
};
const WAVE_BUOY = `### Wave buoy (Australia)
- **Station:** Sydney, 20.6 km (12.8 mi) NE of this point
- **Operator:** Manly Hydraulics Laboratory -NSW Department of Planning, Industry and Environment
- **Observed:** Dec 13, 2026, 5:00 AM GMT+11 (2.2 hours ago)
- **Waves:** height 1.1m (3.6ft), peak period 12.1s, from SSE (168°)

*One buoy's reading, not quality controlled. It may sit in different water from this point, for example inside a bay or across a headland.*

*Source: Data was sourced from Australia's Integrated Marine Observing System (IMOS) - IMOS is enabled by the National Collaborative Research Infrastructure strategy (NCRIS). AODN, CC BY 4.0.*`;

const section = (blocks: string[], intro = NOAA_INTRO): string =>
  `## 🌊 Observed Water Levels, Tides and Buoys\n${intro}\n\n${blocks.join('\n\n')}`;
const sectionWith = (failed: Part[]): string =>
  section((['tide', 'waterLevel', 'waterTemp', 'buoy'] as const).map(part => (failed.includes(part) ? FAILED : SHOWN)[part]));

type Source = ObservedCoopsSource & ObservedWaterTempSource & ObservedNdbcSource;

/** One station and one buoy beside the point, so that all four parts show. */
const answering = (): Source => ({
  getTideStations: async () => ({ stations: [STATION], trimmed: false }),
  getTidePredictions: async () => ({
    kind: 'data',
    product: 'predictions',
    predictions: [{ timeMs: NOW + 3 * 3_600_000, feet: 4.5, kind: 'H' }],
  }),
  getWaterLevelStations: async () => ({ stations: [STATION], trimmed: false }),
  getLatestWaterLevel: async () => ({
    kind: 'data',
    product: 'water_level',
    readings: [{ timeMs: NOW - 12 * 60_000, feet: 2.5, quality: 'p' }],
  }),
  getWaterTempStations: async () => ({ stations: [{ ...STATION, waterTempSensor: 'active' }], trimmed: false }),
  getLatestWaterTemperature: async () => ({
    kind: 'data',
    readings: [{ timeMs: NOW - 12 * 60_000, celsius: 20, flags: '0,0,0' }],
  }),
  getLatestObservations: async () => ({
    rows: [{ id: '55099', lat: -33.84, lon: 151.24, timeMs: NOW - 14 * 60_000, wvht: 1.2 }],
    trimmed: false,
  }),
});

async function observed(overrides: Partial<Source>, waves?: ObservedWaveBuoySource): Promise<string> {
  const source = { ...answering(), ...overrides };
  const data = await fetchObservedWaterData(SYDNEY.lat, SYDNEY.lon, source, source, NOW, source, waves);
  return plain(renderObservedSection(data, 'Australia/Sydney'));
}

const partWarns = (): unknown[] =>
  warn.mock.calls.filter(([message]) => message === 'Observed water section part failed').map(([, meta]) => meta?.part);

/** The one request of a part, or its second one. */
const LAST_REQUEST: Array<[Part, keyof Source]> = [
  ['tide', 'getTidePredictions'],
  ['waterLevel', 'getLatestWaterLevel'],
  ['waterTemp', 'getLatestWaterTemperature'],
  ['buoy', 'getLatestObservations'],
];
const LISTS: Array<[Part, keyof Source]> = [
  ['tide', 'getTideStations'],
  ['waterLevel', 'getWaterLevelStations'],
  ['waterTemp', 'getWaterTempStations'],
];

describe('observed water', () => {
  it('all parts in time: no limit is seen', async () => {
    fakeTimers();
    expect(await observed({})).toBe(sectionWith([]));
    expect(vi.getTimerCount()).toBe(0);
    expect(partWarns()).toEqual([]);
  });

  it.each(LAST_REQUEST)('%s alone hangs: its line at 12 s, the others whole', async (part, method) => {
    fakeTimers();
    expect(await textAt(12_000, () => observed({ [method]: never }))).toBe(sectionWith([part]));
    expect(partWarns()).toEqual([part]);
  });

  it('all four hang: four lines and no line that says none is near', async () => {
    fakeTimers();
    const hanging = Object.fromEntries(LAST_REQUEST.map(([, method]) => [method, never]));
    expect(await textAt(12_000, () => observed(hanging))).toBe(sectionWith(['tide', 'waterLevel', 'waterTemp', 'buoy']));
    expect(partWarns().sort()).toEqual(['buoy', 'tide', 'waterLevel', 'waterTemp']);
  });

  it.each(LISTS)('%s: one limit for the list and the reading together', async (part, list) => {
    fakeTimers();
    const reading = LAST_REQUEST.find(([name]) => name === part)![1];
    const late = async (): Promise<unknown> => later(11_000, await (answering()[list] as () => Promise<unknown>)());
    expect(await textAt(12_000, () => observed({ [list]: late, [reading]: never }))).toBe(sectionWith([part]));
  });

  it.each(LAST_REQUEST)('%s fails at 30 s: one warning, and nothing more after the answer', async (part, method) => {
    fakeTimers();
    expect(await textAt(12_000, () => observed({ [method]: () => failsLater(30_000) }))).toBe(sectionWith([part]));
    await vi.advanceTimersByTimeAsync(20_000);
    await eventLoopTurn();
    expect(partWarns()).toEqual([part]);
  });

  it.each([
    ['tide', { getTideStations: async () => ({ stations: [STATION], trimmed: true }) }],
    ['tide', { getTidePredictions: answering().getLatestWaterLevel }],
    ['waterLevel', { getWaterLevelStations: async () => ({ stations: [STATION], trimmed: true }) }],
    ['waterLevel', { getLatestWaterLevel: answering().getTidePredictions }],
    ['waterTemp', { getWaterTempStations: async () => ({ stations: [], trimmed: true }) }],
    ['buoy', { getLatestObservations: async () => ({ rows: [], trimmed: true }) }],
  ] as Array<[Part, Partial<Source>]>)('%s with an unusable answer (row %#): one warning', async (part, overrides) => {
    expect(await observed(overrides)).toBe(sectionWith([part]));
    expect(partWarns()).toEqual([part]);
  });

  it('the Australian buoy after 20 s is shown', async () => {
    fakeTimers();
    const waves = { getRecentWaves: () => later(20_000, WAVE_ROWS) };
    expect(await textAt(20_000, () => observed({}, waves))).toBe(section([...Object.values(SHOWN), WAVE_BUOY], AU_INTRO));
    expect(partWarns()).toEqual([]);
  });

  it('a list that comes after the limit is kept for the next call', async () => {
    // The clamp to the tool budget is part of the adapter, so it stays around the stub (codex-R3).
    const requests: string[] = [];
    const answer: AxiosAdapter = async config => {
      const { type, product } = config.params as Record<string, string>;
      requests.push(type ?? product);
      if (type === 'tidepredictions') {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 20_000);
          config.signal?.addEventListener?.('abort', () => {
            clearTimeout(timer);
            reject(new Error('canceled'));
          });
        });
      }
      const body = {
        tidepredictions: 'coops-stations-tidepredictions.json',
        waterlevels: 'coops-stations-waterlevels.json',
        predictions: 'coops-predictions-boston-hilo.json',
        water_level: 'coops-water-level-boston-mllw.json',
      }[type ?? product];
      if (body === undefined) throw new Error('no planted answer');
      return new Promise((resolve, reject) => {
        settle(resolve, reject, { status: 200, statusText: '', headers: {}, data: JSON.parse(fixture(body)), config, request: {} });
      });
    };
    const coops = new CoopsService();
    (coops as unknown as { client: AxiosInstance }).client.defaults.adapter = withRequestDeadline(answer);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    const now = Date.UTC(2026, 10, 29, 5, 30);
    vi.setSystemTime(now);
    const ask = (): Promise<string> =>
      runWithToolBudget(55_000, async () => {
        const data = await fetchObservedWaterData(42.3584, -71.0598, coops, answering(), now);
        return data.tide.kind;
      });

    expect(await textAt(12_000, ask)).toBe('failed');
    expect(requests.filter(name => name === 'tidepredictions')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await ask()).toBe('shown');
    expect(requests.filter(name => name === 'tidepredictions')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Storm reports
// ---------------------------------------------------------------------------

const REPORTS = parseStormReportCsv(fixture('spc-reports-250402-filtered.csv'));

const storms = (second: () => Promise<StormReportDayResult>): Promise<string> =>
  resolveStormReportsSection(
    {
      getStormReports: (day: string) =>
        day === '2025-04-03' ? second() : Promise.resolve({ status: 'published', file: REPORTS }),
    } as unknown as SpcService,
    37.8392,
    -94.3547,
    '2025-04-02',
    '2025-04-03',
    'us',
    systemPreferences('imperial')
  );
const stormWarns = (): unknown[] =>
  warn.mock.calls.filter(([message]) => message.startsWith('SPC')).map(([message, meta]) => [message, meta?.errorClass]);

describe('storm reports', () => {
  it('one of two days hangs: its line at 12 s, the other day whole', async () => {
    fakeTimers();
    const whole = await storms(async () => ({ status: 'not-published' }));
    expect(whole).toContain('### 2025-04-02\n- **Tornado** (no rating in the rating field) — 12:40 UTC (7:40 AM CDT), Nevada,');
    expect(whole.endsWith('\n### 2025-04-03\nSPC published no storm report file for 2025-04-03.\n')).toBe(true);
    expect(await textAt(12_000, () => storms(never))).toBe(
      whole.replace(
        'SPC published no storm report file for 2025-04-03.',
        'Storm reports could not be retrieved for 2025-04-03.'
      )
    );
    expect(stormWarns()).toEqual([['SPC storm reports unavailable; day omitted', 'SectionWaitExpiredError']]);
  });

  it('a day that fails at 30 s: one warning', async () => {
    fakeTimers();
    await textAt(12_000, () => storms(() => failsLater(30_000)));
    await vi.advanceTimersByTimeAsync(20_000);
    await eventLoopTurn();
    expect(stormWarns()).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Solar
// ---------------------------------------------------------------------------

const solar = (answer: () => Promise<OpenMeteoForecastResponse>): Promise<string> =>
  resolveSolarSection({ getSolarDaily: answer } as unknown as OpenMeteoService, 48, 2, 7);

describe('solar', () => {
  it.each([
    ['hangs', never],
    ['fails at 30 s', () => failsLater(30_000)],
  ])('the request %s: its line at 12 s, one warning', async (_label, answer) => {
    fakeTimers();
    expect(await textAt(12_000, () => solar(answer))).toBe(
      '\n## Solar\n\n*Solar radiation could not be retrieved right now.*\n'
    );
    await vi.advanceTimersByTimeAsync(20_000);
    await eventLoopTurn();
    expect(warn.mock.calls).toEqual([
      ['Solar radiation unavailable; note rendered', { service: 'OpenMeteo', errorClass: 'SectionWaitExpiredError' }],
    ]);
  });
});
