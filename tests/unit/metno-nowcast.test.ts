/**
 * The pure module of MET Norway's radar nowcast (`src/utils/metnoNowcast.ts`).
 *
 * The three fixtures are whole live answers of 2026-12-27, 18:09Z: Oslo (dry), Vaasa (rain) and a place in
 * Jotunheimen that no radar reaches (HTTP 200, one step, no rate). Every test names its own clock (G67), and the
 * expected texts are literals, not the module's constants (G160).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  RADAR_FAILED_ERROR,
  RADAR_FAILED_NOTE,
  RADAR_NO_COVERAGE_TEXT,
  RADAR_UNAVAILABLE_NOTE,
  RADAR_UNAVAILABLE_TEXT,
  formatRadarNowcast,
  isInNordicNowcastBox,
  nordicNowcastZone,
  readMetnoNowcast,
  selectNowcastSteps,
  type RadarSeries
} from '../../src/utils/metnoNowcast.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';

const MINUTE = 60_000;
/** Ten seconds after the fixtures were captured. */
const NOW = Date.parse('2026-12-27T18:09:10Z');
const UNREADABLE = 'MET Norway radar nowcast answer is not readable';
const CREDIT =
  '---\n*Forecast data by MET Norway (CC BY 4.0: https://creativecommons.org/licenses/by/4.0/). This server converted times and units where needed.*\n';

type Body = {
  properties: {
    meta: { updated_at?: unknown; radar_coverage?: unknown; units?: Record<string, unknown> };
    timeseries: Array<{ time?: unknown; data: { instant: { details: { precipitation_rate?: unknown } } } }>;
  };
};
const fixture = (name: string): Body =>
  JSON.parse(readFileSync(new URL(`../fixtures/metno-nowcast/${name}.json`, import.meta.url), 'utf8')) as Body;
const oslo = (): Body => fixture('oslo-dry');

/** An `ok` body with these rates, 5 minutes apart. */
function bodyOf(rates: unknown[], start = '2026-12-27T18:10:00Z', updated = '2026-12-27T18:07:58Z'): Body {
  return {
    properties: {
      meta: { updated_at: updated, radar_coverage: 'ok', units: { precipitation_rate: 'mm/h' } },
      timeseries: rates.map((rate, i) => ({
        time: new Date(Date.parse(start) + i * 5 * MINUTE).toISOString().replace('.000Z', 'Z'),
        data: { instant: { details: rate === undefined ? {} : { precipitation_rate: rate } } }
      }))
    }
  };
}
function series(body: unknown): RadarSeries {
  const read = readMetnoNowcast(body);
  if (read.status !== 'ok') throw new Error(`fixture is ${read.status}`);
  return read;
}
/** Every kind of space before AM or PM as a plain one, on both sides (G365). */
const plain = (text: string): string => text.replace(/[\u202f\u00a0]/g, ' ');
function render(body: unknown, { now = NOW, zone = 'Europe/Oslo', prefs = METRIC_PREFERENCES } = {}): string {
  const read = series(body);
  const steps = selectNowcastSteps(read, now);
  if (steps === null) throw new Error('stale');
  return plain(formatRadarNowcast(read.updatedAtMs, steps, zone, prefs));
}
const cells = (text: string): string[] =>
  text.split('\n').filter(line => /^\| \d/.test(line)).map(line => line.split('|')[2].trim());
const clocks = (text: string): string[] =>
  text.split('\n').filter(line => /^\| \d/.test(line)).map(line => line.split('|')[1].trim());

describe('the box and the countries', () => {
  it.each([
    [54, 4, true], [71.5, 32, true], [53.99, 10, false], [71.51, 25, false], [60, 3.99, false], [60, 32.01, false],
    [78.22, 15.65, false], // Longyearbyen
    [62.01, -6.77, false], // Tórshavn
    [53.55, 10, false], // Hamburg
    [54.78, 9.44, true] // Flensburg: in the box, so the country test must refuse it
  ])('%f, %f: %s', (lat, lon, inside) => {
    expect(isInNordicNowcastBox(lat, lon)).toBe(inside);
  });

  it.each([
    ['no', 'Europe/Oslo'], ['SE', 'Europe/Stockholm'], ['fi', 'Europe/Helsinki'], ['ax', 'Europe/Mariehamn'],
    ['DK', 'Europe/Copenhagen'], ['de', undefined], ['sj', undefined], ['', undefined], [null, undefined],
    [undefined, undefined], [7, undefined], ['constructor', undefined], ['__proto__', undefined]
  ])('%s: %s', (code, zone) => {
    expect(nordicNowcastZone(code)).toBe(zone);
  });
});

