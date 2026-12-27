/**
 * US river crests whose height or flow was not recorded, and flood stages with two decimals, through
 * `handleGetRiverConditions`.
 *
 * NWPS writes -1 and -0.999 for a crest height that is not on record, and -1 for a flow. The answer showed them as
 * `-1.00 ft` and `(-1 cfs)`. A flood stage of 7.45 ft was printed as 7.5 ft. The rows are copied from NOAA's own bodies of December 2026 (G48), except where a test
 * says that they are made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { GaugeStatus, HistoricCrest, NWPSGauge, NWPSStageFlowResponse } from '../../src/types/noaa.js';

type Flood = NonNullable<NWPSGauge['flood']>;
type Detail = 'standard' | 'full';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-12-27T02:20:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

const none = { stage: -9999, flow: -9999 };
const crest = (occurredTime: string, stage: number, flow?: number): HistoricCrest => ({ occurredTime, stage, flow });

/** A gauge that sends stage first, at the place of SNAW1. */
function gaugeWith(flood: Flood, observed: Partial<GaugeStatus> = {}): NWPSGauge {
  return {
    lid: 'SNAW1',
    name: 'Snohomish River at Snohomish',
    latitude: 47.9127333,
    longitude: -122.1064583,
    state: { abbreviation: 'WA', name: 'Washington' },
    status: {
      observed: {
        primary: 19.3,
        primaryUnit: 'ft',
        secondary: 27.4,
        secondaryUnit: 'kcfs',
        floodCategory: 'no_flooding',
        validTime: '2026-12-27T02:00:00Z',
        ...observed
      }
    },
    flood: { stageUnits: 'ft', flowUnits: 'cfs', ...flood }
  };
}

async function answer(gauge: NWPSGauge, detail: Detail = 'standard', series?: NWPSStageFlowResponse): Promise<string> {
  const { flood, ...listed } = gauge;
  const noaa = {
    getNWPSGaugesInBoundingBox: async () => [listed],
    getNWPSGauge: async () => ({ ...listed, flood }),
    getNWPSStageFlow: async () => {
      if (!series) throw new Error('no series in this test');
      return series;
    }
  };
  const result = await handleGetRiverConditions(
    { latitude: gauge.latitude, longitude: gauge.longitude, radius: 1, source: 'noaa', detail },
    noaa as never,
    {} as never,
    {} as never
  );
  expect(result.isError).toBeUndefined();
  return result.content[0].text;
}

