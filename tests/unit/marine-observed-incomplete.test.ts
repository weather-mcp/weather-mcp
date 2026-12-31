/**
 * The observed marine section on an incomplete CO-OPS index and on an unusable newest reading
 * (plan-coops-dropped-rows T4, design §3 and §5).
 *
 * - An index that skipped a row (`dropped`) fails its part, hit or no hit, exactly as a trimmed one
 *   does: a skipped row may be the nearer station (G8). The failed part blocks the coverage line.
 * - A water-level or water-temperature body whose newest row has a time and no value gives the
 *   no-recent-reading line, never the older value.
 *
 * Most cases run the real `CoopsService` with its `client` replaced (as
 * `marine-observed-water-temp.test.ts` does), so the parser, the service and the handler all take
 * part. Every assertion about one part reads that part's block, parsed out of the section (G96).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  fetchObservedWaterData,
  renderObservedSection,
  type ObservedCoopsSource,
  type ObservedNdbcSource,
  type ObservedWaterTempSource,
} from '../../src/handlers/observedWaterSection.js';
import { appendModelledSection, fetchModelledWaterData } from '../../src/handlers/modelledWaterSection.js';
import {
  OBSERVED_COVERAGE_LINE,
  OBSERVED_SECTION_HEADING,
  OBSERVED_SECTION_INTRO,
  PART_FAILURE_LINES,
  PART_HEADINGS,
  classifyCoopsBody,
  parseStationIndex,
  type StationIndex,
} from '../../src/utils/tides.js';
import {
  WATER_TEMP_FAILURE_LINE,
  WATER_TEMP_PART_HEADING,
  parseWaterTempStationIndex,
  type WaterTempStationIndex,
} from '../../src/utils/coopsWaterTemp.js';
import { parseLatestObs } from '../../src/utils/buoyObs.js';
import { logger } from '../../src/utils/logger.js';
import { CoopsService } from '../../src/services/coops.js';
import type { CoopsDataOutcome } from '../../src/services/coops.js';
import type { OpenMeteoSeaLevelResponse } from '../../src/types/openmeteo.js';

// ---------------------------------------------------------------------------
// Clocks, points, fixtures
// ---------------------------------------------------------------------------

/** Just after the Boston fixtures' newest rows (CO-OPS water level 05:18Z, NDBC 05:00Z). */
const NOW_FIX = Date.UTC(2026, 10, 29, 5, 30);
/** The readings cases: just after 03:36Z. */
const NOW = Date.UTC(2026, 11, 7, 3, 40);
const HOUR = 3_600_000;

const BOSTON = { latitude: 42.3584, longitude: -71.0598 };
const VIRGINIA_KEY = { latitude: 25.7314, longitude: -80.1618 };
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const TZ_EAST = 'America/New_York';

interface IndexBody {
  count?: number;
  stations: unknown[];
}

function text(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8');
}
function json<T>(name: string): T {
  return JSON.parse(text(name)) as T;
}

const TIDE_BODY = json<IndexBody>('coops-stations-tidepredictions.json');
const WATER_BODY = json<IndexBody>('coops-stations-waterlevels.json');
const WT_BODY = json<IndexBody>('coops-water-temp/stations-expanded.json');
const PREDICTIONS_BODY = json<unknown>('coops-predictions-boston-hilo.json');
const WATER_LEVEL_BODY = json<unknown>('coops-water-level-boston-mllw.json');
const WT_LATEST_BODY = json<unknown>('coops-water-temp/latest-8723214.json');

/** An unreadable row (a string `lat`) a long way from every test point. */
const BAD_ROW = { id: '9999990', name: 'Unreadable Row', lat: 'x', lng: -150 };

/** The good body with one unreadable row appended; `count` matches, so the refusal does not fire. */
function withBadRow(good: IndexBody): IndexBody {
  const stations = [...good.stations, BAD_ROW];
  return { ...good, count: stations.length, stations };
}

