/**
 * Utility functions for marine conditions data formatting and interpretation
 */

import { displayValue } from './displayBanding.js';
import type { GridpointResponse, GridpointDataSeries } from '../types/noaa.js';
import { gridpointToDisplayUnit, isAllZero, valueAt } from './gridpointSeries.js';
import { finiteSampleAt } from './finiteSample.js';
import type { OpenMeteoMarineHourlyData } from '../types/openmeteo.js';

/**
 * NOAA Marine Conditions extracted from gridpoint data
 */
export interface NOAAMarineConditions {
  waveHeight: number; // meters — required: no height, no NOAA report
  wavePeriod?: number; // seconds; NWS's primary period, that of the main waves and not the mean of all
  waveDirection?: number; // degrees
  windSpeed?: number; // km/h
  windDirection?: number; // degrees
  windGust?: number; // km/h
  timestamp: string; // ISO 8601
}

const identity = (v: number): number => v;

/**
 * The value of the interval that contains nowMs, under the series' published
 * unit. No containing interval, or a value under any other unit, is absent:
 * never the first interval of the forecast period, which is hours old (G163).
 */
function readAt(
  field: string,
  series: GridpointDataSeries | undefined,
  nowMs: number,
  expectedUom: string
): number | undefined {
  return gridpointToDisplayUnit(field, series?.uom, valueAt(series, nowMs), expectedUom, identity) ?? undefined;
}

/**
 * A wave period that displays as 0.0 s is absent: zero is physically
 * impossible for a period, so it is a placeholder, not a reading (G56). The
 * comparison uses the render site's rounding, so 0.04 s is absent too.
 */
const isZeroPeriod = (p: number): boolean => displayValue(p, 1) === 0;

/**
 * Extract marine conditions from NOAA gridpoint response, each value read at
 * the interval that contains nowMs. All six fields share the one instant.
 *
 * An NWS office that publishes no wave forecast for a gridpoint fills the
 * series with 0 rather than leaving it empty. So an all-zero height or
 * direction series is absent ("not forecast"), while a 0 inside a varying
 * series is a reading. The all-zero check runs before the unit guard: zero in
 * any unit is zero, and the line is not printed for that other reason. A
 * period that displays as 0.0 s is absent at any position. No height returns
 * null, and the handler answers from Open-Meteo instead.
 */
export function extractNOAAMarineConditions(gridpoint: GridpointResponse, nowMs: number): NOAAMarineConditions | null {
  const props = gridpoint.properties;

  const waveHeight = isAllZero(props.waveHeight)
    ? undefined
    : readAt('waveHeight', props.waveHeight, nowMs, 'wmoUnit:m');
  const rawPeriod = readAt('wavePeriod', props.wavePeriod, nowMs, 'nwsUnit:s');
  const wavePeriod = rawPeriod !== undefined && isZeroPeriod(rawPeriod) ? undefined : rawPeriod;
  const waveDirection = isAllZero(props.waveDirection)
    ? undefined
    : readAt('waveDirection', props.waveDirection, nowMs, 'wmoUnit:degree_(angle)');
  const windSpeed = readAt('windSpeed', props.windSpeed, nowMs, 'wmoUnit:km_h-1');
  const windDirection = readAt('windDirection', props.windDirection, nowMs, 'wmoUnit:degree_(angle)');
  const windGust = readAt('windGust', props.windGust, nowMs, 'wmoUnit:km_h-1');

  // No wave height, no NOAA report: a header and sea state with no height would
  // describe nothing, so the caller falls through to Open-Meteo.
  if (waveHeight === undefined) {
    return null;
  }

  return {
    waveHeight,
    wavePeriod,
    waveDirection,
    windSpeed,
    windDirection,
    windGust,
    timestamp: props.updateTime
  };
}

/**
 * Format wave height with appropriate units and precision
 */
