import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { codeOnly } from '../helpers/codeOnly.js';

// Tripwire: a service joins a shared in-flight pull only through `sharedPull(this.<map>, ...)`
// (src/utils/sharedPull.ts). A hand-written `this.<map>.get(key)` join carries the budget of
// whichever tool call started the pull, which is the defect the helper exists to remove.
// The scan reads every service through codeOnly, so a commented-out or string-only join never counts.

interface Violation {
  line: number;
  snippet: string;
}

interface FileScan {
  maps: string[];
  calls: number;
  violations: Violation[];
}

/** A class field initialised as `new Map<string, Promise<...`: the single-flight map shape. */
const MAP_DECL = /([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=\s*new\s+Map\s*<\s*string\s*,\s*Promise\s*</g;

/** A `sharedPull(` call whose first argument is a `this.` member. */
const SHARED_PULL_THIS_CALL = /\bsharedPull\s*\(\s*this\./g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * `codeOnly`, with the newlines of block comments kept so a reported line is the real line. Block
 * comments are blanked here, string- and line-comment-aware (a comment opener inside a string is
 * not one).
 */
function code(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? source.length : end;
      out += source.slice(i, stop);
      i = stop;
    } else if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      const stop = close === -1 ? source.length : close + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < source.length && source[j] !== ch) {
        j += source[j] === '\\' ? 2 : 1;
      }
      out += source.slice(i, j + 1);
      i = j + 1;
    } else {
      out += ch;
      i++;
    }
  }
  return codeOnly(out);
}

/** The maps `source` declares, the `sharedPull(this.` call count, and every non-helper use of a map. */
function scanFile(source: string): FileScan {
  const text = code(source);
  const maps = [...new Set([...text.matchAll(MAP_DECL)].map(match => match[1]))];
  const violations: Violation[] = [];
  for (const name of maps) {
    const use = new RegExp(`this\\s*\\.\\s*${escapeRegExp(name)}\\b(?:\\s*\\.\\s*\\w+\\s*\\()?`, 'g');
    for (const match of text.matchAll(use)) {
      const at = match.index ?? 0;
      if (/\bsharedPull\s*\(\s*$/.test(text.slice(0, at))) {
        continue;
      }
      violations.push({ line: text.slice(0, at).split('\n').length, snippet: match[0].replace(/\s+/g, '') });
    }
  }
  return { maps, calls: [...text.matchAll(SHARED_PULL_THIS_CALL)].length, violations };
}

/**
 * Reads of a map that stay on purpose, each matched by file and exact snippet. An entry that
 * matches nothing, or more than once, fails the test.
 */
const ALLOWLIST: { file: string; snippet: string; reason: string }[] = [
  {
    file: 'openmeteo.ts',
    snippet: 'this.normalsTableInFlight.has(',
    // Keeps the "Joining in-flight climate normals table pull" info log byte-identical.
    reason: 'join log line',
  },
  {
    file: 'nationalCap.ts',
    snippet: 'this.inFlight.has(',
    // Keeps the "Joining in-flight national CAP refresh" info log byte-identical.
    reason: 'join log line',
  },
];

function listTs(dir: URL): URL[] {
  const found: URL[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      found.push(...listTs(new URL(`${entry.name}/`, dir)));
    } else if (entry.name.endsWith('.ts')) {
      found.push(new URL(entry.name, dir));
    }
  }
  return found;
}

