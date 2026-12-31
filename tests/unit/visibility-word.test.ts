/** get_current_conditions, NOAA path: the word beside the visibility names no fog that the report does not have. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const qv = (value: number | null, unit: string) => ({ value, unitCode: `wmoUnit:${unit}` });

/** KDUB, 31 December 2026, 17:55 UTC (nws), with the fields under test replaced. */
async function lines(visibilityM: number, codes: unknown, cloudLayers: unknown[] = []): Promise<string> {
  const presentWeather = Array.isArray(codes)
    ? (codes as unknown[]).map(code => (typeof code === 'string' ? { intensity: null, modifier: null, weather: 'x', rawString: code } : code))
    : codes;
  const noaa = {
    getStations: () => Promise.resolve({
      features: [{
        geometry: { coordinates: [-90.7, 42.4] },
        properties: { stationIdentifier: 'KDUB', name: 'Dubuque', timeZone: 'America/Chicago' }
      }]
    }),
    getLatestObservation: () => Promise.resolve({
      properties: {
        station: 'https://api.weather.gov/stations/KDUB', timestamp: '2026-12-31T17:55:00+00:00', textDescription: 'Light Snow',
        temperature: qv(-2, 'degC'), dewpoint: qv(-4, 'degC'), windSpeed: qv(16.7, 'km_h-1'), windDirection: qv(320, 'degree_(angle)'),
        visibility: qv(visibilityM, 'm'), presentWeather, cloudLayers
      }
    }),
    getObservations: () => Promise.resolve({ features: [] })
  };
  const text = textOf(await handleGetCurrentConditions(
    { latitude: 42.4, longitude: -90.7, source: 'noaa' }, noaa as unknown as NOAAService, NONE, NONE, NONE, NONE));
  return text.split('\n').filter(line => /^\*\*(Visibility|Cloud Cover):/.test(line)).join('\n');
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T18:05:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('another cause than fog: only the number', () => {
  it.each([
    [1210, ['-SN'], '0.8 miles'],
    [400, ['+SN'], '0.2 miles'],
    [400, ['+SN', 'BLSN'], '0.2 miles'],
    [400, ['FU'], '0.2 miles'],
    [1210, ['HZ'], '0.8 miles'],
    [3200, ['+RA'], '2.0 miles'],
    [3200, ['+TSRA', 'VCFG'], '2.0 miles'],
  ])('%s m, %j', async (metres, codes, shown) => {
    expect(await lines(metres, codes)).toBe(`**Visibility:** ${shown}`);
  });
});

describe('the word stays', () => {
  it.each([
    [400, ['+SN', 'FG'], '0.2 miles (dense fog)'],
    [400, ['FZFG'], '0.2 miles (dense fog)'],
    [1210, ['-SN', 'BR'], '0.8 miles (fog)'],
    [3200, ['-RA', 'BR'], '2.0 miles (haze/mist)'],
    [3200, ['-RA', 'HZ'], '2.0 miles (haze/mist)'],
    [3200, ['HZ'], '2.0 miles (haze/mist)'],
    [16090, ['-SN'], '10.0 miles (clear)'],
    // No cause in the report: the number alone decides, as before
    [400, [], '0.2 miles (dense fog)'],
    [400, ['VCSH'], '0.2 miles (dense fog)'],
    [400, ['TS'], '0.2 miles (dense fog)'],
    // Damaged lists
    [400, null, '0.2 miles (dense fog)'],
    [400, 'SN', '0.2 miles (dense fog)'],
    [400, [null, 5, { rawString: 7 }], '0.2 miles (dense fog)'],
  ])('%s m, %j', async (metres, codes, shown) => {
    expect(await lines(metres, codes)).toBe(`**Visibility:** ${shown}`);
  });
});

it('a hidden sky is said in words', async () => {
  expect(await lines(16090, [], [{ base: qv(430, 'm'), amount: 'VV' }])).toContain('**Cloud Cover:** Sky hidden, vertical visibility 1411ft');
  expect(await lines(16090, [], [{ base: qv(null, 'm'), amount: 'VV' }])).toContain('**Cloud Cover:** Sky hidden');
});
