/**
 * A lightning request for a small radius, through the real service: it subscribes to the tiles of
 * the 50 km that the safety level looks at, and its coverage and its refused tiles are those of
 * that circle. `lightning-level-scope.test.ts` covers the texts and the numbers of the handler.
 *
 * The real service and handlers run over the shared fake client, from one module registry (G21).
 * Fake timers go on before the import, and time moves only by `advanceTimersByTimeAsync` (G107, G133).
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createFakeMqttClient, type FakeMqttClient, type FakeSubscribeCallback } from '../helpers/fakeMqttClient.js';
import { monotonicWithDate } from '../helpers/monotonicClock.js';

interface Place {
  latitude: number;
  longitude: number;
}

/** Tiles c22, c23, c28 and c29, for 50.05 km and for 100 km alike. */
const SEATTLE: Place = { latitude: 47.6062, longitude: -122.3321 };
const SEATTLE_TOPICS = [
  'blitzortung/1.1/c/2/2/#', 'blitzortung/1.1/c/2/3/#', 'blitzortung/1.1/c/2/8/#', 'blitzortung/1.1/c/2/9/#'
];
/** Tiles dr4 and dr5 for 50.05 km; dr577, dr57k, dr57e and dr57s for 2 km. */
const COAST: Place = { latitude: 40.0, longitude: -74.0 };
const COAST_TOPICS = ['blitzortung/1.1/d/r/4/#', 'blitzortung/1.1/d/r/5/#'];
const MINUTE = 60_000;
const T0 = Date.parse('2026-06-15T18:00:00.000Z');

const SCOPE_START = '*The safety level looks at';
const UNKNOWN = '## ⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)';
const LIMITED = '## 🟢 Safety Status: SAFE (LIMITED DATA)';
const JUST_STARTED = '## ⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)';
const SAFE = '## 🟢 Safety Status: SAFE';

async function arrange(grantFor: (topic: string) => number = () => 0) {
  const client = createFakeMqttClient({ grantFor });
  vi.resetModules();
  vi.doMock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));
  const { blitzortungService } = await import('../../src/services/blitzortung.js');
  const { handleGetLightningActivity } = await import('../../src/handlers/lightningHandler.js');
  const { handleGetWeatherSummary } = await import('../../src/handlers/weatherSummaryHandler.js');
  const { logger } = await import('../../src/utils/logger.js');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  /** Start a report and let its 10 s collection window finish. */
  const report = async (place: Place, request: { radius?: number; timeWindow?: number }): Promise<string> => {
    const pending = handleGetLightningActivity({ ...place, ...request }, {} as never, {} as never);
    await vi.advanceTimersByTimeAsync(10_000);
    return (await pending).content[0].text;
  };
  const summary = async (place: Place): Promise<string> => {
    const pending = handleGetWeatherSummary(
      { ...place, include: ['lightning'] }, {} as never, {} as never, {} as never, {} as never, {} as never
    );
    await vi.advanceTimersByTimeAsync(10_000);
    return (await pending).content[0].text;
  };
  return { client, service: blitzortungService, report, summary };
}

function heading(text: string): string {
  return text.split('\n').find(line => line.includes('Safety Status:')) ?? '';
}

function topics(client: FakeMqttClient): string[] {
  return client.subscribe.mock.calls.flatMap(call => call[0]).sort();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0);
  monotonicWithDate();
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
});