export function formatWaveHeight(meters: number | undefined): string {
  if (meters === undefined || meters === null) {
    return 'N/A';
  }

  const feet = meters * 3.28084;
  return `${meters.toFixed(1)}m (${feet.toFixed(1)}ft)`;
}

/**
 * Format a range of wave heights in both units, with the arithmetic of
 * `formatWaveHeight`. A unit whose two ends print the same shows one value,
 * so a day's highest printed end equals its `Max Wave Height` line.
 */
export function formatWaveHeightRange(min: number, max: number): string {
  const span = (lo: string, hi: string, unit: string): string =>
    lo === hi ? `${lo}${unit}` : `${lo}\u2013${hi}${unit}`;
  const metres = span(min.toFixed(1), max.toFixed(1), 'm');
  const feet = span((min * 3.28084).toFixed(1), (max * 3.28084).toFixed(1), 'ft');
  return `${metres} (${feet})`;
}

/** How many forecast days get the waves through the day. */
export const WAVES_THROUGH_DAY_DAYS = 3;

/** The one caveat printed after the last day that has the list. */
export const WAVES_THROUGH_DAY_CAVEAT =
  '*These ranges are modelled wave height only. They leave out wind, currents, tide and weather, and single waves can be about twice the height shown. The lowest range is the lowest modelled waves, not a statement that the sea is safe.*';

/** Open-Meteo stamps every hourly row at a whole hour, also where the offset has a part hour. */
const BLOCK_LABELS = {
  '12h': ['12 AM \u2013 5 AM', '6 AM \u2013 11 AM', '12 PM \u2013 5 PM', '6 PM \u2013 11 PM'],
  '24h': ['00:00 \u2013 05:00', '06:00 \u2013 11:00', '12:00 \u2013 17:00', '18:00 \u2013 23:00']
};
const HOURLY_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2})/;

/**
 * The lowest and highest modelled wave height for each 6 hours of one local
 * date, as the five lines of the list, each ending in a newline. Hours are
 * matched by the date and hour in the time string, never by position. A block
 * with a missing or unusable hour, or a day with fewer than six distinct hours
 * in it, reads `not known (hours missing)`: a range over part of a block could
 * read lower than the sea will be. `undefined` when no block is known, and for
 * any body that cannot be read. Pure: no clock, no zone.
 */
export function wavesThroughDay(
  hourly: OpenMeteoMarineHourlyData | undefined,
  date: string,
  timeFormat: '12h' | '24h' = '12h'
): string | undefined {
  const labels = BLOCK_LABELS[timeFormat];
  if (hourly === undefined || hourly === null || typeof hourly !== 'object') return undefined;
  const times: unknown = hourly.time;
  const heights: unknown = hourly.wave_height;
  if (!Array.isArray(times) || !Array.isArray(heights)) return undefined;

  const seen: Set<number>[] = labels.map(() => new Set<number>());
  const spoiled: boolean[] = labels.map(() => false);
  const low: number[] = labels.map(() => Infinity);
  const high: number[] = labels.map(() => -Infinity);

  for (let i = 0; i < times.length; i++) {
    const time: unknown = times[i];
    const match = typeof time === 'string' ? HOURLY_TIME.exec(time) : null;
    if (match === null || match[1] !== date) continue;
    const hour = Number(match[2]);
    if (hour > 23) continue;
    const block = Math.floor(hour / 6);
    seen[block].add(hour);
    const value = finiteSampleAt(heights as (number | null)[], i);
    if (value === undefined || value < 0) {
      spoiled[block] = true;
      continue;
    }
    low[block] = Math.min(low[block], value);
    high[block] = Math.max(high[block], value);
  }

  let known = 0;
  let text = '  \u2022 Wave height through the day:\n';
  labels.forEach((label, block) => {
    const complete = seen[block].size === 6 && !spoiled[block];
    if (complete) known++;
    const range = complete ? formatWaveHeightRange(low[block], high[block]) : 'not known (hours missing)';
    text += `   - ${label}: ${range}\n`;
  });
  return known === 0 ? undefined : text;
}

