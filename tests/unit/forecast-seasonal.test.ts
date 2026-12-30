/**
 * `get_forecast` `granularity: "seasonal"` (T5 of .devdocs/plan-seasonal-outlook-impl.md).
 *
 * Driven through `handleGetForecast` with plain fakes cast `as unknown as` (G70). The banner
 * resolver is module-mocked so a row can make it yield a banner and every refusal row can count
 * its calls. Assertions read the `# Seasonal Outlook` block, not the whole response (G96).
 * Every expected string is a literal derived with `toFixed` in node (G36), never from exported
 * constants (G160).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

const bannerMock = vi.hoisted(() => ({ text: '', calls: 0 }));

vi.mock('../../src/handlers/criticalAlertBanner.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/criticalAlertBanner.js')>();
  return {
    ...actual,
    resolveCriticalAlertBanner: vi.fn(() => {
      bannerMock.calls += 1;
      return Promise.resolve(bannerMock.text);
    }),
  };
});

import { resolveCriticalAlertBanner } from '../../src/handlers/criticalAlertBanner.js';
import { handleGetForecast, SEASONAL_CONFLICTS } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { SpcService } from '../../src/services/spc.js';
import type { CpcService } from '../../src/services/cpc.js';
import type { OpenMeteoForecastResponse, OpenMeteoSeasonalResponse } from '../../src/types/openmeteo.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { validateDetail } from '../../src/utils/validation.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';

const SYDNEY = { latitude: -33.87, longitude: 151.21 };
const CHICAGO = { latitude: 41.88, longitude: -87.63 };

const SEASONAL: OpenMeteoSeasonalResponse = {
  monthly: {
    time: ['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01'],
    temperature_2m_anomaly: [3.1, 1.8, 2.7, 1.1, 1.4, 1.5, 1.9],
    precipitation_anomaly: [13.7, 6.8, -3.4, 0.02, 22.5, -11.2, 4.4],
  },
  monthly_units: { temperature_2m_anomaly: 'K', precipitation_anomaly: 'mm' },
};

const ENSO_PAGE = `<html><head><script>var s="ENSO Alert System Status: Final La Nina Watch";</script></head>
<body><div><h2>ENSO Diagnostic Discussion</h2>
<p><strong>ENSO Alert System Status:</strong> <font color="red">El Ni&ntilde;o Advisory</font></p>
<p>Some other text.</p>
<p><b>Synopsis:</b> El Ni&ntilde;o continues to strengthen, with a strong-to-very strong El Ni&ntilde;o likely through January-March 2027 (remaining greater than a 79% chance).</p>
<p>Next paragraph.</p></div></body></html>`;

const ENSO_LINE =
  '**ENSO (NOAA CPC):** El Niño Advisory — El Niño continues to strengthen, with a strong-to-very strong El Niño likely through January-March 2027 (remaining greater than a 79% chance).';

const DISCLOSURE =
  '*Seasonal outlooks show how a whole month may differ from normal, not daily weather. Their skill is modest, strongest in the tropics and during a strong El Niño or La Niña.*';

const HEAD =
  '# Seasonal Outlook (Monthly)\n\n' +
  "**Model:** ECMWF SEAS5 via Open-Meteo. Monthly means compared with the model's own climatology.\n\n";

const IMPERIAL_ROWS = [
  '- **Nov 2026:** temperature +5.6°F vs normal · precipitation +0.54 in vs normal',
  '- **Dec 2026:** temperature +3.2°F vs normal · precipitation +0.27 in vs normal',
  '- **Jan 2027:** temperature +4.9°F vs normal · precipitation −0.13 in vs normal',
  '- **Feb 2027:** temperature +2.0°F vs normal · precipitation near normal',
  '- **Mar 2027:** temperature +2.5°F vs normal · precipitation +0.89 in vs normal',
  '- **Apr 2027:** temperature +2.7°F vs normal · precipitation −0.44 in vs normal',
  '- **May 2027:** temperature +3.4°F vs normal · precipitation +0.17 in vs normal',
].join('\n');

const METRIC_ROWS = [
  '- **Nov 2026:** temperature +3.1°C vs normal · precipitation +13.7 mm vs normal',
  '- **Dec 2026:** temperature +1.8°C vs normal · precipitation +6.8 mm vs normal',
  '- **Jan 2027:** temperature +2.7°C vs normal · precipitation −3.4 mm vs normal',
  '- **Feb 2027:** temperature +1.1°C vs normal · precipitation near normal',
  '- **Mar 2027:** temperature +1.4°C vs normal · precipitation +22.5 mm vs normal',
  '- **Apr 2027:** temperature +1.5°C vs normal · precipitation −11.2 mm vs normal',
  '- **May 2027:** temperature +1.9°C vs normal · precipitation +4.4 mm vs normal',
].join('\n');

const IMPERIAL_SECTION = `${HEAD}${IMPERIAL_ROWS}\n\n${ENSO_LINE}\n\n${DISCLOSURE}\n`;
const METRIC_SECTION = `${HEAD}${METRIC_ROWS}\n\n${ENSO_LINE}\n\n${DISCLOSURE}\n`;
const IMPERIAL_SECTION_NO_ENSO = `${HEAD}${IMPERIAL_ROWS}\n\n${DISCLOSURE}\n`;
const NOT_COVERED_SECTION =
  '# Seasonal Outlook (Monthly)\n\nSeasonal outlook data is not available for this location. This is not a forecast of normal conditions.\n';

const BANNER = '🚨 **TEST BANNER: Tornado Warning in effect**\n\n';

function forecastResponse(): OpenMeteoForecastResponse {
  return {
    latitude: -33.87,
    longitude: 151.21,
    generationtime_ms: 0.1,
    utc_offset_seconds: 39600,
    timezone: 'Australia/Sydney',
    timezone_abbreviation: 'AEDT',
    elevation: 40,
    daily: {
      time: ['2026-11-30', '2026-12-01'],
      temperature_2m_max: [82, 80],
      temperature_2m_min: [70, 68],
    },
    hourly: {
      time: ['2026-11-30T00:00', '2026-11-30T01:00'],
      temperature_2m: [70, 69],
    },
  } as unknown as OpenMeteoForecastResponse;
}

function omFake(seasonal: () => Promise<OpenMeteoSeasonalResponse | null> = () => Promise.resolve(SEASONAL)) {
  return {
    getSeasonalAnomalies: vi.fn(seasonal),
    getForecast: vi.fn().mockResolvedValue(forecastResponse()),
    getNowcast: vi.fn().mockResolvedValue({ status: 'not-covered', model: null }),
    getSolarDaily: vi.fn(),
    getWeatherDescription: vi.fn((code: number) => `WX-${code}`),
  };
}

function noaaFake() {
  return {
    getPointData: vi.fn().mockRejectedValue(new Error('NOAA must not be called')),
    getForecast: vi.fn().mockRejectedValue(new Error('NOAA must not be called')),
    getHourlyForecast: vi.fn().mockRejectedValue(new Error('NOAA must not be called')),
    getGridpointData: vi.fn().mockRejectedValue(new Error('NOAA must not be called')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('NOAA must not be called')),
    getAlerts: vi.fn().mockResolvedValue({ features: [] }),
  };
}

function cpcFake(page: () => Promise<string> = () => Promise.resolve(ENSO_PAGE)) {
  return { getEnsoDiscussionPage: vi.fn(page) };
}

function spcFake() {
  return { getDayOutlook: vi.fn().mockResolvedValue({ features: [] }) };
}

function geocoderFake() {
  return {
    geocode: vi.fn(() => {
      throw new Error('geocoder must not be called');
    }),
  };
}

interface Fakes {
  om: ReturnType<typeof omFake>;
  noaa: ReturnType<typeof noaaFake>;
  cpc?: ReturnType<typeof cpcFake>;
  spc?: ReturnType<typeof spcFake>;
  geocoder?: ReturnType<typeof geocoderFake>;
}

async function run(args: Record<string, unknown>, fakes: Fakes, banner = false): Promise<string> {
  const result = await handleGetForecast(
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.om as unknown as OpenMeteoService,
    {} as LocationStore,
    (fakes.geocoder ?? geocoderFake()) as unknown as GeocodingService,
    undefined,
    undefined,
    banner,
    undefined,
    fakes.spc as unknown as SpcService | undefined,
    undefined,
    fakes.cpc as unknown as CpcService | undefined
  );
  return result.content.map((c) => c.text).join('\n');
}

/** The `# Seasonal Outlook` block, from its heading to the end of the text (G96). */
function seasonalBlock(text: string): string {
  const at = text.indexOf('# Seasonal Outlook (Monthly)');
  if (at === -1) {
    throw new Error(`no seasonal block in:\n${text}`);
  }
  return text.slice(at);
}

