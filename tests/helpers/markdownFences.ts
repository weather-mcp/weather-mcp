/**
 * The CommonMark-fence-aware line walker shared by the alert guards.
 *
 * The fence rule matches `fenceRawText` (`src/utils/upstreamText.ts`): backtick fences only.
 * A fence opens on a line of at least three backticks (at most three spaces of indent, no
 * backtick in the info string) and closes on a backtick-only line at least as long.
 */

export interface Fence {
  /** The exact text between the opening and the closing fence lines. */
  body: string;
  /** The line before the opening fence. */
  prevLine: string | undefined;
  /** The line after the closing fence. */
  nextLine: string | undefined;
}

export interface Walk {
  outside: string[];
  fences: Fence[];
  unclosed: boolean;
  /**
   * Every line in document order. `fenced` is true inside a fence and on its opening and
   * closing lines; after an unclosed fence opens, every line to the end is fenced. Read this,
   * not `outside`, to learn which lines are neighbours: two `outside` entries can have had a
   * fence between them.
   */
  lines: Array<{ text: string; fenced: boolean }>;
}

/**
 * Split on every CommonMark line ending and track fence state. A fence opens on a line of
 * at least three backticks (at most three spaces of indent, no backtick in the info
 * string) and closes on a backtick-only line at least as long.
 */
export function walkMarkdown(text: string): Walk {
  const lines: Array<{ text: string; start: number; end: number; fenced: boolean }> = [];
  const lineRe = /([^\r\n]*)(\r\n|\r|\n|$)/g;
  for (let match = lineRe.exec(text); match !== null && match[0].length > 0; match = lineRe.exec(text)) {
    lines.push({ text: match[1], start: match.index, end: match.index + match[0].length, fenced: true });
  }

  const outside: string[] = [];
  const fences: Fence[] = [];
  let unclosed = false;
  let i = 0;
  while (i < lines.length) {
    const open = /^ {0,3}(`{3,})[^`]*$/.exec(lines[i].text);
    if (!open) {
      outside.push(lines[i].text);
      lines[i].fenced = false;
      i += 1;
      continue;
    }
    const width = open[1].length;
    let j = i + 1;
    while (j < lines.length) {
      const close = /^ {0,3}(`{3,})[ \t]*$/.exec(lines[j].text);
      if (close && close[1].length >= width) {
        break;
      }
      j += 1;
    }
    if (j >= lines.length) {
      unclosed = true;
      fences.push({ body: text.slice(lines[i].end), prevLine: lines[i - 1]?.text, nextLine: undefined });
      break;
    }
    fences.push({
      body: text.slice(lines[i].end, lines[j].start),
      prevLine: lines[i - 1]?.text,
      nextLine: lines[j + 1]?.text
    });
    i = j + 1;
  }
  return { outside, fences, unclosed, lines: lines.map(({ text: lineText, fenced }) => ({ text: lineText, fenced })) };
}
