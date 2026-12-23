/**
 * The order in which one refresh reads the documents of a national CAP index: pure, zero-I/O.
 *
 * SMN Argentina answers 180 document requests in 10 minutes and lists more on a stormy day. Read in the
 * order of the index, the limit always cut the same end of the list: 22 heat warnings were last, and
 * none of them was read (2026-12-21). So one document of each series is read in turn. A small series is
 * then read whole, and a large one gets the rest.
 *
 * Only the order is decided here. Every document is still asked for once, and the caller keeps the
 * position in the index as its key, so the shown order and the counts do not change.
 */

/** What stands for a run of digits in a series key. */
const NUMBER_MARK = '#';

/**
 * The positions of `links` in reading order: the first link of each series, then the second of each,
 * and so on. Links that differ only in their numbers are one series (all storm warnings of one region,
 * all heat warnings). Series are in the order of their first link, and links keep their order inside a
 * series. The result holds every position exactly once.
 *
 * The link is upstream text and is never parsed as a URL, so no link can make this throw.
 */
export function seriesReadingOrder(links: readonly string[]): number[] {
  // A Map, not an object: a link such as `__proto__` is an ordinary key.
  const series = new Map<string, number[]>();
  links.forEach((link, position) => {
    const key = link.replace(/\d+/g, NUMBER_MARK);
    const positions = series.get(key);
    if (positions) {
      positions.push(position);
    } else {
      series.set(key, [position]);
    }
  });

  const order: number[] = [];
  let open = [...series.values()];
  for (let turn = 0; open.length > 0; turn++) {
    for (const positions of open) {
      order.push(positions[turn]);
    }
    open = open.filter(positions => positions.length > turn + 1);
  }
  return order;
}
