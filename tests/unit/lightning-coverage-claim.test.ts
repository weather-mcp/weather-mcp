/**
 * The lightning answer claims coverage only for ground that was watched, driven through the real
 * `BlitzortungService` and the real handler.
 *
 * The fake client delivers every message it is given, subscribed or not, so `deliver` stands in
 * for the broker: it encodes the strike to its 12-character topic, as the live feed does, and
 * emits it only when a subscribed filter matches.
 *
 * Fake timers go on before the import (G133); time moves only by `advanceTimersByTimeAsync` (G107).
 * Service and handler come from one module registry (G21).
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { calculateDistance } from '../../src/utils/distance.js';
import { encode } from '../../src/vendor/ngeohash.js';
import { createFakeMqttClient, type FakeMqttClient } from '../helpers/fakeMqttClient.js';
import { monotonicWithDate } from '../helpers/monotonicClock.js';
import type { CoverageStartBound } from '../../src/services/blitzortung.js';

const SEATTLE = { lat: 47.6062, lon: -122.3321 };
/** The only tile the old tiler watched for Seattle at 50 km. */
const OLD_SEATTLE_TILE = 'c23';

async function importFresh(client: FakeMqttClient) {
  vi.resetModules();
  vi.doMock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));
  const { handleGetLightningActivity } = await import('../../src/handlers/lightningHandler.js');
  const { blitzortungService } = await import('../../src/services/blitzortung.js');
  const { logger } = await import('../../src/utils/logger.js');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  return { handleGetLightningActivity, service: blitzortungService };
}

type Handler = Awaited<ReturnType<typeof importFresh>>['handleGetLightningActivity'];

/** Wait, without moving the fake clock, until the query has subscribed. `setImmediate` is not faked. */
async function untilSubscribed(client: FakeMqttClient): Promise<void> {
  for (let i = 0; i < 200 && client.subscribe.mock.calls.length === 0; i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  expect(client.subscribe).toHaveBeenCalled();
}

/** The topic filters the client holds now: subscribed, and not unsubscribed since. */
function activeFilters(client: FakeMqttClient): Set<string> {
  const changes = [
    ...client.subscribe.mock.calls.map((call, i) => ({
      order: client.subscribe.mock.invocationCallOrder[i], topics: call[0], add: true
    })),
    ...client.unsubscribe.mock.calls.map((call, i) => ({
      order: client.unsubscribe.mock.invocationCallOrder[i], topics: call[0], add: false
    }))
  ].sort((a, b) => a.order - b.order);
  const filters = new Set<string>();
  for (const { topics, add } of changes) {
    for (const topic of topics) {
      if (add) {
        filters.add(topic);
      } else {
        filters.delete(topic);
      }
    }
  }
  return filters;
}

/** Publish a strike as the broker would. Returns whether a subscribed filter matched it. */
function deliver(client: FakeMqttClient, strike: { lat: number; lon: number; time: number }): boolean {
  const topic = `blitzortung/1.1/${encode(strike.lat, strike.lon, 12).split('').join('/')}`;
  const matched = [...activeFilters(client)].some(filter => {
    expect(filter.endsWith('/#')).toBe(true);
    return topic.startsWith(filter.slice(0, -1));
  });
  if (matched) {
    client.emit('message', topic, Buffer.from(JSON.stringify(strike)));
  }
  return matched;
}

function startReport(handler: Handler, area: { lat: number; lon: number }, radius: number) {
  return handler(
    { latitude: area.lat, longitude: area.lon, radius, timeWindow: 60 }, {} as never, {} as never
  );
}

async function textOf(report: ReturnType<typeof startReport>): Promise<string> {
  await vi.advanceTimersByTimeAsync(11_000);
  return (await report).content.map(c => c.text).join('\n');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(new Date('2026-06-15T18:00:00.000Z'));
  monotonicWithDate();
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
});

