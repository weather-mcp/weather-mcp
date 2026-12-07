import { describe, it, expect } from 'vitest';
import {
  ACIS_NORMALS_ELEMS,
  ACIS_NORMALS_LIST_ELEMS,
  ACIS_NORMALS_REQUEST_TIMEOUT_MS,
  ACIS_STATION_LIST_CAP_MARGIN_MS,
  ACIS_STATION_LIST_MAX_TIMEOUT_MS,
  acisStationListTimeoutMs
} from '../../src/utils/acisNormals.js';

describe('ACIS station-list cap', () => {
  it('pins the constants', () => {
    expect(ACIS_STATION_LIST_MAX_TIMEOUT_MS).toBe(20000);
    expect(ACIS_STATION_LIST_CAP_MARGIN_MS).toBe(1000);
    expect(ACIS_NORMALS_REQUEST_TIMEOUT_MS).toBe(5000);
  });

  it.each([
    [undefined, undefined],
    [0, 5000],
    [20001, 5000],
    [26000, 5000],
    [26001, 5001],
    [30000, 9000],
    [40999, 19999],
    [41000, 20000],
    [55000, 20000],
    [30000.7, 9000]
  ])('reserve 20000, remaining %s -> %s', (remaining, expected) => {
    expect(acisStationListTimeoutMs(remaining, 20000)).toBe(expected);
  });

  it.each([
    [15001, 5000],
    [16001, 5001],
    [31000, 20000]
  ])('reserve 10000, remaining %s -> %s', (remaining, expected) => {
    expect(acisStationListTimeoutMs(remaining, 10000)).toBe(expected);
  });

  it('returns the floor for a non-finite remainder', () => {
    expect(acisStationListTimeoutMs(NaN, 20000)).toBe(5000);
  });

  it('keeps maxt and mint first in the narrower list', () => {
    expect(ACIS_NORMALS_LIST_ELEMS).toEqual([
      { name: 'maxt', normal: '1' },
      { name: 'mint', normal: '1' }
    ]);
    expect(ACIS_NORMALS_ELEMS).toHaveLength(3);
  });
});
