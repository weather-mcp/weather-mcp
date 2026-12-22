/**
 * Which `Global` rows a FIRMS regional file should also hold. Used by
 * `tests/live/firms-region-coverage.test.ts`; pure, so the rule itself has an offline test.
 *
 * The two files are made at different times (G168), so a row in one can be honestly absent from
 * the other. Only rows that both files should hold are returned.
 */
import type { FIRMSRegionResult } from '../../src/services/firms.js';
import type { FIRMSDetection, FIRMSRegionDefinition } from '../../src/types/firms.js';

/**
 * A row reaches the files hours after the satellite saw it: the newest rows were about 3 hours old
 * in one capture (2026-12-22). 6 hours is a margin over that reading, not a NASA figure.
 */
const PUBLICATION_MARGIN_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The acquisition times of the oldest and the newest row, ISO strings; `undefined` for no rows. */
function timeSpan(rows: FIRMSDetection[]): { oldest: string; newest: string } | undefined {
  let span: { oldest: string; newest: string } | undefined;
  for (const { acquiredAt } of rows) {
    if (!span) span = { oldest: acquiredAt, newest: acquiredAt };
    else if (acquiredAt < span.oldest) span.oldest = acquiredAt;
    else if (acquiredAt > span.newest) span.newest = acquiredAt;
  }
  return span;
}

/** `Global` rows inside the region's boxes that the region's file should hold too. */
export function rowsToCompare(
  region: FIRMSRegionDefinition,
  global: FIRMSRegionResult,
  regional: FIRMSRegionResult
): FIRMSDetection[] {
  const globalSpan = timeSpan(global.detections);
  if (!globalSpan) return [];
  const inBoxes = global.detections.filter((d) =>
    region.boxes.some(
      (b) => d.latitude >= b.south && d.latitude <= b.north && d.longitude >= b.west && d.longitude <= b.east
    )
  );
  const globalMade = Date.parse(global.lastModified ?? '');
  const regionalMade = Date.parse(regional.lastModified ?? '');
  const regionalSpan = timeSpan(regional.detections);

  if (!regionalSpan) {
    // An empty file has no times of its own, so the two dates of making bound the rows. An old
    // enough row is still returned: an empty file under a box with fires is the fault to find.
    if (Number.isNaN(globalMade) || Number.isNaN(regionalMade)) return [];
    const before = Math.min(globalMade, regionalMade) - PUBLICATION_MARGIN_MS;
    // A file starts at 00:00 UTC of the day before it was made, or later.
    const from = (Math.floor(Math.max(globalMade, regionalMade) / DAY_MS) - 1) * DAY_MS;
    return inBoxes.filter((d) => {
      const at = Date.parse(d.acquiredAt);
      return at >= from && at <= before;
    });
  }

  const regionalFirst = (regionalMade || 0) <= (globalMade || 0);
  const newest = regionalFirst ? regionalSpan.newest : globalSpan.newest;
  const oldest = regionalFirst ? globalSpan.oldest : regionalSpan.oldest;
  return inBoxes.filter((d) => d.acquiredAt < newest && d.acquiredAt > oldest);
}
