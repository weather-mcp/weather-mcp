/**
 * Live smoke tests for the aviation endpoints of `AviationWeatherService`
 * (stationinfo, taf, sigmet, gairmet, pirep), run by `npm run test:live` only.
 *
 * Each test calls the real service class, so the service's own URL templates, headers and
 * parsing are what is probed (G178). A test skips (with a note) only when
 * `isAviationWeatherTransportFailure` classifies the error: a `ServiceUnavailableError` that
 * carries a known cause (timeouts, failed connections, 502/503/504) or the fixed 429 text. A
 * `ServiceUnavailableError` with no known cause is rethrown. Anything else is rethrown, so a contract
 * regression is never read as a network flake (G9). Every `expect` sits after the try/catch.
 *
 * A G-AIRMET forecast hour that answers with an empty body is an upstream gap for that hour and is
 * skipped with a note; the SIGMET feed is not, and still fails on an empty answer. A G-AIRMET
 * feed that answers all three hours with an empty body is not a gap but a dead feed: the test after
 * the hour loop fails then, because the SIGMET clock checks read a different endpoint. Each G-AIRMET
 * hour that answers with rows must name a cycle (`validTime - forecastHour`) no older than 9 h and no
 * more than 1 h ahead (G72: a frozen feed passes every shape check).
 *
 * Read the result with `--reporter=verbose --silent=false` (G175); a plain run hides the logged
 * empty-upstream lines.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { ApiError } from '../../src/errors/ApiError.js';
import { AviationWeatherService, EMPTY_FEED_RESPONSE } from '../../src/services/aviationWeather.js';
import { gairmetCycleIsCurrent, newestGAirmetCycleMs } from '../helpers/gairmetCycle.js';
import { isAviationWeatherTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

/** Run one upstream call. Skips the test with a note only on a transport failure. */
async function attempt<T>(ctx: TestContext, label: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (isAviationWeatherTransportFailure(error)) {
      const detail = (error as { userMessage?: unknown }).userMessage;
      return skipUnverified(
        ctx,
        `AviationWeather ${label}: transport failure (${String(detail ?? (error as Error).message)})`
      );
    }
    throw error;
  }
}

/** How one G-AIRMET forecast hour ended in the live run. */
type GAirmetHourOutcome = 'ok' | 'empty-body' | 'transport';

/**
 * Like `attempt`, for one G-AIRMET forecast hour: also skips (with a note) when the upstream answered
 * that hour with an empty body. Everything else is rethrown. Each outcome is recorded in `outcomes`
 * before the skip, so the aggregate test below still reads it.
 */
async function attemptHour<T>(
  ctx: TestContext,
  hour: number,
  outcomes: Map<number, GAirmetHourOutcome>,
  call: () => Promise<T>
): Promise<T> {
  try {
    const result = await call();
    outcomes.set(hour, 'ok');
    return result;
  } catch (error) {
    if (isAviationWeatherTransportFailure(error)) {
      outcomes.set(hour, 'transport');
      const detail = (error as { userMessage?: unknown }).userMessage;
      return skipUnverified(
        ctx,
        `AviationWeather gairmet fore=${hour}: transport failure (${String(detail ?? (error as Error).message)})`
      );
    }
    if (error instanceof ApiError && error.message === EMPTY_FEED_RESPONSE) {
      outcomes.set(hour, 'empty-body');
      return skipUnverified(
        ctx,
        `AviationWeather gairmet fore=${hour}: upstream returned an empty response for this forecast hour`
      );
    }
    throw error;
  }
}

function isFiniteNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

