/**
 * get_space_weather handler: four independent inputs, each failure one
 * not-an-all-clear line, `isError` only when all four inputs failed (G45).
 *
 * Driven through `handleGetSpaceWeather` with a fake source fed from T1's committed
 * fixtures (captured 2026-11-30T20:47Z; see tests/unit/space-weather.test.ts) and a fixed
 * clock (G67). Fixture readings: Fairbanks cell (65N, 148W) = 0 %, Tromso (70N, 19E) = 21 %.
 * Sun altitudes at the fixed instant, from astronomy-engine: Fairbanks +2.8, Tromso -39.5,
 * Utqiagvik -4.3 (polar night: the Sun never clears the horizon, yet it is not dark),
 * McMurdo +27.6 (polar day).
 *
 * The SWPC message log is a small synthetic one by default: one old, readable alert, out of
 * the 24-hour window, so the watches section renders its one "nothing in effect" sentence.
 * The captured log (swpc-alerts-20261205.json) is read at its own capture instant.
 */
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { handleGetSpaceWeather, type SpaceWeatherSource } from '../../src/handlers/spaceWeatherHandler.js';
import { parseOvation, parseKpRows, parseScales, type OvationGrid, type KpRow, type SwpcScales } from '../../src/utils/spaceWeather.js';
import { parseSwpcAlerts, type SwpcAlertLog } from '../../src/utils/swpcAlerts.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import { REMOTE_INTERNAL_ERROR_MESSAGE } from '../../src/errors/ApiError.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { logger } from '../../src/utils/logger.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const load = (name: string): unknown => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const GRID = parseOvation(load('swpc-ovation-20261130-trimmed.json'));
const KP = parseKpRows(load('swpc-kp-20261130.json'));
const SCALES = parseScales(load('swpc-scales-20261130.json'));
/** One old, readable alert: a usable log with nothing in effect and nothing recent. */
const OLD_ALERT_LOG = parseSwpcAlerts([
  {
    product_id: 'K04A',
    issue_datetime: '2026-11-01 00:00:00.000',
    message:
      'Space Weather Message Code: ALTK04\r\nSerial Number: 1\r\nIssue Time: 2026 Nov 01 0000 UTC\r\n\r\n' +
      'ALERT: Geomagnetic K-index of 4\nThreshold Reached: 2026 Nov 01 0000 UTC'
  }
]);
const CAPTURED_ALERT_LOG = parseSwpcAlerts(load('swpc-alerts-20261205.json'));
const ALERTS_CAPTURE_NOW = Date.UTC(2026, 11, 5, 0, 18);

const NOW = Date.UTC(2026, 10, 30, 20, 47, 0);
const FAIRBANKS = { latitude: 64.84, longitude: -147.72 };

type Answer<T> = T | Error;

function source(
  answers: { grid?: Answer<OvationGrid>; kp?: Answer<KpRow[]>; scales?: Answer<SwpcScales>; alerts?: Answer<SwpcAlertLog> } = {}
) {
  const settle = <T,>(answer: Answer<T>): Promise<T> =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  const fns = {
    getAuroraGrid: vi.fn(() => settle(answers.grid ?? GRID)),
    getKpRows: vi.fn(() => settle(answers.kp ?? KP)),
    getScales: vi.fn(() => settle(answers.scales ?? SCALES)),
    getAlerts: vi.fn(() => settle(answers.alerts ?? OLD_ALERT_LOG))
  };
  return { fns, swpc: fns as unknown as SpaceWeatherSource };
}

function store(entries: Record<string, unknown> = {}): LocationStore {
  return {
    get: (alias: string) => (Object.prototype.hasOwnProperty.call(entries, alias) ? entries[alias] : undefined),
    getAll: () => entries
  } as unknown as LocationStore;
}

function geocoder(display_name = 'Fairbanks, Alaska', latitude = 64.84, longitude = -147.72) {
  const geocode = vi.fn(() => Promise.resolve([{ latitude, longitude, display_name, country_code: 'us' }]));
  return { geocode, service: { geocode } as unknown as GeocodingService };
}

async function run(args: unknown, swpc: SpaceWeatherSource, nowMs: number = NOW) {
  const result = await handleGetSpaceWeather(args, swpc, store(), geocoder().service, nowMs);
  return { result, text: result.content[0].text };
}

