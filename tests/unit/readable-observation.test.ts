import { describe, it, expect } from 'vitest';
import { readableObservation } from '../../src/utils/observationCore.js';
import type { ObservationResponse } from '../../src/types/noaa.js';

const UNIT_FIELDS = [
  'temperature', 'dewpoint', 'windSpeed', 'windGust', 'heatIndex', 'windChill',
  'maxTemperatureLast24Hours', 'minTemperatureLast24Hours', 'precipitationLastHour',
  'precipitationLast3Hours', 'precipitationLast6Hours', 'snowDepth',
];
const VALUE_FIELDS = ['relativeHumidity', 'windDirection', 'barometricPressure', 'seaLevelPressure', 'visibility'];

function obs(properties: Record<string, unknown>): ObservationResponse {
  return { properties } as unknown as ObservationResponse;
}

function propsOf(o: ObservationResponse): Record<string, unknown> {
  return (o as unknown as { properties: Record<string, unknown> }).properties;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

describe('readableObservation', () => {
  const badShapes: Array<[string, unknown]> = [
    ['string value', { value: '5', unitCode: 'wmoUnit:degC' }],
    ['no value', { unitCode: 'wmoUnit:degC' }],
    ['empty object', {}],
    ['bare number', 5],
    ['array', [1]],
    ['a number too large', { ...(JSON.parse('{"value":1e400}') as object), unitCode: 'wmoUnit:degC' }],
    ['a negative one', { ...(JSON.parse('{"value":-1e400}') as object), unitCode: 'wmoUnit:degC' }],
  ];

  describe.each(UNIT_FIELDS)('unit-read field %s', (field) => {
    it.each(badShapes)('removes %s', (_name, bad) => {
      const r = readableObservation(obs({ [field]: bad, other: 1 }));
      expect(r.unreadable).toEqual([field]);
      expect(field in propsOf(r.observation)).toBe(false);
    });
    it('removes a number value with an absent or non-string unit', () => {
      expect(readableObservation(obs({ [field]: { value: 5 } })).unreadable).toEqual([field]);
      expect(readableObservation(obs({ [field]: { value: 5, unitCode: 3 } })).unreadable).toEqual([field]);
    });
    it('passes 0, null value, null and absent', () => {
      for (const ok of [{ value: 0, unitCode: 'u' }, { value: null }, { value: null, unitCode: 7 }, null]) {
        const o = obs({ [field]: ok });
        const r = readableObservation(o);
        expect(r.unreadable).toEqual([]);
        expect(r.observation).toBe(o);
      }
    });
  });

  describe.each(VALUE_FIELDS)('value-read field %s', (field) => {
    it.each(badShapes)('removes %s', (_name, bad) => {
      const r = readableObservation(obs({ [field]: bad }));
      expect(r.unreadable).toEqual([field]);
      expect(field in propsOf(r.observation)).toBe(false);
    });
    it('passes a number value with no or a bad unit, 0, and null', () => {
      for (const ok of [{ value: 5 }, { value: 5, unitCode: 3 }, { value: 0 }, { value: null }, null]) {
        const o = obs({ [field]: ok });
        const r = readableObservation(o);
        expect(r.unreadable).toEqual([]);
        expect(r.observation).toBe(o);
      }
    });
  });

  it('returns the same object for a well-formed body and for one with every field absent', () => {
    const good = obs({
      temperature: { value: 1, unitCode: 'wmoUnit:degC' },
      cloudLayers: [{ base: { value: 100, unitCode: 'wmoUnit:m' }, amount: 'FEW' }],
      station: 'https://x/KAAA',
      textDescription: 'Clear',
    });
    expect(readableObservation(good)).toEqual({ observation: good, unreadable: [] });
    expect(readableObservation(good).observation).toBe(good);
    const empty = obs({});
    expect(readableObservation(empty).observation).toBe(empty);
  });

  it('returns the input for a body with no usable properties', () => {
    for (const body of [null, {}, { properties: null }, { properties: [] }, { properties: 'x' }]) {
      const r = readableObservation(body as unknown as ObservationResponse);
      expect(r.observation).toBe(body);
      expect(r.unreadable).toEqual([]);
    }
  });

  describe('cloud layers', () => {
    it('passes null and absent', () => {
      const o = obs({ cloudLayers: null });
      expect(readableObservation(o).observation).toBe(o);
    });
    it('removes a non-array', () => {
      const r = readableObservation(obs({ cloudLayers: { a: 1 }, temperature: null }));
      expect(r.unreadable).toEqual(['cloudLayers']);
      expect('cloudLayers' in propsOf(r.observation)).toBe(false);
    });
    it('drops a member that is not an object, arrays included', () => {
      const good = { amount: 'FEW' };
      const r = readableObservation(obs({ cloudLayers: [good, 5, null, [1], 'x'] }));
      expect(r.unreadable).toEqual(['cloudLayers']);
      const layers = propsOf(r.observation)['cloudLayers'] as unknown[];
      expect(layers).toHaveLength(1);
      expect(layers[0]).toBe(good);
    });
    it('removes a bad base and keeps the layer', () => {
      const r = readableObservation(obs({ cloudLayers: [{ base: { value: 5 }, amount: 'BKN' }] }));
      expect(r.unreadable).toEqual(['cloudLayers.base']);
      expect(propsOf(r.observation)['cloudLayers']).toEqual([{ amount: 'BKN' }]);
    });
    it('removes a non-string amount and keeps the layer', () => {
      const r = readableObservation(obs({ cloudLayers: [{ base: null, amount: { toString: 5 } }] }));
      expect(r.unreadable).toEqual(['cloudLayers.amount']);
      expect(propsOf(r.observation)['cloudLayers']).toEqual([{ base: null }]);
    });
    it('names each once across several layers', () => {
      const r = readableObservation(obs({
        cloudLayers: [1, 2, { base: {} }, { base: [] }, { amount: 3 }, { amount: 4 }],
      }));
      expect(r.unreadable).toEqual(['cloudLayers', 'cloudLayers.base', 'cloudLayers.amount']);
    });
  });

  describe('text fields', () => {
    it.each(['station', 'textDescription'])('removes a non-string %s, keeps string and null', (field) => {
      for (const bad of [{}, { toString: 5 }, 5, [], true]) {
        const r = readableObservation(obs({ [field]: bad }));
        expect(r.unreadable).toEqual([field]);
        expect(field in propsOf(r.observation)).toBe(false);
      }
      for (const ok of ['text', '', null]) {
        const o = obs({ [field]: ok });
        expect(readableObservation(o).observation).toBe(o);
      }
    });
  });

  it('keeps untouched fields by reference and copies the rest', () => {
    const wind = { value: 3, unitCode: 'wmoUnit:km_h-1' };
    const layers = [{ amount: 'FEW' }];
    const o = obs({ windSpeed: wind, cloudLayers: layers, temperature: {}, extra: 'x' });
    const r = readableObservation(o);
    expect(r.observation).not.toBe(o);
    expect(propsOf(r.observation)['windSpeed']).toBe(wind);
    expect(propsOf(r.observation)['cloudLayers']).toBe(layers);
    expect(propsOf(r.observation)['extra']).toBe('x');
    expect('temperature' in propsOf(o)).toBe(true);
  });

  it('does not throw on a deep-frozen input and does not change it', () => {
    const input = obs({
      temperature: 5, windSpeed: {}, station: {},
      cloudLayers: [1, { base: {}, amount: 2 }],
    });
    const snapshot = JSON.parse(JSON.stringify(input)) as unknown;
    deepFreeze(input);
    const r = readableObservation(input);
    expect(r.unreadable.length).toBeGreaterThan(0);
    expect(JSON.parse(JSON.stringify(input))).toEqual(snapshot);
  });
});
