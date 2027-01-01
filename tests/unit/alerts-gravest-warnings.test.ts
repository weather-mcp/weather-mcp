/**
 * The start and the end of the gravest warnings over the point, beside the counts of an alerts answer at detail="summary".
 * That all other text stays is proven by the older tests, which read their answers through `withoutGravestWarnings`.
 */
import { describe, expect, it } from 'vitest';
import { gravestWarnings, type GravestEntry } from '../../src/handlers/alertText.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { readMetAlerts } from '../../src/utils/metAlertsMatch.js';
import { alertNoteOf } from '../../src/utils/unreadParts.js';
import { withoutGravestWarnings } from '../helpers/gravestWarnings.js';
import { alertsAnswer, madeWarning, meteoAlarmPoint, summaryAnswer, warningList } from '../helpers/meteoAlarmAnswer.js';

const none = {} as never;
const noStore = { get: () => undefined, getAll: () => ({}) } as never;
const LINE = /^- (?:Red|Extreme|Severe|…and)/;
const gravest = (text: string): string[] => text.split('\n').filter(line => LINE.test(line));

/** A closed ring around a point, `north` degrees away from it. */
const square = ({ latitude, longitude }: { latitude: number; longitude: number }, north = 0): Array<[number, number]> =>
  [[-0.1, -0.1], [-0.1, 0.1], [0.1, 0.1], [0.1, -0.1], [-0.1, -0.1]].map(([y, x]) => [latitude + north + y, longitude + x]);

