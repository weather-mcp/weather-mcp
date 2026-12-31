import { describe, it, expect } from 'vitest';
import { pickDailyPublishedWindChill } from '../../src/utils/thermalStress.js';

describe('pickDailyPublishedWindChill', () => {
  it('keeps the lowest value per wanted date, with distinct candidates', () => {
    const time = ['2026-01-10T00:00', '2026-01-10T01:00', '2026-01-10T02:00', '2026-01-11T00:00', '2026-01-11T01:00'];
    const wc = [-5, -12, -8, 3, 1];
    const r = pickDailyPublishedWindChill(time, wc, ['2026-01-10', '2026-01-11']);
    expect(r.get('2026-01-10')).toEqual({ time: '2026-01-10T01:00', effectiveF: -12, basis: 'windChill', sampleIndex: 1 });
    expect(r.get('2026-01-11')).toEqual({ time: '2026-01-11T01:00', effectiveF: 1, basis: 'windChill', sampleIndex: 4 });
  });

  it('breaks a tie on the earliest hour', () => {
    const time = ['2026-01-10T03:00', '2026-01-10T04:00', '2026-01-10T05:00', '2026-01-11T06:00', '2026-01-11T07:00'];
    const wc = [-9, -15, -15, -2, -2];
    const r = pickDailyPublishedWindChill(time, wc, ['2026-01-10', '2026-01-11']);
    expect(r.get('2026-01-10')).toEqual({ time: '2026-01-10T04:00', effectiveF: -15, basis: 'windChill', sampleIndex: 1 });
    expect(r.get('2026-01-11')).toEqual({ time: '2026-01-11T06:00', effectiveF: -2, basis: 'windChill', sampleIndex: 3 });
  });

  it('ignores dates that are not wanted', () => {
    const time = ['2026-01-10T00:00', '2026-01-11T00:00'];
    const r = pickDailyPublishedWindChill(time, [-20, -30], ['2026-01-10']);
    expect([...r.keys()]).toEqual(['2026-01-10']);
  });

  it('skips null and NaN without coercing them to 0', () => {
    const time = ['2026-01-10T00:00', '2026-01-10T01:00', '2026-01-10T02:00'];
    const r = pickDailyPublishedWindChill(time, [null, NaN, 7], ['2026-01-10']);
    expect(r.get('2026-01-10')).toEqual({ time: '2026-01-10T02:00', effectiveF: 7, basis: 'windChill', sampleIndex: 2 });
  });

  it('skips Infinity', () => {
    const r = pickDailyPublishedWindChill(['2026-01-10T00:00', '2026-01-10T01:00'], [-Infinity, 4], ['2026-01-10']);
    expect(r.get('2026-01-10')).toEqual({ time: '2026-01-10T01:00', effectiveF: 4, basis: 'windChill', sampleIndex: 1 });
  });

  it('keeps 0 as a real value', () => {
    const time = ['2026-01-10T00:00', '2026-01-10T01:00'];
    const r = pickDailyPublishedWindChill(time, [5, 0], ['2026-01-10']);
    expect(r.get('2026-01-10')).toEqual({ time: '2026-01-10T01:00', effectiveF: 0, basis: 'windChill', sampleIndex: 1 });
  });

  it('has no entry for a date with no usable hour', () => {
    const time = ['2026-01-10T00:00', '2026-01-10T01:00'];
    const r = pickDailyPublishedWindChill(time, [null, NaN], ['2026-01-10', '2026-01-12']);
    expect(r.size).toBe(0);
  });

  it('applies no ceiling: a warm published value is returned raw', () => {
    const r = pickDailyPublishedWindChill(['2026-07-10T00:00'], [88.4], ['2026-07-10']);
    expect(r.get('2026-07-10')).toEqual({ time: '2026-07-10T00:00', effectiveF: 88.4, basis: 'windChill', sampleIndex: 0 });
  });
});
