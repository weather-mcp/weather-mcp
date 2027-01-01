/**
 * US river gauges that send the flow first, through `handleGetRiverConditions` at `detail: "full"`.
 *
 * The four fixtures are NOAA's own answers of 2026-12-27T02:20Z, trimmed to the keys that are read: the gauge as the
 * list sends it, its detail (three crests at most) and, for SKOM1, both series (the observed one from 19:00Z on).
 * Expected numbers are worked out from those bodies by hand (G48), and whole gauge blocks are compared (G96).
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { crestText } from '../../src/utils/nwpsReading.js';
import type { FloodCategories, GaugeStatus, NWPSGauge, NWPSStageFlowResponse, StageFlowSeries } from '../../src/types/noaa.js';

type Flood = NonNullable<NWPSGauge['flood']>;
interface Capture { list: NWPSGauge; detail: NWPSGauge; stageflow?: NWPSStageFlowResponse }

const CAPTURED_AT = '2026-12-27T02:20:00Z';
const capture = (lid: string): Capture =>
  JSON.parse(readFileSync(new URL(`../fixtures/nwps-flow-first-${lid}.json`, import.meta.url), 'utf8')) as Capture;
/** Spaces normalised: ICU can put U+202F before AM and PM (G365). */
const norm = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(CAPTURED_AT));
});
afterEach(() => {
  vi.useRealTimers();
});

/** The block of one gauge, from its heading to its closing rule. */
async function gaugeBlock({ list, detail, stageflow }: Capture, level: 'standard' | 'full' = 'full'): Promise<string> {
  const noaa = {
    getNWPSGaugesInBoundingBox: async () => [list],
    getNWPSGauge: async () => detail,
    getNWPSStageFlow: async () => {
      if (!stageflow) throw new Error('no series in this test');
      return stageflow;
    }
  };
  const result = await handleGetRiverConditions(
    { latitude: list.latitude, longitude: list.longitude, radius: 1, source: 'noaa', detail: level },
    noaa as never,
    {} as never,
    {} as never
  );
  expect(result.isError).toBeUndefined();
  const text = norm(result.content[0].text);
  const start = text.indexOf(`## ${list.name}\n`);
  const end = text.indexOf('\n---\n', start);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
}

/** One `### …` section of a block, without its heading. */
function section(block: string, heading: string): string {
  const parts = block.split(`### ${heading}\n`);
  expect(parts).toHaveLength(2);
  return parts[1].split('\n### ')[0].trimEnd();
}

const KENNEBEC = { latitude: 44.763527, longitude: -69.7182959 };
/** MCXI3's published flow levels, as NOAA sends them. */
const MCXI3_FLOWS: FloodCategories = {
  major: { stage: -9999, flow: 22000 },
  moderate: { stage: -9999, flow: 18000 },
  minor: { stage: -9999, flow: 13000 },
  action: { stage: -9999, flow: 9000 }
};
const STAGES: FloodCategories = {
  major: { stage: 25, flow: -9999 },
  moderate: { stage: 20, flow: -9999 },
  minor: { stage: 14, flow: -9999 },
  action: { stage: 9, flow: -9999 }
};
const status = (primary: number | null, primaryUnit: unknown, secondary: number | null, secondaryUnit: unknown, over: Partial<GaugeStatus> = {}): GaugeStatus =>
  ({ primary, primaryUnit, secondary, secondaryUnit, floodCategory: 'no_flooding', validTime: '2026-12-27T01:30:00Z', ...over }) as GaugeStatus;
const later = { validTime: '2026-12-27T06:00:00Z' };
/** A series of `[validTime, primary, secondary]`. */
const series = (primaryUnits: unknown, secondaryUnits: unknown, ...points: Array<[string, number | null, number | null]>): StageFlowSeries =>
  ({
    primaryUnits,
    secondaryUnits,
    data: points.map(([validTime, primary, secondary]) => ({ validTime, generatedTime: CAPTURED_AT, primary, secondary }))
  }) as StageFlowSeries;
function made(observed: GaugeStatus | undefined, forecast: GaugeStatus | undefined, flood: Partial<Flood> | undefined, stageflow?: NWPSStageFlowResponse): Capture {
  const list: NWPSGauge = { lid: 'MADE1', name: 'Made River', ...KENNEBEC, state: { abbreviation: 'ME', name: 'Maine' }, status: { observed, forecast } };
  return { list, detail: { ...list, flood: flood && { stageUnits: 'ft', flowUnits: 'cfs', ...flood } }, stageflow };
}

