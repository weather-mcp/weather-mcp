/**
 * Handler for get_lightning_activity tool
 * Provides real-time lightning strike monitoring and safety assessment
 */

import {
  LightningActivityParams,
  LightningActivityResponse,
  LightningMonitoringCoverage,
  LightningStrike,
  LightningStatistics,
  LightningSafetyAssessment,
  LightningSafetyLevel
} from '../types/lightning.js';
import { blitzortungService } from '../services/blitzortung.js';
import type { ClockSample, CoverageStartBound } from '../services/blitzortung.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import { resolveLocationAsync, prependLocationLine } from '../utils/locationResolver.js';
import { validateLatitude, validateLongitude, validateDetail, DetailLevel } from '../utils/validation.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { parseEnvBoolean } from '../utils/envBoolean.js';
import { displayValue } from '../utils/displayBanding.js';
import { STRIKE_BUFFER_MAX_STRIKES } from '../utils/strikeBuffer.js';
import { ValidationError } from '../errors/ApiError.js';

interface LightningActivityArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  radius?: number;
  timeWindow?: number;
  detail?: 'summary' | 'standard' | 'full';
}

/**
 * Tool entry point: resolve the location (coordinates, saved name, or geocoded
 * city), fetch lightning activity, and format it with a resolved-location header.
 */
export async function handleGetLightningActivity(
  args: unknown,
  locationStore: LocationStore,
  geocodingService: GeocodingService
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const typedArgs = (args ?? {}) as LightningActivityArgs;
  const resolved = await resolveLocationAsync(typedArgs, locationStore, geocodingService);

  // Output verbosity: 'full' lifts the listed-strike cap to 25 (not unbounded).
  // Statistics are computed over ALL strikes at every level — unaffected.
  const detail = validateDetail(typedArgs.detail);

  const result = await getLightningActivity({
    latitude: resolved.latitude,
    longitude: resolved.longitude,
    radius: typedArgs.radius,
    timeWindow: typedArgs.timeWindow
  });

  const formatted = formatLightningActivityResponse(result, detail);

  return prependLocationLine({
    content: [
      {
        type: 'text',
        text: formatted
      }
    ]
  }, resolved);
}

/**
 * Validate lightning activity request parameters
 */
function validateLightningParams(params: LightningActivityParams): void {
  // Validate coordinates
  validateLatitude(params.latitude);
  validateLongitude(params.longitude);

  // Validate radius
  if (params.radius !== undefined) {
    if (typeof params.radius !== 'number' || params.radius < 1 || params.radius > 500) {
      throw new ValidationError(
        'radius must be a number between 1 and 500 km',
        'radius',
        params.radius
      );
    }
  }

  // Validate time window
  if (params.timeWindow !== undefined) {
    if (typeof params.timeWindow !== 'number' || params.timeWindow < 5 || params.timeWindow > 120) {
      throw new ValidationError(
        'timeWindow must be a number between 5 and 120 minutes',
        'timeWindow',
        params.timeWindow
      );
    }
  }
}

/** Printed in place of both strike-type counts when no strike carries a strength (design D2). */
const STRIKE_TYPE_NOT_PUBLISHED =
  '**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)';

/** Discloses the strike-type split as this server's heuristic wherever the counts print. */
const STRIKE_TYPE_HEURISTIC_NOTE =
  '*Cloud-to-ground here means a peak current above 20 kA. That split is this server\'s estimate, ' +
  'not a classification Blitzortung publishes.*';

/** The decimals a peak current prints with, and is compared with. */
const AMPLITUDE_DECIMALS = 1;

/**
 * Calculate lightning activity statistics
 */
function calculateStatistics(strikes: LightningStrike[], radiusKm: number, timeWindowMinutes: number): LightningStatistics {
  if (strikes.length === 0) {
    return {
      totalStrikes: 0,
      cloudToGroundStrikes: 0,
      intraCloudStrikes: 0,
      averageDistance: 0,
      nearestDistance: 0,
      strikesPerMinute: 0,
      densityPerSqKm: 0
    };
  }

  // Strike type is this server's heuristic, not a classification the feed publishes: a strike with
  // a peak current above 20 kA counts as cloud-to-ground. It is computed only over the strikes that
  // carry a strength (a sent 0 is a reading, G56); when none does, the type is unknown (null), never 0.
  // The printed number decides, so a strike shown as 20.0 kA is always in-cloud.
  const withStrength = strikes.filter((s): s is LightningStrike & { amplitude: number } => s.amplitude != null);
  const cloudToGround = withStrength.length > 0
    ? withStrength.filter(s => Math.abs(displayValue(s.amplitude, AMPLITUDE_DECIMALS)) > 20).length
    : null;
  const intraCloud = cloudToGround === null ? null : withStrength.length - cloudToGround;

  // Mean over the strikes that actually carry a distance. `s.distance || 0` added 0 for a
  // distance-less strike while still counting it in the divisor, dragging the mean toward
  // zero (issue #83). A strike whose distance is unknown contributes nothing to either side.
  const located = strikes.filter((s): s is LightningStrike & { distance: number } => s.distance != null);
  const averageDistance = located.length > 0
    ? located.reduce((sum, s) => sum + s.distance, 0) / located.length
    : null;

  // Nearest distance. `??`, never `||`, for the same reason as assessSafety: a strike at exactly
  // 0 km is falsy, and `|| 0` also turns an *absent* distance into a printed `0.0 km` — the
  // opposite lie. Unknown is null, not zero (issue #83).
  const nearestDistance = strikes[0]?.distance ?? null;

  // Strikes per minute
  const strikesPerMinute = strikes.length / timeWindowMinutes;

  // Density per square km (area of search circle)
  const searchArea = Math.PI * radiusKm * radiusKm;
  const densityPerSqKm = strikes.length / searchArea;

  return {
    totalStrikes: strikes.length,
    cloudToGroundStrikes: cloudToGround,
    intraCloudStrikes: intraCloud,
    classifiedStrikes: withStrength.length,
    averageDistance,
    nearestDistance,
    strikesPerMinute,
    densityPerSqKm
  };
}

