import { describe, it, expect } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { OpenMeteoMarineResponse } from '../../src/types/openmeteo.js';
import { finiteSampleAt } from '../../src/utils/finiteSample.js';
import { formatWaveHeight } from '../../src/utils/marine.js';
import { fanOutFailureToThrow, isOpenMeteoTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';

/**
 * Live check that a day's highest hour is its wave maximum (never in `npm test`).
 *
 * `get_marine_conditions` prints a daily maximum from `wave_height_max` and wave ranges from the
 * hourly heights. They agree only while Open-Meteo computes the first from the second.
 *
 * A failure means that one day can print two different maxima. Open the design in the roadmap row
 * again, and do not widen this test.
 *
 * Read it with `--reporter=verbose --silent=false` (G175) and require the three CONTROL lines.
 * There is no retry: a second fetch that agrees would hide the one disagreement that this test
 * looks for. The service does not retry either, so three slow answers end inside the time limit.
 */

const POINTS = [
  { name: 'Lisbon', lat: 38.7, lon: -9.5 },
  { name: 'Mavericks', lat: 37.49, lon: -122.51 },
  { name: 'Sydney', lat: -33.9, lon: 151.3 }
];
const DAYS = 5;
const MIN_DAYS_COMPARED = 10;

interface ComparedDay {
  readonly date: string;
  readonly highestHour: string;
  readonly dailyMaximum: string;
}

/** The days with 24 different hours, all finite, and a finite maximum, as a user reads the heights. */
function comparedDays(body: OpenMeteoMarineResponse): ComparedDay[] {
  const days: ComparedDay[] = [];
  (body.daily?.time ?? []).forEach((date, d) => {
    const maximum = finiteSampleAt(body.daily?.wave_height_max, d);
    const hours = new Set<string>();
    const heights: number[] = [];
    (body.hourly?.time ?? []).forEach((time, h) => {
      if (!time.startsWith(date)) return;
      hours.add(time);
      const height = finiteSampleAt(body.hourly?.wave_height, h);
      if (height !== undefined) heights.push(height);
    });
    if (maximum === undefined || hours.size !== 24 || heights.length !== 24) return;
    days.push({
      date,
      highestHour: formatWaveHeight(Math.max(...heights)),
      dailyMaximum: formatWaveHeight(maximum)
    });
  });
  return days;
}

describe('Live marine wave maximum', () => {
  it("a day's highest hour is its wave maximum", { retry: 0 }, async (ctx) => {
    const service = new OpenMeteoService({ timeout: 30_000, maxRetries: 0 });
    const answers: Array<{ name: string; body: OpenMeteoMarineResponse }> = [];
    const failures: Array<{ name: string; error: unknown }> = [];
    for (const { name, lat, lon } of POINTS) {
      try {
        answers.push({ name, body: await service.getMarine(lat, lon, true, DAYS) });
      } catch (error) {
        failures.push({ name, error });
      }
    }
    const errors = failures.map((f) => f.error);
    if (errors.some((error) => !isOpenMeteoTransportFailure(error))) {
      throw fanOutFailureToThrow(errors, isOpenMeteoTransportFailure);
    }

    const mismatches: string[] = [];
    let compared = 0;
    for (const { name, body } of answers) {
      const days = comparedDays(body);
      compared += days.length;
      const shown = days.map((d) => `${d.date} ${d.highestHour} / ${d.dailyMaximum}`).join(', ');
      console.log(`Live wave maximum CONTROL ${name}: ${days.length} days, highest hour / daily maximum: ${shown}`);
      for (const d of days) {
        if (d.highestHour !== d.dailyMaximum) {
          mismatches.push(`${name} ${d.date}: highest hour ${d.highestHour}, daily maximum ${d.dailyMaximum}`);
        }
      }
    }
    expect(mismatches, 'days that can print two different wave maxima').toEqual([]);
    if (failures.length > 0) {
      skipUnverified(ctx, `Wave maximum: no answer for ${failures.map((f) => f.name).join(', ')}`);
    }
    expect(compared, 'days compared').toBeGreaterThanOrEqual(MIN_DAYS_COMPARED);
  });
});
