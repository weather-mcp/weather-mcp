/**
 * Handler for get_space_weather: geomagnetic activity now, the SWPC watches and warnings in
 * effect, the Kp outlook (the rest of today, then the complete later days) and the OVATION
 * aurora probability at a point (NOAA SWPC).
 *
 * Four inputs, fetched independently and started together, feed four sections:
 * - Geomagnetic Activity Now: the Kp file and the scales file;
 * - SWPC Watches and Warnings: the message log, read for what is in effect now;
 * - 3-Day Kp Outlook: the Kp file and the scales file;
 * - Aurora at <place>: the OVATION grid, plus darkness computed locally.
 *
 * A failed input renders its own "could not be retrieved — not an all-clear" line where it
 * is used, never "quiet", "none in effect" or "no aurora". The result is an error
 * (`isError: true`) only when all four fetches failed; the flag comes from what this render
 * observed, never from the text (G45). A partial answer carries no `isError` key. There is no
 * visibility verdict: the probability is NOAA's, overhead, and cloud cover is not in it.
 */

import type { SwpcService } from '../services/swpc.js';
import type { LocationStore } from '../services/locationStore.js';
import type { GeocodingService } from '../services/geocoding.js';
import { resolveLocationAsync, prependLocationLine, type LocationInput } from '../utils/locationResolver.js';
import { errorTextForCaller } from '../errors/ApiError.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { sunAltitudeDegrees } from '../utils/astronomy.js';
import { singleLineText } from '../utils/upstreamText.js';
import { swpcInEffect, formatWatchesSection, type SwpcInEffect } from '../utils/swpcAlerts.js';
import {
  SPACE_WEATHER_TITLE,
  SPACE_WEATHER_SOURCE_LINE,
  currentKp,
  kpOutlookDays,
  restOfTodayKp,
  formatGeomagneticSection,
  formatOutlookSection,
  formatAuroraSection,
  type KpRow,
  type OutlookDay,
  type Part
} from '../utils/spaceWeather.js';

export type SpaceWeatherSource = Pick<SwpcService, 'getAuroraGrid' | 'getKpRows' | 'getScales' | 'getAlerts'>;

export interface SpaceWeatherResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: true;
}

type InputName = 'aurora' | 'kp' | 'scales' | 'alerts';

/**
 * One input's outcome as a `Part`. A failure is read through `errorTextForCaller`, so a
 * remote caller never sees a runtime error's text, and is warned once here only when the
 * service has not already logged it. The warn carries no coordinate, place or message.
 */
function toPart<T>(outcome: PromiseSettledResult<T>, input: InputName): Part<T> {
  if (outcome.status === 'fulfilled') {
    return { ok: true, value: outcome.value };
  }
  const error: unknown = outcome.reason;
  if (!wasLogged(error)) {
    logger.warn('SWPC section unavailable', {
      service: 'SWPC',
      section: input,
      errorClass: error instanceof Error ? error.name : typeof error
    });
  }
  return { ok: false, reason: errorTextForCaller(error) };
}

function mapPart<T, U>(part: Part<T>, fn: (value: T) => U): Part<U> {
  return part.ok ? { ok: true, value: fn(part.value) } : part;
}

export async function handleGetSpaceWeather(
  args: unknown,
  swpc: SpaceWeatherSource,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  fixedNowMs?: number
): Promise<SpaceWeatherResult> {
  const nowMs = fixedNowMs ?? Date.now();
  const resolved = await resolveLocationAsync((args ?? {}) as LocationInput, locationStore, geocodingService);
  const { latitude, longitude } = resolved;

  // All four start before any is awaited; each settles on its own.
  const [gridOutcome, kpOutcome, scalesOutcome, alertsOutcome] = await Promise.allSettled([
    swpc.getAuroraGrid(),
    swpc.getKpRows(),
    swpc.getScales(),
    swpc.getAlerts()
  ]);

  // The age of the grid is judged after the last wait, because it can pass its limit while the requests run (G385).
  // The other sections keep the time of the call, so that a wait takes nothing out of them.
  const settledMs = fixedNowMs ?? Date.now();

  const grid = toPart(gridOutcome, 'aurora');
  const kpRows = toPart(kpOutcome, 'kp');
  const scales = toPart(scalesOutcome, 'scales');
  const alerts = toPart(alertsOutcome, 'alerts');

  const kpNow: Part<KpRow | undefined> = mapPart(kpRows, (rows) => currentKp(rows, nowMs));
  const outlook: Part<OutlookDay[]> = mapPart(kpRows, (rows) => kpOutlookDays(rows, nowMs));
  // The same rows and clock as `kpNow`, so the two lines meet with no gap and no overlap.
  const restOfToday = kpRows.ok ? restOfTodayKp(kpRows.value, nowMs) : undefined;
  // What is in effect is computed from the whole cached log on every call, at this call's clock.
  const watches: Part<SwpcInEffect> = mapPart(alerts, (log) => swpcInEffect(log, nowMs));

  // The name is upstream text (geocoder or saved file) in a heading: one line only (G203). A name
  // with nothing left after cleaning falls back to the coordinates, as an absent one does.
  const placeLabel = singleLineText(resolved.location_name) ?? `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`;
  // Local computation; a failure drops the darkness line rather than the answer.
  let sunAltitudeDeg: number | undefined;
  try {
    sunAltitudeDeg = sunAltitudeDegrees(latitude, longitude, new Date(nowMs));
  } catch {
    sunAltitudeDeg = undefined;
  }

  const text = [
    SPACE_WEATHER_TITLE,
    formatGeomagneticSection(kpNow, scales, nowMs),
    formatWatchesSection(watches),
    formatOutlookSection(outlook, scales, restOfToday),
    formatAuroraSection({ placeLabel, latitude, longitude, grid, sunAltitudeDeg, nowMs: settledMs }),
    SPACE_WEATHER_SOURCE_LINE
  ].join('\n\n');

  const result: SpaceWeatherResult = { content: [{ type: 'text', text }] };
  if (!grid.ok && !kpRows.ok && !scales.ok && !alerts.ok) {
    result.isError = true;
  }
  return prependLocationLine(result, resolved);
}