describe('radar_coverage decides first', () => {
  it('a place that no radar reaches is no-coverage, although the answer is a 200 with a step', () => {
    expect(readMetnoNowcast(fixture('jotunheimen-no-coverage'))).toEqual({ status: 'no-coverage' });
  });

  it.each([['no coverage', 'no-coverage'], ['temporarily unavailable', 'unavailable']])(
    '"%s" with 23 zeros in the body gives no amount',
    (word, status) => {
      const body = oslo();
      body.properties.meta.radar_coverage = word;
      expect(readMetnoNowcast(body)).toEqual({ status });
      // Nothing else in such a body is tested: not the unit, not the time.
      body.properties.meta = { radar_coverage: word };
      expect(readMetnoNowcast(body)).toEqual({ status });
    }
  );

  it.each([['OK'], ['partial'], [''], [null], [undefined], [true]])('%s is unreadable', word => {
    const body = oslo();
    body.properties.meta.radar_coverage = word;
    expect(() => readMetnoNowcast(body)).toThrow(UNREADABLE);
  });

  it.each([[''], [null], [undefined], [{}], [[]], ['<html>'], [{ properties: null }]])('the body %j is unreadable', body => {
    expect(() => readMetnoNowcast(body)).toThrow(UNREADABLE);
  });
});

describe('an ok series is read whole or not at all', () => {
  it('Oslo: 23 steps, 5 minutes apart, each exactly 0', () => {
    const read = series(oslo());
    expect(read.steps).toHaveLength(23);
    expect(read.updatedAtMs).toBe(Date.parse('2026-12-27T18:07:58Z'));
    expect(read.steps[0]).toEqual({ atMs: Date.parse('2026-12-27T18:10:00Z'), rateMmH: 0 });
    expect(read.steps[22]).toEqual({ atMs: Date.parse('2026-12-27T20:00:00Z'), rateMmH: 0 });
  });

  it.each<[string, (body: Body) => void]>([
    ['another unit', b => { b.properties.meta.units = { precipitation_rate: 'mm' }; }],
    ['no unit', b => { delete b.properties.meta.units; }],
    ['no updated_at', b => { delete b.properties.meta.updated_at; }],
    ['updated_at with an offset', b => { b.properties.meta.updated_at = '2026-12-27T19:07:58+01:00'; }],
    ['updated_at on 31 February', b => { b.properties.meta.updated_at = '2026-02-31T18:07:58Z'; }],
    ['a step at hour 24', b => { b.properties.timeseries[5].time = '2026-12-27T24:00:00Z'; }],
    ['a step with no time', b => { delete b.properties.timeseries[5].time; }],
    ['a step that is null', b => { (b.properties.timeseries as unknown[])[5] = null; }],
    ['a missing step', b => { b.properties.timeseries.splice(5, 1); }],
    ['two steps in the wrong order', b => { b.properties.timeseries.reverse(); }],
    ['the same step twice', b => { b.properties.timeseries.splice(5, 0, b.properties.timeseries[5]); }],
    ['no rate at all', b => { b.properties.timeseries.forEach(s => { s.data.instant.details = {}; }); }],
    ['no step', b => { b.properties.timeseries = []; }],
    ['steps that are no list', b => { (b.properties as { timeseries: unknown }).timeseries = {}; }]
  ])('%s: unreadable', (_name, spoil) => {
    const body = oslo();
    spoil(body);
    expect(() => readMetnoNowcast(body)).toThrow(UNREADABLE);
  });

  it('60 steps are read and 61 are refused', () => {
    expect(series(bodyOf(Array(60).fill(0))).steps).toHaveLength(60);
    expect(() => readMetnoNowcast(bodyOf(Array(61).fill(0)))).toThrow(UNREADABLE);
  });

  it('a rate that is missing, negative or no number is null, and never 0', () => {
    expect(series(bodyOf([undefined, null, -1, '0', NaN, Infinity, 0, 0.4])).steps.map(s => s.rateMmH)).toEqual([
      null, null, null, null, null, null, 0, 0.4
    ]);
  });
});

