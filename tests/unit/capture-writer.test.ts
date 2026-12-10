/**
 * The writer behind scripts/capture-examples.mjs (scripts/lib/captureWriter.mjs): captured text
 * lands verbatim, markers inside code fences are inert, and a file with broken markers is refused.
 */

import { describe, it, expect } from 'vitest';
import { renderCapture, splice, spliceStamp, formatCall } from '../../scripts/lib/captureWriter.mjs';

const F = 'examples/x.md';
const call = { tool: 'get_forecast', args: { days: 3 } };
const STAMP = '*Captured 2026-01-02 — raw output is live data and will differ when regenerated (`npm run examples`).*';

/** Two capture blocks and a stamp, with prose around them. */
const doc = [
  '# T',
  '',
  '<!-- capture:a -->',
  'old a',
  '<!-- /capture:a -->',
  '',
  'middle',
  '',
  '<!-- capture:b -->',
  'old b',
  '<!-- /capture:b -->',
  '',
  '<!-- capture-stamp -->',
  'old stamp',
  '<!-- /capture-stamp -->',
  'tail',
  ''
].join('\n');
const before = '# T\n\n<!-- capture:a -->\n';
const after = doc.slice(doc.indexOf('<!-- /capture:a -->'));

describe('capture writer', () => {
  it('writes a body with replacement patterns verbatim', () => {
    const r = renderCapture(call, "x $& y $` z $' $1 $2 $$ end");
    expect(splice(doc, 'a', r, F)).toBe(`${before}${r}\n${after}`);
  });

  it('keeps markers inside a captured body inert across two splices', () => {
    const body = ['<!-- /capture:a -->', '<!-- capture:a -->', '<!-- capture:b -->', '<!-- /capture:b -->', '<!-- capture-stamp -->', '<!-- /capture-stamp -->'].join('\n');
    const r = renderCapture(call, body);
    const once = splice(doc, 'a', r, F);
    expect(once).toBe(`${before}${r}\n${after}`);
    const r2 = renderCapture(call, 'new');
    expect(splice(once, 'a', r2, F)).toBe(`${before}${r2}\n${after}`);
    expect(spliceStamp(once, '2026-01-02', F)).toBe(once.replace('old stamp', STAMP));
  });

  it('finds the real markers when two blocks hold every marker in their bodies', () => {
    const every = ['a', 'b'].flatMap((id) => [`<!-- /capture:${id} -->`, `<!-- capture:${id} -->`]).join('\n');
    const poisoned = renderCapture(call, every);
    let text = doc;
    for (const id of ['a', 'b']) text = splice(text, id, poisoned, F);
    for (const id of ['a', 'b']) text = splice(text, id, `new ${id}`, F);
    expect(text).toBe(doc.replace('old a', 'new a').replace('old b', 'new b'));
    let one = splice(doc, 'b', poisoned, F);
    one = splice(one, 'a', 'new a', F);
    expect(one).toBe(splice(doc, 'b', poisoned, F).replace('old a', 'new a'));
  });

  it('keeps a marker after a shorter backtick run inside the body inert', () => {
    const r = renderCapture(call, '`````\nx\n`````\n<!-- /capture:a -->\n````\n<!-- capture:b -->');
    const once = splice(doc, 'a', r, F);
    expect(splice(once, 'a', 'n', F)).toBe(`${before}n\n${after}`);
  });

  it('renders the whole block with a fence longer than the longest run', () => {
    expect(renderCapture(call, 'a ````` b\n\n')).toBe([
      '<details>',
      '<summary>🔍 Tool call & raw server output — <code>get_forecast</code></summary>',
      '',
      '**Call:**',
      '',
      '```js',
      'get_forecast({\n  days: 3\n})',
      '```',
      '',
      '**The server returned** (verbatim — this is exactly what the MCP client receives):',
      '',
      '``````markdown',
      'a ````` b',
      '``````',
      '',
      '</details>'
    ].join('\n'));
    expect(formatCall('t', {})).toBe('t({})');
  });

  it('gives the same bytes for the same body twice', () => {
    const r = renderCapture(call, 'b');
    const once = splice(doc, 'a', r, F);
    expect(splice(once, 'a', r, F)).toBe(once);
  });

  it('splices a CRLF file and keeps its other line endings', () => {
    const c = doc.replace(/\n/g, '\r\n');
    expect(splice(c, 'a', 'n', F)).toBe(`# T\r\n\r\n<!-- capture:a -->\nn\n${after.replace(/\n/g, '\r\n')}`);
  });

  it('keeps a sound pair it was not asked to write', () => {
    const extra = `${doc}<!-- capture:u -->\nmine\n<!-- /capture:u -->\n`;
    expect(splice(extra, 'a', 'n', F)).toBe(extra.replace('old a', 'n'));
  });

  it('replaces the stamp whole and returns a file with no stamp unchanged', () => {
    expect(spliceStamp(doc, '2026-01-02', F)).toBe(doc.replace('old stamp', STAMP));
    expect(spliceStamp('# no stamp\n', '2026-01-02', F)).toBe('# no stamp\n');
  });

  const O = '<!-- capture:a -->';
  const C = '<!-- /capture:a -->';
  const SO = '<!-- capture-stamp -->';
  const SC = '<!-- /capture-stamp -->';

  it.each([
    ['missing opener', `x\n${C}\n`, `"${O}" not found`],
    ['missing closer', `${O}\nx\n`, `"${C}" not found`],
    ['indented', ` ${O}\nx\n${C}\n`, `"${O}" not found`],
    ['reversed', `${C}\nx\n${O}\n`, 'comes before'],
    ['dup opener', `${O}\n${O}\n${C}\n`, `"${O}" appears 2`],
    ['dup closer', `${O}\n${C}\n${C}\n`, `"${C}" appears 2`],
    ['unclosed', `${O}\nx\n${C}\n\`\`\`\ny\n`, 'line 4'],
    ['nested', `${O}\n<!-- capture:b -->\n<!-- /capture:b -->\n${C}\n`, '"<!-- capture:b -->" sits inside'],
    ['orphan marker', `${O}\nx\n${C}\n<!-- capture:new-block -->\n`, '"<!-- capture:new-block -->" has no partner'],
    ['an unlisted pair closed twice', `${O}\nx\n${C}\n<!-- capture:u -->\n<!-- /capture:u -->\n<!-- /capture:u -->\n`, '"<!-- /capture:u -->" is repeated or out of order'],
    ['an unlisted pair written twice', `${O}\nx\n${C}\n<!-- capture:u -->\n<!-- /capture:u -->\n<!-- capture:u -->\n<!-- /capture:u -->\n`, '"<!-- capture:u -->" is repeated or out of order'],
    ['an unlisted reversed pair', `${O}\nx\n${C}\n<!-- /capture:u -->\n<!-- capture:u -->\n`, '"<!-- /capture:u -->" is repeated or out of order'],
    ['two unlisted crossed pairs', `${O}\nx\n${C}\n<!-- capture:u -->\n<!-- capture:v -->\n<!-- /capture:u -->\n<!-- /capture:v -->\n`, '"<!-- capture:u -->" is repeated or out of order'],
  ])('splice refuses %s', (_n, c, m) => {
    expect(() => splice(c, 'a', 'n', F)).toThrow(m);
    expect(() => splice(c, 'a', 'n', F)).toThrow(F);
  });

  it.each([
    ['no closer', `${SO}\nx\n`, `"${SC}" not found`],
    ['no opener', `x\n${SC}\n`, `"${SO}" not found`],
    ['unclosed, no stamp', 'x\n```\ny\n', 'line 2'],
  ])('stamp refuses %s', (_n, c, m) => {
    expect(() => spliceStamp(c, '2026-01-02', F)).toThrow(m);
  });
});
