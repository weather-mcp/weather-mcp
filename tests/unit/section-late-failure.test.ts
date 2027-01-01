/**
 * An automatic section that fails past its wait, before the timer's callback can run, writes one line: the
 * expired one (G293). One row for each section that uses `runBoundedSection`. No timer fires here: the fake
 * source moves the clock, as synchronous work does.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { buildAqhiSection } from '../../src/handlers/aqhiSection.js';
import { buildCityForecastSection } from '../../src/handlers/cityForecastSection.js';
import { resolveDroughtLine } from '../../src/handlers/droughtMonitorLine.js';
import { resolveDroughtOutlookLine } from '../../src/handlers/droughtOutlookLine.js';
import { buildEaRainSection } from '../../src/handlers/eaRainSection.js';
import { buildFrenchGaugeSection } from '../../src/handlers/frenchGaugeSection.js';
import { buildGermanGaugeSection } from '../../src/handlers/germanGaugeSection.js';
import { buildMalaysiaForecastSection } from '../../src/handlers/malaysiaForecastSection.js';
import { buildNationalGaugeSection } from '../../src/handlers/nationalGaugeSection.js';
import { buildRipCurrentBlock } from '../../src/handlers/ripCurrentSection.js';
import { buildSingaporeAirSection } from '../../src/handlers/singaporeAirSection.js';
import { buildSingaporeForecastSection } from '../../src/handlers/singaporeForecastSection.js';
import { buildSingaporeSection } from '../../src/handlers/singaporeSection.js';
import { buildSmhiSection } from '../../src/handlers/smhiSection.js';
import { fetchSmokeForecast } from '../../src/handlers/smokeSection.js';
import { fetchSnowpackSection } from '../../src/handlers/snowpackSection.js';
import { buildCzechGaugeSection } from '../../src/handlers/czechGaugeSection.js';
import { buildSwedishFlowSection } from '../../src/handlers/swedishFlowSection.js';
import { buildSwobSection } from '../../src/handlers/swobSection.js';
import { austrianStationHistory, belgianStationHistory, czechStationHistory, danishStationHistory, estonianStationHistory, finnishStationHistory, germanStationHistory, japaneseStationHistory, slovenianStationHistory, startStationHistory } from '../../src/handlers/stationHistorySection.js';
import { startMeasuredNearby } from '../../src/handlers/measuredNearbySection.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import { parseUsdmCountyRows } from '../../src/utils/droughtMonitor.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { parseSnotelData, parseSnotelStations, type SnotelSiteData } from '../../src/utils/snowpack.js';

const prefs = IMPERIAL_PREFERENCES;
let now: number;
let info: MockInstance;
let warn: MockInstance;

beforeEach(() => {
  now = 1000;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T06:00:00Z'));
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  info = vi.spyOn(logger, 'info').mockImplementation(() => {});
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A reader that takes `ms` of clock and then fails with an error that nobody logged. */
const failAfter = (ms: number) => async (): Promise<never> => {
  now += ms;
  throw new Error('late');
};

