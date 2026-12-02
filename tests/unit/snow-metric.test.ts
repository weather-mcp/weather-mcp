/**
 * The NOAA winter-weather lines in the caller's precipitation unit.
 *
 * Under `precipitation: 'mm'`, snow depth and snowfall print in cm and ice
 * accumulation in mm, from the unrounded millimetre amount each extractor
 * carries; the imperial render is unchanged. The two gridpoint readers omit
 * their line, with one warn, on any series unit other than `wmoUnit:mm`.
 *
 * Every expected display string below was derived in node with
 * `(v).toFixed(1)` (G36); no fixture sits on an exact half.
 */

import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import {
  extractSnowDepth,
  extractSnowfallForecast,
  extractIceAccumulation,
  formatSnowData,
  type SnowData
} from '../../src/utils/snow.js';
import { IMPERIAL_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import { logger } from '../../src/utils/logger.js';
import type { GridpointDataSeries, GridpointProperties, ObservationProperties } from '../../src/types/noaa.js';

const METRIC: UnitPreferences = { ...IMPERIAL_PREFERENCES, precipitation: 'mm' };

/** A gridpoint series of 6-hour intervals with the given values and unit. */
function series(values: number[], uom?: string): GridpointDataSeries {
  const out: GridpointDataSeries = {
    values: values.map((value, i) => ({
      validTime: `2026-12-02T${String(i * 6).padStart(2, '0')}:00:00+00:00/PT6H`,
      value
    }))
  };
  if (uom !== undefined) {
    out.uom = uom;
  }
  return out;
}

function snowfallGrid(values: number[], uom?: string): GridpointProperties {
  return { snowfallAmount: series(values, uom) } as GridpointProperties;
}

function iceGrid(values: number[], uom?: string): GridpointProperties {
  return { iceAccumulation: series(values, uom) } as GridpointProperties;
}

function depthObs(value: number, unitCode: string): ObservationProperties {
  return { snowDepth: { value, unitCode } } as ObservationProperties;
}

/** The one line that starts with `**<label>:**`, or undefined. */
function lineFor(rendered: string, label: string): string | undefined {
  return rendered.split('\n').find((l) => l.startsWith(`**${label}:**`));
}

/** The lines of the `## ❄️ Winter Weather` block, throwing if the block is malformed. */
function winterBlockLines(rendered: string): string[] {
  const match = /^\n## ❄️ Winter Weather\n\n([\s\S]+)\n$/.exec(rendered);
  if (!match) {
    throw new Error(`not a winter block: ${JSON.stringify(rendered)}`);
  }
  return match[1].split('\n');
}

/** Snowfall 128.0 mm, ice 6.0 mm, depth 32.5 cm. */
function fullSnowData(): SnowData {
  return {
    snowDepth: extractSnowDepth(depthObs(32.5, 'wmoUnit:cm')),
    snowfallAmount: extractSnowfallForecast(snowfallGrid([40, 50, 38], 'wmoUnit:mm')),
    iceAccumulation: extractIceAccumulation(iceGrid([2, 2, 2], 'wmoUnit:mm'))
  };
}

describe('NOAA winter-weather lines in the caller unit', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  describe('1. metric renders from the unrounded millimetres', () => {
    it('snowfall summing 128.0 mm prints 12.8 cm, not the 12.7 cm of the rounded 5.0 in', () => {
      const snowfallAmount = extractSnowfallForecast(snowfallGrid([40, 50, 38], 'wmoUnit:mm'));
      const out = formatSnowData({ snowfallAmount }, METRIC);
      expect(lineFor(out, 'Snowfall Forecast')).toBe('**Snowfall Forecast:** 12.8 cm');
    });

    it('ice summing 6.0 mm prints 6.0 mm, not the 6.1 mm of the rounded 0.24 in', () => {
      const iceAccumulation = extractIceAccumulation(iceGrid([2, 2, 2], 'wmoUnit:mm'));
      const out = formatSnowData({ iceAccumulation }, METRIC);
      expect(lineFor(out, 'Ice Accumulation')).toBe('**Ice Accumulation:** 6.0 mm');
    });

    it('snow depth of 32.5 cm prints 32.5 cm on ground', () => {
      const snowDepth = extractSnowDepth(depthObs(32.5, 'wmoUnit:cm'));
      const out = formatSnowData({ snowDepth }, METRIC);
      expect(lineFor(out, 'Snow Depth')).toBe('**Snow Depth:** 32.5 cm on ground');
    });

    it('carries the period after the metric amount', () => {
      const start = new Date('2026-12-02T00:00:00Z');
      const end = new Date('2026-12-03T00:00:00Z');
      const snowfallAmount = extractSnowfallForecast(snowfallGrid([40, 50, 38], 'wmoUnit:mm'), start, end, 'UTC');
      const period = snowfallAmount?.period;
      expect(period).toBeDefined();
      const out = formatSnowData({ snowfallAmount }, METRIC);
      expect(lineFor(out, 'Snowfall Forecast')).toBe(`**Snowfall Forecast:** 12.8 cm (${period})`);
    });
  });

  describe('2. snow in cm, ice in mm', () => {
    it('snowfall and depth lines end in cm; the ice line ends in mm', () => {
      const out = formatSnowData(fullSnowData(), METRIC);
      expect(lineFor(out, 'Snowfall Forecast')).toMatch(/^\*\*Snowfall Forecast:\*\* \d+\.\d cm$/);
      expect(lineFor(out, 'Snow Depth')).toMatch(/^\*\*Snow Depth:\*\* \d+\.\d cm on ground$/);
      expect(lineFor(out, 'Ice Accumulation')).toMatch(/^\*\*Ice Accumulation:\*\* \d+\.\d mm$/);
    });
  });

  describe('3. snow-depth unit branches carry through to cm', () => {
    it.each([
      ['wmoUnit:m', 0.3, '30.0'],
      ['wmoUnit:mm', 152, '15.2'],
      ['unknown', 20, '20.0']
    ])('%s %s prints %s cm', (unitCode, value, cm) => {
      const snowDepth = extractSnowDepth(depthObs(value, unitCode));
      const out = formatSnowData({ snowDepth }, METRIC);
      expect(lineFor(out, 'Snow Depth')).toBe(`**Snow Depth:** ${cm} cm on ground`);
    });
  });

  describe('4. presence does not depend on the unit; a gate value prints non-zero', () => {
    it('snowfall of exactly 2.54 mm and ice of exactly 1.27 mm pass the gates and print in both systems', () => {
      const data: SnowData = {
        snowfallAmount: extractSnowfallForecast(snowfallGrid([2.54], 'wmoUnit:mm')),
        iceAccumulation: extractIceAccumulation(iceGrid([1.27], 'wmoUnit:mm'))
      };
      const metric = formatSnowData(data, METRIC);
      expect(lineFor(metric, 'Snowfall Forecast')).toBe('**Snowfall Forecast:** 0.3 cm');
      expect(lineFor(metric, 'Ice Accumulation')).toBe('**Ice Accumulation:** 1.3 mm');
      const imperial = formatSnowData(data);
      expect(lineFor(imperial, 'Snowfall Forecast')).toBe('**Snowfall Forecast:** 0.1in');
      expect(lineFor(imperial, 'Ice Accumulation')).toBe('**Ice Accumulation:** 0.05in');
    });

    it('a sum just under each gate gives no line in either system', () => {
      const data: SnowData = {
        snowfallAmount: extractSnowfallForecast(snowfallGrid([2.53], 'wmoUnit:mm')),
        iceAccumulation: extractIceAccumulation(iceGrid([1.26], 'wmoUnit:mm'))
      };
      expect(data.snowfallAmount).toBeUndefined();
      expect(data.iceAccumulation).toBeUndefined();
      expect(formatSnowData(data, METRIC)).toBe('');
      expect(formatSnowData(data)).toBe('');
    });
  });

  describe('5. no inch unit under metric', () => {
    it('no line of the three-line metric block has a number followed by the inch unit', () => {
      const lines = winterBlockLines(formatSnowData(fullSnowData(), METRIC));
      expect(lines).toHaveLength(3);
      for (const line of lines) {
        expect(line).not.toMatch(/\d\s?in\b/);
      }
    });
  });

  describe('6. imperial is untouched', () => {
    it('no prefs, imperial prefs and a metric preset with an inch override render the same inch string', () => {
      const data = fullSnowData();
      const expected =
        '\n## ❄️ Winter Weather\n\n' +
        `**Snow Depth:** ${data.snowDepth?.value}${data.snowDepth?.unit} on ground\n` +
        `**Snowfall Forecast:** ${data.snowfallAmount?.value}${data.snowfallAmount?.unit}\n` +
        `**Ice Accumulation:** ${data.iceAccumulation?.value}${data.iceAccumulation?.unit}\n`;
      expect(expected).toContain('**Snowfall Forecast:** 5in');
      expect(formatSnowData(data)).toBe(expected);
      expect(formatSnowData(data, IMPERIAL_PREFERENCES)).toBe(expected);
      expect(formatSnowData(data, { ...METRIC, precipitation: 'inch' })).toBe(expected);
    });
  });

  describe('7. missing or non-finite mm under metric', () => {
    it('a member with no mm renders nothing under metric', () => {
      expect(formatSnowData({ snowfallAmount: { value: 3.0, unit: 'in' } }, METRIC)).toBe('');
    });

    it('omits only the member with no mm beside one that has it', () => {
      const out = formatSnowData(
        {
          snowfallAmount: { value: 3.0, unit: 'in' },
          iceAccumulation: { value: 0.24, unit: 'in', mm: 6 }
        },
        METRIC
      );
      expect(winterBlockLines(out)).toEqual(['**Ice Accumulation:** 6.0 mm']);
    });

    it('a non-finite mm omits that line', () => {
      const out = formatSnowData(
        {
          snowDepth: { value: 12.8, unit: 'in', mm: Infinity },
          snowfallAmount: { value: 5, unit: 'in', mm: 128 }
        },
        METRIC
      );
      expect(winterBlockLines(out)).toEqual(['**Snowfall Forecast:** 12.8 cm']);
    });
  });

  describe('8. gridpoint uom guard', () => {
    const cases: Array<[string, string | undefined]> = [
      ['wmoUnit:cm', 'wmoUnit:cm'],
      ['wmoUnit:in', 'wmoUnit:in'],
      ['missing', undefined]
    ];

    describe.each([
      ['snowfallAmount', (uom?: string) => extractSnowfallForecast(snowfallGrid([40, 50, 38], uom))],
      ['iceAccumulation', (uom?: string) => extractIceAccumulation(iceGrid([2, 2, 2], uom))]
    ] as const)('%s', (field, extract) => {
      it.each(cases)('uom %s omits the line with one warn', (_label, uom) => {
        expect(extract(uom)).toBeUndefined();
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith('Unrecognised gridpoint unit; line omitted', {
          field,
          uom: uom ?? null
        });
      });
    });

    it('an absent or empty series returns undefined with no warn', () => {
      expect(extractSnowfallForecast({} as GridpointProperties)).toBeUndefined();
      expect(extractIceAccumulation({} as GridpointProperties)).toBeUndefined();
      expect(extractSnowfallForecast(snowfallGrid([], 'wmoUnit:cm'))).toBeUndefined();
      expect(extractIceAccumulation(iceGrid([]))).toBeUndefined();
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe('9. the mm field', () => {
    it('each extractor carries the unrounded mm beside the unchanged inch value', () => {
      expect(extractSnowfallForecast(snowfallGrid([40, 50, 38], 'wmoUnit:mm'))).toMatchObject({
        value: 5,
        unit: 'in',
        mm: 128
      });
      expect(extractIceAccumulation(iceGrid([2, 2, 2], 'wmoUnit:mm'))).toMatchObject({
        value: 0.24,
        unit: 'in',
        mm: 6
      });
      expect(extractSnowDepth(depthObs(32.5, 'wmoUnit:cm'))).toEqual({
        value: 12.8,
        unit: 'in',
        mm: 325
      });
    });
  });

  describe('10. malformed 200 bodies (G197)', () => {
    const ice = series([6], 'wmoUnit:mm');

    it('a bad-unit snowfall series with values: null is absent; the valid ice line still renders', () => {
      const grid = {
        snowfallAmount: { uom: 'wmoUnit:cm', values: null },
        iceAccumulation: ice
      } as unknown as GridpointProperties;
      const snowfallAmount = extractSnowfallForecast(grid);
      const iceAccumulation = extractIceAccumulation(grid);
      expect(snowfallAmount).toBeUndefined();
      expect(winterBlockLines(formatSnowData({ snowfallAmount, iceAccumulation }, METRIC))).toEqual([
        '**Ice Accumulation:** 6.0 mm'
      ]);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it.each([
      ['null', null],
      ['an object', { length: 3 }],
      ['a string', 'abc']
    ])('values of %s reads as an absent series for both readers, with no warn', (_label, values) => {
      const grid = {
        snowfallAmount: { uom: 'wmoUnit:mm', values },
        iceAccumulation: { uom: 'wmoUnit:mm', values }
      } as unknown as GridpointProperties;
      expect(extractSnowfallForecast(grid)).toBeUndefined();
      expect(extractIceAccumulation(grid)).toBeUndefined();
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('a numeric-string sample is skipped, never concatenated into the total', () => {
      const grid = {
        snowfallAmount: {
          uom: 'wmoUnit:mm',
          values: ['40', 50, 38].map((value, i) => ({
            validTime: `2026-12-02T${String(i * 6).padStart(2, '0')}:00:00+00:00/PT6H`,
            value
          }))
        },
        iceAccumulation: ice
      } as unknown as GridpointProperties;
      const snowfallAmount = extractSnowfallForecast(grid);
      expect(snowfallAmount).toMatchObject({ mm: 88 });
      const out = formatSnowData({ snowfallAmount, iceAccumulation: extractIceAccumulation(grid) }, METRIC);
      expect(winterBlockLines(out)).toEqual(['**Snowfall Forecast:** 8.8 cm', '**Ice Accumulation:** 6.0 mm']);
    });

    it('null entries, NaN, Infinity and an entry with no validTime are skipped in both readers', () => {
      const values = [
        null,
        { validTime: '2026-12-02T00:00:00+00:00/PT6H', value: Number.NaN },
        { validTime: '2026-12-02T06:00:00+00:00/PT6H', value: Infinity },
        { value: 99 },
        { validTime: '2026-12-02T12:00:00+00:00/PT6H', value: 6 }
      ];
      const grid = {
        snowfallAmount: { uom: 'wmoUnit:mm', values },
        iceAccumulation: { uom: 'wmoUnit:mm', values }
      } as unknown as GridpointProperties;
      expect(extractSnowfallForecast(grid)).toMatchObject({ mm: 6 });
      expect(extractIceAccumulation(grid)).toMatchObject({ mm: 6 });
    });

    it('a non-finite ice mm under metric omits the ice line and keeps snowfall (C2)', () => {
      const out = formatSnowData(
        {
          snowfallAmount: { value: 5, unit: 'in', mm: 128 },
          iceAccumulation: { value: 0.24, unit: 'in', mm: Infinity }
        },
        METRIC
      );
      expect(winterBlockLines(out)).toEqual(['**Snowfall Forecast:** 12.8 cm']);
    });
  });
});