describe('the recorded gauges', () => {
  it('AUBW1: a small flow at 58.6 ft, with flood levels in flow alone', async () => {
    expect(await gaugeBlock(capture('AUBW1'))).toBe(`## Green River (WA) near Auburn

**Distance:** 0.0 km (0.0 mi)
**Location:** WA
**Coordinates:** 47.3125, -122.2028
**Gauge ID:** AUBW1
**Status:** ✅ Active

### Current Conditions
**Observed:** Dec 26, 2026, 4:45 PM
**River Stage:** 58.60 ft
**Flow Rate:** 1.30 kcfs (1300 cfs)
**Flood Category:** ✅ NO FLOODING

### Flood Stages
**Action Stage:** 6000 cfs
**Minor Flood:** 9000 cfs
**Moderate Flood:** 12000 cfs
**Major Flood:** 14000 cfs

**Current flow is 22% of action flow**

### Forecast
**Valid Time:** Dec 27, 2026, 10:00 PM
**Forecasted Stage:** 58.70 ft
**Forecasted Flow:** 1.37 kcfs
**Forecasted Category:** ✅ NO FLOODING

### Recent Historic Crests
- **2025:** 67.00 ft (9760 cfs)
- **2025:** 68.67 ft (12100 cfs)
- **2020:** 64.25 ft (11700 cfs)
`);
  });

  it('SKOM1: 15,400 cfs ahead is no flood, although 15.4 is above the minor stage of 15 ft', async () => {
    expect(await gaugeBlock(capture('SKOM1'))).toBe(`## Kennebec River at Skowhegan

**Distance:** 0.0 km (0.0 mi)
**Location:** ME
**Coordinates:** 44.7635, -69.7183
**Gauge ID:** SKOM1
**Status:** ✅ Active

### Current Conditions
**Observed:** Dec 26, 2026, 8:30 PM
**Flow Rate:** 7.49 kcfs (7487 cfs)  ↘ falling (-3344 cfs / 6h)
**Flood Category:** ✅ NO FLOODING

### Flood Stages
**Action Stage:** 9.0 ft / 30000 cfs
**Minor Flood:** 15.0 ft / 60000 cfs
**Moderate Flood:** 20.0 ft / 100000 cfs
**Major Flood:** 25.0 ft / 125000 cfs

**Current flow is 25% of action flow**

### Forecast
**Valid Time:** Dec 27, 2026, 1:00 AM
**Forecasted Stage:** 7.70 ft
**Forecasted Flow:** 26.70 kcfs
**Forecasted Category:** ✅ NO FLOODING

### Forecast Series
- **Dec 27, 2026, 1:00 AM:** 6000 cfs
- **Dec 27, 2026, 7:00 AM:** 5500 cfs
- **Dec 27, 2026, 1:00 PM:** 4900 cfs
- **Dec 27, 2026, 7:00 PM:** 5000 cfs
- **Dec 28, 2026, 1:00 AM:** 5100 cfs
- **Dec 28, 2026, 7:00 AM:** 5200 cfs
- **Dec 28, 2026, 1:00 PM:** 5500 cfs
- **Dec 28, 2026, 7:00 PM:** 5800 cfs
- **Dec 29, 2026, 1:00 AM:** 6000 cfs
- **Dec 29, 2026, 7:00 AM:** 6300 cfs
- **Dec 29, 2026, 1:00 PM:** 9400 cfs
- **Dec 29, 2026, 7:00 PM:** 15400 cfs

### Recent Historic Crests
- **2023:** 31.00 ft (160000 cfs)
`);
  });

  it('ALFW1: an action stage of 85,000 ft prints as published and is never compared', async () => {
    const block = await gaugeBlock(capture('ALFW1'));
    expect(section(block, 'Current Conditions')).toBe(`**Observed:** Dec 26, 2026, 5:00 PM
**River Stage:** 2032.30 ft
**Flow Rate:** 9.20 kcfs (9200 cfs)
**Flood Category:** ✅ NO FLOODING`);
    expect(section(block, 'Flood Stages')).toBe(`**Action Stage:** 85000.0 ft / 85000 cfs
**Minor Flood:** 95000 cfs
**Moderate Flood:** 115000 cfs
**Major Flood:** 130000 cfs

**Current flow is 11% of action flow**`);
  });

  it('FPOC1: no level of either kind, and no category', async () => {
    const block = await gaugeBlock(capture('FPOC1'));
    expect(section(block, 'Current Conditions')).toBe(`**Observed:** Dec 26, 2026, 4:15 PM
**River Stage:** 101.80 ft
**Flow Rate:** 3.90 kcfs (3900 cfs)
**Flood Category:** ⚪ no category published`);
    expect(section(block, 'Flood Stages')).toBe(
      '*NOAA publishes no flood-stage thresholds for this gauge. It publishes no flood category for it either. ' +
        'Neither absence is an all-clear: nothing here says whether this river is in flood.*'
    );
  });
});

