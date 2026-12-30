/**
 * The pure module of the Canadian daily station values: where it is asked for, the queries, the two parsers, the choice
 * of stations and the notes on the hours. Recordings of 2026-12-30, and made bodies where a fault has to be made.
 */
import { describe, expect, it } from 'vitest';
import { expectedDates } from '../../src/utils/acisObserved.js';
import {
  ECCC_DAILY_AREA,
  ecccDailyParams,
  ecccDaysParser,
  ecccProduct,
  ecccStationParams,
  formatEcccHistory,
  isEcccClimateId,
  isEcccDailyRange,
  limitEcccCandidates,
  listEcccCandidates,
  parseEcccDailyStations,
  type EcccDailyStation,
  type EcccDay,
  type EcccHistoryRange
} from '../../src/utils/ecccDaily.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';
import { ecccDays, ecccStationList, madeDays, madeStation, wholeBody, type EcccBody } from '../helpers/ecccDailyFixture.js';

const NOW = Date.parse('2026-12-30T19:00:00Z');
const isInArea = (latitude: number, longitude: number): boolean =>
  ECCC_DAILY_AREA.boxes.some((box) => latitude >= box.minLat && latitude <= box.maxLat && longitude >= box.minLon && longitude <= box.maxLon);
const parseDays = (body: unknown, stationId = '6158355', startDate = '2026-11-01', endDate = '2026-11-30', nowMs = NOW): EcccDay[] =>
  ecccDaysParser({ stationId, startDate, endDate }, () => nowMs)(body);
const rangeOf = (startDate: string, endDate: string, nowMs = NOW): EcccHistoryRange => {
  const tableDates = expectedDates(startDate, endDate);
  return { tableDates, requestedDays: tableDates.length, nowMs };
};

describe('the area', () => {
  it.each([
    ['Toronto', 43.65, -79.38], ['Vancouver', 49.28, -123.12], ['Victoria', 48.43, -123.37], ['Iqaluit', 63.75, -68.52],
    ['Rosetown', 51.55, -107.99], ['Halifax', 44.65, -63.57], ['Montreal', 45.5, -73.57], ['Ottawa', 45.42, -75.7],
    ['Kingston', 44.23, -76.49], ['Thunder Bay', 48.38, -89.25], ['Hamilton', 43.25, -79.87], ['Winnipeg', 49.9, -97.14],
    ["St. John's", 47.56, -52.71], ['Saint John', 45.27, -66.06], ['Whitehorse', 60.72, -135.05], ['Prince Rupert', 54.31, -130.32],
    ['Alert', 82.5, -62.33], ['Grise Fiord', 76.42, -82.9], ['Clyde River', 70.47, -68.59], ['Pangnirtung', 66.15, -65.71],
    ['Cape Dyer', 66.65, -61.38], ['Fortune', 47.07, -55.82], ['Point May', 46.9, -55.94], ['Port aux Basques', 47.57, -59.14]
  ])('holds %s', (_, latitude, longitude) => {
    expect(isInArea(latitude, longitude)).toBe(true);
  });

  it.each([
    ['Windsor', 42.31, -83.04], ['Detroit', 42.33, -83.05], ['Buffalo', 42.89, -78.88], ['Niagara Falls NY', 43.09, -79.05],
    ['Port Huron', 42.97, -82.43], ['Bellingham', 48.75, -122.48], ['Point Roberts', 48.99, -123.06], ['Port Angeles', 48.12, -123.43],
    ['Friday Harbor', 48.53, -123.01], ['Sault Ste. Marie MI', 46.5, -84.35], ['Isle Royale', 48.1, -88.6], ['Grand Portage', 47.96, -89.69],
    ['Northwest Angle', 49.35, -95.07], ['Pembina', 48.97, -97.24], ['Massena', 44.93, -74.89], ['Ogdensburg', 44.69, -75.49],
    ['Cape Vincent', 44.13, -76.33], ['Derby Line', 45.0, -72.1], ['Madawaska', 47.36, -68.33], ['Houlton', 46.13, -67.84],
    ['Eastport', 44.91, -66.99], ['Ketchikan', 55.34, -131.65], ['Hyder', 55.92, -130.02], ['Skagway', 59.46, -135.31],
    ['Haines', 59.24, -135.45], ['Eagle', 64.79, -141.2], ['Sumas', 49.0, -122.26], ['Erie', 42.13, -80.09],
    ['Saint-Pierre', 46.78, -56.17], ['Miquelon', 47.1, -56.38], ['Langlade', 46.83, -56.33], ['Sisimiut', 66.94, -53.67],
    ['Upernavik', 72.79, -56.15], ['Pituffik', 76.53, -68.7], ['Qaanaaq', 77.47, -69.23], ['Siorapaluk', 77.79, -70.76],
    ['Cape Alexander', 78.18, -73.04], ['Hall Land', 81.7, -61.5], ['Nuuk', 64.18, -51.72]
  ])('leaves %s out', (_, latitude, longitude) => {
    expect(isInArea(latitude, longitude)).toBe(false);
  });
});

