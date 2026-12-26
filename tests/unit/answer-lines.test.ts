/**
 * The pass that keeps the lines of an answer apart (src/utils/answerLines.ts), rule by rule.
 * Each case has its exact text. tests/unit/answer-lines-dispatch.test.ts holds the whole server to it.
 */
import { describe, expect, it } from 'vitest';
import { separateLines, separateResultLines } from '../../src/utils/answerLines.js';
import { bare, fencedParts, onlyAllowedChanges, runTogetherLines } from '../helpers/runTogetherLines.js';

const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
const text = (...lines: string[]): string => lines.join('\n');

const CHANGED: Array<[name: string, before: string, after: string]> = [
  [
    'neighbouring labels become list items',
    text('## Friday', '**High:** 61\u00B0F', '**Low:** 42\u00B0F', ''),
    text('## Friday', '- **High:** 61\u00B0F', '- **Low:** 42\u00B0F', '')
  ],
  [
    'a label with an emoji in front is a label',
    text('\u26A0\uFE0F **Severity:** Severe', '**Area:** Coast'),
    text('- \u26A0\uFE0F **Severity:** Severe', '- **Area:** Coast')
  ],
  ['a joined emoji is one mark', text(`${FAMILY} **A:** 1`, '**B:** 2'), text(`- ${FAMILY} **A:** 1`, '- **B:** 2')],
  ['a label with no value is a label', text('**A:**', '**B:** 2'), text('- **A:**', '- **B:** 2')],
  [
    'a sentence between labels',
    text('**A:** 1', '**B:** 2', 'A sentence.', '**C:** 3', '**D:** 4'),
    text('- **A:** 1', '- **B:** 2', '', 'A sentence.', '', '- **C:** 3', '- **D:** 4')
  ],
  [
    'single labels round a sentence stay labels',
    text('**A:** 1', 'A sentence.', '**B:** 2'),
    text('**A:** 1', '', 'A sentence.', '', '**B:** 2')
  ],
  ['a sentence after a list', text('- one', '- two', 'A sentence.'), text('- one', '- two', '', 'A sentence.')],
  ['a label after a list', text('1. one', '**A:** 1'), text('1. one', '', '**A:** 1')],
  ['two labels after a list', text('- one', '**A:** 1', '**B:** 2'), text('- one', '', '- **A:** 1', '- **B:** 2')],
  [
    'source lines',
    text('*Generated: 2026-12-21T18:07:50.865Z*', '*Data source: Blitzortung.org*'),
    text('*Generated: 2026-12-21T18:07:50.865Z*', '', '*Data source: Blitzortung.org*')
  ],
  [
    'the alert banner is four paragraphs',
    text(
      '\u{1F6A8} **TORNADO WARNING IN EFFECT**',
      '*Issued by NWS Norman, until 5:15 PM*',
      'Take cover now.',
      'Call get_alerts for the full text.',
      '',
      '# Forecast'
    ),
    text(
      '\u{1F6A8} **TORNADO WARNING IN EFFECT**',
      '',
      '*Issued by NWS Norman, until 5:15 PM*',
      '',
      'Take cover now.',
      '',
      'Call get_alerts for the full text.',
      '',
      '# Forecast'
    )
  ],
  [
    'an indented label is a sentence, not a label',
    text('  **A:** 1', '  **B:** 2'),
    text('  **A:** 1', '', '  **B:** 2')
  ],
  ['a colon outside the bold makes a sentence', text('**A**: 1', '**B**: 2'), text('**A**: 1', '', '**B**: 2')],
  [
    'an inline code span at the start of a line opens no fence',
    text('```x``` is code', '**A:** 1', '**B:** 2'),
    text('```x``` is code', '', '- **A:** 1', '- **B:** 2')
  ],
  ['a carriage return stays at the end of its line', '**A:** 1\r\n**B:** 2\r\nEnd.\r\n', '- **A:** 1\r\n- **B:** 2\r\n\nEnd.\r\n'],
  [
    'a dot at zero, two and three spaces',
    text('\u2022 zero', '  \u2022 two', '   \u2022 three', '     \u2022 five'),
    text('- zero', '  - two', '    - three', '    - five')
  ],
  ['a sentence after a dot', text('\u2022 one', 'A sentence.'), text('- one', '', 'A sentence.')],
  [
    'a marine day: the hours are a list inside the list',
    text(
      '**Tue, Dec 22:**',
      '  \u2022 Max Wave Height: 1.7m (5.4ft) (Moderate)',
      '  \u2022 Wave height through the day:',
      '   - 12 AM \u2013 5 AM: 1.1m (3.5\u20133.7ft)',
      '   - 6 AM \u2013 11 AM: 1.2m (3.8\u20134.1ft)',
      '   - 12 PM \u2013 5 PM: not known (hours missing)',
      '   - 6 PM \u2013 11 PM: 1.7m (5.2\u20135.4ft)',
      '  \u2022 Max Wave Period: 9s',
      '',
      '**Wed, Dec 23:**'
    ),
    text(
      '**Tue, Dec 22:**',
      '  - Max Wave Height: 1.7m (5.4ft) (Moderate)',
      '  - Wave height through the day:',
      '    - 12 AM \u2013 5 AM: 1.1m (3.5\u20133.7ft)',
      '    - 6 AM \u2013 11 AM: 1.2m (3.8\u20134.1ft)',
      '    - 12 PM \u2013 5 PM: not known (hours missing)',
      '    - 6 PM \u2013 11 PM: 1.7m (5.2\u20135.4ft)',
      '  - Max Wave Period: 9s',
      '',
      '**Wed, Dec 23:**'
    )
  ],
  [
    'the run of hours ends at the first line of another form',
    text('A sentence.', '  \u2022 Heading:', '   - one', '  - other', '   - two'),
    text('A sentence.', '  - Heading:', '    - one', '  - other', '   - two')
  ],
  [
    'a fence between a dot and the hours ends the run',
    text('A sentence.', '  \u2022 Heading:', '```', '```', '   - one'),
    text('A sentence.', '  - Heading:', '```', '```', '   - one')
  ],
  [
    'lines round a fence change, the fence does not',
    text('**A:** 1', '**B:** 2', '```', '**C:** 3', '**D:** 4', '\u2022 dot', '```', '**E:** 5', '**F:** 6'),
    text('- **A:** 1', '- **B:** 2', '```', '**C:** 3', '**D:** 4', '\u2022 dot', '```', '- **E:** 5', '- **F:** 6')
  ]
];

