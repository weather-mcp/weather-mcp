/**
 * Handler for get_wildfire_info tool.
 *
 * Routed by country (see docs/plans/global-wildfire-plan.md D1/D2):
 *   US → NIFC/WFIGS named incidents, each measured to its mapped perimeter
 *   (the reported point of origin only when no usable perimeter is
 *   published), elsewhere → NASA FIRMS satellite fire detections (VIIRS, near
 *   real-time, global). An explicit `source` forces the branch; there is
 *   deliberately no cross-fallback — managed incidents (names, acreage,
 *   containment) and satellite heat detections are different claims, and
 *   silently swapping one for the other would misrepresent the data.
 *
 * Country resolution order matches get_alerts: a `country_code` already
 * carried by the resolved location (saved location or geocoded city_name),
 * else a cached country-level Nominatim reverse lookup, else the `isInUS`
 * bounding-box fallback. The reverse answer wins over `isInUS` — the CONUS
 * box deliberately overruns into Canada (Toronto, Vancouver), and fire
 * authority is jurisdictional.
 *
 * A successful FIRMS answer for a point in the EFFIS box is followed by the EFFIS fire danger
 * forecast section (`fireDangerSection.ts`, garnish). It is absent under a failed FIRMS answer,
 * because a low danger class below an error block could read as an all-clear.
 *
 * The US path reads two NIFC layers side by side: the mapped outlines, and the list of reported
 * incidents, most of which have no outline. Both are contract sources. A failed outline read is the
 * error block; a failed incident read is always stated, and is not an error result, because the
 * outlines still answer. A ✅ needs both reads successful and complete, with no outline and no
 * report in range, at a point where NIFC coverage is not in doubt, with a circle that does not leave
 * that coverage (`nifcBorder.ts`).
 *
 * The Safety Assessment covers every outline but a prescribed burn, and every report of 10 acres or
 * more. The incident list can also give a mapped fire its type (`outlineFireType`). A fire whose
 * type is still unknown is assessed as a wildfire, and the answer says so when it sets the level.
 *
 * Both layers are asked for the same boxes, which hold the whole search circle. A circle that
 * crosses 180 degrees needs two boxes per layer, and the two pages are joined. Half an answer is
 * never read as a whole one: a layer with one failed half is a failed layer, and one cut page makes
 * the joined answer cut.
 */

import { NIFCService } from '../services/nifc.js';
import { FIRMSService, FIRMSKeyRejectedError } from '../services/firms.js';
import { NominatimService } from '../services/nominatim.js';
import type { EffisService } from '../services/effis.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import { resolveCountryCode, resolveLocationAsync, prependLocationLine } from '../utils/locationResolver.js';
import { validateDetail, validateSource, WILDFIRE_SOURCES } from '../utils/validation.js';
import { zoneAtInstant, zoneNameFromCoords, formatObservationAge, formatNamedDate } from '../utils/timezone.js';
import { calculateDistance, kmToMiles } from '../utils/distance.js';
import { distanceToPerimeterKm } from '../utils/firePerimeter.js';
import { displayValue } from '../utils/displayBanding.js';
import { singleLineText } from '../utils/upstreamText.js';
import {
  isShownContained,
  parseContainment,
  parseOrigin,
  parseAcres,
  parseDiscoveryDate,
  reportedPointOfOutline,
  selectReportedFires,
  joinOutlinePages,
  joinIncidentPages,
  incidentCategoriesById,
  incidentFactsById,
  outlineFireType,
  outlineIrwinIds,
  keepsLevel,
  isLongUnreported,
  largestAcres,
  wholeDaysSince,
  type FireAgeFacts,
  type ReportedFire,
  type ReportedFireSelection
} from '../utils/nifcIncidents.js';
import { KM_PER_ARC_DEGREE, sphericalCapBoxes } from '../utils/tafForecast.js';
import type { BoundingBox } from '../utils/geohash.js';
import { isInUS } from '../utils/geography.js';
import { foreignPlacesInCircle } from '../utils/nifcBorder.js';
import { isInTerritoryWithoutNifc, isInWesternAleutians } from '../utils/nwsJurisdiction.js';
import { logger } from '../utils/logger.js';
import { errorTextForCaller } from '../errors/ApiError.js';
import { buildFireDangerSection } from './fireDangerSection.js';
import {
  FIRMS_PRODUCTS,
  satelliteDisplayName,
  canCheckLastModified,
  canCheckMaxDate,
  classifyLastModified,
  classifyMaxDate
} from '../utils/firmsProducts.js';
import {
  pickRegionFile,
  filterByRadius,
  olderDetections,
  clusterDetections,
  MAX_RADIUS_DETECTIONS,
  type OlderDetections
} from '../utils/firmsHotspots.js';
import type { FIRMSDetection, FIRMSCluster, FIRMSProduct, FIRMSRegionFile } from '../types/firms.js';
import type { NIFCIncidentResponse, WildfireInfo } from '../types/wildfire.js';

interface WildfireArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  radius?: number; // search radius in km (default: 100)
  source?: 'auto' | 'nifc' | 'firms';
  day_range?: number; // FIRMS keyed path only: days of detection history (1-5, default 1)
  detail?: 'summary' | 'standard' | 'full';
}

type HandlerResult = { content: Array<{ type: string; text: string }>; isError?: boolean };

/** A rendered report plus whether its data fetch failed as a whole. */
type RenderOutcome = { text: string; failed: boolean };

/**
 * Country codes NIFC/WFIGS actually publishes incidents for — the criterion
 * is WFIGS *coverage*, not political status, so this is evidence-gated
 * rather than "every US territory".
 *
 * Verified live against the WFIGS ArcGIS services on 2026-08-14. Distinct
 * `POOState` values over the all-years layers
 * (`WFIGS_Interagency_Perimeters`, `WFIGS_Incident_Locations`) carry
 * `US-PR` (4 perimeters), `US-VI` (5) and `US-GU` (90); `US-AS` (American
 * Samoa) and `US-MP` (Northern Mariana Islands) return **zero** rows in
 * either layer, so they are deliberately excluded and route to FIRMS
 * satellite detections, which is the honest answer where WFIGS has nothing
 * to say. OSM answers `us` for both, so the code alone cannot tell them:
 * `isInTerritoryWithoutNifc` decides by place, before any code.
 */
const NIFC_COVERED_COUNTRIES = new Set(['us', 'pr', 'vi', 'gu']);

/**
 * Render the containment line, bar included.
 *
 * The whole indicator is gated on the value, not just the number: a bar beside
 * "not reported" would delegate the judgement the code just declined to make.
 *
 * The bar is the completed tenths of the *printed* figure, so a full bar means
 * the printed figure is `100%`, an empty bar means it is below `10%`, and each
 * cell is a completed ten percent. `repeat` receives `0..10` by construction,
 * because parseContainment has already confined the value to [0, 100].
 */
function formatContainmentLine(containment: number | null): string {
  if (containment === null) {
    return `**Containment:** not reported\n`;
  }
  const shown = displayValue(containment, 0);
  const cells = Math.floor(shown / 10);
  const visual = '█'.repeat(cells) + '░'.repeat(10 - cells);
  return `**Containment:** ${shown.toFixed(0)}% ${visual}\n`;
}

/**
 * Render the `X km (Y mi)` distance fragment — the fragment only, so a caller
 * that appends a bearing keeps its own separator.
 *
 * The miles figure is derived from the *displayed* kilometres, not the raw
 * measurement, so two fires printing the same km print the same miles.
 *
 * Two decimals is what makes the miles figure an injective function of the
 * displayed kilometres: adjacent displayed km differ by 0.1 km = 0.0621 mi,
 * and a 0.01 mi grid cannot collapse two values 0.062 apart. Since the danger
 * tier is also a function of the displayed km, no printed miles figure can
 * span two tiers — at every seam, by construction. One decimal fails exactly
 * this: `50.0` and `50.1 km` both print `31.1 mi`, under CAUTION and
 * AWARENESS respectively.
 */
function formatDistanceFigure(km: number): string {
  const shownKm = displayValue(km, 1);
  return `${shownKm.toFixed(1)} km (${kmToMiles(shownKm).toFixed(2)} mi)`;
}

/** The line beneath `**Distance:**` naming what the distance was measured to. */
function formatDistanceBasisLine(fire: WildfireInfo): string {
  switch (fire.distanceBasis) {
    case 'perimeter':
      return fire.distance === 0
        ? `**Measured to:** the mapped fire perimeter — this location is inside it\n`
        : `**Measured to:** nearest edge of the mapped fire perimeter\n`;
    case 'origin':
      return `**Measured to:** reported point of origin (NIFC published no usable perimeter)\n`;
    case 'unlocated':
      return `**Measured to:** not available — NIFC published neither a perimeter nor a point of origin\n`;
  }
}

/**
 * The Safety Assessment line for wildfires with no published location. They
 * select no tier, because a tier is a claim about a distance, so the section
 * must say they exist and that it is not an all-clear.
 */
function formatUnlocatedWildfireLine(names: string[]): string {
  const n = names.length;
  const shown = names.slice(0, 5).join(', ');
  const more = n > 5 ? ` and ${n - 5} more` : '';
  const one = n === 1;
  return `⚠️ ${n} wildfire${one ? '' : 's'} in this search area ${one ? 'has' : 'have'} no published location (${shown}${more}). ` +
    `${one ? 'Its' : 'Their'} distance is unknown and is not reflected in any tier above. ` +
    `Do not read this section as an all-clear.\n`;
}

/**
 * The Safety Assessment line for located fires that are long unreported (`isLongUnreported`),
 * nearest first. They select no tier, so the section must name them and say why: a missing
 * containment figure is not evidence that a fire is out. It claims no "nearest", because a cut
 * page holds only what was returned (G208).
 */
