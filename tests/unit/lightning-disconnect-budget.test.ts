/**
 * The longest `BlitzortungService.disconnect()` fits what the shutdown steps before it leave of the
 * deadline (plan-lightning-disconnect). A fake clock, and a client whose stream failed before, so both
 * waits run to their end.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ANALYTICS_SHUTDOWN_FLUSH_MS,
  HTTP_FORCE_CLOSE_MS,
  SHUTDOWN_DEADLINE_MS
} from '../../src/server/shutdown.js';
import { BlitzortungService } from '../../src/services/blitzortung.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the longest disconnect', () => {
  it('ends before the shutdown deadline, after the longest HTTP close and analytics flush', async () => {
    const service = new BlitzortungService();
    const stream = { destroyed: true, once: vi.fn(), destroy: vi.fn() };
    Object.assign(service, { isConnected: true, client: { connected: true, stream, end: vi.fn() } });
    let ended = false;
    const closing = service.disconnect().then(() => { ended = true; });

    const left = SHUTDOWN_DEADLINE_MS - HTTP_FORCE_CLOSE_MS - ANALYTICS_SHUTDOWN_FLUSH_MS;
    await vi.advanceTimersByTimeAsync(left - 1);
    expect(stream.destroy).toHaveBeenCalledTimes(1);
    expect(ended).toBe(true);
    await closing;
  });
});
