/**
 * The age of an old reading at a US river gauge, through `handleGetRiverConditions`, with literal times (G160). The
 * reading is of 2026-12-26T01:00Z, which is 8:00 PM on 25 December at the gauge; the clock moves.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { GaugeStatus, NWPSGauge } from '../../src/types/noaa.js';

const READ_AT = '2026-12-26T01:00:00Z';
/** Spaces normalised: ICU can put U+202F before AM and PM (G365). */
const norm = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const observed = (over: Partial<GaugeStatus> = {}): GaugeStatus => ({
  primary: 4.5, primaryUnit: 'ft', secondary: 2, secondaryUnit: 'kcfs', floodCategory: 'no_flooding', validTime: READ_AT, ...over
});

async function blockAt(clock: string, status: GaugeStatus, forecast?: GaugeStatus): Promise<string> {
  vi.setSystemTime(new Date(clock));
  const gauge: NWPSGauge = {
    lid: 'MADE1', name: 'Made River', latitude: 44.763527, longitude: -69.7182959,
    state: { abbreviation: 'ME', name: 'Maine' }, status: { observed: status, forecast }
  };
  const categories = { action: { stage: 9, flow: 8000 }, minor: { stage: 14, flow: 13000 } };
  const noaa = {
    getNWPSGaugesInBoundingBox: async () => [gauge],
    getNWPSGauge: async () => ({ ...gauge, flood: { stageUnits: 'ft', flowUnits: 'cfs', categories } }),
    getNWPSStageFlow: async () => ({})
  };
  const result = await handleGetRiverConditions(
    { latitude: gauge.latitude, longitude: gauge.longitude, radius: 1, source: 'noaa' },
    noaa as never, {} as never, {} as never
  );
  const text = norm(result.content[0].text);
  return text.slice(text.indexOf('**Status:**'), text.indexOf('\n\n---\n'));
}

const FRESH = `**Status:** ✅ Active

### Current Conditions
**Observed:** Dec 25, 2026, 8:00 PM
**River Stage:** 4.50 ft
**Flow Rate:** 2.00 kcfs (2000 cfs)
**Flood Category:** ✅ NO FLOODING

### Flood Stages
**Action Stage:** 9.0 ft
**Minor Flood:** 14.0 ft

**Current stage is 50% of action stage**`;

describe('a reading of 6 hours or less', () => {
  it.each([['at once', READ_AT], ['6 hours', '2026-12-26T07:00:00Z']])('%s: nothing changes', async (_label, clock) => {
    expect(await blockAt(clock, observed())).toBe(FRESH);
  });
});

describe('a reading with a time that is still ahead', () => {
  it.each([['one second', '2026-12-26T00:59:59Z'], ['a day', '2026-12-25T01:00:00Z']])('is never called current, and "no flooding" has no check (%s)', async (_label, clock) => {
    expect(await blockAt(clock, observed())).toBe(FRESH
      .replace('✅ NO FLOODING', '⚪ NO FLOODING (in a reading with a time that is still ahead)')
      .replace('Current stage is', 'The stage of this reading is'));
  });
});

describe('a reading over 6 hours old', () => {
  it('has its age, no check and no "current"; the heading and the service state stay', async () => {
    expect(await blockAt('2026-12-26T07:01:00Z', observed())).toBe(`**Status:** ✅ Active

### Current Conditions
**Observed:** Dec 25, 2026, 8:00 PM
**Age:** 6 hours. This reading is old and does not show the river now.
**River Stage:** 4.50 ft
**Flow Rate:** 2.00 kcfs (2000 cfs)
**Flood Category:** ⚪ NO FLOODING (at the time of the reading; the state now is not known)

### Flood Stages
**Action Stage:** 9.0 ft
**Minor Flood:** 14.0 ft

**This old stage was 50% of action stage**`);
  });

  it.each([
    ['2026-12-28T00:00:00Z', '47 hours'],
    ['2026-12-28T00:59:59Z', '47 hours'],
    ['2026-12-28T01:00:00Z', '2 days'],
    ['2027-01-17T23:00:00Z', '22 days']
  ])('at %s its age is %s', async (clock, age) => {
    expect(await blockAt(clock, observed())).toContain(`8:00 PM\n**Age:** ${age}. This reading is old and does not show the river now.\n**River Stage:**`);
  });

  it.each([
    ['no_flooding', '⚪ NO FLOODING'],
    ['action', '🟡 ACTION'],
    ['minor', '🟠 MINOR'],
    ['moderate', '🔴 MODERATE'],
    ['major', '🔴🔴 MAJOR'],
    ['low_threshold', '⚪ LOW THRESHOLD'],
    ['out_of_service', '⚪ OUT OF SERVICE']
  ])('keeps the category %s as %s, with its scope', async (floodCategory, text) => {
    const block = await blockAt('2026-12-27T21:00:00Z', observed({ floodCategory }));
    expect(block).toContain(`\n**Flood Category:** ${text} (at the time of the reading; the state now is not known)\n`);
    expect(block).toContain('\n**Age:** 44 hours. ');
  });

  it('gives no scope to a category that NOAA did not publish', async () => {
    expect(await blockAt('2026-12-27T21:00:00Z', observed({ floodCategory: 'not_defined' }))).toContain('\n**Flood Category:** ⚪ no category published\n');
  });

  it('says the same of a flow', async () => {
    const block = await blockAt('2026-12-27T21:00:00Z', observed({ primaryUnit: 'kcfs', secondaryUnit: 'ft' }));
    expect(block).toContain('\n**This old flow was 56% of action flow**');
    expect(block).not.toContain('Current flow');
  });

  it('leaves a forecast that is still ahead as it is', async () => {
    const block = await blockAt('2026-12-27T21:00:00Z', observed(), observed({ validTime: '2026-12-28T06:00:00Z' }));
    expect(block.split('### Forecast\n')[1]).toBe('**Valid Time:** Dec 28, 2026, 1:00 AM\n**Forecasted Stage:** 4.50 ft\n**Forecasted Flow:** 2.00 kcfs\n**Forecasted Category:** ✅ NO FLOODING');
  });
});
