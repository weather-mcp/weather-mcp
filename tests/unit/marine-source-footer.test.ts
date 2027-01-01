/** The source line, glossary and colour key of the Open-Meteo marine answer stand only with a value of the model. */
import { describe, expect, it } from 'vitest';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { formatSeaStateLegend } from '../../src/utils/marine.js';
import { textOf } from '../helpers/toolResult.js';

async function answer(current: Record<string, unknown>, more: Record<string, unknown> = {}): Promise<string> {
  const body = {
    latitude: 44.84, longitude: -0.58, timezone: 'Europe/Paris', utc_offset_seconds: 3600,
    current: { time: '2027-01-01T12:00', interval: 3600, wave_height: null, wave_direction: null, wave_period: null, ...current },
    current_units: { ocean_current_velocity: 'km/h' }, ...more
  };
  return textOf(await handleGetMarineConditions(
    { latitude: 44.84, longitude: -0.58, forecast: 'daily' in more },
    { getStations: async () => { throw new Error('no stations'); } } as never, { getMarine: async () => body } as never, {} as never, {} as never
  ));
}
const PARTS = ['*Data source: Open-Meteo Marine — model values, not observations*', '### Interpreting Marine Conditions', formatSeaStateLegend()];
const daily = (height: number | null): Record<string, unknown> => ({ daily: { time: ['2027-01-01', '2027-01-02'], wave_height_max: [height, null] } });

describe('the end of the Open-Meteo marine answer', () => {
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['no value at all, as at Bordeaux', {}, {}],
    ['a forecast without a value', {}, daily(null)],
    ['wave parts of 0 only, which have no line', { wind_wave_height: 0, swell_wave_height: 0 }, {}]
  ])('%s: none of the three, and the note stays', async (_name, current, more) => {
    const text = await answer(current, more);
    for (const part of PARTS) expect(text).not.toContain(part);
    expect(text).toContain('*No marine-model cell here');
    expect(text).toMatch(/\*\n$/);
    expect(text).not.toMatch(/\n\n\n|---\n$/);
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['a wave height', { wave_height: 0.4 }, {}],
    ['a wave height of 0', { wave_height: 0 }, {}],
    ['a wave direction alone', { wave_direction: 200 }, {}],
    ['a current alone', { ocean_current_velocity: 1.2 }, {}],
    ['the direction of a current alone', { ocean_current_direction: 90 }, {}],
    ['a forecast day alone', {}, daily(1.1)]
  ])('%s: all three', async (_name, current, more) => {
    const text = await answer(current, more);
    for (const part of PARTS) expect(text.split(part)).toHaveLength(2);
  });
});