function formatLongUnreportedLine(fires: LocatedFire[]): string {
  const n = fires.length;
  const shown = fires.slice(0, 5)
    .map(f => `${f.name}, ${displayValue(f.distance, 1).toFixed(1)} km`)
    .join('; ');
  const more = n > 5 ? ` and ${n - 5} more` : '';
  const one = n === 1;
  return `⚠️ ${n} wildfire${one ? '' : 's'} in this search area (${shown}${more}) ${one ? 'does' : 'do'} not set a danger level: ` +
    `${one ? 'it' : 'each'} was discovered more than 30 days ago, is under 1,000 acres, and has no published containment figure. ` +
    `${one ? 'It' : 'They'} can still be burning. The 30-day and 1,000-acre limits are this server's own.\n`;
}

/** An outlined fire inside the radius, with the distance it sorts on. */
type OutlinedFire = {
  fire: WildfireInfo;
  distance: number | null;
  irwinIds: string[];
  /**
   * The figure without the lower one of the incident list: that of the outline row, but for a fire whose place came
   * from the incident list too. `fire.containment` is never higher.
   */
  ownContainment: number | null;
};

/** Everything the NIFC renderers read, decided before any text is written. */
interface NIFCAnswer {
  /** The one clock reading of this answer, so a printed day count and the age rule agree. */
  nowMs: number;
  radius: number;
  timezone: string;
  detail: 'summary' | 'standard' | 'full';
  /** Outlines in range, nearest first, unlocated last. */
  outlined: OutlinedFire[];
  /** Reports in range with no outline; empty when the incident read failed. */
  reports: ReportedFireSelection;
  incidentsFailed: boolean;
  /** What the incident list says about each IRWIN id; empty when the incident read failed. */
  incidentFacts: Map<string, FireAgeFacts[]>;
  /** The incident page was cut, so its nearest row is only the nearest returned (G208). */
  incidentsTruncated: boolean;
  /** The outline page was cut, so its nearest row is only the nearest returned (G208). */
  outlinesTruncated: boolean;
  /** Either layer's page was cut. */
  truncated: boolean;
  /** The line on places in the circle that NIFC does not cover (`formatCoverageGap`). */
  coverageGap: string | undefined;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** What is known of the place asked about; the values are at `formatNIFCWildfire`. */
type NIFCCoverage = 'covered' | 'outside' | 'unconfirmed' | 'no-country';

type IncidentRead = { ok: true; response: NIFCIncidentResponse } | { ok: false };

const INCOMPLETE_LINE = `*Results may be incomplete — the fire data service truncated the response.*\n`;
/** Fixed text: the service has already logged why the read failed. */
const INCIDENTS_FAILED_LINE =
  `⚠️ The list of fires without a mapped outline could not be read, so fires may be missing from this report. ` +
  `This is not an all-clear.\n`;
const NOT_ALL_CLEAR_LINE = `This is not an all-clear.\n`;
const NO_LEVEL_LINE = `ℹ️ **No danger level was set.** This is not an all-clear.\n`;

/**
 * Read the incident list for every box, settling to a value. One failed box fails the whole read.
 * The failure is handled the moment it happens, so it can never be an unhandled rejection while
 * the outlines are still awaited (G202).
 */
async function readIncidentLocations(nifcService: NIFCService, boxes: readonly BoundingBox[]): Promise<IncidentRead> {
  try {
    const pages = await Promise.all(
      boxes.map(box => nifcService.queryIncidentLocations(box.minLon, box.minLat, box.maxLon, box.maxLat))
    );
    return { ok: true, response: joinIncidentPages(pages) };
  } catch {
    return { ok: false };
  }
}

/** What the two lists may lack, each as its own paragraph. */
function formatListGapLines(answer: NIFCAnswer): string[] {
  return [
    ...(answer.truncated ? [INCOMPLETE_LINE] : []),
    ...(answer.incidentsFailed ? [INCIDENTS_FAILED_LINE] : [])
  ];
}

/** The lines that say what this answer may lack, places that NIFC does not cover included. */
function formatGapLines(answer: NIFCAnswer): string[] {
  return [...formatListGapLines(answer), ...(answer.coverageGap === undefined ? [] : [answer.coverageGap])];
}

/**
 * The line on places in the circle that NIFC does not cover, or `undefined` for a circle that it covers whole. The place
 * asked about counts before the land across a border, and that before a place with no known country. "Or nearly": the
 * border is a sketch that errs towards this line.
 */
function formatCoverageGap(latitude: number, longitude: number, radius: number, isCountryKnown: boolean): string | undefined {
  const advice = `Use \`source: "firms"\` for satellite fire detections in the whole circle.\n`;
  if (isInTerritoryWithoutNifc(latitude, longitude)) {
    return `⚠️ This location appears to be outside the area that NIFC covers, so fires near it can be missing from this report. ${advice}`;
  }
  const places = foreignPlacesInCircle(latitude, longitude, radius);
  if (places.length === 0) {
    return isCountryKnown ? undefined
      : `⚠️ No country is known for this location, so it could not be confirmed as inside NIFC coverage, and fires in this circle can be missing from this report. ${advice}`;
  }
  const names = [places.slice(0, -1).join(', '), ...places.slice(-1)].filter(text => text !== '').join(' and ');
  return `⚠️ This search circle reaches or nearly reaches ${names}. NIFC lists no fires there, so any would be missing from this report. ${advice}`;
}

/**
 * "N additional" below a capped list, or nothing when the list is whole. `ofReturned`: the page
 * was cut, so the rows shown are the nearest returned, not the nearest (G208). `hasUnlocated`:
 * some row has no distance, and those sort last, so a hidden row may be nearer than any shown:
 * the note then says how many of the returned rows are shown and claims no order.
 */
function formatRemainderNote(
  total: number,
  shown: number,
  detail: NIFCAnswer['detail'],
  ofReturned: boolean,
  hasUnlocated: boolean
): string {
  if (total <= shown) return '';
  const remaining = total - shown;
  const showing = hasUnlocated
    ? `${shown} of ${total} returned`
    : `nearest ${shown}${ofReturned ? ' returned' : ''}`;
  const hint = detail === 'full' ? '' : ` only — use detail="full" for more`;
  return `\n*Note: ${remaining} additional fire${remaining > 1 ? 's' : ''} found within radius (showing ${showing}${hint})*\n`;
}

/** One line for a reported fire of 10 acres or more. The size is the figure it was banded on. */
function formatNamedReport(fire: ReportedFire, timezone: string): string {
  const name = `**${fire.name}**${fire.isComplex ? ' (incident complex)' : ''}`;
  const acres = displayValue(fire.acres ?? 0, 1);
  const facts = [
    `${acres} acres (${(acres * 0.404686).toFixed(0)} hectares)`,
    fire.distance === null ? 'distance not reported' : formatDistanceFigure(fire.distance),
    fire.containment === null
      ? 'containment not reported'
      : `${displayValue(fire.containment, 0)}% contained`,
    fire.discoveryDate === null
      ? 'discovery date not reported'
      : `discovered ${formatNamedDate(fire.discoveryDate, zoneAtInstant(timezone, fire.discoveryDate.getTime()))}`,
    ...(fire.typeReported ? [] : ['type not reported'])
  ];
  return `- ${name} — ${facts.join(', ')}\n`;
}

/** Where and how old the nearest small report is, and how many have no location at all. */
function formatNearestSmall(small: ReportedFire[], ofReturned: boolean): string {
  const nearest = small[0];
  if (nearest.distance === null) {
    return small.length === 1 ? `It has no published location.` : `None has a published location.`;
  }

  const unlocated = small.filter(f => f.distance === null).length;
  const subject = `The nearest${ofReturned ? ' returned' : ''}${unlocated > 0 ? ' with a published location' : ''}`;
  // A date in the future is an upstream error, not an age.
  const ageMs = nearest.discoveryDate === null ? -1 : Date.now() - nearest.discoveryDate.getTime();
  const age = ageMs < 0
    ? `, with no usable discovery date`
    : `, and was discovered ${formatObservationAge(Math.round(ageMs / 60000))}`;
  const rest = unlocated > 0
    ? ` ${unlocated} ${unlocated === 1 ? 'has' : 'have'} no published location.`
    : '';
  return `${subject} is ${formatDistanceFigure(nearest.distance)} away, to its reported point of origin${age}.${rest}`;
}

/** The one paragraph for reports under 10 acres or with no size. They are counted, not named. */
function formatSmallReportCount(answer: NIFCAnswer): string {
  const { small } = answer.reports;
  return `${small.length} smaller or unsized report${small.length === 1 ? '' : 's'} (under 10 acres, or no size published). ` +
    `${formatNearestSmall(small, answer.incidentsTruncated)} A new fire often has no size yet.\n`;
}

/** The fires NIFC reports without an outline: named ones listed, small ones counted. */
function formatReportedSection(answer: NIFCAnswer): string {
  const { named, small } = answer.reports;
  let output = `## Fires reported without a mapped outline\n\n`;
  output += `Distances are to the reported point of origin. The edge of a large fire can be nearer. `;
  output += `Fires of 10 acres or more are listed by name; that limit is this server's own.\n`;

  if (named.length > 0) {
    const shown = named.slice(0, maxFiresToShow(answer.detail));
    output += `\n${shown.map(f => formatNamedReport(f, answer.timezone)).join('')}`;
    output += formatRemainderNote(
      named.length, shown.length, answer.detail, answer.incidentsTruncated, named.some(f => f.distance === null)
    );
  }
  if (small.length > 0) {
    output += `\n${formatSmallReportCount(answer)}`;
  }
  return output;
}

/** Fires listed per layer: 5, or 25 at detail="full" (capped, never unbounded). */
function maxFiresToShow(detail: NIFCAnswer['detail']): number {
  return detail === 'full' ? 25 : 5;
}

/**
 * The answer when no outline is in range. The first match wins, and the all-clear is last:
 * it needs no report, coverage not in doubt for the whole circle, and two successful, complete reads. A truncated
 * outline page is not covered by the incident list, because a fire whose origin lies outside
 * the box is in the outline layer's answer only.
 */
function formatNoOutlineAnswer(
  answer: NIFCAnswer,
  coverage: NIFCCoverage
): string {
  const { radius, reports: { named, small } } = answer;
  const gaps = formatGapLines(answer).map(line => `${line}\n`).join('');
  // The two answers on coverage say that in their own words, and name the satellites themselves.
  const listGaps = formatListGapLines(answer).map(line => `${line}\n`).join('');

  if (named.length > 0) {
    return `🔥 **Found ${named.length} wildfire${named.length === 1 ? '' : 's'} of 10 acres or more reported without a mapped outline**\n\n` +
      gaps + formatReportedSection(answer) + formatSafetyAssessment(answer);
  }

  if (small.length > 0) {
    const headline = answer.truncated
      ? `**No wildfire of 10 acres or more was returned within ${radius} km, but the answer is incomplete.**`
      : `**No wildfire of 10 acres or more is reported within ${radius} km.**`;
    return `${headline}\n\n${gaps}${formatSmallReportCount(answer)}\n${NOT_ALL_CLEAR_LINE}`;
  }

  if (coverage === 'outside') {
    // Forced `source: "nifc"` outside NIFC coverage. An empty result here
    // means "this authority does not track fires at this location", which
    // is emphatically not an all-clear — so no ✅ and no "currently clear"
    // sentence (F3/D3). The override is deliberate, so disclose rather
    // than error or silently swap sources.
    return `**NIFC/WFIGS tracks wildfire incidents in the United States and its ` +
      `territories only, and this location appears to be outside that coverage.**\n\n` +
      listGaps +
      `No incidents were returned — but that is an absence of coverage, not an ` +
      `all-clear. There may be active fires here that NIFC does not report.\n\n` +
      `Use \`source: "firms"\` (or omit \`source\`) for NASA FIRMS satellite fire ` +
      `detections, which are global.\n`;
  }

  if (coverage === 'unconfirmed') {
    // The country lookup failed and the point sits inside the isInUS boxes
    // (for forced `nifc`, also the western-Aleutians box), which also hold
    // southern Canada and the Mexican border cities. NIFC
    // answers a bounding-box query with an empty list whether or not it
    // covers the point, so the empty list is not an all-clear: no ✅ and no
    // "currently clear" sentence. Name the global source only — never
    // "omit source", which would re-run the same failed routing.
    return `**No incidents were returned within ${radius} km, but this location could not be ` +
      `confirmed as inside NIFC coverage.**\n\n` +
      listGaps +
      `The country lookup failed, so the server could not confirm that this point is in ` +
      `the United States or a territory NIFC/WFIGS tracks. An empty answer here is not an ` +
      `all-clear.\n\n` +
      (answer.incidentsFailed
        ? ''
        : `If this location is in the United States, no NIFC-tracked incident was found within ${radius} km. `) +
      `Small fires or very recent ignitions may not yet be included.\n\n` +
      `Use \`source: "firms"\` for NASA FIRMS satellite fire detections, which are global.\n`;
  }

  if (answer.incidentsFailed) {
    return `**No mapped fire was found within ${radius} km.**\n\n${formatGapLines(answer).join('\n')}`;
  }

  if (answer.truncated) {
    return `**No wildfire was returned within ${radius} km, but the answer is incomplete.**\n\n` +
      `${gaps}${NOT_ALL_CLEAR_LINE}`;
  }

  const note = `**Note:** This data includes active wildfires and prescribed burns tracked by the National Interagency Fire Center. Small fires or very recent ignitions may not yet be included.\n`;

  if (answer.coverageGap !== undefined) {
    return `**No wildfire is in NIFC's list for the part of this circle that NIFC covers (radius ${radius} km).**\n\n` +
      `${gaps}${NOT_ALL_CLEAR_LINE}\n${note}`;
  }

  return `✅ **No active wildfires found within ${radius} km**\n\n` +
    `The area is currently clear of reported wildfire activity.\n\n` +
    note;
}

/** The answer when at least one outline is in range: the outlines, then the reports without one. */
function formatOutlinedAnswer(answer: NIFCAnswer): string {
  const { outlined, reports } = answer;
  const fireCount = outlined.length;
  const wildfireCount = outlined.filter(f => f.fire.type === 'Wildfire').length;
  const prescribedCount = outlined.filter(f => f.fire.type === 'Prescribed Fire').length;
  const unknownCount = outlined.filter(f => f.fire.type === 'Unknown').length;
  const reportCount = reports.named.length + reports.small.length;

  let output = `🔥 **Found ${fireCount} active fire${fireCount > 1 ? 's' : ''}**\n`;
  if (wildfireCount > 0) {
    output += `   - ${wildfireCount} wildfire${wildfireCount > 1 ? 's' : ''}\n`;
  }
  if (prescribedCount > 0) {
    output += `   - ${prescribedCount} prescribed burn${prescribedCount > 1 ? 's' : ''}\n`;
  }
  if (unknownCount > 0) {
    output += `   - ${unknownCount} fire${unknownCount > 1 ? 's' : ''} of unknown type\n`;
  }
  if (reportCount > 0) {
    output += `   - Not in this count: ${reportCount} fire${reportCount > 1 ? 's' : ''} reported without a mapped outline (see below)\n`;
  }
  output += formatGapLines(answer).map(line => `\n${line}`).join('');
  output += `\n`;

  // Show details for nearest fires; the remainder note stays accurate at every level.
  const shown = outlined.slice(0, maxFiresToShow(answer.detail));
  for (const { fire } of shown) {
    output += formatFireDetails(fire, answer.timezone, answer.nowMs);
  }
  output += formatRemainderNote(
    outlined.length, shown.length, answer.detail, answer.outlinesTruncated, outlined.some(f => f.distance === null)
  );

  if (reportCount > 0) {
    output += `\n${formatReportedSection(answer)}`;
  }
  return output + formatSafetyAssessment(answer);
}

/** A fire the Safety Assessment covers: an outline that is not a prescribed burn, or a named report. */
interface AssessedFire {
  name: string;
  distance: number | null;
  containment: number | null;
  /** As in `OutlinedFire`; the same as `containment` for a report. */
  ownContainment: number | null;
  /** True for a report with no outline, whose distance is to its point of origin. */
  reported: boolean;
  /** True for an outline of unknown type, assessed as a wildfire. */
  untypedOutline: boolean;
  /** Old, small and with no containment figure (`isLongUnreported`): named, but selects no tier. */
  longUnreported: boolean;
  /** Its entry is printed above: it is within the display limit of its own list. */
  shown: boolean;
  /** True for an outline measured to its reported point of origin, which only its entry says. */
  originFallback: boolean;
}

type LocatedFire = AssessedFire & { distance: number };

/** Every outline but a prescribed burn, and the named reports: nearest first, the outline first on a tie, unlocated last. */
function assessedFires(answer: NIFCAnswer): AssessedFire[] {
  const limit = maxFiresToShow(answer.detail);
  const fires: AssessedFire[] = [
    ...answer.outlined
      // Before the filter: the entries shown are the first of all outlines, planned burns included.
      .map((f, i) => ({ ...f, shown: i < limit }))
      .filter(f => f.fire.type !== 'Prescribed Fire')
      .map(f => ({
        name: f.fire.name,
        distance: f.distance,
        containment: f.fire.containment,
        ownContainment: f.ownContainment,
        reported: false,
        untypedOutline: f.fire.type === 'Unknown',
        // The largest published size, not the printed one: NIFC's mapped and reported sizes
        // can disagree, and a mix-up must not hide a large fire.
        // The incident list's own row for the fire can hold a figure the outline row lacks.
        longUnreported: isLongUnreported({ ...f.fire, acres: f.fire.largestAcres }, answer.nowMs)
          && !f.irwinIds.some(id => answer.incidentFacts.get(id)?.some(facts => keepsLevel(facts, answer.nowMs))),
        shown: f.shown,
        originFallback: f.fire.distanceBasis === 'origin'
      })),
    ...answer.reports.named
      .map((f, i) => ({
        name: f.name,
        distance: f.distance,
        containment: f.containment,
        ownContainment: f.containment,
        reported: true,
        untypedOutline: false,
        longUnreported: isLongUnreported(f, answer.nowMs),
        shown: i < limit,
        originFallback: false
      }))
  ];
  // Stable, so concatenation order decides a tie and the order of unlocated fires.
  return fires.sort((a, b) => {
    if (a.distance === null) return b.distance === null ? 0 : 1;
    if (b.distance === null) return -1;
    return a.distance - b.distance;
  });
}

/**
 * Exclude on the *displayed* containment: the report prints `toFixed(0)`, so a fire at 99.6%
 * renders `100%` and must not drive the tier — otherwise the report shows `100%` contained and
 * `EXTREME DANGER` together. This is deliberately the one less-cautious edge in the
 * band-rounding sequence (design plan, "Containment").
 *
 * A null containment counts as uncontained: an unknown containment is not evidence of
 * containment. It can drive the tier unless the fire is also long unreported, which
 * formatSafetyAssessment tests apart, so such a fire is never called contained.
 */
function isDisplayedUncontained(fire: AssessedFire): boolean {
  return !isShownContained(fire.containment);
}

/** The tier text for the nearest wildfire that can set a level, at its displayed distance. */
function formatDangerTier(shownKm: number, radius: number): string {
  if (shownKm <= 5) {
    return `⚠️ **EXTREME DANGER** - Wildfire within 5 km\n` +
      `- Evacuate immediately if advised by authorities\n` +
      `- Monitor local emergency alerts\n` +
      `- Have evacuation plan ready\n`;
  }
  if (shownKm <= 25) {
    return `🟠 **HIGH ALERT** - Wildfire within 25 km\n` +
      `- Monitor fire conditions closely\n` +
      `- Prepare for possible evacuation\n` +
      `- Watch for smoke and changing conditions\n`;
  }
  if (shownKm <= 50) {
    return `🟡 **CAUTION** - Wildfire within 50 km\n` +
      `- Be aware of smoke and air quality impacts\n` +
      `- Monitor local news and fire updates\n`;
  }
  return `ℹ️ **AWARENESS** - Wildfire detected within ${radius} km\n` +
    `- Stay informed about fire progression\n` +
    `- Air quality may be affected by smoke\n`;
}

/** The all-contained sentence, claiming no more than the assessment covers. */
function formatAllContainedLine(scoped: boolean, partial: boolean): string {
  if (scoped) {
    return `ℹ️ All wildfires included in this assessment are 100% contained.${partial ? ' The list is incomplete.' : ''}\n`;
  }
  return partial
    ? `ℹ️ All fires listed are 100% contained, but the list is incomplete.\n`
    : `ℹ️ All fires within radius are 100% contained.\n`;
}

/**
 * Safety recommendations based on the nearest wildfire that can set a level, outlined or
 * reported by name. A fire whose containment *displays* as fully contained — however close —
 * does not drive the escalation tier (F3). Nor does a long-unreported one (old, small, no
 * containment figure), but it can still be burning: it is always named here, it is never called
 * contained, and with no tier it gives "no danger level" in place of any all-contained text. A
 * small or unsized report never drives it: most are dispatch records near zero acres, so the
 * section says that they are outside the level. An outline of unknown type is assessed as a
 * wildfire, and a line says so when it sets the level: leaving out a fire that may be burning is
 * the worse mistake. A prescribed burn is not assessed. The fire that sets the level is named
 * here when its entry is past the display limit, with the basis of its distance when that is
 * the reported origin, because the entry that says so is not printed.
 * Empty when there is no fire to assess.
 */
function formatSafetyAssessment(answer: NIFCAnswer): string {
  const fires = assessedFires(answer);
  if (fires.length === 0) return '';

  const { radius, reports: { small } } = answer;
  const partial = answer.incidentsFailed || answer.truncated;
  // A planned burn or a small report is in range, at any distance, and this section does not
  // assess it, or the circle leaves the area of the list. "All fires" and "nearest fire" would
  // then claim too much, so the sentences are limited to the fires assessed.
  const scoped = small.length > 0 || answer.coverageGap !== undefined || answer.outlined.some(f => f.fire.type === 'Prescribed Fire');

  // Only a located fire can select a tier: a tier is a claim about a
  // distance, and an unlocated fire has none (GOTCHAS G68). A long-unreported fire
  // is passed over too, and the line below names it.
  const located = fires.filter((f): f is LocatedFire => f.distance !== null);
  const tierFire = located.find(f => isDisplayedUncontained(f) && !f.longUnreported);
  const longUnreported = located.filter(f => f.longUnreported);
  const unlocated = fires.filter(f => f.distance === null);
  const blocks: string[] = [];

  if (tierFire) {
    // Located fires sort first, so fires[0] is located whenever a tier fire exists;
    // the null check narrows the type and is never the deciding term.
    const nearest = fires[0];
    // The nearest may instead be a long-unreported fire, which the sentence must never call contained.
    if (nearest !== tierFire && nearest.distance !== null && !isDisplayedUncontained(nearest)) {
      // An incomplete answer cannot prove which fire is nearest, whatever else is in range.
      const subject = scoped || partial ? 'Nearest wildfire included in this assessment' : 'Nearest fire';
      blocks.push(`ℹ️ ${subject} (${nearest.name}, ${nearest.distance.toFixed(1)} km) is 100% contained and excluded from the danger assessment.\n`);
    }
    // Band on the number the report prints, not the raw measurement, so two reports
    // cannot show the same `5.0 km` under different tiers. `<=` because the sentence
    // printed says "within 5 km", which includes 5.0. The raw windows that display at a
    // threshold are asymmetric (`toFixed` on exact halves, G36): derive them.
    const shownKm = displayValue(tierFire.distance, 1);
    blocks.push(formatDangerTier(shownKm, radius));
    if (!tierFire.shown) {
      blocks.push(`The fire that sets this level is ${tierFire.name}, ${shownKm.toFixed(1)} km away. Its entry is not among those listed above.\n`);
    }
    if (tierFire.untypedOutline) {
      blocks.push(`The fire that sets this level has no recognized type in these results. It is assessed as a wildfire.\n`);
    }
    if (tierFire.originFallback && !tierFire.shown) {
      blocks.push(`NIFC published no usable perimeter for this fire. Its distance is to the reported point of origin, and its edge can be nearer.\n`);
    }
    if (tierFire.reported) {
      blocks.push(`The fire that sets this level has no mapped outline. Its distance is to the reported point of origin, and its edge can be nearer.\n`);
    }
    // A nearer fire whose outline says 100% and whose incident row says less can set the level in place
    // of this one. It would be named by the lines above, so it keeps its name and their notes here.
    const displaced = located.find(f => !isShownContained(f.ownContainment) && !f.longUnreported);
    if (displaced !== undefined && displaced !== tierFire && !displaced.shown) {
      blocks.push(formatDisplacedFireLine(displaced));
    }
  } else if (longUnreported.length > 0) {
    blocks.push(NO_LEVEL_LINE);
  } else if (!unlocated.some(isDisplayedUncontained)) {
    // Wildfires are present but every one is 100% contained. Still
    // surface the section — omitting it would hide that fires exist
    // nearby — pinned at the lowest (AWARENESS) tier.
    blocks.push(`ℹ️ **AWARENESS**\n` +
      formatAllContainedLine(scoped, partial) +
      `- Stay informed about fire progression\n` +
      `- Air quality may be affected by smoke\n`);
  }
  // Otherwise an unlocated wildfire is not displayed-contained: no tier and no
  // all-contained line. The unlocated line names it.
  if (longUnreported.length > 0) {
    blocks.push(formatLongUnreportedLine(longUnreported));
  }
  if (unlocated.length > 0) {
    blocks.push(formatUnlocatedWildfireLine(unlocated.map(f => f.name)));
  }
  if (smallReportsNeedNote(small, tierFire?.distance)) {
    blocks.push(`Smaller or unsized reports listed above are not part of this assessment.\n`);
  }

  return `\n## Safety Assessment\n\n${blocks.join('\n')}\n`;
}

/** The fire that would set the level without the lower figures of the incident list. The feed's name never starts the line (G203). */
function formatDisplacedFireLine(fire: LocatedFire): string {
  let line = `Another wildfire, ${fire.name}, ${displayValue(fire.distance, 1).toFixed(1)} km away, is not reported as contained either. Its entry is not among those listed above.`;
  if (fire.reported || fire.originFallback) {
    line += fire.reported ? ' It has no mapped outline.' : ' NIFC published no usable perimeter for it.';
    line += ' Its distance is to the reported point of origin, and its edge can be nearer.';
  }
  if (fire.untypedOutline) line += ' It has no recognized type in these results.';
  return `${line}\n`;
}

/** True when a small report may be nearer than the fire that set the level, or nothing set one. */
function smallReportsNeedNote(small: ReportedFire[], tierKm: number | undefined): boolean {
  if (small.length === 0) return false;
  if (tierKm === undefined) return true;
  return small.some(f => f.distance === null || displayValue(f.distance, 1) < displayValue(tierKm, 1));
}

export async function handleGetWildfireInfo(
  args: unknown,
  nifcService: NIFCService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  firmsService?: FIRMSService,
  nominatimService?: NominatimService,
  effisService?: EffisService
): Promise<HandlerResult> {
  // An unknown `source` is refused first, before the location lookup and before
  // any request.
  const source = validateSource((args as WildfireArgs | undefined)?.source, WILDFIRE_SOURCES, 'get_wildfire_info') ?? 'auto';

  // Resolve location from coordinates, a saved location name, or a geocoded city name
  const resolved = await resolveLocationAsync(args as WildfireArgs, locationStore, geocodingService);
  const { latitude, longitude } = resolved;

  // Output verbosity: 'full' lifts the fire display cap to 25 (not unbounded).
  const detail = validateDetail((args as WildfireArgs)?.detail);

  // Validate radius parameter
  let radius = (args as WildfireArgs)?.radius ?? 100; // default 100 km
  if (typeof radius !== 'number' || isNaN(radius) || !isFinite(radius)) {
    radius = 100;
  }
  // Clamp to valid range (1-500 km)
  radius = Math.max(1, Math.min(radius, 500));

  // Validate day_range (FIRMS keyed path only; the NIFC path ignores it).
  // Same tolerant clamping contract as radius: invalid → default.
  let dayRange = (args as WildfireArgs)?.day_range ?? 1;
  if (typeof dayRange !== 'number' || isNaN(dayRange) || !isFinite(dayRange)) {
    dayRange = 1;
  }
  dayRange = Math.max(1, Math.min(Math.round(dayRange), 5));

  // --- Country routing (D1/D2) ---
  let reverseLookupFailed = false;
  let useFirms: boolean;
  // Only meaningful on a NIFC render: does this point look like somewhere
  // NIFC/WFIGS has no coverage at all? Drives the empty-result disclosure
  // instead of an affirmative all-clear (F3/D3).
  let outsideNifcCoverage = false;
  // Also only meaningful on a NIFC render: the country lookup failed and the
  // point is inside the isInUS boxes (for forced `nifc`, also the
  // western-Aleutians box), so NIFC was asked on geography alone.
  // The boxes are a routing heuristic (G53) and hold Toronto, Vancouver and the
  // Mexican border cities, so an empty answer here is not evidence of coverage:
  // a failed lookup is an unknown country, and an unknown country backs no
  // coverage claim. Drives the "unconfirmed" disclosure instead of the
  // all-clear. A lookup that succeeded with no country (open water) sets
  // `hasNoCountry` instead; an absent service (test harnesses) sets neither.
  let unconfirmedNifcCoverage = false;
  let hasNoCountry = false;

  if (source === 'firms') {
    // Explicit override — works anywhere, including the US (satellite
    // detections often appear before an incident is catalogued in WFIGS).
    useFirms = true;
  } else if (isInTerritoryWithoutNifc(latitude, longitude)) {
    // The place decides, so the country is not looked up: OSM answers `us` here, and NIFC publishes no fires.
    useFirms = source !== 'nifc';
    // Also read when there is no FIRMS service and `auto` falls through to NIFC.
    outsideNifcCoverage = true;
  } else if (source === 'nifc') {
    // Explicit override — honoured as asked (no cross-fallback), but the
    // point may be somewhere WFIGS simply does not track incidents. Resolve
    // the country anyway (cached, country-level) so an empty result can
    // disclose that rather than print a green checkmark over a live fire.
    useFirms = false;
    const { countryCode, lookupFailed } = await resolveCountryCode(
      resolved.country_code,
      latitude,
      longitude,
      nominatimService
    );
    reverseLookupFailed = lookupFailed;
    // isInUS's Alaska box stops at −180, so the islands west of 180°
    // (Amchitka, Kiska, Attu) need the second box. Both no-country terms read
    // the same value, because a point that is neither outside nor unconfirmed
    // prints the all-clear.
    const inNifcBoxes = isInUS(latitude, longitude) || isInWesternAleutians(latitude, longitude);
    outsideNifcCoverage = countryCode
      ? !NIFC_COVERED_COUNTRIES.has(countryCode)
      : !inNifcBoxes;
    // A failed lookup leaves countryCode null, so `outside` is exactly
    // !inNifcBoxes here and the two flags never hold together.
    unconfirmedNifcCoverage = lookupFailed && inNifcBoxes;
    hasNoCountry = nominatimService !== undefined && !countryCode && !lookupFailed;
  } else {
    const { countryCode, lookupFailed } = await resolveCountryCode(
      resolved.country_code,
      latitude,
      longitude,
      nominatimService
    );
    reverseLookupFailed = lookupFailed;

    // Route. The reverse answer wins over isInUS; "no country" (open
    // water, absent service, or a failed lookup) falls back to the
    // bounding boxes.
    if (countryCode) {
      // NIFC covers the US *and* the territories WFIGS publishes for
      // (Puerto Rico, the US Virgin Islands, Guam) — testing `!== 'us'`
      // regressed those to anonymous satellite hotspots even though WFIGS
      // carries named incidents there.
      useFirms = !NIFC_COVERED_COUNTRIES.has(countryCode);
    } else {
      // A western-Aleutians point with no country goes to FIRMS on purpose: it is global and makes no coverage claim.
      useFirms = !isInUS(latitude, longitude);
    }
    // Exactly the case where a failed lookup routes auto to NIFC. The isInUS
    // term is defence in depth: outside the boxes auto routes to FIRMS.
    unconfirmedNifcCoverage = lookupFailed && isInUS(latitude, longitude);
    hasNoCountry = nominatimService !== undefined && !countryCode && !lookupFailed;
  }

  // A FIRMS route without an injected FIRMSService (test harnesses) falls
  // through to the NIFC path — today's behavior, so no harness can crash.
  if (useFirms && !firmsService) {
    useFirms = false;
  }

  // Started here so it runs beside the FIRMS fetch. It never rejects, so it is safe to leave
  // unawaited when FIRMS fails.
  const fireDanger = useFirms && firmsService && effisService
    ? buildFireDangerSection(effisService, latitude, longitude)
    : undefined;

  const { text: report, failed } = useFirms && firmsService
    ? await formatFIRMSWildfire(firmsService, latitude, longitude, radius, dayRange, detail)
    : await formatNIFCWildfire(
      nifcService,
      latitude,
      longitude,
      radius,
      detail,
      outsideNifcCoverage ? 'outside' : unconfirmedNifcCoverage ? 'unconfirmed' : hasNoCountry ? 'no-country' : 'covered'
    );

  let output = report;
  if (fireDanger && !failed) {
    const section = await fireDanger;
    if (section) {
      output += `\n${section}\n`;
    }
  }

  const result = prependLocationLine({
    content: [
      {
        type: 'text',
        text: output
      }
    ],
    ...(failed ? { isError: true } : {})
  }, resolved);

  if (reverseLookupFailed) {
    result.content[0].text +=
      `\n*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*\n`;
  }

  return result;
}

/**
 * The US path: NIFC/WFIGS named incidents with acreage, containment, and the
 * containment-aware safety assessment. Each outlined fire is measured to its mapped
 * perimeter (zero inside it), else to its reported point of origin, else it is
 * listed as unlocated with no distance; the line beneath `**Distance:**` names
 * which. Fires NIFC reports without an outline follow in their own section.
 *
 * Both layers are contract sources. `failed` is true only when the catch replaced the
 * answer with the error block, which is the outline read's failure and never the incident
 * read's: that one is stated in the answer. The all-clear is the last branch of
 * `formatNoOutlineAnswer`, reached only when every reason to withhold it is absent.
 */
async function formatNIFCWildfire(
  nifcService: NIFCService,
  latitude: number,
  longitude: number,
  radius: number,
  detail: 'summary' | 'standard' | 'full',
  /**
   * What the answer may claim about NIFC coverage at this point. Found fires are true data and
   * render in every state.
   * - `'covered'`: the normal all-clear.
   * - `'outside'`: `source: "nifc"` was forced at a point NIFC does not
   *   cover (F3/D3): an all-clear must never stand in for "this authority
   *   has no data here".
   * - `'unconfirmed'`: the country lookup failed and only the isInUS boxes
   *   (for forced `nifc`, also the western-Aleutians box) routed here, so the
   *   point may be outside NIFC coverage. The empty
   *   answer is disclosed as unconfirmed, never as an all-clear.
   * - `'no-country'`: the lookup answered, with no country (sea beyond all territorial waters), so only the
   *   boxes routed here. They also hold the Gulf of California, so one line says so (`formatCoverageGap`).
   * Optional and trailing so every existing caller and test harness keeps
   * the `'covered'` path by construction.
   */
  coverage: NIFCCoverage = 'covered'
): Promise<RenderOutcome> {
  // Get timezone for proper time formatting
  const timezone = zoneNameFromCoords(latitude, longitude);

  let output = `# Wildfire Information Report\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  output += `**Search Radius:** ${radius} km (${(radius * 0.621371).toFixed(1)} miles)\n\n`;

  let failed = false;
  try {
    // One box that holds the whole search circle, or two that meet at 180 degrees (G283).
    const boxes = sphericalCapBoxes(latitude, longitude, radius / KM_PER_ARC_DEGREE);

    // Every request starts before any await. The outlines are awaited first, so their
    // failure reaches the catch without waiting for the incident list.
    const outlineRead = Promise.all(
      boxes.map(box => nifcService.queryFirePerimeters(box.minLon, box.minLat, box.maxLon, box.maxLat))
    );
    const incidentRead = readIncidentLocations(nifcService, boxes);
    const response = joinOutlinePages(await outlineRead);
    const features = response.features || [];
    // Awaited before the outlines are read, because a fire's type can come from this list. It
    // never rejects; a failed list gives no rows, so each outline keeps its own category.
    const incidents = await incidentRead;
    const incidentRows = incidents.ok ? incidents.response.features : [];
    const incidentCategories = incidentCategoriesById(incidentRows);
    const incidentFacts = incidentFactsById(incidentRows);

    // Measure and filter first, then branch on the filtered list (D3): a
    // response whose every feature lies beyond the radius is the no-fires
    // case (or the coverage disclosure), never a "Found 0 active fire" count.
    const firesWithDistance: OutlinedFire[] = [];

    for (const feature of features) {
      const attrs = feature.attributes;

      // Basis order: mapped perimeter → reported point of origin (of the row, else of the
      // incident list) → unlocated.
      // A fire is an area; the origin is a coordinate entered once and is
      // sometimes far from the fire, so it is only the fallback. `null` is
      // a refusal to measure, never a number (GOTCHAS G68).
      let origin = parseOrigin(attrs.attr_InitialLatitude, attrs.attr_InitialLongitude);
      const irwinIds = outlineIrwinIds(feature);
      const perimeterKm = distanceToPerimeterKm(latitude, longitude, feature.geometry?.rings);
      let fireDistance: number | null;
      let distanceBasis: WildfireInfo['distanceBasis'];
      // The two lists are read and cached apart, and can disagree. The lower figure is shown and decides:
      // with the higher one, a fire that burns could end in "all contained". An outline with no figure
      // keeps none, which counts as not contained.
      const outlineContainment = parseContainment(attrs.attr_PercentContained);
      const listedContainments = irwinIds
        .flatMap(id => incidentFacts.get(id) ?? [])
        .map(facts => facts.containment)
        .filter(value => value !== null);
      const containment = outlineContainment === null ? null : Math.min(outlineContainment, ...listedContainments);
      let ownContainment = outlineContainment;
      if (perimeterKm !== null) {
        fireDistance = perimeterKm;
        distanceBasis = 'perimeter';
      } else if (origin !== null) {
        fireDistance = calculateDistance(latitude, longitude, origin.latitude, origin.longitude);
        distanceBasis = 'origin';
      } else {
        // The incident list can have the place that this row lacks. A fire that both lists show as
        // 100% stays without a place: with one, the line that its distance is unknown, and that the
        // section is no all-clear, would go.
        const reported = isShownContained(containment) ? null : reportedPointOfOutline(irwinIds, incidentRows, latitude, longitude, radius);
        origin = reported;
        if (reported !== null) ownContainment = containment;
        fireDistance = reported === null ? null : reported.distance;
        distanceBasis = reported === null ? 'unlocated' : 'origin';
      }

      // Keep a located fire within the radius, and every unlocated fire:
      // an unknown distance is not evidence that the fire is far away.
      if (fireDistance === null || fireDistance <= radius) {
        if (fireDistance === null) {
          logger.warn('NIFC published no usable location for an incident', {
            incident: attrs.poly_IncidentName
          });
        }
        // Warn only when the value is present but unusable — a plain
        // null/undefined is the normal wire shape for a quarter of live rows,
        // and warning on it would emit ~50 lines per request on a healthy
        // feed. This is a data-quality event, not a security one, so no
        // securityEvent flag (unlike the FIRMS row cap below).
        if (attrs.attr_PercentContained != null && containment === null) {
          logger.warn('NIFC published an unusable containment value', {
            incident: attrs.poly_IncidentName,
            value: attrs.attr_PercentContained
          });
        }

        // An incident complex (CX) is several wildfires managed as one, so it
        // counts as a wildfire and can select a Safety Assessment tier.
        const { type, isComplex, overridesBurn } = outlineFireType(
          attrs.attr_IncidentTypeCategory,
          irwinIds.flatMap(id => incidentCategories.get(id) ?? [])
        );

        // The incident list can have a newer size than the outline row, so the largest report counts.
        const reportedAcres = largestAcres([
          attrs.attr_IncidentSize, ...irwinIds.flatMap(id => incidentFacts.get(id) ?? []).map(facts => facts.acres)
        ]);

        const fireInfo: WildfireInfo = {
          // One line, so a break in it cannot start a heading in any sentence that prints it.
          name: singleLineText(attrs.poly_IncidentName) ?? 'Unknown Fire',
          distance: fireDistance,
          distanceBasis,
          acres: parseAcres([attrs.poly_GISAcres, attrs.attr_FinalAcres, attrs.attr_CalculatedAcres]),
          largestAcres: largestAcres([
            attrs.poly_GISAcres, attrs.attr_FinalAcres, attrs.attr_CalculatedAcres, attrs.attr_IncidentSize
          ]),
          reportedAcres,
          containment,
          discoveryDate: parseDiscoveryDate(attrs.attr_FireDiscoveryDateTime),
          latitude: origin?.latitude,
          longitude: origin?.longitude,
          state: singleLineText(attrs.attr_POOState),
          county: singleLineText(attrs.attr_POOCounty),
          city: singleLineText(attrs.attr_POOCity),
          type,
          ...(isComplex ? { isComplex } : {}),
          ...(overridesBurn ? { overridesBurn } : {}),
          status: attrs.poly_FeatureStatus || 'Active'
        };

        firesWithDistance.push({
          fire: fireInfo,
          distance: fireDistance,
          irwinIds,
          ownContainment
        });
      }
    }

    // Sort by distance (nearest first), unlocated fires last. The sort is
    // stable, so unlocated fires keep the upstream order among themselves.
    firesWithDistance.sort((a, b) => {
      if (a.distance === null) return b.distance === null ? 0 : 1;
      if (b.distance === null) return -1;
      return a.distance - b.distance;
    });

    const answer: NIFCAnswer = {
      nowMs: Date.now(),
      radius,
      timezone,
      detail,
      outlined: firesWithDistance,
      reports: incidents.ok
        ? selectReportedFires({
          latitude, longitude, radius, outlines: features, incidents: incidentRows
        })
        : { named: [], small: [] },
      incidentsFailed: !incidents.ok,
      incidentFacts,
      incidentsTruncated: incidents.ok && Boolean(incidents.response.exceededTransferLimit),
      outlinesTruncated: Boolean(response.exceededTransferLimit),
      truncated: Boolean(response.exceededTransferLimit)
        || (incidents.ok && Boolean(incidents.response.exceededTransferLimit)),
      coverageGap: formatCoverageGap(latitude, longitude, radius, coverage !== 'no-country')
    };

    output += firesWithDistance.length === 0
      ? formatNoOutlineAnswer(answer, coverage)
      : formatOutlinedAnswer(answer);
  } catch (error) {
    failed = true;
    output += `❌ **Error retrieving wildfire data**\n\n`;
    output += `Unable to fetch fire information. This may be due to:\n`;
    output += `- Temporary service unavailability\n`;
    output += `- Network connectivity issues\n`;
    output += `- Service maintenance\n\n`;
    output += `Error details: ${errorTextForCaller(error)}\n`;
  }

  output += `\n---\n`;
  output += `*Data source: NIFC (National Interagency Fire Center) WFIGS*\n`;
  output += `*Wildfire data is updated throughout the day. Always consult official sources for evacuation orders and emergency information.*\n`;
  output += `*For active incidents and evacuation orders, visit: https://inciweb.nwcg.gov/*\n`;

  return { text: output, failed };
}

/**
 * Why a keyless product with no data is left out, in the not-every-satellite
 * note and the not-updating error. No date: the file gives none.
 */
const FIRMS_NO_DATA_TEXT = "no detections anywhere in NASA's 24-hour file";

/**
 * The global path: NASA FIRMS satellite heat detections, clustered and
 * framed honestly (D5) — these are hotspots, not managed incidents, so there
 * are no fire names, sizes, or containment percentages, and a no-detections
 * result never reads as all-clear. `failed` is true only when the outer catch
 * replaced the detection list with the error block; a rejected key whose
 * keyless fallback answers is a success.
 */
async function formatFIRMSWildfire(
  firmsService: FIRMSService,
  latitude: number,
  longitude: number,
  radius: number,
  dayRange: number,
  detail: 'summary' | 'standard' | 'full'
): Promise<RenderOutcome> {
  let output = `# Wildfire Information Report\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  output += `**Search Radius:** ${radius} km (${(radius * 0.621371).toFixed(1)} miles)\n`;
  output += `**Source:** NASA FIRMS satellite fire detections (VIIRS, near real-time)\n`;
  // The `**Satellites:**` line needs the fetch outcome, so the warning
  // paragraph that follows it is appended once the products have answered
  // (or, on the error path, by the catch).
  const warning =
    `⚠️ Satellite heat detections — not managed incident data. No fire names, ` +
    `sizes, or containment are available; detections may include industrial ` +
    `heat sources, gas flares, or agricultural burns.\n\n`;
  let preambleDone = false;

  let failed = false;
  try {
    const collected = await collectFirmsDetections(
      firmsService, latitude, longitude, radius, dayRange
    );

    if (collected.contributing.length === 0) {
      if (collected.failed.length > 0) {
        // No product answered and at least one failed: today's error block.
        throw collected.failed[0].error;
      }
      // Every product stale or holding no data anywhere: a distinct state from
      // "unreachable", not an answer. Stale products first, with their dates.
      const reasons = [
        ...collected.stale.map(s => `${s.product.displayName}: last data ${s.lastDataDate}`),
        ...collected.noData.map(p => `${p.displayName}: ${FIRMS_NO_DATA_TEXT}`)
      ].join('; ');
      throw new Error(`NASA FIRMS satellite feeds are not currently updating (${reasons}).`);
    }

    output += `**Satellites:** ${collected.contributing.map(p => p.displayName).join(', ')} (VIIRS)\n`;
    output += `\n${warning}`;
    preambleDone = true;

    const { keyRejected } = collected;
    // Effective window actually served: dayRange on the keyed path, 24 h keyless.
    const servedDays = collected.keyed ? dayRange : 1;
    // Rolling-window filter on both paths, over the window the report names.
    // Keyed: the request asks for one extra calendar day (see
    // collectFirmsDetections). Keyless: a `_24h` flat file is "recent
    // acquisitions", not a 24 h window — measured holding 25-45 h (G168).
    const cutoffMs = Date.now() - servedDays * DAY_MS;
    const rows = collected.raw.filter(d => new Date(d.acquiredAt).getTime() >= cutoffMs);
    const older = olderDetections(collected.raw, cutoffMs, latitude, longitude, radius);
    // filterByRadius sorts by distance before its row cap, so the cap never
    // drops one satellite's detections as a block.
    const { detections, truncated } = filterByRadius(rows, latitude, longitude, radius);

    if (collected.stale.length > 0 || collected.noData.length > 0 || collected.failed.length > 0) {
      const parts = [
        ...collected.stale.map(s => `${s.product.displayName}: no new data since ${s.lastDataDate} (UTC)`),
        ...collected.noData.map(p => `${p.displayName}: ${FIRMS_NO_DATA_TEXT}`),
        ...collected.failed.map(f => `${f.product.displayName}: request failed`)
      ];
      output += `*Note: not every satellite is included — ${parts.join('; ')}.*\n\n`;
    }

    if (collected.unchecked.length > 0) {
      output += `*Note: it could not be checked whether the data of ${collected.unchecked.map(p => p.displayName).join(' and ')} are up to date. `;
      output += `They are included, and newer detections can be missing.*\n\n`;
    }

    if (keyRejected) {
      output += `*Note: FIRMS_MAP_KEY was rejected; showing keyless 24-hour data.*\n\n`;
    } else if (dayRange > 1 && !firmsService.isKeyAvailable()) {
      output += `*Multi-day detection history requires a free FIRMS_MAP_KEY; showing the last 24 hours.*\n\n`;
    }

    if (truncated) {
      logger.warn('FIRMS in-radius detections exceeded row cap', {
        cap: MAX_RADIUS_DETECTIONS,
        securityEvent: true
      });
      output += `*Results may be incomplete — detections were capped at ${MAX_RADIUS_DETECTIONS} rows within the search radius.*\n\n`;
    }

    // No date: the rows can come from the cache, and the day can change while they are asked for.
    if (collected.keyed && servedDays >= FIRMS_MAX_DAYS) {
      output += `*Note: these data come in whole UTC days, so they can cover up to a day less than the ${servedDays} days asked for.*\n\n`;
    }

    const windowText = servedDays > 1 ? `last ${servedDays} days` : `last 24 h`;
    const olderLine = older === undefined ? '' : formatOlderLine(older, servedDays, radius);

    if (detections.length === 0) {
      output += `**No satellite fire detections in the ${windowText} within ${radius} km.**\n\n${olderLine}`;
      output += `*Note: absence of detections is not an all-clear — cloud cover can hide `;
      output += `fires from satellites, and small or new fires may evade detection.*\n`;
    } else {
      const clusters = clusterDetections(detections, latitude, longitude);

      const detectionPlural = detections.length > 1 ? 's' : '';
      const clusterPlural = clusters.length > 1 ? 's' : '';
      output += `🔥 **${detections.length} satellite fire detection${detectionPlural} in the ${windowText}, `;
      output += `grouped into ${clusters.length} cluster${clusterPlural} within ${radius} km**\n\n${olderLine}`;

      // Same display-cap discipline as the NIFC branch: 5 clusters,
      // detail="full" lifts to 25, remainder disclosed.
      const maxClustersToShow = detail === 'full' ? 25 : 5;
      const clustersToShow = clusters.slice(0, maxClustersToShow);

      clustersToShow.forEach((cluster, index) => {
        output += formatClusterDetails(cluster, index + 1);
      });

      if (clusters.length > maxClustersToShow) {
        const remaining = clusters.length - maxClustersToShow;
        const plural = remaining > 1 ? 's' : '';
        if (detail === 'full') {
          output += `\n*Note: ${remaining} additional cluster${plural} found within radius (showing nearest ${maxClustersToShow})*\n`;
        } else {
          output += `\n*Note: ${remaining} additional cluster${plural} found within radius (showing nearest ${maxClustersToShow} only — use detail="full" for more)*\n`;
        }
      }

      // Safety assessment keyed on the nearest detection: clusters are sorted
      // by, and measured to, their nearest member. Same distance tiers
      // as the NIFC path, wording adjusted for detections. No containment
      // logic — FIRMS has none (D5).
      const nearest = clusters[0];
      // Band on the displayed distance with `<=`, exactly as the NIFC ladder
      // above does and for the same reasons — see the comment there.
      // formatClusterDetails renders `cluster.distanceKm.toFixed(1)`.
      const nearestShown = displayValue(nearest.distanceKm, 1);
      output += `\n## Safety Assessment\n\n`;
      if (nearestShown <= 5) {
        output += `⚠️ **EXTREME DANGER** - Satellite fire detections within 5 km\n`;
        output += `- Evacuate immediately if advised by authorities\n`;
        output += `- Monitor local emergency alerts\n`;
        output += `- Have evacuation plan ready\n`;
      } else if (nearestShown <= 25) {
        output += `🟠 **HIGH ALERT** - Satellite fire detections within 25 km\n`;
        output += `- Monitor fire conditions closely\n`;
        output += `- Prepare for possible evacuation\n`;
        output += `- Watch for smoke and changing conditions\n`;
      } else if (nearestShown <= 50) {
        output += `🟡 **CAUTION** - Satellite fire detections within 50 km\n`;
        output += `- Be aware of smoke and air quality impacts\n`;
        output += `- Monitor local news and fire updates\n`;
      } else {
        output += `ℹ️ **AWARENESS** - Satellite fire detections within ${radius} km\n`;
        output += `- Stay informed about fire activity in the area\n`;
        output += `- Air quality may be affected by smoke\n`;
      }
      output += `\n`;
    }
  } catch (error) {
    failed = true;
    if (!preambleDone) {
      output += `\n${warning}`;
    }
    output += `❌ **Error retrieving wildfire data**\n\n`;
    output += `Unable to fetch fire information. This may be due to:\n`;
    output += `- Temporary service unavailability\n`;
    output += `- Network connectivity issues\n`;
    output += `- Service maintenance\n\n`;
    output += `Error details: ${errorTextForCaller(error)}\n`;
  }

  output += `\n---\n`;
  output += `*Data source: NASA FIRMS (Fire Information for Resource Management System)*\n`;
  output += `*We acknowledge the use of data from NASA FIRMS (https://firms.modaps.eosdis.nasa.gov/), part of NASA's Earth Science Data and Information System (ESDIS).*\n`;
  output += `*Satellite detections update with each polar overpass. Always consult official sources for evacuation orders and emergency information.*\n`;

  return { text: output, failed };
}