describe('one gauge can mix the orders', () => {
  const both: Partial<Flood> = { categories: { action: { stage: 9, flow: 9000 }, minor: { stage: 14, flow: 13000 } } };

  it('observed stage first, forecast flow first', async () => {
    const block = await gaugeBlock(made(status(4.5, 'ft', 2.35, 'kcfs'), status(13.5, 'kcfs', 9.1, 'ft', later), both, {
      observed: series('ft', 'kcfs', ['2026-12-26T19:30:00Z', 4.1, 2], ['2026-12-27T01:30:00Z', 4.5, 2.35]),
      forecast: series('kcfs', 'ft', ['2026-12-27T06:00:00Z', 13.5, 9.1])
    }));
    expect(section(block, 'Current Conditions')).toContain('**River Stage:** 4.50 ft  ↗ rising (+0.4 ft / 6h)\n**Flow Rate:** 2.35 kcfs (2350 cfs)\n');
    expect(section(block, 'Flood Stages')).toBe('**Action Stage:** 9.0 ft / 9000 cfs\n**Minor Flood:** 14.0 ft / 13000 cfs\n\n**Current stage is 50% of action stage**');
    expect(section(block, 'Forecast')).toContain('**Forecasted Stage:** 9.10 ft\n**Forecasted Flow:** 13.50 kcfs\n');
    expect(section(block, 'Forecast Series')).toBe('- **Dec 27, 2026, 1:00 AM:** 13500 cfs 🟠 MINOR');
  });

  it('observed flow first, forecast stage first', async () => {
    const block = await gaugeBlock(made(status(2.25, 'kcfs', 4.5, 'ft'), status(9.1, 'ft', 13.5, 'kcfs', later), both, {
      observed: series('kcfs', 'ft', ['2026-12-26T19:30:00Z', 2, 4.1], ['2026-12-27T01:30:00Z', 2.25, 4.5]),
      forecast: series('ft', 'kcfs', ['2026-12-27T06:00:00Z', 9.1, 13.5])
    }));
    expect(section(block, 'Current Conditions')).toContain('**River Stage:** 4.50 ft\n**Flow Rate:** 2.25 kcfs (2250 cfs)  ↗ rising (+250 cfs / 6h)\n');
    expect(section(block, 'Flood Stages')).toContain('\n\n**Current flow is 25% of action flow**');
    expect(section(block, 'Forecast')).toContain('**Forecasted Stage:** 9.10 ft\n**Forecasted Flow:** 13.50 kcfs\n');
    expect(section(block, 'Forecast Series')).toBe('- **Dec 27, 2026, 1:00 AM:** 9.10 ft 🟡 ACTION');
  });

  it.each([
    ['observed', { observed: series('kcfs', 'ft', ['2026-12-27T01:30:00Z', 2.35, 4.5]) }],
    ['forecast', { forecast: series('kcfs', 'ft', ['2026-12-27T06:00:00Z', 2.35, 4.5]) }]
  ])('one flow-first series, the %s one, is enough for the levels in flow', async (_label, stageflow) => {
    const flood = { categories: { action: { stage: 9, flow: 30000 } } };
    const first = '**Action Stage:** 9.0 ft / 30000 cfs\n';
    expect(section(await gaugeBlock(made(status(4.5, 'ft', 2.35, 'kcfs'), undefined, flood, stageflow), 'standard'), 'Flood Stages')).toContain(first);
    expect(section(await gaugeBlock(made(status(4.5, 'ft', 2.35, 'kcfs'), undefined, flood), 'standard'), 'Flood Stages')).not.toContain('cfs');
  });

  it('a stage percentage on such a gauge needs a readable stage unit', async () => {
    const block = await gaugeBlock(made(status(4.5, 'ft', 2.35, 'kcfs'), status(13.5, 'kcfs', 9.1, 'ft', later), { ...both, stageUnits: undefined }));
    expect(section(block, 'Flood Stages')).toBe('**Action Stage:** 9.0 (no unit given) / 9000 cfs\n**Minor Flood:** 14.0 (no unit given) / 13000 cfs');
  });
});

describe('a value whose unit cannot be read has no name', () => {
  const observedNote = '*NOAA sent 2 observed points with a unit that this server cannot read. They are not listed, and no trend is given. That is not an all-clear.*';
  const note = '(NOAA gives no unit that this server can read, so it is not named as a stage or a flow)';

  it.each([['an empty text', ''], ['absent', undefined], ['null', null], ['a number', 7], ['metres', 'm']])('unit %s', async (_label, unit) => {
    const block = await gaugeBlock(made(status(23.2, unit, 7.5, unit), status(26, unit, -999, unit, later), { categories: STAGES }, {
      observed: series(unit, unit, ['2026-12-26T19:30:00Z', 21, 7], ['2026-12-27T01:30:00Z', 23.2, 7.5]),
      forecast: series(unit, unit, ['2026-12-27T06:00:00Z', 26, -999], ['2026-12-27T12:00:00Z', -999, -999], ['0001-01-01T00:00:00Z', 26, 9], ['2026-02-30T00:00:00Z', 26, 9])
    }));
    expect(section(block, 'Current Conditions')).toBe(
      `**Observed:** Dec 26, 2026, 8:30 PM\n**Reading:** 23.20 ${note}\n**Reading:** 7.50 ${note}\n${observedNote}\n**Flood Category:** ✅ NO FLOODING`
    );
    expect(section(block, 'Flood Stages')).toBe('**Action Stage:** 9.0 ft\n**Minor Flood:** 14.0 ft\n**Moderate Flood:** 20.0 ft\n**Major Flood:** 25.0 ft');
    expect(section(block, 'Forecast')).toBe(
      `**Valid Time:** Dec 27, 2026, 1:00 AM\n**Forecasted Reading:** 26.00 ${note}\n**Forecasted Category:** ⚪ NO FLOODING`
    );
    expect(section(block, 'Forecast Series')).toBe(
      "*NOAA sent 2 forecast points with a unit that this server cannot read. They are not listed, and no flood level is marked. That is not an all-clear: see NOAA's category above.*"
    );
  });

  it('counts the points of a series with one point, with no category and no reading', async () => {
    const placeholder = status(-999, '', -999, '', { validTime: '0001-01-01T00:00:00Z' });
    const block = await gaugeBlock(made(placeholder, undefined, undefined, {
      observed: series('', 'ft', ['2026-12-27T01:30:00Z', -999, 7.5]),
      forecast: series('', '', ['2026-12-27T06:00:00Z', 26, -999])
    }));
    expect(section(block, 'Current Conditions')).toBe(
      '*No current observations available*\n' +
        '*NOAA sent 1 observed point with a unit that this server cannot read. It is not listed, and no trend is given. That is not an all-clear.*'
    );
    expect(section(block, 'Forecast Series')).toBe(
      '*NOAA sent 1 forecast point with a unit that this server cannot read. It is not listed, and no flood level is marked. That is not an all-clear.*'
    );
  });

  it('says it beside a reading whose time cannot be read', async () => {
    const block = await gaugeBlock(made(status(4.5, 'ft', 2, 'kcfs', { validTime: 'soon' }), undefined, undefined, {
      observed: series('', '', ['2026-12-26T19:30:00Z', 4, 2], ['2026-12-27T01:30:00Z', 4.5, 2])
    }));
    expect(section(block, 'Current Conditions')).toContain(`not shown.*\n${observedNote}\n**Flood Category:** ⚪ NO FLOODING (`);
  });

  it('stays silent on a series with no value, as NOAA sends it for a gauge with no forecast', async () => {
    const block = await gaugeBlock(made(status(4.5, 'ft', 2, 'kcfs'), undefined, undefined, {
      observed: series('', '', ['2026-12-27T01:30:00Z', -999, -999]), forecast: series('', '')
    }));
    expect(block).not.toContain('NOAA sent');
    expect(block).not.toContain('### Forecast Series');
  });

  it('reads cfs, any case and spaces around a unit', async () => {
    const block = await gaugeBlock(made(status(2350, 'cfs', 9.1, ' FT '), status(2.3, ' KCFS ', -999, 'ft', later), { categories: MCXI3_FLOWS }));
    expect(section(block, 'Current Conditions')).toContain('**River Stage:** 9.10 ft\n**Flow Rate:** 2.35 kcfs (2350 cfs)\n');
    expect(section(block, 'Flood Stages')).toContain('**Current flow is 26% of action flow**');
    expect(section(block, 'Forecast')).toContain('**Forecasted Flow:** 2.30 kcfs\n');
  });

  it.each([
    [0.004, '0.00 kcfs (4 cfs)'],
    [0.0049, '0.00 kcfs (5 cfs)'],
    [0.0004, '0.00 kcfs (0.4 cfs)'],
    [0.00004, '0.00 kcfs (under 0.1 cfs)'],
    [0, '0.00 kcfs'],
    [0.005, '0.01 kcfs'],
    [2.3, '2.30 kcfs']
  ])('does not print a small forecast flow as no flow: %f kcfs', async (flow, shown) => {
    const block = await gaugeBlock(made(status(2350, 'cfs', 9.1, 'ft'), status(9.1, 'ft', flow, 'kcfs', later), undefined));
    expect(section(block, 'Forecast')).toContain(`**Forecasted Flow:** ${shown}\n`);
  });

  it.each([
    [0.4, 'cfs', '0.00 kcfs (0.4 cfs)', '0.4 cfs'],
    [0.0004, 'kcfs', '0.00 kcfs (0.4 cfs)', '0.4 cfs'],
    [0.02, 'cfs', '0.00 kcfs (under 0.1 cfs)', 'under 0.1 cfs'],
    [0.6, 'cfs', '0.00 kcfs (1 cfs)', '1 cfs'],
    [0, 'cfs', '0.00 kcfs (0 cfs)', '0 cfs']
  ])('does not print a small observed flow as no flow, in the reading and in the series: %f %s', async (flow, unit, shown, point) => {
    const block = await gaugeBlock(made(status(flow, unit, 9.1, 'ft'), undefined, undefined, {
      forecast: series(unit, 'ft', ['2026-12-27T06:00:00Z', flow, 9.1])
    }));
    expect(section(block, 'Current Conditions')).toContain(`**Flow Rate:** ${shown}\n`);
    expect(section(block, 'Forecast Series')).toMatch(new RegExp(`\\b${point.replace('.', '\\.')}`));
    expect(section(block, 'Forecast Series')).toContain(`:** ${point}`);
  });

  it('keeps the second of two values in feet apart', async () => {
    const block = await gaugeBlock(made(status(4.5, 'ft', 9.1, 'ft'), undefined, undefined));
    expect(section(block, 'Current Conditions')).toContain(`**River Stage:** 4.50 ft\n**Reading:** 9.10 ${note}\n`);
  });
});

