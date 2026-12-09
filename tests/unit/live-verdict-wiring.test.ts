/**
 * Offline pin for the live suite's skip wiring (design D5). A coarse text scan of
 * `tests/live/*.test.ts`: it catches a deleted call or a reverted convention, not a misplaced one.
 *
 * 1. No `console.*` call says "skipped" / "skipping" (a log-and-pass is not a skip).
 * 2. Every live file that imports a transport classifier calls `skipUnverified(`.
 * 3. `national-cap-alerts.test.ts` has three `capDocumentSmokeVerdict(` sites, and each
 *    `verdict === 'transport'` branch calls `skipUnverified(`.
 * 4. No bare `ctx.skip(` in `tests/live/` (every skip goes through `skipUnverified`, D-a2).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { codeOnly } from '../helpers/codeOnly.js';

const LIVE_DIR = new URL('../live/', import.meta.url);

function loadLive(): Array<{ name: string; text: string }> {
  return readdirSync(LIVE_DIR)
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
    .map((name) => ({ name, text: readFileSync(new URL(name, LIVE_DIR), 'utf8') }));
}

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

/** Invariant 1: `file:line` of every console call whose span (to the first `);`) says skipped/skipping. */
export function consoleSkipViolations(name: string, text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/console\.\w+\(/g)) {
    const start = m.index ?? 0;
    const end = text.indexOf(');', start);
    const span = text.slice(start, end === -1 ? text.length : end + 2);
    if (/skipp(?:ed|ing)/i.test(span)) out.push(`${name}:${lineOf(text, start)}`);
  }
  return out;
}

const TRANSPORT_SENTINEL = 'verdict === __TRANSPORT__';

/**
 * Invariant 3 helper. The literal is swapped for a sentinel in the raw text before `codeOnly`
 * blanks string contents, so each branch is located, then its brace-matched body is read in the
 * comment-stripped text. Returns one boolean per branch: does it call `skipUnverified(`.
 */
export function transportBranchCalls(text: string): boolean[] {
  const masked = codeOnly(text.replaceAll("verdict === 'transport'", TRANSPORT_SENTINEL));
  const results: boolean[] = [];
  let from = 0;
  for (;;) {
    const at = masked.indexOf(TRANSPORT_SENTINEL, from);
    if (at === -1) break;
    from = at + TRANSPORT_SENTINEL.length;
    const open = masked.indexOf('{', from);
    if (open === -1) {
      results.push(false);
      continue;
    }
    let depth = 0;
    let close = masked.length;
    for (let i = open; i < masked.length; i++) {
      if (masked[i] === '{') depth++;
      else if (masked[i] === '}' && --depth === 0) {
        close = i;
        break;
      }
    }
    results.push(masked.slice(open, close).includes('skipUnverified('));
  }
  return results;
}

const files = loadLive();
const TRANSPORT_IMPORT = /from\s+'\.\.\/helpers\/live(?:Service|Alert)Transport\.js'/;

describe('live verdict wiring', () => {
  it('reads the live suite (non-vacuity)', () => {
    // non-vacuity: 32 live files at authoring
    expect(files.length).toBeGreaterThanOrEqual(32);
  });

  it('invariant 1: no console call in tests/live says skipped or skipping', () => {
    const violations = files.flatMap((f) => consoleSkipViolations(f.name, f.text));
    expect(violations).toEqual([]);
    // non-vacuity: console calls scanned at authoring (counted well above this floor)
    const scanned = files.reduce((n, f) => n + [...f.text.matchAll(/console\.\w+\(/g)].length, 0);
    expect(scanned).toBeGreaterThanOrEqual(100);
  });

  it('invariant 2: every file importing a transport classifier calls skipUnverified(', () => {
    const importers = files.filter((f) => TRANSPORT_IMPORT.test(f.text));
    // non-vacuity: 24 importers at authoring
    expect(importers.length).toBeGreaterThanOrEqual(24);
    const missing = importers.filter((f) => !codeOnly(f.text).includes('skipUnverified(')).map((f) => f.name);
    expect(missing).toEqual([]);
  });

  it('invariant 3: national-cap-alerts has three verdict sites, each transport branch skips', () => {
    const cap = files.find((f) => f.name === 'national-cap-alerts.test.ts');
    expect(cap).toBeDefined();
    const text = cap?.text ?? '';
    expect([...codeOnly(text).matchAll(/capDocumentSmokeVerdict\(/g)]).toHaveLength(3);
    expect(transportBranchCalls(text)).toEqual([true, true, true]);
  });

  it('invariant 4: no bare ctx.skip( in tests/live', () => {
    const bare = files.filter((f) => /\bctx\.skip\(/.test(codeOnly(f.text))).map((f) => f.name);
    expect(bare).toEqual([]);
  });

  describe('positive and negative controls', () => {
    it('catches a multi-line console.warn that says skipped', () => {
      const fixture = "console.warn(\n  'X skipped — network error:',\n  e);";
      expect(consoleSkipViolations('f.ts', fixture)).toEqual(['f.ts:1']);
    });

    it('does not flag an unrelated console.log', () => {
      expect(consoleSkipViolations('f.ts', "console.log('candidates tried');")).toEqual([]);
    });

    it('a commented-out call does not satisfy the skipUnverified check', () => {
      expect(codeOnly('// skipUnverified(ctx, "x");\n/* skipUnverified( */').includes('skipUnverified(')).toBe(false);
    });

    it('a transport branch with the call present passes, commented out fails', () => {
      const ok = "if (a) {} else if (verdict === 'transport') {\n  skipUnverified(ctx, `n ${x}`);\n}";
      const bad = "if (a) {} else if (verdict === 'transport') {\n  // skipUnverified(ctx, 'n');\n}";
      const none = "if (a) {} else if (verdict === 'transport') {\n  console.warn('y');\n}";
      expect(transportBranchCalls(ok)).toEqual([true]);
      expect(transportBranchCalls(bad)).toEqual([false]);
      expect(transportBranchCalls(none)).toEqual([false]);
      expect(transportBranchCalls("// else if (verdict === 'transport') { skipUnverified( }")).toEqual([]);
    });

    it('a bare ctx.skip( in code is seen, in a comment is not', () => {
      expect(/\bctx\.skip\(/.test(codeOnly("ctx.skip('x');"))).toBe(true);
      expect(/\bctx\.skip\(/.test(codeOnly('// ctx.skip(x)'))).toBe(false);
    });
  });
});
