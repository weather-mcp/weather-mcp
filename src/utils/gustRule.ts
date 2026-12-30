/**
 * Whether a gust is named beside the wind: from 1.2 times the wind on. For current conditions, the NOAA marine answer, the
 * Open-Meteo and MET Norway forecast rows and the hourly rows of past weather. Pure.
 *
 * Neither a unit conversion nor `wind * 1.2` is exact in binary: 12 * 1.2 is 14.399999999999999, and
 * 54 * 1.2 is 64.8. With a bare `>` the wind speed alone decided whether a gust of exactly 1.2 times the
 * wind was printed. Such a tie now always counts, because a strict rule would take away gusts that were
 * printed before. A calm with a gust of 0 is no gust.
 */

import { DisplayThresholds } from '../config/displayThresholds.js';

/**
 * How far below the threshold still counts as equal to it, as a share of the gust. The nearest real pair below
 * it, in tenths up to 300, is about 0.00006 away.
 */
const TIE_MARGIN = 1e-9;

/** Both speeds in the same unit, unrounded. */
export function isSignificantGust(gust: number, wind: number): boolean {
  const threshold = wind * DisplayThresholds.wind.gustSignificanceRatio;
  return gust > threshold || (gust > 0 && threshold - gust <= gust * TIE_MARGIN);
}
