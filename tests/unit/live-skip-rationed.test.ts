/**
 * `LIVE_SKIP_RATIONED` leaves out the live cases that ask a rationed source: Argentina's SMN and the
 * lightning broker (plan-small-faults-1225b D3). The second part parses the live files and
 * runs none.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';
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

/** One `it(...)` of a file: the list its `for` loop walks, if any, and the first statement of its body, as written. */
interface LiveCase { list: string | undefined; first: string | undefined }

function casesIn(text: string): LiveCase[] {
  const file = ts.createSourceFile('live.ts', text, ts.ScriptTarget.Latest, true);
  const cases: LiveCase[] = [];
  const walk = (node: ts.Node, list: string | undefined): void => {
    if (ts.isForOfStatement(node)) list = node.expression.getText();
    if (ts.isCallExpression(node) && node.expression.getText() === 'it') {
      const body = node.arguments.find(ts.isArrowFunction)?.body;
      cases.push({ list, first: body && ts.isBlock(body) ? body.statements[0]?.getText() : undefined });
    }
    ts.forEachChild(node, child => walk(child, list));
  };
  walk(file, undefined);
  return cases;
}

describe('the cases that ask a rationed source', () => {
  const live = (name: string): string => readFileSync(new URL(`../live/${name}`, import.meta.url), 'utf8');
  const calls = (text: string): number => codeOnly(text).match(/skipRationed\(ctx/g)?.length ?? 0;

  it('the two loops over the national feeds leave out Argentina, and only Argentina, first', () => {
    const text = live('national-cap-alerts.test.ts');
    const first = "if (cc === 'ar') skipRationed(ctx, 'SMN Argentina');";
    expect(casesIn(text).filter(({ list }) => list !== undefined)).toEqual([
      { list: 'FEED_CODES', first },
      { list: 'DOCUMENT_CASES', first },
    ]);
    expect(calls(text)).toBe(2);
  });

  it('the broker case asks first', () => {
    const text = live('lightning-broker-smoke.test.ts');
    expect(casesIn(text)).toEqual([{ list: undefined, first: "skipRationed(ctx, 'Blitzortung broker');" }]);
    expect(calls(text)).toBe(1);
  });
});
