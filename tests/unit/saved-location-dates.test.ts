/** The dates of a saved place, read from a file that a person can edit. Real store, real file. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleGetSavedLocation, handleListSavedLocations } from '../../src/handlers/savedLocationsHandler.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { textOf } from '../helpers/toolResult.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'saved-location-dates-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** Both answers' date lines, and proof that the file is not touched. */
async function dates(fields: Record<string, unknown>): Promise<{ list: string[]; get: string[] }> {
  const file = join(dir, 'locations.json');
  const body = JSON.stringify({ cabin: { name: 'Cabin', latitude: 39.1, longitude: -120, ...fields } });
  writeFileSync(file, body);
  const store = new LocationStore(file);
  const pick = (text: string): string[] => text.replace(/[\u202F\u00A0]/g, ' ').split('\n').filter(l => /^\*\*(Saved|Updated|Last Updated):/.test(l));
  const list = pick(textOf(await handleListSavedLocations(store)));
  const get = pick(textOf(await handleGetSavedLocation({ alias: 'cabin' }, store)));
  expect(readFileSync(file, 'utf8')).toBe(body);
  return { list, get };
}

const GOOD = '2026-06-15T18:00:00.000Z';

describe('the date lines of a saved place', () => {
  it.each<[string, Record<string, unknown>]>([
    ['absent', {}], ['null', { saved_at: null, updated_at: null }], ['a number', { saved_at: 5, updated_at: 5 }],
    ['a word', { saved_at: 'x', updated_at: 'x' }], ['empty', { saved_at: '', updated_at: '' }]
  ])('%s: not known', async (_name, fields) => {
    expect(await dates(fields)).toEqual({ list: ['**Saved:** not known'], get: ['**Saved:** not known'] });
  });

  it('only the update date cannot be read', async () => {
    const { list, get } = await dates({ saved_at: GOOD, updated_at: null });
    expect(list).toEqual(['**Saved:** Jun 15, 2026', '**Updated:** not known']);
    expect(get).toEqual([expect.stringMatching(/^\*\*Saved:\*\* Jun 1[56], 2026/), '**Last Updated:** not known']);
  });

  it('good dates print as before', async () => {
    const { list, get } = await dates({ saved_at: GOOD, updated_at: '2026-07-20T18:00:00.000Z' });
    expect(list).toEqual(['**Saved:** Jun 15, 2026', '**Updated:** Jul 20, 2026']);
    expect(get).toHaveLength(2);
    expect(get.join()).not.toContain('not known');
  });
});
