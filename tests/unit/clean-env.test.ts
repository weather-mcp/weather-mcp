/**
 * Holds the list in `tests/setup/clean-env.ts` to the variables that the server reads.
 *
 * Two scans of the source text:
 * - every `process.env.NAME` in all of `src/`, the two entries included;
 * - every quoted name with an underscore in the modules that pass variable names as strings.
 *   Backticks are left out: there they quote names in comments.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  clearServerSettings,
  isServerSetting,
  SERVER_SETTING_NAMES,
  SERVER_SETTING_PREFIXES
} from '../setup/clean-env.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Where a variable name may be passed as a string. */
const QUOTED_NAME_TARGETS = ['src/config', 'src/analytics', 'src/utils/logger.ts', 'src/services/blitzortung.ts'];

/** Quoted names that are not variables, each with its reason. */
const NOT_A_VARIABLE = new Map([
  ['ERR_MODULE_NOT_FOUND', 'the Node error code for a missing optional package (blitzortung.ts)']
]);

function tsFiles(path: string): string[] {
  if (statSync(ROOT + path).isFile()) return [path];
  return readdirSync(ROOT + path, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => `${path}/${file}`);
}

function namesIn(paths: readonly string[], pattern: RegExp): Set<string> {
  const names = new Set<string>();
  for (const file of paths.flatMap(tsFiles)) {
    for (const match of readFileSync(ROOT + file, 'utf8').matchAll(pattern)) names.add(match[1]);
  }
  return names;
}

const directNames = namesIn(['src'], /process\.env\.([A-Za-z_]\w*)/g);
const quotedNames = namesIn(QUOTED_NAME_TARGETS, /['"]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)['"]/g);
const variableNames = [...new Set([...directNames, ...quotedNames])].filter((name) => !NOT_A_VARIABLE.has(name));

describe('the clean test environment', () => {
  it('clears every variable that the server reads', () => {
    expect(variableNames.filter((name) => !isServerSetting(name))).toEqual([]);
  });

  it('has no exception that matches nothing', () => {
    expect([...NOT_A_VARIABLE.keys()].filter((name) => !quotedNames.has(name))).toEqual([]);
  });

  it('reads a real list of names', () => {
    // 31 names when this was written.
    expect(variableNames.length).toBeGreaterThanOrEqual(25);
    expect(variableNames).toEqual(
      expect.arrayContaining([
        'CACHE_ENABLED',
        'WEATHER_TIME_FORMAT',
        'DOTENV_CONFIG_PATH',
        'ENABLED_TOOLS',
        // Read by the two entries only.
        'WEATHER_LIGHTNING_PREWARM'
      ])
    );
  });

  it('needs every prefix and every whole name in the list', () => {
    const unused = SERVER_SETTING_PREFIXES.filter(
      (prefix) =>
        !variableNames.some(
          (name) => SERVER_SETTING_PREFIXES.filter((p) => name.startsWith(p)).join() === prefix
        )
    );
    expect(unused).toEqual([]);
    expect(SERVER_SETTING_NAMES.filter((name) => !variableNames.includes(name))).toEqual([]);
  });

  it('removes the server settings and keeps everything else', () => {
    const kept = {
      PATH: '/usr/bin',
      HOME: '/home/you',
      TZ: 'UTC',
      HTTPS_PROXY: 'http://proxy.example:3128',
      ENABLED_TOOLS_X: 'x'
    };
    const env: Record<string, string | undefined> = {
      ...kept,
      CACHE_ENABLED: 'false',
      WEATHER_UNITS: 'metric',
      API_TIMEOUT_MS: '5000',
      LOG_LEVEL: '3',
      ANALYTICS_ENABLED: 'true',
      BLITZORTUNG_MQTT_URL: 'mqtt://broker.example',
      NCEI_TEST: 'x',
      FIRMS_MAP_KEY: 'x',
      GOOGLE_POLLEN_TEST: 'x',
      GOOGLE_WEATHER_TEST: 'x',
      DOTENV_CONFIG_PATH: '/opt/app/.env',
      ENABLED_TOOLS: 'basic'
    };
    clearServerSettings(env);
    expect(env).toEqual(kept);
  });

  it('no setup file imports from src/, except the language of dates', () => {
    const files = tsFiles('tests/setup');
    expect(files.length).toBeGreaterThanOrEqual(4);
    const imports = files.flatMap((file) =>
      [...readFileSync(ROOT + file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]*\/src\/[^'"]*)['"]/g)].map(
        (match) => `${file} imports ${match[1]}`
      )
    );
    // The config modules read the environment when they load, perhaps before clean-env.ts has run.
    // src/config/locale.ts may be imported, because it imports only Luxon and reads no setting.
    expect(imports).toEqual(['tests/setup/locale.ts imports ../../src/config/locale.js']);
    const locale = readFileSync(`${ROOT}src/config/locale.ts`, 'utf8');
    expect([...locale.matchAll(/^\s*(?:import|export)\b.*$/gm)].map(([line]) => line)).toEqual(["import { Settings } from 'luxon';"]);
    expect(locale).not.toMatch(/process\.env/);
  });
});