/**
 * Format wave period with units
 */
export function formatWavePeriod(seconds: number | undefined): string {
  if (seconds === undefined || seconds === null) {
    return 'N/A';
  }

  return `${seconds.toFixed(1)}s`;
}

/**
 * Format wind speed with units (converts km/h to knots for marine)
 */
export function formatWindSpeed(kmh: number | undefined): string {
  if (kmh === undefined || kmh === null) {
    return 'N/A';
  }

  // Convert km/h to knots (1 km/h = 0.539957 knots)
  const knots = kmh * 0.539957;
  return `${knots.toFixed(1)} knots (${kmh.toFixed(1)} km/h)`;
}

/** m/s in one knot: 1,852 m in an hour. */
const MPS_PER_KNOT = 1852 / 3600;

/** m/s in one unit of a current speed, by the unit text that Open-Meteo sends (`mp/h` is its miles per hour). */
const MPS_PER_CURRENT_UNIT: ReadonlyMap<string, number> = new Map([
  ['km/h', 1 / 3.6],
  ['m/s', 1],
  ['mp/h', 0.44704],
  ['mph', 0.44704],
  ['kn', MPS_PER_KNOT]
]);

/**
 * Format an ocean current velocity by the unit that the answer itself names.
 * `undefined` with no usable number (a speed is never negative), or with a missing or unknown unit: a guess can be 3.6 times wrong.
 */
export function formatCurrentVelocity(velocity: unknown, unit: unknown): string | undefined {
  const factor = typeof unit === 'string' ? MPS_PER_CURRENT_UNIT.get(unit) : undefined;
  if (factor === undefined || typeof velocity !== 'number' || !(velocity >= 0)) {
    return undefined;
  }

  const metersPerSecond = velocity * factor;
  const knots = metersPerSecond / MPS_PER_KNOT;
  if (!Number.isFinite(knots)) return undefined;
  return `${metersPerSecond.toFixed(2)} m/s (${knots.toFixed(2)} knots)`;
}

/**
 * Convert degrees to cardinal/ordinal direction
 */
export function formatDirection(degrees: number | undefined): string {
  if (degrees === undefined || degrees === null) {
    return 'N/A';
  }

  const directions = [
    'N', 'NNE', 'NE', 'ENE',
    'E', 'ESE', 'SE', 'SSE',
    'S', 'SSW', 'SW', 'WSW',
    'W', 'WNW', 'NW', 'NNW'
  ];

  // Normalize to 0-360
  const normalized = ((degrees % 360) + 360) % 360;

  // Calculate index (16 directions, each 22.5 degrees)
  const index = Math.round(normalized / 22.5) % 16;

  return `${directions[index]} (${Math.round(normalized)}°)`;
}

/**
 * Sea state — one ordered table, and everything that names a sea state derives from it.
 *
 * WMO Code Table 3700 (State of the sea; the Douglas sea scale), read 2026-09-01 from
 * NOAA/NODC's GTSPP transcription and the UK Met Office coast-and-sea glossary, which agree
 * on every term and bound. The rung names are the code table's terms in its capitalisation.
 * The thresholds are the code table's bounds and are locked at every seam by
 * tests/unit/marine-band-rounding.test.ts (v1.25.6) — do not move them.
 *
 * Codes 0 (Calm (glassy), 0 m) and 1 (Calm (rippled), 0–0.1 m) share the lowest rung: the
 * band keys on the one-decimal display value, and `shown < 0.1` means the report prints
 * `0.0m`, which both codes do. The rung carries the term the two codes share, `Calm`, rather
 * than claiming either parenthetical for a sea the display cannot tell apart.
 *
 * Boundary convention: an exact bound bands into the HIGHER rung (`shown < upperBound`, the
 * cautious side, as v1.25.6 locked it), whereas the code table's own coding rule assigns an
 * exact bounding height to the lower code figure. docs/TOOLS.md states this.
 *
 * Recommendations belong to the threshold RANGE, not to the name — a rung renamed by this
 * table keeps the advice its range always carried. A text here describes the waves, or cautions
 * about them, and never permits an activity: the table knows nothing but the wave height.
 */