describe('the flow of a historic crest', () => {
  it.each([
    [7.45, 0.4, '7.45 ft (0.4 cfs)'],
    [7.45, 0.04, '7.45 ft (under 0.1 cfs)'],
    [-1, 0.4, '0.4 cfs'],
    [7.45, 0.5, '7.45 ft (1 cfs)'],
    [7.45, 0, '7.45 ft'],
    [7.45, -9999, '7.45 ft']
  ])('never reads as 0 when it is above 0: %f ft, %f cfs', (stage, flow, shown) => {
    expect(crestText({ stage, flow, occurredTime: '2020-03-15T00:00:00Z' }, 'ft', 'cfs')).toBe(shown);
  });
});

describe('the marks of a flow-first series', () => {
  const observed = status(2.35, 'kcfs', 9.1, 'ft');
  const marks = async (flood: Partial<Flood> | undefined, ...points: Array<[string, number | null, number | null]>) =>
    section(await gaugeBlock(made(observed, undefined, flood, { forecast: series('kcfs', 'ft', ...points) })), 'Forecast Series');

  it('come from the flow levels, on the number that is printed', async () => {
    expect(await marks({ categories: MCXI3_FLOWS },
      ['2026-12-27T06:00:00Z', 8.999, 8],
      ['2026-12-27T12:00:00Z', 9, 8],
      ['2026-12-27T18:00:00Z', 12.9994, 8],
      ['2026-12-28T00:00:00Z', 12.9996, 8],
      ['2026-12-28T06:00:00Z', 18, 8],
      ['2026-12-28T12:00:00Z', 23, 8]
    )).toBe(`- **Dec 27, 2026, 1:00 AM:** 8999 cfs
- **Dec 27, 2026, 7:00 AM:** 9000 cfs 🟡 ACTION
- **Dec 27, 2026, 1:00 PM:** 12999 cfs 🟡 ACTION
- **Dec 27, 2026, 7:00 PM:** 13000 cfs 🟠 MINOR
- **Dec 28, 2026, 1:00 AM:** 18000 cfs 🔴 MODERATE
- **Dec 28, 2026, 7:00 AM:** 23000 cfs 🔴🔴 MAJOR`);
  });

  it('come from the stage where the point has no flow, and the row shows that stage', async () => {
    expect(await marks({ categories: { minor: { stage: 14, flow: 13000 } } },
      ['2026-12-27T06:00:00Z', -999, 14.2],
      ['2026-12-27T12:00:00Z', null, 13.2],
      ['2026-12-27T18:00:00Z', 13.5, 14.2],
      ['2026-12-28T00:00:00Z', -999, -999]
    )).toBe('- **Dec 27, 2026, 1:00 AM:** 14.20 ft 🟠 MINOR\n- **Dec 27, 2026, 7:00 AM:** 13.20 ft\n- **Dec 27, 2026, 1:00 PM:** 13500 cfs 🟠 MINOR');
  });

  it('come from the stage where the gauge has stage levels alone, beside the flow', async () => {
    expect(await marks({ categories: STAGES },
      ['2026-12-27T06:00:00Z', 15.4, 14.2],
      ['2026-12-27T12:00:00Z', 15.4, 8.2]
    )).toBe('- **Dec 27, 2026, 1:00 AM:** 15400 cfs, 14.20 ft 🟠 MINOR\n- **Dec 27, 2026, 7:00 AM:** 15400 cfs');
  });

  it('are none with no detail answer, and nothing is said about levels', async () => {
    expect(await marks(undefined, ['2026-12-27T06:00:00Z', 23, 30])).toBe('- **Dec 27, 2026, 1:00 AM:** 23000 cfs');
  });
});

