import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { codeOnly } from '../helpers/codeOnly.js';

// Tripwire (plan-archive-disk-cache T4): only the two entries build the archive table store
// and attach it, and each does so only when caching and the disk cache are both enabled.

const SRC = new URL('../../src/', import.meta.url);

function tsFiles(dir: URL, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      out.push(...tsFiles(new URL(`${entry.name}/`, dir), `${rel}${entry.name}/`));
    } else if (entry.name.endsWith('.ts')) {
      out.push(`${rel}${entry.name}`);
    }
  }
  return out.sort();
}

const FILES = tsFiles(SRC).map((f) => ({
  file: f,
  code: codeOnly(readFileSync(new URL(f, SRC), 'utf8')),
}));

function count(code: string, needle: string): number {
  return code.split(needle).length - 1;
}

function sitesOf(needle: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { file, code } of FILES) {
    const n = count(code, needle);
    if (n > 0) out[file] = n;
  }
  return out;
}

describe('archive table store wiring', () => {
  it('scans a non-trivial set of files (control)', () => {
    expect(FILES.length).toBeGreaterThan(50);
  });

  it('defaultArchiveTableDir( occurs once per entry plus its definition', () => {
    expect(sitesOf('defaultArchiveTableDir(')).toEqual({
      'http.ts': 1,
      'index.ts': 1,
      'services/archiveTableStore.ts': 1,
    });
    const def = FILES.find((f) => f.file === 'services/archiveTableStore.ts');
    expect(def && count(def.code, 'export function defaultArchiveTableDir(')).toBe(1);
  });

  it('attachArchiveTableStore( is called in exactly the two entries, plus its definition', () => {
    expect(sitesOf('attachArchiveTableStore(')).toEqual({
      'http.ts': 1,
      'index.ts': 1,
      'server/weatherServer.ts': 1,
    });
    const def = FILES.find((f) => f.file === 'server/weatherServer.ts');
    expect(def && count(def.code, 'export function attachArchiveTableStore(')).toBe(1);
  });

  it.each(['index.ts', 'http.ts'])('%s attaches only inside a condition on enabled and diskEnabled', (name) => {
    const code = FILES.find((f) => f.file === name)?.code ?? '';
    const at = code.indexOf('attachArchiveTableStore(');
    expect(at).toBeGreaterThan(-1);
    const stmtStart = Math.max(code.lastIndexOf(';', at), code.lastIndexOf('}', at), code.lastIndexOf('{', at));
    const guard = code.slice(stmtStart + 1, at);
    expect(guard).toMatch(/\bif\s*\(/);
    expect(guard).toContain('CacheConfig.enabled');
    expect(guard).toContain('CacheConfig.diskEnabled');
  });
});
