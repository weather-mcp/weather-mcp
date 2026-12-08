import { describe, it, expect } from 'vitest';
import { STATION_INDEX_SHAPE_ERROR, stationIndexRefusal } from '../../src/utils/tides.js';
import { WATER_TEMP_INDEX_SHAPE_ERROR, waterTempIndexRefusal } from '../../src/utils/coopsWaterTemp.js';

describe('stationIndexRefusal', () => {
  const one = [{ id: 'a1', lat: 1, lng: 2 }];

  it('refuses an error key, an empty list and a disagreeing count', () => {
    expect(stationIndexRefusal({ error: { message: 'station index unavailable' }, stations: [], count: 236 })).toBe('error');
    expect(stationIndexRefusal({ error: { message: 'x' }, stations: one, count: 1 })).toBe('error');
    expect(stationIndexRefusal({ error: null, stations: one })).toBe('error');
    expect(stationIndexRefusal({ stations: [] })).toBe('empty');
    expect(stationIndexRefusal({ stations: [], count: 0 })).toBe('empty');
    expect(stationIndexRefusal({ stations: one, count: 2 })).toBe('count');
    expect(stationIndexRefusal({ stations: one, count: 0 })).toBe('count');
  });

  it('returns null where the refusal does not apply', () => {
    expect(stationIndexRefusal({ stations: one })).toBeNull();
    expect(stationIndexRefusal({ stations: one, count: '1' })).toBeNull();
    expect(stationIndexRefusal({ stations: one, count: 1 })).toBeNull();
    expect(stationIndexRefusal({ count: 0, stations: '' })).toBeNull();
    expect(stationIndexRefusal('')).toBeNull();
    expect(stationIndexRefusal(null)).toBeNull();
    expect(stationIndexRefusal([])).toBeNull();
  });

  it('is one function under two names, with one fixed text', () => {
    expect(waterTempIndexRefusal).toBe(stationIndexRefusal);
    expect(WATER_TEMP_INDEX_SHAPE_ERROR).toBe(STATION_INDEX_SHAPE_ERROR);
    expect(STATION_INDEX_SHAPE_ERROR).toBe('CO-OPS station index was not in the expected shape');
  });
});