// ---------------------------------------------------------------------------
// The real service with a routed client
// ---------------------------------------------------------------------------

interface Routes {
  tidepredictions?: unknown;
  waterlevels?: unknown;
  watertemp?: unknown;
  predictions?: unknown;
  water_level?: unknown;
  water_temperature?: unknown;
}

/** A real `CoopsService` whose client answers from `routes` (by `type` or `product`). An unrouted call throws. */
function serviceWith(routes: Routes): CoopsService {
  const service = new CoopsService();
  const get = vi.fn(async (_path: string, cfg: { params: Record<string, string> }) => {
    const key = (cfg.params.type ?? cfg.params.product) as keyof Routes;
    const body = routes[key];
    if (body === undefined) throw new Error(`unrouted ${String(key)}`);
    return { data: body };
  });
  (service as unknown as { client: { get: typeof get } }).client = { get };
  return service;
}

/** The Boston routes, every body a fixture. */
function bostonRoutes(): Routes {
  return {
    tidepredictions: TIDE_BODY,
    waterlevels: WATER_BODY,
    predictions: PREDICTIONS_BODY,
    water_level: WATER_LEVEL_BODY,
  };
}

const EMPTY_COOPS: ObservedCoopsSource = {
  getTideStations: async () => ({ stations: [], trimmed: false }),
  getWaterLevelStations: async () => ({ stations: [], trimmed: false }),
  getTidePredictions: async () => {
    throw new Error('not called');
  },
  getLatestWaterLevel: async () => {
    throw new Error('not called');
  },
};
const EMPTY_NDBC: ObservedNdbcSource = { getLatestObservations: async () => ({ rows: [], trimmed: false }) };

// ---------------------------------------------------------------------------
// Parsing helpers (G96)
// ---------------------------------------------------------------------------

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** The section, checked to open with the heading, the intro and a blank line. */
function checkedSection(section: string): string {
  const lines = section.split('\n');
  if (lines[0] !== OBSERVED_SECTION_HEADING || lines[1] !== OBSERVED_SECTION_INTRO || lines[2] !== '') {
    throw new Error(`not an observed section:\n${section}`);
  }
  return section;
}

/** The one part block under `heading` (blocks are joined by a blank line). Throws unless exactly one. */
function partBlock(section: string, heading: string): string {
  const blocks = checkedSection(section).split('\n\n').filter((b) => b.startsWith(`${heading}\n`));
  if (blocks.length !== 1) throw new Error(`expected one '${heading}' block, found ${blocks.length} in:\n${section}`);
  return blocks[0] ?? '';
}

// ---------------------------------------------------------------------------

let warnSpy: MockInstance<typeof logger.warn>;

beforeEach(() => {
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  warnSpy.mockRestore();
});

