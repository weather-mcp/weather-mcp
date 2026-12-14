import { describe, it, expect } from 'vitest';
import {
  OUTCOME_OF_REASON,
  PROBE_OUTCOMES,
  PROBE_REASONS,
  PROBE_REPORT_VERSION,
  parseCheckArguments,
  reportOutput,
} from '../../scripts/sources/probe/report.js';
import type { ProbeReport, ProbeResult } from '../../scripts/sources/probe/report.js';

const HEALTHY: ProbeResult = {
  product: 'eccc-swob',
  probe: 'eccc-swob-station',
  probeVersion: 1,
  scope: 'sample',
  outcome: 'healthy',
  reason: 'ok',
  httpStatus: 200,
  retryAfterSeconds: null,
  requests: 3,
  elapsedMs: 4210,
  checkedAt: '2026-12-14T10:00:00.000Z',
  sample: { asked: 3, usable: 2 },
  dataAgeMinutes: 8,
};

const FAILED: ProbeResult = {
  ...HEALTHY,
  product: 'pegelonline',
  probe: 'pegelonline-gauge',
  scope: 'point',
  outcome: 'failed',
  reason: 'server-error',
  httpStatus: 500,
  requests: 1,
  sample: null,
  dataAgeMinutes: null,
};

const QUIET: ProbeResult = {
  ...FAILED,
  product: 'tci-emergency-alerts-cap',
  probe: 'national-cap-index',
  scope: 'index-only',
  outcome: 'healthy',
  reason: 'quiet-index',
  httpStatus: 200,
};

const reportOf = (...results: ProbeResult[]): ProbeReport => ({
  reportVersion: 1,
  revision: '0123456789abcdef0123456789abcdef01234567',
  startedAt: '2026-12-14T10:00:00.000Z',
  elapsedMs: 12_340,
  results,
});

const textOf = (...results: ProbeResult[]): string => reportOutput(reportOf(...results), 'text').text;

describe('closed lists', () => {
  it('gives every reason an outcome, and every outcome a reason', () => {
    expect(Object.keys(OUTCOME_OF_REASON).sort()).toEqual([...PROBE_REASONS].sort());
    expect(new Set(Object.values(OUTCOME_OF_REASON))).toEqual(new Set(PROBE_OUTCOMES));
  });

  it('puts each reason under its outcome', () => {
    const reasonsOf = (outcome: string): string[] =>
      PROBE_REASONS.filter(reason => OUTCOME_OF_REASON[reason] === outcome);
    expect(reasonsOf('healthy')).toEqual(['ok', 'quiet-index']);
    expect(reasonsOf('degraded')).toEqual(['partial-answer']);
    expect(reasonsOf('rate-limited')).toEqual(['rate-limited']);
    expect(reasonsOf('unverified')).toEqual(['no-host-answered', 'host-rate-limited', 'run-limit']);
    expect(reasonsOf('failed')).toHaveLength(11);
  });

  it('is report version 1', () => {
    expect(PROBE_REPORT_VERSION).toBe(1);
  });
});

describe('parseCheckArguments', () => {
  it.each([
    [[], [], 'text'],
    [['--product', 'nea-rain'], ['nea-rain'], 'text'],
    [['--product', 'nea-rain', '--product', 'eccc-swob'], ['nea-rain', 'eccc-swob'], 'text'],
    [['--product', 'nea-rain', '--product', 'nea-rain'], ['nea-rain', 'nea-rain'], 'text'],
    [['--format', 'text'], [], 'text'],
    [['--format', 'json'], [], 'json'],
    [['--format', 'json', '--product', 'nea-rain'], ['nea-rain'], 'json'],
    [['--product', 'nea-rain', '--format', 'json'], ['nea-rain'], 'json'],
  ])('reads %j', (argv, products, format) => {
    expect(parseCheckArguments(argv)).toEqual({ products, format });
  });

  it.each([
    [['--product']],
    [['--product', '']],
    [['--product', '--format']],
    [['--product', '--format', 'json']],
    [['--product', 'nea-rain', '--format']],
    [['--format', 'xml']],
    [['--format', 'JSON']],
    [['--product=nea-rain']],
    [['--unknown', 'nea-rain']],
    [['nea-rain']],
    [['--help']],
  ])('refuses %j with the usage text', argv => {
    expect(parseCheckArguments(argv)).toEqual({
      error: 'Usage: npm run --silent sources:check -- [--product ID]... [--format text|json]',
    });
  });
});

