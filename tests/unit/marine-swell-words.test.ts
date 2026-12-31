/** The words on wind waves and swell beside the sea state: only what the printed heights and period carry. */
import { describe, expect, it } from 'vitest';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { getSafetyAssessment } from '../../src/utils/marine.js';

const words = (wind: number, swell: number, period?: number) =>
  getSafetyAssessment(1.1, wind, swell, 6.5, period).description.split('.').slice(1).join('.').trim();

describe('the swell words of the sea state line', () => {
  it('say nothing when both heights print as 0.0', () => {
    expect(words(0, 0.04, 1.3)).toBe('');
    expect(words(0.04, 0, 1.3)).toBe('');
  });

  it('give no distant origin to a short swell, by the printed period', () => {
    expect(words(0.1, 0.4, 3.0)).toBe('Conditions dominated by swell.');
    expect(words(0.1, 0.4, 7.94)).toBe('Conditions dominated by swell.');
    expect(words(0.1, 0.4, 7.96)).toBe('Conditions dominated by swell from distant systems.');
  });

  it('name distant systems for long swell only, and never without a period', () => {
    expect(words(0, 0.8, 8.6)).toBe('Conditions dominated by swell from distant systems.');
    expect(words(0, 0.8)).toBe('Conditions dominated by swell.');
    expect(words(0.8, 0.1, 3)).toBe('Conditions dominated by local wind waves.');
    expect(words(0.8, 0.8, 3)).toBe('Mixed wind and swell conditions.');
  });
});

describe('the sea state line of get_marine_conditions', () => {
  /** Nice: 1.1 m in all, 0.1 m of wind waves and 0.8 m of swell. */
  async function seaState(wave_period: number, swell_wave_period: number | null): Promise<string | undefined> {
    const data = {
      latitude: 43.68, longitude: 7.28, utc_offset_seconds: 3600, timezone: 'Europe/Paris', elevation: 0,
      current: { time: '2026-12-30T12:00', interval: 900, wave_height: 1.1, wind_wave_height: 0.1, swell_wave_height: 0.8, wave_period, swell_wave_period }
    };
    const result = await handleGetMarineConditions(
      { latitude: 43.68, longitude: 7.28 }, {} as never, { getMarine: async () => data } as never, {} as never, {} as never
    );
    return result.content[0].text.split('\n').find(line => line.startsWith('**Sea state:**'));
  }

  it('reads the period of the swell, not that of all waves', async () => {
    expect(await seaState(6.5, 9)).toBe('**Sea state:** Slight. Conditions dominated by swell from distant systems.');
    expect(await seaState(9, 6.5)).toBe('**Sea state:** Slight. Conditions dominated by swell.');
    expect(await seaState(6.5, 3)).toBe('**Sea state:** Slight. Conditions dominated by swell.');
  });

  it('names no origin with no swell period', async () => {
    expect(await seaState(6.5, null)).toBe('**Sea state:** Slight. Conditions dominated by swell.');
    expect(await seaState(9, null)).toBe('**Sea state:** Slight. Conditions dominated by swell.');
  });
});
