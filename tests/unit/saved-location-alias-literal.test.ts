/**
 * Saved-alias rendering (plan-alert-shape-hardening T2, design section 3).
 *
 * A saved key can hold anything a hand-edited `locations.json` holds: a backtick, a quote, a
 * backslash, a newline, a bidi override, a zero-width space. These rows pin that every render of
 * such a key (save, list, get, remove, and the malformed-entry remove hint) keeps it inside a
 * fence sized to its content or outside any code span, that each example call names the stored
 * key exactly (its literal `JSON.parse`s to the key), and that no rendered line carries a control,
 * zero-width or bidi character. Plain aliases (`home`, `lake_cabin`) render byte for byte as before,
 * including the G116 backslash in `lake\_cabin`.
 *
 * Every fixture is real JSON text written with `JSON.stringify` into a `mkdtempSync` dir and read
 * by a real `LocationStore(path)` (no `fs` mock, G70). Invisible characters appear in this source
 * only as `\u` escapes (G188).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  handleSaveLocation,
  handleListSavedLocations,
  handleGetSavedLocation,
  handleRemoveSavedLocation,
} from '../../src/handlers/savedLocationsHandler.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { UNSAFE_TEXT_CHAR_CLASS } from '../../src/utils/upstreamText.js';

const TS = '2026-01-01T00:00:00.000Z';

/** One class character, non-global. Lines are tested one at a time, so the newline in the class
 * never matches a line terminator. */
const CLASS_CHAR = new RegExp(`[${UNSAFE_TEXT_CHAR_CLASS}]`);

/** The codex-R2 alias: a run of three backticks, a run of one, `*` and `_`. */
const RUNS_ALIAS = 'x```y`*b*_c_';

/** Non-plain keys, each with the heading text it must render as (outside any code span). */
const NON_PLAIN: ReadonlyArray<{ alias: string; heading: string; saveable: boolean }> = [
  { alias: 'a`b', heading: 'a\\`b', saveable: true },
  { alias: 'say "hi"', heading: 'say "hi"', saveable: true },
  { alias: 'back\\slash', heading: 'back\\\\slash', saveable: true },
  { alias: 'two\nlines', heading: 'two lines', saveable: false },
  { alias: 'rtl\u202Eflip', heading: 'rtl flip', saveable: false },
  { alias: '\u200B', heading: '(alias with no printable characters)', saveable: false },
  { alias: RUNS_ALIAS, heading: 'x\\`\\`\\`y\\`\\*b\\*\\_c\\_', saveable: true },
];

/** Plain keys and their unchanged code-span heading (G116 kept for plain aliases by design). */
const PLAIN: ReadonlyArray<{ alias: string; span: string }> = [
  { alias: 'home', span: '`home`' },
  { alias: 'lake_cabin', span: '`lake\\_cabin`' },
];

function validEntry(): Record<string, unknown> {
  return { name: 'Place', latitude: 47.61, longitude: -122.33, saved_at: TS, updated_at: TS };
}

/** A geocoder that must never be reached: every save below passes coordinates. */
const NO_GEOCODER = {
  geocode: () => {
    throw new Error('geocoder must not be called');
  },
} as unknown as GeocodingService;

let tempDir: string;
let storePath: string;

function writeStore(entries: Record<string, unknown>): LocationStore {
  writeFileSync(storePath, JSON.stringify(entries, null, 2));
  return new LocationStore(storePath);
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content[0].text;
}

/**
 * Walks the lines. A fence opens on a line of three or more backticks and closes on a line of at
 * least as many; every opened fence closes. Inside a fence no backtick run reaches the fence's
 * length. Outside, after escaped backticks are dropped, every code span holds a server identifier
 * (a field or tool name), never alias text, and no backtick is left dangling. No line carries a
 * class character.
 */