/** Under this many watched minutes a rate per minute would be a guess from less than one. */
const MIN_RATE_MINUTES = 1;

/**
 * The strikes per minute of the last `windowMinutes`. Over the whole window the rate is too low when only a part of
 * it was watched, so then the strikes of the watched part are counted over its minutes. `watched` is false where that
 * says less: before one minute, with no known start, and after a gap with more strikes before it than after. The rate
 * of the whole window is then a lower limit. So the result is never below that rate.
 */
function strikeRate(
  strikes: LightningStrike[],
  windowMinutes: number,
  watchedSince: Date | null,
  nowMs: number
): { perMinute: number; minutes: number; watched: boolean } {
  const whole = strikes.length / windowMinutes;
  const minutes = watchedSince === null ? 0 : Math.max(0, Math.min(windowMinutes, (nowMs - watchedSince.getTime()) / (1000 * 60)));
  if (watchedSince === null || minutes < MIN_RATE_MINUTES) return { perMinute: whole, minutes, watched: false };
  if (minutes >= windowMinutes) return { perMinute: whole, minutes, watched: true };
  const perMinute = strikes.filter(s => s.timestamp >= watchedSince).length / minutes;
  return perMinute >= whole ? { perMinute, minutes, watched: true } : { perMinute: whole, minutes, watched: false };
}

/** The rate line. A window that was watched whole needs no word on its minutes. */
function strikeRateLine({ strikes, statistics, timeWindow, coverage, generatedAt }: LightningActivityResponse): string {
  const { perMinute, minutes, watched } = strikeRate(strikes, timeWindow, coverage.monitoringSince, generatedAt.getTime());
  const whole = `${statistics.strikesPerMinute.toFixed(2)} strikes/minute`;
  if (minutes >= timeWindow) return `**Strike Rate:** ${whole}`;
  return watched
    ? `**Strike Rate:** ${perMinute.toFixed(2)} strikes/minute in the ${minutes.toFixed(1)} minutes watched`
    : `**Strike Rate:** at least ${whole} (over all ${timeWindow} minutes, of which ${minutes.toFixed(1)} were watched)`;
}

/** The level looks back at least this far: the usual advice is to wait 30 minutes after the last thunder. */
const SAFETY_LOOKBACK_MINUTES = 30;
/** The edge of ELEVATED, in km as shown. A request with a smaller radius does not shrink the level's circle. */
const SAFETY_EDGE_KM = 50;
/**
 * The least circle that the level reads, also for a radius of exactly 50: every strike that prints
 * as 50.0 km is inside it, and the band is taken from the printed number.
 */
const SAFETY_RADIUS_KM = 50.05;
/**
 * The heading, after `Safety Status: `, when 30 watched minutes brought no recent strike from anywhere.
 * The only place that sets it: the text below it does not depend on the choice.
 */
const NO_RECENT_DATA_HEADING = { icon: '⚪', status: 'UNKNOWN (NO RECENT DATA)' };
/**
 * `safe` is not said before the area was watched this long. 15 minutes is the longest delay of the data
 * that the disclaimer names, so until then a silence can be the delay. It is half of `SAFETY_LOOKBACK_MINUTES`, so
 * an area that was watched for most of any window is not touched. As a limit it is this project's own.
 */
const JUST_STARTED_MINUTES = 15;
/** The heading, after `Safety Status: `, in those first minutes. */
const JUST_STARTED_HEADING = { icon: '⚪', status: 'UNKNOWN (JUST STARTED WATCHING)' };

/** Why coverage restarted: the server saw the two clocks move apart. */
const CLOCK_GAP_REASON =
  'the computer that runs this server slept, or its clock was changed. Strikes of that time may be missing';

/**
 * An active storm: a strike in the last 10 minutes, or a high strike rate. It runs on the level's
 * strikes and again on the caller's, so both runs take one moment, `nowMs`, and never the clock.
 */
function isActive(strikes: LightningStrike[], strikesPerMinute: number, nowMs: number): boolean {
  return strikesPerMinute > 0.5 || strikes.some(s => (nowMs - s.timestamp.getTime()) / (1000 * 60) <= 10);
}

/**
 * Assess safety level based on lightning activity. `strikes` are those of the level's own circle
 * and look-back, which can be wider than the caller's.
 */