/**
 * The line for detections that the time window left out. It names them and sets no level: a level from old rows
 * would be a new claim. It never says that a fire is over.
 */
function formatOlderLine(older: OlderDetections, servedDays: number, radius: number): string {
  const one = older.count === 1;
  const ageMinutes = Math.round((Date.now() - new Date(older.newestAcquiredAt).getTime()) / 60000);
  const limit = servedDays > 1 ? `${servedDays} days` : '24 hours';
  const age = formatObservationAge(ageMinutes);
  // Rounded, the age can read as the limit itself.
  const shownAge = age === formatObservationAge(servedDays * 24 * 60) ? `more than ${limit} ago` : age;
  return `⚠️ **Not counted here:** ${older.count} older detection${one ? '' : 's'} within ${radius} km, ` +
    `${one ? 'seen' : 'the newest'} ${shownAge}. ` +
    `${one ? 'It is' : 'They are'} past the limit of ${limit}, but the next satellite pass may not be in the data yet. ` +
    `A fire there can still be burning.\n\n`;
}

/** The most UTC days that the FIRMS Area API gives in one answer. */
const FIRMS_MAX_DAYS = 5;

/** One FIRMS call's per-product outcome, before radius filtering. */
interface FirmsCollection {
  /** Rows from every contributing product, concatenated (no dedup across satellites). */
  raw: FIRMSDetection[];
  /** Current products that answered, in table order — zero rows is still an answer. */
  contributing: FIRMSProduct[];
  /** Products excluded as stale, in table order. */
  stale: Array<{ product: FIRMSProduct; lastDataDate: string }>;
  /**
   * Keyless only: current products excluded because their 24 h file holds no
   * detection anywhere in the world (the `Global` file is header-only), in table
   * order. No date: the file gives none, and its `Last-Modified` is re-saved
   * every hour while empty.
   */
  noData: FIRMSProduct[];
  /** Contributing products whose age, or whose empty file, could not be checked (fail open), in table order. */
  unchecked: FIRMSProduct[];
  /** Products whose request failed (other than a key rejection), in table order. */
  failed: Array<{ product: FIRMSProduct; error: unknown }>;
  /** The keyed path's key was rejected and the keyless path answered instead (D3). */
  keyRejected: boolean;
  /** True when the rows came from the keyed Area API (multi-day, rolling-window filter applies). */
  keyed: boolean;
}