function assertContained(text: string): void {
  let fence = 0;
  for (const line of text.split('\n')) {
    expect(CLASS_CHAR.test(line), `class character in line ${JSON.stringify(line)}`).toBe(false);
    const fenceLine = /^(`{3,})$/.exec(line);
    if (fence === 0) {
      if (fenceLine) {
        fence = fenceLine[1].length;
        continue;
      }
      const unescaped = line.replace(/\\`/g, '');
      const spans = [...unescaped.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
      for (const span of spans) {
        expect(span, `code span in line ${JSON.stringify(line)}`).toMatch(/^[a-z_]+$/);
      }
      expect(unescaped.replace(/`[^`]*`/g, ''), `dangling backtick in ${JSON.stringify(line)}`)
        .not.toContain('`');
    } else {
      if (fenceLine && fenceLine[1].length >= fence) {
        fence = 0;
        continue;
      }
      for (const run of line.match(/`+/g) ?? []) {
        expect(run.length, `run inside a ${fence}-backtick fence`).toBeLessThan(fence);
      }
    }
  }
  expect(fence, 'an opened fence never closed').toBe(0);
}

/** Every `location_name=` / `alias=` literal in the text, parsed. */
function literals(text: string): unknown[] {
  return [...text.matchAll(/(?:location_name|alias)=("(?:[^"\\]|\\.)*")\)/g)].map((m) =>
    JSON.parse(m[1])
  );
}

/** The line starting with `prefix`, the rest of it. Exactly one such line. */
function labelText(text: string, prefix: string): string {
  const lines = text.split('\n').filter((l) => l.startsWith(prefix));
  expect(lines, `one line starting ${JSON.stringify(prefix)}`).toHaveLength(1);
  return lines[0].slice(prefix.length);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-alias-literal-'));
  storePath = join(tempDir, 'locations.json');
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe('non-plain saved aliases render contained and copyable', () => {
  for (const { alias, heading, saveable } of NON_PLAIN) {
    const label = JSON.stringify(alias);

    if (saveable) {
      it(`save ${label}: fenced examples whose literals parse to the key, label outside a span`, async () => {
        const store = writeStore({});
        const text = textOf(await handleSaveLocation(
          { alias, latitude: 47.61, longitude: -122.33, name: 'Place' }, store, NO_GEOCODER
        ));
        assertContained(text);
        expect(labelText(text, '**Alias:** ')).toBe(heading);
        expect(literals(text)).toEqual([alias, alias, alias]);
        expect(text).toContain('\n- And all other weather tools\n\n');
      });
    }

    it(`list ${label}: heading outside a span, example literal parses to the key`, async () => {
      const store = writeStore({ [alias]: validEntry() });
      const text = textOf(await handleListSavedLocations(store));
      assertContained(text);
      expect(labelText(text, '## ')).toBe(heading);
      expect(literals(text)).toEqual([alias]);
    });

    it(`get ${label}: heading outside a span, four literals parse to the key`, async () => {
      const store = writeStore({ [alias]: validEntry() });
      const text = textOf(await handleGetSavedLocation({ alias }, store));
      assertContained(text);
      expect(labelText(text, '# Saved Location: ')).toBe(heading);
      expect(literals(text)).toEqual([alias, alias, alias, alias]);
    });

    it(`remove ${label}: confirmation outside a span`, async () => {
      const store = writeStore({ [alias]: validEntry(), keep: validEntry() });
      const text = textOf(await handleRemoveSavedLocation({ alias }, store));
      assertContained(text);
      expect(labelText(text, 'Successfully removed location: ')).toBe(heading);
      expect(store.has(alias)).toBe(false);
    });

    it(`malformed ${label}: the remove hint is fenced and names this exact key`, async () => {
      const store = writeStore({ [alias]: { ...validEntry(), latitude: '47.6' }, keep: validEntry() });
      const text = textOf(await handleListSavedLocations(store));
      assertContained(text);
      expect(text).toContain('Remove it with the call below or repair it in the file below.\n\n');
      const removeCalls = [...text.matchAll(/remove_saved_location\(alias=("(?:[^"\\]|\\.)*")\)/g)];
      expect(removeCalls.map((m) => JSON.parse(m[1]))).toEqual([alias]);
    });
  }

  it('the three-backtick alias gets a fence longer than its run, so the run cannot close it', async () => {
    const store = writeStore({ [RUNS_ALIAS]: validEntry() });
    const text = textOf(await handleGetSavedLocation({ alias: RUNS_ALIAS }, store));
    expect(text).toContain('\n````\nget_forecast(location_name="x```y`*b*_c_")\n');
  });

  it('a bidi or zero-width character is written as a \\u escape in the literal', async () => {
    const store = writeStore({ 'rtl\u202Eflip': validEntry() });
    const text = textOf(await handleGetSavedLocation({ alias: 'rtl\u202Eflip' }, store));
    expect(text).toContain('get_forecast(location_name="rtl\\u202eflip")');
  });
});

describe('plain aliases render byte for byte as before', () => {
  for (const { alias, span } of PLAIN) {
    const literal = `"${alias}"`;

    it(`save ${alias}`, async () => {
      const store = writeStore({});
      const text = textOf(await handleSaveLocation(
        { alias, latitude: 47.61, longitude: -122.33, name: 'Place' }, store, NO_GEOCODER
      ));
      expect(labelText(text, '**Alias:** ')).toBe(span);
      const start = text.indexOf('This location is now saved');
      const end = text.indexOf('*Storage location');
      expect(text.slice(start, end)).toBe(
        'This location is now saved and can be used with any weather tool:\n\n' +
        `- \`get_forecast(location_name=${literal})\`\n` +
        `- \`get_current_conditions(location_name=${literal})\`\n` +
        `- \`get_alerts(location_name=${literal})\`\n` +
        '- And all other weather tools\n\n'
      );
    });

    it(`list ${alias}`, async () => {
      const store = writeStore({ [alias]: validEntry() });
      const text = textOf(await handleListSavedLocations(store));
      expect(labelText(text, '## ')).toBe(span);
      const start = text.indexOf('**Usage Examples:**');
      const end = text.indexOf('*Storage location');
      expect(text.slice(start, end)).toBe(
        '**Usage Examples:**\n\n```\n' + `get_forecast(location_name=${literal})\n` + '```\n\n'
      );
    });

    it(`get ${alias}`, async () => {
      const store = writeStore({ [alias]: validEntry() });
      const text = textOf(await handleGetSavedLocation({ alias }, store));
      expect(text.startsWith(`# Saved Location: ${span}\n\n`)).toBe(true);
      const start = text.indexOf('**Usage Examples:**');
      expect(text.slice(start)).toBe(
        '**Usage Examples:**\n\n```\n' +
        `get_forecast(location_name=${literal})\n` +
        `get_current_conditions(location_name=${literal})\n` +
        `get_alerts(location_name=${literal})\n` +
        `get_air_quality(location_name=${literal})\n` +
        '```\n'
      );
    });

    it(`remove ${alias}`, async () => {
      const store = writeStore({ [alias]: validEntry() });
      const text = textOf(await handleRemoveSavedLocation({ alias }, store));
      expect(text).toBe(
        '# Location Removed\n\n' +
        `Successfully removed location: ${span}\n\n` +
        '**Remaining locations:** 0\n\n' +
        'No saved locations remaining.\n\n' +
        'Use `save_location` to save new locations.'
      );
    });

    it(`malformed ${alias}: the remove hint is today's inline span`, async () => {
      const store = writeStore({ [alias]: { ...validEntry(), latitude: '47.6' } });
      const text = textOf(await handleListSavedLocations(store));
      expect(text).toContain(
        `Remove it with \`remove_saved_location(alias=${literal})\` or repair it in the file below.\n\n`
      );
    });
  }
});

