import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sampleGridpointHourly } from '../../src/utils/gridpointSeries.js';
import { logger } from '../../src/utils/logger.js';

const START_MS = Date.parse('2026-11-14T12:00:00+00:00');
const H = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', '+00:00');
const entry = (startMs: number, dur: string, value: unknown) => ({ validTime: `${iso(startMs)}/${dur}`, value });
const id = (v: number): number => v;

describe('sampleGridpointHourly', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads a PT6H and a P1DT6H interval at instants inside them', () => {
    const series = {
      uom: 'u',
      values: [entry(START_MS, 'PT6H', 5), entry(START_MS + 6 * H, 'P1DT6H', 9)]
    };
    const r = sampleGridpointHourly(series, 'f', 'u', id, [START_MS + 3 * H, START_MS + 10 * H, START_MS + 30 * H]);
    expect(r).toEqual([5, 9, 9]);
  });

  it('is null before the first and after the last interval; end is exclusive', () => {
    const series = { uom: 'u', values: [entry(START_MS, 'PT6H', 1), entry(START_MS + 6 * H, 'PT6H', 2)] };
    const r = sampleGridpointHourly(series, 'f', 'u', id, [START_MS - 1, START_MS + 6 * H, START_MS + 12 * H]);
    expect(r).toEqual([null, 2, null]);
  });

  it('lets the first containing interval win on overlap', () => {
    const series = { uom: 'u', values: [entry(START_MS, 'PT6H', 1), entry(START_MS + H, 'PT6H', 2)] };
    expect(sampleGridpointHourly(series, 'f', 'u', id, [START_MS + 2 * H])).toEqual([1]);
  });

  it('keeps 0; null, NaN and strings are null', () => {
    const series = {
      uom: 'u',
      values: [
        entry(START_MS, 'PT1H', 0),
        entry(START_MS + H, 'PT1H', null),
        entry(START_MS + 2 * H, 'PT1H', NaN),
        entry(START_MS + 3 * H, 'PT1H', '7')
      ]
    };
    const instants = [0, 1, 2, 3].map((i) => START_MS + i * H);
    expect(sampleGridpointHourly(series, 'f', 'u', (v) => v + 1, instants)).toEqual([1, null, null, null]);
  });

  it('gives all null and one warn for a wrong uom over 48 instants', () => {
    const series = { uom: 'wrong', values: [entry(START_MS, 'P3D', 4)] };
    const instants = Array.from({ length: 48 }, (_, i) => START_MS + i * H);
    const r = sampleGridpointHourly(series, 'windSpeed', 'u', id, instants);
    expect(r).toHaveLength(48);
    expect(r.every((v) => v === null)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Unrecognised gridpoint unit; line omitted', { field: 'windSpeed', uom: 'wrong' });
  });

  it('gives all null and one warn for a missing uom with values', () => {
    const series = { values: [entry(START_MS, 'P3D', 4)] };
    const instants = Array.from({ length: 48 }, (_, i) => START_MS + i * H);
    const r = sampleGridpointHourly(series, 'f', 'u', id, instants);
    expect(r.every((v) => v === null)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Unrecognised gridpoint unit; line omitted', { field: 'f', uom: null });
  });

  it('gives all null with no warn for an absent or empty series', () => {
    expect(sampleGridpointHourly(undefined, 'f', 'u', id, [START_MS, START_MS + H])).toEqual([null, null]);
    expect(sampleGridpointHourly({ uom: 'x', values: [] }, 'f', 'u', id, [START_MS])).toEqual([null]);
    expect(sampleGridpointHourly({}, 'f', 'u', id, [START_MS])).toEqual([null]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns once with securityEvent when values exceed maxEntries, and drops the excess', () => {
    const values = [entry(START_MS, 'PT1H', 1), entry(START_MS + H, 'PT1H', 2), entry(START_MS + 2 * H, 'PT1H', 3)];
    const instants = [START_MS, START_MS + H, START_MS + 2 * H, START_MS + 2 * H, START_MS];
    const r = sampleGridpointHourly({ uom: 'u', values }, 'f', 'u', id, instants, 2);
    expect(r).toEqual([1, 2, null, null, 1]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Gridpoint series exceeds max entries', {
      length: 3,
      maxEntries: 2,
      securityEvent: true
    });
  });

  it('applies convert and keeps output length equal to input length', () => {
    const series = { uom: 'u', values: [entry(START_MS, 'PT2H', 10)] };
    const r = sampleGridpointHourly(series, 'f', 'u', (v) => v * 2, [START_MS, START_MS + H, START_MS + 5 * H]);
    expect(r).toEqual([20, 20, null]);
    expect(sampleGridpointHourly(series, 'f', 'u', id, [])).toEqual([]);
  });

  it('skips an unparseable validTime without dropping later intervals', () => {
    const series = { uom: 'u', values: [{ validTime: 'junk', value: 1 }, entry(START_MS, 'PT1H', 3)] };
    expect(sampleGridpointHourly(series, 'f', 'u', id, [START_MS])).toEqual([3]);
  });
});
