/** The rule behind the live check of the FIRMS region boxes: which rows both files should hold. */
import { describe, it, expect } from 'vitest';
import { rowsToCompare } from '../helpers/firmsRegionCoverage.js';
import type { FIRMSRegionResult } from '../../src/services/firms.js';
import type { FIRMSDetection, FIRMSRegionDefinition } from '../../src/types/firms.js';

const ALASKA: FIRMSRegionDefinition = { file: 'Alaska', boxes: [{ west: -165, south: 55, east: -140, north: 70 }] };

const row = (acquiredAt: string, latitude = 64, longitude = -150): FIRMSDetection => ({
  latitude, longitude, frp: 5, confidence: 'nominal', acquiredAt, daynight: 'D', satellite: 'N20'
});
const file = (lastModified: string | undefined, ...detections: FIRMSDetection[]): FIRMSRegionResult => ({
  detections, lastModified
});
const times = (rows: FIRMSDetection[]): string[] => rows.map((d) => d.acquiredAt);

// Both files made on 2026-12-22, the regional one first.
const REGIONAL_MADE = 'Tue, 22 Dec 2026 16:30:00 GMT';
const GLOBAL_MADE = 'Tue, 22 Dec 2026 17:00:00 GMT';

describe('rowsToCompare, an empty regional file', () => {
  it.each([
    ['a row acquired after the file was made', '2026-12-22T16:45:00.000Z', false],
    ['a row inside the 6 hours before it', '2026-12-22T10:31:00.000Z', false],
    ['a row exactly 6 hours before it', '2026-12-22T10:30:00.000Z', true],
    ['an old row, which the file should hold', '2026-12-21T12:00:00.000Z', true],
    ['the first minute of the day before', '2026-12-21T00:00:00.000Z', true],
    ['a row of a day that a later file has dropped', '2026-12-20T23:59:00.000Z', false]
  ])('%s', (_label, acquiredAt, compared) => {
    const rows = rowsToCompare(ALASKA, file(GLOBAL_MADE, row(acquiredAt)), file(REGIONAL_MADE));
    expect(times(rows)).toEqual(compared ? [acquiredAt] : []);
  });

  it.each([
    ['the regional file', GLOBAL_MADE, undefined],
    ['the Global file', undefined, REGIONAL_MADE]
  ])('compares nothing with no date for %s', (_label, globalMade, regionalMade) => {
    const old = row('2026-12-21T12:00:00.000Z');
    expect(rowsToCompare(ALASKA, file(globalMade, old), file(regionalMade))).toEqual([]);
  });
});

describe('rowsToCompare, a regional file with rows', () => {
  const T = (hour: number): string => `2026-12-22T${String(hour).padStart(2, '0')}:00:00.000Z`;
  const global = file(GLOBAL_MADE, row(T(1)), row(T(5)), row(T(9)), row(T(12)), row(T(5), 40, 20));

  it('regional file first: newer than the oldest Global row and older than its own newest, in the box', () => {
    expect(times(rowsToCompare(ALASKA, global, file(REGIONAL_MADE, row(T(3)), row(T(10)))))).toEqual([T(5), T(9)]);
  });

  it('Global file first: newer than the oldest regional row and older than the newest Global row', () => {
    const later = 'Tue, 22 Dec 2026 18:00:00 GMT';
    expect(times(rowsToCompare(ALASKA, global, file(later, row(T(3)), row(T(13)))))).toEqual([T(5), T(9)]);
  });
});