describe('Lightning coverage claim: the whole search circle is watched', () => {
  it('reports a strike 2.4 km from Seattle in a tile whose centre is outside the circle', async () => {
    const client = createFakeMqttClient();
    const { handleGetLightningActivity } = await importFresh(client);
    const strike = { lat: SEATTLE.lat, lon: -122.3641, time: Date.now() };
    expect(calculateDistance(SEATTLE.lat, SEATTLE.lon, strike.lat, strike.lon)).toBeCloseTo(2.4, 1);
    expect(encode(strike.lat, strike.lon, 3)).toBe('c22');
    expect(encode(strike.lat, strike.lon, 3)).not.toBe(OLD_SEATTLE_TILE);

    const report = startReport(handleGetLightningActivity, SEATTLE, 50);
    await untilSubscribed(client);
    expect([...activeFilters(client)].sort()).toEqual([
      'blitzortung/1.1/c/2/2/#', 'blitzortung/1.1/c/2/3/#',
      'blitzortung/1.1/c/2/8/#', 'blitzortung/1.1/c/2/9/#'
    ]);

    // Control: the broker does not send a strike from ground nobody asked for
    expect(deliver(client, { lat: 40.7128, lon: -74.006, time: Date.now() })).toBe(false);
    expect(deliver(client, strike)).toBe(true);

    const text = await textOf(report);
    expect(text).toContain('**Total Strikes:** 1\n');
    expect(text).toContain('**Nearest Strike:** 2.4 km away');
    expect(text).toContain('EXTREME DANGER: Lightning strike within 2.4 km.');
    expect(text).not.toContain('SAFE');
  });
});

const NEW_YORK = { lat: 40.7128, lon: -74.006 };
const MINUTE = 60_000;

/**
 * Fill the buffer past its limit of 10000: the oldest 1000 are removed. The strikes are in New York,
 * so a Seattle report stays SAFE. They go straight to the client, past the subscription filter.
 */
function overflow(client: FakeMqttClient, time: number): void {
  for (let i = 0; i <= 10000; i++) {
    const strike = { lat: NEW_YORK.lat, lon: NEW_YORK.lon + i * 1e-6, time };
    client.emit('message', 'topic', Buffer.from(JSON.stringify(strike)));
  }
}