/**
 * Fetch every product in `FIRMS_PRODUCTS`, judge each one's freshness by the
 * clock, and sort the products into contributing / stale / failed.
 *
 * Keyed: `data_availability` first (garnish, fails open); a product whose
 * `max_date` is stale is not fetched. The rest run concurrently, each walking
 * its request boxes in sequence. A `FIRMSKeyRejectedError` from any product
 * discards the keyed results and runs the keyless branch (D3).
 *
 * Keyless: every product's regional file concurrently; a fulfilled product is
 * judged by its `Last-Modified` header first (missing ⇒ current). A current
 * product whose regional file has no rows is asked, in the same concurrent step,
 * whether its `Global` file has any (`hasGlobalDetections`): none ⇒ no data,
 * excluded and named; a row, or a check that could not tell ⇒ a quiet region,
 * and the product contributes (fail open). A regional file with zero rows alone
 * decides nothing (G72).
 */
async function collectFirmsDetections(
  firmsService: FIRMSService,
  latitude: number,
  longitude: number,
  radius: number,
  dayRange: number
): Promise<FirmsCollection> {
  const nowMs = Date.now();

  if (firmsService.isKeyAvailable()) {
    // One box that holds the whole circle, or two that meet at ±180° (G283),
    // as on the NIFC path. The caller then filters by distance.
    const boxes = sphericalCapBoxes(latitude, longitude, radius / KM_PER_ARC_DEGREE);

    // Upstream semantics (live-verified 2026-08-14): the Area API's day
    // range counts calendar UTC days *including today*, while the keyless
    // flat files serve a rolling 24 h window — so a day-range-1 query at
    // midday would silently miss yesterday evening's detections that the
    // keyless path shows. Request one extra calendar day (the API caps at
    // 5) and the caller filters to the true rolling window, keeping the
    // "last N days" label honest and the two paths comparable. At day_range
    // 5 the request can't widen further, so the tail of the window falls up
    // to a day short, and a note says so.
    const fetchDays = Math.min(dayRange + 1, FIRMS_MAX_DAYS);

    const availability = await firmsService.getProductAvailability();
    const stale: FirmsCollection['stale'] = [];
    const toFetch: FIRMSProduct[] = [];
    for (const product of FIRMS_PRODUCTS) {
      const freshness = classifyMaxDate(availability?.get(product.id), nowMs);
      if (freshness.state === 'stale') {
        logger.warn('FIRMS product feed is stale', { product: product.id, path: 'keyed' });
        stale.push({ product, lastDataDate: freshness.lastDataDate });
      } else {
        toFetch.push(product);
      }
    }

    // Two boxes only share the ±180° line, so a product's rows are
    // concatenated without dedup, and its boxes are asked in sequence.
    const settled = await Promise.allSettled(
      toFetch.map(async product => {
        let rows: FIRMSDetection[] = [];
        for (const box of boxes) {
          const found = await firmsService.getDetectionsByBbox(
            box.minLon, box.minLat, box.maxLon, box.maxLat, fetchDays, product
          );
          rows = rows.concat(found);
        }
        return rows;
      })
    );

    const keyRejected = settled.some(
      r => r.status === 'rejected' && r.reason instanceof FIRMSKeyRejectedError
    );
    if (!keyRejected) {
      const collection: FirmsCollection = {
        raw: [], contributing: [], stale, noData: [], unchecked: [], failed: [], keyRejected: false, keyed: true
      };
      settled.forEach((result, i) => {
        const product = toFetch[i];
        if (result.status === 'fulfilled') {
          collection.contributing.push(product);
          if (!canCheckMaxDate(availability?.get(product.id), nowMs)) collection.unchecked.push(product);
          collection.raw = collection.raw.concat(result.value);
        } else {
          collection.failed.push({ product, error: result.reason });
        }
      });
      return collection;
    }
    // Key rejected → keyless fallback with a disclosure note (D3): the tool
    // keeps working while surfacing the misconfiguration. The keyless path
    // applies its own freshness rules; the keyed verdicts are discarded.
    const fallback = await collectKeyless(firmsService, latitude, longitude, radius, nowMs);
    return { ...fallback, keyRejected: true };
  }

  return collectKeyless(firmsService, latitude, longitude, radius, nowMs);
}

