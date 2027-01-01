import { isInUS } from './geography.js';

/**
 * NWS alert-authority country codes, the forecast-discussion office candidate,
 * and the US-station point predicate shared by the normals cascade and the
 * observed station-days section (pure; imports only `isInUS` from `geography.ts`).
 *
 * The code sets have two consumers: the critical-alert banner (`resolveCriticalAlertBanner` in
 * `src/handlers/criticalAlertBanner.ts`) and `get_alerts`'s country router
 * (`src/handlers/alertsHandler.ts`, via `isNwsCountryCode`).
 *
 * **The banner applies `NWS_CODE_PLUS_BOX` together with `isInNwsTerritory`;
 * `get_alerts` deliberately does not.** On 2026-11-11 NWS answered HTTP 200 at
 * Pagan (18.12, 145.76) and the other northern Marianas, which lie outside the
 * `isInNwsTerritory` box. A box-gated router would claim "not covered" where
 * NOAA serves. The banner is a positive-assertion-only element that may omit
 * itself; a router that claims coverage may not.
 */

/**
 * Country codes that settle NWS jurisdiction **on their own**, with no geography.
 *
 * Two sets, not one with a special case: a single set whose membership means
 * different things for different members is how the next reader gets it wrong.
 * The names state the rule.
 *
 * `'pr'` belongs **here and not in `NWS_CODE_PLUS_BOX`, and that is a correctness
 * constraint rather than a style one.** Puerto Rico lives in `isInUS`, *not* in
 * `isInNwsTerritory` — the new predicate covers only the four territories `isInUS`
 * leaves out. Pairing `'pr'` with the territory box would therefore evaluate
 * `false` and silently drop the banner for every Open-Meteo-geocoded Puerto Rico
 * request, turning a coverage fix into a coverage regression. Tidying it across is
 * the obvious wrong move; a mutation row in the plan pins it, and a relocation has
 * the same red set as a deletion.
 *
 * `us` also stays code-alone because making it conditional on a box would silently
 * narrow behaviour this change does not touch.
 *
 * **Which provider emits which value** (G48 — a fixture value the live resolver
 * never produces proves nothing). `us` comes from Census (`CensusGovProvider`
 * hard-codes `'US'`), from Nominatim (`NominatimProvider` upper-cases
 * `address.country_code`; OSM resolves every US territory to `US` at country
 * zoom, measured in issue #86 and again 2026-09-18), and from saved locations.
 * The ISO territory codes `GU`/`MP`/`VI`/`AS`/`PR` come **only** from the
 * Open-Meteo geocoder (`OpenMeteoProvider` passes `item.country_code` through),
 * the last provider in every provider order `GeocodingService` builds, reached
 * when the first two return nothing. So `pr` is reachable on that path and
 * nowhere else.
 *
 * COFA codes (`fm`, `pw`, `mh`) are absent from both sets deliberately: sovereign
 * countries, `/points` answers 500, out of scope until someone asks.
 *
 * Lower-cased, as `NIFC_COVERED_COUNTRIES` is (`wildfireHandler.ts`); these are
 * not geography facts, which is why they live apart from `geography.ts`.
 */
export const NWS_CODE_ALONE: ReadonlySet<string> = new Set(['us', 'pr']);

/**
 * Territory codes that require `isInNwsTerritory` **as well**, wherever the
 * caller is the banner (see the module header: `get_alerts` does not apply it).
 *
 * A country code is a *fast path* — a resolved location already knows its country,
 * so the common case costs no geography at all — and a fast path must not admit
 * what the authoritative predicate rejects. `MP` is the one code in either set that
 * spans served and unserved area: it names the whole Northern Marianas while NWS
 * accepts only the southern arc, so `'MP'` deciding alone would re-open, through
 * the Open-Meteo geocoder, exactly the northern-CNMI request the box was drawn to
 * prevent — an uncached HTTP 400 and its `securityEvent` warn on every call at the
 * points the box exists to exclude.
 */
export const NWS_CODE_PLUS_BOX: ReadonlySet<string> = new Set(['gu', 'mp', 'vi', 'as']);

/** Lower-cased code → true when NWS is the alert authority for that country code, with no geography. */
export function isNwsCountryCode(code: string): boolean {
  return NWS_CODE_ALONE.has(code) || NWS_CODE_PLUS_BOX.has(code);
}

/**
 * True when the point may be given a US station's data (RCC ACIS and NCEI
 * normals, ACIS observed station days): inside the `isInUS` box, **and** a
 * resolved country that NWS serves (`isNwsCountryCode`, any case) or none.
 * The code is trimmed first; an empty or whitespace-only string counts as no country.
 *
 * Raw coordinates carry no country, so a border point such as Windsor, Ontario
 * passes on the box alone: the deliberate residual (no reverse lookup). A place
 * resolved to Canada inside the box does not pass.
 */
