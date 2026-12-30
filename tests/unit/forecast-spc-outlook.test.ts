/**
 * The automatic SPC convective outlook line on `get_forecast` (T6 of
 * .devdocs/plan-nws-discussion-spc-outlook-impl.md; GD5, GD7).
 *
 * Drives the real `handleGetForecast` with plain fake services (the idiom of
 * tests/unit/forecast-discussion.test.ts): no HTTP, no mocked axios. The SPC seam
 * is a fake `spcService` whose `getDayOutlook` stub returns parsed day files, passed
 * as the 10th argument. Day 1 is the committed capture
 * `tests/fixtures/spc-day1-20260428-1300-cat.json`; days 2 and 3 are the same body
 * with its window moved by whole days, or the quiet-day placeholder
 * `tests/fixtures/spc-day1-20260201-1300-cat.json`.
 *
 * Clock (G67): frozen at NOW = 2026-04-28T14:00:00Z, one hour after the fixture's
 * `VALID_ISO` "2026-04-28T13:00:00+00:00" (window to `EXPIRE_ISO`
 * "2026-04-29T12:00:00+00:00"). The range filter reads `Date.now()`, so this file
 * pins it rather than trusting the capture date.
 *
 * Point picks (read off the 2026-04-28 rings; ENH/SLGT/TSTM picks are the ones
 * tests/unit/spc-outlook.test.ts established, MRGL re-checked here by hand and by
 * running `spcCategoryAt`):
 *   - MRGL only, (38.3, -90.0) near St Louis: MRGL's north edge
 *     (-92.81,38.21)->(-88.92,38.56) is at lat ~38.46 at lon -90; SLGT's highest
 *     vertex is lat 37.67. Zone America/Chicago.
 *   - SLGT only, (36.0, -95.0): north-west of ENH's edge
 *     (-98.2,33.28)->(-95.45,35.41)->(-94.44,36.52).
 *   - TSTM only, (25.5, -81.0): the Keys polygon (TSTM ring 3, lon -82.18..-79.78,
 *     lat 24.35..26.64); no MRGL ring reaches south of lat 28.28.
 *   - Outside every feature, (33.45, -112.07) Phoenix: west of TSTM ring 0
 *     (min lon -103.69), south of TSTM ring 1 (min lat 37.54), east of TSTM ring 2
 *     (max lon -118.42); inside SPC_DOMAIN_BOX, so the day files are fetched.
 *   - Honolulu (21.31, -157.86) and San Juan (18.47, -66.11): outside
 *     SPC_DOMAIN_BOX (lat 24-50, lon -126 to -66); no request.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { SpcService } from '../../src/services/spc.js';
import { parseSpcCategoricalOutlook, type SpcDayOutlook } from '../../src/utils/spcOutlook.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NwsTextProduct } from '../../src/types/noaa.js';
import type { OpenMeteoForecastResponse, OpenMeteoNowcastResponse } from '../../src/types/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

// ---------------------------------------------------------------------------
// Fixtures and clock
// ---------------------------------------------------------------------------

// The SPC day-1 body: each feature's window times are ISO strings the test shifts.
type SpcFixture = { features: Array<{ properties: Record<string, string> }> };

function fixture(name: string): SpcFixture {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8'));
}

/** 2026-04-28T14:00:00Z: one hour after the day-1 fixture's VALID_ISO 2026-04-28T13:00:00+00:00. */
const NOW = Date.UTC(2026, 3, 28, 14, 0);

const DAY_MS = 24 * 60 * 60 * 1000;

/** The 2026-04-28 day-1 body with every window moved by `shiftDays` whole days. */
function activeDay(shiftDays = 0): SpcDayOutlook {
  const body = fixture('spc-day1-20260428-1300-cat.json');
  for (const feature of body.features) {
    const p = feature.properties;
    for (const key of ['VALID_ISO', 'EXPIRE_ISO']) {
      p[key] = new Date(Date.parse(p[key]) + shiftDays * DAY_MS).toISOString();
    }
  }
  return parseSpcCategoricalOutlook(body);
}

