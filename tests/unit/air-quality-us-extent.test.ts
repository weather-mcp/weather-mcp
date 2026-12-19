import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { aqiScaleNeedsCountry, shouldUseUSAQI } from '../../src/utils/airQuality.js';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

// Every coordinate and edge below is a literal on purpose (G160): a shared constant would move with a mutation.

describe('shouldUseUSAQI: US by the box', () => {
  it.each([
    ['Utqiagvik', 71.29, -156.79],
    ['Point Barrow', 71.39, -156.48],
    ['Shemya', 52.72, 174.11],
    ['Attu', 52.9, 172.9],
    ['Angle Inlet', 49.345, -95.07],
    ['Niihau', 21.9, -160.15],
    ['Midway', 28.21, -177.37],
    ['Punta Agujereada', 18.515, -67.1],
    ['Mona', 18.09, -67.89],
    ['Monito', 18.15861, -67.95167],
    ['Rota', 14.15, 145.2],
    ['Saipan', 15.19, 145.75],
    ['Pagan', 18.12, 145.76],
    ['Pago Pago', -14.28, -170.7],
    ['Taʻū', -14.23, -169.5],
    ['Swains', -11.06, -171.08],
    ['Anchorage', 61.22, -149.9],
    ['Adak', 51.88, -176.65],
    ['Hyder', 55.917, -130.025],
    ['St Croix', 17.73, -64.73],
    ['Guam', 13.44, 144.79],
    ['Gambell', 63.78, -171.74],
    ['Little Diomede', 65.75, -168.93],
  ])('%s', (_name, lat, lon) => {
    expect(shouldUseUSAQI(lat, lon)).toBe(true);
  });
});

describe('shouldUseUSAQI: European by the box', () => {
  it.each([
    ['Uelen', 66.16, -169.81],
    ['Big Diomede', 65.78, -169.06],
    ['Provideniya', 64.42, -173.23],
    ['Wrangel Island', 71.2, -179.5],
    ['Stewart BC', 55.936, -129.99],
    ['Kenora', 49.767, -94.489],
    ['Sprague MB', 49.03, -95.6],
    ['Vancouver', 49.28, -123.12],
    ['Punta Cana', 18.58, -68.4],
    ['Apia', -13.83, -171.76],
    ['Nikolskoye', 55.2, 165.98],
  ])('%s', (_name, lat, lon) => {
    expect(shouldUseUSAQI(lat, lon)).toBe(false);
  });
});

describe('shouldUseUSAQI: edges', () => {
  // One point on each new or moved edge, one 0.01° outside it. Each point is where only its own box can answer.
  it.each([
    ['Angle south, on', 49.15, -95, true],
    ['Angle south, out', 49.14, -95, false],
    ['Angle north, on', 49.39, -95, true],
    ['Angle north, out', 49.4, -95, false],
    ['Angle west, on', 49.3, -95.16, true],
    ['Angle west, out', 49.3, -95.17, false],
    ['Angle east, on', 49.3, -94.8, true],
    ['Angle east, out', 49.3, -94.79, false],
    ['Alaska north, on', 71.4, -150, true],
    ['Alaska north, out', 71.41, -150, false],
    ['Alaska south, on', 51, -150, true],
    ['Alaska south, out', 50.99, -150, false],
    ['Alaska east, on', 60, -130, true],
    ['Alaska east, out', 60, -129.99, false],
    ['Chukotka corner, south of it', 64.2, -170, true],
    ['Chukotka corner, north of it', 64.21, -170, false],
    ['Chukotka corner, east of it', 66, -169, true],
    ['Chukotka corner, west of it', 66, -169.01, false],
    ['antimeridian, east spelling', 52, -180, true],
    ['antimeridian, west spelling', 52, 180, true],
    ['western Aleutians west, on', 52, 172, true],
    ['western Aleutians west, out', 52, 171.99, false],
    ['western Aleutians south, on', 51, 175, true],
    ['western Aleutians south, out', 50.99, 175, false],
    ['western Aleutians north, on', 53.5, 175, true],
    ['western Aleutians north, out', 53.51, 175, false],
    ['Hawaii north, on', 28.5, -165, true],
    ['Hawaii north, out', 28.51, -165, false],
    ['Hawaii west, on', 25, -178.4, true],
    ['Hawaii west, out', 25, -178.41, false],
    ['Hawaii east, on', 20, -154, true],
    ['Hawaii east, out', 20, -153.99, false],
    ['Puerto Rico north, on', 18.55, -66, true],
    ['Puerto Rico north, out', 18.56, -66, false],
    ['Puerto Rico east, on', 18.53, -65.5, true],
    ['Puerto Rico east, out', 18.53, -65.49, false],
    ['Puerto Rico west, on', 18.2, -67.96, true],
    ['Puerto Rico west, out', 18.2, -67.97, false],
    ['Puerto Rico south, on', 17.5, -67, true],
    ['Puerto Rico south, out', 17.49, -67, false],
    ['Marianas north, on', 20.6, 145, true],
    ['Marianas north, out', 20.61, 145, false],
    ['Marianas south, on', 13, 145, true],
    ['Marianas south, out', 12.99, 145, false],
    ['Marianas west, on', 16, 144, true],
    ['Marianas west, out', 16, 143.99, false],
    ['Marianas east, on', 16, 146.2, true],
    ['Marianas east, out', 16, 146.21, false],
    ['Samoa north, on', -14.05, -170, true],
    ['Samoa north, out', -14.04, -170, false],
    ['Samoa south, on', -14.65, -170, true],
    ['Samoa south, out', -14.66, -170, false],
    ['Samoa west, on', -14.3, -171, true],
    ['Samoa west, out', -14.3, -171.01, false],
    ['Samoa east, on', -14.3, -168.05, true],
    ['Samoa east, out', -14.3, -168.04, false],
    ['Swains north, on', -10.95, -171, true],
    ['Swains north, out', -10.94, -171, false],
    ['Swains south, on', -11.2, -171, true],
    ['Swains south, out', -11.21, -171, false],
    ['Swains west, on', -11.05, -171.2, true],
    ['Swains west, out', -11.05, -171.21, false],
    ['Swains east, on', -11.05, -170.95, true],
    ['Swains east, out', -11.05, -170.94, false],
    ['contiguous top, on', 49, -100, true],
    ['contiguous top, out', 49.01, -100, false],
  ])('%s', (_name, lat, lon, expected) => {
    expect(shouldUseUSAQI(lat, lon)).toBe(expected);
  });
});

