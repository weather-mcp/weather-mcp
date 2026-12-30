/**
 * Snow on the ground and freezing level, one line per day, from an Open-Meteo hourly series.
 *
 * Pure: no I/O, no logger, no clock. Heights are metres inside this module; the source unit is read
 * from the answer, and the reader's unit is applied only when a number is shown.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { displayValue } from './displayBanding.js';
import { finiteSampleAt } from './finiteSample.js';
import { isCalendarDate } from './noaaForecastPeriod.js';
import { metersToFeet } from './units.js';

/** From this depth the model shows permanent ice, not a snow depth that a reader means. Our limit. */
export const PERMANENT_ICE_DEPTH_M = 10;

/** A level that stays higher than this above the ground answers nothing (the tropics, every day). Our limit. */
export const FREEZING_LEVEL_MAX_ABOVE_GROUND_M = 3000;

const NOTE =
  '*Values of the forecast model for its grid cell. Snow depth and freezing level change fast with height. ' +
  'A day or a part with no line has no usable value here or is outside the limits this server sets, ' +
  'so a missing line does not mean no snow.*';

type Series = (number | null)[] | undefined;

/** The hourly fields this module reads. */
export interface SnowAndFreezingLevelHours {
  time?: string[];
  snow_depth?: (number | null)[];
  freezing_level_height?: (number | null)[];
  snowfall_height?: (number | null)[];
}

/** The unit text of each of those fields. */
export interface SnowAndFreezingLevelUnits {
  snow_depth?: string;
  freezing_level_height?: string;
  snowfall_height?: string;
}

/** Metres in one unit of the series, or undefined for a unit text we do not know. */
export function metresPerUnit(unit: string | undefined): number | undefined {
  if (unit === 'm') return 1;
  return unit === 'ft' ? 0.3048 : undefined;
}

/** Compared in whole centimetres, so 10 m sent as 32.808 ft is over the limit too. */
export function isPermanentIce(depthM: number): boolean {
  return displayValue(depthM, 2) >= PERMANENT_ICE_DEPTH_M;
}

/** A depth in the reader's unit: inches, or centimetres (not mm) for a metric reader. */
export function snowDepthInUnit(depthM: number, prefs: UnitPreferences): number {
  return prefs.precipitation === 'mm' ? depthM * 100 : depthM / 0.0254;
}

/** `16 to 45 in`, or undefined for no snow and for permanent ice. */
export function formatSnowDepthRange(lowM: number, highM: number, prefs: UnitPreferences): string | undefined {
  if (highM <= 0 || isPermanentIce(highM)) return undefined;
  const show = (depthM: number): string => {
    const depth = snowDepthInUnit(depthM, prefs);
    return depth > 0 && depth < 1 ? 'less than 1' : String(displayValue(depth, 0));
  };
  const low = show(Math.max(0, lowM));
  const high = show(highM);
  const unit = prefs.precipitation === 'mm' ? 'cm' : 'in';
  if (low === 'less than 1' && high === '1') return `up to 1 ${unit}`;
  // "less than 1" already covers an hour with no snow.
  return low === high || high === 'less than 1' ? `${high} ${unit}` : `${low} to ${high} ${unit}`;
}

/** Local date -> indexes of its hours, from `startIndex` on. The date is the text, never a parsed instant. */
export function groupHoursByDay(time: string[], startIndex: number): Map<string, number[]> {
  const days = new Map<string, number[]>();
  for (let i = startIndex; i < time.length; i++) {
    const date = dateText(time[i]);
    if (date === undefined) continue;
    const hours = days.get(date);
    if (hours) hours.push(i);
    else days.set(date, [i]);
  }
  return days;
}

/** The block, or '' when no day has a line. `groundM` is the answer's own `elevation`, always metres. `isShort` is true for a date with hours missing from the list. */
export function renderSnowAndFreezingLevelByDay(
  hourly: SnowAndFreezingLevelHours | undefined,
  units: SnowAndFreezingLevelUnits | undefined,
  groundM: number | null | undefined,
  startIndex: number,
  prefs: UnitPreferences,
  isShort: (date: string) => boolean = () => false
): string {
  const time = hourly?.time;
  if (!hourly || !time) return '';

  let lines = '';
  for (const [date, hours] of groupHoursByDay(time, startIndex)) {
    const depths = samplesInMetres(hourly.snow_depth, units?.snow_depth, hours);
    const depth = depths.length > 0
      ? formatSnowDepthRange(Math.min(...depths), Math.max(...depths), prefs)
      : undefined;
    const isCut = hours[0] > 0 && dateText(time[hours[0] - 1]) === date;
    const level = freezingLevelText(hourly, units, hours, groundM, isCut, prefs);
    const parts = [depth && `snow on the ground ${depth}`, level].filter(Boolean);
    if (parts.length > 0) lines += `- **${dayLabel(date)}:** ${parts.join(' · ')}${isShort(date) ? ' (hours missing, so the lowest and highest can be others)' : ''}\n`;
  }
  return lines && `**Snow and freezing level by day:**\n${lines}\n${NOTE}\n\n`;
}

