/**
 * NVE's landslide feed and its flood feed, the dates they are asked for, and which of their warnings are for a point.
 * Pure: no request, no clock of its own, no log. The service (`src/services/landslideWarnings.ts`) reads the documents.
 * The two feeds have one form and one path each, so the names here say "landslide" for both.
 *
 * Measured 2026-12-26 on `api01.nve.no`:
 * - The feed selects by the day on which a warning starts, not by what is in force, and a warning runs from 07:00 to
 *   06:59 of the next day. Asked from today it has nothing between midnight and 07:00, so it is asked from yesterday.
 * - It has the latest version of each warning only, from yellow level up, with a Norwegian title.
 * - Quiet, it is a channel with no item. That is told from a broken answer by its shape alone: the one `link` of the
 *   channel is NVE's address for this feed, and nothing in it is unknown (G4). The flood feed names an address of
 *   its own there, so neither feed is ever read as the other.
 * - The flood feed selects by the start too: all 601 of its warnings from 2022 to 2026 ran from 07:00 to 06:59.
 */

import type { LandslideFeed, LandslideFeedItem, LandslideList, LandslideWarning } from '../types/landslide.js';
import { compareByColourThenSeverity } from './alertOrder.js';
import { parseXml } from './capParse.js';
import { capInstantMs } from './capTime.js';
import { isWithinKm, placeOf } from './metAlertsMatch.js';
import { addCalendarDays } from './pastDays.js';
import { localDateOf } from './timezone.js';
import { singleLineText } from './upstreamText.js';

/** The two kinds of warnings that NVE publishes in the same form. */
export type NveHazard = 'landslide' | 'flood';

/** NVE's own page on both kinds of warnings, the address in its messages (checked 2026-12-26). */
export const LANDSLIDE_LINK = 'https://www.varsom.no/en/flood-and-landslide-warning-service/';

/** The credit that NVE's page on the landslide interface asks for, word for word, with the licence. */
export const LANDSLIDE_ATTRIBUTION =
  'Landslide warnings: Varsler fra Jordskredvarslingen i Norge og www.varsom.no (NVE; NLOD, CC BY 3.0, ' +
  'https://creativecommons.org/licenses/by/3.0/no/deed.no). Texts and times as published, not all fields shown.';

/** The same for floods, as NVE's page on the flood interface asks for it. */
export const FLOOD_ATTRIBUTION =
  'Flood warnings: Varsler fra Flomvarslingen i Norge og www.varsom.no (NVE; NLOD, CC BY 3.0, ' +
  'https://creativecommons.org/licenses/by/3.0/no/deed.no). Texts and times as published, not all fields shown.';

/** The `link` of NVE's channel, the same for a quiet feed and a full one. It is compared and never followed. */
export const LANDSLIDE_FEED_LINK = 'https://api01.nve.no/hydrology/forecast/landslide/v1.0.10/api/Cap/Feed/';
export const FLOOD_FEED_LINK = 'https://api01.nve.no/hydrology/forecast/flood/v1.0.10/api/Cap/Feed/';

const FEED_LINKS: Record<NveHazard, string> = { landslide: LANDSLIDE_FEED_LINK, flood: FLOOD_FEED_LINK };

/** For each feed. The busiest four days of 2022 to 2026 had 11 landslide warnings and 34 flood warnings. */
export const LANDSLIDE_MAX_ITEMS = 40;

/** WMO number of NVE, the time of issue (`yyMMddHHmmss`) and NVE's own number of the warning. */
const IDENTIFIER = /^2\.49\.0\.[01]\.578\.1\.\d{12}\.\d{1,9}$/;

/**
 * The numbers in the `references` of a document, each once. NVE writes pairs of number and time and leaves out the sender
 * that CAP asks for, so a number is known by its form and not by its place. Anything else names nothing.
 */
export function nveReferences(references: string | undefined): string[] {
  return [...new Set((references ?? '').split(/[\s,]+/).filter(part => IDENTIFIER.test(part)))];
}

