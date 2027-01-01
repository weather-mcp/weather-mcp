/**
 * A MeteoAlarm list for a whole country that is longer than an answer shows: a line names the areas of the
 * gravest warnings left out (plan-tour-3-warnings D1). At Innsbruck on 1 January 2027 ten orange warnings of
 * other districts stood in the answer, and the city's own was only counted.
 *
 * Through `get_alerts` with the real service and a stubbed adapter. Expected lines are whole literals.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { exchange, SAVED_AT } from '../helpers/meteoAlarmShortList.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

interface Entry {
  area?: string;
  /** Several areas of one warning. */
  areas?: string[];
  colour?: string;
  severity?: string;
}

const districts = (count: number, colour: string, name = 'District'): Entry[] =>
  Array.from({ length: count }, (_, i) => ({ area: `${name} ${i + 1}`, colour }));

/** The end of each warning is a minute after that of the one before, so the list keeps this order within a colour. */
const body = (entries: Entry[]): string =>
  JSON.stringify({
    warnings: entries.map(({ area, areas = area === undefined ? [] : [area], colour, severity }, i) => ({
      uuid: `uuid-${i}`,
      alert: {
        identifier: `A-${i}`,
        sender: 'https://met.example/',
        sent: '2026-12-24T08:00:00+00:00',
        status: 'Actual',
        msgType: 'Alert',
        scope: 'Public',
        info: [{
          language: 'en-GB',
          event: `Event ${i}`,
          severity: severity ?? 'Moderate',
          urgency: 'Expected',
          certainty: 'Likely',
          expires: new Date(Date.UTC(2026, 11, 25, 9, i)).toISOString().replace('.000Z', '+00:00'),
          area: areas.map(areaDesc => ({ areaDesc })),
          ...(colour === undefined ? {} : { parameter: [{ valueName: 'awareness_level', value: `3; ${colour}; x` }] })
        }]
      }
    }))
  });

async function ask(entries: Entry[], detail?: string, [slug, code] = ['austria', 'at']): Promise<string> {
  const result = await handleGetAlerts(
    { latitude: 47.27, longitude: 11.4, detail },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    exchange({ [`/api/v1/warnings/feeds-${slug}`]: body(entries) }).service,
    undefined,
    nominatimAnswering(code)
  );
  return result.content[0].text;
}

const naming = (text: string): string[] => text.split('\n').filter(line => line.includes('still to come'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SAVED_AT);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the areas of the gravest MeteoAlarm warnings that are not shown', () => {
  it('names the city, directly below the line on the rest', async () => {
    const text = await ask([...districts(10, 'orange'), { area: 'Innsbruck (Stadt)', colour: 'orange' },
      { area: 'Innsbruck (Land)', colour: 'orange' }, { area: 'innsbruck (land)', colour: 'orange' }, ...districts(40, 'yellow', 'Valley')]);
    expect(text).toContain(
      '*…and 43 more warnings (3 orange), mostly Moderate. Use detail="full" to see more.*\n\n' +
      '*3 orange warnings, in force or still to come, are not shown above. Areas: Innsbruck (Stadt); Innsbruck (Land). ' +
      'Use detail="full" to see them.*\n\n'
    );
    expect(text).not.toContain('Valley');
  });

  it('names one yellow warning when only yellow ones are left out', async () => {
    expect(naming(await ask([...districts(10, 'orange'), { area: 'Lienz', colour: 'yellow' }]))).toEqual([
      '*1 yellow warning, in force or still to come, is not shown above. Area: Lienz. Use detail="full" to see it.*'
    ]);
  });

  it('names 40 areas at most, and says that "full" has a limit too', async () => {
    const [line, ...others] = naming(await ask(districts(60, 'yellow')));
    expect(others).toEqual([]);
    expect(line).toMatch(/^\*50 yellow warnings, .* Areas: District 11; District 12; /);
    expect(line.endsWith(
      'District 50; and 10 more. detail="full" shows 25 warnings at most; all are on https://www.meteoalarm.org.*'
    )).toBe(true);
  });

  it('stays short with long names, and no name can format the text', async () => {
    const long = Array.from({ length: 30 }, (_, i) => ({ area: `**${i}** ${'x'.repeat(200)}`, colour: 'red' }));
    const [line] = naming(await ask(long));
    expect(line.length).toBeLessThan(1300);
    expect(line.slice(1, -1)).not.toContain('*');
    expect(line).toContain('; and 8 more. ');
  });

  it.each([40, 41])('1,000 characters are all named, and one more is not: a last name of %i', async last => {
    const names = [...Array.from({ length: 12 }, (_, i) => String.fromCharCode(97 + i).repeat(80)), 'z'.repeat(last)];
    const [line] = naming(await ask([...districts(10, 'red'), ...names.map(area => ({ area, colour: 'orange' }))]));
    expect(line.includes('z'.repeat(last))).toBe(last === 40);
    expect(line.includes('; and 1 more. ')).toBe(last === 41);
    expect(line).toContain('l'.repeat(80));
  });

  it('counts a warning with no area, and does not call a level by a colour that one of them lacks', async () => {
    expect(naming(await ask([...districts(10, 'red'), { area: 'Lienz', colour: 'orange' }, { severity: 'Severe' }]))).toEqual([
      '*2 warnings of the highest level among these, in force or still to come, are not shown above. ' +
      'Areas: Lienz; 1 with no area. Use detail="full" to see them.*'
    ]);
  });

  it('nor by the colour of the first when a later one has another or none', async () => {
    const [line] = naming(await ask([...districts(11, 'orange').map(entry => ({ ...entry, severity: 'Severe' })), { area: 'Lienz', severity: 'Severe' }]));
    expect(line).toMatch(/^\*2 warnings of the highest level among these, .* Areas: District 11; Lienz\. /);
  });

  it('does not repeat a colour that is no level', async () => {
    const [line] = naming(await ask([...districts(10, 'red'), { area: 'Lienz', colour: 'violet', severity: 'Severe' }]));
    expect(line).toMatch(/^\*1 warning of the highest level among these, .* Area: Lienz\. /);
  });

  it.each([[25, 'Use detail="full" to see them.'], [26, 'detail="full" shows 25 warnings at most; all are on https://www.meteoalarm.org.']])(
    'says that "full" shows them only when it shows them all: %i warnings', async (count, where) => {
      expect(naming(await ask(districts(count, 'orange')))[0].endsWith(`; District ${count}. ${where}*`)).toBe(true);
    }
  );

  it('at "full" names what is beyond 25', async () => {
    expect(naming(await ask(districts(26, 'orange'), 'full'))).toEqual([
      '*1 orange warning, in force or still to come, is not shown above. Area: District 26. ' +
      'This answer shows 25 warnings at most; all are on https://www.meteoalarm.org.*'
    ]);
  });
});

