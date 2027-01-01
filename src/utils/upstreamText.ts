/**
 * Render helpers for upstream text that reaches a tool result as Markdown (pure, I/O-free).
 *
 * Two forms, one module: a multi-line prose field goes verbatim inside a fence
 * (`fenceRawText`); a single-line field is cleaned to one line (`singleLineText`). Neither
 * escapes Markdown (G116). `decodeDoubledAmpersand` repairs one publisher fault before the second form.
 */

/**
 * The control and bidi character class, as a regex *source* string for use inside `[...]`: C0
 * and C1 controls, zero-width characters, bidi marks (U+061C, U+200E, U+200F) and overrides and isolates, the word
 * joiner, and the BOM. It is the one definition. It carries no backtick: `criticalAlert.ts`
 * adds the backtick to its own composed set, and agency text keeps its backticks. Written with
 * `\u` escapes so no invisible character sits in this source.
 */
export const UNSAFE_TEXT_CHAR_CLASS =
  String.raw`\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF`;

/**
 * `UNSAFE_TEXT_CHAR_CLASS` as a `/g` regex. Use it only with `.replace`: a global regex shares
 * `lastIndex` across `.test` and `.exec`.
 */
export const UNSAFE_TEXT_CHARS = new RegExp(`[${UNSAFE_TEXT_CHAR_CLASS}]`, 'g');

/**
 * Upstream raw text inside a fenced code block, verbatim (GD8, review R6).
 *
 * The fence is `max(3, longest backtick run + 1)` backticks, so no run inside the text can close
 * it and a text with no backtick still gets a real three-backtick fence rather than an inline
 * span. Nothing inside is escaped or trimmed: CommonMark does not process escapes in code (G116).
 */
export function fenceRawText(text: string): string {
  let longestRun = 0;
  for (const run of text.match(/`+/g) ?? []) {
    longestRun = Math.max(longestRun, run.length);
  }
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  // The closing fence needs its own line; a text that already ends in a newline has one (review
  // codex-MAJOR-1), so adding another would put a blank line inside the fence.
  const separator = text.endsWith('\n') ? '' : '\n';
  return `${fence}\n${text}${separator}${fence}`;
}

/**
 * An upstream single-line field (a site name, FIR, qualifier, series, aircraft type, weather
 * string, an alert's event or area) cleaned to one line: each control, zero-width or bidi
 * character becomes a space, every whitespace run, newlines included, collapses to one space,
 * and the result is trimmed; `undefined` when the input is not a string or nothing is left. It
 * renders outside a fence, where a newline could start a heading of its own (review
 * claude-MINOR-3). Backticks and `**` are kept: a single-line field never starts a line, so it
 * cannot open a fence, and stripping them would change the agency's characters.
 */
export function singleLineText(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const text = value.replace(UNSAFE_TEXT_CHARS, ' ').replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : undefined;
}

/**
 * `&amp;` as `&`, in one pass, and nothing else. For a single-line field whose source format is already decoded
 * (JSON, or XML after its parser), where `&amp;` can only be an escape too many: Greece publishes the area
 * `East Sterea &amp; Evvoia`.
 *
 * It cannot make Markdown structure. It writes `&` only, never `<`, `*`, `#`, a backtick or a line break. What
 * can come out is an entity (`&amp;lt;` gives `&lt;`), and CommonMark shows an entity as its character and never
 * reads it as structure. Decoding any other entity would lose that. The text still goes through `singleLineText`
 * at the render, behind a label of the server (G203).
 */
export function decodeDoubledAmpersand(text: string): string {
  return text.replaceAll('&amp;', '&');
}

/** What a text must not have beside another one on a line, and what stands there instead: the same look, but no Markdown. */
const MARKS: ReadonlyArray<readonly [RegExp, string]> = [
  [/[|｜¦│∣]/g, '/'], // Stands between two names.
  [/\\/g, '/'],
  [/`/g, "'"],
  [/\*|[✅✔✓☑🗸🗹]\uFE0F?/gu, ''], // A check mark is the sign of an all-clear in these answers.
  [/_/g, ' '],
  [/~/g, '∼'],
  [/\[/g, '('],
  [/\]/g, ')'],
  [/</g, '‹'],
  [/>/g, '›']
];

/**
 * A publisher's short text for a line that it shares with others (G459): nothing in it formats, strikes out or looks
 * like something outside it. An ordinary text stays as published. An entity (`&#124;`) would show as its character, so
 * it is parted last, when no removed mark can complete one; `&amp;` is only a `&` that was escaped twice.
 */
export function plainPublishedText(text: string | undefined): string | undefined {
  const plain = MARKS.reduce((rest, [mark, instead]) => rest.replace(mark, instead), decodeDoubledAmpersand(text ?? ''));
  return singleLineText(plain)?.replace(/&(?=#?\w+;)/g, '& ');
}

/**
 * Names of a publisher joined with `; `. That semicolon would complete an entity which a name leaves open at its end
 * (`&#9989` prints a check mark with it), so a space parts its `&` from the rest, as in `hazardName`. No entity has
 * one letter, so `R&D` stays. A list with no such name is the plain join. An entity that is complete inside one
 * name is not this function's concern.
 */
export function joinNames(names: readonly string[]): string {
  return names.map((name, index) => (index < names.length - 1 ? name.replace(/&(?=(?:#\w|\w\w)\w*$)/, '& ') : name)).join('; ');
}
