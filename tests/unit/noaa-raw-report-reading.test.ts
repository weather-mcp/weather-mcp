/**
 * NOAA current conditions when no recent report of a station has decoded values and no station within
 * 25 km has any: the reading in the raw text of the same report.
 *
 * A decoded reading that the walk or the search finds always wins, because it can carry a heat or
 * frostbite line. The PHHI and PHNL values are recorded ones; the KAAA and KBBB texts are made up.
 * Fixture builders follow tests/unit/noaa-empty-core-station-walk.test.ts (copied, not imported). The
 * list fake tells the 3-row walk list from the 20-row list of the hourly precipitation.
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
import { formatInTimezoneWithZone } from '../../src/utils/timezone.js';
import { textOf } from '../helpers/toolResult.js';

const WASHINGTON = { latitude: 38.8951, longitude: -77.0364 };
const WHEELER = { latitude: 21.475545, longitude: -158.035174 };
/** 14:00 in Washington: the sun is up. */
const NOW = new Date('2026-08-13T18:00:00Z');
const KM_PER_DEGREE = (6371 * Math.PI) / 180;

const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const north = (km: number) => ({ type: 'Point', coordinates: [WASHINGTON.longitude, WASHINGTON.latitude + km / KM_PER_DEGREE] });
const quantity = (unitCode: string, value: unknown) => ({ unitCode: `wmoUnit:${unitCode}`, value });