export const SEA_STATE_TIERS = {
  calm: { marker: '🟢', blurb: 'Small waves for most vessels' },
  moderate: { marker: '🟡', blurb: 'Challenging for small craft' },
  rough: { marker: '🟠', blurb: 'Hazardous for small vessels' },
  veryRough: { marker: '🔴', blurb: 'Dangerous for most vessels' },
  extreme: { marker: '🟣', blurb: 'Extremely dangerous' }
} as const;

/** Severity tiers, in declaration order = severity order. */
export type SeaStateTier = keyof typeof SEA_STATE_TIERS;

interface SeaStateRung {
  /** WMO 3700 code figure(s) the rung covers. */
  wmoCode: string;
  /** The code table's descriptive term. */
  name: string;
  /** Exclusive upper bound in metres on the displayed (one-decimal) value; `Infinity` for the top rung. */
  upperBound: number;
  /** Required on every rung: this is what makes a rung without a marker a build error. */
  tier: SeaStateTier;
  recommendation: string;
}

export const SEA_STATE_SCALE = [
  { wmoCode: '0–1', name: 'Calm', upperBound: 0.1, tier: 'calm', recommendation: 'Almost no waves' },
  { wmoCode: '2', name: 'Smooth (wavelets)', upperBound: 0.5, tier: 'calm', recommendation: 'Very small waves' },
  { wmoCode: '3', name: 'Slight', upperBound: 1.25, tier: 'calm', recommendation: 'Small waves' },
  { wmoCode: '4', name: 'Moderate', upperBound: 2.5, tier: 'moderate', recommendation: 'Waves are challenging for small craft' },
  { wmoCode: '5', name: 'Rough', upperBound: 4.0, tier: 'rough', recommendation: 'Use caution, especially for small craft' },
  { wmoCode: '6', name: 'Very rough', upperBound: 6.0, tier: 'veryRough', recommendation: 'Hazardous for small vessels, secure all gear' },
  { wmoCode: '7', name: 'High', upperBound: 9.0, tier: 'veryRough', recommendation: 'Dangerous conditions, avoid non-essential travel' },
  { wmoCode: '8', name: 'Very high', upperBound: 14.0, tier: 'extreme', recommendation: 'Very dangerous, only experienced vessels should be out' },
  { wmoCode: '9', name: 'Phenomenal', upperBound: Infinity, tier: 'extreme', recommendation: 'Extremely dangerous, all vessels should seek shelter' }
] as const satisfies readonly SeaStateRung[];

/** The rung names, derived from the table — the only vocabulary a sea-state `level` can carry. */
export type SeaStateLevel = (typeof SEA_STATE_SCALE)[number]['name'];

/** The level a report carries when it has no wave-height data. Not a severity. */
export const NO_DATA_LEVEL = 'Unknown' as const;
/** The marker for `NO_DATA_LEVEL`. Appears in no severity row of the legend. */
export const NO_DATA_MARKER = '⚪';

/**
 * The severity marker for a level. Found by name in the table, so the names are never
 * copied; an unknown name is a thrown error, never a fallback colour.
 */
export function seaStateMarker(level: SeaStateLevel | typeof NO_DATA_LEVEL): string {
  if (level === NO_DATA_LEVEL) {
    return NO_DATA_MARKER;
  }
  const rung = SEA_STATE_SCALE.find((entry) => entry.name === level);
  if (rung === undefined) {
    throw new Error(`Sea-state level "${level}" is not in SEA_STATE_SCALE`);
  }
  return SEA_STATE_TIERS[rung.tier].marker;
}

