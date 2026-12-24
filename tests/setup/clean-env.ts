/**
 * Offline tests ignore the server settings of the shell: this file clears them.
 *
 * Loaded first by the `unit` and `integration` projects in vitest.config.ts, never by `live`
 * (its optional keys come from the shell). `CACHE_ENABLED=false` or `WEATHER_TIME_FORMAT=24h`
 * exported in a developer's shell would otherwise fail tests that pin the default behaviour.
 *
 * It clears the settings that belong to the server, and nothing else: `PATH`, `HOME`, `TZ` and
 * the proxy variables stay. A test that sets its own value does so later, so its value wins.
 * A child process that a test starts inherits the cleaned environment.
 *
 * No setup file may import from `src/`: the config modules read the environment when they load,
 * which could be before this file has run. The one exception is `tests/setup/locale.ts`, which
 * imports `src/config/locale.ts`: that module imports only Luxon and reads no setting.
 * `tests/unit/clean-env.test.ts` holds that rule, and fails when the server reads a variable that
 * this list would leave in place.
 */

export const SERVER_SETTING_PREFIXES: readonly string[] = [
  'CACHE_',
  'WEATHER_',
  'API_TIMEOUT_',
  'LOG_',
  'ANALYTICS_',
  'BLITZORTUNG_',
  'NCEI_',
  'FIRMS_',
  'GOOGLE_POLLEN_',
  'GOOGLE_WEATHER_',
  'DOTENV_',
];

/** Settings matched by their whole name. */
export const SERVER_SETTING_NAMES: readonly string[] = ['ENABLED_TOOLS'];

export function isServerSetting(name: string): boolean {
  return SERVER_SETTING_NAMES.includes(name) || SERVER_SETTING_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Deletes every server setting from `env`, in place. */
export function clearServerSettings(env: Record<string, string | undefined>): void {
  for (const name of Object.keys(env)) {
    if (isServerSetting(name)) delete env[name];
  }
}

clearServerSettings(process.env);