const CHANNEL_MEMBERS: ReadonlySet<string> = new Set(['title', 'link', 'description', 'lastBuildDate', 'item']);
const CHANNEL_TEXTS = ['title', 'description', 'lastBuildDate'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Yesterday and the day after tomorrow in Norway, by the calendar and not by adding 24 hours (G162, G338). */
export function landslideDates(nowMs: number): { from: string; to: string } {
  const today = localDateOf(new Date(nowMs), 'Europe/Oslo');
  // `today` is a real date, so neither is ever undefined.
  return { from: addCalendarDays(today, -1) ?? today, to: addCalendarDays(today, 2) ?? today };
}

/** The parser gives `guid` as an object, because it has an attribute. */
function readItem(value: unknown): LandslideFeedItem {
  if (!isPlainObject(value)) {
    return {};
  }
  const guid = isPlainObject(value.guid) ? value.guid['#text'] : value.guid;
  return {
    ...(typeof guid === 'string' && IDENTIFIER.test(guid) ? { identifier: guid } : {}),
    ...(typeof value.title === 'string' && value.title !== '' ? { title: value.title } : {})
  };
}

/**
 * The items of NVE's feed for `hazard`, or `undefined` when the body is not that feed. An item with no usable identifier stays,
 * because it can be a warning for the point. The item's own `link` is never read. A second item with the same number
 * is left out, and only gives its title to a first one that has none to show.
 */
export function readLandslideFeed(
  xml: unknown,
  maxBytes: number,
  hazard: NveHazard = 'landslide'
): LandslideFeed | undefined {
  if (typeof xml !== 'string') {
    return undefined;
  }
  let root: unknown;
  try {
    root = parseXml(xml, maxBytes);
  } catch {
    return undefined;
  }
  const rss = isPlainObject(root) ? root.rss : undefined;
  if (!isPlainObject(rss) || Object.keys(rss).some(key => key !== 'channel' && !key.startsWith('@_'))) {
    return undefined;
  }
  const { channel } = rss;
  if (!isPlainObject(channel) || Object.keys(channel).some(key => !CHANNEL_MEMBERS.has(key))) {
    return undefined;
  }
  const { link, item } = channel;
  if (!Array.isArray(link) || link.length !== 1 || link[0] !== FEED_LINKS[hazard]) {
    return undefined;
  }
  if (CHANNEL_TEXTS.some(name => channel[name] !== undefined && typeof channel[name] !== 'string')) {
    return undefined;
  }

  const byNumber = new Map<string, LandslideFeedItem>();
  const items: LandslideFeedItem[] = [];
  for (const read of (Array.isArray(item) ? item : []).map(readItem)) {
    const first = read.identifier === undefined ? undefined : byNumber.get(read.identifier);
    if (first) {
      // The same test as at the render: an answer with no document needs a title that can be shown.
      if (singleLineText(first.title) === undefined && singleLineText(read.title) !== undefined) {
        first.title = read.title;
      }
      continue;
    }
    if (read.identifier !== undefined) {
      byNumber.set(read.identifier, read);
    }
    items.push(read);
  }
  return { items: items.slice(0, LANDSLIDE_MAX_ITEMS), overLimit: items.slice(LANDSLIDE_MAX_ITEMS) };
}

/**
 * The warnings that have not ended at `nowMs`. One has ended only when every language block has an end that names a
 * certain moment and is past.
 */
export function currentLandslides(warnings: readonly LandslideWarning[], nowMs: number): LandslideWarning[] {
  return warnings.filter(({ allExpires }) => {
    const ends = allExpires.map(capInstantMs);
    return ends.length === 0 || ends.some(end => end === undefined || end > nowMs);
  });
}

export interface LandslideGroups {
  over: LandslideWarning[];
  /** A part of the outline is missing, or the languages draw different areas, so it may apply to the point. */
  uncertain: LandslideWarning[];
  /** Drawn whole, not over the point, and at most `km` from it. */
  near: LandslideWarning[];
  elsewhere: LandslideWarning[];
}

/** Each warning in exactly one group, each group with the highest level first. "Near" is asked last (G381). */
export function groupLandslides(
  warnings: LandslideList['warnings'],
  latitude: number,
  longitude: number,
  km: number
): LandslideGroups {
  const groups: LandslideGroups = { over: [], uncertain: [], near: [], elsewhere: [] };
  for (const warning of [...warnings].sort(compareByColourThenSeverity)) {
    const place = placeOf(warning, latitude, longitude);
    groups[place === 'elsewhere' && isWithinKm(warning, latitude, longitude, km) ? 'near' : place].push(warning);
  }
  return groups;
}
