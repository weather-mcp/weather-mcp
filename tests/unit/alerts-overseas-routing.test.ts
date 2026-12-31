/**
 * get_alerts in the overseas territories of France, the Netherlands and Norway (plan-meteoalarm-overseas).
 *
 * OSM gives these places the code of their parent state, and the parent's MeteoAlarm feed covers only the
 * European part. So the feed is not asked, no answer carries a ✅, and the text says what was not checked.
 * The codes are what production gets: Nominatim `reverse`, `zoom=3`, 2026-12-24 (G48, G207).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering, nominatimFailing } from '../helpers/nominatimFakes.js';

type Point = { latitude: number; longitude: number };
type Result = Awaited<ReturnType<typeof handleGetAlerts>>;

const REUNION: Point = { latitude: -20.88, longitude: 55.45 };
const BONAIRE: Point = { latitude: 12.15, longitude: -68.27 };
const LONGYEARBYEN: Point = { latitude: 78.22, longitude: 15.65 };
const CLIPPERTON: Point = { latitude: 10.3, longitude: -109.22 };
const PARIS: Point = { latitude: 48.86, longitude: 2.35 };
const AMSTERDAM: Point = { latitude: 52.37, longitude: 4.9 };
const TROMSO: Point = { latitude: 69.65, longitude: 18.96 };
const SYDNEY: Point = { latitude: -33.87, longitude: 151.21 };

const COVERAGE =
  'Current alert coverage: the United States (NOAA National Weather Service), Canada (Environment and Climate Change Canada), the European MeteoAlarm member countries (matched at country level), and — via their national CAP feeds — Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN), Thailand (TMD) and Indonesia (BMKG), matched by alert polygon, and the Philippines (PAGASA), the Solomon Islands (Solomon Islands Meteorological Service), the Turks and Caicos Islands (TCI Emergency Alerts), Botswana (Department of Meteorological Services), Belize (National Meteorological Service), Madagascar (Météo Madagascar), Nigeria (NiMet), Costa Rica (IMN), Ecuador (INAMHI), Panama (IMHPA), Paraguay (DMH-DINAC), Libya (National Meteorological Center), Qatar (Civil Aviation Authority), Bahrain (Meteorological Directorate), Tanzania (Meteorological Authority), Cameroon (National Meteorology Department), Egypt (Meteorological Authority), the Dominican Republic (INDOMET), Algeria (ONM) and India (NDMA SACHET), matched at country level; Malaysia (MET Malaysia, its national list), matched at country level; and Japan (JMA), matched to your point by warning area.\n';

const WMO =
  'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n\n';
const REUNION_TEXT =
  '# Weather Alerts\n\n**Location:** -20.8800, 55.4500\n\n' +
  'Weather alerts are not yet available for Réunion.\n\n' +
  'The MeteoAlarm feed for France covers only mainland France and Corsica, so no warnings were checked here. **This is not an all-clear.** Official warnings: Météo-France, https://vigilance.meteofrance.fr/fr/la-reunion\n\n' +
  WMO +
  COVERAGE;
const BONAIRE_TEXT =
  '# Weather Alerts\n\n**Location:** 12.1500, -68.2700\n\n' +
  'Weather alerts are not yet available for Bonaire.\n\n' +
  'The MeteoAlarm feed for the Netherlands covers only the European Netherlands, so no warnings were checked here. **This is not an all-clear.** Official warnings: KNMI, https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/caribisch-nederland\n\n' +
  WMO +
  COVERAGE;
const LONGYEARBYEN_TEXT =
  '# Weather Alerts\n\n**Location:** 78.2200, 15.6500\n\n' +
  'Weather alerts are not yet available for Svalbard.\n\n' +
  'The MeteoAlarm feed for Norway covers only mainland Norway and its coastal waters, so no warnings were checked here. **This is not an all-clear.** Official warnings: MET Norway, https://www.yr.no/en/weather-warnings\n\n' +
  WMO +
  COVERAGE;
const CLIPPERTON_TEXT =
  '# Weather Alerts\n\n**Location:** 10.3000, -109.2200\n\n' +
  'Weather alerts are not yet available for this part of France.\n\n' +
  'The MeteoAlarm feed for France covers only mainland France and Corsica, so no warnings were checked here. **This is not an all-clear.**\n\n' +
  WMO +
  COVERAGE;

const GOOGLE_HEADLINE = 'ℹ️ **No active alerts listed for this location via the Google Weather API.**';
const GOOGLE_ALL_CLEAR = '✅ **No active weather alerts found for this location via the Google Weather API.**';
const GOOGLE_NOT_COVERED =
  'ℹ️ **No alert coverage for this location.**\n\nThe Google Weather API does not cover this area, so **this is not an all-clear** — no check for active weather could be made here. A national or local weather service may still be issuing warnings.';
const REUNION_NOTE =
  '*This server does not read the official warnings for Réunion itself, so this is not an all-clear. Official warnings: Météo-France, https://vigilance.meteofrance.fr/fr/la-reunion*';
const LONGYEARBYEN_NOTE =
  '*This server does not read the official warnings for Svalbard itself, so this is not an all-clear. Official warnings: MET Norway, https://www.yr.no/en/weather-warnings*';
const CLIPPERTON_NOTE =
  '*This server does not read the official warnings for this part of France itself, so this is not an all-clear.*';

const ONE_ALERT: GoogleWeatherAlert = {
  alertId: 'a1',
  alertTitle: { text: 'Cyclone Warning', languageCode: 'en' },
  eventType: 'TROPICAL_CYCLONE_WARNING',
  areaName: 'La Réunion',
  description: 'Violent winds expected.',
  severity: 'EXTREME',
  startTime: '2026-12-24T02:00:00Z',
  expirationTime: '2026-12-24T08:00:00Z',
  timezoneOffset: '14400s',
};

type GoogleState = 'empty' | 'alert' | 'notcovered' | 'keyless';

function makeGoogle(state: GoogleState): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => state !== 'keyless'),
    getPublicAlerts: vi.fn(async () => ({
      alerts: state === 'alert' ? [ONE_ALERT] : [],
      covered: state !== 'notcovered',
    })),
  } as unknown as GoogleWeatherService;
}

function makeMeteoAlarm(): MeteoAlarmService {
  return { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
}

const noNoaa = {} as unknown as NOAAService;
const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const noGeocoding = {} as GeocodingService;

interface Services {
  meteoAlarm?: MeteoAlarmService;
  nominatim: NominatimService;
  google?: GoogleWeatherService;
  store?: LocationStore;
  geocoding?: GeocodingService;
}

function alerts(args: Record<string, unknown>, s: Services): Promise<Result> {
  return handleGetAlerts(
    args,
    noNoaa,
    s.store ?? emptyStore,
    s.geocoding ?? noGeocoding,
    s.meteoAlarm,
    undefined, // geoMet
    s.nominatim,
    s.google
  );
}

const textOf = (r: { content: Array<{ text?: string }> }): string => r.content[0]?.text ?? '';

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('an overseas place with no Google key', () => {
  it.each([
    ['Réunion', 'fr', REUNION, REUNION_TEXT],
    ['Bonaire', 'nl', BONAIRE, BONAIRE_TEXT],
    ['Longyearbyen', 'no', LONGYEARBYEN, LONGYEARBYEN_TEXT],
    ['Clipperton', 'fr', CLIPPERTON, CLIPPERTON_TEXT],
  ] as const)('%s (%s): the exact answer, and MeteoAlarm is not asked', async (_place, code, point, expected) => {
    const meteoAlarm = makeMeteoAlarm();
    const result = await alerts({ ...point }, { meteoAlarm, nominatim: nominatimAnswering(code) });

    expect(textOf(result)).toBe(expected);
    expect(textOf(result)).not.toContain('✅');
    expect('isError' in result).toBe(false);
    expect(meteoAlarm.getWarnings).not.toHaveBeenCalled();
  });

  it('Réunion with no MeteoAlarm service passed gives the same answer', async () => {
    const result = await alerts({ ...REUNION }, { nominatim: nominatimAnswering('fr') });
    expect(textOf(result)).toBe(REUNION_TEXT);
  });

  it('a Google service without a key is not asked', async () => {
    const google = makeGoogle('keyless');
    const result = await alerts({ ...REUNION }, { nominatim: nominatimAnswering('fr'), google });
    expect(textOf(result)).toBe(REUNION_TEXT);
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
  });
});

describe('an overseas place with a Google key', () => {
  const PLACES = [
    ['Réunion', 'fr', REUNION, '# Weather Alerts — Réunion\n\n**Location:** -20.8800, 55.4500\n\n', REUNION_NOTE],
    ['Longyearbyen', 'no', LONGYEARBYEN, '# Weather Alerts — Svalbard\n\n**Location:** 78.2200, 15.6500\n\n', LONGYEARBYEN_NOTE],
    ['Clipperton', 'fr', CLIPPERTON, '# Weather Alerts — this part of France\n\n**Location:** 10.3000, -109.2200\n\n', CLIPPERTON_NOTE],
  ] as const;

  describe.each(PLACES)('%s', (_place, code, point, head, note) => {
    async function ask(state: GoogleState, args: Record<string, unknown> = {}): Promise<string> {
      const meteoAlarm = makeMeteoAlarm();
      const google = makeGoogle(state);
      const result = await alerts({ ...point, ...args }, { meteoAlarm, nominatim: nominatimAnswering(code), google });
      expect(google.getPublicAlerts).toHaveBeenCalledExactlyOnceWith(point.latitude, point.longitude);
      expect(meteoAlarm.getWarnings).not.toHaveBeenCalled();
      expect('isError' in result).toBe(false);
      expect(textOf(result)).not.toContain('✅');
      return textOf(result);
    }

    it('covered and empty: the headline and the note, no all-clear', async () => {
      const text = await ask('empty');
      expect(text.startsWith(`${head}${GOOGLE_HEADLINE}\n\n${note}\n\n*Coverage note:`)).toBe(true);
      expect(text).not.toContain('severeweather.wmo.int');
    });

    it.each(['summary', 'standard', 'full'])('one alert at detail %s: the note follows the count line', async (detail) => {
      const text = await ask('alert', { detail });
      expect(text.startsWith(`${head}⚠️ **1 active alert found**\n\n${note}\n\n`)).toBe(true);
      expect(text.split(note)).toHaveLength(2);
    });

    it('not covered by Google: the note follows its paragraph', async () => {
      const text = await ask('notcovered');
      expect(text.startsWith(`${head}${GOOGLE_NOT_COVERED}\n\n${note}\n\n${WMO}*Coverage note:`)).toBe(true);
    });
  });

  it('a Google failure propagates', async () => {
    const google = {
      isKeyAvailable: () => true,
      getPublicAlerts: async () => {
        throw new Error('Google Weather is down');
      },
    } as unknown as GoogleWeatherService;
    await expect(
      alerts({ ...REUNION }, { meteoAlarm: makeMeteoAlarm(), nominatim: nominatimAnswering('fr'), google })
    ).rejects.toThrow('Google Weather is down');
  });
});

describe('places that keep their answer', () => {
  it.each([
    ['Paris', 'fr', PARIS],
    ['Amsterdam', 'nl', AMSTERDAM],
    ['Tromsø', 'no', TROMSO],
  ] as const)('%s asks MeteoAlarm once and never Google, key or no key', async (_place, code, point) => {
    const meteoAlarm = makeMeteoAlarm();
    const google = makeGoogle('empty');
    const result = await alerts({ ...point }, { meteoAlarm, nominatim: nominatimAnswering(code), google });

    expect(meteoAlarm.getWarnings).toHaveBeenCalledExactlyOnceWith(code);
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    if (code === 'nl') {
      // The Netherlands is read from MeteoAlarm's short list, which never supports an all-clear.
      expect(textOf(result)).not.toContain('✅');
      expect(textOf(result)).toContain('This is not an all-clear.');
    } else {
      expect(textOf(result)).toContain('✅');
    }
  });

  it('Sydney with an empty Google answer keeps its all-clear', async () => {
    const result = await alerts({ ...SYDNEY }, { nominatim: nominatimAnswering('au'), google: makeGoogle('empty') });
    expect(textOf(result)).toContain(`# Weather Alerts — Australia\n\n**Location:** -33.8700, 151.2100\n\n${GOOGLE_ALL_CLEAR}\n\n*Coverage note:`);
  });
});

/** A store that holds one alias. */
function storeWith(alias: string, entry: Record<string, unknown>): LocationStore {
  return {
    get: vi.fn((key: string) => (key === alias ? entry : undefined)),
    getAll: vi.fn(() => ({ [alias]: entry })),
  } as unknown as LocationStore;
}

