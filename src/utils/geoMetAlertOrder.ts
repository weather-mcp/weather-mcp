/**
 * The order of the Canadian public alerts (MSC GeoMet), and the words for the ones that a display limit leaves out.
 * Pure: no I/O and no clock.
 *
 * GeoMet sends one row for each alert and forecast zone, for a box around the point, so a storm can give more rows
 * than the answer shows. Such a list is sorted by type, then by Environment Canada's colour, then the rows whose area
 * holds the point, then the newest. The display limit cuts the end of that list, so a row that is left out never has
 * a higher colour than a shown row of its own type. A list that is shown whole keeps the order of type and time.
 */

import type { GeoMetAlertFeature } from '../types/geomet.js';
import { polygonsContain, readPolygons } from './ecccMarineZones.js';
import { singleLineText } from './upstreamText.js';

const capitalize = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** Display rank of `alert_type`: warning > watch > advisory > statement. */
const TYPE_ORDER = new Map([['warning', 0], ['watch', 1], ['advisory', 2], ['statement', 3]]);

/**
 * Environment Canada's colours, the most severe first. A colour that is absent or not one of these stands before
 * Yellow, the lowest: it may be more severe, so the mildest colour never hides it. On 2026-12-29 all 136 warnings
 * and advisories of Canada had a colour, and the 16 statements had none.
 */
const COLOUR_ORDER = new Map([['red', 0], ['orange', 1], ['yellow', 3]]);
const UNKNOWN_COLOUR_RANK = 2;

/** `alert_type` can have any JSON type (G197): one that is no text ranks as absent. */
function typeRank(alert: GeoMetAlertFeature): number {
  const type: unknown = alert.properties.alert_type;
  return (typeof type === 'string' ? TYPE_ORDER.get(type.toLowerCase()) : undefined) ?? 4;
}

/** The colour on one line, or `undefined` when there is none. */
function colourOf(alert: GeoMetAlertFeature): string | undefined {
  return singleLineText(alert.properties.risk_colour_en);
}

function colourRank(alert: GeoMetAlertFeature): number {
  return COLOUR_ORDER.get(colourOf(alert)?.toLowerCase() ?? '') ?? UNKNOWN_COLOUR_RANK;
}

/** When the alert was published; an absent or unreadable time is the oldest, so the order is always the same. */
function publishedMs(alert: GeoMetAlertFeature): number {
  const ms = new Date(alert.properties.publication_datetime ?? 0).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/** Whether the area of the alert holds the point. An area that cannot be read does not. */
export function isForPointZone(alert: GeoMetAlertFeature, latitude: number, longitude: number): boolean {
  return polygonsContain(latitude, longitude, readPolygons(alert.geometry));
}

/**
 * The alerts in display order. More than `limit` of them: type, colour, the zone of the point, the newest.
 * No more than `limit`: type, then the newest. The input is not changed.
 */
export function sortGeoMetAlerts(
  alerts: readonly GeoMetAlertFeature[],
  latitude: number,
  longitude: number,
  limit: number
): GeoMetAlertFeature[] {
  const isCut = alerts.length > limit;
  return alerts
    .map(alert => ({
      alert,
      ranks: [
        typeRank(alert),
        isCut ? colourRank(alert) : 0,
        isCut && isForPointZone(alert, latitude, longitude) ? 0 : 1,
        -publishedMs(alert)
      ]
    }))
    .sort((a, b) => a.ranks.map((rank, i) => rank - b.ranks[i]).find(difference => difference !== 0) ?? 0)
    .map(({ alert }) => alert);
}

/** The colour in the words of this server, so that a count never prints text of the feed. */
function colourLabel(alert: GeoMetAlertFeature): string {
  const colour = colourOf(alert)?.toLowerCase();
  if (colour === undefined) return 'no colour';
  return COLOUR_ORDER.has(colour) ? capitalize(colour) : 'another colour';
}

/** Each colour with its number: Red, Orange, Yellow, then the rest. Empty when no alert has a colour. */
export function geoMetColourCounts(alerts: readonly GeoMetAlertFeature[]): Array<{ colour: string; count: number }> {
  const labels = alerts.map(colourLabel);
  if (labels.every(label => label === 'no colour')) return [];
  return ['Red', 'Orange', 'Yellow', 'another colour', 'no colour']
    .map(colour => ({ colour, count: labels.filter(label => label === colour).length }))
    .filter(({ count }) => count > 0);
}

/** What the line for the alerts not shown says about them: " (1 Red, 2 Yellow; 1 of them for the zone of this place)". */
export function geoMetLeftOut(alerts: readonly GeoMetAlertFeature[], latitude: number, longitude: number): string {
  const colours = geoMetColourCounts(alerts).map(({ colour, count }) => `${count} ${colour}`).join(', ');
  const here = alerts.filter(alert => isForPointZone(alert, latitude, longitude)).length;
  const parts = [
    ...(colours === '' ? [] : [colours]),
    ...(here === 0 ? [] : [`${here} of them for the zone of this place`])
  ];
  return parts.length === 0 ? '' : ` (${parts.join('; ')})`;
}
