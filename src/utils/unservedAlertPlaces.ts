/**
 * Places that the alert source for their country code is not seen to serve. `get_alerts` prints no ✅
 * for them when that source lists nothing.
 *
 * Malta is listed as a whole country, because its feed has not been seen to hold a warning. Most other
 * places are remote islands. OpenStreetMap gives such an island the code of its parent country, so the
 * country code alone sends the point to a source that may not cover it (GOTCHAS G207). A row speaks
 * only of what the source draws or names, never of whose warnings should count at the place. The source is still
 * read, and a warning that it holds for the place is still listed: only the all-clear goes away.
 *
 * This is a list of exceptions. A place that is not on it keeps the usual answer. The service may
 * serve the place, and this server has no proof that it does not. So a reason states only what was
 * seen, and says "in an earlier check" for a feed: a row can hold several places, and a warning in the
 * present feed can be drawn over one of them, or name it.
 *
 * Evidence, 2026-12-24:
 *   br: 89 INMET documents, 75 with a polygon: none names or draws one of these islands.
 *   nz: 212 MetService polygons, 2023 to 2026: none north of -34.37 or south of -46.69.
 *   mx: 118 SMN-CONAGUA polygons: none west of -117.12, and none in the Revillagigedo box.
 *   cr: 173 IMN documents: none names Isla del Coco.
 *   ar: 469 SMN documents, and all 178 warnings in force on 2026-12-24: no polygon south of -52.40,
 *       though one earlier text names the province.
 *   ca: none of the 419 public forecast zones of Environment Canada holds one of these points.
 *
 * Evidence, 2026-12-25:
 *   il: MeteoAlarm's Israeli feed, lists of 19 to 24 December: none of 37 area names is on the Golan
 *       Heights, and no polygon reaches past 35.691 E. Three archived lists (January and July 2026)
 *       name none either. The western edges of the two boxes lie just past the easternmost drawn areas:
 *       35.6512 E south of 33.03 N, and 35.6915 E north of it.
 *   us: NWS has one zone at Wake Island, the marine zone PMZ191, with a hole over the atoll, and no
 *       public zone. So NWS refuses most of the island as out of bounds, and answers 200 with an empty
 *       list on the southern tip and the shore.
 *   co: 47 IDEAM warnings of 2, 14, 23 and 25 December: 12 for the sea, some of them around these
 *       islands, and 35 for land, of which none names the archipelago.
 *   mt: MeteoAlarm's Maltese feed was empty on 24 and 25 December. Of 30 archived lists (August 2021 to
 *       October 2026) 7 were read, the largest ones among them, and all were empty. The other 23 were
 *       judged by size only: none is as large as a Cypriot list with one warning.
 *
 * A warning can name a place and draw another one. On 2026-12-22 SMN sent 20 documents with one text
 * about Tierra del Fuego, and those that were read draw other places. A row with `namedAs` has such
 * warnings shown (`warningNames`, `joinEqualWarnings`).
 *
 * The Argentine box starts south of Cabo Vírgenes (-52.33), so all of Santa Cruz is outside it.
 * The Chilean side of Tierra del Fuego has the code `cl`.
 *
 * Remove a row only on this proof, and record the proof in G207: for `br`, `nz`, `mx`, `ar` and `il`,
 * a warning area drawn over the place; for `cr`, a text that names Isla del Coco; for `co`, a land
 * warning that names the archipelago, never a sea warning; for `ca`, a public alert or forecast zone
 * that covers the point, never a marine warning; for `us`, a public forecast zone for the island; for
 * `mt`, one list of its feed with a warning.
 */

import type { NationalCapWarning } from '../types/cap.js';

export interface UnservedAlertPlace {
  /** The place as the reason names it, article included. */
  name: string;
  /** The finished last sentence of the answer: why an empty list is no all-clear here. */
  reason: string;
  /**
   * The words by which a warning of this feed names the place. A warning that is drawn somewhere else
   * and holds them is shown at the place. Present only where such a warning was seen.
   */
  namedAs?: string;
}

