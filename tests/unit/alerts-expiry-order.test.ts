/**
 * `get_alerts` keeps its order when a warning's expiry or severity cannot be read: for MeteoAlarm,
 * the national CAP feeds and Google. Each feed puts the unreadable expiry in the middle and the
 * earliest expiry last, the shape that a NaN comparison orders wrongly.
 */

import { describe, it, expect, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

interface Item {
  name: string;
  severity: string;
  expires: string;
}

const day = (n: number): string => `2099-01-${String(n).padStart(2, '0')}T00:00:00Z`;
const item = (name: string, expires: string, severity = 'Moderate'): Item => ({ name, severity, expires });

/** 11 of one severity: days 2 to 6, one unreadable, days 7 to 10, then day 1. */
const UNREADABLE_IN_THE_MIDDLE: Item[] = [
  ...[2, 3, 4, 5, 6].map(n => item(`Day${n}`, day(n))),
  item('Unreadable', 'not a time'),
  ...[7, 8, 9, 10].map(n => item(`Day${n}`, day(n))),
  item('Day1', day(1))
];
const TEN_SHOWN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `Day${n}`);

const store = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;
const unused = {} as never;

async function meteoAlarm(items: Item[]): Promise<string> {
  const warnings: MeteoAlarmWarning[] = items.map(({ name, severity, expires }) => ({
    identifier: name,
    references: [],
    event: name,
    severity,
    expires,
    areaDesc: ['Zone']
  }));
  const out = await handleGetAlerts(
    { latitude: 52.52, longitude: 13.405 },
    unused as NOAAService,
    store,
    geocoding,
    { getWarnings: vi.fn(async () => warnings) } as unknown as MeteoAlarmService,
    unused as GeoMetService,
    nominatimAnswering('de')
  );
  return out.content[0].text;
}

async function nationalCap(items: Item[]): Promise<string> {
  const warnings: NationalCapWarning[] = items.map(({ name, severity, expires }) => ({
    identifier: name,
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: name,
    severity,
    expires,
    areaDesc: ['Zona'],
    polygons: [
      [
        [-35.5, -59.0],
        [-35.5, -57.5],
        [-34.0, -57.5],
        [-34.0, -59.0],
        [-35.5, -59.0]
      ]
    ],
    countryCode: 'ar'
  }));
  const out = await handleGetAlerts(
    { latitude: -34.6037, longitude: -58.3816 },
    unused as NOAAService,
    store,
    geocoding,
    unused,
    unused,
    nominatimAnswering('ar'),
    unused,
    {
      getWarnings: vi.fn(async () => ({
        warnings,
        unavailableCount: 0,
        polygonUnavailableCount: 0,
        indexTrimmed: false,
        documentOutcomes: { loaded: warnings.length, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 }
      }))
    } as unknown as NationalCapService
  );
  return out.content[0].text;
}

async function google(items: Item[]): Promise<string> {
  const alerts: GoogleWeatherAlert[] = items.map(({ name, severity, expires }) => ({
    alertId: name,
    alertTitle: { text: name, languageCode: 'en' },
    severity,
    expirationTime: expires
  }));
  const out = await handleGetAlerts(
    { latitude: -33.87, longitude: 151.21 },
    unused as NOAAService,
    store,
    geocoding,
    unused,
    unused,
    nominatimAnswering('au'),
    {
      isKeyAvailable: vi.fn(() => true),
      getPublicAlerts: vi.fn(async () => ({ alerts, covered: true }))
    } as unknown as GoogleWeatherService
  );
  return out.content[0].text;
}

/** The titles of the rendered warning blocks, in order. */
const titles = (text: string, names: Item[]): string[] => {
  const known = new Set(names.map(entry => entry.name));
  return [...text.matchAll(/\*\*([^*\n]+)\*\*/g)].map(match => match[1]).filter(title => known.has(title));
};

describe.each([
  { list: 'MeteoAlarm', render: meteoAlarm, word: (severity: string) => severity },
  { list: 'national CAP', render: nationalCap, word: (severity: string) => severity },
  { list: 'Google', render: google, word: (severity: string) => severity.toUpperCase() }
])('$list order', ({ render, word }) => {
  const feed = (items: Item[]): Item[] => items.map(entry => ({ ...entry, severity: word(entry.severity) }));

  it('shows the ten earliest expiries in order and leaves the unreadable one out', async () => {
    const items = feed(UNREADABLE_IN_THE_MIDDLE);
    expect(titles(await render(items), items)).toEqual(TEN_SHOWN);
  });

  it('sorts a severity of "constructor" after Minor', async () => {
    const items: Item[] = [
      { name: 'Odd', severity: 'constructor', expires: day(1) },
      ...feed([item('Small', day(3), 'Minor'), item('Big', day(2), 'Extreme')])
    ];
    expect(titles(await render(items), items)).toEqual(['Big', 'Small', 'Odd']);
  });
});
