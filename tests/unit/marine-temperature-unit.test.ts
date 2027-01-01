/** Which unit stands first in the water and air temperatures of get_marine_conditions. */
import { describe, expect, it } from 'vitest';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { formatBuoyLines, formatTemperature, type NearestBuoy } from '../../src/utils/buoyObs.js';
import { formatWaterTempLines } from '../../src/utils/coopsWaterTemp.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.UTC(2027, 0, 1, 12);

async function seaLine(args: Record<string, unknown>): Promise<string | undefined> {
  const noaa = { getStations: async () => { throw new Error('no stations'); } };
  const marine = {
    getMarine: async () => ({ latitude: 43.5, longitude: 16.4, timezone: 'Europe/Zagreb', utc_offset_seconds: 3600, current: { time: '2027-01-01T12:00', wave_height: 0.4 } })
  };
  const sea = { getSeaLevelAndTemperature: async () => ({ current: { sea_surface_temperature: 15.6 } }) };
  const text = textOf(await handleGetMarineConditions(
    { latitude: 43.5, longitude: 16.4, ...args }, noaa as never, marine as never, {} as never, {} as never, undefined, undefined, sea as never
  ));
  return text.split('\n').find(l => l.startsWith('**Sea surface temperature'));
}

describe('the unit of the call stands first', () => {
  const F_FIRST = '**Sea surface temperature (modelled):** 60.1°F (15.6°C)';
  const C_FIRST = '**Sea surface temperature (modelled):** 15.6°C (60.1°F)';
  it.each<[Record<string, unknown>, string]>([
    [{}, F_FIRST],
    [{ units: 'imperial' }, F_FIRST],
    [{ units: 'metric' }, C_FIRST],
    [{ temperature_unit: 'C' }, C_FIRST],
    [{ units: 'metric', temperature_unit: 'F' }, F_FIRST],
    // The tool has no unit parameter, so a value that cannot be read must not cost the answer.
    [{ units: 'nautical' }, F_FIRST]
  ])('%j', async (args, expected) => {
    expect(await seaLine(args)).toBe(expected);
  });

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