interface PlaceRow {
  countryCode: string;
  name: string;
  /** Degrees, edges included: min latitude, max latitude, min longitude, max longitude. */
  box: readonly [number, number, number, number];
  reasonFor: (name: string) => string;
  namedAs?: string;
}

const MAY_BE_MISSING = 'so a warning for this place may be missing here.';

const notDrawn = (name: string): string =>
  `In an earlier check of this feed, no warning area was drawn over ${name}, ${MAY_BE_MISSING}`;
const notNamed = (name: string): string =>
  `In an earlier check of this feed, no warning named ${name}, ${MAY_BE_MISSING}`;
const namedButNotDrawn = (name: string): string =>
  `SMN's warnings can name ${name} in their text, but in an earlier check of this feed no warning area was drawn over it, ${MAY_BE_MISSING}`;
const noForecastZone = (name: string): string =>
  `Environment Canada has no public forecast zone for ${name}, ${MAY_BE_MISSING}`;
const marineZoneOnly = (name: string): string =>
  `NWS has a marine zone around ${name} but no public forecast zone for the island, ${MAY_BE_MISSING}`;
const seaOnly = (name: string): string =>
  `IDEAM's sea warnings cover ${name}, but in an earlier check of this feed no land warning named this place, ${MAY_BE_MISSING}`;
const noWarningSeen = (): string =>
  `In an earlier check, no list of this feed was seen to hold a warning, ${MAY_BE_MISSING}`;

/**
 * Boxes do not overlap within a country, so the order of the rows has no meaning. One exception: the
 * two boxes of the Golan Heights touch at 33.03 N. They have one name and one reason, so there too the
 * order has no meaning.
 */
const PLACES: readonly PlaceRow[] = [
  { countryCode: 'br', name: 'Fernando de Noronha and the Rocas Atoll', box: [-4.3, -3.4, -34.2, -32.0], reasonFor: notDrawn },
  { countryCode: 'br', name: 'the Saint Peter and Saint Paul Archipelago', box: [0.5, 1.3, -29.8, -28.9], reasonFor: notDrawn },
  { countryCode: 'br', name: 'Trindade and Martim Vaz', box: [-20.9, -20.1, -29.7, -28.4], reasonFor: notDrawn },
  { countryCode: 'nz', name: 'the Kermadec Islands', box: [-31.8, -28.9, -179.5, -177.3], reasonFor: notDrawn },
  { countryCode: 'nz', name: "New Zealand's subantarctic islands", box: [-53.2, -47.55, 165, 180], reasonFor: notDrawn },
  { countryCode: 'mx', name: 'Guadalupe Island', box: [28.6, 29.5, -118.7, -117.9], reasonFor: notDrawn },
  { countryCode: 'mx', name: 'the Revillagigedo Islands', box: [18.0, 19.7, -115.1, -110.4], reasonFor: notDrawn },
  { countryCode: 'cr', name: 'Isla del Coco', box: [5.2, 5.9, -87.4, -86.7], reasonFor: notNamed },
  { countryCode: 'ar', name: 'Tierra del Fuego', box: [-55.4, -52.5, -69.0, -63.5], reasonFor: namedButNotDrawn, namedAs: 'Tierra del Fuego' },
  { countryCode: 'il', name: 'the Golan Heights', box: [32.68, 33.03, 35.652, 35.95], reasonFor: notDrawn },
  { countryCode: 'il', name: 'the Golan Heights', box: [33.03, 33.35, 35.692, 35.95], reasonFor: notDrawn },
  { countryCode: 'mt', name: 'Malta', box: [35.5, 36.4, 13.9, 14.9], reasonFor: noWarningSeen },
  { countryCode: 'us', name: 'Wake Island', box: [19.2, 19.4, 166.5, 166.75], reasonFor: marineZoneOnly },
  { countryCode: 'co', name: 'San Andrés and Providencia', box: [12.4, 13.5, -81.85, -81.25], reasonFor: seaOnly },
  { countryCode: 'ca', name: 'Alert', box: [82.2, 82.8, -64.0, -60.5], reasonFor: noForecastZone },
  { countryCode: 'ca', name: 'Eureka', box: [79.7, 80.2, -87.5, -84.0], reasonFor: noForecastZone },
  { countryCode: 'ca', name: 'Sable Island', box: [43.7, 44.2, -60.6, -59.4], reasonFor: noForecastZone },
];

