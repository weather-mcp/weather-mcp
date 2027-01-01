/**
 * Warnings that looked milder or vaguer than their source (plan-tour-4-warnings D1 to D5). At Bordeaux on 1 January 2027
 * the summary said `Red: 2` with no place or time, and both were for Gironde, the city's own department. At Hamburg an
 * orange circle stood above `Red (Severe)`. At Paraparaumu an orange warning read `Moderate: 1`.
 */
import { describe, expect, it } from 'vitest';
import { gravestWarnings, lineTime } from '../../src/handlers/alertText.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { compareBySeverityThenExpiry } from '../../src/utils/alertOrder.js';
import { alertsAnswer, madeWarning, meteoAlarmPoint, summaryAnswer, warningList } from '../helpers/meteoAlarmAnswer.js';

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

  it('prints one instant once, also in two zones', async () => {
    const [line] = await lineOf([red({ onset: '2027-01-01T12:00:00+01:00' }), red({ identifier: 'b', onset: '2027-01-01T11:00:00Z' })]);
    expect(line).toMatch(/ Onset: 2027-01-01 1[12]:00 \((?:UTC|\+01:00)\)\. /);
    expect((await lineOf([red({ onset: '2027-01-01T12:00:00Z' }), red({ identifier: 'b', onset: '2027-01-01T12:00:30Z' })]))[0]).toContain(' Onset: 2027-01-01 12:00 (UTC). ');
  });

  it('counts a time that is missing or cannot be read, and never prints it', async () => {
    const [line] = await lineOf([red(), red({ identifier: 'b', onset: undefined }), red({ identifier: 'c', onset: '✅ over' })]);
    expect(line).toContain('Onset: 2027-01-01 11:30 (+01:00) (2 not given or not clear). ');
    expect(await lineOf([red({ onset: undefined })])).toEqual([expect.stringContaining('. Onset: not given or not clear. Expires: 2099')]);
  });

  it.each(['onset', 'expires'])('a time without a zone never stands for a known first or last one (%s)', async field => {
    const at = (...times: string[]): Promise<string[]> => lineOf(times.map((time, i) => red({ identifier: `t${i}`, [field]: time })));
    const label = field === 'onset' ? 'Onset' : 'Expires';
    const [line] = await at('2099-01-01T12:00:00+01:00', '2099-01-01T12:30:00', '2099-01-01T13:00:00+01:00', '2099-02-30T13:00:00Z');
    expect(line).toContain(
      `${label}: between 2099-01-01 12:00 (+01:00) and 2099-01-01 13:00 (+01:00) (1 without a time zone, 1 not given or not clear).`
    );
    expect((await at('2099-01-01T12:30:00', '2099-01-01T14:30:00'))[0]).toContain(`${label}: not clear (2 without a time zone).`);
  });

  it('bounds the names, counts the rest, and no name can format the text', async () => {
    const [line] = await lineOf([...Array.from({ length: 60 }, (_, i) => red({ identifier: `r${i}`, areaDesc: [`**${i}** ✅ ${'x'.repeat(200)}`] })), red({ areaDesc: [] })]);
    expect(line).toContain('; and 48 more; 1 with no area. Onset: ');
    expect(line.length).toBeLessThan(1400);
    expect(line.slice(1, -1)).not.toMatch(/[*✅]/);
  });
});

