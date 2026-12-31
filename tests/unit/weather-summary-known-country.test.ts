/**
 * Lock: a coordinates-only `get_weather_summary` alerts section routes by its
 * own reverse lookup, then the box fallback. The summary's known-country change
 * (feat/summary-known-country) must leave this path byte-identical, so these
 * literals were captured on the unedited tree and pass unedited after the fix.
 * Drives the real summary and alerts handlers; only services are faked, and the
 * Nominatim fake sits on `reverseCountry`, the seam the handler calls (G70).
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { JmaService, JmaWarningsResult } from '../../src/services/jma.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const BOGOTA = { latitude: 4.711, longitude: -74.0721 };
const AT_SEA = { latitude: 0, longitude: -30 };

const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;

function keylessGoogle(): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => false),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
  } as unknown as GoogleWeatherService;
}

function emptyNational(): NationalCapService {
  return {
    getWarnings: vi.fn(async () => ({
      warnings: [],
      unavailableCount: 0,
      polygonUnavailableCount: 0,
      indexTrimmed: false
    } satisfies NationalCapResult))
  } as unknown as NationalCapService;
}

async function summaryAlerts(
  coords: { latitude: number; longitude: number },
  nominatim: NominatimService,
  national: NationalCapService
): Promise<string> {
  const result = await handleGetWeatherSummary(
    { ...coords, include: ['alerts'] },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    emptyStore,
    emptyGeocoding,
    undefined,
    undefined,
    nominatim,
    keylessGoogle(),
    national
  );
  return result.content[0].text;
}

describe('handleGetWeatherSummary alerts, coordinates only (lock on main)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  });

  it('renders the Colombia honest-empty answer, after one reverse lookup', async () => {
    const nominatim = nominatimAnswering('co');
    const national = emptyNational();

    const text = await summaryAlerts(BOGOTA, nominatim, national);

    expect(text).toContain('Weather Alerts — Colombia');
    expect(national.getWarnings).toHaveBeenCalledWith('co');
    expect(nominatim.reverseCountry).toHaveBeenCalledOnce();
    // Captured from main @ 1fe35a5
    expect(text).toBe([
        '# Weather Summary\n',
        '\n',
        '**Location:** 4.7110, -74.0721\n',
        '\n',
        '**Includes:** alerts\n',
        '\n',
        '---\n',
        '\n',
        '# Weather Alerts — Colombia\n',
        '\n',
        '**Location:** 4.7110, -74.0721\n',
        '\n',
        '✅ **No active weather alerts for your location in Colombia.**\n',
        '\n',
        '*Checked against IDEAM\'s public CAP feed — no active warnings nationwide.*\n',
        '\n',
        '---\n',
        '*Data source: IDEAM (Instituto de Hidrología, Meteorología y Estudios Ambientales), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n',
        '\n',
        '---\n',
        '\n',
        '*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n'
      ].join(''));
  });

  it('renders the not-covered answer for a point at sea, after one reverse lookup', async () => {
    const nominatim = nominatimAnswering(null);
    const national = emptyNational();

    const text = await summaryAlerts(AT_SEA, nominatim, national);

    expect(text).toContain('Weather alerts are not yet available for this location.');
    expect(national.getWarnings).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).toHaveBeenCalledOnce();
    // Captured from main @ 1fe35a5
    expect(text).toBe([
        '# Weather Summary\n',
        '\n',
        '**Location:** 0.0000, -30.0000\n',
        '\n',
        '**Includes:** alerts\n',
        '\n',
        '---\n',
        '\n',
        '# Weather Alerts\n',
        '\n',
        '**Location:** 0.0000, -30.0000\n',
        '\n',
        'Weather alerts are not yet available for this location.\n',
        '\n',
        'No public weather warnings were checked here. **This is not an all-clear.**\n',
        '\n',
        'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n',
        '\n',
        'Current alert coverage: the United States (NOAA National Weather Service), Canada (Environment and Climate Change Canada), the European MeteoAlarm member countries (matched at country level), and — via their national CAP feeds — Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN), Thailand (TMD) and Indonesia (BMKG), matched by alert polygon, and the Philippines (PAGASA), the Solomon Islands (Solomon Islands Meteorological Service), the Turks and Caicos Islands (TCI Emergency Alerts), Botswana (Department of Meteorological Services), Belize (National Meteorological Service), Madagascar (Météo Madagascar), Nigeria (NiMet), Costa Rica (IMN), Ecuador (INAMHI), Panama (IMHPA), Paraguay (DMH-DINAC), Libya (National Meteorological Center), Qatar (Civil Aviation Authority), Bahrain (Meteorological Directorate), Tanzania (Meteorological Authority), Cameroon (National Meteorology Department), Egypt (Meteorological Authority), the Dominican Republic (INDOMET), Algeria (ONM) and India (NDMA SACHET), matched at country level; Malaysia (MET Malaysia, its national list), matched at country level; and Japan (JMA), matched to your point by warning area.\n',
        '\n',
        '---\n',
        '\n',
        '*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n'
      ].join(''));
  });
});

// ---------------------------------------------------------------------------
// Parity: for a known country, the summary routes as `get_alerts` does (G19).
// The Nominatim fake answers `null` (the 200 error-body case), so a route that
// still reads the reverse lookup would fall to the box fallback or not-covered.
// Fakes are copied here, not imported from another test file.
// ---------------------------------------------------------------------------

interface Place {
  name: string;
  latitude: number;
  longitude: number;
  country_code: string;
}

const SEATTLE: Place = { name: 'Seattle, WA', latitude: 47.6062, longitude: -122.3321, country_code: 'US' };
const TORONTO: Place = { name: 'Toronto, ON', latitude: 43.6532, longitude: -79.3832, country_code: 'CA' };
const PARIS: Place = { name: 'Paris, France', latitude: 48.8566, longitude: 2.3522, country_code: 'FR' };
const BOGOTA_PLACE: Place = { name: 'Bogota, Colombia', latitude: 4.711, longitude: -74.0721, country_code: 'CO' };
const MONTERREY: Place = { name: 'Monterrey, Mexico', latitude: 25.6866, longitude: -100.3161, country_code: 'MX' };
const TOKYO: Place = { name: 'Tokyo, Japan', latitude: 35.6762, longitude: 139.6503, country_code: 'JP' };
const SYDNEY: Place = { name: 'Sydney, Australia', latitude: -33.8688, longitude: 151.2093, country_code: 'AU' };

interface Fakes {
  noaa: NOAAService;
  geomet: GeoMetService;
  meteoalarm: MeteoAlarmService;
  national: NationalCapService;
  jma: JmaService;
  google: GoogleWeatherService;
  nominatim: NominatimService;
}

function makeFakes(googleKey: boolean): Fakes {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ updated: '2026-12-04T11:00:00Z', features: [] }))
    } as unknown as NOAAService,
    geomet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    meteoalarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    national: emptyNational(),
    jma: {
      getWarnings: vi.fn(async (officeCode: string) => ({
        officeCode,
        indexStale: false,
        indexClockUnknown: false,
        indexTrimmed: false,
        indexUnparsedEntries: 0,
        document: { publishingOffice: '気象庁', areas: [{ code: '130010', name: 'テスト地方', kinds: [] }] }
      } satisfies JmaWarningsResult))
    } as unknown as JmaService,
    google: {
      isKeyAvailable: vi.fn(() => googleKey),
      getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
    } as unknown as GoogleWeatherService,
    nominatim: nominatimAnswering(null)
  };
}

function storeWith(place: Place): LocationStore {
  return {
    get: vi.fn((alias: string) => (alias === 'place'
      ? {
          name: place.name,
          latitude: place.latitude,
          longitude: place.longitude,
          country_code: place.country_code,
          saved_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z'
        }
      : undefined)),
    getAll: vi.fn(() => ({}))
  } as unknown as LocationStore;
}

function geocodingWith(place: Place): GeocodingService {
  return {
    geocode: vi.fn(async () => [{
      latitude: place.latitude,
      longitude: place.longitude,
      display_name: place.name,
      country_code: place.country_code
    }])
  } as unknown as GeocodingService;
}

const SUMMARY_HEADER = '**Includes:** alerts\n\n---\n\n';
const SUMMARY_FOOTER_RULE = '\n\n---\n\n*Composite summary.';

/** The summary's alerts body, cut by anchors, never by `---` (providers emit their own rules). */
function summaryAlertsBody(text: string): string {
  const start = text.indexOf(SUMMARY_HEADER);
  const end = text.lastIndexOf(SUMMARY_FOOTER_RULE);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return text.slice(start + SUMMARY_HEADER.length, end).trim();
}

