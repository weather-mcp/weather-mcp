/**
 * NOAA current conditions: the cloud cover that NWS leaves out of a report, read from the raw text of the
 * same report. It is on the cloud line, with a label, and nothing else knows of it: the heat line keeps
 * its text, also when the sky in the raw text is overcast.
 *
 * Reports are recorded ones from api.weather.gov (December 2026), named by station and time; a changed or
 * made-up one says so. The clock stands 15 minutes after each report. Fixture builders follow
 * tests/unit/noaa-raw-gust.test.ts (copied, not imported).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationResponse } from '../../src/types/noaa.js';
import { textOf } from '../helpers/toolResult.js';

const PLACE = { latitude: 26.15, longitude: -81.8 };
const LABEL = ' (read from the raw text of the same report)';

const quantity = (unitCode: string, value: unknown) => ({ unitCode: `wmoUnit:${unitCode}`, value });
const layer = (amount: string, metres: number | null) => ({ base: quantity('m', metres), amount });

interface Recorded {
  id: string;
  at: string;
  text: string;
  tempC: number;
  dewC: number;
  rh: number;
  dir: number;
  wind: number;
  pressure: number;
}

function report(row: Recorded, more: object = {}): ObservationResponse {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${row.id}`,
      timestamp: row.at,
      rawMessage: row.text,
      textDescription: '',
      temperature: quantity('degC', row.tempC),
      dewpoint: quantity('degC', row.dewC),
      windDirection: quantity('degree_(angle)', row.dir),
      windSpeed: quantity('km_h-1', row.wind),
      windGust: quantity('km_h-1', null),
      barometricPressure: quantity('Pa', row.pressure),
      visibility: quantity('m', 16090),
      relativeHumidity: quantity('percent', row.rh),
      cloudLayers: [],
      ...more,
    },
  } as unknown as ObservationResponse;
}

/** By day, with a heat line: the case in which the sky matters. */
const KAPF: Recorded = {
  id: 'KAPF', at: '2026-12-24T15:53:00+00:00', tempC: 27.2, dewC: 23.3, rh: 79.286245923343, dir: 180, wind: 25.92, pressure: 101320,
  text: 'KAPF 241553Z 18014G22KT 10SM OVC080 27/23 A2992 RMK AO2 LTG DSNT W AND NW SLP129 T02720233',
};
const KADH: Recorded = {
  id: 'KADH', at: '2026-12-24T23:15:00+00:00', tempC: 5, dewC: -7, rh: 41.562483250283, dir: 250, wind: 20.52, pressure: 101970,
  text: 'KADH 242315Z AUTO 25011G17KT 10SM SCT060 BKN075 OVC090 05/M07 A3011 RMK AO2',
};
const KADH_LAYERS = [layer('SCT', 1830), layer('BKN', 2290), layer('OVC', 2740)];
const KADH_LINE = '**Cloud Cover:** Scattered clouds at 6004ft, Broken clouds at 7513ft, Overcast at 8990ft';
const KADH_CLEAR: Recorded = {
  id: 'KADH', at: '2026-12-27T23:55:00+00:00', tempC: 9, dewC: -1, rh: 49.550247563176, dir: 120, wind: 7.56, pressure: 102540,
  text: 'KADH 272355Z AUTO 12004KT 10SM CLR 09/M01 A3028 RMK AO2 10142 20087',
};

const withoutText = (body: ObservationResponse): ObservationResponse =>
  ({ ...body, properties: { ...body.properties, rawMessage: undefined } });

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

interface Bodies {
  id: string;
  latest: ObservationResponse;
  list?: ObservationResponse[];
  office?: true;
}