describe('a flow-first series that cannot be compared says so', () => {
  const forecast = series('kcfs', 'ft', ['2026-12-27T06:00:00Z', 23, -999]);
  const rows = '- **Dec 27, 2026, 1:00 AM:** 23000 cfs';
  const run = async (observed: GaugeStatus, forecastStatus: GaugeStatus | undefined, flood: Partial<Flood>) =>
    section(await gaugeBlock(made(observed, forecastStatus, flood, { forecast })), 'Forecast Series');
  const reason = "*This forecast is a flow and NOAA's thresholds for this gauge are stages, so no flood level is marked here. That is not an all-clear";

  it('and points to the category line when one was printed', async () => {
    expect(await run(status(2.35, 'kcfs', -999, 'ft'), undefined, { categories: STAGES })).toBe(`${reason}: see NOAA's category above.*\n${rows}`);
    const unpublished = status(2.35, 'kcfs', -999, 'ft', { floodCategory: 'not_defined' });
    expect(await run(unpublished, status(23, 'kcfs', -999, 'ft', later), { categories: STAGES })).toBe(`${reason}: see NOAA's category above.*\n${rows}`);
    expect(await run(unpublished, undefined, { categories: STAGES })).toBe(`${reason}.*\n${rows}`);
  });

  it('also when the flow levels have no unit that can be read', async () => {
    const text = await run(status(2.35, 'kcfs', -999, 'ft'), undefined, { flowUnits: undefined, categories: MCXI3_FLOWS });
    expect(text).toBe(
      "*This server cannot compare this forecast with NOAA's thresholds for this gauge, so no flood level is marked here. " +
        `That is not an all-clear: see NOAA's category above.*\n${rows}`
    );
  });

  it('and not when it was compared, or when NOAA publishes no level', async () => {
    expect(await run(status(2.35, 'kcfs', -999, 'ft'), undefined, { categories: MCXI3_FLOWS })).toBe(`${rows} 🔴🔴 MAJOR`);
    expect(await run(status(2.35, 'kcfs', -999, 'ft'), undefined, { categories: { action: { stage: -9999, flow: 0 } } })).toBe(rows);
  });
});

describe('a reading just under the action level', () => {
  const line = async (observed: GaugeStatus, action: { stage?: number; flow?: number } = { stage: 9, flow: 9000 }, flowUnits = 'cfs') => {
    const flood = { flowUnits, categories: { action } };
    return /% of|\*\*Current .*/.exec(section(await gaugeBlock(made(observed, undefined, flood)), 'Flood Stages'))?.[0];
  };

  it.each([
    [8.97, '**Current stage is 99.6% of action stage**'],
    [8.99, '**Current stage is 99.8% of action stage**'],
    [8.95, '**Current stage is 99% of action stage**'],
    [8.999, '**Current stage is 100% of action stage**'],
    [9, '**Current stage is 100% of action stage**'],
    // Prints as 9.00 ft and counts as ACTION, so it stays 100%.
    [8.996, '**Current stage is 100% of action stage**'],
    [9.03, '**Current stage is 100% of action stage**'],
    [0, '**Current stage is 0% of action stage**']
  ])('stage %s ft', async (stage, expected) => {
    expect(await line(status(stage, 'ft', -999, 'kcfs'))).toBe(expected);
  });

  // The zero of a gauge is a chosen height: St. Louis read `-24% of action stage` at -2.65 ft.
  it.each([[-0.02], [-2.65]])('stage %s ft has no percentage and keeps its flood status', async stage => {
    const observed = status(stage, 'ft', -999, 'kcfs');
    expect(await line(observed)).toBeUndefined();
    const block = await gaugeBlock(made(observed, undefined, { categories: { action: { stage: 9 } } }));
    expect(block).toContain(`**River Stage:** ${stage.toFixed(2)} ft`);
    expect(block).toContain('**Flood Category:**');
    expect(section(block, 'Flood Stages')).toContain('**Action Stage:** 9.0 ft');
  });

  it('a flow', async () => {
    expect(await line(status(8.97, 'kcfs', 4, 'ft'))).toBe('**Current flow is 99.6% of action flow**');
  });

  // Exact tenths, which a floating-point quotient puts just under.
  it.each([
    [32.37, 32.5, '99.6%'],
    [32.36, 32.5, '99.5%'],
    [32.33, 32.5, '99%'],
    [44.91, 45, '99.8%'],
    [9.95, 10, '99.5%'],
    [9.94, 10, '99%'],
    [999.99, 1000, '99.9%']
  ])('%s of %s', async (reading, level, percent) => {
    expect(await line(status(reading, 'ft', -999, 'kcfs'), { stage: level })).toBe(`**Current stage is ${percent} of action stage**`);
    expect(await line(status(reading, 'kcfs', 4, 'ft'), { flow: level }, 'kcfs')).toBe(`**Current flow is ${percent} of action flow**`);
  });

  // The reading prints in tenths under 0.5 cfs, and as "under 0.1 cfs" below that.
  it.each([
    [0.4, 0.4, '100%'],
    [0.3988, 0.4, '100%'],
    [0.4021, 0.4, '101%'],
    // Over the level as sent, though it prints as 0.4 cfs.
    [0.442, 0.43, '103%'],
    [0.4, 0.401, '99.7%'],
    [0.2, 0.4, '50%'],
    [0.04, 0.04, '100%'],
    [0.0399, 0.04, '99.7%'],
    [0.04, 0.4, '10%'],
    [0.04, 9000, 'under 1%'],
    [0.4, 9000, '0%'],
    [0, 9000, '0%']
  ])('a small flow: %s cfs of %s', async (flow, level, percent) => {
    const expected = `**Current flow is ${percent} of action flow**`;
    expect(await line(status(flow, 'cfs', 4, 'ft'), { flow: level })).toBe(expected);
    if (level < 1) expect(await line(status(flow / 1000, 'kcfs', 4, 'ft'), { flow: level })).toBe(expected);
  });
});

