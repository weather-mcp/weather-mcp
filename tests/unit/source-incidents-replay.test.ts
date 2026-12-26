/** `replay`, through the real probe runner, with invented services that log each request and send none. */

import { channel } from 'node:diagnostics_channel';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { registryDeps, runIncidents } from '../../scripts/sources/incidents/command.js';
import { LIMITED_MS } from '../../scripts/sources/incidents/replay.js';
import type { ProbeServices } from '../../scripts/sources/probe/probes.js';
import type { CommandResult } from '../../scripts/sources/history/command.js';
import type { HistoryState } from '../../scripts/sources/history/schema.js';
import type { SourceProductId } from '../../src/sources/schema.js';
import { COMMIT, OTHER_COMMIT, at, historyOf, outage } from '../helpers/sourceHistories.js';
import type { Step } from '../helpers/sourceHistories.js';

type Forecast = Awaited<ReturnType<ReturnType<ProbeServices['openMeteo']>['getForecast']>>;
/** It starts with the local date of the clock below. */
const FORECAST = {
  daily: { time: ['2026-12-02'], temperature_2m_max: [4], temperature_2m_min: [1] },
  daily_units: { temperature_2m_max: '°C', temperature_2m_min: '°C' },
} as unknown as Forecast;

let dir: string;
let store: string;
let asks: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-replay-'));
  store = join(dir, 'history.json');
  asks = [];
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Setting {
  readonly revision?: string | null;
  /** Milliseconds after hour 24 of the history, when the incident opened. */
  readonly afterMs?: number;
  /** Null: the request gets no answer. */
  readonly status?: number | null;
  readonly forecast?: unknown;
  readonly extra?: readonly string[];
}

function replay(state: HistoryState, incident: string, setting: Setting = {}): Promise<CommandResult> {
  writeFileSync(store, JSON.stringify(state));
  let clock = 0;
  const ask = async <T>(host: string, answer: T): Promise<T> => {
    asks.push(host);
    const request = { host, protocol: 'https:', socket: { encrypted: true } };
    channel('http.client.request.start').publish({ request });
    clock += 500;
    const statusCode = setting.status === undefined ? 200 : setting.status;
    if (statusCode === null) throw new Error('Open-Meteo API request failed');
    channel('http.client.response.finish').publish({ request, response: { statusCode, statusMessage: '', headers: {} } });
    if (statusCode !== 200) throw new Error(`returned status ${statusCode}`);
    return answer;
  };
  const nea = (): Promise<{ observedAtMs: number; stations: [] }> => ask('nea', { observedAtMs: 0, stations: [] });
  return runIncidents(['replay', '--store', store, '--incident', incident, ...(setting.extra ?? [])], {
    ...registryDeps(),
    readRevision: () => (setting.revision === undefined ? COMMIT : setting.revision),
    probe: {
      now: () => Date.parse(at(24)) + (setting.afterMs ?? 3_600_000) + clock,
      monotonicNow: () => clock,
      wait: async ms => {
        clock += ms;
      },
      services: {
        swob: () => ({ getReadingsNear: () => ask('eccc', []) }),
        nea: () => ({ getWbgt: nea, getRainfall: nea, getTemperature: nea, getHumidity: nea }),
        pegel: () => ({ getStationsNear: () => ask('pegel', []) }),
        openMeteo: () => ({
          getForecast: () => ask('api.open-meteo.com', (setting.forecast === undefined ? FORECAST : setting.forecast) as Forecast),
        }),
        cap: () => ({ getIndex: () => ask('cap', { entries: [], trimmed: false, dropped: 0 }) }),
        nve: () => ({ getRegions: () => ask('nve', { regions: [], whole: false, trimmed: false }) }),
        landslide: () => ({ getFeed: () => ask('nve', { items: [], overLimit: [] }) }),
      },
    },
  });
}

const idOf = (product: SourceProductId): string => `${product}@${at(0)}`;
const METEO = idOf('open-meteo-forecast');
const meteo = outage('open-meteo-forecast');

describe('replay: one probe, once', () => {
  it.each([
    ['eccc-swob', ['eccc', 'eccc', 'eccc']],
    ['pegelonline', ['pegel']],
    ['nea-rain', ['nea']],
    ['open-meteo-forecast', ['api.open-meteo.com']],
  ] as const)('%s', async (product, expected) => {
    const { exitCode } = await replay(historyOf(outage(product)), idOf(product));
    expect(exitCode).toBe(0);
    expect(asks).toEqual(expected);
  });

  it('writes nothing', async () => {
    const state = historyOf(meteo);
    await replay(state, METEO);
    expect(readdirSync(dir)).toEqual(['history.json']);
    expect(readFileSync(store, 'utf8')).toBe(JSON.stringify(state));
  });
});

