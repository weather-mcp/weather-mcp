/**
 * Keeps the lines of a finished answer apart in a client that renders Markdown.
 *
 * Handlers write blocks of `**Label:** value` lines with one line break between them, and CommonMark
 * joins such lines into one paragraph (GOTCHAS G233). The tool dispatch in
 * `src/server/weatherServer.ts` passes every finished answer through this module once.
 *
 * The pass changes white space and list marks only. It never changes a word, a number or the order of
 * the lines, and it changes nothing inside a code fence: published alert text keeps every byte.
 * Pure: no I/O, no clock, no state.
 */

type LineKind = 'other' | 'item' | 'label' | 'prose';

/** An opening code fence: no backtick may follow a backtick fence, or it is an inline code span. */
const FENCE_OPEN = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\S/;
/** Headings, tables, quotes, HTML and rules. */
const LEFT_ALONE = /^\s*(?:#{1,6}\s|\||>|<|(?:-{3,}|\*{3,}|_{3,})\s*$)/;
/** `**Label:**` at the start of the line, or after one short mark such as an emoji. */
const LABEL = /^(?:[^\s\p{L}\p{N}*_`]{1,8}\s+)?\*\*[^*]+:\*\*(?:\s|$)/u;
const BULLET = /^(\s*)\u2022 /;
/** How a marine forecast day writes the hours below a `\u2022` line. */
const HOUR_ITEM = /^ {3}- /;

function kindOf(line: string): LineKind {
  if (line.trim() === '' || LEFT_ALONE.test(line)) return 'other';
  if (LIST_ITEM.test(line)) return 'item';
  return LABEL.test(line) ? 'label' : 'prose';
}

/**
 * Give each line of a text a line of its own in Markdown:
 * - neighbouring label lines become list items;
 * - any other paragraph line directly below a paragraph line or a list item gets an empty line first;
 * - a line that starts with `\u2022` becomes a list item, and the hours directly below it a list inside it.
 *
 * Fenced text, headings, tables, quotes, rules, other list items and a label line that stands alone stay
 * as they are. A second run changes nothing.
 */
export function separateLines(text: string): string {
  const lines = text.split('\n');
  const kinds: LineKind[] = [];
  let fence: string | undefined;
  let belowBullet = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence !== undefined) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = undefined;
      kinds.push('other');
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    if (open) {
      fence = open[1];
      belowBullet = false;
      kinds.push('other');
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet) {
      const nested = bullet[1].length > 2;
      lines[i] = `${nested ? '    ' : bullet[1]}- ${line.slice(bullet[0].length)}`;
      belowBullet = !nested;
      kinds.push('item');
      continue;
    }
    belowBullet = belowBullet && HOUR_ITEM.test(line);
    if (belowBullet) lines[i] = ` ${line}`;
    kinds.push(kindOf(line));
  }

  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const kind = kinds[i];
    const before = kinds[i - 1] ?? 'other';
    if (kind === 'label' && (before === 'label' || kinds[i + 1] === 'label')) {
      if (before === 'prose' || before === 'item') out.push('');
      out.push(`- ${lines[i]}`);
      continue;
    }
    if ((kind === 'label' || kind === 'prose') && before !== 'other') out.push('');
    out.push(lines[i]);
  }
  return out.join('\n');
}

/**
 * A copy of a tool result with `separateLines` applied to each text block. Every other block and field
 * passes through. The argument is never written, because a cache can still hold it.
 */
export function separateResultLines<B extends { type: string }, R extends { content: B[] }>(result: R): R {
  return {
    ...result,
    content: result.content.map((block) => {
      const text = (block as { text?: unknown }).text;
      return block.type === 'text' && typeof text === 'string' ? { ...block, text: separateLines(text) } : block;
    })
  };
}
