import { UNSAFE_TEXT_CHARS } from './upstreamText.js';

/**
 * NOAA CPC ENSO discussion page: status and synopsis extraction (pure).
 *
 * The page is HTML. This module strips tags, decodes a bounded entity set, reads the
 * `ENSO Alert System Status:` line against a closed allowlist, and reads the
 * `Synopsis:` paragraph as plain text. The ENSO line is a garnish: a page this module
 * does not recognise gives a reason and the caller omits the line.
 *
 * Input size is bounded by the transport (`CPC_MAX_RESPONSE_BYTES`), so no regex here
 * runs over unbounded input.
 */

/** Byte cap for the CPC ENSO page response (the page measured about 13 KB). */
export const CPC_MAX_RESPONSE_BYTES = 256 * 1024;

/** Longest synopsis rendered, in characters of plain text before escaping. */
export const ENSO_SYNOPSIS_MAX_CHARS = 600;

/** The seven ENSO Alert System statuses CPC publishes. Anything else is refused. */
export const ENSO_STATUSES: readonly string[] = [
  'Not Active',
  'El Niño Watch',
  'El Niño Advisory',
  'Final El Niño Advisory',
  'La Niña Watch',
  'La Niña Advisory',
  'Final La Niña Advisory',
];

export type EnsoParseReason = 'no-status-marker' | 'unknown-status';

export type EnsoParseResult =
  | { status: string; synopsis?: string }
  | { reason: EnsoParseReason };

const STATUS_MARKER = 'ENSO Alert System Status:';
const SYNOPSIS_MARKER = 'Synopsis:';

/**
 * Named entities decoded. A Map, looked up by `has`/`get`: the name comes from the
 * page, and a plain object would answer `constructor` and `__proto__` (G117).
 */
const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['ntilde', 'ñ'],
  ['Ntilde', 'Ñ'],
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', '\u00a0'],
  ['deg', '°'],
  ['ndash', '–'],
  ['mdash', '—'],
]);

function decodeNumeric(digits: string, radix: number, literal: string): string {
  const code = parseInt(digits, radix);
  // BMP only; no NUL and no lone surrogate. Anything else stays literal.
  if (!Number.isFinite(code) || code < 1 || code > 0xffff || (code >= 0xd800 && code <= 0xdfff)) {
    return literal;
  }
  return String.fromCharCode(code);
}

function decodeEntities(text: string): string {
  return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z_][A-Za-z0-9_]*);/g, (literal, body: string) => {
    if (body.startsWith('#')) {
      return body[1] === 'x' || body[1] === 'X'
        ? decodeNumeric(body.slice(2), 16, literal)
        : decodeNumeric(body.slice(1), 10, literal);
    }
    return NAMED_ENTITIES.has(body) ? (NAMED_ENTITIES.get(body) as string) : literal;
  });
}

/** HTML to line-structured plain text. */
function htmlToText(html: string): string {
  const withoutBlocks = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, '')
    // An unclosed script or style block drops to the end of the input.
    .replace(/<(script|style)\b[\s\S]*$/i, '');
  const stripped = withoutBlocks
    // A newline in HTML source is whitespace, not a line break: the live page wraps the
    // status across source lines inside one paragraph. Only block tags end a line.
    // U+FEFF is \s in JS but not whitespace: it stays for the unsafe-character pass,
    // so a literal BOM is removed exactly as the `&#xFEFF;` entity is.
    .replace(/[^\S\uFEFF]+/g, ' ')
    .replace(/<\/?(?:p|br|div|td|tr|li|h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(stripped)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n');
}

function escapeMarkdownPlain(text: string): string {
  return text.replace(/[\\*_`[\]<>#|]/g, '\\$&');
}

/** Parse the CPC ENSO discussion page. Never throws. */
export function parseEnsoStatus(html: string): EnsoParseResult {
  const text = htmlToText(html);

  const statusAt = text.indexOf(STATUS_MARKER);
  if (statusAt === -1) {
    return { reason: 'no-status-marker' };
  }
  const afterStatus = text.slice(statusAt + STATUS_MARKER.length);
  const lineEnd = afterStatus.indexOf('\n');
  const statusLine = (lineEnd === -1 ? afterStatus : afterStatus.slice(0, lineEnd))
    .trim()
    .normalize('NFC');
  if (!ENSO_STATUSES.includes(statusLine)) {
    return { reason: 'unknown-status' };
  }

  const synopsisAt = text.indexOf(SYNOPSIS_MARKER);
  if (synopsisAt === -1) {
    return { status: statusLine };
  }
  const afterSynopsis = text.slice(synopsisAt + SYNOPSIS_MARKER.length);
  const paragraphEnd = afterSynopsis.indexOf('\n\n');
  const raw = paragraphEnd === -1 ? afterSynopsis : afterSynopsis.slice(0, paragraphEnd);
  const plain = raw
    .replace(/\n/g, ' ')
    .replace(UNSAFE_TEXT_CHARS, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  if (plain.length < 1 || plain.length > ENSO_SYNOPSIS_MAX_CHARS) {
    return { status: statusLine };
  }
  return { status: statusLine, synopsis: escapeMarkdownPlain(plain) };
}

/** The one ENSO line. The synopsis is already escaped plain text; the line is never in a code span. */
export function formatEnsoLine(parsed: { status: string; synopsis?: string }): string {
  const head = `**ENSO (NOAA CPC):** ${parsed.status}`;
  return parsed.synopsis ? `${head} — ${parsed.synopsis}` : head;
}