describe('the units of the flood levels', () => {
  const table = async (flood: Partial<Flood>) => section(await gaugeBlock(made(status(6.75, 'kcfs', 9.1, 'ft'), undefined, flood)), 'Flood Stages');

  it('prints a level in kcfs as published, and compares it', async () => {
    expect(await table({ flowUnits: 'kcfs', categories: { action: { flow: 13.5 } } })).toBe('**Action Stage:** 13.5 kcfs\n\n**Current flow is 50% of action flow**');
  });

  it('prints a level with no unit or another unit, and gives no percentage', async () => {
    expect(await table({ flowUnits: undefined, categories: { action: { flow: 13500 } } })).toBe('**Action Stage:** 13500 (no unit given)');
    expect(await table({ flowUnits: 'm3/s\n# x', categories: { action: { flow: 13500.5 } } })).toBe('**Action Stage:** 13500.5 m3/s # x');
  });

  it('gives no percentage of a stage to a flow', async () => {
    expect(await table({ categories: { action: { stage: 9, flow: -9999 } } })).toBe('**Action Stage:** 9.0 ft');
    expect(await table({ categories: { action: { stage: 9, flow: 0 } } })).toBe('**Action Stage:** 9.0 ft');
  });
});

describe('the trend stands on the line of its own quantity', () => {
  const rising = { observed: series('kcfs', 'ft', ['2026-12-26T19:30:00Z', 2, 4], ['2026-12-26T22:30:00Z', -999, 4], ['2026-12-27T01:30:00Z', 2.5, 4]) };

  it('alone where that line is absent', async () => {
    const block = await gaugeBlock(made(status(-999, 'kcfs', 4.5, 'ft'), undefined, undefined, rising));
    expect(section(block, 'Current Conditions')).toContain('**River Stage:** 4.50 ft\n**Trend:** ↗ rising (+500 cfs / 6h)\n**Flood Category:**');
  });

  it('also with no current observation', async () => {
    const block = await gaugeBlock(made(status(-999, '', -999, '', { validTime: '0001-01-01T00:00:00Z' }), undefined, undefined, rising));
    expect(section(block, 'Current Conditions')).toBe('*No current observations available*\n**Trend:** ↗ rising (+500 cfs / 6h)');
  });
});

describe('a reading whose time names no moment', () => {
  it.each([['the year-1 placeholder', '0001-01-01T00:00:00Z'], ['an empty text', '']])(
    '%s: no reading, and no percentage of it',
    async (_label, validTime) => {
      const block = await gaugeBlock(made(status(4.5, 'ft', 2.35, 'kcfs', { validTime }), undefined, { categories: STAGES }, {
        forecast: series('ft', 'kcfs', [validTime, 26, 9])
      }));
      expect(section(block, 'Current Conditions')).toBe('*No current observations available*');
      expect(section(block, 'Flood Stages')).toBe('**Action Stage:** 9.0 ft\n**Minor Flood:** 14.0 ft\n**Moderate Flood:** 20.0 ft\n**Major Flood:** 25.0 ft');
      expect(block).not.toContain('### Forecast Series');
    }
  );
});