describe('save_location refuses an unsafe alias (T3)', () => {
  const MESSAGE = 'alias must not contain control, zero-width or bidirectional characters';

  for (const alias of ['a\nb', 'a\tb', 'a\u202Eb', 'a\u200Bb']) {
    it(`refuses ${JSON.stringify(alias)} and writes no file`, async () => {
      const store = new LocationStore(storePath);
      await expect(
        handleSaveLocation({ alias, latitude: 47.61, longitude: -122.33, name: 'Place' }, store, NO_GEOCODER)
      ).rejects.toThrow(MESSAGE);
      expect(existsSync(storePath)).toBe(false);
    });
  }

  for (const alias of ['a`b', 'say "hi"']) {
    it(`saves ${JSON.stringify(alias)}`, async () => {
      const store = new LocationStore(storePath);
      await handleSaveLocation({ alias, latitude: 47.61, longitude: -122.33, name: 'Place' }, store, NO_GEOCODER);
      expect(store.get(alias)).toBeDefined();
    });
  }

  it('trims surrounding whitespace before the check', async () => {
    const store = new LocationStore(storePath);
    await handleSaveLocation(
      { alias: '  home\n', latitude: 47.61, longitude: -122.33, name: 'Place' }, store, NO_GEOCODER
    );
    expect(store.get('home')).toBeDefined();
  });

  it('an existing hand-edited key still gets, lists and removes; a save to it is refused', async () => {
    const store = writeStore({ 'two\nlines': validEntry() });
    expect(textOf(await handleGetSavedLocation({ alias: 'two\nlines' }, store))).toContain('two lines');
    expect(textOf(await handleListSavedLocations(store))).toContain('two lines');
    await expect(
      handleSaveLocation(
        { alias: 'two\nlines', latitude: 47.61, longitude: -122.33, name: 'Place' }, store, NO_GEOCODER
      )
    ).rejects.toThrow(MESSAGE);
    expect(textOf(await handleRemoveSavedLocation({ alias: 'two\nlines' }, store)))
      .toContain('Successfully removed');
  });
});