/** `get_alerts` prepends one `**Location:** …` line for a named or default location. */
function standaloneBody(text: string): string {
  const match = /^\*\*Location:\*\* [^\n]*\n\n/.exec(text);
  expect(match).not.toBeNull();
  return text.slice(match![0].length).trim();
}

interface ParityResult {
  standalone: string;
  summary: string;
  fakes: Fakes;
}

interface RunOptions {
  /** What the reverse lookup answers (default `null`, the 200 error-body case). */
  reverse?: string | null;
  /** Replaces the empty national CAP fake. */
  national?: NationalCapService;
  /** Passed to both tools; absent, `get_alerts` gets `'summary'` and the summary its default. */
  detail?: string;
}

async function runBoth(
  place: Place,
  locationArgs: Record<string, unknown>,
  googleKey: boolean,
  geocoding?: GeocodingService,
  options: RunOptions = {}
): Promise<ParityResult> {
  const fakes = makeFakes(googleKey);
  if (options.reverse !== undefined) {
    fakes.nominatim = nominatimAnswering(options.reverse);
  }
  if (options.national) {
    fakes.national = options.national;
  }
  const store = storeWith(place);
  const geo = geocoding ?? ({ geocode: vi.fn(async () => []) } as unknown as GeocodingService);
  const summaryDetail = options.detail === undefined ? {} : { detail: options.detail };

  const alerts = await handleGetAlerts(
    { ...locationArgs, detail: options.detail ?? 'summary' },
    fakes.noaa, store, geo, fakes.meteoalarm, fakes.geomet, fakes.nominatim,
    fakes.google, fakes.national, fakes.jma
  );
  const summary = await handleGetWeatherSummary(
    { ...locationArgs, ...summaryDetail, include: ['alerts'] },
    fakes.noaa, {} as unknown as OpenMeteoService, {} as unknown as NCEIService,
    store, geo, fakes.meteoalarm, fakes.geomet, fakes.nominatim,
    fakes.google, fakes.national, fakes.jma
  );
  return {
    standalone: standaloneBody(alerts.content[0].text),
    summary: summaryAlertsBody(summary.content[0].text),
    fakes
  };
}