/** One `### …` section of the only gauge, without its heading. */
function section(text: string, heading: string): string {
  const parts = text.split(`### ${heading}\n`);
  expect(parts).toHaveLength(2);
  return parts[1].split(/\n(?:### |---\n)/)[0].trimEnd();
}

const crests = async (recent: HistoricCrest[], detail?: Detail): Promise<string> =>
  section(await answer(gaugeWith({ crests: { recent } }), detail), 'Recent Historic Crests');

describe('a crest with no height on record', () => {
  it('MMRW1: shows the flow alone', async () => {
    const recent = [
      crest('2025-12-18T15:00:00Z', -1, 9100),
      crest('2025-12-14T15:00:00Z', -1, 10300),
      crest('1995-12-02T00:00:00Z', -1, 14700)
    ];
    expect(await crests(recent)).toBe('- **2025:** 9100 cfs\n- **2025:** 10300 cfs\n- **1995:** 14700 cfs');
  });

  it('CRNZ1: -0.999 is the same mark', async () => {
    expect(await crests([crest('1938-04-18T00:00:00Z', -0.999, 38800)])).toBe('- **1938:** 38800 cfs');
  });

  it('counts toward the limit of 3, so no older crest takes its place', async () => {
    const recent = [
      crest('2025-12-18T15:00:00Z', -1, 9100),
      crest('2025-12-14T15:00:00Z', -1, 10300),
      crest('1995-12-02T00:00:00Z', -1, 14700),
      crest('1990-01-09T00:00:00Z', -1, 14100)
    ];
    const three = '- **2025:** 9100 cfs\n- **2025:** 10300 cfs\n- **1995:** 14700 cfs';
    expect(await crests(recent)).toBe(three);
    expect(await crests(recent, 'full')).toBe(`${three}\n- **1990:** 14100 cfs`);
  });
});

describe('a crest with no flow on record', () => {
  it('SNAW1: shows the height alone, and the row before it keeps its flow', async () => {
    const recent = [crest('2025-12-18T01:00:00Z', 27.77, 62933), crest('2025-12-11T17:30:00Z', 34.15, -1)];
    expect(await crests(recent)).toBe('- **2025:** 27.77 ft (62933 cfs)\n- **2025:** 34.15 ft');
  });

  it('-0.999 is the same mark for a flow (made up, on record for heights only)', async () => {
    expect(await crests([crest('2025-12-18T15:00:00Z', 34.15, -0.999)])).toBe('- **2025:** 34.15 ft');
  });
});

describe('a height of 0 or below that is a height (made up, no crest on record has one)', () => {
  it('prints with its flow', async () => {
    const recent = [
      crest('2020-01-02T00:00:00Z', -2.2, 500),
      crest('2019-01-02T00:00:00Z', -1.5, 400),
      crest('2018-01-02T00:00:00Z', 0, 300)
    ];
    expect(await crests(recent)).toBe(
      '- **2020:** -2.20 ft (500 cfs)\n- **2019:** -1.50 ft (400 cfs)\n- **2018:** 0.00 ft (300 cfs)'
    );
  });

  it.each([[-9999], [0], [-1], [-0.999], [undefined]])('-1 ft with the flow %s prints as sent', async flow => {
    expect(await crests([crest('2020-01-02T00:00:00Z', -1, flow)])).toBe('- **2020:** -1.00 ft');
  });

  it('a current reading of -1 ft is a reading, as at the tide gauge CCHF1', async () => {
    const text = await answer(gaugeWith({ categories: { action: none } }, { primary: -1, secondary: -999 }));
    expect(section(text, 'Current Conditions')).toContain('**River Stage:** -1.00 ft');
  });
});

describe("a flood stage with NOAA's own decimals", () => {
  const VALID = '2026-12-27T06:00:00Z';
  /** A forecast series of one made-up point. */
  const forecastOf = (primary: number, primaryUnits: string, secondary: number, secondaryUnits: string): NWPSStageFlowResponse => ({
    forecast: {
      primaryUnits,
      secondaryUnits,
      data: [{ validTime: VALID, generatedTime: '2026-12-27T00:00:00Z', primary, secondary }]
    }
  }) as NWPSStageFlowResponse;

  it('SSWU1, which sends flow first: all three levels, and the mark of a point that has a stage only', async () => {
    const gauge = gaugeWith(
      {
        categories: {
          major: { stage: 7.45, flow: 2786 },
          moderate: { stage: 7.15, flow: 2596 },
          minor: { stage: 6.84, flow: 2404 },
          action: { stage: -9999, flow: 2000 }
        }
      },
      { primary: 0.076, primaryUnit: 'kcfs', secondary: 1.2, secondaryUnit: 'ft' }
    );
    const text = await answer(gauge, 'full', forecastOf(-999, 'kcfs', 7.46, 'ft'));
    expect(section(text, 'Flood Stages')).toContain(
      '**Action Stage:** 2000 cfs\n**Minor Flood:** 6.84 ft / 2404 cfs\n' +
        '**Moderate Flood:** 7.15 ft / 2596 cfs\n**Major Flood:** 7.45 ft / 2786 cfs\n'
    );
    expect(text).toContain(':** 7.46 ft 🔴🔴 MAJOR\n');
  });

  it('BMTW1, a tide gauge: 2.37 ft is over the minor level that is printed', async () => {
    const gauge = gaugeWith({
      categories: { major: { stage: 3.7, flow: -9999 }, moderate: { stage: 3, flow: -9999 }, minor: { stage: 2.36, flow: -9999 }, action: none }
    });
    const text = await answer(gauge, 'full', forecastOf(2.37, 'ft', -999, 'kcfs'));
    expect(section(text, 'Flood Stages')).toBe('**Minor Flood:** 2.36 ft\n**Moderate Flood:** 3.0 ft\n**Major Flood:** 3.7 ft');
    expect(text).toContain(':** 2.37 ft 🟠 MINOR\n');
  });

  it('keeps one decimal where that is the number', async () => {
    const text = await answer(gaugeWith({ categories: { action: { stage: 9.1, flow: -9999 }, minor: { stage: 17, flow: -9999 } } }));
    expect(section(text, 'Flood Stages')).toContain('**Action Stage:** 9.1 ft\n**Minor Flood:** 17.0 ft\n');
  });
});
