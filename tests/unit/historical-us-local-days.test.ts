/**
 * Recent US past weather reads a date as a day of the place: the range that NOAA is asked for, the
 * 7-day rule, the refusal of a date that has not begun there, and the rows that come back.
 *
 * Driven through handleGetHistoricalWeather (G45) with only `Date` faked. Every instant is a literal,
 * never built from the constant that it tests (G160). The section entry points are the real ones behind
 * a spy: two of them can start without calling their service, so a service spy alone cannot show that a
 * section did not start.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from 'luxon';

vi.mock('../../src/handlers/stormReportsSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/stormReportsSection.js')>();
  return { ...actual, resolveStormReportsSection: vi.fn(actual.resolveStormReportsSection) };
});
vi.mock('../../src/handlers/observedDaysSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/observedDaysSection.js')>();
  return { ...actual, resolveObservedDaysSection: vi.fn(actual.resolveObservedDaysSection) };
});
vi.mock('../../src/handlers/smhiSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/smhiSection.js')>();
  return { ...actual, buildSmhiSection: vi.fn(actual.buildSmhiSection) };
});
vi.mock('../../src/handlers/meteoSwissSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/meteoSwissSection.js')>();
  return { ...actual, startMeteoSwissSection: vi.fn(actual.startMeteoSwissSection) };
});
vi.mock('../../src/handlers/eaRainSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/eaRainSection.js')>();
  return { ...actual, buildEaRainSection: vi.fn(actual.buildEaRainSection) };
});

import { ApiConstants } from '../../src/config/displayThresholds.js';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';
import { CallerInputError, DataNotFoundError } from '../../src/errors/ApiError.js';
import { buildEaRainSection } from '../../src/handlers/eaRainSection.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { startMeteoSwissSection } from '../../src/handlers/meteoSwissSection.js';
import { resolveObservedDaysSection } from '../../src/handlers/observedDaysSection.js';
import { buildSmhiSection } from '../../src/handlers/smhiSection.js';
import { resolveStormReportsSection } from '../../src/handlers/stormReportsSection.js';
import { logger } from '../../src/utils/logger.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';

const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const PHOENIX = { latitude: 33.4484, longitude: -112.074 };
const HONOLULU = { latitude: 21.3069, longitude: -157.8583 };
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const MEXICO_CITY = { latitude: 19.4326, longitude: -99.1332 };

const SECTION_ENTRIES = [resolveStormReportsSection, resolveObservedDaysSection, buildSmhiSection, startMeteoSwissSection, buildEaRainSection];

const REFUSED_24_DECEMBER =
  'Start date (2026-12-24) cannot be in the future. The current date at this location is 2026-12-23 (America/Denver).';

/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
const norm = (s: string): string => s.replace(/[\u202F\u00A0]/g, ' ');

function makeSpies(features: unknown[] = []) {
  return {
    noaa: { getHistoricalObservations: vi.fn().mockResolvedValue({ features }) },
    openMeteo: {
      getHistoricalWeather: vi.fn().mockResolvedValue({
        latitude: 39.74, longitude: -104.99, elevation: 1600, hourly: { time: ['2026-12-17T00:00'], temperature_2m: [5] },
      }),
      getArchiveZone: vi.fn(async (latitude: number, longitude: number) => guessTimezoneFromCoords(latitude, longitude)),
      getWeatherDescription: vi.fn(() => 'Clear sky'),
    },
    geocode: vi.fn(),
    spc: { getStormReports: vi.fn().mockResolvedValue({ status: 'not-published' }) },
    acis: { findObservedStations: vi.fn().mockResolvedValue([]), getObservedDays: vi.fn() },
    smhi: { getStations: vi.fn(), getFile: vi.fn() },
    nominatim: { reverseCountry: vi.fn() },
    swiss: { getStations: vi.fn(), getInventory: vi.fn(), getFile: vi.fn() },
    rain: { getStations: vi.fn(), getReadings: vi.fn() },
  };
}
type Spies = ReturnType<typeof makeSpies>;

/** An archive answer with one row, in UTC: a day on another clock than today's is asked for in UTC. */
const archiveRow = (time: string) => ({ latitude: 39.74, longitude: -104.99, elevation: 1600, hourly: { time: [time], temperature_2m: [5] } });

