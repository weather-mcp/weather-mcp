/**
 * The words of an airport report (METAR) in the caller's units: present weather and wind. Pure, zero I/O. Used by the
 * answer of `source: "metar"` and by the airport section below a model answer, so one report reads the same in both.
 */

import type { UnitPreferences } from '../config/units.js';
import type { MetarObservation } from '../types/aviationWeather.js';
import { parseWindDirection } from './metarStation.js';
import { convertWindFromMps, windSpeedLabel, withLabel } from './unitFormat.js';
import { windDirectionFromDegrees } from './units.js';

/** METAR reports wind in knots; every project converter takes m/s. */
const KNOTS_TO_MPS = 0.514444;

/**
 * Present-weather abbreviations from the `wxString` field. Only the codes
 * that actually appear with any frequency are decoded; anything else falls
 * through as the raw token, which is still meaningful to a pilot and honest
 * to everyone else.
 */
const METAR_WEATHER_CODES: Record<string, string> = {
  BR: 'mist', FG: 'fog', FU: 'smoke', HZ: 'haze', DU: 'dust', SA: 'sand',
  VA: 'volcanic ash', PY: 'spray', PO: 'dust whirls', SQ: 'squalls',
  FC: 'funnel cloud', SS: 'sandstorm', DS: 'duststorm',
  DZ: 'drizzle', RA: 'rain', SN: 'snow', SG: 'snow grains', IC: 'ice crystals',
  PL: 'ice pellets', GR: 'hail', GS: 'small hail', UP: 'unknown precipitation',
  TS: 'thunderstorm', SH: 'showers', FZ: 'freezing', BL: 'blowing',
  DR: 'drifting', MI: 'shallow', BC: 'patches', PR: 'partial'
};

/**
 * Decode a `wxString` such as `-RA BR` or `+TSRA` into readable text.
 * Intensity prefixes and the `VC` (vicinity) qualifier are handled; the
 * two-letter codes are then decoded in order and joined.
 */
export function describeMetarWeather(wxString: string): string {
  const groups = wxString.trim().split(/\s+/).filter(Boolean);

  const described = groups.map(group => {
    // No sign is an intensity before `FC`: `+FC` is the code for a tornado or a waterspout, and
    // no code means a light funnel cloud.
    const funnelFirst = /^[+-](?:VC)?FC/.test(group);
    const tornado = funnelFirst && group.startsWith('+');

    let rest = group;
    const qualifiers: string[] = [];

    if (rest.startsWith('-')) {
      if (!funnelFirst) qualifiers.push('light');
      rest = rest.slice(1);
    } else if (rest.startsWith('+')) {
      if (!funnelFirst) qualifiers.push('heavy');
      rest = rest.slice(1);
    }
    if (rest.startsWith('VC')) {
      qualifiers.push('in the vicinity');
      rest = rest.slice(2);
    }

    const parts: string[] = [];
    for (let i = 0; i + 1 < rest.length + 1; i += 2) {
      const code = rest.slice(i, i + 2);
      if (code.length < 2) break;
      parts.push(METAR_WEATHER_CODES[code] ?? code);
    }
    if (tornado) {
      parts.splice(0, 1, parts.length > 1 ? 'tornado or waterspout with' : 'tornado or waterspout');
    }

    if (parts.length === 0) return group;

    // "in the vicinity" reads as a suffix; intensity reads as a prefix.
    const vicinity = qualifiers.includes('in the vicinity');
    const intensity = qualifiers.filter(q => q !== 'in the vicinity');
    const body = [...intensity, ...parts].join(' ');
    return vicinity ? `${body} in the vicinity` : body;
  });

  const joined = described.join(', ');
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

/**
 * Direction 0 with speed 0 is the code of a report for calm (`00000KT`); north is 360. A light wind that rounds to 0
 * keeps its direction, and a report with a gust is shown as it came.
 */
export function isCalmReport(direction: unknown, speed: number, gust: number | null | undefined): boolean {
  return direction === 0 && speed === 0 && !(gust != null && gust > 0);
}

/** A speed in knots, as it prints in the caller's unit. */
export function metarSpeedText(knots: number, prefs: UnitPreferences): string {
  // Knots natively, so kt -> m/s -> the caller's unit.
  return withLabel(convertWindFromMps(knots * KNOTS_TO_MPS, prefs), windSpeedLabel(prefs), 0);
}

/** The wind of a report, or `undefined` when it gives no speed. A wind of no direction gets no compass point. */
export function metarWindText(
  obs: Pick<MetarObservation, 'wdir' | 'wspd' | 'wgst'>,
  prefs: UnitPreferences
): string | undefined {
  if (obs.wspd == null || !Number.isFinite(obs.wspd)) return undefined;
  const direction = parseWindDirection(obs.wdir);
  const speed = metarSpeedText(obs.wspd, prefs);

  let wind: string;
  if (isCalmReport(direction, obs.wspd, obs.wgst)) {
    wind = 'calm';
  } else if (direction === 'variable') {
    wind = `Variable at ${speed}`;
  } else if (direction !== undefined) {
    wind = `${windDirectionFromDegrees(direction)} (${Math.round(direction)}°) at ${speed}`;
  } else {
    wind = speed;
  }
  if (obs.wgst != null && Number.isFinite(obs.wgst)) wind += `, gusting to ${metarSpeedText(obs.wgst, prefs)}`;
  return wind;
}
