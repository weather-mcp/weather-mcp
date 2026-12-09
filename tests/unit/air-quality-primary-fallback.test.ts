/**
 * The AQI scale fallback (plan-eaqi-primary-fallback T2): when the point's own scale has no
 * value, the other scale is shown as primary with a one-line note, in the current block and,
 * at an EAQI point, in the forecast. The forecast scale is chosen once per response.
 *
 * The OpenMeteoService is stubbed; coordinate input never touches the store or geocoder.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';

const TORONTO = { latitude: 43.6758333, longitude: -79.3969444 };
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const BERLIN = { latitude: 52.52, longitude: 13.405 };

const NOTE_EU_SHOWS_US = '*The European AQI was not available for this point; the US AQI is shown.*';
const NOTE_US_SHOWS_EU = '*The US AQI was not available for this point; the European AQI is shown.*';
const US_PRIMARY = 'US Air Quality Index: 42';
const EU_PRIMARY = 'European Air Quality Index: 30';

type Hourly = { us_aqi: (number | null)[]; european_aqi: (number | null)[] };

function buildResponse(
  current: { us_aqi: number | null; european_aqi: number | null },
  mutateHourly?: (hourly: Hourly) => void
): OpenMeteoAirQualityResponse {
  const time: string[] = [];
  const us_aqi: (number | null)[] = [];
  const european_aqi: (number | null)[] = [];
  for (let h = 0; h < 24; h++) {
    time.push(`2026-12-07T${String(h).padStart(2, '0')}:00`);
    us_aqi.push(40 + h * 5);
    european_aqi.push(20 + h * 2);
  }
  const hourly: Hourly = { us_aqi, european_aqi };
  mutateHourly?.(hourly);
  return {
    latitude: 43.7,
    longitude: -79.4,
    generationtime_ms: 0.1,
    utc_offset_seconds: -18000,
    timezone: 'America/Toronto',
    timezone_abbreviation: 'EST',
    elevation: 76,
    current_units: { time: 'iso8601', interval: 'seconds', us_aqi: '', pm2_5: 'μg/m³' },
    current: { time: '2026-12-07T06:00', interval: 3600, ...current, uv_index: 1.2, pm2_5: 8 },
    hourly_units: { time: 'iso8601', us_aqi: '' },
    hourly: { time, ...hourly }
  } as OpenMeteoAirQualityResponse;
}

const getAirQualityMock = vi.fn();
const openMeteoService = { getAirQuality: getAirQualityMock } as never;
const emptyStore = { get: () => undefined, getAll: () => ({}) } as never;
const geocodingService = {} as never;

const textOf = (r: { content: Array<{ type: string; text: string }> }): string =>
  r.content.map(b => b.text).join('\n');

const countOf = (text: string, needle: string): number => text.split(needle).length - 1;

function call(args: Record<string, unknown>, known?: string) {
  return handleGetAirQuality(
    args,
    openMeteoService,
    emptyStore,
    geocodingService,
    undefined,
    undefined,
    undefined,
    known
  );
}

describe('get_air_quality — AQI scale fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('current block', () => {
    it('1. Toronto (country ca), no European value: US block, note, no secondary line', async () => {
      getAirQualityMock.mockResolvedValue(buildResponse({ us_aqi: 42, european_aqi: null }));
      const out = textOf(await call(TORONTO, 'ca'));
      expect(out).toContain(US_PRIMARY);
      expect(out).toContain(NOTE_EU_SHOWS_US);
      expect(out).not.toContain('*US AQI:');
      expect(out).not.toContain('*European AQI:');
      expect(out).not.toContain('European Air Quality Index');
    });

    it('2. Berlin (box path), no European value: same result', async () => {
      getAirQualityMock.mockResolvedValue(buildResponse({ us_aqi: 42, european_aqi: null }));
      const out = textOf(await call(BERLIN));
      expect(out).toContain(US_PRIMARY);
      expect(out).toContain(NOTE_EU_SHOWS_US);
      expect(out).not.toContain('*US AQI:');
      expect(out).not.toContain('*European AQI:');
      expect(out).not.toContain('European Air Quality Index');
    });

    it('3. Seattle (US), no US value: European block, note, no duplicate secondary line', async () => {
      getAirQualityMock.mockResolvedValue(buildResponse({ us_aqi: null, european_aqi: 30 }));
      const out = textOf(await call(SEATTLE, 'us'));
      expect(out).toContain(EU_PRIMARY);
      expect(out).toContain(NOTE_US_SHOWS_EU);
      expect(out).not.toContain('*European AQI:');
      expect(out).not.toContain('*US AQI:');
      expect(out).not.toContain('US Air Quality Index');
    });

    it.each([
      ['Toronto', TORONTO, 'ca', EU_PRIMARY, '*US AQI: 42 (Good)*', '*European AQI:'],
      ['Seattle', SEATTLE, 'us', US_PRIMARY, '*European AQI: 30', '*US AQI:'],
    ])('4. %s with both values: no note, exactly one secondary line of the other scale', async (_n, point, known, primary, secondary, absent) => {
      getAirQualityMock.mockResolvedValue(buildResponse({ us_aqi: 42, european_aqi: 30 }));
      const out = textOf(await call(point, known));
      expect(out).toContain(primary);
      expect(out).not.toContain('was not available for this point');
      expect(countOf(out, secondary)).toBe(1);
      expect(out).not.toContain(absent);
    });

    it.each([
      ['Toronto', TORONTO, 'ca'],
      ['Seattle', SEATTLE, 'us'],
    ])('5. %s with neither value: no primary block, no note, no throw', async (_n, point, known) => {
      getAirQualityMock.mockResolvedValue(buildResponse({ us_aqi: null, european_aqi: null }));
      const out = textOf(await call(point, known));
      expect(out).not.toContain('Air Quality Index:');
      expect(out).not.toContain('was not available for this point');
      expect(out).not.toContain('*US AQI:');
      expect(out).not.toContain('*European AQI:');
    });
  });

  describe('forecast', () => {
    it('6. EAQI point, null European series, finite US series: US lines, no no-data line, no EU text', async () => {
      getAirQualityMock.mockResolvedValue(
        buildResponse({ us_aqi: 42, european_aqi: null }, h => h.european_aqi.fill(null))
      );
      const out = textOf(await call({ ...BERLIN, forecast: true }));
      expect(out).toContain('## Air Quality Forecast');
      expect(out).toContain('peak US AQI 155');
      expect(out).toContain('US AQI 70-');
      expect(out).not.toContain('No AQI forecast data');
      expect(out).not.toContain('EU AQI');
    });

    it('7. EAQI point, only the last European hour null beside a finite US series: EU lines only, no mixing', async () => {
      getAirQualityMock.mockResolvedValue(
        buildResponse({ us_aqi: 42, european_aqi: 30 }, h => { h.european_aqi[23] = null; })
      );
      const out = textOf(await call({ ...BERLIN, forecast: true }));
      const forecast = out.slice(out.indexOf('## Air Quality Forecast'));
      expect(forecast).toContain('peak EU AQI 64'); // max of 20 + 2h over h = 6..22
      expect(forecast).toContain('EU AQI');
      expect(forecast).not.toContain('US AQI');
      expect(forecast).not.toContain('No AQI forecast data');
    });

    it('8. US point, null US series, finite European series: still the no-data line (out of scope)', async () => {
      getAirQualityMock.mockResolvedValue(
        buildResponse({ us_aqi: null, european_aqi: 30 }, h => h.us_aqi.fill(null))
      );
      const out = textOf(await call({ ...SEATTLE, forecast: true }, 'us'));
      expect(out).toContain('*No AQI forecast data available for this location.*');
      expect(out).not.toContain('EU AQI');
    });
  });
});
