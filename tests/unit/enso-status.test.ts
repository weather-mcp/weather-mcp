import { describe, it, expect } from 'vitest';
import {
  ENSO_STATUSES,
  ENSO_SYNOPSIS_MAX_CHARS,
  CPC_MAX_RESPONSE_BYTES,
  parseEnsoStatus,
  formatEnsoLine,
} from '../../src/utils/ensoStatus.js';

const SYNOPSIS =
  'El Ni&ntilde;o continues to strengthen, with a strong-to-very strong El Ni&ntilde;o likely through January-March 2027 (remaining greater than a 79% chance).';

function page(status: string, synopsis: string | null = SYNOPSIS): string {
  const syn = synopsis === null ? '' : `<p><b>Synopsis:</b> ${synopsis}</p>`;
  return `<html><head><style>.x{color:red}</style><script>var s="ENSO Alert System Status: Final La Nina Watch";</script></head>
<body><div class="a"><h2>ENSO Diagnostic Discussion</h2>
<p><strong>ENSO Alert System Status:</strong> <font color="red">${status}</font></p>
<p>Some other text.</p>
${syn}
<p>Next paragraph.</p></div></body></html>`;
}

const FULL_LINE =
  '**ENSO (NOAA CPC):** El Niño Advisory — El Niño continues to strengthen, with a strong-to-very strong El Niño likely through January-March 2027 (remaining greater than a 79% chance).';