let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  // A month of the fixture that has ended would be left out.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-29T12:00:00Z') });
  bannerMock.text = '';
  bannerMock.calls = 0;
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function ensoWarns() {
  return warn.mock.calls.filter((c) => String(c[0]).startsWith('ENSO status'));
}

describe('get_forecast granularity "seasonal": render', () => {
  it('a non-US point renders the whole section, imperial', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    const text = await run({ ...SYDNEY, granularity: 'seasonal', units: 'imperial' }, fakes);
    expect(text).toBe(IMPERIAL_SECTION);
    expect(fakes.om.getSeasonalAnomalies).toHaveBeenCalledTimes(1);
    expect(fakes.om.getSeasonalAnomalies).toHaveBeenCalledWith(SYDNEY.latitude, SYDNEY.longitude);
    expect(fakes.cpc.getEnsoDiscussionPage).toHaveBeenCalledTimes(1);
    expect(fakes.om.getForecast).not.toHaveBeenCalled();
  });

  it('a non-US point renders the whole section, metric', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    const text = await run({ ...SYDNEY, granularity: 'seasonal', units: 'metric' }, fakes);
    expect(text).toBe(METRIC_SECTION);
  });

  it('a US point with source "auto" takes the seasonal arm, never NOAA, imperial', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    const text = await run({ ...CHICAGO, granularity: 'seasonal', source: 'auto', units: 'imperial' }, fakes);
    expect(seasonalBlock(text)).toBe(IMPERIAL_SECTION);
    for (const method of Object.values(fakes.noaa)) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it('a US point with source "auto" takes the seasonal arm, never NOAA, metric', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    const text = await run({ ...CHICAGO, granularity: 'seasonal', units: 'metric' }, fakes);
    expect(seasonalBlock(text)).toBe(METRIC_SECTION);
    expect(fakes.noaa.getPointData).not.toHaveBeenCalled();
    expect(fakes.noaa.getForecast).not.toHaveBeenCalled();
  });

  it('a month that has ended at the place is not listed, by the place\'s own date', async () => {
    // 1 December in Sydney, still 30 November in UTC and in Chicago
    vi.setSystemTime(new Date('2026-11-30T20:00:00Z'));
    const at = async (point: { latitude: number; longitude: number }): Promise<string> => {
      const result = await handleGetForecast({ ...point, granularity: 'seasonal' },
        noaaFake() as unknown as NOAAService, omFake() as unknown as OpenMeteoService,
        {} as unknown as LocationStore, geocoderFake() as unknown as GeocodingService);
      return result.content.map(c => (c.type === 'text' ? c.text : '')).join('');
    };
    expect(await at(SYDNEY)).not.toContain('Nov 2026');
    expect(await at(SYDNEY)).toContain('Dec 2026');
    expect(await at(CHICAGO)).toContain('Nov 2026');
  });

  it('a Finnish place near Sweden has the Finnish date', async () => {
    // Midnight has passed in Finland and not in Sweden, whose clock the coordinates give
    vi.setSystemTime(new Date('2026-11-30T22:30:00Z'));
    let asked = 0;
    const at = async (country_code: string, city_name: string): Promise<string> => {
      const place = { name: 'X', display_name: 'X', latitude: 69.05, longitude: 20.79, country_code, confidence: 'high', source: 'nominatim' };
      const result = await handleGetForecast({ city_name, granularity: 'seasonal' },
        noaaFake() as unknown as NOAAService, omFake() as unknown as OpenMeteoService,
        {} as unknown as LocationStore, { geocode: () => { asked++; return Promise.resolve([place]); } } as unknown as GeocodingService);
      return result.content.map(c => (c.type === 'text' ? c.text : '')).join('');
    };
    expect(await at('fi', 'Kilpis one')).not.toContain('Nov 2026');
    expect(await at('FI', 'Kilpis two')).not.toContain('Nov 2026');
    expect(await at('se', 'Kilpis three')).toContain('Nov 2026');
    expect(asked).toBe(3); // a place kept from an earlier name would hide its country code
  });

  it('the month is chosen after the last wait, the alert banner', async () => {
    vi.setSystemTime(new Date('2026-12-01T05:59:59Z'));
    vi.mocked(resolveCriticalAlertBanner).mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      vi.setSystemTime(new Date('2026-12-01T06:00:01Z'));
      return '';
    });
    const text = await run({ ...CHICAGO, granularity: 'seasonal' }, { om: omFake(), noaa: noaaFake(), cpc: cpcFake() }, true);
    expect(text).not.toContain('Nov 2026');
    expect(text).toContain('Dec 2026');
  });

  it('source "openmeteo" is accepted', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    const text = await run({ ...CHICAGO, granularity: 'seasonal', source: 'openmeteo', units: 'imperial' }, fakes);
    expect(seasonalBlock(text)).toBe(IMPERIAL_SECTION);
  });

  it('a null (not covered) answer renders exactly the not-covered section, with no ENSO line', async () => {
    const fakes = { om: omFake(() => Promise.resolve(null)), noaa: noaaFake(), cpc: cpcFake() };
    const text = await run({ ...SYDNEY, granularity: 'seasonal' }, fakes);
    expect(text).toBe(NOT_COVERED_SECTION);
  });
});