describe('a MeteoAlarm country with drawn areas', () => {
  const over = (identifier: string, more: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning => madeWarning({
    identifier, event: 'Very strong gale', colour: 'red', severity: 'Extreme', rings: [square(meteoAlarmPoint('ch'))], outlineComplete: true,
    onset: '2026-12-31T18:00:00+01:00', expires: '2099-01-01T06:00:00+01:00', ...more
  });
  const GALE = '- Red: Very strong gale — **Onset:** 2026-12-31 18:00 (+01:00) | **Expires:** 2099-01-01 06:00 (+01:00)';

  it('the red one has its times as published, in the summary and in get_alerts at summary only', async () => {
    const list = warningList([over('red'), over('mild', { event: 'Frost', colour: 'yellow', severity: 'Moderate' })]);
    for (const text of [await summaryAnswer('ch', list), await alertsAnswer('ch', list, { detail: 'summary' })]) {
      expect(text).toContain(`**For your point: 2** (Red: 1 | Yellow: 1)\n\n**By hazard:** Very strong gale: 1 | Frost: 1\n\n${GALE}\n\n*Counts only`);
    }
    for (const detail of ['standard', 'full']) {
      expect(gravest(await alertsAnswer('ch', list, { detail }))).toEqual([]);
    }
  });

  it('an orange one, whatever its severity, and a red one elsewhere have no line', async () => {
    const list = warningList([
      over('orange', { colour: 'orange', severity: 'Extreme' }), over('away', { rings: [square(meteoAlarmPoint('ch'), -1)] })
    ]);
    const text = await alertsAnswer('ch', list, { detail: 'summary' });
    expect(text).toContain('**Elsewhere in Switzerland: 1** (Red: 1)');
    expect(gravest(text)).toEqual([]);
  });

  it('one beside the point says so and comes after one over it', async () => {
    const beside = over('beside', { event: 'Beside', rings: [square(meteoAlarmPoint('ch'), 0.13)] });
    expect(gravest(await alertsAnswer('ch', warningList([beside, over('red')]), { detail: 'summary' }))).toEqual([
      GALE, GALE.replace('Very strong gale', 'Beside (drawn beside your point, within 5 km, not over it)')
    ]);
  });

  it('a country whose warnings are matched to the country alone has none', async () => {
    expect(gravest(await alertsAnswer('at', warningList([over('red')]), { detail: 'summary' }))).toEqual([]);
  });

  it('has no say in the choice between two tries', async () => {
    const noteAt = async (detail: string): Promise<string> => JSON.stringify(alertNoteOf(await handleGetAlerts(
      { ...meteoAlarmPoint('ch'), detail }, none, noStore, none, { getWarnings: async () => warningList([over('red')]) } as never,
      undefined, undefined, undefined, undefined, undefined, 'ch'
    )));
    expect(await noteAt('summary')).toBe(await noteAt('standard'));
  });
});

it.each([
  ['Svalbard', { latitude: 78.22, longitude: 15.65 }], ['Oslo', meteoAlarmPoint('no')]
])("MET Norway's list, %s: with the labels and the UTC of get_alerts", async (_name, place) => {
  const entry = (event: string, type: string) => ({
    geometry: { type: 'Polygon', coordinates: [square(place).map(([y, x]) => [x, y])] },
    properties: {
      id: event, title: event, eventAwarenessName: event, area: 'Area', severity: 'Extreme', certainty: 'Likely',
      awareness_level: '4; red; Extreme', status: 'Actual', type
    },
    when: { interval: ['2026-12-26T06:00:00+00:00', '2099-12-26T22:00:00+00:00'] }
  });
  const list = readMetAlerts({ features: [entry('Hurricane', 'Alert')], lastChange: new Date().toISOString() });
  const result = await handleGetAlerts(
    { ...place, detail: 'summary' }, none, noStore, none, { getWarnings: async () => warningList([]) } as never,
    undefined, undefined, undefined, undefined, undefined, 'no', undefined, { getWarnings: async () => list } as never
  );
  expect(result.content[0].text).toContain(
    '**By hazard:** Hurricane: 1\n\n- Red: Hurricane — **From:** 2026-12-26 06:00 (UTC) | **Until:** 2099-12-26 22:00 (UTC)\n\n*Counts only'
  );
});

describe('a national CAP feed', () => {
  const PLACES: Record<string, { latitude: number; longitude: number }> = {
    nz: { latitude: -41.29, longitude: 174.78 }, ar: { latitude: -34.6, longitude: -58.38 }, br: { latitude: -15.79, longitude: -47.88 }
  };
  const ask = async (country: string, warnings: Array<Record<string, unknown>>): Promise<string> => {
    const made = warnings.map((more, i) => ({
      identifier: `w${i}`, event: `Storm ${i}`, severity: 'Severe', areaDesc: ['Area'], polygons: [square(PLACES[country])], references: [],
      status: 'Actual', msgType: 'Alert', sent: '2026-12-30T09:00:00-03:00', onset: '2026-12-30T12:00:00-03:00', expires: '2099-01-01T00:00:00-03:00', ...more
    }));
    const result = await handleGetAlerts(
      { ...PLACES[country], detail: 'summary' }, none, noStore, none, undefined, undefined, { reverseCountry: async () => country } as never, undefined,
      { getWarnings: async () => ({ warnings: made, unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false }) } as never
    );
    return result.content[0].text;
  };
  const TIMES = '**Onset:** 2026-12-30 12:00 (-03:00) | **Expires:** 2099-01-01 00:00 (-03:00)';

  it('three at most, the most severe first, then the count of the rest; a country-level count keeps its own line', async () => {
    const text = await ask('nz', [{}, {}, {}, {}, { severity: 'Extreme' }, { severity: 'Moderate' }, { polygons: [] }]);
    expect(text).toContain(
      `\n\n- Extreme: Storm 4 — ${TIMES}\n- Severe: Storm 0 — ${TIMES}\n- Severe: Storm 1 — ${TIMES}\n- …and 2 more Severe\n\n` +
        '**Country-level (no usable geometry):** Severe: 1\n'
    );
  });

  it('the time of effect stands in for a missing start, and a missing end is left out', async () => {
    expect(gravest(await ask('nz', [{ onset: undefined, effective: '2026-12-30T10:00:00Z', expires: undefined }]))).toEqual([
      '- Severe: Storm 0 — **Effective:** 2026-12-30 10:00 (UTC)'
    ]);
  });

  it('Argentina: corrected times say so, above the lines and in the credit', async () => {
    const text = await ask('ar', [{ issued: '2026-12-30T06:00:00-03:00' }]);
    expect(text).toContain(
      `*SMN Argentina's feed labels UTC times as Argentine time. The times below are corrected to Argentine time.*\n\n- Severe: Storm 0 — ${TIMES}\n`
    );
    expect(text).toContain('times corrected as stated above');
    expect(text).not.toContain('times as published');
    expect(await ask('ar', [{}])).toContain('times as published');
  });

  it('Brazil: a corrected issue time is not on the line, so nothing is said of it', async () => {
    const text = await ask('br', [{ issued: '2026-12-30T06:00:00-03:00' }]);
    expect(gravest(text)).toEqual([`- Severe: Storm 0 — ${TIMES}`]);
    expect(text).not.toContain('corrected');
  });
});

it('Canada: a red alert whose area holds the point, not one beside it', async () => {
  const place = { latitude: 43.65, longitude: -79.38 };
  const alert = (id: string, colour: string, north: number) => ({
    type: 'Feature', id, geometry: { type: 'Polygon', coordinates: [square(place, north).map(([y, x]) => [x, y])] },
    properties: {
      alert_type: 'warning', alert_name_en: id, status_en: 'issued', feature_name_en: 'Zone', feature_id: id, risk_colour_en: colour,
      publication_datetime: '2026-12-30T10:00:00Z', event_end_datetime: '2026-12-31T22:00:00Z', expiration_datetime: '2099-01-01T00:00:00Z'
    }
  });
  const result = await handleGetAlerts(
    { ...place, detail: 'summary' }, none, noStore, none, undefined,
    { getAlerts: async () => [alert('snow', 'Yellow', 0), alert('ice', 'Red', 0), alert('wind', 'Red', 1)], getMarineZones: async () => [] } as never,
    { reverseCountry: async () => 'ca' } as never
  );
  const text = result.content[0].text;
  expect(gravest(text)).toEqual(['- Red: ice — **Issued:** 2026-12-30 10:00 (UTC) | **Ends:** 2026-12-31 22:00 (UTC)']);
  expect(text).toContain('snow: 1\n\n- Red: ice');
});

it("Google: the offset of the alert and the clock of the summary's call", async () => {
  const google = {
    isKeyAvailable: () => true,
    getPublicAlerts: async () => ({
      covered: true,
      alerts: [{
        alertId: 'a', alertTitle: { text: 'Typhoon' }, severity: 'EXTREME', timezoneOffset: '28800s',
        startTime: '2026-12-31T04:00:00Z', expirationTime: '2099-01-01T10:00:00Z'
      }]
    })
  };
  const at = async (time_format: string): Promise<string[]> => gravest((await handleGetWeatherSummary(
    { latitude: 23.7, longitude: 120.9, include: ['alerts'], time_format } as never, none, none, none, noStore, none, undefined, undefined,
    { reverseCountry: async () => 'tw' } as never, google as never
  )).content[0].text);
  expect(await at('24h')).toEqual(['- Extreme: Typhoon — **Effective:** 2026-12-31 12:00 (+08:00) | **Expires:** 2099-01-01 18:00 (+08:00)']);
  expect(await at('12h')).toEqual(['- Extreme: Typhoon — **Effective:** 2026-12-31 12:00 PM (+08:00) | **Expires:** 2099-01-01 6:00 PM (+08:00)']);
});

describe('gravestWarnings', () => {
  const red = (name: string | undefined, until?: string): GravestEntry => ({ colour: 'red', name, times: [['Until', until]] });

  it('warnings whose lines are the same share one, and the rest counts each of them', () => {
    const { lines, printed } = gravestWarnings([red('A', '1'), red('A', '1'), red('A', '2'), red('B', '1'), red('C', '1'), red('C', '1')]);
    expect(lines).toBe('- Red: A (2 warnings) — **Until:** 1\n- Red: A — **Until:** 2\n- Red: B — **Until:** 1\n- …and 2 more Red\n');
    expect(printed).toHaveLength(4);
  });

  it('with no time at all there is no line; beside one with a time, a missing one is said', () => {
    expect(gravestWarnings([red('A')]).lines).toBe('');
    expect(gravestWarnings([red('A'), red('B', '1')]).lines).toBe('- Red: A — start and end not given\n- Red: B — **Until:** 1\n');
  });

  it('a name cannot format anything or look like an all-clear', () => {
    expect(gravestWarnings([red('✅ **Calm** | `x`', '1'), red(undefined, '1')]).lines)
      .toBe("- Red: Calm / 'x' — **Until:** 1\n- Red: not named — **Until:** 1\n");
  });

  it('a colour that is not known here leaves the severity to decide', () => {
    expect(gravestWarnings([{ ...red('A', '1'), colour: 'purple', severity: 'Severe' }]).lines).toBe('- Severe: A — **Until:** 1\n');
    expect(gravestWarnings([{ ...red('A', '1'), colour: 'purple' }]).lines).toBe('');
  });
});

describe('withoutGravestWarnings', () => {
  it('takes out the paragraph, and the two empty lines where a count stood directly below', () => {
    const lines = '- Red: A — **Until:** 1\n- …and 2 more Red\n';
    expect(withoutGravestWarnings(`**A:** 1\n\n${lines}\n*B*`)).toBe('**A:** 1\n\n*B*');
    expect(withoutGravestWarnings(`**A:** 1\n\n${lines}\n**Country-level:** 1`)).toBe('**A:** 1\n**Country-level:** 1');
    expect(() => withoutGravestWarnings(`**A:** 1\n\n${lines}*B*`)).toThrow();
  });
});
