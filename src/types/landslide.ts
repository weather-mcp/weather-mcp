/**
 * NVE's landslide warnings, and its flood warnings in the same form, as this server keeps them. The feed and the CAP documents themselves are third-party XML:
 * the feed is read by `src/utils/landslideWarnings.ts`, and a document comes as a `CapAlertDocument`
 * (`src/types/cap.ts`), where every field is optional.
 */

import type { WarningOutline } from '../utils/metAlertsMatch.js';

/** One item of the feed. Without a usable identifier its document cannot be asked for. */
export interface LandslideFeedItem {
  identifier?: string;
  /** Norwegian, with the level, the area and the date. */
  title?: string;
}

/** A message that is named by its title only: one that could not be read, or one that is no normal warning. */
export type LandslideMessage = LandslideFeedItem;

export interface LandslideFeed {
  /** The items to read, at most `LANDSLIDE_MAX_ITEMS`. */
  items: readonly LandslideFeedItem[];
  /** The items past that limit, which nobody reads. */
  overLimit: readonly LandslideMessage[];
}

/** One warning, in the words of the language block that is shown. */
export interface LandslideWarning extends WarningOutline {
  identifier: string;
  /** From the feed, in Norwegian. */
  title?: string;
  /** The highest level of all language blocks: `red`, `orange`, `yellow` or `green`; absent when none can be read. */
  colour?: string;
  severity?: string;
  urgency?: string;
  certainty?: string;
  event?: string;
  /** "Debris avalanches and debris flows". */
  typeName?: string;
  headline?: string;
  area?: string;
  /** Only when the shown text is English and the Norwegian one names another area, by more than capitals or spaces. */
  areaNorwegian?: string;
  sent?: string;
  onset?: string;
  expires?: string;
  /**
   * Only when the text in the other language has another end than `expires`: that end, the latest if there are more.
   * With no `at` it is absent, names no certain moment, stood in a block that is damaged as a whole, or
   * is not known, because the document has no block in the other language.
   */
  otherExpires?: { at?: string };
  /** The end of every language block, with an `undefined` for one that is damaged or missing, for the question whether the warning has ended. */
  allExpires: ReadonlyArray<string | undefined>;
  description?: string;
  descriptionNorwegian?: string;
  consequences?: string;
  instruction?: string;
  /** No English block had content, so every text above is Norwegian. */
  norwegianOnly: boolean;
}

export interface LandslideList {
  /** Ended ones included: whether a warning has ended is asked when the answer is made (`currentLandslides`). */
  warnings: readonly LandslideWarning[];
  /** Any of these may be a warning for the point. */
  unread: readonly LandslideMessage[];
  /** Cancelled, green and test messages. Never seen; named, and never counted as a warning. */
  notCounted: readonly LandslideMessage[];
  /** The numbers that the cancelled and green ones of these name as replaced, so what was sent under them is over. Absent when there is none. */
  withdrawn?: readonly string[];
  /** The feed had more items than are read. The others are in `unread`. */
  trimmed: boolean;
}
