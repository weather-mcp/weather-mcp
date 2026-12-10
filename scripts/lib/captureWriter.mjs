/**
 * The writer behind scripts/capture-examples.mjs (pure, I/O-free: no file, no clock).
 *
 * Captured server text goes into an example file by slicing, never by `String.prototype.replace`:
 * a replacement string reads `$&`, `$1` and `$$` as patterns, so a body holding one would be
 * rewritten. Markers are found line by line and only outside code fences, so a captured body that
 * quotes a marker, or a file that shows one in a fence, can neither end nor start a block.
 *
 * A file the writer cannot read with certainty throws a plain Error naming the file; the caller
 * reports it and leaves the file unchanged.
 */
import { captureFence } from './captureFence.mjs';

/** A marker is the whole line: no indent, no trailing space. */
const MARKER_LINE = /^<!-- \/?capture(?:-stamp|:\S+) -->$/;

/** Render args as a compact JS-style call, e.g. get_forecast({ days: 3 }). */
export function formatCall(tool, args) {
  if (Object.keys(args).length === 0) return `${tool}({})`;
  const body = JSON.stringify(args, null, 2).replace(/"([A-Za-z_][A-Za-z0-9_]*)":/g, '$1:');
  return `${tool}(${body})`;
}

/** Build the details block that replaces a capture marker's contents. */
export function renderCapture(call, text) {
  const body = text.trimEnd();
  const fence = captureFence(body);
  return [
    '<details>',
    `<summary>🔍 Tool call & raw server output — <code>${call.tool}</code></summary>`,
    '',
    '**Call:**',
    '',
    '```js',
    formatCall(call.tool, call.args),
    '```',
    '',
    '**The server returned** (verbatim — this is exactly what the MCP client receives):',
    '',
    `${fence}markdown`,
    body,
    fence,
    '',
    '</details>',
  ].join('\n');
}

/**
 * Marker lines outside code fences, with their offsets. One trailing `\r` is ignored when a line
 * is read (a CRLF checkout), and the offsets still count it. A fence that never closes throws.
 */
function findMarkers(content, file) {
  const markers = [];
  let open = null;
  let start = 0;
  let number = 0;
  for (const raw of content.split('\n')) {
    number += 1;
    const text = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (open) {
      const close = /^ {0,3}(`{3,})[ \t]*$/.exec(text);
      if (close && close[1].length >= open.width) open = null;
    } else {
      const fence = /^ {0,3}(`{3,})[^`]*$/.exec(text);
      if (fence) open = { width: fence[1].length, number };
      else if (MARKER_LINE.test(text)) markers.push({ text, start, end: start + text.length });
    }
    start += raw.length + 1;
  }
  if (open) throw new Error(`code fence opened on line ${open.number} of ${file} never closes`);
  return markers;
}

/** The marker that pairs with this one: an opener's closer, a closer's opener. */
function partnerOf(text) {
  return text.startsWith('<!-- /') ? `<!-- ${text.slice(6)}` : `<!-- /${text.slice(5)}`;
}

/** Replace what lies between one marker pair; refuse any file whose markers are not sound. */
function replaceBetween(content, name, replacement, file, optional) {
  const markers = findMarkers(content, file);
  const opener = `<!-- ${name} -->`;
  const closer = `<!-- /${name} -->`;
  const opens = markers.filter((m) => m.text === opener);
  const closes = markers.filter((m) => m.text === closer);
  if (optional && opens.length === 0 && closes.length === 0) return content;
  for (const [marker, found] of [[opener, opens], [closer, closes]]) {
    if (found.length === 0) throw new Error(`marker "${marker}" not found in ${file}`);
    if (found.length > 1) throw new Error(`marker "${marker}" appears ${found.length} times in ${file}`);
  }
  const [from] = opens;
  const [to] = closes;
  if (to.start < from.start) throw new Error(`marker "${closer}" comes before "${opener}" in ${file}`);
  const orphan = markers.find((m) => !markers.some((o) => o.text === partnerOf(m.text)));
  if (orphan) throw new Error(`marker "${orphan.text}" has no partner in ${file}`);
  const inner = markers.find((m) => m.start > from.start && m.start < to.start);
  if (inner) throw new Error(`marker "${inner.text}" sits inside "${name}" in ${file}`);
  // Every other pair too, listed by the caller or not: an opener, then its own closer, once per file.
  const seen = new Set();
  for (let i = 0; i < markers.length; i += 2) {
    const { text } = markers[i];
    if (text.startsWith('<!-- /') || seen.has(text) || markers[i + 1]?.text !== partnerOf(text)) {
      throw new Error(`marker "${text}" is repeated or out of order in ${file}`);
    }
    seen.add(text);
  }
  return `${content.slice(0, from.end)}\n${replacement}\n${content.slice(to.start)}`;
}

/** Replace the contents between <!-- capture:id --> markers. */
export function splice(content, id, replacement, file) {
  return replaceBetween(content, `capture:${id}`, replacement, file, false);
}

/** Replace the stamp; a file with neither stamp marker is returned unchanged (the stamp is optional). */
export function spliceStamp(content, date, file) {
  const stamp = `*Captured ${date} — raw output is live data and will differ when regenerated (\`npm run examples\`).*`;
  return replaceBetween(content, 'capture-stamp', stamp, file, true);
}