// Each test imports the server's modules anew: about 1 s, and over the default 5 s on a busy machine.
describe('a 2 km lightning request, through the real service', { timeout: 30_000 }, () => {
  it('subscribes to the tiles of 50 km and to none finer, and reports a strike 3 km away', async () => {
    const { client, report } = await arrange();
    await report(COAST, { radius: 2 });
    expect(topics(client)).toEqual(COAST_TOPICS);

    client.emit('message', 'topic', Buffer.from(JSON.stringify({ lat: 40.027, lon: -74, time: Date.now() })));
    const text = await report(COAST, { radius: 2 });

    expect(heading(text)).toBe('## 🔴 Safety Status: EXTREME');
    expect(text).toContain('*The nearest strike, 3.0 km away and 0.2 minutes ago, is outside the 2 km you asked for, ');
    expect(text).toContain('**Total Strikes:** 0\n');
  });

  it('is UNKNOWN when the broker refuses one of those tiles', async () => {
    const { report } = await arrange(topic => (topic === 'blitzortung/1.1/d/r/4/#' ? 128 : 0));
    expect(heading(await report(COAST, { radius: 2 }))).toBe(UNKNOWN);
  });

  it('is UNKNOWN when the refusal answers another request for the same tiles', async () => {
    const { client, service, report } = await arrange();
    let answer: (() => void) | undefined;
    client.subscribe.mockImplementationOnce((asked: string[], cb: FakeSubscribeCallback) => {
      const granted = asked.map(topic => (topic === 'blitzortung/1.1/d/r/4/#' ? 128 : 0));
      answer = () => cb(Object.assign(new Error('Unspecified error'), { packet: { granted } }), [], { granted });
    });
    const prewarm = service.prewarmLocation(COAST.latitude, COAST.longitude, 50.05);
    await vi.advanceTimersByTimeAsync(1);
    expect(topics(client)).toEqual(COAST_TOPICS);

    const pending = report(COAST, { radius: 2 });
    await vi.advanceTimersByTimeAsync(1);
    // The query found the tiles asked for, so it sent nothing of its own
    expect(client.subscribe).toHaveBeenCalledTimes(1);
    expect(answer).toBeDefined();
    answer?.();
    await prewarm;

    expect(heading(await pending)).toBe(UNKNOWN);
  });

  it('is a plain SAFE once 30 minutes have been watched, and not before', async () => {
    const { client, report } = await arrange();
    expect(heading(await report(SEATTLE, { radius: 2, timeWindow: 5 }))).toBe(JUST_STARTED);
    await vi.advanceTimersByTimeAsync(29 * MINUTE);
    const before = await report(SEATTLE, { radius: 2, timeWindow: 5 });
    expect(heading(before)).toBe(LIMITED);
    expect(before).toContain('spans 29.3 of the last 30 minutes (since 2026-06-15T18:00:00.000Z)');
    await vi.advanceTimersByTimeAsync(MINUTE);
    // A strike far away: without a sign of life from the feed the answer is not SAFE
    client.emit('message', 'topic', Buffer.from(JSON.stringify({ lat: 40.7128, lon: -74.006, time: Date.now() })));
    expect(heading(await report(SEATTLE, { radius: 2, timeWindow: 5 }))).toBe(SAFE);
  });

  it('has just started after a reconnect, and says why', async () => {
    const { client, report } = await arrange();
    await report(SEATTLE, { radius: 2, timeWindow: 5 });
    await vi.advanceTimersByTimeAsync(40 * MINUTE);
    client.emit('close');
    client.emit('connect');
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    const text = await report(SEATTLE, { radius: 2, timeWindow: 5 });
    expect(heading(text)).toBe(JUST_STARTED);
    expect(text).toContain('spans 6.2 of the last 30 minutes');
    expect(text).toContain('feed dropped and was re-established.');
  });

  it('is limited with a full strike buffer, and says why', async () => {
    const { client, report } = await arrange();
    await report(SEATTLE, { radius: 2, timeWindow: 5 });
    await vi.advanceTimersByTimeAsync(40 * MINUTE);
    const time = Date.now();
    for (let i = 0; i <= 10_000; i++) {
      client.emit('message', 'topic', Buffer.from(JSON.stringify({ lat: 40.7128, lon: -74.006 + i * 1e-6, time })));
    }
    await vi.advanceTimersByTimeAsync(6 * MINUTE);
    const text = await report(SEATTLE, { radius: 2, timeWindow: 5 });
    expect(heading(text)).toBe(LIMITED);
    expect(text).toContain('spans 6.2 of the last 30 minutes');
    expect(text).toContain('the server keeps at most 10,000 strikes');
  });

  it('uses the tiles and the coverage of a place pre-warmed at 100 km', async () => {
    const { client, service, report } = await arrange();
    await service.prewarmLocation(SEATTLE.latitude, SEATTLE.longitude, 100);
    expect(topics(client)).toEqual(SEATTLE_TOPICS);
    await vi.advanceTimersByTimeAsync(20 * MINUTE);

    const text = await report(SEATTLE, { radius: 2 });

    expect(client.subscribe).toHaveBeenCalledTimes(1);
    expect(text).toContain('spans 20.2 of the requested 60 minutes (since 2026-06-15T18:00:00.000Z)');
  });
});

it('get_weather_summary has no line about what the level looks at', async () => {
  const { summary, report } = await arrange();
  const text = await summary(SEATTLE);
  expect(heading(text)).toBe(JUST_STARTED);
  expect(text).not.toContain(SCOPE_START);
  // The same place with a small radius does have it
  expect(await report(SEATTLE, { radius: 2 })).toContain(SCOPE_START);
});
