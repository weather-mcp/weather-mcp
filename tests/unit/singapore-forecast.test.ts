/**
 * NEA's two-hour forecast, the pure module (`src/utils/singaporeForecast.ts`): parse, choose, render.
 *
 * The capture `two-hour-forecast.json` is one real answer of the v1 address, 2026-12-27T15:50Z. The other
 * rows use small bodies in its shape, and a fixed clock (G67). Expected texts are literals (G160).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import type { UnitPreferences } from '../../src/config/units.js';
import {
  NEA_FORECAST_MAX_TEXT_LENGTH,
  NEA_FORECAST_RADIUS_KM,
  NEA_FORECAST_UNUSABLE_MESSAGE,
  formatSingaporeForecastSection,
  parseNeaTwoHourForecast,
  selectNeaTwoHourForecast
} from '../../src/utils/singaporeForecast.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 3:10 PM in Singapore, ten minutes after the issue of the small bodies. */
const NOW = Date.parse('2026-12-27T07:10:00Z');
const START = Date.parse('2026-12-27T07:00:00Z');
const END = Date.parse('2026-12-27T09:00:00Z');

/** 0.70 km from the Bedok label. */
const BEDOK = { latitude: 1.325, longitude: 103.9289 };

const METRIC: UnitPreferences = {
  temperature: 'C', windSpeed: 'kmh', precipitation: 'mm', pressure: 'hPa', distance: 'km', timeFormat: '12h'
};
const IMPERIAL: UnitPreferences = {
  temperature: 'F', windSpeed: 'mph', precipitation: 'inch', pressure: 'inHg', distance: 'mi', timeFormat: '12h'
};

const area = (name: unknown, latitude: unknown, longitude: unknown) => ({
  name,
  label_location: { latitude, longitude }
});
const says = (name: unknown, forecast: unknown) => ({ area: name, forecast });

const AREAS = [area('Bedok', 1.321, 103.924), area('Tampines', 1.345, 103.944), area('Paya Lebar', 1.358, 103.914)];
const WORDS = [says('Bedok', 'Light Rain'), says('Tampines', 'Cloudy'), says('Paya Lebar', 'Showers')];

const issue = (over: Record<string, unknown> = {}) => ({
  timestamp: '2026-12-27T15:00:00+08:00',
  update_timestamp: '2026-12-27T15:07:00+08:00',
  valid_period: { start: '2026-12-27T15:00:00+08:00', end: '2026-12-27T17:00:00+08:00' },
  forecasts: WORDS,
  ...over
});
const file = (items: unknown = [issue()], areas: unknown = AREAS) => ({
  area_metadata: areas,
  items,
  api_info: { status: 'healthy' }
});

const choose = (body: unknown, point = BEDOK, now = NOW) =>
  selectNeaTwoHourForecast(parseNeaTwoHourForecast(body), point.latitude, point.longitude, now);

/** The space before AM and PM depends on the Node version (G365). */
const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

function render(body: unknown, prefs = METRIC, point = BEDOK, now = NOW): string {
  const selected = choose(body, point, now);
  if (selected === null) throw new Error('nothing to show');
  return plain(formatSingaporeForecastSection(selected, prefs, now));
}

describe('limits', () => {
  it('are 6 km and 60 characters', () => {
    expect([NEA_FORECAST_RADIUS_KM, NEA_FORECAST_MAX_TEXT_LENGTH]).toEqual([6, 60]);
  });

  it('an area name and a word of 60 characters are shown in full', () => {
    const name = 'N'.repeat(60);
    const word = 'W'.repeat(60);
    const text = render(file([issue({ forecasts: [says(name, word)] })], [area(name, 1.321, 103.924)]));
    expect(text).toContain(`## NEA two-hour forecast (Singapore): ${name} area\n`);
    expect(text).toContain(`Singapore time:** ${word}\n`);
  });
});

