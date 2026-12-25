/**
 * Contract: validateHistoricalDateRange, the get_historical_weather date contract.
 * Five checks, first failure wins: calendar (per date), the 1940 floor on start_date,
 * order, future, then the inclusive span. Messages are pinned whole (G65): `exactly()`
 * anchors the regex, because `toThrow('<string>')` is a substring match.
 */

import { describe, it, expect } from 'vitest';
import {
  validateHistoricalDateRange,
  validateHistoricalWeatherParams,
} from '../../src/utils/validation.js';
import { ApiConstants } from '../../src/config/displayThresholds.js';
import { CallerInputError, ValidationError } from '../../src/errors/ApiError.js';

const NOW = new Date('2026-12-04T12:00:00Z');

function exactly(message: string): RegExp {
  return new RegExp(`^${message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

function caught(start: unknown, end: unknown): unknown {
  try {
    validateHistoricalDateRange(start, end, NOW);
  } catch (error) {
    return error;
  }
  throw new Error(`expected ${String(start)} → ${String(end)} to be refused`);
}

const calendarMessage = (name: string, value: string): string =>
  `Invalid ${name}: "${value}" is not a valid YYYY-MM-DD calendar date.`;

const floorMessage = (value: string): string =>
  `Invalid start_date: "${value}" is before 1940-01-01, the earliest date get_historical_weather covers.`;

const spanMessage = (start: string, end: string, days: number): string =>
  `Invalid date range: ${start} to ${end} is ${days} days; get_historical_weather returns at most 366 days per call. ` +
  'Split the range into calls of a year or less.';

const ORDER_MESSAGE = 'Invalid date range: start_date must be before or equal to end_date';

describe('validateHistoricalDateRange: refusals, pinned whole', () => {
  it('refuses a day the month does not have with the calendar message', () => {
    expect(() => validateHistoricalDateRange('2024-02-30', '2024-03-05', NOW)).toThrow(
      exactly(calendarMessage('start_date', '2024-02-30'))
    );
    expect(() => validateHistoricalDateRange('2024-02-01', '2024-02-30', NOW)).toThrow(
      exactly(calendarMessage('end_date', '2024-02-30'))
    );
  });

  for (const start of ['1939-12-31', '0999-12-31', '0001-01-01', '0000-01-01']) {
    it(`refuses start ${start} with the before-1940 message, never the format message`, () => {
      expect(() => validateHistoricalDateRange(start, '2024-01-01', NOW)).toThrow(exactly(floorMessage(start)));
    });
  }

  it('refuses 2023-01-01 → 2024-01-02 as 367 days', () => {
    expect(() => validateHistoricalDateRange('2023-01-01', '2024-01-02', NOW)).toThrow(
      exactly(spanMessage('2023-01-01', '2024-01-02', 367))
    );
  });

  it('refuses 1940-01-01 → 2025-12-31 with the plain integer day count', () => {
    // 1940 through 2025 inclusive: 86 years, 22 of them leap years.
    expect(() => validateHistoricalDateRange('1940-01-01', '2025-12-31', NOW)).toThrow(
      exactly(spanMessage('1940-01-01', '2025-12-31', 86 * 365 + 22))
    );
  });
});

describe('validateHistoricalDateRange: the 366-day boundary', () => {
  const ACCEPTED: Array<[string, string]> = [
    ['1940-01-01', '1940-01-01'],
    ['2024-01-01', '2024-12-31'], // 366, a leap year
    ['2023-01-01', '2024-01-01'], // 366
    ['2025-12-05', '2026-12-04'], // 365, ending on now's day
    ['2025-12-04', '2026-12-04'], // 366, ending on now's day
  ];
  for (const [start, end] of ACCEPTED) {
    it(`accepts ${start} → ${end} unchanged`, () => {
      expect(validateHistoricalDateRange(start, end, NOW)).toEqual({ start_date: start, end_date: end });
    });
  }

  const REFUSED: Array<[string, string]> = [
    ['2023-12-31', '2024-12-31'],
    ['2023-01-01', '2024-01-02'],
    ['2025-12-03', '2026-12-04'],
  ];
  for (const [start, end] of REFUSED) {
    it(`refuses ${start} → ${end} as 367 days`, () => {
      expect(() => validateHistoricalDateRange(start, end, NOW)).toThrow(exactly(spanMessage(start, end, 367)));
    });
  }
});

describe('validateHistoricalDateRange: order and future, text unchanged', () => {
  it('refuses a reversed range with the order message, as a plain Error', () => {
    const error = caught('2024-02-01', '2024-01-01');
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(CallerInputError);
    expect((error as Error).message).toBe(ORDER_MESSAGE);
  });

  it('refuses a future start, as a plain Error', () => {
    const error = caught('2026-12-05', '2026-12-06');
    expect(error).not.toBeInstanceOf(CallerInputError);
    expect((error as Error).message).toBe('Start date (2026-12-05) cannot be in the future. Current date is 2026-12-04 (UTC).');
  });

  it('refuses a future end, as a plain Error', () => {
    const error = caught('2026-12-01', '2026-12-05');
    expect(error).not.toBeInstanceOf(CallerInputError);
    expect((error as Error).message).toBe('End date (2026-12-05) cannot be in the future. Current date is 2026-12-04 (UTC).');
  });

  it("accepts today's date: its UTC midnight is not after now", () => {
    expect(validateHistoricalDateRange('2026-12-04', '2026-12-04', NOW)).toEqual({
      start_date: '2026-12-04',
      end_date: '2026-12-04',
    });
  });
});

describe('validateHistoricalDateRange: latestDate', () => {
  const TOMORROW = '2026-12-05';
  const futureStart = 'Start date (2026-12-06) cannot be in the future. Current date is 2026-12-04 (UTC).';
  const futureEnd = 'End date (2026-12-06) cannot be in the future. Current date is 2026-12-04 (UTC).';

  it('accepts the latest date, as start and as end', () => {
    const range = { start_date: '2026-12-05', end_date: '2026-12-05' };
    expect(validateHistoricalDateRange('2026-12-05', '2026-12-05', NOW, TOMORROW)).toEqual(range);
    const coords = { latitude: 35.68, longitude: 139.69 };
    expect(validateHistoricalWeatherParams({ ...coords, ...range }, NOW, TOMORROW)).toEqual({ ...coords, ...range });
  });

  it('refuses the day after it, and names today in UTC and not the latest date', () => {
    expect(() => validateHistoricalDateRange('2026-12-06', '2026-12-06', NOW, TOMORROW)).toThrow(exactly(futureStart));
    expect(() => validateHistoricalDateRange('2026-12-05', '2026-12-06', NOW, TOMORROW)).toThrow(exactly(futureEnd));
    expect(() =>
      validateHistoricalWeatherParams({ latitude: 1, longitude: 2, start_date: '2026-12-06', end_date: '2026-12-06' }, NOW, TOMORROW)
    ).toThrow(exactly(futureStart));
  });

  it('left out: tomorrow in UTC is refused, for start and for end', () => {
    expect((caught('2026-12-05', '2026-12-05') as Error).message).toContain('Start date (2026-12-05) cannot be in the future.');
    expect((caught('2026-12-04', '2026-12-05') as Error).message).toContain('End date (2026-12-05) cannot be in the future.');
  });

  it('future still runs ahead of span', () => {
    expect(() => validateHistoricalDateRange('2026-12-06', '2030-01-01', NOW, TOMORROW)).toThrow(exactly(futureStart));
  });
});

describe('validateHistoricalDateRange: first failure wins', () => {
  it('before-1940 runs ahead of order', () => {
    expect((caught('1939-12-31', '1939-01-01') as Error).message).toBe(floorMessage('1939-12-31'));
  });

  it('calendar runs ahead of order', () => {
    expect((caught('2024-02-30', '2023-01-01') as Error).message).toBe(calendarMessage('start_date', '2024-02-30'));
  });

  it('order runs ahead of future', () => {
    expect((caught('2026-12-05', '2020-01-01') as Error).message).toBe(ORDER_MESSAGE);
  });

  it('future runs ahead of span', () => {
    expect((caught('2026-12-05', '2030-01-01') as Error).message).toBe(
      'Start date (2026-12-05) cannot be in the future. Current date is 2026-12-04 (UTC).'
    );
  });

  it('end_date has no floor: an early end gets the order message', () => {
    expect((caught('2024-01-01', '0999-12-31') as Error).message).toBe(ORDER_MESSAGE);
  });

  it('the format message still wins for a value not in YYYY-MM-DD form', () => {
    expect((caught('March 7', '2024-01-01') as Error).message).toBe(
      'Invalid start_date: "March 7" is not a valid date format; use YYYY-MM-DD (for example 2024-07-04).'
    );
  });
});

describe('validateHistoricalDateRange: error classes', () => {
  const CALLER_INPUT: Array<[string, string]> = [
    ['2024-02-30', '2024-03-05'], // calendar
    ['1939-12-31', '2024-01-01'], // before 1940
    ['2023-01-01', '2024-01-02'], // span
  ];
  for (const [start, end] of CALLER_INPUT) {
    it(`${start} → ${end} is a CallerInputError and not a ValidationError`, () => {
      const error = caught(start, end);
      expect(error).toBeInstanceOf(CallerInputError);
      expect(error).not.toBeInstanceOf(ValidationError);
    });
  }

  it('quotes an invisible character in a refusal through quoteCallerValue', () => {
    // U+202E is not a digit, so this is a format refusal; the escape is the accessor's.
    expect((caught('2024-02-1‮', '2024-03-01') as Error).message).toBe(
      'Invalid start_date: "2024-02-1\\u202e" is not a valid date format; use YYYY-MM-DD (for example 2024-07-04).'
    );
  });
});

describe('validateHistoricalDateRange: the constants feed the messages (G41 control)', () => {
  it('the span message names ApiConstants.historicalMaxSpanDays', () => {
    expect((caught('2023-01-01', '2024-01-02') as Error).message).toContain(
      `at most ${String(ApiConstants.historicalMaxSpanDays)} days`
    );
  });

  it('the span message interpolates the constant: an overridden cap of 365 refuses 366 days', () => {
    const constants = ApiConstants as unknown as { historicalMaxSpanDays: number };
    const original = constants.historicalMaxSpanDays;
    constants.historicalMaxSpanDays = 365;
    try {
      // 2023-01-01 to 2024-01-01 is 366 days inclusive (2023 has 365 days).
      expect((caught('2023-01-01', '2024-01-01') as Error).message).toBe(
        'Invalid date range: 2023-01-01 to 2024-01-01 is 366 days; get_historical_weather returns at most 365 days per call. Split the range into calls of a year or less.'
      );
    } finally {
      constants.historicalMaxSpanDays = original;
    }
    expect(ApiConstants.historicalMaxSpanDays).toBe(366);
  });

  it('the floor message names ApiConstants.historicalEarliestDate', () => {
    expect((caught('1939-12-31', '2024-01-01') as Error).message).toContain(
      `is before ${ApiConstants.historicalEarliestDate},`
    );
  });
});

describe('validateHistoricalWeatherParams runs the same contract', () => {
  const coords = { latitude: 51.5, longitude: -0.12 };

  it('refuses a span over 366 days', () => {
    expect(() =>
      validateHistoricalWeatherParams({ ...coords, start_date: '2023-01-01', end_date: '2024-01-02' }, NOW)
    ).toThrow(exactly(spanMessage('2023-01-01', '2024-01-02', 367)));
  });

  it('refuses a start before 1940', () => {
    expect(() =>
      validateHistoricalWeatherParams({ ...coords, start_date: '1939-12-31', end_date: '1940-01-31' }, NOW)
    ).toThrow(exactly(floorMessage('1939-12-31')));
  });

  it('reads the now it is given for the future check', () => {
    expect(() =>
      validateHistoricalWeatherParams({ ...coords, start_date: '2026-12-01', end_date: '2026-12-05' }, NOW)
    ).toThrow(exactly('End date (2026-12-05) cannot be in the future. Current date is 2026-12-04 (UTC).'));
  });

  it('returns the dates unchanged on success', () => {
    expect(
      validateHistoricalWeatherParams({ ...coords, start_date: '2024-01-01', end_date: '2024-12-31' }, NOW)
    ).toEqual({ ...coords, start_date: '2024-01-01', end_date: '2024-12-31' });
  });
});
