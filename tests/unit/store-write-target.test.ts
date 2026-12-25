/**
 * Where the two private files are written when a link is in the way: `locations.json` and `analytics-salt`.
 *
 * One rule for both: the file that is written is the file that the reader opens. The hard layout is a linked config
 * folder that holds a link with `..`: taken off as text, the `..` names another file, and that one was replaced.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'store-write-target-test';
});

import { loadAnalyticsConfig } from '../../src/analytics/config.js';
import { LocationStore, LocationStoreUnreadableError, LocationStoreWriteError } from '../../src/services/locationStore.js';
import { resolveWriteTarget } from '../../src/utils/regularFile.js';

const SEATTLE = { name: 'Seattle, WA', latitude: 47.6062, longitude: -122.3321 };
const HEX64 = /^[0-9a-f]{64}$/;
const SENTINEL = 'not a file of this server\n';

let home: string;
let config: string;

beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'wmcp-target-'));
  config = join(home, '.weather-mcp');
  vi.stubEnv('HOME', home);
  vi.stubEnv('ANALYTICS_ENABLED', 'true');
  vi.stubEnv('ANALYTICS_ENDPOINT', 'https://analytics.example.com/v1/events');
  vi.stubEnv('ANALYTICS_LEVEL', 'detailed');
  vi.stubEnv('ANALYTICS_SALT', undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const isLink = (path: string): boolean => fs.lstatSync(path).isSymbolicLink();
/** Every name under the home folder, links not followed. */
const listing = (): string[] => (fs.readdirSync(home, { recursive: true }) as string[]).sort();
const leftovers = (): string[] => listing().filter(name => name.endsWith('.tmp'));

/** The two files, each with its writer and its reader. `write` gives what a new start must read again. */
const FILES = [
  {
    file: 'locations.json',
    empty: '{}',
    write: (): string => {
      new LocationStore().set('home', SEATTLE);
      return SEATTLE.name;
    },
    read: (): string | undefined => new LocationStore().get('home')?.name,
    holds: (text: string, value: string): boolean => JSON.parse(text).home.name === value
  },
  {
    file: 'analytics-salt',
    empty: '',
    write: (): string => loadAnalyticsConfig().salt as string,
    read: (): string | undefined => loadAnalyticsConfig().salt,
    holds: (text: string, value: string): boolean => HEX64.test(text) && text === value
  }
];

