import { describe, expect, it } from 'vitest';
import {
  COOPS_INDEX_MAX_ROWS,
  STATION_INDEX_SHAPE_ERROR,
  isIncompleteIndex,
  parseStationIndex,
} from '../../src/utils/tides.js';
import { parseWaterTempStationIndex } from '../../src/utils/coopsWaterTemp.js';

const good1 = { id: 'g1', name: 'One', lat: 40, lng: -74 };
const good2 = { id: 'g2', name: 'Two', lat: 41, lng: -73 };

const badRows: Array<[string, unknown]> = [
  ['non-object string', 'row'],
  ['null', null],
  ['missing id', { name: 'x', lat: 42, lng: -71 }],
  ['numeric id', { id: 8443970, name: 'x', lat: 42, lng: -71 }],
  ['empty id', { id: '', name: 'x', lat: 42, lng: -71 }],
  ['string lat', { id: 'b', name: 'x', lat: '42.3', lng: -71 }],
  ['lat out of range', { id: 'b', name: 'x', lat: 95, lng: -71 }],
  ['lng out of range', { id: 'b', name: 'x', lat: 42, lng: -190 }],
  ['null lat', { id: 'b', name: 'x', lat: null, lng: -71 }],
];

describe('parseStationIndex dropped count', () => {
  it('pins the row cap literal (G160)', () => {
    expect(COOPS_INDEX_MAX_ROWS).toBe(20000);
  });

  for (const [label, bad] of badRows) {
    it(`counts one ${label} row as dropped: 1 and keeps the good rows in order`, () => {
      const result = parseStationIndex({ stations: [good1, bad, good2] });
      expect(result.dropped).toBe(1);
      expect(result.trimmed).toBe(false);
      expect(result.stations.map((s) => s.id)).toEqual(['g1', 'g2']);
    });
  }

  it('counts a whitespace id (fails the datagetter id pattern) as dropped: 1', () => {
    const result = parseStationIndex({ stations: [good1, { id: '  ', name: 'x', lat: 42, lng: -71 }, good2] });
    expect(result.dropped).toBe(1);
    expect(result.stations.map((s) => s.id)).toEqual(['g1', 'g2']);
  });

  it('counts eleven bad rows beside one good row', () => {
    const result = parseStationIndex({
      stations: [
        { id: '1', name: 'a', lat: '42.3', lng: -71 },
        { id: '2', name: 'b', lat: 42.3, lng: '-71' },
        { id: '3', name: 'c', lat: null, lng: -71 },
        { id: '4', name: 'd', lat: 95, lng: -71 },
        { id: '5', name: 'e', lat: 42, lng: -190 },
        { name: 'f', lat: 42, lng: -71 },
        { id: 8443970, name: 'g', lat: 42, lng: -71 },
        { id: '', name: 'h', lat: 42, lng: -71 },
        null,
        'row',
        [1, 2],
        { id: '9', name: 'kept', lat: 42, lng: -71 },
      ],
    });
    expect(result.dropped).toBe(11);
    expect(result.stations.map((s) => s.id)).toEqual(['9']);
  });

  it('keeps both rows of a repeated id and records no drop', () => {
    expect(
      parseStationIndex({ stations: [good1, { id: 'g1', name: 'Again', lat: 41, lng: -73 }] })
    ).toEqual({
      stations: [
        { id: 'g1', name: 'One', lat: 40, lng: -74, greatlakes: false },
        { id: 'g1', name: 'Again', lat: 41, lng: -73, greatlakes: false },
      ],
      trimmed: false,
    });
  });

  it('a clean body has no dropped key', () => {
    expect(parseStationIndex({ stations: [good1] })).toEqual({
      stations: [{ id: 'g1', name: 'One', lat: 40, lng: -74, greatlakes: false }],
      trimmed: false,
    });
  });

  it('still throws when every row is bad', () => {
    expect(() => parseStationIndex({ stations: [null, { id: '' }] })).toThrow(STATION_INDEX_SHAPE_ERROR);
  });

  it('counts a bad row inside the cap but not one past it', () => {
    const stations: unknown[] = [];
    for (let i = 0; i < 20001; i++) stations.push({ id: `s${i}`, name: 'n', lat: 40, lng: -74 });
    stations[5] = null;
    stations[20000] = null;
    const result = parseStationIndex({ stations });
    expect(result.trimmed).toBe(true);
    expect(result.dropped).toBe(1);
    expect(result.stations).toHaveLength(19999);
  });
});

describe('parseWaterTempStationIndex dropped count', () => {
  const withSensors = (id: string, sensors: unknown): unknown => ({
    id,
    name: id,
    lat: 40,
    lng: -74,
    sensors,
  });

  it('carries dropped and keeps sensor states on the kept rows', () => {
    const result = parseWaterTempStationIndex({
      stations: [
        withSensors('w1', { sensors: [{ name: 'Water Temperature', status: 1 }] }),
        null,
        withSensors('w2', { sensors: null }),
      ],
    });
    expect(result.dropped).toBe(1);
    expect(result.stations.map((s) => [s.id, s.waterTempSensor])).toEqual([
      ['w1', 'active'],
      ['w2', 'none'],
    ]);
  });

  it('a repeated id records no dropped key', () => {
    const result = parseWaterTempStationIndex({
      stations: [withSensors('w1', null), withSensors('w1', null)],
    });
    expect('dropped' in result).toBe(false);
  });
});

describe('isIncompleteIndex', () => {
  it('reads trimmed and dropped', () => {
    expect(isIncompleteIndex({ trimmed: false })).toBe(false);
    expect(isIncompleteIndex({ trimmed: false, dropped: 0 })).toBe(false);
    expect(isIncompleteIndex({ trimmed: false, dropped: 1 })).toBe(true);
    expect(isIncompleteIndex({ trimmed: true })).toBe(true);
  });
});