describe('the requests', () => {
  it('ask for one row more than there are days, and for the read fields alone', () => {
    expect(ecccDailyParams({ stationId: '6158355', startDate: '2026-11-01', endDate: '2026-11-30' })).toEqual({
      f: 'json', CLIMATE_IDENTIFIER: '6158355', datetime: '2026-11-01/2026-11-30', limit: 31, skipGeometry: true,
      properties: 'CLIMATE_IDENTIFIER,LOCAL_DATE,MAX_TEMPERATURE,MAX_TEMPERATURE_FLAG,MIN_TEMPERATURE,MIN_TEMPERATURE_FLAG,TOTAL_PRECIPITATION,TOTAL_PRECIPITATION_FLAG'
    });
    expect(ecccStationParams()).toMatchObject({ limit: 10_000, properties: expect.stringMatching(/^STATION_NAME,.*HLY_LAST_DATE$/) as string });
  });

  it('take only a real identifier and a range that one answer can hold', () => {
    expect(['6158355', '101AE00'].every(isEcccClimateId)).toBe(true);
    expect(['615835', '61583555', '6158355\n', '615&355', 6158355, null].some(isEcccClimateId)).toBe(false);
    expect(isEcccDailyRange('2026-11-01', '2026-11-01')).toBe(true);
    expect(isEcccDailyRange('2026-11-02', '2026-11-01')).toBe(false);
    expect(isEcccDailyRange('2026-02-30', '2026-03-01')).toBe(false);
    expect(isEcccDailyRange('1990-01-01', '2026-11-01')).toBe(false);
  });
});

