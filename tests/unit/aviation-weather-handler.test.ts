import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

// The texts here name the saved-location tools, which the default tool list does not have.
vi.hoisted(() => { process.env.ENABLED_TOOLS = 'full'; });

import {
  handleGetAviationWeather,
  AVIATION_BRIEFING_DISCLAIMER,
  AVIATION_SOURCE_LINE,
  AVIATION_UNITS_LINE,
  NO_TAF_NEAR_SENTENCE
} from '../../src/handlers/aviationWeatherHandler.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type {
  AwcCoordinate,
  AwcStationInfo,
  BoundingBox,
  GAirmetAdvisory,
  MetarObservation,
  PilotReport,
  SigmetAdvisory,
  TafForecast,
  TafForecastGroup
} from '../../src/types/aviationWeather.js';
import { InvalidLocationError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { logger } from '../../src/utils/logger.js';
import { gairmetFailedHourLine } from '../../src/handlers/aviationWeatherHandler.js';
import { ApiError, REMOTE_INTERNAL_ERROR_MESSAGE } from '../../src/errors/ApiError.js';
import { EMPTY_FEED_RESPONSE } from '../../src/services/aviationWeather.js';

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
// Hazard and PIREP fixtures. NOW is 18:00Z, so on the cycle based 15:00Z the G-AIRMET pulls are
// fore 0 → 15:00Z, fore 3 → 18:00Z (the current snapshot) and fore 6 → 21:00Z.
// ---------------------------------------------------------------------------

/** A closed square ring around a point, `half` degrees each way. */
function square(lat: number, lon: number, half: number): AwcCoordinate[] {
  return [
    { lat: lat - half, lon: lon - half },
    { lat: lat - half, lon: lon + half },
    { lat: lat + half, lon: lon + half },
    { lat: lat + half, lon: lon - half },
    { lat: lat - half, lon: lon - half }
  ];
}

/** The same square with string coordinates, as `gairmet` sends them. */
function stringSquare(lat: number, lon: number, half: number): AwcCoordinate[] {
  return square(lat, lon, half).map(v => ({ lat: String(v.lat), lon: String(v.lon) }));
}

const SIGMET_RAW = 'WSUS31 KKCI 281555\nSIGE\nCONVECTIVE SIGMET 8E\nVALID UNTIL 2000Z\nNY NJ\nFROM 20SE ALB-30SE JFK';

function sigmet(overrides: Partial<SigmetAdvisory>): SigmetAdvisory {
  return {
    icaoId: 'KKCI',
    firId: 'KZNY',
    firName: 'KZNY NEW YORK',
    seriesId: 'ROMEO 8',
    sigmetType: 'FCST',
    hazard: 'TURB',
    qualifier: 'SEV',
    base: 18000,
    top: 39000,
    validTimeFrom: epoch('2026-11-28T16:00:00Z'),
    validTimeTo: epoch('2026-11-28T20:00:00Z'),
    geom: 'AREA',
    coords: square(40.6, -73.8, 1),
    rawSigmet: SIGMET_RAW,
    ...overrides
  };
}

/** A current SIGMET over the western Pacific: it contains none of the test points. */
const FAR_SIGMET = sigmet({ icaoId: 'RJTD', firName: 'RJJJ FUKUOKA', seriesId: 'W3', hazard: 'TS', coords: square(30, 140, 2) });

const BASE_CYCLE = '2026-11-28T15:00:00Z';

function gairmet(forecastHour: number, overrides: Partial<GAirmetAdvisory>, cycle = BASE_CYCLE): GAirmetAdvisory {
  const validTime = new Date(Date.parse(cycle) + forecastHour * 3_600_000).toISOString().replace('.000Z', 'Z');
  return {
    tag: '1W',
    product: 'SIERRA',
    hazard: 'IFR',
    forecastHour,
    validTime,
    geometryType: 'AREA',
    status: 'NRML',
    due_to: 'CIG BLW 010/VIS BLW 3SM BR',
    base: 'SFC',
    top: '120',
    coords: stringSquare(31, -97, 1),
    ...overrides
  };
}

/** One G-AIRMET per pull, each over Texas, each in its own snapshot (G167: distinct rows per `fore`). */
const QUIET_GAIRMETS: GAirmetAnswers = {
  0: [gairmet(0, {})],
  3: [gairmet(3, {})],
  6: [gairmet(6, {})]
};

type GAirmetAnswers = Record<0 | 3 | 6, Answer<GAirmetAdvisory[]>>;

/** Hazard and PIREP answers with nothing at any test point; a hazard test overrides what it tests. */
const QUIET_HAZARDS: Pick<FakeResponses, 'sigmets' | 'gairmets' | 'pirepWorld'> = {
  sigmets: [FAR_SIGMET],
  gairmets: QUIET_GAIRMETS,
  pirepWorld: []
};

// ---------------------------------------------------------------------------
// Fakes. Every response is passed explicitly — no defaults (G95).
// ---------------------------------------------------------------------------

interface FakeResponses {
  stationInfo: Answer<AwcStationInfo | null>;
  tafByStation: Answer<TafForecast | null>;
  /** Every TAF airport in the world; a box request answers with the ones inside it. */
  tafWorld: Answer<TafForecast[]>;
  metar: Answer<MetarObservation | null>;
  sigmets: Answer<SigmetAdvisory[]>;
  /** Answered by the `fore` argument (G167). */
  gairmets: GAirmetAnswers;
  /** Every pilot report in the world; a box request answers with the ones inside it. */
  pirepWorld: Answer<PilotReport[]>;
}

function answer<T>(value: Answer<T>): Promise<T> {
  return value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
}

function insideBox(row: { lat?: number | null; lon?: number | null }, box: BoundingBox): boolean {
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
    getMetarByStation: vi.fn<(id: string) => Promise<MetarObservation | null>>(id =>
      // As the real service: only the row of the asked station.
      answer(responses.metar).then(row => (row?.icaoId === id ? row : null))),
    getMetarsInBoundingBox: vi.fn(),
    getPirepsInBoundingBox: vi.fn<(box: BoundingBox, ageHours: number) => Promise<PilotReport[]>>(box =>
      responses.pirepWorld instanceof Error
        ? Promise.reject(responses.pirepWorld)
        : Promise.resolve(responses.pirepWorld.filter(row => insideBox(row, box)))
    ),
    getSigmets: vi.fn<() => Promise<SigmetAdvisory[]>>(() => answer(responses.sigmets)),
    getGAirmets: vi.fn<(fore: 0 | 3 | 6) => Promise<GAirmetAdvisory[]>>(fore => answer(responses.gairmets[fore]))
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
      stationInfo: KJFK_INFO,
      tafByStation: KJFK_TAF,
      tafWorld: [],
      metar: metar('KJFK')
    });
    const { result, text } = await render({ station: 'KJFK' }, service);

    expect('isError' in result).toBe(false);
    expect(text.startsWith('# Aviation Weather — New York/JF Kennedy Intl (KJFK)\n\n## Hazards at this point\n\n')).toBe(true);
    expect(section(text, '## TAF').startsWith('## TAF — New York/JF Kennedy Intl (KJFK)\n\n')).toBe(true);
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

  it('renders no ceiling clause for a group whose clouds array is empty, and "no ceiling" only for a stated one', async () => {
    // Live shapes (T13 D2): EGLL `PROB40 2903/2908 2000 BR MIFG` and ENSB
    // `TEMPO 2905/2915 25015G25KT` arrive with `clouds: []`; NSC arrives as an entry.
    const tafWithEmpty = taf('KJFK', 40.6392, -73.7639, {
      name: 'New York/JF Kennedy Intl',
      rawTAF: 'TAF KJFK 281720Z 2818/2924 18010KT PROB40 2903/2908 BR MIFG',
      fcsts: [
        group({ fcstChange: 'TEMPO', wdir: 250, wspd: 15, wgst: 25, clouds: [] }),
        group({ fcstChange: 'PROB', probability: 40, visib: 1.24, wxString: 'BR MIFG', clouds: [] }),
        group({ fcstChange: 'BECMG', wdir: 250, wspd: 10, clouds: [{ cover: 'NSC' }] })
      ]
    });
    const { service } = fakeService({ ...QUIET_HAZARDS,
      stationInfo: KJFK_INFO,
      tafByStation: tafWithEmpty,
      tafWorld: [],
      metar: metar('KJFK')
    });
    const { text } = await render({ station: 'KJFK' }, service);
    const bullets = decodedBullets(text);
    expect(bullets).toHaveLength(3);
    expect(bullets[0]).not.toContain('ceiling');
    expect(bullets[0]).toMatch(/: wind 250° at 15 kt, gusting 25 kt$/);
    expect(bullets[1]).not.toContain('ceiling');
    expect(bullets[1]).toMatch(/: visibility 1\.24 SM; weather BR MIFG$/);
    expect(bullets[2]).toContain('; no ceiling');
  });

  it.each([
    [119, ''],
    [120, ' (2 hours ago)'],
    [342, ' (5.7 hours ago)'],
    [Number.NaN, '']
  ])('a METAR %s minutes old: the heading ends "%s"', async (minutes, suffix) => {
    const { service } = fakeService({ ...QUIET_HAZARDS,
      stationInfo: KJFK_INFO,
      tafByStation: taf('KJFK', 40.6392, -73.7639, {}),
      tafWorld: [],
      metar: { ...metar('KJFK'), obsTime: NOW.getTime() / 1000 - minutes * 60 }
    });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(section(text, '## Latest METAR')).toBe(
      `## Latest METAR — KJFK${suffix}\n\n\`\`\`\n${metar('KJFK').rawOb}\n\`\`\``
    );
  });

  it('judges the age of the METAR after the last wait', async () => {
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
      stationInfo: KJFK_INFO,
      tafByStation: KJFK_TAF,
      tafWorld: [],
      metar: { ...metar('KJFK'), obsTime: NOW.getTime() / 1000 - 7199 }
    });
    let time = NOW.getTime();
    fns.getPirepsInBoundingBox.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      time += 1000;
      return [];
    });
    const { geocoder } = fakeGeocoder({ latitude: 0, longitude: 0, display_name: 'unused' });
    const result = await handleGetAviationWeather({ station: 'KJFK' }, service, countingStore().store, geocoder, () => new Date(time));
    expect(result.content[0].text).toContain('\n## Latest METAR — KJFK (2 hours ago)\n');
  });

  it.each(['BKN', 'OVC', 'OVX'])('never says "no ceiling" for a %s layer without a height', async cover => {
    const { service } = fakeService({ ...QUIET_HAZARDS,
      stationInfo: KJFK_INFO,
      tafByStation: taf('KJFK', 40.6392, -73.7639, {
        fcsts: [
          group({ wdir: 250, wspd: 15, clouds: [{ cover, base: null }] }),
          group({ wdir: 250, wspd: 15, clouds: [{ cover, base: null }, { cover: 'OVC', base: 3000 }] }),
          group({ wdir: 250, wspd: 15, clouds: [{ cover: 'OVC', base: 3000 }, { cover, base: null }] }),
          group({ wdir: 250, wspd: 15, clouds: [{ cover: 'SCT', base: null }, { cover: 'OVC', base: 3000 }] }),
          group({ wdir: 250, wspd: 15, vertVis: 200, clouds: [{ cover, base: null }, { cover: 'OVC', base: 3000 }] })
        ]
      }),
      tafWorld: [],
      metar: metar('KJFK')
    });
    const bullets = decodedBullets((await render({ station: 'KJFK' }, service)).text);
    expect(bullets[0]).toMatch(/; ceiling height not stated$/);
    const orLower = /; ceiling 3,000 ft \(OVC\), or lower: another layer has no height stated$/;
    expect(bullets[1]).toMatch(orLower);
    expect(bullets[2]).toMatch(orLower);
    expect(bullets[3]).toMatch(/; ceiling 3,000 ft \(OVC\)$/);
    expect(bullets[4]).toMatch(/; vertical visibility 200 ft$/);
  });

  it('states a PROB group\'s number once: PROB40 (40% probability) (claude-MINOR-1)', async () => {
    const probTaf = taf('KJFK', 40.6392, -73.7639, {
      name: 'New York/JF Kennedy Intl',
      rawTAF: 'TAF KJFK 281720Z 2818/2924 18010KT PROB40 2903/2908 BR MIFG',
      fcsts: [group({ fcstChange: 'PROB', probability: 40, visib: 1.24, wxString: 'BR MIFG', clouds: [] })]
    });
    const { service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: probTaf, tafWorld: [], metar: null });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(decodedBullets(text)).toEqual([
      '- 2026-11-28 18:00Z to 2026-11-29 00:00Z, PROB40 (40% probability): visibility 1.24 SM; weather BR MIFG'
    ]);
  });

  it('renders no weather clause for a wxString token absent from the raw TAF (NZSP "GRID" read as GR)', async () => {
    const nzsp = taf('NZSP', -90, 0, {
      name: 'Amundsen-Scott',
      rawTAF: 'TAF NZSP 281720Z 2818/2924 18010KT 9999 QNH2882INS ALL WINDS GRID',
      fcsts: [group({ wdir: 180, wspd: 10, wxString: 'GR', clouds: [] })]
    });
    const { service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: nzsp, tafWorld: [], metar: null });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(decodedBullets(text).join('\n')).not.toContain('weather');
  });

  it('says less than 1 nm, with no bearing, for a TAF airport at the point and a PIREP at the point', async () => {
    const here = taf('KNEA', 41.0, -73.9, { name: 'Near Field' });
    const { service } = fakeService({ ...QUIET_HAZARDS, stationInfo: null, tafByStation: null, tafWorld: [here], metar: null });
    const { text } = await render({ latitude: 41.0, longitude: -73.9 }, service);
    expect(text).toContain('*Nearest TAF airport to this point: KNEA, less than 1 nm from this point.*');
    const atPoint = pirep({ lat: KJFK_INFO.lat as number, lon: KJFK_INFO.lon as number });
    const r = await render({ station: 'KJFK' }, kjfk({ pirepWorld: [atPoint] }).service);
    expect(section(r.text, '## Pilot reports (PIREPs)')).toContain('— less than 1 nm from this point, 24,000 ft');
  });

  it('renders one decoded bullet per forecast group', async () => {
    const { service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(decodedBullets(text)).toHaveLength(KJFK_GROUPS.length);
  });

  it('pins the footer lines whole (G65)', async () => {
    const { service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
    const { text } = await render({ station: ' kjfk ' }, service);
    expect(fns.getStationInfo).toHaveBeenCalledWith('KJFK');
    expect(text).toContain('# Aviation Weather — New York/JF Kennedy Intl (KJFK)');
  });

  it('rejects a malformed station with zero service, geocoder and store use (G180)', async () => {
    const { fns, service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS, stationInfo: null, tafByStation: null, tafWorld: [], metar: null });
    const promise = render({ station: 'KZZQ' }, service);
    await expect(promise).rejects.toBeInstanceOf(InvalidLocationError);
    await expect(promise).rejects.toThrow(
      /^Station "KZZQ" was not found at the Aviation Weather Center\. Check the four-character ICAO identifier, for example KJFK or EGLL\.$/
    );
    expect(fns.getTafByStation).not.toHaveBeenCalled();
  });

  it('refuses a station record with no usable position', async () => {
    const { service } = fakeService({ ...QUIET_HAZARDS,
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
      stationInfo: { icaoId: 'KGAI', site: 'Gaithersburg/Montgomery Co', lat: 39.17, lon: -77.17, siteType: ['METAR'] },
      tafByStation: new Error('the ids request must not be made'),
      tafWorld: [kiad],
      metar: metar('KIAD')
    });
    const { text } = await render({ station: 'KGAI' }, service);

    expect(fns.getTafByStation).not.toHaveBeenCalled();
    expect(fns.getMetarByStation.mock.calls).toEqual([['KGAI'], ['KIAD']]);
    const tafSection = section(text, '## TAF');
    expect(tafSection.startsWith('## TAF — Washington/Dulles Intl (KIAD)\n\n')).toBe(true);
    expect(tafSection).toContain(
      '\n*No current TAF is published for KGAI. The nearest TAF airport is KIAD, 19 nm SW of KGAI.*\n'
    );
    expect(text).toContain('# Aviation Weather — Gaithersburg/Montgomery Co (KGAI)');
    expect(text.match(/^## Latest METAR.*$/gm)).toEqual(['## Latest METAR — KIAD']);
  });

  it('searches when the station has no TAF, and says so when none is near', async () => {
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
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
    expect(fns.getMetarByStation.mock.calls).toEqual([['PAXX']]);
    expect(text).not.toContain('## Latest METAR');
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
      const { fns, service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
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
    const { service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
      stationInfo: new Error('station info must not be requested'),
      tafByStation: new Error('the ids request must not be made'),
      tafWorld: [taf('KNEA', 40.2, -100.1, { name: 'Near Field' })],
      metar: metar('KNEA')
    });
    const { text } = await render(POINT, service);
    expect(fns.getTafsInBoundingBox).toHaveBeenCalledTimes(1);
    expect(fns.getStationInfo).not.toHaveBeenCalled();
    expect(fns.getTafByStation).not.toHaveBeenCalled();
    expect(text.startsWith('# Aviation Weather\n\n## Hazards at this point\n\n')).toBe(true);
    expect(section(text, '## TAF').startsWith('## TAF — Near Field (KNEA)\n\n*Nearest TAF airport to this point: KNEA, 13 nm NNW of this point.*\n\n')).toBe(true);
  });

  it('widens to the second tier (two box requests)', async () => {
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS, stationInfo: null, tafByStation: null, tafWorld: [], metar: null });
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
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
    const { service } = fakeService({ ...QUIET_HAZARDS,
      stationInfo: null,
      tafByStation: null,
      tafWorld: [taf('LFPG', 49.0097, 2.5479, { name: 'Paris Charles de Gaulle' })],
      metar: null
    });
    const { geocode, geocoder } = fakeGeocoder({ latitude: 48.8566, longitude: 2.3522, display_name: 'Paris, France' });
    const { text } = await render({ city_name: 'Paris' }, service, geocoder);
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(text.startsWith('**Location:** Paris, France (48.8566, 2.3522)\n\n# Aviation Weather\n\n## Hazards at this point\n\n')).toBe(true);
    expect(section(text, '## TAF').startsWith('## TAF — Paris Charles de Gaulle (LFPG)')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Failures (TAF is a contract; METAR is garnish)
// ---------------------------------------------------------------------------

describe('get_aviation_weather — failures', () => {
  const UNAVAILABLE = () => new ServiceUnavailableError('AviationWeather', 'Request to the Aviation Weather Center timed out.');

  it('renders a failed station TAF request as a failure, never as none-near, and searches nothing (G115)', async () => {
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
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
    const { fns, service } = fakeService({ ...QUIET_HAZARDS,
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
    const { service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(section(text, '## Latest METAR — KJFK')).toBe('## Latest METAR — KJFK\n\nNo current METAR for KJFK.');
  });

  it('notes a failed METAR request in one line, and the TAF still renders', async () => {
    const { service } = fakeService({ ...QUIET_HAZARDS,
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
    const { service } = fakeService({ ...QUIET_HAZARDS,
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
  it('renders a raw TAF holding three backticks inside a four-backtick fence, byte for byte', async () => {
    const raw = 'TAF KJFK 281720Z 2818/2924 27018KT P6SM\n RMK ```odd``` *_[x]_* -RA +TSRA 1.5';
    const { service } = fakeService({ ...QUIET_HAZARDS,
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
    const plain = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: metar('KJFK') });
    const metric = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: metar('KJFK') });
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
      const { service } = fakeService({ ...QUIET_HAZARDS, stationInfo: KJFK_INFO, tafByStation: KJFK_TAF, tafWorld: [], metar: null });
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
    const { service } = fakeService({ ...QUIET_HAZARDS,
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
    const { service } = fakeService({ ...QUIET_HAZARDS,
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

// ---------------------------------------------------------------------------
// T9: hazards and PIREPs. Every row runs through the handler, the layer that selects (G45), and
// asserts inside its own parsed section or part (G96).
// ---------------------------------------------------------------------------

const UNAVAILABLE_LINE = 'AviationWeather API is currently unavailable';
const unavailable = () => new ServiceUnavailableError('AviationWeather', 'Request to the Aviation Weather Center timed out.');

const SIGMET_SOURCE =
  'The feed holds international SIGMETs as received by the US Aviation Weather Center, and not every flight information region sends them.';
const DOMAIN = 'G-AIRMETs cover the contiguous United States and its coastal waters only.';
const OUTSIDE = `${DOMAIN} This point is outside that area, so this tool has no AIRMET information for it. This is not an all-clear. This tool reads no AIRMET product for Alaska, Hawaii or any other region.`;
/** The none-line's tail for a point inside the domain box: conditional on coverage (claude-MAJOR-1). */
const IN_BOX_NONE = `${DOMAIN} If this point is outside that area, this tool has no AIRMET information for it; that is not an all-clear.`;
const CLOSING = 'These could not be tested against this point. This is not an all-clear for them.';
/** Where `oneVertexSigmet`'s one vertex (14, -90) lies from KJFK (claude-MAJOR-2). */
const MHTG_FROM_KJFK = '(nearest stated point 1,812 nm SSW of this point)';
const CYCLE_CHANGE =
  'The G-AIRMET feed is changing forecast cycles, so this part may be missing advisories. Areas not listed here may still apply. This is not an all-clear; ask again in a few minutes.';
const PIREP_NONE =
  "None reported within 100 nm in the last 3 hours. A PIREP is one aircraft's report, so none reported says nothing about conditions.";

/** The categorical sentences that only a tested, complete, non-empty feed may print. */
const SIGMET_CATEGORICAL = 'No SIGMET contains this point.';
const GAIRMET_CATEGORICAL = 'No G-AIRMET contains this point';

/** KJFK with its own TAF and METAR; the hazard and PIREP answers are overridden per row. */
function kjfk(overrides: Partial<FakeResponses>) {
  return fakeService({
    ...QUIET_HAZARDS,
    stationInfo: KJFK_INFO,
    tafByStation: KJFK_TAF,
    tafWorld: [],
    metar: metar('KJFK'),
    ...overrides
  });
}

/** A point request with no TAF airport anywhere. */
function atPoint(overrides: Partial<FakeResponses>) {
  return fakeService({
    ...QUIET_HAZARDS,
    stationInfo: new Error('station info must not be requested'),
    tafByStation: new Error('the ids request must not be made'),
    tafWorld: [],
    metar: null,
    ...overrides
  });
}

/** One part of the hazards section, without its `### ` heading. */
function part(text: string, heading: '### SIGMETs' | '### G-AIRMETs'): string {
  const hazards = section(text, '## Hazards at this point');
  const marker = `\n${heading}\n\n`;
  const start = hazards.indexOf(marker);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = hazards.slice(start + marker.length);
  const end = body.indexOf('\n### ');
  return (end >= 0 ? body.slice(0, end) : body).replace(/\n+$/, '');
}

/** A SIGMET whose only ring has one vertex: current, but untestable. */
function oneVertexSigmet(overrides: Partial<SigmetAdvisory>): SigmetAdvisory {
  return sigmet({ icaoId: 'MHTG', firName: 'MHTG CENTRAL AMERICAN', hazard: 'VA', seriesId: '4', coords: [{ lat: 14, lon: -90 }], ...overrides });
}

const KJFK_SIGMET_BLOCK = [
  '**TURB (turbulence), SEV** — KZNY NEW YORK, issued by KKCI, series ROMEO 8',
  '**Altitude:** 18,000 ft (FL180)–39,000 ft (FL390)',
  '**Valid:** 2026-11-28 16:00Z to 20:00Z',
  '',
  '```\n' + SIGMET_RAW + '\n```'
].join('\n');

describe('get_aviation_weather — SIGMETs', () => {
  it('puts no upper limit on tops that the raw text has above the level', async () => {
    const rawSigmet = 'KZNY NEW YORK FIR EMBD TS TOP ABV FL490';
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [sigmet({ base: null, top: 49000, rawSigmet })] }).service);
    const lines = section(text, '## Hazards').split('\n');
    expect(lines.filter(line => line.startsWith('**Altitude:**'))).toEqual(['**Altitude:** tops above 49,000 ft (FL490)']);
    expect(lines).toContain(rawSigmet);
  });

  it('lists a SIGMET whose area contains the station, with its raw text in a fence', async () => {
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [FAR_SIGMET, sigmet({})] }).service);
    expect(part(text, '### SIGMETs')).toBe(KJFK_SIGMET_BLOCK);
  });

  it('says no SIGMET contains the point, with the current count as the positive control', async () => {
    const one = await render({ station: 'KJFK' }, kjfk({ sigmets: [FAR_SIGMET] }).service);
    expect(part(one.text, '### SIGMETs')).toBe(`No SIGMET contains this point. 1 SIGMET is current in the feed. ${SIGMET_SOURCE}`);

    const expired = sigmet({ validTimeTo: epoch('2026-11-28T17:00:00Z') });
    const two = await render({ station: 'KJFK' }, kjfk({ sigmets: [FAR_SIGMET, FAR_SIGMET, expired] }).service);
    expect(part(two.text, '### SIGMETs')).toBe(`No SIGMET contains this point. 2 SIGMETs are current in the feed. ${SIGMET_SOURCE}`);
  });

  it('(a) names a current SIGMET with an unusable ring and never prints the categorical none (codex-R1)', async () => {
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [FAR_SIGMET, oneVertexSigmet({})] }).service);
    const sigmets = part(text, '### SIGMETs');
    expect(sigmets).not.toContain(SIGMET_CATEGORICAL);
    expect(sigmets).toBe(
      [
        'No SIGMET with a usable area contains this point (1 of 2 current SIGMETs tested).',
        `- Region MHTG CENTRAL AMERICAN, VA, series 4 ${MHTG_FROM_KJFK}`,
        CLOSING
      ].join('\n\n')
    );
  });

  it('names at most ten untestable SIGMETs, then counts the rest', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => oneVertexSigmet({ seriesId: String(i + 1) }));
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: twelve }).service);
    const lines = part(text, '### SIGMETs').split('\n').filter(line => line.startsWith('- '));
    expect(lines).toHaveLength(11);
    expect(lines[0]).toBe(`- Region MHTG CENTRAL AMERICAN, VA, series 1 ${MHTG_FROM_KJFK}`);
    expect(lines[9]).toBe(`- Region MHTG CENTRAL AMERICAN, VA, series 10 ${MHTG_FROM_KJFK}`);
    expect(lines[10]).toBe('- and 2 more');
    expect(part(text, '### SIGMETs')).not.toContain(SIGMET_CATEGORICAL);
  });

  it('names an unnamed untestable SIGMET by what is missing', async () => {
    const bare = oneVertexSigmet({ firName: null, hazard: undefined, seriesId: '' });
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [bare] }).service);
    expect(part(text, '### SIGMETs')).toContain(`\n- FIR not stated, hazard not stated, series not stated ${MHTG_FROM_KJFK}\n`);
  });

  it('lists a match and then the untestable ones, with no none-line', async () => {
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [sigmet({}), oneVertexSigmet({})] }).service);
    expect(part(text, '### SIGMETs')).toBe(
      [KJFK_SIGMET_BLOCK, `- Region MHTG CENTRAL AMERICAN, VA, series 4 ${MHTG_FROM_KJFK}`, CLOSING].join('\n\n')
    );
  });

  it('(c) treats a non-empty feed with nothing current as unconfirmed, never as none (codex-R1)', async () => {
    const expired = [sigmet({ validTimeTo: epoch('2026-11-28T17:00:00Z') })];
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: expired }).service);
    const sigmets = part(text, '### SIGMETs');
    expect(sigmets).not.toContain(SIGMET_CATEGORICAL);
    expect(sigmets).toBe('The SIGMET feed returned no currently valid advisories. Treat this as unconfirmed, not as an all-clear.');
  });

  it.each([
    ['begins', '2026-11-28T18:00:05Z', '2026-11-28T22:00:00Z', true],
    ['ends', '2026-11-28T14:00:00Z', '2026-11-28T18:00:05Z', false]
  ])('reads the time after the last request: a SIGMET that %s while another request is open', async (_what, from, to, isListed) => {
    const change = Date.parse('2026-11-28T18:00:05Z');
    const { service, fns } = kjfk({ sigmets: [sigmet({ validTimeFrom: epoch(from), validTimeTo: epoch(to) })] });
    let release = (rows: PilotReport[]): void => void rows;
    fns.getPirepsInBoundingBox.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    let time = change - 1;
    const answer = handleGetAviationWeather(
      { station: 'KJFK' }, service, countingStore().store,
      fakeGeocoder({ latitude: 0, longitude: 0, display_name: 'unused' }).geocoder, () => new Date(time)
    );
    // Every other request has settled; the clock passes the moment before the last one ends.
    await vi.waitFor(() => expect(fns.getPirepsInBoundingBox).toHaveBeenCalled());
    await new Promise(resolve => setImmediate(resolve));
    time = change;
    release([]);
    const sigmets = part((await answer).content[0].text, '### SIGMETs');
    expect(sigmets.includes('**Valid:**')).toBe(isListed);
    expect(sigmets).not.toContain('ot valid yet');
  });

  it('puts a SIGMET that begins while a request is open after the ten that were named before', async () => {
    const change = Date.parse('2026-11-28T18:00:05Z');
    const old = Array.from({ length: 10 }, (_, i) => oneVertexSigmet({ seriesId: `OLD${i}`, coords: [{ lat: 45 + i, lon: -73 }] }));
    const fresh = oneVertexSigmet({ seriesId: 'NEW', validTimeFrom: change / 1000, coords: [{ lat: 40.9, lon: -73.6 }] });
    const names = async (rows: SigmetAdvisory[]): Promise<string[] | null> => {
      const { service, fns } = kjfk({ sigmets: rows });
      let time = change - 1;
      fns.getPirepsInBoundingBox.mockImplementation(async () => {
        await new Promise(resolve => setImmediate(resolve));
        time = change + 3000;
        return [];
      });
      const answer = await handleGetAviationWeather(
        { station: 'KJFK' }, service, countingStore().store,
        fakeGeocoder({ latitude: 0, longitude: 0, display_name: 'unused' }).geocoder, () => new Date(time)
      );
      return part(answer.content[0].text, '### SIGMETs').match(/series \w+|and \d+ more/g);
    };
    const oldNames = old.map(({ seriesId }) => `series ${seriesId}`);
    expect(await names([fresh, ...old])).toEqual([...oldNames, 'and 1 more']);
    expect(await names([fresh, ...old.slice(0, 9)])).toEqual([...oldNames.slice(0, 9), 'series NEW']);
  });

  it('lists untestable SIGMETs nearest first, each with its distance and bearing (claude-MAJOR-2)', async () => {
    const fukuoka = sigmet({ icaoId: 'RJTD', firName: 'RJJJ FUKUOKA', hazard: 'TURB', seriesId: 'T01', coords: [{ lat: 41.783, lon: 156.383 }] });
    const fuego = oneVertexSigmet({ seriesId: '4' });
    const near = oneVertexSigmet({ firName: 'KZNY NEW YORK', hazard: 'TS', seriesId: 'N1', coords: [{ lat: 40.9, lon: -73.6 }] });
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [FAR_SIGMET, fukuoka, fuego, near] }).service);
    expect(part(text, '### SIGMETs')).toBe(
      [
        'No SIGMET with a usable area contains this point (1 of 4 current SIGMETs tested).',
        [
          '- Region KZNY NEW YORK, TS, series N1 (nearest stated point 17 nm NNE of this point)',
          `- Region MHTG CENTRAL AMERICAN, VA, series 4 ${MHTG_FROM_KJFK}`,
          '- Region RJJJ FUKUOKA, TURB, series T01 (nearest stated point 5,158 nm NW of this point)'
        ].join('\n'),
        CLOSING
      ].join('\n\n')
    );
  });

  it('says less than 1 nm for a vertex at the point itself', async () => {
    const atStation = oneVertexSigmet({ coords: [{ lat: KJFK_INFO.lat as number, lon: KJFK_INFO.lon as number }] });
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [atStation] }).service);
    expect(part(text, '### SIGMETs')).toContain('\n- Region MHTG CENTRAL AMERICAN, VA, series 4 (nearest stated point less than 1 nm N of this point)\n');
  });

  it('logs a geometry-only untestable SIGMET at INFO, never as a warn (claude-MAJOR-2)', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const info = vi.spyOn(logger, 'info');
    await render({ station: 'KJFK' }, kjfk({ sigmets: [FAR_SIGMET, oneVertexSigmet({})] }).service);
    const message = 'SIGMET advisories could not be tested against the point';
    expect(warn.mock.calls.filter(call => call[0] === message)).toEqual([]);
    expect(info.mock.calls.filter(call => call[0] === message)).toEqual([[message, { validity: 0, geometry: 1, bounds: 0 }]]);
  });

  it('keeps a bounds-untestable SIGMET a securityEvent warn, and a validity one a warn', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const info = vi.spyOn(logger, 'info');
    const oversize = sigmet({ seriesId: 'BIG', coords: Array.from({ length: 65 }, () => square(10, 10, 1)) as unknown as AwcCoordinate[][] });
    const noTime = sigmet({ seriesId: 'NT', validTimeTo: null });
    const message = 'SIGMET advisories could not be tested against the point';
    await render({ station: 'KJFK' }, kjfk({ sigmets: [FAR_SIGMET, oneVertexSigmet({}), oversize] }).service);
    expect(warn.mock.calls.filter(call => call[0] === message)).toEqual([
      [message, { validity: 0, geometry: 1, bounds: 1, securityEvent: true }]
    ]);
    warn.mockClear();
    await render({ station: 'KJFK' }, kjfk({ sigmets: [FAR_SIGMET, noTime] }).service);
    expect(warn.mock.calls.filter(call => call[0] === message)).toEqual([[message, { validity: 1, geometry: 0, bounds: 0 }]]);
    expect(info.mock.calls.filter(call => call[0] === message)).toEqual([]);
  });

  it('treats an empty feed as unconfirmed (G47)', async () => {
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [] }).service);
    expect(part(text, '### SIGMETs')).toBe(
      'The SIGMET feed returned no advisories at all. Treat this as unconfirmed, not as an all-clear.'
    );
  });

  it('evaluates none of an oversize feed, says so, and warns once as a securityEvent (G8)', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const many = [sigmet({}), ...Array.from({ length: 2000 }, () => FAR_SIGMET)];
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: many }).service);
    expect(part(text, '### SIGMETs')).toBe(
      'The SIGMET feed returned more advisories than this server evaluates. None were evaluated. This is not an all-clear.'
    );
    const capWarns = warn.mock.calls.filter(call => call[0] === 'SIGMET feed exceeds the evaluation cap; none evaluated');
    expect(capWarns).toEqual([
      ['SIGMET feed exceeds the evaluation cap; none evaluated', { items: 2001, maxItems: 2000, securityEvent: true }]
    ]);
  });

  it('pins the transport-failure line whole, with the generic sentence (R4), while the rest renders', async () => {
    const { result, text } = await render({ station: 'KJFK' }, kjfk({ sigmets: unavailable(), pirepWorld: [] }).service);
    expect(part(text, '### SIGMETs')).toBe(`SIGMETs could not be retrieved (${UNAVAILABLE_LINE}). This is not an all-clear.`);
    expect(part(text, '### G-AIRMETs').startsWith(`${GAIRMET_CATEGORICAL} in the snapshot valid 2026-11-28 18:00Z`)).toBe(true);
    expect(section(text, '## TAF')).toContain(KJFK_RAW);
    expect(section(text, '## Pilot reports (PIREPs)')).toBe(`## Pilot reports (PIREPs)\n\n${PIREP_NONE}`);
    expect('isError' in result).toBe(false);
  });

  it('reads a failure through errorTextForCaller: a remote caller never sees a runtime error text', async () => {
    const leak = Object.assign(new Error('EACCES: permission denied, open /srv/weather/x'), { code: 'EACCES' });
    const { service } = kjfk({ sigmets: leak });
    const { store } = countingStore();
    const geocoder = fakeGeocoder({ latitude: 0, longitude: 0, display_name: 'unused' }).geocoder;
    const result = await runWithCallerAudience(true, () => handleGetAviationWeather({ station: 'KJFK' }, service, store, geocoder, clock));
    const sigmets = part(result.content[0].text, '### SIGMETs');
    expect(sigmets).not.toContain('/srv/weather/x');
    expect(sigmets).toMatch(/^SIGMETs could not be retrieved \(.+\)\. This is not an all-clear\.$/);
  });
});