/** A Réunion place saved with the given country code, whatever wrote it. */
const savedReunion = (country_code: string): LocationStore =>
  storeWith('island', { name: 'Saint-Denis', ...REUNION, country_code });

/** A saved place is shown by its alias. */
const SAVED_LINE = '**Location:** island (-20.8800, 55.4500)\n\n';

describe('a saved or geocoded place gets the answer of its coordinates (D7)', () => {
  it.each(['FR', 'fr ', 'RE'])('saved with country_code %j', async (code) => {
    const nominatim = nominatimAnswering('fr');
    const meteoAlarm = makeMeteoAlarm();
    const store = savedReunion(code);

    const keyless = await alerts({ location_name: 'island' }, { meteoAlarm, nominatim, store });
    expect(textOf(keyless)).toBe(`${SAVED_LINE}${REUNION_TEXT}`);

    const keyed = await alerts({ location_name: 'island' }, { meteoAlarm, nominatim, store, google: makeGoogle('empty') });
    const byPoint = await alerts({ ...REUNION }, { meteoAlarm, nominatim: nominatimAnswering('fr'), google: makeGoogle('empty') });
    expect(textOf(keyed)).toBe(`${SAVED_LINE}${textOf(byPoint)}`);
    expect(textOf(keyed)).toContain(`${GOOGLE_HEADLINE}\n\n${REUNION_NOTE}`);
    expect(textOf(keyed)).not.toContain('✅');

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(meteoAlarm.getWarnings).not.toHaveBeenCalled();
  });

  it('a city_name that the Open-Meteo geocoder answers with RE', async () => {
    const nominatim = nominatimAnswering('fr');
    const geocoding = {
      geocode: vi.fn(async () => [{ ...REUNION, display_name: 'Saint-Denis', country_code: 'RE' }]),
    } as unknown as GeocodingService;
    // A place name no other row uses: the geocode cache is shared by the module (G189).
    const result = await alerts(
      { city_name: 'Saint-Denis overseas routing row' },
      { meteoAlarm: makeMeteoAlarm(), nominatim, geocoding }
    );
    expect(textOf(result)).toBe(`**Location:** Saint-Denis (-20.8800, 55.4500)\n\n${REUNION_TEXT}`);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('a saved BV keeps its own name and gets the Norway paragraph with no service', async () => {
    const store = storeWith('bouvet', { name: 'Bouvet', latitude: -54.42, longitude: 3.36, country_code: 'BV' });
    const text = textOf(await alerts({ location_name: 'bouvet' }, { nominatim: nominatimAnswering('no'), store }));

    expect(text).toContain('Weather alerts are not yet available for Bouvet Island.\n\n');
    // The name alone proves nothing: the region name of the raw code is the same.
    expect(text).toContain(
      '\n\nThe MeteoAlarm feed for Norway covers only mainland Norway and its coastal waters, so no warnings were checked here. **This is not an all-clear.**\n\n'
    );
    expect(text).not.toContain('Official warnings: ');
    expect(text.split(WMO)).toHaveLength(2);
  });
});

describe('get_weather_summary at Réunion (G19)', () => {
  /** The alerts section alone, between the summary's header block and its footer. */
  function alertsSection(summary: string): string {
    const headMark = '**Includes:** alerts\n\n---\n\n';
    const start = summary.indexOf(headMark);
    const end = summary.lastIndexOf('\n\n---\n\n*Composite summary.');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return summary.slice(start + headMark.length, end);
  }

  async function section(args: Record<string, unknown>, google: GoogleWeatherService): Promise<string> {
    const meteoAlarm = makeMeteoAlarm();
    const result = await handleGetWeatherSummary(
      { ...args, include: ['alerts'] },
      noNoaa,
      {} as never, // openMeteo — no section uses it
      {} as never, // ncei
      savedReunion('RE'),
      noGeocoding,
      meteoAlarm,
      undefined, // geoMet
      nominatimAnswering('fr'),
      google
    );
    expect(meteoAlarm.getWarnings).not.toHaveBeenCalled();
    return alertsSection(textOf(result));
  }

  it.each([
    ['coordinates', { ...REUNION }],
    ['a saved RE', { location_name: 'island' }],
  ])('by %s: the overseas answer, with and without a key', async (_how, args) => {
    const keyless = await section(args, makeGoogle('keyless'));
    expect(keyless).toBe(REUNION_TEXT.trim());

    const keyed = await section(args, makeGoogle('empty'));
    expect(keyed).toContain(`# Weather Alerts — Réunion\n`);
    expect(keyed).toContain(`${GOOGLE_HEADLINE}\n\n${REUNION_NOTE}`);
    expect(keyed).not.toContain('✅');
  });
});

describe('a failed country lookup at Réunion is unchanged (D8)', () => {
  const LOOKUP_NOTE =
    '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*';

  it('without a key: "this location" and the lookup note', async () => {
    const text = textOf(await alerts({ ...REUNION }, { meteoAlarm: makeMeteoAlarm(), nominatim: nominatimFailing() }));
    expect(text).toBe(
      '# Weather Alerts\n\n**Location:** -20.8800, 55.4500\n\n' +
        'Weather alerts are not yet available for this location.\n\n' +
        'No public weather warnings were checked here. **This is not an all-clear.** The country of this point could not be looked up. If it is in one of the areas below, ask again in a few minutes.\n\n' +
        'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n\n' +
        `${COVERAGE}\n${LOOKUP_NOTE}\n`
    );
  });

  it("with a key: Google's unknown-country note", async () => {
    const text = textOf(
      await alerts({ ...REUNION }, { meteoAlarm: makeMeteoAlarm(), nominatim: nominatimFailing(), google: makeGoogle('empty') })
    );
    expect(text.startsWith(
      `# Weather Alerts\n\n**Location:** -20.8800, 55.4500\n\n${LOOKUP_NOTE}\n\n${GOOGLE_HEADLINE}\n\n*The country of this point is not known, so`
    )).toBe(true);
    expect(text).not.toContain('Réunion');
    expect(text).not.toContain('✅');
  });
});