const UNCHANGED: Array<[name: string, value: string]> = [
  ['an empty text', ''],
  ['a label that stands alone', text('# Title', '', '**A:** 1', '', 'A sentence.', '')],
  ['a table, a quote, a rule and headings', text('# A', '## B', '| a | b |', '|---|---|', '| 1 | 2 |', '', '> quote', '> more', '', '---', '***', '___')],
  ['a label between a heading and a rule', text('## A', '**A:** 1', '---')],
  ['list items', text('- one', '* two', '+ three', '1. four', '2) five', '   - six')],
  ['the wildfire counts below a sentence keep three spaces', text('**Summary**', '   - 3 wildfires', '   - 1 prescribed fire')],
  ['a longer fence with a shorter one inside', text('````', '**A:** 1', '```', '**B:** 2', '**C:** 3', '````')],
  ['a fence of tildes with backticks inside', text('~~~', '```', '**A:** 1', '**B:** 2', '~~~')],
  ['a fence with an info string and an indent', text('  ```text', '**A:** 1', '**B:** 2', '  ```')],
  ['a fence line with text after it does not close', text('```', '**A:** 1', '``` no', '**B:** 2', '**C:** 3', '```')],
  ['a fence that never closes', text('```', '**A:** 1', '**B:** 2', 'A sentence.', '\u2022 dot')],
  ['a carriage return after a closing fence', '```\r\n**A:** 1\r\n**B:** 2\r\n```\r\n']
];

