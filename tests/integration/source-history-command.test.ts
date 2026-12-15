import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BLOCKER = pathToFileURL(join(ROOT, 'tests/helpers/blockNetwork.mjs')).href;
const SCRIPT = join(ROOT, 'scripts/sources/history.mjs');
// `--import tsx`, not the tsx CLI: the CLI opens its own socket to its child, which the blocker refuses (G264).
const PRELOAD = ['--import', 'tsx', '--import', BLOCKER];

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

const blocked = (stderr: string): string[] => stderr.split('\n').filter(line => line.startsWith('EBLOCKED'));

/** One child with a scratch HOME and a clean environment. No run may touch the network. */
function spawnNode(args: string[], extra: string[] = [], expectBlocked = false): Promise<Run> {
  const home = mkdtempSync(join(tmpdir(), 'source-history-home-'));
  return new Promise<Run>((resolve, reject) => {
    const child = spawn(process.execPath, [...PRELOAD, ...extra, ...args], {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? '', HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', status => {
      clearTimeout(timer);
      rmSync(home, { recursive: true, force: true });
      if (!expectBlocked && blocked(stderr).length > 0) reject(new Error('a run tried the network'));
      resolve({ status, stdout, stderr });
    });
  });
}

const history = (extra: string[], ...args: string[]): Promise<Run> => spawnNode([SCRIPT, ...args], extra);

const NOW = Date.now();
const iso = (hoursAgo: number): string => new Date(NOW - hoursAgo * 3_600_000).toISOString();
const PRODUCT = 'open-meteo-forecast';

/** A one-product report in the JSON form of `sources:check`, with extra fields that the reader must drop. */
function reportText(startedAt: string, reason: string, elapsedMs = 15000, extra = ''): string {
  const outcome = reason === 'ok' ? 'healthy' : 'failed';
  return (
    `{${extra}"reportVersion":1,"revision":null,"startedAt":"${startedAt}","elapsedMs":${elapsedMs},"results":[` +
    `{"product":"${PRODUCT}","probe":"open-meteo-forecast","probeVersion":1,"scope":"point","outcome":"${outcome}",` +
    `"reason":"${reason}","elapsedMs":${elapsedMs + 1},"checkedAt":"${startedAt}"}]}`
  );
}

let dir: string;
let n = 0;
const file = (name: string): string => join(dir, `${n++}-${name}`);
const put = (name: string, text: string): string => {
  const path = file(name);
  writeFileSync(path, text);
  return path;
};
const read = (path: string): string => readFileSync(path, 'utf8');
const copyOf = (source: string): string => {
  const path = file('store.json');
  copyFileSync(source, path);
  return path;
};
/** Files in the scratch folder named like the store: the store itself, and any lock or temp file. */
const entries = (path: string): string[] => readdirSync(dir).filter(name => name.includes(path.slice(dir.length + 1)));

const record = (store: string, report: string, extra: string[] = [], ...more: string[]): Promise<Run> =>
  history(extra, 'record', '--store', store, '--report', report, '--runner', 'test', ...more);

// Stores built once: OLD has one run, SEED has that run and a newer one. The durations differ from the defaults.
let OLD: string;
let SEED: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'source-history-it-'));
  OLD = file('old.json');
  expect((await history([], 'init', '--store', OLD)).status).toBe(0);
  const first = await record(OLD, put('r.json', reportText(iso(6), 'ok', 12345)));
  expect(first.status).toBe(0);
  SEED = copyOf(OLD);
  const second = await record(SEED, put('r.json', reportText(iso(3), 'ok', 777)));
  expect(second.status).toBe(0);
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const runsOf = (store: string): { id: string; startedAt: string }[] =>
  (JSON.parse(read(store)) as { runs: { id: string; startedAt: string }[] }).runs;

