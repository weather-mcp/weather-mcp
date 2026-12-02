/**
 * Display-unit overflow on the sibling lines of the guarded station
 * temperature (plan-display-unit-overflow diff-triage codex-CDR-1, codex-CDR-2).
 *
 * NOAA: the `**Dewpoint:**` line and each side of the `**24-Hour Range:**` line
 * go through the same displayable-value guard as `**Temperature:**`. A dew
 * point whose display value overflows takes the line's absent form (no line);
 * a range keeps a surviving side and is omitted when neither survives.
 *
 * METAR: the humidity clause renders only beside a shown dew point and only
 * when the computed humidity is finite.
 *
 * Each case drives the real handler (G45). Absence is checked over the whole
 * text; presence is scoped to the line (G96).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationResponse, StationCollectionResponse } from '../../src/types/noaa.js';
import type { BoundingBox, MetarObservation } from '../../src/types/aviationWeather.js';

function expectNoOverflowText(text: string): void {
  expect(text).not.toContain('Infinity');
  expect(text).not.toContain('NaN');
}

function lineOf(text: string, prefix: string): string | undefined {
  return text.split('\n').find((l) => l.startsWith(prefix));
}

// --- NOAA path (harness copied from display-unit-overflow-thermal.test.ts) ---

const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };
const NOW = new Date('2026-08-18T12:00:00Z');
const FRESH_TIMESTAMP = new Date(NOW.getTime() - 30 * 60_000).toISOString();

function buildObservation(overrides: Record<string, unknown> = {}): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KAAA/observations/2026-08-18T11:30:00+00:00',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      station: 'https://api.weather.gov/stations/KAAA',
      timestamp: FRESH_TIMESTAMP,
      textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degF', value: 68 },
      dewpoint: { unitCode: 'wmoUnit:degF', value: 50 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
      ...overrides,
    },
  } as unknown as ObservationResponse;
}

function buildStations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KAAA',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 10 },
          stationIdentifier: 'KAAA',
          name: 'Alpha Field',
          timeZone: 'America/New_York',
        },
      },
    ] as unknown as StationCollectionResponse['features'],
  };
}

function noaaFakes(observation: ObservationResponse) {
  const noaa = {
    getStations: vi.fn().mockResolvedValue(buildStations()),
    getLatestObservation: vi.fn().mockResolvedValue(observation),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
  const openMeteo = {
    getCurrentConditions: vi.fn(),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
  const ncei = { isAvailable: vi.fn().mockReturnValue(false) };
  return { noaa, openMeteo, ncei };
}

async function renderNoaa(observation: ObservationResponse, units: 'imperial' | 'metric'): Promise<string> {
  const { noaa, openMeteo, ncei } = noaaFakes(observation);
  const result = await handleGetCurrentConditions(
    { ...US_COORDS, units },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return result.content.map((b) => b.text).join('\n');
}

async function renderSummaryCurrent(observation: ObservationResponse, units: 'imperial' | 'metric'): Promise<string> {
  const { noaa, openMeteo, ncei } = noaaFakes(observation);
  const result = await handleGetWeatherSummary(
    { ...US_COORDS, units, include: ['current'] },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return result.content.map((b) => b.text).join('\n');
}

const DEGF = (value: number) => ({ unitCode: 'wmoUnit:degF', value });

describe('get_current_conditions (NOAA): dew point and 24-hour range that overflow', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('metric: a dew point of 1e308 wmoUnit:degF gives no Dewpoint line; Temperature still renders', async () => {
    const text = await renderNoaa(buildObservation({ dewpoint: DEGF(1e308) }), 'metric');
    expect(lineOf(text, '**Temperature:**')).toBe('**Temperature:** 20°C');
    expect(text).not.toContain('**Dewpoint:**');
    expectNoOverflowText(text);
  });

  it('metric: an overflowing 24 h high keeps the ordinary low', async () => {
    const obs = buildObservation({
      maxTemperatureLast24Hours: DEGF(1e308),
      minTemperatureLast24Hours: DEGF(50),
    });
    const text = await renderNoaa(obs, 'metric');
    expect(lineOf(text, '**24-Hour Range:**')).toBe('**24-Hour Range:** Low 10°C');
    expectNoOverflowText(text);
  });

  it('metric: an overflowing 24 h low keeps the ordinary high', async () => {
    const obs = buildObservation({
      maxTemperatureLast24Hours: DEGF(86),
      minTemperatureLast24Hours: DEGF(-1e308),
    });
    const text = await renderNoaa(obs, 'metric');
    expect(lineOf(text, '**24-Hour Range:**')).toBe('**24-Hour Range:** High 30°C');
    expectNoOverflowText(text);
  });

  it('metric: both 24 h sides overflowing gives no range line', async () => {
    const obs = buildObservation({
      maxTemperatureLast24Hours: DEGF(1e308),
      minTemperatureLast24Hours: DEGF(-1e308),
    });
    const text = await renderNoaa(obs, 'metric');
    expect(text).not.toContain('24-Hour Range');
    expect(lineOf(text, '**Temperature:**')).toBe('**Temperature:** 20°C');
    expectNoOverflowText(text);
  });

  it('metric control: ordinary values render both lines in full', async () => {
    // A wmoUnit:degF value overflows on the °F → °C step for either unit, so the
    // control is ordinary values, not the same fixture in imperial.
    const obs = buildObservation({
      maxTemperatureLast24Hours: DEGF(86),
      minTemperatureLast24Hours: DEGF(50),
    });
    const text = await renderNoaa(obs, 'metric');
    expect(lineOf(text, '**Dewpoint:**')).toBe('**Dewpoint:** 10°C');
    expect(lineOf(text, '**24-Hour Range:**')).toBe('**24-Hour Range:** High 30°C / Low 10°C');
  });

  it('get_weather_summary current section, metric: no overflow text, the ordinary siblings render', async () => {
    const obs = buildObservation({
      dewpoint: DEGF(1e308),
      maxTemperatureLast24Hours: DEGF(1e308),
      minTemperatureLast24Hours: DEGF(50),
    });
    const text = await renderSummaryCurrent(obs, 'metric');
    expect(lineOf(text, '**Temperature:**')).toBe('**Temperature:** 20°C');
    expect(lineOf(text, '**24-Hour Range:**')).toBe('**24-Hour Range:** Low 10°C');
    expect(text).not.toContain('**Dewpoint:**');
    expectNoOverflowText(text);
  });
});

// --- METAR path (harness copied from display-unit-overflow-thermal.test.ts) ---

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

function metar(overrides: Partial<MetarObservation>): MetarObservation {
  const nowIso = new Date().toISOString();
  return {
    icaoId: 'KSEA',
    name: 'Seattle-Tacoma Intl',
    lat: SEATTLE.latitude + 0.01,
    lon: SEATTLE.longitude + 0.01,
    elev: 130,
    obsTime: Math.round((Date.now() - 20 * 60000) / 1000),
    reportTime: nowIso,
    receiptTime: nowIso,
    rawOb: 'METAR KSEA 131453Z',
    metarType: 'METAR',
    qcField: 0,
    temp: 20,
    dewp: 10,
    wdir: 190,
    wspd: 6,
    altim: 1015,
    slp: 1016,
    visib: 10,
    clouds: [{ cover: 'FEW', base: 25000 }],
    fltCat: 'VFR',
    ...overrides,
  } as MetarObservation;
}

async function renderMetar(obs: MetarObservation, units: 'imperial' | 'metric'): Promise<string> {
  const fn = vi.fn<(box: BoundingBox) => Promise<MetarObservation[]>>();
  fn.mockResolvedValueOnce([obs]);
  fn.mockResolvedValue([]);
  const rejecting = () => vi.fn().mockRejectedValue(new Error('not expected on the METAR path'));
  const result = await handleGetCurrentConditions(
    { ...SEATTLE, source: 'metar', units },
    { getCurrentConditions: rejecting(), getStations: rejecting(), getLatestObservation: rejecting(), getGridpointDataByCoordinates: rejecting() } as unknown as NOAAService,
    { getCurrentConditions: rejecting(), getWeatherDescription: vi.fn(() => 'x'), getClimateNormals: rejecting() } as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined as unknown as AcisService | undefined,
    { getMetarsInBoundingBox: fn } as unknown as AviationWeatherService
  );
  return result.content.map((b) => b.text).join('\n');
}

describe('get_current_conditions (METAR): the humidity clause beside an overflowing dew point', () => {
  it('imperial: temp and dewp both 1.5e307 °C show, and the NaN humidity is omitted', async () => {
    // Both values are finite in °F (× 9 stays under Number.MAX_VALUE), but the
    // Magnus formula's 17.625 × value overflows, so the humidity is Inf / Inf = NaN.
    const text = await renderMetar(metar({ temp: 1.5e307, dewp: 1.5e307 }), 'imperial');
    expect(lineOf(text, '**Temperature:**')).toMatch(/^\*\*Temperature:\*\* [\d.e+]+°F \(dew point [\d.e+]+°F\)$/);
    expect(text).not.toContain('humidity');
    expectNoOverflowText(text);
  });

  it('imperial: a shown temperature with an overflowing dew point gives no humidity clause', async () => {
    const text = await renderMetar(metar({ temp: 1.5e307, dewp: 1e308 }), 'imperial');
    expect(lineOf(text, '**Temperature:**')).toMatch(/^\*\*Temperature:\*\* [\d.e+]+°F$/);
    expect(text).not.toContain('humidity');
    expectNoOverflowText(text);
  });

  it('imperial: an ordinary temperature beside a hidden dew point gives no humidity clause', async () => {
    // A dewp of 1e308 °C overflows on the way to °F (× 9), so the dew point is
    // not shown, and a humidity with no dew point beside it is not shown either.
    const text = await renderMetar(metar({ temp: 20, dewp: 1e308 }), 'imperial');
    expect(lineOf(text, '**Temperature:**')).toBe('**Temperature:** 68°F');
    expect(text).not.toContain('humidity');
    expectNoOverflowText(text);
  });

  it('imperial control: an ordinary observation keeps dew point and humidity', async () => {
    const text = await renderMetar(metar({ temp: 20, dewp: 10 }), 'imperial');
    expect(lineOf(text, '**Temperature:**')).toMatch(/^\*\*Temperature:\*\* 68°F \(dew point 50°F, humidity \d+%\)$/);
  });
});
