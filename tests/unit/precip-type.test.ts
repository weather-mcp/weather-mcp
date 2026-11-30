import { describe, it, expect } from 'vitest';
import {
  precipitationTypeLine,
  FREEZING_DRIZZLE_CODES,
  FREEZING_RAIN_CODES,
  type PrecipTypeDaily,
} from '../../src/utils/precipType.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';

const imperial = IMPERIAL_PREFERENCES;
const metric = METRIC_PREFERENCES;

/** Every series is passed explicitly: no helper default can turn an absent sample into a present one (G95). */
function day(
  code: number | null | undefined,
  snow: number | null | undefined,
  rain: number | null | undefined,
  showers: number | null | undefined
): PrecipTypeDaily {
  return {
    weather_code: [code as number | null],
    snowfall_sum: [snow as number | null],
    rain_sum: [rain as number | null],
    showers_sum: [showers as number | null],
  };
}

describe('precipitationTypeLine', () => {
  describe('three days with different values in one fixture', () => {
    const daily: PrecipTypeDaily = {
      weather_code: [73, 67, 3],
      snowfall_sum: [2.3, 0, 0],
      rain_sum: [0.06, 0.2, 0],
      showers_sum: [0.04, null, null],
    };

    it('renders each day from its own index, imperial', () => {
      expect(precipitationTypeLine(daily, 0, imperial)).toBe(
        '**Precipitation Type:** snow 2.3 in, rain 0.10 in\n'
      );
      expect(precipitationTypeLine(daily, 1, imperial)).toBe(
        '**Precipitation Type:** rain 0.20 in — freezing rain possible\n'
      );
      expect(precipitationTypeLine(daily, 2, imperial)).toBeNull();
    });
  });

  describe('units', () => {
    it('metric snow stays in cm (not x10) and rain is mm', () => {
      expect(precipitationTypeLine(day(71, 5.2, 1.2, null), 0, metric)).toBe(
        '**Precipitation Type:** snow 5.2 cm, rain 1.20 mm\n'
      );
    });
  });

  describe('freezing codes', () => {
    it('exports the sets', () => {
      expect([...FREEZING_DRIZZLE_CODES]).toEqual([56, 57]);
      expect([...FREEZING_RAIN_CODES]).toEqual([66, 67]);
    });

    it.each([
      [56, 'freezing drizzle possible'],
      [57, 'freezing drizzle possible'],
      [66, 'freezing rain possible'],
      [67, 'freezing rain possible'],
    ])('code %i with parts gives its suffix', (code, text) => {
      expect(precipitationTypeLine(day(code, 1.0, 0.3, null), 0, imperial)).toBe(
        `**Precipitation Type:** snow 1.0 in, rain 0.30 in — ${text}\n`
      );
    });

    it.each([
      [56, 'freezing drizzle possible'],
      [57, 'freezing drizzle possible'],
      [66, 'freezing rain possible'],
      [67, 'freezing rain possible'],
    ])('code %i with all sums null gives the bare suffix', (code, text) => {
      expect(precipitationTypeLine(day(code, null, null, null), 0, imperial)).toBe(
        `**Precipitation Type:** ${text}\n`
      );
    });

    it('codes 55 and 65 with snow give no suffix', () => {
      expect(precipitationTypeLine(day(55, 1.0, 0.3, null), 0, imperial)).toBe(
        '**Precipitation Type:** snow 1.0 in, rain 0.30 in\n'
      );
      expect(precipitationTypeLine(day(65, 1.0, 0.3, null), 0, imperial)).toBe(
        '**Precipitation Type:** snow 1.0 in, rain 0.30 in\n'
      );
    });

    it('codes 55 and 65 with no snow give null', () => {
      expect(precipitationTypeLine(day(55, 0, 0.3, null), 0, imperial)).toBeNull();
      expect(precipitationTypeLine(day(65, 0, 0.3, null), 0, imperial)).toBeNull();
    });
  });

  describe('gate on display values', () => {
    it('rain-only day gives null', () => {
      expect(precipitationTypeLine(day(61, 0, 3, null), 0, imperial)).toBeNull();
    });

    it('dry day gives null', () => {
      expect(precipitationTypeLine(day(0, 0, 0, 0), 0, imperial)).toBeNull();
    });

    it('trace snow 0.04 in with rain 0.5 and code 71 gives null', () => {
      expect(precipitationTypeLine(day(71, 0.04, 0.5, null), 0, imperial)).toBeNull();
    });

    it('trace snow 0.04 in with code 66 gives rain and suffix, no snow part', () => {
      expect(precipitationTypeLine(day(66, 0.04, 0.5, null), 0, imperial)).toBe(
        '**Precipitation Type:** rain 0.50 in — freezing rain possible\n'
      );
    });

    it('rain rounding to zero (0.004 in) with snow 1.0 gives the snow part only', () => {
      expect(precipitationTypeLine(day(71, 1.0, 0.004, null), 0, imperial)).toBe(
        '**Precipitation Type:** snow 1.0 in\n'
      );
    });
  });

  describe('missing and non-finite samples', () => {
    it('null snow is skipped, not coerced to 0', () => {
      expect(precipitationTypeLine(day(71, null, 0.5, null), 0, imperial)).toBeNull();
      expect(precipitationTypeLine(day(66, null, 0.5, null), 0, imperial)).toBe(
        '**Precipitation Type:** rain 0.50 in — freezing rain possible\n'
      );
    });

    it('undefined snow is skipped', () => {
      expect(precipitationTypeLine(day(71, undefined, 0.5, null), 0, imperial)).toBeNull();
    });

    it('null rain is skipped', () => {
      expect(precipitationTypeLine(day(71, 2.0, null, null), 0, imperial)).toBe(
        '**Precipitation Type:** snow 2.0 in\n'
      );
    });

    it('NaN showers is skipped, not added', () => {
      expect(precipitationTypeLine(day(71, 2.0, 0.2, NaN), 0, imperial)).toBe(
        '**Precipitation Type:** snow 2.0 in, rain 0.20 in\n'
      );
    });

    it('null rain with showers 0.30 gives rain 0.30', () => {
      expect(precipitationTypeLine(day(71, 2.0, null, 0.3), 0, imperial)).toBe(
        '**Precipitation Type:** snow 2.0 in, rain 0.30 in\n'
      );
    });

    it('null weather code gives no suffix', () => {
      expect(precipitationTypeLine(day(null, 2.0, null, null), 0, imperial)).toBe(
        '**Precipitation Type:** snow 2.0 in\n'
      );
    });

    it('missing daily gives null', () => {
      expect(precipitationTypeLine(undefined, 0, imperial)).toBeNull();
    });

    it('index past the end gives null', () => {
      expect(precipitationTypeLine(day(71, 2.0, 0.2, null), 1, imperial)).toBeNull();
    });
  });
});