/** The quiet-day placeholder: one DN 0 feature, empty GeometryCollection. */
function quietDay(): SpcDayOutlook {
  return parseSpcCategoricalOutlook(fixture('spc-day1-20260201-1300-cat.json'));
}

/** A day whose only containing feature is DN 4 with a label outside the table. */
function malformedDay(): SpcDayOutlook {
  return parseSpcCategoricalOutlook({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [[[-100, 30], [-85, 30], [-85, 40], [-100, 40], [-100, 30]]] },
        properties: {
          DN: 4,
          LABEL: 'XYZ',
          VALID_ISO: '2026-04-28T13:00:00+00:00',
          EXPIRE_ISO: '2026-04-29T12:00:00+00:00',
        },
      },
    ],
  });
}

const MRGL_ONLY = { latitude: 38.3, longitude: -90.0 };
const SLGT_ONLY = { latitude: 36.0, longitude: -95.0 };
const TSTM_ONLY = { latitude: 25.5, longitude: -81.0 };
const OUTSIDE = { latitude: 33.45, longitude: -112.07 };
const HONOLULU = { latitude: 21.31, longitude: -157.86 };
const SAN_JUAN = { latitude: 18.47, longitude: -66.11 };

const SPC_PREFIX = '⛈️ **SPC convective outlook:**';
const MRGL_LINE_PREFIX = `${SPC_PREFIX} Marginal Risk (level 1 of 5)`;
const SLGT_LINE_PREFIX = `${SPC_PREFIX} Slight Risk (level 2 of 5)`;
const SPC_WARN = 'SPC outlook lookup failed; omitting the line';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

type DayAnswer = SpcDayOutlook | Error;

function buildSpcFake(answers: { 1?: DayAnswer; 2?: DayAnswer; 3?: DayAnswer } = {}) {
  const all: Record<1 | 2 | 3, DayAnswer> = { 1: activeDay(0), 2: quietDay(), 3: quietDay(), ...answers };
  return {
    getDayOutlook: vi.fn((day: 1 | 2 | 3) => {
      const answer = all[day];
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    }),
  };
}

function buildOpenMeteoForecastResponse(): OpenMeteoForecastResponse {
  return {
    latitude: 38.3,
    longitude: -90.0,
    generationtime_ms: 0.1,
    utc_offset_seconds: -18000,
    timezone: 'America/Chicago',
    timezone_abbreviation: 'CDT',
    elevation: 150,
    daily: {
      time: ['2026-04-28', '2026-04-29', '2026-04-30'],
      temperature_2m_max: [78, 80, 75],
      temperature_2m_min: [60, 62, 58],
    },
  };
}

/** `from` is the local hour of the first stamp: 09:00 CDT = 14:00Z, the frozen clock. */
function buildNowcast(from = 9) {
  const stamp = (i: number): string => new Date(Date.UTC(2026, 3, 28, from, i * 15)).toISOString().slice(0, 16);
  const response: OpenMeteoNowcastResponse = {
    latitude: 38.3,
    longitude: -90.0,
    utc_offset_seconds: -18000,
    timezone: 'America/Chicago',
    timezone_abbreviation: 'GMT-5',
    minutely_15: {
      time: Array.from({ length: 8 }, (_, i) => stamp(i)),
      precipitation: [0, 0, 0.1, 0.2, 0.2, 0.1, 0, 0],
      precipitation_probability: [10, 10, 20, 30, 30, 20, 10, 10],
    },
  };
  return { status: 'covered' as const, model: 'gfs_hrrr', response };
}

