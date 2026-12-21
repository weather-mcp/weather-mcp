import { describe, it, expect } from 'vitest';
import { hasReusableTimeAxes, type PastDaysBody } from '../../src/utils/pastDays.js';

const goodDaily = { time: ['2026-03-01', '2026-03-02', '2026-03-03'] };
const goodHourly = { time: ['2026-03-01T00:00', '2026-03-01T01:00', '2026-03-01T02:00'] };

const cases: Array<[string, PastDaysBody, boolean]> = [
  ['good daily', { daily: goodDaily }, true],
  ['good hourly', { hourly: goodHourly }, true],
  ['both good', { daily: goodDaily, hourly: goodHourly }, true],
  ['neither block', {}, true],
  ['a null daily block', { daily: null as unknown as object, hourly: goodHourly }, true],
  ['a null hourly block', { daily: goodDaily, hourly: null as unknown as object }, true],
  ['a single entry', { daily: { time: ['2026-03-01'] } }, true],
  ['hourly axis repeating one hour', { hourly: { time: ['2026-11-01T00:00', '2026-11-01T01:00', '2026-11-01T01:00', '2026-11-01T02:00'] } }, true],
  ['empty daily.time', { daily: { time: [] } }, false],
  ['empty hourly.time', { hourly: { time: [] } }, false],
  ['daily with no time', { daily: { temperature_2m_max: [1] } }, false],
  ['hourly with no time', { hourly: {} }, false],
  ['time not an array', { daily: { time: '2026-03-01' } }, false],
  ['unreadable entry first', { daily: { time: ['soon', '2026-03-02'] } }, false],
  ['unreadable entry in the middle', { daily: { time: ['2026-03-01', 'soon', '2026-03-03'] } }, false],
  ['non-string entry in the middle', { hourly: { time: ['2026-03-01T00:00', 5, '2026-03-01T02:00'] } }, false],
  ['daily entries on one date with different times', { daily: { time: ['2025-01-10T00:00', '2025-01-10T12:00'] } }, false],
  ['hourly entries 12 h apart on one date', { hourly: { time: ['2025-01-10T00:00', '2025-01-10T12:00'] } }, true],
  ['decreasing daily', { daily: { time: ['2026-03-02', '2026-03-01'] } }, false],
  ['repeated daily date', { daily: { time: ['2026-03-01', '2026-03-01'] } }, false],
  ['decreasing hourly within one day', { hourly: { time: ['2026-03-01T02:00', '2026-03-01T01:00'] } }, false],
  ['good daily with bad hourly', { daily: goodDaily, hourly: { time: [] } }, false],
  ['bad daily with good hourly', { daily: { time: [] }, hourly: goodHourly }, false],
];

describe('hasReusableTimeAxes', () => {
  it.each(cases)('%s', (_name, body, expected) => {
    expect(hasReusableTimeAxes(body)).toBe(expected);
  });

  it('never writes to its input', () => {
    const body = { daily: { time: ['2026-03-01', '2026-03-02'] } };
    const before = JSON.stringify(body);
    hasReusableTimeAxes(body);
    expect(JSON.stringify(body)).toBe(before);
  });
});