describe.each(['no', 'se', 'ch', 'gb', 'ee', 'lv'])('a country matched by drawn area (%s)', country => {
  const { latitude, longitude } = meteoAlarmPoint(country);
  const drawn = (identifier: string, colour: string, north = 0, more: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning => red({
    identifier, colour, areaDesc: [identifier], outlineComplete: true,
    rings: [[[-0.1, -0.1], [-0.1, 0.1], [0.1, 0.1], [0.1, -0.1], [-0.1, -0.1]].map(([y, x]) => [latitude + north + y, longitude + x] as [number, number])],
    ...more
  });
  // Norway has its groups only beside MET Norway's own list, here an empty one
  const ask = async (warnings: MeteoAlarmWarning[]): Promise<string> => (await handleGetAlerts(
    { latitude, longitude, detail: 'summary' }, {} as never, { get: () => undefined } as never, {} as never,
    { getWarnings: async () => warningList(warnings) } as never, undefined, undefined, undefined, undefined, undefined, country, undefined,
    { getWarnings: async () => ({ entries: [], trimmed: false, updated: new Date().toISOString() }) } as never
  )).content[0].text;
  const named = async (warnings: MeteoAlarmWarning[]): Promise<string[]> =>
    (await ask(warnings)).split('\n').filter(line => line.includes('still to come'));
  const TIMES = 'Onset: 2027-01-01 11:30 (+01:00). Expires: 2099-01-02 00:00 (+01:00).*';

  it('names the highest colour for the point, not the higher one elsewhere, and says so', async () => {
    const text = await ask([drawn('Far', 'red', -1), drawn('Here', 'orange'), drawn('Mild', 'yellow')]);
    expect(text).toContain('**By colour:** Red: 1 | Orange: 1 | Yellow: 1\n');
    expect(text.split('**Elsewhere in')[0]).toContain(`\n\n*1 orange warning for your point, in force or still to come. Area: Here. ${TIMES}\n\n`);
    expect(await named([drawn('Far', 'red', -1), drawn('Here', 'orange')])).toHaveLength(1);
    expect(await named([drawn('Here', 'red'), drawn('Other', 'orange')])).toEqual([`*1 red warning for your point, in force or still to come. Area: Here. ${TIMES}`]);
  });

  it('has no line when the red and orange ones are elsewhere, and keeps their counts', async () => {
    const text = await ask([drawn('Far', 'red', -1), drawn('Mild', 'yellow')]);
    expect(text).toContain('(Red: 1)');
    expect(text).not.toContain('still to come');
  });

  it.each([
    ['no outline', -1, { rings: undefined, outlineComplete: undefined }, 'with no usable area published, may apply'],
    ['an outline that is not whole', -1, { outlineComplete: false }, 'with no usable area published, may apply'],
    ['a place just beside it', 0.13, {}, 'within 5 km, not over it']
  ])('names one with %s, and says that it is not drawn over the point', async (_name, north, more, where) => {
    expect(await named([drawn('Unplaced', 'red', north, more)])).toEqual([
      `*1 red warning listed for your point (${where}), in force or still to come. Area: Unplaced. ${TIMES}`
    ]);
  });

  it('splits the named ones alone by where they are, and has no split when all are over the point', async () => {
    const over = [drawn('A', 'orange'), drawn('B', 'orange')];
    const beside = [0.13, 0.131, 0.132].map((north, i) => drawn(`N${i}`, 'orange', north));
    const [near] = await named([...over, ...beside, drawn('Mild', 'yellow', 0.13)]);
    expect(near).toMatch(/^\*5 orange warnings listed for your point \(2 drawn over it; 3 within 5 km, not over it\), in force or still to come\. Areas: /);
    const [all] = await named([...over, ...beside, drawn('U', 'orange', -1, { outlineComplete: false })]);
    expect(all).toContain('*6 orange warnings listed for your point (2 drawn over it; 3 within 5 km, not over it; 1 with no usable area published, may apply), in');
    expect((await named([...over, drawn('Mild', 'yellow', 0.13)]))[0]).toMatch(/^\*2 orange warnings for your point, in force/);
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

  it('names a severity above the colour too, and a yellow one keeps its line by severity', async () => {
    const text = await ask([{ severity: 'Extreme', colour: 'Orange' }, { severity: 'Severe', colour: 'Yellow' }]);
    expect(text).toContain(`\n\n- Orange (Extreme): Heavy Rain 0 — ${TIMES}\n- Severe: rain — ${TIMES}\n\n`);
  });

  it('takes no line from the three by severity', async () => {
    const severe = ['Rain', 'Hail', 'Tornado'].map(event => ({ severity: 'Severe', event }));
    expect(await ask([...severe, { severity: 'Severe', colour: 'Red', event: 'Flood' }])).toContain(
      `\n\n- Red: Heavy Rain 3 — ${TIMES}\n- Severe: Rain — ${TIMES}\n- Severe: Hail — ${TIMES}\n- Severe: Tornado — ${TIMES}\n\n`
    );
  });

  it('red goes before orange of a higher severity, which keeps a line; none stands twice', async () => {
    const orange = ['Rain', 'Hail', 'Tornado', 'Snow'].map(event => ({ severity: 'Extreme', colour: 'Orange', event }));
    expect(await ask([...orange, { severity: 'Severe', colour: 'Red', event: 'Flood' }])).toContain(
      `\n\n- Red: Heavy Rain 4 — ${TIMES}\n- Orange (Extreme): Heavy Rain 0 — ${TIMES}\n- Orange (Extreme): Heavy Rain 1 — ${TIMES}\n` +
        `- …and 1 more Orange (Extreme)\n- Extreme: Tornado — ${TIMES}\n\n`
    );
  });

  it('has its headline without any time', async () => {
    const none = { onset: undefined, expires: undefined };
    expect(await ask([{ colour: 'Orange', ...none }])).toContain('\n\n- Orange: Heavy Rain 0 — **Onset:** not given | **Expires:** not given\n\n');
    expect(await ask([{ severity: 'Severe', ...none }])).not.toMatch(/^- /m);
  });

  it('random sets: what had its times by severity has them, the highest colour is named, and the counts add up', async () => {
    let seed = 20270101;
    const pick = <T>(...values: T[]): T => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return values[(seed >>> 16) % values.length];
    };
    const time = (day: string): string | undefined =>
      pick(`2099-${day}T0${pick(1, 2, 3)}:00:00+13:00`, `2099-${day}T05:00:00`, `2099-${day}T06:00:00Z`, undefined, 'soon');
    for (let round = 0; round < 400; round++) {
      const made = Array.from({ length: pick(1, 2, 4, 6, 9) }, (_, i) => ({
        event: pick(`E${i}e`, `E${i}e`, 'common'), headline: pick(`H${i}h`, `H${i}h`, 'common', undefined, '*** ✅'),
        severity: pick('Extreme', 'Severe', 'Severe', 'Moderate', 'Minor', undefined), colour: pick('Red', 'Orange', 'Yellow', undefined),
        onset: time('01-02'), effective: pick(undefined, time('01-01')), expires: time('01-03')
      }));
      const text = await ask(made);
      const lines = text.split('\n').filter(line => line.startsWith('- '));
      const timesOf = ({ onset, effective, expires }: (typeof made)[number]) => {
        const start = lineTime('Onset', onset);
        return [start.text === undefined ? lineTime('Effective', effective) : start, lineTime('Expires', expires)];
      };
      const before = gravestWarnings([...made].sort(compareBySeverityThenExpiry), ({ severity }) => ({ severity }), warning => ({
        name: warning.event, times: timesOf(warning)
      }));
      for (const warning of before.printed) {
        const times = timesOf(warning).flatMap(({ label, text: at }) => (at === undefined ? [] : [`**${label}:** ${at}`]));
        expect(lines.some(line => [warning.event, warning.headline].some(name => name !== undefined && line.includes(name)) &&
          times.every(at => line.includes(at))), `round ${round}: ${warning.event}\n${text}`).toBe(true);
      }
      const own = made.filter(({ colour }) => colour === 'Red' || colour === 'Orange');
      if (own.length > 0) {
        expect(lines[0]).toMatch(own.some(({ colour }) => colour === 'Red') ? /^- Red\b/ : /^- Orange\b/);
      } else {
        expect(`${lines.join('\n')}\n`).toBe(before.lines || '\n');
      }
      const counted = lines.flatMap(line => (line.startsWith('- …')
        ? [...line.matchAll(/(\d+) more/g)].map(([, n]) => Number(n))
        : [Number(/ \((\d+) warnings\) — /.exec(line)?.[1] ?? 1)])).reduce((sum, n) => sum + n, 0);
      const severe = made.filter(warning => !own.includes(warning) && ['Extreme', 'Severe'].includes(warning.severity ?? ''));
      expect(counted, `round ${round}\n${text}`).toBe(own.length + (before.lines === '' ? 0 : severe.length));
    }
  });

  it('takes the event where there is no headline, and no headline can format the text', async () => {
    for (const headline of [undefined, '***✅***', '— !']) {
      expect(await ask([{ colour: 'Orange', headline }])).toContain(`- Orange: rain — ${TIMES}`);
    }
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