/**
 * The listed place at this point, or `undefined` for every other point.
 *
 * `countryCode` is trimmed and lowercase, as `get_alerts` holds it. The code is compared before the
 * box, so a box alone never makes the claim.
 */
export function unservedAlertPlace(
  countryCode: string,
  latitude: number,
  longitude: number
): UnservedAlertPlace | undefined {
  const row = PLACES.find(place => {
    if (place.countryCode !== countryCode) {
      return false;
    }
    const [minLat, maxLat, minLon, maxLon] = place.box;
    return latitude >= minLat && latitude <= maxLat && longitude >= minLon && longitude <= maxLon;
  });
  return (
    row && {
      name: row.name,
      reason: row.reasonFor(row.name),
      ...(row.namedAs === undefined ? {} : { namedAs: row.namedAs })
    }
  );
}

/** Lower case, no accents, one space for each run of white space. Never the locale form (G334). */
function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ');
}

/** Whether any text of the warning holds the name as whole words, whatever the case and accents. */
export function warningNames(warning: NationalCapWarning, name: string): boolean {
  const words = fold(name).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${words}(?![\\p{L}\\p{N}])`, 'u');
  return [warning.event, warning.headline, warning.description, warning.instruction, ...warning.areaDesc].some(
    text => typeof text === 'string' && pattern.test(fold(text))
  );
}

/** One entry of the naming list, and how many warnings it stands for. */
export interface JoinedWarning {
  warning: NationalCapWarning;
  count: number;
}

/**
 * The same for two warnings that say the same: equal event, headline, severity, onset, expiry, description and
 * instruction; an absent field equals an absent field only.
 */
export function equalTextKey({ event, headline, severity, onset, expires, description, instruction }: NationalCapWarning): string {
  // Each value in a list of its own: `JSON.stringify` writes a missing one as `null` (G336).
  return JSON.stringify(
    [event, headline, severity, onset, expires, description, instruction].map(value => (value === undefined ? [] : [value]))
  );
}

/** Which message it is, and what an entry prints of it that `equalTextKey` does not compare; the areas are printed for all. */
export function entrySourceKey({ identifier, sender, sent, issued, senderName, web, urgency, certainty }: NationalCapWarning): string {
  return JSON.stringify([identifier, sender, sent, issued, senderName, web, urgency, certainty].map(value => (value === undefined ? [] : [value])));
}

/**
 * One entry for each group of warnings that say the same: SMN sent one text in 20 documents, each
 * with an area of its own. `equalTextKey` says which are equal. The first of a group that is a `lead`
 * stays, else the first one. An entry has the place of the first of its group, so the order of the list stays, and it
 * carries each different area text of the whole group, because the place can be named in the area text alone. The given
 * warnings are never written.
 */
export function joinEqualWarnings(
  warnings: readonly NationalCapWarning[],
  isLead: (warning: NationalCapWarning) => boolean = () => false
): JoinedWarning[] {
  const groups = new Map<string, NationalCapWarning[]>();
  for (const warning of warnings) {
    const key = equalTextKey(warning);
    const group = groups.get(key);
    if (group) {
      group.push(warning);
    } else {
      groups.set(key, [warning]);
    }
  }
  return [...groups.values()].map(group => ({
    warning: group.length === 1 ? group[0] : { ...(group.find(isLead) ?? group[0]), areaDesc: [...new Set(group.flatMap(one => one.areaDesc))] },
    count: group.length
  }));
}
