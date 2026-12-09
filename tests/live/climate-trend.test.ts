/**
 * Live smoke test for the ERA5 annual climate table (GOTCHAS G9, G47, G175). Never in `npm test`.
 * One archive request (weight about 397 of the 10,000 a day, A6). Run with
 * `npx vitest run --project live tests/live/climate-trend.test.ts --reporter=verbose --silent=false`.
 */
import { describe, it, expect } from 'vitest';
import { isOpenMeteoTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { RateLimitError } from '../../src/errors/ApiError.js';
import { fitAnnualTrend, lastCompleteYear, type AnnualClimateTable } from '../../src/utils/climateTrend.js';

describe('Live climate trend table', () => {
  it('New York answers the exact request shape with a complete final year and a finite trend', { retry: 0 }, async (ctx) => {
    const now = new Date();
    const lastYear = lastCompleteYear(now);
    const service = new OpenMeteoService();
    let table: AnnualClimateTable | undefined;
    try {
      table = await service.getClimateTrendTable(40.71, -74.01, lastYear);
    } catch (err) {
      if (err instanceof RateLimitError) {
        return skipUnverified(ctx, 'Open-Meteo climate trend archive: upstream-limited, contract unverified (rate limit)');
      }
      if (!isOpenMeteoTransportFailure(err)) throw err;
      return skipUnverified(ctx, `Open-Meteo climate trend archive: transport failure (${(err as Error).message})`);
    }

    // The real method parsed unsuffixed keys and the degC / mm units, or it would have thrown.
    expect(table.lastYear).toBe(lastYear);
    const last = table.rows.find((r) => r.year === lastYear);
    expect(last).toBeDefined();
    const earlyJanuary = now.getUTCMonth() === 0 && now.getUTCDate() <= 7;
    const incomplete = [...table.incompleteYears.temperature, ...table.incompleteYears.precipitation];
    if (earlyJanuary) {
      console.warn(`Climate trend live: early January, incomplete years allowed: ${incomplete.join(',') || 'none'}`);
    } else {
      expect(last!.tempMeanC).not.toBeNull();
      expect(last!.precipTotalMm).not.toBeNull();
      expect(incomplete).not.toContain(lastYear);
    }

    const points = table.rows
      .filter((r) => r.tempMeanC !== null)
      .map((r) => ({ year: r.year, value: r.tempMeanC as number }));
    const fit = fitAnnualTrend(points);
    expect(fit.n).toBeGreaterThanOrEqual(76 - (earlyJanuary ? 1 : 0));
    expect(Number.isFinite(fit.slopePerYear)).toBe(true);
    console.warn(
      `Climate trend live positive control: slope ${fit.slopePerYear.toFixed(4)} C/yr, n ${fit.n}, ` +
        `incomplete years temperature [${table.incompleteYears.temperature.join(',')}] ` +
        `precipitation [${table.incompleteYears.precipitation.join(',')}]`
    );
  });
});
