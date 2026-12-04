/**
 * The code-fence length for one example capture (pure, I/O-free).
 *
 * Mirrors the rule of `fenceRawText` (`src/utils/upstreamText.ts`): the fence is longer than
 * the longest backtick run in the text, so no run inside can close it. The floor is 4 rather
 * than 3, so every capture already in `examples/` keeps its 4-backtick fence unchanged.
 */
export function captureFence(text) {
  let longestRun = 0;
  for (const run of text.match(/`+/g) ?? []) {
    longestRun = Math.max(longestRun, run.length);
  }
  return '`'.repeat(Math.max(4, longestRun + 1));
}
