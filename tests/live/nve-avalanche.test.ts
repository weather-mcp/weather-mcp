/**
 * Live smoke test for NVE's avalanche forecast (GOTCHAS G9, G234). Never in `npm test`; run this file alone with
 * `npx vitest run --project live tests/live/nve-avalanche.test.ts --reporter=verbose --silent=false`.
 *
 * Two requests through `AvalancheForecastService`, so it asserts what production parses: the region list, which also
 * proves that the version in the address still exists, and three days of one region. It skips on a transport failure
 * only. A deleted version answers with a status ("not available"), and that fails here.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { AvalancheForecastError, AvalancheForecastService } from '../../src/services/avalancheForecast.js';
import { osloDates, regionAt } from '../../src/utils/avalancheForecast.js';

const TRANSPORT: readonly string[] = ['timed out', 'could not connect', 'rate limit'];

describe("Live NVE avalanche forecast (api01.nve.no)", () => {
  it('has over 40 regions of both types, and three readable days for Tromsø', { retry: 0 }, async (ctx) => {
    const service = new AvalancheForecastService();
    const dates = osloDates(Date.now());
    let list, days;
    try {
      list = await service.getRegions();
      days = await service.getRegionDays(3011, dates);
    } catch (err) {
      if (!(err instanceof AvalancheForecastError) || !TRANSPORT.includes(err.reason)) throw err;
      return skipUnverified(ctx, `NVE: transport failure (${err.reason})`);
    }

    console.log(
      `NVE live: ${list.regions.length} regions; Tromsø ` +
        days.map((day) => `${day.date} ${day.state === 'rated' ? (day.levelName ?? day.level) : day.state}`).join(', ')
    );
    expect(list.whole).toBe(true);
    expect(list.regions.length).toBeGreaterThan(40);
    expect(new Set(list.regions.map((region) => region.type))).toEqual(new Set(['A', 'B']));
    expect(regionAt(list, 69.6492, 18.9553)).toMatchObject({ id: 3011, type: 'A' });
    expect(days.map((day) => day.date)).toEqual(dates);
    expect(days.filter((day) => day.state === 'unreadable')).toEqual([]);
  });
});
