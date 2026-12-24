import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { TOOL_NAMES } from '../../src/config/tools.js';

/**
 * A named pipe in place of a file in `~/.weather-mcp/` must not block the server: opening a
 * pipe for reading waits for a writer, and that wait stops every tool (G235). Every case
 * spawns the real stdio entry from source (G61) with a fresh cwd and a fresh HOME. Requests go
 * one at a time and stdin stays open until each answer is in (G120), so a server that blocks
 * fails on a limit here. No case calls a tool that reaches the network.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const STDIO_ENTRY = join(__dirname, '../../src/index.ts');
// Resolved from this file: the child's cwd is outside the repo.
const TSX_LOADER = import.meta.resolve('tsx');

/** The first answer includes the start of the child through tsx on a busy machine. */
const START_LIMIT_MS = 20_000;
const ANSWER_LIMIT_MS = 10_000;
const EXIT_LIMIT_MS = 10_000;
/** Above the sum of the limits of the longest case: Vitest must not end it first. */
const CASE_TIMEOUT_MS = 65_000;

const READ_REFUSAL = 'check that the path is an ordinary file';

const liveChildren = new Set<ChildProcessWithoutNullStreams>();
const tempDirs: string[] = [];

interface Reply {
  id?: number;
  result?: {
    tools?: unknown[];
    content?: Array<{ text?: string }>;
    isError?: boolean;
  };
}

function buildEnv(home: string, extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key === 'ENABLED_TOOLS' ||
      key === 'LOG_LEVEL' ||
      key === 'LOG_PII' ||
      key.startsWith('ANALYTICS_') ||
      key.startsWith('WEATHER_') ||
      key.startsWith('BLITZORTUNG_') ||
      key.startsWith('DOTENV_')
    ) {
      delete env[key];
    }
  }
  return {
    ...env,
    HOME: home,
    ENABLED_TOOLS: 'all',
    WEATHER_LIGHTNING_PREWARM: 'false',
    LOG_LEVEL: '1',
    ...extra,
  };
}

/** A fresh HOME that holds an empty `.weather-mcp` folder, and a fresh cwd. */
async function makeHome(): Promise<{ cwd: string; home: string; storeDir: string }> {
  const cwd = await mkdtemp(join(tmpdir(), 'named-pipe-cwd-'));
  const home = await mkdtemp(join(tmpdir(), 'named-pipe-home-'));
  tempDirs.push(cwd, home);
  const storeDir = join(home, '.weather-mcp');
  await mkdir(storeDir, { mode: 0o700 });
  return { cwd, home, storeDir };
}

class StdioServer {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly exited: Promise<number | null>;
  private stdout = '';
  private nextId = 1;
  stderr = '';

