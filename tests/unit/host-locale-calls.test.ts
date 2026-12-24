/**
 * Every native date and number call in `src/` names its language. Without one, JavaScript takes the
 * language of the computer: a population printed `1.234.567` in German. `src/config/locale.ts` sets the
 * language for Luxon only. A bare Luxon `toLocaleString()` is flagged too: the text looks the same.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));

/**
 * Comments go by the rule of no-numeric-month-dates.test.ts. String contents stay, because a call
 * inside `${…}` is code: helpers/codeOnly.ts would blank it.
 */
function callsWithoutLanguage(source: string): string[] {
  const code = source.replace(/^\s*(\/\/|\/?\*).*$/gm, '');
  return code.match(/(?:\.toLocale(?:Date|Time)?String|\bIntl\s*\.\s*[A-Z]\w*)\s*\((?:\s|\/\*[\s\S]*?\*\/)*(?:\)|undefined\b)/g) ?? [];
}

describe('native calls that follow the language of the computer', () => {
  it.each([
    ['no argument', 'x = n.toLocaleString();'],
    ['no argument, a date', 'x = d.toLocaleDateString();'],
    ['no argument, a time', 'x = d.toLocaleTimeString();'],
    ['undefined first', "x = d.toLocaleDateString(undefined, { month: 'short' });"],
    ['inside a template literal', 'out += `**Population:** ${n.toLocaleString()}\\n`;'],
    ['over two lines', 'x = d.toLocaleTimeString(\n  undefined, { timeZone });'],
    ['an Intl class', 'x = new Intl.NumberFormat().format(n);'],
    ['an Intl class with undefined', 'x = new Intl.DateTimeFormat(undefined, { timeZone }).format(d);'],
    ['a comment before undefined', 'x = new Intl.NumberFormat(/* the default */ undefined).format(n);'],
    ['a call that holds only a comment', 'x = n.toLocaleString(/* the default */);']
  ])('the scan sees: %s', (_shape, source) => {
    expect(callsWithoutLanguage(source)).toHaveLength(1);
  });

  it.each([
    ['a named language', "x = n.toLocaleString('en-US');"],
    ['a named Intl language', "x = new Intl.DateTimeFormat('en-US', { timeZone }).format(d);"],
    ['a Luxon call', 'x = dt.toLocaleString({ ...DateTime.TIME_SIMPLE });'],
    ['a line comment', '  // d.toLocaleString() is wrong here'],
    ['a block comment', '/**\n * Intl.NumberFormat() is wrong here\n */']
  ])('the scan passes: %s', (_shape, source) => {
    expect(callsWithoutLanguage(source)).toEqual([]);
  });

  it('src/ has none', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(200);
    const found = files.flatMap(file => callsWithoutLanguage(readFileSync(join(SRC, file), 'utf8')).map(call => `${file}: ${call}`));
    expect(found).toEqual([]);
  });
});
