/**
 * `printsAllOf` compares what a warning also shows, such as its outline, entry by entry (src/utils/unreadParts.ts), and
 * `newestOfEqual` the outlines of warnings that are equal in the rest (src/services/meteoalarm.ts).
 */

import { describe, expect, it, vi } from 'vitest';
import { newestOfEqual } from '../../src/services/meteoalarm.js';
import { printsAllOf, type NotedAnswer, type WarningContent } from '../../src/utils/unreadParts.js';
import { madeWarning } from '../helpers/meteoAlarmAnswer.js';

const answer = (...contents: Array<Partial<WarningContent>>): NotedAnswer => ({
  lookupFailed: false,
  note: { parts: [{ name: 'cap', missing: 0, whole: true, shown: contents.map(() => 'id'), contents: contents.map(one => ({ text: 'T', areas: ['A'], ...one })) }] }
});
const holds = (one: Partial<WarningContent>[], other: Partial<WarningContent>): boolean => printsAllOf(answer(...one), answer(other), 0);
const outline = () => [[[1, 2], [3, 4], [1, 2]]];

describe('what a warning also shows', () => {
  it.each<[string, boolean, unknown, unknown]>([
    ['the same list', true, [outline(), 'x'], [outline(), 'x']],
    ['another outline', false, [outline(), 'x'], [[[[1, 2], [3, 5], [1, 2]]], 'x']],
    ['one entry more', false, [outline()], [outline(), 'x']],
    ['one entry less', false, [outline(), 'x'], [outline()]],
    ['none and a list', false, undefined, [outline()]],
    ['an outline and nothing', false, [outline()], [null]],
    ['a value and the same one in a list', false, ['x'], [['x']]],
    ['none in both', true, undefined, undefined],
    ['an entry that is absent and one that is null, alike in JSON', true, [undefined], [null]]
  ])('%s: %s', (_name, expected, one, other) => {
    expect(holds([{ alsoShown: one }], { alsoShown: other })).toBe(expected);
  });

  it('no outline is written out, neither for copies that are the same nor for others', () => {
    const stringify = vi.spyOn(JSON, 'stringify');
    try {
      expect(holds([{ alsoShown: [outline(), 'x'] }], { alsoShown: [outline(), 'x'] })).toBe(true);
      expect(holds([{ alsoShown: [outline(), 'x'] }], { alsoShown: [[[[1, 2], [3, 5], [1, 2]]], 'x'] })).toBe(false);
      expect(holds([{ alsoShown: [outline()] }], { alsoShown: [null] })).toBe(false);
      expect(stringify.mock.calls.filter(([value]) => Array.isArray(value) && value.some(entry => Array.isArray(entry)))).toEqual([]);
    } finally {
      stringify.mockRestore();
    }
  });

  it('copies that agree give their areas together, and one that differs gives none', () => {
    const [a, b] = [{ areas: ['A'], alsoShown: [outline()] }, { areas: ['B'], alsoShown: [outline()] }];
    const both = { areas: ['A', 'B'], alsoShown: [outline()] };
    expect(holds([a, b], both)).toBe(true);
    expect(holds([a, { ...b, alsoShown: ['x'] }], both)).toBe(false);
  });
});

describe('equal warnings with an outline', () => {
  const drawn = (identifier: string, last = 4) =>
    madeWarning({ identifier, rings: [[[1, 2], [3, last], [1, 2]]], outlineComplete: true });

  it('no outline is written out, neither alone in a warning nor inside another value', () => {
    const wrote = vi.fn();
    const watched = (identifier: string, last?: number) => {
      const warning = drawn(identifier, last);
      // `JSON.stringify` asks each value for its `toJSON`, at any depth
      Object.defineProperty(warning.rings, 'toJSON', { value: wrote });
      return warning;
    };
    expect(newestOfEqual([watched('a'), watched('b'), watched('c', 5)]).map(({ identifier }) => identifier)).toEqual(['a', 'c']);
    expect(wrote).not.toHaveBeenCalled();
  });

  it('three outlines under one text stay three, each with its own newest, in the order of the first', () => {
    const late = { sent: '2026-12-25T08:16:10+01:00' };
    const list = [drawn('a'), drawn('b', 5), madeWarning({ identifier: 'c', outlineComplete: true }), { ...drawn('b2', 5), ...late }, { ...drawn('a2'), ...late }];
    expect(newestOfEqual(list).map(({ identifier }) => identifier)).toEqual(['a2', 'b2', 'c']);
  });

  it('a field that the type does not know yet keeps two apart', () => {
    expect(newestOfEqual([drawn('a'), { ...drawn('b'), laterField: 1 } as ReturnType<typeof drawn>])).toHaveLength(2);
  });
});
