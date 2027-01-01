/**
 * Station reports through WIS2: the table of countries, the routing, the request, the choice of messages, the
 * text and the service. Recorded answers of 2026-12-30 (Upington in South Africa and Tunja in Colombia, asked at
 * 04:48 and 05:36 UTC) and one message of each country.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn(() => ({ get })) };
});
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, create: mockCreate } };
});

import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { Wis2ObservationsService } from '../../src/services/wis2Observations.js';
import { logger } from '../../src/utils/logger.js';
import {
  MEASURED_PROVIDERS,
  isCodeOfProvider,
  selectMeasuredReading,
  type MeasuredReading
} from '../../src/utils/measuredNearby.js';
import {
  WIS2_COUNTRY_CODES,
  WIS2_MAX_AGE_MS,
  WIS2_MAX_MESSAGES,
  formatWis2Section,
  parseWis2Readings,
  stationName,
  wis2Box,
  wis2CentreOf,
  wis2RequestParams,
  wis2Route,
  type Wis2Reading
} from '../../src/utils/wis2Observations.js';
import { loadWis2, rawTemperature, withBytes, withFields, withLongerHeader, type TestMessage } from '../helpers/wis2Messages.js';

const FOUR = Date.parse('2026-12-30T04:00:00Z');
const NOW = Date.parse('2026-12-30T04:48:00Z');
const MINUTE = 60_000;

const answer = (...features: unknown[]): unknown => ({ type: 'FeatureCollection', features });
const read = (...features: unknown[]): Wis2Reading[] => parseWis2Readings(answer(...features));
/** Upington at 04:00, the first of three copies. */
const UPINGTON = loadWis2('south-africa').features[0];
type Changes = Partial<Record<keyof TestMessage['properties'], unknown>>;
const props = (message: TestMessage, changes: Changes): unknown => ({
  ...message,
  properties: { ...message.properties, ...changes }
});