/** One call at `clock`, with every optional service. */
async function ask(spies: Spies, clock: string, args: Record<string, unknown>): Promise<string> {
  vi.setSystemTime(new Date(clock));
  const result = await handleGetHistoricalWeather(
    args,
    spies.noaa as never,
    spies.openMeteo as never,
    {} as never,
    { geocode: spies.geocode } as never,
    spies.spc as never,
    spies.acis as never,
    spies.smhi as never,
    spies.nominatim as never,
    spies.swiss as never,
    spies.rain as never
  );
  return norm(result.content.map(block => block.text).join('\n'));
}

const days = (start_date: string, end_date: string = start_date) => ({ start_date, end_date });

/** The start and end that NOAA was asked for, once. */
function noaaWindow(spies: Spies): [string, string] {
  expect(spies.noaa.getHistoricalObservations).toHaveBeenCalledTimes(1);
  expect(spies.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
  const call = spies.noaa.getHistoricalObservations.mock.calls[0] as unknown[];
  return [(call[2] as Date).toISOString(), (call[3] as Date).toISOString()];
}

function expectNoWeatherCall(spies: Spies): void {
  for (const service of [spies.noaa, spies.openMeteo, spies.spc, spies.acis, spies.smhi, spies.nominatim, spies.swiss, spies.rain]) {
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  for (const entry of SECTION_ENTRIES) vi.mocked(entry).mockClear();
  clearCityGeocodeCache();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('D1: the range is made of days of the place', () => {
  it.each([
    ['Denver', DENVER, '2026-12-20T07:00:00.000Z', '2026-12-21T06:59:59.999Z'],
    ['Phoenix', PHOENIX, '2026-12-20T07:00:00.000Z', '2026-12-21T06:59:59.999Z'],
    ['Honolulu', HONOLULU, '2026-12-20T10:00:00.000Z', '2026-12-21T09:59:59.999Z'],
  ])('%s, 20 December', async (_name, place, start, end) => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T04:00:00Z', { ...place, ...days('2026-12-20') });
    expect(noaaWindow(spies)).toEqual([start, end]);
  });

  it('a day of 25 hours: 7 November 2027 in Denver', async () => {
    const spies = makeSpies();
    await ask(spies, '2027-11-08T18:00:00Z', { ...DENVER, ...days('2027-11-07') });
    expect(noaaWindow(spies)).toEqual(['2027-11-07T06:00:00.000Z', '2027-11-08T06:59:59.999Z']);
  });

  it('a day of 23 hours: 14 March 2027 in Denver', async () => {
    const spies = makeSpies();
    await ask(spies, '2027-03-15T18:00:00Z', { ...DENVER, ...days('2027-03-14') });
    expect(noaaWindow(spies)).toEqual(['2027-03-14T07:00:00.000Z', '2027-03-15T05:59:59.999Z']);
  });

  it('an end date of today ends now', async () => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T04:00:00Z', { ...DENVER, ...days('2026-12-22', '2026-12-23') });
    expect(noaaWindow(spies)).toEqual(['2026-12-22T07:00:00.000Z', '2026-12-24T04:00:00.000Z']);
  });

  it('an end date that has not begun at the place ends now and is not refused', async () => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T04:00:00Z', { ...DENVER, ...days('2026-12-23', '2026-12-24') });
    expect(noaaWindow(spies)).toEqual(['2026-12-23T07:00:00.000Z', '2026-12-24T04:00:00.000Z']);
  });
});