describe('an index that skipped a row fails its part, hit or no hit (real service)', () => {
  it('tide: the failure line; the same index complete shows the station', async () => {
    const dropped = serviceWith({ ...bostonRoutes(), tidepredictions: withBadRow(TIDE_BODY) });
    const failed = renderObservedSection(
      await fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, dropped, EMPTY_NDBC, NOW_FIX),
      TZ_EAST
    );
    expect(partBlock(failed, PART_HEADINGS.tide)).toBe(`${PART_HEADINGS.tide}\n${PART_FAILURE_LINES.tide}`);

    const complete = serviceWith(bostonRoutes());
    const shown = renderObservedSection(
      await fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, complete, EMPTY_NDBC, NOW_FIX),
      TZ_EAST
    );
    expect(partBlock(shown, PART_HEADINGS.tide).split('\n')[1]).toMatch(/^\*\*Station:\*\* BOSTON \(8443970\), /);
  });

  it('water level: the failure line; the same index complete shows the station', async () => {
    const dropped = serviceWith({ ...bostonRoutes(), waterlevels: withBadRow(WATER_BODY) });
    const failed = renderObservedSection(
      await fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, dropped, EMPTY_NDBC, NOW_FIX),
      TZ_EAST
    );
    expect(partBlock(failed, PART_HEADINGS.waterLevel)).toBe(
      `${PART_HEADINGS.waterLevel}\n${PART_FAILURE_LINES.waterLevel}`
    );

    const complete = serviceWith(bostonRoutes());
    const shown = renderObservedSection(
      await fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, complete, EMPTY_NDBC, NOW_FIX),
      TZ_EAST
    );
    expect(partBlock(shown, PART_HEADINGS.waterLevel).split('\n')[1]).toMatch(
      /^\*\*Station:\*\* Boston \(8443970\), /
    );
  });

  it('water temperature: the failure line; the same index complete shows the station', async () => {
    const dropped = serviceWith({ watertemp: withBadRow(WT_BODY), water_temperature: WT_LATEST_BODY });
    const failed = renderObservedSection(
      await fetchObservedWaterData(VIRGINIA_KEY.latitude, VIRGINIA_KEY.longitude, EMPTY_COOPS, EMPTY_NDBC, NOW, dropped),
      TZ_EAST
    );
    expect(partBlock(failed, WATER_TEMP_PART_HEADING)).toBe(`${WATER_TEMP_PART_HEADING}\n${WATER_TEMP_FAILURE_LINE}`);

    const complete = serviceWith({ watertemp: WT_BODY, water_temperature: WT_LATEST_BODY });
    const shown = renderObservedSection(
      await fetchObservedWaterData(VIRGINIA_KEY.latitude, VIRGINIA_KEY.longitude, EMPTY_COOPS, EMPTY_NDBC, NOW, complete),
      TZ_EAST
    );
    expect(partBlock(shown, WATER_TEMP_PART_HEADING).split('\n')[1]).toMatch(
      /^\*\*Station:\*\* Virginia Key \(8723214\), /
    );
  });
});

describe('no coverage line beside a dropped index (G8, G47 positive control)', () => {
  const cases: Array<{ name: string; routes: Routes; waterTemp: boolean; failureBlock: string }> = [
    {
      name: 'tide',
      routes: { tidepredictions: withBadRow(TIDE_BODY), waterlevels: WATER_BODY },
      waterTemp: false,
      failureBlock: `${PART_HEADINGS.tide}\n${PART_FAILURE_LINES.tide}`,
    },
    {
      name: 'water level',
      routes: { tidepredictions: TIDE_BODY, waterlevels: withBadRow(WATER_BODY) },
      waterTemp: false,
      failureBlock: `${PART_HEADINGS.waterLevel}\n${PART_FAILURE_LINES.waterLevel}`,
    },
    {
      name: 'water temperature',
      routes: { tidepredictions: TIDE_BODY, waterlevels: WATER_BODY, watertemp: withBadRow(WT_BODY) },
      waterTemp: true,
      failureBlock: `${WATER_TEMP_PART_HEADING}\n${WATER_TEMP_FAILURE_LINE}`,
    },
  ];

  for (const c of cases) {
    it(`${c.name}: at an inland point the failure line, and the coverage line zero times`, async () => {
      const service = serviceWith(c.routes);
      const section = renderObservedSection(
        await fetchObservedWaterData(
          DENVER.latitude,
          DENVER.longitude,
          service,
          EMPTY_NDBC,
          NOW_FIX,
          c.waterTemp ? service : undefined
        ),
        'America/Denver'
      );
      expect(checkedSection(section).split('\n\n').slice(1)).toEqual([c.failureBlock]);
      expect(count(section, OBSERVED_COVERAGE_LINE)).toBe(0);
    });

    it(`${c.name}: the same indexes complete give the coverage line once`, async () => {
      const service = serviceWith({ tidepredictions: TIDE_BODY, waterlevels: WATER_BODY, watertemp: WT_BODY });
      const section = renderObservedSection(
        await fetchObservedWaterData(
          DENVER.latitude,
          DENVER.longitude,
          service,
          EMPTY_NDBC,
          NOW_FIX,
          c.waterTemp ? service : undefined
        ),
        'America/Denver'
      );
      expect(count(section, OBSERVED_COVERAGE_LINE)).toBe(1);
      expect(checkedSection(section).split('\n\n').slice(1)).toEqual([OBSERVED_COVERAGE_LINE]);
    });
  }
});