interface Route {
  title: string;
  place: Place;
  googleKey: boolean;
  /** The route's own heading or attribution: both renders must carry it (G10). */
  marker: string;
  called: (f: Fakes) => unknown;
}

const ROUTES: Route[] = [
  { title: 'NOAA', place: SEATTLE, googleKey: false,
    marker: '*Data source: NOAA National Weather Service*', called: f => f.noaa.getAlerts },
  { title: 'GeoMet', place: TORONTO, googleKey: false,
    marker: '*Data source: Environment and Climate Change Canada (MSC GeoMet). Alert content shown unaltered.*', called: f => f.geomet.getAlerts },
  { title: 'MeteoAlarm', place: PARIS, googleKey: false,
    marker: '*Data source: EUMETNET – MeteoAlarm (national warnings: Météo-France). Alerts shown unmodified as issued; times as published.*', called: f => f.meteoalarm.getWarnings },
  { title: 'national CAP', place: BOGOTA_PLACE, googleKey: false,
    marker: 'Weather Alerts — Colombia', called: f => f.national.getWarnings },
  { title: 'national CAP inside the US box', place: MONTERREY, googleKey: false,
    marker: 'Weather Alerts — Mexico', called: f => f.national.getWarnings },
  { title: 'JMA', place: TOKYO, googleKey: false,
    marker: '*出典：気象庁ホームページ (Source: Japan Meteorological Agency Homepage) — https://www.jma.go.jp/bosai/warning/*', called: f => f.jma.getWarnings },
  { title: 'Google', place: SYDNEY, googleKey: true,
    marker: 'Source: Includes weather data from Google', called: f => f.google.getPublicAlerts },
  { title: 'not covered', place: SYDNEY, googleKey: false,
    marker: 'Weather alerts are not yet available for Australia.', called: f => f.google.isKeyAvailable }
];

