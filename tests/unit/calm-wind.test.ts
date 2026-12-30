/** A report codes calm as direction 0 with speed 0 (`00000KT`); north is 360. Only that prints as `calm`. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const SEATTLE = { latitude: 47.6062, longitude: -122.3321, units: 'imperial' };
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-10T12:30:00Z') }));
afterEach(() => vi.useRealTimers());

const windLine = (text: string): string | undefined => /\*\*Wind:\*\* (.*)/.exec(text)?.[1];

async function metar(wdir: unknown, wspd: number, wgst?: number): Promise<string | undefined> {
  const report = { icaoId: 'KBFI', name: 'Boeing', lat: 47.53, lon: -122.3, obsTime: Date.parse('2026-01-10T12:20:00Z') / 1000, temp: 5, wdir, wspd, wgst };
  return windLine(textOf(await handleGetCurrentConditions(
    { ...SEATTLE, source: 'metar' }, NONE, NONE, NONE, NONE, NONE, undefined,
    { getMetarsInBoundingBox: vi.fn().mockResolvedValue([report]) } as never
  )));
}

async function noaa(direction: number | null, speedKmh: number, gustKmh: number | null = null): Promise<string | undefined> {
  const kmh = (value: number | null) => ({ unitCode: 'wmoUnit:km_h-1', value });
  const observation = {
    properties: {
      station: 'https://api.weather.gov/stations/KBFI', timestamp: '2026-01-10T12:20:00+00:00', textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degC', value: 5 }, dewpoint: { unitCode: 'wmoUnit:degC', value: 2 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: direction }, windSpeed: kmh(speedKmh), windGust: kmh(gustKmh)
    }
  };
  return windLine(textOf(await handleGetCurrentConditions(
    { ...SEATTLE, source: 'noaa' },
    {
      getStations: vi.fn().mockResolvedValue({ features: [{ properties: { stationIdentifier: 'KBFI', name: 'Boeing', timeZone: 'America/Los_Angeles' } }] }),
      getLatestObservation: vi.fn().mockResolvedValue(observation),
      getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} })
    } as never,
    NONE, NONE, NONE, NONE
  )));
}

describe('a calm has no direction', () => {
  it('airport report', async () => {
    expect(await metar(0, 0)).toBe('calm');
    expect(await metar(360, 5)).toBe('N (360°) at 6 mph');
    expect(await metar(0, 5)).toBe('N (0°) at 6 mph');
    expect(await metar(0, 0, 15)).toMatch(/^N \(0°\) at 0 mph.*17 mph/);
  });

  it('NWS station', async () => {
    expect(await noaa(0, 0)).toBe('calm');
    expect(await noaa(0, 0, 0)).toBe('calm');
    expect(await noaa(360, 10)).toBe('6 mph from 360°');
    expect(await noaa(230, 0.4)).toBe('0 mph from 230°');
    expect(await noaa(null, 0)).toBe('0 mph');
    expect(await noaa(0, 0, 40)).toMatch(/^0 mph from 0°, gusting to 25 mph/);
  });
});
