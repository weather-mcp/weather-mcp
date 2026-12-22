/** Snow on the ground on past days. Every line is pinned whole, and the limits are written here as numbers. */
import { describe, it, expect } from 'vitest';
import { pastSnowDepthHeader, pastSnowDepthRow } from '../../src/utils/pastSnowDepth.js';
import { IMPERIAL_PREFERENCES as US, METRIC_PREFERENCES as SI } from '../../src/config/units.js';

const MODEL = ' (model value for the grid cell, not a measured depth)';
const NONE = ' (model value for the grid cell)';
const ICE = '10 m (33 ft) or more in the model, as on permanent ice; not shown as a depth';
const LEFT_OUT = '; left out: 1 of 3 days with 10 m (33 ft) or more in the model, as on permanent ice';
const NO_VALUE = 'no value for these dates';
type Values = (number | null)[];

const line = (text: string): string => (text === '' ? '' : `**Snow on the ground:** ${text}\n`);
const row = (text: string): string => (text === '' ? '' : `- **Snow on Ground:** ${text}\n`);

describe('pastSnowDepthHeader', () => {
  it.each<[string, Values, string, string]>([
    // metres; the text in inches; the text in centimetres
    ['Helsinki 2010', [0.41], `16 in${MODEL}`, `41 cm${MODEL}`],
    ['a range', [0.36, 0.4, 0.38], `14 to 16 in${MODEL}`, `36 to 40 cm${MODEL}`],
    ['Sydney', [0, 0], `none${NONE}`, `none${NONE}`],
    ['Helsinki 1945', [null, null, null], NO_VALUE, NO_VALUE],
    ['Summit 2010', [33.33, 33.32], ICE, ICE],
    ['Summit 2026', [20.39], ICE, ICE],
    ['Zermatt', [0.96, 0.98], `38 to 39 in${MODEL}`, `96 to 98 cm${MODEL}`],
    ['a shallow day', [0.01], `less than 1 in${MODEL}`, `1 cm${MODEL}`],
    ['up to one unit', [0.01, 0.03], `up to 1 in${MODEL}`, `1 to 3 cm${MODEL}`],
    ['some missing', [null, 0.36, 0.4], `14 to 16 in; 2 of 3 days have a value${MODEL}`, `36 to 40 cm; 2 of 3 days have a value${MODEL}`],
    ['one value', [null, 0.41, NaN, Infinity], `16 in; 1 of 4 days has a value${MODEL}`, `41 cm; 1 of 4 days has a value${MODEL}`],
    ['none, some missing', [0, null, 0], `none; 2 of 3 days have a value${NONE}`, `none; 2 of 3 days have a value${NONE}`],
    ['ice, some missing', [12, null], `${ICE}; 1 of 2 days has a value`, `${ICE}; 1 of 2 days has a value`],
    ['one day of ice', [0.36, 0.4, 10], `14 to 16 in${MODEL}${LEFT_OUT}`, `36 to 40 cm${MODEL}${LEFT_OUT}`],
    ['one day of ice, no snow', [0, 10, 0], `none${NONE}${LEFT_OUT}`, `none${NONE}${LEFT_OUT}`],
    ['one day of ice, one missing', [0.4, 10, null], `16 in; 2 of 3 days have a value${MODEL}${LEFT_OUT}`, `40 cm; 2 of 3 days have a value${MODEL}${LEFT_OUT}`],
    ['just under the limit', [9.99], `393 in${MODEL}`, `999 cm${MODEL}`]
  ])('%s', (_name, metres, inches, centimetres) => {
    const feet = metres.map(m => (m === null ? null : Number((m / 0.3048).toFixed(3))));
    for (const [series, unit] of [[metres, 'm'], [feet, 'ft']] as const) {
      expect(pastSnowDepthHeader(series, unit, metres.length, 'days', US)).toBe(line(inches));
    }
    expect(pastSnowDepthHeader(metres, 'm', metres.length, 'days', SI)).toBe(line(centimetres));
  });

  it('the first days of 1950, as the archive sends them', () => {
    expect(pastSnowDepthHeader([null, null, null, 0.427, 0.459, 0.459, 0.492], 'ft', 7, 'days', US)).toBe(
      line(`5 to 6 in; 4 of 7 days have a value${MODEL}`)
    );
  });

  it('counts the hours that a short series lacks', () => {
    expect(pastSnowDepthHeader([0.4, 0.4], 'm', 24, 'hours', SI)).toBe(line(`40 cm; 2 of 24 hours have a value${MODEL}`));
  });

  it('reads nothing past the last day', () => {
    expect(pastSnowDepthHeader([0.4, 0.9], 'm', 1, 'days', SI)).toBe(line(`40 cm${MODEL}`));
  });

  it('has no line for an absent series, or for values in an unknown unit', () => {
    expect(pastSnowDepthHeader(undefined, 'm', 2, 'days', SI)).toBe('');
    expect(pastSnowDepthHeader([0.4], 'cm', 1, 'days', SI)).toBe('');
    expect(pastSnowDepthHeader([0.4], undefined, 1, 'days', SI)).toBe('');
    expect(pastSnowDepthHeader([null], undefined, 1, 'days', SI)).toBe(line(NO_VALUE));
  });
});

describe('pastSnowDepthRow', () => {
  it.each<[number | undefined, string | undefined, string, string]>([
    [0.41, 'm', '16.1 in', '41.0 cm'],
    [1.345, 'ft', '16.1 in', '41.0 cm'],
    [0.01, 'm', '0.4 in', '1.0 cm'],
    [9.99, 'm', '393.3 in', '999.0 cm'],
    [10, 'm', '', ''],
    [32.808, 'ft', '', ''],
    [0, 'm', '', ''],
    [undefined, 'm', '', ''],
    [0.41, 'cm', '', ''],
    [0.41, undefined, '', '']
  ])('%s %s', (value, unit, inches, centimetres) => {
    expect(pastSnowDepthRow(value, unit, US)).toBe(row(inches));
    expect(pastSnowDepthRow(value, unit, SI)).toBe(row(centimetres));
  });
});

it.each([
  ['inches, under', 0.0012, US, false],
  ['inches, over', 0.0014, US, true],
  ['centimetres, under', 0.0004, SI, false],
  ['centimetres, over', 0.0006, SI, true]
] as const)('the header and the row agree on what is no snow: %s', (_name, metres, prefs, isSnow) => {
  expect(pastSnowDepthRow(metres, 'm', prefs) !== '').toBe(isSnow);
  expect(pastSnowDepthHeader([metres], 'm', 1, 'days', prefs).includes('none')).toBe(!isSnow);
});
