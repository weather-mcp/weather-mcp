/**
 * Routing and fallback tests for get_historical_weather (v1.12.0 hardening,
 * verification findings N1/N2/N3).
 *
 * N1: recent-date requests (inside the NOAA threshold window) used to route
 * to NOAA unconditionally, hard-failing for every international location.
 * Routing now checks isInUS, and US-box points NOAA rejects (border cities —
 * the boxes overrun the border) fall back to the Open-Meteo archive with the
 * same note/error contract as get_current_conditions and get_forecast.
 *
 * N2: the Open-Meteo location line hardcoded °N for latitude; southern
 * latitudes now render °S.
 *
 * N3: a date-only end_date parses to midnight UTC, so a same-day range
 * (start_date === end_date) was a zero-width observation window on the NOAA
 * path. Date-only ends are now extended to end-of-day, clamped to now.
 *
 * See docs/global-conditions-hardening-verification.md.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import {
  DataNotFoundError,
  InvalidLocationError,
  ServiceUnavailableError,
} from '../../src/errors/ApiError.js';
import { textOf } from '../helpers/toolResult.js';

const LONDON = { latitude: 51.5074, longitude: -0.1278 }; // outside US boxes
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 }; // inside US boxes, NOAA-covered
const TORONTO = { latitude: 43.6532, longitude: -79.3832 }; // inside US boxes, NOAA rejects

const FALLBACK_NOTE =
  '*NOAA does not cover this location; showing Open-Meteo model data instead.*';

/** YYYY-MM-DD for `daysAgo` days before now — always inside the recent window. */
function recentDate(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
}

function buildHourlyResponse(
  coords: { latitude: number; longitude: number } = { latitude: 51.5, longitude: -0.13 }
): OpenMeteoHistoricalResponse {
  return {
    latitude: coords.latitude,
    longitude: coords.longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'Etc/UTC',
    timezone_abbreviation: 'UTC',
    elevation: 11,
    hourly: {
      time: ['2026-07-14T00:00'],
      temperature_2m: [15],
    },
  };
}