const PHRASE_STANDALONE = 'may not affect place.';
const PHRASE_SUMMARY = 'may not affect your exact location.';

describe('handleGetWeatherSummary alerts, saved location: parity with get_alerts (G19)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(ROUTES)('routes $title as get_alerts does, with no reverse lookup', async (route) => {
    const { standalone, summary, fakes } = await runBoth(route.place, { location_name: 'place' }, route.googleKey);

    // Positive control (G10): the route's own text is present on both sides.
    expect(standalone).toContain(route.marker);
    expect(summary).toContain(route.marker);
    expect(route.called(fakes)).toHaveBeenCalled();
    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();

    let left = standalone;
    if (route.title === 'MeteoAlarm') {
      // Each side names its own subject in the coverage note (alertsHandler.ts:501).
      expect(left).toContain(PHRASE_STANDALONE);
      expect(summary).toContain(PHRASE_SUMMARY);
      left = left.replace(PHRASE_STANDALONE, PHRASE_SUMMARY);
    }
    expect(summary).toBe(left);
  });
});

describe('handleGetWeatherSummary alerts, other location sources: parity with get_alerts', () => {
  const ENV_KEY = 'WEATHER_DEFAULT_LOCATION';
  let savedEnv: string | undefined;

  beforeEach(() => {
    savedEnv = process.env[ENV_KEY];
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  });

  afterEach(() => {
    if (savedEnv === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = savedEnv;
    }
    vi.useRealTimers();
  });

  it('routes a geocoded city_name by its country_code, with no reverse lookup', async () => {
    const geo = geocodingWith(BOGOTA_PLACE);
    const { standalone, summary, fakes } = await runBoth(
      BOGOTA_PLACE, { city_name: 'Bogota parity city' }, false, geo
    );

    expect(geo.geocode).toHaveBeenCalled();
    expect(standalone).toContain('Weather Alerts — Colombia');
    expect(summary).toContain('Weather Alerts — Colombia');
    expect(fakes.national.getWarnings).toHaveBeenCalledWith('co');
    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(summary).toBe(standalone);
  });

  it('routes the WEATHER_DEFAULT_LOCATION saved alias by its country_code, with no reverse lookup', async () => {
    process.env[ENV_KEY] = 'place';
    const { standalone, summary, fakes } = await runBoth(BOGOTA_PLACE, {}, false);

    expect(standalone).toContain('Weather Alerts — Colombia');
    expect(summary).toContain('Weather Alerts — Colombia');
    expect(fakes.national.getWarnings).toHaveBeenCalledWith('co');
    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(summary).toBe(standalone);
  });
});

// ---------------------------------------------------------------------------
// codex-B1: a blank saved country code is absent. A hand-edited
// `locations.json` can hold `"  "`; both tools then take the reverse lookup and
// the box fallback, as main's summary did, never the not-covered answer.
// ---------------------------------------------------------------------------

const BLANK_CODE = '  ';

