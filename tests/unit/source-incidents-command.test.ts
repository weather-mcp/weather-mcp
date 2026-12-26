/** The arguments of `sources:incidents`, and `preview` in process on a scratch folder. */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  INCIDENTS_USAGE,
  parseIncidentsArguments,
  registryDeps,
  registryFacts,
  runIncidents,
} from '../../scripts/sources/incidents/command.js';
import { EMPTY_PRACTICE } from '../../scripts/sources/incidents/practice.js';
import { openIssueText } from '../../scripts/sources/incidents/render.js';
import { openIncidents } from '../../scripts/sources/incidents/facts.js';
import { SOURCE_PRODUCT_IDS } from '../../src/sources/schema.js';
import { COMMIT, at, historyOf, outage } from '../helpers/sourceHistories.js';
import type { HistoryState } from '../../scripts/sources/history/schema.js';
import type { ProbeReport } from '../../scripts/sources/probe/report.js';

const SENTINEL = 'https://example.invalid/Springfield';
const DEPS = {
  ...registryDeps(),
  readRevision: () => {
    throw new Error('preview reads no commit');
  },
};

describe('parseIncidentsArguments', () => {
  it('reads each command with its flags', () => {
    expect(parseIncidentsArguments(['preview', '--store', 's'])).toEqual({
      command: 'preview',
      store: 's',
      second: null,
      network: 'unknown',
      practice: null,
    });
    expect(
      parseIncidentsArguments(['preview', '--practice', 'p', '--network', 'shared', '--second', 'r', '--store', 's'])
    ).toEqual({ command: 'preview', store: 's', second: 'r', network: 'shared', practice: 'p' });
    expect(parseIncidentsArguments(['replay', '--store', 's', '--incident', 'i'])).toEqual({
      command: 'replay',
      store: 's',
      incident: 'i',
      network: 'unknown',
      format: 'text',
    });
    expect(
      parseIncidentsArguments(['replay', '--store', 's', '--incident', 'i', '--format', 'json', '--network', 'separate'])
    ).toMatchObject({ format: 'json', network: 'separate' });
  });

  it.each([
    ['no command', []],
    ['an unknown command', ['apply', '--store', 's']],
    ['a prototype word', ['__proto__', '--store', 's']],
    ['no store', ['preview']],
    ['no incident', ['replay', '--store', 's']],
    ['a missing value', ['preview', '--store']],
    ['an empty value', ['preview', '--store', '']],
    ['a flag as a value', ['preview', '--store', '--second', 'x']],
    ['a flag twice', ['preview', '--store', 'a', '--store', 'b']],
    ['--network without --second', ['preview', '--store', 's', '--network', 'shared']],
    ['a bad network', ['preview', '--store', 's', '--second', 'r', '--network', SENTINEL]],
    ['a bad format', ['replay', '--store', 's', '--incident', 'i', '--format', 'xml']],
    ['--practice on replay', ['replay', '--store', 's', '--incident', 'i', '--practice', 'p']],
    ['--incident on preview', ['preview', '--store', 's', '--incident', 'i']],
  ])('refuses %s, with the usage and exit 2', async (_case, argv) => {
    expect(parseIncidentsArguments(argv)).toEqual({ error: INCIDENTS_USAGE });
    expect(await runIncidents(argv, DEPS)).toEqual({ stdout: '', stderr: `${INCIDENTS_USAGE}\n`, exitCode: 2 });
  });
});

describe('registryFacts', () => {
  it('has every product, and marks the warning lists', () => {
    const facts = registryFacts();
    expect([...facts.keys()].sort()).toEqual([...SOURCE_PRODUCT_IDS].sort());
    expect([...facts].filter(([, one]) => one.indexOnly).map(([id]) => id)).toEqual([
      'smn-argentina-cap',
      'tci-emergency-alerts-cap',
      'nve-landslide',
    ]);
    expect(facts.get('pegelonline')).toMatchObject({ tool: 'get_river_conditions', indexOnly: false });
  });
});

