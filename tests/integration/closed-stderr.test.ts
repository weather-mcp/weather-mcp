/**
 * What the server does when the other end of its stderr is gone (plan-closed-stderr-spin).
 *
 * Node's `console` absorbs the first failed write to stderr; each later one is an uncaught
 * exception. The guard for uncaught exceptions logs, so before the fix that was a loop at full CPU:
 * no answer to any request, and no reaction to stdin EOF or SIGTERM.
 *
 * **A line written from a timer proves nothing here.** Timers run during that loop; only microtasks
 * (every promise) never do. So a child shows that it is alive with an answered request, or with a
 * line written from a microtask.
 *
 * Children run from source in a real process: Vitest replaces the console (G34), and an entry is
 * never imported (G61). The loopback guard does not cover a child, so no case makes a request:
 * `latitude: 999` is refused before any. The time limits are wide on purpose. They bound a child
 * that never ends, and no assertion is about speed.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENTRY_PATH = join(__dirname, '../../src/index.ts');
const GUARDS_URL = pathToFileURL(join(__dirname, '../../src/server/processGuards.ts')).href;
const SHUTDOWN_URL = pathToFileURL(join(__dirname, '../../src/server/shutdown.ts')).href;
// Resolved from this file: the child's cwd is a temp directory outside the repo (G26).
const TSX_LOADER = import.meta.resolve('tsx');

const START_TIMEOUT_MS = 60_000;
const STEP_TIMEOUT_MS = 20_000;
const CASE_TIMEOUT_MS = 150_000;

interface ParsedLogLine {
  message?: string;
  metadata?: { error?: { name?: string; code?: string } };
}

interface Answer {
  id?: number;
  result?: { isError?: boolean; content?: Array<{ text?: string }> };
}

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface Child {
  process: ChildProcessWithoutNullStreams;
  stdout: () => string;
  stderr: () => string;
  /** Settles when the process has ended and its open streams are drained. */
  closed: Promise<Exit>;
}

const liveChildren = new Set<ChildProcessWithoutNullStreams>();
const tempDirs: string[] = [];

// By handle. A red case leaves a child at full CPU that ignores SIGTERM.
afterEach(async () => {
  for (const child of liveChildren) child.kill('SIGKILL');
  liveChildren.clear();
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function buildEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key === 'ENABLED_TOOLS' ||
      key === 'DOTENV_CONFIG_PATH' ||
      // Vitest sets NODE_ENV=test; the child runs as a real process would (G140).
      key === 'NODE_ENV' ||
      key.startsWith('LOG_') ||
      key.startsWith('ANALYTICS_') ||
      key.startsWith('WEATHER_') ||
      key.startsWith('BLITZORTUNG_')
    ) {
      delete env[key];
    }
  }
  env.HOME = home;
  env.ANALYTICS_ENABLED = 'false';
  env.WEATHER_LIGHTNING_PREWARM = 'false';
  env.LOG_LEVEL = '1';
  // The default preset has no get_river_conditions.
  env.ENABLED_TOOLS = 'all';
  return env;
}

