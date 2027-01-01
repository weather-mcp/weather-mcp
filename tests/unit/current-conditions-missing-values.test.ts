/** US current conditions whose station report has no temperature or no wind. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T10:45:00Z') }); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

const NONE = {} as never;
const degC = (value: number | null): unknown => ({ unitCode: 'wmoUnit:degC', value });
const kmh = (value: number | null): unknown => ({ unitCode: 'wmoUnit:km_h-1', value });

const POINT = { latitude: 24.555, longitude: -81.78, source: 'noaa' };
const NCEI = { isAvailable: () => false } as never;
/** The list that the handler reads when the newest report has no reading. */
const emptyList = () => vi.fn<NOAAService['getObservations']>().mockResolvedValue({ features: [] } as never);

function noaaWith(fields: Record<string, unknown>, getObservations = emptyList()): never {
  const station = {
    properties: { '@id': 'https://api.weather.gov/stations/KAAA', stationIdentifier: 'KAAA', name: 'Alpha', timeZone: 'America/New_York' }
  };
  return {
    getStations: vi.fn().mockResolvedValue({ features: [station] }),
    getLatestObservation: vi.fn().mockResolvedValue({
      properties: {
        station: 'https://api.weather.gov/stations/KAAA', timestamp: '2027-01-01T10:30:00+00:00', textDescription: 'Clear',
        temperature: degC(17), dewpoint: degC(15), windSpeed: kmh(10), windDirection: { value: 90 },
        barometricPressure: { unitCode: 'wmoUnit:Pa', value: 101964 }, ...fields
      }
    }),
    getObservations
  } as never;
}

async function observed(fields: Record<string, unknown>, getObservations = emptyList()): Promise<string> {
  return textOf(await handleGetCurrentConditions(POINT, noaaWith(fields, getObservations), NONE, NCEI, NONE, NONE));
}
const line = (text: string, label: string): string | undefined => text.split('\n').find(l => l.startsWith(`**${label}:**`));

const NO_TEMPERATURE =
  '**Temperature:** NWS gives no readable value for this report. For a model value at your place, use `source: "openmeteo"`.';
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

it('get_weather_summary names the model too, also as the only tool that is on', async () => {
  for (const tools of ['all', 'summary']) {
    vi.stubEnv('ENABLED_TOOLS', tools);
    vi.resetModules();
    const { handleGetWeatherSummary } = await import('../../src/handlers/weatherSummaryHandler.js');
    const text = textOf(await handleGetWeatherSummary(
      { ...POINT, include: ['current'] }, noaaWith({ temperature: degC(null) }), NONE, NCEI, NONE, NONE
    ));
    expect(line(text, 'Temperature'), tools).toBe(NO_TEMPERATURE);
    if (tools === 'summary') expect(text).not.toContain('get_current_conditions');
  }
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

it('a report with both has neither line', async () => {
  expect(await observed({})).not.toContain('NWS gives no readable');
});

describe('a report with no reading at all keeps its one note', () => {
  const EMPTY = { temperature: degC(null), dewpoint: degC(null), windSpeed: kmh(null), barometricPressure: { value: null } };
  const LIST_FAILED = 'NOAA observation list failed after nulled latest';
  const expectNote = (text: string): void => {
    expect(text).toContain('no readable temperature, dew point, wind speed or barometric pressure');
    expect(text).not.toContain('NWS gives no readable');
  };

  it('when the list of the station is empty', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const list = emptyList();
    expectNote(await observed(EMPTY, list));
    expect(list).toHaveBeenCalledWith('KAAA', undefined, undefined, 3);
    expect(info).not.toHaveBeenCalledWith(LIST_FAILED, expect.anything());
  });

  it('when the list fails', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const list = vi.fn<NOAAService['getObservations']>().mockRejectedValue(new Error('offline'));
    expectNote(await observed(EMPTY, list));
    expect(list).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(LIST_FAILED, expect.anything());
  });

  it('and a dated reading in the list takes its place', async () => {
    const list = vi.fn<NOAAService['getObservations']>().mockResolvedValue({
      features: [{ properties: { station: 'https://api.weather.gov/stations/KAAA', timestamp: '2027-01-01T10:10:00+00:00', temperature: degC(22) } }]
    } as never);
    expect(line(await observed(EMPTY, list), 'Temperature')).toBe('**Temperature:** 72°F');
  });
});
