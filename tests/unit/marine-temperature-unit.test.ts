/** Which unit stands first in the water and air temperatures of get_marine_conditions. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatBuoyLines, formatTemperature, type NearestBuoy } from '../../src/utils/buoyObs.js';
import { formatWaterTempLines } from '../../src/utils/coopsWaterTemp.js';
import { OBSERVED_SECTION_HEADING } from '../../src/utils/tides.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.UTC(2027, 0, 1, 12);

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.resetModules(); });

const SPLIT = { latitude: 43.5, longitude: 16.4 };
/** NWS has a wave forecast here, so the main part comes from NOAA. */
const LAKE_MICHIGAN = { latitude: 41.9, longitude: -87.5 };

/** The temperature lines of an answer with a tide station, a buoy and the model, in their order. */
async function temperatures(point: typeof SPLIT, args: Record<string, unknown>, serverUnits?: string): Promise<string[]> {
  if (serverUnits !== undefined) vi.stubEnv('WEATHER_UNITS', serverUnits);
  vi.resetModules();
  const { handleGetMarineConditions } = await import('../../src/handlers/marineConditionsHandler.js');
  const validTime = '2027-01-01T11:00:00+00:00/P1D';
  const noaa = {
    getStations: async () => { throw new Error('no stations'); },
    getPointData: async () => { throw new Error('no point'); },
    getGridpointDataByCoordinates: async () => ({
      properties: {
        updateTime: '2027-01-01T11:00:00+00:00',
        waveHeight: { uom: 'wmoUnit:m', values: [{ validTime, value: 0.6 }] }, wavePeriod: { uom: 'nwsUnit:s', values: [{ validTime, value: 4 }] }
      }
    })
  };
  const marine = {
    getMarine: async () => ({ ...point, timezone: 'UTC', utc_offset_seconds: 0, current: { time: '2027-01-01T12:00', wave_height: 0.4 } })
  };
  const place = { lat: point.latitude, lng: point.longitude };
  const none = async (): Promise<unknown> => ({ stations: [], trimmed: false });
  const coops = {
    getTideStations: none, getWaterLevelStations: none,
    getWaterTempStations: async () => ({ stations: [{ id: '1', name: 'Pier', ...place, greatlakes: false, waterTempSensor: 'active' }], trimmed: false }),
    getLatestWaterTemperature: async () => ({ kind: 'data', readings: [{ timeMs: NOW - 600_000, celsius: 8.3, flags: '0,0,0' }] })
  };
  const ndbc = {
    getLatestObservations: async () => ({ rows: [{ id: 'T1', lat: point.latitude, lon: point.longitude, timeMs: NOW - 600_000, wtmp: 10.7, atmp: -0.04 }], trimmed: false })
  };
  const sea = { getSeaLevelAndTemperature: async () => ({ current: { sea_surface_temperature: 15.6 } }) };
  const text = textOf(await handleGetMarineConditions(
    { ...point, ...args }, noaa as never, marine as never, {} as never, {} as never, coops as never, ndbc as never, sea as never, coops as never
  ));
  expect(text).toContain(OBSERVED_SECTION_HEADING);
  expect(text.includes('# Marine Conditions Report - Lake Michigan')).toBe(point === LAKE_MICHIGAN);
  return text.split('\n').filter(l => /^\*\*(?:Water|Air|Sea surface) temperature/.test(l));
}

const F_FIRST = [
  '**Water temperature:** 46.9°F (8.3°C)',
  '**Water temperature:** 51.3°F (10.7°C)',
  '**Air temperature:** 31.9°F (0.0°C)',
  '**Sea surface temperature (modelled):** 60.1°F (15.6°C)'
];
const C_FIRST = [
  '**Water temperature:** 8.3°C (46.9°F)',
  '**Water temperature:** 10.7°C (51.3°F)',
  '**Air temperature:** 0.0°C (31.9°F)',
  '**Sea surface temperature (modelled):** 15.6°C (60.1°F)'
];

describe.each([['Open-Meteo', SPLIT], ['NOAA', LAKE_MICHIGAN]])('the unit of the call stands first in all four, main part from %s', (_path, point) => {
  it.each<[Record<string, unknown>, string | undefined, string[]]>([
    [{}, undefined, F_FIRST],
    [{}, 'metric', C_FIRST],
    [{ units: 'imperial' }, 'metric', F_FIRST],
    [{ units: 'metric' }, undefined, C_FIRST],
    [{ temperature_unit: 'C' }, undefined, C_FIRST],
    [{ units: 'metric', temperature_unit: 'F' }, undefined, F_FIRST],
    // The tool has no unit parameter: a value that cannot be read costs neither the answer nor the other value.
    [{ units: 'nautical' }, undefined, F_FIRST],
    [{ units: 'nautical' }, 'metric', C_FIRST],
    [{ units: 'nautical', temperature_unit: 'C' }, undefined, C_FIRST],
    [{ units: 'metric', temperature_unit: 'K' }, undefined, C_FIRST],
    [{ units: 'metric', time_format: 'bogus' }, undefined, C_FIRST],
    [{ units: 'metric', wind_speed_unit: 'bogus' }, undefined, C_FIRST],
    [{ units: 'imperial', time_format: 'bogus' }, 'metric', F_FIRST]
  ])('%j, server %s', async (args, serverUnits, expected) => {
    expect(await temperatures(point, args, serverUnits)).toEqual(expected);
  });
});

describe('the formatters', () => {
  it('in the buoy and the tide station block too', () => {
    const near = { row: { id: 'T1', lat: 40, lon: -70, timeMs: NOW, wtmp: 10.7, atmp: -0.04 }, distanceKm: 1, bearing: 0 } as NearestBuoy;
    const buoy = formatBuoyLines(near, NOW, 'UTC', 'C');
    expect(buoy).toContain('**Water temperature:** 10.7°C (51.3°F)');
    expect(buoy).toContain('**Air temperature:** 0.0°C (31.9°F)');
    const station = formatWaterTempLines(
      { station: { id: '1', name: 'Pier' }, distanceKm: 1, bearing: 0 } as never, { celsius: 8.3, timeMs: NOW } as never, NOW, 'UTC', 'C'
    );
    expect(station).toContain('**Water temperature:** 8.3°C (46.9°F)');
    expect(formatTemperature(8.3)).toBe('46.9°F (8.3°C)');
  });
});