describe.skipIf(process.platform === 'win32').each(FILES)('$file: the written file is the one that is read', ({ file, empty, write, read, holds }) => {
  /** Runs the writer and proves the rule on the real target. */
  function expectWritten(target: string): void {
    const value = write();
    expect(holds(fs.readFileSync(target, 'utf8'), value)).toBe(true);
    expect(read()).toBe(value);
    expect(leftovers()).toEqual([]);
  }

  /** `~/.weather-mcp -> sync/config`, and in it `<file> -> ../<file>`: the reader opens `~/sync/<file>`. */
  function linkedFolder(): { real: string; asText: string; link: string } {
    fs.mkdirSync(join(home, 'sync', 'config'), { recursive: true });
    fs.symlinkSync(join('sync', 'config'), config);
    const link = join(home, 'sync', 'config', file);
    fs.symlinkSync(`../${file}`, link);
    const asText = join(home, file);
    fs.writeFileSync(asText, SENTINEL);
    return { real: join(home, 'sync', file), asText, link };
  }

  it.each(['missing', 'present'])('a linked folder with a `..` link, target %s', state => {
    const { real, asText, link } = linkedFolder();
    if (state === 'present') fs.writeFileSync(real, empty, { mode: 0o600 });
    expectWritten(real);
    expect(fs.readFileSync(asText, 'utf8')).toBe(SENTINEL);
    expect(isLink(link)).toBe(true);
    expect(isLink(config)).toBe(true);
  });

  it('a linked folder where the folder of the shortened path does not exist', () => {
    // The shortened path is ~/deep/<file>: a temporary file made with `join` cannot be opened there.
    fs.mkdirSync(join(home, 'sync', 'deep'), { recursive: true });
    fs.mkdirSync(join(home, 'sync', 'config'));
    fs.symlinkSync(join('sync', 'config'), config);
    fs.symlinkSync(`../deep/${file}`, join(home, 'sync', 'config', file));
    expectWritten(join(home, 'sync', 'deep', file));
    expect(listing()).not.toContain('deep');
  });

  it('a chain through the linked folder', () => {
    const { real, asText, link } = linkedFolder();
    fs.mkdirSync(join(home, 'sync', 'store'));
    fs.symlinkSync(`store/${file}`, real);
    expectWritten(join(home, 'sync', 'store', file));
    expect(fs.readFileSync(asText, 'utf8')).toBe(SENTINEL);
    expect(isLink(link) && isLink(real)).toBe(true);
  });

  it('no link', () => {
    expectWritten(join(config, file));
    expect(isLink(join(config, file))).toBe(false);
  });

  it.each([
    ['relative', 'real', (name: string): string => name],
    ['relative with ..', 'other/real', (name: string): string => `../${name}`],
    ['absolute', 'other/real', (name: string): string => join(home, name)]
  ])('an ordinary folder, a %s link', (_, name, text) => {
    fs.mkdirSync(config);
    fs.mkdirSync(join(home, 'other'));
    const target = _ === 'relative' ? join(config, name) : join(home, name);
    fs.symlinkSync(text(name), join(config, file));

    // Dangling first, then to a file that holds nothing yet.
    expectWritten(target);
    fs.writeFileSync(target, empty);
    expectWritten(target);
    expect(isLink(join(config, file))).toBe(true);
  });

  it('a chain of three links', () => {
    fs.mkdirSync(config);
    fs.mkdirSync(join(home, 'a'));
    fs.symlinkSync('../a/one', join(config, file));
    fs.symlinkSync('two', join(home, 'a', 'one'));
    fs.symlinkSync(join(home, 'end'), join(home, 'a', 'two'));
    expectWritten(join(home, 'end'));
    expect(isLink(join(config, file)) && isLink(join(home, 'a', 'one')) && isLink(join(home, 'a', 'two'))).toBe(true);
  });
});

