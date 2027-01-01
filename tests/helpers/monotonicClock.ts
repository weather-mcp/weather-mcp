import { vi } from 'vitest';

/**
 * Let `performance.now` go along with a faked `Date`, as on a computer that is awake and whose clock is not set.
 * It never runs backward. When `Date` is set back by up to a minute, as by a test that asks a few seconds earlier, it
 * stands still until `Date` is there again; after a longer step back it goes on from the new time.
 * Call it after the fake timers are on and the time is set; `vi.restoreAllMocks` undoes it. `setApart` changes
 * `Date` alone: a clock that was set, or on Linux a sleep.
 */
export function monotonicWithDate(): { setApart: (at: number) => void } {
  let seen = Date.now();
  let elapsed = 0;
  const read = (): number => {
    const now = Date.now();
    if (now > seen) elapsed += now - seen;
    if (now > seen || now - seen < -60_000) seen = now;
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