describe('D2: the 7-day rule reads the local start', () => {
  it('the rule is 7 days', () => {
    expect(ApiConstants.historicalDataThresholdDays).toBe(7);
  });

  it('Denver, 17 December at 1 ms past 168 hours: the archive', async () => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T07:00:00.001Z', { ...DENVER, ...days('2026-12-17') });
    expect(spies.noaa.getHistoricalObservations).not.toHaveBeenCalled();
    expect(spies.openMeteo.getHistoricalWeather).toHaveBeenCalledTimes(1);
  });

  it.each(['2026-12-24T01:00:00Z', '2026-12-24T06:59:00Z', '2026-12-24T07:00:00Z'])(
    'Denver, 17 December at %s: NOAA',
    async clock => {
      const spies = makeSpies();
      await ask(spies, clock, { ...DENVER, ...days('2026-12-17') });
      expect(noaaWindow(spies)[0]).toBe('2026-12-17T07:00:00.000Z');
    }
  );

  it('Denver, 17 December at 07:01Z: the archive, by calendar date', async () => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T07:01:00Z', { ...DENVER, ...days('2026-12-17', '2026-12-18') });
    expect(spies.noaa.getHistoricalObservations).not.toHaveBeenCalled();
    expect(spies.openMeteo.getHistoricalWeather.mock.calls[0].slice(2, 5)).toEqual(['2026-12-17', '2026-12-18', true]);
  });

  it('the week when clocks go back: 2 November leaves NOAA at 11 PM on 8 November', async () => {
    const before = makeSpies();
    await ask(before, '2027-11-09T05:59:00Z', { ...DENVER, ...days('2027-11-02') });
    expect(noaaWindow(before)[0]).toBe('2027-11-02T06:00:00.000Z');
    const after = makeSpies();
    after.openMeteo.getHistoricalWeather.mockResolvedValue(archiveRow('2027-11-02T12:00'));
    await ask(after, '2027-11-09T06:01:00Z', { ...DENVER, ...days('2027-11-02') });
    expect(after.noaa.getHistoricalObservations).not.toHaveBeenCalled();
    expect(after.openMeteo.getHistoricalWeather).toHaveBeenCalledTimes(1);
  });

  it('the week after clocks go forward: 14 March is still NOAA until 1 AM on 21 March', async () => {
    const before = makeSpies();
    await ask(before, '2027-03-21T06:59:00Z', { ...DENVER, ...days('2027-03-14') });
    expect(noaaWindow(before)[0]).toBe('2027-03-14T07:00:00.000Z');
    const after = makeSpies();
    after.openMeteo.getHistoricalWeather.mockResolvedValue(archiveRow('2027-03-14T12:00'));
    await ask(after, '2027-03-21T07:01:00Z', { ...DENVER, ...days('2027-03-14') });
    expect(after.noaa.getHistoricalObservations).not.toHaveBeenCalled();
    expect(after.openMeteo.getHistoricalWeather).toHaveBeenCalledTimes(1);
  });

  it('a NOAA 404 falls back to the archive with the calendar dates', async () => {
    const spies = makeSpies();
    spies.noaa.getHistoricalObservations.mockRejectedValue(new DataNotFoundError('NOAA', 'no'));
    await ask(spies, '2026-12-24T04:00:00Z', { ...DENVER, ...days('2026-12-20', '2026-12-23') });
    expect(spies.openMeteo.getHistoricalWeather.mock.calls[0].slice(2, 5)).toEqual(['2026-12-20', '2026-12-23', true]);
  });

  // 31 dates across a 25-hour day: the count comes from the calendar, not from the local instants.
  it.each([
    ['31 dates', '2026-10-15', '2026-11-14', true],
    ['32 dates', '2026-10-15', '2026-11-15', false],
    ['33 dates', '2026-10-15', '2026-11-16', false],
  ])('US archive granularity across the autumn clock change: %s', async (_name, start, end, hourly) => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T04:00:00Z', { ...DENVER, ...days(start, end) }).catch(() => undefined);
    expect(spies.openMeteo.getHistoricalWeather.mock.calls[0].slice(2, 5)).toEqual([start, end, hourly]);
  });
});