describe('a hand-built index with dropped: 1 fails each part', () => {
  const TIDE_INDEX: StationIndex = parseStationIndex(TIDE_BODY);
  const WATER_INDEX: StationIndex = parseStationIndex(WATER_BODY);
  const WT_INDEX: WaterTempStationIndex = parseWaterTempStationIndex(WT_BODY);
  const PREDICTIONS = classifyCoopsBody(PREDICTIONS_BODY) as CoopsDataOutcome;
  const WATER = classifyCoopsBody(WATER_LEVEL_BODY) as CoopsDataOutcome;

  function coopsWith(tide: StationIndex, water: StationIndex): ObservedCoopsSource {
    return {
      getTideStations: async () => tide,
      getWaterLevelStations: async () => water,
      getTidePredictions: async () => PREDICTIONS,
      getLatestWaterLevel: async () => WATER,
    };
  }
  function wtWith(index: WaterTempStationIndex): ObservedWaterTempSource {
    return {
      getWaterTempStations: async () => index,
      getLatestWaterTemperature: async () => ({
        kind: 'data',
        readings: [{ timeMs: Date.UTC(2026, 11, 7, 3, 36), celsius: 27.3, flags: '0,0,0' }],
      }),
    };
  }

  it('tide', async () => {
    const data = await fetchObservedWaterData(
      BOSTON.latitude, BOSTON.longitude, coopsWith({ ...TIDE_INDEX, dropped: 1 }, WATER_INDEX), EMPTY_NDBC, NOW_FIX
    );
    expect(data.tide).toEqual({ kind: 'failed' });
    expect(data.waterLevel.kind).toBe('shown');
  });

  it('water level', async () => {
    const data = await fetchObservedWaterData(
      BOSTON.latitude, BOSTON.longitude, coopsWith(TIDE_INDEX, { ...WATER_INDEX, dropped: 1 }), EMPTY_NDBC, NOW_FIX
    );
    expect(data.waterLevel).toEqual({ kind: 'failed' });
    expect(data.tide.kind).toBe('shown');
  });

  it('water temperature', async () => {
    const failed = await fetchObservedWaterData(
      VIRGINIA_KEY.latitude, VIRGINIA_KEY.longitude, EMPTY_COOPS, EMPTY_NDBC, NOW, wtWith({ ...WT_INDEX, dropped: 1 })
    );
    expect(failed.waterTemp).toEqual({ kind: 'failed' });
    const shown = await fetchObservedWaterData(
      VIRGINIA_KEY.latitude, VIRGINIA_KEY.longitude, EMPTY_COOPS, EMPTY_NDBC, NOW, wtWith(WT_INDEX)
    );
    expect(shown.waterTemp?.kind).toBe('shown');
  });
});

