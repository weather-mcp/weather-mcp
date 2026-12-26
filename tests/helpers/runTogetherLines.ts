/**
 * The independent checker for the lines of an answer (GOTCHAS G233). It does not import the pass
 * that it checks (`src/utils/answerLines.ts`), so one wrong rule cannot hide in both.
 */

interface ScannedLine {
  text: string;
  fenced: boolean;
}

/** Track fences of backticks and of tildes; after an unclosed one every line is fenced. */
function scan(text: string): ScannedLine[] {
  let mark = '';
  return text.split('\n').map((line) => {
    const body = line.replace(/^ {0,3}/, '').trimEnd();
    if (mark !== '') {
      const closes = body.length >= mark.length && body === mark[0].repeat(body.length);
      if (closes) mark = '';
      return { text: line, fenced: true };
    }
    const run = /^(?:`{3,}|~{3,})/.exec(body)?.[0] ?? '';
    if (run !== '' && !(run[0] === '`' && body.slice(run.length).includes('`'))) {
      mark = run;
      return { text: line, fenced: true };
    }
    return { text: line, fenced: false };
  });
}

function isItem(line: string): boolean {
  return /^\s*([-*+]|\d+[.)])\s+\S/.test(line);
}

/** A `\u2022` line is a paragraph line: Markdown does not know that mark. */
function isParagraph({ text, fenced }: ScannedLine): boolean {
  const line = text.trim();
  if (fenced || line === '' || isItem(text)) return false;
  return !(/^#{1,6}\s/.test(line) || /^[|><]/.test(line) || /^(-{3,}|\*{3,}|_{3,})$/.test(line));
}

/** Each place, as `line above / line`, where Markdown joins a line to the line above it. */
export function runTogetherLines(text: string): string[] {
  const lines = scan(text);
  const places: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    const above = lines[i - 1];
    if (isParagraph(lines[i]) && (isParagraph(above) || (!above.fenced && isItem(above.text)))) {
      places.push(`${above.text} / ${lines[i].text}`);
    }
  }
  return places;
}

/** The text without white space and without the list mark at the start of a line. */
export function bare(text: string): string {
  return text.replace(/^\s*[-\u2022] /gm, '').replace(/\s+/g, '');
}

/** Each fenced part, its two fence lines included, byte for byte. */
export function fencedParts(text: string): string[] {
  const parts: string[] = [];
  let part: string[] | undefined;
  for (const { text: line, fenced } of scan(text)) {
    if (fenced) (part ??= []).push(line);
    else if (part) {
      parts.push(part.join('\n'));
      part = undefined;
    }
  }
  if (part) parts.push(part.join('\n'));
  return parts;
}

/**
 * Walk both texts line by line. Each line of `before` must be in `after`, in order: equal, with `- ` in
 * front, as a changed `\u2022` line, or, directly below such a line, with one more space in front of three
 * spaces and `- `. A line that is left over must be empty. Returns the first other change.
 */
export function onlyAllowedChanges(before: string, after: string): string | undefined {
  const rest = after.split('\n');
  let at = 0;
  let belowBullet = false;
  for (const { text: line, fenced } of scan(before)) {
    const forms = [line];
    const bullet = fenced ? null : /^( *)\u2022 (.*)$/s.exec(line);
    if (bullet) {
      forms.push(`${bullet[1].length >= 3 ? '    ' : bullet[1]}- ${bullet[2]}`);
      belowBullet = bullet[1].length < 3;
    } else {
      belowBullet = belowBullet && line.startsWith('   - ');
      if (belowBullet) forms.push(` ${line}`);
      else if (!fenced && /^\S/.test(line) && !isItem(line)) forms.push(`- ${line}`);
    }
    while (at < rest.length && !forms.includes(rest[at])) {
      if (rest[at] !== '') return `expected ${JSON.stringify(line)}, found ${JSON.stringify(rest[at])}`;
      at++;
    }
    if (at === rest.length) return `missing ${JSON.stringify(line)}`;
    at++;
  }
  const extra = rest.slice(at).find((line) => line !== '');
  return extra === undefined ? undefined : `added ${JSON.stringify(extra)}`;
}
