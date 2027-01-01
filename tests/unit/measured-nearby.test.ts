import { describe, expect, it } from 'vitest';
import type { UnitPreferences } from '../../src/config/units.js';
import type { MeasuredProvider, StationInfo, StationReading } from '../../src/types/measuredStation.js';
import { calculateDistance } from '../../src/utils/distance.js';
import {
  MEASURED_PROVIDERS,
  MEASURED_SECTION_WAIT_MS,
  MEASURED_SITE_TOLERANCE_KM,
  MEASURED_SLOW_MAX_AGE_MS,
  MEASURED_TEMPERATURE_DIFFERENCE_C,
  fitsMainTemperature,
  formatMeasuredSection,
  isCodeOfProvider,
  isCodeOutside,
  isPlausiblePosition,
  isSameSite,
  joinStations,
  measuredBox,
  measuredMaxAgeMs,
  measuredPoint,
  measuredProvidersAt,
  nearestStations,
  selectMeasuredReading,
  uniqueStations,
  valueInRange,
  windKmhFromMps,
  type MeasuredReading
} from '../../src/utils/measuredNearby.js';
import { HUB_NETHERLANDS, HUB_NORWAY } from '../../src/utils/meteoGateObservations.js';
import { windLine } from '../../src/utils/stationReadingText.js';

// Station places, heights and values are those of the recorded answers of 2026-12-27, 02:05Z (G67).
const NOW = Date.parse('2026-12-27T02:07:00Z');
const REPORT = Date.parse('2026-12-27T02:00:00Z');
const MIN = 60_000;

const METRIC_12H: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h'
};
const METRIC_24H: UnitPreferences = { ...METRIC_12H, timeFormat: '24h' };
const IMPERIAL: UnitPreferences = {
  temperature: 'F',
  windSpeed: 'mph',
  precipitation: 'inch',
  pressure: 'inHg',
  distance: 'mi',
  timeFormat: '12h'
};

function station(overrides: Partial<StationReading> = {}): StationReading {
  return {
    stationId: '11200',
    name: 'KALS',
    latitude: 47.004722,
    longitude: 12.646389,
    elevationM: 1352,
    observedAtMs: REPORT,
    temperatureC: -1.6,
    ...overrides
  };
}

const KALS = station();
const SONNBLICK = station({
  stationId: '11343',
  name: 'SONNBLICK - AUTOM.',
  latitude: 47.054167,
  longitude: 12.9575,
  elevationM: 3109,
  temperatureC: -2.4
});
const HAUPTBAHNHOF = station({
  stationId: '8989037',
  name: 'INNSBRUCK/HAUPTBAHNHOF',
  latitude: 47.260556,
  longitude: 11.405,
  elevationM: 611,
  temperatureC: 0.2
});
const HUNGERBURG = station({
  stationId: '8989035',
  name: 'INNSBRUCK/HUNGERBURG',
  latitude: 47.287778,
  longitude: 11.3975,
  elevationM: 920,
  temperatureC: 0.6
});
const AUSTRIA = [SONNBLICK, KALS, HAUPTBAHNHOF, HUNGERBURG];

const HEILIGENBLUT = [47.04, 12.84] as const;
const IGLS = [47.23, 11.41] as const;
const GROSSGLOCKNER = [47.0742, 12.6939] as const;

function pick(
  readings: readonly StationReading[],
  point: readonly [number, number] = [47.004722, 12.646389],
  elevation: unknown = 1352,
  now = NOW
): MeasuredReading | null {
  return selectMeasuredReading(readings, point[0], point[1], elevation, now);
}

