/** The dates of a saved place, read from a file that a person can edit. Real store, real file. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleGetSavedLocation, handleListSavedLocations } from '../../src/handlers/savedLocationsHandler.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { textOf } from '../helpers/toolResult.js';

const GOOD = '2026-06-15T18:00:00.000Z';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'saved-location-dates-'));
  // The dates print on the clock of the computer
  vi.stubEnv('TZ', 'UTC');
  vi.stubEnv('WEATHER_TIME_FORMAT', '12h');
  expect(new Date(GOOD).getHours()).toBe(18);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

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

describe('the date lines of a saved place', () => {
  it.each<[string, Record<string, unknown>]>([
    ['absent', {}], ['null', { saved_at: null, updated_at: null }], ['a number', { saved_at: 5, updated_at: 5 }],
    ['a word', { saved_at: 'x', updated_at: 'x' }], ['empty', { saved_at: '', updated_at: '' }],
    ['0', { saved_at: '0', updated_at: '0' }],
    ['2026', { saved_at: '2026', updated_at: '2026' }],
    ['2026-02-30T12:00:00.000Z', { saved_at: '2026-02-30T12:00:00.000Z', updated_at: '2026-02-30T12:00:00.000Z' }],
    ['2026-02-29', { saved_at: '2026-02-29', updated_at: '2026-02-29' }],
    ['2026-13-01T00:00:00Z', { saved_at: '2026-13-01T00:00:00Z', updated_at: '2026-13-01T00:00:00Z' }],
    ['2026-06-15T25:00:00Z', { saved_at: '2026-06-15T25:00:00Z', updated_at: '2026-06-15T25:00:00Z' }],
    ['12:30', { saved_at: '12:30', updated_at: '12:30' }],
    ['Jun 15, 2026', { saved_at: 'Jun 15, 2026', updated_at: 'Jun 15, 2026' }],
    ['2026-06-15 or so', { saved_at: '2026-06-15 or so', updated_at: '2026-06-15 or so' }]
  ])('%s: not known', async (_name, fields) => {
    expect(await dates(fields)).toEqual({ list: ['**Saved:** not known'], get: ['**Saved:** not known'] });
  });

  it('only the update date cannot be read', async () => {
    const { list, get } = await dates({ saved_at: GOOD, updated_at: null });
    expect(list).toEqual(['**Saved:** Jun 15, 2026', '**Updated:** not known']);
    expect(get).toEqual(['**Saved:** Jun 15, 2026, 6:00 PM', '**Last Updated:** not known']);
  });

  it('good dates print as before', async () => {
    const { list, get } = await dates({ saved_at: GOOD, updated_at: '2026-07-20T18:00:00.000Z' });
    expect(list).toEqual(['**Saved:** Jun 15, 2026', '**Updated:** Jul 20, 2026']);
    expect(get).toEqual(['**Saved:** Jun 15, 2026, 6:00 PM', '**Last Updated:** Jul 20, 2026, 6:00 PM']);
  });

  it.each([
    ['2028-02-29T12:00:00.000Z', 'Feb 29, 2028, 12:00 PM'],
    ['2026-06-15T23:30:00+02:00', 'Jun 15, 2026, 9:30 PM'],
    ['2026-06-15', 'Jun 15, 2026, 12:00 AM']
  ])('%s is a date', async (stored, expected) => {
    const { list, get } = await dates({ saved_at: stored, updated_at: stored });
    expect(get).toEqual([`**Saved:** ${expected}`]);
    expect(list).toEqual([`**Saved:** ${expected.split(', ').slice(0, 2).join(', ')}`]);
  });
});
