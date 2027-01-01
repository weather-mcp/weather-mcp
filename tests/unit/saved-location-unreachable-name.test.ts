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

const WARNING = '⚠️ No call matches this name itself';
const CAUSE = 'because of a capital letter or a space at an end (weather tools look through the alternate names too)';

/** The block of one place: from its heading to the next heading or the footer. */
function blockOf(text: string, alias: string): string {
  const start = text.indexOf(`## \`${alias}\``);
  expect(start).toBeGreaterThan(-1);
  return text.slice(start + 3).split(/\n(?:## |---)/)[0];
}

describe('a saved name that no call can reach', () => {
  it('is listed with its data and a line that says so; a good name has no line', async () => {
    const store = storeOf({ barn: { ...PLACE, name: 'Old barn' }, Beach: PLACE, cabin: { ...PLACE, name: 'Log cabin' } });
    const before = readFileSync(file, 'utf8');
    const text = (await handleListSavedLocations(store)).content[0].text;
    const beach = blockOf(text, 'Beach');
    for (const [alias, name] of [['barn', 'Old barn'], ['cabin', 'Log cabin']]) {
      expect(blockOf(text, alias)).toContain(name);
      expect(blockOf(text, alias)).not.toContain(WARNING);
    }
    expect(beach).toContain(WARNING);
    expect(beach).toContain('change the name in the file below');
    expect(beach).toContain('Ames farm');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('claims nothing about an alternate name, by which a weather tool does find the place', async () => {
    const place = { ...PLACE, alternateNames: ['Beach'] };
    const store = storeOf({ Beach: place });
    expect(await resolveLocationAsync({ location_name: 'Beach' }, store, NO_GEOCODER)).toMatchObject({ latitude: 42.03 });
    const listed = blockOf((await handleListSavedLocations(store)).content[0].text, 'Beach');
    expect(listed).toContain('Weather tools look through the alternate names too.');
    expect(listed).not.toMatch(/no tool/i);
    const failed = await message(resolveLocationAsync({ location_name: 'x' }, store, NO_GEOCODER));
    expect(failed).toContain(`${CAUSE}: Beach`);

    const both = storeOf({ Beach: place, beach: { ...PLACE, latitude: 20 } });
    expect(await resolveLocationAsync({ location_name: 'Beach' }, both, NO_GEOCODER)).toMatchObject({ latitude: 20 });
  });

  it.each([
    ['description', { description: 42 }], ['name', { name: 7 }], ['activities', { activities: 'x' }]
  ])('a damaged %s keeps its alternate name working, and the list does not deny it', async (field, damage) => {
    const store = storeOf({ Beach: { ...PLACE, alternateNames: ['Beach'], ...damage } });
    expect(await resolveLocationAsync({ location_name: 'Beach' }, store, NO_GEOCODER)).toMatchObject({ latitude: 42.03 });
    for (const [isRemote, repair] of [[false, 'Repair or remove it in the file below.'], [true, "Ask the server's operator to repair the saved-locations file."]] as const) {
      const listed = blockOf(await runWithCallerAudience(isRemote, async () => (await handleListSavedLocations(store)).content[0].text), 'Beach');
      expect(listed).toContain(`This entry cannot be shown: \`${field}\` `);
      expect(listed).toContain(`Weather tools look through the alternate names too. ${repair}`);
      expect(listed).not.toContain('No tool call can use this entry');
    }
  });

  it.each([['entry', null], ['latitude', { ...PLACE, latitude: 'x' }], ['longitude', { ...PLACE, longitude: 999 }]])(
    'a damaged %s: the list speaks of the entry, because its name can find another place', async (field, damaged) => {
      const store = storeOf({ Beach: damaged, pier: { ...PLACE, latitude: 20, alternateNames: ['Beach'] } });
      expect(await resolveLocationAsync({ location_name: 'Beach' }, store, NO_GEOCODER)).toMatchObject({ latitude: 20 });
      const listed = blockOf((await handleListSavedLocations(store)).content[0].text, 'Beach');
      expect(listed).toContain(`This entry cannot be shown: \`${field}\` `);
      expect(listed).toContain('No tool call can use this entry, so repair or remove it in the file below.');
      expect(listed).not.toContain('name cannot');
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
      `Available locations: barn\n\nSaved under a name that no call matches itself, ${CAUSE}: Beach`
    );
  });

  it('never says that nothing is saved when only such names are', async () => {
    const text = await message(Promise.resolve().then(() => handleGetSavedLocation({ alias: 'x' }, storeOf({ Beach: PLACE, ' hut': PLACE }))));
    expect(text).toContain(`Available locations: none\n\nSaved under names that no call matches itself, ${CAUSE}: Beach,`);
    expect(text).not.toContain('No saved locations');
  });
});
