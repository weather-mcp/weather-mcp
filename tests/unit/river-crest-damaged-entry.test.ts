/**
 * A damaged list of past crests at a US river gauge, through `handleGetRiverConditions`.
 *
 * A `null` in `flood.crests.recent` threw, and the one catch around the list then replaced the whole answer with an
 * error: the flood category of that gauge and of every other gauge was lost. All rows here are made up, and no
 * recorded NOAA body is known to have such an entry (G48).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { HistoricCrest, NWPSGauge, NWPSStageFlowResponse } from '../../src/types/noaa.js';

type Flood = NonNullable<NWPSGauge['flood']>;
type Detail = 'standard' | 'full';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-12-27T02:20:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

const NEAR = 'Near River at Damaged';
const FAR = 'Far River at Whole';
const good: HistoricCrest = { occurredTime: '2025-12-12T00:00:00Z', stage: 34.15, flow: 62933 };
const GOOD_LINE = '- **2025:** 34.15 ft (62933 cfs)';
const FAR_CREST = '### Recent Historic Crests\n- **1996:** 32.50 ft (51000 cfs)\n';
const STAGES =
  '### Flood Stages\n**Action Stage:** 15.0 ft\n**Minor Flood:** 17.0 ft\n**Moderate Flood:** 18.0 ft\n**Major Flood:** 19.0 ft\n';
const MAJOR_LINE = /^\*\*Flood Category:\*\* .*MAJOR/m;

/** The crest list as NOAA could send it: the declared type does not hold for a damaged one. */
const damaged = (recent: unknown): Partial<Flood> => ({ crests: { recent: recent as unknown as HistoricCrest[] } });

const floodWith = (extra: Partial<Flood>): Flood => ({
  stageUnits: 'ft',
  flowUnits: 'cfs',
  categories: {
    action: { stage: 15, flow: -9999 },
    minor: { stage: 17, flow: -9999 },
    moderate: { stage: 18, flow: -9999 },
    major: { stage: 19, flow: -9999 }
  },
  ...extra
});

const listed = (lid: string, name: string, latitude: number): NWPSGauge => ({
  lid,
  name,
  latitude,
  longitude: -122.1,
  state: { abbreviation: 'WA', name: 'Washington' },
  status: {
    observed: {
      primary: 19.3,
      primaryUnit: 'ft',
      secondary: 27.4,
      secondaryUnit: 'kcfs',
      floodCategory: 'major',
      validTime: '2026-12-27T02:00:00Z'
    }
  }
});

/** The answer for two gauges in major flood. `near` is the flood data of the nearer one; the list has none, as in production. */
async function run(near: Partial<Flood>, detail: Detail, series?: NWPSStageFlowResponse) {
  const gauges = [listed('NEAR1', NEAR, 47.91), listed('FARR1', FAR, 47.915)];
  const flood: Record<string, Flood> = {
    NEAR1: floodWith(near),
    FARR1: floodWith({ crests: { recent: [{ occurredTime: '1996-02-09T00:00:00Z', stage: 32.5, flow: 51000 }] } })
  };
  const noaa = {
    getNWPSGaugesInBoundingBox: async () => gauges,
    getNWPSGauge: async (lid: string) => ({ ...gauges.find(gauge => gauge.lid === lid), flood: flood[lid] }),
    getNWPSStageFlow: async (lid: string) => {
      if (!series || lid !== 'NEAR1') throw new Error('no series in this test');
      return series;
    }
  };
  return handleGetRiverConditions(
    { latitude: 47.91, longitude: -122.1, radius: 5, source: 'noaa', detail },
    noaa as never,
    {} as never,
    {} as never
  );
}

/** One gauge's block, from its heading to the line that ends it. */
function block(text: string, name: string): string {
  const parts = text.split(`## ${name}\n`);
  expect(parts).toHaveLength(2);
  return parts[1].split('\n---\n')[0];
}

/**
 * Both blocks, after a check that neither gauge lost its flood category, its flood stages or its neighbour, and that
 * the whole answer is the one for the `readable` crests alone: nothing is said about an entry that was left out.
 */
async function blocks(recent: unknown, readable: HistoricCrest[], detail: Detail): Promise<{ near: string; far: string }> {
  const result = await run(damaged(recent), detail);
  expect(result.isError).toBeUndefined();
  expect(result).toEqual(await run(damaged(readable), detail));
  const both = { near: block(result.content[0].text, NEAR), far: block(result.content[0].text, FAR) };
  for (const text of [both.near, both.far]) {
    expect(text).toMatch(MAJOR_LINE);
    expect(text).toContain(STAGES);
  }
  expect(`${both.far}\n`).toContain(FAR_CREST);
  return both;
}

describe('an entry of the crest list that is no object', () => {
  it.each([
    ['before', [null, good]],
    ['after', [good, null]]
  ])('null %s a good crest: both gauges stay, and the good crest prints', async (_where, recent) => {
    const { near } = await blocks(recent, [good], 'full');
    expect(near.split('### Recent Historic Crests\n')[1]?.trimEnd()).toBe(GOOD_LINE);
  });

  it('null alone: that gauge has no crest section, and the other keeps its own', async () => {
    const { near } = await blocks([null], [], 'full');
    expect(near).not.toContain('Historic Crests');
  });

  it('does not use up the limit of 3 at standard', async () => {
    const { near } = await blocks([null, null, null, good], [good], 'standard');
    expect(near.split('### Recent Historic Crests\n')[1]?.trimEnd()).toBe(GOOD_LINE);
  });
});

it('a crest list that is no list counts as no crests', async () => {
  const { near } = await blocks({ length: 1 }, [], 'full');
  expect(near).not.toContain('Historic Crests');
});

describe('a crest whose time is no text', () => {
  it.each([
    ['an object that cannot become text', { toString: null }],
    ['a list with a date in it', ['2025-05-01']]
  ])('%s: that crest is left out', async (_what, occurredTime) => {
    const { near } = await blocks([{ stage: 12.34, occurredTime }, good], [good], 'full');
    expect(near.split('### Recent Historic Crests\n')[1]?.trimEnd()).toBe(GOOD_LINE);
  });
});

describe('the neighbouring lists', () => {
  it('null in the lists that this server does not read changes nothing', async () => {
    const plain = await run({ crests: { recent: [good] } }, 'full');
    const extra = {
      crests: { recent: [good], historic: [null] },
      lowWaters: { historic: [null] },
      impacts: [null]
    } as unknown as Partial<Flood>;
    const withNulls = await run(extra, 'full');
    expect(plain.content[0].text).toContain(GOOD_LINE);
    expect(withNulls).toEqual(plain);
  });

  it('null in the forecast series is still counted and named', async () => {
    const series = {
      forecast: {
        primaryUnits: 'ft',
        secondaryUnits: 'kcfs',
        data: [null, { validTime: '2026-12-27T12:00:00Z', generatedTime: '2026-12-27T00:00:00Z', primary: 20, secondary: 28 }]
      }
    } as unknown as NWPSStageFlowResponse;
    const result = await run({}, 'full', series);
    expect(result.isError).toBeUndefined();
    const line = block(result.content[0].text, NEAR).split('\n').filter(text => text.includes('cannot read'));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain('1 forecast point that this server cannot read');
    expect(line[0]).toContain('not an all-clear');
  });
});