async function start(args: string[]): Promise<Child> {
  const cwd = await mkdtemp(join(tmpdir(), 'closed-stderr-'));
  tempDirs.push(cwd);
  const child = spawn(process.execPath, ['--import', TSX_LOADER, ...args], {
    cwd,
    env: buildEnv(cwd),
    stdio: ['pipe', 'pipe', 'pipe'],
    // A second limit behind afterEach.
    timeout: CASE_TIMEOUT_MS,
    killSignal: 'SIGKILL'
  });
  liveChildren.add(child);
  child.once('exit', () => liveChildren.delete(child));
  // A child that ends first makes a later write to its stdin fail.
  child.stdin.on('error', () => {});

  const out: Buffer[] = [];
  const err: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
  child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
  const closed = new Promise<Exit>((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return {
    process: child,
    stdout: () => Buffer.concat(out).toString('utf8'),
    stderr: () => Buffer.concat(err).toString('utf8'),
    closed
  };
}

async function until(condition: () => boolean, ms: number, what: string): Promise<void> {
  const limit = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > limit) throw new Error(`${what}: not within ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function ended(child: Child): Promise<Exit> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the child is still running')), STEP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([child.closed, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Close the parent's end, and return only when it is closed. */
async function closeStream(child: Child, name: 'stdout' | 'stderr'): Promise<void> {
  const stream = child.process[name];
  const closed = new Promise<void>((resolve) => stream.once('close', () => resolve()));
  stream.destroy();
  await closed;
}

function send(child: Child, message: Record<string, unknown>): void {
  child.process.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

function answerTo(child: Child, id: number): Answer | undefined {
  // The last piece can be half a line.
  const complete = child.stdout().split('\n').slice(0, -1).filter((line) => line.startsWith('{'));
  return complete.map((line) => JSON.parse(line) as Answer).find((answer) => answer.id === id);
}

/** The real server, past its last start-up line and initialized. */
async function startServer(): Promise<Child> {
  const child = await start([ENTRY_PATH]);
  await until(() => child.stderr().includes('Version check'), START_TIMEOUT_MS, 'start-up');
  send(child, {
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'closed-stderr', version: '1' } }
  });
  await until(() => answerTo(child, 1) !== undefined, STEP_TIMEOUT_MS, 'answer to initialize');
  send(child, { method: 'notifications/initialized' });
  return child;
}

/** stdout is the protocol channel: every line on it is a message. */
function expectOnlyMessages(child: Child): void {
  const stray = child.stdout().split('\n').filter((line) => line !== '' && !line.startsWith('{'));
  expect(stray).toEqual([]);
}

/** Three refused calls, one after another. Each one writes a log line. */
async function expectThreeAnswers(child: Child): Promise<void> {
  for (const id of [11, 12, 13]) {
    send(child, {
      id,
      method: 'tools/call',
      params: { name: 'get_river_conditions', arguments: { latitude: 999, longitude: 0 } }
    });
    await until(() => answerTo(child, id) !== undefined, STEP_TIMEOUT_MS, `answer to call ${id}`);
    const answer = answerTo(child, id);
    expect(answer?.result?.isError).toBe(true);
    expect(answer?.result?.content?.[0]?.text).toMatch(/latitude/i);
  }
}

/** A child that runs `body` only after the parent has closed stderr and says so on stdin. */
async function startScript(setup: string[], body: string[]): Promise<Child> {
  const script = [
    `import { installProcessGuards } from ${JSON.stringify(GUARDS_URL)};`,
    `import { createShutdown } from ${JSON.stringify(SHUTDOWN_URL)};`,
    ...setup,
    "process.stdin.once('data', () => {",
    ...body,
    '});',
    // Holds the loop: only an exit call can end this child.
    'setInterval(() => {}, 1000);',
    "process.stdout.write('READY\\n');"
  ].join('\n');
  const child = await start(['--input-type=module', '-e', script]);
  await until(() => child.stdout().includes('READY'), START_TIMEOUT_MS, 'start-up');
  await closeStream(child, 'stderr');
  child.process.stdin.write('go\n');
  return child;
}

describe('the stdio server, with stderr closed by its client', () => {
  it(
    'answers every call, and exits 0 when stdin ends',
    async () => {
      const child = await startServer();
      await closeStream(child, 'stderr');
      await expectThreeAnswers(child);

      child.process.stdin.end();
      expect(await ended(child)).toEqual({ code: 0, signal: null });
      expectOnlyMessages(child);
    },
    CASE_TIMEOUT_MS
  );

  it(
    'answers every call, and exits 0 on SIGTERM',
    async () => {
      const child = await startServer();
      await closeStream(child, 'stderr');
      await expectThreeAnswers(child);

      child.process.kill('SIGTERM');
      expect(await ended(child)).toEqual({ code: 0, signal: null });
      expectOnlyMessages(child);
    },
    CASE_TIMEOUT_MS
  );
});

describe('the guards, with stderr closed', () => {
  it(
    'three unhandled rejections leave the process running',
    async () => {
      const child = await startScript(
        ["installProcessGuards({ emitter: process, onFatal: () => { process.stdout.write('FATAL-CALLED\\n'); } });"],
        [
          // Each timer arms the next, so a slow machine cannot put two rejections in one turn.
          '  let left = 3;',
          '  const next = () => {',
          "    if (left-- > 0) { void Promise.reject(new Error('refused')); setTimeout(next, 30); return; }",
          // From a microtask: a line from the timer itself is written during the loop too.
          "    void Promise.resolve().then(() => { process.stdout.write('STILL-UP\\n', () => process.exit(0)); });",
          '  };',
          '  next();'
        ]
      );

      expect(await ended(child)).toEqual({ code: 0, signal: null });
      expect(child.stdout()).toContain('STILL-UP');
      expect(child.stdout()).not.toContain('FATAL-CALLED');
    },
    CASE_TIMEOUT_MS
  );

  // A lock, not a proof of the fix: this usually passed before it too.
  it(
    'an uncaught exception still runs the shutdown steps and exits 1',
    async () => {
      const child = await startScript(
        [
          'let crashed = false;',
          'const shutdown = createShutdown({',
          "  steps: [{ name: 'marker', run: () => { process.stdout.write('STEP-RAN\\n'); } }],",
          '  deadlineMs: 1500,',
          '  exit: (code) => process.exit(crashed ? 1 : code)',
          '});',
          'installProcessGuards({ emitter: process, onFatal: (reason) => { crashed = true; void shutdown(reason); } });'
        ],
        ["  setTimeout(() => { throw new Error('boom'); }, 10);"]
      );

      expect(await ended(child)).toEqual({ code: 1, signal: null });
      expect(child.stdout()).toContain('STEP-RAN');
    },
    CASE_TIMEOUT_MS
  );
});

describe('the shutdown deadline, in a loop of uncaught exceptions', () => {
  it(
    'ends the process although no microtask ever runs',
    async () => {
      const child = await startScript(
        [
          "import { writeSync } from 'node:fs';",
          // The mark tells the deadline's exit 1 from the exit 1 of a crash.
          'const shutdown = createShutdown({',
          '  steps: [],',
          '  deadlineMs: 500,',
          "  exit: (code) => { writeSync(1, `EXIT ${code}\\n`); process.exit(code); }",
          '});',
          // An emitter with no `stderr` leaves the stderr listener out, so the loop is real.
          'installProcessGuards({',
          '  emitter: { on: process.on.bind(process) },',
          '  onFatal: (reason) => { void shutdown(reason); }',
          '});'
        ],
        [
          // In the child, so a slow machine delays both timers alike.
          "  setTimeout(() => { writeSync(1, 'LATE\\n'); }, 2500);",
          "  console.error('one');",
          "  setTimeout(() => { console.error('two'); }, 30);"
        ]
      );

      expect(await ended(child)).toEqual({ code: 1, signal: null });
      expect(child.stdout()).toContain('EXIT 1\n');
      expect(child.stdout()).not.toContain('LATE');
    },
    CASE_TIMEOUT_MS
  );
});

describe('the stdio server, with stdout closed by its client', () => {
  // The protocol channel is gone, so the server logs that and ends. A silent listener on stdout
  // would keep a server that nobody can hear.
  it(
    'logs the failed write and exits 1',
    async () => {
      const child = await startServer();
      await closeStream(child, 'stdout');
      send(child, { id: 2, method: 'tools/list' });

      expect(await ended(child)).toEqual({ code: 1, signal: null });
      const uncaught = child
        .stderr()
        .split('\n')
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line) as ParsedLogLine)
        .filter((line) => line.message === 'Uncaught exception');
      expect(uncaught.length).toBeGreaterThanOrEqual(1);
      expect(uncaught[0]?.metadata?.error?.code).toBe('EPIPE');
    },
    CASE_TIMEOUT_MS
  );
});