function buildFakes(overrides?: {
  noaaError?: Error;
  openMeteoResponse?: OpenMeteoHistoricalResponse;
}) {
  const noaa = {
    getHistoricalObservations: overrides?.noaaError
      ? vi.fn().mockRejectedValue(overrides.noaaError)
      : vi.fn().mockResolvedValue({ features: [] }),
  };
  const openMeteo = {
    getHistoricalWeather: vi
      .fn()
      .mockResolvedValue(overrides?.openMeteoResponse ?? buildHourlyResponse()),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
  return { noaa, openMeteo };
}

function callHistorical(
  args: Record<string, unknown>,
  fakes: ReturnType<typeof buildFakes>
) {
  const locationStore = {}; // Coordinate-only args: never touched.
  const geocoding = {}; // Coordinate-only args: never touched.

  return handleGetHistoricalWeather(
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    locationStore as unknown as LocationStore,
    geocoding as unknown as GeocodingService
  );
}

// In winter, as the 2020 dates asked for, and far from a clock change for "two days ago".
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('handleGetHistoricalWeather — recent-date routing (N1)', () => {
  it('routes recent international dates to Open-Meteo without touching NOAA', async () => {
    const fakes = buildFakes();

    const result = await callHistorical(
      { ...LONDON, start_date: recentDate(2), end_date: recentDate(1) },
      fakes
    );
    const text = textOf(result);

    expect(fakes.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(fakes.noaa.getHistoricalObservations).not.toHaveBeenCalled();
    expect(text).toContain('Open-Meteo Historical Weather API');
    expect(text).not.toContain(FALLBACK_NOTE); // natural source, no note
  });

  it('still routes recent US dates to NOAA', async () => {
    const fakes = buildFakes();

    const result = await callHistorical(
      { ...SEATTLE, start_date: recentDate(2), end_date: recentDate(1) },
      fakes
    );
    const text = textOf(result);

    expect(fakes.noaa.getHistoricalObservations).toHaveBeenCalledOnce();
    expect(fakes.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
    expect(text).toContain('No historical observations found');
  });

  it('falls back to Open-Meteo with a note when NOAA rejects a US-box point (DataNotFoundError)', async () => {
    const fakes = buildFakes({
      noaaError: new DataNotFoundError('NOAA', 'Unable to provide data for requested point'),
    });

    const result = await callHistorical(
      { ...TORONTO, start_date: recentDate(2), end_date: recentDate(1) },
      fakes
    );
    const text = textOf(result);

    expect(fakes.noaa.getHistoricalObservations).toHaveBeenCalledOnce();
    expect(fakes.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(text).toContain(FALLBACK_NOTE);
    expect(text).toContain('Open-Meteo Historical Weather API');
    // The note sits directly under the top heading.
    expect(text.indexOf('# Historical Weather Observations')).toBeLessThan(
      text.indexOf(FALLBACK_NOTE)
    );
  });

  it('falls back on InvalidLocationError too', async () => {
    const fakes = buildFakes({
      noaaError: new InvalidLocationError('NOAA', 'Invalid point'),
    });

    const result = await callHistorical(
      { ...TORONTO, start_date: recentDate(2), end_date: recentDate(1) },
      fakes
    );

    expect(fakes.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(textOf(result)).toContain(FALLBACK_NOTE);
  });

  it('propagates transient NOAA failures instead of masking them with a source switch', async () => {
    const fakes = buildFakes({
      noaaError: new ServiceUnavailableError('NOAA', 'NOAA is down'),
    });

    await expect(
      callHistorical({ ...TORONTO, start_date: recentDate(2), end_date: recentDate(1) }, fakes)
    ).rejects.toThrow(ServiceUnavailableError);
    expect(fakes.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
  });

  it('keeps routing archival dates to Open-Meteo for US locations', async () => {
    const fakes = buildFakes({
      openMeteoResponse: {
        ...buildHourlyResponse(),
        hourly: { time: ['2020-01-01T00:00'], temperature_2m: [5] },
      },
    });

    await callHistorical(
      { ...SEATTLE, start_date: '2020-01-01', end_date: '2020-01-02' },
      fakes
    );

    expect(fakes.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(fakes.noaa.getHistoricalObservations).not.toHaveBeenCalled();
  });
});

describe('handleGetHistoricalWeather — same-day NOAA window (N3)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const DAY_MS = 24 * 60 * 60 * 1000;

  function noaaWindow(fakes: ReturnType<typeof buildFakes>): { start: Date; end: Date } {
    const [, , start, end] = fakes.noaa.getHistoricalObservations.mock.calls[0];
    return { start, end };
  }

  it('extends a same-day date-only range to cover the full calendar day', async () => {
    // A fixed clock and an ended date with no clock change: a local day can have 23 or 25 hours.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-16T18:00:00Z'));
    const fakes = buildFakes();
    const yesterday = '2026-07-15';

    await callHistorical(
      { ...SEATTLE, start_date: yesterday, end_date: yesterday },
      fakes
    );

    const { start, end } = noaaWindow(fakes);
    expect(end.getTime() - start.getTime()).toBe(DAY_MS - 1);
  });

  it('clamps the extended end to now when end_date is today', async () => {
    const fakes = buildFakes();
    const today = recentDate(0);

    await callHistorical(
      { ...SEATTLE, start_date: recentDate(1), end_date: today },
      fakes
    );

    const { start, end } = noaaWindow(fakes);
    expect(end.getTime()).toBeLessThanOrEqual(Date.now());
    expect(end.getTime()).toBeGreaterThan(start.getTime());
  });

  it('refuses a datetime end_date before any request', async () => {
    const fakes = buildFakes();
    const day = recentDate(1);

    await expect(
      callHistorical(
        { ...SEATTLE, start_date: day, end_date: `${day}T12:00:00Z` },
        fakes
      )
    ).rejects.toThrow(/use YYYY-MM-DD/);

    expect(fakes.noaa.getHistoricalObservations).not.toHaveBeenCalled();
    expect(fakes.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
  });
});

describe('handleGetHistoricalWeather — early-end note on NOAA recent path (F2)', () => {
  /** Minimal NOAA observation feature — cast avoids populating every QuantitativeValue field. */
  function noaaFeature(timestamp: string) {
    return {
      properties: {
        timestamp,
        temperature: { unitCode: 'wmoUnit:degC', value: 20 },
        windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
        textDescription: 'Clear',
      },
    };
  }

  it('appends a note when the newest observation ends well before the requested end', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-13T12:00:00Z'));

    const newest = '2026-08-11T12:00:00Z'; // ~2 days before the capped end
    const fakes = buildFakes();
    fakes.noaa.getHistoricalObservations = vi.fn().mockResolvedValue({
      features: [noaaFeature('2026-08-10T12:00:00Z'), noaaFeature(newest)],
    });

    const result = await callHistorical(
      { ...SEATTLE, start_date: '2026-08-10', end_date: '2026-08-13' },
      fakes
    );
    const text = textOf(result);

    expect(text).toContain('the reporting station may have gone offline');
    expect(text).toContain(
      `*Observations end ${new Date(newest).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' })}; the reporting station may have gone offline.*`
    );

    vi.useRealTimers();
  });

  it('handles unsorted features — newest observation is not last in the array', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-13T12:00:00Z'));

    const newest = '2026-08-11T12:00:00Z';
    const fakes = buildFakes();
    // Newest observation appears FIRST, oldest last — deliberately out of order.
    fakes.noaa.getHistoricalObservations = vi.fn().mockResolvedValue({
      features: [
        noaaFeature(newest),
        noaaFeature('2026-08-09T12:00:00Z'),
        noaaFeature('2026-08-10T00:00:00Z'),
      ],
    });

    const result = await callHistorical(
      { ...SEATTLE, start_date: '2026-08-09', end_date: '2026-08-13' },
      fakes
    );
    const text = textOf(result);

    expect(text).toContain('the reporting station may have gone offline');
    expect(text).toContain(
      `*Observations end ${new Date(newest).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' })}; the reporting station may have gone offline.*`
    );

    vi.useRealTimers();
  });

  it('omits the note when observations reach the requested end within the threshold', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-13T12:00:00Z'));

    const fakes = buildFakes();
    fakes.noaa.getHistoricalObservations = vi.fn().mockResolvedValue({
      features: [
        noaaFeature('2026-08-13T11:00:00Z'),
        noaaFeature('2026-08-13T11:30:00Z'), // within staleWarningMinutes (120m) of the end
      ],
    });

    const result = await callHistorical(
      { ...SEATTLE, start_date: '2026-08-13', end_date: '2026-08-13' },
      fakes
    );
    const text = textOf(result);

    expect(text).not.toContain('the reporting station may have gone offline');

    vi.useRealTimers();
  });
});

describe('handleGetHistoricalWeather — coordinate hemisphere labels (N2)', () => {
  it('renders southern/western coordinates as °S/°W', async () => {
    const fakes = buildFakes({
      openMeteoResponse: buildHourlyResponse({ latitude: -32.8647, longitude: -70.1714 }),
    });

    const result = await callHistorical(
      { latitude: -32.835, longitude: -70.129, start_date: '2020-07-01', end_date: '2020-07-02' },
      fakes
    );
    const text = textOf(result);

    expect(text).toContain('**Location:** 32.8647°S, 70.1714°W');
    expect(text).not.toContain('-32.8647');
  });

  it('renders northern/eastern coordinates as °N/°E', async () => {
    const fakes = buildFakes({
      openMeteoResponse: buildHourlyResponse({ latitude: 35.6762, longitude: 139.6503 }),
    });

    const result = await callHistorical(
      { latitude: 35.6762, longitude: 139.6503, start_date: '2020-07-01', end_date: '2020-07-02' },
      fakes
    );

    expect(textOf(result)).toContain('**Location:** 35.6762°N, 139.6503°E');
  });
});