describe('shared pull wiring', () => {
  const servicesRoot = new URL('../../src/services/', import.meta.url);
  const scans = listTs(servicesRoot).map(file => {
    const rel = file.href.slice(servicesRoot.href.length);
    return { rel, scan: scanFile(readFileSync(file, 'utf-8')) };
  });

  it('every join of a single-flight map goes through sharedPull', () => {
    const used = new Map<number, number>();
    const violations: string[] = [];
    for (const { rel, scan } of scans) {
      for (const violation of scan.violations) {
        const index = ALLOWLIST.findIndex(entry => entry.file === rel && entry.snippet === violation.snippet);
        if (index !== -1) {
          used.set(index, (used.get(index) ?? 0) + 1);
          continue;
        }
        violations.push(`src/services/${rel}:${violation.line}  ${violation.snippet}`);
      }
    }
    expect(violations).toEqual([]);
    // Every allowlist entry matches exactly one site: a stale or ambiguous entry fails.
    ALLOWLIST.forEach((entry, index) => {
      expect(used.get(index) ?? 0, `${entry.file} ${entry.snippet}`).toBe(1);
    });
  });

  it('the scan found the maps and call sites the tree had when this was written', () => {
    const maps = scans.reduce((sum, { scan }) => sum + scan.maps.length, 0);
    const calls = scans.reduce((sum, { scan }) => sum + scan.calls, 0);
    // Non-vacuity: 21 single-flight maps, 23 sharedPull(this.<map>, ...) call sites.
    expect(maps).toBeGreaterThanOrEqual(21);
    expect(calls).toBeGreaterThanOrEqual(23);
  });

  describe('positive controls', () => {
    const declared = 'class S {\n  private inFlight = new Map<string, Promise<unknown>>();\n';

    it('a hand-written join is caught with its line', () => {
      const scan = scanFile(`${declared}  go(k: string) {\n    const p = this.inFlight.get(k);\n  }\n}`);
      expect(scan.maps).toEqual(['inFlight']);
      expect(scan.violations).toEqual([{ line: 4, snippet: 'this.inFlight.get(' }]);
    });

    it('a bare reference and a set or delete are caught', () => {
      const scan = scanFile(`${declared}  go(k: string) {\n    this.inFlight.set(k, p);\n    other(this.inFlight);\n    this.inFlight.delete(k);\n  }\n}`);
      expect(scan.violations.map(v => v.snippet)).toEqual(['this.inFlight.set(', 'this.inFlight', 'this.inFlight.delete(']);
    });

    it('a commented-out or string-only join is not counted', () => {
      const scan = scanFile(
        `${declared}  go(k: string) {\n    // const p = this.inFlight.get(k);\n    /* this.inFlight.get(k)\n    */\n    log('this.inFlight.get(k)');\n  }\n}`
      );
      expect(scan.violations).toEqual([]);
    });

    it('line numbers survive a multi-line block comment', () => {
      const scan = scanFile(`${declared}  /**\n   * a\n   * b\n   */\n  go(k: string) {\n    this.inFlight.get(k);\n  }\n}`);
      expect(scan.violations).toEqual([{ line: 8, snippet: 'this.inFlight.get(' }]);
    });

    it('sharedPull(this.<map>, ...) passes, on one line or spread over lines', () => {
      const oneLine = scanFile(`${declared}  go(k: string) {\n    return sharedPull(this.inFlight, k, start, spent);\n  }\n}`);
      const spread = scanFile(`${declared}  go(k: string) {\n    return sharedPull(\n      this.inFlight,\n      k,\n      start,\n      spent\n    );\n  }\n}`);
      expect(oneLine.violations).toEqual([]);
      expect(oneLine.calls).toBe(1);
      expect(spread.violations).toEqual([]);
      expect(spread.calls).toBe(1);
    });

    it('a map declared across extra whitespace, or readonly, is still found', () => {
      const scan = scanFile(
        'class S {\n  private readonly reverseInFlight =   new   Map <  string ,\n    Promise <string | null>>();\n  go() { this.reverseInFlight.get(k); }\n}'
      );
      expect(scan.maps).toEqual(['reverseInFlight']);
      expect(scan.violations).toHaveLength(1);
    });

    it('a block-comment opener inside a string does not hide the code after it', () => {
      const scan = scanFile(`${declared}  h = { a: 'x, */*;q=0.5' };\n  go(k: string) {\n    this.inFlight.get(k);\n  }\n}`);
      expect(scan.violations).toEqual([{ line: 5, snippet: 'this.inFlight.get(' }]);
    });

    it('a Map that does not hold promises is not a single-flight map', () => {
      const scan = scanFile('class S {\n  private cache = new Map<string, number>();\n  go() { this.cache.get(k); }\n}');
      expect(scan.maps).toEqual([]);
      expect(scan.violations).toEqual([]);
    });
  });
});
