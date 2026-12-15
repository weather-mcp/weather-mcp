import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BLOCKER = pathToFileURL(join(ROOT, 'tests/helpers/blockNetwork.mjs')).href;
// The resolved loader, not a bare `--import tsx`: a bare name resolves from the child's folder, and
// two rows here start the child in another one. G264: `node --import`, never the tsx command.
const TSX_LOADER = import.meta.resolve('tsx');
const ADD = join(ROOT, 'scripts/sources/add.mjs');
const VALIDATE = join(ROOT, 'scripts/sources/validate.mjs');

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], cwd: string = ROOT): Run {
  const home = mkdtempSync(join(tmpdir(), 'source-add-home-'));
  try {
    const result = spawnSync(process.execPath, ['--import', TSX_LOADER, '--import', BLOCKER, ...args], {
      cwd,
      encoding: 'utf8',
      // Nothing from the developer's shell, and a scratch HOME.
      env: { PATH: process.env.PATH ?? '', HOME: home },
      timeout: 60_000,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** No run of the command may leave an EBLOCKED line: the services swallow a refused connection. */
const blocked = (stderr: string): string[] => stderr.split('\n').filter(line => line.startsWith('EBLOCKED'));
const add = (args: string[], cwd?: string): Run => {
  const result = run([ADD, ...args], cwd);
  expect(blocked(result.stderr)).toEqual([]);
  return result;
};

// Importing the tool list prints one `[ToolConfig]` line. Anything else on stderr is a fault.
const otherStderr = (stderr: string): string[] =>
  stderr.split('\n').filter(line => line !== '' && !line.startsWith('[ToolConfig]'));

const GARNISH = {
  productId: 'swob-pilot',
  producerId: 'eccc',
  family: 'garnish-json',
  title: 'ECCC hourly surface observations pilot',
  cadence: 'Hourly',
  hosts: ['api.weather.gc.ca'],
  capability: 'observations',
  tool: 'get_current_conditions',
  kind: 'observed',
  coverage: { area: ['CA'], radiusKm: 25 },
  rights: {
    basis: 'licence',
    evidenceUrl: 'https://eccc-msc.github.io/open-data/licence/readme_en/',
    attribution: 'Data Source: Environment and Climate Change Canada.',
    reviewedOn: '2026-12-14',
  },
};
const CAP = {
  productId: 'ar-pilot-cap',
  producerId: 'smn-argentina',
  family: 'national-cap',
  title: 'SMN Argentina warnings pilot',
  cadence: 'When the service issues a warning',
  hosts: ['ssl.smn.gob.ar', 'www3.smn.gob.ar'],
  capability: 'warnings',
  tool: 'get_alerts',
  kind: 'official',
  feedCode: 'ar',
  coverage: { area: ['AR'] },
  rights: {
    basis: 'licence',
    evidenceUrl: 'https://ssl.smn.gob.ar/CAP/AR.php',
    attribution: 'SMN Argentina',
    reviewedOn: '2026-12-14',
  },
};

/** `git status --porcelain` for the three folders a candidate must never touch. */
function porcelain(cwd: string = ROOT): string {
  const result = spawnSync('git', ['status', '--porcelain', '--', 'src', 'tests', 'scripts'], { cwd, encoding: 'utf8' });
  expect(result.status).toBe(0);
  return result.stdout;
}

describe('sources:add', () => {
  let work: string;
  let out: string;
  let scratchCwd: string;
  const inputFile = (name: string, value: unknown): string => {
    const path = join(work, name);
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    return path;
  };

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'source-add-'));
    out = join(work, 'out');
    scratchCwd = mkdtempSync(join(tmpdir(), 'source-add-cwd-'));
  });
  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
    rmSync(scratchCwd, { recursive: true, force: true });
  });

  it('refuses a connection under the blocker (control)', () => {
    // Port 8099, not 9: fetch refuses port 9 before it opens a socket (G264).
    const probe = "fetch('http://127.0.0.1:8099/').then(() => console.log('connected'), e => console.log(e.cause?.code ?? e.code));";
    const result = run(['--eval', probe]);
    expect(result.stdout.trim()).toBe('EBLOCKED');
    expect(blocked(result.stderr)).toEqual(['EBLOCKED connect attempt']);
  });

  it('starts from another current folder, as the loader is resolved', () => {
    const result = add([inputFile('other-cwd.json', GARNISH), '--out', join(work, 'other-cwd-out')], scratchCwd);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Preview only. Nothing was written. Add --write to write these files.');
  });

  it('names its script in package.json', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(scripts['sources:add']).toBe('tsx scripts/sources/add.mjs');
    expect(existsSync(join(ROOT, 'scripts/sources/add.mjs'))).toBe(true);
  });

  describe('preview and write', () => {
    it('a preview makes nothing, not even the out folder, and lists the files and findings', () => {
      const previewOut = join(work, 'preview-out');
      const result = add([inputFile('g.json', GARNISH), '--out', previewOut]);
      expect(result.status).toBe(0);
      expect(otherStderr(result.stderr)).toEqual([]);
      expect(existsSync(previewOut)).toBe(false);
      expect(result.stdout).toContain(`Target: ${join(previewOut, 'swob-pilot')}`);
      expect(result.stdout).toContain('Files (7)');
      expect(result.stdout).toContain('  definition.ts.txt');
      expect(result.stdout).toContain('Refused (0)');
      expect(result.stdout).toContain('Blocks activation (0)');
      expect(result.stdout).toContain('To review (1)');
      expect(result.stdout).toContain('shared-host: host "api.weather.gc.ca" is also used by eccc-swob');
      expect(result.stdout.endsWith('Preview only. Nothing was written. Add --write to write these files.\n')).toBe(true);
    });

    // QA Observation 1: the `Target:` line once named a folder other than the one written to.
    const targetOf = (stdout: string): string => {
      const line = stdout.split('\n').find(l => l.startsWith('Target: '));
      expect(line).toBeDefined();
      return (line ?? '').slice('Target: '.length);
    };

    it('--out through a link whose text ends in ..: the files land at the printed Target', () => {
      // nested -> alias/.., alias -> <land>/inner, so the kernel reads nested as <land>.
      const land = join(work, 'obs1-land');
      const scratch = join(work, 'obs1-scratch');
      mkdirSync(join(land, 'inner'), { recursive: true });
      mkdirSync(scratch);
      symlinkSync(join(land, 'inner'), join(scratch, 'alias'));
      symlinkSync(`alias${sep}..`, join(scratch, 'nested'));
      const result = add([inputFile('obs1.json', GARNISH), '--out', join(scratch, 'nested'), '--write']);
      expect(result.status).toBe(0);
      const target = targetOf(result.stdout);
      expect(target).toBe(join(realpathSync.native(land), 'swob-pilot'));
      expect(readdirSync(target)).toContain('.scaffold-manifest');
      expect(readdirSync(land).sort()).toEqual(['inner', 'swob-pilot']);
      expect(readdirSync(join(land, 'inner'))).toEqual([]);
      expect(readdirSync(scratch).sort()).toEqual(['alias', 'nested']);
    });

    it('a relative --out of <link>/..: resolved by the kernel, not as text, from the current folder', () => {
      const typedIn = join(work, 'obs1-typed');
      const far = join(work, 'obs1-far');
      mkdirSync(typedIn);
      mkdirSync(join(far, 'deep'), { recursive: true });
      symlinkSync(join(far, 'deep'), join(typedIn, 'link2'));
      const result = add([inputFile('obs1b.json', GARNISH), '--out', `link2${sep}..`, '--write'], typedIn);
      expect(result.status).toBe(0);
      const target = targetOf(result.stdout);
      expect(target).toBe(join(realpathSync.native(far), 'swob-pilot'));
      expect(readdirSync(target)).toContain('.scaffold-manifest');
      expect(readdirSync(typedIn)).toEqual(['link2']);
    });

    it('a national-cap preview names the alert safety review as a blocker', () => {
      const result = add([inputFile('c.json', CAP), '--out', join(work, 'cap-preview-out')]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Blocks activation (1)');
      expect(result.stdout).toContain('alert-safety-review:');
    });

    it('the default out is under the repository root, whatever the current folder', () => {
      const result = add([inputFile('d.json', GARNISH)], scratchCwd);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`Target: ${join(ROOT, '.claude/scratch/source-candidates/swob-pilot')}`);
    });

    it('a write gives six files and the manifest, and a second write says unchanged', () => {
      const file = inputFile('w.json', GARNISH);
      const first = add([file, '--out', out, '--write']);
      expect(first.status).toBe(0);
      expect(first.stdout).toContain('Outcome: written');
      expect(first.stdout).toContain('The source is not active');
      expect(readdirSync(join(out, 'swob-pilot'), { withFileTypes: true }).map(e => e.name).sort()).toEqual([
        '.scaffold-manifest',
        'coverage-cases.md',
        'definition.ts.txt',
        'docs-preview.md',
        'evidence.md',
        'probe.md',
        'report.json',
      ]);
      expect(readdirSync(out)).toEqual(['swob-pilot']);
      const second = add([file, '--out', out, '--write']);
      expect(second.status).toBe(0);
      expect(second.stdout).toContain('Outcome: unchanged');
      // Another current folder, absolute paths: the same target, still unchanged.
      const third = add([file, '--out', out, '--write'], scratchCwd);
      expect(third.stdout).toContain('Outcome: unchanged');
    });

    it('a hand-edited file refuses the rerun with exit 3, naming it', () => {
      const file = inputFile('edit.json', { ...GARNISH, productId: 'edit-pilot' });
      expect(add([file, '--out', out, '--write']).status).toBe(0);
      appendFileSync(join(out, 'edit-pilot', 'definition.ts.txt'), '// by hand\n');
      const result = add([file, '--out', out, '--write']);
      expect(result.status).toBe(3);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('definition.ts.txt');
    });

    it('leaves src, tests and scripts as they were, and sources:validate prints the same text', () => {
      const before = { git: porcelain(), validate: run([VALIDATE]).stdout };
      const file = inputFile('clean.json', { ...GARNISH, productId: 'clean-pilot' });
      expect(add([file, '--out', join(work, 'clean-out')]).status).toBe(0);
      expect(add([file, '--out', join(work, 'clean-out'), '--write']).status).toBe(0);
      expect(porcelain()).toBe(before.git);
      expect(run([VALIDATE]).stdout).toBe(before.validate);
      expect(before.validate.startsWith('ok\n')).toBe(true);
    });

    it('the porcelain check can fail (G41): a change in a scratch repository shows', () => {
      const repo = mkdtempSync(join(tmpdir(), 'source-add-git-'));
      try {
        expect(spawnSync('git', ['init', '-q'], { cwd: repo }).status).toBe(0);
        const before = porcelain(repo);
        mkdirSync(join(repo, 'src'));
        writeFileSync(join(repo, 'src', 'new.ts'), 'x');
        expect(porcelain(repo)).not.toBe(before);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
  });

  describe('exit 2, nothing written', () => {
    const outFor = (name: string): string => join(work, `refuse-${name}`);
    const refused = (name: string, args: string[]): Run => {
      const result = add([...args, '--out', outFor(name)]);
      expect(result.status).toBe(2);
      expect(existsSync(outFor(name))).toBe(false);
      return result;
    };

    // Each row but the first names a valid input and asks to write, so a row passes only through its
    // own guard: without it the write would run, and an out folder would exist.
    it.each<[string, (file: string, outA: string, outB: string) => string[]]>([
      ['no argument', () => []],
      ['an unknown flag', (file, outA) => [file, '--out', outA, '--force', '--write']],
      ['a repeated --write', (file, outA) => [file, '--out', outA, '--write', '--write']],
      ['a repeated --out', (file, outA, outB) => [file, '--out', outA, '--out', outB, '--write']],
      ['two inputs', (file, outA) => [file, file, '--out', outA, '--write']],
      ['--out with no value', file => [file, '--write', '--out']],
    ])('%s prints the usage on stderr', (name, argsOf) => {
      const slug = name.replace(/[^a-z]+/g, '-');
      const outA = outFor(`usage-${slug}-a`);
      const outB = outFor(`usage-${slug}-b`);
      const result = add(argsOf(inputFile(`usage-${slug}.json`, GARNISH), outA, outB));
      expect(result.status).toBe(2);
      expect(result.stdout).toBe('');
      expect(otherStderr(result.stderr)[0]).toBe('Usage: npm run --silent sources:add -- <input.json> [--out DIR] [--write]');
      expect(result.stderr).toContain('productId, producerId, family');
      expect(existsSync(outA)).toBe(false);
      expect(existsSync(outB)).toBe(false);
    });

    it('a missing file', () => {
      expect(refused('missing', [join(work, 'nope.json')]).stderr).toContain('does not exist');
    });

    it('a folder as input', () => {
      expect(refused('folder', [work]).stderr).toContain('not a regular file');
    });

    it('bad JSON, with none of the file quoted', () => {
      const result = refused('badjson', [inputFile('bad.json', '{"secret-marker": nope')]);
      expect(result.stderr).toContain('is not valid JSON');
      expect(result.stderr).not.toContain('secret-marker');
    });

    it('an unknown field', () => {
      expect(refused('unknown', [inputFile('unk.json', { ...GARNISH, surprise: 1 })]).stderr).toContain('unknown field "surprise"');
    });

    it('an unsupported family', () => {
      expect(refused('family', [inputFile('fam.json', { ...GARNISH, family: 'rss' })]).stderr).toContain('family');
    });

    it('a collision with eccc-swob, printed on stdout', () => {
      const result = add([inputFile('col.json', { ...GARNISH, productId: 'eccc-swob' }), '--out', outFor('collision')]);
      expect(result.status).toBe(2);
      expect(result.stdout).toContain('Refused (1)');
      expect(result.stdout).toContain('id-collision:');
      expect(result.stdout).toContain('Refused. Nothing was written.');
      // QA Observation 3: no folder is named for a candidate that is not written.
      expect(result.stdout).not.toContain('Target:');
      expect(existsSync(outFor('collision'))).toBe(false);
    });

    it('an unreviewed host, naming where to list it', () => {
      const result = add([inputFile('host.json', { ...GARNISH, hosts: ['example.org'] }), '--out', outFor('host')]);
      expect(result.status).toBe(2);
      expect(result.stdout).toContain('unreviewed-host:');
      expect(result.stdout).toContain('src/utils/serviceStatusCoverage.ts');
      expect(existsSync(outFor('host'))).toBe(false);
    });

    // Literals, not the module's constant (G160). Padding after the JSON is whitespace.
    const padded = (bytes: number): string => {
      const body = JSON.stringify(GARNISH);
      return body + ' '.repeat(bytes - Buffer.byteLength(body));
    };

    it('65,537 bytes are refused', () => {
      const file = inputFile('big.json', padded(65_537));
      expect(Buffer.byteLength(readFileSync(file))).toBe(65_537);
      expect(refused('big', [file]).stderr).toContain('is larger than 65536 bytes');
    });

    it('65,536 bytes are accepted', () => {
      const file = inputFile('edge.json', padded(65_536));
      expect(Buffer.byteLength(readFileSync(file))).toBe(65_536);
      const result = add([file, '--out', outFor('edge')]);
      expect(result.status).toBe(0);
    });
  });

  describe('exit 3', () => {
    it('--out inside the repo src, in preview mode, makes nothing there', () => {
      const before = porcelain();
      const result = add([inputFile('src.json', GARNISH), '--out', join(ROOT, 'src', 'candidates')]);
      expect(result.status).toBe(3);
      expect(result.stdout).toBe('');
      expect(result.stderr.length).toBeGreaterThan(0);
      expect(existsSync(join(ROOT, 'src', 'candidates'))).toBe(false);
      expect(porcelain()).toBe(before);
    });
  });
});
