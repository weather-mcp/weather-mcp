/**
 * The part of the zip reader (`src/utils/kmz.ts`) that takes any suffix. The rules of the archive itself are in
 * `kmz.test.ts`, which reads the same code through `readFirstKmlEntry`.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readFirstKmlEntry, readFirstZipEntry } from '../../src/utils/kmz.js';
import { zipOf } from '../helpers/zip.js';

describe('readFirstZipEntry', () => {
  it('reads the text entry of a file recorded from DWD', () => {
    const text = readFirstZipEntry(readFileSync(new URL('../fixtures/dwd-observations/tu_00433.zip', import.meta.url)), '.txt');
    expect(text).toMatch(/^STATIONS_ID;MESS_DATUM; {2}QN;PP_10;TT_10;TM5_10;RF_10;TD_10;eor/);
  });

  it('takes the first entry with the suffix, in any case, and skips the others', () => {
    const zip = zipOf(['a.csv', 'one'], ['b.TXT', 'two'], ['c.txt', 'three'], ['d.kml', 'four']);
    expect(readFirstZipEntry(zip, '.txt')).toBe('two');
    expect(readFirstZipEntry(zip, '.csv')).toBe('one');
    expect(readFirstKmlEntry(zip)).toBe('four');
  });

  it('refuses an archive with no such entry, and a name shorter than the suffix', () => {
    expect(() => readFirstZipEntry(zipOf(['a.kml', 'x'], ['txt', 'y']), '.txt')).toThrow('KMZ archive has no KML entry');
  });
});