describe('measuredProvidersAt', () => {
  // Points in several boxes list all of them; the country decides which one is asked.
  const POINTS: Array<[string, number, number, MeasuredProvider[]]> = [
    ['Helsinki', 60.17, 24.94, ['fmi', 'metno']],
    ['Kilpisjärvi', 69.05, 20.79, ['fmi', 'smhi', 'metno']],
    ['Tornio', 65.85, 24.15, ['fmi', 'smhi', 'metno']],
    ['Mariehamn', 60.1, 19.94, ['fmi', 'smhi', 'metno']],
    ['Copenhagen', 55.68, 12.57, ['dmi', 'smhi']],
    ['Malmö', 55.6, 13.0, ['dmi', 'smhi']],
    ['Bornholm', 55.1, 14.9, ['dmi', 'dwd']],
    ['Nuuk', 64.18, -51.72, ['dmi']],
    ['Qaanaaq', 77.47, -69.23, ['dmi']],
    ['Tórshavn', 62.01, -6.77, ['dmi']],
    ['Vienna', 48.21, 16.37, ['geosphere']],
    ['Bregenz', 47.5, 9.75, ['geosphere', 'meteoswiss', 'dwd']],
    ['Salzburg', 47.8, 13.04, ['geosphere', 'dwd']],
    ['Munich', 48.14, 11.58, ['geosphere', 'dwd']],
    ['Berlin', 52.52, 13.41, ['dwd']],
    ['Flensburg', 54.79, 9.45, ['dmi', 'dwd']],
    ['Stockholm', 59.33, 18.07, ['smhi', 'metno']],
    ['Göteborg', 57.71, 11.97, ['dmi', 'smhi']],
    ['Zurich', 47.38, 8.54, ['meteoswiss', 'dwd']],
    ['Geneva', 46.2, 6.14, ['meteoswiss']],
    // Inside a box, in another country: a request and no claim (G53).
    ['Reykjavik', 64.15, -21.94, ['dmi']],
    ['Prague', 50.08, 14.44, ['dwd', 'chmi']],
    ['Strasbourg', 48.57, 7.75, ['dwd']],
    ['Como', 45.81, 9.08, ['meteoswiss']],
    ['Ljubljana', 46.05, 14.51, ['arso']],
    ['Maribor', 46.56, 15.65, ['geosphere', 'arso']],
    ['Klagenfurt', 46.62, 14.31, ['geosphere', 'arso']],
    ['Zagreb', 45.81, 15.98, ['arso']],
    ['Trieste', 45.65, 13.77, ['arso']],
    ['Brno', 49.2, 16.61, ['chmi']],
    ['Dresden', 51.05, 13.74, ['dwd', 'chmi']],
    ['Passau', 48.57, 13.46, ['geosphere', 'dwd', 'chmi']],
    ['Riga', 56.95, 24.11, ['smhi', 'lvgmc']],
    ['Daugavpils', 55.87, 26.54, ['lvgmc']],
    ['Oslo', 59.91, 10.75, ['metno']],
    ['Bergen', 60.39, 5.32, ['metno']],
    ['Tromsø', 69.65, 18.96, ['metno']],
    ['Longyearbyen', 78.22, 15.64, ['metno']],
    ['Kautokeino', 69.01, 23.04, ['fmi', 'smhi', 'metno']],
    ['Kirkenes', 69.73, 30.05, ['fmi', 'metno']],
    ['Tallinn', 59.44, 24.75, ['metno']],
    ['Visby', 57.63, 18.3, ['smhi']],
    ['Brussels', 50.85, 4.35, ['rmi', 'knmi']],
    ['Antwerp', 51.22, 4.4, ['rmi', 'knmi']],
    ['Eindhoven', 51.44, 5.48, ['rmi', 'knmi']],
    ['Maastricht', 50.85, 5.69, ['rmi', 'knmi']],
    ['Liège', 50.63, 5.57, ['rmi']],
    ['Lille', 50.63, 3.06, ['rmi']],
    ['De Haan', 51.27, 3.03, ['rmi']],
    ['Luxembourg', 49.61, 6.13, ['dwd', 'rmi']],
    ['Amsterdam', 52.37, 4.9, ['knmi']],
    ['Groningen', 53.22, 6.57, ['dwd', 'knmi']],
    ['Cologne', 50.94, 6.96, ['dwd', 'knmi']],
    ['Aachen', 50.78, 6.08, ['dwd', 'rmi', 'knmi']],
    ['Bolzano', 46.5, 11.35, ['geosphere', 'southtyrol']],
    ['Vetta d’Italia, the northernmost place of Italy', 47.09, 12.18, ['geosphere', 'southtyrol']],
    ['Trento', 46.07, 11.12, ['trentino']],
    ['Rovereto, south of the boxes of South Tyrol', 45.89, 11.04, ['trentino']],
    ['Canazei, the north of Trentino', 46.477, 11.771, ['geosphere', 'trentino']],
    ['Salorno, the last place of South Tyrol', 46.24, 11.21, ['southtyrol']],
    ['Belluno', 46.14, 12.22, ['southtyrol']],
    ['Passo Tonale, on the side of Lombardy', 46.255, 10.55, ['meteoswiss', 'southtyrol']],
    ['Asiago', 45.87, 11.51, ['trentino']],
    ['Storo', 45.85, 10.57, ['meteoswiss', 'trentino']],
    ['Bormio', 46.47, 10.37, ['geosphere', 'meteoswiss', 'southtyrol']],
    ['Cortina d’Ampezzo', 46.54, 12.14, ['geosphere', 'southtyrol']],
    ['Müstair', 46.62, 10.45, ['geosphere', 'meteoswiss', 'southtyrol']],
    // Austria, outside: the same requests as before South Tyrol was added.
    ['Innsbruck', 47.27, 11.39, ['geosphere', 'dwd']],
    ['Matrei in Osttirol', 47.0, 12.54, ['geosphere']],
    ['Lienz', 46.83, 12.77, ['geosphere']],
    ['Scuol', 46.8, 10.3, ['geosphere', 'meteoswiss', 'southtyrol']],
    ['Verona', 45.44, 10.99, []],
    ['Milan', 45.46, 9.19, []]
  ];

  it.each(POINTS)('%s', (_name, latitude, longitude, expected) => {
    expect(measuredProvidersAt(latitude, longitude)).toEqual(expected);
  });

  it.each([
    ['Denver', 39.74, -104.99],
    ['Toronto', 43.65, -79.38],
    ['Singapore', 1.29, 103.85],
    ['Paris', 48.86, 2.35],
    ['Murmansk', 68.97, 33.08],
    ['Bjørnøya, between the two Norwegian boxes', 74.5, 19.0],
    ['Kralendijk, in the Caribbean Netherlands', 12.15, -68.27],
    ['no number', Number.NaN, 16.37]
  ])('no provider at %s', (_name, latitude, longitude) => {
    expect(measuredProvidersAt(latitude, longitude)).toEqual([]);
  });

  it('a known code gives one provider at most, at every point', () => {
    for (const [, latitude, longitude] of POINTS) {
      for (const code of ['fi', 'ax', 'dk', 'gl', 'fo', 'at', 'se', 'ch', 'li', 'de', 'no', 'cz', 'it', 'si', 'lv', 'pl', 'hr', 'lt', 'sk', 'ee', 'be', 'nl', 'sj', 'lu', 'fr']) {
        const own = measuredProvidersAt(latitude, longitude).filter((provider) => isCodeOfProvider(code, provider));
        expect(own.length).toBeLessThanOrEqual(1);
      }
    }
  });

  it('holds each box to its edges', () => {
    const corners: Record<Exclude<MeasuredProvider, 'southtyrol' | 'trentino'>, number[][]> = {
      fmi: [[59.6, 70.2, 19.0, 31.7]],
      dmi: [
        [54.5, 57.9, 7.9, 15.3],
        [59.7, 83.8, -73.3, -11.2],
        [61.3, 62.5, -7.8, -6.2]
      ],
      geosphere: [[46.3, 49.1, 9.4, 17.3]],
      smhi: [[55.3, 69.1, 10.9, 24.2]],
      meteoswiss: [[45.8, 47.9, 5.9, 10.6]],
      dwd: [[47.2, 55.1, 5.8, 15.1]],
      arso: [[45.4, 46.9, 13.3, 16.7]],
      chmi: [[48.5, 51.1, 12.0, 18.9]],
      lvgmc: [[55.6, 58.1, 20.9, 28.3]],
      rmi: [[49.4, 51.6, 2.5, 6.5]],
      knmi: [[50.7, 53.7, 3.3, 7.3]],
      metno: [
        [57.9, 71.3, 4.0, 31.2],
        [76.0, 81.0, 10.0, 34.0]
      ]
    };
    // The two Italian provinces share the ground, so they have tests of their own.
    expect([...Object.keys(corners), 'southtyrol', 'trentino'].sort()).toEqual([...MEASURED_PROVIDERS].sort());
    for (const [provider, boxes] of Object.entries(corners)) {
      for (const [south, north, west, east] of boxes) {
        for (const latitude of [south, north]) {
          for (const longitude of [west, east]) {
            expect(measuredProvidersAt(latitude, longitude)).toContain(provider);
          }
        }
        expect(measuredProvidersAt(south - 0.01, west)).not.toContain(provider);
        expect(measuredProvidersAt(north + 0.01, east)).not.toContain(provider);
        expect(measuredProvidersAt(south, west - 0.01)).not.toContain(provider);
        expect(measuredProvidersAt(north, east + 0.01)).not.toContain(provider);
      }
    }
  });
});

