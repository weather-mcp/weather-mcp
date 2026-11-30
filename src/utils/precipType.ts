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
 * `**Precipitation:**` line above it. A part that rounds to zero is omitted,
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
  rain_sum?: (number | null)[];
  showers_sum?: (number | null)[];
  snowfall_sum?: (number | null)[];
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
    rain === undefined && showers === undefined ? undefined : (rain ?? 0) + (showers ?? 0);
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
