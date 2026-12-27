/**
 * The lightning answer when the feed shows no sign of life: 30 minutes watched, and no usable strike of
 * the last 30 minutes from any watched area. An open connection cannot tell a quiet sky from a feed that
 * has stopped, so the answer is not SAFE.
 *
 * The real service and handlers run over the shared fake client, from one module registry (G21). The fake
 * client passes on every message it is given. Fake timers go on before the import (G133), and
 * `setImmediate` stays real. `vi.setSystemTime` moves the clock and fires no timer, so no area is pruned.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createFakeMqttClient } from '../helpers/fakeMqttClient.js';
import type { CoverageStartBound } from '../../src/services/blitzortung.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const NEW_YORK = { lat: 40.7128, lon: -74.006 };
const MINUTE = 60_000;
const T0 = Date.parse('2026-06-15T18:00:00.000Z');

async function arrange() {
  const client = createFakeMqttClient();
  vi.resetModules();
  vi.doMock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));
  const { blitzortungService: service, FEED_SILENCE_MS } = await import('../../src/services/blitzortung.js');
  const lightning = await import('../../src/handlers/lightningHandler.js');
  const { handleGetWeatherSummary } = await import('../../src/handlers/weatherSummaryHandler.js');
  const { logger } = await import('../../src/utils/logger.js');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }

  /** Ask so that the answer is written `at` this moment: the query collects for 10 s first. */
  const answerAt = async <T>(at: number, start: () => Promise<T>): Promise<T> => {
    vi.setSystemTime(at - 10_000);
    const pending = start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Date.now()).toBe(at);
    return pending;
  };
  const report = async (at: number, request: { radius?: number; timeWindow?: number } = {}, place = SEATTLE) =>
    (await answerAt(at, () => lightning.handleGetLightningActivity(
      { ...place, ...request }, {} as never, {} as never
    ))).content[0].text;
  const summary = (at: number) => answerAt(at, () => handleGetWeatherSummary(
    { ...SEATTLE, include: ['lightning'] }, {} as never, {} as never, {} as never, {} as never, {} as never
  ));
  const send = (payload: unknown): void => {
    client.emit('message', 'topic', Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)));
  };
  /** What the service says about Seattle now, with no query. */
  const bound = (): { start: number | undefined; bound: CoverageStartBound } => {
    const out: CoverageStartBound = {};
    const start = service.getCoverageStart(SEATTLE.latitude, SEATTLE.longitude, 100, out);
    return { start: start?.getTime(), bound: out };
  };

  // Seattle is watched from T0
  await report(T0 + 10_000);
  return { client, service, lightning, logger, FEED_SILENCE_MS, answerAt, report, summary, send, bound };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
});

/** One message for each reason that the parser gives. */
const REFUSED: Array<[string, () => unknown]> = [
  ['oversize', () => 'x'.repeat(5_000)],
  ['not_json', () => '{'],
  ['not_object', () => [1]],
  ['bad_coordinate', () => ({ latitude: 47, longitude: -122, time: Date.now() })],
  ['bad_time', () => NEW_YORK],
  ['future', () => ({ ...NEW_YORK, time: Date.now() + 6 * MINUTE })]
];

