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
 *
 * The module also holds the one rule for rain at a temperature that does not fit it (`isRainInTheCold`). On a high
 * mountain Open-Meteo moves the temperature to the height of the place, and not the kind of precipitation: on
 * Kilimanjaro (5,828 m) 453 hours of 30 days had a code for rain at -10 to -2 °C, and none a code for freezing rain
 * (31 December 2026). The amounts are never changed or converted.
 */

import type { UnitPreferences } from '../config/units.js';
import { finiteSampleAt } from './finiteSample.js';
import { precipitationLabel } from './unitFormat.js';

/** WMO codes for freezing drizzle. */
export const FREEZING_DRIZZLE_CODES: ReadonlySet<number> = new Set([56, 57]);

/** WMO codes for freezing rain. */
export const FREEZING_RAIN_CODES: ReadonlySet<number> = new Set([66, 67]);

/** WMO codes that a reader sees as drizzle, rain or rain showers. Not the freezing ones: their words say it already. */
const RAIN_CODES: ReadonlySet<number> = new Set([51, 53, 55, 61, 63, 65, 80, 81, 82]);

/**
 * At or below this temperature, as it is printed, rain gets a line (project limit). Two degrees under the freezing point, because a
 * model value near 0 °C can stand for a thaw. Freezing rain falls in such cold too, so the line says "snow or ice".
 */
const COLD_RAIN_MAX = { C: -2, F: 28 } as const;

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

/** Whether a temperature, as it is printed in the caller's unit, is at or below the limit: two days that read alike get the same line. */
function isTooColdForRain(temperature: number | null | undefined, prefs: UnitPreferences): boolean {
  if (temperature == null || !Number.isFinite(temperature)) return false;
  return Math.round(temperature) <= COLD_RAIN_MAX[prefs.temperature];
}

/** The limit as the caller reads it. */
function limitText(prefs: UnitPreferences): string {
  return `${COLD_RAIN_MAX[prefs.temperature]}°${prefs.temperature} or colder (a limit set by this server)`;
}

/** Whether a weather code reads as rain or drizzle, and not as freezing rain. */
export function isRainCode(code: number | null | undefined): boolean {
  return code != null && RAIN_CODES.has(code);
}

/** Whether a weather code names rain or drizzle at a temperature, in the caller's unit, that does not fit it. */
export function isRainInTheCold(
  code: number | null | undefined,
  temperature: number | null | undefined,
  prefs: UnitPreferences
): boolean {
  return isRainCode(code) && isTooColdForRain(temperature, prefs);
}

/** The line for one moment (a label line, so that it stays in the list of the answer), for current conditions, or `''`. */
export function coldRainNowLine(
  code: number | null | undefined,
  temperature: number | null | undefined,
  prefs: UnitPreferences
): string {
  if (!isRainInTheCold(code, temperature, prefs)) return '';
  return `**Rain Below Freezing:** The model gives rain at ${limitText(prefs)}: expect snow or ice.\n`;
}

/** The paragraph above an hourly list that shows `count` such hours, or `''`. `isPast` is for past weather. */
export function coldRainHoursNote(count: number, prefs: UnitPreferences, isPast = false): string {
  if (count === 0) return '';
  const hours = count === 1 ? 'one of these hours' : `${count} of these hours`;
  return `*The model gives rain at ${limitText(prefs)} in ${hours}: ${isPast ? 'snow or ice is more likely' : 'expect snow or ice'} then.*\n\n`;
}

/** The line for a day of several models or members of which some name rain, when the highest of their highs is at or below the limit, or `''`. */
export function coldRainSpreadLine(hasRain: boolean, highest: number, prefs: UnitPreferences): string {
  if (!hasRain || !isTooColdForRain(highest, prefs)) return '';
  return `**Rain Below Freezing:** The forecast names rain, but every high is at ${limitText(prefs)}: expect snow or ice.\n`;
}

/** The line of a past day that has a code for rain while its high is at or below the limit, or `''`. */
export function coldRainPastDayLine(code: number | null | undefined, high: number | null | undefined, prefs: UnitPreferences): string {
  if (!isRainInTheCold(code, high, prefs)) return '';
  return `**Rain Below Freezing:** The model gives rain, but the whole day was at ${limitText(prefs)}: snow or ice is more likely.\n`;
}

/** The line of a day that has rain by its code or its amount while its high is at or below the limit, or `''`. */
export function coldRainDayLine(
  daily: PrecipTypeDaily & { temperature_2m_max?: (number | null)[] },
  index: number,
  prefs: UnitPreferences
): string {
  const code = finiteSampleAt(daily.weather_code, index);
  if (code !== undefined && (FREEZING_DRIZZLE_CODES.has(code) || FREEZING_RAIN_CODES.has(code))) return '';
  if (!isTooColdForRain(finiteSampleAt(daily.temperature_2m_max, index), prefs)) return '';
  const hasRain = (code !== undefined && RAIN_CODES.has(code)) || isNonZero(rainPartText(daily, index, prefs) ?? '0');
  return hasRain ? `**Rain Below Freezing:** The model gives rain, but the whole day is at ${limitText(prefs)}: expect snow or ice.\n` : '';
}

/** The rain part of a day (rain plus the showers that fell as rain), rounded for display. */
function rainPartText(daily: PrecipTypeDaily, index: number, prefs: UnitPreferences): string | undefined {
  const rain = finiteSampleAt(daily.rain_sum, index);
  const showers = finiteSampleAt(daily.showers_sum, index);
  if (rain === undefined && showers === undefined) return undefined;
  return (
    (rain ?? 0) +
    liquidShowers(
      showers ?? 0,
      rain ?? 0,
      finiteSampleAt(daily.snowfall_sum, index) ?? 0,
      finiteSampleAt(daily.precipitation_sum, index),
      prefs.precipitation === 'mm' ? 'mm' : 'inch'
    )
  ).toFixed(2);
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

  const rainText = rainPartText(daily, index, prefs);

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
