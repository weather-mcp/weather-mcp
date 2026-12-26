/**
 * The area that three MeteoAlarm feeds cover, and the overseas places they do not (pure, no I/O).
 *
 * `get_alerts` picks a MeteoAlarm feed by country code. OpenStreetMap, at the country zoom the server
 * asks (`zoom=3`), gives most overseas territories the code of their parent state (GOTCHAS G207): `fr` in
 * Réunion, `nl` on Bonaire, `no` in Longyearbyen. The feeds of France, the Netherlands and Norway hold
 * warnings for the European part only, so there the code alone would show mainland warnings, or an
 * all-clear when the mainland is quiet. The feeds of Spain, Portugal and Finland do name their islands
 * and enclaves, so every other member keeps the route by code alone.
 *
 * **The box runs only after the code**, so foreign land inside a box does not matter (G99), and the boxes
 * are generous on purpose. Measured 2026-12-24:
 *   - `fr`: OSM extent of the European part, sea included, 41.26–51.31, −5.45–9.83 (R1403916); the feed's
 *     97 areas lie inside 41.4–51.1° N, 4.8° W–9.6° E.
 *   - `nl`: OSM north to 53.75, east to 7.23 (R47796); the feed's 25 areas inside 50.8–54.2° N, 2.3–7.2° E.
 *   - `no`: OSM 57.76–71.38, 4.09–31.76 (R1059668); the feed's polygons between 58.2 and 71.2° N. The
 *     nearest place to keep out is Svalbard's sea limit at 74.1° N; Jan Mayen is kept out by longitude.
 * Everything inside a box gets the mainland answer, its ✅ included, so widen one only against the feed's
 * own areas.
 *
 * The named boxes give the place its true name and its official warning service. They are read only for a
 * point outside its parent's feed box, and only among the places of that parent.
 *
 * Svalbard and Jan Mayen have a source of their own: MET Norway's MetAlerts list (`metAlertsPlace`,
 * `src/services/metAlerts.ts`). Their two boxes also pick the warnings that are shown as "around" the place.
 * On the mainland that list is read beside MeteoAlarm's, and a warning that only it holds takes the ✅ away
 * when it touches the `no` box.
 */

/** A place that shares a parent state with a MeteoAlarm feed which does not cover it. */
export interface OverseasArea {
  /** The place, or "this part of France". Absent for a territory's own code outside every named box. */
  name?: string;
  /** The parent state as it reads after "The MeteoAlarm feed for". */
  parentName: string;
  /** What the parent's feed does cover, as it reads after "covers only". */
  feedCovers: string;
  /** The official warning service of the place. */
  service?: string;
  /** Its warnings page. */
  url?: string;
}

