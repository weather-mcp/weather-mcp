/**
 * An alerts answer without its `By hazard` lines (detail="summary"). The tests that lock whole answers read it, so they
 * prove that every other word, count and line break stands as it did before those lines. The lines themselves are locked
 * in `tests/unit/alerts-hazard-counts.test.ts` and `alert-text-containment.test.ts`.
 */
export function withoutHazardCounts(text: string): string {
  // After an empty line it is a paragraph and takes its own empty line along; else it is one line of a block.
  return text.replace(/(\n\n)(?:- )?\*\*By hazard:\*\* .*\n\n|(\n)(?:- )?\*\*By hazard:\*\* .*\n/g, (_all, blank?: string) => blank ?? '\n');
}
