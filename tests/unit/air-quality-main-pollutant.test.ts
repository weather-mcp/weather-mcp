/**
 * The `**Main pollutant:**` line (plan-air-quality-main-pollutant T1): named only when every
 * part of the shown scale is finite and a part's rounded value equals the displayed index.
 * Fixtures carry distinct part values and a deliberate tie (G13).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const BERLIN = { latitude: 52.52, longitude: 13.405 };

type Current = Record<string, number | null | undefined>;

const US_PARTS = {
  us_aqi_pm2_5: 100,
  us_aqi_pm10: 40,
  us_aqi_nitrogen_dioxide: 12,
  us_aqi_ozone: 55,
  us_aqi_sulphur_dioxide: 3,
  us_aqi_carbon_monoxide: 7
};
const EU_PARTS = {
  european_aqi_pm2_5: 60,
  european_aqi_pm10: 30,
  european_aqi_nitrogen_dioxide: 45,
  european_aqi_ozone: 20,
  european_aqi_sulphur_dioxide: 5
};

function build(current: Current): OpenMeteoAirQualityResponse {
  return {
    latitude: 47.6,
    longitude: -122.3,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'GMT',
    timezone_abbreviation: 'GMT',
    elevation: 10,
    current_units: { time: 'iso8601', interval: 'seconds' },
    current: { time: '2026-12-07T06:00', interval: 3600, ...current }
  } as OpenMeteoAirQualityResponse;
}

const getAirQualityMock = vi.fn();
const openMeteoService = { getAirQuality: getAirQualityMock } as never;
const emptyStore = { get: () => undefined, getAll: () => ({}) } as never;
const geocodingService = {} as never;

async function render(point: { latitude: number; longitude: number }, current: Current): Promise<string> {
  getAirQualityMock.mockResolvedValue(build(current));
  return textOf(
    await handleGetAirQuality(point, openMeteoService, emptyStore, geocodingService)
  );
}

const LINE = '**Main pollutant:**';

describe('get_air_quality main pollutant line', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names PM2.5 when it alone equals the US index, right under the category', async () => {
    const text = await render(SEATTLE, { us_aqi: 100, ...US_PARTS });
    expect(text).toContain(`${LINE} PM2.5\n`);
    const lines = text.split('\n');
    const cat = lines.findIndex(l => l.startsWith('**Category:**'));
    expect(lines[cat + 1]).toBe(`${LINE} PM2.5`);
  });

  it('names every tied part, in scale order (US)', async () => {
    const text = await render(SEATTLE, {
      us_aqi: 55,
      ...US_PARTS,
      us_aqi_pm10: 55, // tie with ozone, earlier in order
      us_aqi_pm2_5: 54
    });
    expect(text).toContain(`${LINE} PM10 and ozone\n`);
  });

  it('names every tied part on the European scale, in order', async () => {
    const text = await render(BERLIN, {
      european_aqi: 45,
      ...EU_PARTS,
      european_aqi_pm2_5: 45,
      european_aqi_nitrogen_dioxide: 45,
      european_aqi_sulphur_dioxide: 45
    });
    expect(text).toContain(`${LINE} PM2.5 and nitrogen dioxide and sulphur dioxide\n`);
  });

  it('names carbon monoxide on the US scale only', async () => {
    const text = await render(SEATTLE, { us_aqi: 90, ...US_PARTS, us_aqi_carbon_monoxide: 90 });
    expect(text).toContain(`${LINE} carbon monoxide\n`);
  });

  it('prints no line when a part is null', async () => {
    const text = await render(SEATTLE, { us_aqi: 100, ...US_PARTS, us_aqi_pm10: null });
    expect(text).not.toContain(LINE);
  });

  it('prints no line when a part is absent (Riyadh-shaped: PM10 missing, index set by PM10)', async () => {
    const { us_aqi_pm10: _omit, ...rest } = US_PARTS;
    void _omit;
    const text = await render(SEATTLE, { us_aqi: 150, ...rest, us_aqi_pm2_5: 100 });
    expect(text).not.toContain(LINE);
  });

  it('prints no line when a part is not finite', async () => {
    const text = await render(SEATTLE, { us_aqi: 100, ...US_PARTS, us_aqi_ozone: Number.NaN });
    expect(text).not.toContain(LINE);
  });

  it('prints no line when no part equals the index', async () => {
    const text = await render(SEATTLE, { us_aqi: 101, ...US_PARTS });
    expect(text).not.toContain(LINE);
  });

  it('shows the US main pollutant when the European index is missing', async () => {
    const text = await render(BERLIN, { european_aqi: null, us_aqi: 100, ...US_PARTS, ...EU_PARTS });
    expect(text).toContain('US Air Quality Index: 100');
    expect(text).toContain(`${LINE} PM2.5\n`);
  });

  it('follows the shown scale, not the point scale (EU index missing, EU parts would match)', async () => {
    const text = await render(BERLIN, {
      european_aqi: null,
      us_aqi: 55,
      ...US_PARTS,
      ...EU_PARTS,
      european_aqi_nitrogen_dioxide: 55
    });
    // US parts name ozone (55); the European parts would name nitrogen dioxide (55)
    expect(text).toContain(`${LINE} ozone\n`);
    expect(text).not.toContain('nitrogen dioxide');
  });

  it('compares the displayed index: raw 49.6 and a part of 50 both show 50', async () => {
    const text = await render(SEATTLE, { us_aqi: 49.6, ...US_PARTS, us_aqi_pm2_5: 50, us_aqi_ozone: 20 });
    expect(text).toContain('US Air Quality Index: 50');
    expect(text).toContain(`${LINE} PM2.5\n`);
  });

  it('rounds the parts too: a part of 49.6 matches an index shown as 50', async () => {
    const text = await render(SEATTLE, { us_aqi: 50, ...US_PARTS, us_aqi_pm2_5: 49.6, us_aqi_ozone: 20 });
    expect(text).toContain(`${LINE} PM2.5\n`);
  });

  it('gives the other-scale reference line no main pollutant line', async () => {
    const text = await render(SEATTLE, {
      us_aqi: 100,
      european_aqi: 60,
      ...US_PARTS,
      ...EU_PARTS
    });
    expect(text).toContain('*European AQI: 60');
    expect(text.split(LINE).length - 1).toBe(1);
  });

  it('leaves an answer with no parts unchanged', async () => {
    const text = await render(SEATTLE, { us_aqi: 100 });
    expect(text).not.toContain(LINE);
  });
});
