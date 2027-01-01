/**
 * The order of the Canadian public alerts (MSC GeoMet), and the words for the ones that a display limit leaves out.
 * Pure: no I/O and no clock.
 *
 * GeoMet sends one row for each alert and forecast zone, for a box around the point, so a storm can give more rows
 * than the answer shows. Such a list is sorted by type, then by Environment Canada's colour, then the rows whose area
 * holds the point, then the newest, and its first rows are shown. The rows that stood first in the order of type and
 * time alone are shown after them: a Red alert moves up, and it never takes the text of another warning away. Places
 * that are then free, up to twice the limit, go to those left that are more severe, by type and then colour, than the
 * least severe one shown. A list that is shown whole keeps the order of type and time.
 */

import type { GeoMetAlertFeature } from '../types/geomet.js';
import { capInstantMs } from './capTime.js';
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

/** The type in lower case and on one line, as every place that prints, counts or sorts by it reads it; '' for none. */
export function geoMetAlertType(alert: GeoMetAlertFeature): string {
  return (singleLineText(alert.properties.alert_type) ?? '').toLowerCase();
}

/** The colour on one line, or `undefined` when there is none. */
function colourOf(alert: GeoMetAlertFeature): string | undefined {
  return singleLineText(alert.properties.risk_colour_en);
}

function colourRank(alert: GeoMetAlertFeature): number {
  return COLOUR_ORDER.get(colourOf(alert)?.toLowerCase() ?? '') ?? UNKNOWN_COLOUR_RANK;
}

/** When the alert was published. A time that names no certain moment is the oldest. */
function publishedMs(alert: GeoMetAlertFeature): number {
  return capInstantMs(alert.properties.publication_datetime) ?? 0;
}

/** Whether the area of the alert holds the point. An area that cannot be read does not. */
export function isForPointZone(alert: GeoMetAlertFeature, latitude: number, longitude: number): boolean {
  return polygonsContain(latitude, longitude, readPolygons(alert.geometry));
}

/** Whether the alert counts as one for the point: its area holds the point, or cannot be read. */
function countsForPoint(alert: GeoMetAlertFeature, latitude: number, longitude: number): boolean {
  const polygons = readPolygons(alert.geometry);
  return polygons.length === 0 || polygonsContain(latitude, longitude, polygons);
}

/** The same alerts, those for the point first. Each group keeps its order. */
export function geoMetPointFirst(
  alerts: readonly GeoMetAlertFeature[],
  latitude: number,
  longitude: number
): GeoMetAlertFeature[] {
  const here = (alert: GeoMetAlertFeature): boolean => countsForPoint(alert, latitude, longitude);
  return [...alerts.filter(here), ...alerts.filter(alert => !here(alert))];
}

/**
 * The count above a list that is not empty. GeoMet is asked for a box of 0.25° around the point, so the list can hold
 * alerts of neighbouring zones; they are counted apart. With none for the point the line speaks only of what was found,
 * because the list can be cut, and it is no all-clear.
 */
export function geoMetCountLine(alerts: readonly GeoMetAlertFeature[], latitude: number, longitude: number): string {
  const here = alerts.filter(alert => countsForPoint(alert, latitude, longitude)).length;
  const near = alerts.length - here;
  const plural = (count: number): string => (count > 1 ? 's' : '');
  if (near === 0) return `⚠️ **${here} active alert${plural(here)} found**`;
  const areas = near > 1 ? 'areas' : 'an area';
  return here === 0
    ? `⚠️ **${near} active alert${plural(near)} found for ${areas} within about 25 km, ${near > 1 ? 'none of them' : 'not'} for this point**`
    : `⚠️ **${here} active alert${plural(here)} for this point, and ${near} for ${areas} within about 25 km**`;
}

/**
 * The order of type and then time that a list shown whole has. It is kept as it was, with its lenient reading of both
 * fields, because an answer that is not cut must not change. Two rows with a time that cannot be read stay as they stand.
 */
function byTypeAndTime(alerts: readonly GeoMetAlertFeature[]): GeoMetAlertFeature[] {
  const rank = ({ properties: { alert_type: type } }: GeoMetAlertFeature): number =>
    (typeof type === 'string' ? TYPE_ORDER.get(type.toLowerCase()) : undefined) ?? 4;
  const time = ({ properties: { publication_datetime: published } }: GeoMetAlertFeature): number => {
    try {
      return published ? new Date(published).getTime() : 0;
    } catch {
      return Number.NaN; // An object that cannot be turned into a text.
    }
  };
  return [...alerts].sort((a, b) => rank(a) - rank(b) || time(b) - time(a));
}

/** The severity of an alert as one number, by type and then colour: the lower, the more severe. */
function severityRank(alert: GeoMetAlertFeature): number {
  return (TYPE_ORDER.get(geoMetAlertType(alert)) ?? 4) * 10 + colourRank(alert);
}

/** The alerts by type, colour, the zone of the point and then the newest. */
function bySeverity(alerts: readonly GeoMetAlertFeature[], latitude: number, longitude: number): GeoMetAlertFeature[] {
  return alerts
    .map(alert => ({
      alert,
      ranks: [
        severityRank(alert),
        isForPointZone(alert, latitude, longitude) ? 0 : 1,
        -publishedMs(alert)
      ]
    }))
    .sort((a, b) => a.ranks.map((rank, i) => rank - b.ranks[i]).find(difference => difference !== 0) ?? 0)
    .map(({ alert }) => alert);
}

/**
 * The alerts by colour and then type. For a line that names hazards and has a limit, so that a Red advisory, or one with
 * no colour or an unknown one, is not left out behind many Yellow warnings.
 */
export function geoMetByColourThenType(alerts: readonly GeoMetAlertFeature[]): GeoMetAlertFeature[] {
  return [...alerts].sort((a, b) => colourRank(a) - colourRank(b) || severityRank(a) - severityRank(b));
}

/** What an answer shows of a list of alerts. Every alert is in one of the three. */
export interface GeoMetSelection {
  /** The first `limit` alerts. */
  shown: GeoMetAlertFeature[];
  /**
   * At most `limit` more: those that the order of type and time alone puts among the first `limit`, and in the free
   * places those of the rest that are more severe than the least severe one shown.
   */
  kept: GeoMetAlertFeature[];
  /** Those that are only counted. */
  leftOut: GeoMetAlertFeature[];
}

/** Choose the alerts that an answer shows. The input is not changed. */
export function selectGeoMetAlerts(
  alerts: readonly GeoMetAlertFeature[],
  latitude: number,
  longitude: number,
  limit: number
): GeoMetSelection {
  const plain = byTypeAndTime(alerts);
  if (alerts.length <= limit) return { shown: plain, kept: [], leftOut: [] };
  const sorted = bySeverity(alerts, latitude, longitude);
  const first = new Set(plain.slice(0, limit));
  const rest = sorted.slice(limit);
  const old = rest.filter(alert => first.has(alert));
  const shown = sorted.slice(0, limit);
  const leastSevere = Math.max(...[...shown, ...old].map(severityRank));
  const moreSevere = rest.filter(alert => !first.has(alert) && severityRank(alert) < leastSevere);
  const kept = new Set([...old, ...moreSevere.slice(0, limit - old.length)]);
  return {
    shown,
    kept: rest.filter(alert => kept.has(alert)),
    leftOut: rest.filter(alert => !kept.has(alert))
  };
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