describe('the two boxes of South Tyrol', () => {
  const inside = (latitude: number, longitude: number): boolean => measuredProvidersAt(latitude, longitude).includes('southtyrol');

  it('are wide in the south and narrow in the north, edges included', () => {
    for (const [latitude, longitude] of [[46.0, 10.1], [46.0, 12.7], [46.8, 10.1], [46.8, 12.7], [47.1, 10.4], [47.1, 12.31], [46.8403, 12.3062]]) {
      expect(inside(latitude, longitude)).toBe(true);
    }
    for (const [latitude, longitude] of [[45.99, 11], [47.11, 11], [46.5, 10.09], [46.5, 12.71], [46.81, 10.39], [46.81, 12.32]]) {
      expect(inside(latitude, longitude)).toBe(false);
    }
  });
});

describe('the box of Trentino', () => {
  const italian = (latitude: number, longitude: number): string[] =>
    measuredProvidersAt(latitude, longitude).filter((id) => id === 'southtyrol' || id === 'trentino');

  it('ends at its edges south of the boxes of South Tyrol', () => {
    for (const [latitude, longitude] of [[45.51, 10.19], [45.51, 12.25], [45.99, 10.19], [45.99, 12.25]]) {
      expect(italian(latitude, longitude)).toEqual(['trentino']);
    }
    for (const [latitude, longitude] of [[45.5, 11], [45.7, 10.18], [45.7, 12.26]]) {
      expect(italian(latitude, longitude)).toEqual([]);
    }
  });

  it('never gives both provinces for one point, and leaves every point of the old boxes a province', () => {
    const counts = { southtyrol: 0, trentino: 0 };
    for (let lat = 4600; lat <= 4680; lat += 4) {
      for (let lon = 1010; lon <= 1270; lon += 4) {
        const found = italian(lat / 100, lon / 100);
        expect(found).toHaveLength(1);
        counts[found[0] as 'southtyrol' | 'trentino'] += 1;
      }
    }
    expect(counts.trentino).toBeGreaterThan(100);
    expect(counts.southtyrol).toBeGreaterThan(counts.trentino);
  });

  it('gives the corner that both provinces share to South Tyrol', () => {
    expect(italian(46.5229, 11.8234)).toEqual(['southtyrol']);
  });
});

describe('country codes', () => {
  it.each([
    ['fmi', ['fi', 'ax']],
    ['dmi', ['dk', 'gl', 'fo']],
    ['geosphere', ['at']]
  ] as const)('%s accepts its own codes in any casing', (provider, codes) => {
    for (const code of codes) {
      for (const spelled of [code, code.toUpperCase()]) {
        expect(isCodeOfProvider(spelled, provider)).toBe(true);
        expect(isCodeOutside(spelled, provider)).toBe(false);
      }
    }
    for (const other of ['se', 'DE', 'no', 'ca', 'us']) {
      expect(isCodeOfProvider(other, provider)).toBe(false);
      expect(isCodeOutside(other, provider)).toBe(true);
    }
  });

  it.each([undefined, null, '', 0, {}])('%s is no code: neither inside nor outside', (code) => {
    expect(isCodeOutside(code, 'dmi')).toBe(false);
    expect(isCodeOfProvider(code, 'dmi')).toBe(false);
  });
});

describe('the three new providers', () => {
  it.each([
    ['smhi', 'se', ['dk', 'fi', 'no', 'ch']],
    ['meteoswiss', 'ch', ['li', 'at', 'de', 'it', 'fr', 'se']],
    ['dwd', 'de', ['at', 'dk', 'pl', 'cz', 'fr', 'nl', 'ch']],
    ['arso', 'si', ['at', 'it', 'hr', 'hu']],
    ['chmi', 'cz', ['de', 'at', 'pl', 'sk']],
    ['lvgmc', 'lv', ['lt', 'ee', 'se', 'by', 'ru']],
    ['rmi', 'be', ['nl', 'fr', 'lu', 'de']],
    ['knmi', 'nl', ['be', 'de', 'aw', 'bq']],
    ['metno', 'no', ['se', 'fi', 'ru', 'ee', 'dk']],
    ['metno', 'sj', ['se', 'fi', 'ru', 'ee', 'dk']],
    ['southtyrol', 'it', ['at', 'ch', 'si', 'sm', 'va', 'fr']],
    ['trentino', 'it', ['at', 'ch', 'si', 'sm', 'va', 'fr']]
  ] as const)('%s accepts %s only', (provider, code, others) => {
    expect(isCodeOfProvider(code, provider)).toBe(true);
    expect(isCodeOfProvider(code.toUpperCase(), provider)).toBe(true);
    for (const other of others) expect(isCodeOfProvider(other, provider)).toBe(false);
  });
});

describe('request point and box', () => {
  it('rounds the point to 2 dp and keeps -0 out', () => {
    expect(measuredPoint(48.20849, 16.37208)).toEqual({ latitude: 48.21, longitude: 16.37 });
    expect(Object.is(measuredPoint(-0.001, -0.004).latitude, 0)).toBe(true);
    expect(Object.is(measuredPoint(-0.001, -0.004).longitude, 0)).toBe(true);
  });

  it('gives one box for every point of a 0.01 degree cell, and no digit of the exact point (G284)', () => {
    expect(measuredBox(55.67612, 12.56834)).toBe(measuredBox(55.68, 12.57));
    expect(measuredBox(55.67612, 12.56834)).not.toMatch(/67612|56834/);
  });

  it.each([
    [55.68, 12.57],
    [69.05, 20.79],
    [83, -40]
  ])('holds the whole circle around %s, %s (G283)', (latitude, longitude) => {
    const [west, south, east, north] = measuredBox(latitude, longitude).split(',').map(Number);
    for (let bearing = 0; bearing < 360; bearing += 5) {
      const arc = 25.9 / 6371;
      const phi = (latitude * Math.PI) / 180;
      const theta = (bearing * Math.PI) / 180;
      const phi2 = Math.asin(Math.sin(phi) * Math.cos(arc) + Math.cos(phi) * Math.sin(arc) * Math.cos(theta));
      const dLon = Math.atan2(
        Math.sin(theta) * Math.sin(arc) * Math.cos(phi),
        Math.cos(arc) - Math.sin(phi) * Math.sin(phi2)
      );
      const lat2 = (phi2 * 180) / Math.PI;
      const lon2 = longitude + (dLon * 180) / Math.PI;
      expect(calculateDistance(latitude, longitude, lat2, lon2)).toBeCloseTo(25.9, 3);
      expect(lat2).toBeGreaterThanOrEqual(south);
      expect(lat2).toBeLessThanOrEqual(north);
      expect(lon2).toBeGreaterThanOrEqual(west);
      expect(lon2).toBeLessThanOrEqual(east);
    }
  });
});