async function collectKeyless(
  firmsService: FIRMSService,
  latitude: number,
  longitude: number,
  radius: number,
  nowMs: number
): Promise<FirmsCollection> {
  // The file must cover the whole circle, not only its centre.
  const regionFile = pickRegionFile(latitude, longitude, radius);
  // One async step per product, so one product's Global check never waits on
  // the other's. A rejected regional request rejects the step, as before.
  const settled = await Promise.allSettled(
    FIRMS_PRODUCTS.map(async product => {
      const result = await firmsService.getDetectionsByRegion(regionFile, product);
      // The clock first: a stale product keeps its date and needs no check.
      const freshness = classifyLastModified(result.lastModified, nowMs);
      if (freshness.state === 'stale') {
        return { kind: 'stale' as const, lastDataDate: freshness.lastDataDate };
      }
      const hasData = result.detections.length > 0 || await productHasData(firmsService, regionFile, product);
      if (hasData === false) {
        return { kind: 'no-data' as const };
      }
      const isChecked = hasData === true && canCheckLastModified(result.lastModified, nowMs);
      return { kind: 'current' as const, detections: result.detections, isChecked };
    })
  );
  const collection: FirmsCollection = {
    raw: [], contributing: [], stale: [], noData: [], unchecked: [], failed: [], keyRejected: false, keyed: false
  };
  settled.forEach((result, i) => {
    const product = FIRMS_PRODUCTS[i];
    if (result.status === 'rejected') {
      collection.failed.push({ product, error: result.reason });
      return;
    }
    const outcome = result.value;
    if (outcome.kind === 'stale') {
      logger.warn('FIRMS product feed is stale', { product: product.id, path: 'keyless' });
      collection.stale.push({ product, lastDataDate: outcome.lastDataDate });
      return;
    }
    if (outcome.kind === 'no-data') {
      logger.warn('FIRMS product file holds no detections worldwide', { product: product.id, path: 'keyless' });
      collection.noData.push(product);
      return;
    }
    collection.contributing.push(product);
    if (!outcome.isChecked) collection.unchecked.push(product);
    collection.raw = collection.raw.concat(outcome.detections);
  });
  return collection;
}