describe('D3: a start date that has not begun at the place', () => {
  it('is refused before any section or weather request', async () => {
    const spies = makeSpies();
    const error: unknown = await ask(spies, '2026-12-24T04:00:00Z', { ...DENVER, ...days('2026-12-24') }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CallerInputError);
    expect((error as Error).message).toBe(REFUSED_24_DECEMBER);
    for (const entry of SECTION_ENTRIES) expect(entry).not.toHaveBeenCalled();
    expectNoWeatherCall(spies);
  });

  it('control: one minute after local midnight the same call is accepted and starts every section', async () => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T07:01:00Z', { ...DENVER, ...days('2026-12-24') });
    expect(noaaWindow(spies)).toEqual(['2026-12-24T07:00:00.000Z', '2026-12-24T07:01:00.000Z']);
    for (const entry of SECTION_ENTRIES) expect(entry).toHaveBeenCalledTimes(1);
    // Their own date rules: the SPC day starts at 12:00 UTC, so the night so far is in the file of the day before,
    // and the station record ends yesterday UTC.
    expect(spies.spc.getStormReports.mock.calls).toEqual([['2026-12-23']]);
    expect(spies.acis.findObservedStations).not.toHaveBeenCalled();
    // Outside the box around England the rain section ends before any request.
    expect(spies.rain.getStations).not.toHaveBeenCalled();
  });

  it('control: the day before reaches the storm and station services, by calendar date', async () => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T07:01:00Z', { ...DENVER, ...days('2026-12-23') });
    expect(spies.spc.getStormReports).toHaveBeenCalledWith('2026-12-23');
    expect(spies.acis.findObservedStations.mock.calls[0].slice(2, 4)).toEqual(['2026-12-23', '2026-12-23']);
  });

  it('does not apply outside the US box', async () => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T04:00:00Z', { ...LONDON, ...days('2026-12-24') });
    expect(spies.openMeteo.getHistoricalWeather).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Mexico City', MEXICO_CITY, 'America/Mexico_City'],
    ['Honolulu', HONOLULU, 'Pacific/Honolulu'],
  ])('applies outside the US box too, and in every US zone: %s', async (_name, place, zone) => {
    const spies = makeSpies();
    const error: unknown = await ask(spies, '2026-12-24T04:00:00Z', { ...place, ...days('2026-12-24') }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CallerInputError);
    expect((error as Error).message).toBe(
      `Start date (2026-12-24) cannot be in the future. The current date at this location is 2026-12-23 (${zone}).`
    );
    for (const entry of SECTION_ENTRIES) expect(entry).not.toHaveBeenCalled();
    expectNoWeatherCall(spies);
  });

  it('outside the US box a date begins at local midnight exactly too', async () => {
    await expect(ask(makeSpies(), '2026-12-24T05:59:59.999Z', { ...MEXICO_CITY, ...days('2026-12-24') })).rejects.toThrow(CallerInputError);
    const spies = makeSpies();
    await ask(spies, '2026-12-24T06:00:00.000Z', { ...MEXICO_CITY, ...days('2026-12-24') });
    expect(spies.openMeteo.getHistoricalWeather.mock.calls[0].slice(2, 4)).toEqual(['2026-12-24', '2026-12-24']);
    for (const entry of SECTION_ENTRIES) expect(entry).toHaveBeenCalledTimes(1);
  });

  it('a date begins at local midnight exactly, and not 1 ms before', async () => {
    const spies = makeSpies();
    await ask(spies, '2026-12-24T07:00:00.000Z', { ...DENVER, ...days('2026-12-24') });
    expect(noaaWindow(spies)).toEqual(['2026-12-24T07:00:00.000Z', '2026-12-24T07:00:00.000Z']);
    await expect(ask(makeSpies(), '2026-12-24T06:59:59.999Z', { ...DENVER, ...days('2026-12-24') })).rejects.toThrow(REFUSED_24_DECEMBER);
  });

  it('reads the clock after the location resolves', async () => {
    const spies = makeSpies();
    spies.geocode.mockImplementation(async () => {
      vi.setSystemTime(new Date('2026-12-24T07:00:00.100Z'));
      return [{ name: 'Denver', ...DENVER, country_code: 'US' }];
    });
    await ask(spies, '2026-12-24T06:59:59.900Z', { city_name: 'Denver', ...days('2026-12-24') });
    expect(noaaWindow(spies)).toEqual(['2026-12-24T07:00:00.000Z', '2026-12-24T07:00:00.100Z']);
  });
});

