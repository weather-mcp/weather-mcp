import { describe, it, expect } from 'vitest';
import { validateAgriculturalWeatherParams } from '../../src/utils/validation.js';
import { CallerInputError } from '../../src/errors/ApiError.js';
import { AGRI_BASE_MAX_C, AGRI_BASE_MIN_C, CROPS } from '../../src/utils/agriculture.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';

const NOW = new Date('2026-12-07T12:00:00Z');
const F = IMPERIAL_PREFERENCES;
const C = METRIC_PREFERENCES;
const run = (args: unknown, prefs = C, now = NOW) => validateAgriculturalWeatherParams(args, prefs, now);

describe('constants', () => {
  it('pins the settled literals (G160)', () => {
    expect(AGRI_BASE_MIN_C).toBe(-20);
    expect(AGRI_BASE_MAX_C).toBe(40);
    expect([...CROPS]).toEqual(['corn', 'soybean', 'wheat', 'cotton']);
  });
});

describe('crop', () => {
  it('returns nothing when no parameter is given', () => {
    expect(run({})).toEqual({});
    expect(run(undefined)).toEqual({});
  });
  it.each(['corn', 'soybean', 'wheat', 'cotton'])('accepts %s', crop => {
    expect(run({ crop }).crop).toBe(crop);
  });
  it.each([
    ['Corn', 'Invalid crop "Corn". Valid crops: corn, soybean, wheat, cotton.'],
    ['', 'Invalid crop "". Valid crops: corn, soybean, wheat, cotton.'],
    [null, 'Invalid crop "null". Valid crops: corn, soybean, wheat, cotton.'],
    [5, 'Invalid crop "5". Valid crops: corn, soybean, wheat, cotton.'],
    [{}, 'Invalid crop "[object]". Valid crops: corn, soybean, wheat, cotton.'],
    [{ toString: null }, 'Invalid crop "[object]". Valid crops: corn, soybean, wheat, cotton.'],
    [
      { toString: () => { throw new Error('boom'); } },
      'Invalid crop "[object]". Valid crops: corn, soybean, wheat, cotton.'
    ],
    ['a\nb', 'Invalid crop "a\\nb". Valid crops: corn, soybean, wheat, cotton.']
  ])('refuses %j', (crop, text) => {
    expect(() => run({ crop })).toThrow(CallerInputError);
    expect(() => run({ crop })).toThrow(text);
  });
});

describe('base_temperature', () => {
  it('accepts 40 C and the low end -20 C', () => {
    expect(run({ base_temperature: 40 }).baseTemperatureC).toBe(40);
    expect(run({ base_temperature: -20 }).baseTemperatureC).toBe(-20);
  });
  it('accepts 104 F and -4 F exactly at the C bounds', () => {
    expect(run({ base_temperature: 104 }, F).baseTemperatureC).toBe(40);
    expect(run({ base_temperature: -4 }, F).baseTemperatureC).toBe(-20);
  });
  it('converts F to C', () => {
    expect(run({ base_temperature: 50 }, F).baseTemperatureC).toBe(10);
  });
  it('refuses 40.1 C and -20.1 C with the C range', () => {
    expect(() => run({ base_temperature: 40.1 })).toThrow(CallerInputError);
    expect(() => run({ base_temperature: 40.1 })).toThrow(
      'Invalid base_temperature "40.1". Must be a number from -20 to 40 °C.'
    );
    expect(() => run({ base_temperature: -20.1 })).toThrow('from -20 to 40 °C.');
  });
  it('refuses 104.5 F with the F range', () => {
    expect(() => run({ base_temperature: 104.5 }, F)).toThrow(CallerInputError);
    expect(() => run({ base_temperature: 104.5 }, F)).toThrow(
      'Invalid base_temperature "104.5". Must be a number from -4 to 104 °F.'
    );
    expect(() => run({ base_temperature: -4.5 }, F)).toThrow('from -4 to 104 °F.');
  });
  it.each([
    [NaN, 'NaN'],
    [Infinity, 'Infinity'],
    [-Infinity, '-Infinity'],
    ['50', '50'],
    [null, 'null'],
    [true, 'true'],
    [{ toString: null }, '[object]'],
    [{ toString: () => { throw new Error('boom'); } }, '[object]']
  ])('refuses non-number or non-finite %j', (value, shown) => {
    expect(() => run({ base_temperature: value })).toThrow(CallerInputError);
    expect(() => run({ base_temperature: value })).toThrow(
      `Invalid base_temperature "${shown}". Must be a number from -20 to 40 °C.`
    );
  });
});

