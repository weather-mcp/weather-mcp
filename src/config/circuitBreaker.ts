/**
 * The circuit breaker constants for optional (garnish) sources.
 *
 * A constant by decision, not an environment variable: nothing a self-hoster needs to tune yet.
 * Only garnish sources use it. A contract source (alerts, river, wildfire) must not skip a
 * request, because a skipped answer there reads as an all-clear.
 */

export interface CircuitBreakerSettings {
  /** The switch. Read when a service is built, so a change reaches new instances only. */
  enabled: boolean;
  /** Failures in a row that open a breaker. */
  failureThreshold: number;
  /** The shortest rest, in ms. */
  restMs: number;
  /** The longest rest, in ms, whatever the source asks for. */
  maxRestMs: number;
}

/** Typed as the interface, not `as const`: a literal `true` would make the off path dead code. */
export const CIRCUIT_BREAKER: CircuitBreakerSettings = {
  enabled: true,
  failureThreshold: 3,
  restMs: 60_000,
  maxRestMs: 600_000
};