describe.skipIf(process.platform === 'win32')('where nothing may be written', () => {
  it('locations.json: a file that cannot be parsed, behind the linked folder', () => {
    fs.mkdirSync(join(home, 'sync', 'config'), { recursive: true });
    fs.symlinkSync(join('sync', 'config'), config);
    fs.symlinkSync('../locations.json', join(home, 'sync', 'config', 'locations.json'));
    fs.writeFileSync(join(home, 'sync', 'locations.json'), '{"home":');
    fs.writeFileSync(join(home, 'locations.json'), '{}');
    const before = listing();
    const store = new LocationStore();

    for (const act of [() => store.set('home', SEATTLE), () => store.remove('home'), () => store.clear()]) {
      expect(act).toThrow(LocationStoreUnreadableError);
    }
    expect(fs.readFileSync(join(home, 'sync', 'locations.json'), 'utf8')).toBe('{"home":');
    expect(fs.readFileSync(join(home, 'locations.json'), 'utf8')).toBe('{}');
    expect(listing()).toEqual(before);
  });

  it('locations.json: a loop and a missing target folder are refused, and the link stays', () => {
    fs.mkdirSync(config);
    const link = join(config, 'locations.json');
    fs.symlinkSync('locations.json', link);
    expect(() => new LocationStore().set('home', SEATTLE)).toThrow(LocationStoreUnreadableError);
    fs.rmSync(link);
    fs.symlinkSync('../nowhere/locations.json', link);
    expect(() => new LocationStore().set('home', SEATTLE)).toThrow(LocationStoreWriteError);
    expect(isLink(link)).toBe(true);
    expect(listing()).toEqual(['.weather-mcp', '.weather-mcp/locations.json']);
  });

  it.each([['a loop', 'analytics-salt'], ['a missing target folder', '../nowhere/salt']])(
    'analytics-salt: with %s the salt is in memory, and the link stays', (_, text) => {
      fs.mkdirSync(config);
      const link = join(config, 'analytics-salt');
      fs.symlinkSync(text, link);
      const first = loadAnalyticsConfig().salt;
      expect(first).toMatch(HEX64);
      expect(loadAnalyticsConfig().salt).not.toBe(first);
      expect(fs.readlinkSync(link)).toBe(text);
      expect(listing()).toEqual(['.weather-mcp', '.weather-mcp/analytics-salt']);
    }
  );

  /** `link` as the first of `links` relative links, the last of them to `end`. */
  function chain(link: string, links: number, end: string): void {
    for (let i = 1; i < links; i++) fs.symlinkSync(`hop${i + 1}`, i === 1 ? link : join(config, `hop${i}`));
    fs.symlinkSync(end, join(config, `hop${links}`));
  }

  it('locations.json: a chain of 31 links is written, one of 32 is refused', () => {
    for (const [links, name] of [[31, 'written'], [32, 'kept']] as const) {
      fs.rmSync(config, { recursive: true, force: true });
      fs.mkdirSync(config);
      chain(join(config, 'locations.json'), links, name);
      fs.writeFileSync(join(config, name), '{}');
      const save = (): unknown => new LocationStore().set('home', SEATTLE);
      if (links === 31) save();
      else expect(save).toThrow(LocationStoreWriteError);
      expect(new LocationStore().count()).toBe(links === 31 ? 1 : 0);
      expect(leftovers()).toEqual([]);
    }
  });

  it('analytics-salt: a chain of 31 links is written, one of 32 is not', () => {
    for (const [links, name] of [[31, 'written'], [32, 'kept']] as const) {
      fs.rmSync(config, { recursive: true, force: true });
      fs.mkdirSync(config);
      chain(join(config, 'analytics-salt'), links, name);
      fs.writeFileSync(join(config, name), '');
      const salt = loadAnalyticsConfig().salt;
      expect(salt).toMatch(HEX64);
      expect(fs.readFileSync(join(config, name), 'utf8')).toBe(links === 31 ? salt : '');
      expect(loadAnalyticsConfig().salt === salt).toBe(links === 31);
      expect(leftovers()).toEqual([]);
    }
  });

  // Linux only: macOS refuses a file name that is not UTF-8.
  it.skipIf(process.platform !== 'linux').each(['locations.json', 'analytics-salt'])(
    '%s: a link to a name that is not UTF-8 is not written, and nor is the file that the name reads as', file => {
      fs.mkdirSync(config);
      const init = file === 'locations.json' ? '{}' : '';
      const real = Buffer.concat([Buffer.from(join(config, 'target-')), Buffer.from([0xff])]);
      const other = join(config, 'target-\uFFFD');
      fs.writeFileSync(real, init);
      fs.writeFileSync(other, SENTINEL);
      const link = join(config, file);
      fs.symlinkSync(real, link);

      if (file === 'locations.json') {
        expect(() => new LocationStore().set('home', SEATTLE)).toThrow(LocationStoreWriteError);
        expect(new LocationStore().count()).toBe(0);
      } else {
        const salt = loadAnalyticsConfig().salt;
        expect(salt).toMatch(HEX64);
        expect(loadAnalyticsConfig().salt).not.toBe(salt);
      }
      expect(fs.readFileSync(other, 'utf8')).toBe(SENTINEL);
      expect(fs.readFileSync(real, 'utf8')).toBe(init);
      expect(isLink(link)).toBe(true);
      expect(fs.readdirSync(config)).toHaveLength(3);
    }
  );

  it('a link to a name that holds the character U+FFFD itself is written', () => {
    fs.mkdirSync(config);
    fs.symlinkSync('store-\uFFFD-é', join(config, 'locations.json'));
    new LocationStore().set('home', SEATTLE);
    expect(JSON.parse(fs.readFileSync(join(config, 'store-\uFFFD-é'), 'utf8')).home.name).toBe(SEATTLE.name);
  });

  it('the walk ends at a loop, and names the path that it began with', () => {
    const link = join(home, 'loop');
    fs.symlinkSync('loop', link);
    expect(() => resolveWriteTarget(link)).toThrow(`Symlink chain too deep at ${link}`);
  });
});
