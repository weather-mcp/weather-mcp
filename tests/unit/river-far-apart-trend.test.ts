/**
 * A trend between two readings that are days apart, through `handleGetRiverConditions`. The first case has the
 * readings of the Goat Canyon gauge (NOAA NWPS, December 2026): 4.44 ft on the 11th, then 16.16 ft on the 30th.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatStageTrend, handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { flowTrend } from '../../src/utils/nwpsReading.js';

const norm = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-30T23:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

async function lines(points: Array<[string, number]>, hasReading: boolean): Promise<string[]> {
  const last = points[points.length - 1];
  const gauge = {
    lid: 'MADE1', name: 'Made River', latitude: 44.763527, longitude: -69.7182959, state: { abbreviation: 'ME', name: 'Maine' },
    status: {
      observed: hasReading
        ? { primary: last[1], primaryUnit: 'ft', secondary: -999, secondaryUnit: 'kcfs', floodCategory: 'no_flooding', validTime: last[0] }
        : { primary: -999, primaryUnit: 'ft', secondary: -999, secondaryUnit: 'kcfs', floodCategory: 'obs_not_current', validTime: '0001-01-01T00:00:00Z' }
    }
  };
  const series = {
    primaryName: 'Stage', primaryUnits: 'ft', secondaryName: 'Flow', secondaryUnits: 'kcfs',
    data: points.map(([validTime, primary]) => ({ validTime, generatedTime: validTime, primary, secondary: -999 }))
  };
  const noaa = {
    getNWPSGaugesInBoundingBox: async () => [gauge], getNWPSGauge: async () => gauge, getNWPSStageFlow: async () => ({ observed: series })
  };
  const result = await handleGetRiverConditions(
    { latitude: gauge.latitude, longitude: gauge.longitude, radius: 1, source: 'noaa' }, noaa as never, {} as never, {} as never
  );
  return norm(result.content[0].text).split('\n').filter(line => /^\*\*(River Stage|Trend):/.test(line));
}

describe('readings more than a day apart', () => {
  it('have the change and the days, and no direction', async () => {
    expect(await lines([['2026-12-11T20:30:00Z', 4.44], ['2026-12-30T22:30:00Z', 16.16]], true))
      .toEqual(['**River Stage:** 16.16 ft  (+11.7 ft since the reading before it, 19 days earlier)']);
  });

  it('with no current reading, the line names the newest one', async () => {
    expect(await lines([['2026-12-21T20:00:00Z', 6.1], ['2026-12-26T11:00:00Z', 3.0]], false))
      .toEqual(['**Trend:** (-3.1 ft since the reading before it, 4 days earlier); newest reading in the series: Dec 26, 2026, 6:00 AM']);
  });

  it('24 hours is a trend as before, 25 is not, for stage and flow', () => {
    expect(formatStageTrend({ direction: 'rising', delta: 1, windowHours: 24 })).toBe('↗ rising (+1.0 ft / 24h)');
    expect(formatStageTrend({ direction: 'steady', delta: 0, windowHours: 25 })).toBe('(+0.0 ft since the reading before it, 25 hours earlier)');
    expect(formatStageTrend({ direction: 'steady', delta: -0.04, windowHours: 25 })).toBe('(+0.0 ft since the reading before it, 25 hours earlier)');
    expect(formatStageTrend({ direction: 'falling', delta: -0.06, windowHours: 25 })).toBe('(-0.1 ft since the reading before it, 25 hours earlier)');
    const flow = (hours: number) => flowTrend([{ time: 0, value: 3 }, { time: hours * 3600_000, value: 5 }], 6);
    expect(flow(24)).toBe('↗ rising (+2000 cfs / 24h)');
    expect(flow(25)).toBe('(+2000 cfs since the reading before it, 25 hours earlier)');
  });
});

describe('no current reading, and a newest one of 6 hours or less', () => {
  it('stays as it was', async () => {
    expect(await lines([['2026-12-30T16:00:00Z', 3.4], ['2026-12-30T20:00:00Z', 3.0]], false))
      .toEqual(['**Trend:** ↘ falling (-0.4 ft / 4h)']);
  });
});