describe('get_aviation_weather — G-AIRMETs', () => {
  it('asks for fore 0, 3 and 6 once each and counts only the current snapshot (G167)', async () => {
    const { fns, service } = kjfk({
      gairmets: { 0: [gairmet(0, {})], 3: [gairmet(3, {}), gairmet(3, { product: 'TANGO', hazard: 'TURB-LO', coords: stringSquare(33, -100, 1) })], 6: [gairmet(6, {})] }
    });
    const { text } = await render({ station: 'KJFK' }, service);
    expect(fns.getGAirmets.mock.calls.map(call => call[0]).sort()).toEqual([0, 3, 6]);
    expect(part(text, '### G-AIRMETs')).toBe(
      `No G-AIRMET contains this point in the snapshot valid 2026-11-28 18:00Z (2 areas in that snapshot). ${IN_BOX_NONE}`
    );
  });

  it('lists a current-snapshot area that contains the point, with its snapshot time', async () => {
    const over = gairmet(3, {
      product: 'TANGO',
      hazard: 'TURB-LO',
      severity: 'MOD',
      status: 'AMD',
      base: 'SFC',
      top: '180',
      due_to: 'MOD TURB BLW FL180',
      coords: stringSquare(40.6, -73.8, 1)
    });
    // The same area in the 15:00Z and 21:00Z snapshots must not be listed: only 18:00Z is current.
    const { text } = await render(
      { station: 'KJFK' },
      kjfk({ gairmets: { 0: [gairmet(0, { coords: stringSquare(40.6, -73.8, 1) })], 3: [over], 6: [gairmet(6, { coords: stringSquare(40.6, -73.8, 1) })] } }).service
    );
    expect(part(text, '### G-AIRMETs')).toBe(
      [
        '**TURB-LO (turbulence below FL180)** — G-AIRMET TANGO, MOD, amended',
        '**Altitude:** surface–18,000 ft (FL180)',
        '**Snapshot valid:** 2026-11-28 18:00Z',
        '**Due to:** MOD TURB BLW FL180'
      ].join('\n')
    );
  });

  it('lists a containing area for a point outside the domain box, whatever the box says', async () => {
    const honolulu = { latitude: 21.3, longitude: -157.9 };
    const { text } = await render(
      honolulu,
      atPoint({ gairmets: { ...QUIET_GAIRMETS, 3: [gairmet(3, { coords: stringSquare(21.3, -157.9, 1) })] } }).service
    );
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets.startsWith('**IFR (ceiling below 1,000 ft or visibility below 3 SM)** — G-AIRMET SIERRA\n')).toBe(true);
    expect(gairmets).not.toContain('This point is outside that area');
  });

  it('(b) names a selected-snapshot area with unusable coordinates and never prints the categorical none (codex-R1)', async () => {
    const broken = gairmet(3, { coords: [{ lat: null, lon: '-97' }, { lat: '30', lon: '-96' }, { lat: '32', lon: '-96' }] });
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { ...QUIET_GAIRMETS, 3: [gairmet(3, {}), broken] } }).service);
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).not.toContain(GAIRMET_CATEGORICAL);
    expect(gairmets).toBe(
      ['No G-AIRMET with a usable area contains this point.', '- G-AIRMET SIERRA, IFR', CLOSING, DOMAIN].join('\n\n')
    );
  });

  it('(b) names an item whose valid time has no zone, and never prints the categorical none', async () => {
    const zoneless = gairmet(3, { product: 'ZULU', hazard: 'ICE', validTime: '2026-11-28T18:00:00' });
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { ...QUIET_GAIRMETS, 3: [gairmet(3, {}), zoneless] } }).service);
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).not.toContain(GAIRMET_CATEGORICAL);
    expect(gairmets).toBe(['No G-AIRMET with a usable area contains this point.', '- G-AIRMET ZULU, ICE', CLOSING, DOMAIN].join('\n\n'));
  });

  it('names at most ten untestable G-AIRMETs, then counts the rest', async () => {
    const twelve = Array.from({ length: 12 }, () => gairmet(3, { coords: [{ lat: '30', lon: '-97' }] }));
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { ...QUIET_GAIRMETS, 3: twelve } }).service);
    const lines = part(text, '### G-AIRMETs').split('\n').filter(line => line.startsWith('- '));
    expect(lines).toEqual([...Array.from({ length: 10 }, () => '- G-AIRMET SIERRA, IFR'), '- and 2 more']);
  });

  it('treats a selected snapshot with no areas as unconfirmed, never as none (codex-R1)', async () => {
    const contour = gairmet(3, { hazard: 'FZLVL', geometryType: 'LINE', level: '080' });
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { ...QUIET_GAIRMETS, 3: [contour] } }).service);
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).not.toContain(GAIRMET_CATEGORICAL);
    expect(gairmets).toBe(
      [
        'The G-AIRMET feed returned no areas in the snapshot valid 2026-11-28 18:00Z. Treat this as unconfirmed, not as an all-clear.',
        DOMAIN
      ].join('\n\n')
    );
  });

  it('keeps the outside-the-box sentence after an unconfirmed form for a point outside the box', async () => {
    const contour = gairmet(3, { hazard: 'FZLVL', geometryType: 'LINE' });
    const { text } = await render({ latitude: 51.5, longitude: -0.12 }, atPoint({ gairmets: { ...QUIET_GAIRMETS, 3: [contour] } }).service);
    expect(part(text, '### G-AIRMETs')).toBe(
      [
        'The G-AIRMET feed returned no areas in the snapshot valid 2026-11-28 18:00Z. Treat this as unconfirmed, not as an all-clear.',
        OUTSIDE
      ].join('\n\n')
    );
  });

  it('tells a point outside the domain box that this tool has no AIRMET information for it', async () => {
    const { text } = await render({ latitude: 51.5, longitude: -0.12 }, atPoint({}).service);
    expect(part(text, '### G-AIRMETs')).toBe(OUTSIDE);
  });

  it.each([
    ['Toronto', 43.68, -79.63],
    ['Juneau', 58.35, -134.58],
    ['San Juan', 18.44, -66.0],
    ['Mexico City', 19.44, -99.07]
  ])('gives a point inside the box but outside the US (%s) a none that is conditional on coverage (G53, claude-MAJOR-1)', async (_name, latitude, longitude) => {
    const { text } = await render({ latitude, longitude }, atPoint({}).service);
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).toBe(`No G-AIRMET contains this point in the snapshot valid 2026-11-28 18:00Z (1 area in that snapshot). ${IN_BOX_NONE}`);
    expect(gairmets).not.toContain('This point is outside that area');
  });

  describe('a cycle change (GD2 rule 0, review R2)', () => {
    // The 15:00Z cycle's 18:00Z snapshot and the 18:00Z cycle's 21:00Z snapshot in one union.
    const NEXT_CYCLE = '2026-11-28T18:00:00Z';
    const answers = (old: GAirmetAdvisory[], fresh: GAirmetAdvisory[]): GAirmetAnswers => ({
      0: [gairmet(0, {})],
      3: [...old, ...fresh],
      6: [gairmet(6, {})]
    });

    it('lists a match in the current snapshot with its time, then the cycle-change line', async () => {
      const old = gairmet(3, { coords: stringSquare(40.6, -73.8, 1) });
      const fresh = gairmet(3, {}, NEXT_CYCLE);
      const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: answers([old], [fresh]) }).service);
      const gairmets = part(text, '### G-AIRMETs');
      expect(gairmets).toContain('**Snapshot valid:** 2026-11-28 18:00Z');
      expect(gairmets.endsWith(`\n\n${CYCLE_CHANGE}`)).toBe(true);
      expect(gairmets).not.toContain(GAIRMET_CATEGORICAL);
    });

    it('lists a match only in the next snapshot with that snapshot time', async () => {
      const old = gairmet(3, {});
      const fresh = gairmet(3, { coords: stringSquare(40.6, -73.8, 1) }, NEXT_CYCLE);
      const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: answers([old], [fresh]) }).service);
      const gairmets = part(text, '### G-AIRMETs');
      expect(gairmets).toContain('**Snapshot valid:** 2026-11-28 21:00Z');
      expect(gairmets.endsWith(`\n\n${CYCLE_CHANGE}`)).toBe(true);
    });

    it('with zero matches prints the cycle-change line and coverage, never the none-line', async () => {
      const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: answers([gairmet(3, {})], [gairmet(3, {}, NEXT_CYCLE)]) }).service);
      const gairmets = part(text, '### G-AIRMETs');
      expect(gairmets).not.toContain(GAIRMET_CATEGORICAL);
      expect(gairmets).toBe([CYCLE_CHANGE, DOMAIN].join('\n\n'));
    });
  });

  describe('pulls that cannot be confirmed complete (claude-MAJOR-4, claude-MINOR-5)', () => {
    const EMPTY_PULL =
      'At least one of the three G-AIRMET forecast pulls returned no advisories while another did, so this part may be missing advisories. Areas not listed here may still apply. This is not an all-clear; ask again in a few minutes.';
    const NO_HOUR =
      'Some G-AIRMET advisories carry no forecast hour, so this tool cannot confirm that the feed is not changing forecast cycles. Areas not listed here may still apply. This is not an all-clear.';

    for (const empty of [0, 3, 6] as const) {
      it(`an empty fore ${empty} pull beside non-empty ones is never the none-line`, async () => {
        const gairmets: GAirmetAnswers = { ...QUIET_GAIRMETS, [empty]: [] };
        const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets }).service);
        const body = part(text, '### G-AIRMETs');
        expect(body).not.toContain(GAIRMET_CATEGORICAL);
        expect(body).toBe([EMPTY_PULL, DOMAIN].join('\n\n'));
      });
    }

    it('an empty pull still lists a match, with its snapshot time', async () => {
      const over = gairmet(3, { coords: stringSquare(40.6, -73.8, 1) });
      const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { 0: [], 3: [over], 6: [gairmet(6, {})] } }).service);
      const body = part(text, '### G-AIRMETs');
      expect(body).toContain('**Snapshot valid:** 2026-11-28 18:00Z');
      expect(body.endsWith(`\n\n${EMPTY_PULL}`)).toBe(true);
    });

    it.each([
      ['absent', undefined],
      ['null', null],
      ['a string', '3' as unknown as number]
    ])('an item whose forecastHour is %s is never the none-line', async (_label, forecastHour) => {
      const gairmets: GAirmetAnswers = { ...QUIET_GAIRMETS, 3: [gairmet(3, { forecastHour })] };
      const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets }).service);
      const body = part(text, '### G-AIRMETs');
      expect(body).not.toContain(GAIRMET_CATEGORICAL);
      expect(body).toBe([NO_HOUR, DOMAIN].join('\n\n'));
    });

    it('the measured cycle-change shape is cycle-change whatever forecastHour holds', async () => {
      const NEXT = '2026-11-28T21:00:00Z';
      const gairmets: GAirmetAnswers = {
        0: [gairmet(0, { forecastHour: undefined })],
        3: [gairmet(3, { forecastHour: undefined }), gairmet(3, { forecastHour: undefined }, NEXT)],
        6: [gairmet(6, { forecastHour: undefined })]
      };
      const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets }).service);
      expect(part(text, '### G-AIRMETs')).toBe([CYCLE_CHANGE, DOMAIN].join('\n\n'));
    });
  });

  it('shows the height of a matched FZLVL area from its level (claude-MINOR-4)', async () => {
    const area = gairmet(3, {
      product: 'ZULU',
      hazard: 'FZLVL',
      base: null,
      top: null,
      level: 'SFC',
      due_to: null,
      coords: stringSquare(40.6, -73.8, 1)
    });
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { ...QUIET_GAIRMETS, 3: [area] } }).service);
    expect(part(text, '### G-AIRMETs')).toBe(
      ['**FZLVL (freezing level)** — G-AIRMET ZULU', '**Altitude:** freezing level at the surface', '**Snapshot valid:** 2026-11-28 18:00Z'].join('\n')
    );
  });

  it('reads the next snapshot when none is valid yet, and says so', async () => {
    const LATER = '2026-11-28T21:00:00Z';
    const { text } = await render(
      { station: 'KJFK' },
      kjfk({ gairmets: { 0: [gairmet(0, {}, LATER)], 3: [gairmet(3, {}, LATER)], 6: [gairmet(6, {}, LATER)] } }).service
    );
    expect(part(text, '### G-AIRMETs')).toBe(
      [
        'No G-AIRMET snapshot is valid yet. The next one is valid 2026-11-28 21:00Z, and this part reads that one.',
        `No G-AIRMET contains this point in the snapshot valid 2026-11-28 21:00Z (1 area in that snapshot). ${IN_BOX_NONE}`
      ].join('\n\n')
    );
  });

  it('says a stale feed is not current and is not an all-clear', async () => {
    const OLD = '2026-11-28T09:00:00Z';
    const { text } = await render(
      { station: 'KJFK' },
      kjfk({ gairmets: { 0: [gairmet(0, {}, OLD)], 3: [gairmet(3, {}, OLD)], 6: [] } }).service
    );
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).not.toContain(GAIRMET_CATEGORICAL);
    expect(gairmets).toBe(
      ['The G-AIRMET feed is not current: its latest snapshot is valid 2026-11-28 12:00Z. This is not an all-clear.', DOMAIN].join('\n\n')
    );
  });

  it('treats three empty pulls as unconfirmed', async () => {
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { 0: [], 3: [], 6: [] } }).service);
    expect(part(text, '### G-AIRMETs')).toBe(
      ['The G-AIRMET feed returned no advisories at all. Treat this as unconfirmed, not as an all-clear.', DOMAIN].join('\n\n')
    );
  });

  it('evaluates none of an oversize union and warns once as a securityEvent (G8)', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const many = Array.from({ length: 2001 }, () => gairmet(3, { coords: stringSquare(40.6, -73.8, 1) }));
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { 0: [], 3: many, 6: [] } }).service);
    expect(part(text, '### G-AIRMETs')).toBe(
      ['The G-AIRMET feed returned more advisories than this server evaluates. None were evaluated. This is not an all-clear.', DOMAIN].join('\n\n')
    );
    expect(warn.mock.calls.filter(call => call[0] === 'G-AIRMET feed exceeds the evaluation cap; none evaluated')).toEqual([
      ['G-AIRMET feed exceeds the evaluation cap; none evaluated', { items: 2001, maxItems: 2000, securityEvent: true }]
    ]);
  });

  for (const failing of [0, 3, 6] as const) {
    it(`renders the other hours and one line for fore ${failing} when only that pull fails`, async () => {
      // The surviving pulls hold an area over the station: each is listed with its snapshot time.
      const over = (fore: 0 | 3 | 6) => [gairmet(fore, { coords: stringSquare(40.6, -73.8, 1) })];
      const gairmets: GAirmetAnswers = { 0: over(0), 3: over(3), 6: over(6) };
      gairmets[failing] = unavailable();
      const { result, text } = await render({ station: 'KJFK' }, kjfk({ gairmets }).service);
      const matchBlock = (snapshot: string) =>
        [
          '**IFR (ceiling below 1,000 ft or visibility below 3 SM)** — G-AIRMET SIERRA',
          '**Altitude:** surface–12,000 ft',
          `**Snapshot valid:** 2026-11-28 ${snapshot}`,
          '**Due to:** CIG BLW 010/VIS BLW 3SM BR'
        ].join('\n');
      // Fore 0 → 15:00Z, 3 → 18:00Z (current), 6 → 21:00Z. The current and the next snapshot are
      // read; with the current one lost, fore 0's 15:00Z is the latest valid snapshot.
      const snapshots = { 0: ['18:00Z', '21:00Z'], 3: ['21:00Z'], 6: ['18:00Z'] }[failing];
      const gairmetPart = part(text, '### G-AIRMETs');
      expect(gairmetPart).toBe(
        [
          ...snapshots.map(matchBlock),
          `G-AIRMET snapshot valid 2026-11-28 ${{ 0: '15:00Z', 3: '18:00Z', 6: '21:00Z' }[failing]} (forecast hour +${failing}) could not be retrieved (${UNAVAILABLE_LINE}). This is not an all-clear.`
        ].join('\n\n')
      );
      expect(gairmetPart).not.toContain(GAIRMET_CATEGORICAL);
      expect(part(text, '### SIGMETs')).toBe(`No SIGMET contains this point. 1 SIGMET is current in the feed. ${SIGMET_SOURCE}`);
      expect('isError' in result).toBe(false);
    });
  }
});