/**
 * Whether a current product whose regional file has no rows sends data anywhere.
 * The point's file is `Global` itself → no, with no request. Otherwise the
 * product's `Global` file decides: only a definite `false` means no data. A check
 * that could not tell or threw answers `undefined`: the product counts (fail open, design D2), and a note says so.
 */
async function productHasData(
  firmsService: FIRMSService,
  regionFile: FIRMSRegionFile,
  product: FIRMSProduct
): Promise<boolean | undefined> {
  if (regionFile === 'Global') {
    return false;
  }
  try {
    return await firmsService.hasGlobalDetections(product);
  } catch {
    return undefined;
  }
}

/** Non-zero confidence buckets, highest first — e.g. "3 high, 12 nominal". */
function formatConfidenceSummary(cluster: FIRMSCluster): string {
  const parts: string[] = [];
  if (cluster.confidenceCounts.high > 0) parts.push(`${cluster.confidenceCounts.high} high`);
  if (cluster.confidenceCounts.nominal > 0) parts.push(`${cluster.confidenceCounts.nominal} nominal`);
  if (cluster.confidenceCounts.low > 0) parts.push(`${cluster.confidenceCounts.low} low`);
  if (cluster.confidenceCounts.unknown > 0) parts.push(`${cluster.confidenceCounts.unknown} unknown`);
  return parts.join(', ');
}

