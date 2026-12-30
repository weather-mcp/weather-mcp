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
  /** A weather code of precipitation or a thunderstorm (`isPrecipitationCode`). */
  wetConditions?: boolean;
}

/**
 * The codes of drizzle, rain, snow, showers and thunderstorms that `OpenMeteoService.getWeatherDescription` has words
 * for. Those below 51 are clouds and fog, which are instants; any other code prints as unknown.
 */
const PRECIPITATION_CODES: ReadonlySet<number> = new Set([
  51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 71, 73, 75, 77, 80, 81, 82, 85, 86, 95, 96, 99
]);

export function isPrecipitationCode(code: number): boolean {
  return PRECIPITATION_CODES.has(code);
}

/** One italic line and a blank line, or `''` when none of the values is printed. */
export function hourEndingNote(shown: HourEndingShown): string {
  const names = [
    shown.chance ? 'precipitation chance' : '',
    shown.precipitation ? 'precipitation' : '',
    shown.snowfall ? 'snowfall' : '',
    shown.gusts ? 'wind gusts' : '',
    shown.wetConditions ? 'any precipitation or thunderstorm under Conditions' : '',
  ].filter(name => name !== '');
  if (names.length === 0) return '';
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `*For the hour that ends at the time shown: ${list}.*\n\n`;
}
