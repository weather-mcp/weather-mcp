/**
 * The advice for a low UV index speaks of the sun only. `You can safely stay outside.` stood in one
 * answer with `Everyone should avoid all outdoor exertion.` when the air was hazardous.
 */

import { describe, it, expect, vi } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { getUVIndexCategory } from '../../src/utils/airQuality.js';

const ADVICE = 'No protection required against the sun at this hour. This is about UV only, not about the air or the weather.';

describe('the advice for a low UV index', () => {
  it('permits nothing beside a hazardous air quality', async () => {
    const service = {
      getAirQuality: vi.fn().mockResolvedValue({
        latitude: 43.8195,
        longitude: -84.7686,
        generationtime_ms: 0.5,
        utc_offset_seconds: -18000,
        timezone: 'America/Detroit',
        timezone_abbreviation: 'EST',
        elevation: 258,
        current: { time: '2026-12-22T09:00', interval: 3600, us_aqi: 320, uv_index: 1.2 }
      })
    };
    const result = await handleGetAirQuality(
      { latitude: 43.8195, longitude: -84.7686 },
      service as never,
      {} as never,
      {} as never
    );
    const text = result.content[0].text;
    expect(text).toContain('Everyone should avoid all outdoor exertion.');
    expect(text).toContain(`**Recommendation:** ${ADVICE}\n`);
    expect(text).not.toMatch(/safe/i);
  });

  it.each([0, 2.9, 3, 5.9, 6, 7.9, 8, 10.9, 11, 14])('no level calls it safe to be outside (UV %s)', uv => {
    const { recommendation } = getUVIndexCategory(uv);
    expect(recommendation).not.toMatch(/safe/i);
    expect(recommendation === ADVICE).toBe(uv < 3);
  });
});