type Read = () => Promise<never>;
/** Name, the label in its log lines, the service, how many files it reads (one warn each), the call. */
const SECTIONS: Array<[string, string, string, number, (read: Read) => Promise<string>]> = [
  ['aqhi', 'AQHI section', 'EcccAqhi', 1, read =>
    buildAqhiSection({ getStations: read } as never, undefined, 43.65, -79.38, 'ca')],
  ['german gauges', 'German river gauge section', 'PEGELONLINE', 1, read =>
    buildGermanGaugeSection({ getStationsNear: read } as never, undefined, 50.94, 6.96, 'de', prefs, 'standard')],
  ['french gauges', 'French river gauge section', 'HubEau', 1, read =>
    buildFrenchGaugeSection({ getStationsNear: read } as never, undefined, 48.85, 2.35, 'fr', prefs, 'standard')],
  ['swedish river flow', 'Swedish river flow section', 'SmhiHydro', 1, read =>
    buildSwedishFlowSection({ getLatestFlow: read } as never, undefined, 56.0294, 14.1567, 'se', prefs, 'standard')],
  ['czech gauges', 'Czech river gauge section', 'ChmiRivers', 1, read =>
    buildCzechGaugeSection({ getStations: read } as never, undefined, 50.0755, 14.4378, 'cz', prefs, 'standard')],
  // The list and the values are started together: the first failure ends the section, and the second is handled.
  ['swiss gauges', 'Swiss river gauge section', 'FoenRivers', 1, read =>
    buildNationalGaugeSection([{ country: 'ch', getStations: read, getReadings: read }], undefined, 46.948, 7.4474, 'ch', prefs, 'standard')],
  ['latvian gauges', 'Latvian river gauge section', 'LvgmcRivers', 1, read =>
    buildNationalGaugeSection([{ country: 'lv', getStations: read, getReadings: read }], undefined, 55.8747, 26.5362, 'lv', prefs, 'standard')],
  ['singapore air', 'Singapore air quality section', 'NEA', 2, read =>
    buildSingaporeAirSection({ getPsi: read, getPm25: read }, undefined, 1.35, 103.82, 'sg', prefs)],
  ['singapore', 'Singapore readings section', 'NEA', 4, read =>
    buildSingaporeSection({ getWbgt: read, getRainfall: read, getTemperature: read, getHumidity: read }, undefined, 1.35, 103.82, 'sg', prefs)],
  ['canadian stations', 'Canadian station section', 'EcccSwob', 1, read =>
    buildSwobSection({ getReadingsNear: read }, undefined, 43.65, -79.38, 'ca', prefs)],
  ['smoke', 'Smoke forecast section', 'NwsSmoke', 1, async read =>
    (await fetchSmokeForecast({ getForecast: read }, 39.74, -104.99, 'us')) === null ? '' : 'a run'],
  ['malaysia', 'Malaysian forecast section', 'MetMalaysia', 1, read =>
    buildMalaysiaForecastSection({ service: { getDistrictForecasts: read } } as never, 1.553, 110.359, 'my', 7, prefs)],
  ['city forecast', 'Canadian city forecast section', 'EcccCityForecast', 1, read =>
    buildCityForecastSection({ service: { getForecastsNear: read } } as never, 45.4215, -75.6972, 'ca', 7, prefs)],
  ['singapore two-hour forecast', 'Singapore two-hour forecast section', 'NeaTwoHour', 1, read =>
    buildSingaporeForecastSection({ service: { getForecast: read } } as never, 1.325, 103.9289, 'sg', prefs)],
  ['rip current', 'Rip current section', 'NOAA', 1, read =>
    buildRipCurrentBlock({ getPointData: read } as never, 26.7153, -80.0364, 'us', 'America/New_York')],
  ['swedish stations', 'Swedish station section', 'SMHI', 2, read =>
    buildSmhiSection({ getStations: read } as never, undefined, 59.3293, 18.0686, '2026-12-01', '2026-12-10', 'se', prefs)],
  ['english rain', 'English rain section', 'EnvironmentAgencyRain', 1, read =>
    buildEaRainSection({ getStations: read } as never, undefined, 54.6013, -3.1347, 'gb', '2026-12-21', '2026-12-21', prefs)],
  // Its wait starts with the elevation, after the read has started, so the fake must fail a turn later.
  ['measured stations', 'Measured station section', 'GeoSphere', 1, async read => {
    const source = { getReadingsNear: () => Promise.resolve().then(read) };
    const finish = startMeasuredNearby({ fmi: source, dmi: source, geosphere: source, smhi: source, meteoswiss: source, dwd: source, arso: source, chmi: source, lvgmc: source, rmi: source, knmi: source, metno: source, southtyrol: source, trentino: source }, undefined, 48.21, 16.37, 'at');
    return (await finish?.(171)) === null ? '' : 'in hand';
  }],
  // In two boxes: the country is looked up before the read.
  ['measured stations in two boxes', 'Measured station section', 'SMHI', 1, async read => {
    const source = { getReadingsNear: () => Promise.resolve().then(read) };
    const sources = { fmi: source, dmi: source, geosphere: source, smhi: source, meteoswiss: source, dwd: source, arso: source, chmi: source, lvgmc: source, rmi: source, knmi: source, metno: source, southtyrol: source, trentino: source };
    const finish = startMeasuredNearby(sources, { reverseCountry: async () => 'se' } as never, 55.605, 13.0038, undefined);
    return (await finish?.(10)) === null ? '' : 'in hand';
  }],
  ['measured stations in Riga', 'Measured station section', 'LVGMC', 1, async read => {
    const source = { getReadingsNear: () => Promise.resolve().then(read) };
    const sources = { fmi: source, dmi: source, geosphere: source, smhi: source, meteoswiss: source, dwd: source, arso: source, chmi: source, lvgmc: source, rmi: source, knmi: source, metno: source, southtyrol: source, trentino: source };
    const finish = startMeasuredNearby(sources, { reverseCountry: async () => 'lv' } as never, 56.95, 24.11, undefined);
    return (await finish?.(7)) === null ? '' : 'in hand';
  }],
  ['measured stations in Oslo', 'Measured station section', 'MetNoStations', 1, async read => {
    const source = { getReadingsNear: () => Promise.resolve().then(read) };
    const sources = { fmi: source, dmi: source, geosphere: source, smhi: source, meteoswiss: source, dwd: source, arso: source, chmi: source, lvgmc: source, rmi: source, knmi: source, metno: source, southtyrol: source, trentino: source };
    const finish = startMeasuredNearby(sources, undefined, 59.91, 10.75, 'no');
    return (await finish?.(26)) === null ? '' : 'in hand';
  }],
  // Its wait starts with the elevation, after the list has been asked for, so the fake must fail a turn later.
  ['austrian station history', 'Austrian station history section', 'GeoSphere', 1, read => {
    const source = { getStations: () => Promise.resolve().then(read), getDays: read };
    return startStationHistory(
      austrianStationHistory(source), { latitude: 48.21, longitude: 16.37, countryCode: 'at' },
      { startDate: '2026-12-01', endDate: '2026-12-10' }, async () => ({ countryCode: 'at', lookupFailed: false }), prefs
    ).finish(171);
  }],
  ['german station history', 'German station history section', 'DWD', 1, read => {
    const source = { getStations: () => Promise.resolve().then(read), getIndex: read, getRecent: read, getHistorical: read };
    return startStationHistory(
      germanStationHistory(source), { latitude: 52.52, longitude: 13.41, countryCode: 'de' },
      { startDate: '2026-12-01', endDate: '2026-12-10' }, async () => ({ countryCode: 'de', lookupFailed: false }), prefs
    ).finish(36);
  }],
  ['belgian station history', 'Belgian station history section', 'RMI', 1, read => {
    const source = { getStations: () => Promise.resolve().then(read), getDays: read };
    return startStationHistory(
      belgianStationHistory(source), { latitude: 50.85, longitude: 4.35, countryCode: 'be' },
      { startDate: '2026-12-01', endDate: '2026-12-10' }, async () => ({ countryCode: 'be', lookupFailed: false }), prefs
    ).finish(28);
  }],
  ['czech station history', 'Czech station history section', 'CHMI', 1, read => {
    const source = {
      getPlaces: () => Promise.resolve().then(read), getTemperatureStations: read, getPrecipitationStations: read,
      getMonthFiles: read, getHistory: read, getMonth: read
    };
    return startStationHistory(
      czechStationHistory(source), { latitude: 50.09, longitude: 14.42, countryCode: 'cz' },
      { startDate: '2026-12-01', endDate: '2026-12-10' }, async () => ({ countryCode: 'cz', lookupFailed: false }), prefs
    ).finish(192);
  }],
  ['finnish station history', 'Finnish station history section', 'FMI', 1, read => {
    const source = { getStations: () => Promise.resolve().then(read), getDays: read };
    return startStationHistory(
      finnishStationHistory(source), { latitude: 60.17, longitude: 24.94, countryCode: 'fi' },
      { startDate: '2026-12-01', endDate: '2026-12-10' }, async () => ({ countryCode: 'fi', lookupFailed: false }), prefs
    ).finish(15);
  }],
  ['danish station history', 'Danish station history section', 'DMI', 1, read => {
    const source = { getStations: () => Promise.resolve().then(read), getDays: read, getHours: read };
    return startStationHistory(
      danishStationHistory(source), { latitude: 55.68, longitude: 12.57, countryCode: 'dk' },
      { startDate: '2026-12-01', endDate: '2026-12-10' }, async () => ({ countryCode: 'dk', lookupFailed: false }), prefs
    ).finish(10);
  }],
  ['slovenian station history', 'Slovenian station history section', 'ARSO', 1, read => {
    const source = { getStations: () => Promise.resolve().then(read), getDays: read };
    return startStationHistory(
      slovenianStationHistory(source), { latitude: 46.05, longitude: 14.51, countryCode: 'si' },
      { startDate: '2026-12-01', endDate: '2026-12-10' }, async () => ({ countryCode: 'si', lookupFailed: false }), prefs
    ).finish(300);
  }],
  ['estonian station history', 'Estonian station history section', 'Keskkonnaagentuur', 1, read => {
    const source = { getStations: () => Promise.resolve().then(read), getDays: read };
    return startStationHistory(
      estonianStationHistory(source), { latitude: 58.38, longitude: 26.73, countryCode: 'ee' },
      { startDate: '2026-12-01', endDate: '2026-12-10' }, async () => ({ countryCode: 'ee', lookupFailed: false }), prefs
    ).finish(60);
  }],
  // Its list is in the code: a read is a page, of the two stations that are tried.
  ['japanese station history', 'Japanese station history section', 'JmaDaily', 2, read =>
    startStationHistory(
      japaneseStationHistory({ getMonth: read }), { latitude: 34.69, longitude: 135.5, countryCode: 'jp' },
      { startDate: '2026-12-01', endDate: '2026-12-10' }, async () => ({ countryCode: 'jp', lookupFailed: false }), prefs
    ).finish(20)],
  // The maps fail, not the county: the county line owns that warning.
  ['drought outlook', 'Drought outlook line', 'CpcDroughtOutlook', 2, read =>
    resolveDroughtOutlookLine({ getMonthly: read, getSeasonal: read }, { getCountyFips: async () => '08031' }, 39.74, -104.99, 'us')]
];

