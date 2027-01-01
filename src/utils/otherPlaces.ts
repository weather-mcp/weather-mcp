/**
 * Which other well-known places have the name that the caller sent, and the sentence that names them.
 *
 * A bare name such as `Río Grande` or `London` belongs to several towns. The place lookup picks one,
 * and an answer for the wrong one can be a wrong all-clear for the reader. This module never changes
 * the pick. It selects towns of the same name in other countries, from a list the geocoding service
 * has read, and builds one sentence. The absence of the sentence says nothing: a lookup that failed
 * gives none either, so no text may say that names are checked.
 *
 * Every candidate field is untrusted. Pure and I/O-free.
 */

import { calculateDistance } from './distance.js';
import { joinNames, singleLineText } from './upstreamText.js';

/** One result of the Open-Meteo geocoder, as it came. */
export interface PlaceCandidate {
  name?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  admin1?: unknown;
  country?: unknown;
  country_code?: unknown;
  population?: unknown;
  feature_code?: unknown;
}

/** The place that the lookup picked. */
export interface ChosenPlace {
  latitude: number;
  longitude: number;
  country_code?: string;
}

/** Up to `MAX_LISTED_PLACES` places, ready to print, and whether there are others. */
export interface OtherPlaces {
  places: string[];
  more: boolean;
}

/** Results read from one list. */
export const MAX_CANDIDATES = 20;
/** A town this near is taken as the chosen place itself. */
export const SAME_PLACE_KM = 50;
/** The least population of a place that is named. */
export const MIN_POPULATION = 15_000;
/** The least population of a place that is named, as a share of the chosen place's. */
export const MIN_POPULATION_SHARE = 0.1;
/** A place with this population is named whatever its share. */
export const ALWAYS_NAMED_POPULATION = 250_000;
/** Places named in one sentence, one for each country at most. */
export const MAX_LISTED_PLACES = 3;
/** A longer text is taken as an address or a description, not a name. */
export const MAX_BARE_NAME_LENGTH = 100;

/** Accents, case and the width of spaces do not tell two names apart. */
function foldName(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * A decimal digit of any script, or a comma: ASCII, Arabic, ideographic, vertical, small, fullwidth and
 * halfwidth. The test decides where a query is sent, so it must hold for every script.
 */
const DIGIT_OR_COMMA = /[\p{Nd},\u060C\u3001\uFE10\uFE11\uFE50\uFE51\uFF0C\uFF64]/u;

/** True for a name with nothing beside it: a comma or a digit means that the caller chose already. */
export function isBarePlaceName(query: string): boolean {
  return query.trim().length > 0 && query.length <= MAX_BARE_NAME_LENGTH && !DIGIT_OR_COMMA.test(query);
}

interface Town {
  name: string;
  code: string;
  distanceKm: number;
  population: number;
  admin1: unknown;
  country: unknown;
}

/** The candidate as a town, or undefined when it is no town or lacks a name, a code or a position. */
function readTown(chosen: ChosenPlace, candidate: PlaceCandidate): Town | undefined {
  const { name, latitude, longitude, population, feature_code } = candidate;
  const code = singleLineText(candidate.country_code)?.toUpperCase();
  if (typeof name !== 'string' || code === undefined) return undefined;
  if (typeof feature_code !== 'string' || !feature_code.startsWith('PPL')) return undefined;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude)) return undefined;
  if (typeof longitude !== 'number' || !Number.isFinite(longitude)) return undefined;
  return {
    name,
    code,
    distanceKm: calculateDistance(chosen.latitude, chosen.longitude, latitude, longitude),
    population: typeof population === 'number' && Number.isFinite(population) ? population : 0,
    admin1: candidate.admin1,
    country: candidate.country
  };
}

/** The English name of a country code; the code itself when there is none. */
function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code; // `.of` throws on a text that is no region code
  }
}

function placeText(town: Town): string {
  return [town.name, town.admin1, singleLineText(town.country) ?? countryName(town.code)]
    .map(singleLineText)
    .filter((part) => part !== undefined)
    .join(', ');
}

/**
 * The well-known towns abroad with exactly the name that the caller sent, the largest of each
 * country, by population.
 *
 * The chosen place is as large as the largest town within `SAME_PLACE_KM` of it, and 0 when there is
 * none: a river that carries the name hides no town. The countries of those near towns are left out
 * with the chosen country, because two geocoders can give one place two codes (`US` and `PR` for
 * San Juan).
 */
export function selectOtherPlaces(
  query: string,
  chosen: ChosenPlace,
  candidates: readonly PlaceCandidate[]
): OtherPlaces {
  const towns = candidates
    .slice(0, MAX_CANDIDATES)
    .map((candidate) => readTown(chosen, candidate))
    .filter((town) => town !== undefined);

  const near = towns.filter((town) => town.distanceKm <= SAME_PLACE_KM);
  const ownCountries = new Set(near.map((town) => town.code));
  const chosenCode = singleLineText(chosen.country_code)?.toUpperCase();
  if (chosenCode !== undefined) ownCountries.add(chosenCode);
  const ownPopulation = Math.max(0, ...near.map((town) => town.population));

  const wanted = foldName(query);
  const largest = new Map<string, Town>();
  for (const town of towns) {
    if (ownCountries.has(town.code) || foldName(town.name) !== wanted) continue;
    if (town.population < MIN_POPULATION) continue;
    if (
      town.population < MIN_POPULATION_SHARE * ownPopulation &&
      town.population < ALWAYS_NAMED_POPULATION
    ) {
      continue;
    }
    const held = largest.get(town.code);
    if (held === undefined || town.population > held.population) largest.set(town.code, town);
  }

  const sorted = [...largest.values()].sort((a, b) => b.population - a.population);
  return {
    places: sorted.slice(0, MAX_LISTED_PLACES).map(placeText),
    more: sorted.length > MAX_LISTED_PLACES
  };
}

/** `A; B; and others`: a semicolon, because the places hold commas. */
function listText(others: OtherPlaces): string {
  return joinNames([...others.places, ...(others.more ? ['and others'] : [])]);
}

/** The paragraph under the `**Location:**` line of a weather answer, or '' with nothing to name. */
export function formatOtherPlacesLine(others: OtherPlaces | undefined): string {
  if (others === undefined || others.places.length === 0) return '';
  return (
    `*This answer is only for the place above. The same name is also: ${listText(others)}. ` +
    'If you mean one of them, add the country to the name.*\n\n'
  );
}

/** The same paragraph for `save_location`, or '' with nothing to name. */
export function formatSavedOtherPlacesLine(others: OtherPlaces | undefined): string {
  if (others === undefined || others.places.length === 0) return '';
  return (
    `*Only the place above was saved. The same name is also: ${listText(others)}. ` +
    'If you mean one of them, save it again with the country in the name.*\n\n'
  );
}