// ---------------------------------------------------------------------------
// One or two failed G-AIRMET forecast hours (plan-gairmet-hour-failure T3). Driven through the
// handler's fakes (G45): the hours that answered are evaluated, each failed hour gets its own line,
// and the part fails as a whole only when all three pulls fail.
// ---------------------------------------------------------------------------

describe('get_aviation_weather — a failed G-AIRMET forecast hour', () => {
  const failedLine = (hour: 0 | 3 | 6, at?: string) =>
    gairmetFailedHourLine(hour, unavailable(), at === undefined ? undefined : Date.parse(at));

  it('pins the failed-hour copy', () => {
    expect(failedLine(3)).toBe(`G-AIRMET forecast hour +3 could not be retrieved (${UNAVAILABLE_LINE}). This is not an all-clear.`);
  });

  it('pins the failed-hour copy with a placed snapshot time', () => {
    expect(gairmetFailedHourLine(3, unavailable(), Date.parse('2026-11-28T18:00:00Z'))).toBe(
      `G-AIRMET snapshot valid 2026-11-28 18:00Z (forecast hour +3) could not be retrieved (${UNAVAILABLE_LINE}). This is not an all-clear.`
    );
  });

  it('falls back to the offset-only copy when the snapshot time is not a readable instant', () => {
    const line = gairmetFailedHourLine(3, unavailable(), Number.NaN);
    expect(line).toBe(`G-AIRMET forecast hour +3 could not be retrieved (${UNAVAILABLE_LINE}). This is not an all-clear.`);
    expect(line).not.toContain('Invalid Date');
    expect(line).not.toContain('undefined');
  });

  it('names no snapshot time when the answered hours name two cycles', async () => {
    const NEXT_CYCLE = '2026-11-28T18:00:00Z';
    const { text } = await render(
      { station: 'KJFK' },
      kjfk({ gairmets: { 0: unavailable(), 3: [gairmet(3, {})], 6: [gairmet(6, {}, NEXT_CYCLE)] } }).service
    );
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).toContain(failedLine(0));
    expect(gairmets).not.toContain('snapshot valid');
  });

  it('names the failed hour in the same time form as the Snapshot valid line beside it', async () => {
    const over = (fore: 0 | 3 | 6) => [gairmet(fore, { coords: stringSquare(40.6, -73.8, 1) })];
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { 0: unavailable(), 3: over(3), 6: over(6) } }).service);
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).toContain('**Snapshot valid:** 2026-11-28 18:00Z');
    expect(gairmets).toContain('G-AIRMET snapshot valid 2026-11-28 15:00Z (forecast hour +0) could not be retrieved');
  });

  it('leaves isError absent when TAF, SIGMET and PIREPs failed and one G-AIRMET hour failed', async () => {
    const { result, text } = await render(
      { station: 'KJFK' },
      kjfk({
        tafByStation: unavailable(),
        sigmets: unavailable(),
        pirepWorld: unavailable(),
        gairmets: { ...QUIET_GAIRMETS, 3: unavailable() }
      }).service
    );
    expect('isError' in result).toBe(false);
    expect(part(text, '### G-AIRMETs')).toBe([failedLine(3, '2026-11-28T18:00:00Z'), DOMAIN].join('\n\n'));
  });

  it('gives two failed hours two lines in hour order, then the coverage sentence', async () => {
    const { result, text } = await render(
      { station: 'KJFK' },
      kjfk({ gairmets: { 0: [gairmet(0, {})], 3: unavailable(), 6: unavailable() } }).service
    );
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).toBe([failedLine(3, '2026-11-28T18:00:00Z'), failedLine(6, '2026-11-28T21:00:00Z'), DOMAIN].join('\n\n'));
    expect(gairmets).not.toContain(GAIRMET_CATEGORICAL);
    expect('isError' in result).toBe(false);
  });

  it('never reads a failed hour beside two empty pulls as an empty feed', async () => {
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { 0: unavailable(), 3: [], 6: [] } }).service);
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).toBe([failedLine(0), DOMAIN].join('\n\n'));
    expect(gairmets).not.toContain('returned no advisories at all');
  });

  it('puts the failed-hour line after the cycle-change sentence', async () => {
    const NEXT_CYCLE = '2026-11-28T18:00:00Z';
    const { text } = await render(
      { station: 'KJFK' },
      kjfk({ gairmets: { 0: unavailable(), 3: [gairmet(3, {}), gairmet(3, {}, NEXT_CYCLE)], 6: [gairmet(6, {})] } }).service
    );
    expect(part(text, '### G-AIRMETs')).toBe([CYCLE_CHANGE, failedLine(0), DOMAIN].join('\n\n'));
  });

  it('puts the placed failed-hour line after the cycle-change sentence when one pull holds two times of one cycle (codex-M1)', async () => {
    // fore 3 holds 18:00Z and 21:00Z, both of cycle 15:00Z: cycle-change by rule 0, one cycle, so
    // rule 6 places fore 0 at 15:00Z. NOW is 18:00Z, 3 h into the cycle, inside the placement window.
    const { text } = await render(
      { station: 'KJFK' },
      kjfk({ gairmets: { 0: unavailable(), 3: [gairmet(3, {}), gairmet(6, {})], 6: [gairmet(6, {})] } }).service
    );
    expect(part(text, '### G-AIRMETs')).toBe([CYCLE_CHANGE, failedLine(0, '2026-11-28T15:00:00Z'), DOMAIN].join('\n\n'));
  });

  it('puts the failed-hour line after the stale sentence', async () => {
    const OLD = '2026-11-28T06:00:00Z';
    const { text } = await render(
      { station: 'KJFK' },
      kjfk({ gairmets: { 0: [gairmet(0, {}, OLD)], 3: [gairmet(3, {}, OLD)], 6: unavailable() } }).service
    );
    expect(part(text, '### G-AIRMETs')).toBe(
      [
        'The G-AIRMET feed is not current: its latest snapshot is valid 2026-11-28 09:00Z. This is not an all-clear.',
        failedLine(6),
        DOMAIN
      ].join('\n\n')
    );
  });

  it('puts the failed-hour line after the overflow sentence, and the warn counts answered rows only', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const many = Array.from({ length: 2001 }, () => gairmet(3, { coords: stringSquare(40.6, -73.8, 1) }));
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { 0: unavailable(), 3: many, 6: [] } }).service);
    expect(part(text, '### G-AIRMETs')).toBe(
      [
        'The G-AIRMET feed returned more advisories than this server evaluates. None were evaluated. This is not an all-clear.',
        failedLine(0),
        DOMAIN
      ].join('\n\n')
    );
    expect(warn.mock.calls.filter(call => call[0] === 'G-AIRMET feed exceeds the evaluation cap; none evaluated')).toEqual([
      ['G-AIRMET feed exceeds the evaluation cap; none evaluated', { items: 2001, maxItems: 2000, securityEvent: true }]
    ]);
  });

  it('names an empty-body hour with the empty-response message', async () => {
    const empty = new ApiError(EMPTY_FEED_RESPONSE, 502, 'AviationWeather', EMPTY_FEED_RESPONSE, [], false);
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { ...QUIET_GAIRMETS, 6: empty } }).service);
    expect(part(text, '### G-AIRMETs')).toBe(
      [
        'G-AIRMET snapshot valid 2026-11-28 21:00Z (forecast hour +6) could not be retrieved (AviationWeather API returned an empty response). This is not an all-clear.',
        DOMAIN
      ].join('\n\n')
    );
  });

  it('ends a point outside the domain with the outside sentence', async () => {
    const { text } = await render(
      { latitude: 21.3069, longitude: -157.8583 },
      atPoint({ gairmets: { ...QUIET_GAIRMETS, 3: unavailable() } }).service
    );
    expect(part(text, '### G-AIRMETs')).toBe([failedLine(3, '2026-11-28T18:00:00Z'), OUTSIDE].join('\n\n'));
  });
});