describe('Live aviation weather (aviationweather.gov)', () => {
  const service = new AviationWeatherService();

  it('stationinfo: KJFK has finite coordinates and issues a TAF', async (ctx) => {
    const info = await attempt(ctx, 'stationinfo KJFK', () => service.getStationInfo('KJFK'));
    expect(info).not.toBeNull();
    expect(isFiniteNumber(info?.lat)).toBe(true);
    expect(isFiniteNumber(info?.lon)).toBe(true);
    expect(info?.siteType).toContain('TAF');
  });

  it('stationinfo: an unknown identifier is null', async (ctx) => {
    const info = await attempt(ctx, 'stationinfo ZZZZ', () => service.getStationInfo('ZZZZ'));
    expect(info).toBeNull();
  });

  it('taf: KJFK has a raw TAF and groups with numeric epoch-second times', async (ctx) => {
    const taf = await attempt(ctx, 'taf KJFK', () => service.getTafByStation('KJFK'));
    expect(taf).not.toBeNull();
    expect(typeof taf?.rawTAF).toBe('string');
    expect((taf?.rawTAF ?? '').length).toBeGreaterThan(0);
    const groups = taf?.fcsts ?? [];
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      expect(isFiniteNumber(group.timeFrom)).toBe(true);
      expect(isFiniteNumber(group.timeTo)).toBe(true);
    }
  });

  it('taf: a station with no TAF (KGAI) is null', async (ctx) => {
    const taf = await attempt(ctx, 'taf KGAI', () => service.getTafByStation('KGAI'));
    expect(taf).toBeNull();
  });

  it('sigmet: the world feed is non-empty (positive control) and current', async (ctx) => {
    const sigmets = await attempt(ctx, 'sigmet', () => service.getSigmets());
    // G47: an empty array here is a broken feed or parser, not a quiet sky.
    expect(sigmets.length).toBeGreaterThan(0);

    let nonNumeric = 0;
    let newest = Number.NEGATIVE_INFINITY;
    for (const s of sigmets) {
      const received = Date.parse(s.receiptTime ?? '');
      if (Number.isFinite(received) && received > newest) newest = received;
      const rings: unknown[] = Array.isArray(s.coords) ? s.coords : [];
      const points = rings.flatMap(r => (Array.isArray(r) ? r : [r])) as Array<{
        lat?: unknown;
        lon?: unknown;
      } | null>;
      if (points.some(p => !p || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lon)))) {
        nonNumeric += 1;
      }
    }
    // G33: count and log what the publisher sends; do not assert there is none.
    console.log(
      `Live aviation sigmet: ${sigmets.length} item(s), ${nonNumeric} with non-numeric coordinates, ` +
        `newest receiptTime ${Number.isFinite(newest) ? new Date(newest).toISOString() : 'none'}`
    );
    // G72: the clock, not the count, shows a frozen feed.
    expect(Number.isFinite(newest)).toBe(true);
    expect(Date.now() - newest).toBeLessThanOrEqual(SIX_HOURS_MS);
  });

  const GAIRMET_HOURS = [0, 3, 6] as const;
  const gairmetOutcomes = new Map<number, GAirmetHourOutcome>();

  for (const hour of GAIRMET_HOURS) {
    it(`gairmet: forecast hour ${hour} parses to an instant carrying Z`, async (ctx) => {
      const rows = await attemptHour(ctx, hour, gairmetOutcomes, () => service.getGAirmets(hour));
      expect(Array.isArray(rows)).toBe(true);
      if (rows.length === 0) {
        console.log(`Live aviation gairmet fore=${hour}: upstream returned an empty array`);
      }
      const times = new Set<string>();
      for (const row of rows) {
        expect(typeof row.validTime).toBe('string');
        expect(row.validTime).toContain('Z');
        expect(Number.isFinite(Date.parse(row.validTime ?? ''))).toBe(true);
        times.add(row.validTime ?? '');
      }
      const base = (): string =>
        `Live aviation gairmet fore=${hour}: ${rows.length} item(s), validTime ` +
        `${[...times].join(', ') || 'none'} against now ${new Date().toISOString()}`;
      if (rows.length === 0) {
        console.log(base());
      } else {
        const result = newestGAirmetCycleMs(rows);
        // A row with no numeric forecastHour fails: the runtime cannot read its cycle either.
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.reason);
        const nowMs = Date.now();
        console.log(`${base()}, newest cycle ${new Date(result.cycleMs).toISOString()} against now ${new Date(nowMs).toISOString()}`);
        expect(gairmetCycleIsCurrent(result.cycleMs, nowMs)).toBe(true);
      }
    });
  }

  it('gairmet: not every forecast hour answered with an empty body', (ctx) => {
    // One empty hour is an upstream gap; all three is a dead feed, and nothing else here would
    // catch it (the SIGMET clock checks read /sigmet, not /gairmet).
    const outcomes = GAIRMET_HOURS.map(hour => gairmetOutcomes.get(hour));
    console.log(`Live aviation gairmet outcomes: ${outcomes.map(o => o ?? 'not run').join(', ')}`);
    expect(outcomes.every(outcome => outcome === 'empty-body')).toBe(false);
    // No hour answered with rows: nothing here was verified (every hour a transport failure, an
    // empty body, or not run). Report that as a skip, never as a pass.
    if (!outcomes.some(outcome => outcome === 'ok')) {
      skipUnverified(
        ctx,
        `AviationWeather gairmet: no forecast hour answered with rows (${GAIRMET_HOURS.map(
          (hour, i) => `fore=${hour} ${outcomes[i] ?? 'not run'}`
        ).join(', ')})`
      );
    }
  });

  it('pirep: a busy north-east box over 3 h returns an array', async (ctx) => {
    const reports = await attempt(ctx, 'pirep', () =>
      service.getPirepsInBoundingBox({ minLat: 38, maxLat: 44, minLon: -80, maxLon: -70 }, 3)
    );
    expect(Array.isArray(reports)).toBe(true);
    if (reports.length === 0) {
      console.log('Live aviation pirep: upstream returned an empty array for the box (3 h)');
    } else {
      console.log(`Live aviation pirep: ${reports.length} report(s) in the box (3 h)`);
    }
  });
});
