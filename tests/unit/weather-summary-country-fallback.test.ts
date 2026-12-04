/**
 * The summary forwards bare coordinates, so its alerts section used to lose a
 * saved location's `country_code`. A failed reverse lookup at a covered country
 * (Jakarta, BMKG) then rendered the not-covered sentence. Found by the
 * tool-time-budget test drive: once the earlier sections spend the budget, the
 * lookup fails at once, so a slow network reaches this path.
 *
 * `handleGetAlerts` now reads the summary's known country in step 1, exactly as
 * `get_alerts` reads a saved or geocoded `country_code`, so a saved point skips
 * the reverse lookup and routes by its saved country, inside the `isInUS` box
 * too. Coordinates-only input keeps the reverse lookup and the box fallback.
 * Drives the real summary and alerts handlers; only services are faked.
 */

import { describe, it, expect, vi } from 'vitest';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { NominatimService } from '../../src/services/nominatim.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapResult } from '../../src/types/cap.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';

const JAKARTA = { latitude: -6.2088, longitude: 106.8456 };
const SAN_JUAN = { latitude: 18.4655, longitude: -66.1057 };
/** Inside the `isInUS` box: a failed lookup keeps MX only when the national CAP service is wired. */
const MONTERREY = { latitude: 25.6866, longitude: -100.3161 };

function storeWith(record: Record<string, unknown>): LocationStore {
  return {
    get: vi.fn(() => record),
    getAll: vi.fn(() => ({ place: record }))
  } as unknown as LocationStore;
}

const savedJakarta = storeWith({ name: 'Jakarta', ...JAKARTA, country_code: 'ID' });
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;

function failingNominatim(): NominatimService {
  return {
    reverseCountry: vi.fn(async () => {
      throw new ServiceUnavailableError('Nominatim', 'Nominatim is currently unavailable');
    })
  } as unknown as NominatimService;
}

function nominatimAnswering(country: string | null): NominatimService {
  return { reverseCountry: vi.fn(async () => country) } as unknown as NominatimService;
}

function nationalFake(): NationalCapService {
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
  args: Record<string, unknown>,
  store: LocationStore,
  nominatim: NominatimService,
  national: NationalCapService,
  noaa: NOAAService = {} as unknown as NOAAService
): Promise<string> {
  const result = await handleGetWeatherSummary(
    { ...args, include: ['alerts'] },
    noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    store,
    emptyGeocoding,
    undefined,
    undefined,
    nominatim,
    undefined,
    national
  );
  return result.content[0].text;
}

describe('handleGetWeatherSummary — saved country survives a failed reverse lookup', () => {
  it('routes a saved Jakarta to BMKG when the lookup fails, not to the not-covered sentence', async () => {
    const national = nationalFake();
    const text = await summaryAlerts({ location_name: 'place' }, savedJakarta, failingNominatim(), national);

    expect(national.getWarnings).toHaveBeenCalledWith('id');
    expect(text).toContain('Weather Alerts — Indonesia');
    expect(text).not.toContain('not yet available');
    expect(text).not.toContain('routing fell back to coordinate checks');
  });

  it('routes a saved point by its known country without consulting a working lookup', async () => {
    const national = nationalFake();
    const nominatim = nominatimAnswering('id');
    await summaryAlerts({ location_name: 'place' }, savedJakarta, nominatim, national);

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('id');
  });

  it('routes by the saved code where the lookup would answer "no country" (open water), as get_alerts does', async () => {
    const national = nationalFake();
    const nominatim = nominatimAnswering(null);
    const text = await summaryAlerts({ location_name: 'place' }, savedJakarta, nominatim, national);

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('id');
    expect(text).toContain('Weather Alerts — Indonesia');
    expect(text).not.toContain('not yet available');
  });

  it('leaves coordinates-only input on the old path: no known country, not-covered with the note', async () => {
    const national = nationalFake();
    const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
    const text = await summaryAlerts({ ...JAKARTA }, emptyStore, failingNominatim(), national);

    expect(national.getWarnings).not.toHaveBeenCalled();
    expect(text).toContain('routing fell back to coordinate checks');
  });

  it('keeps a US-box point on NOAA after a failed lookup, even with a territory code saved', async () => {
    const getAlerts = vi.fn(async () => ({ features: [] }));
    const noaa = { getAlerts, getStations: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService;
    const national = nationalFake();
    const savedSanJuan = storeWith({ name: 'San Juan', ...SAN_JUAN, country_code: 'PR' });

    await summaryAlerts({ location_name: 'place' }, savedSanJuan, failingNominatim(), national, noaa);

    expect(getAlerts).toHaveBeenCalled();
    expect(national.getWarnings).not.toHaveBeenCalled();
  });

  it('routes a saved Monterrey (MX, inside the US box) to SMN-CONAGUA after a failed lookup, never NOAA', async () => {
    const getAlerts = vi.fn(async () => ({ features: [] }));
    const getStations = vi.fn(async () => ({ features: [] }));
    const noaa = { getAlerts, getStations } as unknown as NOAAService;
    const national = nationalFake();
    const savedMonterrey = storeWith({ name: 'Monterrey', ...MONTERREY, country_code: 'MX' });

    const text = await summaryAlerts({ location_name: 'place' }, savedMonterrey, failingNominatim(), national, noaa);

    expect(national.getWarnings).toHaveBeenCalledWith('mx');
    expect(text).toContain('Weather Alerts — Mexico');
    expect(text).toContain("Checked against SMN-CONAGUA's public CAP feed");
    expect(getAlerts).not.toHaveBeenCalled();
    expect(getStations).not.toHaveBeenCalled();
  });
});

describe('handleGetWeatherSummary — saved MX inside the US box routes by its known country (diff review D3)', () => {
  it('routes a saved Monterrey to SMN-CONAGUA without asking the real Nominatim, which would read a 200 error body, never NOAA', async () => {
    const nominatim = new NominatimService();
    // The seam reverseCountry calls is the axios instance's `get` (G70). Nominatim answers an
    // ungeocodable point with HTTP 200 and an error body; reverseCountry returns null for it.
    const get = vi
      .spyOn((nominatim as unknown as { client: { get: (...args: unknown[]) => Promise<unknown> } }).client, 'get')
      .mockResolvedValue({ status: 200, data: { error: 'Unable to geocode' } });
    const getAlerts = vi.fn(async () => ({ features: [] }));
    const getStations = vi.fn(async () => ({ features: [] }));
    const noaa = { getAlerts, getStations } as unknown as NOAAService;
    const national = nationalFake();
    const savedMonterrey = storeWith({ name: 'Monterrey', ...MONTERREY, country_code: 'MX' });

    const text = await summaryAlerts({ location_name: 'place' }, savedMonterrey, nominatim, national, noaa);

    expect(get).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('mx');
    expect(text).toContain('Weather Alerts — Mexico');
    expect(getAlerts).not.toHaveBeenCalled();
    expect(getStations).not.toHaveBeenCalled();
  });
});