describe('parseNeaTwoHourForecast', () => {
  it('reads the captured file: 47 areas, each with a word', () => {
    const parsed = parseNeaTwoHourForecast(
      JSON.parse(readFileSync(new URL('../fixtures/nea-singapore/two-hour-forecast.json', import.meta.url), 'utf8'))
    );
    expect(parsed.areas).toHaveLength(47);
    expect(parsed.areas.filter((a) => a.word !== undefined)).toHaveLength(47);
    expect(parsed.areas.find((a) => a.name === 'Pulau Tekong')).toEqual({
      name: 'Pulau Tekong', latitude: 1.403, longitude: 104.053, word: 'Light Rain'
    });
    expect([parsed.issuedAtMs, parsed.startMs, parsed.endMs]).toEqual([
      Date.parse('2026-12-27T15:30:00Z'), Date.parse('2026-12-27T15:30:00Z'), Date.parse('2026-12-27T17:30:00Z')
    ]);
  });

  it('holds the newest issue and the areas, and no distance or verdict', () => {
    expect(parseNeaTwoHourForecast(file())).toEqual({
      issuedAtMs: START,
      startMs: START,
      endMs: END,
      areas: [
        { name: 'Bedok', latitude: 1.321, longitude: 103.924, word: 'Light Rain' },
        { name: 'Tampines', latitude: 1.345, longitude: 103.944, word: 'Cloudy' },
        { name: 'Paya Lebar', latitude: 1.358, longitude: 103.914, word: 'Showers' }
      ]
    });
  });

  const many = (n: number) => Array.from({ length: n }, (_, i) => i);
  it.each<[string, unknown]>([
    ['an empty body', ''],
    ['null', null],
    ['an empty object', {}],
    ['an empty list', []],
    ['the v2 envelope', { code: 0, data: file() }],
    ['no issue', file([])],
    ['no area', file([issue({ forecasts: [] })], [])],
    ['no words', file([issue({ forecasts: [] })])],
    ['no readable word', file([issue({ forecasts: [says('Bedok', ''), says('Tampines', null)] })])],
    ['forecasts that are no list', file([issue({ forecasts: {} })])],
    ['501 areas', file([issue()], [...AREAS, ...many(498).map((i) => area(`A${i}`, 1.3, 103.8))])],
    ['501 issues', file(many(501).map(() => issue()))],
    ['501 forecasts', file([issue({ forecasts: many(501).map(() => says('Bedok', 'Cloudy')) })])],
    ['a stamp with no offset', file([issue({ timestamp: '2026-12-27T15:00:00' })])],
    ['an impossible date', file([issue({ timestamp: '2026-02-30T15:00:00+08:00' })])],
    ['a period with no offset', file([issue({ valid_period: { start: '2026-12-27T15:00:00', end: '2026-12-27T17:00:00+08:00' } })])],
    ['no period', file([issue({ valid_period: null })])]
  ])('%s is unusable', (_name, body) => {
    expect(() => parseNeaTwoHourForecast(body)).toThrow();
  });

  it('500 areas are read', () => {
    const areas = [...AREAS, ...many(497).map((i) => area(`A${i}`, 1.3, 103.8))];
    expect(parseNeaTwoHourForecast(file([issue()], areas)).areas).toHaveLength(500);
  });

  // Each damaged row is Bedok's, the nearest; Tampines and Paya Lebar have words and are inside 6 km of the point.
  it.each<[string, unknown]>([
    ['no name', { label_location: { latitude: 1.321, longitude: 103.924 } }],
    ['a blank name', area(' ', 1.321, 103.924)],
    ['a name of 61 characters', area('B'.repeat(61), 1.321, 103.924)],
    ['no position', { name: 'Bedok' }],
    ['a null latitude', area('Bedok', null, 103.924)],
    ['a longitude out of range', area('Bedok', 1.321, 190)],
    ['a row that is no object', null]
  ])('an area with %s makes the file unusable, although worded neighbours are near', (_name, row) => {
    const neighbours = AREAS.slice(1);
    const words = WORDS.slice(1);
    expect(choose(file([issue({ forecasts: words })], neighbours))?.area).toBe('Tampines');
    expect(() => parseNeaTwoHourForecast(file([issue({ forecasts: words })], [row, ...neighbours]))).toThrow(
      NEA_FORECAST_UNUSABLE_MESSAGE
    );
  });

  it('a forecast for an area with no position makes the file unusable', () => {
    expect(() => parseNeaTwoHourForecast(file([issue()], AREAS.slice(1)))).toThrow(NEA_FORECAST_UNUSABLE_MESSAGE);
  });

  it('uses the first entry of a repeated name', () => {
    const parsed = parseNeaTwoHourForecast(
      file([issue({ forecasts: [...WORDS, says('Bedok', 'Showers')] })], [...AREAS, area('Bedok', 1.4, 103.7)])
    );
    expect(parsed.areas).toHaveLength(3);
    expect(parsed.areas[0]).toEqual({ name: 'Bedok', latitude: 1.321, longitude: 103.924, word: 'Light Rain' });
  });
});

