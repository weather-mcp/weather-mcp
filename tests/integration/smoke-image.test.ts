/**
 * The decisions of scripts/smoke-image.sh, run against a stub container engine that logs each call.
 *
 * No real engine may be reached, and the loopback guard does not cover a child process. So the
 * script's PATH holds only the stub and links to the few tools that it uses.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../scripts/smoke-image.sh', import.meta.url));
const IMAGE = 'example/image:test';
const TOOLS = ['bash', 'cat', 'chmod', 'dirname', 'env', 'grep', 'mktemp', 'mv', 'rm', 'seq', 'sleep'];

const VERSION_LABEL = 'org.opencontainers.image.version';
const REVISION_LABEL = 'org.opencontainers.image.revision';
const APP_FILES = ['LICENSE', 'README.md', 'dist', 'node_modules', 'package.json'];
const PACKAGE = { version: '9.8.7', license: 'MIT', mcpName: 'io.github.example/server' };

// Answers only what the first two checks ask for; any other container run fails.
const STUB = `#!/usr/bin/env bash
printf '%s\\n' "\${*//$'\\n'/ }" >>"$STUB_DIR/\${0##*/}.log"
case "$1" in
  image) cat "$STUB_DIR/inspect.json" ;;
  run)
    if [ -n "\${STUB_RUN_FAILS:-}" ]; then echo 'stub: run failed' >&2; exit 125; fi
    case "$*" in
      *' cat /app/package.json') cat "$STUB_DIR/package.json" ;;
      *' ls -A /app') cat "$STUB_DIR/app.txt" ;;
      *) echo 'stub: no answer for this run' >&2; exit 125 ;;
    esac ;;
