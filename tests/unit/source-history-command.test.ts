/**
 * The arguments of `sources:history`, and the commands in process on a scratch folder and a fixed clock.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { emptyState } from '../../scripts/sources/history/schema.js';
import type { HistoryState } from '../../scripts/sources/history/schema.js';
import {
  HISTORY_USAGE,
  parseHistoryArguments,
  newestRunMs,
  registryEnvironment,
  runHistory,
} from '../../scripts/sources/history/command.js';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const hoursAgo = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();

describe('parseHistoryArguments', () => {
  it('reads each command with its flags', () => {
    expect(parseHistoryArguments(['init', '--store', 's.json'])).toEqual({ command: 'init', store: 's.json' });
    expect(
      parseHistoryArguments(['record', '--runner', 'ci', '--store', 's', '--report', 'r', '--run-id', 'a-1']),
    ).toEqual({ command: 'record', store: 's', report: 'r', runner: 'ci', runId: 'a-1' });
    expect(parseHistoryArguments(['record', '--store', 's', '--report', 'r', '--runner', 'ci'])).toMatchObject({
      runId: null,
    });
    expect(parseHistoryArguments(['report', '--store', 's'])).toEqual({
      command: 'report',
      store: 's',
      format: 'text',
    });
    expect(parseHistoryArguments(['report', '--store', 's', '--format', 'json'])).toMatchObject({ format: 'json' });
    expect(parseHistoryArguments(['restore', '--store', 's', '--from', 'c', '--replace'])).toEqual({
      command: 'restore',
      store: 's',
      from: 'c',
      replace: true,
    });
    expect(parseHistoryArguments(['restore', '--from', 'c', '--store', 's'])).toMatchObject({ replace: false });
  });

  it.each([
    ['no command', []],
    ['an unknown command', ['frobnicate']],
    ['a prototype word as the command', ['__proto__', '--store', 's']],
    ['a missing value', ['init', '--store']],
    ['an empty value', ['init', '--store', '']],
    ['a flag as a value', ['init', '--store', '--report']],
    ['a flag twice', ['init', '--store', 'a', '--store', 'b']],
    ['--replace twice', ['restore', '--store', 's', '--from', 'c', '--replace', '--replace']],
    ['an unknown flag', ['init', '--store', 's', '--runner', 'x']],
    ['--replace on record', ['record', '--store', 's', '--report', 'r', '--runner', 'x', '--replace']],
    ['--replace with a value', ['restore', '--store', 's', '--from', 'c', '--replace', 'yes']],
    ['--format on init', ['init', '--store', 's', '--format', 'json']],
    ['a bad format', ['report', '--store', 's', '--format', 'xml']],
    ['init with no --store', ['init']],
    ['record with no --store', ['record', '--report', 'r', '--runner', 'x']],
    ['record with no --report', ['record', '--store', 's', '--runner', 'x']],
    ['record with no --runner', ['record', '--store', 's', '--report', 'r']],
    ['report with no --store', ['report']],
    ['restore with no --store', ['restore', '--from', 'c']],
    ['restore with no --from', ['restore', '--store', 's']],
  ])('refuses %s with the usage text', (_name, argv) => {
    expect(parseHistoryArguments(argv)).toEqual({ error: HISTORY_USAGE });
  });
});

describe('registryEnvironment', () => {
  it('holds the eleven probed products with a host, and the four warning products', () => {
    const env = registryEnvironment(NOW);
    expect(env.nowMs).toBe(NOW);
    expect(env.products.size).toBe(11);
    expect([...env.products.values()].every(facts => facts.host.length > 0)).toBe(true);
    expect([...env.products.values()].filter(facts => facts.isWarning)).toHaveLength(4);
    expect(env.products.get('open-meteo-forecast')?.host).toBe('api.open-meteo.com');
  });
});

describe('runHistory', () => {
  let dir: string;
  let store: string;
  const env = registryEnvironment(NOW);
  const run = (...argv: string[]) => runHistory(argv, env);

  const writeReport = (name: string, startedAt: string, product = 'open-meteo-forecast'): string => {
    const path = join(dir, name);
    writeFileSync(
      path,
      JSON.stringify({
        reportVersion: 1,
        revision: null,
        startedAt,
        elapsedMs: 100,
        results: [
          {
            product,
            probe: 'open-meteo-forecast',
            probeVersion: 1,
            scope: 'point',
            outcome: 'healthy',
            reason: 'ok',
            elapsedMs: 5,
            checkedAt: startedAt,
          },
        ],
      }),
    );
    return path;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'source-history-cmd-'));
    store = join(dir, 'history.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('makes a store, and refuses to make it twice', () => {
    expect(run('init', '--store', store)).toMatchObject({ exitCode: 0, stderr: '' });
    const bytes = readFileSync(store, 'utf8');
    expect(JSON.parse(bytes)).toMatchObject({ createdAt: new Date(NOW).toISOString(), runs: [] });
    const again = run('init', '--store', store);
    expect(again.exitCode).toBe(2);
    expect(again.stdout).toBe('');
    expect(readFileSync(store, 'utf8')).toBe(bytes);
    expect(readdirSync(dir)).toEqual(['history.json']);
  });

  it('records a report, then says that the same one is known', () => {
    run('init', '--store', store);
    const report = writeReport('r.json', hoursAgo(2));
    const args = ['record', '--store', store, '--report', report, '--runner', 'ci', '--run-id', 'run-1'];
    expect(run(...args)).toEqual({ stdout: 'No change.\n', stderr: '', exitCode: 0 });
    const bytes = readFileSync(store, 'utf8');
    expect(run(...args)).toEqual({
      stdout: 'Run ID run-1 is already recorded. Nothing changed.\n',
      stderr: '',
      exitCode: 0,
    });
    expect(readFileSync(store, 'utf8')).toBe(bytes);
  });

  it.each([
    ['older', 'run-2', 5, 'The report started before the newest run'],
    ['same-start', 'run-2', 2, 'at the same time as the newest run'],
    ['future', 'run-2', -1, 'more than 5 minutes after the clock'],
    ['bad-run-name', 'a b', 1, 'The run ID or the runner is not'],
  ])('refuses a report that is %s with exit 2 and no write', (_reason, id, hours, sentence) => {
    run('init', '--store', store);
    run(
      'record',
      '--store',
      store,
      '--report',
      writeReport('a.json', hoursAgo(2)),
      '--runner',
      'ci',
      '--run-id',
      'run-1',
    );
    const bytes = readFileSync(store, 'utf8');
    const result = run(
      'record',
      '--store',
      store,
      '--report',
      writeReport('b.json', hoursAgo(hours)),
      '--runner',
      'ci',
      '--run-id',
      id,
    );
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(sentence);
    expect(readFileSync(store, 'utf8')).toBe(bytes);
  });

  it('refuses a product that the checkout does not check, and a missing or damaged report, with exit 2', () => {
    run('init', '--store', store);
    const bytes = readFileSync(store, 'utf8');
    const trimmed = registryEnvironment(NOW);
    const without = {
      ...trimmed,
      products: new Map([...trimmed.products].filter(([id]) => id !== 'open-meteo-forecast')),
    };
    const report = writeReport('a.json', hoursAgo(2));
    const args = ['record', '--store', store, '--report', report, '--runner', 'ci'];
    expect(runHistory(args, without)).toMatchObject({
      exitCode: 2,
      stderr: expect.stringContaining('not check') as string,
    });
    expect(run('record', '--store', store, '--report', join(dir, 'none.json'), '--runner', 'ci').exitCode).toBe(2);
    writeFileSync(join(dir, 'bad.json'), '{');
    expect(run('record', '--store', store, '--report', join(dir, 'bad.json'), '--runner', 'ci').exitCode).toBe(2);
    expect(readFileSync(store, 'utf8')).toBe(bytes);
  });

  it('gives exit 2 for a report that is too large or is a folder, and changes nothing', () => {
    run('init', '--store', store);
    const bytes = readFileSync(store, 'utf8');
    const over = join(dir, 'over.json');
    writeFileSync(over, ' '.repeat(1_048_577));
    for (const report of [over, dir]) {
      const result = run('record', '--store', store, '--report', report, '--runner', 'ci');
      expect(result).toMatchObject({ exitCode: 2, stdout: '' });
      expect(result.stderr).toContain(report);
    }
    expect(readFileSync(store, 'utf8')).toBe(bytes);
  });

  it('gives exit 3 for a missing store, and does not make one', () => {
    const report = writeReport('a.json', hoursAgo(2));
    expect(run('record', '--store', store, '--report', report, '--runner', 'ci').exitCode).toBe(3);
    expect(run('report', '--store', store).exitCode).toBe(3);
    expect(readdirSync(dir)).toEqual(['a.json']);
  });

  it('prints the view in both formats', () => {
    run('init', '--store', store);
    expect(run('report', '--store', store).stdout).toContain('#');
    expect(JSON.parse(run('report', '--store', store, '--format', 'json').stdout)).toMatchObject({ viewVersion: 1 });
  });

  it('restores over a missing store, and refuses a damaged copy before it looks at the store', () => {
    run('init', '--store', store);
    const copy = join(dir, 'copy.json');
    writeFileSync(copy, readFileSync(store));
    rmSync(store);
    expect(run('restore', '--store', store, '--from', copy)).toMatchObject({ exitCode: 0 });
    expect(readFileSync(store, 'utf8')).toBe(readFileSync(copy, 'utf8'));
    writeFileSync(copy, '{');
    const bytes = readFileSync(store, 'utf8');
    for (const extra of [[], ['--replace']]) {
      expect(run('restore', '--store', store, '--from', copy, ...extra).exitCode).toBe(3);
    }
    expect(readFileSync(store, 'utf8')).toBe(bytes);
  });
});

describe('newestRunMs', () => {
  const stateOf = (starts: string[]): HistoryState => ({
    ...emptyState('1960-01-01T00:00:00.000Z'),
    runs: starts.map((startedAt, index) => ({
      id: `r${index}`,
      runner: 'ci',
      revision: null,
      startedAt,
      elapsedMs: 1,
      diagnosis: null,
    })),
  });

  it('ranks a history with no run below one whose newest run is before 1970', () => {
    const empty = newestRunMs(stateOf([]));
    const old = newestRunMs(stateOf(['1969-12-31T23:59:59.999Z']));
    expect(old).toBe(-1);
    expect(empty < old).toBe(true);
    expect(newestRunMs(stateOf(['1960-01-01T00:00:00.000Z']))).toBeGreaterThan(empty);
  });
});
