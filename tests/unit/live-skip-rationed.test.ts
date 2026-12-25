/**
 * `LIVE_SKIP_RATIONED` leaves out the live cases that ask a rationed source: Argentina's SMN and the
 * lightning broker (plan-small-faults-1225b D3). The second part reads the live files as text.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, afterEach, type TestContext } from 'vitest';
import { codeOnly } from '../helpers/codeOnly.js';
import { skipRationed } from '../helpers/liveSkip.js';

afterEach(() => vi.unstubAllEnvs());

/** The notes of the skips that one call made. `ctx.skip` ends a case by throwing. */
function notesWith(value: string | undefined): string[] {
  vi.stubEnv('LIVE_SKIP_RATIONED', value);
  const notes: string[] = [];
  const skip = (note: string): never => {
    notes.push(note);
    throw new Error('skipped');
  };
  try {
    skipRationed({ task: {}, skip } as unknown as TestContext, 'Some Source');
  } catch (error) {
    if ((error as Error).message !== 'skipped') throw error;
  }
  return notes;
}

describe('skipRationed', () => {
  it.each(['true', '1', ' TRUE '])('%j skips, and the note names the source and the switch', value => {
    expect(notesWith(value)).toEqual(['Some Source: left out by LIVE_SKIP_RATIONED']);
  });

  it.each(['false', '0', undefined])('%j does not', value => {
    expect(notesWith(value)).toEqual([]);
  });

  it.each(['banana', '', 'yes'])('%j fails the case', value => {
    expect(() => notesWith(value)).toThrow('LIVE_SKIP_RATIONED must be true, false, 1 or 0');
  });
});

describe('the cases that ask a rationed source', () => {
  const code = (name: string): string => codeOnly(readFileSync(new URL(`../live/${name}`, import.meta.url), 'utf8'));

  /** The first statement of each case. `codeOnly` blanks the text of strings. */
  const firstStatements = (text: string): string[] =>
    [...text.matchAll(/async \(ctx\) => \{\s*([^;]*;)/g)].map(match => match[1].trim());

  it('the two loops over the national feeds ask first', () => {
    const text = code('national-cap-alerts.test.ts');
    const inLoop = text.match(/^ {4}it\(/gm);
    expect(inLoop).toHaveLength(2);
    expect(firstStatements(text).filter(line => line === "if (cc === '') skipRationed(ctx, '');")).toHaveLength(2);
    expect(text.match(/skipRationed\(ctx/g)).toHaveLength(2);
  });

  it('the broker case asks first', () => {
    const text = code('lightning-broker-smoke.test.ts');
    expect(text.match(/^ *it\(/gm)).toHaveLength(1);
    expect(firstStatements(text)).toEqual(["skipRationed(ctx, '');"]);
  });
});