  constructor(cwd: string, home: string, extra: Record<string, string>) {
    this.child = spawn(process.execPath, ['--import', TSX_LOADER, STDIO_ENTRY], {
      cwd,
      env: buildEnv(home, extra),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    liveChildren.add(this.child);
    this.child.stdout.setEncoding('utf8').on('data', (c: string) => (this.stdout += c));
    this.child.stderr.setEncoding('utf8').on('data', (c: string) => (this.stderr += c));
    // A write to a child that is gone is reported by the missing answer.
    this.child.stdin.on('error', () => undefined);
    this.exited = new Promise((resolve) => {
      this.child.once('exit', (code) => {
        liveChildren.delete(this.child);
        resolve(code);
      });
    });
  }

  /** Send one request and wait for its answer; kill the child when none comes in time. */
  async request(method: string, params: object, limitMs = ANSWER_LIMIT_MS): Promise<Reply> {
    const id = this.nextId++;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    const deadline = performance.now() + limitMs;
    while (performance.now() < deadline) {
      // The last piece is not a whole line yet.
      for (const line of this.stdout.split('\n').slice(0, -1)) {
        if (line.trim() === '') continue;
        const message = JSON.parse(line) as Reply;
        if (message.id === id) return message;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    this.child.kill('SIGKILL');
    throw new Error(`no answer to ${method} (id ${id}) within ${limitMs} ms; stderr:\n${this.stderr}`);
  }

  async initialize(): Promise<void> {
    const reply = await this.request(
      'initialize',
      {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'named-pipe-test', version: '0.0.0' },
      },
      START_LIMIT_MS
    );
    expect(reply.result).toBeDefined();
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  }

  async callTool(name: string, args: object): Promise<{ text: string; isError: boolean | undefined }> {
    const { result } = await this.request('tools/call', { name, arguments: args });
    return { text: result?.content?.[0]?.text ?? '', isError: result?.isError };
  }

  async toolCount(): Promise<number | undefined> {
    return (await this.request('tools/list', {})).result?.tools?.length;
  }

  /** End stdin and wait for a clean exit. The exit limit starts only here. */
  async stop(): Promise<void> {
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill('SIGKILL'), EXIT_LIMIT_MS);
    const code = await this.exited;
    clearTimeout(timer);
    expect(code).toBe(0);
  }
}

afterAll(async () => {
  for (const child of liveChildren) child.kill('SIGKILL');
  liveChildren.clear();
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('a named pipe in place of a file of the server', () => {
  it(
    'control: a regular locations.json is listed',
    async () => {
      const { cwd, home, storeDir } = await makeHome();
      await writeFile(
        join(storeDir, 'locations.json'),
        JSON.stringify({ home: { name: 'Seattle, WA', latitude: 47.6062, longitude: -122.3321 } })
      );
      const server = new StdioServer(cwd, home, {});
      await server.initialize();

      const list = await server.callTool('list_saved_locations', {});
      expect(list.text).toContain('Seattle, WA');
      // The help text of an empty list names Seattle too.
      expect(list.text).toContain('**Total:** 1 location');
      expect(list.isError).toBeUndefined();
      await server.stop();
    },
    CASE_TIMEOUT_MS
  );

  it(
    'locations.json: a read and a save are refused, and the server goes on',
    async () => {
      const { cwd, home, storeDir } = await makeHome();
      const pipe = join(storeDir, 'locations.json');
      execFileSync('mkfifo', [pipe]);
      const server = new StdioServer(cwd, home, {});
      await server.initialize();

      const list = await server.callTool('list_saved_locations', {});
      expect(list.text).toContain(READ_REFUSAL);
      expect(list.isError).toBe(true);

      // Coordinates and a name, so no geocoder is asked.
      const save = await server.callTool('save_location', {
        alias: 'home',
        latitude: 47.6062,
        longitude: -122.3321,
        name: 'Seattle',
      });
      expect(save.text).toContain(READ_REFUSAL);
      expect(save.isError).toBe(true);

      expect(await server.toolCount()).toBe(TOOL_NAMES.length);
      await server.stop();

      expect((await lstat(pipe)).isFIFO()).toBe(true);
      expect(await readdir(storeDir)).toEqual(['locations.json']);
    },
    CASE_TIMEOUT_MS
  );

  it(
    'analytics-salt: the server starts, and warns',
    async () => {
      const { cwd, home, storeDir } = await makeHome();
      const pipe = join(storeDir, 'analytics-salt');
      execFileSync('mkfifo', [pipe]);
      // No ANALYTICS_SALT: it would skip the file. No tool call: an event would be sent.
      const server = new StdioServer(cwd, home, {
        ANALYTICS_ENABLED: 'true',
        ANALYTICS_LEVEL: 'detailed',
        ANALYTICS_ENDPOINT: 'https://analytics.example.invalid/v1/events',
      });
      await server.initialize();

      expect(await server.toolCount()).toBe(TOOL_NAMES.length);
      expect(server.stderr).toContain('Could not read analytics salt file');
      await server.stop();

      expect((await lstat(pipe)).isFIFO()).toBe(true);
      expect(await readdir(storeDir)).toEqual(['analytics-salt']);
    },
    CASE_TIMEOUT_MS
  );
});