describe('handleGetWeatherSummary and get_alerts, saved blank country_code (codex-B1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const BLANK_ROUTES: Array<{
    title: string;
    place: Place;
    reverse: string;
    marker: string;
    called: (f: Fakes) => unknown;
  }> = [
    { title: 'a US point to NOAA', place: { ...SEATTLE, country_code: BLANK_CODE }, reverse: 'us',
      marker: '*Data source: NOAA National Weather Service*', called: f => f.noaa.getAlerts },
    { title: 'Bogotá to Colombia', place: { ...BOGOTA_PLACE, country_code: BLANK_CODE }, reverse: 'co',
      marker: '# Weather Alerts — Colombia', called: f => f.national.getWarnings }
  ];

  it.each(BLANK_ROUTES)('routes $title through the reverse lookup on both tools', async (route) => {
    const { standalone, summary, fakes } = await runBoth(
      route.place, { location_name: 'place' }, false, undefined, { reverse: route.reverse }
    );

    // Positive control (G10): the route's own text is present on both sides.
    expect(standalone).toContain(route.marker);
    expect(summary).toContain(route.marker);
    expect(standalone).not.toContain('Weather alerts are not yet available');
    expect(summary).not.toContain('Weather alerts are not yet available');
    expect(route.called(fakes)).toHaveBeenCalledTimes(2);
    // One reverse lookup per tool: the blank code counted as absent on both.
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(2);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledWith(route.place.latitude, route.place.longitude);
    expect(summary).toBe(standalone);
  });

  it('routes a padded valid code by that code, with no reverse lookup (control)', async () => {
    const { standalone, summary, fakes } = await runBoth(
      { ...BOGOTA_PLACE, country_code: ' co ' }, { location_name: 'place' }, false, undefined, { reverse: 'us' }
    );

    expect(standalone).toContain('# Weather Alerts — Colombia');
    expect(summary).toContain('# Weather Alerts — Colombia');
    expect(fakes.national.getWarnings).toHaveBeenCalledWith('co');
    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(summary).toBe(standalone);
  });
});

// ---------------------------------------------------------------------------
// codex-M1: parity with an active warning, where `detail` changes the render.
// Quiet fixtures render the same at every detail, so a summary that forwarded a
// different `detail` to its alerts call would pass them (G19 extension).
// ---------------------------------------------------------------------------

/** An IDEAM warning whose ring covers Bogotá, active at the pinned clock. */
const BOGOTA_WARNING: NationalCapWarning = {
  identifier: 'CO-PARITY-1',
  status: 'Actual',
  msgType: 'Alert',
  references: [],
  event: 'Fixture Flood Warning',
  severity: 'Severe',
  urgency: 'Expected',
  certainty: 'Likely',
  sent: '2026-12-04T06:00:00+00:00',
  expires: '2026-12-05T06:00:00+00:00',
  headline: 'Fixture flood received',
  description: 'Fixture river rising.',
  instruction: 'Move to higher ground.',
  senderName: 'IDEAM',
  areaDesc: ['Bogota'],
  polygons: [[[4.0, -75.0], [4.0, -73.5], [5.5, -73.5], [5.5, -75.0], [4.0, -75.0]]],
  countryCode: 'co'
};

function nationalWithBogotaWarning(): NationalCapService {
  return {
    getWarnings: vi.fn(async () => ({
      warnings: [BOGOTA_WARNING],
      unavailableCount: 0,
      polygonUnavailableCount: 0,
      indexTrimmed: false
    } satisfies NationalCapResult))
  } as unknown as NationalCapService;
}

const COUNTS_ONLY = 'Counts only at detail="summary".';
const WARNING_HEADLINE = '**Headline:** Fixture flood received';

describe('handleGetWeatherSummary alerts, active warning: parity with get_alerts at each detail (codex-M1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders counts on both sides at the default summary detail', async () => {
    const { standalone, summary, fakes } = await runBoth(
      BOGOTA_PLACE, { location_name: 'place' }, false, undefined, { national: nationalWithBogotaWarning() }
    );

    expect(standalone).toContain('# Weather Alerts — Colombia');
    expect(standalone).toContain(COUNTS_ONLY);
    expect(summary).toContain(COUNTS_ONLY);
    expect(standalone).not.toContain(WARNING_HEADLINE);
    expect(summary).not.toContain(WARNING_HEADLINE);
    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(summary).toBe(standalone);
  });

  it('renders the warning block on both sides at standard detail', async () => {
    const { standalone, summary, fakes } = await runBoth(
      BOGOTA_PLACE, { location_name: 'place' }, false, undefined,
      { national: nationalWithBogotaWarning(), detail: 'standard' }
    );

    expect(standalone).toContain('# Weather Alerts — Colombia');
    expect(standalone).toContain(WARNING_HEADLINE);
    expect(summary).toContain(WARNING_HEADLINE);
    expect(standalone).not.toContain(COUNTS_ONLY);
    expect(summary).not.toContain(COUNTS_ONLY);
    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(summary).toBe(standalone);
  });
});
