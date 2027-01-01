/** A US station that reports a gust and no wind speed: the gust is shown, and nothing else uses it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const kmh = (value: number | null) => ({ unitCode: 'wmoUnit:km_h-1', value });

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-10T12:30:00Z') }));
afterEach(() => vi.useRealTimers());

const GRID = { properties: { transportWindSpeed: { uom: 'wmoUnit:km_h-1', values: [{ validTime: '2026-01-10T12:00:00+00:00/PT6H', value: 16 }] } } };

async function answer(wind: Record<string, unknown>, temperatureC = 5, args: Record<string, unknown> = {}, grid: unknown = { properties: {} }): Promise<string> {
  const observation = {
    properties: {
      station: 'https://api.weather.gov/stations/KBFI', timestamp: '2026-01-10T12:20:00+00:00', textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degC', value: temperatureC }, dewpoint: { unitCode: 'wmoUnit:degC', value: temperatureC - 3 }, ...wind
    }
  };
  return textOf(await handleGetCurrentConditions(
    { latitude: 47.6062, longitude: -122.3321, units: 'imperial', source: 'noaa', ...args },
    {
      getStations: vi.fn().mockResolvedValue({ features: [{ properties: { stationIdentifier: 'KBFI', name: 'Boeing', timeZone: 'America/Los_Angeles' } }] }),
      getLatestObservation: vi.fn().mockResolvedValue(observation),
      getGridpointDataByCoordinates: vi.fn().mockResolvedValue(grid)
    } as never,
    NONE, NONE, NONE, NONE
  ));
}
const windLine = (text: string): string | undefined => /\*\*Wind:\*\* (.*)/.exec(text)?.[1];
const NO_WIND = 'NWS gives no readable wind speed for this report';
const from = (value: number | null) => ({ unitCode: 'wmoUnit:degree_(angle)', value });

describe('a gust with no wind speed (NWS station)', () => {
  it('shows the gust, with its direction when there is one', async () => {
    expect(windLine(await answer({ windSpeed: kmh(null), windGust: kmh(90), windDirection: from(230) })))
      .toBe('gusting to 56 mph from 230° (wind speed not reported)');
    expect(windLine(await answer({ windSpeed: kmh(null), windGust: kmh(90), windDirection: from(null) })))
      .toBe('gusting to 56 mph (wind speed not reported)');
    expect(windLine(await answer({ windGust: kmh(90) }))).toBe('gusting to 56 mph (wind speed not reported)');
  });

  it('has no gust without one above 0', async () => {
    for (const gust of [null, 0]) {
      expect(windLine(await answer({ windSpeed: kmh(null), windGust: kmh(gust), windDirection: from(230) }))).toBe(NO_WIND);
    }
  });

  it('changes no other line, the frostbite line included', async () => {
    const withGust = await answer({ windSpeed: kmh(null), windGust: kmh(90) }, -35);
    expect(withGust).toContain('wind not reported — ');
    expect(withGust.replace(/\*\*Wind:\*\* .*/, `**Wind:** ${NO_WIND}`)).toBe(await answer({ windSpeed: kmh(null), windGust: kmh(null) }, -35));
  });

  it.each([
    ['a blank unit', { unitCode: '', value: 90 }],
    ['an unknown unit', { unitCode: 'wmoUnit:kt', value: 25 }],
    ['a value that overflows', { unitCode: 'wmoUnit:m_s-1', value: 1e308 }],
    ['a gust that prints as 0', kmh(0.2)]
  ])('has no gust for %s', async (_name, windGust) => {
    for (const units of ['imperial', 'metric']) {
      expect(windLine(await answer({ windSpeed: kmh(null), windGust, windDirection: from(0) }, 5, { units }))).toBe(NO_WIND);
    }
  });

  it('starts at the first figure above 0, and reads m/s', async () => {
    expect(windLine(await answer({ windGust: kmh(0.49) }, 5, { units: 'metric' }))).toBe(NO_WIND);
    expect(windLine(await answer({ windGust: kmh(0.51) }, 5, { units: 'metric' }))).toBe('gusting to 1 km/h (wind speed not reported)');
    expect(windLine(await answer({ windGust: { unitCode: 'wmoUnit:m_s-1', value: 25 } }))).toBe('gusting to 56 mph (wind speed not reported)');
  });

  it.each([['a grid with a wind', GRID, true], ['an empty grid', { properties: {} }, false]])(
    'changes no fire weather line, with %s', async (_name, grid, hasWind) => {
      const args = { include_fire_weather: true };
      for (const temperatureC of [-35, 38]) {
        const withGust = await answer({ windSpeed: kmh(null), windGust: kmh(90) }, temperatureC, args, grid);
        expect(withGust).toContain('## Fire Weather');
        expect(withGust.includes('**Transport Wind:** 10 mph')).toBe(hasWind);
        expect(withGust.replace(/\*\*Wind:\*\* .*/, `**Wind:** ${NO_WIND}`)).toBe(
          await answer({ windSpeed: kmh(null), windGust: kmh(null) }, temperatureC, args, grid)
        );
      }
    });
});