describe('the station list', () => {
  const byId = (body: EcccBody): Map<string, EcccDailyStation> => new Map(parseEcccDailyStations(body).stations.map((station) => [station.stationId, station]));

  it('reads the recording', () => {
    const list = parseEcccDailyStations(ecccStationList());
    expect(list.isWhole).toBe(true);
    const stations = byId(ecccStationList());
    expect(stations.get('6158355')).toEqual({
      stationId: '6158355', name: 'TORONTO CITY', latitude: 43.665, longitude: -79.395, elevationM: 112.5,
      firstDay: Date.parse('2002-06-04') / 86_400_000, lastDay: Date.parse('2026-12-28') / 86_400_000,
      hourly: { firstDay: Date.parse('2002-06-04') / 86_400_000, lastDay: Date.parse('2026-12-28') / 86_400_000 }, givesPrecip: true
    });
    // An observer's station has no stated hours, though it has an hourly record. An automatic aviation station has no amounts.
    expect(stations.get('8202200')).not.toHaveProperty('hourly');
    expect(stations.get('6158359')!.givesPrecip).toBe(false);
    expect(stations.get('6158731')!.givesPrecip).toBe(true);
  });

  it('leaves out a station with no days or no height, and stays whole', () => {
    const none = { DLY_FIRST_DATE: null, DLY_LAST_DATE: null };
    const body = ecccStationList([madeStation('1000001', 50, -100, none), madeStation('1000002', 50, -100, { ELEVATION: null }), madeStation('1000003', 50, -100, { ELEVATION: '0.00' })]);
    expect(parseEcccDailyStations(body)).toMatchObject({ isWhole: true, stations: { length: 5_000 } });
  });

  it.each([
    ['an identifier of another form', madeStation('10000/1', 50, -100)],
    ['no name', madeStation('1000001', 50, -100, { STATION_NAME: null })],
    ['a place that is none', madeStation('1000001', 500, -100)],
    ['an unknown kind', madeStation('1000001', 50, -100, { STATION_TYPE: 'Climate-Robot' })],
    ['an unreadable date', madeStation('1000001', 50, -100, { DLY_LAST_DATE: 'today' })],
    ['dates in the wrong order', madeStation('1000001', 50, -100, { HLY_LAST_DATE: '1980-01-01 00:00:00' })]
  ])('is not whole with %s', (_, station) => {
    expect(parseEcccDailyStations(ecccStationList([station]))).toMatchObject({ isWhole: false, stations: { length: 5_000 } });
  });

  it('drops both of two stations with one number', () => {
    const body = ecccStationList([madeStation('1000001', 50, -100), madeStation('1000001', 60, -110), madeStation('1000001', 60, -110)]);
    expect(parseEcccDailyStations(body)).toMatchObject({ isWhole: false, stations: { length: 5_000 } });
  });

  it.each([
    ['no days', { DLY_FIRST_DATE: null, DLY_LAST_DATE: null }],
    ['no height', { ELEVATION: null }],
    ['the height 0', { ELEVATION: '0.00' }],
    ['no name', { STATION_NAME: null }],
    ['an unknown kind', { STATION_TYPE: 'Climate-Robot' }],
    ['an unreadable date', { HLY_LAST_DATE: 'today' }]
  ])('never uses a number that stands twice, when the other entry has %s, in either order', (_, over) => {
    const pair = [madeStation('1000001', 50, -100), madeStation('1000001', 60, -110, over)];
    for (const entries of [pair, [...pair].reverse()]) {
      const { stations, isWhole } = parseEcccDailyStations(ecccStationList(entries));
      expect(stations.some(({ stationId }) => stationId === '1000001')).toBe(false);
      expect(isWhole).toBe(false);
    }
  });

  it.each([
    ['a short one', wholeBody([madeStation('1000001', 50, -100, { ELEVATION: null }), ...ecccStationList([]).features.slice(1)])],
    ['a cut one', { ...ecccStationList(), numberMatched: 9_000 }],
    ['one with no count', { ...ecccStationList(), numberMatched: undefined }],
    ['one with a next page', { ...ecccStationList(), links: [{ rel: 'self' }, { rel: 'next' }] }],
    ['a web page', '<html></html>'],
    ['another object', { features: [] }]
  ])('refuses %s', (_, body) => {
    expect(() => parseEcccDailyStations(body)).toThrow('Canadian daily station list returned an unusable response');
  });
});