// The boxes before the change, frozen here.
function oldShouldUseUSAQI(latitude: number, longitude: number): boolean {
  return (
    (latitude >= 24 && latitude <= 49 && longitude >= -125 && longitude <= -66) ||
    (latitude >= 51 && latitude <= 71 && longitude >= -180 && longitude <= -130) ||
    (latitude >= 18 && latitude <= 28 && longitude >= -160 && longitude <= -154) ||
    (latitude >= 17.5 && latitude <= 18.5 && longitude >= -67.5 && longitude <= -65.5) ||
    (latitude >= 17.5 && latitude <= 18.5 && longitude >= -65.5 && longitude <= -64.5) ||
    (latitude >= 13 && latitude <= 14 && longitude >= 144 && longitude <= 145)
  );
}

describe('shouldUseUSAQI: nothing lost', () => {
  it('every point that was US and is not now lies in Chukotka, and there is at least one', () => {
    const lost: string[] = [];
    const offenders: string[] = [];
    for (let i = 120; i <= 730; i++) {
      for (let j = -1800; j <= 1800; j++) {
        const lat = i / 10;
        const lon = j / 10;
        if (oldShouldUseUSAQI(lat, lon) && !shouldUseUSAQI(lat, lon)) {
          lost.push(`${lat},${lon}`);
          if (!(lat > 64.2 && lon < -169)) offenders.push(`${lat},${lon}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    expect(lost.length).toBeGreaterThan(0);
  });
});

describe('aqiScaleNeedsCountry: the lookup band', () => {
  it.each([
    ['Angle Inlet', 49.345, -95.07, true],
    ['Hyder', 55.917, -130.025, true],
    ['Herschel Island', 69.57, -138.9, true],
    ['Vancouver', 49.28, -123.12, false],
    ['Sprague MB', 49.03, -95.6, false],
    ['Utqiagvik', 71.29, -156.79, false],
    ['Uelen', 66.16, -169.81, false],
  ])('%s', (_name, lat, lon, expected) => {
    expect(aqiScaleNeedsCountry(lat, lon)).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// Through handleGetAirQuality, with the fakes shaped as in air-quality-primary-scale.test.ts
// ---------------------------------------------------------------------------

const US_HEADING = /^## \S+ US Air Quality Index: 42$/m;
const EU_HEADING = /^## \S+ European Air Quality Index: 30$/m;
const US_SECONDARY = '*US AQI: 42 (Good)*';
const EU_SECONDARY = '*European AQI: 30 (Fair)*';
const US_DAY = '— peak US AQI 44 (Good)';
const EU_DAY = '— peak EU AQI 29 (Fair)';

const ANGLE_INLET = { latitude: 49.345, longitude: -95.07 };
const HERSCHEL = { latitude: 69.57, longitude: -138.9 };
const HYDER = { latitude: 55.917, longitude: -130.025 };
const UTQIAGVIK = { latitude: 71.29, longitude: -156.79 };
const UELEN = { latitude: 66.16, longitude: -169.81 };

function buildResponse(latitude: number, longitude: number): OpenMeteoAirQualityResponse {
  const time: string[] = [];
  const us_aqi: number[] = [];
  const european_aqi: number[] = [];
  for (let h = 0; h < 24; h++) {
    time.push(`2026-12-07T${String(h).padStart(2, '0')}:00`);
    us_aqi.push(40 + (h % 5));
    european_aqi.push(25 + (h % 5));
  }
  return {
    latitude,
    longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'GMT',
    timezone_abbreviation: 'GMT',
    elevation: 10,
    current_units: { time: 'iso8601', interval: 'seconds', us_aqi: '', pm2_5: 'μg/m³' },
    current: { time: '2026-12-07T06:00', interval: 3600, us_aqi: 42, european_aqi: 30, uv_index: 1.2, pm2_5: 8 },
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

function call(args: Record<string, unknown>, opts: { nom?: FakeNominatim; known?: string } = {}) {
  return handleGetAirQuality(
    args,
    openMeteoService,
    emptyStore,
    geocodingService,
    undefined,
    undefined,
    opts.nom as unknown as NominatimService | undefined,
    opts.known
  );
}

function expectUs(out: string): void {
  expect(out).toMatch(US_HEADING);
  expect(out).not.toMatch(EU_HEADING);
  expect(out).toContain(EU_SECONDARY);
}

function expectEu(out: string): void {
  expect(out).toMatch(EU_HEADING);
  expect(out).not.toMatch(US_HEADING);
  expect(out).toContain(US_SECONDARY);
}

describe('handleGetAirQuality: the primary scale at the new US places', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    getAirQualityMock.mockImplementation(async (lat: number, lon: number) => buildResponse(lat, lon));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Angle Inlet, lookup "us": US AQI, one lookup', async () => {
    const nom = nominatim(async () => 'us');
    expectUs(textOf(await call(ANGLE_INLET, { nom })));
    expect(nom.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Angle Inlet, a failed lookup: US AQI', async () => {
    const nom = nominatim(async () => {
      throw new ServiceUnavailableError('Nominatim', 'Nominatim service is temporarily unavailable.');
    });
    const result = await call(ANGLE_INLET, { nom });
    expect(Object.keys(result)).not.toContain('isError');
    expectUs(textOf(result));
    expect(nom.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Angle Inlet, no Nominatim service: US AQI', async () => {
    expectUs(textOf(await call(ANGLE_INLET)));
  });

  it('Angle Inlet, lookup "ca": European index', async () => {
    const nom = nominatim(async () => 'ca');
    expectEu(textOf(await call(ANGLE_INLET, { nom })));
    expect(nom.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Angle Inlet, known country "CA": European index, no lookup', async () => {
    const nom = nominatim(async () => 'us');
    expectEu(textOf(await call(ANGLE_INLET, { nom, known: 'CA' })));
    expect(nom.reverseCountry).not.toHaveBeenCalled();
  });

  it('Herschel Island, lookup "ca": European index', async () => {
    const nom = nominatim(async () => 'ca');
    expectEu(textOf(await call(HERSCHEL, { nom })));
    expect(nom.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Hyder, lookup "us": US AQI', async () => {
    const nom = nominatim(async () => 'us');
    expectUs(textOf(await call(HYDER, { nom })));
    expect(nom.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Utqiagvik with a forecast: US scale in heading, secondary line and day line, no lookup', async () => {
    // "ca" would flip the scale were the lookup made.
    const nom = nominatim(async () => 'ca');
    const out = textOf(await call({ ...UTQIAGVIK, forecast: true }, { nom }));
    expectUs(out);
    expect(out).toContain(US_DAY);
    expect(out).not.toContain(EU_DAY);
    expect(nom.reverseCountry).not.toHaveBeenCalled();
  });

  it('Uelen with a forecast: European scale in heading, secondary line and day line, no lookup', async () => {
    // "us" would flip the scale were the lookup made.
    const nom = nominatim(async () => 'us');
    const out = textOf(await call({ ...UELEN, forecast: true }, { nom }));
    expectEu(out);
    expect(out).toContain(EU_DAY);
    expect(out).not.toContain(US_DAY);
    expect(nom.reverseCountry).not.toHaveBeenCalled();
  });
});
