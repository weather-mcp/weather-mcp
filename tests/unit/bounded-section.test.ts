/** The shared bounded wait: one line for a missing section, by the clock as well as by the timer (G293). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { runBoundedSection, withinSectionWait, type WaitState } from '../../src/utils/boundedSection.js';

const LIMIT = 6000;
let now: number;
const lines: string[] = [];
const unhandled = vi.fn();

beforeEach(() => {
  now = 1000;
  lines.length = 0;
  unhandled.mockClear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  process.on('unhandledRejection', unhandled);
});
afterEach(async () => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await new Promise(resolve => setTimeout(resolve, 0));
  process.off('unhandledRejection', unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});

const run = (work: (state: WaitState) => Promise<string>): Promise<string> =>
  runBoundedSection(LIMIT, work, error => lines.push(`failed: ${(error as Error).message}`), () => lines.push('expired'));

describe('inside the wait', () => {
  it('returns the text and writes nothing', async () => {
    expect(await run(async () => 'text')).toBe('text');
    expect(lines).toEqual([]);
  });

  it('an empty section writes nothing', async () => {
    expect(await run(async () => '')).toBe('');
    expect(lines).toEqual([]);
  });

  it('a failure gives its own line', async () => {
    expect(await run(async () => { throw new Error('x'); })).toBe('');
    expect(lines).toEqual(['failed: x']);
  });

  it('a synchronous throw is a failure like any other', async () => {
    expect(await run(() => { throw new Error('x'); })).toBe('');
    expect(lines).toEqual(['failed: x']);
  });

  it('starts the work at once', () => {
    const work = vi.fn().mockResolvedValue('');
    const pending = run(work);
    expect(work).toHaveBeenCalledTimes(1);
    return pending;
  });

  it('omit writes the line of the section', async () => {
    expect(await run(async state => state.omit(() => lines.push('no content')))).toBe('');
    expect(lines).toEqual(['no content']);
  });
});

describe('the clock is past the limit and no timer has fired', () => {
  it('a failure gives the expired line only', async () => {
    expect(await run(async () => { now += LIMIT; throw new Error('x'); })).toBe('');
    expect(lines).toEqual(['expired']);
  });

  it('one millisecond earlier it is still a failure inside the wait', async () => {
    await run(async () => { now += LIMIT - 1; throw new Error('x'); });
    expect(lines).toEqual(['failed: x']);
  });

  it('omit writes nothing, and the expired line follows', async () => {
    await run(async state => { now += LIMIT; return state.omit(() => lines.push('no content')); });
    expect(lines).toEqual(['expired']);
  });

  it('an empty end gives the expired line', async () => {
    expect(await run(async () => { now += LIMIT; return ''; })).toBe('');
    expect(lines).toEqual(['expired']);
  });

  it('a text that is there is still returned', async () => {
    expect(await run(async () => { now += LIMIT; return 'text'; })).toBe('text');
    expect(lines).toEqual([]);
  });

  it('a line written inside the wait stays the only one, also when writing it took the clock past the limit', async () => {
    await run(async state => state.omit(() => { lines.push('no content'); now += LIMIT; }));
    expect(lines).toEqual(['no content']);
  });
});

describe('the timer fires', () => {
  it('the work sees the end by the clock, and one line is written', async () => {
    const seen: boolean[] = [];
    let finish: (text: string) => void = () => {};
    const pending = run(async state => {
      seen.push(state.isOver());
      now += LIMIT;
      seen.push(state.isOver());
      return new Promise<string>(resolve => { finish = resolve; });
    });
    await vi.advanceTimersByTimeAsync(LIMIT);
    expect(await pending).toBe('');
    finish('late');
    expect(seen).toEqual([false, true]);
    expect(lines).toEqual(['expired']);
  });

  it('a later failure is neither logged nor unhandled', async () => {
    let fail: (error: Error) => void = () => {};
    const pending = run(() => new Promise<string>((_, reject) => { fail = reject; }));
    await vi.advanceTimersByTimeAsync(LIMIT);
    expect(await pending).toBe('');
    fail(new Error('late'));
    // A whole turn of the event loop: one microtask is too early for the late catch to have run.
    await new Promise(resolve => setImmediate(resolve));
    expect(lines).toEqual(['expired']);
  });
});

describe('what is left of a section wait', () => {
  afterEach(() => vi.restoreAllMocks());

  it('follows the clock, and is never negative', async () => {
    let clock = 500;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const seen = await withinSectionWait(12_000, async (remainingMs) => {
      const left = [remainingMs()];
      for (clock of [12_499, 12_500, 20_000]) left.push(remainingMs());
      return left;
    });
    expect(seen).toEqual([12_000, 1, 0, 0]);
  });
});