esac
`;

function findTool(name: string): string {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const path = join(dir, name);
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // not in this directory
    }
  }
  throw new Error(`${name} is not on PATH`);
}

interface ImageConfig {
  User: string;
  Cmd: string[];
  Labels: Record<string, string>;
}

function goodConfig(): ImageConfig {
  return {
    User: 'node',
    Cmd: ['node', 'dist/index.js'],
    Labels: {
      'org.opencontainers.image.title': 'title',
      'org.opencontainers.image.description': 'description',
      'org.opencontainers.image.source': 'https://github.com/weather-mcp/weather-mcp',
      'org.opencontainers.image.licenses': PACKAGE.license,
      [VERSION_LABEL]: PACKAGE.version,
      [REVISION_LABEL]: '0123456789abcdef0123456789abcdef01234567',
      'io.modelcontextprotocol.server.name': PACKAGE.mcpName,
    },
  };
}

let toolsDir: string;
let bash: string;
let dir: string;

beforeAll(() => {
  toolsDir = mkdtempSync(join(tmpdir(), 'smoke-image-tools-'));
  for (const tool of TOOLS) symlinkSync(findTool(tool), join(toolsDir, tool));
  symlinkSync(process.execPath, join(toolsDir, 'node'));
  // macOS has no timeout command: drop `-k 5 SECONDS` and run the rest.
  writeFileSync(join(toolsDir, 'timeout'), '#!/usr/bin/env bash\nshift 3\nexec "$@"\n', { mode: 0o755 });
  bash = join(toolsDir, 'bash');
});

afterAll(() => rmSync(toolsDir, { recursive: true, force: true }));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'smoke-image-'));
  for (const sub of ['bin', 'tmp']) mkdirSync(join(dir, sub));
  setImage(goodConfig());
});

afterEach(() => {
  // The script removes its own work folder, whatever the outcome.
  const left = readdirSync(join(dir, 'tmp'));
  rmSync(dir, { recursive: true, force: true });
  expect(left).toEqual([]);
});

function setImage(config: ImageConfig, appFiles: string[] = APP_FILES): void {
  writeFileSync(join(dir, 'inspect.json'), JSON.stringify([{ Os: 'linux', Architecture: 'amd64', Config: config }]));
  writeFileSync(join(dir, 'package.json'), JSON.stringify(PACKAGE));
  writeFileSync(join(dir, 'app.txt'), `${appFiles.join('\n')}\n`);
}

function addEngine(name: string): void {
  writeFileSync(join(dir, 'bin', name), STUB, { mode: 0o755 });
}

function calls(engine: string): string[] {
  const log = join(dir, `${engine}.log`);
  return existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : [];
}

const verbs = (engine: string): string[] => calls(engine).map((line) => line.split(' ')[0] ?? '');

function smoke(args: string[], extraEnv: NodeJS.ProcessEnv = {}): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(bash, [SCRIPT, ...args], {
    encoding: 'utf8',
    timeout: 20_000,
    env: { PATH: `${join(dir, 'bin')}${delimiter}${toolsDir}`, HOME: dir, TMPDIR: join(dir, 'tmp'), STUB_DIR: dir, ...extraEnv },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('smoke-image.sh usage', () => {
  it.each([
    { name: 'no argument', args: [] },
    { name: 'two arguments', args: [IMAGE, 'other'] },
    { name: 'an option', args: ['--help'] },
    { name: 'an empty argument', args: [''] },
  ])('exits 2 and calls no engine for $name', ({ args }) => {
    addEngine('docker');
    const result = smoke(args);
    expect(result.stderr).toBe('smoke-image: usage: smoke-image.sh IMAGE\n');
    expect(result.status).toBe(2);
    expect(calls('docker')).toEqual([]);
  });
});

describe('smoke-image.sh engine choice', () => {
  const NO_ENGINE = 'smoke-image: no container engine: install docker or podman, or set CONTAINER_ENGINE\n';

  it('exits 2 with no engine on PATH', () => {
    const result = smoke([IMAGE]);
    expect(result.stderr).toBe(NO_ENGINE);
    expect(result.status).toBe(2);
  });

  it('exits 2 when CONTAINER_ENGINE is not installed, and does not fall back', () => {
    addEngine('docker');
    const result = smoke([IMAGE], { CONTAINER_ENGINE: 'absent-engine' });
    expect(result.stderr).toBe(NO_ENGINE);
    expect(result.status).toBe(2);
    expect(calls('docker')).toEqual([]);
  });

  it.each([
    { name: 'the one that CONTAINER_ENGINE names', env: { CONTAINER_ENGINE: 'named' }, installed: ['named', 'docker'], used: 'named' },
    { name: 'docker before podman', env: {}, installed: ['docker', 'podman'], used: 'docker' },
    { name: 'podman when there is no docker', env: {}, installed: ['podman'], used: 'podman' },
  ])('calls only $name', ({ env, installed, used }) => {
    installed.forEach(addEngine);
    const result = smoke([IMAGE], { ...env, STUB_RUN_FAILS: '1' });
    expect(result.status).toBe(1);
    expect(verbs(used)).toEqual(['image', 'run', 'rm']);
    for (const other of installed.filter((name) => name !== used)) expect(calls(other)).toEqual([]);
  });
});

describe('smoke-image.sh checks', () => {
  beforeEach(() => addEngine('docker'));

  it('fails on a root user', () => {
    setImage({ ...goodConfig(), User: 'root' });
    const result = smoke([IMAGE]);
    expect(result.stderr).toBe('smoke-image: config check: user is "root", expected "node"\n');
    expect(result.status).toBe(1);
    expect(verbs('docker')).toEqual(['image', 'run', 'rm']);
  });

  it.each([
    { name: 'a missing version label', label: VERSION_LABEL, value: undefined, problem: 'is missing or empty' },
    { name: 'a blank version label', label: VERSION_LABEL, value: '', problem: 'is missing or empty' },
    { name: 'a version label from another release', label: VERSION_LABEL, value: '9.8.6', problem: 'is "9.8.6", expected "9.8.7"' },
    { name: 'the default revision label', label: REVISION_LABEL, value: 'unknown', problem: 'is "unknown", expected 40 hex characters' },
    { name: 'a short revision label', label: REVISION_LABEL, value: '0123abc', problem: 'is "0123abc", expected 40 hex characters' },
  ])('fails on $name', ({ label, value, problem }) => {
    const config = goodConfig();
    if (value === undefined) delete config.Labels[label];
    else config.Labels[label] = value;
    setImage(config);
    const result = smoke([IMAGE]);
    expect(result.stderr).toBe(`smoke-image: config check: label ${label} ${problem}\n`);
    expect(result.status).toBe(1);
    expect(verbs('docker')).toEqual(['image', 'run', 'rm']);
  });

  it.each([
    { name: 'a sixth file', files: [...APP_FILES, '.env'], found: 'unexpected: [.env] missing: []' },
    { name: 'a missing file', files: APP_FILES.filter((f) => f !== 'LICENSE'), found: 'unexpected: [] missing: [LICENSE]' },
  ])('fails on $name in /app', ({ files, found }) => {
    setImage(goodConfig(), files);
    const result = smoke([IMAGE]);
    expect(result.stderr).toBe(`smoke-image: files check: /app differs; ${found}\n`);
    expect(result.status).toBe(1);
    expect(verbs('docker')).toEqual(['image', 'run', 'run', 'rm', 'rm']);
    // One container per call, newest first: Podman keeps the older one otherwise.
    const names = calls('docker').slice(1, 3).map((line) => / --name (\S+) /.exec(line)?.[1]);
    expect(calls('docker').slice(3)).toEqual([`rm -f ${names[1]}`, `rm -f ${names[0]}`]);
  });

  it('fails, prints the container log and removes the container when no container can run', () => {
    const result = smoke([IMAGE], { STUB_RUN_FAILS: '1' });
    expect(result.stderr).toBe(
      'smoke-image: config check: could not read /app/package.json from the image\n--- container log ---\nstub: run failed\n'
    );
    expect(result.status).toBe(1);
    const [, run, remove] = calls('docker');
    const name = / --name (\S+) /.exec(run ?? '')?.[1];
    expect(name).toMatch(/^weather-mcp-smoke-/);
    expect(remove).toBe(`rm -f ${name}`);
  });
});