/**
 * Format one detection cluster (D5): count, distance + bearing to its nearest
 * detection (named as such when there are two or more), peak FRP as
 * the intensity signal, newest detection age, day/night mix, confidence
 * summary, satellite. Raw brightness Kelvin is deliberately absent.
 */
function formatClusterDetails(cluster: FIRMSCluster, ordinal: number): string {
  let output = `## Detection Cluster ${ordinal}\n\n`;

  const detectionPlural = cluster.count > 1 ? 's' : '';
  output += `**Detections:** ${cluster.count} hotspot${detectionPlural}`;
  if (cluster.dayCount > 0 || cluster.nightCount > 0) {
    output += ` (${cluster.dayCount} day / ${cluster.nightCount} night)`;
  }
  output += `\n`;

  output += `**Distance:** ${formatDistanceFigure(cluster.distanceKm)} ${cluster.bearing}\n`;
  if (cluster.count > 1) {
    // The distance is to one member, and the center below is the mean of all.
    output += `**Measured to:** nearest detection\n`;
  }
  output += `**Center:** ${cluster.centroid.latitude.toFixed(4)}, ${cluster.centroid.longitude.toFixed(4)}\n`;
  output += cluster.frpMissing
    ? `**Peak intensity:** not reported\n`
    : `**Peak intensity:** ${cluster.maxFrp.toFixed(1)} MW (fire radiative power)\n`;

  const ageMinutes = Math.max(
    0,
    Math.round((Date.now() - new Date(cluster.newestAcquiredAt).getTime()) / 60000)
  );
  output += `**Newest detection:** ${formatObservationAge(ageMinutes)}\n`;

  const confidenceSummary = formatConfidenceSummary(cluster);
  if (confidenceSummary.length > 0) {
    output += `**Confidence:** ${confidenceSummary}\n`;
  }
  output += `**Satellite:** ${cluster.satellites.map(satelliteDisplayName).join(', ') || 'Unknown'}\n`;

  output += `\n---\n\n`;
  return output;
}

