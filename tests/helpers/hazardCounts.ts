/**
 * An alerts answer without its `By hazard` lines (detail="summary"). The tests that lock whole answers read it, so they
 * prove that every other word, count and line break stands as it did before those lines. The lines themselves are locked
 * in `tests/unit/alerts-hazard-counts.test.ts` and `alert-text-containment.test.ts`.
 *
 * It takes out only the two forms that the server prints: a paragraph with an empty line on both sides, and one line
 * directly below a line of counts. Every other line with those words is an error, so a test cannot hide a broken one.
 */
const HAZARDS = /^(?:- )?\*\*By hazard:\*\* [^|\s][^|]*: [1-9]\d*(?: \| [^|\s][^|]*: [1-9]\d*)*$/;
/** `**By colour:** Yellow: 2`, `**Matched to your location:** Severe: 1` or, for Japan, `- **Warning:** 1`. */
const COUNTS = /^(?:- )?\*\*(?!By hazard).+:\*\* (?:.+: )?\d+$/;

export function withoutHazardCounts(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes('By hazard')) {
      kept.push(line);
      continue;
    }
    if (!HAZARDS.test(line)) {
      throw new Error(`A hazard line of an unknown form: ${line}`);
    }
    const above = lines[i - 1];
    if (above === '') {
      if (lines[i + 1] !== '') {
        throw new Error(`A hazard paragraph with no empty line after it: ${line}`);
      }
      i++; // Its own empty line goes with it.
    } else if (above === undefined || !COUNTS.test(above)) {
      throw new Error(`A hazard line that is not below a line of counts: ${line}`);
    }
  }
  return kept.join('\n');
}