/**
 * The legend: one row per severity tier, generated from the table so the marker, the rung
 * names and the range can never disagree with the header that used them. The ranges are the
 * true union of each tier's rungs; the top row is open-ended.
 */
export function formatSeaStateLegend(): string {
  let output = '';
  let lowerBound = 0;
  for (const tier of Object.keys(SEA_STATE_TIERS) as SeaStateTier[]) {
    const rungs = SEA_STATE_SCALE.filter((entry) => entry.tier === tier);
    const tierLower = lowerBound;
    const tierUpper = rungs[rungs.length - 1].upperBound;
    const range = tierUpper === Infinity ? `≥${tierLower} m` : `${tierLower}–${tierUpper} m`;
    const names = rungs.map((entry) => entry.name).join(' / ');
    output += `${SEA_STATE_TIERS[tier].marker} **${names}** (${range}): ${SEA_STATE_TIERS[tier].blurb}\n`;
    lowerBound = tierUpper;
  }
  output += `\n${NO_DATA_MARKER} marks a report with no wave-height data. `;
  output += `Markers describe the sea state at the point, not a hazard forecast — consult official marine warnings.\n`;
  return output;
}

/**
 * Categorize wave height
 */
export interface WaveHeightCategory {
  description: string;
  level: SeaStateLevel | typeof NO_DATA_LEVEL;
  recommendation: string;
}

export function getWaveHeightCategory(meters: number | undefined): WaveHeightCategory {
  if (meters === undefined || meters === null) {
    return {
      description: 'Unknown',
      level: NO_DATA_LEVEL,
      recommendation: 'No data available'
    };
  }

  // Band on the figure `formatWaveHeight` prints (`toFixed(1)`), so the label can
  // never disagree with the number beside it.
  const shown = displayValue(meters, 1);

  // First rung whose exclusive upper bound the displayed value is under; the top rung's
  // bound is Infinity, so every finite value lands somewhere.
  const rung = SEA_STATE_SCALE.find((entry) => shown < entry.upperBound);
  if (rung === undefined) {
    throw new Error(`No sea-state rung for a displayed wave height of ${shown} m`);
  }
  return {
    description: rung.name,
    level: rung.name,
    recommendation: rung.recommendation
  };
}

/** From this printed swell period (seconds) the text says that the swell comes from distant systems (project limit). */
const DISTANT_SWELL_MIN_PERIOD_S = 8;

/**
 * Overall safety assessment based on multiple factors
 */
export interface SafetyAssessment {
  level: SeaStateLevel | typeof NO_DATA_LEVEL;
  description: string;
  recommendation: string;
}

export function getSafetyAssessment(
  totalWaveHeight: number | undefined,
  windWaveHeight: number | undefined,
  swellHeight: number | undefined,
  wavePeriod: number | undefined,
  swellPeriod?: number
): SafetyAssessment {
  if (totalWaveHeight === undefined || totalWaveHeight === null) {
    return {
      level: NO_DATA_LEVEL,
      description: 'Marine conditions data not available',
      recommendation: 'Consult local marine forecast'
    };
  }

  const waveCategory = getWaveHeightCategory(totalWaveHeight);

  // Band on the figures `formatWaveHeight` and `formatWavePeriod` print (both
  // `toFixed(1)`), so the clause can never disagree with the numbers beside it.
  const shownHeight = displayValue(totalWaveHeight, 1);
  const shownPeriod = wavePeriod === undefined ? undefined : displayValue(wavePeriod, 1);

  // Adjust based on wave period (short period = choppy/uncomfortable)
  let adjustedDescription = waveCategory.description;
  if (shownPeriod !== undefined && shownPeriod < 6 && shownHeight > 1.0) {
    adjustedDescription += ' and choppy (short period)';
  } else if (shownPeriod !== undefined && shownPeriod > 12 && shownHeight > 2.0) {
    adjustedDescription += ' with long-period swell (powerful)';
  }

  // Add context about wind vs swell
  let context = '';
  // Two heights that both print as 0.0 have nothing to compare.
  const hasShownPart = [windWaveHeight, swellHeight].some(part => part !== undefined && displayValue(part, 1) > 0);
  if (windWaveHeight !== undefined && swellHeight !== undefined && hasShownPart) {
    if (windWaveHeight > swellHeight * 1.5) {
      context = ' Conditions dominated by local wind waves.';
    } else if (swellHeight > windWaveHeight * 1.5) {
      // A short period is young swell from near by, or no swell at all, as on a lake or a river. An unknown one proves nothing.
      const isDistant = swellPeriod !== undefined && displayValue(swellPeriod, 1) >= DISTANT_SWELL_MIN_PERIOD_S;
      context = ` Conditions dominated by swell${isDistant ? ' from distant systems' : ''}.`;
    } else {
      context = ' Mixed wind and swell conditions.';
    }
  }

  return {
    level: waveCategory.level,
    description: adjustedDescription + '.' + context,
    recommendation: waveCategory.recommendation
  };
}

