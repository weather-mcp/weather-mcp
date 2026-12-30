/**
 * A flood category from NOAA that is no text, through `handleGetRiverConditions`. It threw, and the one catch around
 * the list then replaced the whole answer with an error, the MAJOR flood of the next gauge included. All rows are
 * made up; no recorded NOAA body is known to have such a value.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { GaugeStatus, NWPSGauge } from '../../src/types/noaa.js';

const UNREADABLE = '⚪ NOAA sent a category that this server cannot read. That is not an all-clear';
const NOT_FLOOD_FREE = ' It sent a flood category that this server cannot read. That is not an all-clear: nothing here says whether this river is in flood.*';
const VALUES: Array<[string, unknown]> = [['a number', 3], ['zero', 0], ['false', false], ['an object', { a: 1 }], ['a list', ['major']]];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-27T02:20:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

const status = (floodCategory: unknown, validTime = '2026-12-27T02:00:00Z'): GaugeStatus => ({
  primary: 19.3, primaryUnit: 'ft', secondary: 27.4, secondaryUnit: 'kcfs', validTime, floodCategory: floodCategory as string
});
const gauge = (lid: string, name: string, latitude: number, state: NWPSGauge['status']): NWPSGauge => ({
  lid, name, latitude, longitude: -122.1, state: { abbreviation: 'WA', name: 'Washington' }, status: state
});

/** The block of the nearer gauge, after a check that the other one kept its flood. */
async function near(state: NWPSGauge['status'], categories: object = { action: { stage: 15, flow: -9999 } }): Promise<string> {
  const gauges = [gauge('NEAR1', 'Near River', 47.91, state), gauge('FARR1', 'Far River', 47.915, { observed: status('major') })];
  const noaa = {
    getNWPSGaugesInBoundingBox: async () => gauges,
    getNWPSGauge: async (lid: string) => ({ ...gauges.find(g => g.lid === lid), flood: { stageUnits: 'ft', flowUnits: 'cfs', categories } }),
    getNWPSStageFlow: async () => { throw new Error('no series in this test'); }
  };
  const result = await handleGetRiverConditions(
    { latitude: 47.91, longitude: -122.1, radius: 5, source: 'noaa', detail: 'full' }, noaa as never, {} as never, {} as never
  );
  expect(result.isError).toBeUndefined();
  const [, first, second] = result.content[0].text.split(/^## (?:Near|Far) River$/m);
  expect(second).toContain('**Flood Category:** 🔴🔴 MAJOR');
  return first;
}

describe('a flood category that is no text', () => {
  it.each(VALUES)('observed, %s: the gauge stays, and the category could not be read', async (_what, value) => {
    const text = await near({ observed: status(value) });
    expect(text).toContain('**River Stage:** 19.30 ft');
    expect(text).toContain(`**Flood Category:** ${UNREADABLE}\n`);
    expect(text).toContain('**Status:** ⚪ Not known (NOAA sent a status that this server cannot read)');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('no category published');
  });

  it.each(VALUES)('forecast, %s: only the forecast line says so', async (_what, value) => {
    const text = await near({ observed: status('minor'), forecast: status(value, '2026-12-27T12:00:00Z') });
    expect(text).toContain(`**Forecasted Category:** ${UNREADABLE}\n`);
    expect(text).toContain('**Flood Category:** 🟠 MINOR\n');
    expect(text).toContain('**Status:** ✅ Active');
  });

  it('with a time that cannot be read either', async () => {
    const text = await near({ observed: status(3, 'garbage') });
    expect(text).toContain(`**Flood Category:** ${UNREADABLE}\n`);
    expect(text).not.toContain('✅');
  });

  it.each([['no levels', {}], ['levels in flow only', { action: { stage: -9999, flow: 900 } }]])(
    'with %s: the line on the levels does not say that no category is published', async (_what, categories) => {
      const text = await near({ observed: status(3) }, categories);
      expect(text).toContain(NOT_FLOOD_FREE);
      expect(text).not.toContain('publishes no flood category');
    });

  it('an absent category still reads as not published', async () => {
    const text = await near({ observed: status(null) }, {});
    expect(text).toContain('**Flood Category:** ⚪ no category published\n');
    expect(text).toContain('It publishes no flood category for it either. Neither absence is an all-clear:');
    expect(text).toContain('**Status:** ✅ Active');
  });
});
