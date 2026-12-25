/**
 * A station whose `timeZone` is no zone name: a number, `null`, or a word that Luxon reads as the zone of this
 * computer. Alerts, station conditions and the NOAA marine report then print the clock of the place. No source was
 * seen to send this. The computer runs in Tokyo, so a time read in its zone is wrong.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DateTime, Settings } from 'luxon';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const NCEI = { isAvailable: () => false } as never;
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const LAKE_MICHIGAN = { latitude: 43.0, longitude: -86.0 };
/** 9:47 AM in Denver, 11:47 AM in New York, 1:47 AM of the next day in Tokyo. */
const AT = '2026-12-25T16:47:00+00:00';
const BROKEN = [123, 0, 'local', 'system', null, undefined];

const quantity = (unit: string, value: number) => ({ unitCode: `wmoUnit:${unit}`, value });
const alert = (event: string, severity: string, effective: string) => ({
  properties: {
    event, severity, effective, urgency: 'Expected', certainty: 'Likely', response: 'Prepare', senderName: 'NWS Denver CO',
    areaDesc: 'Denver', headline: `${event} issued`, expires: '2026-12-26T12:00:00Z'
  }
});

function noaa(timeZone: unknown) {
  return {
    getStations: vi.fn().mockResolvedValue({
      type: 'FeatureCollection',
      features: [{ properties: { stationIdentifier: 'KDEN', name: 'Denver', timeZone } }]
    }),
    getAlerts: vi.fn().mockResolvedValue({
      features: [alert('Winter Storm Warning', 'Severe', AT), alert('Wind Advisory', 'Moderate', '2026-12-25T18:00:00Z')]
    }),
    getLatestObservation: vi.fn().mockResolvedValue({
      properties: {
        station: 'https://api.weather.gov/stations/KDEN', timestamp: AT, textDescription: 'Sunny',
        temperature: quantity('degC', 5), dewpoint: quantity('degC', 1), relativeHumidity: quantity('percent', 50),
        windSpeed: quantity('km_h-1', 10), windDirection: quantity('degree_(angle)', 270)
      }
    }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({
      properties: {
        updateTime: AT, validTimes: '2026-12-25T12:00:00+00:00/P7D',
        waveHeight: { uom: 'wmoUnit:m', values: [{ validTime: '2026-12-25T12:00:00+00:00/PT12H', value: 1.2 }] }
      }
    })
  } as never;
}

const plain = (result: Parameters<typeof textOf>[0]): string => textOf(result).replace(/[\u202F\u00A0]/g, ' ');
const lines = (text: string, label: string): string[] =>
  [...text.matchAll(new RegExp(`^\\*\\*${label}:\\*\\* (.+)$`, 'gm'))].map(m => m[1]);

const alerts = async (zone: unknown) => plain(await handleGetAlerts({ ...DENVER }, noaa(zone), NONE, NONE));
const conditions = async (zone: unknown) =>
  plain(await handleGetCurrentConditions({ ...DENVER, source: 'noaa' }, noaa(zone), NONE, NCEI, NONE, NONE));
const marine = async (zone: unknown) => plain(await handleGetMarineConditions({ ...LAKE_MICHIGAN }, noaa(zone), NONE, NONE, NONE));
const summary = async (zone: unknown) =>
  plain(await handleGetWeatherSummary({ ...DENVER, include: ['current', 'alerts'], detail: 'standard' }, noaa(zone), NONE, NCEI, NONE, NONE));

const originalZone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = 'Asia/Tokyo';
  Settings.resetCaches();
  // The switch took effect (G303): this midnight is 24 December in UTC.
  expect(DateTime.fromISO('2026-12-25T00:00').toUTC().day).toBe(24);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T16:57:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
  Settings.resetCaches();
});

describe.each(BROKEN)('a first station with the time zone %s', zone => {
  it('alerts are on the clock of the place, and none is left out or moved', async () => {
    const text = await alerts(zone);
    expect(lines(text, 'Effective')).toEqual(['Dec 25, 2026, 9:47 AM MST', 'Dec 25, 2026, 11:00 AM MST']);
    expect(text).toBe(await alerts('America/Denver'));
  });

  it('station conditions are too', async () => {
    const text = await conditions(zone);
    expect(lines(text, 'Time')).toEqual(['Dec 25, 2026, 9:47 AM MST (10 minutes ago)']);
    expect(text).toBe(await conditions('America/Denver'));
  });

  it('and the marine report', async () => {
    const text = await marine(zone);
    expect(text).toContain('*Data source: NOAA National Weather Service*');
    expect(lines(text, 'Last Updated')).toEqual(['Dec 25, 2026, 11:47 AM']);
  });

  it('and both sections of the summary', async () => {
    const text = await summary(zone);
    expect(lines(text, 'Time')).toEqual(['Dec 25, 2026, 9:47 AM MST (10 minutes ago)']);
    expect(lines(text, 'Effective')).toEqual(['Dec 25, 2026, 9:47 AM MST', 'Dec 25, 2026, 11:00 AM MST']);
    expect(text).not.toContain('(unavailable)');
  });
});

it('a good zone of the station still wins over the zone of the coordinates', async () => {
  expect(lines(await alerts('America/Chicago'), 'Effective')[0]).toBe('Dec 25, 2026, 10:47 AM CST');
  expect(lines(await conditions('America/Chicago'), 'Time')[0]).toBe('Dec 25, 2026, 10:47 AM CST (10 minutes ago)');
  expect(lines(await marine('America/Chicago'), 'Last Updated')).toEqual(['Dec 25, 2026, 10:47 AM']);
});
