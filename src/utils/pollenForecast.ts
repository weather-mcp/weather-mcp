/**
 * The pollen peak of a forecast day in Europe, from the hourly CAMS series of Open-Meteo, and the note below the
 * forecast. Pure: no I/O, no logger, no clock read; the caller gives the rows of a day and the names of the days.
 *
 * A day has a peak only when it is complete: all six species have a value at every row, up to 11 PM. The model ends
 * after three to four days, in the middle of a day, and the peak of a part of a day would read as that of the day.
 */

import type { OpenMeteoAirQualityHourlyData } from '../types/openmeteo.js';
import { finiteOrNull, finiteSampleAt } from './finiteSample.js';

/** The six species of the CAMS European model, in the order in which the current block shows them. */
export const CAMS_POLLEN_SPECIES = [
  { label: 'Alder', field: 'alder_pollen' },
  { label: 'Birch', field: 'birch_pollen' },
  { label: 'Grass', field: 'grass_pollen' },
  { label: 'Mugwort', field: 'mugwort_pollen' },
  { label: 'Olive', field: 'olive_pollen' },
  { label: 'Ragweed', field: 'ragweed_pollen' }
] as const;

/** One species with its highest value of the day in grains/m³, rounded as it is shown. */
export interface PollenPeak {
  label: string;
  shown: number;
}

/** One shown day of the forecast. `peak` is that of `pollenDayPeak`: `null` for a day that is not complete. */
export interface PollenDay {
  label: string;
  restOfDay: boolean;
  peak: PollenPeak[] | null;
}

/**
 * The species with pollen on one day, highest first, or `null` when the day is not complete. An empty list is a
 * complete day with all six at 0. `entries` are the rows of the day, from the first one shown to the last one of
 * that date in the whole series. They are read by index, because an autumn day has one hour twice (G215).
 */
export function pollenDayPeak(hourly: OpenMeteoAirQualityHourlyData, entries: readonly number[]): PollenPeak[] | null {
  if (entries.length === 0) return null;
  if (hourly.time[entries[entries.length - 1]]?.slice(11, 13) !== '23') return null;

  const peaks: PollenPeak[] = [];
  for (const { label, field } of CAMS_POLLEN_SPECIES) {
    let highest = 0;
    for (const index of entries) {
      const value = finiteSampleAt(hourly[field], index);
      if (value === undefined || value < 0) return null;
      highest = Math.max(highest, value);
    }
    // A huge but finite sample overflows here.
    const shown = finiteOrNull(Math.round(highest * 10) / 10);
    if (shown === null) return null;
    if (shown > 0) peaks.push({ label, shown });
  }
  // By the rounded value: two that print alike are a tie, and a tie keeps the order of the list.
  return peaks.sort((a, b) => b.shown - a.shown);
}

/** The line of one complete day, with its line break. */
export function pollenDayLine(peak: readonly PollenPeak[], restOfDay: boolean): string {
  const amounts = peak.length > 0
    ? `${peak.map(({ label, shown }) => `${label.toLowerCase()} ${shown}`).join(', ')} grains/m³`
    : '0 grains/m³ for all six species';
  return `- **Pollen peak${restOfDay ? ', rest of the day' : ''}:** ${amounts}\n`;
}

/** `A`, `A and B`, `A, B and C`. */
function joinNames(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The one note below a forecast that was asked for pollen, without a line break. There is always one, so that a
 * forecast with no pollen line never leaves the reader to guess why.
 */
export function pollenForecastNote(days: readonly PollenDay[]): string {
  const complete = days.filter(day => day.peak !== null);
  if (complete.length === 0) {
    return '*Pollen: the model has no complete day here, so no daily peak is shown.*';
  }
  if (complete.some(day => day.peak !== null && day.peak.length > 0)) {
    return '*Pollen is the highest hourly value of the day in the CAMS European model, for alder, birch, grass, mugwort, ' +
      'olive and ragweed only. A 0 is for that day, not for the season. A day with no pollen line has no complete pollen data.*';
  }
  const names = joinNames(complete.map(day => `${day.label}${day.restOfDay ? ' (rest of the day)' : ''}`));
  const scope = complete.length === 1 ? 'this day and these species' : 'these days and species';
  return '*Pollen: the CAMS European model has 0 grains/m³ of alder, birch, grass, mugwort, olive and ragweed on ' +
    `${names}. That is for ${scope}, not for the season or for other pollen.*`;
}
