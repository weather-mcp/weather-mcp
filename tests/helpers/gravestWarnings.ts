/**
 * An alerts answer without the lines of its gravest warnings (detail="summary"). The tests that lock whole answers read
 * it, so they prove that every other word, count and line break stands as it did before those lines. The lines themselves
 * are locked in `tests/unit/alerts-gravest-warnings.test.ts`.
 *
 * It takes out only a paragraph of the one form that the server prints, at most three warnings and the count of the rest.
 */
const LABELS = '(?:Onset|Effective|From|Issued|Expires|Until|Ends|Expires \\((?:English|Norwegian) text\\))';
const WARNING = new RegExp(`^- (?:Red|Extreme|Severe): \\S.*? — \\*\\*${LABELS}:\\*\\* [^|]+(?: \\| \\*\\*${LABELS}:\\*\\* [^|]+)*$`);
const REST = /^- …and [1-9]\d* more (?:Red|Extreme|Severe)(?:, [1-9]\d* more (?:Red|Extreme|Severe))*$/;

export function withoutGravestWarnings(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i - 1] !== '' || !WARNING.test(lines[i])) {
      kept.push(lines[i]);
      continue;
    }
    let end = i;
    while (WARNING.test(lines[end])) end++;
    if (end - i > 3) {
      throw new Error(`More than three warnings have a line: ${lines[i]}`);
    }
    if (REST.test(lines[end])) end++;
    if (lines[end] !== '') {
      throw new Error(`No empty line after the gravest warnings: ${lines[end]}`);
    }
    // The empty line above them goes too, and the one below where a count follows that stood directly under the last one.
    if (lines[end + 1]?.startsWith('**Country-level')) {
      kept.pop();
    }
    i = end;
  }
  return kept.join('\n');
}