function assessSafety(strikes: LightningStrike[], strikesPerMinute: number, nowMs: number): LightningSafetyAssessment {
  const nearestStrike = strikes[0] || null;
  // `??`, never `||`: a strike at exactly 0 km is falsy, and `|| null` would send it down the
  // `nearestDistance === null` arm below and render a green SAFE all-clear for a strike overhead.
  const nearestDistance = nearestStrike?.distance ?? null;
  const nearestTime = nearestStrike?.timestamp || null;
  // Band on the number the report actually prints, not the raw measurement: every sentence below
  // renders `.toFixed(1)`, so banding on the raw value lets two reports show the same distance under
  // different verdicts (issue #80). Per the caller contract shared with getFrostbiteRisk/getWbgtCategory.
  const shownDistance = nearestDistance === null ? null : displayValue(nearestDistance, 1);

  const isActiveThunderstorm = isActive(strikes, strikesPerMinute, nowMs);

  let level: LightningSafetyLevel;
  let message: string;
  const recommendations: string[] = [];

  // Safety assessment based on nearest strike distance
  if (shownDistance === null || shownDistance > 50) {
    level = 'safe';
    // `safe` covers two different facts, and they must not share a sentence: no strikes were
    // found at all, or strikes were found and the nearest is beyond the 50 km threshold. The
    // second must state the fact and claim only what the band means — never assert an absence
    // above a report that goes on to list the strikes.
    message = shownDistance === null
      ? 'No significant lightning activity detected in the area.'
      : `Nearest lightning ${shownDistance.toFixed(1)} km away — no immediate lightning threat at this location.`;
    recommendations.push('Continue to monitor weather conditions.');
    recommendations.push('Lightning can strike from distant storms, so stay alert to changing conditions.');
  } else if (shownDistance > 16) {
    level = 'elevated';
    message = `Lightning detected ${shownDistance.toFixed(1)} km away. Thunderstorm in the vicinity.`;
    recommendations.push('Move activities indoors if possible.');
    recommendations.push('Avoid open areas, tall objects, and bodies of water.');
    recommendations.push('If outdoors, seek shelter in a substantial building or hard-topped vehicle.');
    recommendations.push('Monitor conditions closely - storms can move quickly.');
  } else if (shownDistance > 8) {
    level = 'high';
    message = `Lightning strike detected ${shownDistance.toFixed(1)} km away. High risk - seek shelter immediately.`;
    recommendations.push('SEEK SHELTER IMMEDIATELY in a substantial building or hard-topped vehicle.');
    recommendations.push('Do NOT shelter under trees or in open-sided structures.');
    recommendations.push('Stay away from windows, doors, and electrical equipment.');
    recommendations.push('If caught outside, crouch low with feet together and hands on knees.');
    recommendations.push('Wait 30 minutes after the last thunder before resuming outdoor activities.');
  } else {
    level = 'extreme';
    message = `EXTREME DANGER: Lightning strike within ${shownDistance.toFixed(1)} km. You are in immediate danger.`;
    recommendations.push('⚠️ TAKE IMMEDIATE SHELTER - Lightning is striking nearby!');
    recommendations.push('Get inside a substantial building or hard-topped vehicle NOW.');
    recommendations.push('If no shelter available, crouch low immediately with feet together.');
    recommendations.push('Do NOT lie flat - minimize contact with ground.');
    recommendations.push('Stay away from tall objects, water, and metal objects.');
    recommendations.push('Remain in shelter for 30 minutes after the last thunder.');
  }

  // Add activity-specific recommendations
  if (isActiveThunderstorm) {
    if (level === 'safe') {
      recommendations.unshift('Active thunderstorm detected in the region. Conditions may change rapidly.');
    }
    recommendations.push('Thunderstorm is active - expect continued lightning activity.');
  }

  return {
    level,
    message,
    recommendations,
    nearestStrikeDistance: nearestDistance,
    nearestStrikeTime: nearestTime,
    isActiveThunderstorm
  };
}

/** The minutes that the coverage texts count against, with the word for whose minutes they are. */
function coverageSpan(coverage: LightningMonitoringCoverage, timeWindow: number): string {
  return coverage.lookbackMinutes === undefined ? `requested ${timeWindow}` : `last ${coverage.lookbackMinutes}`;
}

/**
 * The line that says where the level looks wider than the request, or null when it does not.
 * When the request leaves out the nearest strike, the line names that strike instead, because
 * nothing below it does. That can also be at a radius of 50 to 50.05 km.
 */
function levelScopeLine(response: LightningActivityResponse): string | null {
  const { searchRadius, timeWindow, coverage } = response;
  const outside = response.safety.nearestOutsideRequest;
  if (outside === undefined) {
    const longer = coverage.lookbackMinutes !== undefined;
    const farther = searchRadius < SAFETY_EDGE_KM;
    if (!longer && !farther) {
      return null;
    }
    const looks = longer
      ? `the last ${coverage.lookbackMinutes} minutes${farther ? ` within ${SAFETY_EDGE_KM} km` : ''}`
      : `everything within ${SAFETY_EDGE_KM} km`;
    const asked = longer && farther ? `${timeWindow} minutes and ${searchRadius} km` : longer ? timeWindow : searchRadius;
    // "The strike count", not "the statistics": the coverage in that block counts the level's minutes
    return `*The safety level looks at ${looks}, not only ${asked}. The strike count and list below keep to your request.*`;
  }
  const limits = [
    ...(outside.outsideWindow ? [`${timeWindow} minutes`] : []),
    ...(outside.outsideRadius ? [`${searchRadius} km`] : [])
  ].join(' and ');
  // Rounded to a tenth, a strike just outside a limit can read as on it or inside it. Then the relation
  // is put in words, so the line never contradicts itself.
  const shownDistance = displayValue(outside.distance, 1);
  const shownMinutes = displayValue(outside.minutesAgo, 1);
  const distance = outside.outsideRadius && shownDistance <= searchRadius
    ? `just beyond ${searchRadius}`
    : shownDistance.toFixed(1);
  const minutes = outside.outsideWindow && shownMinutes <= timeWindow
    ? `just over ${timeWindow}`
    : shownMinutes.toFixed(1);
  return (
    `*The nearest strike, ${distance} km away and ${minutes} minutes ago, is outside the ${limits} you asked for, ` +
    'so the strike count and list below leave it out.*'
  );
}

/**
 * Get lightning activity for a location
 */
