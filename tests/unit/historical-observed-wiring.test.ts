/**
 * get_historical_weather's observed station-days section wiring (plan-acis-observed-daily T5):
 * the real handleGetHistoricalWeather with fake NOAA / Open-Meteo / SPC / ACIS services, the
 * ACIS service as the seventh argument. The section follows the storm section on every path,
 * never reaches a failed main lookup, and an absent service changes nothing (G93, G10).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { SpcService, StormReportDayResult } from '../../src/services/spc.js';
import type { AcisService } from '../../src/services/acis.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { parseStormReportCsv } from '../../src/utils/stormReports.js';
import { parseObservedDays, type AcisObservedCandidate } from '../../src/utils/acisObserved.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';

const TODAY_ISO = '2026-12-05T12:00:00Z';
const WASHINGTON = { latitude: 38.8951, longitude: -77.0364 };
const STORM_HEADING = '\n## Storm Reports (NOAA SPC, preliminary)\n';
const OBSERVED_HEADING = '\n## Observed at Washington Area (official daily record)\n';

const STORMS = parseStormReportCsv(
  readFileSync(new URL('../fixtures/spc-reports-250402-filtered.csv', import.meta.url), 'utf8')
);
const DCA_DAYS = parseObservedDays(
  JSON.parse(readFileSync(new URL('../fixtures/acis-stndata-dca-observed.json', import.meta.url), 'utf8')),
  '2026-11-28',
  '2026-12-04'
);
const DCA: AcisObservedCandidate = {
  sid: 'DCAthr 9',
  name: 'Washington Area',
  latitude: 38.8472,
  longitude: -77.0345,
  elevationFt: 10,
  tempCount: 6,
  precipCount: 6
};

// 2026-11-28 is before the 7-day archive threshold; 2026-12-02 is after it (NOAA recent path).
const ARCHIVE = { start_date: '2026-11-28', end_date: '2026-12-04' };
const RECENT = { start_date: '2026-12-02', end_date: '2026-12-04' };

function fakes(noaaError?: Error) {
  return {
    noaa: {
      getHistoricalObservations: noaaError
        ? vi.fn().mockRejectedValue(noaaError)
        : vi.fn().mockResolvedValue({ features: [] })
    },
    openMeteo: {
      getHistoricalWeather: vi.fn().mockResolvedValue({
        latitude: 38.9,
        longitude: -77.04,
        generationtime_ms: 0.1,
        utc_offset_seconds: -18000,
        timezone: 'America/New_York',
        timezone_abbreviation: 'EST',
        elevation: 10,
        hourly: { time: ['2026-11-30T00:00'], temperature_2m: [5] }
      } as OpenMeteoHistoricalResponse),
      getWeatherDescription: vi.fn(() => 'WX')
    }
  };
}

const spc = () => ({
  getStormReports: vi.fn(() => Promise.resolve({ status: 'published', file: STORMS } as StormReportDayResult))
});
const acis = () => ({
  findObservedStations: vi.fn(() => Promise.resolve([DCA])),
  getObservedDays: vi.fn(() => Promise.resolve(DCA_DAYS))
});

async function call(
  args: Record<string, unknown>,
  f: ReturnType<typeof fakes>,
  withAcis: ReturnType<typeof acis> | undefined,
  withSpc: ReturnType<typeof spc> | null = spc()
): Promise<string> {
  const result = await handleGetHistoricalWeather(
    { ...WASHINGTON, ...args },
    f.noaa as unknown as NOAAService,
    f.openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    (withSpc ?? undefined) as unknown as SpcService | undefined,
    withAcis as unknown as AcisService | undefined
  );
  return result.content.map((b) => b.text).join('\n');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(TODAY_ISO));
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('observed section placement', () => {
  it('follows the storm section on the Open-Meteo archive path', async () => {
    const f = fakes();
    const text = await call(ARCHIVE, f, acis());
    expect(f.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(text).toContain(STORM_HEADING);
    expect(text).toContain(OBSERVED_HEADING);
    expect(text.indexOf(OBSERVED_HEADING)).toBeGreaterThan(text.indexOf(STORM_HEADING));
  });

  it('follows the storm section on the NOAA recent path', async () => {
    const f = fakes();
    const text = await call(RECENT, f, acis());
    expect(f.noaa.getHistoricalObservations).toHaveBeenCalledOnce();
    expect(f.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
    expect(text).toContain(STORM_HEADING);
    expect(text.indexOf(OBSERVED_HEADING)).toBeGreaterThan(text.indexOf(STORM_HEADING));
  });

  it('follows the storm section on the NOAA-rejected fallback path', async () => {
    const f = fakes(new DataNotFoundError('NOAA', 'Unable to provide data for requested point'));
    const text = await call(RECENT, f, acis());
    expect(f.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    expect(text).toContain('NOAA does not cover this location');
    expect(text).toContain(STORM_HEADING);
    expect(text.indexOf(OBSERVED_HEADING)).toBeGreaterThan(text.indexOf(STORM_HEADING));
  });

  it('is the last thing in the answer', async () => {
    const text = await call(ARCHIVE, fakes(), acis());
    // codex-M1: the heading must be there, or the slice below tests one character.
    expect(text.indexOf(OBSERVED_HEADING)).toBeGreaterThan(0);
    const tail = text.slice(text.indexOf(OBSERVED_HEADING));
    expect(tail).not.toContain('## Storm Reports');
    // The section's own last line ends the answer (DCA trims Dec 4 at today 2026-12-05).
    expect(text.endsWith("\nThe station's record runs to 2026-12-03.")).toBe(true);
  });

  it('is appended without a storm section when no SPC service is passed', async () => {
    const text = await call(ARCHIVE, fakes(), acis(), null);
    expect(text).toContain(OBSERVED_HEADING);
    expect(text).not.toContain('## Storm Reports');
  });
});

describe('failure and absence', () => {
  it('a thrown main lookup propagates (the section runs beside it and is dropped)', async () => {
    const f = fakes(new ServiceUnavailableError('NOAA', 'down'));
    const a = acis();
    await expect(call(RECENT, f, a)).rejects.toThrow();
  });

  it('a failing ACIS service leaves the main answer and the storm section unchanged', async () => {
    const a = acis();
    a.findObservedStations.mockRejectedValue(new Error('boom'));
    const without = await call(ARCHIVE, fakes(), undefined);
    const text = await call(ARCHIVE, fakes(), a);
    expect(text).toBe(without);
  });

  it('with no ACIS service the text equals a call made without the argument, and is not vacuous', async () => {
    const run = async (extra: unknown[]) => {
      const f = fakes();
      const result = await (handleGetHistoricalWeather as (...a: unknown[]) => ReturnType<typeof handleGetHistoricalWeather>)(
        { ...WASHINGTON, ...ARCHIVE },
        f.noaa,
        f.openMeteo,
        {},
        {},
        spc(),
        ...extra
      );
      return result.content.map((b) => b.text).join('\n');
    };
    const omitted = await run([]);
    const explicit = await run([undefined]);
    expect(omitted).toContain(STORM_HEADING);
    expect(explicit).toContain(STORM_HEADING);
    expect(explicit).toBe(omitted);
    expect(omitted).not.toContain('## Observed at');
  });

  it('a non-US point makes no ACIS call and renders as without the service', async () => {
    const a = acis();
    const london = { latitude: 51.5074, longitude: -0.1278 };
    const withService = await call({ ...london, ...ARCHIVE }, fakes(), a);
    const without = await call({ ...london, ...ARCHIVE }, fakes(), undefined);
    expect(a.findObservedStations).not.toHaveBeenCalled();
    expect(withService).toBe(without);
  });

  it('starts the lookup with the date-only slices of the range', async () => {
    const a = acis();
    await call(ARCHIVE, fakes(), a);
    expect(a.findObservedStations).toHaveBeenCalledWith(WASHINGTON.latitude, WASHINGTON.longitude, '2026-11-28', '2026-12-04');
    expect(a.getObservedDays).toHaveBeenCalledWith('DCAthr 9', '2026-11-28', '2026-12-04');
  });
});
