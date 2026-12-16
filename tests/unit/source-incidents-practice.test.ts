/** The practice file of invented issues: its strict reader, its refusals, its write, and what an action does. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { StoreError } from '../../scripts/sources/history/store.js';
import { applyActions, digestOf, issuesText, readIssues } from '../../scripts/sources/incidents/issues.js';
import type { Issue, IssueAction } from '../../scripts/sources/incidents/issues.js';
import {
  EMPTY_PRACTICE,
  PRACTICE_MAX_BYTES,
  readPractice,
  withPracticeLock,
  writePractice,
} from '../../scripts/sources/incidents/practice.js';
import { at } from '../helpers/sourceHistories.js';

vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

const NO_ALIASES = new Map();
const SENTINEL = 'https://example.invalid/Springfield';
const id = (hours: number): string => `pegelonline@${at(hours)}`;

const ISSUE: Issue = {
  number: 2,
  state: 'open',
  textDigest: '0'.repeat(64),
  incident: id(5),
  earlier: [id(1), id(2)],
  ended: null,
  asOf: at(30),
};
const fileOf = (issues: readonly unknown[]): unknown => ({ format: 'weather-source-practice-issues', fileVersion: 1, issues });

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-practice-'));
  path = join(dir, 'practice.json');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function failure(fn: () => unknown): StoreError {
  try {
    fn();
  } catch (error) {
    if (error instanceof StoreError) return error;
    throw error;
  }
  throw new Error('It did not throw');
}

describe('readIssues', () => {
  it('reads a good file, and the file round-trips to the same bytes', () => {
    const issues = [ISSUE, { ...ISSUE, number: 7, state: 'closed', ended: 'duplicate', incident: id(9), earlier: [] }];
    const outcome = readIssues(fileOf(issues), NO_ALIASES);
    expect(outcome).toEqual({ ok: true, value: issues });
    expect(outcome.ok && readIssues(JSON.parse(issuesText(outcome.value)), NO_ALIASES)).toEqual(outcome);
  });

  it.each(Object.keys(ISSUE))('refuses hostile text in %s, and never repeats it', field => {
    for (const value of [SENTINEL, [SENTINEL], { [SENTINEL]: 1 }]) {
      const outcome = readIssues(fileOf([{ ...ISSUE, [field]: value }]), NO_ALIASES);
      expect(outcome.ok).toBe(false);
      expect(JSON.stringify(outcome)).not.toContain('example.invalid');
    }
  });

  it.each([
    ['the format', { format: SENTINEL, fileVersion: 1, issues: [] }],
    ['the version', { format: 'weather-source-practice-issues', fileVersion: SENTINEL, issues: [] }],
    ['a later version', { format: 'weather-source-practice-issues', fileVersion: 2, issues: [] }],
    ['the list', { format: 'weather-source-practice-issues', fileVersion: 1, issues: SENTINEL }],
    ['a field at the top', { ...(fileOf([]) as object), [SENTINEL]: 1 }],
    ['a field in an issue', fileOf([{ ...ISSUE, title: SENTINEL }])],
    ['__proto__ in an issue', JSON.parse(`{"format":"weather-source-practice-issues","fileVersion":1,"issues":[${JSON.stringify(ISSUE).replace('{', `{"__proto__":{"x":"${SENTINEL}"},`)}]}`)],
    ['a missing field', fileOf([{ ...ISSUE, asOf: undefined }])],
    ['a repeated number', fileOf([ISSUE, { ...ISSUE, incident: id(9), earlier: [] }])],
    ['numbers out of order', fileOf([ISSUE, { ...ISSUE, number: 1, incident: id(9), earlier: [] }])],
    ['the incident also in earlier', fileOf([{ ...ISSUE, earlier: [ISSUE.incident] }])],
    ['a repeat in earlier', fileOf([{ ...ISSUE, earlier: [id(1), id(1)] }])],
    ['number 0', fileOf([{ ...ISSUE, number: 0 }])],
    ['an unknown product in an ID', fileOf([{ ...ISSUE, incident: `nobody@${at(0)}` }])],
    ['not an object', SENTINEL],
  ])('refuses %s', (_case, value) => {
    const outcome = readIssues(value, NO_ALIASES);
    expect(outcome.ok).toBe(false);
    expect(JSON.stringify(outcome)).not.toContain('example.invalid');
  });

  it('keeps the ID of a product under its former name', () => {
    const former = { ...ISSUE, incident: `old-name@${at(0)}`, earlier: [] };
    expect(readIssues(fileOf([former]), NO_ALIASES).ok).toBe(false);
    expect(readIssues(fileOf([former]), new Map([['old-name', 'pegelonline']]))).toEqual({ ok: true, value: [former] });
  });
});

describe('the file', () => {
  it('a missing file is named, with a line that starts one', () => {
    const error = failure(() => readPractice(path, NO_ALIASES));
    expect(error.kind).toBe('missing');
    expect(error.message).toContain(path);
    expect(error.message.endsWith(EMPTY_PRACTICE)).toBe(true);
    writeFileSync(path, EMPTY_PRACTICE);
    expect(readPractice(path, NO_ALIASES)).toEqual([]);
  });

  it.each([
    ['damaged', 'x'],
    ['damaged', JSON.stringify(fileOf([{ ...ISSUE, state: SENTINEL }]))],
    ['foreign', '{"format":"weather-source-history"}'],
    ['too-large', ' '.repeat(1_048_577)],
  ])('refuses a %s file', (kind, text) => {
    writeFileSync(path, text);
    const error = failure(() => readPractice(path, NO_ALIASES));
    expect(error.kind).toBe(kind);
    expect(error.message).toContain(path);
    expect(error.message).not.toContain('example.invalid');
  });

  it('the size limit is 1 MiB', () => {
    expect(PRACTICE_MAX_BYTES).toBe(1_048_576);
    writeFileSync(path, EMPTY_PRACTICE.padEnd(1_048_576));
    expect(readPractice(path, NO_ALIASES)).toEqual([]);
  });

  it('refuses a link and a folder, for a read and for a write', () => {
    const target = join(dir, 'target.json');
    writeFileSync(target, EMPTY_PRACTICE);
    symlinkSync(target, path);
    mkdirSync(join(dir, 'folder'));
    for (const bad of [path, join(dir, 'folder')]) {
      expect(failure(() => readPractice(bad, NO_ALIASES)).kind).toBe('not-a-file');
      expect(failure(() => writePractice(bad, [ISSUE], NO_ALIASES)).kind).toBe('not-a-file');
    }
    expect(readFileSync(target, 'utf8')).toBe(EMPTY_PRACTICE);
  });

  it('a held lock refuses and stays', () => {
    writeFileSync(`${path}.lock`, '');
    const error = failure(() => withPracticeLock(path, () => 1));
    expect(error.kind).toBe('locked');
    expect(error.message).toMatch(/^The practice file is locked by /);
    expect(existsSync(`${path}.lock`)).toBe(true);
  });

  it('writes and reads back', () => {
    withPracticeLock(path, () => writePractice(path, [ISSUE], NO_ALIASES));
    expect(readPractice(path, NO_ALIASES)).toEqual([ISSUE]);
    expect(readdirSync(dir)).toEqual(['practice.json']);
  });

  it('a failed rename leaves the old bytes and no temporary file', () => {
    writeFileSync(path, EMPTY_PRACTICE);
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw new Error('library text');
    });
    const error = failure(() => writePractice(path, [ISSUE], NO_ALIASES));
    expect(error.kind).toBe('write-failed');
    expect(error.message).toBe(`The practice file ${path} could not be written. It is unchanged.`);
    expect(readFileSync(path, 'utf8')).toBe(EMPTY_PRACTICE);
    expect(readdirSync(dir)).toEqual(['practice.json']);
  });

  it('refuses to write what it could not read back', () => {
    writeFileSync(path, EMPTY_PRACTICE);
    expect(failure(() => writePractice(path, [{ ...ISSUE, number: 0 }], NO_ALIASES)).kind).toBe('write-refused');
    expect(readFileSync(path, 'utf8')).toBe(EMPTY_PRACTICE);
  });
});

describe('applyActions', () => {
  const text = { title: 'T', body: 'B\n' };
  const record = { incident: id(9), earlier: [id(5)], ended: null, asOf: at(40) };

  it('opens with the highest number plus 1, and from 1 on an empty list', () => {
    const open: IssueAction = { kind: 'open', text, record };
    expect(applyActions([], [open, open]).map(issue => issue.number)).toEqual([1, 2]);
    expect(applyActions([ISSUE], [open])).toEqual([ISSUE, { number: 3, state: 'open', textDigest: digestOf(text), ...record }]);
  });

  it.each([
    ['update', 'open', null],
    ['reopen', 'open', null],
    ['close', 'closed', 'recovered'],
  ] as const)('%s leaves the issue %s', (kind, state, ended) => {
    const issues = Object.freeze([Object.freeze({ ...ISSUE }), Object.freeze({ ...ISSUE, number: 3 })]);
    const next = applyActions(issues, [{ kind, number: 2, text, record: { ...record, ended } }]);
    expect(next).toEqual([{ number: 2, state, textDigest: digestOf(text), ...record, ended }, issues[1]]);
  });

  it('the digest is over the title and the text', () => {
    expect(digestOf(text)).toMatch(/^[0-9a-f]{64}$/);
    expect(digestOf({ ...text, title: 'U' })).not.toBe(digestOf(text));
    expect(digestOf({ ...text, body: 'C\n' })).not.toBe(digestOf(text));
  });
});
