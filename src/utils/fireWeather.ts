/**
 * Fire weather utility functions for interpreting fire danger indices
 */

import { valueAt } from './gridpointSeries.js';
import { getDateComponents } from './normals.js';
import type { GridpointDataSeries } from '../types/noaa.js';

/**
 * Haines Index category information
 * The Haines Index measures atmospheric stability and dryness that affect fire growth potential
 * Scale: 2-6 (Low, Moderate, High fire growth potential)
 */
export interface HainesCategory {
  level: string;
  description: string;
  fireGrowthPotential: string;
  color: string;
}

/**
 * Get Haines Index category
 * Haines Index: 2-6 scale measuring atmospheric contribution to fire growth
 * - Low elevation (< 3,000 ft): 2-3 = Low, 4 = Moderate, 5-6 = High
 * - Mid elevation (3,000-10,000 ft): Same scale
 * - High elevation (> 10,000 ft): Same scale
 *
 * The ladder is contiguous (`<= 3` / `<= 4` / `<= 5` / else) so a non-integer
 * value bands into the rung it falls within rather than falling through to
 * the top rung.
 */
export function getHainesCategory(hainesValue: number): HainesCategory {
  if (hainesValue <= 3) {
    return {
      level: 'Low',
      description: 'Low fire growth potential',
      fireGrowthPotential: 'Very low likelihood of large plume-dominated fire growth. Fires should remain relatively easy to control.',
      color: 'Green'
    };
  } else if (hainesValue <= 4) {
    return {
      level: 'Moderate',
      description: 'Moderate fire growth potential',
      fireGrowthPotential: 'Moderate likelihood of plume-dominated fire growth. Fires may develop rapidly and become difficult to control.',
      color: 'Yellow'
    };
  } else if (hainesValue <= 5) {
    return {
      level: 'High',
      description: 'High fire growth potential',
      fireGrowthPotential: 'High likelihood of plume-dominated fire growth. Fires may exhibit extreme behavior and become very difficult to control.',
      color: 'Orange'
    };
  } else {
    return {
      level: 'Very High',
      description: 'Very high fire growth potential',
      fireGrowthPotential: 'Very high likelihood of extreme fire behavior. Fires will likely exhibit blow-up characteristics and be extremely difficult to control.',
      color: 'Red'
    };
  }
}

/**
 * Get grassland fire danger category
 * Scale: 1-4 (Low, Moderate, High, Very High)
 *
 * The ladder is contiguous (`<= 1` / `<= 2` / `<= 3` / else) so a non-integer
 * value bands into the rung it falls within rather than falling through to
 * the top rung.
 */
export function getGrasslandFireDangerCategory(value: number): {
  level: string;
  description: string;
  color: string;
} {
  if (value <= 1) {
    return {
      level: 'Low',
      description: 'Low fire danger in grassland/rangeland fuels',
      color: 'Green'
    };
  } else if (value <= 2) {
    return {
      level: 'Moderate',
      description: 'Moderate fire danger in grassland/rangeland fuels',
      color: 'Yellow'
    };
  } else if (value <= 3) {
    return {
      level: 'High',
      description: 'High fire danger in grassland/rangeland fuels',
      color: 'Orange'
    };
  } else {
    return {
      level: 'Very High',
      description: 'Very high fire danger in grassland/rangeland fuels',
      color: 'Red'
    };
  }
}

/**
 * Get red flag threat index category
 * Indicates potential for Red Flag Warning conditions
 */
export function getRedFlagCategory(value: number): {
  level: string;
  description: string;
  color: string;
} {
  if (value < 30) {
    return {
      level: 'Low',
      description: 'Low threat of Red Flag Warning conditions',
      color: 'Green'
    };
  } else if (value < 60) {
    return {
      level: 'Moderate',
      description: 'Moderate threat of Red Flag Warning conditions',
      color: 'Yellow'
    };
  } else if (value < 80) {
    return {
      level: 'High',
      description: 'High threat of Red Flag Warning conditions',
      color: 'Orange'
    };
  } else {
    return {
      level: 'Very High',
      description: 'Very high threat - Red Flag Warning likely',
      color: 'Red'
    };
  }
}