function fake({ id, latest, list = [latest], office }: Bodies) {
  const station = {
    geometry: { type: 'Point', coordinates: [PLACE.longitude, PLACE.latitude + 0.05] },
    properties: { stationIdentifier: id, name: 'Alpha Field', timeZone: 'America/New_York' },
  };
  return {
    getStations: vi.fn().mockResolvedValue({ type: 'FeatureCollection', features: office ? [] : [station] }),
    getOfficeStations: vi.fn().mockResolvedValue({ stations: office ? [station] : [], failed: false }),
    getLatestObservation: vi.fn().mockResolvedValue(latest),
    getObservations: vi.fn().mockResolvedValue({ type: 'FeatureCollection', features: list }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({
      properties: { redFlagThreatIndex: { values: [{ validTime: '2026-12-24T12:00:00+00:00/P1D', value: 60 }] } },
    }),
  };
}

type Handler = typeof handleGetCurrentConditions | typeof handleGetWeatherSummary;

async function render(
  noaa: ReturnType<typeof fake>, extra: Record<string, unknown> = {}, handler: Handler = handleGetCurrentConditions
): Promise<string> {
  return textOf(
    await handler(
      { ...PLACE, source: 'noaa', ...extra },
      noaa as unknown as NOAAService,
      { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn() } as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    )
  );
}

const clock = (at: string): void => {
  vi.setSystemTime(Date.parse(at) + 15 * 60_000);
};
const isCloudLine = (line: string): boolean => line.startsWith('**Cloud Cover:**');
const cloudLines = (text: string): string[] => text.split('\n').filter(isCloudLine);
const otherLines = (text: string): string[] => text.split('\n').filter(line => !isCloudLine(line));

describe('NOAA cloud cover from the raw text', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    clock(KADH.at);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<[string, Handler, Record<string, unknown>, string]>([
    ['imperial', handleGetCurrentConditions, {}, KADH_LINE],
    ['metric', handleGetCurrentConditions, { units: 'metric' },
      '**Cloud Cover:** Scattered clouds at 1830m, Broken clouds at 2290m, Overcast at 2740m'],
    ['the summary', handleGetWeatherSummary, { include: ['current'] }, KADH_LINE],
  ])('%s: the line that NWS\'s own layers give, with a label, and nothing else (KADH 242315Z)', async (_label, handler, extra, line) => {
    const body = report(KADH);
    const text = await render(fake({ id: 'KADH', latest: body }), extra, handler);
    const plain = await render(fake({ id: 'KADH', latest: withoutText(body) }), extra, handler);
    const decoded = await render(fake({ id: 'KADH', latest: report(KADH, { cloudLayers: KADH_LAYERS }) }), extra, handler);

    expect(cloudLines(decoded)).toEqual([line]);
    expect(cloudLines(text)).toEqual([line + LABEL]);
    expect(cloudLines(plain)).toEqual([]);
    expect(otherLines(text)).toEqual(plain.split('\n'));
  });

  it('says no more about a clear sky than for NWS\'s own CLR (KADH 272355Z)', async () => {
    clock(KADH_CLEAR.at);
    const text = await render(fake({ id: 'KADH', latest: report(KADH_CLEAR) }));
    const decoded = await render(fake({ id: 'KADH', latest: report(KADH_CLEAR, { cloudLayers: [layer('CLR', null)] }) }));
    expect(cloudLines(decoded)).toEqual(['**Cloud Cover:** Clear']);
    expect(cloudLines(text)).toEqual([`**Cloud Cover:** Clear${LABEL}`]);
  });

  describe('no computed line sees the sky of the text (KAPF 241553Z, overcast)', () => {
    const heat = (text: string): string[] => text.split('\n').filter(line => line.includes('**Heat stress ('));
    const KAPF_LINE = `**Cloud Cover:** Overcast at 8005ft${LABEL}`;
    beforeEach(() => clock(KAPF.at));

    it.each<[string, Handler, Record<string, unknown>]>([
      ['current conditions', handleGetCurrentConditions, {}],
      ['current conditions, metric, fire weather', handleGetCurrentConditions, { units: 'metric', include_fire_weather: true }],
      ['the summary', handleGetWeatherSummary, { include: ['current'] }],
    ])('%s: the heat line has the same bytes with and without the text', async (_label, handler, extra) => {
      const body = report(KAPF);
      const text = await render(fake({ id: 'KAPF', latest: body }), extra, handler);
      const plain = await render(fake({ id: 'KAPF', latest: withoutText(body) }), extra, handler);
      expect(heat(plain)).toHaveLength(1);
      expect(heat(plain)[0]).toContain('assuming full sun; thresholds');
      expect(heat(text)).toEqual(heat(plain));
      expect(cloudLines(text)).toHaveLength(1);
      expect(otherLines(text)).toEqual(plain.split('\n'));
    });

    it('while an overcast sky that NWS decodes still changes it', async () => {
      const text = await render(fake({ id: 'KAPF', latest: report(KAPF, { cloudLayers: [layer('OVC', 2440)] }) }));
      expect(heat(text)[0]).toContain('but the sky was overcast at observation time');
      expect(cloudLines(text)).toEqual([KAPF_LINE.replace(LABEL, '')]);
    });

    it('holds for a report that is read wholly from its text (values taken out)', async () => {
      const empty = Object.fromEntries(
        ['temperature', 'dewpoint', 'windSpeed', 'windDirection', 'barometricPressure', 'relativeHumidity']
          .map(field => [field, quantity('degC', null)])
      );
      const older = { ...KAPF, at: '2026-12-24T14:53:00+00:00', text: KAPF.text.replace('241553Z', '241453Z') };
      const list = [report(KAPF, empty), report(older, empty)];
      const text = await render(fake({ id: 'KAPF', latest: list[0], list }));
      const noSky = [KAPF, older].map(row => report({ ...row, text: row.text.replace(' OVC080', '') }, empty));
      const plain = await render(fake({ id: 'KAPF', latest: noSky[0], list: noSky }));
      expect(text).toContain('NWS gives no decoded values for this station report.');
      expect(heat(text)).toHaveLength(1);
      expect(cloudLines(text)).toEqual([KAPF_LINE]);
      expect(otherLines(text)).toEqual(plain.split('\n'));
    });
  });

  it('gives a report with nothing else readable the layout that NWS\'s own layers give it (made up)', async () => {
    const nothing = { temperature: undefined, dewpoint: undefined, windSpeed: undefined, barometricPressure: undefined };
    const fromText = await render(fake({ id: 'KADH', latest: report(KADH, nothing) }));
    const fromNws = await render(fake({ id: 'KADH', latest: report(KADH, { ...nothing, cloudLayers: KADH_LAYERS }) }));
    expect(cloudLines(fromText)).toEqual([KADH_LINE + LABEL]);
    expect(fromText).toBe(fromNws.replace(KADH_LINE, KADH_LINE + LABEL));
  });

  it('derives no words for the conditions', async () => {
    expect(await render(fake({ id: 'KADH', latest: report(KADH) }))).not.toContain('**Conditions:**');
  });

  describe('the whole answer equals the one without the text', () => {
    const same = async (more: object, line: string | null, text = KADH.text): Promise<void> => {
      const body = report({ ...KADH, text }, more);
      const answer = await render(fake({ id: 'KADH', latest: body }));
      expect(cloudLines(answer)).toEqual(line === null ? [] : [line]);
      expect(answer).toBe(await render(fake({ id: 'KADH', latest: withoutText(body) })));
    };

    it('when NWS gives the layers', () => same({ cloudLayers: KADH_LAYERS }, KADH_LINE));
    it('when NWS gives other layers than the text (made up)', () =>
      same({ cloudLayers: [layer('FEW', 300)] }, '**Cloud Cover:** Few clouds at 984ft'));
    it('when the only layer has no amount (made up)', () => same({ cloudLayers: [layer('', 300)] }, null));
    it('when this server removed a damaged member, so that the list is empty (made up)', () => same({ cloudLayers: ['OVC'] }, null));
    it('when the list has a wrong type (made up)', () => same({ cloudLayers: 'OVC' }, null));
    it('when the report has no list (made up)', () => same({ cloudLayers: undefined }, null));
    it('when one of three layers is damaged (made up)', () => same({}, null, KADH.text.replace('BKN075', 'BKN75')));
    it('when the text has no cloud group (made up)', () => same({}, null, KADH.text.replace(' SCT060 BKN075 OVC090', '')));
    it('when the report names another station than the one asked (made up)', () =>
      same({ station: 'https://api.weather.gov/stations/KBBB' }, null));
  });

  it('takes the text of the list entry that is shown when `latest` has no values', async () => {
    const empty = { temperature: undefined, dewpoint: undefined, windSpeed: undefined, barometricPressure: undefined };
    const latest = report({ ...KADH_CLEAR, at: '2026-12-24T23:20:00+00:00', text: KADH_CLEAR.text.replace('272355Z', '242320Z') }, empty);
    const text = await render(fake({ id: 'KADH', latest, list: [latest, report(KADH)] }));
    expect(cloudLines(text)).toEqual([KADH_LINE + LABEL]);
  });

  it('holds for a station of the forecast office', async () => {
    const text = await render(fake({ id: 'KADH', latest: report(KADH), office: true }));
    expect(cloudLines(text)).toEqual([KADH_LINE + LABEL]);
  });

  it('leaves the cached body as it is, gives the same answer twice, and makes no additional request', async () => {
    const body = deepFreeze(report(KADH));
    const [noaa, plain] = [body, withoutText(body)].map(latest => fake({ id: 'KADH', latest }));
    const first = await render(noaa);
    await render(plain);
    const calls = (one: ReturnType<typeof fake>) => Object.values(one).map(method => method.mock.calls.length);
    expect(calls(noaa)).toEqual(calls(plain));
    expect(cloudLines(first)).toEqual([KADH_LINE + LABEL]);
    expect(await render(noaa)).toBe(first);
  });
});
