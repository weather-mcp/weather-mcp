import type { ProductAliases } from '../history/schema.js';
import { StoreError, readJson, replaceFile, withFileLock } from '../history/store.js';
import { ISSUES_FORMAT, ISSUES_VERSION, issuesText, readIssues } from './issues.js';
import type { Issue } from './issues.js';

/**
 * The practice file: a file of invented issues that stands in for a real tracker. Synchronous, so nothing runs
 * between the read and the write (G20). Every failure is a `StoreError`, with a fixed sentence and the path as given.
 */

const PRACTICE = 'The practice file';
export const PRACTICE_MAX_BYTES = 1024 * 1024;

/** The whole of a new practice file, on one line. */
export const EMPTY_PRACTICE = JSON.stringify({ format: ISSUES_FORMAT, fileVersion: ISSUES_VERSION, issues: [] });

export const withPracticeLock = <T>(path: string, fn: () => T): T => withFileLock(path, PRACTICE, fn);

export function readPractice(path: string, aliases: ProductAliases): readonly Issue[] {
  let parsed: unknown;
  try {
    parsed = readJson(path, PRACTICE, PRACTICE_MAX_BYTES, false);
  } catch (error) {
    if (!(error instanceof StoreError) || error.kind !== 'missing') throw error;
    throw new StoreError('missing', `${error.message} To start one, put this line in it: ${EMPTY_PRACTICE}`);
  }
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    const format: unknown = Object.getOwnPropertyDescriptor(parsed, 'format')?.value;
    if (format !== ISSUES_FORMAT) throw new StoreError('foreign', `The file ${path} is not a practice file.`);
  }
  const outcome = readIssues(parsed, aliases);
  if (!outcome.ok) throw new StoreError('damaged', `${PRACTICE} ${path} is damaged. ${outcome.problem}`);
  return outcome.value;
}

/** Call it under `withPracticeLock`. */
export function writePractice(path: string, issues: readonly Issue[], aliases: ProductAliases): void {
  const text = issuesText(issues);
  const buf = Buffer.from(text, 'utf8');
  if (buf.length > PRACTICE_MAX_BYTES) {
    throw new StoreError('too-large', `${PRACTICE} would be larger than ${PRACTICE_MAX_BYTES} bytes. ${path} is unchanged.`);
  }
  // Check the text that will be read back, so a fault here cannot replace a good file with a bad one.
  const outcome = readIssues(JSON.parse(text) as unknown, aliases);
  if (!outcome.ok) {
    throw new StoreError('write-refused', `${PRACTICE} failed its own check. ${path} is unchanged. ${outcome.problem}`);
  }
  replaceFile(path, PRACTICE, buf);
}