/**
 * Get the current fire weather value from a gridpoint data series: the value
 * of the interval that contains `nowMs`, or null when no interval does.
 *
 * The first entry of a series is the start of the forecast period, hours
 * before the present, so it is never taken as current.
 */
export function getCurrentFireWeatherValue(
  dataSeries: GridpointDataSeries | undefined,
  nowMs: number
): number | null {
  return valueAt(dataSeries, nowMs);
}

/**
 * Format mixing height value
 * Mixing height indicates how high smoke and pollutants can rise
 * Higher is generally better for smoke dispersion
 */
export function formatMixingHeight(heightFt: number | null): string {
  if (heightFt === null) {
    return 'N/A';
  }

  // Band on the number printed, so the two can never disagree (G69).
  const shown = Math.round(heightFt);
  if (shown < 1000) {
    return `${shown} ft (very poor dispersion)`;
  } else if (shown < 3000) {
    return `${shown} ft (poor dispersion)`;
  } else if (shown < 6000) {
    return `${shown} ft (moderate dispersion)`;
  } else {
    return `${shown} ft (good dispersion)`;
  }
}

/**
 * Interpret transport wind speed for fire behavior
 * Transport winds carry smoke and can influence fire spread
 */
export function interpretTransportWind(speedMph: number | null): string {
  if (speedMph === null) {
    return 'N/A';
  }

  // Band on the number printed, so the two can never disagree (G69).
  const shown = Math.round(speedMph);
  if (shown < 5) {
    return `${shown} mph (light - poor smoke transport)`;
  } else if (shown < 15) {
    return `${shown} mph (moderate smoke transport)`;
  } else if (shown < 25) {
    return `${shown} mph (good smoke transport)`;
  } else {
    return `${shown} mph (strong - rapid fire spread potential)`;
  }
}

/**
 * Fire weather context information for when indices aren't available
 */
export interface FireWeatherContext {
  hasIndices: boolean;
  reason: string;
  seasonalRisk: 'Low' | 'Moderate' | 'Elevated' | 'High';
  explanatoryText: string;
}

/**
 * Determine fire weather context and why indices may not be available
 * Provides user-friendly explanations for missing fire weather data
 */
