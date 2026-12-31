/**
 * Open-Meteo daily precipitation-type line (pure, zero I/O).
 *
 * One `**Precipitation Type:**` line per forecast day, built from fields of the
 * forecast response already in hand: the snow sum, the rain and showers sums,
 * and the day's dominant weather code. It renders when the day shows snow at
 * display precision, or when the code is freezing drizzle or freezing rain.
 * Freezing is worded as a possibility: it is read from a weather code, not
 * from a measured amount.
 *
 * Snow is `snowfall_sum` as returned (in under imperial, cm under metric); it
 * is not converted. Rain is rain plus showers, rounded like the
 * `**Precipitation:**` line above it. `showers_sum` also counts showers that
 * fall as snow, so what the parts have over the day's total comes off the
 * showers. A part that rounds to zero is omitted,
 * and the gate reads the rounded snow part, never the raw sum.
 */

import type { UnitPreferences } from '../config/units.js';
import { finiteSampleAt } from './finiteSample.js';
import { precipitationLabel } from './unitFormat.js';

/** WMO codes for freezing drizzle. */
export const FREEZING_DRIZZLE_CODES: ReadonlySet<number> = new Set([56, 57]);

/** WMO codes for freezing rain. */
export const FREEZING_RAIN_CODES: ReadonlySet<number> = new Set([66, 67]);

/** The daily series this line reads; every sample may be a JSON null. */
export interface PrecipTypeDaily {
  weather_code?: (number | null)[];
  precipitation_sum?: (number | null)[];
  rain_sum?: (number | null)[];
  showers_sum?: (number | null)[];
  snowfall_sum?: (number | null)[];
}

/** Open-Meteo's own snow-to-water ratio: 7 cm of snow for 10 mm of water, so 7 in for 1 in. */
const SNOW_PER_WATER = { mm: 0.7, inch: 7 } as const;

/** What the parts may exceed the total by before the showers are read as snow: rounding in the sums (project limit). */
const ROUNDING_SLACK = { mm: 0.15, inch: 0.01 } as const;

/**
 * The showers that fell as rain. Snow showers are in `showers_sum` and again in `snowfall_sum`, so the water that
 * the three parts have over `precipitation_sum` is snow that was counted twice. Unchanged with no total.
 *
 * Light snow is as small as the rounding. So a day with no steady rain, whose snow alone makes the total, has no rain
 * when at least one rounding step was counted twice, and a rest within the rounding is no rain either. `rain_sum`
 * itself never changes.
 */
function liquidShowers(
  showers: number,
  rain: number,
  snow: number,
  total: number | undefined,
  unit: keyof typeof SNOW_PER_WATER
): number {
  if (total === undefined) return showers;
  const slack = ROUNDING_SLACK[unit];
  const snowWater = snow / SNOW_PER_WATER[unit];
  const excess = rain + showers + snowWater - total;
  // 1e-9: 0.02 - 0.01 is a little over 0.01.
  if (!isNonZero(rain.toFixed(2)) && excess > slack / 2 && snowWater >= total - slack - 1e-9) return 0;
  if (excess <= slack) return showers;
  return showers - excess > slack + 1e-9 ? showers - excess : 0;
}

/** True when a `toFixed` string is a non-zero amount. */
function isNonZero(rounded: string): boolean {
  return Number(rounded) > 0;
}

/**
 * The whole `**Precipitation Type:**` line with its trailing newline, or
 * `null` when the day renders no such line.
 */
export function precipitationTypeLine(
  daily: PrecipTypeDaily | undefined,
  index: number,
  prefs: UnitPreferences
): string | null {
  if (!daily) return null;

  const code = finiteSampleAt(daily.weather_code, index);
  const suffix =
    code !== undefined && FREEZING_DRIZZLE_CODES.has(code)
      ? 'freezing drizzle possible'
      : code !== undefined && FREEZING_RAIN_CODES.has(code)
        ? 'freezing rain possible'
        : undefined;

  const snow = finiteSampleAt(daily.snowfall_sum, index);
  const snowText = snow !== undefined ? snow.toFixed(1) : undefined;
  const snowShown = snowText !== undefined && isNonZero(snowText);

  // Gate on the rendered snow part, not the raw sum.
  if (!snowShown && suffix === undefined) return null;

  const rain = finiteSampleAt(daily.rain_sum, index);
  const showers = finiteSampleAt(daily.showers_sum, index);
  const rainTotal =
    rain === undefined && showers === undefined
      ? undefined
      : (rain ?? 0) +
        liquidShowers(
          showers ?? 0,
          rain ?? 0,
          snow ?? 0,
          finiteSampleAt(daily.precipitation_sum, index),
          prefs.precipitation === 'mm' ? 'mm' : 'inch'
        );
  const rainText = rainTotal !== undefined ? rainTotal.toFixed(2) : undefined;

  const parts: string[] = [];
  if (snowShown) {
    parts.push(`snow ${snowText} ${prefs.precipitation === 'mm' ? 'cm' : 'in'}`);
  }
  if (rainText !== undefined && isNonZero(rainText)) {
    parts.push(`rain ${rainText} ${precipitationLabel(prefs)}`);
  }

  const body = parts.join(', ');
  if (suffix === undefined) return `**Precipitation Type:** ${body}\n`;
  if (body === '') return `**Precipitation Type:** ${suffix}\n`;
  return `**Precipitation Type:** ${body} — ${suffix}\n`;
}