describe('preview', () => {
  let dir: string;
  let store: string;
  let practice: string;
  let second: string;
  const save = (path: string, value: unknown): void => writeFileSync(path, JSON.stringify(value));
  const preview = (...extra: string[]): ReturnType<typeof runIncidents> =>
    runIncidents(['preview', '--store', store, ...extra], DEPS);

  const HISTORY = historyOf(outage());
  const textOf = (history: HistoryState): string => {
    const [incident] = openIncidents(history);
    if (incident === undefined) throw new Error('No incident');
    const { title, body } = openIssueText(
      incident,
      [],
      { word: 'unverified', reason: 'no-second-check' },
      registryFacts().get(incident.product) ?? { title: '', producer: '', tool: '', indexOnly: false }
    );
    return `${title}\n\n${body}`;
  };
  const REPORT: ProbeReport = {
    reportVersion: 1,
    revision: COMMIT,
    startedAt: at(25),
    elapsedMs: 900,
    results: [
      {
        product: 'pegelonline',
        probe: 'pegelonline-gauge',
        probeVersion: 1,
        scope: 'point',
        outcome: 'healthy',
        reason: 'ok',
        httpStatus: 200,
        retryAfterSeconds: null,
        requests: 1,
        elapsedMs: 80,
        checkedAt: at(25),
        sample: { asked: 3, usable: 3 },
        dataAgeMinutes: 4,
      },
    ],
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'source-incidents-'));
    store = join(dir, 'history.json');
    practice = join(dir, 'practice.json');
    second = join(dir, 'second.json');
    save(store, HISTORY);
    writeFileSync(practice, EMPTY_PRACTICE);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('prints the new issue whole, and writes nothing', async () => {
    const before = readdirSync(dir).map(name => readFileSync(join(dir, name), 'utf8'));
    expect(await preview()).toEqual({
      stdout: `## open a new issue\n\n${textOf(HISTORY)}\nNothing was sent.\n`,
      stderr: '',
      exitCode: 0,
    });
    expect(readdirSync(dir).map(name => readFileSync(join(dir, name), 'utf8'))).toEqual(before);
  });

  it('two incidents are two blocks', async () => {
    save(store, historyOf([0, 12, 24].map(hours => ({ hours, checks: { 'nea-rain': 'timeout', 'nea-wbgt': 'timeout' } }) as const)));
    const { stdout } = await preview();
    expect(stdout.match(/^## .*$/gm)).toEqual(['## open a new issue', '## open a new issue']);
    expect(stdout.match(/^Weather source problem: .*$/gm)).toEqual([
      'Weather source problem: nea-rain',
      'Weather source problem: nea-wbgt',
    ]);
  });

  it('with a practice file it applies the plan once', async () => {
    const first = await preview('--practice', practice);
    expect(first.stdout.endsWith(`\n\nApplied to ${practice}. Nothing was sent.\n`)).toBe(true);
    const bytes = readFileSync(practice, 'utf8');
    expect(JSON.parse(bytes)).toMatchObject({ issues: [{ number: 1, state: 'open', incident: `pegelonline@${at(0)}` }] });
    expect(await preview('--practice', practice)).toEqual({
      stdout: 'Nothing to change.\n\nNothing was sent.\n',
      stderr: '',
      exitCode: 0,
    });
    expect(readFileSync(practice, 'utf8')).toBe(bytes);
    expect(readdirSync(dir).sort()).toEqual(['history.json', 'practice.json']);
  });

  it('a recovery closes the practice issue', async () => {
    await preview('--practice', practice);
    const steps = [30, 36].map(hours => ({ hours, checks: { pegelonline: 'ok' } }) as const);
    save(store, historyOf([...outage(), ...steps]));
    const { stdout } = await preview('--practice', practice);
    expect(stdout).toMatch(/^## close issue 1\n/);
    expect(stdout).toContain('This incident ended as recovered');
  });

  it('asks a person to look at an issue whose incident is not in the history', async () => {
    await preview('--practice', practice);
    save(store, { ...HISTORY, series: [], transitions: [] });
    expect((await preview('--practice', practice)).stdout).toBe(
      `Nothing to change.\n\nLook at issue 1: incident pegelonline@${at(0)} is not in the history. Nothing was done to it.\n\nNothing was sent.\n`
    );
  });

  it('a second check is a line in the text, with its network', async () => {
    save(second, REPORT);
    const { stdout } = await preview('--second', second, '--network', 'shared');
    expect(stdout).toContain('Second check: **mixed**.');
    expect(stdout).toContain('Both checks used the same network');
    expect((await preview()).stdout).toContain('Second check: **unverified**.');
  });

  it('a history older than the issues is refused, exit 2', async () => {
    save(store, historyOf([...outage(), { hours: 30, checks: { pegelonline: 'timeout' } }]));
    await preview('--practice', practice);
    const bytes = readFileSync(practice, 'utf8');
    save(store, HISTORY);
    expect(await preview('--practice', practice)).toEqual({
      stdout: '',
      stderr: 'The history is older than the one that the issues were written from. Nothing was changed.\n',
      exitCode: 2,
    });
    expect(readFileSync(practice, 'utf8')).toBe(bytes);
  });

  it('a missing history or practice file is exit 3', async () => {
    expect(await preview('--practice', join(dir, 'none.json'))).toMatchObject({ stdout: '', exitCode: 3 });
    rmSync(store);
    expect(await preview()).toMatchObject({ stdout: '', exitCode: 3 });
  });

  it('a history that another command holds is exit 3, and the practice file stays', async () => {
    writeFileSync(`${store}.lock`, '');
    const outcome = await preview('--practice', practice);
    expect(outcome).toMatchObject({ stdout: '', exitCode: 3 });
    expect(outcome.stderr).toContain(`The history is locked by ${store}.lock.`);
    expect(readFileSync(practice, 'utf8')).toBe(EMPTY_PRACTICE);
    expect(readdirSync(dir).sort()).toEqual(['history.json', 'history.json.lock', 'practice.json']);
  });

  const result = REPORT.results[0] as ProbeReport['results'][number];
  const faults: readonly (readonly [string, unknown])[] = [
    ...Object.keys(REPORT).map(key => [key, { ...REPORT, [key]: SENTINEL }] as const),
    ...Object.keys(result).map(key => [`results.${key}`, { ...REPORT, results: [{ ...result, [key]: SENTINEL }] }] as const),
    ['sample.usable', { ...REPORT, results: [{ ...result, sample: { asked: 3, usable: SENTINEL } }] }],
    ['an unknown field at the top', { ...REPORT, note: SENTINEL }],
    ['an unknown field in a result', { ...REPORT, results: [{ ...result, note: SENTINEL }] }],
    ['an unknown field in a sample', { ...REPORT, results: [{ ...result, sample: { asked: 3, usable: 3, note: SENTINEL } }] }],
    ['an outcome that does not fit the reason', { ...REPORT, results: [{ ...result, outcome: 'failed' }] }],
    ['a missing field', { ...REPORT, results: [{ ...result, requests: undefined }] }],
    ['no result', { ...REPORT, results: [] }],
  ];
  it.each(faults)('hostile text or a fault in the second report is exit 2 and changes nothing: %s', async (_case, report) => {
    save(second, report);
    const outcome = await preview('--second', second, '--practice', practice);
    expect(outcome).toMatchObject({ stdout: '', exitCode: 2 });
    expect(outcome.stderr).not.toContain('example.invalid');
    expect(readFileSync(practice, 'utf8')).toBe(EMPTY_PRACTICE);
  });
});
