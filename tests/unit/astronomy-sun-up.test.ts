import { describe, it, expect } from 'vitest';
import * as Astronomy from 'astronomy-engine';
import { isSunUp } from '../../src/utils/astronomy.js';

const MIN = 60_000;

describe('isSunUp', () => {
  it.each([
    ['New Orleans 22:45 CDT', 29.95, -90.07, '2026-08-18T03:45:00Z', false],
    ['New Orleans 13:00 CDT', 29.95, -90.07, '2026-08-18T18:00:00Z', true],
    ['Singapore 02:45 SGT', 1.29, 103.85, '2026-11-27T18:45:00Z', false],
    ['Washington DC lock fixture instant', 38.8951, -77.0364, '2026-08-18T11:30:00Z', true],
    ['Longyearbyen midnight sun', 78.22, 15.65, '2026-06-21T00:00:00Z', true],
    ['Longyearbyen polar night', 78.22, 15.65, '2026-12-21T12:00:00Z', false],
  ])('%s', (_name, lat, lon, iso, expected) => {
    expect(isSunUp(lat, lon, new Date(iso))).toBe(expected);
  });

  describe('straddles sunrise and sunset (New Orleans, 2026-08-18)', () => {
    const lat = 29.95;
    const lon = -90.07;
    const observer = new Astronomy.Observer(lat, lon, 0);
    const dayStart = new Date('2026-08-18T05:00:00Z'); // local midnight CDT
    const rise = Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, +1, dayStart, 1);
    const set = Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, -1, dayStart, 1);

    it('finds a sunrise and a sunset', () => {
      expect(rise).not.toBeNull();
      expect(set).not.toBeNull();
    });

    it('is down 2 min before sunrise and up 2 min after', () => {
      const t = rise!.date.getTime();
      expect(isSunUp(lat, lon, new Date(t - 2 * MIN))).toBe(false);
      expect(isSunUp(lat, lon, new Date(t + 2 * MIN))).toBe(true);
    });

    it('is up 2 min before sunset and down 2 min after', () => {
      const t = set!.date.getTime();
      expect(isSunUp(lat, lon, new Date(t - 2 * MIN))).toBe(true);
      expect(isSunUp(lat, lon, new Date(t + 2 * MIN))).toBe(false);
    });
  });
});
