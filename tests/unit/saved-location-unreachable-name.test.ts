/** A hand-edited name with a capital letter or an outer space: no call reaches it, so the texts say so and never offer it. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleGetSavedLocation, handleListSavedLocations, handleRemoveSavedLocation } from '../../src/handlers/savedLocationsHandler.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { resolveLocationAsync } from '../../src/utils/locationResolver.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';

const PLACE = { name: 'Ames farm', latitude: 42.03, longitude: -93.62, saved_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
const NO_GEOCODER = {} as never;
let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'unreachable-'));
  file = join(dir, 'locations.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function storeOf(entries: Record<string, unknown>): LocationStore {
  writeFileSync(file, JSON.stringify(entries));
  return new LocationStore(file);
}
const message = async (run: Promise<unknown>): Promise<string> =>
  run.then(() => { throw new Error('no error'); }, (error: Error) => error.message);

const WARNING = '⚠️ No tool can find this place by this name';

describe('a saved name that no call can reach', () => {
  it('is listed with its data and a line that says so; a good name has no line', async () => {
    const store = storeOf({ barn: PLACE, Beach: PLACE });
    const before = readFileSync(file, 'utf8');
    const text = (await handleListSavedLocations(store)).content[0].text;
    const [barn, beach] = [text.slice(text.indexOf('## `barn`'), text.indexOf('## `Beach`')), text.slice(text.indexOf('## `Beach`'))];
    expect(barn).not.toContain(WARNING);
    expect(beach).toContain(WARNING);
    expect(beach).toContain('change the name in the file below');
    expect(beach).toContain('Ames farm');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('gives a remote caller the operator, not the file', async () => {
    const store = storeOf({ Beach: PLACE });
    const text = await runWithCallerAudience(true, async () => (await handleListSavedLocations(store)).content[0].text);
    expect(text).toContain("or ask the server's operator to repair the saved-locations file.");
    expect(text).not.toContain('file below');
  });

  it.each([
    ['get', (s: LocationStore) => handleGetSavedLocation({ alias: 'Beach' }, s)],
    ['remove', (s: LocationStore) => handleRemoveSavedLocation({ alias: 'Beach' }, s)],
    ['a weather tool', (s: LocationStore) => resolveLocationAsync({ location_name: 'Beach' }, s, NO_GEOCODER)]
  ] as Array<[string, (s: LocationStore) => Promise<unknown>]>)('%s does not offer it as available, and names it', async (_, run) => {
    const text = await message(Promise.resolve().then(() => run(storeOf({ barn: PLACE, Beach: PLACE }))));
    expect(text).toContain(
      'Available locations: barn\n\nSaved, but no tool can find it by this name, because of a capital letter or a space at an end: Beach'
    );
  });

  it('never says that nothing is saved when only such names are', async () => {
    const text = await message(Promise.resolve().then(() => handleGetSavedLocation({ alias: 'x' }, storeOf({ Beach: PLACE, ' hut': PLACE }))));
    expect(text).toContain('Available locations: none\n\nSaved, but no tool can find them by this name');
    expect(text).not.toContain('No saved locations');
  });
});
