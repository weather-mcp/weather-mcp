/**
 * Zones whose clock rules are newer than the zone data of a Node. Every offset, version and instant is a literal
 * from the design's table, never read from the module (G160).
 */
import { describe, it, expect } from 'vitest';
import { knowsRulesOf, presentZone } from '../../src/utils/zoneRules.js';

const at = (iso: string): number => Date.parse(iso);
const MINUTE = 60_000;

/** zone, first data with the rules, offset, start */
const ROWS = [
  ['America/Vancouver', '2026e', '-07:00', '2026-11-01T09:00Z'],
  ['America/Edmonton', '2026e', '-06:00', '2026-11-01T08:00Z'],
  ['America/Yellowknife', '2026e', '-06:00', '2026-11-01T08:00Z'],
  ['America/Inuvik', '2026e', '-06:00', '2026-11-01T08:00Z'],
  ['America/Winnipeg', '2026e', '-05:00', '2026-11-01T07:00Z'],
  ['America/Rainy_River', '2026e', '-05:00', '2026-11-01T07:00Z'],
  ['Africa/Casablanca', '2026e', '+00:00', '2026-09-20T01:00Z'],
  ['Africa/El_Aaiun', '2026e', '+00:00', '2026-09-20T01:00Z'],
  ['America/Asuncion', '2025a', '-03:00', '2024-10-15T03:00Z'],
  ['America/Havana', '2026f', '-04:00', '2026-11-01T05:00Z'],
] as const;

/** Data older than the row's, by the first data that has it. */
const OLDER: Record<string, (string | undefined)[]> = {
  '2025a': ['2024b', undefined, '', '2026', 'latest'],
  '2026e': ['2025b', '2026a', '2026d', undefined, '', '2026', 'latest'],
  '2026f': ['2025b', '2026a', '2026e', undefined, '', '2026', 'latest'],
};
const NEWER: Record<string, string[]> = {
  '2025a': ['2025a', '2025b', '2026a', '2026e', '2026f'],
  '2026e': ['2026e', '2026f', '2027a'],
  '2026f': ['2026f', '2027a'],
};

describe('presentZone', () => {
  it.each(ROWS)('%s: older data than %s reads %s from %s', (zone, knownFrom, offset, start) => {
    for (const data of OLDER[knownFrom]) {
      expect(presentZone(zone, at(start) - MINUTE, data), `${data} before`).toBe(zone);
      expect(presentZone(zone, at(start), data), `${data} start`).toBe(offset);
      expect(presentZone(zone, at(start) + MINUTE, data), `${data} after`).toBe(offset);
    }
    for (const data of NEWER[knownFrom]) {
      expect(presentZone(zone, at(start) + MINUTE, data), data).toBe(zone);
    }
  });

  it('Havana ends on 7 November 2027, the others have no end', () => {
    expect(presentZone('America/Havana', at('2027-11-07T04:59Z'), '2026e')).toBe('-04:00');
    expect(presentZone('America/Havana', at('2027-11-07T05:00Z'), '2026e')).toBe('America/Havana');
    expect(presentZone('America/Havana', at('2027-11-07T05:01Z'), '2026e')).toBe('America/Havana');
    expect(presentZone('America/Vancouver', at('2030-01-15T12:00Z'), '2026a')).toBe('-07:00');
  });

  it.each(['Europe/Berlin', 'America/Denver', 'UTC', '-07:00', '__proto__', 'constructor', 'toString', ''])(
    'a zone that is not in the table stays: "%s"',
    zone => {
      expect(presentZone(zone, at('2027-01-15T12:00Z'), '2025b')).toBe(zone);
      expect(knowsRulesOf(zone, '2025b')).toBe(true);
    }
  );
});

describe('knowsRulesOf', () => {
  it.each(ROWS.filter(([zone]) => zone !== 'America/Havana'))('%s: known from %s', (zone, knownFrom) => {
    for (const data of OLDER[knownFrom]) expect(knowsRulesOf(zone, data), String(data)).toBe(false);
    for (const data of NEWER[knownFrom]) expect(knowsRulesOf(zone, data), data).toBe(true);
  });

  it('is true for Havana with every data: past weather there keeps its split of older ranges', () => {
    for (const data of ['2025b', '2026a', '2026e', '2026f', undefined]) {
      expect(knowsRulesOf('America/Havana', data)).toBe(true);
    }
  });
});