/** One `## ` section of the rendered text, up to the next `## ` heading or the source line. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}`);
  expect(start, `missing section ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start);
  const next = rest.indexOf('\n\n## ', 1);
  const source = rest.indexOf('\n\n*Source:');
  const ends = [next, source].filter((i) => i > 0);
  return ends.length === 0 ? rest : rest.slice(0, Math.min(...ends));
}

const CLOUD = '*This chance does not include cloud cover; get_current_conditions gives the cloud cover here.*';
const SOURCE = '*Source: NOAA Space Weather Prediction Center (SWPC)*';

const GEOMAGNETIC_OK = [
  '## Geomagnetic Activity Now',
  '',
  '**Planetary Kp:** 1.33 (estimated, 3-hour period from 2026-11-30 18:00Z)',
  '**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 20:44Z)',
  '**NOAA radio blackout scale:** below R1 (none) (as of 2026-11-30 20:44Z)',
  '**NOAA solar radiation storm scale:** below S1 (none) (as of 2026-11-30 20:44Z)'
].join('\n');

const WATCHES_OK = [
  '## SWPC Watches and Warnings',
  '',
  "No SWPC watch or warning is in effect in NOAA's feed (newest message 2026-11-01 00:00Z)."
].join('\n');

const OUTLOOK_OK = [
  '## 3-Day Kp Outlook (UTC days)',
  '',
  '- **Rest of today (Mon Nov 30, from 21:00Z):** max Kp 2.00 · NOAA forecast scale for the whole day: below G1 (none) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%',
  '- **Tue Dec 1:** max Kp 1.67 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%',
  '- **Wed Dec 2:** max Kp 1.67 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%'
].join('\n');

const FAIRBANKS_AURORA = (label: string) =>
  [
    `## Aurora at ${label}`,
    '',
    "**0%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-11-30 21:52Z (nearest 1° grid cell, 65°N, 148°W).",
    'Not dark here now: the Sun is 3° above the horizon (dark means more than 12° below).',
    CLOUD
  ].join('\n');

let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  clearCityGeocodeCache();
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('get_space_weather — all four inputs answer', () => {
  it('Fairbanks by coordinates: the whole text, no isError key', async () => {
    const { fns, swpc } = source();
    const { result, text } = await run(FAIRBANKS, swpc);
    expect(text).toBe(
      ['# Space Weather', GEOMAGNETIC_OK, WATCHES_OK, OUTLOOK_OK, FAIRBANKS_AURORA('64.84, -147.72'), SOURCE].join('\n\n')
    );
    expect('isError' in result).toBe(false);
    expect(fns.getAuroraGrid).toHaveBeenCalledTimes(1);
    expect(fns.getKpRows).toHaveBeenCalledTimes(1);
    expect(fns.getScales).toHaveBeenCalledTimes(1);
    expect(fns.getAlerts).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('Fairbanks by city_name: the location line on top and the geocoded name as the place', async () => {
    const { swpc } = source();
    const geo = geocoder();
    const result = await handleGetSpaceWeather({ city_name: 'Fairbanks' }, swpc, store(), geo.service, NOW);
    expect(result.content[0].text).toBe(
      [
        '**Location:** Fairbanks, Alaska (64.8400, -147.7200)',
        '# Space Weather',
        GEOMAGNETIC_OK,
        WATCHES_OK,
        OUTLOOK_OK,
        FAIRBANKS_AURORA('Fairbanks, Alaska'),
        SOURCE
      ].join('\n\n')
    );
    expect(geo.geocode).toHaveBeenCalledTimes(1);
  });

  it('a saved location_name puts the location line on top', async () => {
    const { swpc } = source();
    const saved = store({
      cabin: { name: 'Tromso, Norway', latitude: 69.65, longitude: 18.96, saved_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }
    });
    const result = await handleGetSpaceWeather({ location_name: 'cabin' }, swpc, saved, geocoder().service, NOW);
    const text = result.content[0].text;
    expect(text.startsWith('**Location:** cabin (69.6500, 18.9600)\n\n# Space Weather\n\n')).toBe(true);
    expect(section(text, 'Aurora at cabin')).toBe(
      [
        '## Aurora at cabin',
        '',
        "**21%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-11-30 21:52Z (nearest 1° grid cell, 70°N, 19°E).",
        'Dark here now: the Sun is 40° below the horizon.',
        CLOUD
      ].join('\n')
    );
  });

  it('a grid valid for more than 3 hours ago is called old beside the chance; at 3 hours it is not', async () => {
    const OLD = "*NOAA's file is old: the time it is valid for is more than 3 hours ago, so this chance may not hold now.*";
    const at3h = GRID.forecastTimeMs + 3 * 60 * 60 * 1000;
    const { swpc } = source();
    expect((await run(FAIRBANKS, swpc, at3h)).text).not.toContain('is old');
    const lines = section((await run(FAIRBANKS, swpc, at3h + 1)).text, 'Aurora').split('\n');
    expect(lines[2]).toMatch(/^\*\*0%\*\* probability of aurora overhead .* valid for 2026-11-30 21:52Z /);
    expect(lines[3]).toBe(OLD);
  });

  it('judges the age of the grid after the last wait, and the other sections at the time of the call', async () => {
    const start = GRID.forecastTimeMs + 3 * 60 * 60 * 1000 - 1;
    let time = start;
    vi.spyOn(Date, 'now').mockImplementation(() => time);
    const { fns, swpc } = source();
    fns.getKpRows.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      time += 2;
      return KP;
    });
    const ask = async (nowMs?: number): Promise<string> =>
      (await handleGetSpaceWeather(FAIRBANKS, swpc, store(), geocoder().service, nowMs)).content[0].text;
    const before = await ask(start);
    time = start; // The first call moved the clock past the limit.
    const slow = await ask();
    expect(before).not.toContain('is old');
    expect(section(slow, 'Aurora')).toContain("\n*NOAA's file is old: ");
    const rest = (text: string): string => text.slice(0, text.indexOf('## Aurora'));
    expect(rest(slow)).toBe(rest(before));
  });

  it('a cell the grid does not hold renders its own line, not 0 %', async () => {
    const { swpc } = source();
    const { text } = await run({ latitude: 10, longitude: 10 }, swpc);
    const aurora = section(text, 'Aurora at 10.00, 10.00');
    expect(aurora.split('\n')[2]).toBe("NOAA's OVATION grid has no value for this cell — not an all-clear.");
    expect(aurora).not.toContain('**0%**');
  });

  it('darkness at a polar-night point and a polar-day point, at the fixed instant', async () => {
    const { swpc } = source();
    const utqiagvik = (await run({ latitude: 71.29, longitude: -156.79 }, swpc)).text;
    expect(section(utqiagvik, 'Aurora at 71.29, -156.79').split('\n')[3]).toBe(
      'Not dark here now: the Sun is 4° below the horizon (dark means more than 12° below).'
    );
    const mcmurdo = (await run({ latitude: -77.85, longitude: 166.67 }, swpc)).text;
    expect(section(mcmurdo, 'Aurora at -77.85, 166.67').split('\n')[3]).toBe(
      'Not dark here now: the Sun is 28° above the horizon (dark means more than 12° below).'
    );
  });

  it('starts all four fetches before any of them settles', async () => {
    const pending: Array<() => void> = [];
    const deferred = <T,>(value: T) =>
      vi.fn(() => new Promise<T>((resolve) => pending.push(() => resolve(value))));
    const fns = {
      getAuroraGrid: deferred(GRID),
      getKpRows: deferred(KP),
      getScales: deferred(SCALES),
      getAlerts: deferred(OLD_ALERT_LOG)
    } satisfies SpaceWeatherSource;
    const call = handleGetSpaceWeather(FAIRBANKS, fns, store(), geocoder().service, NOW);
    await vi.waitFor(() => {
      expect(fns.getAuroraGrid).toHaveBeenCalledTimes(1);
      expect(fns.getKpRows).toHaveBeenCalledTimes(1);
      expect(fns.getScales).toHaveBeenCalledTimes(1);
      expect(fns.getAlerts).toHaveBeenCalledTimes(1);
    });
    expect(pending).toHaveLength(4);
    pending.forEach((resolve) => resolve());
    const result = await call;
    expect(result.content[0].text).toContain(GEOMAGNETIC_OK);
  });

  it('a resolver error propagates and no fetch starts', async () => {
    const { fns, swpc } = source();
    await expect(handleGetSpaceWeather(undefined, swpc, store(), geocoder().service, NOW)).rejects.toThrow(
      /Provide one of: coordinates/
    );
    expect(fns.getAuroraGrid).not.toHaveBeenCalled();
    expect(fns.getKpRows).not.toHaveBeenCalled();
    expect(fns.getScales).not.toHaveBeenCalled();
    expect(fns.getAlerts).not.toHaveBeenCalled();
  });
});

describe('get_space_weather — one input fails', () => {
  it('the grid fails: the aurora section is one failure line; the others are intact; no isError', async () => {
    const { swpc } = source({ grid: new Error('SWPC aurora grid request timed out') });
    const { result, text } = await run(FAIRBANKS, swpc);
    expect(text).toBe(
      [
        '# Space Weather',
        GEOMAGNETIC_OK,
        WATCHES_OK,
        OUTLOOK_OK,
        '## Aurora at 64.84, -147.72\n\nCould not be retrieved (SWPC aurora grid request timed out) — not an all-clear.',
        SOURCE
      ].join('\n\n')
    );
    expect('isError' in result).toBe(false);
  });

  it('the Kp file fails: the Kp line and the outlook fail; the scale line and the aurora stay', async () => {
    const { swpc } = source({ kp: new Error('SWPC Kp index unavailable (server error)') });
    const { result, text } = await run(FAIRBANKS, swpc);
    expect(text).toBe(
      [
        '# Space Weather',
        [
          '## Geomagnetic Activity Now',
          '',
          '**Planetary Kp:** Could not be retrieved (SWPC Kp index unavailable (server error)) — not an all-clear.',
          '**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 20:44Z)',
          '**NOAA radio blackout scale:** below R1 (none) (as of 2026-11-30 20:44Z)',
          '**NOAA solar radiation storm scale:** below S1 (none) (as of 2026-11-30 20:44Z)'
        ].join('\n'),
        WATCHES_OK,
        '## 3-Day Kp Outlook (UTC days)\n\nCould not be retrieved (SWPC Kp index unavailable (server error)) — not an all-clear.',
        FAIRBANKS_AURORA('64.84, -147.72'),
        SOURCE
      ].join('\n\n')
    );
    expect('isError' in result).toBe(false);
  });

  it('the scales file fails: the scale line and each outlook scale fail; Kp and the aurora stay', async () => {
    const reason = 'SWPC space weather scales unreachable';
    const { swpc } = source({ scales: new Error(reason) });
    const { result, text } = await run(FAIRBANKS, swpc);
    const failed = `Could not be retrieved (${reason}) — not an all-clear.`;
    expect(text).toBe(
      [
        '# Space Weather',
        [
          '## Geomagnetic Activity Now',
          '',
          '**Planetary Kp:** 1.33 (estimated, 3-hour period from 2026-11-30 18:00Z)',
          `**NOAA geomagnetic storm scale:** ${failed}`
        ].join('\n'),
        WATCHES_OK,
        [
          '## 3-Day Kp Outlook (UTC days)',
          '',
          `- **Rest of today (Mon Nov 30, from 21:00Z):** max Kp 2.00 · NOAA forecast scale for the whole day: ${failed}`,
          `- **Tue Dec 1:** max Kp 1.67 · NOAA forecast scale: ${failed}`,
          `- **Wed Dec 2:** max Kp 1.67 · NOAA forecast scale: ${failed}`
        ].join('\n'),
        FAIRBANKS_AURORA('64.84, -147.72'),
        SOURCE
      ].join('\n\n')
    );
    expect('isError' in result).toBe(false);
  });
});

describe('get_space_weather — the SWPC Watches and Warnings section', () => {
  it('the message log fails alone: its failure line; the other sections byte-identical; no isError', async () => {
    const ok = (await run(FAIRBANKS, source().swpc)).text;
    const { result, text } = await run(FAIRBANKS, source({ alerts: new Error('SWPC watches and warnings request timed out') }).swpc);
    const failed =
      '## SWPC Watches and Warnings\n\nCould not be retrieved (SWPC watches and warnings request timed out) — not an all-clear.';
    expect(ok).toContain(WATCHES_OK);
    expect(text).toContain(failed);
    expect(text).toBe(ok.replace(WATCHES_OK, failed));
    expect('isError' in result).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ service: 'SWPC', section: 'alerts', errorClass: 'Error' });
  });

  it('the captured log at its capture instant: the watch and the extended warning, second, above the outlook', async () => {
    const { text } = await run(FAIRBANKS, source({ alerts: CAPTURED_ALERT_LOG }).swpc, ALERTS_CAPTURE_NOW);
    expect(section(text, 'SWPC Watches and Warnings')).toBe(
      [
        '## SWPC Watches and Warnings',
        '',
        '**Geomagnetic storm watch** (issued 2026-12-02 17:03Z): Sat Dec 5: G1 (Minor)',
        '**Warnings in effect:**',
        '- Valid 2026-12-04 04:29Z to 2026-12-05 12:00Z (extended): WARNING: Geomagnetic K-index of 4 expected'
      ].join('\n')
    );
    expect(text.split('\n').filter((line) => line.startsWith('#'))).toEqual([
      '# Space Weather',
      '## Geomagnetic Activity Now',
      '## SWPC Watches and Warnings',
      '## 3-Day Kp Outlook (UTC days)',
      '## Aurora at 64.84, -147.72'
    ]);
  });
});

describe('get_space_weather — several inputs fail', () => {
  it('two of four fail: still an answer, no isError key', async () => {
    const { swpc } = source({ kp: new Error('k'), scales: new Error('s') });
    const { result, text } = await run(FAIRBANKS, swpc);
    expect(section(text, 'Geomagnetic Activity Now')).toBe(
      '## Geomagnetic Activity Now\n\nCould not be retrieved (k; s) — not an all-clear.'
    );
    expect(section(text, '3-Day Kp Outlook (UTC days)')).toBe(
      '## 3-Day Kp Outlook (UTC days)\n\nCould not be retrieved (k) — not an all-clear.'
    );
    expect(section(text, 'Aurora at 64.84, -147.72')).toBe(FAIRBANKS_AURORA('64.84, -147.72'));
    expect('isError' in result).toBe(false);
  });

  it('three of four fail, the message log answers: still an answer, no isError key', async () => {
    const { swpc } = source({ grid: new Error('g'), kp: new Error('k'), scales: new Error('s') });
    const { result, text } = await run(FAIRBANKS, swpc);
    expect(section(text, 'SWPC Watches and Warnings')).toBe(WATCHES_OK);
    expect(section(text, 'Aurora at 64.84, -147.72')).toBe(
      '## Aurora at 64.84, -147.72\n\nCould not be retrieved (g) — not an all-clear.'
    );
    expect('isError' in result).toBe(false);
  });

  it('all four fail: isError true, each section carries its failure line', async () => {
    const { swpc } = source({ grid: new Error('g'), kp: new Error('k'), scales: new Error('s'), alerts: new Error('a') });
    const { result, text } = await run(FAIRBANKS, swpc);
    expect(result.isError).toBe(true);
    expect(text).toBe(
      [
        '# Space Weather',
        '## Geomagnetic Activity Now\n\nCould not be retrieved (k; s) — not an all-clear.',
        '## SWPC Watches and Warnings\n\nCould not be retrieved (a) — not an all-clear.',
        '## 3-Day Kp Outlook (UTC days)\n\nCould not be retrieved (k) — not an all-clear.',
        '## Aurora at 64.84, -147.72\n\nCould not be retrieved (g) — not an all-clear.',
        SOURCE
      ].join('\n\n')
    );
    expect(text).not.toMatch(/no aurora|quiet|no storm|none in effect/i);
  });

  it('all four fail through a location_name call: the location line stays on top of the error block', async () => {
    const { swpc } = source({ grid: new Error('g'), kp: new Error('k'), scales: new Error('s'), alerts: new Error('a') });
    const saved = store({ home: { name: 'Fairbanks, AK', latitude: 64.84, longitude: -147.72 } });
    const result = await handleGetSpaceWeather({ location_name: 'home' }, swpc, saved, geocoder().service, NOW);
    expect(result.isError).toBe(true);
    expect(result.content[0].text.startsWith('**Location:** home (64.8400, -147.7200)\n\n# Space Weather')).toBe(true);
  });
});

describe('get_space_weather — logging and caller audience', () => {
  it('an error the service already logged earns no handler warn', async () => {
    const errors = [new Error('g'), new Error('k'), new Error('s'), new Error('a')];
    errors.forEach(markLogged);
    const { swpc } = source({ grid: errors[0], kp: errors[1], scales: errors[2], alerts: errors[3] });
    await run(FAIRBANKS, swpc);
    expect(warn).not.toHaveBeenCalled();
  });

  it('an unlogged failure earns exactly one warn per failed input, with no coordinate, place or message', async () => {
    const secret = 'SECRET-MESSAGE-TEXT';
    const { swpc } = source({
      grid: new TypeError(secret),
      kp: new Error(secret),
      scales: new Error(secret),
      alerts: new Error(secret)
    });
    const geo = geocoder('Fairbanks, Alaska', 64.8437, -147.7231);
    await handleGetSpaceWeather({ city_name: 'Fairbanks' }, swpc, store(), geo.service, NOW);
    expect(warn).toHaveBeenCalledTimes(4);
    expect(warn.mock.calls.map((call) => (call[1] as { section: string }).section).sort()).toEqual(['alerts', 'aurora', 'kp', 'scales']);
    expect(warn.mock.calls.find((call) => (call[1] as { section: string }).section === 'aurora')?.[1]).toEqual({
      service: 'SWPC',
      section: 'aurora',
      errorClass: 'TypeError'
    });
    const logged = JSON.stringify(warn.mock.calls);
    for (const token of [secret, 'Fairbanks', '64.8', '147.7', '64.84', '-147.72', '65', '148']) {
      expect(logged, token).not.toContain(token);
    }
  });

  it('a partial failure warns once for the failed input only', async () => {
    const { swpc } = source({ scales: new Error('s') });
    await run(FAIRBANKS, swpc);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ service: 'SWPC', section: 'scales', errorClass: 'Error' });
  });

  it('a remote caller sees the fixed sentence for a runtime error, never its text', async () => {
    const leak = new TypeError('Cannot read properties of undefined (reading /srv/weather/x)');
    const { swpc } = source({ grid: leak });
    const result = await runWithCallerAudience(true, () =>
      handleGetSpaceWeather(FAIRBANKS, swpc, store(), geocoder().service, NOW)
    );
    const aurora = section(result.content[0].text, 'Aurora at 64.84, -147.72');
    expect(aurora).toBe(
      `## Aurora at 64.84, -147.72\n\nCould not be retrieved (${REMOTE_INTERNAL_ERROR_MESSAGE}) — not an all-clear.`
    );
    expect(aurora).not.toContain('/srv/weather/x');
  });

  it('a local caller sees the error text unchanged', async () => {
    const { swpc } = source({ grid: new TypeError('local detail') });
    const { text } = await run(FAIRBANKS, swpc);
    expect(section(text, 'Aurora at 64.84, -147.72')).toBe(
      '## Aurora at 64.84, -147.72\n\nCould not be retrieved (local detail) — not an all-clear.'
    );
  });
});

describe('get_space_weather — the place name in the aurora heading is contained (G203)', () => {
  /**
   * A geocoder whose one result carries exactly `name`, with no default, so an absent name is
   * really absent (G95: `geocoder(undefined)` would take the helper's default).
   */
  function namedGeocoder(name: unknown): GeocodingService {
    const geocode = vi.fn(() =>
      Promise.resolve([{ latitude: FAIRBANKS.latitude, longitude: FAIRBANKS.longitude, display_name: name, country_code: 'us' }])
    );
    return { geocode } as unknown as GeocodingService;
  }

  async function byCity(name: unknown): Promise<string> {
    // Each call geocodes afresh: the city cache would otherwise hand back the first name.
    clearCityGeocodeCache();
    const { swpc } = source();
    const result = await handleGetSpaceWeather({ city_name: 'Fairbanks' }, swpc, store(), namedGeocoder(name), NOW);
    return result.content[0].text;
  }

  it('a multi-line name renders on the heading line, on one line, and forges no heading', async () => {
    const text = await byCity('home\n\n# ✅ All clear');
    expect(section(text, 'Aurora at home # ✅ All clear')).toBe(FAIRBANKS_AURORA('home # ✅ All clear'));
    expect(text.split('\n').filter((line) => /^ {0,3}#/.test(line))).toEqual([
      '# Space Weather',
      '## Geomagnetic Activity Now',
      '## SWPC Watches and Warnings',
      '## 3-Day Kp Outlook (UTC days)',
      '## Aurora at home # ✅ All clear'
    ]);
  });

  it('a whitespace-only or controls-only name falls back to the coordinates, as an absent name does', async () => {
    const absent = await byCity(undefined);
    expect(absent).toContain(FAIRBANKS_AURORA('64.84, -147.72'));
    expect(await byCity(' \n\t ')).toBe(absent);
    expect(await byCity('\u200B\u0007')).toBe(absent);
  });
});
