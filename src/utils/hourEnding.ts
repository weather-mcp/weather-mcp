/**
 * The note on hourly Open-Meteo values that belong to the hour **before** their time.
 *
 * Open-Meteo's documentation (read 2026-12-30): hourly precipitation, its probability and snowfall are for the
 * "preceding hour", a gust is the "maximum of the preceding hour", and a weather code is "instant for clouds and
 * fog, preceding hour for precipitation". Temperature, humidity, wind, pressure, cloud and visibility are the
 * values at the time itself. Pure: no I/O, no clock.
 */

/** Which of those values an answer really prints. */
export interface HourEndingShown {
  chance?: boolean;
  precipitation?: boolean;
  snowfall?: boolean;
  gusts?: boolean;
  /** A weather code of rain, snow or a thunderstorm (`isPrecipitationCode`). */
  wetConditions?: boolean;
}

/** WMO codes from 51 (drizzle) to 99 (thunderstorm with hail). Below are clouds and fog, which are instants. */
export function isPrecipitationCode(code: number): boolean {
  return code >= 51 && code <= 99;
}

/** One italic line and a blank line, or `''` when none of the values is printed. */
export function hourEndingNote(shown: HourEndingShown): string {
  const names = [
    shown.chance ? 'precipitation chance' : '',
    shown.precipitation ? 'precipitation' : '',
    shown.snowfall ? 'snowfall' : '',
    shown.gusts ? 'wind gusts' : '',
    shown.wetConditions ? 'rain or snow under Conditions' : '',
  ].filter(name => name !== '');
  if (names.length === 0) return '';
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `*For the hour that ends at the time shown: ${list}.*\n\n`;
}
