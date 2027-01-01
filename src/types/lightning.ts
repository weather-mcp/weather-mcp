/**
 * Type definitions for lightning strike data
 * Supports Blitzortung.org and other lightning detection networks
 */

/**
 * Safety risk levels based on lightning proximity
 */
export type LightningSafetyLevel = 'safe' | 'elevated' | 'high' | 'extreme';

/**
 * Lightning strike data from detection network
 */
export interface LightningStrike {
  timestamp: Date;
  latitude: number;
  longitude: number;
  // Polarity and peak current: absent unless the feed sends them. The Blitzortung feed has not been
  // seen to send either (2026-12-17: 1,710 messages, none with `pol` or `mcs`). A sent 0 is a reading.
  polarity?: number;     // Positive or negative charge
  amplitude?: number;    // Peak current in kA (kiloamperes)
  stationCount?: number; // Number of stations that detected this strike
  distance?: number;     // Distance from query point in km
}

/**
 * Lightning activity request parameters
 */
export interface LightningActivityParams {
  latitude: number;
  longitude: number;
  radius?: number;      // Search radius in km (default: 100)
  timeWindow?: number;  // Minutes of history (default: 60)
}

/**
 * Lightning activity statistics
 */
export interface LightningStatistics {
  totalStrikes: number;
  // Strike type, this server's heuristic (|amplitude| > 20 kA is cloud-to-ground) over the strikes
  // that carry a strength. null when strikes exist but none carries one: the type is unknown, not 0.
  cloudToGroundStrikes: number | null;
  intraCloudStrikes: number | null;
  // How many strikes carry a strength (the base of the two counts above). Set whenever there are
  // strikes; absent means all of `totalStrikes`.
  classifiedStrikes?: number;
  averageDistance: number | null;  // null when no strike carries a distance (0 when there are no strikes)
  nearestDistance: number | null;  // null when strikes[0] carries no distance (0 when there are no strikes)
  strikesPerMinute: number;
  densityPerSqKm: number;
}

/**
 * Lightning safety assessment
 */
export interface LightningSafetyAssessment {
  level: LightningSafetyLevel;
  message: string;
  recommendations: string[];
  nearestStrikeDistance: number | null;
  nearestStrikeTime: Date | null;
  isActiveThunderstorm: boolean;
  // Set only when the storm is active because of strikes outside the requested window or radius.
  activeOutsideRequest?: true;
  // Set only when the nearest strike the level looked at is outside the requested window or radius,
  // so the strike count and the list leave it out.
  nearestOutsideRequest?: {
    distance: number;       // km from the query point
    minutesAgo: number;     // never below 0
    outsideWindow: boolean;
    outsideRadius: boolean;
  };
}

/**
 * How much of the safety level's look-back is actually backed by live monitoring. The look-back is
 * the requested time window, or 30 minutes when the request is shorter.
 * Strikes are collected into a rolling buffer that only fills while the area's
 * MQTT subscriptions are active, so a fresh server (or a first query for an
 * area) may cover far less history than the look-back.
 */
export interface LightningMonitoringCoverage {
  monitoringSince: Date | null; // When live coverage of the queried area began (null = unknown/none)
  coverageMinutes: number;      // Minutes of the look-back actually monitored
  isComplete: boolean;          // True when coverage spans the full look-back, the feed did not fail and noRecentStrike is not set
  feedUnavailable: boolean;     // True when THIS query's transport to the live feed failed - never set by pre-warm
  lookbackMinutes?: number;     // The look-back, set only when it is more than the requested window
  reconnectBounded?: boolean;   // True when coverage restarts at a feed reconnect inside the look-back
  bufferBounded?: boolean;      // True when coverage starts after a strike the full buffer removed
  clockBounded?: boolean;       // True when a sleep of the computer or a changed clock was noticed inside the look-back, also when one of the two above came after it
  // Set only at the level `safe`, after 30 watched minutes with no usable strike of the last 30 minutes
  // from any watched area. `refused`: messages came, and none could be used.
  noRecentStrike?: 'silent' | 'refused';
  // Set only at the level `safe`, when the area was first watched only minutes ago
  justStarted?: true;
}

/**
 * Why a lightning query could not reach the live feed. Classified at the point
 * of failure from the transport phase, never from an error message, so no broker
 * URL or upstream error detail can reach a rendered report or a log line.
 */
export type LightningFeedFailureReason = 'connect_timeout' | 'connection_error' | 'subscribe_failed';

/**
 * The moment and sanitized cause of a transport failure a lightning query
 * swallowed. Associated with the array that query returned, never stored as a
 * "last failure" field: queries overlap, so a shared field would let one query's
 * outcome be read by another.
 */
export interface LightningFeedFailure {
  at: Date;
  reason: LightningFeedFailureReason;
}

/**
 * Lightning activity response
 */
export interface LightningActivityResponse {
  location: {
    latitude: number;
    longitude: number;
  };
  searchRadius: number;
  timeWindow: number;
  searchPeriod: {
    start: Date;
    end: Date;
  };
  strikes: LightningStrike[];
  statistics: LightningStatistics;
  safety: LightningSafetyAssessment;
  coverage: LightningMonitoringCoverage;
  source: string;
  generatedAt: Date;
  disclaimer?: string;
}

/**
 * Blitzortung.org API response types
 */
export interface BlitzortungStrike {
  time: number;        // Unix timestamp in milliseconds
  lat: number;         // Latitude
  lon: number;         // Longitude
  alt: number;         // Altitude (not always available)
  pol: number;         // Polarity (-1 or 1)
  mcs: number;         // Signal strength/amplitude
  stat: number;        // Number of stations
}

export interface BlitzortungResponse {
  strikes: BlitzortungStrike[];
}