describe('a damaged series', () => {
  const observed = status(4.5, 'ft', 2.35, 'kcfs');
  const see = "That is not an all-clear: see NOAA's category above.*";
  const sent = (data: unknown): StageFlowSeries => ({ primaryUnits: 'ft', secondaryUnits: 'kcfs', data }) as StageFlowSeries;
  const run = async (stageflow: unknown) => gaugeBlock(made(observed, undefined, { categories: STAGES }, stageflow as NWPSStageFlowResponse));
  const at = (validTime: unknown, primary: unknown, secondary: unknown = 2) => ({ validTime, primary, secondary });

  it.each([['an object', sent({})], ['a text', sent('none')], ['a number', sent(0)], ['a series that is a text', 'none'], ['a series that is a list', []]])(
    'with no list of points (%s) says so', async (_label, bad) => {
      const block = await run({ observed: bad, forecast: bad });
      expect(section(block, 'Current Conditions')).toBe(
        '**Observed:** Dec 26, 2026, 8:30 PM\n**River Stage:** 4.50 ft\n**Flow Rate:** 2.35 kcfs (2350 cfs)\n' +
          '*NOAA sent an observed series that this server cannot read, so no trend is given. That is not an all-clear.*\n**Flood Category:** ✅ NO FLOODING'
      );
      expect(section(block, 'Forecast Series')).toBe(
        `*NOAA sent a forecast series that this server cannot read, so none of it is listed and no flood level is marked. ${see}`
      );
    }
  );

  it('keeps the points that can be read and counts the others', async () => {
    const block = await run({
      observed: sent([null, at('2026-12-26T19:30:00Z', 4.1), 'x', at('2026-12-27T01:30:00Z', 4.5)]),
      forecast: sent([null, at('2026-12-27T06:00:00Z', 15), 7, [], at('2026-12-27T12:00:00Z', '26'), at('2026-12-27T18:00:00Z', 5, 'x')])
    });
    expect(section(block, 'Current Conditions')).toContain(
      '**River Stage:** 4.50 ft  ↗ rising (+0.4 ft / 6h)\n**Flow Rate:** 2.35 kcfs (2350 cfs)\n' +
        '*NOAA sent 2 observed points that this server cannot read. They are left out. That is not an all-clear.*\n'
    );
    expect(section(block, 'Forecast Series')).toBe(
      '- **Dec 27, 2026, 1:00 AM:** 15.00 ft 🟠 MINOR\n- **Dec 27, 2026, 1:00 PM:** 5.00 ft\n' +
        `*NOAA sent 4 forecast points that this server cannot read. They are not listed. ${see}`
    );
  });

  it('has a section when it holds one damaged point alone', async () => {
    const block = await run({ observed: sent([null]), forecast: sent([null]) });
    expect(section(block, 'Current Conditions')).toContain('*NOAA sent 1 observed point that this server cannot read. It is left out. That is not an all-clear.*\n');
    expect(section(block, 'Forecast Series')).toBe(`*NOAA sent 1 forecast point that this server cannot read. It is not listed. ${see}`);
  });

  it('says both when the unit cannot be read either', async () => {
    const bad = { data: [null, at('2026-12-27T06:00:00Z', 26)] };
    const block = await run({ observed: bad, forecast: bad });
    expect(section(block, 'Current Conditions')).toContain(
      '*NOAA sent 1 observed point that this server cannot read. It is left out. That is not an all-clear.*\n' +
        '*NOAA sent 1 observed point with a unit that this server cannot read. It is not listed, and no trend is given. That is not an all-clear.*\n'
    );
    expect(section(block, 'Forecast Series')).toBe(
      `*NOAA sent 1 forecast point with a unit that this server cannot read. It is not listed, and no flood level is marked. ${see}\n` +
        `*NOAA sent 1 forecast point that this server cannot read. It is not listed. ${see}`
    );
  });

  it.each([['null', null], ['no list', {}], ['a list that is null', sent(null)], ['an empty list', sent([])], ['a point with no time', sent([at('0001-01-01T00:00:00Z', 'x')])]])(
    'is not one that is absent or empty (%s)', async (_label, empty) => {
      const block = await run({ observed: empty, forecast: empty });
      expect(block).not.toContain('NOAA sent');
      expect(block).not.toContain('### Forecast Series');
    }
  );

  it.each([
    ['a forecast with no list', { forecast: sent({}) }, { flood: { stageUnits: 'ft', categories: STAGES } }],
    ['a point that is null', { observed: sent([null]), forecast: sent([null]) }, {}],
    ['answers that are null', null, null]
  ])('does not cost the other gauge its report: %s', async (_label, stageflow, detail) => {
    const gauges = [made(observed, undefined, undefined).list, { ...made(observed, undefined, undefined).list, lid: 'GOOD1', name: 'Good River' }];
    const good = { categories: STAGES, stageUnits: 'ft', flowUnits: 'cfs' };
    const result = await handleGetRiverConditions(
      { ...KENNEBEC, radius: 1, source: 'noaa', detail: 'full' },
      {
        getNWPSGaugesInBoundingBox: async () => gauges,
        getNWPSGauge: async (lid: string) => (lid === 'GOOD1' ? { ...gauges[1], flood: good } : detail),
        getNWPSStageFlow: async (lid: string) => (lid === 'GOOD1' ? { forecast: series('ft', 'kcfs', ['2026-12-27T06:00:00Z', 15, 2]) } : stageflow)
      } as never,
      {} as never,
      {} as never
    );
    expect(result.isError).toBeUndefined();
    const text = norm(result.content[0].text);
    expect(text).toContain('## Made River\n');
    expect(text.split('## Good River\n')[1]).toContain('**Major Flood:** 25.0 ft');
    expect(text.split('## Good River\n')[1]).toContain('- **Dec 27, 2026, 1:00 AM:** 15.00 ft 🟠 MINOR\n');
  });
});