// ---------------------------------------------------------------------------
// PIREPs
// ---------------------------------------------------------------------------

function pirep(overrides: Partial<PilotReport>): PilotReport {
  return {
    obsTime: epoch('2026-11-28T17:40:00Z'),
    lat: 41.0,
    lon: -73.9,
    fltLvl: 240,
    acType: 'B738',
    pirepType: 'PIREP',
    rawOb: 'JFK UA /OV JFK360025/TM 1740/FL240/TP B738/TB MOD CHOP',
    tbInt1: 'MOD',
    tbType1: 'CHOP',
    ...overrides
  };
}

describe('get_aviation_weather — PIREPs', () => {
  it('lists reports newest first, each with its raw report in a fence', async () => {
    const older = pirep({
      obsTime: epoch('2026-11-28T16:10:00Z'),
      lat: 40.4,
      lon: -74.2,
      fltLvl: 80,
      acType: 'C172',
      pirepType: 'Urgent PIREP',
      tbInt1: undefined,
      tbType1: undefined,
      icgInt1: 'SEV',
      icgType1: 'RIME',
      rawOb: 'JFK UUA /OV JFK240025/TM 1610/FL080/TP C172/IC SEV RIME'
    });
    const { text } = await render({ station: 'KJFK' }, kjfk({ pirepWorld: [older, pirep({})] }).service);
    expect(section(text, '## Pilot reports (PIREPs)')).toBe(
      [
        '## Pilot reports (PIREPs)',
        '- **2026-11-28 17:40Z** — 23 nm NNW, 24,000 ft (FL240), B738; turbulence MOD CHOP',
        '```\nJFK UA /OV JFK360025/TM 1740/FL240/TP B738/TB MOD CHOP\n```',
        '- **2026-11-28 16:10Z** — 25 nm SW, 8,000 ft, C172; icing SEV RIME; **URGENT**',
        '```\nJFK UUA /OV JFK240025/TM 1610/FL080/TP C172/IC SEV RIME\n```'
      ].join('\n\n')
    );
  });

  it('names both values of a report, and keeps the raw report as sent', async () => {
    const rawOb = 'JFK UA /OV JFK360025/TM 1740/FL240/TP B738/TB CONS LGT CHOP OCNL MOD CHOP/IC LGT - MOD RIME';
    const both = pirep({ tbInt1: 'LGT', tbInt2: 'MOD', tbType2: 'CHOP', icgInt1: 'LGT', icgInt2: 'MOD', icgType2: 'RIME', rawOb });
    const { text } = await render({ station: 'KJFK' }, kjfk({ pirepWorld: [both] }).service);
    expect(section(text, '## Pilot reports (PIREPs)')).toBe(
      [
        '## Pilot reports (PIREPs)',
        '- **2026-11-28 17:40Z** — 23 nm NNW, 24,000 ft (FL240), B738; turbulence LGT CHOP and MOD CHOP; icing LGT and MOD RIME',
        `\`\`\`\n${rawOb}\n\`\`\``
      ].join('\n\n')
    );
  });

  it('leaves out a report dated beyond now plus the skew, and counts it (claude-MINOR-2, codex-BLOCKER-2)', async () => {
    const future = pirep({ obsTime: epoch('2026-11-29T18:00:00Z'), rawOb: 'FUTURE PIREP' });
    const { text } = await render({ station: 'KJFK' }, kjfk({ pirepWorld: [future] }).service);
    expect(section(text, '## Pilot reports (PIREPs)')).toBe(
      `## Pilot reports (PIREPs)\n\n${PIREP_NONE}\n\n1 report without a usable time or position left out.`
    );
  });

  it('lists ten and counts the rest', async () => {
    const thirteen = Array.from({ length: 12 }, (_, i) => pirep({ obsTime: epoch('2026-11-28T17:00:00Z') + i * 60 }));
    const { text } = await render({ station: 'KJFK' }, kjfk({ pirepWorld: thirteen }).service);
    const pireps = section(text, '## Pilot reports (PIREPs)');
    expect(pireps.split('\n').filter(line => line.startsWith('- **'))).toHaveLength(10);
    expect(pireps.endsWith('\n\n2 more within range, not shown.')).toBe(true);
  });

  it('says none were reported, and that this says nothing about conditions', async () => {
    const { text } = await render({ station: 'KJFK' }, kjfk({ pirepWorld: [] }).service);
    expect(section(text, '## Pilot reports (PIREPs)')).toBe(`## Pilot reports (PIREPs)\n\n${PIREP_NONE}`);
  });

  it('renders a failure as one note, and nothing else in the reply changes', async () => {
    const ok = await render({ station: 'KJFK' }, kjfk({ pirepWorld: [] }).service);
    const failed = await render({ station: 'KJFK' }, kjfk({ pirepWorld: unavailable() }).service);
    expect(section(failed.text, '## Pilot reports (PIREPs)')).toBe('## Pilot reports (PIREPs)\n\nPilot reports could not be retrieved.');
    expect(failed.text.replace('Pilot reports could not be retrieved.', PIREP_NONE)).toBe(ok.text);
    expect('isError' in failed.result).toBe(false);
  });

  it('queries both slices at (52.0, 179.9) and lists the report from each (codex-R2c)', async () => {
    const east = pirep({ lat: 52.0, lon: 179.5, rawOb: 'EAST SLICE REPORT', obsTime: epoch('2026-11-28T17:30:00Z') });
    const west = pirep({ lat: 52.0, lon: -179.6, rawOb: 'WEST SLICE REPORT', obsTime: epoch('2026-11-28T17:20:00Z') });
    const { fns, service } = atPoint({ pirepWorld: [east, west] });
    const { text } = await render({ latitude: 52.0, longitude: 179.9 }, service);
    expect(fns.getPirepsInBoundingBox).toHaveBeenCalledTimes(2);
    expect(fns.getPirepsInBoundingBox.mock.calls.map(call => call[1])).toEqual([3, 3]);
    const pireps = section(text, '## Pilot reports (PIREPs)');
    expect(pireps).toContain('```\nEAST SLICE REPORT\n```');
    expect(pireps).toContain('```\nWEST SLICE REPORT\n```');
    expect(pireps.indexOf('EAST SLICE')).toBeLessThan(pireps.indexOf('WEST SLICE'));
  });

  it('fails the part when either slice fails', async () => {
    const { fns, service } = atPoint({ pirepWorld: [] });
    fns.getPirepsInBoundingBox.mockImplementation((box: BoundingBox) =>
      box.minLon < 0 ? Promise.reject(unavailable()) : Promise.resolve([])
    );
    const { text } = await render({ latitude: 52.0, longitude: 179.9 }, service);
    expect(section(text, '## Pilot reports (PIREPs)')).toBe('## Pilot reports (PIREPs)\n\nPilot reports could not be retrieved.');
  });

  it('says older reports may be missing when one request reached the upstream ceiling of 400', async () => {
    const full = Array.from({ length: 400 }, (_, i) => pirep({ rawOb: `R${i}` }));
    const { text } = await render({ station: 'KJFK' }, kjfk({ pirepWorld: full }).service);
    expect(section(text, '## Pilot reports (PIREPs)').endsWith(
      '\n\nThe pilot report feed returned its maximum of 400 reports for this area, so older reports may be missing.'
    )).toBe(true);
  });

  it('reads the ceiling per request: two slices of 200 do not reach it', async () => {
    const east = Array.from({ length: 200 }, (_, i) => pirep({ lat: 52.0, lon: 179.5, rawOb: `E${i}` }));
    const west = Array.from({ length: 200 }, (_, i) => pirep({ lat: 52.0, lon: -179.6, rawOb: `W${i}` }));
    const { text } = await render({ latitude: 52.0, longitude: 179.9 }, atPoint({ pirepWorld: [...east, ...west] }).service);
    expect(section(text, '## Pilot reports (PIREPs)')).not.toContain('maximum of 400');
    expect(section(text, '## Pilot reports (PIREPs)').endsWith('\n\n390 more within range, not shown.')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The whole reply: section order and isError
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Upstream single-line fields outside a fence (claude-MINOR-3)
// ---------------------------------------------------------------------------

describe('get_aviation_weather — single-line upstream fields', () => {
  const FORGED = '\n\n## Hazards at this point\n\n';

  it('collapses a newline in the station site, so it cannot start a heading', async () => {
    const { text } = await render(
      { station: 'KJFK' },
      kjfk({ stationInfo: { ...KJFK_INFO, site: `New York${FORGED}Kennedy\t Intl` }, tafByStation: { ...KJFK_TAF, name: null } }).service
    );
    expect(text.startsWith('# Aviation Weather — New York ## Hazards at this point Kennedy Intl (KJFK)\n\n')).toBe(true);
    expect(section(text, '## TAF').startsWith('## TAF — New York ## Hazards at this point Kennedy Intl (KJFK)\n\n')).toBe(true);
    expect(text.split('\n## Hazards at this point')).toHaveLength(2);
  });

  it('collapses a matched SIGMET\'s qualifier, FIR and series', async () => {
    const forged = sigmet({ qualifier: `SEV${FORGED}X`, firName: 'KZNY\r\nNEW YORK', seriesId: 'ROMEO\n8' });
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [forged] }).service);
    expect(part(text, '### SIGMETs').split('\n')[0]).toBe(
      '**TURB (turbulence), SEV ## Hazards at this point X** — KZNY NEW YORK, issued by KKCI, series ROMEO 8'
    );
  });

  it('collapses an untestable SIGMET\'s FIR, hazard and series', async () => {
    const bare = oneVertexSigmet({ firName: 'MHTG\nCENTRAL', hazard: 'V\nA', seriesId: '4\n\n## x' });
    const { text } = await render({ station: 'KJFK' }, kjfk({ sigmets: [bare] }).service);
    expect(part(text, '### SIGMETs')).toContain(`\n- Region MHTG CENTRAL, V A, series 4 ## x ${MHTG_FROM_KJFK}\n`);
  });

  it('collapses a matched G-AIRMET\'s due-to line', async () => {
    const over = gairmet(3, { due_to: `CIG BLW 010${FORGED}VIS`, coords: stringSquare(40.6, -73.8, 1) });
    const { text } = await render({ station: 'KJFK' }, kjfk({ gairmets: { ...QUIET_GAIRMETS, 3: [over] } }).service);
    expect(part(text, '### G-AIRMETs')).toContain('\n**Due to:** CIG BLW 010 ## Hazards at this point VIS');
  });

  it('collapses a PIREP aircraft type and a TAF weather string', async () => {
    const wxTaf = taf('KJFK', 40.6392, -73.7639, {
      name: 'New York/JF Kennedy Intl',
      rawTAF: 'TAF KJFK 281720Z 2818/2924 18010KT FM290000 27005KT -RA ## BR',
      fcsts: [group({ fcstChange: 'FM', wspd: 5, wdir: 270, wxString: '-RA\n\n## BR', clouds: [] })]
    });
    const { text } = await render(
      { station: 'KJFK' },
      kjfk({ tafByStation: wxTaf, pirepWorld: [pirep({ acType: 'B738\n\n## x' })] }).service
    );
    expect(decodedBullets(text)).toEqual(['- 2026-11-28 18:00Z to 2026-11-29 00:00Z, FM (from): wind 270° at 5 kt; weather -RA ## BR']);
    expect(section(text, '## Pilot reports (PIREPs)')).toContain('— 23 nm NNW, 24,000 ft (FL240), B738 ## x; turbulence MOD CHOP\n');
  });

  it('completes no entity of a PIREP field with the semicolon after it', async () => {
    const { text } = await render({ station: 'KJFK' }, kjfk({ pirepWorld: [pirep({ acType: '&#9989' })] }).service);
    expect(section(text, '## Pilot reports (PIREPs)')).toContain(', & #9989; turbulence MOD CHOP\n');
  });
});

describe('get_aviation_weather — the reply', () => {
  it('orders the sections hazards, TAF, METAR, PIREPs, then the footer', async () => {
    const { text } = await render({ station: 'KJFK' }, kjfk({}).service);
    const at = (needle: string) => text.indexOf(needle);
    const order = [
      at('\n## Hazards at this point\n'),
      at('\n### SIGMETs\n'),
      at('\n### G-AIRMETs\n'),
      at('\n## TAF — '),
      at('\n## Latest METAR — KJFK\n'),
      at('\n## Pilot reports (PIREPs)\n'),
      at('\n---\n')
    ];
    expect(order.every(index => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text.match(/^## /gm)).toHaveLength(4);
  });

  it('puts PIREPs right after the TAF when no airport was chosen', async () => {
    const { text } = await render({ latitude: 40, longitude: -100 }, atPoint({}).service);
    expect(text).not.toContain('## Latest METAR');
    expect(text.indexOf('\n## TAF\n')).toBeLessThan(text.indexOf('\n## Pilot reports (PIREPs)\n'));
    expect(text.indexOf('\n## Hazards at this point\n')).toBeLessThan(text.indexOf('\n## TAF\n'));
  });

  const ALL_FAILED: Partial<FakeResponses> = {
    tafByStation: unavailable(),
    sigmets: unavailable(),
    gairmets: { 0: unavailable(), 3: unavailable(), 6: unavailable() },
    pirepWorld: unavailable()
  };

  it('sets isError when TAF, SIGMET, G-AIRMET and PIREPs all failed', async () => {
    const { result, text } = await render({ station: 'KJFK' }, kjfk(ALL_FAILED).service);
    expect(result.isError).toBe(true);
    expect(part(text, '### SIGMETs')).toBe(`SIGMETs could not be retrieved (${UNAVAILABLE_LINE}). This is not an all-clear.`);
    expect(part(text, '### G-AIRMETs')).toBe(`G-AIRMETs could not be retrieved (${UNAVAILABLE_LINE}). This is not an all-clear.`);
  });

  const survivors: Array<[string, Partial<FakeResponses>]> = [
    ['TAF', { tafByStation: KJFK_TAF }],
    ['SIGMET', { sigmets: [FAR_SIGMET] }],
    ['G-AIRMET', { gairmets: QUIET_GAIRMETS }],
    ['PIREPs', { pirepWorld: [] }]
  ];
  for (const [label, survivor] of survivors) {
    it(`leaves isError absent when three failed and ${label} did not`, async () => {
      const { result } = await render({ station: 'KJFK' }, kjfk({ ...ALL_FAILED, ...survivor }).service);
      expect('isError' in result).toBe(false);
    });
  }

  it('logs no coordinate or station in a hazard or PIREP failure', async () => {
    const warn = vi.spyOn(logger, 'warn');
    await render({ station: 'KJFK' }, kjfk(ALL_FAILED).service);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('KJFK');
    expect(logged).not.toContain('40.6392');
  });
});

// ---------------------------------------------------------------------------
// Diff-review gate rows (claude-MAJOR-5: H13b, H13c, H17). Test-only: each pins behaviour the code
// already has, so a regression at that site goes red.
// ---------------------------------------------------------------------------

describe('get_aviation_weather — diff-review gate rows (claude-MAJOR-5)', () => {
  const leak = () => Object.assign(new Error('EACCES: permission denied, open /srv/weather/x'), { code: 'EACCES' });

  async function asRemote(service: AviationWeatherService) {
    const { store } = countingStore();
    const geocoder = fakeGeocoder({ latitude: 0, longitude: 0, display_name: 'unused' }).geocoder;
    const result = await runWithCallerAudience(true, () => handleGetAviationWeather({ station: 'KJFK' }, service, store, geocoder, clock));
    return result.content[0].text;
  }

  it('H13b: reads a G-AIRMET failure through errorTextForCaller, so a remote caller never sees a runtime error text', async () => {
    const text = await asRemote(kjfk({ gairmets: { ...QUIET_GAIRMETS, 3: leak() } }).service);
    const gairmets = part(text, '### G-AIRMETs');
    expect(text).not.toContain('/srv/weather/x');
    expect(gairmets).toBe(
      [
        `G-AIRMET snapshot valid 2026-11-28 18:00Z (forecast hour +3) could not be retrieved (${REMOTE_INTERNAL_ERROR_MESSAGE}). This is not an all-clear.`,
        DOMAIN
      ].join('\n\n')
    );
  });

  it('H13c: reads a TAF failure through errorTextForCaller, so a remote caller never sees a runtime error text', async () => {
    const text = await asRemote(kjfk({ tafByStation: leak() }).service);
    const tafSection = section(text, '## TAF');
    expect(text).not.toContain('/srv/weather/x');
    expect(tafSection).toMatch(/^## TAF\n\nTAF could not be retrieved \(.+\)\.$/);
  });

  it('H17: an expired own-station TAF is never rendered as the station forecast; the search names the nearest current one', async () => {
    const expiredRaw = 'TAF KJFK 271720Z 2718/2818 18010KT P6SM FEW200';
    const expired = { ...KJFK_TAF, rawTAF: expiredRaw, validTimeTo: epoch('2026-11-28T17:00:00Z') };
    const { fns, service } = kjfk({ tafByStation: expired, tafWorld: [taf('KLGA', 40.7769, -73.874, {})], metar: metar('KLGA') });
    const { text } = await render({ station: 'KJFK' }, service);
    const tafSection = section(text, '## TAF');
    expect(fns.getTafByStation).toHaveBeenCalledWith('KJFK');
    expect(fns.getTafsInBoundingBox).toHaveBeenCalled();
    expect(tafSection.startsWith('## TAF — KLGA Airport (KLGA)\n\n')).toBe(true);
    expect(tafSection).toContain('No current TAF is published for KJFK. The nearest TAF airport is KLGA, ');
    expect(text).not.toContain(expiredRaw);
  });
});

describe('get_aviation_weather — TAF, PIREP and METAR survivors (H16, H12, H15)', () => {
  const EXPIRED_RAW = 'TAF KJFK 271720Z 2718/2818 18010KT P6SM FEW200';
  const EXPIRED = { ...KJFK_TAF, rawTAF: EXPIRED_RAW, validTimeTo: epoch('2026-11-28T17:00:00Z') };

  it.each([
    ['no own-station TAF', null],
    ['an expired own-station TAF', EXPIRED]
  ])('H16: %s runs the search, and a search that lands on the same station still reads as its own TAF', async (_label, tafByStation) => {
    const { fns, service } = kjfk({ tafByStation, tafWorld: [KJFK_TAF] });
    const { text } = await render({ station: 'KJFK' }, service);
    const tafSection = section(text, '## TAF');
    expect(fns.getTafByStation).toHaveBeenCalledWith('KJFK');
    expect(fns.getTafsInBoundingBox).toHaveBeenCalled();
    expect(tafSection.startsWith('## TAF — New York/JF Kennedy Intl (KJFK)\n\n')).toBe(true);
    expect(tafSection).toContain(KJFK_RAW);
    expect(tafSection).not.toContain('No current TAF is published');
    expect(tafSection).not.toContain('nearest TAF airport');
    expect(text).not.toContain('No current TAF is published');
    expect(text).not.toContain('nearest TAF airport');
    if (tafByStation !== null) {
      expect(text).not.toContain(EXPIRED_RAW);
    }
  });

  it('H12: a report returned by both slices at the +-180 edge is listed once', async () => {
    const { fns, service } = atPoint({});
    fns.getPirepsInBoundingBox.mockImplementation(() =>
      Promise.resolve([pirep({ lat: 52.0, lon: 180, rawOb: 'SHARED EDGE REPORT' })])
    );
    const { text } = await render({ latitude: 52.0, longitude: 179.9 }, service);
    const pirepSection = section(text, '## Pilot reports (PIREPs)');
    expect(fns.getPirepsInBoundingBox).toHaveBeenCalledTimes(2);
    expect(pirepSection.split('\n').filter(line => line.startsWith('- **'))).toHaveLength(1);
    expect(text.split('SHARED EDGE REPORT')).toHaveLength(2);
  });

  it('H15: a TAF airport with a non-ICAO identifier gets no METAR lookup and no METAR section', async () => {
    const { fns, service } = atPoint({ tafWorld: [taf('K-1', 40.1, -100, {})], metar: metar('KLGA') });
    const { text } = await render({ latitude: 40, longitude: -100 }, service);
    expect(section(text, '## TAF')).toContain('(K-1)');
    expect(fns.getMetarByStation).not.toHaveBeenCalled();
    expect(text).not.toContain('## Latest METAR');
  });
});

describe('get_aviation_weather — no station and no location', () => {
  const EXPECTED_NO_REFERENCE = [
    'Provide one of: an ICAO station, coordinates (latitude + longitude), a saved location_name, or a city_name.',
    '',
    'Examples:',
    '  - Using an airport: station="KJFK"',
    '  - Using coordinates: latitude=47.6062, longitude=-122.3321',
    '  - Using saved location: location_name="home"',
    '  - Using a city name: city_name="Paris, France"',
    '',
    'Use save_location to save frequently used locations. The server operator can also set the WEATHER_DEFAULT_LOCATION environment variable to supply a fallback location for calls like this one.'
  ].join('\n');

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function refuse(args: unknown) {
    const { fns, service } = atPoint({});
    const { geocode, geocoder } = fakeGeocoder({ latitude: 1, longitude: 2, display_name: 'x' });
    const { store, reads } = countingStore();
    const error = await handleGetAviationWeather(args, service, store, geocoder, clock).then(
      () => undefined,
      (e: unknown) => e
    );
    return { error, fns, geocode, reads };
  }

  it.each([
    ['empty args', {}],
    ['an empty station', { station: '' }],
    ['a blank station', { station: '   ' }],
    ['every location field null', { latitude: null, longitude: null, location_name: null, city_name: null }]
  ])('names station in the error for %s', async (_label, args) => {
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', '');
    const { error, fns, geocode, reads } = await refuse(args);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(EXPECTED_NO_REFERENCE);
    expect(totalCalls(fns)).toBe(0);
    expect(geocode).not.toHaveBeenCalled();
    expect(reads.count).toBe(0);
  });

  it('treats a blank default location as no default', async () => {
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', '   ');
    const { error, fns, geocode, reads } = await refuse({});
    expect((error as Error).message).toBe(EXPECTED_NO_REFERENCE);
    expect(totalCalls(fns)).toBe(0);
    expect(geocode).not.toHaveBeenCalled();
    expect(reads.count).toBe(0);
  });

  it.each([
    ['city_name', { city_name: '   ' }, 'city_name cannot be empty'],
    ['location_name', { location_name: '   ' }, 'location_name cannot be empty']
  ])("keeps the resolver's own error for a blank %s", async (_label, args, expected) => {
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', '');
    const { error, geocode, reads } = await refuse(args);
    expect((error as Error).message).toContain(expected);
    expect((error as Error).message).not.toContain('station');
    expect(geocode).not.toHaveBeenCalled();
    expect(reads.count).toBe(0);
  });

  it.each([
    ['city_name', { city_name: '' }],
    ['location_name', { location_name: '' }],
    ['latitude and longitude', { latitude: '', longitude: '' }]
  ])('names station in the error for an empty %s', async (_label, args) => {
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', '');
    const { error, fns, geocode, reads } = await refuse(args);
    expect((error as Error).message).toBe(EXPECTED_NO_REFERENCE);
    expect(totalCalls(fns)).toBe(0);
    expect(geocode).not.toHaveBeenCalled();
    expect(reads.count).toBe(0);
  });

  it('gives the coordinate refusal, not the station message, for a partial pair', async () => {
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', '');
    const { error } = await refuse({ latitude: 40 });
    const message = (error as Error).message;
    expect(message).toBe(
      'Invalid coordinates: latitude and longitude must both be numbers (received latitude: number, longitude: missing).'
    );
    expect(message).not.toContain('station');
  });

  it.each([['empty args', {}], ['an empty station', { station: '' }]])(
    'a configured default wins for %s',
    async (_label, args) => {
      vi.stubEnv('WEATHER_DEFAULT_LOCATION', '40,-100');
      const { service } = atPoint({});
      const { text } = await render(args, service);
      expect(text).toContain('— server default');
    }
  );
});

// ---------------------------------------------------------------------------
// The live cycle shape (QA gairmet-hour-failure Observation 1): fore 0/3/6 hold C, C+3h and C+6h
// of one cycle, and in the second half of the cycle the current snapshot is fore 3's. With that
// pull failed the answered C+6h match is listed and the part does not call the feed stale.
// ---------------------------------------------------------------------------

describe('get_aviation_weather — a failed G-AIRMET hour that held the current snapshot', () => {
  it('fore 3 failed at C+4h30: lists the C+6h match, then the +3 line, never "not current"', async () => {
    const over = (fore: 0 | 3 | 6) => [gairmet(fore, { coords: stringSquare(40.6, -73.8, 1) })];
    const service = kjfk({ gairmets: { 0: over(0), 3: unavailable(), 6: over(6) } }).service;
    const { store } = countingStore();
    const at = () => new Date(Date.parse(BASE_CYCLE) + 4.5 * 3_600_000);
    const result = await handleGetAviationWeather(
      { station: 'KJFK' },
      service,
      store,
      fakeGeocoder({ latitude: 0, longitude: 0, display_name: 'unused' }).geocoder,
      at
    );
    const text = result.content[0].text;
    const gairmets = part(text, '### G-AIRMETs');
    expect(gairmets).toBe(
      [
        [
          '**IFR (ceiling below 1,000 ft or visibility below 3 SM)** — G-AIRMET SIERRA',
          '**Altitude:** surface–12,000 ft',
          '**Snapshot valid:** 2026-11-28 21:00Z',
          '**Due to:** CIG BLW 010/VIS BLW 3SM BR'
        ].join('\n'),
        `G-AIRMET snapshot valid 2026-11-28 18:00Z (forecast hour +3) could not be retrieved (${UNAVAILABLE_LINE}). This is not an all-clear.`
      ].join('\n\n')
    );
    expect(gairmets).not.toContain('not current');
    expect(gairmets).not.toContain(GAIRMET_CATEGORICAL);
    expect('isError' in result).toBe(false);
  });

  it('primed-cache turnover: fore 0 and 6 answered from cycle 15:00Z, fore 3 failed at 21:02Z: offset-only line (codex-B1)', async () => {
    // At cycle + 6h02 the feed may already serve the next cycle, and cached fore 0 and fore 6 copies
    // of the old one cannot say which cycle the failed fore 3 request was for, so no time is named.
    const over = (fore: 0 | 3 | 6) => [gairmet(fore, { coords: stringSquare(40.6, -73.8, 1) })];
    const service = kjfk({ gairmets: { 0: over(0), 3: unavailable(), 6: over(6) } }).service;
    const { store } = countingStore();
    const result = await handleGetAviationWeather(
      { station: 'KJFK' },
      service,
      store,
      fakeGeocoder({ latitude: 0, longitude: 0, display_name: 'unused' }).geocoder,
      () => new Date('2026-11-28T21:02:00Z')
    );
    const gairmets = part(result.content[0].text, '### G-AIRMETs');
    expect(gairmets).toBe(
      [
        [
          '**IFR (ceiling below 1,000 ft or visibility below 3 SM)** — G-AIRMET SIERRA',
          '**Altitude:** surface–12,000 ft',
          '**Snapshot valid:** 2026-11-28 21:00Z',
          '**Due to:** CIG BLW 010/VIS BLW 3SM BR'
        ].join('\n'),
        `G-AIRMET forecast hour +3 could not be retrieved (${UNAVAILABLE_LINE}). This is not an all-clear.`
      ].join('\n\n')
    );
    expect(gairmets).not.toContain('snapshot valid 2026-11-28 18:00Z');
    expect('isError' in result).toBe(false);
  });
});