describe('get_forecast granularity "seasonal": the ENSO line is garnish', () => {
  it('a page fetch rejection omits the line and warns once with the error class, no coordinate', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake(() => Promise.reject(new Error('CPC ENSO page unreachable'))) };
    const text = await run({ ...SYDNEY, granularity: 'seasonal', units: 'imperial' }, fakes);
    expect(text).toBe(IMPERIAL_SECTION_NO_ENSO);
    const warns = ensoWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual(['ENSO status unavailable; line omitted', { service: 'CPC', errorClass: 'Error' }]);
  });

  it('an unknown status omits the line and warns once with the reason, no page text', async () => {
    const page = ENSO_PAGE.replace('El Ni&ntilde;o Advisory', 'El Ni&ntilde;o Warning');
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake(() => Promise.resolve(page)) };
    const text = await run({ ...SYDNEY, granularity: 'seasonal', units: 'imperial' }, fakes);
    expect(text).toBe(IMPERIAL_SECTION_NO_ENSO);
    const warns = ensoWarns();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toEqual(['ENSO status not recognised; line omitted', { service: 'CPC', reason: 'unknown-status' }]);
  });

  it('no cpcService renders the section without the line and logs nothing', async () => {
    const fakes = { om: omFake(), noaa: noaaFake() };
    const text = await run({ ...SYDNEY, granularity: 'seasonal', units: 'imperial' }, fakes);
    expect(text).toBe(IMPERIAL_SECTION_NO_ENSO);
    expect(ensoWarns()).toHaveLength(0);
  });

  it('a failure the service already logged is not warned again by the handler', async () => {
    const error = new Error('CPC ENSO page returned status 503');
    markLogged(error);
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake(() => Promise.reject(error)) };
    const text = await run({ ...SYDNEY, granularity: 'seasonal', units: 'imperial' }, fakes);
    expect(text).toBe(IMPERIAL_SECTION_NO_ENSO);
    expect(ensoWarns()).toHaveLength(0);
  });

  it('no ENSO warn carries a coordinate key', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake(() => Promise.reject(new TypeError('x'))) };
    await run({ ...SYDNEY, granularity: 'seasonal' }, fakes);
    for (const call of ensoWarns()) {
      const meta = call[1] as Record<string, unknown>;
      expect(Object.keys(meta).sort()).toEqual(['errorClass', 'service']);
    }
  });
});