describe.each(SECTIONS)('%s', (_name, label, service, files, build) => {
  it('a failure past the wait writes the expired line only', async () => {
    expect(await build(failAfter(60_000))).toBe('');
    expect(info.mock.calls).toEqual([[`${label} omitted: wait expired`, { service }]]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a failure inside the wait writes its own warn and no expired line', async () => {
    expect(await build(failAfter(0))).toBe('');
    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(files);
    for (const [text, fields] of warn.mock.calls) {
      expect(text).toBe(`${label} omitted`);
      expect(fields).toMatchObject({ service });
    }
  });
});

describe('aqhi, a line written on the way', () => {
  it('no current content stays the only line, also when the clock passes the limit while it is written', async () => {
    info.mockImplementation(() => { now += 60_000; });
    const stations = [{ id: 'FAFFD', name: 'Toronto', latitude: 43.65, longitude: -79.38 }];
    const none = async (): Promise<unknown> => ({ type: 'FeatureCollection', features: [], numberMatched: 0, numberReturned: 0 });
    const service = { getStations: async () => ({ stations }), getLatestObservation: none, getLatestPeriodForecast: none };
    expect(await buildAqhiSection(service as never, undefined, 43.65, -79.38, 'ca')).toBe('');
    expect(info.mock.calls.map(c => c[0])).toEqual(['AQHI section omitted: no current content']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a country lookup that fails after the wait is neither logged as a failure nor unhandled', async () => {
    const stations = [{ id: 'FAFFD', name: 'Toronto', latitude: 43.65, longitude: -79.38 }];
    const nominatim = { reverseCountry: failAfter(60_000) };
    expect(await buildAqhiSection({ getStations: async () => ({ stations }) } as never, nominatim as never, 43.65, -79.38, undefined)).toBe('');
    expect(info.mock.calls.filter(c => String(c[0]).includes('AQHI'))).toEqual([['AQHI section omitted: wait expired', { service: 'EcccAqhi' }]]);
    // The country resolver's own line, and nothing from the section (G244).
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain('AQHI');
  });
});

describe('rip current, beyond the shared rows', () => {
  const expiredLine = [['Rip current section omitted: wait expired', { service: 'NOAA' }]];
  const points = { properties: { cwa: 'MFL', forecastZone: 'https://api.weather.gov/zones/forecast/FLZ168', timeZone: 'America/New_York' } };
  const build = (source: object): Promise<string> =>
    buildRipCurrentBlock(source as never, 26.7153, -80.0364, 'us', 'America/New_York');

  /** `/points` answers 404 after `ms` of clock: the expected answer outside the NWS. */
  const notFoundAfter = (ms: number) => ({
    getPointData: async (): Promise<never> => {
      now += ms;
      throw new DataNotFoundError('NOAA', 'no such point');
    }
  });

  it('a 404 inside the wait writes nothing', async () => {
    expect(await build(notFoundAfter(0))).toBe('');
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('a 404 past the wait writes the expired line only', async () => {
    expect(await build(notFoundAfter(60_000))).toBe('');
    expect(info.mock.calls).toEqual(expiredLine);
    expect(warn).not.toHaveBeenCalled();
  });

  /** The Miami forecast. Reading its text takes `ms` of clock, so that time passes inside the parse. */
  const parseTaking = (ms: number) => {
    const { issuanceTime, productText } = JSON.parse(
      readFileSync(new URL('../fixtures/nws-surf-zone/mfl.json', import.meta.url), 'utf8')
    ) as { issuanceTime: string; productText: string };
    vi.setSystemTime(Date.parse(issuanceTime) + 5 * 60_000);
    const product = { issuanceTime, get productText() { now += ms; return productText; } };
    return { getPointData: async () => points, getLatestTextProduct: async () => product };
  };

  it('a text that is finished past the wait is not shown', async () => {
    expect(await build(parseTaking(60_000))).toBe('');
    expect(info.mock.calls).toEqual(expiredLine);
    expect(warn).not.toHaveBeenCalled();
  });

  it('control: the same text inside the wait is shown', async () => {
    expect(await build(parseTaking(0))).toContain('**Rip current risk');
    expect(info).not.toHaveBeenCalled();
  });
});

describe('swedish stations, a line written on the way', () => {
  it('a list that fails inside the wait has its warn, and a later expiry still has its line', async () => {
    const getStations = async (element: string): Promise<never> => {
      if (element === 'precip') now += 60_000;
      throw new Error('late');
    };
    expect(await buildSmhiSection({ getStations } as never, undefined, 59.3293, 18.0686, '2026-12-01', '2026-12-10', 'se', prefs)).toBe('');
    expect(warn.mock.calls.map(c => c[0])).toEqual(['Swedish station section omitted']);
    expect(info.mock.calls).toEqual([['Swedish station section omitted: wait expired', { service: 'SMHI' }]]);
  });
});

describe('snowpack', () => {
  const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
  const list = parseSnotelStations(fixture('snotel-stations-20261129.json'));
  const copper = parseSnotelData(fixture('snotel-data-415-CO-20261129.json'), '415:CO:SNTL')!;
  const expiredLine = [['SNOTEL snowpack section omitted: wait expired', { service: 'SNOTEL' }]];
  const unavailable = 'SNOTEL snowpack unavailable; section omitted';
  type Source = Parameters<typeof fetchSnowpackSection>[0];
  /** Breckenridge, Colorado: Copper Mountain is the nearest site. */
  const build = (source: Source, latitude = 39.4817, longitude = -106.0384): Promise<string> =>
    fetchSnowpackSection(source, latitude, longitude, prefs, Date.UTC(2026, 10, 30, 15));
  const withData = (data: SnotelSiteData | undefined, ms = 0): Source => ({
    getStations: async () => list,
    getSiteData: async () => { now += ms; return data; }
  });

  it.each<[string, (read: Read) => Source]>([
    ['site list', read => ({ getStations: read, getSiteData: async () => copper })],
    ['site data', read => ({ getStations: async () => list, getSiteData: read })]
  ])('a failed %s: the expired line only past the wait, its own warn once inside it', async (_name, source) => {
    expect(await build(source(failAfter(60_000)))).toBe('');
    expect(info.mock.calls).toEqual(expiredLine);
    expect(warn).not.toHaveBeenCalled();

    info.mockClear();
    warn.mockImplementation(() => { now += 60_000; });
    expect(await build(source(failAfter(0)))).toBe('');
    expect(warn.mock.calls).toEqual([[unavailable, { service: 'SNOTEL', errorClass: 'Error' }]]);
    expect(info).not.toHaveBeenCalled();
  });

  it('a failure that the service logged writes no line inside the wait', async () => {
    const logged = async (): Promise<never> => {
      const error = new Error('logged');
      markLogged(error);
      throw error;
    };
    expect(await build({ getStations: logged, getSiteData: logged })).toBe('');
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it.each<[string, SnotelSiteData | undefined]>([
    ['no-data', undefined],
    ['no-swe', { ...copper, swe: undefined }],
    ['unknown-unit', { ...copper, swe: undefined, unknownUnit: true }]
  ])('%s stays the only line, also when the clock passes the limit while it is written', async (reason, data) => {
    warn.mockImplementation(() => { now += 60_000; });
    expect(await build(withData(data))).toBe('');
    expect(warn.mock.calls).toEqual([[unavailable, { service: 'SNOTEL', reason }]]);
    expect(info).not.toHaveBeenCalled();
  });

  it('a text finished past the limit, before the timer ran, is shown', async () => {
    expect(await build(withData(copper, 60_000))).toContain('## Mountain Snowpack (SNOTEL)');
    expect(info).not.toHaveBeenCalled();
  });

  it('a point outside the box starts no timer, sends no request and writes no line', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const source = { getStations: vi.fn(async () => list), getSiteData: vi.fn(async () => copper) };
    expect(await build(source, 41.8781, -87.6298)).toBe('');
    expect(timer).not.toHaveBeenCalled();
    expect(source.getStations).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();

    // Control: a point inside starts one.
    expect(await build(source)).not.toBe('');
    expect(timer).toHaveBeenCalledTimes(1);
  });
});

describe('drought line', () => {
  const rows = parseUsdmCountyRows(readFileSync(new URL('../fixtures/usdm-county-17031.json', import.meta.url), 'utf8'));
  const expiredLine = [['US Drought Monitor line omitted: wait expired', { service: 'USDM' }]];
  const failed = 'US Drought Monitor lookup failed; omitting the drought line';
  const mapDate = Date.UTC(2026, 10, 24);
  const DAY = 86_400_000;
  interface Source { getCountyFips: () => Promise<string | null>; getCountyRows: () => Promise<typeof rows> }
  /** Chicago, two days after the newest map of the fixture. */
  const build = (source: Source, code?: unknown, latitude = 41.8781, longitude = -87.6298, nowMs = mapDate + 2 * DAY): Promise<string> =>
    resolveDroughtLine(source as never, latitude, longitude, code as string | undefined, nowMs);
  const withRows = (answer: typeof rows, ms = 0): Source => ({
    getCountyFips: async () => '17031',
    getCountyRows: async () => { now += ms; return answer; }
  });

  it.each<[string, string, (ms: number) => Source]>([
    ['county', 'Census', ms => ({ getCountyFips: failAfter(ms), getCountyRows: async () => rows })],
    ['statistics', 'USDM', ms => ({ getCountyFips: async () => '17031', getCountyRows: failAfter(ms) })],
    // Shares that contradict each other: the summary refuses the row.
    ['parse', 'USDM', ms => withRows([{ ...rows[0]!, d0: 10, d1: 20 }], ms)]
  ])('a failure at %s: the expired line only past the wait, its own warn once inside it', async (stage, service, source) => {
    expect(await build(source(60_000))).toBe('');
    expect(info.mock.calls).toEqual(expiredLine);
    expect(warn).not.toHaveBeenCalled();

    info.mockClear();
    warn.mockImplementation(() => { now += 60_000; });
    expect(await build(source(0))).toBe('');
    expect(warn.mock.calls).toEqual([[failed, { service, stage, errorType: 'Error', securityEvent: true }]]);
    expect(info).not.toHaveBeenCalled();
  });

  it('a failure that the service logged writes no line inside the wait', async () => {
    const logged = async (): Promise<never> => {
      const error = new Error('logged');
      markLogged(error);
      throw error;
    };
    expect(await build({ getCountyFips: logged, getCountyRows: logged })).toBe('');
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('a stale map stays the only line, also when the clock passes the limit while it is written', async () => {
    warn.mockImplementation(() => { now += 60_000; });
    expect(await build(withRows(rows), undefined, 41.8781, -87.6298, mapDate + 15 * DAY)).toBe('');
    expect(warn.mock.calls).toEqual([
      ['US Drought Monitor map is stale; omitting the drought line', { service: 'USDM', stage: 'stale', errorType: 'stale' }]
    ]);
    expect(info).not.toHaveBeenCalled();
  });

  it('a text finished past the limit, before the timer ran, is shown', async () => {
    expect(await build(withRows(rows, 60_000))).toContain('Cook County, IL');
    expect(info).not.toHaveBeenCalled();
  });

  it.each<[string, number, number, string | undefined]>([
    ['Athens', 37.9838, 23.7275, undefined],
    ['a US point with the code of Greece', 41.8781, -87.6298, 'gr']
  ])('%s starts no timer, sends no request and writes no line', async (_name, latitude, longitude, code) => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const source = { getCountyFips: vi.fn(async () => '17031'), getCountyRows: vi.fn(async () => rows) };
    expect(await build(source, code, latitude, longitude)).toBe('');
    expect(timer).not.toHaveBeenCalled();
    expect(source.getCountyFips).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();

    // Control: Chicago starts one.
    expect(await build(source)).not.toBe('');
    expect(timer).toHaveBeenCalledTimes(1);
  });

  it.each<[string, unknown]>([['a number', 5], ['null', null], ['an object', { code: 'us' }]])(
    'a stored country code that is %s counts as absent',
    async (_name, code) => {
      expect(await build(withRows(rows), code)).toContain('Cook County, IL');
    }
  );
});