describe('start_date', () => {
  it('accepts the literal boundaries at now = 2026-12-07T12:00Z', () => {
    expect(run({ start_date: '2025-12-06' }).startDate).toBe('2025-12-06');
    expect(run({ start_date: '2026-12-08' }).startDate).toBe('2026-12-08');
    expect(run({ start_date: '2026-12-07' }).startDate).toBe('2026-12-07');
  });
  it('refuses a day past the forward slack', () => {
    expect(() => run({ start_date: '2026-12-09' })).toThrow(CallerInputError);
    expect(() => run({ start_date: '2026-12-09' })).toThrow(
      'Invalid start_date: "2026-12-09" is in the future.'
    );
  });
  it('refuses a day past one season back', () => {
    expect(() => run({ start_date: '2025-12-05' })).toThrow(CallerInputError);
    expect(() => run({ start_date: '2025-12-05' })).toThrow(
      'Invalid start_date: "2025-12-05" is more than 366 days ago (one season).'
    );
  });
  it('refuses a bad format, a non-calendar date and a non-string', () => {
    expect(() => run({ start_date: '12/01/2026' })).toThrow('is not a valid date format; use YYYY-MM-DD');
    expect(() => run({ start_date: '2026-02-30' })).toThrow('is not a valid YYYY-MM-DD calendar date.');
    expect(() => run({ start_date: 20261201 })).toThrow('Invalid start_date: must be a string');
  });
  it('quotes the value safely', () => {
    expect(() => run({ start_date: '2026-12-01\nx' })).toThrow('\\n');
  });

  describe('zone independence (G162)', () => {
    const run2 = (zone: string, now: Date, start: string) => {
      const saved = process.env.TZ;
      process.env.TZ = zone;
      try {
        // Sentinel: the switch took effect (UTC midnight is the 4th in New York).
        if (zone === 'America/New_York') expect(new Date('2024-03-05').getDate()).toBe(4);
        return run({ start_date: start }, C, now);
      } finally {
        if (saved === undefined) delete process.env.TZ;
        else process.env.TZ = saved;
      }
    };
    // 2026-12-08T00:30Z is 2026-12-07 19:30 in New York: the UTC day is the 8th.
    const nearMidnight = new Date('2026-12-08T00:30:00Z');
    it.each(['UTC', 'America/New_York', 'Pacific/Kiritimati'])('uses the UTC day under %s', zone => {
      // utcToday = 2026-12-08: window is 2025-12-07 .. 2026-12-09.
      expect(run2(zone, nearMidnight, '2026-12-09').startDate).toBe('2026-12-09');
      expect(run2(zone, nearMidnight, '2025-12-07').startDate).toBe('2025-12-07');
      expect(() => run2(zone, nearMidnight, '2026-12-10')).toThrow('is in the future.');
      expect(() => run2(zone, nearMidnight, '2025-12-06')).toThrow('is more than 366 days ago');
    });
  });
});

describe('combined', () => {
  it('returns every field and drops no other key', () => {
    expect(run({ crop: 'wheat', base_temperature: 0, start_date: '2026-05-01', extra: 1 })).toEqual({
      crop: 'wheat',
      baseTemperatureC: 0,
      startDate: '2026-05-01'
    });
  });
});
