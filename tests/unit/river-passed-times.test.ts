/**
 * Forecast times of a US river gauge that have passed: not listed, but counted, with the highest flood level among
 * them. Through `handleGetRiverConditions` at `detail: "full"`, with literal times (G160). The clock stands at
 * 2026-12-27T02:10Z, which is 9:10 PM on 26 December at the gauge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { FloodCategories, GaugeStatus, NWPSGauge, StageFlowSeries } from '../../src/types/noaa.js';

const NOW = '2026-12-27T02:10:00Z';
/** Spaces normalised: ICU can put U+202F before AM and PM (G365). */
const norm = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
});

const LEVELS: FloodCategories = {
  action: { stage: 9, flow: 9000 },
  minor: { stage: 14, flow: 13000 },
  moderate: { stage: 20, flow: 18000 },
  major: { stage: 25, flow: 22000 }
};
type Point = [string, number | null, number | null];
const series = (first: 'ft' | 'kcfs', points: Point[]): StageFlowSeries => ({
  primaryUnits: first,
  secondaryUnits: first === 'ft' ? 'kcfs' : 'ft',
  data: points.map(([validTime, primary, secondary]) => ({ validTime, generatedTime: NOW, primary, secondary }))
});

type Detail = 'summary' | 'standard' | 'full';
interface Case { detail?: Detail; noThresholds?: boolean; forecast?: GaugeStatus; series?: StageFlowSeries; categories?: FloodCategories; onSeriesCall?: () => void }

