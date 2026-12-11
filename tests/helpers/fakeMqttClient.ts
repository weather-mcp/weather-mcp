/**
 * One fake `MqttClient` for the lightning tests.
 *
 * At its defaults it is the plain fake: the 'connect' handler fires on a microtask and every
 * `subscribe()` succeeds. `connect: 'never'` and `'error'`, and a `subscribeErrors` queue, drive
 * the failure paths. `tests/unit/mqtt-optional.test.ts` keeps its own copy on purpose.
 *
 * The helper imports nothing from `src/` and holds no module state, so a client built before
 * `vi.resetModules()` is the same object after it (G21). Both fires use `queueMicrotask`, which
 * runs under fake timers where a timer would not (G133, G107).
 */

import { vi } from 'vitest';

/**
 * A configurable fake `MqttClient`.
 *   - `connect`: 'immediate' fires the 'connect' handler on a microtask
 *     (mirrors a real handshake, works under fake or real clocks); 'never'
 *     never fires it (drives the 30s connectTimeout); 'error' fires the
 *     'error' handler instead of 'connect'.
 *   - `subscribeErrors`: a queue consumed one entry per `subscribe()` call,
 *     in call order; the last entry repeats once exhausted (default: every
 *     call succeeds).
 * `emit(event, ...)` lets a test fire a handler manually after construction —
 * used for the mid-window `close` (and reconnect) contracts.
 */
export function createFakeMqttClient(
  opts: {
    connect?: 'immediate' | 'never' | 'error';
    subscribeErrors?: Array<Error | null>;
  } = {}
) {
  const { connect = 'immediate', subscribeErrors = [] } = opts;
  const handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
  let subscribeCallIndex = 0;

  const client = {
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      (handlers[event] ??= []).push(cb);
      if (event === 'connect' && connect === 'immediate') {
        queueMicrotask(() => cb());
      }
      if (event === 'error' && connect === 'error') {
        queueMicrotask(() => cb(new Error('broker error')));
      }
      return client;
    }),
    subscribe: vi.fn((_topics: string[], cb: (error: Error | null) => void) => {
      const behavior =
        subscribeCallIndex < subscribeErrors.length
          ? subscribeErrors[subscribeCallIndex]
          : subscribeErrors[subscribeErrors.length - 1] ?? null;
      subscribeCallIndex += 1;
      cb(behavior);
    }),
    unsubscribe: vi.fn((_topics: string[], cb: (error: Error | null) => void) => cb(null)),
    end: vi.fn((_force: boolean, _opts: unknown, cb: () => void) => cb()),
    emit(event: string, ...args: unknown[]) {
      (handlers[event] ?? []).forEach(h => h(...args));
    }
  };
  return client;
}

export type FakeMqttClient = ReturnType<typeof createFakeMqttClient>;