function buildOpenMeteoFake() {
  return {
    getForecast: vi.fn().mockResolvedValue(buildOpenMeteoForecastResponse()),
    getNowcast: vi.fn().mockResolvedValue(buildNowcast()),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
}

const AFD: NwsTextProduct = {
  id: '0f9a1c2e-3b4d-4e5f-8a6b-7c8d9e0f1a2b',
  issuanceTime: '2026-04-28T11:00:00+00:00',
  productText: '\n000\nFXUS64 KTSA 281100\nAFDTSA\n\nArea Forecast Discussion\n\n.SHORT TERM...\nStorms.\n\n$$\n',
};

function buildNoaaFake() {
  return {
    getPointData: vi.fn().mockResolvedValue({
      properties: { gridId: 'TSA', gridX: 50, gridY: 60, cwa: 'TSA', timeZone: 'America/Chicago' },
    }),
    getLatestTextProduct: vi.fn().mockResolvedValue(AFD),
    getAlerts: vi.fn().mockRejectedValue(new Error('not exercised')),
  };
}

interface Fakes {
  noaa: ReturnType<typeof buildNoaaFake>;
  openMeteo: ReturnType<typeof buildOpenMeteoFake>;
}

function buildFakes(): Fakes {
  return { noaa: buildNoaaFake(), openMeteo: buildOpenMeteoFake() };
}

const LOCATION_STORE = {
  get: () => undefined,
  getAll: () => ({}),
} as unknown as LocationStore;

const NCEI = { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService;

/**
 * Every call forces `source: 'openmeteo'` unless the args say otherwise, so the
 * forecast body is the same fake for every point and the SPC line is the only
 * variable. `spc` omitted → a 9-argument call, exactly as the summary makes it.
 */
function callForecast(args: Record<string, unknown>, fakes: Fakes, spc?: ReturnType<typeof buildSpcFake>) {
  const fullArgs = { source: 'openmeteo', ...args };
  const fixed = [
    fullArgs,
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    LOCATION_STORE,
    {} as unknown as GeocodingService,
    NCEI,
    undefined, // acisService
    undefined, // criticalAlertBanner
    undefined, // metnoService
  ] as const;
  return spc === undefined
    ? handleGetForecast(...fixed)
    : handleGetForecast(...fixed, spc as unknown as SpcService);
}

function spcLines(text: string): string[] {
  return text.split('\n').filter(line => line.startsWith(SPC_PREFIX));
}

// ---------------------------------------------------------------------------

describe('handleGetForecast — the automatic SPC outlook line (T6)', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  function spcWarns(): unknown[][] {
    return warnSpy.mock.calls.filter(call => call[0] === SPC_WARN);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('renders at Marginal and above', () => {
    it('a point inside MRGL only renders the Marginal line', async () => {
      const spc = buildSpcFake();
      const text = textOf(await callForecast({ ...MRGL_ONLY }, buildFakes(), spc));

      const lines = spcLines(text);
      expect(lines).toHaveLength(1);
      expect(lines[0].startsWith(MRGL_LINE_PREFIX)).toBe(true);
      // The window in America/Chicago: 13:00Z = 8 AM CDT Tue, 12:00Z = 7 AM CDT Wed.
      expect(lines[0]).toBe(`${MRGL_LINE_PREFIX}, 8 AM Tue – 7 AM Wed CDT`);
      expect(spc.getDayOutlook).toHaveBeenCalledTimes(3);
      expect(spcWarns()).toHaveLength(0);
    });

    it('a point inside SLGT (and not ENH) renders the Slight line', async () => {
      const text = textOf(await callForecast({ ...SLGT_ONLY }, buildFakes(), buildSpcFake()));

      const lines = spcLines(text);
      expect(lines).toHaveLength(1);
      expect(lines[0].startsWith(SLGT_LINE_PREFIX)).toBe(true);
      expect(spcWarns()).toHaveLength(0);
    });
  });

  describe('renders nothing below Marginal or outside every area, with no warn', () => {
    it.each([
      ['TSTM only (the Keys)', TSTM_ONLY],
      ['outside every feature (Phoenix)', OUTSIDE],
    ])('%s', async (_label, point) => {
      const spc = buildSpcFake();
      const text = textOf(await callForecast({ ...point }, buildFakes(), spc));

      // Inside the domain box, so the files were read: the null is the lookup's answer.
      expect(spc.getDayOutlook).toHaveBeenCalledTimes(3);
      expect(text).not.toContain(SPC_PREFIX);
      expect(spcWarns()).toHaveLength(0);
    });
  });

  describe('a failed or malformed day: no line for it, one warn, forecast intact', () => {
    const cases: Array<[string, DayAnswer, string]> = [
      ['getDayOutlook rejects', new Error('SPC outlook is not available'), 'Error'],
      ['a DN 4 feature labelled XYZ contains the point', malformedDay(), 'SpcShapeError'],
    ];

    it.each(cases)('%s', async (_label, day1, errorType) => {
      const plain = textOf(await callForecast({ ...MRGL_ONLY }, buildFakes()));
      const text = textOf(await callForecast({ ...MRGL_ONLY }, buildFakes(), buildSpcFake({ 1: day1 })));

      expect(text).not.toContain(SPC_PREFIX);
      // The forecast still renders, unchanged.
      expect(text).toBe(plain);
      expect(text).toContain('## Tuesday, April 28\n**Temperature:** High 78°F / Low 60°F');

      const warns = spcWarns();
      expect(warns).toHaveLength(1);
      expect(warns[0][1]).toEqual({ service: 'SPC', day: 1, errorType, securityEvent: true });
      // No coordinate anywhere in the warn.
      const serialised = JSON.stringify(warns[0]);
      expect(serialised).not.toContain('38.3');
      expect(serialised).not.toContain('-90');
    });

    it('a failed day drops only that day; the next qualifying day still renders', async () => {
      // days 3 so day 2 (window moved +1 day) is in range; day 1 rejects.
      const spc = buildSpcFake({ 1: new Error('SPC outlook is not available'), 2: activeDay(1) });
      const text = textOf(await callForecast({ ...MRGL_ONLY, days: 3 }, buildFakes(), spc));

      const lines = spcLines(text);
      expect(lines).toEqual([`${MRGL_LINE_PREFIX}, 8 AM Wed – 7 AM Thu CDT`]);
      expect(spcWarns()).toHaveLength(1);
    });
  });

  describe('the requested range', () => {
    // Range end for days N is the start of 2026-04-28 in America/Chicago plus N days:
    // days 1 → 2026-04-29T05:00Z. Day 2 (moved +1) starts 04-29T13:00Z, day 3 (+2)
    // starts 04-30T13:00Z.
    function threeActive() {
      return buildSpcFake({ 1: activeDay(0), 2: activeDay(1), 3: activeDay(2) });
    }

    it('days: 1 renders day 1 only; days 2 and 3 lie outside it', async () => {
      const text = textOf(await callForecast({ ...MRGL_ONLY, days: 1 }, buildFakes(), threeActive()));

      expect(spcLines(text)).toEqual([`${MRGL_LINE_PREFIX}, 8 AM Tue – 7 AM Wed CDT`]);
    });

    it('days: 3 renders all three, in day order (the positive control)', async () => {
      const text = textOf(await callForecast({ ...MRGL_ONLY, days: 3 }, buildFakes(), threeActive()));

      expect(spcLines(text)).toEqual([
        `${MRGL_LINE_PREFIX}, 8 AM Tue – 7 AM Wed CDT`,
        `${MRGL_LINE_PREFIX}, 8 AM Wed – 7 AM Thu CDT`,
        `${MRGL_LINE_PREFIX}, 8 AM Thu – 7 AM Fri CDT`,
      ]);
    });

    it("granularity: 'minutely' sees day 1 only", async () => {
      const spc = threeActive();
      const text = textOf(
        await callForecast({ ...MRGL_ONLY, days: 3, granularity: 'minutely' }, buildFakes(), spc)
      );

      expect(spcLines(text)).toEqual([`${MRGL_LINE_PREFIX}, 8 AM Tue – 7 AM Wed CDT`]);
    });

    it("granularity: 'minutely' renders nothing when day 1 starts beyond now + 2 h", async () => {
      // 10:00Z: day 1 starts at 13:00Z, three hours out. The daily range would include it.
      vi.setSystemTime(Date.UTC(2026, 3, 28, 10, 0));

      const fakes = buildFakes();
      fakes.openMeteo.getNowcast.mockResolvedValue(buildNowcast(5));
      const minutely = textOf(
        await callForecast({ ...MRGL_ONLY, granularity: 'minutely' }, fakes, buildSpcFake())
      );
      const daily = textOf(await callForecast({ ...MRGL_ONLY, days: 1 }, buildFakes(), buildSpcFake()));

      expect(minutely).not.toContain(SPC_PREFIX);
      expect(spcLines(daily)).toHaveLength(1);
      expect(spcWarns()).toHaveLength(0);
    });

    it('an expired day never renders', async () => {
      vi.setSystemTime(Date.UTC(2026, 3, 29, 12, 0)); // exactly EXPIRE_ISO

      const text = textOf(await callForecast({ ...MRGL_ONLY }, buildFakes(), buildSpcFake()));

      expect(text).not.toContain(SPC_PREFIX);
    });
  });

  describe('outside the SPC domain box: no request', () => {
    it.each([
      ['Honolulu', HONOLULU],
      ['San Juan', SAN_JUAN],
    ])('%s', async (_label, point) => {
      const spc = buildSpcFake();
      const text = textOf(await callForecast({ ...point }, buildFakes(), spc));

      expect(spc.getDayOutlook).not.toHaveBeenCalled();
      expect(text).not.toContain(SPC_PREFIX);
      expect(spcWarns()).toHaveLength(0);
    });
  });

  describe('no spcService argument', () => {
    it('fetches nothing and renders byte-identical to an explicit undefined 10th argument', async () => {
      const protoSpy = vi.spyOn(SpcService.prototype, 'getDayOutlook');

      const nine = textOf(await callForecast({ ...MRGL_ONLY }, buildFakes()));
      const explicit = textOf(
        await handleGetForecast(
          { source: 'openmeteo', ...MRGL_ONLY },
          buildFakes().noaa as unknown as NOAAService,
          buildOpenMeteoFake() as unknown as OpenMeteoService,
          LOCATION_STORE,
          {} as unknown as GeocodingService,
          NCEI,
          undefined,
          undefined,
          undefined,
          undefined
        )
      );

      expect(explicit).toBe(nine);
      expect(nine).not.toContain(SPC_PREFIX);
      expect(protoSpy).not.toHaveBeenCalled();
      expect(spcWarns()).toHaveLength(0);
    });

    it('a quiet SPC day adds nothing: output equals the no-service output', async () => {
      const without = textOf(await callForecast({ ...MRGL_ONLY }, buildFakes()));
      const quiet = textOf(
        await callForecast({ ...MRGL_ONLY }, buildFakes(), buildSpcFake({ 1: quietDay() }))
      );

      expect(quiet).toBe(without);
    });
  });

  describe('placement', () => {
    it('sits after the forecast body and before ## Forecast discussion', async () => {
      const plain = textOf(await callForecast({ ...SLGT_ONLY, include_discussion: true }, buildFakes()));
      const text = textOf(
        await callForecast({ ...SLGT_ONLY, include_discussion: true }, buildFakes(), buildSpcFake())
      );

      const discussionAt = text.indexOf('## Forecast discussion');
      const spcAt = text.indexOf(SLGT_LINE_PREFIX);
      expect(discussionAt).toBeGreaterThan(0);
      expect(spcAt).toBeGreaterThan(0);
      expect(spcAt).toBeLessThan(discussionAt);

      // Everything before the line is the forecast body exactly as it renders
      // without SPC; the discussion section follows unchanged.
      const plainDiscussionAt = plain.indexOf('## Forecast discussion');
      const body = plain.slice(0, plainDiscussionAt).trimEnd();
      expect(body.length).toBeGreaterThan(0);
      expect(text.startsWith(body)).toBe(true);
      expect(text.slice(discussionAt)).toBe(plain.slice(plainDiscussionAt));
    });
  });
});
