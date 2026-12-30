/**
 * The RCC ACIS step in the normals cascade: NCEI (keyed) → ACIS (keyless, US) →
 * Open-Meteo. ACIS is garnish: no station, no normal for the date, or a throw
 * renders the Open-Meteo section byte-for-byte, with one log line and no note.
 * The step is skipped when the tool budget could not cover both ACIS requests
 * and still leave the fallback a full attempt.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

// Only the budget block builds a real AcisService; its transport is this mock.
const { mockPost } = vi.hoisted(() => ({ mockPost: vi.fn() }));
vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      post: mockPost,
      defaults: { headers: { common: {} as Record<string, string> } },
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { renderNormalsSection, composeClimateSection } from '../../src/utils/normals.js';
import { getRecordsLine } from '../../src/utils/records.js';
import { NceiTokenRejectedError } from '../../src/services/ncei.js';
import { AcisService } from '../../src/services/acis.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import {
  parseNormalsStationList,
  parseNormalsTable,
  type AcisNormalsCandidate,
  type AcisNormalsTable
} from '../../src/utils/acisNormals.js';
import {
  runWithToolBudget,
  remainingToolBudgetMs,
  MIN_RETRY_ATTEMPT_MS
} from '../../src/utils/toolBudget.js';
import { ACIS_NORMALS_REQUEST_TIMEOUT_MS } from '../../src/utils/acisNormals.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { DailyRecords } from '../../src/types/acis.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const STATIONS_BODY = fixture('acis-multistn-boulder-normals.json');
const TABLE_BODY = fixture('acis-stndata-boulder-normals-2024.json');
const STATIONS = parseNormalsStationList(STATIONS_BODY);
const TABLE = parseNormalsTable(TABLE_BODY);

/** Beside the BOULDER COOP station (050848), about 2.5 km away. */
const BOULDER = { latitude: 40.015, longitude: -105.27 };
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const DEC = 12;
const DAY = 4;

const OM_NORMALS = { tempHigh: 44, tempLow: 18, precipitation: 0.05, source: 'Open-Meteo', month: DEC, day: DAY };

/** Today's Open-Meteo section for OM_NORMALS, imperial, no departures. */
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

const ACIS_SECTION_METRIC =
  '\n## 📊 Climate Context\n\n' +
  '**Normal High:** 9°C\n' +
  '**Normal Low:** -6°C\n' +
  '**Normal Precipitation:** 0.5 mm (for one day)\n' +
  '\n*Climate normals based on 1991-2020 data*\n' +
  '\n*Source: NCEI 1991-2020 station normals via RCC ACIS*\n' +
  '\n**Normals station:** BOULDER — 2.5 km away, elevation 1673m\n';

function omFake() {
  return { getClimateNormals: vi.fn(() => Promise.resolve(OM_NORMALS)) };
}
function nceiFake(impl: () => Promise<unknown>, available = true) {
  return { isAvailable: () => available, getClimateNormals: vi.fn(impl) };
}
function acisFake(
  opts: {
    stations?: () => Promise<AcisNormalsCandidate[]>;
    table?: () => Promise<AcisNormalsTable>;
  } = {}
) {
  return {
    findNormalsStations: vi.fn(opts.stations ?? (() => Promise.resolve(STATIONS))),
    getNormalsTable: vi.fn(opts.table ?? (() => Promise.resolve(TABLE)))
  };
}

async function render(
  om: ReturnType<typeof omFake>,
  ncei: unknown,
  acis: unknown,
  pt: { latitude: number; longitude: number } = BOULDER,
  prefs: UnitPreferences = IMPERIAL_PREFERENCES
): Promise<string> {
  return renderNormalsSection(
    om as unknown as OpenMeteoService,
    ncei as NCEIService | undefined,
    pt.latitude, pt.longitude, DEC, DAY, {}, prefs,
    acis as AcisService | undefined
  );
}