describe('Lightning coverage claim: a full buffer shortens the watched time', () => {
  /** Connect and subscribe Seattle at the start time, and let that first report finish. */
  async function watchSeattle() {
    const client = createFakeMqttClient();
    const { handleGetLightningActivity, service } = await importFresh(client);
    const subscribedAt = Date.now();
    const first = startReport(handleGetLightningActivity, SEATTLE, 50);
    await untilSubscribed(client);
    await textOf(first);
    const coverage = (area = SEATTLE) => {
      const bound: CoverageStartBound = {};
      const start = service.getCoverageStart(area.lat, area.lon, 50, bound);
      return { start: start?.getTime(), boundedBy: bound.boundedBy };
    };
    return { client, handleGetLightningActivity, service, subscribedAt, coverage };
  }

  it('starts one millisecond after the newest dropped strike', async () => {
    const { client, subscribedAt, coverage } = await watchSeattle();
    expect(coverage()).toEqual({ start: subscribedAt, boundedBy: 'subscription' });

    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    const droppedAt = Date.now() - MINUTE;
    overflow(client, droppedAt);

    expect(coverage()).toEqual({ start: droppedAt + 1, boundedBy: 'buffer' });
  });

  it.each([
    { after: 60 * MINUTE, limited: true },
    { after: 60 * MINUTE + 1, limited: false }
  ])('reports limited data = $limited at $after ms after the dropped strike', async ({ after, limited }) => {
    const { client, handleGetLightningActivity, subscribedAt } = await watchSeattle();
    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    const droppedAt = Date.now();
    overflow(client, droppedAt);

    // The handler reads the clock after the 10 s collection wait
    vi.setSystemTime(droppedAt + after - 10_000);
    // A strike far away shows that the feed lives, so only the buffer decides
    client.emit('message', 'topic', Buffer.from(JSON.stringify({ ...NEW_YORK, time: Date.now() })));
    const report = startReport(handleGetLightningActivity, SEATTLE, 50);
    await vi.advanceTimersByTimeAsync(10_000);
    const text = (await report).content.map(c => c.text).join('\n');

    expect(Date.now()).toBe(droppedAt + after);
    expect(text).toContain('SAFE');
    expect(text.includes('(LIMITED DATA)')).toBe(limited);
  });

  it('limits a drop dated 4 minutes ahead to now', async () => {
    const { client, subscribedAt, coverage } = await watchSeattle();
    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    overflow(client, Date.now() + 4 * MINUTE);

    expect(coverage()).toEqual({ start: Date.now(), boundedBy: 'buffer' });
  });

  it('gives the connection when a reconnect is later than the drop', async () => {
    const { client, subscribedAt, coverage } = await watchSeattle();
    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    overflow(client, Date.now());

    vi.setSystemTime(subscribedAt + 30 * MINUTE);
    client.emit('close');
    client.emit('connect');

    expect(coverage()).toEqual({ start: subscribedAt + 30 * MINUTE, boundedBy: 'connection' });
  });

  it('gives the subscription when an area was subscribed after the drop', async () => {
    const { client, handleGetLightningActivity, subscribedAt, coverage } = await watchSeattle();
    vi.setSystemTime(subscribedAt + 20 * MINUTE);
    overflow(client, Date.now());

    vi.setSystemTime(subscribedAt + 30 * MINUTE);
    await textOf(startReport(handleGetLightningActivity, { lat: -31.5234375, lon: -150 }, 50));

    expect(coverage({ lat: -31.5234375, lon: -150 })).toEqual({
      start: subscribedAt + 30 * MINUTE, boundedBy: 'subscription'
    });
  });

  it('does not name the buffer when the drop ties with the subscription', async () => {
    const { client, handleGetLightningActivity, subscribedAt, coverage } = await watchSeattle();
    // Subscribed later than the connect, so only the stamp ties with the drop
    const area = { lat: -31.5234375, lon: -150 };
    const laterStamp = subscribedAt + 20 * MINUTE;
    vi.setSystemTime(laterStamp);
    const report = startReport(handleGetLightningActivity, area, 50);
    await textOf(report);
    overflow(client, laterStamp);

    expect(coverage(area)).toEqual({ start: laterStamp + 1, boundedBy: 'subscription' });
  });

  it('does not name the buffer when the drop ties with the connect', async () => {
    const { client, subscribedAt, coverage } = await watchSeattle();
    const reconnectedAt = subscribedAt + 20 * MINUTE;
    vi.setSystemTime(reconnectedAt);
    client.emit('close');
    client.emit('connect');
    overflow(client, reconnectedAt);
    vi.setSystemTime(reconnectedAt + MINUTE);

    expect(coverage()).toEqual({ start: reconnectedAt + 1, boundedBy: 'connection' });
  });
});

/** About 2.4 km from Seattle. */
const NEAR = { lat: SEATTLE.lat, lon: -122.3641 };
/** 80.0 km north of Seattle: inside a 100 km radius, outside the 50 km threshold of the SAFE level. */
const FAR = { lat: 48.3257, lon: SEATTLE.lon };

const BUFFER_WHY =
  '*Why: the server keeps at most 10,000 strikes for all the areas it watches. That limit was reached, ' +
  'and the oldest strikes were removed, so coverage of this area starts after the newest strike that was removed.*';
const SAFE_LIMITED = '## 🟢 Safety Status: SAFE (LIMITED DATA)\n';

/** The limited-coverage block (caveat, blank, Why line) of a report; throws when there is none. */
function limitedBlock(text: string): { caveat: string; why: string } {
  const match = /^(⚠️ \*\*Limited monitoring coverage:\*\*[^\n]*)\n\n(\*Why: [^\n]*\*)$/m.exec(text);
  if (match === null) {
    throw new Error('no limited-coverage block in the report');
  }
  return { caveat: match[1], why: match[2] };
}

/** The one-line verdict under the safety heading. */
function verdictOf(text: string): string {
  const match = /^## [^\n]*Safety Status: [^\n]*\n\n([^\n]*)\n/m.exec(text);
  if (match === null) {
    throw new Error('no safety heading in the report');
  }
  return match[1];
}

