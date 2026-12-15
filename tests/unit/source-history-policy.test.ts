import { describe, it, expect } from 'vitest';
import {
  MAX_FUTURE_MS,
  POLICY_OVERRIDES,
  SILENCE_MS,
  WIDESPREAD_MIN_HOSTS,
  meaningOf,
  thresholdsFor,
} from '../../scripts/sources/history/policy.js';
import { PROBE_REASONS } from '../../scripts/sources/probe/report.js';

// Written out, so a reason that moves or goes missing is seen here.
const MEANINGS = [
  ['ok', 'healthy'],
  ['quiet-index', 'healthy'],
  ['timeout', 'unreachable'],
  ['connection-failed', 'unreachable'],
  ['server-error', 'unreachable'],
  ['http-refused', 'refused'],
  ['redirected', 'refused'],
  ['unexpected-host', 'refused'],
  ['unusable-body', 'contract'],
  ['too-large', 'contract'],
  ['no-usable-reading', 'no-data'],
  ['stale-data', 'no-data'],
  ['partial-answer', 'partial'],
  ['internal-error', 'check-fault'],
  ['rate-limited', 'no-evidence'],
  ['no-host-answered', 'no-evidence'],
  ['host-rate-limited', 'no-evidence'],
  ['run-limit', 'no-evidence'],
] as const;

const ORDINARY = {
  open: { checks: 3, spanMs: 86400000 },
  openContract: { checks: 2, spanMs: 3600000 },
  healthyChecksToEnd: 2,
  relapseMs: 604800000,
};

describe('meaningOf', () => {
  it.each(MEANINGS)('reads %s as %s', (reason, meaning) => {
    expect(meaningOf(reason)).toBe(meaning);
  });

  it('covers every reason of a probe', () => {
    expect(MEANINGS.map(([reason]) => reason).sort()).toEqual([...PROBE_REASONS].sort());
  });
});

describe('thresholdsFor', () => {
  it('opens an ordinary product after 3 checks over 24 hours, and a contract break after 2 over 1 hour', () => {
    expect(thresholdsFor('eccc-swob', false)).toEqual(ORDINARY);
  });

  it('opens a warning product after 2 checks over 1 hour', () => {
    expect(thresholdsFor('smn-argentina-cap', true)).toEqual({ ...ORDINARY, open: { checks: 2, spanMs: 3600000 } });
  });

  it('applies an override to its own product, and only to the numbers that it names', () => {
    const overrides = { 'nea-rain': { open: { checks: 5, spanMs: 7200000 } } };
    expect(thresholdsFor('nea-rain', false, overrides)).toEqual({ ...ORDINARY, open: { checks: 5, spanMs: 7200000 } });
    expect(thresholdsFor('nea-wbgt', false, overrides)).toEqual(ORDINARY);
  });

  it('has no override yet', () => {
    expect(POLICY_OVERRIDES).toEqual({});
  });
});

describe('the limits that are the same for every product', () => {
  it('keeps the settled numbers', () => {
    expect(SILENCE_MS).toBe(129600000);
    expect(WIDESPREAD_MIN_HOSTS).toBe(3);
    expect(MAX_FUTURE_MS).toBe(300000);
  });
});