describe('a time that was sent and cannot be read', () => {
  const TIMES: Array<[string, string]> = [['30 February', '2026-02-30T01:30:00Z'], ['no zone', '2026-12-27T01:30:00'], ['a word', 'soon']];
  const CATEGORIES: Array<[string, string]> = [
    ['no_flooding', '⚪ NO FLOODING'], ['action', '🟡 ACTION'], ['minor', '🟠 MINOR'], ['moderate', '🔴 MODERATE'], ['major', '🔴🔴 MAJOR']
  ];
  const undated = CATEGORIES.map(([category, text]) => [category, `${text} (it is not known for what time)`] as const);
  const cases = TIMES.flatMap(([label, time]) => [...undated, ['not_defined', '⚪ no category published'] as const].map(c => [label, c[0], time, c[1]] as const));

  it.each(cases)('%s, %s: the category stays, and no value', async (_label, floodCategory, validTime, text) => {
    const over = { validTime, floodCategory };
    const block = await gaugeBlock(made(status(15.5, 'ft', 2.35, 'kcfs', over), status(26, 'ft', 9, 'kcfs', over), { categories: STAGES }));
    expect(section(block, 'Current Conditions')).toBe(
      `*NOAA sent a reading with a time that this server cannot read, so its values are not shown.*\n**Flood Category:** ${text}`
    );
    expect(section(block, 'Flood Stages')).toBe('**Action Stage:** 9.0 ft\n**Minor Flood:** 14.0 ft\n**Moderate Flood:** 20.0 ft\n**Major Flood:** 25.0 ft');
    expect(section(block, 'Forecast')).toBe(
      `*NOAA sent a forecast with a time that this server cannot read, so its values are not shown.*\n**Forecasted Category:** ${text}`
    );
  });

  it('stays silent when the status has no value', async () => {
    const empty = { validTime: '2026-02-30T01:30:00Z', floodCategory: 'obs_not_current' };
    const block = await gaugeBlock(made(status(-999, '', -999, '', empty), status(-999, '', -999, '', empty), undefined));
    expect(section(block, 'Current Conditions')).toBe('*No current observations available*');
    expect(block).not.toContain('### Forecast');
  });

  it('keeps the trend of the series, which has times of its own', async () => {
    const block = await gaugeBlock(made(status(4.5, 'ft', 2, 'kcfs', { validTime: 'soon' }), undefined, undefined, {
      observed: series('ft', 'kcfs', ['2026-12-26T19:30:00Z', 4.1, 2], ['2026-12-27T01:30:00Z', 4.5, 2])
    }));
    expect(section(block, 'Current Conditions')).toContain('not shown.*\n**Trend:** ↗ rising (+0.4 ft / 6h)\n**Flood Category:** ⚪ NO FLOODING (');
  });
});

describe('a stage-first gauge', () => {
  const observedSeries = series('ft', 'kcfs', ['2026-12-26T19:30:00Z', 3.9, 90], ['2026-12-27T01:30:00Z', 4.5, 99]);
  const forecastSeries = series('ft', 'kcfs', ['2026-12-27T06:00:00Z', 8.994, 99], ['2026-12-27T12:00:00Z', 14.2, 99], ['2026-12-27T18:00:00Z', -999, 99]);

  it('has the text of v1.119.0, although its flow is far above the published flow levels', async () => {
    const block = await gaugeBlock(made(status(4.5, 'ft', 99, 'kcfs'), status(14.2, 'ft', 99, 'kcfs', { ...later, floodCategory: 'minor' }), {
      categories: { action: { stage: 9, flow: 50 }, minor: { stage: 14, flow: 500 }, moderate: { stage: 20, flow: 5000 }, major: { stage: 25, flow: 50000 } }
    }, { observed: observedSeries, forecast: forecastSeries }));
    expect(block).toBe(V1_119_0);
  });

  it.each([
    ['no_flooding', "That is not an absence of flood risk — the **Flood Category:** line above comes from NOAA's own status.*", ": see NOAA's category above"],
    ['not_defined', 'It publishes no flood category for it either. That is not an all-clear: nothing here says whether this river is in flood.*', '']
  ])('shows flow levels only when NOAA publishes no other, and says that nothing is compared (%s)', async (floodCategory, caution, see) => {
    const block = await gaugeBlock(made(status(4.5, 'ft', 99, 'kcfs', { floodCategory }), undefined, { categories: MCXI3_FLOWS }, { forecast: forecastSeries }));
    expect(section(block, 'Flood Stages')).toBe('**Action Stage:** 9000 cfs\n**Minor Flood:** 13000 cfs\n**Moderate Flood:** 18000 cfs\n**Major Flood:** 22000 cfs' +
      `\n\n*NOAA publishes these levels as flows only, so the stage of this gauge is not compared with them. ${caution}`);
    expect(section(block, 'Forecast Series')).toBe(
      `*The points with a stage have no flood level marked here, because NOAA's thresholds for this gauge are flows. That is not an all-clear${see}.*\n` +
        '- **Dec 27, 2026, 1:00 AM:** 8.99 ft\n- **Dec 27, 2026, 7:00 AM:** 14.20 ft\n' +
        '*1 forecast point has no stage and is not listed. That is not an all-clear. Its level: Dec 27, 2026, 1:00 PM, 99000 cfs 🔴🔴 MAJOR.*');
  });
});

/** Written by the v1.119.0 build from the same bodies, but for the last line: the point with no stage is counted since. */
const V1_119_0 = `## Made River

**Distance:** 0.0 km (0.0 mi)
**Location:** ME
**Coordinates:** 44.7635, -69.7183
**Gauge ID:** MADE1
**Status:** ✅ Active

### Current Conditions
**Observed:** Dec 26, 2026, 8:30 PM
**River Stage:** 4.50 ft  ↗ rising (+0.6 ft / 6h)
**Flow Rate:** 99.00 kcfs (99000 cfs)
**Flood Category:** ✅ NO FLOODING

### Flood Stages
**Action Stage:** 9.0 ft
**Minor Flood:** 14.0 ft
**Moderate Flood:** 20.0 ft
**Major Flood:** 25.0 ft

**Current stage is 50% of action stage**

### Forecast
**Valid Time:** Dec 27, 2026, 1:00 AM
**Forecasted Stage:** 14.20 ft
**Forecasted Flow:** 99.00 kcfs
**Forecasted Category:** 🟠 MINOR

### Forecast Series
- **Dec 27, 2026, 1:00 AM:** 8.99 ft
- **Dec 27, 2026, 7:00 AM:** 14.20 ft 🟠 MINOR
*1 forecast point has no stage and is not listed. That is not an all-clear. Its level: Dec 27, 2026, 1:00 PM, 99000 cfs 🔴🔴 MAJOR.*
`;