function dateText(time: unknown): string | undefined {
  return typeof time === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(time) && isCalendarDate(time.slice(0, 10)) ? time.slice(0, 10) : undefined;
}

/** Read and printed in UTC, so the process time zone cannot move the day. */
function dayLabel(date: string): string {
  return DateTime.fromISO(date, { zone: 'utc' })
    .setLocale('en-US')
    .toLocaleString({ weekday: 'long', month: 'long', day: 'numeric' });
}

/** The usable values at these hours. Empty for an unknown unit. */
function samplesInMetres(series: Series, unit: string | undefined, hours: number[]): number[] {
  const factor = metresPerUnit(unit);
  if (factor === undefined) return [];
  return hours
    .map((i) => finiteSampleAt(series, i))
    .filter((value) => value !== undefined)
    .map((value) => value * factor);
}

/** Whether the list has each clock hour of the day, or of what is left of a cut day. */
function hasEveryHour(time: string[] | undefined, hours: number[], isCut: boolean): boolean {
  const clockHours = new Set(hours.map((i) => time?.[i]?.slice(11, 13)));
  const first = isCut ? Number(time?.[hours[0]]?.slice(11, 13)) : 0;
  return clockHours.size === 24 - first;
}

function freezingLevelText(
  hourly: SnowAndFreezingLevelHours,
  units: SnowAndFreezingLevelUnits | undefined,
  hours: number[],
  groundM: number | null | undefined,
  isCut: boolean,
  prefs: UnitPreferences
): string | undefined {
  if (typeof groundM !== 'number' || !Number.isFinite(groundM)) return undefined;
  const levels = samplesInMetres(hourly.freezing_level_height, units?.freezing_level_height, hours);
  if (levels.length === 0) return undefined;
  // Whole metres, so a level sent in feet meets the same limit.
  if (Math.round(Math.min(...levels) - groundM) > FREEZING_LEVEL_MAX_ABOVE_GROUND_M) return undefined;

  const level = shownHeights(levels, groundM, prefs);
  let text = `freezing level ${level.range} above sea level`;
  if (level.highAtGround) {
    // With an hour missing, from the list or in value, "all day" would say more than the data does.
    const isWhole = levels.length === hours.length && hasEveryHour(hourly.time, hours, isCut);
    const span = isCut ? ' for the rest of the day' : ' all day';
    text = `freezing level at or below the ground${isWhole ? span : ''}`;
  } else if (level.lowAtGround) {
    text = `freezing level from the ground to ${level.high} above sea level`;
  }

  const levelHours = hours.filter((i) => finiteSampleAt(hourly.freezing_level_height, i) !== undefined);
  const snowLine = samplesInMetres(hourly.snowfall_height, units?.snowfall_height, levelHours);
  if (snowLine.length < levels.length) return text;
  const snow = shownHeights(snowLine, groundM, prefs);
  if (snow.range === level.range) return text;
  return `${text}, any precipitation falls as snow ${snowLineText(snow)}`;
}

function snowLineText(snow: ShownHeights): string {
  if (snow.highAtGround) return 'down to the ground';
  return snow.lowAtGround ? `above ${snow.high}, at times down to the ground` : `above ${snow.range}`;
}

interface ShownHeights {
  range: string;
  high: string;
  lowAtGround: boolean;
  highAtGround: boolean;
}

/** Lowest and highest as printed (100 ft or 50 m steps). A height that shows at or below the ground is the ground. */
function shownHeights(heightsM: number[], groundM: number, prefs: UnitPreferences): ShownHeights {
  const metric = prefs.distance === 'km';
  const step = metric ? 50 : 100;
  const round = (m: number): number => Math.round((metric ? m : metersToFeet(m)) / step) * step;
  const ground = round(groundM);
  const low = Math.max(ground, round(Math.min(...heightsM)));
  const high = Math.max(ground, round(Math.max(...heightsM)));
  const fmt = new Intl.NumberFormat('en-US');
  const highText = `${fmt.format(high)} ${metric ? 'm' : 'ft'}`;
  return {
    range: low === high ? highText : `${fmt.format(low)} to ${highText}`,
    high: highText,
    lowAtGround: low === ground,
    highAtGround: high === ground,
  };
}