describe('the days', () => {
  it('reads the flags of July 1985 at Midhurst', () => {
    const days = parseDays(ecccDays('midhurst-1985-07'), '6115099', '1985-07-01', '1985-07-31');
    expect(days).toHaveLength(31);
    expect(days.map(({ date }) => date)).toEqual(expectedDates('1985-07-01', '1985-07-31'));
    expect([days[1], days[4], days[5], days[21]]).toEqual([
      { date: '1985-07-02', high: 24, low: 16.5, precipMm: 16.2, trace: false, estimatedLow: true },
      { date: '1985-07-05', high: 30, low: 19, precipMm: null, trace: false, hasUnclearAmount: true },
      { date: '1985-07-06', high: 28, low: 14, precipMm: null, trace: false, hasUnclearAmount: true },
      { date: '1985-07-22', high: 21, low: 12, precipMm: 0, trace: true }
    ]);
  });

  it.each([
    ['M', null, { precipMm: null, trace: false }],
    ['E', 3.4, { precipMm: 3.4, trace: false, estimatedPrecip: true }],
    ['T', 0, { precipMm: 0, trace: true }],
    ['T', 3, { precipMm: null, trace: false }],
    ['F', 12, { precipMm: null, trace: false, hasUnclearAmount: true }],
    ['L', 0, { precipMm: null, trace: false, hasUnclearAmount: true }],
    ['?', 5, { precipMm: null, trace: false }],
    [undefined, 5, { precipMm: null, trace: false }],
    [null, null, { precipMm: null, trace: false }],
    [null, '5', { precipMm: null, trace: false }],
    [null, -1, { precipMm: null, trace: false }]
  ])('an amount with the flag %s and the value %s', (flag, value, expected) => {
    const body = madeDays('6158355', '2026-11-01', '2026-11-01', () => ({ TOTAL_PRECIPITATION: value, TOTAL_PRECIPITATION_FLAG: flag }));
    expect(parseDays(body)).toEqual([{ date: '2026-11-01', high: 5, low: 1, ...expected }]);
  });

  it.each(['M', 'N', 'Y', 'A', '?', undefined])('a low with the flag %s is no value', (flag) => {
    const body = madeDays('6158355', '2026-11-01', '2026-11-01', () => ({ MIN_TEMPERATURE_FLAG: flag }));
    expect(parseDays(body)[0]).toMatchObject({ high: 5, low: null });
  });

  it('drops a day that was not over at receipt: it ends at 06:00 UTC on the next date', () => {
    const body = madeDays('6158355', '2026-12-28', '2026-12-30');
    const lastAt = (clock: string): string | undefined => parseDays(body, '6158355', '2026-12-28', '2026-12-30', Date.parse(clock)).at(-1)?.date;
    expect(lastAt('2026-12-30T05:59:59Z')).toBe('2026-12-28');
    expect(lastAt('2026-12-30T06:00:00Z')).toBe('2026-12-29');
  });

  it('an empty answer has no days', () => {
    expect(parseDays(wholeBody([]))).toEqual([]);
  });

  const made = (): EcccBody => madeDays('6158355', '2026-11-01', '2026-11-05');
  it.each([
    ['of another station', madeDays('6158731', '2026-11-01', '2026-11-05')],
    ['with a day outside the range', madeDays('6158355', '2026-10-31', '2026-11-05')],
    ['with a day twice', wholeBody([...made().features, made().features[0]!])],
    ['with an unreadable day', madeDays('6158355', '2026-11-01', '2026-11-05', () => ({ LOCAL_DATE: '2026-11-31 00:00:00' }))],
    ['cut by the server', { ...made(), numberMatched: 30 }],
    ['with another count', { ...made(), numberReturned: 4 }],
    ['with a next page', { ...made(), links: [{ rel: 'next' }] }]
  ])('refuses an answer %s', (_, body) => {
    expect(() => parseDays(body)).toThrow('Canadian daily station values returned an unusable response');
  });
});

