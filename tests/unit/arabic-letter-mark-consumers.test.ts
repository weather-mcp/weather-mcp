/**
 * U+061C ARABIC LETTER MARK, one row per consumer of the shared unsafe-text class
 * (plan-single-line-text-alm T2). The class and its property lock are in
 * `bidi-control-coverage.test.ts`; these rows pin what each consumer does with the character.
 *
 * The character is named once as an escape and every input is built from it (G188).
 * Saved-location fixtures use a `mkdtempSync` store path per test, never the real home.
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
import {
  formatCriticalAlertBanner,
  type CriticalAlertCandidate,
} from '../../src/utils/criticalAlert.js';
import { quoteCallerValue } from '../../src/utils/validation.js';

const ALM = '\u061C';
const TS = '2026-01-01T00:00:00.000Z';
const MESSAGE = 'alias must not contain control, zero-width or bidirectional characters';

/** Shaped like `tornadoWarning` in criticalAlert.test.ts. */
const warning: CriticalAlertCandidate = {
  event: 'Tornado Warning',
  severity: 'Extreme',
  urgency: 'Immediate',
  certainty: 'Observed',
  response: 'Shelter',
  senderName: 'NWS Grand Rapids MI',
  expires: '2026-09-03T16:15:00-04:00',
};

function validEntry(): Record<string, unknown> {
  return { name: 'Place', latitude: 47.61, longitude: -122.33, saved_at: TS, updated_at: TS };
}

/** A geocoder that must never be reached: every save passes coordinates. */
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
  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-alm-'));
  storePath = join(tempDir, 'locations.json');
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe('critical-alert banner fields (F1)', () => {
  it('replaces U+061C with a space in the event and the sender', () => {
    const banner = formatCriticalAlertBanner(
      { ...warning, event: `Tornado${ALM}Warning`, senderName: `NWS${ALM}Detroit` },
      1,
      'America/Detroit'
    );
    expect(banner).toContain('LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning');
    expect(banner).toContain('NWS Detroit');
    expect(banner).not.toContain(ALM);
  });

  it('control: a plain event and sender render unchanged', () => {
    const banner = formatCriticalAlertBanner(warning, 1, 'America/Detroit');
    expect(banner).toContain('LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning');
    expect(banner).toContain('NWS Grand Rapids MI');
  });
});

describe('caller value echo (F4)', () => {
  it('shows U+061C as a lowercase \\u escape', () => {
    expect(quoteCallerValue(`a${ALM}b`)).toBe('a\\u061cb');
  });

  it('control: a plain value is echoed as is', () => {
    expect(quoteCallerValue('plain')).toBe('plain');
  });
});

describe('saved aliases (F10)', () => {
  it('save_location refuses an alias holding U+061C and writes no file', async () => {
    const store = new LocationStore(storePath);
    await expect(
      handleSaveLocation(
        { alias: `home${ALM}`, latitude: 47.61, longitude: -122.33, name: 'Place' },
        store,
        NO_GEOCODER
      )
    ).rejects.toThrow(new Error(MESSAGE));
    expect(existsSync(storePath)).toBe(false);
  });

  it('a stored alias holding U+061C lists as non-plain with an escaped literal', async () => {
    const key = `a${ALM}b`;
    const store = writeStore({ [key]: validEntry() });
    const text = textOf(await handleListSavedLocations(store));
    expect(labelText(text, '## ')).toBe('a b');
    expect(text).not.toContain(ALM);
    expect(text).toContain('location_name="a\\u061cb"');
    expect(literals(text)).toEqual([key]);
  });

  it('a stored alias holding U+061C still resolves through get_saved_location', async () => {
    const key = `a${ALM}b`;
    const store = writeStore({ [key]: validEntry() });
    const text = textOf(await handleGetSavedLocation({ alias: key }, store));
    expect(text).toContain('47.61');
  });

  it('a stored alias holding U+061C can be removed', async () => {
    const key = `a${ALM}b`;
    const store = writeStore({ [key]: validEntry(), keep: validEntry() });
    const text = textOf(await handleRemoveSavedLocation({ alias: key }, store));
    expect(text).toContain('Successfully removed');
    expect(store.has(key)).toBe(false);
    expect(store.has('keep')).toBe(true);
  });
});