describe('separateLines', () => {
  it.each(CHANGED)('%s', (_name, before, after) => {
    expect(separateLines(before)).toBe(after);
    expect(runTogetherLines(before)).not.toEqual([]);
  });

  it.each(UNCHANGED)('leaves %s as it is', (_name, value) => {
    expect(separateLines(value)).toBe(value);
  });

  it.each([...CHANGED.map(([name, before]) => [name, before]), ...UNCHANGED])(
    'keeps words, order and fenced text, and a second run changes nothing: %s',
    (_name, before) => {
      const after = separateLines(before);
      expect(runTogetherLines(after)).toEqual([]);
      expect(bare(after)).toBe(bare(before));
      expect(fencedParts(after)).toEqual(fencedParts(before));
      expect(onlyAllowedChanges(before, after)).toBeUndefined();
      expect(separateLines(after)).toBe(after);
    }
  );

  it('ends quickly on very long lines and on very many lines', () => {
    const long = 200_000;
    const inputs = [
      `**${'a'.repeat(long)}`,
      `**${':'.repeat(long)}`,
      `${' '.repeat(long)}x`,
      `- ${' '.repeat(long)}`,
      `${'-'.repeat(long)}x`,
      `${'`'.repeat(long)}x\``,
      `${'~'.repeat(long)}\n${'~'.repeat(long - 1)}`,
      `${'!'.repeat(long)} **A:**`,
      '**A:** 1\n'.repeat(long),
      '```\n'.repeat(long)
    ];
    const start = performance.now();
    for (const input of inputs) separateLines(input);
    // Generous: a quadratic rule takes minutes here, and a loaded machine must not fail this.
    expect(performance.now() - start).toBeLessThan(1000 * inputs.length);
  });
});

describe('separateResultLines', () => {
  const RUN = '**A:** 1\n**B:** 2';
  const APART = '- **A:** 1\n- **B:** 2';

  it('changes each text block and passes an image and other fields through', () => {
    const image = { type: 'image', data: 'AAAA', mimeType: 'image/png', text: RUN };
    const result = {
      content: [{ type: 'text', text: RUN, annotations: { priority: 1 } }, image, { type: 'text', text: RUN }],
      _meta: { a: 1 }
    };
    expect(separateResultLines(result)).toStrictEqual({
      content: [{ type: 'text', text: APART, annotations: { priority: 1 } }, image, { type: 'text', text: APART }],
      _meta: { a: 1 }
    });
  });

  it('keeps isError when it is there and does not add it when it is not', () => {
    expect(separateResultLines({ content: [{ type: 'text', text: RUN }], isError: true })).toStrictEqual({
      content: [{ type: 'text', text: APART }],
      isError: true
    });
    expect(Object.keys(separateResultLines({ content: [{ type: 'text', text: RUN }] }))).toEqual(['content']);
  });

  it('never writes into its argument', () => {
    const block = Object.freeze({ type: 'text', text: RUN });
    const content = [block];
    Object.freeze(content);
    const result = Object.freeze({ content });
    const changed = separateResultLines(result);
    expect(changed.content[0].text).toBe(APART);
    expect(changed.content).not.toBe(content);
    expect(block.text).toBe(RUN);
  });
});

describe('the checker sees what it must refuse', () => {
  it.each([
    ['a changed word', 'A b', 'A c'],
    ['a lost line', 'A\nB', 'A'],
    ['an added line', 'A', 'A\nB'],
    ['a changed order', 'A\nB', 'B\nA'],
    ['a list mark taken away', '- A', 'A'],
    ['a second list mark', '- A', '- - A'],
    ['a space more on an item that is not below a dot', 'A\n   - B', 'A\n    - B'],
    ['a mark inside a fence', '```\nA\n```', '```\n- A\n```']
  ])('%s', (_name, before, after) => {
    expect(onlyAllowedChanges(before, after)).toBeTypeOf('string');
  });
});