describe('get_forecast granularity "seasonal": the anomalies are contract', () => {
  it('a getSeasonalAnomalies rejection propagates with its message', async () => {
    const error = new ServiceUnavailableError('OpenMeteo');
    const fakes = { om: omFake(() => Promise.reject(error)), noaa: noaaFake(), cpc: cpcFake() };
    await expect(run({ ...SYDNEY, granularity: 'seasonal' }, fakes)).rejects.toBe(error);
    expect(error.message).toBe('Open-Meteo API is currently unavailable');
  });

  it('the rejection propagates even when the ENSO fetch hangs', async () => {
    const error = new ServiceUnavailableError('OpenMeteo');
    const fakes = { om: omFake(() => Promise.reject(error)), noaa: noaaFake(), cpc: cpcFake(() => new Promise<string>(() => {})) };
    await expect(run({ ...SYDNEY, granularity: 'seasonal' }, fakes)).rejects.toBe(error);
    expect(error.message).toBe('Open-Meteo API is currently unavailable');
  });
});

describe('get_forecast granularity "seasonal": banner kept, SPC skipped (GD5)', () => {
  it('a banner is prepended above the section', async () => {
    bannerMock.text = BANNER;
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    const text = await run({ ...CHICAGO, granularity: 'seasonal', units: 'imperial' }, fakes, true);
    expect(text.startsWith(BANNER)).toBe(true);
    expect(bannerMock.calls).toBe(1);
    expect(seasonalBlock(text)).toBe(IMPERIAL_SECTION);
  });

  it('an SpcService is passed but never called, and no SPC line renders', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake(), spc: spcFake() };
    const text = await run({ ...CHICAGO, granularity: 'seasonal', units: 'imperial' }, fakes);
    expect(fakes.spc.getDayOutlook).not.toHaveBeenCalled();
    expect(text).toBe(IMPERIAL_SECTION);
  });

  it('positive control: the same SPC fake is called on a daily US request', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake(), spc: spcFake() };
    await run({ ...CHICAGO, source: 'openmeteo' }, fakes).catch(() => undefined);
    expect(fakes.spc.getDayOutlook).toHaveBeenCalled();
  });
});

