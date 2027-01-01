/**
 * Warnings that looked milder or vaguer than their source (plan-tour-4-warnings D1 to D5). At Bordeaux on 1 January 2027
 * the summary said `Red: 2` with no place or time, and both were for Gironde, the city's own department. At Hamburg an
 * orange circle stood above `Red (Severe)`. At Paraparaumu an orange warning read `Moderate: 1`.
 */
import { describe, expect, it } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { alertsAnswer, madeWarning, summaryAnswer, warningList } from '../helpers/meteoAlarmAnswer.js';

const red = (more: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning => madeWarning({
  identifier: 'red.1', event: 'Rain', colour: 'red', severity: 'Extreme', areaDesc: ['Landes', 'Gironde'],
  onset: '2027-01-01T11:30:00+01:00', expires: '2099-01-02T00:00:00+01:00', ...more
});
const LINE = /^\*\d+ (?:red|orange) warnings?, in force or still to come\. /;
const lineOf = async (warnings: MeteoAlarmWarning[], country = 'fr'): Promise<string[]> =>
  (await alertsAnswer(country, warningList(warnings), { detail: 'summary' })).split('\n').filter(line => LINE.test(line));

describe('the gravest colour of a MeteoAlarm list at detail="summary"', () => {
  const later = red({ identifier: 'red.2', onset: '2099-01-02T00:00:00+01:00', expires: '2099-01-03T00:00:00+01:00' });
  const NAMED =
    '*2 red warnings, in force or still to come. Areas: Landes; Gironde. ' +
    'Onset: between 2027-01-01 11:30 (+01:00) and 2099-01-02 00:00 (+01:00). ' +
    'Expires: between 2099-01-02 00:00 (+01:00) and 2099-01-03 00:00 (+01:00).*';

  it('is named with areas and times in both tools, below the counts', async () => {
    const list = warningList([later, madeWarning({ colour: 'orange', areaDesc: ['Nord'] }), red()]);
    for (const text of [await alertsAnswer('fr', list, { detail: 'summary' }), await summaryAnswer('fr', list)]) {
      expect(text).toContain('**By colour:** Red: 2 | Orange: 1\n');
      expect(text).toContain(`(+01:00)\n\n${NAMED}\n\n*Counts only`);
      expect(text).not.toContain('Nord');
    }
  });

  it('is not at the other levels of detail', async () => {
    for (const detail of ['standard', 'full']) {
      expect(await alertsAnswer('fr', warningList([red(), later]), { detail })).not.toContain('still to come');
    }
  });

  it('is orange when there is no red one, whatever the severity', async () => {
    expect(await lineOf([red({ colour: 'orange', severity: 'Minor' }), madeWarning({ severity: 'Extreme' })])).toEqual([
      '*1 orange warning, in force or still to come. Area: Landes; Gironde. Onset: 2027-01-01 11:30 (+01:00). Expires: 2099-01-02 00:00 (+01:00).*'
    ]);
  });

  it.each([['yellow', 'Extreme'], ['violet', 'Extreme'], [undefined, 'Extreme']])('has no line for %s with %s', async (colour, severity) => {
    expect(await lineOf([red({ colour, severity })])).toEqual([]);
  });

  it('puts the moments in order, not the texts', async () => {
    const [line] = await lineOf([red({ onset: '2027-01-01T12:00:00+03:00' }), red({ identifier: 'b', onset: '2027-01-01T10:00:00Z' })]);
    expect(line).toContain('Onset: between 2027-01-01 12:00 (+03:00) and 2027-01-01 10:00 (UTC). ');
  });

  it('counts a time that is missing or cannot be read, and never prints it', async () => {
    const [line] = await lineOf([red(), red({ identifier: 'b', onset: undefined }), red({ identifier: 'c', onset: '✅ over' })]);
    expect(line).toContain('Onset: 2027-01-01 11:30 (+01:00) (2 not given or not clear). ');
    expect(await lineOf([red({ onset: undefined })])).toEqual([expect.stringContaining('. Onset: not given or not clear. Expires: 2099')]);
  });

  it('bounds the names, counts the rest, and no name can format the text', async () => {
    const [line] = await lineOf([...Array.from({ length: 60 }, (_, i) => red({ identifier: `r${i}`, areaDesc: [`**${i}** ✅ ${'x'.repeat(200)}`] })), red({ areaDesc: [] })]);
    expect(line).toContain('; and 48 more; 1 with no area. Onset: ');
    expect(line.length).toBeLessThan(1400);
    expect(line.slice(1, -1)).not.toMatch(/[*✅]/);
  });
});

describe('the circle of a MeteoAlarm warning', () => {
  it.each([
    ['red', 'Severe', '🔴'], ['red', 'Minor', '🔴'], ['orange', 'Moderate', '🟠'], ['orange', undefined, '🟠'],
    // Never milder than the severity
    ['orange', 'Extreme', '🔴'], ['yellow', 'Severe', '🟠'],
    // With no orange or red warning an answer stays as it was
    ['yellow', 'Minor', '🔵'], ['yellow', undefined, '⚪'], ['violet', 'Moderate', '🟡'], ['constructor', 'Moderate', '🟡'], [undefined, 'Moderate', '🟡']
  ])('%s with %s is %s', async (colour, severity, circle) => {
    for (const detail of ['standard', 'full']) {
      expect(await alertsAnswer('de', warningList([red({ colour, severity })]), { detail })).toContain(`\n${circle} **Rain**`);
    }
  });
});

describe('a national feed with a colour of its own at detail="summary"', () => {
  const POINT = { latitude: -41.29, longitude: 174.78 };
  const ring = [[-41.4, 174.6], [-41.4, 174.9], [-41.1, 174.9], [-41.1, 174.6], [-41.4, 174.6]];
  const ask = async (warnings: Array<Record<string, unknown>>): Promise<string> => {
    const made = warnings.map((more, i) => ({
      identifier: `w${i}`, event: 'rain', headline: `Heavy Rain ${i}`, severity: 'Moderate', areaDesc: ['Area'], polygons: [ring], references: [],
      status: 'Actual', msgType: 'Alert', onset: '2027-01-02T09:00:00+13:00', expires: '2099-01-03T02:00:00+13:00', ...more
    }));
    const result = await handleGetAlerts(
      { ...POINT, detail: 'summary' }, {} as never, { get: () => undefined } as never, {} as never, undefined, undefined,
      { reverseCountry: async () => 'nz' } as never, undefined,
      { getWarnings: async () => ({ warnings: made, unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false }) } as never
    );
    return result.content[0].text;
  };
  const TIMES = '**Onset:** 2027-01-02 09:00 (+13:00) | **Expires:** 2099-01-03 02:00 (+13:00)';

  it('counts it below the severity, and prints headline, start and end', async () => {
    expect(await ask([{ colour: 'Orange' }])).toContain(
      `**Matched to your location:** Moderate: 1\n**By colour:** Orange: 1\n**By hazard:** rain: 1\n\n- Orange: Heavy Rain 0 — ${TIMES}\n\n*Counts only`
    );
  });

  it('puts the highest first, whatever its severity, three at most', async () => {
    const text = await ask([{ colour: 'Orange' }, { colour: 'Orange' }, { colour: 'Red' }, { colour: 'Orange' }, { severity: 'Minor', colour: 'Yellow' }]);
    expect(text).toContain('**By colour:** Red: 1 | Orange: 3 | Yellow: 1\n');
    expect(text).toContain(`\n\n- Red: Heavy Rain 2 — ${TIMES}\n- Orange: Heavy Rain 0 — ${TIMES}\n- Orange: Heavy Rain 1 — ${TIMES}\n- …and 1 more Orange\n`);
  });

  it('keeps the severity as the word of a line where it is above the colour', async () => {
    const text = await ask([{ severity: 'Extreme', colour: 'Orange' }, { severity: 'Severe', colour: 'Yellow' }]);
    expect(text).toContain(`- Extreme: rain — ${TIMES}\n- Severe: rain — ${TIMES}\n`);
  });

  it('takes the event where there is no headline, and no headline can format the text', async () => {
    expect(await ask([{ colour: 'Orange', headline: undefined }])).toContain(`- Orange: rain — ${TIMES}`);
    expect(await ask([{ colour: 'Orange', headline: '**All clear** ✅\n# x' }])).toContain(`- Orange: All clear # x — ${TIMES}`);
  });

  it('a group beside the point has its colours too', async () => {
    const beside = ring.map(([latitude, longitude]) => [latitude, longitude + 0.2]);
    expect(await ask([{ colour: 'Orange', polygons: [beside] }])).toMatch(/\*\*Drawn within 5 km, not over your point:\*\* Moderate: 1\n\*\*By colour:\*\* Orange: 1\n/);
  });

  it('changes nothing with yellow ones alone or with no colour', async () => {
    const plain = await ask([{}]);
    expect(await ask([{ colour: 'Yellow' }])).toBe(plain);
    expect(plain).not.toMatch(/By colour|^- /m);
  });
});