/** One `### …` section of the gauge's block, without its heading; `undefined` when there is none. */
async function sectionOf(heading: string, { detail = 'full', noThresholds = false, forecast, series: data, categories = LEVELS, onSeriesCall }: Case): Promise<string | undefined> {
  const observed: GaugeStatus = {
    primary: 4.5, primaryUnit: 'ft', secondary: 2, secondaryUnit: 'kcfs', floodCategory: 'no_flooding', validTime: '2026-12-27T01:30:00Z'
  };
  const gauge: NWPSGauge = {
    lid: 'MADE1', name: 'Made River', latitude: 44.763527, longitude: -69.7182959,
    state: { abbreviation: 'ME', name: 'Maine' }, status: { observed, forecast }
  };
  const noaa = {
    getNWPSGaugesInBoundingBox: async () => [gauge],
    getNWPSGauge: async () => {
      if (noThresholds) throw new Error('timeout');
      return { ...gauge, flood: { stageUnits: 'ft', flowUnits: 'cfs', categories } };
    },
    getNWPSStageFlow: async () => {
      onSeriesCall?.();
      return { forecast: data };
    }
  };
  const result = await handleGetRiverConditions(
    { latitude: gauge.latitude, longitude: gauge.longitude, radius: 1, source: 'noaa', detail },
    noaa as never, {} as never, {} as never
  );
  const parts = norm(result.content[0].text).split(`### ${heading}\n`);
  return parts.length === 1 ? undefined : parts[1].split(/\n### |\n---\n/)[0].trimEnd();
}
const rows = (first: 'ft' | 'kcfs', points: Point[], over: Case = {}) => sectionOf('Forecast Series', { series: series(first, points), ...over });

describe('points of the series that have passed', () => {
  it('are counted when none has a flood level', async () => {
    expect(await rows('ft', [['2026-12-26T18:00:00Z', 5, 2], ['2026-12-27T00:00:00Z', 6, 2], ['2026-12-27T06:00:00Z', 7, 2]])).toBe(
      '- **Dec 27, 2026, 1:00 AM:** 7.00 ft\n*2 forecast points whose time has passed are not listed.*'
    );
    expect(await rows('ft', [['2026-12-27T00:00:00Z', 6, 2], ['2026-12-27T06:00:00Z', 7, 2]])).toBe(
      '- **Dec 27, 2026, 1:00 AM:** 7.00 ft\n*1 forecast point whose time has passed is not listed.*'
    );
  });

  it('name the highest level among them, not the latest and not the first', async () => {
    expect(await rows('ft', [
      ['2026-12-26T12:00:00Z', 9.5, 2], ['2026-12-26T18:00:00Z', 15.4, 2], ['2026-12-27T00:00:00Z', 10, 2], ['2026-12-27T06:00:00Z', 9, 2]
    ])).toBe(
      '- **Dec 27, 2026, 1:00 AM:** 9.00 ft 🟡 ACTION\n' +
        '*3 forecast points whose time has passed are not listed. The highest level among them: Dec 26, 2026, 1:00 PM, 15.40 ft 🟠 MINOR.*'
    );
    expect(await rows('ft', [['2026-12-27T00:00:00Z', 26, 2]])).toBe(
      '*1 forecast point whose time has passed is not listed. Its level: Dec 26, 2026, 7:00 PM, 26.00 ft 🔴🔴 MAJOR.*'
    );
  });

  it.each([['in order', false], ['with the later point first', true]])('take the latest of two at one level, %s', async (_label, reversed) => {
    const points: Point[] = [['2026-12-26T18:00:00Z', 15.4, 2], ['2026-12-27T00:00:00Z', 14.2, 2]];
    expect(await rows('ft', reversed ? points.reverse() : points)).toBe(
      '*2 forecast points whose time has passed are not listed. The highest level among them: Dec 26, 2026, 7:00 PM, 14.20 ft 🟠 MINOR.*'
    );
  });

  it('do not include a point at exactly now', async () => {
    expect(await rows('ft', [['2026-12-27T02:10:00Z', 15, 2]])).toBe('- **Dec 26, 2026, 9:10 PM:** 15.00 ft 🟠 MINOR');
    expect(await rows('ft', [['2026-12-27T02:09:59Z', 5, 2]])).toBe('*1 forecast point whose time has passed is not listed.*');
  });

  it('are not counted when they have no value or no time at all', async () => {
    expect(await rows('ft', [['2026-12-26T18:00:00Z', -999, -999], ['0001-01-01T00:00:00Z', 26, 2], ['2026-02-30T00:00:00Z', -999, null], ['2026-12-27T06:00:00Z', 7, 2]])).toBe(
      '- **Dec 27, 2026, 1:00 AM:** 7.00 ft'
    );
  });

  it('do not use up the limit of 80 rows', async () => {
    const start = Date.parse('2026-12-27T00:00:00Z');
    // 2 points at 00:00Z and 02:00Z have passed, and 81 from 04:00Z on are ahead.
    const points = Array.from({ length: 83 }, (_, i): Point => [new Date(start + i * 7_200_000).toISOString(), 5, 2]);
    const lines = (await rows('ft', points))!.split('\n');
    expect(lines.filter(line => line.startsWith('- **'))).toHaveLength(80);
    expect(lines[0]).toBe('- **Dec 26, 2026, 11:00 PM:** 5.00 ft');
    expect(lines.slice(80)).toEqual(['*…1 more forecast points*', '*2 forecast points whose time has passed are not listed.*']);
  });

  it('are judged by the clock after the last wait', async () => {
    const text = await rows('ft', [['2026-12-27T02:30:00Z', 15, 2], ['2026-12-27T06:00:00Z', 7, 2]], {
      onSeriesCall: () => vi.setSystemTime(new Date('2026-12-27T02:31:00Z'))
    });
    expect(text).toBe('- **Dec 27, 2026, 1:00 AM:** 7.00 ft\n*1 forecast point whose time has passed is not listed. Its level: Dec 26, 2026, 9:30 PM, 15.00 ft 🟠 MINOR.*');
  });
});

describe('points beyond the limit of 80 rows', () => {
  const start = Date.parse('2026-12-27T06:00:00Z');
  /** 85 hourly points of 5 ft, with other stages at some places. */
  const last = async (stages: Record<number, number>, count = 85): Promise<string | undefined> => {
    const points = Array.from({ length: count }, (_, i): Point => [new Date(start + i * 3_600_000).toISOString(), stages[i] ?? 5, 2]);
    const lines = (await rows('ft', points))!.split('\n');
    expect(lines.filter(line => line.startsWith('- **'))).toHaveLength(80);
    return lines[80];
  };

  it('are counted as before when none of them has a flood level', async () => {
    expect(await last({})).toBe('*…5 more forecast points*');
    // The listed ones have marks of their own
    expect(await last({ 79: 26 })).toBe('*…5 more forecast points*');
  });

  it('name the highest level among them, at the time when it is first forecast', async () => {
    expect(await last({ 80: 15.4, 82: 26, 84: 27 })).toBe(
      '*…5 more forecast points. The highest level among them is first forecast for Dec 30, 2026, 11:00 AM: 26.00 ft 🔴🔴 MAJOR.*'
    );
  });

  it('name the earlier of two with one level, whatever their order in the list', async () => {
    const at = (hour: number): string => new Date(start + hour * 3_600_000).toISOString();
    const listed = Array.from({ length: 80 }, (_, i): Point => [at(i), 5, 2]);
    for (const cut of [[[at(82), 26, 2], [at(85), 27, 2]], [[at(85), 27, 2], [at(82), 26, 2]]] as Point[][]) {
      const lines = (await rows('ft', [...listed, ...cut]))!.split('\n');
      expect(lines[80]).toBe('*…2 more forecast points. The highest level among them is first forecast for Dec 30, 2026, 11:00 AM: 26.00 ft 🔴🔴 MAJOR.*');
    }
  });

  it('name the level of a single one', async () => {
    expect(await last({ 80: 15.4 }, 81)).toBe('*…1 more forecast points. It is forecast for Dec 30, 2026, 9:00 AM: 15.40 ft 🟠 MINOR.*');
  });
});

describe('points of a stage-first series with a flow and no stage', () => {
  const noStage = (count: number): string => (count === 1 ? '*1 forecast point has no stage and is not listed.' : `*${count} forecast points have no stage and are not listed.`) + ' That is not an all-clear.';

  it.each([['as listed', false], ['reversed', true]])('are counted, with the highest level of their flows at the time when it is first forecast, %s', async (_label, reversed) => {
    const points: Point[] = [
      ['2026-12-27T06:00:00Z', 7, 2], ['2026-12-27T07:00:00Z', -999, 2], ['2026-12-28T00:00:00Z', -999, 23],
      ['2026-12-27T18:00:00Z', null, 22], ['2026-12-28T06:00:00Z', -999, 14]
    ];
    expect(await rows('ft', reversed ? points.reverse() : points)).toBe(
      `- **Dec 27, 2026, 1:00 AM:** 7.00 ft\n${noStage(4)} The highest level among them: Dec 27, 2026, 1:00 PM, 22000 cfs 🔴🔴 MAJOR.*`
    );
  });

  it('have a section of their own when no other point is there', async () => {
    expect(await rows('ft', [['2026-12-27T12:00:00Z', -999, 14]])).toBe(`${noStage(1)} Its level: Dec 27, 2026, 7:00 AM, 14000 cfs 🟠 MINOR.*`);
  });

  it('are counted with no level when the flow is below all of them', async () => {
    expect(await rows('ft', [['2026-12-27T12:00:00Z', -999, 2]])).toBe(`${noStage(1)}*`);
  });

  it.each<[string, Partial<Case>]>([
    ['the thresholds did not come', { noThresholds: true }],
    ['NOAA has no threshold for a flow', { categories: { action: { stage: 9 }, major: { stage: 25 } } as FloodCategories }]
  ])('say so when the flow could not be compared: %s', async (_label, over) => {
    const why = (flows: string): string => ` This server could not compare ${flows} with NOAA's thresholds for this gauge.*`;
    expect(await rows('ft', [['2026-12-27T12:00:00Z', -999, 30]], over)).toBe(`${noStage(1)}${why('its flow')}`);
    expect(await rows('ft', [['2026-12-27T12:00:00Z', -999, 30], ['2026-12-27T18:00:00Z', null, 2]], over)).toBe(`${noStage(2)}${why('their flows')}`);
    expect(await rows('ft', [['2026-12-27T00:00:00Z', -999, 30]], over)).toBe(
      `*1 forecast point whose time has passed has no stage and is not listed. That is not an all-clear.${why('its flow')}`
    );
  });

  it('change the sentence on the stages only when a flow has a level', async () => {
    const flowsOnly = { categories: { action: { flow: 9000 }, major: { flow: 22000 } } as FloodCategories };
    const stage: Point = ['2026-12-27T06:00:00Z', 7, 2];
    const old = "*This forecast is a stage and NOAA's thresholds for this gauge are flows, so no flood level is marked here. That is not an all-clear";
    expect(await rows('ft', [stage], flowsOnly)).toContain(old);
    const low = await rows('ft', [stage, ['2026-12-27T12:00:00Z', -999, 2]], flowsOnly);
    expect(low).toContain(old);
    expect(low).toContain(`${noStage(1)}*`);
    expect(await rows('ft', [stage, ['2026-02-30T12:00:00Z', null, 2]], flowsOnly)).toContain(old);
    // Ahead, passed, and with a date that does not exist.
    for (const time of ['2026-12-27T12:00:00Z', '2026-12-27T00:00:00Z', '2026-02-30T12:00:00Z']) {
      const high = await rows('ft', [stage, [time, null, 23]], flowsOnly);
      expect(high).toContain("*The points with a stage have no flood level marked here, because NOAA's thresholds for this gauge are flows. That is not an all-clear");
      expect(high).not.toContain(old);
      expect(high).toMatch(/Its level: .*🔴🔴 MAJOR\.\*$/);
    }
  });

  it('that have passed stand in a line of their own and hide no level ahead', async () => {
    expect(await rows('ft', [
      ['2026-12-26T18:00:00Z', -999, 2], ['2026-12-27T00:00:00Z', -999, 23], ['2026-12-27T07:00:00Z', -999, 2], ['2026-12-27T12:00:00Z', -999, 14]
    ])).toBe(
      `${noStage(2)} The highest level among them: Dec 27, 2026, 7:00 AM, 14000 cfs 🟠 MINOR.*\n` +
        '*2 forecast points whose time has passed have no stage and are not listed. That is not an all-clear. The highest level among them: Dec 26, 2026, 7:00 PM, 23000 cfs 🔴🔴 MAJOR.*'
    );
  });

  it('are counted once when the stage is no number', async () => {
    const data = series('ft', [['2026-12-27T12:00:00Z', 'high' as unknown as number, 23]]);
    expect(await rows('ft', [], { series: data })).toMatch(/^\*NOAA sent 1 forecast point that this server cannot read[^\n]*\*$/);
  });

  it('do not include a point with no flow', async () => {
    expect(await rows('ft', [['2026-12-27T06:00:00Z', 7, 2], ['2026-12-27T12:00:00Z', -999, -999]])).toBe('- **Dec 27, 2026, 1:00 AM:** 7.00 ft');
  });

  it.each(['ft', 'kcfs'] as const)('do not include a number whose unit cannot be read, in a series that starts with %s', async primaryUnits => {
    const data = { ...series('ft', [['2026-12-27T12:00:00Z', null, 23]]), primaryUnits, secondaryUnits: '?' };
    expect(await sectionOf('Forecast Series', { series: data })).toBeUndefined();
  });

  it('change nothing in a flow-first series, where such a point is listed', async () => {
    expect(await rows('kcfs', [['2026-12-27T12:00:00Z', 14, -999], ['2026-12-27T18:00:00Z', -999, 26]])).not.toContain('not listed');
  });
});

describe('points whose time cannot be read', () => {
  it('are counted, with the highest level among them and no value', async () => {
    expect(await rows('ft', [
      ['2026-02-30T00:00:00Z', 15, 2], ['soon', 26, 2], ['2026-12-28T00:00:00', 9.5, 2], ['2026-12-27T00:00:00Z', 6, 2], ['2026-12-27T06:00:00Z', 7, 2]
    ])).toBe(
      '- **Dec 27, 2026, 1:00 AM:** 7.00 ft\n*1 forecast point whose time has passed is not listed.*\n' +
        '*3 forecast points have no time that this server can use and are not listed. That is not an all-clear. The highest level among them: 🔴🔴 MAJOR.*'
    );
  });

  it('have a section of their own when no other point is there', async () => {
    expect(await rows('kcfs', [['2026-02-30T00:00:00Z', 15.4, 8]])).toBe(
      '*1 forecast point has no time that this server can use and is not listed. That is not an all-clear. Its level: 🟠 MINOR.*'
    );
    expect(await rows('ft', [['2026-12-28T00:00:00', 5, 2]])).toBe('*1 forecast point has no time that this server can use and is not listed. That is not an all-clear.*');
  });
});

describe('points with a time that cannot be used', () => {
  it.each([
    ['1970', '1970-01-01T00:00:00Z'], ['the last second of 1999', '1999-12-31T23:59:59Z'], ['the year 0001, another day', '0001-01-02T00:00:00Z'],
    ['1970 with no zone', '1970-01-01T00:00:00']
  ])('are counted with their flood level: %s', async (_label, time) => {
    expect(await rows('ft', [[time, 26, 2], ['2026-12-27T06:00:00Z', 7, 2]])).toBe(
      '- **Dec 27, 2026, 1:00 AM:** 7.00 ft\n' +
        '*1 forecast point has no time that this server can use and is not listed. That is not an all-clear. Its level: 🔴🔴 MAJOR.*'
    );
  });

  it('are counted when their unit or their value cannot be read', async () => {
    const at1970 = { validTime: '1970-01-01T00:00:00Z', generatedTime: NOW, secondary: null };
    expect(await sectionOf('Forecast Series', { series: { primaryUnits: '', secondaryUnits: '', data: [{ ...at1970, primary: 26 }] } })).toContain(
      '*NOAA sent 1 forecast point with a unit that this server cannot read.'
    );
    expect(await sectionOf('Forecast Series', { series: { primaryUnits: 'ft', secondaryUnits: '', data: [{ ...at1970, primary: '26' as unknown as number }] } })).toContain(
      '*NOAA sent 1 forecast point that this server cannot read.'
    );
  });
});

describe('the category of a forecast with a flood level that cannot be placed in time', () => {
  const forecast = (floodCategory: string): GaugeStatus => ({
    primary: 5, primaryUnit: 'ft', secondary: 2, secondaryUnit: 'kcfs', floodCategory, validTime: '2026-12-27T06:00:00Z'
  });
  const category = async (points: Point[], detail: Detail = 'full', word = 'no_flooding', over: Partial<GaugeStatus> = {}) =>
    (await sectionOf('Forecast', { detail, forecast: { ...forecast(word), ...over }, series: series('ft', points) }))!.split('**Forecasted Category:** ')[1];
  const clause = (level: string): string => `(a forecast point whose time cannot be used has the level ${level}; not an all-clear)`;

  it.each(['summary', 'standard', 'full'] as const)('has no check, and says the highest level, at detail %s', async detail => {
    // ACTION is the lowest level; 1970 and a time that names no moment are treated alike.
    for (const time of ['1970-01-01T00:00:00Z', 'soon', '2026-02-30T00:00:00Z']) {
      expect(await category([['2026-12-27T06:00:00Z', 5, 2], [time, 9, 2]], detail)).toBe(`⚪ NO FLOODING ${clause('🟡 ACTION')}`);
    }
    expect(await category([['soon', 9, 2], ['soon', 26, 2], ['soon', 15, 2]], detail)).toBe(`⚪ NO FLOODING ${clause('🔴🔴 MAJOR')}`);
  });

  it.each(['summary', 'standard', 'full'] as const)('is said when no category line is there, at detail %s', async detail => {
    const over = { detail, series: series('ft', [['soon', 26, 2]]) };
    const text = '*No forecast category is shown for this gauge, but a forecast point whose time cannot be used has the level 🔴🔴 MAJOR; not an all-clear.*';
    expect(await sectionOf('Forecast', over)).toBe(text);
    // NOAA's own row for "nothing here"
    expect(await sectionOf('Forecast', { ...over, forecast: { ...forecast('not_defined'), primary: -999, secondary: -999, validTime: '0001-01-01T00:00:00Z' } })).toBe(text);
    expect(await sectionOf('Forecast', { detail, series: series('ft', [['0001-01-01T00:00:00Z', 26, 2]]) })).toBeUndefined();
  });

  it.each([null, -999])('reads the flow of a point with the stage %s', async stage => {
    for (const detail of ['summary', 'standard', 'full'] as const) {
      expect(await category([['1970-01-01T00:00:00Z', stage, 30]], detail)).toBe(`⚪ NO FLOODING ${clause('🔴🔴 MAJOR')}`);
    }
    expect(await rows('ft', [['1970-01-01T00:00:00Z', stage, 30]])).toBe(
      '*1 forecast point has no time that this server can use and is not listed. That is not an all-clear. Its level: 🔴🔴 MAJOR.*'
    );
  });

  it('is counted when it is below ACTION, and the check stays', async () => {
    const text = '✅ NO FLOODING (1 forecast point has no time that can be used; not an all-clear)';
    expect(await category([['soon', 8.9, 2]], 'summary')).toBe(text);
    expect(await category([['soon', 8.9, 2]], 'standard')).toBe(text);
    // The section of the series says it there.
    expect(await category([['soon', 8.9, 2]], 'full')).toBe('✅ NO FLOODING');
  });

  it.each<[string, Partial<Case>, Point]>([
    ['the thresholds did not come', { noThresholds: true }, ['soon', 26, 2]],
    ['NOAA has no threshold for a flow', { categories: { major: { stage: 25, flow: -9999 } } }, ['soon', null, 30]]
  ])('takes the check away when no level is known: %s', async (_label, over, point) => {
    for (const [detail, text] of [
      ['summary', ' (2 forecast points have no time that can be used; not an all-clear)'],
      ['standard', ' (2 forecast points have no time that can be used; not an all-clear)'], ['full', '']
    ] as const) {
      const block = await sectionOf('Forecast', { ...over, detail, forecast: forecast('no_flooding'), series: series('ft', [point, point]) });
      expect(block!.split('**Forecasted Category:** ')[1]).toBe(`⚪ NO FLOODING${text}`);
    }
    expect(await rows('ft', [point], over)).toContain('*1 forecast point has no time that this server can use and is not listed. That is not an all-clear.*');
  });

  it('is counted when no category line is there', async () => {
    expect(await sectionOf('Forecast', { detail: 'standard', series: series('ft', [['soon', 5, 2]]) })).toBe(
      '*No forecast category is shown for this gauge, but 1 forecast point has no time that can be used; not an all-clear.*'
    );
  });

  it.each([
    '0001-01-01T00:00:00Z', '0001-01-01T00:00:00.000Z', '0001-01-01T00:00Z', '0001-01-01T00:00:00+00:00', '0001-01-01T00:00:00.0-00:00',
    '0001-01-01T00:00:00+0000', '0001-01-01t00:00:00z', '0001-01-01T00:00:00'
  ])('is not made from NOAA\'s "no time" written as %s', async time => {
    expect(await category([[time, 26, 2]], 'standard')).toBe('✅ NO FLOODING');
  });

  it.each(['0001-01-01T00:00:00.001Z', '0001-01-01T00:00:01Z', '0001-01-01T00:00:00+01:00', '0001-01-02T00:00:00.000Z'])('is made from another time of that year: %s', async time => {
    expect(await category([[time, 26, 2]], 'standard')).toBe(`⚪ NO FLOODING ${clause('🔴🔴 MAJOR')}`);
  });

  it('is said beside a lower flood word only', async () => {
    expect(await category([['soon', 26, 2]], 'standard', 'minor')).toBe(`🟠 MINOR ${clause('🔴🔴 MAJOR')}`);
  });

  it('is only counted beside a flood word as high or higher', async () => {
    const count = ' (1 forecast point has no time that can be used; not an all-clear)';
    for (const [detail, text] of [['summary', count], ['standard', count], ['full', '']] as const) {
      expect(await category([['soon', 15, 2]], detail, 'minor')).toBe(`🟠 MINOR${text}`);
      expect(await category([['soon', 15, 2]], detail, 'major')).toBe(`🔴🔴 MAJOR${text}`);
    }
  });

  it('does not hide a point that could not be compared', async () => {
    const over = { categories: { minor: { stage: 14, flow: -9999 }, major: { stage: 25, flow: -9999 } }, series: series('ft', [['soon', 14, 2], ['soon', null, 30]]) };
    expect((await sectionOf('Forecast', { ...over, detail: 'standard', forecast: forecast('minor') }))!.split('**Forecasted Category:** ')[1]).toBe(
      '🟠 MINOR (2 forecast points have no time that can be used; not an all-clear)'
    );
    expect(await sectionOf('Forecast Series', over)).toContain(
      '*2 forecast points have no time that this server can use and are not listed. That is not an all-clear. The highest level among those that could be compared: 🟠 MINOR.*'
    );
  });

  it('is said beside a category that has passed, has no usable time or has no value', async () => {
    const point: Point[] = [['soon', 15, 2]];
    expect(await category(point, 'standard', 'major', { validTime: '2026-12-27T02:00:00Z' })).toBe(`🔴🔴 MAJOR (for a time that has passed) ${clause('🟠 MINOR')}`);
    expect(await category(point, 'standard', 'no_flooding', { validTime: 'soon' })).toBe(`⚪ NO FLOODING (it is not known for what time) ${clause('🟠 MINOR')}`);
    expect(await category(point, 'standard', 'action', { primary: -999, secondary: -999 })).toBe(
      `🟡 ACTION in the forecast (NOAA sent no level or flow with it) ${clause('🟠 MINOR')}`
    );
  });

  it.each<[string, Point]>([
    ['below ACTION', ['soon', 8.9, 2]], ['a placeholder', ['0001-01-01T00:00:00Z', 26, 2]],
    ['a flood level with a time ahead', ['2026-12-28T00:00:00Z', 26, 2]], ['a flood level that has passed', ['2026-12-26T18:00:00Z', 26, 2]]
  ])('keeps its check beside a point that is %s', async (_label, point) => {
    expect(await category([point])).toBe('✅ NO FLOODING');
  });
});

describe('passed points of a flow-first series', () => {
  it('have their flow and its mark', async () => {
    expect(await rows('kcfs', [['2026-12-26T18:00:00Z', 23, 8], ['2026-12-27T00:00:00Z', 15.4, 8], ['2026-12-27T06:00:00Z', 6, 8]])).toBe(
      '- **Dec 27, 2026, 1:00 AM:** 6000 cfs\n' +
        '*2 forecast points whose time has passed are not listed. The highest level among them: Dec 26, 2026, 1:00 PM, 23000 cfs 🔴🔴 MAJOR.*'
    );
  });

  it('have the stage where the mark comes from it', async () => {
    expect(await rows('kcfs', [['2026-12-27T00:00:00Z', -999, 14.2]])).toBe(
      '*1 forecast point whose time has passed is not listed. Its level: Dec 26, 2026, 7:00 PM, 14.20 ft 🟠 MINOR.*'
    );
    const stagesOnly: FloodCategories = { minor: { stage: 14, flow: -9999 } };
    expect(await rows('kcfs', [['2026-12-27T00:00:00Z', 15.4, 14.2]], { categories: stagesOnly })).toBe(
      '*1 forecast point whose time has passed is not listed. Its level: Dec 26, 2026, 7:00 PM, 15400 cfs, 14.20 ft 🟠 MINOR.*'
    );
  });

  it('keep the note that nothing could be compared', async () => {
    const stagesOnly: FloodCategories = { minor: { stage: 14, flow: -9999 } };
    expect(await rows('kcfs', [['2026-12-27T00:00:00Z', 23, -999]], { categories: stagesOnly })).toBe(
      "*This forecast is a flow and NOAA's thresholds for this gauge are stages, so no flood level is marked here. " +
        "That is not an all-clear: see NOAA's category above.*\n*1 forecast point whose time has passed is not listed.*"
    );
  });

  describe('do not hide that a listed point was not compared', () => {
    const categories: FloodCategories = { minor: { stage: 14, flow: -9999 } };
    const note = (count: string, them = 'it') =>
      `*This server could not compare ${count} forecast points with NOAA's thresholds for this gauge, so no flood level is given for ${them}. ` +
      "That is not an all-clear: see NOAA's category above.*\n";
    const listed: Point = ['2026-12-27T06:00:00Z', 30, -999];
    const row = '- **Dec 27, 2026, 1:00 AM:** 30000 cfs';

    it('alone, all of it is without a level', async () => {
      expect(await rows('kcfs', [listed], { categories })).toBe(
        "*This forecast is a flow and NOAA's thresholds for this gauge are stages, so no flood level is marked here. " +
          `That is not an all-clear: see NOAA's category above.*\n${row}`
      );
    });

    it('beside a passed point with a stage', async () => {
      expect(await rows('kcfs', [['2026-12-27T00:00:00Z', 6, 5], listed], { categories })).toBe(
        `${note('1 of these 2')}${row} (not compared)\n*1 forecast point whose time has passed is not listed.*`
      );
    });

    it('beside a point with a stage and no readable time', async () => {
      expect(await rows('kcfs', [['soon', 6, 15], listed], { categories })).toBe(
        `${note('1 of these 2')}${row} (not compared)\n*1 forecast point has no time that this server can use and is not listed. That is not an all-clear. Its level: 🟠 MINOR.*`
      );
    });

    it('beside listed points that were compared, with and without a level', async () => {
      expect(await rows('kcfs', [listed, ['2026-12-27T12:00:00Z', 31, 15], ['2026-12-27T18:00:00Z', 6, 5], ['2026-12-28T00:00:00Z', 32, -999]], { categories })).toBe(
        `${note('2 of these 4', 'them')}${row} (not compared)\n- **Dec 27, 2026, 7:00 AM:** 31000 cfs, 15.00 ft 🟠 MINOR\n` +
          '- **Dec 27, 2026, 1:00 PM:** 6000 cfs\n- **Dec 27, 2026, 7:00 PM:** 32000 cfs (not compared)'
      );
    });

    it('and says it too for a point that is only counted', async () => {
      expect(await rows('kcfs', [['soon', 30, -999], ['2026-12-27T06:00:00Z', 6, 5]], { categories })).toBe(
        `${note('1 of these 2')}- **Dec 27, 2026, 1:00 AM:** 6000 cfs\n*1 forecast point has no time that this server can use and is not listed. That is not an all-clear.*`
      );
    });

    it('but not where NOAA publishes no level', async () => {
      expect(await rows('kcfs', [listed], { categories: {} })).toBe(row);
    });
  });
});

describe('a single forecast whose time has passed', () => {
  const forecast = (validTime: string): GaugeStatus => ({ primary: 15, primaryUnit: 'ft', secondary: 20, secondaryUnit: 'kcfs', floodCategory: 'minor', validTime });
  const rest = '**Forecasted Stage:** 15.00 ft\n**Forecasted Flow:** 20.00 kcfs\n**Forecasted Category:** 🟠 MINOR';
  const PASSED = '**Valid Time:** Dec 26, 2026, 9:00 PM (this time has passed)\n**Forecasted Stage:** 15.00 ft\n**Forecasted Flow:** 20.00 kcfs\n**Forecasted Category:** ';

  it('says so, and keeps its values and its category, which it calls passed', async () => {
    expect(await sectionOf('Forecast', { forecast: forecast('2026-12-27T02:00:00Z') })).toBe(`${PASSED}🟠 MINOR (for a time that has passed)`);
  });

  it.each([
    ['no_flooding', '⚪ NO FLOODING (for a time that has passed)', '✅ NO FLOODING'],
    ['major', '🔴🔴 MAJOR (for a time that has passed)', '🔴🔴 MAJOR'],
    ['not_defined', '⚪ no category published', '⚪ no category published']
  ])('has no ✅ any more (%s)', async (floodCategory, passed, ahead) => {
    expect(await sectionOf('Forecast', { forecast: { ...forecast('2026-12-27T02:00:00Z'), floodCategory } })).toBe(PASSED + passed);
    const text = await sectionOf('Forecast', { forecast: { ...forecast('2026-12-27T02:10:00Z'), floodCategory } });
    expect(text!.split('**Forecasted Category:** ')[1]).toBe(ahead);
  });

  it('is unchanged at exactly now and after it', async () => {
    expect(await sectionOf('Forecast', { forecast: forecast('2026-12-27T02:10:00Z') })).toBe(`**Valid Time:** Dec 26, 2026, 9:10 PM\n${rest}`);
    expect(await sectionOf('Forecast', { forecast: forecast('2026-12-27T06:00:00Z') })).toBe(`**Valid Time:** Dec 27, 2026, 1:00 AM\n${rest}`);
  });
});