describe('Lightning coverage claim: the report names the full buffer', () => {
  /**
   * Watch Seattle at 100 km, the radius the summary uses. After 20 minutes a strike lands 2.4 km
   * away, and one minute later a storm in New York fills the buffer and pushes it out.
   */
  async function watchThenOverflow() {
    const client = createFakeMqttClient();
    const { handleGetLightningActivity } = await importFresh(client);
    // Same registry as the lightning handler (G21)
    const { getLightningActivity } = await import('../../src/handlers/lightningHandler.js');
    const { handleGetWeatherSummary } = await import('../../src/handlers/weatherSummaryHandler.js');
    const tool = () => textOf(startReport(handleGetLightningActivity, SEATTLE, 100));
    const summary = () => textOf(handleGetWeatherSummary(
      { latitude: SEATTLE.lat, longitude: SEATTLE.lon, include: ['lightning'] },
      {} as never, {} as never, {} as never, {} as never, {} as never
    ));

    const first = startReport(handleGetLightningActivity, SEATTLE, 100);
    await untilSubscribed(client);
    await textOf(first);
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    expect(deliver(client, { ...NEAR, time: Date.now() })).toBe(true);
    // Control: the strike is in the buffer until the storm pushes it out
    expect(await tool()).toContain('EXTREME DANGER: Lightning strike within 2.4 km.');

    await vi.advanceTimersByTimeAsync(MINUTE);
    const droppedAt = Date.now();
    overflow(client, droppedAt);
    return { client, handleGetLightningActivity, getLightningActivity, tool, summary, droppedAt };
  }

  it.each(['tool', 'summary'] as const)('names the limit when a near strike was removed, through the %s', async path => {
    const arranged = await watchThenOverflow();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    const text = await arranged[path]();

    expect(text).toContain(SAFE_LIMITED);
    expect(text).toContain('**Total Strikes:** 0\n');
    expect(verdictOf(text)).toBe(
      'No lightning strikes observed during the limited monitoring period. ' +
      'This does NOT confirm the absence of lightning activity.'
    );
    const block = limitedBlock(text);
    expect(block.why).toBe(BUFFER_WHY);
    expect(block.caveat).toContain(
      `spans 5.2 of the requested 60 minutes (since ${new Date(arranged.droppedAt + 1).toISOString()}). ` +
      'An absence of strikes in this report does not confirm an absence of lightning. '
    );
    expect(text.match(/\*Why: /g)).toHaveLength(1);
    expect(text).not.toContain('first lookup');
    expect(text).not.toContain('only begins buffering');
  });

  it.each(['tool', 'summary'] as const)('claims no more than the kept strike at 80 km, through the %s', async path => {
    const arranged = await watchThenOverflow();
    expect(deliver(arranged.client, { ...FAR, time: Date.now() })).toBe(true);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    const text = await arranged[path]();

    expect(text).toContain(SAFE_LIMITED);
    expect(verdictOf(text)).toBe(
      'The nearest strike still in the buffer is 80.0 km away. A closer strike may have been removed.'
    );
    expect(text).toContain('**Nearest Strike:** 80.0 km away\n');
    expect(text).not.toContain('no immediate lightning threat');
    const block = limitedBlock(text);
    expect(block.why).toBe(BUFFER_WHY);
    expect(block.caveat).toContain(
      'The nearest-strike distance below is therefore an upper limit — a closer strike may be among those that were removed. '
    );
  });

  it('gives the plain answer when the removed strikes are older than the window', async () => {
    const { client, tool, droppedAt } = await watchThenOverflow();
    vi.setSystemTime(droppedAt + 61 * MINUTE);
    expect(deliver(client, { ...FAR, time: Date.now() })).toBe(true);

    const text = await tool();

    expect(text).toContain('## 🟢 Safety Status: SAFE\n');
    expect(verdictOf(text)).toBe(
      'Nearest lightning 80.0 km away — no immediate lightning threat at this location.'
    );
    expect(text).toContain('**Monitoring Coverage:** 60.0 of 60 minutes\n');
    expect(text).not.toContain('*Why: ');
  });

  it('keeps the reconnect line when a reconnect is later than the drop', async () => {
    const { client, tool } = await watchThenOverflow();
    expect(deliver(client, { ...FAR, time: Date.now() })).toBe(true);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    const acceptedAt = new Date(Date.now()).toISOString();
    client.emit('close');
    client.emit('connect');
    await vi.advanceTimersByTimeAsync(MINUTE);

    const text = await tool();

    expect(text).toContain('## ⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)\n');
    expect(limitedBlock(text).why).toContain(
      `was re-established. Strikes during the gap were not received and cannot be backfilled, ` +
      `so coverage of this area restarts at ${acceptedAt}, when the feed accepted the area again,`
    );
    expect(text).not.toContain('That limit was reached');
    expect(verdictOf(text)).toBe(
      'The nearest strike in this report is 80.0 km away. A closer strike may have been missed. The connection to the ' +
      'lightning feed was lost and the watch began again, so the watch of this area covers only 1.2 minutes, which is too short to ' +
      'judge nearer lightning. This is not an all-clear.'
    );
  });

  it('keeps the outage block when the buffer also shortened the time', async () => {
    const { client, handleGetLightningActivity, getLightningActivity } = await watchThenOverflow();
    /** The feed drops and returns inside the query, and the storm then fills the buffer again. */
    async function duringOutage<T>(report: Promise<T>): Promise<T> {
      await vi.advanceTimersByTimeAsync(1);
      client.emit('close');
      await vi.advanceTimersByTimeAsync(3_000);
      client.emit('connect');
      await vi.advanceTimersByTimeAsync(1_000);
      overflow(client, Date.now());
      expect(deliver(client, { ...FAR, time: Date.now() })).toBe(true);
      await vi.advanceTimersByTimeAsync(11_000);
      return report;
    }

    const result = await duringOutage(
      getLightningActivity({ latitude: SEATTLE.lat, longitude: SEATTLE.lon, radius: 100, timeWindow: 60 })
    );
    expect(result.coverage).toMatchObject({ feedUnavailable: true, bufferBounded: true });

    const text = (await duringOutage(startReport(handleGetLightningActivity, SEATTLE, 100))).content[0].text;
    expect(text).toContain('## ⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)\n');
    expect(verdictOf(text)).toContain('Buffered strikes from earlier monitoring are shown below');
    expect(text.match(/^\*Why: .*$/gm)).toEqual([
      '*Why: strikes come from a live Blitzortung.org feed, and the server could not reach it ' +
      'for this query. It reconnects automatically in the background; a later query may ' +
      'succeed. No strike data is fabricated while the feed is down.*'
    ]);
    expect(text).not.toContain('Limited monitoring coverage');
    expect(text).not.toContain('still in the buffer');
  });

  it('keeps the EXTREME heading and message for a near strike still in the buffer', async () => {
    const { client, tool } = await watchThenOverflow();
    expect(deliver(client, { ...NEAR, time: Date.now() })).toBe(true);

    const text = await tool();

    expect(text).toContain('## 🔴 Safety Status: EXTREME\n');
    expect(verdictOf(text)).toBe(
      'EXTREME DANGER: Lightning strike within 2.4 km. You are in immediate danger.'
    );
    expect(limitedBlock(text).why).toBe(BUFFER_WHY);
  });

  it('keeps the first-lookup text, and sets no flag, when nothing was removed', async () => {
    const client = createFakeMqttClient();
    await importFresh(client);
    const { getLightningActivity, formatLightningActivityResponse } =
      await import('../../src/handlers/lightningHandler.js');
    const report = getLightningActivity({
      latitude: SEATTLE.lat, longitude: SEATTLE.lon, radius: 100, timeWindow: 60
    });
    await untilSubscribed(client);
    expect(deliver(client, { ...FAR, time: Date.now() })).toBe(true);
    await vi.advanceTimersByTimeAsync(11_000);
    const result = await report;

    expect(result.coverage.isComplete).toBe(false);
    expect('bufferBounded' in result.coverage).toBe(false);
    const text = formatLightningActivityResponse(result);
    expect(limitedBlock(text).why).toContain('first lookup starts near zero coverage');
    expect(verdictOf(text)).toBe(
      'The nearest strike in this report is 80.0 km away. A closer strike may have been missed. ' +
      'The watch of this area covers only 0.2 minutes, which is too short to judge nearer lightning. ' +
      'This is not an all-clear.'
    );
  });
});
