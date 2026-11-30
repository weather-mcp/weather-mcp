/**
 * The drought-line resolver (`src/handlers/droughtMonitorLine.ts`): the
 * pre-filter, the Census county gate, and the garnish failure posture (never
 * rejects, exactly one warn per failure, none for a failure the service already
 * logged). A plain fake stands in for `UsdmService` at the resolver's seam.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDroughtLine } from '../../src/handlers/droughtMonitorLine.js';
import type { UsdmService } from '../../src/services/usdm.js';
import type { UsdmCountyRow } from '../../src/types/usdm.js';
import { parseUsdmCountyRows } from '../../src/utils/droughtMonitor.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

const CHICAGO = { latitude: 41.8781, longitude: -87.6298 };
const ATHENS = { latitude: 37.9838, longitude: 23.7275 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };

/** Two days after the fixture's newest map (2026-11-24). */
const NOW = Date.UTC(2026, 10, 26);

const COOK_ROWS: UsdmCountyRow[] = parseUsdmCountyRows(
  readFileSync(join(__dirname, '..', 'fixtures', 'usdm-county-17031.json'), 'utf8')
);

const COOK_LINE =
  '\u{1F3DC}️ **Drought (US Drought Monitor, map of 2026-11-24):** Cook County, IL — 44% of the county in D1 Moderate Drought, 98% at least abnormally dry (D0). Drought area (D1–D4) up from 0% four weeks earlier.';

interface FakeUsdm {
  getCountyFips: MockInstance<(latitude: number, longitude: number) => Promise<string | null>>;
  getCountyRows: MockInstance<(fips: string, nowMs: number) => Promise<UsdmCountyRow[]>>;
}

function fakeUsdm(
  fips: () => Promise<string | null>,
  rows: () => Promise<UsdmCountyRow[]>
): FakeUsdm {
  return {
    getCountyFips: vi.fn<(latitude: number, longitude: number) => Promise<string | null>>(fips),
    getCountyRows: vi.fn<(fips: string, nowMs: number) => Promise<UsdmCountyRow[]>>(rows),
  };
}

function resolve(
  usdm: FakeUsdm,
  point: { latitude: number; longitude: number },
  countryCode: string | undefined,
  nowMs: number
): Promise<string> {
  return resolveDroughtLine(usdm as unknown as UsdmService, point.latitude, point.longitude, countryCode, nowMs);
}

/** Every logger argument of every test, for the privacy sweep. */
const loggedArgs: unknown[] = [];