describe('which issue', () => {
  const older = issue({
    timestamp: '2026-12-27T14:30:00+08:00',
    valid_period: { start: '2026-12-27T14:30:00+08:00', end: '2026-12-27T16:30:00+08:00' },
    forecasts: [says('Bedok', 'Cloudy')]
  });

  it('the newest stamp decides, wherever it stands in the list', () => {
    expect(choose(file([older, issue()]))?.word).toBe('Light Rain');
    expect(choose(file([issue(), older]))?.word).toBe('Light Rain');
  });

  it('an older issue that still runs does not stand in for a newest one that has ended', () => {
    const ended = issue({ valid_period: { start: '2026-12-27T14:00:00+08:00', end: '2026-12-27T15:05:00+08:00' } });
    expect(choose(file([older]))?.word).toBe('Cloudy');
    expect(choose(file([older, ended]))).toBeNull();
  });

  it.each([
    ['no readable period', issue({ valid_period: { start: 'soon' } })],
    ['no readable stamp', issue({ timestamp: 'today' })]
  ])('an issue with %s beside a good older one: unusable', (_name, bad) => {
    expect(() => parseNeaTwoHourForecast(file([older, bad]))).toThrow(NEA_FORECAST_UNUSABLE_MESSAGE);
  });

  it('one stamp twice: the newest update, and an unreadable update loses', () => {
    const first = issue({ forecasts: [says('Bedok', 'Cloudy')] });
    const second = issue({ update_timestamp: '2026-12-27T15:24:00+08:00' });
    const unreadable = issue({ update_timestamp: 'x', forecasts: [says('Bedok', 'Showers')] });
    expect(choose(file([first, second, unreadable]))?.word).toBe('Light Rain');
    expect(choose(file([unreadable, second, first]))?.word).toBe('Light Rain');
    expect(choose(file([unreadable, first]))?.word).toBe('Cloudy');
  });
});

describe('selectNeaTwoHourForecast: the area', () => {
  it('takes the nearest reference point, with its distance', () => {
    const selected = choose(file());
    expect(selected).toMatchObject({ area: 'Bedok', word: 'Light Rain', issuedAtMs: START, startMs: START, endMs: END });
    expect(selected?.distanceKm).toBeCloseTo(0.703, 3);
  });

  it('areas on one latitude are told apart by longitude, in either order', () => {
    const areas = [area('West', 1.3, 103.8), area('East', 1.3, 103.84)];
    const words = [says('West', 'Cloudy'), says('East', 'Showers')];
    const point = { latitude: 1.3, longitude: 103.83 };
    for (const list of [areas, [...areas].reverse()]) {
      const selected = choose(file([issue({ forecasts: words })], list), point);
      expect(selected?.area).toBe('East');
      expect(selected?.distanceKm).toBeCloseTo(1.1117, 3);
    }
  });

  it('a tie goes by name, in either order', () => {
    const areas = [area('Bravo', 1.3, 103.8), area('Alpha', 1.3, 103.8)];
    const words = [says('Bravo', 'Cloudy'), says('Alpha', 'Showers')];
    for (const list of [areas, [...areas].reverse()]) {
      expect(choose(file([issue({ forecasts: words })], list), { latitude: 1.31, longitude: 103.8 })?.area).toBe('Alpha');
    }
  });

  it('6 km is in, and just over it is out', () => {
    const body = file([issue({ forecasts: [says('One', 'Cloudy')] })], [area('One', 1.3, 103.8)]);
    expect(choose(body, { latitude: 1.35395, longitude: 103.8 })?.distanceKm).toBeCloseTo(5.999, 3);
    expect(choose(body, { latitude: 1.35397, longitude: 103.8 })).toBeNull();
  });

  it.each<[string, unknown[]]>([
    ['no entry', WORDS.slice(1)],
    ['an empty word', [says('Bedok', ' '), ...WORDS.slice(1)]],
    ['a null word', [says('Bedok', null), ...WORDS.slice(1)]],
    ['a word of 61 characters', [says('Bedok', 'x'.repeat(61)), ...WORDS.slice(1)]],
    ['an entry with no area name', [says(null, 'Showers'), ...WORDS.slice(1)]]
  ])('the nearest area has %s: nothing, although a neighbour inside 6 km has a word', (_name, forecasts) => {
    const parsed = parseNeaTwoHourForecast(file([issue({ forecasts })]));
    expect(parsed.areas[0]).toEqual({ name: 'Bedok', latitude: 1.321, longitude: 103.924 });
    expect(selectNeaTwoHourForecast(parsed, BEDOK.latitude, BEDOK.longitude, NOW)).toBeNull();
    expect(selectNeaTwoHourForecast(parsed, 1.345, 103.944, NOW)?.word).toBe('Cloudy');
  });

  it('a point that is no number gives nothing', () => {
    expect(choose(file(), { latitude: Number.NaN, longitude: 103.9 })).toBeNull();
  });
});