describe('the steps that count now', () => {
  const at = (iso: string): number => Date.parse(iso);

  it('a step goes at the exact end of its 5 minutes', () => {
    const read = series(oslo());
    expect(selectNowcastSteps(read, at('2026-12-27T18:14:59.999Z'))).toHaveLength(23);
    expect(selectNowcastSteps(read, at('2026-12-27T18:15:00Z'))).toHaveLength(22);
    expect(read.steps).toHaveLength(23);
  });

  it('30 minutes old is used, and one millisecond more is not', () => {
    const read = series(oslo());
    expect(selectNowcastSteps(read, at('2026-12-27T18:36:58Z'))).not.toBeNull();
    expect(selectNowcastSteps(read, at('2026-12-27T18:37:58Z'))).not.toBeNull();
    expect(selectNowcastSteps(read, at('2026-12-27T18:37:58.001Z'))).toBeNull();
    expect(selectNowcastSteps(read, at('2026-12-27T18:38:58Z'))).toBeNull();
  });

  it('10 minutes ahead of this clock is used, and one millisecond more is not', () => {
    const read = series(oslo());
    expect(selectNowcastSteps(read, at('2026-12-27T17:57:58Z'))).toHaveLength(23);
    expect(selectNowcastSteps(read, at('2026-12-27T17:57:57.999Z'))).toBeNull();
  });

  it('a first step 15 minutes ahead of this clock is used, and one millisecond more is not', () => {
    const read = series(bodyOf([0, 0], '2026-12-27T18:25:00Z'));
    expect(selectNowcastSteps(read, at('2026-12-27T18:10:00Z'))).toHaveLength(2);
    expect(selectNowcastSteps(read, at('2026-12-27T18:09:59.999Z'))).toBeNull();
  });

  it('every step ended: not usable', () => {
    const read = series(bodyOf([0, 0]));
    expect(selectNowcastSteps(read, at('2026-12-27T18:19:59Z'))).toHaveLength(1);
    expect(selectNowcastSteps(read, at('2026-12-27T18:20:00Z'))).toBeNull();
  });

  it('no rate left in the steps that have not ended: not usable', () => {
    const read = series(bodyOf([0.4, null, null]));
    expect(selectNowcastSteps(read, at('2026-12-27T18:14:59.999Z'))?.map(s => s.rateMmH)).toEqual([0.4, null, null]);
    expect(selectNowcastSteps(read, at('2026-12-27T18:15:00Z'))).toBeNull();
  });
});