export async function getLightningActivity(params: LightningActivityParams): Promise<LightningActivityResponse> {
  // Validate parameters
  validateLightningParams(params);

  const { latitude, longitude, radius = 100, timeWindow = 60 } = params;
  // A short window or a small radius shapes the statistics and the list, never the level: a strike
  // 3 km away and 6 minutes ago is a danger whatever was asked for. A radius of exactly 50 asks for the
  // wider circle too, or a strike at 50.04 km would be left out here and print as 50.0 km elsewhere.
  const lookbackMinutes = Math.max(timeWindow, SAFETY_LOOKBACK_MINUTES);
  const safetyRadius = Math.max(radius, SAFETY_RADIUS_KM);

  // Redact coordinates for logging to protect user privacy
  const redacted = redactCoordinatesForLogging(latitude, longitude);
  logger.info('Lightning activity requested', {
    latitude: redacted.lat,
    longitude: redacted.lon,
    radius,
    timeWindow
  });

  // Fetch lightning strikes, for the level's circle and look-back. The service subscribes to this
  // circle, and looks for a refused tile in it. It sets `sample` to the moment it selected them at, the one sample
  // of both clocks that every time and duration in this answer is counted from.
  const sample: ClockSample = { at: Date.now(), mono: performance.now() };
  const safetyStrikes = await blitzortungService.getLightningStrikes(
    latitude,
    longitude,
    safetyRadius,
    lookbackMinutes,
    sample
  );
  const now = new Date(sample.at);
  const searchStart = new Date(now.getTime() - timeWindow * 60 * 1000);

  // The caller's part of those strikes. Each limit is tested only where the level's is wider, so a
  // wide request keeps the service's own answer. The cutoff is the number, as in `StrikeBuffer`:
  // a Date drops the fraction of a millisecond that a fractional window gives.
  const requestCutoff = now.getTime() - timeWindow * 60 * 1000;
  const isOutsideWindow = (s: LightningStrike): boolean =>
    lookbackMinutes > timeWindow && s.timestamp.getTime() < requestCutoff;
  const isOutsideRadius = (s: LightningStrike): boolean =>
    safetyRadius > radius && s.distance != null && s.distance > radius;
  const strikes = lookbackMinutes > timeWindow || safetyRadius > radius
    ? safetyStrikes.filter(s => !isOutsideWindow(s) && !isOutsideRadius(s))
    : safetyStrikes;

  // Calculate statistics
  const statistics = calculateStatistics(strikes, radius, timeWindow);

  // Which bound decided the start: a reconnect inside the window, or a full strike buffer, shortens
  // coverage for a reason that is neither a cold start nor an outage, and the render names it.
  const coverageBound: CoverageStartBound = {};
  const coverageStart = blitzortungService.getCoverageStart(latitude, longitude, safetyRadius, coverageBound, sample);

  // Assess safety. The higher of the two rates, so the look-back can never thin out a storm that
  // the request alone would call active. The rate decides only whether the storm is active, never the level. Over the
  // watched minutes it is never lower than over the window. One or two strikes cannot make a storm active by it: up to
  // 10 watched minutes each strike is a recent one anyway, and over more than 10 it takes 6 to pass 0.5 a minute.
  const requestRate = strikeRate(strikes, timeWindow, coverageStart, now.getTime()).perMinute;
  const safety = assessSafety(
    safetyStrikes,
    Math.max(requestRate, strikeRate(safetyStrikes, lookbackMinutes, coverageStart, now.getTime()).perMinute),
    now.getTime()
  );
  if (safety.isActiveThunderstorm && !isActive(strikes, requestRate, now.getTime())) {
    safety.activeOutsideRequest = true;
  }
  const nearest = safetyStrikes[0];
  if (nearest?.distance != null && (isOutsideWindow(nearest) || isOutsideRadius(nearest))) {
    safety.nearestOutsideRequest = {
      distance: nearest.distance,
      minutesAgo: Math.max(0, (now.getTime() - nearest.timestamp.getTime()) / (1000 * 60)),
      outsideWindow: isOutsideWindow(nearest),
      outsideRadius: isOutsideRadius(nearest)
    };
  }

  // Strikes only accumulate while the area's live subscriptions are active. If
  // monitoring began after the start of the level's look-back (fresh server, or
  // first query for this area), a "no strikes" result is inconclusive — say so
  // instead of implying verified safety.
  const coverageMinutes = coverageStart
    ? Math.max(0, Math.min(lookbackMinutes, (now.getTime() - coverageStart.getTime()) / (1000 * 60)))
    : 0;
  // Keyed on the array this query returned (never the filtered one), so an overlapping query's outcome can never be read
  // here. `!= null` rather than `!== null`: a bare `vi.fn()` stub returns `undefined`, and treating
  // that as an outage would flip every existing fixture onto the outage path.
  const feedUnavailable = blitzortungService.getFeedFailure(safetyStrikes) != null;
  // The minutes watched without a break: after a reconnect or a sleep they count anew, whatever was watched before. A
  // full buffer is no break. With no start nothing was watched.
  // A strike beyond 50 km does not lift it: it says nothing about nearer ones.
  const watchedFrom = coverageBound.watchedFrom ?? coverageStart;
  const watchedMinutes = watchedFrom === null ? 0 : (now.getTime() - watchedFrom.getTime()) / (1000 * 60);
  const justStarted = !feedUnavailable && safety.level === 'safe' &&
    displayValue(watchedMinutes, 1) < JUST_STARTED_MINUTES;
  // A connection that brings no usable strike from anywhere cannot tell a quiet sky from a silent feed.
  // Judged only after the look-back of the level was watched, and it takes nothing from a level above
  // `safe`. The constant, never `lookbackMinutes`: a longer window must not put it off. Silence goes on over a
  // reconnect, a sleep or a changed clock, which start the coverage again, or they would turn this answer into `safe`.
  const silenceFrom = coverageBound.silenceFrom ?? coverageStart;
  const noRecentStrike = !feedUnavailable && !justStarted && safety.level === 'safe' && silenceFrom !== null &&
    (now.getTime() - silenceFrom.getTime()) / (1000 * 60) >= SAFETY_LOOKBACK_MINUTES
    ? coverageBound.noRecentStrike
    : undefined;
  const coverage: LightningMonitoringCoverage = {
    monitoringSince: coverageStart,
    coverageMinutes,
    // A failed feed cannot have covered the look-back, whatever the coverage start says.
    // The start is read after the failure: the feed can reconnect and accept the area again inside
    // one query, so an outage can coexist with a non-null start - and every caveat below is gated
    // on `!isComplete`, so a window that looked complete would skip the outage text entirely.
    // `coverageMinutes` stays honest about the time that was watched.
    isComplete: coverageMinutes >= lookbackMinutes && !feedUnavailable && noRecentStrike === undefined,
    feedUnavailable,
    // Added only when they apply, so every existing state keeps its exact object shape.
    ...(lookbackMinutes > timeWindow ? { lookbackMinutes } : {}),
    ...(coverageBound.boundedBy === 'connection' ? { reconnectBounded: true } : {}),
    ...(coverageBound.boundedBy === 'buffer' ? { bufferBounded: true } : {}),
    ...(coverageBound.clockGapAt !== undefined &&
      coverageBound.clockGapAt.getTime() >= now.getTime() - lookbackMinutes * 60 * 1000 ? { clockBounded: true } : {}),
    ...(noRecentStrike !== undefined ? { noRecentStrike } : {}),
    ...(justStarted ? { justStarted } : {})
  };

  if (!coverage.isComplete && safety.level === 'safe') {
    // Only the *message* is gated on whether there is a nearest-strike distance at all: with one
    // present this wording would deny the very list printed beneath it. Key on the same value
    // `assessSafety` banded on rather than on `strikes.length`, so the two can never disagree
    // about one report — a strike carrying no distance has `length === 1` and a null distance at
    // once. The coverage recommendation below is unconditional with respect to the strike count —
    // partial coverage makes the result inconclusive either way — but it stays inside the `safe`
    // gate, because "treat this as inconclusive" above an EXTREME DANGER warning would degrade a
    // life-safety message.
    if (coverage.feedUnavailable) {
      // First of the five, because an outage can also be buffer-bounded. With no distance there is
      // nothing to report at all; with one, the strikes listed below need their own explanation
      // under an UNKNOWN heading. `elevated`/`high`/`extreme` never reach this gate, so a buffered
      // urgent verdict is never weakened.
      safety.message = safety.nearestStrikeDistance === null
        ? 'The live lightning feed could not be reached, so no strikes could be observed for ' +
          'this area. This is not an all-clear.'
        : safety.nearestOutsideRequest !== undefined
        ? 'A buffered strike from earlier monitoring is named below, but the live lightning feed ' +
          'could not be reached for this query, so current conditions are unknown. This is not ' +
          'an all-clear.'
        : 'Buffered strikes from earlier monitoring are shown below, but the live lightning feed ' +
          'could not be reached for this query, so current conditions are unknown. This is not ' +
          'an all-clear.';
    } else if (safety.nearestStrikeDistance === null) {
      safety.message =
        'No lightning strikes observed during the limited monitoring period. ' +
        'This does NOT confirm the absence of lightning activity.';
    } else if (coverage.bufferBounded === true) {
      // The removed strikes were real ones, and any of them may have been closer, so the `safe`
      // band's "no immediate lightning threat" would deny strikes this server has seen and dropped.
      // Rounded as `assessSafety` rounds, so it matches the nearest-strike line below.
      safety.message =
        `The nearest strike still in the buffer is ` +
        `${displayValue(safety.nearestStrikeDistance, 1).toFixed(1)} km away. ` +
        'A closer strike may have been removed.';
    } else {
      // "In this report", because a buffered strike can be older than the coverage start.
      safety.message =
        `The nearest strike in this report is ` +
        `${displayValue(safety.nearestStrikeDistance, 1).toFixed(1)} km away. ` +
        'A closer strike may have been missed.';
    }
    if (noRecentStrike !== undefined) {
      // Added to the texts above, never in their place: what was removed or missed before the feed went
      // quiet is still unknown. With the whole look-back covered those texts claim too much, so only the
      // distance stays, and the band's "no immediate lightning threat" does not.
      const lead = coverageMinutes < lookbackMinutes
        ? `${safety.message} `
        : safety.nearestStrikeDistance === null
        ? ''
        : `The nearest strike in this report is ${displayValue(safety.nearestStrikeDistance, 1).toFixed(1)} km away. `;
      safety.message = lead + (noRecentStrike === 'refused'
        ? 'Messages arrived from the live lightning feed, but none was a usable strike of the last 30 minutes, ' +
          'so there is no data to judge by. This is not an all-clear.'
        : 'The live lightning feed is connected, but it has sent no strike of the last 30 minutes from any area ' +
          'this server watches, so there is no data to judge by. This is not an all-clear.');
    }
    if (coverage.feedUnavailable) {
      // No "re-check shortly": during an outage every re-check reads the same zero, so the
      // remedy that works is a different source, not a second look at this one.
      safety.recommendations.unshift(
        'The live lightning feed was unreachable for this query — consult official weather ' +
        'services (the NWS or your national authority) before making safety decisions.'
      );
    } else if (coverageMinutes < lookbackMinutes) {
      safety.recommendations.unshift(
        `Live monitoring of this area covers only ${coverageMinutes.toFixed(1)} of the ` +
        `${coverageSpan(coverage, timeWindow)} minutes — treat this result as inconclusive and ` +
        // While a storm keeps the buffer full, a second look finds it full again.
        (coverage.bufferBounded === true ? 'consult official weather services.' : 're-check shortly.')
      );
    }
    if (noRecentStrike !== undefined) {
      safety.recommendations.unshift(
        'No recent lightning data for this area — consult official weather services (the NWS or your ' +
        'national authority) before making safety decisions.'
      );
    }
    if (justStarted) {
      // The watch without a break and what began it. What a full buffer took from it stands in the coverage block.
      const begunBy = coverageBound.watchBegunBy ?? coverageBound.boundedBy;
      const why = begunBy === 'connection'
        ? 'The connection to the lightning feed was lost and the watch began again, so the'
        : begunBy === 'clock' || coverage.clockBounded === true
        ? 'The computer that runs this server slept, or its clock was changed, so the'
        : 'The';
      safety.message +=
        ` ${why} watch of this area covers only ${watchedMinutes.toFixed(1)} minutes, which is too short to judge ` +
        `${safety.nearestStrikeDistance === null ? 'by' : 'nearer lightning'}. ` +
        'This is not an all-clear.';
      // Last, so it stands on top: it is the only advice that does not need the feed
      safety.recommendations.unshift(
        'Look at the sky and listen for thunder. If you see lightning or hear thunder, go indoors at once.'
      );
    }
  }

  return {
    location: { latitude, longitude },
    searchRadius: radius,
    timeWindow,
    searchPeriod: {
      start: searchStart,
      end: now
    },
    strikes,
    statistics,
    safety,
    coverage,
    source: 'Blitzortung.org',
    generatedAt: now,
    disclaimer: 'Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!'
  };
}