/** What the safety line leaves out. Printed after its text whenever there is a wave height. */
const SAFETY_LINE_SCOPE = 'Judged on wave height only, not on wind, currents, rip currents or storms.';

/**
 * The shared sea-state block: both marine render paths (NOAA gridpoint and Open-Meteo) obtain
 * their sea-state block from this function; neither formats the header, the sea-state line or
 * the safety line itself. The header line is byte-compatible with the pre-existing Open-Meteo
 * render site (`## ${marker} Current Conditions: ${level}`), which
 * tests/unit/marine-sea-state-taxonomy.test.ts contract 6 parses directly — do not reformat it.
 * With a wave height, on every rung, the safety line ends with `SAFETY_LINE_SCOPE`, on the same
 * line. With none, nothing was judged, so the line stands without it.
 */
export function formatSeaStateBlock(safety: SafetyAssessment): string {
  const safetyText =
    safety.level === NO_DATA_LEVEL ? safety.recommendation : `${safety.recommendation}. ${SAFETY_LINE_SCOPE}`;
  return (
    `## ${seaStateMarker(safety.level)} Current Conditions: ${safety.level}\n\n` +
    `**Sea state:** ${safety.description}\n` +
    `**Safety:** ${safetyText}\n\n`
  );
}

/**
 * The no-marine-cell note: shown when a location resolves to a point the marine model has no
 * cell for (most often a place name resolving to a land centroid). Takes a plain flag, not a
 * `ResolvedLocation` — this module must not import from `locationResolver.ts`, which pulls in
 * `LocationStore`, `GeocodingService`, `Cache` and `NominatimService`. Must never contain
 * `NO_DATA_MARKER`: tests/unit/marine-sea-state-taxonomy.test.ts counts that marker and expects
 * exactly two occurrences in a no-data report.
 *
 * The note deliberately does **not** restate the resolved place name or its coordinates. Both
 * already render above it — `formatLocationLine` prepends `**Location:** <name> (lat, lon)` for
 * every name-based resolution (`locationResolver.ts:47`), and the report's own `**Location:**`
 * line carries the coordinates on every path. `fromPlaceName` therefore carries provenance
 * only: the long variant explains the *mechanism* that produced an inland point without
 * repeating data the reader has already been shown four lines earlier.
 */
export function formatNoMarineCellNote(opts: { fromPlaceName: boolean }): string {
  if (opts.fromPlaceName) {
    return (
      `*No marine-model cell here — a place name resolves to a land centroid, and the marine model ` +
      `covers ocean and large-lake water cells only. For coastal conditions, pass ` +
      `\`latitude\`/\`longitude\` for a point just offshore.*\n\n*Smaller lakes are not in the model.*\n\n`
    );
  }
  return (
    `*No marine-model cell here — the marine model covers ocean and large-lake water cells only. ` +
    `For coastal conditions, try a point just offshore.*\n\n*Smaller lakes are not in the model.*\n\n`
  );
}

