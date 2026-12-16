import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRevision } from '../../scripts/sources/probe/revision.js';

describe('readRevision', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'source-revision-'));
  });
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('gives the commit of this checkout', () => {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    expect(readRevision()).toBe(head);
  });

  it('gives null for a folder with no .git, also inside another checkout', () => {
    expect(readRevision(folder)).toBeNull();
    expect(readRevision(join(process.cwd(), 'tests'))).toBeNull();
  });

  it('gives null when git finds no commit', () => {
    writeFileSync(join(folder, '.git'), 'not a repository');
    expect(readRevision(folder)).toBeNull();
    const empty = join(folder, 'empty');
    mkdirSync(empty);
    execFileSync('git', ['init', '-q', empty]);
    expect(readRevision(empty)).toBeNull();
  });
});