/**
 * What follows the type in the `**Type:**` line. When the incident list overrides a prescribed-burn
 * label, both sources are named. The upstream category itself is never printed (G203).
 */
function formatTypeNote(fire: WildfireInfo): string {
  if (fire.overridesBurn) {
    return fire.isComplex
      ? ' (incident complex; the incident list says incident complex, the mapped outline says prescribed fire)'
      : ' (the incident list says wildfire, the mapped outline says prescribed fire)';
  }
  return fire.isComplex ? ' (incident complex)' : '';
}

/** `2346 acres (949 hectares)`. A size above zero never prints as 0. */
function formatSize(acres: number, decimals: 0 | 1 = 0): string {
  const rounded = (value: number, unit: string): string => {
    const shown = value.toFixed(decimals);
    return Number(shown) === 0 ? `under ${decimals === 0 ? '1' : '0.1'} ${unit}` : `${shown} ${unit}s`;
  };
  return `${rounded(acres, 'acre')} (${rounded(acres * 0.404686, 'hectare')})`;
}

/**
 * The size of an outline: the mapped one, and the reported one beside it when one is more than a tenth above the other
 * and they do not print the same, at one decimal if need be. The outline can be only a part of the fire.
 */
function formatSizes(mapped: number | null, reported: number | null): string {
  if (mapped === null) return reported === null ? 'not reported' : `${formatSize(reported)} reported`;
  if (reported === null || mapped.toFixed(1) === reported.toFixed(1)) return formatSize(mapped);
  const larger = Math.max(mapped, reported);
  // The tolerance keeps exactly a tenth out: 1.1 * 9.04 is a little under 9.944.
  if (larger - 1.1 * Math.min(mapped, reported) <= larger * 1e-9) return formatSize(mapped);
  const decimals = mapped.toFixed(0) === reported.toFixed(0) ? 1 : 0;
  return `${formatSize(mapped, decimals)} mapped, ${formatSize(reported, decimals)} reported`;
}

/**
 * Format detailed information for a single wildfire. `nowMs` is the answer's one clock reading.
 */
function formatFireDetails(fire: WildfireInfo, timezone: string, nowMs: number): string {
  let output = `## ${fire.name}\n\n`;

  // Fire type emoji
  const typeEmoji = fire.type === 'Wildfire' ? '🔥' :
                    fire.type === 'Prescribed Fire' ? '🟦' : '⚪';

  output += `**Type:** ${typeEmoji} ${fire.type}${formatTypeNote(fire)}\n`;
  output += fire.distance === null
    ? `**Distance:** not reported\n`
    : `**Distance:** ${formatDistanceFigure(fire.distance)}\n`;
  output += formatDistanceBasisLine(fire);

  if (fire.state) {
    let location = fire.state;
    if (fire.county) location += `, ${fire.county} County`;
    if (fire.city) location += ` near ${fire.city}`;
    output += `**Location:** ${location}\n`;
  }

  // Set only when parseOrigin found both coordinates usable. Labelled as the
  // reported origin because, once distance is measured to the perimeter, an
  // unlabelled coordinate far from the printed distance reads as a contradiction.
  if (fire.latitude !== undefined && fire.longitude !== undefined) {
    output += `**Point of Origin (reported):** ${fire.latitude.toFixed(4)}, ${fire.longitude.toFixed(4)}\n`;
  }

  output += `\n`;

  // Fire statistics
  output += `### Status\n`;
  output += `**Size:** ${formatSizes(fire.acres, fire.reportedAcres)}\n`;

  // The bar is the completed tenths of the printed figure: a full bar means
  // the printed figure is `100%`, an empty bar means it is below `10%`, and
  // each cell is a completed ten percent. A fire NIFC published no usable
  // containment for reads `not reported`, with no bar at all.
  output += formatContainmentLine(fire.containment);

  // A day count derived from a date nobody published has no honest value, so
  // Days Active is omitted, not zeroed, when the date is absent.
  if (fire.discoveryDate === null) {
    output += `**Discovery Date:** not reported\n`;
  } else {
    output += `**Discovery Date:** ${formatNamedDate(fire.discoveryDate, zoneAtInstant(timezone, fire.discoveryDate.getTime()))}\n`;
    // A date ahead of the clock has no day count.
    const days = wholeDaysSince(fire.discoveryDate, nowMs);
    if (days >= 0) output += `**Days Active:** ${days}\n`;
  }

  output += `\n---\n\n`;
  return output;
}