describe('an unusable newest reading refuses the older value (real service, end to end)', () => {
  function waterLevelBody(first: string, second: string): unknown {
    return {
      metadata: { id: '8443970', name: 'Boston', lat: '42.3539', lon: '-71.0503' },
      data: [
        { t: '2026-12-07 03:30', v: first, s: '0.082', f: '0,0,0,0', q: 'p' },
        { t: '2026-12-07 03:36', v: second, s: '0.082', f: '0,0,0,0', q: 'p' },
      ],
    };
  }
  function waterTempBody(first: string | null, second: string | null): unknown {
    return {
      metadata: { id: '8723214', name: 'Virginia Key', lat: '25.7314', lon: '-80.1618' },
      data: [
        { t: '2026-12-07 03:30', v: first, f: '0,0,0' },
        { t: '2026-12-07 03:36', v: second, f: '0,0,0' },
      ],
    };
  }
  async function waterLevelBlock(body: unknown): Promise<string> {
    const service = serviceWith({ ...bostonRoutes(), water_level: body });
    const section = renderObservedSection(
      await fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, service, EMPTY_NDBC, NOW),
      TZ_EAST
    );
    return partBlock(section, PART_HEADINGS.waterLevel);
  }
  async function waterTempBlock(body: unknown): Promise<string> {
    const service = serviceWith({ watertemp: WT_BODY, water_temperature: body });
    const section = renderObservedSection(
      await fetchObservedWaterData(VIRGINIA_KEY.latitude, VIRGINIA_KEY.longitude, EMPTY_COOPS, EMPTY_NDBC, NOW, service),
      TZ_EAST
    );
    return partBlock(section, WATER_TEMP_PART_HEADING);
  }

  it('water level: 03:30 = 4.50 ft, 03:36 = no value → the no-recent-reading line naming Boston', async () => {
    expect(await waterLevelBlock(waterLevelBody('4.50', ''))).toBe(
      `${PART_HEADINGS.waterLevel}\nStation Boston (8443970) published no recent reading.`
    );
  });

  it('water level: 03:30 = no value, 03:36 = 4.50 ft → the value, observed 4 minutes ago', async () => {
    const lines = (await waterLevelBlock(waterLevelBody('', '4.50'))).split('\n');
    expect(lines[2]).toBe('**Water level:** 4.5 ft (1.37 m) above MLLW (preliminary, not quality-controlled)');
    expect(lines[3]).toMatch(/^\*\*Observed:\*\* .*\(4 minutes ago\)$/);
  });

  it('water temperature: 03:30 = 27.0 °C, 03:36 = null → the no-recent-reading line naming Virginia Key', async () => {
    expect(await waterTempBlock(waterTempBody('27.0', null))).toBe(
      `${WATER_TEMP_PART_HEADING}\nStation Virginia Key (8723214) published no recent reading.`
    );
  });

  it('water temperature: 03:30 = null, 03:36 = 27.3 °C → the value, observed 4 minutes ago', async () => {
    const lines = (await waterTempBlock(waterTempBody(null, '27.3'))).split('\n');
    expect(lines[2]).toMatch(/^\*\*Water temperature:\*\* .*27\.3°C/);
    expect(lines[3]).toMatch(/^\*\*Observed:\*\* .*\(4 minutes ago\)$/);
  });
});

describe('byte identity of a complete fixture-fed render (G10)', () => {
  it('Boston, every fixture: the section is pinned in full', async () => {
    const ndbc: ObservedNdbcSource = {
      getLatestObservations: async () => parseLatestObs(text('ndbc-latest-obs.txt')),
    };
    const section = renderObservedSection(
      await fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, serviceWith(bostonRoutes()), ndbc, NOW_FIX),
      TZ_EAST
    );
    // Not vacuous: the shown station lines and an observation time render.
    expect(count(section, '**Station:**')).toBe(3);
    expect(count(section, '**Observed:**')).toBe(2);
    expect(section).toBe(BOSTON_PIN);
  });
});