describe('getCoverageStart says when no recent strike has come in', () => {
  it('uses 30 minutes', async () => {
    expect((await arrange()).FEED_SILENCE_MS).toBe(1_800_000);
  });

  it('says silent when nothing came, and leaves the start and its reason as they were', async () => {
    const { bound } = await arrange();
    vi.setSystemTime(T0 + 40 * MINUTE);
    expect(bound()).toEqual({ start: T0, bound: { boundedBy: 'subscription', noRecentStrike: 'silent' } });
  });

  it.each(REFUSED)('says refused after a message refused as %s', async (reason, message) => {
    const { bound, send, logger } = await arrange();
    vi.setSystemTime(T0 + 20 * MINUTE);
    send(message());
    expect(logger.warn).toHaveBeenCalledWith(
      'Lightning feed messages rejected', { rejected: { [reason]: 1 }, securityEvent: true }
    );
    vi.setSystemTime(T0 + 20 * MINUTE + 1_800_000);
    expect(bound().bound.noRecentStrike).toBe('refused');
    vi.setSystemTime(T0 + 20 * MINUTE + 1_800_001);
    expect(bound().bound.noRecentStrike).toBe('silent');
  });

  it('remembers a refusal apart from the counts that a warning clears', async () => {
    const { bound, send, logger } = await arrange();
    vi.mocked(logger.warn).mockClear();
    send('{');
    vi.setSystemTime(T0 + 2 * MINUTE);
    send('{');
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(bound().bound.noRecentStrike).toBe('refused');
  });

  it('takes the last refusal, also one that no warning named', async () => {
    const { bound, send, logger } = await arrange();
    vi.mocked(logger.warn).mockClear();
    vi.setSystemTime(T0 + MINUTE);
    send('{');
    vi.setSystemTime(T0 + 1.5 * MINUTE);
    send('{');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 31.25 * MINUTE);
    expect(bound().bound.noRecentStrike).toBe('refused');
  });

  it('counts a strike of exactly 30 minutes ago, and not one a millisecond older', async () => {
    const { bound, send } = await arrange();
    const struckAt = T0 + 20 * MINUTE;
    vi.setSystemTime(struckAt);
    send({ ...NEW_YORK, time: struckAt });
    vi.setSystemTime(struckAt + 1_800_000);
    expect(bound().bound).toEqual({ boundedBy: 'subscription' });
    vi.setSystemTime(struckAt + 1_800_001);
    expect(bound().bound.noRecentStrike).toBe('silent');
  });

  it('goes by the time of the strike, not by its arrival', async () => {
    const { bound, send } = await arrange();
    vi.setSystemTime(T0 + 50 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() - 40 * MINUTE });
    expect(bound().bound.noRecentStrike).toBe('silent');
  });

  it('keeps the newest strike when an older one comes later', async () => {
    const { bound, send } = await arrange();
    vi.setSystemTime(T0 + 50 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    send({ ...NEW_YORK, time: Date.now() - 40 * MINUTE });
    expect(bound().bound.noRecentStrike).toBeUndefined();
  });

  it('counts a strike dated 4 minutes ahead from its arrival', async () => {
    const { bound, send } = await arrange();
    const arrivedAt = T0 + 10 * MINUTE;
    vi.setSystemTime(arrivedAt);
    send({ ...NEW_YORK, time: arrivedAt + 4 * MINUTE });
    expect(bound().bound.noRecentStrike).toBeUndefined();
    vi.setSystemTime(arrivedAt + 31 * MINUTE);
    expect(bound().bound.noRecentStrike).toBe('silent');
  });

  it('trusts no mark ahead of a clock that was set back, and replaces it at the next strike', async () => {
    const { bound, send } = await arrange();
    vi.setSystemTime(T0 + 180 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    vi.setSystemTime(T0 + 60 * MINUTE);
    expect(bound()).toEqual({ start: T0, bound: { boundedBy: 'subscription', noRecentStrike: 'silent' } });
    send({ ...NEW_YORK, time: Date.now() });
    expect(bound().bound.noRecentStrike).toBeUndefined();
  });

  it('keeps a strike from before a reconnect as a sign of life', async () => {
    const { client, bound, send } = await arrange();
    vi.setSystemTime(T0 + 20 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    vi.setSystemTime(T0 + 40 * MINUTE);
    client.emit('close');
    client.emit('connect');
    vi.setSystemTime(T0 + 49 * MINUTE);
    expect(bound()).toEqual({ start: T0 + 40 * MINUTE, bound: { boundedBy: 'connection' } });
  });

  it('writes nothing for an area with no coverage start', async () => {
    const { client, service, bound } = await arrange();
    vi.setSystemTime(T0 + 40 * MINUTE);
    const elsewhere: CoverageStartBound = {};
    expect(service.getCoverageStart(-33.9, 151.2, 100, elsewhere)).toBeNull();
    expect(elsewhere).toEqual({});
    client.emit('close');
    expect(bound()).toEqual({ start: undefined, bound: {} });
  });
});