describe('get_forecast granularity "seasonal": validation (GD6)', () => {
  const NOAA_MESSAGE =
    'granularity "seasonal" uses ECMWF SEAS5 seasonal model data from Open-Meteo; use source "auto" or "openmeteo"';

  /** A non-default value for each conflict, keyed by name. */
  const NON_DEFAULT: Record<string, unknown> = {
    days: 3,
    include_precipitation_probability: false,
    include_severe_weather: true,
    include_normals: true,
    include_astronomy: true,
    include_discussion: true,
    include_solar: true,
    compare_models: true,
    ensemble_spread: true,
    detail: 'summary',
  };

  function expectNoServiceCalls(fakes: Required<Pick<Fakes, 'om' | 'noaa' | 'cpc'>> & Fakes) {
    expect(fakes.om.getSeasonalAnomalies).not.toHaveBeenCalled();
    expect(fakes.om.getForecast).not.toHaveBeenCalled();
    expect(fakes.cpc.getEnsoDiscussionPage).not.toHaveBeenCalled();
    expect(fakes.noaa.getPointData).not.toHaveBeenCalled();
    expect(fakes.noaa.getAlerts).not.toHaveBeenCalled();
    expect(bannerMock.calls).toBe(0);
  }

  it('source "noaa" throws the exact message before any request', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    await expect(run({ ...CHICAGO, granularity: 'seasonal', source: 'noaa' }, fakes, true)).rejects.toThrow(
      new Error(NOAA_MESSAGE)
    );
    expectNoServiceCalls(fakes);
  });

  it('a literal row, written by hand: include_normals', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    await expect(run({ ...SYDNEY, granularity: 'seasonal', include_normals: true }, fakes, true)).rejects.toThrow(
      new Error(
        'granularity "seasonal" returns monthly anomalies for the next several months and cannot be combined with include_normals; omit include_normals'
      )
    );
    expectNoServiceCalls(fakes);
  });

  it('a literal row, written by hand: days 3', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    await expect(run({ ...SYDNEY, granularity: 'seasonal', days: 3 }, fakes, true)).rejects.toThrow(
      new Error(
        'granularity "seasonal" returns monthly anomalies for the next several months and cannot be combined with days; omit days'
      )
    );
    expectNoServiceCalls(fakes);
  });

  it('the table names the ten parameters, literally (G160)', () => {
    expect(SEASONAL_CONFLICTS.map((c) => [c.name, c.default])).toEqual([
      ['days', 7],
      ['include_precipitation_probability', true],
      ['include_severe_weather', false],
      ['include_normals', false],
      ['include_astronomy', false],
      ['include_discussion', false],
      ['include_solar', false],
      ['compare_models', false],
      ['ensemble_spread', false],
      ['detail', 'standard'],
    ]);
    expect(validateDetail(undefined)).toBe('standard');
  });

  const TABLE_ROWS = SEASONAL_CONFLICTS
    .filter((c) => c.name !== 'compare_models' && c.name !== 'ensemble_spread')
    .map((c) => [c.name] as const);

  it.each(TABLE_ROWS)('%s set to a non-default value is refused before any request', async (name) => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    await expect(run({ ...CHICAGO, granularity: 'seasonal', [name]: NON_DEFAULT[name] }, fakes, true)).rejects.toThrow(
      new Error(
        `granularity "seasonal" returns monthly anomalies for the next several months and cannot be combined with ${name}; omit ${name}`
      )
    );
    expectNoServiceCalls(fakes);
  });

  it.each([
    ['compare_models', 'compare_models requires daily granularity'],
    ['ensemble_spread', 'ensemble_spread requires daily granularity'],
  ])('%s with seasonal keeps its own message', async (name, message) => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    await expect(run({ ...SYDNEY, granularity: 'seasonal', [name]: true }, fakes, true)).rejects.toThrow(
      new Error(message)
    );
    expectNoServiceCalls(fakes);
  });

  it('a city_name refusal throws before the geocoder is called', async () => {
    const geocoder = geocoderFake();
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake(), geocoder };
    await expect(
      run({ city_name: 'Chicago, IL', granularity: 'seasonal', include_astronomy: true }, fakes, true)
    ).rejects.toThrow(
      new Error(
        'granularity "seasonal" returns monthly anomalies for the next several months and cannot be combined with include_astronomy; omit include_astronomy'
      )
    );
    expect(geocoder.geocode).not.toHaveBeenCalled();
    expectNoServiceCalls(fakes);
  });

  it('a city_name source "noaa" refusal throws before the geocoder is called', async () => {
    const geocoder = geocoderFake();
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake(), geocoder };
    await expect(run({ city_name: 'Chicago, IL', granularity: 'seasonal', source: 'noaa' }, fakes, true)).rejects.toThrow(
      new Error(NOAA_MESSAGE)
    );
    expect(geocoder.geocode).not.toHaveBeenCalled();
  });

  it.each([
    [{ compare_models: true }, 'compare_models requires daily granularity'],
    [{ ensemble_spread: true }, 'ensemble_spread requires daily granularity'],
    [{ compare_models: true, ensemble_spread: true }, 'ensemble_spread and compare_models are mutually exclusive; request one view at a time'],
  ])('a city_name seasonal request with %o throws its own message before the geocoder (copilot-F1)', async (flags, message) => {
    const geocoder = geocoderFake();
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake(), geocoder };
    await expect(run({ city_name: 'Chicago, IL', granularity: 'seasonal', ...flags }, fakes, true)).rejects.toThrow(
      new Error(message)
    );
    expect(geocoder.geocode).not.toHaveBeenCalled();
    expectNoServiceCalls(fakes);
  });

  it('values that equal their defaults are accepted (A1)', async () => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    const text = await run(
      {
        ...SYDNEY,
        granularity: 'seasonal',
        units: 'imperial',
        days: 7,
        include_precipitation_probability: true,
        include_normals: false,
        detail: 'standard',
      },
      fakes
    );
    expect(text).toBe(IMPERIAL_SECTION);
  });
});

