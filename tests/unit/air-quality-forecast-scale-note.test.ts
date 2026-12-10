/**
 * The hourly forecast says why its scale differs from the current block's
 * (plan-aqi-forecast-scale-note T1). The OpenMeteoService is stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const BERLIN = { latitude: 52.52, longitude: 13.405 };

const HEADING = '## Air Quality Forecast\n\n';
const NOTE_FORECAST_FELL_BACK =
  '*The European AQI forecast was not available for this point; the forecast is on the US AQI.*';
const NOTE_OWN_EU = '*The forecast is on the European AQI, this point\'s own scale.*';
const NOTE_OWN_US = '*The forecast is on the US AQI, this point\'s own scale.*';
const BLOCK_NOTE_EU_SHOWS_US = '*The European AQI was not available for this point; the US AQI is shown.*';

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
    latitude: 52.5,
    longitude: 13.4,
    generationtime_ms: 0.1,
    utc_offset_seconds: 3600,
    timezone: 'Europe/Berlin',
    timezone_abbreviation: 'CET',
    elevation: 34,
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

const allNull = (n: number): null[] => new Array<null>(n).fill(null);

describe('get_air_quality — forecast scale note', () => {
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

  it('1. EAQI point, hourly EU all null, hourly US present: forecast-fell-back note directly under the heading', async () => {
    getAirQualityMock.mockResolvedValue(
      buildResponse({ us_aqi: 42, european_aqi: 30 }, h => { h.european_aqi = allNull(24); })
    );
    const out = textOf(await call({ ...BERLIN, forecast: true }));
    expect(countOf(out, NOTE_FORECAST_FELL_BACK)).toBe(1);
    expect(out).toContain(`${HEADING}${NOTE_FORECAST_FELL_BACK}\n\n###`);
  });

  it('2. EAQI point, current EU null, hourly EU present: names the European AQI', async () => {
    getAirQualityMock.mockResolvedValue(buildResponse({ us_aqi: 42, european_aqi: null }));
    const out = textOf(await call({ ...BERLIN, forecast: true }));
    expect(out).toContain(BLOCK_NOTE_EU_SHOWS_US);
    expect(countOf(out, NOTE_OWN_EU)).toBe(1);
    expect(out).toContain(`${HEADING}${NOTE_OWN_EU}\n\n###`);
  });

  it('3. EAQI point, current EU null, hourly EU null: no forecast note, block note unchanged', async () => {
    getAirQualityMock.mockResolvedValue(
      buildResponse({ us_aqi: 42, european_aqi: null }, h => { h.european_aqi = allNull(24); })
    );
    const out = textOf(await call({ ...BERLIN, forecast: true }));
    expect(countOf(out, BLOCK_NOTE_EU_SHOWS_US)).toBe(1);
    expect(out).not.toContain(NOTE_FORECAST_FELL_BACK);
    expect(out).not.toContain("this point's own scale");
    expect(out).toContain(`${HEADING}### `);
  });

  it('4. US point, current US null, hourly US present: names the US AQI', async () => {
    getAirQualityMock.mockResolvedValue(buildResponse({ us_aqi: null, european_aqi: 30 }));
    const out = textOf(await call({ ...SEATTLE, forecast: true }, 'us'));
    expect(countOf(out, NOTE_OWN_US)).toBe(1);
    expect(out).toContain(`${HEADING}${NOTE_OWN_US}\n\n###`);
  });

  it.each([
    ['Seattle', SEATTLE, 'us'],
    ['Berlin', BERLIN, undefined]
  ])('5. full series at %s: no note', async (_name, point, known) => {
    getAirQualityMock.mockResolvedValue(buildResponse({ us_aqi: 42, european_aqi: 30 }));
    const out = textOf(await call({ ...point, forecast: true }, known));
    expect(out).toContain(`${HEADING}### `);
    expect(out).not.toContain("this point's own scale");
    expect(out).not.toContain('forecast was not available');
  });

  it('6. forecast: false: no note', async () => {
    getAirQualityMock.mockResolvedValue(
      buildResponse({ us_aqi: 42, european_aqi: 30 }, h => { h.european_aqi = allNull(24); })
    );
    const out = textOf(await call({ ...BERLIN, forecast: false }));
    expect(out).not.toContain(NOTE_FORECAST_FELL_BACK);
    expect(out).not.toContain('## Air Quality Forecast');
  });

  it('7. no scale has forecast data: the no-data line prints without a note', async () => {
    getAirQualityMock.mockResolvedValue(
      buildResponse({ us_aqi: null, european_aqi: 30 }, h => {
        h.european_aqi = allNull(24);
        h.us_aqi = allNull(24);
      })
    );
    const out = textOf(await call({ ...BERLIN, forecast: true }));
    expect(out).toContain('*No AQI forecast data available for this location.*');
    expect(out).not.toContain("this point's own scale");
    expect(out).not.toContain('forecast was not available');
  });
});
