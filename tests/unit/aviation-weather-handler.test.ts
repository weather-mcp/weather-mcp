import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

import {
  handleGetAviationWeather,
  fenceRawText,
  AVIATION_BRIEFING_DISCLAIMER,
  AVIATION_SOURCE_LINE,
  AVIATION_UNITS_LINE,
  NO_TAF_NEAR_SENTENCE
} from '../../src/handlers/aviationWeatherHandler.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type {
  AwcStationInfo,
  BoundingBox,
  MetarObservation,
  TafForecast,
  TafForecastGroup
} from '../../src/types/aviationWeather.js';
import { InvalidLocationError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { logger } from '../../src/utils/logger.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = new Date(Date.UTC(2026, 10, 28, 18, 0, 0));
const clock = () => NOW;
const epoch = (iso: string) => Date.parse(iso) / 1000;

type Answer<T> = T | Error;

function group(overrides: TafForecastGroup): TafForecastGroup {
  return { timeFrom: epoch('2026-11-28T18:00:00Z'), timeTo: epoch('2026-11-29T00:00:00Z'), ...overrides };
}

const KJFK_RAW =
  'TAF KJFK 281720Z 2818/2924 27018G26KT P6SM BKN035\n      FM290000 VRB05KT 1 1/2SM -RA BR VV002\n      TEMPO 2902/2906 00000KT 3/4SM +TSRA OVC250CB';

const KJFK_GROUPS: TafForecastGroup[] = [
  group({
    fcstChange: null,
    wdir: 270,
    wspd: 18,
    wgst: 26,
    visib: '6+',
    clouds: [{ cover: 'BKN', base: 3500 }]
  }),
  group({
    timeFrom: epoch('2026-11-29T00:00:00Z'),
    timeTo: epoch('2026-11-29T12:00:00Z'),
    fcstChange: 'FM',
    wdir: 'VRB',
    wspd: 5,
    visib: 1.5,
    wxString: '-RA BR',
    vertVis: 200,
    clouds: [{ cover: 'OVX', base: null }]
  }),
  group({
    timeFrom: epoch('2026-11-29T02:00:00Z'),
    timeTo: epoch('2026-11-29T06:00:00Z'),
    fcstChange: 'TEMPO',
    probability: 40,
    wdir: 0,
    wspd: 0,
    visib: 0.75,
    wxString: '+TSRA',
    clouds: [{ cover: 'OVC', base: 25000 }]
  })
];

function taf(icaoId: string, lat: number, lon: number, overrides: Partial<TafForecast>): TafForecast {
  return {
    icaoId,
    name: `${icaoId} Airport`,
    lat,
    lon,
    rawTAF: `TAF ${icaoId} 281720Z 2818/2924 18010KT P6SM FEW200`,
    issueTime: '2026-11-28T17:20:00Z',
    validTimeFrom: epoch('2026-11-28T18:00:00Z'),
    validTimeTo: epoch('2026-11-30T00:00:00Z'),
    fcsts: [group({ wdir: 180, wspd: 10, visib: '6+', clouds: [{ cover: 'FEW', base: 20000 }] })],
    ...overrides
  };
}

const KJFK_INFO: AwcStationInfo = {
  icaoId: 'KJFK',
  site: 'New York/JF Kennedy Intl',
  lat: 40.6392,
  lon: -73.7639,
  siteType: ['METAR', 'TAF']
};

const KJFK_TAF = taf('KJFK', 40.6392, -73.7639, {
  name: 'New York/JF Kennedy Intl',
  rawTAF: KJFK_RAW,
  fcsts: KJFK_GROUPS
});

function metar(icaoId: string): MetarObservation {
  return {
    icaoId,
    name: `${icaoId} Airport`,
    lat: 0,
    lon: 0,
    elev: 0,
    obsTime: epoch('2026-11-28T17:51:00Z'),
    reportTime: '2026-11-28T17:51:00Z',
    receiptTime: '2026-11-28T17:53:00Z',
    rawOb: `METAR ${icaoId} 281751Z 27015G24KT 10SM BKN040 08/M02 A2998 RMK AO2 SLP153`,
    metarType: 'METAR',
    qcField: 4
  };
}

// ---------------------------------------------------------------------------
// Fakes. Every response is passed explicitly — no defaults (G95).
// ---------------------------------------------------------------------------

interface FakeResponses {
  stationInfo: Answer<AwcStationInfo | null>;
  tafByStation: Answer<TafForecast | null>;
  /** Every TAF airport in the world; a box request answers with the ones inside it. */
  tafWorld: Answer<TafForecast[]>;
  metar: Answer<MetarObservation | null>;
}

function answer<T>(value: Answer<T>): Promise<T> {
  return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
}

function insideBox(row: TafForecast, box: BoundingBox): boolean {
  return (
    typeof row.lat === 'number' &&
    typeof row.lon === 'number' &&
    row.lat >= box.minLat &&
    row.lat <= box.maxLat &&
    row.lon >= box.minLon &&
    row.lon <= box.maxLon
  );
}

function fakeService(responses: FakeResponses) {
  const fns = {
    getStationInfo: vi.fn<(id: string) => Promise<AwcStationInfo | null>>(() => answer(responses.stationInfo)),
    getTafByStation: vi.fn<(id: string) => Promise<TafForecast | null>>(() => answer(responses.tafByStation)),
    getTafsInBoundingBox: vi.fn((box: BoundingBox) =>
      responses.tafWorld instanceof Error
        ? Promise.reject(responses.tafWorld)
        : Promise.resolve(responses.tafWorld.filter(row => insideBox(row, box)))
    ),
    getMetarByStation: vi.fn<(id: string) => Promise<MetarObservation | null>>(() => answer(responses.metar)),
    getMetarsInBoundingBox: vi.fn(),
    getPirepsInBoundingBox: vi.fn(),
    getSigmets: vi.fn(),
    getGAirmets: vi.fn()
  };
  return { fns, service: fns as unknown as AviationWeatherService };
}

function totalCalls(fns: Record<string, { mock: { calls: unknown[] } }>): number {
  return Object.values(fns).reduce((sum, fn) => sum + fn.mock.calls.length, 0);
}

/** A store that counts every property read, so "never touched" is proved, not assumed (G180). */
function countingStore() {
  const reads = { count: 0 };
  const store = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop !== 'then') reads.count += 1;
        return () => {
          throw new Error('the location store must not be used here');
        };
      }
    }
  ) as unknown as LocationStore;
  return { store, reads };
}