describe('parseEnsoStatus / formatEnsoLine', () => {
  it('renders the whole line for a realistic page', () => {
    const parsed = parseEnsoStatus(page('El Ni&ntilde;o Advisory'));
    expect('reason' in parsed).toBe(false);
    if ('reason' in parsed) return;
    expect(formatEnsoLine(parsed)).toBe(FULL_LINE);
  });

  it('exports the constants', () => {
    expect(ENSO_SYNOPSIS_MAX_CHARS).toBe(600);
    expect(CPC_MAX_RESPONSE_BYTES).toBe(262144);
  });

  it.each([
    ['Not Active', 'Not Active'],
    ['El Ni&ntilde;o Watch', 'El Niño Watch'],
    ['El Ni&ntilde;o Advisory', 'El Niño Advisory'],
    ['Final El Ni&ntilde;o Advisory', 'Final El Niño Advisory'],
    ['La Ni&ntilde;a Watch', 'La Niña Watch'],
    ['La Ni&ntilde;a Advisory', 'La Niña Advisory'],
    ['Final La Ni&ntilde;a Advisory', 'Final La Niña Advisory'],
  ])('accepts the status %s', (raw, decoded) => {
    expect(parseEnsoStatus(page(raw, null))).toEqual({ status: decoded });
    expect(ENSO_STATUSES).toContain(decoded);
  });

  it('lists exactly seven statuses', () => {
    expect(ENSO_STATUSES).toHaveLength(7);
  });

  it.each([
    ['El Nino Advisory'],
    ['El Ni&ntilde;o Warning'],
    [''],
    ['El Ni&ntilde;o Advisory is in effect'],
    ['el ni&ntilde;o advisory'],
  ])('refuses the status "%s" as unknown-status', (raw) => {
    expect(parseEnsoStatus(page(raw))).toEqual({ reason: 'unknown-status' });
  });

  it('gives no-status-marker when the marker is absent', () => {
    expect(parseEnsoStatus('<p>Nothing here</p>')).toEqual({ reason: 'no-status-marker' });
  });

  it('does not match the marker case-insensitively', () => {
    expect(parseEnsoStatus('<p>enso alert system status: Not Active</p>')).toEqual({
      reason: 'no-status-marker',
    });
  });

  it('does not read the status past the line end', () => {
    const html = '<p>ENSO Alert System Status: </p><p>Not Active</p>';
    expect(parseEnsoStatus(html)).toEqual({ reason: 'unknown-status' });
  });

  it('ignores marker text inside script and style blocks', () => {
    const html = '<script>ENSO Alert System Status: Not Active</script><style>ENSO Alert System Status: Not Active</style><p>body</p>';
    expect(parseEnsoStatus(html)).toEqual({ reason: 'no-status-marker' });
  });

  it('ignores an unclosed script block', () => {
    expect(parseEnsoStatus('<script>ENSO Alert System Status: Not Active')).toEqual({
      reason: 'no-status-marker',
    });
  });

  it('decodes numeric entities, decimal and hex', () => {
    expect(parseEnsoStatus(page('El Ni&#241;o Watch', null))).toEqual({ status: 'El Niño Watch' });
    expect(parseEnsoStatus(page('El Ni&#xF1;o Watch', null))).toEqual({ status: 'El Niño Watch' });
  });

  it('keeps an unknown entity literal', () => {
    const parsed = parseEnsoStatus(page('Not Active', 'Value &bogus; here.'));
    expect(parsed).toEqual({ status: 'Not Active', synopsis: 'Value &bogus; here.' });
  });

  it('keeps an out-of-range numeric entity literal', () => {
    const parsed = parseEnsoStatus(page('Not Active', 'A &#x1F600; B &#0; C &#xD800; D.'));
    expect(parsed).toEqual({ status: 'Not Active', synopsis: 'A &\\#x1F600; B &\\#0; C &\\#xD800; D.' });
  });

  it('does not decode object-prototype names as entities (G117)', () => {
    const parsed = parseEnsoStatus(
      page('Not Active', 'a &constructor; b &toString; c &__proto__; d &hasOwnProperty; e'),
    );
    expect(parsed).toEqual({
      status: 'Not Active',
      synopsis: 'a &constructor; b &toString; c &\\_\\_proto\\_\\_; d &hasOwnProperty; e',
    });
  });

  it('renders the status alone for a 601-character synopsis', () => {
    const parsed = parseEnsoStatus(page('Not Active', 'a'.repeat(601)));
    expect(parsed).toEqual({ status: 'Not Active' });
    expect(formatEnsoLine(parsed as { status: string })).toBe('**ENSO (NOAA CPC):** Not Active');
  });

  it('keeps a 600-character synopsis', () => {
    const parsed = parseEnsoStatus(page('Not Active', 'a'.repeat(600)));
    expect(parsed).toEqual({ status: 'Not Active', synopsis: 'a'.repeat(600) });
  });

  it('renders the status alone when there is no synopsis', () => {
    const parsed = parseEnsoStatus(page('Not Active', null));
    expect(parsed).toEqual({ status: 'Not Active' });
    expect(formatEnsoLine(parsed as { status: string })).toBe('**ENSO (NOAA CPC):** Not Active');
  });

  it('renders the status alone for an empty synopsis', () => {
    expect(parseEnsoStatus(page('Not Active', ' '))).toEqual({ status: 'Not Active' });
  });

  it('escapes Markdown and removes controls in the synopsis', () => {
    const synopsis = 'a *bold* [x](y) # tick ` pipe | back\\ under_ lt<gt> ctl\u0001\u0085end';
    const parsed = parseEnsoStatus(page('Not Active', synopsis.replace(/</g, '&lt;')));
    if ('reason' in parsed) throw new Error('unexpected reason');
    expect(formatEnsoLine(parsed)).toBe(
      '**ENSO (NOAA CPC):** Not Active — a \\*bold\\* \\[x\\](y) \\# tick \\` pipe \\| back\\\\ under\\_ lt\\<gt\\> ctlend',
    );
  });

  it.each([
    ['a literal BOM', 'El\uFEFFNino here.'],
    ['the &#xFEFF; entity', 'El&#xFEFF;Nino here.'],
  ])('removes U+FEFF from the synopsis when it is %s', (_label, synopsis) => {
    expect(parseEnsoStatus(page('Not Active', synopsis))).toEqual({
      status: 'Not Active',
      synopsis: 'ElNino here.',
    });
  });

  it('collapses the two spaces round a removed BOM to one', () => {
    expect(parseEnsoStatus(page('Not Active', 'a \uFEFF b'))).toEqual({ status: 'Not Active', synopsis: 'a b' });
  });

  it('reads a multi-line synopsis up to the blank line', () => {
    const html = '<p>ENSO Alert System Status: Not Active</p><p>Synopsis: first<br>second</p><p>third</p>';
    expect(parseEnsoStatus(html)).toEqual({ status: 'Not Active', synopsis: 'first second' });
  });
});

describe('parseEnsoStatus on the live CPC markup (2026-11-30)', () => {
  // Verbatim shape of ensodisc.shtml: the status and synopsis are wrapped across source
  // lines inside one paragraph, so a source newline must not end the line.
  const LIVE = `<p><strong>ENSO Alert System Status: </font>
<a href="./enso-alert-readme.shtml" class="homepagelinks">
<font face="verdana,arial,serif" size="2">
<span style="color:red">El Ni&ntilde;o Advisory</span>
</strong></font></a></p>
									<p align="justify"><font face="verdana,arial" size="2">
<u>Synopsis:</u>&nbsp;<strong>
El Ni&ntilde;o continues to strengthen, with a strong-to-very strong El Ni&ntilde;o likely through January-March 2027 (remaining greater than a 79&#37; chance).
</strong></font></p>
									<font face="verdana,arial" size="2">`;

  it('reads the status and synopsis across source newlines', () => {
    const parsed = parseEnsoStatus(LIVE);
    expect(parsed).toEqual({
      status: 'El Ni\u00f1o Advisory',
      synopsis:
        'El Ni\u00f1o continues to strengthen, with a strong-to-very strong El Ni\u00f1o likely through January-March 2027 (remaining greater than a 79% chance).',
    });
  });
});

