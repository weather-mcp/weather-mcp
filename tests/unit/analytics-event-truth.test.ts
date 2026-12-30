import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { roundToHour } from '../../src/analytics/anonymizer.js';
import { AnalyticsCollector } from '../../src/analytics/collector.js';
import type { sendBatch } from '../../src/analytics/transport.js';
import type { AnalyticsConfig, ToolExecutionMetadata } from '../../src/analytics/types.js';
import { logger } from '../../src/utils/logger.js';

/**
 * What an analytics event and the collector's own log say must be true: the hour shows no time zone, the hourly
 * flush counter counts one hour, and an answer that is an error counts as a failed call.
 */

const tracked = vi.hoisted(() => vi.fn<(tool: string, status: string, metadata: unknown) => Promise<void>>());
vi.mock('../../src/analytics/config.js', () => ({ analytics: { trackToolCall: tracked } }));

import { withAnalytics } from '../../src/analytics/middleware.js';

const CONFIG: AnalyticsConfig = {
  enabled: true,
  level: 'minimal',
  endpoint: 'https://analytics.example/v1/events',
  version: '0.0.0-test',
  salt: 'analytics-event-truth-test',
};

describe('the hour of an event', () => {
  const zoneBefore = process.env.TZ;

  afterEach(() => {
    if (zoneBefore === undefined) delete process.env.TZ;
    else process.env.TZ = zoneBefore;
  });

  it.each([
    ['UTC', 0],
    ['America/New_York', 300],
    ['Asia/Kolkata', -330],
    ['Asia/Kathmandu', -345],
    ['America/St_Johns', 210],
    ['Australia/Eucla', -525],
  ])('is the hour in UTC on a computer in %s', (zone, offsetMinutes) => {
    process.env.TZ = zone;
    const at = new Date('2026-12-30T08:50:41.123Z');
    // The zone really is in use: without this the test could pass on the zone of the computer.
    expect(at.getTimezoneOffset()).toBe(offsetMinutes);

    expect(roundToHour(at)).toBe('2026-12-30T08:00:00.000Z');
    expect(at.toISOString()).toBe('2026-12-30T08:50:41.123Z');
  });
});

describe('the hourly flush counter', () => {
  const MINUTE = 60_000;
  let warnings: string[];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T08:50:00Z') });
    warnings = [];
    vi.spyOn(logger, 'warn').mockImplementation(message => {
      warnings.push(message);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function flushTimes(count: number, minutesApart: number): Promise<number[]> {
    const send = vi.fn(async () => undefined);
    const collector = new AnalyticsCollector(CONFIG, { sendBatch: send as unknown as typeof sendBatch });
    const warnedAt: number[] = [];
    for (let i = 1; i <= count; i++) {
      await collector.trackToolCall('get_forecast', 'success');
      const before = warnings.length;
      await collector.flush();
      if (warnings.length > before) warnedAt.push(i);
      vi.advanceTimersByTime(minutesApart * MINUTE);
    }
    expect(send).toHaveBeenCalledTimes(count);
    await collector.shutdown();
    return warnedAt;
  }

  it('warns from the 21st flush of one hour, as before', async () => {
    expect(await flushTimes(23, 1)).toEqual([21, 22, 23]);
    expect(new Set(warnings)).toEqual(new Set(['Analytics flush count exceeded hourly limit']));
  });

  it('does not warn at one flush every 5 minutes, however long the server runs', async () => {
    expect(await flushTimes(60, 5)).toEqual([]);
  });

  it('starts again in the next hour after a warning', async () => {
    // 30 flushes, 2 minutes apart, are one hour. The 31st is the first of the next.
    expect(await flushTimes(50, 2)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
  });
});

describe('the status of a call', () => {
  const PRIVATE_TEXT = 'River Example near /srv/private/place at 47.6123';

  beforeEach(() => {
    tracked.mockReset();
    tracked.mockResolvedValue(undefined);
  });

  it('an answer that is an error is a failed call, and none of its text is in the event', async () => {
    const answer = { content: [{ type: 'text', text: PRIVATE_TEXT }], isError: true };

    expect(await withAnalytics('get_river_conditions', async () => answer)).toBe(answer);

    expect(tracked).toHaveBeenCalledTimes(1);
    const [tool, status, metadata] = tracked.mock.calls[0]!;
    expect([tool, status]).toEqual(['get_river_conditions', 'error']);
    const { response_time_ms, ...rest } = metadata as ToolExecutionMetadata;
    expect(typeof response_time_ms).toBe('number');
    expect(rest).toEqual({ error_type: 'service_error' });
    expect(JSON.stringify(tracked.mock.calls)).not.toMatch(/Example|private|47\.6/);
  });

  it.each(['minimal', 'standard', 'detailed'] as const)('the event that is sent at the level %s', async level => {
    const zoneBefore = process.env.TZ;
    process.env.TZ = 'Asia/Kathmandu';
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T08:50:41.123Z') });
    try {
      const send = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
      const collector = new AnalyticsCollector({ ...CONFIG, level }, { sendBatch: send as unknown as typeof sendBatch });
      tracked.mockImplementation((tool, status, metadata) =>
        collector.trackToolCall(tool, status as 'success' | 'error', metadata as ToolExecutionMetadata));

      await withAnalytics('get_river_conditions', async () => ({ content: [{ type: 'text', text: PRIVATE_TEXT }], isError: true }));
      await collector.shutdown();

      expect(send).toHaveBeenCalledTimes(1);
      const events = send.mock.calls[0]!.find(Array.isArray) as Array<Record<string, unknown>>;
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        tool: 'get_river_conditions',
        status: 'error',
        error_type: 'service_error',
        timestamp_hour: '2026-12-30T08:00:00.000Z',
        analytics_level: level,
      });
      expect(JSON.stringify(send.mock.calls)).not.toMatch(/Example|private|47\.6/);
    } finally {
      vi.useRealTimers();
      if (zoneBefore === undefined) delete process.env.TZ;
      else process.env.TZ = zoneBefore;
    }
  });

  it.each([
    ['no flag', { content: [] }],
    ['a false flag', { content: [], isError: false }],
    ['no answer object', null],
  ])('an answer with %s is a success, with no kind of error', async (_name, answer) => {
    expect(await withAnalytics('get_forecast', async () => answer)).toBe(answer);

    expect(tracked).toHaveBeenCalledTimes(1);
    const [, status, metadata] = tracked.mock.calls[0]!;
    expect(status).toBe('success');
    expect(Object.keys(metadata as object)).toEqual(['response_time_ms']);
  });

  it('a call that throws is still one failed call with its own kind', async () => {
    const error = new RangeError(PRIVATE_TEXT);
    await expect(withAnalytics('get_forecast', async () => Promise.reject(error))).rejects.toBe(error);
    expect(tracked.mock.calls.map(call => call[1])).toEqual(['error']);
    expect((tracked.mock.calls[0]![2] as ToolExecutionMetadata).error_type).toBe('range');
  });
});
