import { describe, it, expect } from 'vitest';
import { computeNormalsTable, isNormalsTable, NORMALS_TABLE_KIND } from '../../src/utils/normals.js';
import type { NormalsTable } from '../../src/utils/normals.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';

// Copied from openmeteo-normals-table.test.ts (not imported).
function buildArchiveFixture(
  entries: Record<string, { high: number[]; low: number[]; precip: number[] }>
): OpenMeteoHistoricalResponse {
  const time: string[] = [];
  const temperature_2m_max: number[] = [];
  const temperature_2m_min: number[] = [];
  const precipitation_sum: number[] = [];
  let year = 1991;
  for (const [monthDay, samples] of Object.entries(entries)) {
    for (let i = 0; i < samples.high.length; i++) {
      time.push(`${year}-${monthDay}`);
      temperature_2m_max.push(samples.high[i]);
      temperature_2m_min.push(samples.low[i]);
      precipitation_sum.push(samples.precip[i]);
      year++;
    }
  }
  return {
    latitude: 39.0997,
    longitude: -94.5786,
    elevation: 268,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    generationtime_ms: 0.5,
    utc_offset_seconds: 0,
    daily: { time, temperature_2m_max, temperature_2m_min, precipitation_sum }
  };
}

function samples(n: number): { high: number[]; low: number[]; precip: number[] } {
  return { high: Array(n).fill(10), low: Array(n).fill(0), precip: Array(n).fill(5) };
}

function fullTable(): NormalsTable {
  const entries: Record<string, { high: number[]; low: number[]; precip: number[] }> = {};
  const table = computeNormalsTable(buildArchiveFixture({}));
  for (const key of Object.keys(table)) {
    entries[key] = samples(key === '02-29' ? 8 : 30);
  }
  return computeNormalsTable(buildArchiveFixture(entries));
}

function mixedTable(): NormalsTable {
  return computeNormalsTable(
    buildArchiveFixture({ '01-15': samples(20), '02-29': samples(6), '03-01': samples(14) })
  );
}

function emptyTable(): NormalsTable {
  return computeNormalsTable({} as OpenMeteoHistoricalResponse);
}

function clone(table: NormalsTable): Record<string, unknown> {
  return JSON.parse(JSON.stringify(table)) as Record<string, unknown>;
}

describe('isNormalsTable', () => {
  const cases: Array<[string, () => NormalsTable]> = [
    ['full', fullTable],
    ['all-null', emptyTable],
    ['mixed', mixedTable]
  ];

  it.each(cases)('accepts the %s computed table', (_name, build) => {
    expect(isNormalsTable(build())).toBe(true);
  });

  it.each(cases)('accepts the JSON round trip of the %s table', (_name, build) => {
    expect(isNormalsTable(JSON.parse(JSON.stringify(build())))).toBe(true);
  });

  it('refuses a missing key', () => {
    const t = clone(mixedTable());
    delete t['01-01'];
    expect(isNormalsTable(t)).toBe(false);
  });

  it('refuses an extra key', () => {
    const t = clone(mixedTable());
    t['13-01'] = null;
    expect(isNormalsTable(t)).toBe(false);
  });

  it('refuses an own __proto__ key from JSON.parse', () => {
    const t = clone(mixedTable());
    const parsed = JSON.parse('{"__proto__":null}') as Record<string, unknown>;
    const merged = Object.defineProperty(t, '__proto__', {
      value: parsed.__proto__,
      enumerable: true,
      configurable: true,
      writable: true
    });
    expect(Object.keys(merged)).toContain('__proto__');
    expect(isNormalsTable(merged)).toBe(false);
  });

  it('refuses NaN and Infinity', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      for (const field of ['tempHigh', 'tempLow', 'precipitation']) {
        const t = mixedTable();
        t['01-15'] = { ...t['01-15']!, [field]: bad };
        expect(isNormalsTable(t)).toBe(false);
      }
    }
  });

  it('refuses a string number', () => {
    const t = clone(mixedTable());
    (t['01-15'] as Record<string, unknown>).tempHigh = '50';
    expect(isNormalsTable(t)).toBe(false);
  });

  it('refuses a non-integer sampleCount', () => {
    const t = mixedTable();
    t['01-15'] = { ...t['01-15']!, sampleCount: 15.5 };
    expect(isNormalsTable(t)).toBe(false);
  });

  it('refuses sampleCount 14 on 01-01 and accepts 15', () => {
    const t = mixedTable();
    const slot = { tempHigh: 1, tempLow: 0, precipitation: 0, sampleCount: 14 };
    t['01-01'] = slot;
    expect(isNormalsTable(t)).toBe(false);
    t['01-01'] = { ...slot, sampleCount: 15 };
    expect(isNormalsTable(t)).toBe(true);
  });

  it('accepts sampleCount 6 on 02-29 and refuses 5', () => {
    const t = mixedTable();
    const slot = { tempHigh: 1, tempLow: 0, precipitation: 0, sampleCount: 6 };
    t['02-29'] = slot;
    expect(isNormalsTable(t)).toBe(true);
    t['02-29'] = { ...slot, sampleCount: 5 };
    expect(isNormalsTable(t)).toBe(false);
  });

  it('refuses an extra slot field', () => {
    const t = clone(mixedTable());
    (t['01-15'] as Record<string, unknown>).extra = 1;
    expect(isNormalsTable(t)).toBe(false);
  });

  it('refuses a missing slot field', () => {
    const t = clone(mixedTable());
    delete (t['01-15'] as Record<string, unknown>).tempLow;
    expect(isNormalsTable(t)).toBe(false);
  });

  it('refuses an array slot, an array table, and non-objects', () => {
    const t = clone(mixedTable());
    t['01-15'] = [];
    expect(isNormalsTable(t)).toBe(false);
    expect(isNormalsTable([])).toBe(false);
    expect(isNormalsTable(null)).toBe(false);
    expect(isNormalsTable(undefined)).toBe(false);
    expect(isNormalsTable('x')).toBe(false);
  });
});

describe('NORMALS_TABLE_KIND', () => {
  it('names the kind and its version', () => {
    expect(NORMALS_TABLE_KIND.name).toBe('normals');
    expect(NORMALS_TABLE_KIND.version).toBe(1);
    expect(NORMALS_TABLE_KIND.isValid).toBe(isNormalsTable);
  });
});