describe('the source history command', () => {
  it.concurrent(
    'keeps durations, and records five reports that open an incident that report shows',
    async () => {
      expect(read(SEED)).toContain('"elapsedMs": 12345');
      expect(read(SEED)).toContain('"elapsedMs": 777');
      const store = file('flow.json');
      expect((await history([], 'init', '--store', store)).status).toBe(0);
      // Two good checks, then three failures a day apart or more. The last one opens the incident.
      const steps: [number, string][] = [
        [60, 'ok'],
        [48, 'ok'],
        [26, 'timeout'],
        [13, 'timeout'],
        [0.03, 'timeout'],
      ];
      const lines: string[] = [];
      for (const [hours, reason] of steps) {
        const result = await record(store, put('r.json', reportText(iso(hours), reason)));
        expect(result.status).toBe(0);
        lines.push(result.stdout);
      }
      expect(lines.slice(0, 4).every(line => line === 'No change.\n')).toBe(true);
      expect(lines[4]).toMatch(/^Proposed: open an incident/);
      expect(lines[4]).toContain(`${PRODUCT}@${iso(26)}`);
      const [markdown, json] = await Promise.all([
        history([], 'report', '--store', store),
        history([], 'report', '--store', store, '--format', 'json'),
      ]);
      // An open incident does not change the exit code.
      expect([markdown.status, json.status]).toEqual([0, 0]);
      expect(markdown.stdout).toContain(`${PRODUCT}@${iso(26)}`);
      const view = JSON.parse(json.stdout) as { openIncidents: { id: string }[] };
      expect(view.openIncidents.map(one => one.id)).toEqual([`${PRODUCT}@${iso(26)}`]);
      expect(entries(store)).toEqual([store.slice(dir.length + 1)]);
    },
    60_000,
  );

  it.concurrent('says that a known report is known, and changes neither bytes nor time', async () => {
    const store = copyOf(SEED);
    const report = put('r.json', reportText(iso(1), 'ok'));
    expect((await record(store, report)).status).toBe(0);
    const bytes = read(store);
    const before = statSync(store).mtimeMs;
    const again = await record(store, report);
    expect(again.status).toBe(0);
    expect(again.stdout).toMatch(/^Run ID [0-9a-f]{32} is already recorded\. Nothing changed\.\n$/);
    expect(read(store)).toBe(bytes);
    expect(statSync(store).mtimeMs).toBe(before);
  });

  it.concurrent('refuses a changed report at the same start with exit 2 and no change', async () => {
    const store = copyOf(OLD);
    expect((await record(store, put('a.json', reportText(iso(1), 'ok', 15000)))).status).toBe(0);
    const bytes = read(store);
    const result = await record(store, put('b.json', reportText(iso(1), 'ok', 16000)));
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('The report started at the same time as the newest run, which has another run ID');
    expect(read(store)).toBe(bytes);
  });

  it.concurrent('stores the runner label that the caller gave', async () => {
    const store = copyOf(OLD);
    const report = put('r.json', reportText(iso(1), 'ok'));
    const result = await history([], 'record', '--store', store, '--report', report, '--runner', 'my-runner');
    expect(result.status).toBe(0);
    const runs = (JSON.parse(read(store)) as { runs: { runner: string }[] }).runs;
    expect(runs[runs.length - 1].runner).toBe('my-runner');
  });

  it.concurrent('refuses an older report with exit 2 and the same bytes', async () => {
    const store = copyOf(SEED);
    const bytes = read(store);
    const result = await record(store, put('r.json', reportText(iso(10), 'ok')));
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('The report started before the newest run');
    expect(read(store)).toBe(bytes);
  });

  it.concurrent('two records at once: both count, or one names the lock, or the older is refused', async () => {
    const store = copyOf(SEED);
    const [a, b] = await Promise.all([
      record(store, put('a.json', reportText(iso(2), 'ok'))),
      record(store, put('b.json', reportText(iso(1), 'ok'))),
    ]);
    const stored = runsOf(store);
    expect(stored.length).toBeGreaterThanOrEqual(3);
    const bothCount = a.status === 0 && b.status === 0 && stored.length === 4;
    const lockNamed = [a, b].filter(one => one.status === 3 && one.stderr.includes(`${store}.lock`)).length === 1;
    const olderRefused =
      a.status === 2 && a.stderr.includes('The report started before the newest run') && b.status === 0;
    if (bothCount) {
      expect(stored).toHaveLength(4);
    } else if (lockNamed) {
      expect(stored).toHaveLength(3);
      expect([a, b].filter(one => one.status === 0)).toHaveLength(1);
    } else {
      expect(olderRefused).toBe(true);
      expect(stored).toHaveLength(3);
    }
    expect(existsSync(`${store}.lock`)).toBe(false);
    expect(entries(store)).toEqual([store.slice(dir.length + 1)]);
  });

  it.concurrent('a lock that exists is named, and nothing changes', async () => {
    const store = copyOf(SEED);
    const lock = `${store}.lock`;
    writeFileSync(lock, '');
    const bytes = read(store);
    const result = await record(store, put('r.json', reportText(iso(1), 'ok')));
    expect(result.status).toBe(3);
    expect(result.stderr).toContain(lock);
    expect(read(store)).toBe(bytes);
    expect(read(lock)).toBe('');
  });

  it.concurrent.each([
    ['missing', undefined],
    ['damaged', '{"format":'],
    ['empty', ''],
    ['cut', 'CUT'],
    ['foreign', '{"format":"other","stateVersion":1}'],
    ['version 2', 'V2'],
  ])('a %s store: record and report exit 3 and change nothing', async (name, text) => {
    const store = file('bad.json');
    const seed = read(SEED);
    const content =
      text === 'CUT'
        ? seed.slice(0, seed.length / 2)
        : text === 'V2'
          ? seed.replace('"stateVersion": 1', '"stateVersion": 2')
          : text;
    if (content !== undefined) writeFileSync(store, content);
    if (name === 'cut' || name === 'version 2') expect(content).not.toBe(seed);
    const report = put('r.json', reportText(iso(1), 'ok'));
    const [recorded, shown] = await Promise.all([record(store, report), history([], 'report', '--store', store)]);
    for (const result of [recorded, shown]) {
      expect(result.status).toBe(3);
      expect(result.stdout).toBe('');
    }
    expect(existsSync(store)).toBe(content !== undefined);
    if (content !== undefined) expect(read(store)).toBe(content);
    expect(existsSync(`${store}.lock`)).toBe(false);
  });

  it.concurrent('a write that fails in the child leaves the old bytes and no temp file', async () => {
    const store = copyOf(SEED);
    const bytes = read(store);
    const code =
      "import fs from 'node:fs';import { syncBuiltinESMExports } from 'node:module';" +
      "fs.renameSync = () => { process.stderr.write('PRELOAD-FIRED\\n'); throw new Error('no rename'); };" +
      'syncBuiltinESMExports();';
    const preload = ['--import', `data:text/javascript,${encodeURIComponent(code)}`];
    const result = await record(store, put('r.json', reportText(iso(1), 'ok')), preload);
    // The marker proves that the preload replaced rename before the command used it.
    expect(result.stderr).toContain('PRELOAD-FIRED');
    expect(result.status).toBe(3);
    expect(read(store)).toBe(bytes);
    expect(entries(store)).toEqual([store.slice(dir.length + 1)]);
  });

  it.concurrent('init twice, a lost store and a restore of the copy', async () => {
    const store = copyOf(SEED);
    const bytes = read(store);
    const twice = await history([], 'init', '--store', store);
    expect(twice.status).toBe(2);
    expect(read(store)).toBe(bytes);
    const copy = file('copy.json');
    copyFileSync(store, copy);
    rmSync(store);
    const lost = await record(store, put('r.json', reportText(iso(1), 'ok')));
    expect(lost.status).toBe(3);
    expect(existsSync(store)).toBe(false);
    expect((await history([], 'restore', '--store', store, '--from', copy)).status).toBe(0);
    expect(read(store)).toBe(bytes);
  });

  it.concurrent('restore: a newer store needs --replace, a damaged one too, a bad copy never replaces', async () => {
    const newer = copyOf(SEED);
    const seedBytes = read(newer);
    const refused = await history([], 'restore', '--store', newer, '--from', OLD);
    expect(refused.status).toBe(2);
    expect(read(newer)).toBe(seedBytes);
    expect((await history([], 'restore', '--store', newer, '--from', OLD, '--replace')).status).toBe(0);
    // The durations of the copy come back.
    expect(read(newer)).toBe(read(OLD));
    expect(read(newer)).toContain('"elapsedMs": 12345');

    const damaged = put('damaged.json', '{"format":');
    expect((await history([], 'restore', '--store', damaged, '--from', OLD)).status).toBe(3);
    expect(read(damaged)).toBe('{"format":');
    expect((await history([], 'restore', '--store', damaged, '--from', OLD, '--replace')).status).toBe(0);
    expect(read(damaged)).toBe(read(OLD));

    const good = copyOf(SEED);
    const badCopy = put('badcopy.json', '{"format":');
    for (const extra of [[], ['--replace']]) {
      const result = await history([], 'restore', '--store', good, '--from', badCopy, ...extra);
      expect(result.status).toBe(3);
      expect(read(good)).toBe(seedBytes);
    }
    expect(existsSync(`${good}.lock`)).toBe(false);
  });

  it.concurrent('init and restore --replace leave a link and its target alone, live or dangling', async () => {
    const live = copyOf(SEED);
    const target = copyOf(SEED);
    const liveLink = file('live-link.json');
    const dangling = file('dangling-link.json');
    symlinkSync(target, liveLink);
    symlinkSync(join(dir, 'nowhere.json'), dangling);
    const targetBytes = read(target);
    for (const link of [liveLink, dangling]) {
      const results = await Promise.all([
        history([], 'init', '--store', link),
        history([], 'restore', '--store', link, '--from', live, '--replace'),
      ]);
      expect(results.map(one => one.status)).toEqual([3, 3]);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
    }
    expect(readlinkSync(liveLink)).toBe(target);
    expect(readlinkSync(dangling)).toBe(join(dir, 'nowhere.json'));
    expect(read(target)).toBe(targetBytes);
    expect(existsSync(join(dir, 'nowhere.json'))).toBe(false);
  });

  it.concurrent('leaves no trace of extra fields, and echoes no bad value', async () => {
    const store = copyOf(SEED);
    const extra =
      '"url":"https://secret.example/path","place":"Saguenay","__proto__":{"polluted":"SENTINEL"},' +
      '"results_note":"https://secret.example/path",';
    const result = await record(store, put('r.json', reportText(iso(1), 'ok', 15000, extra)));
    expect(result.status).toBe(0);
    for (const text of [read(store), result.stdout, result.stderr]) {
      for (const word of ['secret.example', 'Saguenay', 'SENTINEL', 'polluted']) expect(text).not.toContain(word);
    }

    const url = 'https://evil.example/x';
    const bad = [
      await record(store, put('r2.json', reportText(iso(0.5), 'ok')), [], '--run-id', url),
      await record(store, put('r3.json', reportText(iso(0.5), 'ok').replace(PRODUCT, '__proto__'))),
      await record(store, put('r4.json', reportText(iso(0.5), 'ok').replace('"ok"', '"made-up-reason"'))),
    ];
    for (const one of bad) {
      expect(one.status).toBe(2);
      for (const word of ['evil.example', '__proto__', 'made-up-reason']) {
        expect(one.stdout + one.stderr).not.toContain(word);
      }
    }
  });

  it.concurrent('refuses a bad command with exit 2 and the usage on stderr', async () => {
    const result = await history([], 'frobnicate');
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Usage: npm run --silent sources:history');
  });

  it.concurrent('refuses a connection under the blocker (control)', async () => {
    // Port 8099, not 9: fetch refuses port 9 before it opens a socket.
    const probe =
      "fetch('http://127.0.0.1:8099/').then(() => console.log('connected'), e => console.log(e.cause?.code ?? e.code));";
    const result = await spawnNode(['--eval', probe], [], true);
    expect(result.stdout.trim()).toBe('EBLOCKED');
    expect(blocked(result.stderr)).toEqual(['EBLOCKED connect attempt']);
  });

  it('names a script file that exists in package.json', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['sources:history']).toBe('tsx scripts/sources/history.mjs');
    expect(existsSync(join(ROOT, 'scripts/sources/history.mjs'))).toBe(true);
  });
});
