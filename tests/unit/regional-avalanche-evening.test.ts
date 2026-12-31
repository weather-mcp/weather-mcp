/**
 * AINEVA's two files in the evening through the real client with its real deadline (src/services/regionalAvalanche.ts). Only
 * the transport under the deadline is false, so a file can hang and no test reaches the network.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

const { transport } = vi.hoisted(() => ({ transport: { answer: undefined as undefined | ((url: string) => Promise<unknown>) } }));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  const { withRequestDeadline } = await import('../../src/utils/httpDeadline.js');
  const create = (config?: Record<string, unknown>) => actual.default.create({
    ...config,
    adapter: withRequestDeadline((async (request: InternalAxiosRequestConfig) =>
      ({ status: 200, statusText: '', headers: {}, config: request, data: await transport.answer!(request.url!) }) as AxiosResponse) as AxiosAdapter)
  });
  return { ...actual, default: Object.assign(Object.create(null), actual.default, { create }) };
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { MeteoAlarmRequestError, type MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { RegionalAvalancheService } from '../../src/services/regionalAvalanche.js';
import { logger } from '../../src/utils/logger.js';
import { alertNoteOf } from '../../src/utils/unreadParts.js';
import { warningList } from '../helpers/meteoAlarmAnswer.js';
import { CORTINA, ITALY_EVENING, SOUTH_TYROL_TRENTINO, recordedCaaml } from '../helpers/regionalAvalancheFixture.js';

const never = () => new Promise<never>(() => undefined);
const isLatest = (url: string): boolean => url.includes('/latest/');

beforeEach(() => {
  vi.useFakeTimers({ now: ITALY_EVENING });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a file that hangs', () => {
  it("is given up after 3 seconds when it is today's, and the latest one is the answer", async () => {
    transport.answer = async url => (isLatest(url) ? recordedCaaml('venetoLatest') : never());
    let list: unknown;
    const pending = new RegionalAvalancheService().getBulletin('IT-34').then(value => { list = value; });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(list).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(list).toMatchObject({ todayUnread: 'timed out', whole: true });
  });

  it('is waited for as long as before when it is the latest one', async () => {
    transport.answer = never;
    let failure: unknown;
    const pending = new RegionalAvalancheService({ timeout: 20_000 }).getBulletin('IT-34').catch((error: unknown) => { failure = error; });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(failure).toMatchObject({ reason: 'timed out' });
  });
});

describe('get_alerts for Cortina', () => {
  const answerOf = (getWarnings: MeteoAlarmService['getWarnings'], withAvalanche = true, point = CORTINA) => handleGetAlerts(
    { ...point, detail: 'summary' }, {} as NOAAService, {} as LocationStore, {} as GeocodingService, { getWarnings } as MeteoAlarmService, undefined,
    { reverseCountry: async () => 'it' },
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    withAvalanche ? new RegionalAvalancheService() : undefined
  );
  const ask = async (getWarnings: MeteoAlarmService['getWarnings'], withAvalanche = true): Promise<string> =>
    (await answerOf(getWarnings, withAvalanche)).content.map(({ text }) => text).join('');

  it.each([
    ['one service fails and the other hangs', true, undefined],
    ['both hang, so their requests still run', false, true]
  ])('lets the summary ask again, or not, when %s', async (_name, oneFails, additionBusy) => {
    transport.answer = async url => {
      if (oneFails && url.includes('IT-32-TN')) throw new Error('refused');
      return never();
    };
    const pending = answerOf(async () => warningList([]), true, SOUTH_TYROL_TRENTINO);
    await vi.advanceTimersByTimeAsync(6_000);
    const note = alertNoteOf(await pending);
    expect(note?.parts.find(({ name }) => name === 'regional-avalanche')).toMatchObject({ isAddition: true, missing: 1 });
    expect(note?.additionBusy).toBe(additionBusy);
  });

  it("has tomorrow's level and the reason, when today's file hangs", async () => {
    transport.answer = async url => (isLatest(url) ? recordedCaaml('venetoLatest') : never());
    let text = '';
    const pending = ask(async () => warningList([])).then(answer => { text = answer; });
    await vi.advanceTimersByTimeAsync(3_000);
    await pending;
    expect(text).toContain('3 Considerable above 2,200 m, 2 Moderate below 2,200 m, valid from 2026-12-29 12:00 AM to 2026-12-30 12:00 AM local time; the bulletin for today could not be read (see the note below).');
    expect(text).toContain('⚠️ **The bulletin for today could not be read (timed out), so a warning may be in force now. This is not an all-clear.**');
    expect(text).not.toContain('✅');
  });

  it('is the error of MeteoAlarm at once, when both files hang', async () => {
    transport.answer = never;
    const down = async () => Promise.reject(new MeteoAlarmRequestError('MeteoAlarm API server error (status 503)', true));
    const failure = async (withAvalanche: boolean) => ask(down, withAvalanche).then(() => 'answered', (error: unknown) => (error as Error).message);
    const today = await failure(false);
    expect(today).toContain('This is not an all-clear.');
    // No timer is advanced: a wait for the files would hang here.
    expect(await failure(true)).toBe(today);
    await vi.advanceTimersByTimeAsync(30_000);
  });
});
