import { vi } from 'vitest';

/**
 * Let `performance.now` go along with a faked `Date`, as on a computer that is awake and whose clock is not set.
 * It stands still when `Date` is set back by over a minute; a test that only asks a few seconds earlier moves both.
 * Call it after the fake timers are on and the time is set; `vi.restoreAllMocks` undoes it. `setApart` changes
 * `Date` alone: a clock that was set, or on Linux a sleep.
 */
export function monotonicWithDate(): { setApart: (at: number) => void } {
  let seen = Date.now();
  let elapsed = 0;
  const read = (): number => {
    const now = Date.now();
    elapsed += now - seen < -60_000 ? 0 : now - seen;
    seen = now;
    return elapsed;
  };
  vi.spyOn(performance, 'now').mockImplementation(read);
  return {
    setApart: at => {
      read();
      vi.setSystemTime(at);
      seen = at;
    }
  };
}
