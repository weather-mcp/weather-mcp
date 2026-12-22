/**
 * An automatic section that fails past its wait, before the timer's callback can run, writes one line: the
 * expired one (G293). One row for each section that uses `runBoundedSection`. No timer fires here: the fake
 * source moves the clock, as synchronous work does.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { buildAqhiSection } from '../../src/handlers/aqhiSection.js';
import { buildGermanGaugeSection } from '../../src/handlers/germanGaugeSection.js';
import { buildMalaysiaForecastSection } from '../../src/handlers/malaysiaForecastSection.js';
import { buildSingaporeAirSection } from '../../src/handlers/singaporeAirSection.js';
import { buildSingaporeSection } from '../../src/handlers/singaporeSection.js';
import { buildSwobSection } from '../../src/handlers/swobSection.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import { logger } from '../../src/utils/logger.js';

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
const SECTIONS: Array<[string, string, string, (read: Read) => Promise<string>]> = [
  ['aqhi', 'AQHI section', 'EcccAqhi', read =>
    buildAqhiSection({ getStations: read } as never, undefined, 43.65, -79.38, 'ca')],
  ['german gauges', 'German river gauge section', 'PEGELONLINE', read =>
    buildGermanGaugeSection({ getStationsNear: read } as never, undefined, 50.94, 6.96, 'de', prefs, 'standard')],
  ['singapore air', 'Singapore air quality section', 'NEA', read =>
    buildSingaporeAirSection({ getPsi: read, getPm25: read }, undefined, 1.35, 103.82, 'sg', prefs)],
  ['singapore', 'Singapore readings section', 'NEA', read =>
    buildSingaporeSection({ getWbgt: read, getRainfall: read, getTemperature: read, getHumidity: read }, undefined, 1.35, 103.82, 'sg', prefs)],
  ['canadian stations', 'Canadian station section', 'EcccSwob', read =>
    buildSwobSection({ getReadingsNear: read }, undefined, 43.65, -79.38, 'ca', prefs)],
  ['malaysia', 'Malaysian forecast section', 'MetMalaysia', read =>
    buildMalaysiaForecastSection({ service: { getDistrictForecasts: read } } as never, 1.553, 110.359, 'my', 7, prefs)]
];

describe.each(SECTIONS)('%s', (_name, label, service, build) => {
  it('a failure past the wait writes the expired line only', async () => {
    expect(await build(failAfter(60_000))).toBe('');
    expect(info.mock.calls).toEqual([[`${label} omitted: wait expired`, { service }]]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a failure inside the wait writes its own warn and no expired line', async () => {
    expect(await build(failAfter(0))).toBe('');
    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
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
    expect(info.mock.calls.map(c => c[0]).concat(warn.mock.calls.map(c => c[0]))).toHaveLength(1);
  });

  it('a country lookup that fails after the wait is neither logged as a failure nor unhandled', async () => {
    const stations = [{ id: 'FAFFD', name: 'Toronto', latitude: 43.65, longitude: -79.38 }];
    const nominatim = { reverseCountry: failAfter(60_000) };
    expect(await buildAqhiSection({ getStations: async () => ({ stations }) } as never, nominatim as never, 43.65, -79.38, undefined)).toBe('');
    expect(info.mock.calls.filter(c => String(c[0]).includes('AQHI'))).toEqual([['AQHI section omitted: wait expired', { service: 'EcccAqhi' }]]);
  });
});