describe('resolveDroughtLine', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(logger, 'warn');
    for (const level of ['debug', 'info', 'error'] as const) {
      vi.spyOn(logger, level);
    }
  });

  afterEach(() => {
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      const spy = logger[level] as unknown as MockInstance;
      loggedArgs.push(...spy.mock.calls);
    }
    vi.restoreAllMocks();
  });

  it('returns the whole Cook County line for a US county', async () => {
    const usdm = fakeUsdm(async () => '17031', async () => COOK_ROWS);
    expect(await resolve(usdm, CHICAGO, undefined, NOW)).toBe(COOK_LINE);
    expect(usdm.getCountyFips).toHaveBeenCalledWith(CHICAGO.latitude, CHICAGO.longitude);
    expect(usdm.getCountyRows).toHaveBeenCalledWith('17031', NOW);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('makes no request for a point outside every NWS candidate area (Athens)', async () => {
    const usdm = fakeUsdm(async () => '17031', async () => COOK_ROWS);
    expect(await resolve(usdm, ATHENS, undefined, NOW)).toBe('');
    expect(usdm.getCountyFips).not.toHaveBeenCalled();
    expect(usdm.getCountyRows).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('makes no request for a known non-US country code, even inside the box', async () => {
    const usdm = fakeUsdm(async () => '17031', async () => COOK_ROWS);
    expect(await resolve(usdm, TORONTO, 'ca', NOW)).toBe('');
    expect(await resolve(usdm, CHICAGO, 'CA', NOW)).toBe('');
    expect(usdm.getCountyFips).not.toHaveBeenCalled();
    expect(usdm.getCountyRows).not.toHaveBeenCalled();
  });

  it('a us country code still asks the Census', async () => {
    const usdm = fakeUsdm(async () => '17031', async () => COOK_ROWS);
    expect(await resolve(usdm, CHICAGO, 'us', NOW)).toBe(COOK_LINE);
    expect(usdm.getCountyFips).toHaveBeenCalledTimes(1);
  });

  it('Toronto: the Census answers no county, so no line and no statistics request', async () => {
    const usdm = fakeUsdm(async () => null, async () => COOK_ROWS);
    expect(await resolve(usdm, TORONTO, undefined, NOW)).toBe('');
    expect(usdm.getCountyFips).toHaveBeenCalledTimes(1);
    expect(usdm.getCountyRows).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('an empty USDM answer (a county USDM does not publish) gives no line and no warn', async () => {
    const usdm = fakeUsdm(async () => '78030', async () => []);
    expect(await resolve(usdm, CHICAGO, undefined, NOW)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a stale map (newest more than 14 days old) gives no line and exactly one warn', async () => {
    const usdm = fakeUsdm(async () => '17031', async () => COOK_ROWS);
    const fifteenDaysAfterMap = Date.UTC(2026, 11, 9);
    expect(await resolve(usdm, CHICAGO, undefined, fifteenDaysAfterMap)).toBe('');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('US Drought Monitor map is stale; omitting the drought line', {
      service: 'USDM',
      stage: 'stale',
      errorType: 'stale',
    });
  });

  describe('each failure gives no line and exactly one warn', () => {
    it('an unlogged county-lookup failure warns once, as Census / county', async () => {
      const usdm = fakeUsdm(async () => { throw new Error('Census county lookup answer was not valid'); }, async () => COOK_ROWS);
      await expect(resolve(usdm, CHICAGO, undefined, NOW)).resolves.toBe('');
      expect(usdm.getCountyRows).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith('US Drought Monitor lookup failed; omitting the drought line', {
        service: 'Census',
        stage: 'county',
        errorType: 'Error',
        securityEvent: true,
      });
    });

    it('an unlogged statistics failure (a refused body, the row cap) warns once, as USDM / statistics', async () => {
      const usdm = fakeUsdm(async () => '17031', async () => { throw new TypeError('refused'); });
      await expect(resolve(usdm, CHICAGO, undefined, NOW)).resolves.toBe('');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith('US Drought Monitor lookup failed; omitting the drought line', {
        service: 'USDM',
        stage: 'statistics',
        errorType: 'TypeError',
        securityEvent: true,
      });
    });

    it('a row the summary refuses (categorical shape) warns once, as USDM / parse', async () => {
      const bad: UsdmCountyRow = { ...COOK_ROWS[0]!, d0: 10, d1: 20 };
      const usdm = fakeUsdm(async () => '17031', async () => [bad]);
      await expect(resolve(usdm, CHICAGO, undefined, NOW)).resolves.toBe('');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith('US Drought Monitor lookup failed; omitting the drought line', {
        service: 'USDM',
        stage: 'parse',
        errorType: 'Error',
        securityEvent: true,
      });
    });

    it('a failure the service already logged gives zero resolver warns (county)', async () => {
      const err = new Error('Unable to connect to Census county lookup');
      markLogged(err);
      const usdm = fakeUsdm(async () => { throw err; }, async () => COOK_ROWS);
      await expect(resolve(usdm, CHICAGO, undefined, NOW)).resolves.toBe('');
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('a failure the service already logged gives zero resolver warns (statistics)', async () => {
      const err = new Error('US Drought Monitor request timed out');
      markLogged(err);
      const usdm = fakeUsdm(async () => '17031', async () => { throw err; });
      await expect(resolve(usdm, CHICAGO, undefined, NOW)).resolves.toBe('');
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('a non-Error rejection still resolves to no line', async () => {
      const usdm = fakeUsdm(async () => { throw 'boom'; }, async () => COOK_ROWS);
      await expect(resolve(usdm, CHICAGO, undefined, NOW)).resolves.toBe('');
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]![1]).toMatchObject({ errorType: 'string' });
    });
  });
});

describe('resolveDroughtLine privacy', () => {
  it('no logger argument across this file carries the FIPS, a coordinate, a county, a state or a URL', () => {
    expect(loggedArgs.length).toBeGreaterThan(0);
    const text = JSON.stringify(loggedArgs);
    for (const needle of ['17031', '78030', '41.87', '-87.62', '43.65', '-79.38', 'Cook', '"IL"', 'http', 'unl.edu', 'census.gov']) {
      expect(text).not.toContain(needle);
    }
  });
});