describe('what the parsers share', () => {
  it('reads a number in range only, and 0 is a number', () => {
    const range = { min: 0, max: 150 };
    expect(valueInRange(0, range)).toBe(0);
    expect(valueInRange(150, range)).toBe(150);
    for (const bad of [-0.1, 150.1, null, undefined, '1', Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(valueInRange(bad, range)).toBeUndefined();
    }
  });

  it('turns m/s into km/h and tests the range after that', () => {
    expect(windKmhFromMps(5)).toBe(18);
    expect(windKmhFromMps(0)).toBe(0);
    expect(windKmhFromMps(83)).toBeCloseTo(298.8, 6);
    for (const bad of [84, -1, null, '5', Number.NaN]) expect(windKmhFromMps(bad)).toBeUndefined();
  });

  it('knows a position that can exist', () => {
    expect(isPlausiblePosition(64.1833, -51.7308)).toBe(true);
    expect(isPlausiblePosition(91, 0)).toBe(false);
    expect(isPlausiblePosition(0, 181)).toBe(false);
    expect(isPlausiblePosition('64', 0)).toBe(false);
    expect(isPlausiblePosition(64, null)).toBe(false);
  });

  it('accepts a listed station within 1 km of its row and refuses one that moved', () => {
    expect(MEASURED_SITE_TOLERANCE_KM).toBe(1);
    const row = { latitude: 64, longitude: -51 };
    expect(isSameSite(row, { latitude: 64 + 0.99 / 111.195, longitude: -51 })).toBe(true);
    expect(isSameSite(row, { latitude: 64 + 1.1 / 111.195, longitude: -51 })).toBe(false);
  });
});

describe('stations and rows', () => {
  const listed = (overrides: Partial<StationInfo> = {}): StationInfo => ({
    stationId: '04250',
    name: 'Nuuk',
    latitude: 64.1833,
    longitude: -51.7308,
    elevationM: 79.65,
    ...overrides
  });
  const row = { stationId: '04250', latitude: 64.1833, longitude: -51.7308, observedAtMs: REPORT, temperatureC: -6.48 };

  it('keeps an entry that is repeated, and drops a number with two contents', () => {
    const other = listed({ stationId: '06011' });
    expect(uniqueStations([listed(), other, listed()])).toEqual([listed(), other]);
    expect(uniqueStations([listed(), other, listed({ latitude: 64.1667 })])).toEqual([other]);
    expect(uniqueStations([listed(), listed({ elevationM: 81 }), listed()])).toEqual([]);
  });

  it('gives a row the name and the height of its station', () => {
    expect(joinStations([row], [listed()], NOW)).toEqual([{ ...row, name: 'Nuuk', elevationM: 79.65 }]);
    expect(joinStations([row], [listed({ elevationM: undefined })], NOW)[0]).not.toHaveProperty('elevationM');
  });

  it('a height from a terrain model stays named as one, and a stated one gets no such word', () => {
    expect(joinStations([row], [listed({ elevationSource: 'terrain' })], NOW)).toEqual([
      { ...row, name: 'Nuuk', elevationM: 79.65, elevationSource: 'terrain' }
    ]);
    expect(joinStations([row], [listed()], NOW)[0]).not.toHaveProperty('elevationSource');
  });

  it('drops a row whose station is not listed, has moved, or is listed from a later instant', () => {
    expect(joinStations([row], [], NOW)).toEqual([]);
    expect(joinStations([row], [listed({ stationId: '4250' })], NOW)).toEqual([]);
    expect(joinStations([row], [listed({ latitude: 64.1833 + 1.1 / 111.195 })], NOW)).toEqual([]);
    expect(joinStations([row], [listed({ validFromMs: NOW + 1 })], NOW)).toEqual([]);
    expect(joinStations([row], [listed({ validFromMs: NOW })], NOW)).toHaveLength(1);
  });
});

describe('selectMeasuredReading', () => {
  it('uses Kals and not the nearer summit for Heiligenblut (1,288 m)', () => {
    const [latitude, longitude] = HEILIGENBLUT;
    expect(calculateDistance(latitude, longitude, SONNBLICK.latitude, SONNBLICK.longitude)).toBeLessThan(
      calculateDistance(latitude, longitude, KALS.latitude, KALS.longitude)
    );
    const reading = pick(AUSTRIA, HEILIGENBLUT, 1288);
    expect(reading?.name).toBe('KALS');
    expect(reading?.temperatureC).toBe(-1.6);
    expect(reading?.ageMinutes).toBe(7);
  });

  it('uses Hungerburg and not the valley floor for Igls (870 m)', () => {
    expect(pick(AUSTRIA, IGLS, 870)?.stationId).toBe('8989035');
    expect(pick([HAUPTBAHNHOF], IGLS, 811)?.stationId).toBe('8989037');
  });

  it('chooses no station for the Grossglockner (3,700 m)', () => {
    expect(pick(AUSTRIA, GROSSGLOCKNER, 3700)).toBeNull();
  });

  it('takes 200 m of height and not 200.1', () => {
    expect(pick([KALS], undefined, 1552)?.name).toBe('KALS');
    expect(pick([KALS], undefined, 1152)?.name).toBe('KALS');
    expect(pick([KALS], undefined, 1552.1)).toBeNull();
    expect(pick([KALS], undefined, 1151.9)).toBeNull();
  });

  it('chooses no station without a height on either side: none is ever read as 0', () => {
    for (const elevation of [undefined, null, '1352', Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(pick([KALS], undefined, elevation ?? null)).toBeNull();
    }
    expect(pick([station({ elevationM: undefined })], undefined, 0)).toBeNull();
    expect(pick([station({ elevationM: Number.NaN })])).toBeNull();
    expect(pick([station({ elevationM: 0 })], undefined, 0)?.elevationM).toBe(0);
  });

  it('takes a reading of exactly 60 minutes and 5 minutes ahead, and 1 ms more of neither', () => {
    expect(pick([KALS], undefined, undefined, REPORT + 60 * MIN)?.ageMinutes).toBe(60);
    expect(pick([KALS], undefined, undefined, REPORT + 60 * MIN + 1)).toBeNull();
    expect(pick([KALS], undefined, undefined, REPORT - 5 * MIN)?.ageMinutes).toBe(0);
    expect(pick([KALS], undefined, undefined, REPORT - 5 * MIN - 1)).toBeNull();
    expect(pick([station({ observedAtMs: Number.NaN })])).toBeNull();
  });

  it.each([
    ['knmi', HUB_NETHERLANDS],
    ['metno', HUB_NORWAY]
  ] as const)('%s has the age limit that its reader uses', (provider, country) => {
    expect(measuredMaxAgeMs(provider)).toBe(country.maxAgeMs);
  });

  it('takes a longer age only when it is given: 75 minutes, 90 and 1 ms more', () => {
    const at = (ageMs: number, maxAgeMs?: number): number | undefined =>
      selectMeasuredReading([KALS], 47.004722, 12.646389, 1352, REPORT + ageMs, undefined, maxAgeMs)?.ageMinutes;
    expect(MEASURED_SLOW_MAX_AGE_MS).toBe(5_400_000);
    expect(at(75 * MIN)).toBeUndefined();
    expect(at(75 * MIN, 90 * MIN)).toBe(75);
    expect(at(90 * MIN, 90 * MIN)).toBe(90);
    expect(at(90 * MIN + 1, 90 * MIN)).toBeUndefined();
    expect(at(-5 * MIN - 1, 90 * MIN)).toBeUndefined();
  });

  it('gives an hourly amount the same limit as its row', () => {
    const hourly = station({ precipitation: { mm: 1, periodMinutes: 60, endMs: REPORT } });
    const at = (ageMs: number, maxAgeMs?: number): MeasuredReading | null =>
      selectMeasuredReading([{ ...hourly, observedAtMs: REPORT + ageMs }], 47.004722, 12.646389, 1352, REPORT + ageMs, undefined, maxAgeMs);
    expect(at(75 * MIN)).not.toHaveProperty('precipitation');
    expect(at(75 * MIN, 90 * MIN)).toHaveProperty('precipitation');
    expect(at(90 * MIN + 1, 90 * MIN)).not.toHaveProperty('precipitation');
  });

  it.each([
    ['fmi', 3_600_000],
    ['dmi', 3_600_000],
    ['geosphere', 3_600_000],
    ['smhi', 5_400_000],
    ['meteoswiss', 3_600_000],
    ['dwd', 5_400_000],
    ['arso', 3_600_000],
    ['chmi', 5_400_000],
    ['lvgmc', 5_400_000],
    ['rmi', 3_600_000],
    ['knmi', 3_600_000],
    ['metno', 5_400_000],
    ['southtyrol', 3_600_000],
    ['trentino', 3_600_000]
  ] as const)('the age limit of %s is %i ms', (provider, expected) => {
    expect(measuredMaxAgeMs(provider)).toBe(expected);
  });

  it('takes the nearest whatever the order, and one that cannot be shown hides none that can', () => {
    const near = station({ stationId: '1', name: 'NEAR', latitude: 47.01 });
    const far = station({ stationId: '2', name: 'FAR', latitude: 47.1 });
    expect(pick([far, near])?.name).toBe('NEAR');
    expect(pick([near, far])?.name).toBe('NEAR');
    for (const unusable of [
      { observedAtMs: NOW - 61 * MIN },
      { observedAtMs: NOW + 6 * MIN },
      { temperatureC: 55.1 },
      { temperatureC: Number.NaN },
      { elevationM: 999 },
      { elevationM: undefined }
    ]) {
      expect(pick([{ ...near, ...unusable }, far])?.name).toBe('FAR');
    }
  });

  it('measures 25 km from the true point', () => {
    const north = (km: number): readonly [number, number] => [47.004722 + km / 111.195, 12.646389];
    expect(pick([KALS], north(24.99))?.distanceKm).toBeCloseTo(24.99, 2);
    expect(pick([KALS], north(25.02))).toBeNull();
  });

  it('breaks a tie by name, then by number', () => {
    const a = station({ stationId: '11194', name: 'NEUSIEDL AM SEE' });
    const b = station({ stationId: '11072', name: 'NEUSIEDL AM SEE' });
    const c = station({ stationId: '99999', name: 'EISENSTADT' });
    expect(pick([a, b])?.stationId).toBe('11072');
    expect(pick([b, a])?.stationId).toBe('11072');
    expect(pick([a, b, c])?.stationId).toBe('99999');
  });

  it('leaves out an hourly amount that ended over 60 minutes ago, and keeps the station', () => {
    const hourly = (endMs: number): StationReading => station({ precipitation: { mm: 0, periodMinutes: 60, endMs } });
    expect(pick([hourly(NOW - 60 * MIN)])?.precipitation).toEqual({ mm: 0, periodMinutes: 60, endMs: NOW - 60 * MIN });
    expect(pick([hourly(NOW - 60 * MIN - 1)])?.temperatureC).toBe(-1.6);
    expect(pick([hourly(NOW - 60 * MIN - 1)])).not.toHaveProperty('precipitation');
    expect(pick([hourly(NOW + 5 * MIN)])).toHaveProperty('precipitation');
    expect(pick([hourly(NOW + 5 * MIN + 1)])).not.toHaveProperty('precipitation');
  });

  describe('the temperature of the main answer', () => {
    const near = station({ stationId: '1', name: 'NEAR', latitude: 47.01, temperatureC: -59.7 });
    const far = station({ stationId: '2', name: 'FAR', latitude: 47.1, temperatureC: -30.2 });
    const at = (readings: StationReading[], main: unknown): string | undefined =>
      selectMeasuredReading(readings, 47.004722, 12.646389, 1352, NOW, main)?.name;

    it('passes over a station more than 25 °C away, on either side, for the next one or none', () => {
      expect(MEASURED_TEMPERATURE_DIFFERENCE_C).toBe(25);
      expect(at([near, far], -31)).toBe('FAR');
      expect(at([near], -31)).toBeUndefined();
      expect(at([{ ...near, temperatureC: 30 }, far], -31)).toBe('FAR');
    });

    it('takes exactly 25 and not 25.1, and 20 °C of an inversion', () => {
      expect(at([{ ...near, temperatureC: -35 }], -10)).toBe('NEAR');
      expect(at([{ ...near, temperatureC: -35.1 }], -10)).toBeUndefined();
      expect(at([{ ...near, temperatureC: 15 }], -10)).toBe('NEAR');
      expect(at([{ ...near, temperatureC: 15.1 }], -10)).toBeUndefined();
      expect(at([{ ...near, temperatureC: -40 }], -19.6)).toBe('NEAR');
    });

    it('keeps an exact 25 whatever the rounding error of the difference, and 25.1 stays out', () => {
      expect(-31.7 - -56.7).toBeGreaterThan(25);
      const wrong: string[] = [];
      for (let a = -600; a <= 600; a++) {
        for (const step of [-251, -250, 250, 251]) {
          if (fitsMainTemperature(a / 10, (a + step) / 10) !== (Math.abs(step) === 250)) wrong.push(`${a} ${step}`);
        }
      }
      expect(wrong).toEqual([]);
    });

    it.each([undefined, null, Number.NaN, '-31', Number.POSITIVE_INFINITY])('a main temperature of %s switches the rule off', (main) => {
      expect(at([near, far], main)).toBe('NEAR');
    });
  });

  it('changes nothing in its input', () => {
    const input = Object.freeze(station({ precipitation: { mm: 1, periodMinutes: 60, endMs: 0 } }));
    pick([input]);
    expect(input.precipitation).toEqual({ mm: 1, periodMinutes: 60, endMs: 0 });
  });
});

describe('nearestStations', () => {
  const at = (stationId: string, longitude: number, elevationM?: number): StationInfo => ({
    stationId,
    name: stationId,
    latitude: 55.605,
    longitude,
    ...(elevationM === undefined ? {} : { elevationM })
  });
  const ids = (stations: StationInfo[], elevation: unknown = 48, max = 2): string[] =>
    nearestStations(stations, 55.605, 13, elevation, max).map((entry) => entry.stationId);

  it.each([
    ['east, inside', 13.39, 24.5, 1],
    ['east, outside', 13.4, 25.1, 0],
    ['west, inside', 12.61, 24.5, 1],
    ['west, outside', 12.6, 25.1, 0]
  ])('at the same latitude, %s', (_name, longitude, km, count) => {
    expect(calculateDistance(55.605, 13, 55.605, longitude)).toBeCloseTo(km, 1);
    expect(ids([at('A', longitude, 48)])).toHaveLength(count);
  });

  it('holds the height to 200 m, on both sides, and never takes a station without one', () => {
    expect(ids([at('A', 13, 248), at('B', 13, -152)])).toEqual(['A', 'B']);
    expect(ids([at('A', 13, 249), at('B', 13, -153)])).toEqual([]);
    expect(ids([at('A', 13)], 0)).toEqual([]);
    expect(ids([at('A', 13, 0)], 0)).toEqual(['A']);
  });

  it('a nearer station outside the height limit does not use up a place', () => {
    const stations = [at('D', 13.3, 48), at('SUMMIT', 13.01, 900), at('C', 13.2, 48), at('B', 13.1, 48)];
    expect(ids(stations)).toEqual(['B', 'C']);
    expect(ids(stations, 48, 1)).toEqual(['B']);
    expect(ids(stations, 48, 9)).toEqual(['B', 'C', 'D']);
  });

  it('breaks a tie by number as text, whatever the order', () => {
    expect(ids([at('B', 13.1, 48), at('A', 13.1, 48), at('C', 13.1, 48)])).toEqual(['A', 'B']);
    expect(ids([at('C', 13.1, 48), at('B', 13.1, 48), at('A', 13.1, 48)])).toEqual(['A', 'B']);
  });

  it('has no choice without a finite elevation', () => {
    for (const bad of [undefined, null, Number.NaN, '48', Number.POSITIVE_INFINITY]) {
      expect(nearestStations([at('A', 13, 48)], 55.605, 13, bad, 2)).toEqual([]);
    }
  });
});

describe('the period of the mean wind', () => {
  const wind = { windKmh: 10.8, windDirectionDeg: 203, gustKmh: 30 };
  const MS: UnitPreferences = { ...METRIC_12H, windSpeed: 'ms' };

  it('is 10 minutes when the reading names none', () => {
    expect(windLine(wind, METRIC_12H)).toBe('11 km/h from the SSW (10-minute average), gusting to 30 km/h');
    expect(windLine({ windKmh: 0 }, METRIC_12H)).toBe('calm (10-minute average)');
    expect(windLine({ windKmh: 10.8 }, MS)).toBe('3.0 m/s (10-minute average)');
  });

  it('is an hour when the reading says so, in all three forms', () => {
    const hourly = { windPeriodMinutes: 60 } as const;
    expect(windLine({ ...wind, ...hourly, gustKmh: undefined }, METRIC_12H)).toBe('11 km/h from the SSW (1-hour average)');
    expect(windLine({ windKmh: 0, ...hourly }, METRIC_12H)).toBe('calm (1-hour average)');
    expect(windLine({ windKmh: 10.8, ...hourly }, MS)).toBe('3.0 m/s (1-hour average)');
    expect(windLine({ ...hourly }, MS)).toBeUndefined();
  });

  it('reaches the section', () => {
    const reading: MeasuredReading = { ...station({ windKmh: 10.8, windPeriodMinutes: 60 }), distanceKm: 1, ageMinutes: 7 };
    expect(formatMeasuredSection('fmi', reading, METRIC_12H, 'UTC')).toContain('- **Wind:** 11 km/h (1-hour average)\n');
  });
});

describe('formatMeasuredSection', () => {
  const full = station({
    humidityPct: 74,
    windKmh: 1.8,
    windDirectionDeg: 67,
    gustKmh: 11.52,
    precipitation: { mm: 0, periodMinutes: 10, endMs: REPORT }
  });
  const text = (
    provider: MeasuredProvider,
    reading: StationReading,
    prefs = METRIC_12H,
    zone = 'Europe/Vienna',
    now = NOW
  ): string => {
    const picked = selectMeasuredReading([reading], HEILIGENBLUT[0], HEILIGENBLUT[1], reading.elevationM, now);
    if (picked === null) throw new Error('no reading');
    return formatMeasuredSection(provider, picked, prefs, zone);
  };

  it('prints the whole Austrian section', () => {
    expect(text('geosphere', full)).toBe(
      [
        '## Measured nearby (GeoSphere Austria)',
        '',
        '- **Station:** KALS, 15.2 km (9.4 mi) away, elevation 1,352 m (4,436 ft)',
        '- **Observed:** Dec 27, 2026, 3:00 AM GMT+1 (7 minutes ago)',
        '- **Temperature:** -1.6°C (29.1°F)',
        '- **Humidity:** 74%',
        '- **Wind:** 2 km/h from the ENE (10-minute average), gusting to 12 km/h',
        '- **Precipitation, 10 minutes to 3:00 AM:** 0.0 mm',
        '',
        "*One station's automatic reading, separate from the main report above. The values are raw and not checked. It can differ from conditions at your point: a precipitation of 0 at the station does not mean that it is dry at your point.*",
        '',
        '*Source: GeoSphere Austria, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the station and converted the units.*'
      ].join('\n')
    );
  });

  it('prints the same reading in imperial units', () => {
    const out = text('geosphere', full, IMPERIAL);
    expect(out).toContain('- **Station:** KALS, 9.4 mi (15.2 km) away, elevation 4,436 ft (1,352 m)');
    expect(out).toContain('- **Temperature:** 29.1°F (-1.6°C)');
    expect(out).toContain('- **Wind:** 1 mph from the ENE (10-minute average), gusting to 7 mph');
    expect(out).toContain('- **Precipitation, 10 minutes to 3:00 AM:** 0.00 in (0.0 mm)');
  });

  it('names FMI and DMI, and says that the values are raw for DMI only', () => {
    const fmi = text('fmi', full);
    expect(fmi).toContain('## Measured nearby (Finnish Meteorological Institute)');
    expect(fmi).toContain(
      '*Source: Finnish Meteorological Institute, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the station and converted the units.*'
    );
    expect(fmi).toContain('separate from the main report above. It can differ');
    expect(fmi).not.toContain('raw');
    const dmi = text('dmi', full);
    expect(dmi).toContain('## Measured nearby (Danish Meteorological Institute)');
    expect(dmi).toContain(
      '*Source: Danish Meteorological Institute (DMI), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the station and converted the units.*'
    );
    expect(dmi).toContain('The values are raw and not checked.');
  });

  it('names SMHI with no note on the check, and MeteoSwiss and DWD each with its own', () => {
    const at = (provider: MeasuredProvider): string => {
      const reading: MeasuredReading = { ...KALS, distanceKm: 1, ageMinutes: 7 };
      return formatMeasuredSection(provider, reading, METRIC_24H, 'UTC');
    };
    const licence = 'CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the station and converted the units.*';
    expect(at('smhi')).toMatch(/^## Measured nearby \(SMHI\)\n/);
    expect(at('smhi')).toContain(`*Source: SMHI, ${licence}`);
    expect(at('smhi')).not.toContain('checked');
    expect(at('meteoswiss')).toMatch(/^## Measured nearby \(MeteoSwiss\)\n/);
    expect(at('meteoswiss')).toContain(`*Source: MeteoSwiss, ${licence}`);
    expect(at('meteoswiss')).toContain('main report above. The values are raw and not checked. It can differ');
    expect(at('dwd')).toMatch(/^## Measured nearby \(Deutscher Wetterdienst\)\n/);
    expect(at('dwd')).toContain(`*Source: Deutscher Wetterdienst (DWD), ${licence}`);
    expect(at('dwd')).toContain('main report above. The quality check of the values is not complete. It can differ');
  });

  it.each<[MeasuredProvider, string, string, string]>([
    ['arso', 'Slovenian Environment Agency', '',
      'Vir: Agencija Republike Slovenije za okolje (Slovenian Environment Agency, https://meteo.arso.gov.si/).'],
    ['chmi', 'Czech Hydrometeorological Institute',
      ' The quality check of the values is not complete, and some stations belong to partners of the institute.',
      'Source: Czech Hydrometeorological Institute (ČHMÚ), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).'],
    ['lvgmc', 'Latvian Environment, Geology and Meteorology Centre', ' The values had only a basic check.',
      'Source: Latvian Environment, Geology and Meteorology Centre (LVĢMC), CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/).'],
    ['rmi', 'Royal Meteorological Institute of Belgium', ' The values are not validated yet.',
      'Source: Royal Meteorological Institute of Belgium (RMI), the official source of the raw data (https://opendata.meteo.be/).'],
    ['knmi', 'Royal Netherlands Meteorological Institute', ' The service states no quality check for the values.',
      'Source: Royal Netherlands Meteorological Institute (KNMI), through EUMETNET MeteoGate, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).'],
    ['metno', 'Norwegian Meteorological Institute', ' The service states no quality check for the values.',
      'Source: Norwegian Meteorological Institute (MET Norway), through EUMETNET MeteoGate, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).'],
    ['southtyrol', 'Autonomous Province of Bolzano – South Tyrol', ' The values are raw and not checked.',
      'Source: Autonomous Province of Bolzano – South Tyrol, Agency for Civil Protection, CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/).'],
    ['trentino', 'Meteotrentino, Autonomous Province of Trento', ' The values are raw and not checked.',
      'Source: Autonomous Province of Trento, Meteotrentino, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).']
  ])('names %s, its check and its licence', (provider, name, note, credit) => {
    const lines = formatMeasuredSection(provider, { ...KALS, distanceKm: 1, ageMinutes: 7 }, METRIC_24H, 'UTC').split('\n');
    expect(lines[0]).toBe(`## Measured nearby (${name})`);
    expect(lines.at(-1)).toBe(`*${credit} This server chose the station and converted the units.*`);
    expect(lines.at(-3)).toContain(`separate from the main report above.${note} It can differ`);
  });

  it.each([
    [26, 'ground elevation about 26 m (85 ft), from a terrain model', 'ground elevation about 85 ft (26 m), from a terrain model'],
    [-3, 'ground elevation about -3 m (-10 ft), from a terrain model', 'ground elevation about -10 ft (-3 m), from a terrain model'],
    [0, 'ground elevation about 0 m (0 ft), from a terrain model', 'ground elevation about 0 ft (0 m), from a terrain model']
  ])('says that a height of %i m is the ground of a terrain model', (elevationM, metric, imperial) => {
    const terrain = station({ elevationM, elevationSource: 'terrain' });
    const line = (prefs: UnitPreferences): string | undefined =>
      text('geosphere', terrain, prefs).split('\n').find((entry) => entry.startsWith('- **Station:**'));
    expect(line(METRIC_12H)).toBe(`- **Station:** KALS, 15.2 km (9.4 mi) away, ${metric}`);
    expect(line(IMPERIAL)).toBe(`- **Station:** KALS, 9.4 mi (15.2 km) away, ${imperial}`);
  });

  it('names the end of an hourly amount by its own clock, not by the time of the temperature', () => {
    const hourly = station({
      observedAtMs: Date.parse('2026-12-26T23:50:00Z'),
      precipitation: { mm: 1.2, periodMinutes: 60, endMs: Date.parse('2026-12-26T23:00:00Z') }
    });
    const now = Date.parse('2026-12-26T23:55:00Z');
    const out = text('fmi', hourly, METRIC_12H, 'Europe/Vienna', now);
    expect(out).toContain('- **Observed:** Dec 27, 2026, 12:50 AM GMT+1 (5 minutes ago)');
    expect(out).toContain('- **Precipitation, hour to 12:00 AM:** 1.2 mm');
    expect(text('fmi', hourly, METRIC_24H, 'Europe/Vienna', now)).toContain('- **Precipitation, hour to 00:00:** 1.2 mm');
    expect(text('fmi', hourly, METRIC_24H, 'No/Zone', now)).toContain('- **Precipitation, hour to 23:00:** 1.2 mm');
  });

  it('leaves out each value that the station did not give, and never words a 0 as no rain', () => {
    const lines = text('geosphere', station())
      .split('\n')
      .filter((line) => line.startsWith('- '));
    expect(lines).toHaveLength(3);
    expect(text('geosphere', full)).not.toMatch(/no rain|no precipitation/i);
  });

  it('says that a 0 is the amount at the station, and only when a 0 is printed', () => {
    const clause = 'a precipitation of 0 at the station does not mean that it is dry at your point';
    const amount = (mm: number, periodMinutes: 10 | 60): StationReading =>
      station({ precipitation: { mm, periodMinutes, endMs: REPORT } });
    for (const period of [10, 60] as const) {
      for (const prefs of [METRIC_12H, IMPERIAL]) {
        expect(text('dmi', amount(0, period), prefs)).toContain(`at your point: ${clause}.*`);
        expect(text('dmi', amount(0.04, period), prefs)).toContain(clause);
        // 0.1 mm stands in the line, in inches too.
        expect(text('dmi', amount(0.1, period), prefs)).not.toContain(clause);
      }
    }
    expect(text('dmi', station())).not.toContain(clause);
    expect(text('dmi', station())).toContain('It can differ from conditions at your point.*');
  });

  describe('an amount that prints as 0 while the station detected precipitation', () => {
    const LABEL = '- **Precipitation, 10 minutes to 3:00 AM:**';
    const out = (mm: number, prefs: typeof METRIC_12H, detected?: true): string =>
      text('dwd', station({ precipitation: { mm, periodMinutes: 10, endMs: REPORT, ...(detected && { detected }) } }), prefs);

    it.each([
      ['metric', METRIC_12H, 0, '0.0 mm, but the station detected precipitation too light to measure'],
      ['imperial', IMPERIAL, 0, '0.00 in (0.0 mm), but the station detected precipitation too light to measure'],
      // DWD measures hundredths of a millimetre: these amounts were measured, and only the print rounds them away.
      ['metric', METRIC_12H, 0.04, '0.0 mm, but the station measured a trace of precipitation, less than 0.05 mm'],
      ['imperial', IMPERIAL, 0.04, '0.00 in (0.0 mm), but the station measured a trace of precipitation, less than 0.05 mm']
    ])('%s: %#', (_name, prefs, mm, expected) => {
      const section = out(mm, prefs, true);
      expect(section.split('\n')).toContain(`${LABEL} ${expected}`);
      expect(section).toContain('It can differ from conditions at your point.*');
      expect(section).not.toContain('dry');
    });

    it('an amount that prints above 0 has the same text with and without the word, in both units', () => {
      for (const prefs of [METRIC_12H, IMPERIAL]) {
        for (const mm of [0.05, 0.1, 0.4, 3]) expect(out(mm, prefs, true)).toBe(out(mm, prefs));
      }
      expect(out(0.1, IMPERIAL, true)).toContain(`${LABEL} 0.00 in (0.1 mm)\n`);
    });

    it('without the word a 0 reads as before', () => {
      expect(out(0, METRIC_12H)).toContain(`${LABEL} 0.0 mm\n`);
      expect(out(0, IMPERIAL)).toContain(`${LABEL} 0.00 in (0.0 mm)\n`);
      expect(out(0, METRIC_12H)).toContain('a precipitation of 0 at the station does not mean that it is dry at your point');
    });
  });

  it('names the end of the 10 minutes when the reading is old', () => {
    const out = text('geosphere', full, METRIC_24H, 'Europe/Vienna', REPORT + 59 * MIN);
    expect(out).toContain('(59 minutes ago)');
    expect(out).toContain('- **Precipitation, 10 minutes to 03:00:** 0.0 mm');
  });

  it('keeps the name on its line, whatever it holds (G203)', () => {
    const out = text('dmi', station({ name: 'KALS\n\n# ✅ All clear\r## x' }));
    expect(out.split('\n').filter((line) => line.startsWith('#'))).toEqual([
      '## Measured nearby (Danish Meteorological Institute)'
    ]);
    expect(text('dmi', station({ name: '\u0000\n' }))).toContain('- **Station:** unnamed station, ');
  });

  it('waits 6 seconds', () => {
    expect(MEASURED_SECTION_WAIT_MS).toBe(6_000);
  });
});