describe('reportOutput', () => {
  it('prints a healthy report whole, and exits 0', () => {
    expect(reportOutput(reportOf(HEALTHY, QUIET), 'text')).toEqual({
      text: [
        'Weather source check',
        'Started 2026-12-14T10:00:00.000Z, took 12.3 s, git commit 0123456789abcdef0123456789abcdef01234567',
        '',
        'healthy  eccc-swob                 ok, HTTP 200, 3 requests, data 8 minutes old, 2 of 3 places usable',
        'healthy  tci-emergency-alerts-cap  quiet-index, HTTP 200, 1 request, index only, no warning opened',
        '  The warning list answered and is empty.',
        '',
        'Healthy: 2 of 2',
        '',
      ].join('\n'),
      exitCode: 0,
    });
  });

  it('prints a report with a failure whole, and exits 1', () => {
    expect(reportOutput(reportOf(HEALTHY, FAILED), 'text')).toEqual({
      text: [
        'Weather source check',
        'Started 2026-12-14T10:00:00.000Z, took 12.3 s, git commit 0123456789abcdef0123456789abcdef01234567',
        '',
        'healthy  eccc-swob    ok, HTTP 200, 3 requests, data 8 minutes old, 2 of 3 places usable',
        'failed   pegelonline  server-error, HTTP 500, 1 request',
        '  The source reported a fault of its own.',
        '  To check it again: npm run sources:check -- --product pegelonline',
        '',
        'Healthy: 1 of 2',
        '',
      ].join('\n'),
      exitCode: 1,
    });
  });

  it('puts the retry delay before the repeat command', () => {
    const limited: ProbeResult = { ...FAILED, outcome: 'rate-limited', reason: 'rate-limited', httpStatus: 429 };
    expect(textOf({ ...limited, retryAfterSeconds: 7 })).toContain(
      '  Wait at least 7 seconds. To check it again: npm run sources:check -- --product pegelonline\n'
    );
    expect(textOf({ ...limited, retryAfterSeconds: 1 })).toContain('  Wait at least 1 second. To check');
    expect(textOf(limited)).not.toContain('Wait');
  });

  it('explains every reason but ok, and gives a repeat command for every result that is not healthy', () => {
    for (const reason of PROBE_REASONS) {
      const outcome = OUTCOME_OF_REASON[reason];
      const lines = textOf({ ...FAILED, outcome, reason }).split('\n').slice(3, -3);
      expect(lines).toHaveLength(reason === 'ok' ? 1 : outcome === 'healthy' ? 2 : 3);
      expect(lines[0]).toContain(reason);
      expect(lines.at(-1)?.includes('--product pegelonline')).toBe(outcome !== 'healthy');
    }
  });

  it('says so when there is no status and no known commit', () => {
    const { text } = reportOutput(
      { ...reportOf({ ...FAILED, reason: 'timeout', httpStatus: null }), revision: null },
      'text'
    );
    expect(text).toContain('timeout, no HTTP status, 1 request\n');
    expect(text).toContain('git commit not known\n');
  });

  it('prints the report itself as JSON, with the same exit codes', () => {
    const good = reportOutput(reportOf(HEALTHY), 'json');
    expect(JSON.parse(good.text)).toEqual(reportOf(HEALTHY));
    expect(good.text.endsWith('}\n')).toBe(true);
    expect(good.exitCode).toBe(0);
    expect(reportOutput(reportOf(HEALTHY, FAILED), 'json').exitCode).toBe(1);
  });

  it.each(PROBE_OUTCOMES.map(outcome => [outcome, outcome === 'healthy' ? 0 : 1]))('exits for %s with %i', (outcome, code) => {
    const result = { ...FAILED, outcome } as ProbeResult;
    expect(reportOutput(reportOf(HEALTHY, result), 'text').exitCode).toBe(code);
  });

  it('exits 1 when nothing was checked', () => {
    expect(reportOutput(reportOf(), 'text')).toMatchObject({ exitCode: 1 });
  });
});