describe('the other granularities never reach the seasonal seams (byte-identity gate, G167)', () => {
  it.each([['daily'], ['hourly'], ['minutely']])('%s makes zero seasonal and CPC calls', async (granularity) => {
    const fakes = { om: omFake(), noaa: noaaFake(), cpc: cpcFake() };
    const text = await run({ ...SYDNEY, granularity }, fakes);
    expect(fakes.om.getSeasonalAnomalies).not.toHaveBeenCalled();
    expect(fakes.cpc.getEnsoDiscussionPage).not.toHaveBeenCalled();
    expect(text).not.toContain('# Seasonal Outlook');
    // Positive control: the request was answered by its own path.
    if (granularity === 'minutely') {
      expect(fakes.om.getNowcast).toHaveBeenCalledTimes(1);
    } else {
      expect(fakes.om.getForecast).toHaveBeenCalledTimes(1);
    }
  });
});

describe('get_weather_summary does not reach seasonal (G19)', () => {
  it('granularity "seasonal" in the summary args makes zero seasonal calls and renders no seasonal heading', async () => {
    const om = omFake();
    const noaa = noaaFake();
    const result = await handleGetWeatherSummary(
      { ...SYDNEY, granularity: 'seasonal', include: ['forecast'] },
      noaa as unknown as NOAAService,
      om as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as LocationStore,
      {} as GeocodingService
    );
    const text = result.content.map((c) => c.text).join('\n');
    expect(om.getSeasonalAnomalies).not.toHaveBeenCalled();
    expect(text).not.toContain('# Seasonal Outlook');
    expect(om.getForecast).toHaveBeenCalled();
  });
});
