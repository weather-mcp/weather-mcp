/**
 * Three gaps of `get_river_conditions`: one unreadable Canadian reading, a place abroad inside the US boxes, and a
 * forecast flow under 0.5 cfs. No network: every source is a stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { deriveFloodLevel } from '../../src/utils/nwpsReading.js';
import type { FloodCategories, NWPSGauge, StageFlowSeries } from '../../src/types/noaa.js';
import type { EcccReadingResult } from '../../src/utils/ecccGauges.js';
import { nominatimFailing, nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = '2026-12-31T18:00:00Z';
const MONTERREY = { latitude: 25.67, longitude: -100.31 };
const FREEPORT = { latitude: 26.53, longitude: -78.7 };
const SAN_JUAN = { latitude: 18.4, longitude: -66.1 };
const TORONTO = { latitude: 43.7, longitude: -79.5 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

const answer = async (...args: Parameters<typeof handleGetRiverConditions>): Promise<{ text: string; isError?: boolean }> => {
  const result = await handleGetRiverConditions(...args);
  return { text: result.content[0].text, isError: result.isError };
};

describe('Canada: a reading that cannot be read', () => {
  const stations = ['A1', 'B2', 'C3'].map((stationNumber, i) => ({
    stationNumber, name: `RIVER ${stationNumber}`, province: 'ON', latitude: TORONTO.latitude + i * 0.01, longitude: TORONTO.longitude
  }));
  const good = { observedAt: '2026-12-31T17:55:00Z', level: 2.5, discharge: 3 };
  const ask = (readings: Record<string, EcccReadingResult>) => answer(
    { ...TORONTO, source: 'eccc', units: 'metric' }, {} as never, {} as never, {} as never, undefined, undefined, undefined,
    {
      getStations: async () => ({ stations, truncated: false }),
      getLatestReadings: async () => new Map(Object.entries(readings))
    } as never
  );

  it.each([
    ['a failed request', { B2: 'unread' as const }],
    ['a time an hour ahead', { B2: { ...good, observedAt: '2026-12-31T19:00:00Z' } }],
    ['a station that the answer does not hold', {}]
  ])('%s: the others are shown, and its station says so', async (_label, bad) => {
    const { text, isError } = await ask({ A1: good, ...bad, C3: good });
    expect(isError).toBeUndefined();
    expect(text).toContain('**Found 3 ECCC hydrometric stations**');
    expect(text).toContain('⚠️ *The latest reading of 1 of the 3 stations below could not be read. The water there may be high — this is not an all-clear.*');
    const block = text.split('### ').find(part => part.startsWith('RIVER B2'));
    expect(block).toBe(
      'RIVER B2 (B2) — ON\n- **Distance:** 1.1 km (0.7 mi)\n- **Level and discharge:** could not be read, so not known. That is not an all-clear.\n\n'
    );
    expect(text.match(/2\.50 m above the station datum/g)).toHaveLength(2);
  });

  it.each([
    ['all unread', { A1: 'unread' as const, B2: 'unread' as const, C3: 'unread' as const }],
    ['one ahead of the clock, the others with none', { A1: { ...good, observedAt: '2026-12-31T19:00:00Z' }, B2: null, C3: null }]
  ])('no station with a reading and one that could not be read is an error: %s', async (_label, readings) => {
    await expect(ask(readings)).rejects.toThrow('ECCC hydrometric reading was in an unexpected format');
  });

  it('says nothing more when every reading was read, also where a station has none', async () => {
    const { text } = await ask({ A1: good, B2: null, C3: null });
    expect(text).not.toContain('could not be read');
    expect(text.match(/not currently reported by this station/g)).toHaveLength(2);
  });
});

describe('auto at a place abroad inside the US boxes', () => {
  const day = (offset: number): string => new Date(Date.parse(NOW) + offset * 86_400_000).toISOString().slice(0, 10);
  const time = Array.from({ length: 38 }, (_, i) => day(i - 31));
  const river = (value: number | null) => vi.fn(async (latitudes: number[], longitudes: number[]) => latitudes.map((latitude, i) => ({
    latitude, longitude: longitudes[i], utc_offset_seconds: 0, timezone: 'UTC', daily_units: { river_discharge: 'm³/s' },
    daily: { time, river_discharge: time.map(() => value) }
  })));
  const gauge = (over: Partial<NWPSGauge> = {}): NWPSGauge =>
    ({ lid: 'BORD1', name: 'Border Gauge', ...MONTERREY, status: {}, ...over }) as NWPSGauge;

  interface Setup { country?: string | null; failing?: boolean; list?: unknown; args?: object; flow?: number | null }
  async function ask(point: { latitude: number; longitude: number }, { country = 'mx', failing, list = [], args = {}, flow = 12 }: Setup = {}) {
    const getRiverDischarge = river(flow);
    const lookup = nominatimWithMock(async () => country);
    const noaa = {
      getNWPSGaugesInBoundingBox: async () => {
        if (list instanceof Error) throw list;
        return list;
      },
      getNWPSGauge: async () => { throw new Error('none'); },
      getNWPSStageFlow: async () => { throw new Error('none'); }
    };
    const result = await answer(
      { ...point, ...args }, noaa as never, {} as never, {} as never,
      { getRiverDischarge } as never, failing ? nominatimFailing() : lookup.service
    );
    return { ...result, getRiverDischarge, reverseCountry: lookup.reverseCountry };
  }

  const NOTE = '*Note: NOAA gauges rivers in the United States and Puerto Rico only, and has no gauge within 50 km of this point. ' +
    'That is not an all-clear: rivers here may be in flood. This answer comes from the flood model.*';

  it.each([['Monterrey', MONTERREY, 'mx'], ['Freeport', FREEPORT, 'bs']])('%s: the flood model, with the note and one lookup', async (_name, point, country) => {
    const { text, isError, reverseCountry } = await ask(point, { country });
    expect(isError).toBeUndefined();
    expect(text).toContain(NOTE);
    expect(text).toContain('Model-estimated river discharge — not gauge observations');
    expect(text).toContain('**Discharge:** 12');
    expect(text).not.toContain('National Water Prediction Service');
    expect(reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('keeps the note where the model has no river', async () => {
    const { text } = await ask(MONTERREY, { flow: null });
    expect(text).toContain('No river data for this location');
    expect(text).toContain(NOTE);
  });

  it('gives the radius that was asked', async () => {
    expect((await ask(MONTERREY, { args: { radius: 120 } })).text).toContain('no gauge within 120 km');
  });

  it('a NOAA gauge in range is still shown', async () => {
    const { text, getRiverDischarge } = await ask(MONTERREY, { list: [gauge()] });
    expect(text).toContain('## Border Gauge');
    expect(getRiverDischarge).not.toHaveBeenCalled();
  });

  it.each<[string, { latitude: number; longitude: number }, Setup, string]>([
    ['a forced noaa', MONTERREY, { args: { source: 'noaa' } }, 'appears to be outside that coverage'],
    ['a failed lookup', MONTERREY, { failing: true }, 'could not be confirmed as inside NWPS coverage'],
    ['no country', MONTERREY, { country: null }, 'No river gauges found within 50 km'],
    ['the US', MONTERREY, { country: 'us' }, 'No river gauges found within 50 km'],
    ['Puerto Rico as us', SAN_JUAN, { country: 'us' }, 'No river gauges found within 50 km'],
    ['Puerto Rico as pr', SAN_JUAN, { country: 'pr' }, 'No river gauges found within 50 km'],
    ['another US territory', SAN_JUAN, { country: 'vi' }, 'appears to be outside that coverage'],
    ['Canada', MONTERREY, { country: 'ca' }, 'appears to be outside that coverage'],
    ['a NOAA list with a gauge that cannot be read', MONTERREY, { list: Object.assign([], { unusable: [null] }) }, 'Not shown: 1 gauge'],
    ['a failed NOAA request', MONTERREY, { list: new Error('down') }, 'Error retrieving river gauge data']
  ])('%s keeps the NOAA answer', async (_label, point, setup, expected) => {
    const { text, getRiverDischarge } = await ask(point, setup);
    expect(text).toContain(expected);
    expect(getRiverDischarge).not.toHaveBeenCalled();
  });
});

describe('US forecast points under 0.5 cfs', () => {
  const flows = (action: number, minor = -9999): FloodCategories =>
    ({ action: { stage: -9999, flow: action }, minor: { stage: -9999, flow: minor } }) as FloodCategories;
  const level = (cfs: number, categories: FloodCategories) =>
    deriveFloodLevel({ first: 'flow', flowKcfs: cfs / 1000, unnamed: [] }, { stageUnits: 'ft', flowUnits: 'cfs', categories } as never).level;

  it.each([
    [0.4, flows(0.4), 'action'],
    [0.36, flows(0.4), 'action'], // prints 0.4 cfs
    [0.34, flows(0.4), null], // prints 0.3 cfs
    [0.4, flows(0.2, 0.3), 'minor'],
    [0.04, flows(0.03), 'action'], // prints "under 0.1 cfs"
    [0.04, flows(0.05), null],
    [0, flows(0.1), null],
    [0.5, flows(1), 'action'] // prints 1 cfs, as before
  ])('%s cfs', (cfs, categories, expected) => {
    expect(level(cfs, categories)).toBe(expected);
  });

  it('never takes a mark away that the whole number gave', () => {
    const rank = [null, 'action', 'minor', 'moderate', 'major'];
    for (let cfs = 0; cfs < 3; cfs += 0.01) {
      for (const action of [0.02, 0.1, 0.25, 0.4, 0.5, 1, 2]) {
        const before = Number(cfs.toFixed(0)) >= action ? 'action' : null;
        expect(rank.indexOf(level(cfs, flows(action)))).toBeGreaterThanOrEqual(rank.indexOf(before));
      }
    }
  });

  it('the forecast series marks the point beside its number', async () => {
    const series = {
      primaryUnits: 'cfs', secondaryUnits: 'ft',
      data: [{ validTime: '2026-12-31T20:00:00Z', primary: 0.4, secondary: -999 }]
    } as unknown as StageFlowSeries;
    const list = { lid: 'TINY1', name: 'Tiny Creek', ...SAN_JUAN, status: {} } as NWPSGauge;
    const { text } = await answer({ ...SAN_JUAN, source: 'noaa', detail: 'full' }, {
      getNWPSGaugesInBoundingBox: async () => [list],
      getNWPSGauge: async () => ({ ...list, flood: { stageUnits: 'ft', flowUnits: 'cfs', categories: flows(0.4) } }),
      getNWPSStageFlow: async () => ({ forecast: series })
    } as never, {} as never, {} as never);
    expect(text).toMatch(/0\.4 cfs 🟡 ACTION/);
  });
});
