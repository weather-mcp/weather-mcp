/**
 * The start and the end of the gravest warnings over the point, beside the counts of an alerts answer at detail="summary".
 * That all other text stays is proven by the older tests, which read their answers through `withoutGravestWarnings`.
 */
import { describe, expect, it, vi } from 'vitest';
import { gravestWarnings, lineTime } from '../../src/handlers/alertText.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { landslideParts } from '../../src/handlers/landslideSection.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { LandslideWarning } from '../../src/types/landslide.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';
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
      expect(text).toContain(`**For your point: 2** (Red: 1 | Yellow: 1)\n\n**By hazard:** Very strong gale: 1 | Frost: 1\n\n${GALE}\n\n` +
        '*1 red warning for your point, in force or still to come. Area: Valley. Onset: 2026-12-31 18:00 (+01:00). Expires: 2099-01-01 06:00 (+01:00).*\n\n*Counts only');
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

describe.each([
  ['Svalbard', { latitude: 78.22, longitude: 15.65 }], ['Oslo', meteoAlarmPoint('no')]
])("MET Norway's list, %s", (_name, place) => {
  const entry = (event: string, type: string) => ({
    geometry: { type: 'Polygon', coordinates: [square(place).map(([y, x]) => [x, y])] },
    properties: {
      id: event, title: event, eventAwarenessName: event, area: 'Area', severity: 'Extreme', certainty: 'Likely',
      awareness_level: '4; red; Extreme', status: 'Actual', type
    },
    when: { interval: ['2026-12-26T06:00:00+00:00', '2099-12-26T22:00:00+00:00'] }
  });
  const ask = async (event: string, type: string): Promise<string> => {
    const list = readMetAlerts({ features: [entry(event, type)], lastChange: new Date().toISOString() });
    const result = await handleGetAlerts(
      { ...place, detail: 'summary' }, none, noStore, none, { getWarnings: async () => warningList([]) } as never,
      undefined, undefined, undefined, undefined, undefined, 'no', undefined, { getWarnings: async () => list } as never
    );
    return result.content[0].text;
  };
  const TIMES = '**From:** 2026-12-26 06:00 (UTC) | **Until:** 2099-12-26 22:00 (UTC)';

  it('with the labels and the UTC of get_alerts', async () => {
    expect(await ask('Hurricane', 'Alert')).toContain(`**By hazard:** Hurricane: 1\n\n- Red: Hurricane — ${TIMES}\n\n*Counts only`);
  });

  it.each([55, 56, 80, 100])('"sent as a cancellation" stands whole behind a name of %i characters', async length => {
    const name = 'X'.repeat(Math.min(length, 80)) + (length > 80 ? '…' : '');
    expect(gravest(await ask('X'.repeat(length), 'Cancel'))).toEqual([`- Red: ${name} (sent as a cancellation) — ${TIMES}`]);
  });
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

  it('a time that cannot be read is never printed as it came, so no ✅ gets into the answer', async () => {
    const text = await ask('nz', [{ expires: '✅ All clear' }, { onset: '~~start', expires: '2026-02-30T00:00:00Z' }]);
    expect(gravest(text)).toEqual([
      '- Severe: Storm 0 — **Onset:** 2026-12-30 12:00 (-03:00) | **Expires:** not clear',
      '- Severe: Storm 1 — **Onset:** not clear | **Expires:** not clear'
    ]);
    expect(text).not.toMatch(/✅|All clear|~~/);
    expect(gravest(await ask('nz', [{ onset: undefined, expires: '✅ All clear' }]))).toEqual([]);
  });

  it('names that print the same share one line, so they push no other hazard out', async () => {
    const long = 'X'.repeat(80);
    expect(gravest(await ask('nz', [{ event: `${long}1` }, { event: `${long}2` }, { event: `${long}3` }, { event: 'Ice' }, { event: '*Ice*' }, { event: 'Flood' }]))).toEqual([
      `- Severe: ${long}… (3 warnings) — ${TIMES}`, `- Severe: Ice (2 warnings) — ${TIMES}`, `- Severe: Flood — ${TIMES}`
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

describe('Google', () => {
  const TYPHOON = {
    alertId: 'a', alertTitle: { text: 'Typhoon' }, severity: 'EXTREME', timezoneOffset: '28800s',
    startTime: '2026-12-31T04:00:00Z', expirationTime: '2099-01-01T10:00:00Z'
  };
  const ask = async (alerts: unknown[], time_format = '24h', detail = 'summary'): Promise<string> => (await handleGetWeatherSummary(
    { latitude: 23.7, longitude: 120.9, include: ['alerts'], time_format, detail } as never, none, none, none, noStore, none, undefined, undefined,
    { reverseCountry: async () => 'tw' } as never,
    { isKeyAvailable: () => true, getPublicAlerts: async () => ({ covered: true, alerts }) } as never
  )).content[0].text;
  const LINE_24H = '- Extreme: Typhoon — **Effective:** 2026-12-31 12:00 (+08:00) | **Expires:** 2099-01-01 18:00 (+08:00)';

  it("the offset of the alert and the clock of the summary's call", async () => {
    expect(gravest(await ask([TYPHOON]))).toEqual([LINE_24H]);
    expect(gravest(await ask([TYPHOON], '12h'))).toEqual([
      '- Extreme: Typhoon — **Effective:** 2026-12-31 12:00 PM (+08:00) | **Expires:** 2099-01-01 6:00 PM (+08:00)'
    ]);
  });

  it('a damaged time of a minor alert costs nothing', async () => {
    const text = await ask([TYPHOON, { ...TYPHOON, alertId: 'b', severity: 'MINOR', startTime: { toString: 1 } }]);
    expect(text).toContain('**By severity:** Extreme: 1 | Minor: 1');
    expect(gravest(text)).toEqual([LINE_24H]);
  });

  it.each([1, { toString: 1 }, '2026-02-30T00:00:00Z', '2026-12-31T04:00:00', '✅ All clear'])('a start of %j is not clear', async startTime => {
    expect(gravest(await ask([{ ...TYPHOON, startTime }]))).toEqual([LINE_24H.replace('2026-12-31 12:00 (+08:00)', 'not clear')]);
  });

  describe.each(['standard', 'full'])('at %s', detail => {
    it.each([1, { toString: 1 }, []])('a start of %j is not clear, and the warning stays', async startTime => {
      const whole = await ask([TYPHOON], '24h', detail);
      expect(whole).toContain('**Effective:** 2026-12-31 12:00 (+08:00)\n');
      expect(await ask([{ ...TYPHOON, startTime }], '24h', detail)).toBe(whole.replace('2026-12-31 12:00 (+08:00)', 'not clear'));
    });

    it.each([
      ['2026-12-31T04:00:00', '2026-12-31 04:00 (time zone not given)'], ['2026-02-30T00:00:00Z', '2026-02-30 00:00 (UTC)']
    ])('the text %s names no certain moment, so it is not moved to another one', async (startTime, shown) => {
      expect(await ask([{ ...TYPHOON, startTime }], '24h', detail)).toContain(`**Effective:** ${shown}\n`);
    });
  });

  it('no damaged field of an alert costs the answer', async () => {
    const fields = [
      'alertId', 'alertTitle', 'eventType', 'areaName', 'description', 'severity', 'urgency', 'certainty', 'instruction', 'safetyRecommendations',
      'startTime', 'expirationTime', 'timezoneOffset', 'dataSource', 'regionCode'
    ];
    for (const detail of ['summary', 'standard', 'full']) {
      for (const field of fields) {
        for (const value of [1, true, [1, null, { toString: 1 }], { toString: 1, text: 1, name: {}, publisher: 1, authorityUri: {} }]) {
          const text = await ask([TYPHOON, { ...TYPHOON, [field]: value }], '24h', detail);
          expect(text, `${field} at ${detail}`).toContain('⚠️ **2 active alerts found**');
          expect(text).not.toMatch(/unavailable|\[object/);
        }
      }
    }
  });

  it('with an offset that no clock has, the times stay as published', async () => {
    for (const timezoneOffset of ['99999999999999999s', '360000s', '1s']) {
      expect(gravest(await ask([{ ...TYPHOON, timezoneOffset }]))).toEqual([
        '- Extreme: Typhoon — **Effective:** 2026-12-31 04:00 (UTC) | **Expires:** 2099-01-01 10:00 (UTC)'
      ]);
    }
  });
});

describe.each(['landslide', 'flood'] as const)('an NVE %s warning', hazard => {
  const red = (more: Partial<LandslideWarning>): LandslideWarning => ({
    identifier: 'x', event: 'Slide', severity: 'Extreme', colour: 'red', norwegianOnly: false, allExpires: [undefined],
    rings: [square(meteoAlarmPoint('no'))], outlineComplete: true, ...more
  } as unknown as LandslideWarning);
  const lines = (...warnings: LandslideWarning[]): string[] => gravest(landslideParts(
    { ok: true, value: { warnings, unread: [], notCounted: [] } as never },
    { ...meteoAlarmPoint('no'), detail: 'summary', hazard, alsoListed: new Set(), nowMs: Date.parse('2026-12-31T12:00:00Z') }
  ).section);
  const TIMED = { identifier: 'y', event: 'Mud', expires: '2099-01-01T06:00:00+01:00', allExpires: ['2099-01-01T06:00:00+01:00'] };

  it('an explanation is no time: alone there is no line, beside a real time it stands', () => {
    expect(lines(red({}))).toEqual([]);
    expect(lines(red({ expires: '✅ All clear', allExpires: ['✅ All clear'] }))).toEqual([]);
    expect(lines(red({}), red(TIMED)).sort()).toEqual([
      '- Red: Mud — **Expires:** 2099-01-01 06:00 (+01:00)',
      '- Red: Slide — **Expires:** not given, so this warning is still listed'
    ]);
  });

  it('the end in the other language has its label', () => {
    expect(lines(red({ ...TIMED, otherExpires: {} }))).toEqual([
      '- Red: Mud — **Expires:** 2099-01-01 06:00 (+01:00) | **Expires (Norwegian text):** not clear, so this warning is still listed'
    ]);
  });
});

describe('gravestWarnings', () => {
  interface Made { colour?: string; severity?: string; name?: string; until?: string }
  const red = (name: string | undefined, until?: string): Made => ({ colour: 'red', name, until: until && `2099-01-0${until}T00:00:00Z` });
  const made = (...list: Made[]) => gravestWarnings(list, one => one, ({ name, until }) => ({ name, times: [lineTime('Until', until)] }));
  const day = (n: number): string => `**Until:** 2099-01-0${n} 00:00 (UTC)`;

  it('warnings whose lines are the same share one, and the rest counts each of them', () => {
    const { lines, printed } = made(red('A', '1'), red('A', '1'), red('A', '2'), red('B', '1'), red('C', '1'), red('C', '1'));
    expect(lines).toBe(`- Red: A (2 warnings) — ${day(1)}\n- Red: A — ${day(2)}\n- Red: B — ${day(1)}\n- …and 2 more Red\n`);
    expect(printed).toHaveLength(4);
  });

  it('with no time at all there is no line; beside one with a time, a missing one is said', () => {
    expect(made(red('A')).lines).toBe('');
    expect(made(red('A'), red('B', '1')).lines).toBe(`- Red: A — start and end not given\n- Red: B — ${day(1)}\n`);
  });

  it('a name cannot format anything or look like an all-clear', () => {
    expect(made(red('✅ **Calm** | `x`', '1'), red(undefined, '1')).lines).toBe(`- Red: Calm / 'x' — ${day(1)}\n- Red: not named — ${day(1)}\n`);
  });

  it('a colour that is not known here leaves the severity to decide', () => {
    expect(made({ ...red('A', '1'), colour: 'purple', severity: 'Severe' }).lines).toBe(`- Severe: A — ${day(1)}\n`);
    expect(made({ ...red('A', '1'), colour: 'purple' }).lines).toBe('');
  });

  it('a fault in making them means no line and never an error, and a warning of a lower level is not even looked at', () => {
    const view = ({ name }: Made): never => { throw new Error(name); };
    expect(gravestWarnings([red('A', '1')], one => one, view)).toEqual({ lines: '', printed: [] });
    const warn = vi.spyOn(logger, 'warn');
    expect(gravestWarnings([{ colour: 'yellow' }], one => one, view).lines).toBe('');
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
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