let spies: Record<'info' | 'warn' | 'debug', { mock: { calls: unknown[][] } }>;
beforeEach(() => {
  spies = {
    info: vi.spyOn(logger, 'info').mockImplementation(() => {}),
    warn: vi.spyOn(logger, 'warn').mockImplementation(() => {}),
    debug: vi.spyOn(logger, 'debug').mockImplementation(() => {}),
  };
  vi.spyOn(logger, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const messages = (level: 'info' | 'warn'): unknown[] => spies[level].mock.calls.map(c => c[0]);
const omReason = (): unknown =>
  (spies.info.mock.calls.find(c => c[0] === 'Using Open-Meteo for climate normals')?.[1] as
    { reason?: unknown } | undefined)?.reason;

describe('ACIS after NCEI', () => {
  it('a tokened NCEI success never calls ACIS', async () => {
    const acis = acisFake();
    const om = omFake();
    const text = await render(om, nceiFake(() => Promise.resolve({ ...OM_NORMALS, source: 'NCEI' })), acis);
    expect(text).toContain('*Source: NCEI 1981-2010 station normals*\n');
    expect(acis.findNormalsStations).toHaveBeenCalledTimes(0);
    expect(acis.getNormalsTable).toHaveBeenCalledTimes(0);
    expect(om.getClimateNormals).toHaveBeenCalledTimes(0);
  });

  it('a rejected token, then ACIS answers: the ACIS section and the RCC ACIS note', async () => {
    const om = omFake();
    const text = await render(om, nceiFake(() => Promise.reject(new NceiTokenRejectedError())), acisFake());
    expect(text).toBe(
      `${ACIS_SECTION_IMPERIAL}\n*Note: NCEI_API_TOKEN was rejected; these are RCC ACIS station normals.*\n`
    );
    expect(om.getClimateNormals).not.toHaveBeenCalled();
  });

  it('an ordinary NCEI failure falls to ACIS, with no note', async () => {
    const text = await render(omFake(), nceiFake(() => Promise.reject(new Error('down'))), acisFake());
    expect(text).toBe(ACIS_SECTION_IMPERIAL);
  });
});

describe('ACIS answers (no token)', () => {
  it('renders 48 / 22 / 0.02 with the source and station lines, imperial', async () => {
    const om = omFake();
    const acis = acisFake();
    const text = await render(om, undefined, acis);
    expect(text).toBe(ACIS_SECTION_IMPERIAL);
    expect(acis.findNormalsStations).toHaveBeenCalledWith(BOULDER.latitude, BOULDER.longitude);
    expect(acis.getNormalsTable).toHaveBeenCalledWith('050848 2');
    expect(om.getClimateNormals).not.toHaveBeenCalled();
    expect(messages('info')).toContain('Using RCC ACIS station climate normals');
    expect(messages('warn')).toEqual([]);
  });

  it('renders the same section in metric', async () => {
    const text = await render(omFake(), undefined, acisFake(), BOULDER, METRIC_PREFERENCES);
    expect(text).toBe(ACIS_SECTION_METRIC);
  });

  it('a slot with no precipitation normal renders high and low and no precipitation line', async () => {
    const table: AcisNormalsTable = {
      slots: { ...TABLE.slots, '12-04': { tempHigh: 48, tempLow: 22, precipitation: null } }
    };
    const text = await render(omFake(), undefined, acisFake({ table: () => Promise.resolve(table) }));
    expect(text).toBe(ACIS_SECTION_IMPERIAL.replace('**Normal Precipitation:** 0.02 in (for one day)\n', ''));
    expect(text).not.toContain('Normal Precipitation');
  });

  it('departures compare against the station normal', async () => {
    const text = await renderNormalsSection(
      omFake() as unknown as OpenMeteoService, undefined,
      BOULDER.latitude, BOULDER.longitude, DEC, DAY, { high: 55, low: 20 }, IMPERIAL_PREFERENCES,
      acisFake() as unknown as AcisService
    );
    expect(text).toContain('**High Departure:** +7°F (warmer than normal)\n');
    expect(text).toContain('**Low Departure:** -2°F (cooler than normal)\n');
  });
});

describe('ACIS falls through to Open-Meteo byte-for-byte, no note', () => {
  const cases: Array<{ name: string; acis: () => ReturnType<typeof acisFake>; level: 'info' | 'warn'; message: string }> = [
    {
      name: 'no station within the radius',
      acis: () => acisFake({ stations: () => Promise.resolve([]) }),
      level: 'info',
      message: 'No ACIS normals station within the radius; using Open-Meteo'
    },
    {
      name: 'a null slot for the date',
      acis: () => acisFake({ table: () => Promise.resolve({ slots: { ...TABLE.slots, '12-04': null } }) }),
      level: 'info',
      message: 'ACIS normals station has no normal for this date; using Open-Meteo'
    },
    {
      name: 'an ACIS throw',
      acis: () => acisFake({ table: () => Promise.reject(new Error('ACIS request timed out')) }),
      level: 'warn',
      message: 'ACIS climate normals failed, falling back to Open-Meteo'
    }
  ];

  for (const c of cases) {
    it(c.name, async () => {
      const baseline = await render(omFake(), undefined, undefined);
      spies.info.mock.calls.length = 0;
      spies.warn.mock.calls.length = 0;

      const om = omFake();
      const text = await render(om, undefined, c.acis());
      expect(text).toBe(baseline);
      expect(text).toBe(OM_SECTION);
      expect(text).not.toContain('Note');
      expect(om.getClimateNormals).toHaveBeenCalledTimes(1);
      expect(messages(c.level).filter(m => m === c.message)).toHaveLength(1);
      // Exactly one ACIS line, at the chosen level; nothing at the other.
      const other = c.level === 'info' ? 'warn' : 'info';
      expect(messages(other).filter(m => typeof m === 'string' && m.includes('ACIS'))).toEqual([]);
      if (c.level === 'info') expect(messages('warn')).toEqual([]);
      expect(omReason()).toBe('ACIS fallback');
    });
  }

  it('the warn carries the error class only, and coordinates at 2 dp', async () => {
    await render(omFake(), undefined, acisFake({ stations: () => Promise.reject(new Error('secret upstream text')) }));
    const call = spies.warn.mock.calls.find(c => c[0] === 'ACIS climate normals failed, falling back to Open-Meteo');
    expect(call).toBeDefined();
    const json = JSON.stringify(call);
    expect(json).not.toContain('secret upstream text');
    expect(json).not.toContain('40.015');
    expect(json).not.toContain('BOULDER');
  });
});

describe('ACIS is not consulted', () => {
  it('at a non-US point', async () => {
    const acis = acisFake();
    const text = await render(omFake(), undefined, acis, LONDON);
    expect(acis.findNormalsStations).not.toHaveBeenCalled();
    expect(text).toBe(await render(omFake(), undefined, undefined, LONDON));
    expect(omReason()).toBe('Location outside US');
  });

  it('when the service is omitted: today\'s output and reason', async () => {
    const text = await render(omFake(), undefined, undefined);
    expect(text).toBe(OM_SECTION);
    expect(omReason()).toBe('NCEI token not configured');
    expect(messages('info').some(m => typeof m === 'string' && m.includes('ACIS'))).toBe(false);
  });
});

// --- the tool budget ----------------------------------------------------------

// The admission threshold is 20,000 ms: two ACIS requests at 5 s, one 5 s attempt for the
// Open-Meteo fallback, one for the records request. Boundary rows use literals (G160).

describe('the ACIS step under the tool budget', () => {
  it('is skipped when the remainder is exactly the minimum', async () => {
    const acis = acisFake();
    const om = omFake();
    const text = await runWithToolBudget(20_000, () => render(om, undefined, acis), { now: () => 1_000 });
    expect(acis.findNormalsStations).not.toHaveBeenCalled();
    expect(text).toBe(OM_SECTION);
    expect(messages('info')).toContain('Skipping ACIS climate normals; too little tool budget left');
    expect(omReason()).toBe('NCEI token not configured');
  });

  it('runs when the remainder is one millisecond above the minimum', async () => {
    const acis = acisFake();
    const text = await runWithToolBudget(20_001, () => render(omFake(), undefined, acis), { now: () => 1_000 });
    expect(acis.findNormalsStations).toHaveBeenCalledTimes(1);
    expect(text).toBe(ACIS_SECTION_IMPERIAL);
  });

  it('runs outside a tool budget', async () => {
    const acis = acisFake();
    await render(omFake(), undefined, acis);
    expect(acis.findNormalsStations).toHaveBeenCalledTimes(1);
  });

  describe('a slow cold ACIS leg (real AcisService, real sharedPull)', () => {
    const savedEnabled = CacheConfig.enabled;
    beforeEach(() => {
      (CacheConfig as { enabled: boolean }).enabled = true;
      mockPost.mockReset();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      // The records station below ends 2026-12-03: pin the clock so it stays open (G67).
      vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
    });
    afterEach(() => {
      (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    });

    it('leaves Open-Meteo a full attempt, and the records line still renders', async () => {
      // MultiStnData answers just inside its cap; StnData hits the cap.
      mockPost.mockImplementation((url: string) => new Promise((resolve, reject) => {
        if (url === '/MultiStnData') {
          setTimeout(() => resolve({ data: STATIONS_BODY }), ACIS_NORMALS_REQUEST_TIMEOUT_MS);
        } else {
          setTimeout(() => reject(Object.assign(new Error(`timeout of ${ACIS_NORMALS_REQUEST_TIMEOUT_MS}ms exceeded`), { code: 'ECONNABORTED' })), ACIS_NORMALS_REQUEST_TIMEOUT_MS);
        }
      }));
      const service = new AcisService();
      const records: DailyRecords = {
        stationName: 'BOULDER',
        porStartYear: 1893,
        days: Array.from({ length: 366 }, () => ({ high: { value: 75, year: 1939 }, low: { value: -10, year: 1972 } }))
      };
      const findRecords = vi.spyOn(service, 'findRecordsStation')
        .mockResolvedValue({ id: '050848 2', name: 'BOULDER', porStartYear: 1893 });
      vi.spyOn(service, 'getDailyRecords').mockResolvedValue(records);

      const start = Date.now();
      let omStartedAt: number | undefined;
      let omRemaining: number | undefined;
      const om = {
        getClimateNormals: vi.fn(() => {
          omStartedAt = Date.now() - start;
          omRemaining = remainingToolBudgetMs();
          return Promise.resolve(OM_NORMALS);
        })
      };

      // The handler's order: the normals section, then the records line.
      const pending = runWithToolBudget(20_001, async () => {
        const section = await render(om, undefined, service);
        const recordsLine = await getRecordsLine(service, BOULDER.latitude, BOULDER.longitude, DEC, DAY);
        return composeClimateSection(section, recordsLine);
      }, { now: () => Date.now() });
      await vi.advanceTimersByTimeAsync(2 * ACIS_NORMALS_REQUEST_TIMEOUT_MS + 1_000);
      const text = await pending;

      expect(mockPost.mock.calls.map(c => c[0])).toEqual(['/MultiStnData', '/StnData']);
      expect(om.getClimateNormals).toHaveBeenCalledTimes(1);
      expect(omStartedAt).toBe(2 * ACIS_NORMALS_REQUEST_TIMEOUT_MS);
      expect(omRemaining).toBeGreaterThan(MIN_RETRY_ATTEMPT_MS);
      expect(findRecords).toHaveBeenCalledTimes(1);
      expect(text).toBe(
        `${OM_SECTION}\n**Records for Dec 4:** High 75°F (1939) · Low -10°F (1972) — records since 1893\n\n` +
        '**Records station:** BOULDER\n\n' +
        'Records: NOAA Regional Climate Centers (ACIS)\n'
      );
      expect(messages('warn')).toContain('ACIS climate normals failed, falling back to Open-Meteo');
    });

    // B1 / G220 at the transport: every request goes through the real AcisService (axios
    // mocked), the real sharedPull and the real budget. The normals POSTs hang to the timeout
    // their own config carries; Open-Meteo takes its whole 5 s attempt. The records StnMeta and
    // StnData POSTs must then still start with at least 5 s of the tool budget left.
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

    interface Sent { kind: string; at: number; remaining: number | undefined; config: unknown }

    /**
     * The handler's order under one tool budget. Each normals POST takes the whole timeout its
     * own config carries: the station list answers at that instant, the table never answers and
     * rejects at it. Open-Meteo takes its whole 5 s attempt. The records POSTs answer at once.
     */
    async function runCascade(budgetMs: number): Promise<{ text: string; sent: Sent[]; omAt: number | undefined }> {
      const start = Date.now();
      const sent: Sent[] = [];
      mockPost.mockImplementation((url: string, body: { sdate?: string }, config?: { timeout?: number }) => {
        const kind = url === '/StnData' ? (body.sdate === 'por' ? 'records-table' : 'normals-table') : url;
        sent.push({ kind, at: Date.now() - start, remaining: remainingToolBudgetMs(), config });
        if (kind === '/StnMeta') return Promise.resolve({ data: RECORDS_STNMETA_BODY });
        if (kind === 'records-table') return Promise.resolve({ data: RECORDS_STNDATA_BODY });
        const cap = config?.timeout ?? 30_000;
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            if (kind === '/MultiStnData') {
              resolve({ data: STATIONS_BODY });
            } else {
              reject(Object.assign(new Error(`timeout of ${cap}ms exceeded`), { code: 'ECONNABORTED' }));
            }
          }, cap);
        });
      });
      const service = new AcisService();
      let omAt: number | undefined;
      const om = {
        getClimateNormals: vi.fn(() => {
          omAt = Date.now() - start;
          return new Promise(resolve => setTimeout(() => resolve(OM_NORMALS), 5_000));
        })
      };
      const pending = runWithToolBudget(budgetMs, async () => {
        const section = await render(om as unknown as ReturnType<typeof omFake>, undefined, service);
        const recordsLine = await getRecordsLine(service, BOULDER.latitude, BOULDER.longitude, DEC, DAY);
        return composeClimateSection(section, recordsLine);
      }, { now: () => Date.now() });
      await vi.advanceTimersByTimeAsync(30_000);
      return { text: await pending, sent, omAt };
    }

    it('admitted at 20,001 ms: both normals POSTs hang to 5 s, and the records POSTs start with 5 s left', async () => {
      const { text, sent, omAt } = await runCascade(20_001);

      expect(sent.map(r => [r.kind, r.at])).toEqual([
        ['/MultiStnData', 0],
        ['normals-table', 5_000],
        ['/StnMeta', 15_000],
        ['records-table', 15_000]
      ]);
      expect(sent[0]!.config).toEqual({ timeout: 5_000 });
      expect(sent[1]!.config).toEqual({ timeout: 5_000 });
      expect(omAt).toBe(10_000);
      for (const r of sent.slice(2)) {
        expect(r.remaining).toBeGreaterThanOrEqual(5_000);
        // The records requests keep the client's own timeout: no per-request override.
        expect(r.config).toBeUndefined();
      }
      expect(text).toBe(`${OM_SECTION}${RECORDS_TEXT}`);
    });

    // Under the old 15 s threshold these budgets admitted ACIS, and the records POSTs started
    // with 2 s and 5 s left after two hung normals POSTs and a 5 s Open-Meteo attempt.
    for (const budgetMs of [17_000, 20_000]) {
      it(`skipped at ${budgetMs} ms: no normals POST, and the records POSTs start with 5 s left`, async () => {
        const { text, sent, omAt } = await runCascade(budgetMs);
        expect(sent.map(r => r.kind)).toEqual(['/StnMeta', 'records-table']);
        expect(omAt).toBe(0);
        for (const r of sent) {
          expect(r.at).toBe(5_000);
          expect(r.remaining).toBeGreaterThanOrEqual(5_000);
          expect(r.config).toBeUndefined();
        }
        expect(text).toBe(`${OM_SECTION}${RECORDS_TEXT}`);
      });
    }
  });
});