describe('the modelled tide list below a tide part failed by a dropped row (G229)', () => {
  const SERIES_START = NOW_FIX - HOUR / 2 - HOUR;
  function seaLevelBody(): OpenMeteoSeaLevelResponse {
    const time: string[] = [];
    const level: number[] = [];
    for (let i = 0; i < 56; i++) {
      time.push(new Date(SERIES_START + i * HOUR).toISOString().slice(0, 16));
      level.push(Number((0.5 * Math.cos((2 * Math.PI * i) / 12.42)).toFixed(3)));
    }
    return { current: { time: '2026-11-29T05:15', sea_surface_temperature: 9.1 }, hourly: { time, sea_level_height_msl: level } };
  }
  const MODELLED_TIDE_HEADING = '### Modelled high and low tide';

  async function modelledBelow(routes: Routes): Promise<string> {
    const observed = fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, serviceWith(routes), EMPTY_NDBC, NOW_FIX);
    const pending = fetchModelledWaterData(
      BOSTON.latitude,
      BOSTON.longitude,
      { getSeaLevelAndTemperature: async () => seaLevelBody() },
      NOW_FIX
    );
    const report = await appendModelledSection('# Marine Conditions Report\n', pending, observed, TZ_EAST);
    const at = report.search(/^## 🌊 Modelled /m);
    if (at === -1) throw new Error(`no modelled section in:\n${report}`);
    return report.slice(at);
  }

  it('the tide index dropped a row: the modelled tide list renders', async () => {
    const modelled = await modelledBelow({ ...bostonRoutes(), tidepredictions: withBadRow(TIDE_BODY) });
    expect(modelled.split('\n')[0]).toBe('## 🌊 Modelled Tide and Sea Temperature');
    expect(count(modelled, MODELLED_TIDE_HEADING)).toBe(1);
  });

  it('the same index complete: the official list renders, so the modelled list is suppressed', async () => {
    const modelled = await modelledBelow(bostonRoutes());
    expect(modelled.split('\n')[0]).toBe('## 🌊 Modelled Sea Temperature');
    expect(count(modelled, MODELLED_TIDE_HEADING)).toBe(0);
    expect(count(modelled, '**Sea surface temperature (modelled):**')).toBe(1);
  });
});

/** The Boston render with every fixture, identical on `main` (checked against `b0121da1`). */
const BOSTON_PIN = [
  '## 🌊 Observed Water Levels, Tides and Buoys',
  '*Observed and preliminary data from NOAA CO-OPS and NDBC — not for navigation.*',
  '',
  '### Tide predictions',
  '**Station:** BOSTON (8443970), 0.9 km (0.6 mi) SE of this point',
  '**Datum:** MLLW (mean lower low water). High and low tides over the next 48 hours:',
  '- High: Nov 29, 2026, 2:26 AM EST, 9.6 ft (2.94 m)',
  '- Low: Nov 29, 2026, 8:23 AM EST, 0.5 ft (0.14 m)',
  '- High: Nov 29, 2026, 2:38 PM EST, 10.8 ft (3.29 m)',
  '- Low: Nov 29, 2026, 9:06 PM EST, -0.5 ft (-0.15 m)',
  '- High: Nov 30, 2026, 3:26 AM EST, 9.5 ft (2.90 m)',
  '- Low: Nov 30, 2026, 9:25 AM EST, 0.7 ft (0.22 m)',
  '- High: Nov 30, 2026, 3:41 PM EST, 10.3 ft (3.13 m)',
  '- Low: Nov 30, 2026, 10:06 PM EST, -0.1 ft (-0.02 m)',
  '',
  '### Water level now',
  '**Station:** Boston (8443970), 0.9 km (0.6 mi) SE of this point',
  '**Water level:** 7.8 ft (2.37 m) above MLLW (preliminary, not quality-controlled)',
  '**Observed:** Nov 29, 2026, 12:18 AM EST (12 minutes ago)',
  '',
  '### Buoy observation',
  '**Station:** NDBC station 44013, 33.6 km (20.9 mi) E of this point',
  '**Observed:** Nov 28, 2026, 11:40 PM EST (50 minutes ago)',
  '**Wind:** from WSW (250°), 15.6 knots (28.8 km/h), gusting 19.4 knots (36.0 km/h)',
  '**Water temperature:** 51.3°F (10.7°C)',
  '**Air temperature:** 49.3°F (9.6°C)',
  '**Sea-Level Pressure:** 1004.6 hPa (29.67 inHg)',
].join('\n');