function fakeGeocoder(result: { latitude: number; longitude: number; display_name: string }) {
  const geocode = vi.fn<(query: string, limit?: number) => Promise<unknown[]>>(() =>
    Promise.resolve([{ ...result, country_code: 'FR' }])
  );
  return { geocode, geocoder: { geocode } as unknown as GeocodingService };
}

const FORBIDDEN = ['undefined', 'NaN', 'Invalid Date'];

async function render(
  args: unknown,
  service: AviationWeatherService,
  geocoder: GeocodingService = fakeGeocoder({ latitude: 0, longitude: 0, display_name: 'unused' }).geocoder
) {
  const { store } = countingStore();
  const result = await handleGetAviationWeather(args, service, store, geocoder, clock);
  const text = result.content[0].text;
  for (const token of FORBIDDEN) {
    expect(text).not.toContain(token);
  }
  return { result, text };
}

/** One `## ` section, up to the next `## ` heading or the footer rule. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + 1);
  const ends = [rest.indexOf('\n## ', 1), rest.indexOf('\n---\n')].filter(i => i > 0);
  return (ends.length > 0 ? rest.slice(0, Math.min(...ends)) : rest).replace(/\n+$/, '');
}

function decodedBullets(text: string): string[] {
  const tafSection = section(text, '## TAF');
  const after = tafSection.split('**Decoded (aviation units):**')[1] ?? '';
  return after.split('\n').filter(line => line.startsWith('- '));
}

beforeEach(() => {
  clearCityGeocodeCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Station requests
// ---------------------------------------------------------------------------

describe('get_aviation_weather — a station', () => {
  it('renders the station header, its own TAF verbatim, the decoded groups and its METAR', async () => {
    const { fns, service } = fakeService({
      stationInfo: KJFK_INFO,
      tafByStation: KJFK_TAF,
      tafWorld: [],
      metar: metar('KJFK')
    });
    const { result, text } = await render({ station: 'KJFK' }, service);

    expect('isError' in result).toBe(false);
    expect(text.startsWith('# Aviation Weather — New York/JF Kennedy Intl (KJFK)\n\n## TAF — New York/JF Kennedy Intl (KJFK)\n\n')).toBe(true);
    expect(fns.getStationInfo).toHaveBeenCalledWith('KJFK');
    expect(fns.getTafByStation).toHaveBeenCalledWith('KJFK');
    expect(fns.getTafsInBoundingBox).not.toHaveBeenCalled();
    expect(fns.getMetarByStation).toHaveBeenCalledWith('KJFK');

    const tafSection = section(text, '## TAF');
    expect(tafSection).toContain('**Issued:** 2026-11-28 17:20Z\n**Valid:** 2026-11-28 18:00Z to 2026-11-30 00:00Z\n');
    expect(tafSection).toContain('\n```\n' + KJFK_RAW + '\n```\n');
    expect(tafSection).not.toContain('Nearest TAF airport');
    expect(decodedBullets(text)).toEqual([
      '- 2026-11-28 18:00Z to 2026-11-29 00:00Z, Initial: wind 270° at 18 kt, gusting 26 kt; visibility more than 6 SM; ceiling 3,500 ft (BKN)',
      '- 2026-11-29 00:00Z to 12:00Z, FM (from): wind variable at 5 kt; visibility 1.5 SM; vertical visibility 200 ft; weather -RA BR',
      '- 2026-11-29 02:00Z to 06:00Z, TEMPO (temporary), 40% probability: wind calm; visibility 0.75 SM; ceiling 25,000 ft (FL250, OVC); weather +TSRA'
    ]);

    expect(section(text, '## Latest METAR — KJFK')).toBe(
      '## Latest METAR — KJFK\n\n```\nMETAR KJFK 281751Z 27015G24KT 10SM BKN040 08/M02 A2998 RMK AO2 SLP153\n```'
    );
  });

  it('renders one decoded bullet per forecast group', async () => {
    const { service } = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(decodedBullets(text)).toHaveLength(KJFK_GROUPS.length);
  });

  it('pins the footer lines whole (G65)', async () => {
    const { service } = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(AVIATION_SOURCE_LINE).toBe('*Data source: NOAA Aviation Weather Center (aviationweather.gov)*');
    expect(AVIATION_UNITS_LINE).toBe(
      "*Times are UTC (Z). Wind is in knots, visibility in statute miles and heights in feet, whatever this server's unit setting.*"
    );
    expect(AVIATION_BRIEFING_DISCLAIMER).toBe(
      '*This is not an official flight briefing. For flight planning, get a briefing from an official source: Flight Service (1-800-WX-BRIEF, 1800wxbrief.com) in the United States, or your national aeronautical briefing service.*'
    );
    expect(text.endsWith(`\n\n---\n\n${AVIATION_SOURCE_LINE}\n\n${AVIATION_UNITS_LINE}\n\n${AVIATION_BRIEFING_DISCLAIMER}`)).toBe(true);
  });

  it('upper-cases a lower-case station before any request', async () => {
    const { fns, service } = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
    const { text } = await render({ station: ' kjfk ' }, service);
    expect(fns.getStationInfo).toHaveBeenCalledWith('KJFK');
    expect(text).toContain('# Aviation Weather — New York/JF Kennedy Intl (KJFK)');
  });

  it('rejects a malformed station with zero service, geocoder and store use (G180)', async () => {
    const { fns, service } = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
    const { geocode, geocoder } = fakeGeocoder({ latitude: 1, longitude: 2, display_name: 'x' });
    const { store, reads } = countingStore();
    await expect(handleGetAviationWeather({ station: 'KJ-K' }, service, store, geocoder, clock)).rejects.toThrow(
      /^Invalid station: "KJ-K"\. Must be a four-character ICAO airport identifier, for example KJFK or EGLL\.$/
    );
    expect(totalCalls(fns)).toBe(0);
    expect(geocode).not.toHaveBeenCalled();
    expect(reads.count).toBe(0);
  });

  it('names an unknown station in an InvalidLocationError', async () => {
    const { fns, service } = fakeService({ stationInfo: null, tafByStation: null, tafWorld: [], metar: null });
    const promise = render({ station: 'KZZQ' }, service);
    await expect(promise).rejects.toBeInstanceOf(InvalidLocationError);
    await expect(promise).rejects.toThrow(
      /^Station "KZZQ" was not found at the Aviation Weather Center\. Check the four-character ICAO identifier, for example KJFK or EGLL\.$/
    );
    expect(fns.getTafByStation).not.toHaveBeenCalled();
  });

  it('refuses a station record with no usable position', async () => {
    const { service } = fakeService({
      stationInfo: { ...KJFK_INFO, lat: null },
      tafByStation: KJFK_TAF,
      tafWorld: [],
      metar: null
    });
    await expect(render({ station: 'KJFK' }, service)).rejects.toThrow(
      /^Station "KJFK" was found at the Aviation Weather Center, but its record has no usable position\.$/
    );
  });

  it('skips the ids request for a station whose siteType lacks TAF and names the nearest TAF airport', async () => {
    const kiad = taf('KIAD', 38.94, -77.46, { name: 'Washington/Dulles Intl' });
    const { fns, service } = fakeService({
      stationInfo: { icaoId: 'KGAI', site: 'Gaithersburg/Montgomery Co', lat: 39.17, lon: -77.17, siteType: ['METAR'] },
      tafByStation: new Error('the ids request must not be made'),
      tafWorld: [kiad],
      metar: metar('KIAD')
    });
    const { text } = await render({ station: 'KGAI' }, service);

    expect(fns.getTafByStation).not.toHaveBeenCalled();
    expect(fns.getMetarByStation).toHaveBeenCalledWith('KIAD');
    const tafSection = section(text, '## TAF');
    expect(tafSection.startsWith('## TAF — Washington/Dulles Intl (KIAD)\n\n')).toBe(true);
    expect(tafSection).toContain(
      '\n*No current TAF is published for KGAI. The nearest TAF airport is KIAD, 19 nm SW of KGAI.*\n'
    );
    expect(text).toContain('# Aviation Weather — Gaithersburg/Montgomery Co (KGAI)');
    expect(text).toContain('## Latest METAR — KIAD');
  });

  it('searches when the station has no TAF, and says so when none is near', async () => {
    const { fns, service } = fakeService({
      stationInfo: { icaoId: 'PAXX', site: 'Remote Strip', lat: 60, lon: -150, siteType: null },
      tafByStation: null,
      tafWorld: [],
      metar: null
    });
    const { text } = await render({ station: 'PAXX' }, service);
    expect(fns.getTafByStation).toHaveBeenCalledTimes(1);
    expect(fns.getTafsInBoundingBox).toHaveBeenCalledTimes(3);
    expect(section(text, '## TAF')).toBe(
      `## TAF\n\nNo current TAF is published for PAXX. ${NO_TAF_NEAR_SENTENCE}`
    );
    expect(fns.getMetarByStation).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The station/location conflict
// ---------------------------------------------------------------------------

describe('get_aviation_weather — station beside a location', () => {
  const CONFLICT = /^Provide either station or a location \(latitude and longitude, location_name, or city_name\), not both\.$/;

  const rows: Array<[string, Record<string, unknown>]> = [
    ['latitude', { latitude: 40 }],
    ['longitude', { longitude: -73 }],
    ['location_name', { location_name: 'home' }],
    ['city_name', { city_name: 'Paris' }],
    ['latitude 0', { latitude: 0 }],
    ['latitude and longitude', { latitude: 40.6, longitude: -73.7 }]
  ];

  for (const [label, extra] of rows) {
    it(`refuses station plus ${label} with zero calls`, async () => {
      const { fns, service } = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
      const { geocode, geocoder } = fakeGeocoder({ latitude: 1, longitude: 2, display_name: 'x' });
      const { store, reads } = countingStore();
      await expect(
        handleGetAviationWeather({ station: 'KJFK', ...extra }, service, store, geocoder, clock)
      ).rejects.toThrow(CONFLICT);
      expect(totalCalls(fns)).toBe(0);
      expect(geocode).not.toHaveBeenCalled();
      expect(reads.count).toBe(0);
    });
  }

  it('does not treat an empty city_name, a null or an undefined field as supplied', async () => {
    const { service } = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
    const { text } = await render(
      { station: 'KJFK', city_name: '', location_name: null, latitude: undefined },
      service
    );
    expect(text).toContain('# Aviation Weather — New York/JF Kennedy Intl (KJFK)');
  });
});

// ---------------------------------------------------------------------------
// Point requests: the tiered search
// ---------------------------------------------------------------------------

describe('get_aviation_weather — a point', () => {
  const POINT = { latitude: 40, longitude: -100 };

  it('stops at the first tier when an airport is within it (one box request)', async () => {
    const { fns, service } = fakeService({
      stationInfo: new Error('station info must not be requested'),
      tafByStation: new Error('the ids request must not be made'),
      tafWorld: [taf('KNEA', 40.2, -100.1, { name: 'Near Field' })],
      metar: metar('KNEA')
    });
    const { text } = await render(POINT, service);
    expect(fns.getTafsInBoundingBox).toHaveBeenCalledTimes(1);
    expect(fns.getStationInfo).not.toHaveBeenCalled();
    expect(fns.getTafByStation).not.toHaveBeenCalled();
    expect(text.startsWith('# Aviation Weather\n\n## TAF — Near Field (KNEA)\n\n*Nearest TAF airport to this point: KNEA, 13 nm NNW of this point.*\n\n')).toBe(true);
  });

  it('widens to the second tier (two box requests)', async () => {
    const { fns, service } = fakeService({
      stationInfo: null,
      tafByStation: null,
      tafWorld: [taf('KMID', 41.35, -100, { name: 'Middle Field' })],
      metar: null
    });
    const { text } = await render(POINT, service);
    expect(fns.getTafsInBoundingBox).toHaveBeenCalledTimes(2);
    expect(section(text, '## TAF')).toContain(
      '\n*Nearest TAF airport to this point: KMID, 81 nm N of this point. It is more than 54 nm (100 km) away, so its forecast may not describe conditions at this point.*\n'
    );
  });

  it('widens to the third tier (three box requests)', async () => {
    const { fns, service } = fakeService({
      stationInfo: null,
      tafByStation: null,
      tafWorld: [taf('KFAR', 42.16, -100, { name: 'Far Field' })],
      metar: null
    });
    const { text } = await render(POINT, service);
    expect(fns.getTafsInBoundingBox).toHaveBeenCalledTimes(3);
    expect(section(text, '## TAF')).toContain('*Nearest TAF airport to this point: KFAR, 130 nm N of this point. It is more than');
  });

  it('says no TAF airport is near, as a statement about distance, after three box requests', async () => {
    const { fns, service } = fakeService({ stationInfo: null, tafByStation: null, tafWorld: [], metar: null });
    const { text } = await render(POINT, service);
    expect(fns.getTafsInBoundingBox).toHaveBeenCalledTimes(3);
    expect(NO_TAF_NEAR_SENTENCE).toBe(
      'No TAF-issuing airport within 135 nm (250 km) of this point. That is a statement about distance, not about the weather.'
    );
    expect(section(text, '## TAF')).toBe(`## TAF\n\n${NO_TAF_NEAR_SENTENCE}`);
    expect(text).not.toContain('## Latest METAR');
    expect(fns.getMetarByStation).not.toHaveBeenCalled();
  });

  it('picks a nearer airport just outside the first box over a farther one in its corner (codex-R2b)', async () => {
    const { fns, service } = fakeService({
      stationInfo: null,
      tafByStation: null,
      tafWorld: [
        taf('KCOR', 40.48, -100.64, { name: 'Corner Field' }),
        taf('KEDG', 40.6, -100, { name: 'Edge Field' })
      ],
      metar: null
    });
    const { text } = await render(POINT, service);
    expect(fns.getTafsInBoundingBox).toHaveBeenCalledTimes(2);
    expect(text).toContain('## TAF — Edge Field (KEDG)');
    expect(text).toContain('*Nearest TAF airport to this point: KEDG, 36 nm N of this point.*');
    expect(text).not.toContain('KCOR');
  });

  it('queries both slices near the antimeridian and names the far-side airport at tier 2.0 (codex-R2c)', async () => {
    const { fns, service } = fakeService({
      stationInfo: null,
      tafByStation: null,
      tafWorld: [taf('NFFX', -17.0, -179.5, { name: 'Far Side' })],
      metar: null
    });
    const { text } = await render({ latitude: -17.0, longitude: 179.9 }, service);

    // Two slices per tier; the airport is outside tier 0.5's east slice and inside tier 2.0's.
    expect(fns.getTafsInBoundingBox).toHaveBeenCalledTimes(4);
    const boxes = fns.getTafsInBoundingBox.mock.calls.map(call => call[0]);
    expect(boxes.map(b => [b.minLon < 0 ? 'west' : 'east', b.maxLat - b.minLat])).toEqual([
      ['east', 1],
      ['west', 1],
      ['east', 4],
      ['west', 4]
    ]);
    expect(text).toContain('## TAF — Far Side (NFFX)');
    expect(text).toContain('*Nearest TAF airport to this point: NFFX, 34 nm E of this point.*');
    expect(text).not.toContain(NO_TAF_NEAR_SENTENCE);
  });

  it('prepends the resolved place for a geocoded city_name', async () => {
    const { service } = fakeService({
      stationInfo: null,
      tafByStation: null,
      tafWorld: [taf('LFPG', 49.0097, 2.5479, { name: 'Paris Charles de Gaulle' })],
      metar: null
    });
    const { geocode, geocoder } = fakeGeocoder({ latitude: 48.8566, longitude: 2.3522, display_name: 'Paris, France' });
    const { text } = await render({ city_name: 'Paris' }, service, geocoder);
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(text.startsWith('**Location:** Paris, France (48.8566, 2.3522)\n\n# Aviation Weather\n\n## TAF — Paris Charles de Gaulle (LFPG)')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Failures (TAF is a contract; METAR is garnish)
// ---------------------------------------------------------------------------

describe('get_aviation_weather — failures', () => {
  const UNAVAILABLE = () => new ServiceUnavailableError('AviationWeather', 'Request to the Aviation Weather Center timed out.');

  it('renders a failed station TAF request as a failure, never as none-near, and searches nothing (G115)', async () => {
    const { fns, service } = fakeService({
      stationInfo: KJFK_INFO,
      tafByStation: UNAVAILABLE(),
      tafWorld: [taf('KLGA', 40.77, -73.87, {})],
      metar: metar('KLGA')
    });
    const { result, text } = await render({ station: 'KJFK' }, service);

    expect(section(text, '## TAF')).toBe('## TAF\n\nTAF could not be retrieved (AviationWeather API is currently unavailable).');
    expect(text).not.toContain(NO_TAF_NEAR_SENTENCE);
    expect(fns.getTafsInBoundingBox).not.toHaveBeenCalled();
    expect(fns.getMetarByStation).not.toHaveBeenCalled();
    expect(text).not.toContain('## Latest METAR');
    expect('isError' in result).toBe(false);
  });

  it('renders a failed box search as a failure, never as none-near', async () => {
    const { fns, service } = fakeService({
      stationInfo: null,
      tafByStation: null,
      tafWorld: UNAVAILABLE(),
      metar: null
    });
    const { text } = await render({ latitude: 40, longitude: -100 }, service);
    expect(fns.getTafsInBoundingBox).toHaveBeenCalledTimes(1);
    expect(section(text, '## TAF')).toBe('## TAF\n\nTAF could not be retrieved (AviationWeather API is currently unavailable).');
    expect(text).not.toContain(NO_TAF_NEAR_SENTENCE);
    expect(fns.getMetarByStation).not.toHaveBeenCalled();
  });

  it('notes a station with no current METAR', async () => {
    const { service } = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(section(text, '## Latest METAR — KJFK')).toBe('## Latest METAR — KJFK\n\nNo current METAR for KJFK.');
  });

  it('notes a failed METAR request in one line, and the TAF still renders', async () => {
    const { service } = fakeService({
      stationInfo: KJFK_INFO,
      tafByStation: KJFK_TAF,
      tafWorld: [],
      metar: UNAVAILABLE()
    });
    const { result, text } = await render({ station: 'KJFK' }, service);
    expect(section(text, '## Latest METAR — KJFK')).toBe('## Latest METAR — KJFK\n\nMETAR for KJFK could not be retrieved.');
    expect(section(text, '## TAF')).toContain(KJFK_RAW);
    expect('isError' in result).toBe(false);
  });

  it('logs a failure without the station identifier', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const info = vi.spyOn(logger, 'info');
    const { service } = fakeService({
      stationInfo: KJFK_INFO,
      tafByStation: UNAVAILABLE(),
      tafWorld: [],
      metar: null
    });
    await render({ station: 'KJFK' }, service);
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify([...warn.mock.calls, ...info.mock.calls])).not.toContain('KJFK');
  });
});

// ---------------------------------------------------------------------------
// Raw text fences (GD8, R6)
// ---------------------------------------------------------------------------

describe('fenceRawText', () => {
  it('uses a three-backtick fence on its own lines for text with no backtick', () => {
    expect(fenceRawText('TAF KJFK 281720Z\n  FM290000 VRB05KT')).toBe('```\nTAF KJFK 281720Z\n  FM290000 VRB05KT\n```');
  });

  it('uses a fence one longer than the longest backtick run', () => {
    expect(fenceRawText('a ``` b')).toBe('````\na ``` b\n````');
    expect(fenceRawText('x `y` ````z')).toBe('`````\nx `y` ````z\n`````');
  });

  it('keeps a single backtick run at the three-backtick floor', () => {
    expect(fenceRawText('a ` b')).toBe('```\na ` b\n```');
  });

  it('renders a raw TAF holding three backticks inside a four-backtick fence, byte for byte', async () => {
    const raw = 'TAF KJFK 281720Z 2818/2924 27018KT P6SM\n RMK ```odd``` *_[x]_* -RA +TSRA 1.5';
    const { service } = fakeService({
      stationInfo: KJFK_INFO,
      tafByStation: { ...KJFK_TAF, rawTAF: raw },
      tafWorld: [],
      metar: null
    });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(section(text, '## TAF')).toContain('\n````\n' + raw + '\n````\n');
  });
});

// ---------------------------------------------------------------------------
// Units, time zone, and the decode cap
// ---------------------------------------------------------------------------

describe('get_aviation_weather — units and time', () => {
  it('ignores a units argument: the reply is the same text (one claim, not a matrix — G52)', async () => {
    const plain = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: metar('KJFK') });
    const metric = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: metar('KJFK') });
    const a = await render({ station: 'KJFK' }, plain.service);
    const b = await render({ station: 'KJFK', units: 'metric' }, metric.service);
    expect(b.text).toBe(a.text);
  });

  describe('under TZ=America/New_York (G162)', () => {
    let originalTz: string | undefined;

    beforeEach(() => {
      originalTz = process.env.TZ;
      process.env.TZ = 'America/New_York';
    });

    afterEach(() => {
      if (originalTz === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = originalTz;
      }
    });

    it('prints every time in Zulu, matching the UTC instant', async () => {
      // Sentinel: the zone switch took effect, so this row is not vacuous.
      expect(new Date('2024-03-05').getDate()).toBe(4);
      const { service } = fakeService({ stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
      const { text } = await render({ station: 'KJFK' }, service);
      expect(text).toContain('**Issued:** 2026-11-28 17:20Z');
      expect(text).toContain('**Valid:** 2026-11-28 18:00Z to 2026-11-30 00:00Z');
      expect(text).toContain('- 2026-11-28 18:00Z to 2026-11-29 00:00Z, Initial:');
      const times = text.match(/\d{2}:\d{2}[^\d]?/g) ?? [];
      expect(times.length).toBeGreaterThan(0);
      for (const time of times) {
        expect(time.endsWith('Z')).toBe(true);
      }
    });
  });

  it('caps the decoded groups at 40 with a caveat and one securityEvent warn', async () => {
    const warn: MockInstance<typeof logger.warn> = vi.spyOn(logger, 'warn');
    const many = Array.from({ length: 41 }, () => group({ wspd: 10, wdir: 180 }));
    const { service } = fakeService({
      stationInfo: KJFK_INFO,
      tafByStation: { ...KJFK_TAF, fcsts: many },
      tafWorld: [],
      metar: null
    });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(decodedBullets(text)).toHaveLength(40);
    expect(section(text, '## TAF')).toContain(
      '\n*Only the first 40 forecast groups are decoded. The raw TAF above is complete.*'
    );
    const capWarns = warn.mock.calls.filter(call => call[0] === 'TAF forecast groups exceed the decode cap');
    expect(capWarns).toEqual([['TAF forecast groups exceed the decode cap', { groups: 41, maxGroups: 40, securityEvent: true }]]);
  });

  it('discloses forecast groups dropped for an unusable time window', async () => {
    const { service } = fakeService({
      stationInfo: KJFK_INFO,
      tafByStation: { ...KJFK_TAF, fcsts: [KJFK_GROUPS[0], group({ timeFrom: null })] },
      tafWorld: [],
      metar: null
    });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(decodedBullets(text)).toHaveLength(1);
    expect(section(text, '## TAF')).toContain(
      '\n*1 forecast group without a usable time window is not decoded. The raw TAF above is complete.*'
    );
  });
});