describe('the radar text', () => {
  it('dry, metric and 24-hour, whole', () => {
    expect(render(oslo())).toBe(
      '# Radar Precipitation Nowcast\n\n' +
        '**Source:** MET Norway radar nowcast, updated 19:07 (GMT+1)\n' +
        '*Every 5 minutes from 19:10 to 21:00, local time (GMT+1). The radar picture is moved forward in time: rain or snow that forms later is not in it.*\n\n' +
        '**No rain or snow is expected by radar at this place from 19:10 to 21:00.** This is not a promise of dry weather.\n\n' +
        CREDIT
    );
  });

  it('rain, imperial and 12-hour, whole', () => {
    const body = fixture('vaasa-rain');
    body.properties.timeseries.length = 5;
    expect(render(body, { zone: 'Europe/Helsinki', prefs: IMPERIAL_PREFERENCES })).toBe(
      '# Radar Precipitation Nowcast\n\n' +
        '**Source:** MET Norway radar nowcast, updated 8:07 PM (GMT+2)\n' +
        '*Every 5 minutes from 8:10 PM to 8:30 PM, local time (GMT+2). The radar picture is moved forward in time: rain or snow that forms later is not in it.*\n\n' +
        '| Time | Precipitation rate |\n|------|--------------------|\n' +
        '| 8:10 PM | 0.02 in/h |\n| 8:15 PM | 0.02 in/h |\n| 8:20 PM | 0.02 in/h |\n| 8:25 PM | 0.02 in/h |\n| 8:30 PM | 0.01 in/h |\n\n' +
        CREDIT
    );
  });

  it('rain, metric: the rates are the published ones, step by step', () => {
    const body = fixture('vaasa-rain');
    expect(cells(render(body, { zone: 'Europe/Helsinki' }))).toEqual(
      body.properties.timeseries.map(s => `${(s.data.instant.details.precipitation_rate as number).toFixed(1)} mm/h`)
    );
  });

  it('22 zeros and one missing rate: a table with "no data", and no dry sentence', () => {
    const text = render(bodyOf([...Array(22).fill(0), null]));
    expect(cells(text)).toEqual([...Array(22).fill('none'), 'no data']);
    expect(text).not.toContain('No rain or snow');
  });

  it('one step left with 0: a table, not the dry sentence', () => {
    const text = render(bodyOf([0]));
    expect(cells(text)).toEqual(['none']);
    expect(text).not.toContain('No rain or snow');
  });

  it('a small rate is never "none", and a negative one is "no data"', () => {
    const body = bodyOf([0.1, 0.04, 0.05, 0, -1, 12]);
    expect(cells(render(body))).toEqual(['0.1 mm/h', 'under 0.1 mm/h', '0.1 mm/h', 'none', 'no data', '12.0 mm/h']);
    expect(cells(render(body, { prefs: IMPERIAL_PREFERENCES }))).toEqual([
      'under 0.01 in/h', 'under 0.01 in/h', 'under 0.01 in/h', 'none', 'no data', '0.47 in/h'
    ]);
  });

  it('a very small rate everywhere is not dry', () => {
    const text = render(bodyOf([0.001, 0.001]));
    expect(cells(text)).toEqual(['under 0.1 mm/h', 'under 0.1 mm/h']);
    expect(text).not.toContain('No rain or snow');
  });

  it('the same instants are an hour apart in Haparanda (se) and Tornio (fi)', () => {
    const body = bodyOf([0.4, 0.4]);
    expect(clocks(render(body, { zone: nordicNowcastZone('se') }))).toEqual(['19:10', '19:15']);
    expect(clocks(render(body, { zone: nordicNowcastZone('fi') }))).toEqual(['20:10', '20:15']);
  });

  it('the clocks go forward inside the range', () => {
    const text = render(bodyOf([0.4, 0.4, 0.4], '2026-03-29T00:50:00Z', '2026-03-29T00:48:00Z'), {
      now: Date.parse('2026-03-29T00:50:00Z')
    });
    expect(clocks(text)).toEqual(['01:50', '01:55', '03:00']);
    expect(text).toContain('updated 01:48 (GMT+1)');
    expect(text).toContain('from 01:50 to 03:00, local time (GMT+1, then GMT+2).');
  });

  it('the clocks go back inside the range', () => {
    const text = render(bodyOf([0.4, 0.4, 0.4], '2026-10-25T00:50:00Z', '2026-10-25T00:48:00Z'), {
      now: Date.parse('2026-10-25T00:50:00Z')
    });
    expect(clocks(text)).toEqual(['02:50', '02:55', '02:00']);
    expect(text).toContain('from 02:50 to 02:00, local time (GMT+2, then GMT+1).');
  });
});

describe('the fixed texts', () => {
  it('N, T, U, F and E, letter by letter', () => {
    const rest =
      'No 15-minute precipitation model covers it either. This is not a forecast of dry weather. Use granularity "hourly" for an hour-by-hour forecast here.\n\n';
    expect(RADAR_NO_COVERAGE_TEXT).toBe(
      `# Radar Precipitation Nowcast\n\nMET Norway's radar nowcast does not cover this place: it is out of range of the radars, or mountains block them. ${rest}${CREDIT}`
    );
    expect(RADAR_UNAVAILABLE_TEXT).toBe(
      `# Radar Precipitation Nowcast\n\nMET Norway's radar nowcast has no precipitation forecast for this place at the moment: the radar is temporarily unavailable. ${rest}${CREDIT}`
    );
    expect(RADAR_UNAVAILABLE_NOTE).toBe(
      "*MET Norway's radar is temporarily unavailable here, so this answer is from a weather model, not from radar.*"
    );
    expect(RADAR_FAILED_NOTE).toBe(
      "*MET Norway's radar nowcast could not be used just now, so this answer is from a weather model, not from radar.*"
    );
    expect(RADAR_FAILED_ERROR).toBe(
      'MET Norway\'s radar nowcast could not be used just now, and no 15-minute precipitation model covers this place. This is not a forecast of dry weather. Try again in a few minutes, or use granularity "hourly".'
    );
  });

  it('none of them gives an amount or calls the place dry', () => {
    for (const text of [RADAR_NO_COVERAGE_TEXT, RADAR_UNAVAILABLE_TEXT, RADAR_FAILED_ERROR]) {
      expect(text).not.toMatch(/none|mm\/h|in\/h|No rain or snow|\| /);
      expect(text).toContain('This is not a forecast of dry weather.');
    }
  });
});
