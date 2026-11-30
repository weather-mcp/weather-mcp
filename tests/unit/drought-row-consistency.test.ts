/**
 * A USDM row whose `none` and `d0` shares contradict is refused (`none + d0` is
 * 100). Rows are built by a local builder whose `none` has no default, plus an
 * omit-the-key form, so an absent field is never confused with a present one.
 */

import { describe, it, expect, vi, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDroughtLine } from '../../src/handlers/droughtMonitorLine.js';
import type { UsdmService } from '../../src/services/usdm.js';
import type { UsdmCountyRow } from '../../src/types/usdm.js';
import {
  parseUsdmCountyRows,
  summarizeDrought,
  formatDroughtLine
} from '../../src/utils/droughtMonitor.js';
import { logger } from '../../src/utils/logger.js';

const SHAPE_ERROR = 'US Drought Monitor answer had an unexpected shape';
const NOW = Date.UTC(2026, 10, 26);
const CHICAGO = { latitude: 41.8781, longitude: -87.6298 };

/** `none` has no default: the caller states it, including `null`. */
function row(none: unknown, d0: number): Record<string, unknown> {
  return {
    mapDate: '2026-11-24T00:00:00',
    fips: '17031',
    county: 'Cook County',
    state: 'IL',
    none,
    d0,
    d1: 0,
    d2: 0,
    d3: 0,
    d4: 0
  };
}

/** The same row with the `none` key absent altogether. */
function rowWithoutNone(d0: number): Record<string, unknown> {
  const r = row(0, d0);
  delete r.none;
  return r;
}

function body(...rows: unknown[]): string {
  return JSON.stringify(rows);
}

const GOOD = row(40, 60);

describe('USDM none/d0 row consistency', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. refuses a contradictory row, and one bad row among five good ones refuses the answer', () => {
    expect(() => parseUsdmCountyRows(body(row(100, 60)))).toThrow(SHAPE_ERROR);
    const five = [GOOD, GOOD, row(100, 60), GOOD, GOOD];
    expect(() => parseUsdmCountyRows(body(...five))).toThrow(SHAPE_ERROR);
  });

  it('2. accepts complementary rows, an omitted key and null', () => {
    expect(() => parseUsdmCountyRows(body(row(40, 60)))).not.toThrow();
    expect(() => parseUsdmCountyRows(body(row(93.33, 6.67)))).not.toThrow();
    expect(() => parseUsdmCountyRows(body(row(0, 100)))).not.toThrow();
    expect(() => parseUsdmCountyRows(body(rowWithoutNone(60)))).not.toThrow();
    expect(() => parseUsdmCountyRows(body(row(null, 60)))).not.toThrow();
  });

  it('3. boundary: half a point is rounding, more is a contradiction (literals)', () => {
    expect(() => parseUsdmCountyRows(body(row(40.5, 60)))).not.toThrow();
    expect(() => parseUsdmCountyRows(body(row(39.5, 60)))).not.toThrow();
    expect(() => parseUsdmCountyRows(body(row(40.51, 60)))).toThrow(SHAPE_ERROR);
    expect(() => parseUsdmCountyRows(body(row(39.49, 60)))).toThrow(SHAPE_ERROR);
  });

  it('4. a present but malformed none is a bad row, not an absent one', () => {
    expect(() => parseUsdmCountyRows(body(row('40', 60)))).toThrow(SHAPE_ERROR);
    expect(() => parseUsdmCountyRows(body(row(-1, 60)))).toThrow(SHAPE_ERROR);
    expect(() => parseUsdmCountyRows(body(row(101, 60)))).toThrow(SHAPE_ERROR);
  });

  it('5. summarizeDrought refuses a contradictory row with the same fixed error', () => {
    expect(() => summarizeDrought([row(100, 60) as UsdmCountyRow], NOW)).toThrow(SHAPE_ERROR);
  });

  describe('6. the render site honours the refusal', () => {
    function fake(rows: () => Promise<UsdmCountyRow[]>): UsdmService {
      return {
        getCountyFips: vi.fn(async () => '17031'),
        getCountyRows: vi.fn(rows)
      } as unknown as UsdmService;
    }

    it('returns an empty line and warns once with stage statistics', async () => {
      const warn: MockInstance<typeof logger.warn> = vi.spyOn(logger, 'warn');
      const usdm = fake(async () => parseUsdmCountyRows(body(row(100, 60))));
      expect(await resolveDroughtLine(usdm, CHICAGO.latitude, CHICAGO.longitude, undefined, NOW)).toBe('');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![1]).toMatchObject({ stage: 'statistics' });
    });

    it('returns the full line for the same body with none corrected', async () => {
      const warn = vi.spyOn(logger, 'warn');
      const usdm = fake(async () => parseUsdmCountyRows(body(row(40, 60))));
      const line = await resolveDroughtLine(usdm, CHICAGO.latitude, CHICAGO.longitude, undefined, NOW);
      expect(line).toContain('Cook County, IL — 60% of the county abnormally dry (D0), none in drought.');
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('7. the Cook fixture still parses and renders its existing line', () => {
    const rows = parseUsdmCountyRows(
      readFileSync(join(__dirname, '..', 'fixtures', 'usdm-county-17031.json'), 'utf8')
    );
    const summary = summarizeDrought(rows, NOW);
    expect(summary).not.toBeNull();
    expect(summary).not.toBe('stale');
    expect(formatDroughtLine(summary as Exclude<typeof summary, null | 'stale'>)).toBe(
      '\u{1F3DC}️ **Drought (US Drought Monitor, map of 2026-11-24):** Cook County, IL — 44% of the county in D1 Moderate Drought, 98% at least abnormally dry (D0). Drought area (D1–D4) up from 0% four weeks earlier.'
    );
  });
});
