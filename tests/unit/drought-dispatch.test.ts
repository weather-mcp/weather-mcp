/**
 * The get_current_conditions dispatch passes the drought service to the handler
 * (diff review CDX-MAJOR-1). Without this, deleting the argument at the one
 * production call site leaves every other test green, because the handler takes
 * it as a trailing optional parameter.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const SOURCE = readFileSync(new URL('../../src/server/weatherServer.ts', import.meta.url), 'utf8');

/** The argument text of the first call to `fnName`, matched by parentheses. */
function argumentsOf(source: string, fnName: string): string {
  const open = source.indexOf(`${fnName}(`);
  if (open === -1) throw new Error(`no call to ${fnName} found`);
  let depth = 0;
  const start = open + fnName.length;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '(') depth++;
    else if (source[i] === ')') {
      depth--;
      if (depth === 0) return source.slice(start + 1, i);
    }
  }
  throw new Error(`unbalanced parentheses in the call to ${fnName}`);
}

describe('get_current_conditions dispatch wiring', () => {
  it('constructs the drought service once in the factory', () => {
    expect(SOURCE).toMatch(/const usdmService = new UsdmService\(\)/);
  });

  it('passes usdmService to handleGetCurrentConditions', () => {
    const args = argumentsOf(SOURCE, 'handleGetCurrentConditions')
      .replace(/\/\/[^\n]*/g, '')
      .split(',')
      .map((part) => part.trim());
    expect(args.length).toBeGreaterThan(3);
    expect(args).toContain('usdmService');
  });

  it('passes the drought outlook service to it, built once, as its last argument', () => {
    expect(SOURCE).toMatch(/const cpcDroughtOutlookService = new CpcDroughtOutlookService\(\)/);
    const args = argumentsOf(SOURCE, 'handleGetCurrentConditions')
      .split(',')
      .map((part) => part.trim());
    expect(args.at(-1)).toBe('cpcDroughtOutlookService');
    expect(args.filter((arg) => arg === 'cpcDroughtOutlookService')).toHaveLength(1);
  });
});
