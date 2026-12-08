import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The axios instance NominatimService creates, mocked as in reverse-country.test.ts:9-35, for the
// one-request case (a real NominatimService). Every other case passes explicit fakes.
const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          (mockGet(...args) as Promise<unknown>).catch((error: unknown) => {
            if (errorInterceptor) return errorInterceptor(error);
            throw error;
          }),
        interceptors: {
          response: {
            use: (_onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import {
  aqiScaleNeedsCountry,
  primaryAqiIsUsForCountry,
  AQI_SCALE_LOOKUP_WAIT_MS,
} from '../../src/utils/airQuality.js';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { NominatimService } from '../../src/services/nominatim.js';
import type { EcccAqhiService, AqhiStationList } from '../../src/services/ecccAqhi.js';
import { parseAqhiStations } from '../../src/utils/ecccAqhi.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';

describe('aqiScaleNeedsCountry', () => {
  it.each([
    ['Toronto', 43.65, -79.38, true],
    ['Seattle', 47.61, -122.33, true],
    ['Victoria', 48.43, -123.37, true],
    ['Denver', 39.74, -104.99, false],
    ['Miami', 25.76, -80.19, false],
    ['Anchorage', 61.22, -149.9, false],
    ['Honolulu', 21.31, -157.86, false],
    ['Calgary', 51.05, -114.07, false],
    ['London', 51.51, -0.13, false],
  ])('%s', (_name, lat, lon, expected) => {
    expect(aqiScaleNeedsCountry(lat, lon)).toBe(expected);
  });

  it.each([
    ['south edge in', 41.6, -80, true],
    ['south edge out', 41.59, -80, false],
    ['north edge in', 49, -100, true],
    ['north edge out', 49.01, -100, false],
    ['east edge in', 45, -66, true],
    ['east edge out', 45, -65.99, false],
    ['west edge in', 45, -125, true],
  ])('edge: %s', (_name, lat, lon, expected) => {
    expect(aqiScaleNeedsCountry(lat, lon)).toBe(expected);
  });
});

describe('primaryAqiIsUsForCountry', () => {
  it.each([['ca'], ['CA']])('%s gives the EAQI', (code) => {
    expect(primaryAqiIsUsForCountry(code)).toBe(false);
  });

  it.each([['us'], ['US'], ['mx'], [null], [undefined], ['']])('%s keeps the US AQI', (code) => {
    expect(primaryAqiIsUsForCountry(code)).toBe(true);
  });
});

describe('AQI_SCALE_LOOKUP_WAIT_MS', () => {
  it('is 6 seconds', () => {
    expect(AQI_SCALE_LOOKUP_WAIT_MS).toBe(6000);
  });
});

// ---------------------------------------------------------------------------
// handleGetAirQuality: the primary scale, resolved once per call (plan-canada-primary-aqi T2)
// ---------------------------------------------------------------------------

const FIXTURES = join(__dirname, '..', 'fixtures');
const raw = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');
const STATIONS: AqhiStationList = parseAqhiStations(JSON.parse(raw('eccc-aqhi-stations.json')));
const relabel = (body: string, id: string): unknown => JSON.parse(body.replaceAll('FAFFD', id));
const OBS = raw('eccc-aqhi-observation-FAFFD.json');
const FCST = raw('eccc-aqhi-forecast-FAFFD.json');
const NOW = Date.parse('2026-12-07T03:42:07Z');
const SECTION_HEADING = '## Air Quality Health Index (Canada)';

// Toronto Downtown (FCWYG), as in air-quality-aqhi.test.ts.
const TORONTO = { latitude: 43.6758333, longitude: -79.3969444 };
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

const EAQI_PRIMARY = '## 🟢 European Air Quality Index: 30';
const US_SECONDARY = '*US AQI: 42 (Good)*';
const US_PRIMARY = 'US Air Quality Index: 42';
const EU_SECONDARY = '*European AQI: 30';

function buildResponse(): OpenMeteoAirQualityResponse {
  const time: string[] = [];
  const us_aqi: number[] = [];
  const european_aqi: number[] = [];
  for (let h = 0; h < 24; h++) {
    time.push(`2026-12-07T${String(h).padStart(2, '0')}:00`);
    us_aqi.push(40 + (h % 5));
    european_aqi.push(25 + (h % 5));
  }
  return {
    latitude: TORONTO.latitude,
    longitude: TORONTO.longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: -18000,
    timezone: 'America/Toronto',
    timezone_abbreviation: 'EST',
    elevation: 76,
    current_units: { time: 'iso8601', interval: 'seconds', us_aqi: '', pm2_5: 'μg/m³' },
    current: {
      time: '2026-12-07T06:00',
      interval: 3600,
      us_aqi: 42,
      european_aqi: 30,
      uv_index: 1.2,
      pm2_5: 8
    },
    hourly: { time, us_aqi, european_aqi }
  } as OpenMeteoAirQualityResponse;
}

const getAirQualityMock = vi.fn();
const openMeteoService = { getAirQuality: getAirQualityMock } as never;
const emptyStore = { get: () => undefined, getAll: () => ({}) } as never;
const geocodingService = {} as never;

function nominatim(answer: () => Promise<string | null>) {
  return { reverseCountry: vi.fn<(lat: number, lon: number) => Promise<string | null>>(answer) };
}
type FakeNominatim = ReturnType<typeof nominatim>;

const textOf = (r: { content: Array<{ type: string; text: string }> }): string =>
  r.content.map(b => b.text).join('\n');

function call(
  args: Record<string, unknown>,
  opts: {
    nom?: FakeNominatim | NominatimService;
    aqhi?: unknown;
    known?: string;
    store?: unknown;
  } = {}
) {
  return handleGetAirQuality(
    args,
    openMeteoService,
    (opts.store ?? emptyStore) as never,
    geocodingService,
    undefined,
    opts.aqhi as EcccAqhiService | undefined,
    opts.nom as unknown as NominatimService | undefined,
    opts.known
  );
}

describe('handleGetAirQuality — primary scale by country in the overlap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    getAirQualityMock.mockResolvedValue(buildResponse());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('Toronto raw coordinates, lookup "ca": EAQI primary, US AQI secondary, EU forecast lines, one two-argument lookup', async () => {
    const nom = nominatim(async () => 'ca');
    const out = textOf(await call({ ...TORONTO, forecast: true }, { nom }));
    expect(out).toContain(EAQI_PRIMARY);
    expect(out).toContain(US_SECONDARY);
    expect(out).not.toContain('US Air Quality Index');
    expect(out).toContain('— peak EU AQI 29 (Fair)');
    expect(out).toContain('- **6 AM – 11 AM:** EU AQI 25-29 (Fair)');
    expect(out).not.toContain('US AQI 4');
    expect(nom.reverseCountry).toHaveBeenCalledTimes(1);
    expect(nom.reverseCountry.mock.calls[0]).toEqual([TORONTO.latitude, TORONTO.longitude]);
  });

  it('Toronto with knownCountryCode "CA": EAQI primary, no lookup', async () => {
    const nom = nominatim(async () => 'us');
    const out = textOf(await call(TORONTO, { nom, known: 'CA' }));
    expect(out).toContain(EAQI_PRIMARY);
    expect(out).toContain(US_SECONDARY);
    expect(nom.reverseCountry).not.toHaveBeenCalled();
  });

  it('Toronto as a saved location with country_code "CA": EAQI primary, no lookup', async () => {
    const saved = { name: 'Toronto, ON', ...TORONTO, country_code: 'CA' };
    const store = { get: (alias: string) => (alias === 'toronto' ? saved : undefined), getAll: () => ({ toronto: saved }) };
    const nom = nominatim(async () => 'us');
    const out = textOf(await call({ location_name: 'toronto' }, { nom, store }));
    expect(out).toContain(EAQI_PRIMARY);
    expect(out).toContain(US_SECONDARY);
    expect(nom.reverseCountry).not.toHaveBeenCalled();
  });

  it('Seattle, lookup "us": output equal to the box (no Nominatim)', async () => {
    const box = textOf(await call(SEATTLE));
    expect(box).toContain(US_PRIMARY);
    expect(box).toContain(EU_SECONDARY);
    const nom = nominatim(async () => 'us');
    expect(textOf(await call(SEATTLE, { nom }))).toBe(box);
    expect(nom.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Seattle with knownCountryCode "US": output equal to the box, no lookup', async () => {
    const box = textOf(await call(SEATTLE));
    expect(box).toContain(US_PRIMARY);
    const nom = nominatim(async () => 'ca');
    expect(textOf(await call(SEATTLE, { nom, known: 'US' }))).toBe(box);
    expect(nom.reverseCountry).not.toHaveBeenCalled();
  });

  it.each([
    ['Denver', 39.74, -104.99, US_PRIMARY],
    ['Miami', 25.76, -80.19, US_PRIMARY],
    ['Anchorage', 61.22, -149.9, US_PRIMARY],
    ['Honolulu', 21.31, -157.86, US_PRIMARY],
    ['London', 51.51, -0.13, 'European Air Quality Index: 30'],
    ['Calgary', 51.05, -114.07, 'European Air Quality Index: 30'],
  ])('outside the band (%s): no lookup, output equal to the no-Nominatim call', async (_name, latitude, longitude, primary) => {
    const box = textOf(await call({ latitude, longitude }));
    expect(box).toContain(primary);
    // A "ca" stub: were the lookup made, the scale could flip.
    const nom = nominatim(async () => 'ca');
    expect(textOf(await call({ latitude, longitude }, { nom }))).toBe(box);
    expect(nom.reverseCountry).not.toHaveBeenCalled();
  });

  it.each([[null], ['mx']])('Toronto, lookup %s: US AQI', async (code) => {
    const nom = nominatim(async () => code);
    const out = textOf(await call(TORONTO, { nom }));
    expect(out).toContain(US_PRIMARY);
    expect(out).toContain(EU_SECONDARY);
    expect(nom.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('a thrown lookup at Seattle: US AQI, no isError, one warn naming the box, no coordinate past 2 dp', async () => {
    const nom = nominatim(async () => {
      throw new ServiceUnavailableError('Nominatim', 'Nominatim service is temporarily unavailable.');
    });
    const result = await call(SEATTLE, { nom });
    expect(Object.keys(result)).not.toContain('isError');
    expect(textOf(result)).toContain(US_PRIMARY);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toBe('AQI scale country lookup failed; using the coordinate box');
    expect(vi.mocked(logger.warn).mock.calls[0][1]).toMatchObject({ service: 'Nominatim', name: 'ServiceUnavailableError' });
    for (const method of ['warn', 'info', 'debug', 'error'] as const) {
      expect(JSON.stringify(vi.mocked(logger[method]).mock.calls)).not.toMatch(/\d+\.\d{3,}/);
    }
  });

  it('a lookup that never settles: US AQI at the wait, one info, no timer left', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const nom = nominatim(() => new Promise<string | null>(() => undefined));
    const pending = call(TORONTO, { nom });
    await vi.advanceTimersByTimeAsync(AQI_SCALE_LOOKUP_WAIT_MS);
    const out = textOf(await pending);
    expect(out).toContain(US_PRIMARY);
    expect(out).toContain(EU_SECONDARY);
    expect(logger.info).toHaveBeenCalledWith(
      'AQI scale country lookup wait expired; using the coordinate box',
      { service: 'Nominatim' }
    );
    expect(vi.mocked(logger.info).mock.calls.filter(c => String(c[0]).startsWith('AQI scale'))).toHaveLength(1);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a rejection after the wait expired logs nothing more', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let reject: ((error: Error) => void) | undefined;
    const nom = nominatim(() => new Promise<string | null>((_resolve, rej) => { reject = rej; }));
    const pending = call(TORONTO, { nom });
    await vi.advanceTimersByTimeAsync(AQI_SCALE_LOOKUP_WAIT_MS);
    expect(textOf(await pending)).toContain(US_PRIMARY);
    reject?.(new ServiceUnavailableError('Nominatim', 'late'));
    await Promise.resolve();
    await Promise.resolve();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('control: the same lookup answering "ca" at 5,999 ms gives EAQI', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const nom = nominatim(() => new Promise<string | null>(resolve => setTimeout(() => resolve('ca'), AQI_SCALE_LOOKUP_WAIT_MS - 1)));
    const pending = call(TORONTO, { nom });
    await vi.advanceTimersByTimeAsync(AQI_SCALE_LOOKUP_WAIT_MS - 1);
    const out = textOf(await pending);
    expect(out).toContain(EAQI_PRIMARY);
    expect(logger.info).not.toHaveBeenCalledWith(
      'AQI scale country lookup wait expired; using the coordinate box',
      expect.anything()
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it('no AQHI service and no Nominatim at Toronto (the summary\'s raw-coordinate case): US AQI', async () => {
    const out = textOf(await call(TORONTO));
    expect(out).toContain(US_PRIMARY);
    expect(out).toContain(EU_SECONDARY);
  });

  it('a real NominatimService answering 429 at Seattle: one warn across service and handler, US AQI, no isError', async () => {
    mockGet.mockReset();
    mockGet.mockImplementation(() => Promise.reject({ response: { status: 429, data: {} }, message: 'rate limited' }));
    const nom = new NominatimService();
    const result = await call(SEATTLE, { nom });
    expect(Object.keys(result)).not.toContain('isError');
    expect(textOf(result)).toContain(US_PRIMARY);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0][0]).toBe('Rate limit exceeded');
  });

  it('a point needing both lookups makes one Nominatim request (default cache)', async () => {
    // The one-request claim holds with the default cache only: the scale lookup's answer is cached,
    // so the AQHI section's later read is a cache hit. With CACHE_ENABLED=false, or after a
    // rejected early lookup, the AQHI section may make its own request.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    mockGet.mockReset();
    mockGet.mockImplementation(() => Promise.resolve({ data: { address: { country_code: 'ca' } }, status: 200 }));
    const nom = new NominatimService();
    // The station list resolves only after the reverse request has settled and been cached.
    const aqhi = {
      getStations: vi.fn(async () => {
        await new Promise<void>(resolve => setImmediate(resolve));
        return STATIONS;
      }),
      getLatestObservation: vi.fn(async (id: string) => relabel(OBS, id)),
      getLatestPeriodForecast: vi.fn(async (id: string) => relabel(FCST, id))
    };
    const out = textOf(await call(TORONTO, { nom, aqhi }));
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('Nominatim reverse-country cache hit', expect.anything());
    expect(out).toContain(SECTION_HEADING);
    expect(out).toContain(EAQI_PRIMARY);
  });
});