/** An observation with a time and nothing else. */
const at = (timestamp: string) => ({ properties: { timestamp } });
/** The headings of the rows, without those of the sections. */
const headings = (text: string): string[] => text.split('\n').filter(line => /^## [A-Z][a-z]{2} \d/.test(line));

describe('D4: a repeated hour names its zone', () => {
  const NOVEMBER = { ...DENVER, ...days('2027-11-07') };
  const CLOCK = '2027-11-08T18:00:00Z';

  it.each([
    ['12h', ['12:55 AM', '1:05 AM MDT', '1:05 AM MST', '2:00 AM']],
    ['24h', ['00:55', '01:05 MDT', '01:05 MST', '02:00']],
  ])('headings, %s', async (time_format, times) => {
    const spies = makeSpies(['2027-11-07T06:55:00Z', '2027-11-07T07:05:00Z', '2027-11-07T08:05:00Z', '2027-11-07T09:00:00Z'].map(at));
    const text = await ask(spies, CLOCK, { ...NOVEMBER, time_format });
    expect(headings(text)).toEqual(times.map(time => `## Nov 7, 2027, ${time}`));
  });

  it('the period of a full answer, and the last observation', async () => {
    const spies = makeSpies(['2027-11-07T08:05:00Z', '2027-11-07T07:55:00Z'].map(at));
    const lines = (await ask(spies, CLOCK, { ...NOVEMBER, limit: 2 })).split('\n');
    expect(lines).toContain('**Rows cover:** Nov 7, 2027, 1:55 AM MDT to Nov 7, 2027, 1:05 AM MST');
    expect(lines).toContain('*Observations end Nov 7, 2027, 1:05 AM MST; the reporting station may have gone offline.*');
  });

  it('no label where clocks do not change, or in the skipped hour', async () => {
    const phoenix = makeSpies([at('2027-11-07T08:05:00Z')]);
    expect(headings(await ask(phoenix, CLOCK, { ...PHOENIX, ...days('2027-11-07') }))).toEqual(['## Nov 7, 2027, 1:05 AM']);
    const march = makeSpies(['2027-03-14T08:55:00Z', '2027-03-14T09:05:00Z'].map(at));
    expect(headings(await ask(march, '2027-03-15T18:00:00Z', { ...DENVER, ...days('2027-03-14') }))).toEqual([
      '## Mar 14, 2027, 1:55 AM',
      '## Mar 14, 2027, 3:05 AM',
    ]);
  });
});

describe('D5: humidity and pressure', () => {
  /** The rows of one observation that has these properties, and the features that NOAA gave. */
  async function row(properties: Record<string, unknown>, args: Record<string, unknown> = {}) {
    const features = [{ properties: { timestamp: '2026-12-21T06:55:00Z', ...properties } }];
    const text = await ask(makeSpies(features), '2026-12-24T04:00:00Z', { ...DENVER, ...days('2026-12-20'), ...args });
    const from = text.indexOf('## Dec 20, 2026, 11:55 PM\n');
    expect(from).toBeGreaterThan(-1);
    return { block: text.slice(from, text.indexOf('\n\n', from)).split('\n').slice(1), features };
  }
  const FULL = {
    temperature: { value: 5, unitCode: 'wmoUnit:degC' },
    textDescription: 'Clear',
    windSpeed: { value: 10, unitCode: 'wmoUnit:km_h-1' },
    relativeHumidity: { value: 23.6, unitCode: 'wmoUnit:percent' },
    seaLevelPressure: { value: 100237, unitCode: 'wmoUnit:Pa' },
  };

  it('both lines follow the wind, imperial and metric', async () => {
    expect((await row(FULL)).block).toEqual([
      '- **Temperature:** 41°F', '- **Conditions:** Clear', '- **Wind:** 6 mph', '- **Humidity:** 24%', '- **Pressure:** 29.60 inHg (sea level)',
    ]);
    expect((await row(FULL, { units: 'metric', time_format: '12h' })).block).toEqual([
      '- **Temperature:** 5°C', '- **Conditions:** Clear', '- **Wind:** 10 km/h', '- **Humidity:** 24%', '- **Pressure:** 1002 hPa (sea level)',
    ]);
  });

  it('a missing value prints no line, and 0 is a value', async () => {
    const base = { textDescription: 'Clear' };
    expect((await row(base)).block).toEqual(['- **Conditions:** Clear']);
    expect((await row({ ...base, relativeHumidity: { value: null }, seaLevelPressure: { value: null } })).block).toEqual(['- **Conditions:** Clear']);
    expect((await row({ ...base, relativeHumidity: { value: 0 } })).block).toEqual(['- **Conditions:** Clear', '- **Humidity:** 0%']);
  });

  it('only the sea-level pressure is read', async () => {
    const barometricPressure = { value: 101325, unitCode: 'wmoUnit:Pa' };
    expect((await row({ barometricPressure, seaLevelPressure: { value: null }, textDescription: 'Clear' })).block).toEqual(['- **Conditions:** Clear']);
    expect((await row({ barometricPressure, seaLevelPressure: FULL.seaLevelPressure })).block).toEqual(['- **Pressure:** 29.60 inHg (sea level)']);
  });

  it('a number that overflows prints no line', async () => {
    // Raw text: JSON.stringify(Infinity) gives null.
    const overflow = JSON.parse(
      '{"temperature":{"value":5,"unitCode":"wmoUnit:degC"},"relativeHumidity":{"value":1e400},"seaLevelPressure":{"value":1e400}}'
    ) as Record<string, unknown>;
    expect(overflow.relativeHumidity).toEqual({ value: Infinity });
    expect((await row(overflow)).block).toEqual(['- **Temperature:** 41°F']);
  });

  it('a value of the wrong type prints no line and is named in the one warn', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const bad = { textDescription: 'Clear', relativeHumidity: { value: '24' }, seaLevelPressure: { value: '100237' } };
      const { block, features } = await row(bad);
      expect(block).toEqual(['- **Conditions:** Clear']);
      expect(warn.mock.calls).toEqual([
        ['NOAA observation fields could not be read; treated as absent', { service: 'NOAA', fields: ['relativeHumidity', 'seaLevelPressure'] }],
      ]);
      expect(features).toEqual([{ properties: { timestamp: '2026-12-21T06:55:00Z', ...bad } }]); // the cached list (G7)
    } finally {
      warn.mockRestore();
    }
  });
});