/**
 * Format lightning activity response for display
 */
export function formatLightningActivityResponse(
  response: LightningActivityResponse,
  detail: DetailLevel = 'standard'
): string {
  const lines: string[] = [];

  lines.push('# ⚡ Lightning Activity Report');
  lines.push('');
  lines.push(`**Location:** ${response.location.latitude.toFixed(4)}, ${response.location.longitude.toFixed(4)}`);
  lines.push(`**Search Radius:** ${response.searchRadius} km`);
  lines.push(`**Time Window:** ${response.timeWindow} minutes (${response.searchPeriod.start.toISOString()} to ${response.searchPeriod.end.toISOString()})`);
  lines.push('');

  // Safety assessment
  const safetyIcon = {
    safe: '🟢',
    elevated: '🟡',
    high: '🟠',
    extreme: '🔴'
  }[response.safety.level];

  const limitedData = !response.coverage.isComplete;
  // Strict `=== true`, so a fixture built before this field existed reads as a cold start rather
  // than an outage. The internal safety level stays `safe` - this is a render-time substitution,
  // not a fifth level - and only `safe` is overridden, so a buffered EXTREME keeps its own heading.
  const feedDown = response.coverage.feedUnavailable === true;
  // Strict `=== true` for the same reason: a fixture without the field reads as a cold start.
  const coverageRestartedAt = response.coverage.monitoringSince;
  const reconnected = response.coverage.reconnectBounded === true && coverageRestartedAt !== null;
  const bufferLimited = response.coverage.bufferBounded === true;
  const clockRestarted = response.coverage.clockBounded === true && coverageRestartedAt !== null;
  // The level is tested here too: only `safe` gives way, whatever the field says.
  const noRecentStrike = response.safety.level === 'safe' ? response.coverage.noRecentStrike : undefined;
  const statusSuffix = limitedData && response.safety.level === 'safe' ? ' (LIMITED DATA)' : '';
  if (feedDown && response.safety.level === 'safe') {
    lines.push('## ⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)');
  } else if (noRecentStrike !== undefined) {
    lines.push(`## ${NO_RECENT_DATA_HEADING.icon} Safety Status: ${NO_RECENT_DATA_HEADING.status}`);
  } else if (response.safety.level === 'safe' && response.coverage.justStarted === true) {
    lines.push(`## ${JUST_STARTED_HEADING.icon} Safety Status: ${JUST_STARTED_HEADING.status}`);
  } else {
    lines.push(`## ${safetyIcon} Safety Status: ${response.safety.level.toUpperCase()}${statusSuffix}`);
  }
  lines.push('');
  lines.push(response.safety.message);
  lines.push('');
  const scopeLine = levelScopeLine(response);
  if (scopeLine !== null) {
    lines.push(scopeLine);
    lines.push('');
  }

  if (limitedData) {
    const since = response.coverage.monitoringSince
      ? ` (since ${response.coverage.monitoringSince.toISOString()})`
      : '';
    const span = coverageSpan(response.coverage, response.timeWindow);
    // What partial coverage under-informs depends on what was found. With no nearest-strike
    // distance the caveat is about the absence; with one present the absence is not in doubt —
    // the under-informed number is that distance, which is what the verdict rests on. Key on the
    // same value the verdict was banded on, not on `strikes.length`, so the sentence can never
    // contradict the message above it. The distance itself is deliberately not repeated here: it
    // is rendered below, and a second copy is a second rounding site that could disagree with it.
    // A strike outside the request is not rendered below: the scope line above names it.
    // With a full buffer the minutes were watched and their strikes then removed, unless the feed
    // is also down: an outage has minutes that nobody watched.
    const coverageCaveat = response.safety.nearestStrikeDistance === null
      ? `An absence of strikes in this report does not confirm an absence of lightning. `
      : `The nearest-strike distance ${response.safety.nearestOutsideRequest === undefined ? 'below' : 'above'} ` +
        `is therefore an upper limit — a closer strike ` +
        (bufferLimited && !feedDown
          ? `may be among those that were removed. `
          : `could have occurred during the minutes that were not monitored. `);
    // Explain WHY coverage is limited so a fresh/near-zero reading is not mistaken for
    // verified calm — this is expected on a first query, not an error. A window shortened by a
    // feed reconnect is neither a cold start nor an outage: telling someone "first lookup" about
    // an area watched for hours would be a false explanation, so that case names the reconnect.
    // A window shortened by the full strike buffer names the limit for the same reason.
    // The same reading as `startLightningPrewarm`: only a clear "off" turns it off.
    const prewarmIsOff = parseEnvBoolean(process.env.WEATHER_LIGHTNING_PREWARM) === false;
    const ownReason =
      reconnected
        ? 'the connection to the live Blitzortung.org lightning feed dropped and was ' +
          're-established. Strikes during the gap were not received and cannot be backfilled, ' +
          `so coverage of this area restarts at ${coverageRestartedAt.toISOString()}, when the feed ` +
          'accepted the area again, and builds over the following minutes.'
        : bufferLimited
        ? `the server keeps at most ${new Intl.NumberFormat('en-US').format(STRIKE_BUFFER_MAX_STRIKES)} strikes ` +
          'for all the areas it watches. That limit was reached, and the oldest strikes were removed, ' +
          'so coverage of this area starts after the newest strike that was removed.'
        : clockRestarted
        ? `${CLOCK_GAP_REASON}, so coverage of this area restarts at ${coverageRestartedAt?.toISOString()}, when the ` +
          'server noticed it, and builds over the following minutes.'
        : 'lightning is monitored via a live feed that only begins buffering strikes once ' +
          'an area is first queried, so a location’s first lookup starts near zero coverage and ' +
          `builds over the following minutes. ${prewarmIsOff ? '' : 'Saved locations are pre-warmed at startup. '}Historical ` +
          'strikes cannot be backfilled.';
    // Beside a reconnect or a full buffer the clock is a second cause
    const coverageReason = clockRestarted && (reconnected || bufferLimited)
      ? `${ownReason} Also, ${CLOCK_GAP_REASON}.`
      : ownReason;
    // An outage selector above both existing variants, not a replacement for either: the two
    // states have different causes and different remedies, and telling someone to re-check in a
    // few minutes is advice that cannot work while the feed is down.
    if (feedDown) {
      lines.push(
        `⚠️ **Live feed unavailable:** The connection to the lightning detection feed failed for ` +
        `this query, so live strike collection for this area spans ` +
        `${response.coverage.coverageMinutes.toFixed(1)} of the ${span} minutes${since} — ` +
        `from earlier monitoring only, if any. ` +
        (response.safety.nearestStrikeDistance === null
          ? `No strikes could be observed; this is not an all-clear. `
          : coverageCaveat) +
        `Consult official weather services before making safety decisions.`
      );
      lines.push('');
      lines.push(
        '*Why: strikes come from a live Blitzortung.org feed, and the server could not reach it ' +
        'for this query. It reconnects automatically in the background; a later query may ' +
        'succeed. No strike data is fabricated while the feed is down.*'
      );
    } else if (noRecentStrike !== undefined) {
      const partial = response.coverage.coverageMinutes < (response.coverage.lookbackMinutes ?? response.timeWindow);
      // "No storms in the region" would contradict a listed strike, an active storm, or strikes that the
      // full buffer removed.
      const stormSeen = response.safety.nearestStrikeDistance !== null || response.strikes.length > 0 ||
        response.safety.isActiveThunderstorm || (partial && bufferLimited);
      lines.push(
        `⚠️ **No recent data:** The server has listened to this area for ` +
        `${response.coverage.coverageMinutes.toFixed(1)} of the ${span} minutes${since}. ` +
        (partial ? coverageCaveat : '') +
        (noRecentStrike === 'refused'
          ? 'What the feed sent in the last 30 minutes could not be used, so a strike here can be missing. '
          : 'No strike of the last 30 minutes, by the times the strikes carry and this computer\'s clock, came in ' +
            'from any area it watches. ' +
            (stormSeen
              ? 'A storm that ended and a feed that stopped look the same. '
              : 'That is usual when there are no storms in the region, but a feed that has stopped looks the same. ')) +
        'Consult official weather services before making safety decisions.'
      );
      lines.push('');
      lines.push(
        noRecentStrike === 'refused'
          ? '*Why: messages arrived from the feed, but what arrived could not be used, so it says nothing about ' +
            'strikes here.*'
          : '*Why: the feed sends a message only when a strike is detected, and this server listens only around ' +
            'the places it was asked about or that are saved. Without a recent strike from any of them it cannot ' +
            'tell a quiet sky from a silent feed.*'
      );
      if (partial) {
        lines.push('');
        lines.push(`*Why the coverage is limited: ${coverageReason}*`);
      }
    } else {
      lines.push(
        `⚠️ **Limited monitoring coverage:** Live strike collection for this area spans ` +
        `${response.coverage.coverageMinutes.toFixed(1)} of the ${span} minutes${since}. ` +
        coverageCaveat +
        (bufferLimited ? `Consult` : `Re-check in a few minutes or consult`) +
        ` official weather services before making safety decisions.`
      );
      lines.push('');
      lines.push(`*Why: ${coverageReason}*`);
    }
    lines.push('');
  }

  // Recommendations
  if (response.safety.recommendations.length > 0) {
    lines.push('### Safety Recommendations');
    lines.push('');
    response.safety.recommendations.forEach(rec => {
      lines.push(`- ${rec}`);
    });
    lines.push('');
  }

  // Statistics
  lines.push('## 📊 Lightning Statistics');
  lines.push('');
  lines.push(`**Total Strikes:** ${response.statistics.totalStrikes}`);
  lines.push(
    `**Monitoring Coverage:** ${response.coverage.coverageMinutes.toFixed(1)} of ` +
    `${response.coverage.lookbackMinutes ?? response.timeWindow} minutes` +
    (response.coverage.isComplete ? '' : ' ⚠️')
  );

  if (response.statistics.totalStrikes > 0) {
    // The whole strike-type block is gated on the refusal (G68): with no strength sent, neither
    // count nor the heuristic note prints, only the line saying the type is not published.
    const { cloudToGroundStrikes, intraCloudStrikes, classifiedStrikes, totalStrikes } = response.statistics;
    if (cloudToGroundStrikes === null || intraCloudStrikes === null) {
      lines.push(STRIKE_TYPE_NOT_PUBLISHED);
    } else {
      lines.push(`**Cloud-to-Ground:** ${cloudToGroundStrikes}`);
      lines.push(`**Intra-Cloud:** ${intraCloudStrikes}`);
      if (classifiedStrikes !== undefined && classifiedStrikes < totalStrikes) {
        lines.push('');
        lines.push(
          `*Strike type counted over the ${classifiedStrikes} of ${totalStrikes} strikes that carry a strength; ` +
          'the feed sent none for the rest.*'
        );
      }
      lines.push('');
      lines.push(STRIKE_TYPE_HEURISTIC_NOTE);
      lines.push('');
    }
    lines.push(
      response.statistics.nearestDistance === null
        ? '**Nearest Strike:** distance unavailable'
        : `**Nearest Strike:** ${response.statistics.nearestDistance.toFixed(1)} km away` +
          (response.safety.nearestOutsideRequest === undefined ? '' : ' (of those you asked for)')
    );
    lines.push(
      response.statistics.averageDistance === null
        ? '**Average Distance:** unavailable'
        : `**Average Distance:** ${response.statistics.averageDistance.toFixed(1)} km`
    );
    lines.push(strikeRateLine(response));
    lines.push(`**Density:** ${response.statistics.densityPerSqKm.toFixed(4)} strikes/km²`);
    lines.push(
      `**Active Thunderstorm:** ${response.safety.isActiveThunderstorm ? 'Yes' : 'No'}` +
      (response.safety.activeOutsideRequest === true ? ' (counting strikes outside your request)' : '')
    );
    lines.push('');

    // Recent strikes. detail="full" lifts the cap to 25 (still capped, not
    // unbounded — see D2 in docs/output-completeness-plan.md); the remainder
    // note stays accurate at every level, including full. Statistics above are
    // computed over ALL strikes regardless of detail level — unaffected here.
    lines.push('## 🌩️ Recent Strikes');
    lines.push('');
    const maxStrikesToShow = detail === 'full' ? 25 : 10;
    const strikesToShow = response.strikes.slice(0, maxStrikesToShow);
    // A strike may sit up to the parser's skew (STRIKE_FUTURE_SKEW_MS) ahead of the host clock.
    // Only the displayed age is floored; the timestamp prints verbatim (G68).
    const ageText = (strike: LightningStrike): string =>
      Math.max(0, (response.generatedAt.getTime() - strike.timestamp.getTime()) / (1000 * 60)).toFixed(1);

    // The list holds the nearest strikes. Old ones alone would read like a storm that has passed.
    const newestOf = (strikes: LightningStrike[]): LightningStrike | undefined =>
      strikes.reduce<LightningStrike | undefined>((a, b) => (a !== undefined && a.timestamp >= b.timestamp ? a : b), undefined);
    const newest = newestOf(response.strikes);
    const newestShown = newestOf(strikesToShow);
    if (newest !== undefined && newestShown !== undefined && newest.timestamp > newestShown.timestamp) {
      lines.push(
        `*Nearest first. The newest of these ${response.strikes.length} strikes is not listed: ` +
        `${ageText(newest)} minutes ago, ` +
        `${newest.distance != null ? `${newest.distance.toFixed(1)} km away` : 'distance unavailable'}.*`
      );
      lines.push('');
    }

    strikesToShow.forEach((strike, index) => {
      lines.push(`### Strike ${index + 1}`);
      lines.push(strike.distance != null
        ? `- **Distance:** ${strike.distance.toFixed(1)} km`
        : '- **Distance:** unavailable');
      lines.push(`- **Time:** ${strike.timestamp.toISOString()} (${ageText(strike)} minutes ago)`);
      lines.push(`- **Location:** ${strike.latitude.toFixed(4)}, ${strike.longitude.toFixed(4)}`);
      // Only what the feed sent (`!= null`: a sent 0 is a reading, G56).
      if (strike.polarity != null) {
        lines.push(`- **Polarity:** ${strike.polarity > 0 ? '+' : '−'} (${strike.polarity > 0 ? 'Positive' : 'Negative'})`);
      }
      if (strike.amplitude != null) {
        lines.push(`- **Amplitude:** ${strike.amplitude.toFixed(AMPLITUDE_DECIMALS)} kA`);
      }
      if (strike.stationCount) {
        lines.push(`- **Detected by:** ${strike.stationCount} stations`);
      }
      lines.push('');
    });

    if (response.strikes.length > maxStrikesToShow) {
      if (detail === 'full') {
        lines.push(`*Showing ${maxStrikesToShow} of ${response.strikes.length} strikes detected*`);
      } else {
        lines.push(`*Showing ${maxStrikesToShow} of ${response.strikes.length} strikes detected — use detail="full" for more*`);
      }
      lines.push('');
    }
  } else {
    lines.push('');
    lines.push('No lightning strikes detected in the search area during the time window.');
    lines.push('');
  }

  // Disclaimer
  if (response.disclaimer) {
    lines.push('---');
    lines.push('');
    lines.push(`⚠️ **DISCLAIMER:** ${response.disclaimer}`);
    lines.push('');
  }

  lines.push('---');
  lines.push(`*Generated: ${response.generatedAt.toISOString()}*`);
  lines.push(`*Data source: ${response.source}*`);

  return lines.join('\n');
}