export function isUsStationPoint(
  latitude: number,
  longitude: number,
  countryCode: string | undefined
): boolean {
  const code = typeof countryCode === 'string' ? countryCode.trim().toLowerCase() : '';
  return isInUS(latitude, longitude) && (code.length === 0 || isNwsCountryCode(code));
}

/**
 * Generous boxes around the NWS-served places `isInUS` leaves out. Used by
 * `isNwsOfficeCandidate`'s no-country-code branch, and two of them by `isInTerritoryWithoutNifc`.
 *
 * **Drawn wide on purpose, the opposite of `isInNwsTerritory`.** A point outside
 * every box is told that forecast discussions come from US NWS offices and the
 * point is outside the area they serve, a negative claim about a named
 * jurisdiction (GOTCHAS G53). A false positive costs one `/points` request that
 * fails into the "office could not be retrieved" note, which is still true. So
 * each box spans the whole island group, not the inhabited part:
 * - the Marianas arc with Guam, Pagan included (NWS answered 200 there on
 *   2026-11-11; `isInNwsTerritory` stops at the southern arc);
 * - the US Virgin Islands;
 * - American Samoa with Swains Island;
 * - the western Aleutians west of 180° (Attu 52.9 N, 172.9 E), which
 *   `isInUS`'s Alaska box (west edge −180) does not reach.
 */
interface LatLonBox {
  latMin: number;
  latMax: number;
  lonMin: number;
  lonMax: number;
}

function isInBox(b: LatLonBox, latitude: number, longitude: number): boolean {
  return latitude >= b.latMin && latitude <= b.latMax && longitude >= b.lonMin && longitude <= b.lonMax;
}

/** The western Aleutians west of 180° (Attu 52.9 N, 172.9 E), which `isInUS`'s Alaska box does not reach. */
const WESTERN_ALEUTIANS_BOX: LatLonBox = { latMin: 51.0, latMax: 53.5, lonMin: 172.0, lonMax: 180.0 };

/** True inside the western-Aleutians box. Shared by the office-candidate pre-filter, the storm-report gate, the primary air-quality scale and the wildfire tool's forced-NIFC coverage check. */
export function isInWesternAleutians(latitude: number, longitude: number): boolean {
  return isInBox(WESTERN_ALEUTIANS_BOX, latitude, longitude);
}

const GUAM_AND_MARIANAS_BOX: LatLonBox = { latMin: 12.5, latMax: 21.0, lonMin: 143.5, lonMax: 147.0 };
/** American Samoa with Swains Island. */
const AMERICAN_SAMOA_BOX: LatLonBox = { latMin: -15.0, latMax: -10.5, lonMin: -171.5, lonMax: -168.0 };

const NWS_OFFICE_CANDIDATE_BOXES: ReadonlyArray<LatLonBox> = [
  GUAM_AND_MARIANAS_BOX,
  { latMin: 17.4, latMax: 18.8, lonMin: -65.3, lonMax: -64.2 }, // US Virgin Islands
  AMERICAN_SAMOA_BOX,
  WESTERN_ALEUTIANS_BOX,
];

/** In the open sea between Guam (north tip 13.65 N) and Rota, the southernmost of the Northern Marianas (14.11 N). */
const GUAM_NORTH_LIMIT = 13.9;

/**
 * True in American Samoa (with Swains Island) and in the Northern Marianas: the US territories for which NIFC
 * publishes no fires. The place decides and not the country code, because OSM answers `us` for both (G53).
 * The boxes are wide on purpose: nothing else in them is covered by NIFC either.
 */
export function isInTerritoryWithoutNifc(latitude: number, longitude: number): boolean {
  return isInBox(AMERICAN_SAMOA_BOX, latitude, longitude)
    || (latitude > GUAM_NORTH_LIMIT && isInBox(GUAM_AND_MARIANAS_BOX, latitude, longitude));
}

/**
 * True when a US NWS forecast office may serve this point, so a forecast
 * discussion is worth looking up. **A `false` here is rendered** as "outside the
 * area they serve", so this predicate errs wide.
 *
 * It is deliberately **not** the critical-alert banner's pre-filter. The banner
 * is positive-assertion-only and vetoes `MP` outside the southern-arc box; that
 * would print a false negative at Pagan.
 *
 * - A country code (any case; an empty string counts as absent) decides alone:
 *   `isNwsCountryCode`, with **no box veto**.
 * - With no code: `isInUS`, or one of `NWS_OFFICE_CANDIDATE_BOXES`.
 *
 * A `true` asserts nothing. The caller still resolves the office through
 * `/points`, and a failure there renders the office-unavailable note, never the
 * outside sentence.
 */
export function isNwsOfficeCandidate(
  latitude: number,
  longitude: number,
  countryCode?: string
): boolean {
  if (typeof countryCode === 'string' && countryCode.length > 0) {
    return isNwsCountryCode(countryCode.toLowerCase());
  }
  if (isInUS(latitude, longitude)) return true;
  return NWS_OFFICE_CANDIDATE_BOXES.some((b) => isInBox(b, latitude, longitude));
}
