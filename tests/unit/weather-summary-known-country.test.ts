/**
 * Lock: a coordinates-only `get_weather_summary` alerts section routes by its
 * own reverse lookup, then the box fallback. The summary's known-country change
 * (feat/summary-known-country) must leave this path byte-identical, so these
 * literals were captured on the unedited tree and pass unedited after the fix.
 * Drives the real summary and alerts handlers; only services are faked, and the
 * Nominatim fake sits on `reverseCountry`, the seam the handler calls (G70).
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapResult } from '../../src/types/cap.js';

const BOGOTA = { latitude: 4.711, longitude: -74.0721 };
const AT_SEA = { latitude: 0, longitude: -30 };

const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;

function nominatimAnswering(country: string | null): NominatimService {
  return { reverseCountry: vi.fn(async () => country) } as unknown as NominatimService;
}

function keylessGoogle(): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => false),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
  } as unknown as GoogleWeatherService;
}

function emptyNational(): NationalCapService {
  return {
    getWarnings: vi.fn(async () => ({
      warnings: [],
      unavailableCount: 0,
      polygonUnavailableCount: 0,
      indexTrimmed: false
    } satisfies NationalCapResult))
  } as unknown as NationalCapService;
}

async function summaryAlerts(
  coords: { latitude: number; longitude: number },
  nominatim: NominatimService,
  national: NationalCapService
): Promise<string> {
  const result = await handleGetWeatherSummary(
    { ...coords, include: ['alerts'] },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    emptyStore,
    emptyGeocoding,
    undefined,
    undefined,
    nominatim,
    keylessGoogle(),
    national
  );
  return result.content[0].text;
}

describe('handleGetWeatherSummary alerts, coordinates only (lock on main)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  });

  it('renders the Colombia honest-empty answer, after one reverse lookup', async () => {
    const nominatim = nominatimAnswering('co');
    const national = emptyNational();

    const text = await summaryAlerts(BOGOTA, nominatim, national);

    expect(text).toContain('Weather Alerts — Colombia');
    expect(national.getWarnings).toHaveBeenCalledWith('co');
    expect(nominatim.reverseCountry).toHaveBeenCalledOnce();
    // Captured from main @ 1fe35a5
    expect(text).toBe([
        '# Weather Summary\n',
        '\n',
        '**Location:** 4.7110, -74.0721\n',
        '\n',
        '**Includes:** alerts\n',
        '\n',
        '---\n',
        '\n',
        '# Weather Alerts — Colombia\n',
        '\n',
        '**Location:** 4.7110, -74.0721\n',
        '\n',
        '✅ **No active weather alerts for your location in Colombia.**\n',
        '\n',
        '*Checked against IDEAM\'s public CAP feed — no active warnings nationwide.*\n',
        '\n',
        '---\n',
        '*Data source: IDEAM (Instituto de Hidrología, Meteorología y Estudios Ambientales), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n',
        '\n',
        '---\n',
        '\n',
        '*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n'
      ].join(''));
  });

  it('renders the not-covered answer for a point at sea, after one reverse lookup', async () => {
    const nominatim = nominatimAnswering(null);
    const national = emptyNational();

    const text = await summaryAlerts(AT_SEA, nominatim, national);

    expect(text).toContain('Weather alerts are not yet available for this location.');
    expect(national.getWarnings).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).toHaveBeenCalledOnce();
    // Captured from main @ 1fe35a5
    expect(text).toBe([
        '# Weather Summary\n',
        '\n',
        '**Location:** 0.0000, -30.0000\n',
        '\n',
        '**Includes:** alerts\n',
        '\n',
        '---\n',
        '\n',
        '# Weather Alerts\n',
        '\n',
        '**Location:** 0.0000, -30.0000\n',
        '\n',
        'Weather alerts are not yet available for this location.\n',
        '\n',
        'Current alert coverage: the United States (NOAA National Weather Service), Canada (Environment and Climate Change Canada), the European MeteoAlarm member countries (matched at country level), and — via their national CAP feeds — Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), the Philippines (PAGASA) and Indonesia (BMKG), matched by alert polygon, and India (NDMA SACHET), matched at country level; and Japan (JMA), matched to your point by warning area.\n',
        '\n',
        '---\n',
        '\n',
        '*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n'
      ].join(''));
  });
});