beforeEach(() => {
  mockGet.mockReset();
  for (const level of ['warn', 'info', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('countries', () => {
  it('50 countries, France with its five overseas codes, and none that has a section of its own', () => {
    expect(new Set(WIS2_COUNTRY_CODES.map(wis2CentreOf)).size).toBe(50);
    expect(WIS2_COUNTRY_CODES).toHaveLength(55);
    for (const code of WIS2_COUNTRY_CODES) {
      expect(MEASURED_PROVIDERS.some((id) => isCodeOfProvider(code, id))).toBe(false);
      expect(['us', 'ca', 'sg', 'ro', 'mr', 'bf', 'rw', 'ly', 'hk', 'pg']).not.toContain(code);
    }
  });

  it('the centre is that of the country, by the first two letters of its id', () => {
    for (const code of WIS2_COUNTRY_CODES) {
      const own = ['gf', 'gp', 'mq', 're', 'yt'].includes(code) ? 'fr' : code;
      expect(wis2CentreOf(code)?.slice(0, 3)).toBe(`${own}-`);
    }
    expect(wis2CentreOf('ZA')).toBe('za-weathersa');
    expect([wis2CentreOf('de'), wis2CentreOf(''), wis2CentreOf(undefined), wis2CentreOf(7)]).toEqual(Array(4).fill(undefined));
  });

  it('one recorded message of each country gives one reading', () => {
    const readings = parseWis2Readings(loadWis2('one-per-country'));
    expect(readings.map((r) => r.centre).sort()).toEqual([...new Set(WIS2_COUNTRY_CODES.map(wis2CentreOf))].sort());
    for (const r of readings) {
      expect(r.temperatureC).toBeGreaterThan(-60);
      expect(r.temperatureC).toBeLessThan(45);
      expect(r.precipitation).toBeUndefined();
      expect(r.humidityPct === undefined || r.dewPointC === undefined).toBe(true);
    }
  });
});

describe('routing', () => {
  it.each<[string, number, number, unknown, string, string]>([
    ['South Africa by code', -28.42, 21.26, 'ZA', 'Africa/Johannesburg', 'ask'],
    ['South Africa, no code', -28.42, 21.26, undefined, 'Africa/Johannesburg', 'ask'],
    ['an empty code is no code', -28.42, 21.26, '', 'Africa/Johannesburg', 'ask'],
    ['another country by code', -28.42, 21.26, 'ls', 'Africa/Johannesburg', 'none'],
    ['Germany by code', 52.52, 13.41, 'de', 'Europe/Berlin', 'none'],
    ['Berlin, no code', 52.52, 13.41, undefined, 'Europe/Berlin', 'none'],
    ['Helsinki, no code', 60.17, 24.94, undefined, 'Europe/Helsinki', 'none'],
    ['Szczecin, no code, in the German box', 53.43, 14.55, undefined, 'Europe/Warsaw', 'country-first'],
    ['Szczecin by code', 53.43, 14.55, 'pl', 'Europe/Warsaw', 'ask'],
    ['Lille, no code, in the Belgian box', 50.63, 3.06, undefined, 'Europe/Paris', 'country-first'],
    ['Krakow, no code, in no box', 50.06, 19.94, undefined, 'Europe/Warsaw', 'ask'],
    ['Denver, no code', 39.74, -104.99, undefined, 'America/Denver', 'none'],
    ['Tijuana, no code, in the US box', 32.5, -117.0, undefined, 'America/Tijuana', 'none'],
    ['Tijuana by code', 32.5, -117.0, 'mx', 'America/Tijuana', 'ask'],
    ['Toronto, no code', 43.65, -79.38, undefined, 'America/Toronto', 'none'],
    ['Edmonton, no code', 53.55, -113.49, undefined, 'America/Edmonton', 'none'],
    ['Singapore, no code', 1.35, 103.82, undefined, 'Asia/Singapore', 'none'],
    ['Batam by code, in the Singapore box', 1.13, 104.05, 'id', 'Asia/Jakarta', 'ask'],
    ['Niue by code', -19.06, -169.92, 'NU', 'Pacific/Niue', 'ask'],
    ['Niue, no code', -19.06, -169.92, undefined, 'Pacific/Niue', 'ask'],
    ['Tokelau by code', -9.2, -171.85, 'tk', 'Pacific/Fakaofo', 'ask'],
    ['Tokelau, no code', -9.2, -171.85, undefined, 'Pacific/Fakaofo', 'ask'],
    ['Papua New Guinea by code', -9.44, 147.18, 'pg', 'Pacific/Port_Moresby', 'none'],
    ['open sea', 0, -30, undefined, 'Etc/GMT+2', 'none'],
    ['the sea in the Finnish box', 60, 21, undefined, 'Etc/GMT-1', 'none'],
    ['Chukotka, across 180°', 66, 179.95, 'ru', 'Asia/Anadyr', 'none'],
    ['the pole', 89.9, 0, 'ru', 'Asia/Anadyr', 'none'],
    ['no place', Number.NaN, 0, 'ru', 'Europe/Moscow', 'none']
  ])('%s', (_name, latitude, longitude, code, zone, expected) => {
    expect(wis2Route(latitude, longitude, code, zone)).toBe(expected);
  });
});

describe('request', () => {
  it('the box is around the 2 dp point and does not tell two near points apart', () => {
    expect(wis2Box(-28.4231, 21.2649)).toBe(wis2Box(-28.42, 21.26));
    const [west, south, east, north] = (wis2Box(-28.42, 21.26) ?? '').split(',').map(Number);
    expect((north - south) * 111.2).toBeCloseTo(52, 0);
    expect((east - west) * 111.2 * Math.cos((28.42 * Math.PI) / 180)).toBeCloseTo(52, 0);
  });

  it('the parameters at one clock', () => {
    expect(wis2RequestParams('1,2,3,4', NOW + 499)).toEqual({
      f: 'json', q: 'synop', bbox: '1,2,3,4', datetime: '2026-12-30T02:38:00Z/..', sortby: '-pubtime', limit: 200
    });
  });
});

describe('messages', () => {
  it('Upington: six messages, one reading, of 04:00', () => {
    expect(parseWis2Readings(loadWis2('south-africa'))).toEqual([
      {
        centre: 'za-weathersa',
        stationId: '0-20000-0-68424',
        name: 'UPINGTON RSA',
        latitude: -28.4,
        longitude: 21.26666,
        elevationM: 840,
        observedAtMs: FOUR,
        temperatureC: expect.any(Number) as number,
        dewPointC: expect.any(Number) as number,
        windKmh: expect.any(Number) as number,
        windDirectionDeg: expect.any(Number) as number
      }
    ]);
  });

  it('Tunja: two of the four stations give no temperature and are no reading', () => {
    const readings = parseWis2Readings(loadWis2('colombia'));
    expect(new Set(loadWis2('colombia').features.map((f) => f.properties.wigos_station_identifier)).size).toBe(4);
    expect(readings).toHaveLength(2);
    // IDEAM's wind is not a mean of the 10 minutes before.
    expect(readings.every((r) => r.windKmh === undefined && r.humidityPct !== undefined)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['recommended data', props(UPINGTON, { topic: UPINGTON.properties.topic.replace('/core/', '/recommended/') })],
    ['another kind of data', props(UPINGTON, { topic: UPINGTON.properties.topic.replace('/synop', '/buoy') })],
    ['a centre that is not in the table', props(UPINGTON, { topic: UPINGTON.properties.topic.replace('za-weathersa', 'zz-other') })],
    ['no topic', props(UPINGTON, { topic: undefined })],
    ['no report in the message', props(UPINGTON, { content: undefined })],
    ['another encoding', props(UPINGTON, { content: { ...UPINGTON.properties.content, encoding: 'gzip' } })],
    ['no hash', props(UPINGTON, { integrity: undefined })],
    ['an unknown hash', props(UPINGTON, { integrity: { ...UPINGTON.properties.integrity, method: 'md5' } })],
    ['a hash of other bytes', props(UPINGTON, { integrity: { method: 'sha512', value: 'AAAA' } })],
    ['a report that is too long', withLongerHeader(UPINGTON, 4_000)],
    ['a report that cannot be read', withBytes(UPINGTON, Buffer.from('BUFR'))],
    ['another time in the message, one minute later', props(UPINGTON, { datetime: '2026-12-30T04:01:00Z' })],
    ['a time that is no UTC time', props(UPINGTON, { datetime: '2026-12-30 04:00' })],
    ['no time of publication', props(UPINGTON, { pubtime: null })],
    ['no place', { ...UPINGTON, geometry: null }],
    ['an area', { ...UPINGTON, geometry: { type: 'Polygon', coordinates: [] } }],
    ['the place 0, 0', { ...withFields(UPINGTON, { latitude: 9_000_000, longitude: 18_000_000 }), geometry: { type: 'Point', coordinates: [0, 0] } }],
    ['a place 1.1 km from that in the report', { ...UPINGTON, geometry: { type: 'Point', coordinates: [21.26666, -28.41, 840] } }],
    ['no temperature', withFields(UPINGTON, { temperature: 'missing' })],
    ['half a position in the report', withFields(UPINGTON, { latitude: 'missing' })],
    ['null', null],
    ['no properties', { ...UPINGTON, properties: null }]
  ])('no reading: %s', (_name, message) => {
    expect(read(message)).toEqual([]);
  });

  it('a longer report within the limit, and a place on the equator, are read', () => {
    expect(read(withLongerHeader(UPINGTON, 1_000))).toEqual(read(UPINGTON));
    const equator = withFields(UPINGTON, { latitude: 9_000_000, longitude: 18_100_000 });
    expect(read({ ...equator, geometry: { type: 'Point', coordinates: [1, 0] } })).toHaveLength(1);
  });

  it('a place 0.9 km from that in the report is the same place', () => {
    expect(read({ ...UPINGTON, geometry: { type: 'Point', coordinates: [21.26666, -28.408, 840] } })).toHaveLength(1);
  });

  it('seconds in the time of the message do not matter', () => {
    expect(read(props(UPINGTON, { datetime: '2026-12-30T04:00:59.9Z' }))).toHaveLength(1);
  });

  it('a corrected report wins by its time of publication, in any order', () => {
    const corrected = props(withFields(UPINGTON, { temperature: rawTemperature(20) }), { pubtime: '2026-12-30T04:40:00Z' });
    expect(read(UPINGTON, corrected)[0].temperatureC).toBe(20);
    expect(read(corrected, UPINGTON)[0].temperatureC).toBe(20);
  });

  it('a correction with no temperature leaves the first report', () => {
    const empty = props(withFields(UPINGTON, { temperature: 'missing' }), { pubtime: '2026-12-30T04:40:00Z' });
    expect(read(empty, UPINGTON)).toEqual(read(UPINGTON));
  });

  it('a newer report with an impossible temperature is not replaced by an older one', () => {
    const three = loadWis2('south-africa').features.find((f) => f.properties.datetime === '2026-12-30T03:00:00Z');
    const readings = read(three, withFields(UPINGTON, { temperature: 0 }));
    expect(readings.map((r) => r.temperatureC)).toEqual([-273.15]);
    expect(selectMeasuredReading(readings, -28.42, 21.26, 840, NOW, 20, WIS2_MAX_AGE_MS)).toBeNull();
  });

  it('the height is that of the report, else that of the message, else none', () => {
    const noHeight = withFields(UPINGTON, { height: 'missing' });
    expect(read(withFields(UPINGTON, { height: 12_000 }))[0].elevationM).toBe(800);
    expect(read(noHeight)[0].elevationM).toBe(840);
    const nowhere = { ...noHeight, geometry: { type: 'Point', coordinates: [21.26666, -28.4] } };
    expect(read(nowhere)[0]).not.toHaveProperty('elevationM');
    expect(selectMeasuredReading(read(nowhere), -28.42, 21.26, 840, NOW)).toBeNull();
  });

  it('humidity, else the dew point, else neither; a dew point above the temperature is none', () => {
    const at = (fields: Parameters<typeof withFields>[1]): Partial<Wis2Reading> => {
      const [{ humidityPct, dewPointC }] = read(withFields(UPINGTON, { temperature: rawTemperature(20), ...fields }));
      return { humidityPct, dewPointC };
    };
    const dew = rawTemperature(12);
    expect(at({ humidity: 55, dewPoint: dew })).toEqual({ humidityPct: 55, dewPointC: undefined });
    expect(at({ humidity: 'missing', dewPoint: dew })).toEqual({ humidityPct: undefined, dewPointC: 12 });
    expect(at({ humidity: 'missing', dewPoint: rawTemperature(20) }).dewPointC).toBe(20);
    expect(at({ humidity: 'missing', dewPoint: rawTemperature(20.01) }).dewPointC).toBeUndefined();
    expect(at({ humidity: 'missing', dewPoint: 'missing' })).toEqual({ humidityPct: undefined, dewPointC: undefined });
    expect(at({ humidity: 101, dewPoint: 'missing' }).humidityPct).toBeUndefined();
  });

  it('a station with no number is named by its place, and two of them stay apart', () => {
    const japan = loadWis2('one-per-country').features.filter((f) => f.properties.topic.includes('jp-jma'));
    expect(japan).toHaveLength(1);
    expect(japan[0].properties.wigos_station_identifier).toBeUndefined();
    const [reading] = read(japan[0]);
    expect(reading.stationId).toBe(`${reading.latitude},${reading.longitude}`);
    const moved = { ...japan[0], geometry: { ...japan[0].geometry, coordinates: japan[0].geometry.coordinates.map((c, i) => (i < 2 ? c + 0.001 : c)) } };
    expect(read(japan[0], moved)).toHaveLength(2);
  });

  it.each([
    ['nothing', undefined], ['a text', 'x'], ['null', null], ['another type', { type: 'Feature', features: [] }],
    ['no list', { type: 'FeatureCollection' }],
    ['more messages than asked for', answer(...Array<null>(WIS2_MAX_MESSAGES + 1).fill(null))]
  ])('unusable: %s', (_name, body) => {
    expect(() => parseWis2Readings(body)).toThrow('WIS2 station reports returned an unusable response');
  });

  it('an empty answer and 200 messages are usable', () => {
    expect(read()).toEqual([]);
    expect(read(...Array<null>(WIS2_MAX_MESSAGES).fill(null))).toEqual([]);
  });
});

describe('Niue and Tokelau', () => {
  const recorded = (centre: string): TestMessage | undefined =>
    loadWis2('one-per-country').features.find((f) => f.properties.topic.includes(`/${centre}/`));
  const at = (centre: string, latitude: number, longitude: number): MeasuredReading | null =>
    selectMeasuredReading(read(recorded(centre)), latitude, longitude, 10, NOW, 27, WIS2_MAX_AGE_MS);

  it('the recorded report of Niue, as shown in Alofi', () => {
    const shown = at('nu-metservice', -19.055, -169.918);
    if (shown === null) throw new Error('no station');
    expect(formatWis2Section('NU', shown, { ...METRIC_PREFERENCES, timeFormat: '24h' }, 'Pacific/Niue').split('\n\n').slice(0, 2)).toEqual([
      '## Measured nearby (MetService (NZ), Niue)',
      [
        '- **Station:** NIUE AIRPORT AWS, 2.6 km (1.6 mi) away, elevation 59 m (194 ft)',
        '- **Time of the report:** Dec 29, 2026, 17:00 GMT-11 (48 minutes ago)',
        '- **Temperature:** 26.5°C (79.7°F)',
        '- **Dew point:** 21.2°C (70.2°F)',
        '- **Wind:** 26 km/h from the ESE (10-minute average)'
      ].join('\n')
    ]);
  });

  it('the recorded report of Tokelau, on Nukunonu only', () => {
    const shown = at('tk-metservice', -9.2, -171.848);
    if (shown === null) throw new Error('no station');
    expect(formatWis2Section('tk', shown, { ...METRIC_PREFERENCES, timeFormat: '24h' }, 'Pacific/Fakaofo').split('\n\n').slice(0, 2)).toEqual([
      '## Measured nearby (MetService (NZ), Tokelau)',
      [
        '- **Station:** NUKUNONU, 0.5 km (0.3 mi) away, elevation 3 m (10 ft)',
        '- **Time of the report:** Dec 30, 2026, 17:00 GMT+13 (48 minutes ago)',
        '- **Temperature:** 27.7°C (81.9°F)',
        '- **Dew point:** 26.0°C (78.8°F)',
        '- **Wind:** 4 km/h from the E (10-minute average)'
      ].join('\n')
    ]);
    // Fakaofo and Atafu.
    expect(at('tk-metservice', -9.38, -171.25)).toBeNull();
    expect(at('tk-metservice', -8.56, -172.49)).toBeNull();
  });
});

describe('station names', () => {
  it.each([
    ['BEOGRAD\0\0\0', 'BEOGRAD'],
    ['UL\'       ', undefined],
    ['IM.', undefined],
    ['EL', undefined],
    ['\xff\xff\xff\xff', undefined],
    ['', undefined],
    ['NIS\xff\xff', 'NIS'],
    ['Vi\xdb\x92\xdb\xb6a del Mar', 'Vi?a del Mar'],
    ['Escuela Agr\xdb\x92', 'Escuela Agr?'],
    ['Escuela Agr\xdb', 'Escuela Agr'],
    ['S\xc3\xa3o Paulo', 'São Paulo'],
    ['S\xe3o Paulo', 'São Paulo'],
    ['# A\n## B line', '# A ## B line']
  ])('%j is %s', (raw, name) => {
    expect(stationName(Buffer.from(raw, 'latin1'))).toBe(name);
  });
});

describe('choice', () => {
  const choose = (nowMs: number): MeasuredReading | null =>
    selectMeasuredReading(read(UPINGTON), -28.42, 21.26, 840, nowMs, 20, WIS2_MAX_AGE_MS);
  it('a report of exactly 120 minutes is shown, one millisecond more is not', () => {
    expect(choose(FOUR + 120 * MINUTE)?.ageMinutes).toBe(120);
    expect(choose(FOUR + 120 * MINUTE + 1)).toBeNull();
  });
  it('a time 5 minutes ahead is shown, one millisecond more is not', () => {
    expect(choose(FOUR - 5 * MINUTE)).not.toBeNull();
    expect(choose(FOUR - 5 * MINUTE - 1)).toBeNull();
  });
});

describe('text', () => {
  const reading: MeasuredReading = {
    stationId: '0-20000-0-68424', name: 'UPINGTON RSA', latitude: -28.4, longitude: 21.26666, elevationM: 840,
    observedAtMs: FOUR, temperatureC: 21.7, dewPointC: 13.5, windKmh: 7.56, windDirectionDeg: 200, distanceKm: 2.3, ageMinutes: 48
  };
  it('the whole section, once', () => {
    expect(formatWis2Section('ZA', reading, { ...METRIC_PREFERENCES, timeFormat: '24h' }, 'Africa/Johannesburg')).toBe(
      [
        '## Measured nearby (South African Weather Service)',
        '',
        '- **Station:** UPINGTON RSA, 2.3 km (1.4 mi) away, elevation 840 m (2,756 ft)',
        '- **Time of the report:** Dec 30, 2026, 06:00 GMT+2 (48 minutes ago)',
        '- **Temperature:** 21.7°C (71.1°F)',
        '- **Dew point:** 13.5°C (56.3°F)',
        '- **Wind:** 8 km/h from the SSW (10-minute average)',
        '',
        "*One station's report, separate from the main report above. The time is the one that the report states, in local time; the station can have measured some minutes earlier. This server did not check the values, and a nearer station can be missing here. It can differ from conditions at your point.*",
        '',
        '*Source: South African Weather Service, through the WMO Information System (WIS2). This server chose the station and converted the units.*'
      ].join('\n')
    );
  });

  it('a service whose name has the country is not given it twice; a name that is missing is said', () => {
    const text = formatWis2Section('cl', { ...reading, name: '' }, IMPERIAL_PREFERENCES, 'America/Santiago');
    expect(text).toContain('## Measured nearby (Dirección Meteorológica de Chile)');
    expect(text).toContain('- **Station:** station with no name given, 1.4 mi (2.3 km) away');
    expect(text).toContain('- **Temperature:** 71.1°F (21.7°C)');
  });

  it('values that the report does not give have no line', () => {
    const bare: MeasuredReading = { ...reading };
    delete bare.dewPointC;
    delete bare.windKmh;
    delete bare.windDirectionDeg;
    const text = formatWis2Section('za', bare, METRIC_PREFERENCES, 'UTC');
    expect(text).not.toMatch(/Dew point|Humidity|Wind|Precipitation/);
    expect(formatWis2Section('za', { ...bare, humidityPct: 0.6 + 42 }, METRIC_PREFERENCES, 'UTC')).toContain('- **Humidity:** 43%');
  });

  it('a country that is not served has no text', () => {
    expect(formatWis2Section('de', reading, METRIC_PREFERENCES, 'UTC')).toBe('');
  });

  it('no publisher gets words that are not true for all: no "automatic", no "raw", no "official"', () => {
    for (const code of WIS2_COUNTRY_CODES) {
      const text = formatWis2Section(code, reading, METRIC_PREFERENCES, 'UTC');
      expect(text).not.toMatch(/automatic|raw|official|validated/i);
      expect(text).toContain('through the WMO Information System (WIS2)');
    }
  });
});

describe('service', () => {
  it('one request with the box and the window, then the cache for the same 2 dp point', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    mockGet.mockResolvedValue({ status: 200, data: loadWis2('south-africa') });
    const service = new Wis2ObservationsService();
    expect(await service.getReadingsNear(-28.4231, 21.2649)).toHaveLength(1);
    expect(await service.getReadingsNear(-28.4199, 21.2601)).toHaveLength(1);
    expect(mockGet).toHaveBeenCalledTimes(1);
    const [url, options] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
    expect(url).toBe('https://wis2-grep.weather.gc.ca/collections/wis2-notification-messages/items');
    expect(options.params).toEqual(wis2RequestParams(wis2Box(-28.42, 21.26) ?? '', NOW));
    expect(JSON.stringify(mockGet.mock.calls)).not.toMatch(/28\.4231|21\.2649/);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ timeout: 5_000, maxRedirects: 0, maxContentLength: 4 * 1024 * 1024 })
    );
  });

  it('an empty answer is kept, a failure is not, and no log has a place', async () => {
    const service = new Wis2ObservationsService();
    mockGet.mockResolvedValueOnce({ status: 200, data: { type: 'FeatureCollection', features: [] } });
    expect(await service.getReadingsNear(-28.42, 21.26)).toEqual([]);
    expect(await service.getReadingsNear(-28.42, 21.26)).toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(1);

    mockGet.mockResolvedValueOnce({ status: 200, data: '<html>' });
    await expect(service.getReadingsNear(-15.42, 28.28)).rejects.toThrow('WIS2 station reports returned an unusable response');
    mockGet.mockResolvedValueOnce({ status: 200, data: { type: 'FeatureCollection', features: [] } });
    expect(await service.getReadingsNear(-15.42, 28.28)).toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toMatch(/15\.4|28\.2|weather\.gc/);
  });

  it('no request where one box cannot hold the circle', async () => {
    expect(await new Wis2ObservationsService().getReadingsNear(66, 179.95)).toEqual([]);
    expect(mockGet).not.toHaveBeenCalled();
  });
});