export function getFireWeatherContext(
  latitude: number,
  longitude: number,
  timestamp: string,
  timeZone: string,
  hainesValue: number | null,
  grasslandValue: number | null,
  redFlagValue: number | null,
  humidity?: number | null
): FireWeatherContext {
  const hasIndices = hainesValue !== null || grasslandValue !== null || redFlagValue !== null;

  // The location's calendar month (1-12), never the server's. NaN (unparseable
  // timestamp) fails both season tests and lands in the shoulder-season branch.
  const month = getDateComponents(timestamp, timeZone)?.month ?? NaN;

  // Determine geographic region
  const isWestern = longitude < -100; // Western US (higher fire risk regions)
  const isSouthwest = latitude < 40 && longitude < -100; // Southwest US
  const isCalifornia = latitude > 32 && latitude < 42 && longitude > -124 && longitude < -114;
  const isSouthern = latitude < 35; // Southern states

  // Determine seasonal fire risk
  let seasonalRisk: 'Low' | 'Moderate' | 'Elevated' | 'High' = 'Low';
  let reason = '';
  let explanatoryText = '';

  if (hasIndices) {
    // Indices are present - fire conditions warrant monitoring
    seasonalRisk = 'Elevated';
    reason = 'Fire conditions warrant monitoring';
    explanatoryText = 'Current atmospheric conditions support potential fire weather concerns.';
  } else {
    // Indices not present - determine why

    // Check if it's winter (low fire season everywhere)
    if (month >= 11 || month <= 3) {
      seasonalRisk = 'Low';
      reason = 'Winter/low fire season';

      if (isCalifornia) {
        // California can have winter fires (Santa Ana season)
        explanatoryText = 'Out of peak fire season. Fire danger indices are calculated during elevated risk periods (typically spring-fall, or during Santa Ana wind events).';
      } else if (isSouthern) {
        explanatoryText = 'Winter season with minimal fire risk. Fire danger indices are calculated during dry periods with elevated fire potential.';
      } else {
        explanatoryText = 'Winter season with minimal fire risk due to cold temperatures, snow cover, or high humidity. Fire danger indices are calculated during dry, warm periods with elevated fire potential.';
      }
    } else if (month >= 4 && month <= 10) {
      // Fire season months - but indices still not present
      if (humidity !== null && humidity !== undefined && humidity > 70) {
        seasonalRisk = 'Low';
        reason = 'High humidity/recent precipitation';
        explanatoryText = 'Current conditions (high humidity, recent precipitation) do not support significant fire weather threats. Fire danger indices are calculated when atmospheric conditions favor fire growth.';
      } else if (isWestern || isSouthwest || isCalifornia) {
        // Western US during fire season - indices should typically be present
        seasonalRisk = 'Moderate';
        reason = 'Favorable conditions';
        explanatoryText = 'Current conditions do not meet thresholds for fire weather concerns. Fire danger indices are calculated during periods of low humidity, high temperatures, and strong winds.';
      } else {
        // Eastern US during summer
        seasonalRisk = 'Low';
        reason = 'Regional/seasonal factors';
        explanatoryText = 'Low regional fire risk. Fire danger indices are primarily calculated for western states and during periods of drought or extreme fire weather conditions.';
      }
    } else {
      // Shoulder season (early spring/late fall)
      seasonalRisk = 'Low';
      reason = 'Seasonal conditions';
      explanatoryText = 'Current seasonal conditions do not support significant fire weather threats. Fire danger indices are calculated during periods of elevated fire risk.';
    }
  }

  return {
    hasIndices,
    reason,
    seasonalRisk,
    explanatoryText
  };
}

/**
 * Calculate the Fosberg Fire Weather Index (FFWI) from surface observations.
 *
 * Reference: Fosberg, M.A. (1978), "Weather in wildland fire management: the
 * fire weather index," as implemented in NWS/WFAS (Wildland Fire Assessment
 * System) documentation. This is the standard surface-inputs formulation:
 *
 * 1. Equilibrium moisture content (EMC, `m`) from relative humidity and
 *    temperature, via a three-branch piecewise fit:
 *    - RH < 10:        m = 0.03229 + 0.281073*RH - 0.000578*RH*T
 *    - 10 <= RH <= 50:  m = 2.22749 + 0.160107*RH - 0.014784*T
 *    - RH > 50:        m = 21.0606 + 0.005565*RH^2 - 0.00035*RH*T - 0.483199*RH
 * 2. Moisture damping coefficient:
 *    eta = 1 - 2*(m/30) + 1.5*(m/30)^2 - 0.5*(m/30)^3, clamped to >= 0.
 * 3. FFWI = eta * sqrt(1 + U^2) / 0.3002, clamped to the published 0-100
 *    range (U is sustained wind speed in mph).
 *
 * This is a pure math transcription with no input range validation — the
 * caller is expected to pass sane meteorological values. Any non-finite
 * input (NaN or +/-Infinity, in tempF, rhPercent, or windMph) returns `NaN`;
 * callers must check `Number.isFinite()` on the result before rendering it
 * and fall back to an "unavailable" message rather than surfacing NaN.
 *
 * @param tempF Temperature in degrees Fahrenheit
 * @param rhPercent Relative humidity as a percentage (0-100 in normal use)
 * @param windMph Sustained wind speed in miles per hour
 * @returns FFWI on a 0-100 scale, or NaN if any input is non-finite
 */
