/**
 * get_forecast `include_solar` section (pure, zero I/O).
 *
 * Open-Meteo daily `shortwave_radiation_sum` (MJ/m²) becomes kWh/m² by
 * dividing by 3.6. One kWh/m² per day is one peak sun hour by definition, so
 * the two figures render from the same number. Sunshine and daylight are
 * seconds and render as hours. Every sample is read through `finiteSampleAt`:
 * a JSON `null` day is "unavailable", never 0, and a real 0 is a reading.
 */
import { DateTime } from 'luxon';
import type { OpenMeteoForecastDailyData } from '../types/openmeteo.js';
import { finiteSampleAt } from './finiteSample.js';

export const MJ_PER_KWH = 3.6;
export const SOLAR_SECTION_HEADING = '## Solar';

const SECONDS_PER_HOUR = 3600;

const NOT_COVERED =
  'No solar radiation forecast is available for this location. This is not a forecast of zero sun.';

const DISCLOSURE =
  '*Open-Meteo forecast of horizontal irradiation, before panel tilt, orientation, shading and system losses; not panel output.*';

/** `Thu Dec 3` from a `YYYY-MM-DD` calendar date, read as UTC so the server zone never shifts it (G162). */
function dayLabel(date: string): string {
  const parsed = DateTime.fromISO(date, { zone: 'utc' }).setLocale('en-US');
  return parsed.isValid ? parsed.toFormat('ccc LLL d') : date;
}

function sunshinePart(sunshineSeconds: number | undefined, daylightSeconds: number | undefined): string {
  if (sunshineSeconds !== undefined && daylightSeconds !== undefined) {
    return ` · sunshine ${(sunshineSeconds / SECONDS_PER_HOUR).toFixed(1)} of ${(daylightSeconds / SECONDS_PER_HOUR).toFixed(1)} h`;
  }
  if (daylightSeconds !== undefined) {
    return ` · daylight ${(daylightSeconds / SECONDS_PER_HOUR).toFixed(1)} h`;
  }
  if (sunshineSeconds !== undefined) {
    return ` · sunshine ${(sunshineSeconds / SECONDS_PER_HOUR).toFixed(1)} h`;
  }
  return '';
}

/** The whole section, leading newline included. Rows are bounded by `days`. */
export function formatSolarSection(
  daily: OpenMeteoForecastDailyData | undefined,
  days: number
): string {
  const times = daily?.time;
  const notCovered = `\n${SOLAR_SECTION_HEADING}\n\n${NOT_COVERED}\n`;
  if (daily == null || !Array.isArray(times) || times.length === 0) {
    return notCovered;
  }

  const rows = Math.min(days, times.length);
  const lines: string[] = [];
  let anyIrradiation = false;
  for (let i = 0; i < rows; i++) {
    const megajoules = finiteSampleAt(daily.shortwave_radiation_sum, i);
    const sunshine = finiteSampleAt(daily.sunshine_duration, i);
    const daylight = finiteSampleAt(daily.daylight_duration, i);
    let head: string;
    if (megajoules === undefined) {
      head = 'irradiation unavailable';
    } else {
      anyIrradiation = true;
      const kwh = (megajoules / MJ_PER_KWH).toFixed(1);
      head = `${kwh} kWh/m² (${kwh} peak sun hours)`;
    }
    lines.push(`- **${dayLabel(times[i])}:** ${head}${sunshinePart(sunshine, daylight)}`);
  }

  if (!anyIrradiation) {
    return notCovered;
  }
  return `\n${SOLAR_SECTION_HEADING}\n\n${lines.join('\n')}\n\n${DISCLOSURE}\n`;
}