describe('a day that has just begun and has no report yet', () => {
  const TODAY = { ...DENVER, ...days('2026-12-24') };

  it('says so, with the time at the place, and gives no other reason', async () => {
    const text = await ask(makeSpies(), '2026-12-24T07:07:00Z', TODAY);
    expect(text).toContain(
      'No observations yet for 2026-12-24. That day began less than 2 hours ago at this location (it is Dec 24, 2026, 12:07 AM there, America/Denver), and NOAA has no report from the station for it yet.'
    );
    expect(text).not.toContain('This may occur because');
  });

  it('ends 2 hours after local midnight', async () => {
    expect(await ask(makeSpies(), '2026-12-24T08:59:59.999Z', TODAY)).toContain('No observations yet for 2026-12-24.');
    const after = await ask(makeSpies(), '2026-12-24T09:00:00Z', TODAY);
    expect(after).toContain('No historical observations found for the specified date range (2026-12-24 to 2026-12-24).');
    expect(after).not.toContain('No observations yet');
  });

  it('is not said of a range that began earlier, or of a report that could not be read', async () => {
    const earlier = await ask(makeSpies(), '2026-12-24T07:07:00Z', { ...DENVER, ...days('2026-12-23', '2026-12-24') });
    expect(earlier).toContain('No historical observations found');
    const unreadable = await ask(makeSpies([{ properties: { timestamp: 'x' } }]), '2026-12-24T07:07:00Z', TODAY);
    expect(unreadable).toContain('NOAA sent 1 observation, but it could not be read.');
    expect(unreadable).not.toContain('No observations yet');
  });
});

describe('the zone of the host changes nothing', () => {
  const ORIGINAL_TZ = process.env.TZ;
  const setHostZone = (zone: string | undefined): void => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
    Settings.resetCaches(); // Luxon keeps the first host zone that it saw (G303).
  };
  afterEach(() => setHostZone(ORIGINAL_TZ));

  it('UTC and Pacific/Auckland give the same request, text and refusal', async () => {
    const answers: unknown[] = [];
    const hostDates: number[] = [];
    for (const zone of ['UTC', 'Pacific/Auckland']) {
      setHostZone(zone);
      hostDates.push(new Date('2026-12-20T18:00:00Z').getDate());
      const spies = makeSpies([{ properties: { timestamp: '2026-12-20T18:00:00Z' } }]);
      const text = await ask(spies, '2026-12-24T04:00:00Z', { ...DENVER, ...days('2026-12-20') });
      expect(text).toContain('## Dec 20, 2026, 11:00 AM\n');
      const refusal = await ask(makeSpies(), '2026-12-24T04:00:00Z', { ...DENVER, ...days('2026-12-24') }).catch((e: Error) => e.message);
      expect(refusal).toBe(REFUSED_24_DECEMBER);
      answers.push([noaaWindow(spies), text]);
    }
    expect(hostDates).toEqual([20, 21]);
    expect(answers[0]).toEqual(answers[1]);
  });
});
