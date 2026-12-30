/**
 * The answer of a WIS2 Global Replay (OGC API Features): notification messages, newest publication first.
 * Seen live on 2026-12-30. Every field is optional and untrusted; the parser tests each one.
 */

export interface Wis2Message {
  id?: unknown;
  geometry?: { type?: unknown; coordinates?: unknown } | null;
  properties?: Wis2Properties | null;
}

export interface Wis2Properties {
  /** The time of the observation. */
  datetime?: unknown;
  /** The time of publication. */
  pubtime?: unknown;
  /** `cache/a/wis2/<centre>/data/core/weather/surface-based-observations/synop`. */
  topic?: unknown;
  /** Missing from Japan's messages. */
  wigos_station_identifier?: unknown;
  /** The hash of the report's bytes. */
  integrity?: { method?: unknown; value?: unknown } | null;
  /** The whole report, when it is small. */
  content?: { encoding?: unknown; value?: unknown; size?: unknown } | null;
}

export interface Wis2Answer {
  type?: unknown;
  features?: unknown;
}