describe('no such line', () => {
  it('when every warning is shown', async () => {
    expect(naming(await ask(districts(10, 'orange')))).toEqual([]);
  });

  it('at "summary", which lists none and has a line of its own on orange and red (alerts-gravest-colour.test.ts)', async () => {
    expect(await ask(districts(60, 'orange'), 'summary')).not.toContain('not shown above');
    expect(naming(await ask(districts(60, 'yellow'), 'summary'))).toEqual([]);
  });

  it('in a country whose warnings are grouped by the point', async () => {
    const text = await ask(districts(60, 'orange'), undefined, ['sweden', 'se']);
    expect(text).toContain('*…and 50 more warnings (50 orange)');
    expect(naming(text)).toEqual([]);
  });
});

describe('an area name that leaves an entity open at its end', () => {
  const tail = (areas: string[]): Entry[] => [...districts(10, 'orange'), ...areas.map(area => ({ area, colour: 'orange' }))];

  it.each([
    ['&#9989', '& #9989'],
    ['&#x2705', '& #x2705'],
    ['&check', '& check'],
    // `hazardName` takes the doubled ampersand back first
    ['&amp;#9989', '& #9989'],
    // The cut at 80 characters ends the name with its own mark
    [`${'x'.repeat(75)}&#9989 and more`, `${'x'.repeat(75)}&#998…`]
  ])('%s prints no mark with the semicolon between two names', async (area, printed) => {
    const [line] = naming(await ask(tail([area, 'Innsbruck'])));
    expect(line).toContain(` Areas: ${printed}; Innsbruck. `);
    expect(line).not.toMatch(/&#?\w+;/);
  });

  it('nor with the one before a count', async () => {
    const counted = naming(await ask([...tail(Array.from({ length: 39 }, (_, i) => `Town ${i}`)), { area: '&#9989', colour: 'orange' }, { area: 'Z', colour: 'orange' }]))[0];
    expect(counted).toContain('; & #9989; and 1 more. ');
    expect(naming(await ask([...tail(['&#9989']), { colour: 'orange' }]))[0]).toContain(' Areas: & #9989; 1 with no area. ');
  });

  it('nor in the area line of a warning', async () => {
    const text = await ask([{ colour: 'orange', areas: ['&#9989', 'Innsbruck'] }]);
    expect(text).toContain('**Area:** & #9989; Innsbruck\n');
  });
});