function observation(id: string, timestamp: string, more: object = {}): ObservationResponse {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${id}`,
      timestamp,
      textDescription: '',
      temperature: quantity('degC', null),
      dewpoint: quantity('degC', null),
      windDirection: quantity('degree_(angle)', null),
      windSpeed: quantity('km_h-1', null),
      windGust: quantity('km_h-1', null),
      barometricPressure: quantity('Pa', null),
      visibility: quantity('m', 16090),
      relativeHumidity: quantity('percent', null),
      ...more,
    },
  } as unknown as ObservationResponse;
}

/** An empty report with a raw text of the same minute. */
function rawAt(id: string, timestamp: string, groups: string, more: object = {}): ObservationResponse {
  const time = timestamp.slice(8, 10) + timestamp.slice(11, 13) + timestamp.slice(14, 16);
  return observation(id, timestamp, { rawMessage: `${id} ${time}Z ${groups}`, ...more });
}

/** Three empty reports of a station, newest first, that all read as `groups`. */
const rawList = (id: string, groups: string, ages = [10, 70, 130]): ObservationResponse[] =>
  ages.map(age => rawAt(id, minutesAgo(age), groups));

const decoded = (id: string, timestamp: string, tempC = 18): ObservationResponse =>
  observation(id, timestamp, {
    temperature: quantity('degC', tempC), dewpoint: quantity('degC', 10), windDirection: quantity('degree_(angle)', 270),
    windSpeed: quantity('km_h-1', 10), barometricPressure: quantity('Pa', 101500), relativeHumidity: quantity('percent', 50),
  });

const withoutRaw = (list: ObservationResponse[]): ObservationResponse[] =>
  list.map(entry => ({ ...entry, properties: { ...entry.properties, rawMessage: undefined } }));

interface StationFixture {
  id: string;
  name: string;
  geometry?: unknown;
  timeZone?: string;
  /** Newest first; the first is `latest`. Empty: both requests fail. */
  reports: ObservationResponse[];
  latest?: ObservationResponse;
  listFails?: true;
  /** The 20-row list; left out: that request fails. */
  long?: ObservationResponse[];
}

function buildNoaaFake(fixtures: StationFixture[], office: StationFixture[] = []) {
  const all = [...fixtures, ...office];
  const find = (id: string) => all.find(fixture => fixture.id === id);
  const listed = (fixture: StationFixture) => ({
    geometry: fixture.geometry ?? north(5),
    properties: { stationIdentifier: fixture.id, name: fixture.name, timeZone: fixture.timeZone ?? 'America/New_York' },
  });
  return {
    getStations: vi.fn().mockResolvedValue({ type: 'FeatureCollection', features: fixtures.map(listed) }),
    getOfficeStations: vi.fn().mockResolvedValue({ stations: office.map(listed), failed: false }),
    getLatestObservation: vi.fn((id: string) => {
      const latest = find(id)?.latest ?? find(id)?.reports[0];
      return latest ? Promise.resolve(latest) : Promise.reject(new Error('failed'));
    }),
    getObservations: vi.fn((id: string, _from: unknown, _to: unknown, limit: number) => {
      const fixture = find(id);
      const features = limit === 3 ? (fixture?.listFails ? undefined : fixture?.reports.slice(0, 3)) : fixture?.long;
      return features ? Promise.resolve({ type: 'FeatureCollection', features }) : Promise.reject(new Error('failed'));
    }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
}

type Handler = typeof handleGetCurrentConditions | typeof handleGetWeatherSummary;

async function render(
  noaa: ReturnType<typeof buildNoaaFake>, extra: Record<string, unknown> = {}, handler: Handler = handleGetCurrentConditions
): Promise<string> {
  return textOf(
    await handler(
      { ...WASHINGTON, source: 'noaa', ...extra },
      noaa as unknown as NOAAService,
      { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn() } as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    )
  );
}

const STATION_LINES: Record<string, string> = {
  KAAA: '**Station:** Alpha Field (KAAA), 3.1 mi away',
  KBBB: '**Station:** Bravo Field (KBBB), 7.5 mi away',
  KCCC: '**Station:** Charlie Field (KCCC), 12.4 mi away',
  PHHI: '**Station:** Wheeler Air Force Base / Oahu (PHHI), 0.5 mi away',
  PHNL: '**Station:** Daniel K Inouye International Airport (PHNL), 11.0 mi away',
};
const shows = (id: string): string => STATION_LINES[id]!;
const RAW_NOTE =
  '*NWS gives no decoded values for this station report. The temperature, dew point, humidity, wind and pressure below are read from the raw text of the same report; NWS may not have checked them.*';
const RAW_NOTE_DRY =
  '*NWS gives no decoded values for this station report. The temperature, wind and pressure below are read from the raw text of the same report; NWS may not have checked them.*';
const NO_CORE_NOTE =
  'ℹ️ **This station observation has no readable temperature, dew point, wind speed or barometric pressure.** For an airport report, call get_current_conditions with source "metar".';
const BRAVO_FOR_ALPHA =
  '*Nearest station (KAAA) gave no temperature, dew point, wind speed or pressure; showing Bravo Field (KBBB), 7.5 mi from the requested point, instead.*';

const MILD = '03012G26KT 10SM SCT041 26/14 A3024 RMK AO2 T02560144 $';

const alpha = (reports: ObservationResponse[], more: Partial<StationFixture> = {}): StationFixture =>
  ({ id: 'KAAA', name: 'Alpha Field', geometry: north(5), reports, ...more });
const bravo = (reports: ObservationResponse[], more: Partial<StationFixture> = {}): StationFixture =>
  ({ id: 'KBBB', name: 'Bravo Field', geometry: north(12), reports, ...more });

const count = (text: string, line: string): number => text.split('\n').filter(l => l === line).length;

describe('NOAA reading from the raw text of a report without decoded values', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the values, one line that says so, and the time of the report read', async () => {
    const text = await render(buildNoaaFake([alpha(rawList('KAAA', MILD))]));
    const time = formatInTimezoneWithZone(minutesAgo(10), 'America/New_York', 'medium', '12h');

    expect(text.split('\n').slice(0, 13)).toEqual([
      '# Current Weather Conditions',
      '',
      shows('KAAA'),
      `**Time:** ${time} (10 minutes ago)`,
      '',
      RAW_NOTE,
      '',
      '**Temperature:** 78°F',
      '**Dewpoint:** 58°F',
      '**Humidity:** 50%',
      '**Wind:** 14 mph from 30°, gusting to 30 mph',
      '**Pressure:** 30.24 inHg (altimeter setting)',
      '**Visibility:** 10.0 miles (clear)',
    ]);
    expect(count(text, RAW_NOTE)).toBe(1);
    expect(text).not.toContain(NO_CORE_NOTE);
  });

  it('gives metric values, and the same reading in the summary', async () => {
    const metric = await render(buildNoaaFake([alpha(rawList('KAAA', MILD))]), { units: 'metric' });
    expect(metric.split('\n')).toEqual(expect.arrayContaining([
      RAW_NOTE, '**Temperature:** 26°C', '**Dewpoint:** 14°C', '**Wind:** 22 km/h from 30°, gusting to 48 km/h', '**Pressure:** 1024 hPa (altimeter setting)',
    ]));

    const summary = await render(buildNoaaFake([alpha(rawList('KAAA', MILD))]), { include: ['current'] }, handleGetWeatherSummary);
    expect(count(summary, RAW_NOTE)).toBe(1);
    expect(count(summary, '**Temperature:** 78°F')).toBe(1);
  });

  it('leaves dew point and humidity out of the values and of the line when the gap is too large', async () => {
    const text = await render(buildNoaaFake([alpha(rawList('KAAA', '15011G16KT 9SM FEW042 30/M32 A2990 RMK AO2'))]));
    expect(count(text, RAW_NOTE_DRY)).toBe(1);
    expect(count(text, '**Temperature:** 86°F')).toBe(1);
    expect(text).not.toContain('**Dewpoint:**');
    expect(text).not.toContain('**Humidity:**');
  });

  describe('a decoded reading wins', () => {
    it('of the same station: the answer is the one from the same bodies without raw text', async () => {
      const list = [...rawList('KAAA', MILD, [10, 70]), decoded('KAAA', minutesAgo(130))];
      const text = await render(buildNoaaFake([alpha(list)]));
      expect(count(text, '**Temperature:** 64°F')).toBe(1);
      expect(text).toBe(await render(buildNoaaFake([alpha(withoutRaw(list))])));
    });

    it('of a station within 25 km: the answer is the one from the same bodies without raw text', async () => {
      const list = rawList('KAAA', MILD);
      const near = bravo([decoded('KBBB', minutesAgo(20))]);
      const text = await render(buildNoaaFake([alpha(list), near]));
      expect(count(text, shows('KBBB'))).toBe(1);
      expect(count(text, BRAVO_FOR_ALPHA)).toBe(1);
      expect(count(text, '**Temperature:** 64°F')).toBe(1);
      expect(text).toBe(await render(buildNoaaFake([alpha(withoutRaw(list)), near])));
    });

    it('of a third station, although the second one has a raw text that reads', async () => {
      const text = await render(buildNoaaFake([
        alpha(rawList('KAAA', MILD)), bravo(rawList('KBBB', MILD)),
        { id: 'KCCC', name: 'Charlie Field', geometry: north(20), reports: [decoded('KCCC', minutesAgo(20))] },
      ]));
      expect(count(text, shows('KCCC'))).toBe(1);
      expect(text).not.toContain('raw text');
    });

    describe('at Wheeler AFB on 22 December 2026, 21:15Z (recorded rows)', () => {
      const phhi: StationFixture = {
        id: 'PHHI', name: 'Wheeler Air Force Base / Oahu', timeZone: 'Pacific/Honolulu',
        geometry: { type: 'Point', coordinates: [-158.03, 21.48] },
        reports: [
          observation('PHHI', '2026-12-22T20:55:00+00:00', { rawMessage: 'PHHI 222055Z AUTO 04009KT 10SM FEW016 FEW030 SCT037 23/18 A3015 RMK AO2 DZB16E24 SLP201 P0001 60001 T02340183 50012 $' }),
          observation('PHHI', '2026-12-22T20:24:00+00:00', { rawMessage: 'PHHI 222024Z AUTO 06004KT 10SM FEW021 SCT029 OVC039 22/19 A3016 RMK AO2 DZE1955DZB16E24 SLP205 $' }),
          observation('PHHI', '2026-12-22T19:55:00+00:00', { rawMessage: 'PHHI 221955Z AUTO 01003KT 10SM FEW036 22/19 A3016 RMK AO2 DZB1855E02RAB02E12DZB12E14RAB14E15 SLP205 P0000 T02230191 $' }),
        ],
      };
      const phnl: StationFixture = {
        id: 'PHNL', name: 'Daniel K Inouye International Airport', timeZone: 'Pacific/Honolulu',
        geometry: { type: 'Point', coordinates: [-157.93, 21.35] },
        reports: [observation('PHNL', '2026-12-22T20:53:00+00:00', {
          textDescription: 'Partly Cloudy',
          temperature: quantity('degC', 26.7), dewpoint: quantity('degC', 18.3), windDirection: quantity('degree_(angle)', 40),
          windSpeed: quantity('km_h-1', 24.12), barometricPressure: quantity('Pa', 102030),
          relativeHumidity: quantity('percent', 60.023831247926), heatIndex: quantity('degC', 27.713955129977222),
          cloudLayers: [{ base: { unitCode: 'wmoUnit:m', value: 760 }, amount: 'FEW' }, { base: { unitCode: 'wmoUnit:m', value: 1100 }, amount: 'SCT' }],
        })],
      };
      beforeEach(() => {
        vi.setSystemTime(new Date('2026-12-22T21:15:00Z'));
      });

      it.each<[string, Handler, object]>([
        ['current conditions', handleGetCurrentConditions, {}],
        ['the summary', handleGetWeatherSummary, { include: ['current'] }],
      ])('keeps the heat line of PHNL in %s', async (_label, handler, extra) => {
        const text = await render(buildNoaaFake([phhi, phnl]), { ...WHEELER, ...extra }, handler);
        expect(count(text, shows('PHNL'))).toBe(1);
        expect(text).toMatch(/^🥵 \*\*Heat stress \(Elevated\):\*\* estimated WBGT 81°F — /m);
        expect(text).not.toContain('raw text');
      });

      it('shows the raw reading of PHHI when PHNL is not available', async () => {
        const text = await render(buildNoaaFake([phhi, { ...phnl, reports: [] }]), WHEELER);
        expect(text.split('\n')).toEqual(expect.arrayContaining([shows('PHHI'), RAW_NOTE, '**Temperature:** 74°F']));
        expect(text).not.toContain('; showing ');
      });
    });
  });

  it('shows the raw reading of the second station when the nearest has none', async () => {
    const text = await render(buildNoaaFake([alpha([observation('KAAA', minutesAgo(5))]), bravo(rawList('KBBB', MILD))]));
    const lines = text.split('\n');
    expect(lines[2]).toBe(shows('KBBB'));
    expect(lines.slice(4, 9)).toEqual(['', BRAVO_FOR_ALPHA, '', RAW_NOTE, '']);
    expect(lines).toContain('**Temperature:** 78°F');
  });

  it('takes the first raw reading that the search meets', async () => {
    const text = await render(buildNoaaFake([
      alpha([observation('KAAA', minutesAgo(5))]), bravo(rawList('KBBB', MILD)),
      { id: 'KCCC', name: 'Charlie Field', geometry: north(20), reports: rawList('KCCC', '03012KT 10SM 20/14 A3024') },
    ]));
    expect(text.split('\n')).toEqual(expect.arrayContaining([shows('KBBB'), BRAVO_FOR_ALPHA, '**Temperature:** 78°F']));
  });

  it('takes the raw reading of the nearest station before that of the second', async () => {
    const text = await render(buildNoaaFake([alpha(rawList('KAAA', MILD)), bravo(rawList('KBBB', '03012KT 10SM 20/14 A3024'))]));
    expect(text.split('\n')).toEqual(expect.arrayContaining([shows('KAAA'), RAW_NOTE, '**Temperature:** 78°F']));
    expect(text).not.toContain('; showing ');
  });

  it('puts the time, the 2-hour warning and the line in that order', async () => {
    const text = await render(buildNoaaFake([alpha(rawList('KAAA', MILD, [180, 240]))]));
    const time = formatInTimezoneWithZone(minutesAgo(180), 'America/New_York', 'medium', '12h');
    expect(text.split('\n').slice(3, 9)).toEqual([
      `**Time:** ${time} (3 hours ago)`,
      '',
      '⚠️ **This observation is 3 hours old** — the station may have stopped reporting. Conditions may have changed substantially.',
      '',
      RAW_NOTE,
      '',
    ]);
  });

  it('reads with a partner that is 6 hours old, and not a minute older', async () => {
    const latest = observation('KAAA', minutesAgo(5));
    const list = (older: number) => alpha(rawList('KAAA', MILD, [300, older]), { latest });
    const text = await render(buildNoaaFake([list(360)]));
    expect(text).toContain('(5 hours ago)');
    expect(text).toContain('⚠️ **This observation is 5 hours old**');
    expect(count(text, RAW_NOTE)).toBe(1);
    expect(count(await render(buildNoaaFake([list(361)])), NO_CORE_NOTE)).toBe(1);
  });

  it('names the station asked when the report names none', async () => {
    const list = rawList('KAAA', MILD).map(entry => ({ ...entry, properties: { ...entry.properties, station: undefined } }));
    const text = await render(buildNoaaFake([alpha(list as unknown as ObservationResponse[])]));
    expect(count(text, shows('KAAA'))).toBe(1);
    expect(count(text, RAW_NOTE)).toBe(1);
  });

  describe('the answer stays the one without raw text', () => {
    const same = async (fixture: StationFixture): Promise<void> => {
      const text = await render(buildNoaaFake([fixture]));
      expect(count(text, NO_CORE_NOTE)).toBe(1);
      expect(text).toBe(await render(buildNoaaFake([{
        ...fixture, reports: withoutRaw(fixture.reports),
        ...(fixture.latest ? { latest: withoutRaw([fixture.latest])[0] } : {}),
      }])));
    };

    it('when the list request fails', () => same(alpha(rawList('KAAA', MILD), { listFails: true })));
    it('when the raw reports are over 6 hours old', () =>
      same(alpha(rawList('KAAA', MILD, [361, 420]), { latest: observation('KAAA', minutesAgo(5)) })));
    it('when the station field of the reports names another station', () =>
      same(alpha(rawList('KAAA', MILD).map(entry => ({
        ...entry, properties: { ...entry.properties, station: 'https://api.weather.gov/stations/KBBB' },
      })))));
    it('when only one report reads', () => same(alpha([observation('KAAA', minutesAgo(5)), ...rawList('KAAA', MILD, [65])])));
    it('when the server removed a badly typed temperature from the report', () =>
      same(alpha([20, 80].map(age => rawAt('KAAA', minutesAgo(age), MILD, { temperature: quantity('degC', '25.6') })))));
  });

  describe('safety lines', () => {
    const cold = '31025KT 10SM CLR M25/M30 A2990 RMK AO2 T12501300';
    const hot = '18005KT 10SM CLR 35/26 A2990 RMK AO2 T03500260';
    it.each<[string, string, object]>([
      ['a wind chill of 0 °C at -25 °C', cold, { windChill: quantity('degC', 0) }],
      ['a wind chill of -45 °C at 35 °C', hot, { windChill: quantity('degC', -45) }],
      ['a heat index of 60 °C at 35 °C', hot, { heatIndex: quantity('degC', 60) }],
    ])('are worked out from the raw values only, not from %s that the report still had', async (_label, groups, left) => {
      const list = [rawAt('KAAA', minutesAgo(10), groups, left), rawAt('KAAA', minutesAgo(70), groups)];
      for (const [handler, extra] of [[handleGetCurrentConditions, {}], [handleGetWeatherSummary, { include: ['current'] }]] as const) {
        const text = await render(buildNoaaFake([alpha(list)]), extra, handler);
        expect(text).toMatch(groups === cold ? /^🥶 \*\*Frostbite risk \(/m : /^🥵 \*\*Heat stress \(/m);
        expect(text).toBe(await render(buildNoaaFake([alpha(rawList('KAAA', groups, [10, 70]))]), extra, handler));
      }
    });

    it('gives a heat line from a hot and humid text', async () => {
      const list = rawList('KAAA', '18005KT 10SM CLR 35/26 A2990 RMK AO2 T03500260');
      expect(await render(buildNoaaFake([alpha(list)]))).toMatch(/^🥵 \*\*Heat stress \(/m);
      expect(await render(buildNoaaFake([alpha(withoutRaw(list))]))).not.toContain('🥵');
    });

    it('gives a frostbite line from a cold and windy text', async () => {
      const list = rawList('KAAA', '31025KT 10SM CLR M25/M30 A2990 RMK AO2 T12501300');
      expect(await render(buildNoaaFake([alpha(list)]))).toMatch(/^🥶 \*\*Frostbite risk \(/m);
      expect(await render(buildNoaaFake([alpha(withoutRaw(list))]))).not.toContain('🥶');
    });
  });

  describe('a latest report with no readable time', () => {
    it('that is empty gives way to the raw reading of its station', async () => {
      const text = await render(buildNoaaFake([alpha(rawList('KAAA', MILD), { latest: observation('KAAA', '') })]));
      expect(text.split('\n')).toEqual(expect.arrayContaining([shows('KAAA'), RAW_NOTE, '**Temperature:** 78°F']));
      expect(text).toContain('(10 minutes ago)');
      expect(text).not.toContain('no readable time');
    });

    it('that has readings stays', async () => {
      const list = rawList('KAAA', MILD);
      const latest = decoded('KAAA', '');
      const text = await render(buildNoaaFake([alpha(list, { latest })]));
      expect(count(text, '**Temperature:** 64°F')).toBe(1);
      expect(text).toBe(await render(buildNoaaFake([alpha(withoutRaw(list), { latest })])));
    });
  });

  describe('two bodies of one report: `latest` holds words that the list entry lacks', () => {
    const words = {
      textDescription: 'Thunderstorms and Heavy Rain',
      cloudLayers: [{ base: quantity('m', 300), amount: 'OVC' }],
      visibility: quantity('m', 3220),
      precipitationLast3Hours: quantity('mm', 25.4),
      snowDepth: quantity('m', 0.2),
      maxTemperatureLast24Hours: quantity('degC', 30),
    };
    const bare = { visibility: quantity('m', null), cloudLayers: [] };
    const list = (id: string) => [10, 70].map(age => rawAt(id, minutesAgo(age), MILD, bare));
    const latest = (id: string, more: object = {}) => observation(id, minutesAgo(10), { ...words, ...more });
    const long = (id: string) => [rawAt(id, new Date('2026-08-13T17:51:00Z').toISOString(), MILD, { precipitationLastHour: quantity('mm', 12.7) })];
    /** Everything that is printed for the empty report, but the note that it has no values. */
    const printed = (text: string): string[] =>
      text.split('\n').filter(line => line !== '' && line !== NO_CORE_NOTE);

    it.each<[string, Handler, Record<string, unknown>]>([
      ['current conditions', handleGetCurrentConditions, {}],
      ['current conditions, metric', handleGetCurrentConditions, { units: 'metric' }],
      ['the summary', handleGetWeatherSummary, { include: ['current'] }],
    ])('%s: every line of the empty report stays, and the values come in', async (_label, handler, extra) => {
      const fixture = (reports: ObservationResponse[]) => buildNoaaFake([alpha(reports, { latest: latest('KAAA') })]);
      const before = printed(await render(fixture(withoutRaw(list('KAAA'))), extra, handler));
      expect(before.join('\n')).toMatch(/Conditions:\*\* Thunderstorms and Heavy Rain[^]*24-Hour Range[^]*Visibility[^]*Cloud Cover[^]*Last 3 Hours[^]*Snow/);
      const after = await render(fixture(list('KAAA')), extra, handler);
      expect(count(after, RAW_NOTE)).toBe(1);
      expect(after).toContain('**Temperature:**');
      expect(printed(after)).toEqual(expect.arrayContaining(before));
    });

    it('starts the hourly precipitation lookup from the words of `latest`', async () => {
      const noaa = buildNoaaFake([alpha(list('KAAA'), {
        latest: latest('KAAA', { precipitationLast3Hours: undefined }), long: long('KAAA'),
      })]);
      const text = await render(noaa);
      expect(noaa.getObservations.mock.calls.map(call => call[3])).toEqual([3, 20]);
      expect(text).toMatch(/^\*\*Hour to .*:\*\* 0\.50 in/m);
      expect(count(text, RAW_NOTE)).toBe(1);
    });

    it('holds for a station that the search found', async () => {
      const text = await render(buildNoaaFake([
        alpha([observation('KAAA', minutesAgo(5))]), bravo(list('KBBB'), { latest: latest('KBBB') }),
      ]));
      expect(text.split('\n')).toEqual(expect.arrayContaining([shows('KBBB'), RAW_NOTE, '**Conditions:** Thunderstorms and Heavy Rain']));
      expect(text).toContain('**Cloud Cover:**');
    });

    it('still leaves out a wind chill and a heat index of `latest`', async () => {
      const left = { windChill: quantity('degC', -45), heatIndex: quantity('degC', 60) };
      const [withLeft, without] = [left, {}].map(more => buildNoaaFake([alpha(list('KAAA'), { latest: latest('KAAA', more) })]));
      expect(await render(withLeft)).toBe(await render(without));
    });

    it('shows no words that only the list entry has, as before', async () => {
      const wordy = [10, 70].map(age => rawAt('KAAA', minutesAgo(age), MILD, words));
      const text = await render(buildNoaaFake([alpha(wordy, { latest: observation('KAAA', minutesAgo(10)) })]));
      expect(count(text, RAW_NOTE)).toBe(1);
      expect(text).not.toContain('Thunderstorms');
    });

    it('never mixes in a `latest` of another time, of no time or of another station', async () => {
      const answer = async (body: ObservationResponse) => render(buildNoaaFake([alpha(list('KAAA'), { latest: body })]));
      for (const body of [observation('KAAA', minutesAgo(9), words), observation('KAAA', '', words), latest('KBBB')]) {
        const text = await answer(body);
        expect(count(text, RAW_NOTE)).toBe(1);
        expect(count(text, shows('KAAA'))).toBe(1);
        expect(text).not.toContain('Thunderstorms');
      }
    });

    it('keeps what is known of a field of `latest` that could not be read', async () => {
      // A damaged last-hour amount still marks the report as an hourly one
      const damaged = latest('KAAA', { precipitationLastHour: 'x', precipitationLast3Hours: undefined });
      const noaa = buildNoaaFake([alpha(list('KAAA'), { latest: damaged })]);
      expect(count(await render(noaa), RAW_NOTE)).toBe(1);
      expect(noaa.getObservations.mock.calls.map(call => call[3])).toEqual([3]);
    });
  });

  it('is never used for a station of the forecast office', async () => {
    const listOf = (list: ObservationResponse[]) =>
      buildNoaaFake([], [alpha([observation('KAAA', minutesAgo(5))]), bravo(list)]);
    // The office path does work with these bodies when one is decoded
    expect(await render(listOf([decoded('KBBB', minutesAgo(10))]))).toContain('**Temperature:** 64°F');
    const list = rawList('KBBB', MILD);
    const outcome = (noaa: ReturnType<typeof buildNoaaFake>) => render(noaa).catch((error: Error) => error.message);
    const text = await outcome(listOf(list));
    expect(text).not.toContain('raw text');
    expect(text).toBe(await outcome(listOf(withoutRaw(list))));
  });

  it('keeps the raw reading when the precipitation lookup that it starts fails (PHHI, 23 December, recorded)', async () => {
    vi.setSystemTime(new Date('2026-12-23T15:30:00Z'));
    const noaa = buildNoaaFake([{
      id: 'PHHI', name: 'Wheeler', timeZone: 'Pacific/Honolulu', geometry: { type: 'Point', coordinates: [-158.03, 21.48] },
      reports: [
        observation('PHHI', '2026-12-23T15:27:00+00:00', { rawMessage: '' }),
        observation('PHHI', '2026-12-23T15:17:00+00:00', { textDescription: 'Light Drizzle', rawMessage: 'PHHI 231517Z AUTO 02003KT 9SM -DZ FEW013 FEW020 BKN025 BKN042 20/18 A3007 RMK AO2 DZB12 CIG 025V041 BKN025 V SCT SLP174 $' }),
        observation('PHHI', '2026-12-23T15:12:00+00:00', { textDescription: 'Light Drizzle', rawMessage: 'PHHI 231512Z AUTO 35005KT 10SM -DZ FEW013 SCT025 BKN041 20/17 A3007 RMK AO2 DZB12 SLP174 $' }),
      ],
    }]);
    const text = await render(noaa, WHEELER);
    expect(noaa.getObservations.mock.calls.map(call => call[3])).toEqual([3, 20]);
    expect(text.split('\n')).toEqual(expect.arrayContaining([RAW_NOTE, '**Temperature:** 68°F', '**Conditions:** Light Drizzle']));
    expect(text).toContain('(13 minutes ago)');
  });
});