export function calculateFosbergIndex(tempF: number, rhPercent: number, windMph: number): number {
  if (!Number.isFinite(tempF) || !Number.isFinite(rhPercent) || !Number.isFinite(windMph)) {
    return NaN;
  }

  let moistureContent: number;
  if (rhPercent < 10) {
    moistureContent = 0.03229 + 0.281073 * rhPercent - 0.000578 * rhPercent * tempF;
  } else if (rhPercent <= 50) {
    moistureContent = 2.22749 + 0.160107 * rhPercent - 0.014784 * tempF;
  } else {
    moistureContent =
      21.0606 +
      0.005565 * rhPercent * rhPercent -
      0.00035 * rhPercent * tempF -
      0.483199 * rhPercent;
  }

  const x = moistureContent / 30;
  let eta = 1 - 2 * x + 1.5 * x * x - 0.5 * x * x * x;
  if (eta < 0) {
    eta = 0;
  }

  let ffwi = (eta * Math.sqrt(1 + windMph * windMph)) / 0.3002;
  if (ffwi < 0) {
    ffwi = 0;
  } else if (ffwi > 100) {
    ffwi = 100;
  }

  return ffwi;
}

/**
 * Get Fosberg Fire Weather Index (FFWI) category.
 *
 * Band boundaries (`< 25` Low, `25-39` Moderate, `40-49` High, `>= 50`
 * Extreme) are a **project heuristic**, not an agency-published scale —
 * published FFWI usage generally treats values >= 50 as significant fire
 * weather, but there is no single universally standardized banding below
 * that threshold. Disclose this derivation to users alongside the number.
 */
export function getFosbergCategory(ffwi: number): {
  level: string;
  description: string;
  color: string;
} {
  if (ffwi < 25) {
    return {
      level: 'Low',
      description: 'Low potential for rapid fire spread in fine fuels',
      color: 'Green'
    };
  } else if (ffwi < 40) {
    return {
      level: 'Moderate',
      description: 'Moderate potential for rapid fire spread in fine fuels',
      color: 'Yellow'
    };
  } else if (ffwi < 50) {
    return {
      level: 'High',
      description: 'High potential for rapid fire spread in fine fuels',
      color: 'Orange'
    };
  } else {
    return {
      level: 'Extreme',
      description: 'Extreme potential for rapid fire spread in fine fuels',
      color: 'Red'
    };
  }
}

/**
 * Describe vapour-pressure deficit (VPD) drying power for a fire-weather
 * dryness-context line.
 *
 * Bands (`< 1` low, `1-2` moderate, `2-3` high, `> 3` extreme kPa) are a
 * **project heuristic** for narrating drying power, not an agency scale.
 */
export function describeVpd(kPa: number): string {
  if (kPa < 1) {
    return 'low drying power';
  } else if (kPa < 2) {
    return 'moderate drying power';
  } else if (kPa < 3) {
    return 'high drying power';
  } else {
    return 'extreme drying power';
  }
}

/**
 * Describe topsoil (0-1 cm) volumetric moisture content for a fire-weather
 * dryness-context line.
 *
 * Bands (`< 0.1` very dry, `0.1-0.2` dry, `0.2-0.3` moist, `> 0.3` wet
 * m^3/m^3) are a **project heuristic**, not an agency scale.
 */
export function describeTopsoilMoisture(m3m3: number): string {
  if (m3m3 < 0.1) {
    return 'very dry';
  } else if (m3m3 < 0.2) {
    return 'dry';
  } else if (m3m3 < 0.3) {
    return 'moist';
  } else {
    return 'wet';
  }
}

/**
 * The line text that replaces the topsoil moisture band over a water grid cell.
 */
export const TOPSOIL_WATER_CELL_TEXT = "not shown: the model's grid cell at this point is water or ice.";

/**
 * True when the model's grid cell is water or ice: both of the top two soil
 * layers are exactly 0. Open-Meteo's water-cell signal (measured 2026-12-08:
 * every water cell is 0 in every layer, the driest land is 0.01). Raw values,
 * not display values: 0.004 displays as 0.00 and is land. A missing, null or
 * non-finite layer is not water, so the old line renders (fail open).
 */
export function isWaterCellSoil(
  top: number | null | undefined,
  second: number | null | undefined
): boolean {
  if (top == null || second == null) {
    return false;
  }
  if (!Number.isFinite(top) || !Number.isFinite(second)) {
    return false;
  }
  return top === 0 && second === 0;
}