describe('replay: the word', () => {
  it.each([
    ['healthy', {}, 'mixed', null, 'ok'],
    ['the same failure', { status: 503 }, 'corroborated', null, 'server-error'],
    ['another failure', { forecast: {} }, 'different', null, 'unusable-body'],
    ['a body of null', { forecast: null }, 'different', null, 'unusable-body'],
    ['no answer', { status: null }, 'unverified', 'no-evidence', 'no-host-answered'],
    ['a limit', { status: 429 }, 'unverified', 'no-evidence', 'rate-limited'],
  ] as const)('%s', async (_case, setting, word, unverifiedReason, reason) => {
    const json = await replay(historyOf(meteo), METEO, { ...setting, extra: ['--format', 'json', '--network', 'shared'] });
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual({
      replayVersion: 1,
      incident: METEO,
      product: 'open-meteo-forecast',
      word,
      unverifiedReason,
      network: 'shared',
      checkedAt: at(25),
      reason,
    });
    const text = await replay(historyOf(meteo), METEO, setting);
    expect(text).toMatchObject({ stderr: '', exitCode: 0 });
    expect(text.stdout.split('\n')[0]).toBe(`${METEO}: ${word}`);
    expect(text.stdout.endsWith(`\nThe check gave: ${reason}.\nNothing was written.\n`)).toBe(true);
  });

  it('prints the whole text', async () => {
    expect((await replay(historyOf(meteo), METEO, { extra: ['--network', 'separate'] })).stdout).toBe(
      `${METEO}: mixed\n` +
        'A second check at 2026-12-02 01:00 UTC found the source healthy. The incident stays open until the checks in the history are healthy again. The person who ran it says that the two networks were separate.\n' +
        'The check gave: ok.\nNothing was written.\n'
    );
  });
});

describe('replay: refused with no request', () => {
  it('a history that another command holds, with exit 3', async () => {
    writeFileSync(`${store}.lock`, '');
    const outcome = await replay(historyOf(meteo), METEO);
    expect(outcome).toMatchObject({ stdout: '', exitCode: 3 });
    expect(outcome.stderr).toMatch(/^The history is locked by /);
    expect(asks).toEqual([]);
  });

  const limited = (product: SourceProductId, hours = 24.5): Step => ({ hours, checks: { [product]: 'rate-limited' } });
  const rain = outage('nea-rain');
  const RAIN = idOf('nea-rain');

  it.each([
    ['an unknown incident', meteo, idOf('pegelonline'), {}, `Open incidents: ${METEO}.`],
    ['an ended incident', [...meteo, ...[30, 36].map(hours => ({ hours, checks: { 'open-meteo-forecast': 'ok' } }) as const)], METEO, {}, 'The history has no open incident.'],
    ['a URL', meteo, 'https://example.invalid/x', {}, 'no open incident with this ID'],
    ['another commit', meteo, METEO, { revision: OTHER_COMMIT }, `The last failure was on commit ${COMMIT},`],
    ['no commit here', meteo, METEO, { revision: null }, `The last failure was on commit ${COMMIT},`],
    ['no commit on record', meteo.map(step => ({ ...step, revision: null })), METEO, { revision: null }, 'is not on record'],
    ['another probe version', meteo.map(step => ({ ...step, probeVersion: 2 })), METEO, {}, 'in another way'],
    ['a failure more than 12 hours old', meteo, METEO, { afterMs: 43_200_001 }, 'more than 12 hours from now'],
    ['a limit on the product', [...meteo, limited('open-meteo-forecast')], METEO, {}, 'Try again after 2026-12-02 06:30 UTC.'],
    ['a limit on another product of the host', [...rain, limited('nea-wbgt')], RAIN, {}, 'too many requests'],
    ['a host that was limited earlier in the run', [...rain, { hours: 24.5, checks: { 'nea-rain': 'ok', 'nea-wbgt': 'host-rate-limited' } }], RAIN, {}, 'too many requests'],
  ] as const)('%s', async (_case, steps, incident, setting, words) => {
    const outcome = await replay(historyOf(steps), incident, setting);
    expect(outcome).toMatchObject({ stdout: '', exitCode: 2 });
    expect(outcome.stderr).toContain(words);
    expect(outcome.stderr.endsWith(' Nothing was asked.\n')).toBe(true);
    expect(outcome.stderr).not.toContain('example.invalid');
    expect(asks).toEqual([]);
  });

  it.each([
    ['the same incident with nothing in the way', rain, {}],
    ['a limit on another host', [...rain, limited('pegelonline')], {}],
    ['a newer answer from the host', [...rain, limited('nea-wbgt'), { hours: 24.75, checks: { 'nea-wbgt': 'ok' } }], {}],
    ['exactly 12 hours', rain, { afterMs: 43_200_000 }],
  ] as const)('the control: %s does ask', async (_case, steps, setting) => {
    expect((await replay(historyOf(steps), RAIN, setting)).exitCode).toBe(0);
    expect(asks).toEqual(['nea']);
  });

  it('a limit exactly 6 hours old still holds, and 1 ms more does not', async () => {
    expect(LIMITED_MS).toBe(21_600_000);
    const state = historyOf([...rain, limited('nea-wbgt', 25)]);
    expect((await replay(state, RAIN, { afterMs: 3_600_000 + 21_600_000 })).exitCode).toBe(2);
    expect(asks).toEqual([]);
    expect((await replay(state, RAIN, { afterMs: 3_600_000 + 21_600_001 })).exitCode).toBe(0);
    expect(asks).toEqual(['nea']);
  });
});
