/**
 * Display thresholds and constants for weather data formatting
 *
 * These values determine when certain weather metrics are shown or highlighted
 */

export const DisplayThresholds = {
  /**
   * Temperature thresholds (in Fahrenheit)
   */
  temperature: {
    /** Show heat index when temperature is above this value */
    showHeatIndex: 80,
    /** Show wind chill when temperature is below this value */
    showWindChill: 50,
    /**
     * Minimum apparent-vs-actual temperature gap before "Feels Like" is shown.
     *
     * Keyed by unit because Open-Meteo returns values already in the caller's
     * unit — a single Fahrenheit gap would silently become a ~1.8x stricter
     * rule in Celsius.
     */
    feelsLikeGap: {
      F: 3,
      C: 2,
    },
  },

  /**
   * Wind thresholds
   */
  wind: {
    /** Show gusts from this multiple of the sustained wind speed on (1.2 = 20% higher); a tie counts, see `utils/gustRule.ts` */
    gustSignificanceRatio: 1.2,
  },

  /**
   * Visibility thresholds (in miles)
   */
  visibility: {
    /** Dense fog */
    denseFog: 0.25,
    /** Fog */
    fog: 1.0,
    /** Haze or mist */
    hazeMist: 3.0,
    /** Clear visibility */
    clear: 10.0,
  },

  /**
   * Current-conditions staleness and station-retry thresholds.
   */
  currentConditions: {
    /**
     * Observation age (minutes) at which a reading is flagged stale.
     * NOAA stations report at least hourly, so 2 h means at least 2 missed
     * reporting cycles.
     */
    staleWarningMinutes: 120,
    /**
     * Observation age (minutes) at which a reading is rejected outright.
     * This is METAR's outer acceptance bound, reused here as the trigger
     * for retrying against a fresher station.
     */
    staleAcceptanceMinutes: 360,
    /**
     * Total stations whose observations are fetched for a single request,
     * including the first attempt.
     */
    maxStationAttempts: 3,
    /**
     * How far (km) from the requested point another station may be. Applies
     * only after a fresh report with no core readings is held; the limit is the
     * one the other nearest-station sections use.
     */
    emptyCoreSearchKm: 25,
    /**
     * Time limit (ms) for all the extra station reads together, retries
     * included. Applies only after a fresh report with no core readings is
     * held, so an answer already exists.
     */
    emptyCoreSearchMs: 6_000,
  },

  /**
   * Precipitation thresholds
   */
  precipitation: {
    /** Light precipitation (inches per hour) */
    light: 0.1,
    /** Moderate precipitation (inches per hour) */
    moderate: 0.3,
    /** Heavy precipitation (inches per hour) */
    heavy: 0.5,
    /**
     * Minimum precipitation before the "Recent Precipitation" section (and
     * its breakout lines) is shown — half of the smallest displayed
     * increment. Without this, trace drizzle renders an all-zero section
     * (e.g. "**Last 15 minutes:** 0.00 in") because the gate used to be `> 0` while
     * display rounds to 2 decimals (imperial) / 1 decimal (metric).
     *
     * Keyed by unit because Open-Meteo returns values already in the
     * caller's unit — same rationale as `temperature.feelsLikeGap`.
     */
    traceFloor: {
      inch: 0.005,
      mm: 0.05,
    },
  },

  /**
   * Thermal stress thresholds
   */
  thermalStress: {
    /**
     * Display gates only. The band boundaries themselves live in
     * `src/utils/thermalStress.ts` (where Fosberg's live), and those functions
     * return null below their own lowest band — so *raising* a gate here
     * suppresses lines as expected, while *lowering* one past the pure
     * module's floor has no effect until that floor moves too.
     */
    /** Render the frostbite line when effective wind chill (°F) is at or below this */
    showFrostbiteAtWindChillF: -18,
    /** Compute/render WBGT only when air temp (°F) is at or above showHeatIndex and rounded WBGT (°F) is at or above this */
    showWbgtF: 80,
  },

  /**
   * Life-threatening alert banner gate
   */
  criticalAlert: {
    /**
     * Display gates only. The predicate that reads them lives in
     * `src/utils/criticalAlert.ts`, which owns the *shape* of the rule — the
     * three-axis leg is an `and`, the response leg stands alone, and the two
     * are `or`ed. Widening a list here loosens the gate; it cannot change that
     * shape.
     *
     * These are membership lists rather than a rank because CAP's severity,
     * urgency and certainty are unordered enums as far as this repo is
     * concerned: `CAP_SEVERITY_ORDER` in `alertOrder.ts` is a sort rank for
     * display, and reusing it here would tie a safety gate to a presentation
     * decision.
     *
     * Calibrated against the live national feed — see the Verification section
     * of the design plan for the histogram the current values were read from.
     * Tuning is a config change here, deliberately, so re-calibration never
     * needs a code review of the predicate.
     */
    /** CAP `severity` values that can reach the gate's three-axis leg */
    severities: ['Extreme'] as readonly string[],
    /** CAP `urgency` values that can reach the gate's three-axis leg */
    urgencies: ['Immediate'] as readonly string[],
    /** CAP `certainty` values that can reach the gate's three-axis leg */
    certainties: ['Observed', 'Likely'] as readonly string[],
    /** CAP `response` values that fire the gate on their own, whatever the severity */
    responses: ['Evacuate'] as readonly string[],
    /**
     * NWS `flashFloodDamageThreat` values that take the place of the severity: a Flash Flood
     * Emergency. The urgency and the certainty above still have to fit.
     */
    flashFloodDamageThreats: ['CATASTROPHIC'] as readonly string[],
  },
} as const;

/**
 * API-related constants
 */
export const ApiConstants = {
  /**
   * Historical data threshold (in days)
   * Data older than this uses archival API instead of recent observations.
   * Counted as 24-hour days back from now to local midnight of the start date:
   * NOAA keeps a rolling 7 x 24 hours of station observations.
   */
  historicalDataThresholdDays: 7,

  /**
   * Most dates (both ends included) that get hourly historical data; a longer range gets daily summaries
   */
  maxHourlyHistoricalDays: 31,

  /** Earliest get_historical_weather start date: the first day of the Open-Meteo archive (ERA5) */
  historicalEarliestDate: '1940-01-01',

  /** Most days (both ends included) one get_historical_weather call returns: one leap year rendered 70 KB */
  historicalMaxSpanDays: 366,
} as const;

/**
 * Formatting constants
 */
export const FormatConstants = {
  /**
   * Default forecast periods to show
   */
  defaultForecastDays: 7,

  /**
   * Maximum forecast days (Open-Meteo supports up to 16 days)
   */
  maxForecastDays: 16,

  /**
   * Default row limit for historical data. 168 is one week of hourly rows from Open-Meteo,
   * and about a day and a half from a busy US station (92 to 131 rows a day).
   */
  defaultHistoricalLimit: 168,

  /**
   * Maximum observations to return.
   * 744 = 31 dates (both ends included) x 24 h — the largest hourly window
   * ApiConstants.maxHourlyHistoricalDays allows, so a full 31-day hourly
   * range can display without silent tail loss.
   */
  maxHistoricalLimit: 744,

  /**
   * Most rows in one NOAA observations answer: api.weather.gov refuses a higher
   * `limit` with HTTP 400 (measured 2026-12-23).
   */
  maxNoaaObservations: 500,
} as const;
