/** A US station that reports a gust and no wind speed: the gust is shown, and nothing else uses it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const kmh = (value: number | null) => ({ unitCode: 'wmoUnit:km_h-1', value });

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-10T12:30:00Z') }));
afterEach(() => vi.useRealTimers());

async function answer(wind: Record<string, unknown>, temperatureC = 5): Promise<string> {
  const observation = {
    properties: {
      station: 'https://api.weather.gov/stations/KBFI', timestamp: '2026-01-10T12:20:00+00:00', textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degC', value: temperatureC }, dewpoint: { unitCode: 'wmoUnit:degC', value: temperatureC - 3 }, ...wind
    }
  };
  return textOf(await handleGetCurrentConditions(
    { latitude: 47.6062, longitude: -122.3321, units: 'imperial', source: 'noaa' },
    {
      getStations: vi.fn().mockResolvedValue({ features: [{ properties: { stationIdentifier: 'KBFI', name: 'Boeing', timeZone: 'America/Los_Angeles' } }] }),
      getLatestObservation: vi.fn().mockResolvedValue(observation),
      getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} })
    } as never,
    NONE, NONE, NONE, NONE
  ));
}
const windLine = (text: string): string | undefined => /\*\*Wind:\*\* (.*)/.exec(text)?.[1];
const from = (value: number | null) => ({ unitCode: 'wmoUnit:degree_(angle)', value });

describe('a gust with no wind speed (NWS station)', () => {
  it('shows the gust, with its direction when there is one', async () => {
    expect(windLine(await answer({ windSpeed: kmh(null), windGust: kmh(90), windDirection: from(230) })))
      .toBe('gusting to 56 mph from 230° (wind speed not reported)');
    expect(windLine(await answer({ windSpeed: kmh(null), windGust: kmh(90), windDirection: from(null) })))
      .toBe('gusting to 56 mph (wind speed not reported)');
    expect(windLine(await answer({ windGust: kmh(90) }))).toBe('gusting to 56 mph (wind speed not reported)');
  });

  it('has no line without a gust above 0', async () => {
    for (const gust of [null, 0]) {
      expect(windLine(await answer({ windSpeed: kmh(null), windGust: kmh(gust), windDirection: from(230) }))).toBeUndefined();
    }
  });

  it('changes no other line, the frostbite line included', async () => {
    const withGust = await answer({ windSpeed: kmh(null), windGust: kmh(90) }, -35);
    expect(withGust).toContain('wind not reported — ');
    expect(withGust.replace(/\*\*Wind:\*\* .*\n/, '')).toBe(await answer({ windSpeed: kmh(null), windGust: kmh(null) }, -35));
  });
});