describe('selectNeaTwoHourForecast: the period', () => {
  const parsed = parseNeaTwoHourForecast(file());
  const at = (over: Partial<typeof parsed>, now = NOW) =>
    selectNeaTwoHourForecast({ ...parsed, ...over }, BEDOK.latitude, BEDOK.longitude, now) !== null;

  it.each<[string, boolean, boolean]>([
    ['one ms before the end', at({}, END - 1), true],
    ['at the end', at({}, END), false],
    ['30 min before the start', at({ issuedAtMs: START - HOUR }, START - 30 * MINUTE), true],
    ['1 ms more', at({ issuedAtMs: START - HOUR }, START - 30 * MINUTE - 1), false],
    ['a length of 0', at({ startMs: NOW + 1, endMs: NOW + 1 }), false],
    ['an end before the start', at({ startMs: NOW + 2, endMs: NOW + 1 }), false],
    ['a length of 3 h', at({ endMs: START + 3 * HOUR }), true],
    ['3 h and 1 ms', at({ endMs: START + 3 * HOUR + 1 }), false],
    ['issued 5 min ahead', at({ issuedAtMs: NOW + 5 * MINUTE }), true],
    ['issued 5 min and 1 ms ahead', at({ issuedAtMs: NOW + 5 * MINUTE + 1 }), false],
    ['a clock that is no number', at({}, Number.NaN), false]
  ])('%s', (_name, shown, expected) => {
    expect(shown).toBe(expected);
  });
});

describe('formatSingaporeForecastSection', () => {
  it('the whole section, metric, 12 h', () => {
    expect(render(file())).toBe(
      [
        '## NEA two-hour forecast (Singapore): Bedok area',
        '',
        '**3:00 PM to 5:00 PM, Singapore time:** Light Rain',
        '',
        "*NEA's own word for its named area with the nearest reference point, 0.7 km (0.4 mi) away. It is for that area, not for this exact point. Issued 2026-12-27 3:00 PM. It is separate from the forecast above, and the two can differ. It is not a warning service.*",
        '',
        "*Contains information from the National Environment Agency's two-hour weather forecast, accessed on 2026-12-27 from data.gov.sg, which is made available under the terms of the Singapore Open Data Licence version 1.0 (https://data.gov.sg/open-data-licence).*"
      ].join('\n')
    );
  });

  it('miles first, and 24 h', () => {
    const text = render(file(), { ...IMPERIAL, timeFormat: '24h' });
    expect(text).toContain('0.4 mi (0.7 km) away');
    expect(text).toContain('**15:00 to 17:00, Singapore time:** Light Rain');
    expect(text).toContain('Issued 2026-12-27 15:00.');
  });

  it('a period over midnight, with the Singapore date of the issue', () => {
    const late = issue({
      timestamp: '2026-12-28T00:00:00+08:00',
      valid_period: { start: '2026-12-27T23:30:00+08:00', end: '2026-12-28T01:30:00+08:00' }
    });
    const text = render(file([late]), METRIC, BEDOK, Date.parse('2026-12-27T16:10:00Z'));
    expect(text).toContain('**11:30 PM to 1:30 AM, Singapore time:** Light Rain');
    expect(text).toContain('Issued 2026-12-28 12:00 AM.');
    expect(text).toContain('accessed on 2026-12-28 from data.gov.sg');
  });

  it('an unknown word stands as published, and markup cannot start a block', () => {
    const areas = [area('# Bed\nok', 1.321, 103.924)];
    const text = render(file([issue({ forecasts: [says('# Bed\nok', '- Hazy\n\n## (Night)')] })], areas));
    expect(text).toContain('## NEA two-hour forecast (Singapore): # Bed ok area\n');
    expect(text).toContain('Singapore time:** - Hazy ## (Night)\n');
    expect(text.split('\n').filter((line) => line.startsWith('#'))).toHaveLength(1);
  });

  it('Cloudy says nothing about dry weather, rain or the next two hours', () => {
    const text = render(file([issue({ forecasts: [says('Bedok', 'Cloudy')] })]));
    expect(text).toContain('Singapore time:** Cloudy\n');
    expect(text).not.toMatch(/\bdry\b|\brain|next two hours|\bnow\b/i);
  });
});