describe('the choice', () => {
  const stations = parseEcccDailyStations(ecccStationList()).stations;
  const idsNear = (latitude: number, longitude: number, range: EcccHistoryRange): string[] =>
    listEcccCandidates(stations, latitude, longitude, range).map(({ station }) => station.stationId);

  it('takes the stations whose listed period holds enough of the days, with three days of lag', () => {
    expect(idsNear(43.65, -79.38, rangeOf('2026-11-01', '2026-11-30'))).toEqual(['6158355', '6158359', '6158731']);
    expect(idsNear(43.65, -79.38, rangeOf('1975-04-01', '1975-04-30'))).toEqual(['6158733']);
    expect(idsNear(43.65, -79.38, rangeOf('2026-12-29', '2026-12-29'))).toHaveLength(3);
    // Pearson changed its number on 13 June 2013: neither holds 80 % of the month, and they are never joined.
    expect(idsNear(43.65, -79.38, rangeOf('2013-06-01', '2013-06-30'))).toEqual(['6158355', '6158359']);
  });

  it('takes no automatic aviation station for precipitation, and none 200 m off', () => {
    const near = listEcccCandidates(stations, 43.65, -79.38, rangeOf('2026-11-01', '2026-11-30'));
    const ids = (product: 'temperature' | 'precip', elevationM: number): string[] => limitEcccCandidates(near, product, elevationM).map(({ station }) => station.stationId);
    expect(ids('temperature', 90)).toEqual(['6158355', '6158359', '6158731']);
    expect(ids('precip', 90)).toEqual(['6158355', '6158731']);
    expect(ids('precip', 340)).toEqual(['6158731']);
  });
});

describe('the notes on the hours', () => {
  const GENERAL = 'the data does not say at which hours the values were read';
  const sectionAt = (over: Record<string, unknown>, startDate: string, endDate: string): string => {
    const station = parseEcccDailyStations(ecccStationList([madeStation('1000001', 50, -100, over)])).stations[0]!;
    const range = rangeOf(startDate, endDate);
    const days = parseDays(madeDays('1000001', startDate, endDate), '1000001', startDate, endDate);
    const product = ecccProduct('temperature', { station, distanceKm: 1 }, days, range);
    return formatEcccHistory(product, undefined, range, resolveUnitPreferences({ units: 'metric' }));
  };
  const OLD = { DLY_FIRST_DATE: '1950-01-01 00:00:00', HLY_FIRST_DATE: '1953-01-01 00:00:00' };

  it('gives them only for a station with an hourly record over the days, from July 1961 on', () => {
    expect(sectionAt({}, '2026-11-01', '2026-11-05')).toContain('*High and low cover 06:00 UTC on the date to 06:00 UTC on the next day, as ECCC states');
    expect(sectionAt(OLD, '1961-07-01', '1961-07-05')).not.toContain(GENERAL);
    expect(sectionAt({ HLY_FIRST_DATE: '2026-11-02 00:00:00' }, '2026-11-01', '2026-11-05')).toContain(GENERAL);
    expect(sectionAt({ HLY_LAST_DATE: '2026-11-01 00:00:00' }, '2026-11-01', '2026-11-05')).toContain(GENERAL);
    expect(sectionAt({ STATION_TYPE: 'Climate-Staffed' }, '2026-11-01', '2026-11-05')).toContain(GENERAL);
  });

  it('a record that has ended states no hours from its last date on; one that still runs does, up to three days on', () => {
    const closed = { HLY_LAST_DATE: '2026-11-01 00:00:00' };
    expect(sectionAt(closed, '2026-10-28', '2026-10-31')).not.toContain(GENERAL);
    for (const end of ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']) expect(sectionAt(closed, '2026-10-28', end)).toContain(GENERAL);
    // The clock says 30 December. The range ends yesterday.
    const until = (last: string, end = '2026-12-29'): string => sectionAt({ HLY_LAST_DATE: `${last} 00:00:00` }, '2026-12-20', end);
    expect(until('2026-12-28')).not.toContain(GENERAL);
    expect(until('2026-12-27')).not.toContain(GENERAL);
    expect(until('2026-12-26')).toContain(GENERAL);
    expect(until('2026-12-26', '2026-12-26')).toContain(GENERAL);
    expect(until('2026-12-26', '2026-12-25')).not.toContain(GENERAL);
  });

  it('adds the older hours when a day is before July 1961', () => {
    const across = sectionAt(OLD, '1961-06-28', '1961-07-02');
    expect(across).toContain(GENERAL);
    expect(across).toContain('from 1 July 1961 on. Before that');
    expect(sectionAt({}, '2026-11-01', '2026-11-05')).not.toContain('1961');
  });
});
