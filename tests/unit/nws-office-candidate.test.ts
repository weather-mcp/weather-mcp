import { describe, it, expect } from 'vitest';
import { isNwsOfficeCandidate } from '../../src/utils/nwsJurisdiction.js';

/**
 * isNwsOfficeCandidate backs a rendered negative sentence ("outside the area
 * they serve"), so every place an NWS office serves must read true here, with
 * and without a country code (GOTCHAS G53). Coordinates are literal (G160).
 */
describe('isNwsOfficeCandidate', () => {
  const served: Array<[string, number, number, string]> = [
    ['CONUS south-west (San Diego)', 32.7, -117.16, 'us'],
    ['CONUS north-east (Madawaska ME)', 47.35, -68.33, 'us'],
    ['Key West', 24.55, -81.78, 'us'],
    ['Cape Flattery', 48.38, -124.72, 'us'],
    ['Utqiaġvik', 71.29, -156.79, 'us'],
    ['Adak', 51.88, -176.66, 'us'],
    ['Attu (west of 180°)', 52.9, 172.9, 'us'],
    ['Hilo', 19.72, -155.08, 'us'],
    ['Punta Agujereada PR', 18.5208, -67.15, 'pr'],
    ['St Croix', 17.73, -64.78, 'vi'],
    ['Guam', 13.44, 144.79, 'gu'],
    ['Saipan', 15.18, 145.75, 'mp'],
    ['Pagan (outside the banner box)', 18.12, 145.76, 'mp'],
    ['Pago Pago', -14.28, -170.7, 'as'],
    ['Swains Island', -11.06, -171.08, 'as'],
  ];

  for (const [name, lat, lon, code] of served) {
    it(`${name}: true with no country code`, () => {
      expect(isNwsOfficeCandidate(lat, lon)).toBe(true);
    });
    it(`${name}: true with code ${code}`, () => {
      expect(isNwsOfficeCandidate(lat, lon, code)).toBe(true);
    });
    it(`${name}: true with upper-case code ${code.toUpperCase()}`, () => {
      expect(isNwsOfficeCandidate(lat, lon, code.toUpperCase())).toBe(true);
    });
  }

  it('Pagan with MP is true although the banner box excludes it (codex-R1)', () => {
    expect(isNwsOfficeCandidate(18.12, 145.76, 'MP')).toBe(true);
  });

  it('a US-territory code decides alone, with no box veto', () => {
    // A northern-Marianas point the southern-arc box rejects, with MP.
    expect(isNwsOfficeCandidate(20.5, 144.9, 'MP')).toBe(true);
  });

  it('an empty country code counts as absent', () => {
    expect(isNwsOfficeCandidate(51.5, -0.12, '')).toBe(false);
    expect(isNwsOfficeCandidate(18.12, 145.76, '')).toBe(true);
  });

  it('non-NWS places are false', () => {
    expect(isNwsOfficeCandidate(51.5, -0.12)).toBe(false); // London, no code
    expect(isNwsOfficeCandidate(51.5, -0.12, 'gb')).toBe(false);
    expect(isNwsOfficeCandidate(43.65, -79.38, 'ca')).toBe(false); // Toronto
    expect(isNwsOfficeCandidate(32.53, -117.04, 'mx')).toBe(false); // Tijuana
    expect(isNwsOfficeCandidate(35.68, 139.69)).toBe(false); // Tokyo, no code
    expect(isNwsOfficeCandidate(-33.87, 151.21)).toBe(false); // Sydney, no code
  });

  it('a non-NWS code wins over a US box', () => {
    // Tijuana is inside the CONUS box; its code decides.
    expect(isNwsOfficeCandidate(32.53, -117.04, 'MX')).toBe(false);
  });
});