/** Inclusive on all four edges. */
interface Box {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface OverseasPlace extends Box {
  parent: string;
  name: string;
  service: string;
  url?: string;
}

interface FeedArea extends Box {
  parentName: string;
  feedCovers: string;
}

const FEED_AREAS: ReadonlyMap<string, FeedArea> = new Map([
  ['fr', { minLat: 40, maxLat: 53, minLon: -8, maxLon: 12, parentName: 'France', feedCovers: 'mainland France and Corsica' }],
  ['nl', { minLat: 49, maxLat: 57, minLon: 0, maxLon: 9, parentName: 'the Netherlands', feedCovers: 'the European Netherlands' }],
  ['no', { minLat: 57, maxLat: 72.5, minLon: 2, maxLon: 34, parentName: 'Norway', feedCovers: 'mainland Norway and its coastal waters' }],
]);

/**
 * A territory's own ISO code → its parent, for this lookup only. The Open-Meteo geocoder answers with
 * these (`RE` for Saint-Denis), and a saved location can hold one, so both forms give the same text.
 */
const PARENT_OF_OWN_CODE: ReadonlyMap<string, string> = new Map([
  ...['gp', 'mq', 'mf', 'bl', 'gf', 'pm', 're', 'yt', 'nc', 'pf', 'wf', 'tf', 'cp'].map((code) => [code, 'fr'] as const),
  ...['aw', 'cw', 'sx', 'bq'].map((code) => [code, 'nl'] as const),
  ...['sj', 'bv'].map((code) => [code, 'no'] as const),
]);

const METEO_FRANCE = 'Météo-France';
const KNMI_CARIBBEAN =
  'https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/caribisch-nederland';
/** MET Norway's own page of its warnings. */
export const YR_WARNINGS = 'https://www.yr.no/en/weather-warnings';

/** Boxes are disjoint within a parent. Every page was opened 2026-12-24. Exported for the disjointness test. */
export const OVERSEAS_PLACES: ReadonlyArray<OverseasPlace> = [
  { parent: 'fr', name: 'Guadeloupe', minLat: 15.7, maxLat: 16.7, minLon: -62, maxLon: -60.8, service: METEO_FRANCE, url: 'https://meteofrance.gp/fr/vigilance/guadeloupe' },
  { parent: 'fr', name: 'Martinique', minLat: 14.2, maxLat: 15.1, minLon: -61.5, maxLon: -60.6, service: METEO_FRANCE, url: 'https://meteofrance.mq/fr/vigilance' },
  { parent: 'fr', name: 'Saint-Martin and Saint-Barthélemy', minLat: 17.7, maxLat: 18.4, minLon: -63.4, maxLon: -62.5, service: METEO_FRANCE, url: 'https://meteofrance.gp/fr/vigilance/saint-martin-saint-barthelemy' },
  { parent: 'fr', name: 'French Guiana', minLat: 2, maxLat: 7, minLon: -55, maxLon: -51, service: METEO_FRANCE, url: 'https://meteofrance.gf/fr/vigilance' },
  { parent: 'fr', name: 'Saint-Pierre and Miquelon', minLat: 46.3, maxLat: 47.6, minLon: -57, maxLon: -55.7, service: METEO_FRANCE, url: 'https://meteofrance.pm/fr/vigilance' },
  { parent: 'fr', name: 'Réunion', minLat: -21.7, maxLat: -20.5, minLon: 54.9, maxLon: 56.1, service: METEO_FRANCE, url: 'https://vigilance.meteofrance.fr/fr/la-reunion' },
  { parent: 'fr', name: 'Mayotte', minLat: -13.3, maxLat: -12.3, minLon: 44.7, maxLon: 45.6, service: METEO_FRANCE, url: 'https://vigilance.meteofrance.fr/fr/mayotte' },
  { parent: 'fr', name: 'New Caledonia', minLat: -27, maxLat: -17, minLon: 156, maxLon: 173, service: METEO_FRANCE, url: 'https://meteo.nc/fr/vigilance' },
  { parent: 'fr', name: 'French Polynesia', minLat: -28.5, maxLat: -7, minLon: -155, maxLon: -134, service: METEO_FRANCE, url: 'https://meteo.pf/fr/vigilance' },
  // meteo.wf has no /vigilance page (404).
  { parent: 'fr', name: 'Wallis and Futuna', minLat: -14.7, maxLat: -12.9, minLon: -178.6, maxLon: -175.9, service: METEO_FRANCE, url: 'https://meteo.wf/fr' },

  { parent: 'nl', name: 'Bonaire', minLat: 11.8, maxLat: 12.6, minLon: -68.55, maxLon: -68, service: 'KNMI', url: KNMI_CARIBBEAN },
  { parent: 'nl', name: 'Curaçao', minLat: 11.8, maxLat: 12.6, minLon: -69.4, maxLon: -68.62, service: 'Meteorological Department Curaçao', url: 'https://www.meteo.cw' },
  { parent: 'nl', name: 'Aruba', minLat: 12.2, maxLat: 12.9, minLon: -70.4, maxLon: -69.7, service: 'Departamento Meteorologico Aruba', url: 'https://www.meteo.aw' },
  { parent: 'nl', name: 'Saba and Sint Eustatius', minLat: 17.2, maxLat: 17.8, minLon: -63.6, maxLon: -62.75, service: 'KNMI', url: KNMI_CARIBBEAN },
  { parent: 'nl', name: 'Sint Maarten', minLat: 17.85, maxLat: 18.2, minLon: -63.4, maxLon: -62.8, service: 'Meteorological Department St. Maarten', url: 'https://www.meteosxm.com' },

  // The list page, whose county filter names both. The map page (/en/map/warnings) stayed empty when opened.
  { parent: 'no', name: 'Svalbard', minLat: 74, maxLat: 81.5, minLon: 9, maxLon: 35.5, service: 'MET Norway', url: YR_WARNINGS },
  { parent: 'no', name: 'Jan Mayen', minLat: 70.5, maxLat: 71.5, minLon: -10, maxLon: -7, service: 'MET Norway', url: YR_WARNINGS },
];

function isInBox(box: Box, latitude: number, longitude: number): boolean {
  return (
    latitude >= box.minLat && latitude <= box.maxLat && longitude >= box.minLon && longitude <= box.maxLon
  );
}

/** The area of the feed for Norway: the mainland and its coastal waters. */
export function mainlandNorwayBox(): Box | undefined {
  return FEED_AREAS.get('no');
}

/**
 * The overseas place at a point whose country is served by a feed that does not cover it, else `undefined`:
 * for every point the feed covers, and for every country without a row here. `countryCode` is lowercase.
 */
export function overseasArea(
  countryCode: string,
  latitude: number,
  longitude: number
): OverseasArea | undefined {
  const parentOfOwnCode = PARENT_OF_OWN_CODE.get(countryCode);
  const parent = parentOfOwnCode ?? countryCode;
  const feed = FEED_AREAS.get(parent);
  if (feed === undefined || isInBox(feed, latitude, longitude)) {
    return undefined;
  }

  const { parentName, feedCovers } = feed;
  const place = OVERSEAS_PLACES.find((row) => row.parent === parent && isInBox(row, latitude, longitude));
  if (place !== undefined) {
    const { name, service, url } = place;
    return { name, parentName, feedCovers, service, ...(url === undefined ? {} : { url }) };
  }
  // An own code already names the place ("Bouvet Island"), so the caller uses that name.
  return parentOfOwnCode === undefined
    ? { name: `this part of ${parentName}`, parentName, feedCovers }
    : { parentName, feedCovers };
}

/**
 * Svalbard or Jan Mayen, when MET Norway's own warning list is to be read for the point, else `undefined`.
 *
 * The code is compared first: `no` (what OpenStreetMap gives there), `sj` (what other geocoders give), and
 * `null` for a point with no known country, because the open sea has none and no other land lies in the two
 * boxes. `countryCode` is lowercase.
 */
export function metAlertsPlace(
  countryCode: string | null,
  latitude: number,
  longitude: number
): OverseasPlace | undefined {
  if (countryCode !== null && countryCode !== 'no' && countryCode !== 'sj') {
    return undefined;
  }
  return OVERSEAS_PLACES.find((row) => row.parent === 'no' && isInBox(row, latitude, longitude));
}
