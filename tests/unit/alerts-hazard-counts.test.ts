/**
 * The hazards beside the counts of an alerts answer at detail="summary", the default of `get_weather_summary`. That all
 * other text stays is proven by the older tests, which read their answers through `withoutHazardCounts`.
 */
import { describe, expect, it } from 'vitest';
import { alertNoteOf } from '../../src/utils/unreadParts.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';
import { alertsAnswer, madeWarning, meteoAlarmPoint, summaryAnswer, warningList } from '../helpers/meteoAlarmAnswer.js';

const named = (events: Array<string | undefined>, more: Partial<MeteoAlarmWarning> = {}) =>
  warningList(events.map((event, i) => madeWarning({ identifier: `made.${i}`, event, ...more })));
const hazards = (text: string): string[] => text.split('\n').filter(line => line.includes('**By hazard:**'));

describe('the hazards of a MeteoAlarm list', () => {
  it('are in get_weather_summary by default and in get_alerts at summary, not at the other levels', async () => {
    const list = named(['Frost', 'Wind', 'frost']);
    expect(hazards(await summaryAnswer('at', list))).toEqual(['**By hazard:** Frost: 2 | Wind: 1']);
    expect(hazards(await alertsAnswer('at', list, { detail: 'summary' }))).toEqual(['**By hazard:** Frost: 2 | Wind: 1']);
    expect(hazards(await alertsAnswer('at', list, { detail: 'standard' }))).toEqual([]);
    expect(hazards(await alertsAnswer('at', list, { detail: 'full' }))).toEqual([]);
  });

  it('the worst come first, so the limit of ten never cuts one of them', async () => {
    const mild = Array.from({ length: 12 }, (_, i) => madeWarning({ identifier: `mild.${i}`, event: `Mild ${i}` }));
    const storm = madeWarning({ identifier: 'storm', event: 'Hurricane-force wind', colour: 'red', severity: 'Extreme' });
    const [line] = hazards(await alertsAnswer('at', warningList([...mild, storm]), { detail: 'summary' }));
    expect(line).toMatch(/^\*\*By hazard:\*\* Hurricane-force wind: 1 \| Mild 0: 1 \|/);
    expect(line).toMatch(/ \| others: 3$/);
  });

  it('an entry with no event is counted, and a list of nothing else gets no line', async () => {
    expect(hazards(await alertsAnswer('at', named(['Frost', undefined]), { detail: 'summary' }))).toEqual(['**By hazard:** Frost: 1 | not named: 1']);
    expect(hazards(await alertsAnswer('at', named([undefined]), { detail: 'summary' }))).toEqual([]);
  });

  it('an empty list has no line and keeps its ✅', async () => {
    const text = await alertsAnswer('at', warningList([]), { detail: 'summary' });
    expect(hazards(text)).toEqual([]);
    expect(text).toContain('✅');
  });

  it('for a country with drawn areas, the group for the point has a line of its own', async () => {
    const { latitude, longitude } = meteoAlarmPoint('ch');
    const square = (north: number): Array<[number, number]> =>
      [[-0.1, -0.1], [-0.1, 0.1], [0.1, 0.1], [0.1, -0.1], [-0.1, -0.1]].map(([y, x]) => [latitude + north + y, longitude + x]);
    const over = madeWarning({ identifier: 'over', event: 'Snow', rings: [square(0)], outlineComplete: true });
    const away = madeWarning({ identifier: 'away', event: 'Wind', rings: [square(-1)], outlineComplete: true });
    const text = await alertsAnswer('ch', warningList([over, away]), { detail: 'summary' });
    expect(hazards(text)).toEqual(['**By hazard:** Snow: 1 | Wind: 1', '**By hazard:** Snow: 1']);
    expect(text).toContain('**For your point: 1** (Yellow: 1)\n\n**By hazard:** Snow: 1\n\n');
  });
});

describe('the choice between two tries of a summary', () => {
  it('reads the same note whatever the hazards are called on the page', async () => {
    const noteAt = async (detail: string) => {
      const list = named(['Frost', 'Wind']);
      const result = await handleGetAlerts(
        { ...meteoAlarmPoint('at'), detail }, {} as never, { get: () => undefined, getAll: () => ({}) } as never, {} as never,
        { getWarnings: async () => list } as never, undefined, undefined, undefined, undefined, undefined, 'at'
      );
      return JSON.stringify(alertNoteOf(result));
    };
    expect(await noteAt('summary')).toBe(await noteAt('standard'));
  });
});

describe('withoutHazardCounts', () => {
  it('takes out a line of a block, and a paragraph with its empty line', () => {
    expect(withoutHazardCounts('**A:** 1\n**By hazard:** Wind: 1\n\n*B*')).toBe('**A:** 1\n\n*B*');
    expect(withoutHazardCounts('**A:** 1\n\n**By hazard:** Wind: 1\n\n*B*')).toBe('**A:** 1\n\n*B*');
  });
});
