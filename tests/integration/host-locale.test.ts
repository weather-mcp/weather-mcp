/**
 * The server prints dates, times and numbers in US English on every computer. Each row starts a child
 * with another language in `LC_ALL` and compares whole answers. The proof runs in children because the
 * setup files of this suite may set the language too, and that would prove only the setup.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clearServerSettings } from '../setup/clean-env.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const BLOCKER = pathToFileURL(join(ROOT, 'tests/helpers/blockNetwork.mjs')).href;
// G264: `node --import`, never the tsx command, which opens a socket of its own.
const TSX_LOADER = import.meta.resolve('tsx');
const CHILD = join(ROOT, 'tests/helpers/hostLocaleChild.ts');
const CHILD_TIMEOUT_MS = 60_000;

/** `LC_ALL` without its encoding, and the language that Node must report for it. */
const LANGUAGES: Array<[string, string]> = [
  ['en_US', 'en-US'],
  ['en_GB', 'en-GB'],
  ['de_DE', 'de-DE'],
  ['cs_CZ', 'cs-CZ'],
  ['ar_EG', 'ar-EG']
];
const OTHERS = LANGUAGES.slice(1);

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}
interface Answers {
  locale: string;
  sections: Record<string, string>;
}

const children = new Set<ChildProcess>();
const homes: string[] = [];

function run(language: string, args: string[]): Promise<Run> {
  const home = mkdtempSync(join(tmpdir(), 'host-locale-'));
  homes.push(home);
  const env: NodeJS.ProcessEnv = { ...process.env };
  clearServerSettings(env);
  Object.assign(env, { HOME: home, LC_ALL: `${language}.UTF-8`, ANALYTICS_ENABLED: 'false', ANALYTICS_SALT: 'host-locale-test' });
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', TSX_LOADER, '--import', BLOCKER, ...args], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: CHILD_TIMEOUT_MS
    });
    children.add(child);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', code => {
      children.delete(child);
      resolve({ code, stdout, stderr });
    });
  });
}

/** Some ICU versions put a no-break space before AM and PM (G75). For the exact texts only. */
const plainSpaces = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

// Node takes its language from LC_ALL on Linux and macOS, not on Windows.
describe.skipIf(process.platform === 'win32')('the language of the computer', () => {
  const runs = new Map<string, Run>();
  const answersOf = (language: string): Answers => JSON.parse(runs.get(language)?.stdout ?? '') as Answers;

  beforeAll(async () => {
    await Promise.all(LANGUAGES.map(async ([language]) => runs.set(language, await run(language, [CHILD]))));
  }, CHILD_TIMEOUT_MS + 10_000);

  afterAll(() => {
    for (const child of children) child.kill('SIGKILL');
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  });

  it('the network blocker works in a child (control)', async () => {
    // Port 8099, not 9: fetch refuses port 9 before it opens a socket (G264).
    const probe = "fetch('http://127.0.0.1:8099/').then(() => console.log('connected'), e => console.log(e.cause?.code ?? e.code));";
    const result = await run('en_US', ['--eval', probe]);
    expect(result.stdout.trim()).toBe('EBLOCKED');
    expect(result.stderr).toContain('EBLOCKED connect attempt');
  }, CHILD_TIMEOUT_MS);

  it.each(LANGUAGES)('%s: the child ends well, asks no network and runs in %s', (language, tag) => {
    const { code, stderr } = runs.get(language) as Run;
    expect(code, stderr).toBe(0);
    expect(stderr).not.toContain('EBLOCKED');
    // A child that did not take the language proves nothing.
    expect(answersOf(language).locale).toBe(tag);
  });

  it('prints US English text, and the fixtures reach each formatter', () => {
    const { sections } = answersOf('en_US');
    const text = (name: string): string => plainSpaces(sections[name] ?? '');
    expect(text('formatInTimezone medium 12h')).toBe('Dec 21, 2026, 4:45 PM');
    expect(text('formatInTimezone medium 24h')).toBe('Dec 21, 2026, 16:45');
    expect(text('formatInTimezone long 12h')).toBe('Dec 21, 2026, 4:45:00 PM');
    expect(text('formatInTimezone long 24h')).toBe('Dec 21, 2026, 16:45:00');
    expect(text('formatInTimezone full 12h')).toBe('December 21, 2026 at 4:45 PM GMT+1');
    expect(text('formatInTimezone full 24h')).toBe('December 21, 2026 at 16:45 GMT+1');
    expect(text('formatLuxonTime 12h')).toBe('4:45 PM');
    expect(text('formatLuxonTime 24h')).toBe('16:45');
    expect(text('formatInTimezoneWithZone')).toBe('Dec 21, 2026, 4:45 PM GMT+1');
    expect(text('getTimezoneAbbreviation')).toBe('GMT+1');
    expect(text('daily forecast')).toContain('## Monday, December 21\n');
    expect(text('daily forecast')).toContain('**Next full moon:** Dec 24');
    expect(text('hourly forecast')).toContain('## Dec 21, 2026, 5:00 PM\n**Temperature:** 3°F');
    expect(text('marine forecast')).toContain('**Mon, Dec 21:**');
    expect(text('alert banner')).toContain('in effect until December 21, 2026 at 4:45 PM');
    expect(text('search_location')).toContain('**Population:** 1,234,567\n');
  });

  it.each(OTHERS)('%s: every answer is the en_US one, byte for byte', language => {
    expect(answersOf(language).sections).toEqual(answersOf('en_US').sections);
  });
});
