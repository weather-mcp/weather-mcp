/** US current conditions whose station report has no temperature or no wind. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { textOf } from '../helpers/toolResult.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T10:45:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

const NONE = {} as never;
const degC = (value: number | null): unknown => ({ unitCode: 'wmoUnit:degC', value });
const kmh = (value: number | null): unknown => ({ unitCode: 'wmoUnit:km_h-1', value });

async function observed(fields: Record<string, unknown>): Promise<string> {
  const station = {
    properties: { '@id': 'https://api.weather.gov/stations/KAAA', stationIdentifier: 'KAAA', name: 'Alpha', timeZone: 'America/New_York' }
  };
  const noaa = {
    getStations: vi.fn().mockResolvedValue({ features: [station] }),
    getLatestObservation: vi.fn().mockResolvedValue({
      properties: {
        station: 'https://api.weather.gov/stations/KAAA', timestamp: '2027-01-01T10:30:00+00:00', textDescription: 'Clear',
        temperature: degC(17), dewpoint: degC(15), windSpeed: kmh(10), windDirection: { value: 90 },
        barometricPressure: { unitCode: 'wmoUnit:Pa', value: 101964 }, ...fields
      }
    }),
    getRecentObservations: vi.fn().mockResolvedValue([])
  };
  return textOf(await handleGetCurrentConditions(
    { latitude: 24.555, longitude: -81.78, source: 'noaa' }, noaa as never, NONE, { isAvailable: () => false } as never, NONE, NONE
  ));
}
const line = (text: string, label: string): string | undefined => text.split('\n').find(l => l.startsWith(`**${label}:**`));

const NO_TEMPERATURE =
  '**Temperature:** NWS gives no readable value for this report. For a model value at your place, call get_current_conditions with source "openmeteo".';
const NO_WIND = '**Wind:** NWS gives no readable wind speed for this report';

describe('a US report without a temperature', () => {
  it.each<[string, Record<string, unknown>]>([
    ['null', { temperature: degC(null) }],
    ['absent', { temperature: undefined }],
    ['not a number', { temperature: degC('17' as never) }]
  ])('%s: says so and names the model', async (_name, fields) => {
    const text = await observed(fields);
    expect(line(text, 'Temperature')).toBe(NO_TEMPERATURE);
    expect(line(text, 'Wind')).toBe('**Wind:** 6 mph from 90°');
  });

  it('a calm wind alone, as at Crater Lake', async () => {
    const text = await observed({ temperature: degC(null), dewpoint: degC(null), barometricPressure: { value: null }, windSpeed: kmh(0), windDirection: { value: 24 } });
    expect(line(text, 'Temperature')).toBe(NO_TEMPERATURE);
    expect(line(text, 'Wind')).toBe('**Wind:** 0 mph from 24°');
  });
});

describe('a US report without a wind', () => {
  it.each<[string, Record<string, unknown>]>([
    ['null', { windSpeed: kmh(null), windDirection: { value: null } }],
    ['absent', { windSpeed: undefined }],
    ['only a gust of 0', { windSpeed: kmh(null), windGust: kmh(0) }]
  ])('%s: says so', async (_name, fields) => {
    const text = await observed(fields);
    expect(line(text, 'Wind')).toBe(NO_WIND);
    expect(line(text, 'Temperature')).toBe('**Temperature:** 63°F');
  });

  it('a gust alone keeps its own line', async () => {
    const text = await observed({ windSpeed: kmh(null), windGust: kmh(90) });
    expect(line(text, 'Wind')).toContain('(wind speed not reported)');
    expect(text).not.toContain(NO_WIND);
  });
});

it('a report with both has neither line, and one with no reading at all keeps its one note', async () => {
  expect(await observed({})).not.toContain('NWS gives no readable');
  const empty = await observed({ temperature: degC(null), dewpoint: degC(null), windSpeed: kmh(null), barometricPressure: { value: null } });
  expect(empty).toContain('no readable temperature, dew point, wind speed or barometric pressure');
  expect(empty).not.toContain('NWS gives no readable');
});
