import { describe, it, expect } from 'vitest';
import {
  isObservationCoreEmpty,
  isUsableObservationMember,
  pickUsableObservation,
} from '../../src/utils/observationCore.js';
import type { ObservationResponse } from '../../src/types/noaa.js';

const q = (value: number | null) => ({ value, unitCode: 'wmoUnit:degC' });

function entry(id: string, core: Record<string, number | null>): ObservationResponse {
  const properties: Record<string, unknown> = { '@id': id };
  for (const [k, v] of Object.entries(core)) properties[k] = q(v);
  return { properties } as unknown as ObservationResponse;
}

const NULLED = { temperature: null, dewpoint: null, windSpeed: null, barometricPressure: null };

describe('isObservationCoreEmpty', () => {
  it('is true when every core value is null', () => {
    expect(isObservationCoreEmpty({
      temperature: q(null), dewpoint: q(null), windSpeed: q(null), barometricPressure: q(null),
    })).toBe(true);
  });
  it('is true when core fields are absent', () => {
    expect(isObservationCoreEmpty({})).toBe(true);
  });
  it('is false with one non-null field', () => {
    expect(isObservationCoreEmpty({ windSpeed: q(3) })).toBe(false);
  });
  it('treats 0 as a reading', () => {
    expect(isObservationCoreEmpty({ temperature: q(0) })).toBe(false);
  });
  it('treats null or undefined props as empty', () => {
    expect(isObservationCoreEmpty(null)).toBe(true);
    expect(isObservationCoreEmpty(undefined)).toBe(true);
  });
  it('tolerates null quantities', () => {
    expect(isObservationCoreEmpty({ temperature: null, dewpoint: null })).toBe(true);
  });
});

describe('pickUsableObservation', () => {
  it('returns null for an empty list', () => {
    expect(pickUsableObservation([])).toBeNull();
  });
  it('returns null for non-array input', () => {
    expect(pickUsableObservation(null)).toBeNull();
    expect(pickUsableObservation(undefined)).toBeNull();
    expect(pickUsableObservation({ features: [] })).toBeNull();
    expect(pickUsableObservation('x')).toBeNull();
  });
  it('returns null when every entry is nulled', () => {
    expect(pickUsableObservation([entry('a', NULLED), entry('b', NULLED)])).toBeNull();
  });
  it('skips null and non-object entries', () => {
    const good = entry('good', { temperature: 10 });
    expect(pickUsableObservation([null, 5, 'x', undefined, good])).toBe(good);
  });
  it('skips an entry with no properties', () => {
    const good = entry('good', { temperature: 10 });
    expect(pickUsableObservation([{}, good])).toBe(good);
  });
  it('returns the first usable entry in list order', () => {
    const first = entry('first', NULLED);
    const second = entry('second', { temperature: 5 });
    const third = entry('third', { temperature: 6 });
    expect(pickUsableObservation([first, second, third])).toBe(second);
  });
});

describe('isUsableObservationMember', () => {
  it('is true for a member with a zoned ISO timestamp', () => {
    expect(isUsableObservationMember({ properties: { timestamp: '2026-11-25T17:00:00Z' } })).toBe(true);
    expect(isUsableObservationMember({ properties: { timestamp: '2026-11-25T17:00:00+00:00' } })).toBe(true);
  });
  it('is true with every core field absent: it is not a core-field rule', () => {
    const member = { properties: { timestamp: '2026-11-25T17:00:00Z', temperature: null } };
    expect(isObservationCoreEmpty(member.properties)).toBe(true);
    expect(isUsableObservationMember(member)).toBe(true);
  });
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 5],
    ['a string', 'x'],
    ['an empty object', {}],
    ['properties: null', { properties: null }],
    ['properties: a string', { properties: 'x' }],
    ['properties: an array', { properties: [] }],
    ['no timestamp', { properties: {} }],
    ['a numeric timestamp', { properties: { timestamp: 5 } }],
    ['an empty timestamp', { properties: { timestamp: '' } }],
    ['an unparseable timestamp', { properties: { timestamp: 'not a date' } }],
    ['a date-only timestamp', { properties: { timestamp: '2026-11-25' } }],
    ['an ISO-shaped timestamp that does not parse', { properties: { timestamp: '2026-12-09T29:00:00Z' } }],
    ['an offset-free wall clock', { properties: { timestamp: '2026-11-25T17:00:00' } }],
    ['31 November', { properties: { timestamp: '2026-11-31T18:20:00Z' } }],
    ['31 November with an offset', { properties: { timestamp: '2026-11-31T18:20:00+02:00' } }],
    ['29 February in a common year', { properties: { timestamp: '2026-02-29T18:20:00Z' } }],
    ['29 February in a common year with an offset', { properties: { timestamp: '2026-02-29T18:20:00-05:00' } }],
  ])('is false for %s', (_label, entry) => {
    expect(isUsableObservationMember(entry)).toBe(false);
  });
  it.each(['2028-02-29T18:20:00Z', '2026-11-30T18:20:00Z', '2026-12-01T00:20:00+02:00'])('is true for the real date %s', timestamp => {
    expect(isUsableObservationMember({ properties: { timestamp } })).toBe(true);
  });
});
