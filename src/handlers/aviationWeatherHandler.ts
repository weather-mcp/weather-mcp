/**
 * Handler for get_aviation_weather — hazards at the point (SIGMETs, G-AIRMETs), the TAF, the TAF
 * airport's METAR and nearby pilot reports, in that order.
 *
 * The reference point is an ICAO `station` (resolved through the AWC's station info) or a
 * location (coordinates, a saved `location_name`, or a geocoded `city_name`), never both. Every
 * source is then fetched at once.
 *
 * The TAF, SIGMET and G-AIRMET feeds are contract sources (plan GD4): a failed request renders a
 * "could not be retrieved" line and is never read as "none" (G115). A feed that is empty, over its
 * cap, stale, changing cycles, or holding advisories that cannot be tested never renders the
 * categorical "No ... contains this point" sentence. The METAR and the PIREPs are garnish: one
 * note on failure. The G-AIRMET part reads three forecast-hour pulls: a failed hour gets its own
 * "could not be retrieved" line beside the hours that answered, and the part fails as a whole
 * only when all three pulls fail. `isError` is set only when TAF, SIGMET, all three G-AIRMET
 * pulls and PIREPs all failed.
 *
 * Every time is Zulu (`formatZulu`, `getUTC*` only, G162) and every quantity is in aviation
 * units whatever the server's unit setting: this handler never reads the unit preferences.
 * Upstream raw text renders verbatim inside a fence from `fenceRawText` (`src/utils/upstreamText.ts`,
 * GD8), never through `escapeMarkdown` (G116).
 */

import type { AviationWeatherService } from '../services/aviationWeather.js';
import type { LocationStore } from '../services/locationStore.js';
import type { GeocodingService } from '../services/geocoding.js';
import type {
  AwcStationInfo,
  GAirmetAdvisory,
  MetarObservation,
  PilotReport,
  SigmetAdvisory,
  TafForecast
} from '../types/aviationWeather.js';
import { InvalidLocationError, errorTextForCaller } from '../errors/ApiError.js';
import { resolveLocationAsync, prependLocationLine, type LocationInput } from '../utils/locationResolver.js';
import { validateStationId } from '../utils/validation.js';
import { fenceRawText, joinNames, singleLineText } from '../utils/upstreamText.js';
import { getDefaultLocation } from '../config/defaultLocation.js';
import { SEARCH_TIERS, FAR_MAX_KM, NEAR_MAX_KM } from '../utils/metarStation.js';
import {
  MAX_TAF_GROUPS,
  decodeTafGroups,
  pickNearestTaf,
  tafSearchBox,
  type TafGroup,
  type TafPick
} from '../utils/tafForecast.js';
import { formatZulu, formatZuluRange } from '../utils/zuluTime.js';
import { formatObservationAge } from '../utils/timezone.js';
import { describeErrorForLogging, logger } from '../utils/logger.js';
import {
  MAX_HAZARD_ITEMS,
  evaluateGAirmets,
  evaluateSigmets,
  formatGAirmetAltitude,
  formatSigmetAltitude,
  hazardGloss,
  isOutsideGAirmetDomain,
  type GAirmetMatch,
  type GAirmetPull,
  type UntestableGAirmet,
  type UntestableReason,
  type UntestableSigmet
} from '../utils/aviationHazards.js';
import {
  PIREP_MAX_AGE_HOURS,
  PIREP_RADIUS_KM,
  PIREP_UPSTREAM_ROW_CEILING,
  pirepSearchBox,
  selectPireps,
  type ListedPirep
} from '../utils/pilotReports.js';
import { toolText } from '../utils/toolMention.js';

export interface AviationHandlerResult {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

/** Kilometres in one nautical mile. */
const KM_PER_NM = 1.852;

/** Heights at or above this many feet also render as a flight level (GD9). */
const FLIGHT_LEVEL_FROM_FT = 18000;

/** The fixed not-a-briefing line (pinned whole by the tests). */
export const AVIATION_BRIEFING_DISCLAIMER =
  '*This is not an official flight briefing. For flight planning, get a briefing from an official source: Flight Service (1-800-WX-BRIEF, 1800wxbrief.com) in the United States, or your national aeronautical briefing service.*';

/** The fixed data-source line. */
export const AVIATION_SOURCE_LINE = '*Data source: NOAA Aviation Weather Center (aviationweather.gov)*';

/** The fixed units line. */
export const AVIATION_UNITS_LINE =
  '*Times are UTC (Z). Wind is in knots, visibility in statute miles and heights in feet, whatever this server\'s unit setting.*';

/** The fixed none-near sentence: a statement about distance, not weather. */
export const NO_TAF_NEAR_SENTENCE = `No TAF-issuing airport within ${Math.round(FAR_MAX_KM / KM_PER_NM)} nm (${FAR_MAX_KM} km) of this point. That is a statement about distance, not about the weather.`;

const STATION_LOCATION_CONFLICT_MESSAGE =
  'Provide either station or a location (latitude and longitude, location_name, or city_name), not both.';

const noReferenceMessage = (): string =>
  'Provide one of: an ICAO station, coordinates (latitude + longitude), a saved location_name, or a city_name.\n\n' +
  'Examples:\n' +
  '  - Using an airport: station="KJFK"\n' +
  '  - Using coordinates: latitude=47.6062, longitude=-122.3321\n' +
  '  - Using saved location: location_name="home"\n' +
  '  - Using a city name: city_name="Paris, France"\n\n' +
  toolText('Use save_location to save frequently used locations. ') +
  'The server operator can ' +
  'also set the WEATHER_DEFAULT_LOCATION environment variable to supply a ' +
  'fallback location for calls like this one.';

const LOCATION_FIELDS = ['latitude', 'longitude', 'location_name', 'city_name'] as const;

// ---------------------------------------------------------------------------
// Shared render helpers (T9 reuses these; there is no second fence rule)
// ---------------------------------------------------------------------------

/** Kilometres as whole nautical miles, e.g. `64 nm`. */
export function formatNauticalMiles(km: number): string {
  return `${Math.round(km / KM_PER_NM)} nm`;
}

/** The flight level of a height, from 18,000 ft (GD9): `FL240`; `undefined` below that. */
export function flightLevelOf(ft: number): string | undefined {
  const rounded = Math.round(ft);
  return rounded >= FLIGHT_LEVEL_FROM_FT ? `FL${String(Math.round(rounded / 100)).padStart(3, '0')}` : undefined;
}

/** Feet with a thousands separator: `3,500 ft`. */
export function formatFeet(ft: number): string {
  return `${Math.round(ft).toLocaleString('en-US')} ft`;
}

/** Feet with the flight level beside it from 18,000 ft: `3,500 ft`, `24,000 ft (FL240)`. */
export function formatHeightFt(ft: number): string {
  const level = flightLevelOf(ft);
  return level !== undefined ? `${formatFeet(ft)} (${level})` : formatFeet(ft);
}

/** The footer every reply ends with. */
export function renderAviationFooter(): string {
  return ['---', AVIATION_SOURCE_LINE, AVIATION_UNITS_LINE, AVIATION_BRIEFING_DISCLAIMER].join('\n\n');
}

// ---------------------------------------------------------------------------
// Input: station, the conflict rule, and the reference point
// ---------------------------------------------------------------------------

function asRecord(args: unknown): Record<string, unknown> {
  return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
}

function isSupplied(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** The point every distance is measured from. */
export interface AviationReference {
  latitude: number;
  longitude: number;
  /** The asked ICAO station, upper-cased; absent for a location request. */
  station?: string;
  /** The station's AWC record, when `station` is set. */
  stationInfo?: AwcStationInfo;
  /** Set for a location request, for `prependLocationLine`. */
  resolved?: Awaited<ReturnType<typeof resolveLocationAsync>>;
}

/**
 * Validate the station, refuse a station beside a location, and resolve the reference point.
 * The conflict is decided before any request or geocode.
 */
export async function resolveAviationReference(
  args: unknown,
  aviationWeatherService: AviationWeatherService,
  locationStore: LocationStore,
  geocodingService: GeocodingService
): Promise<AviationReference> {
  const record = asRecord(args);
  const station = validateStationId(record.station);

  if (station !== undefined && LOCATION_FIELDS.some(field => isSupplied(record[field]))) {
    throw new Error(STATION_LOCATION_CONFLICT_MESSAGE);
  }

  if (station === undefined) {
    // An empty or absent location field counts as not given, as an empty `station` already does;
    // any supplied value keeps the resolver's own answer.
    if (LOCATION_FIELDS.every(field => !isSupplied(record[field])) && getDefaultLocation() === undefined) {
      throw new Error(noReferenceMessage());
    }
    const resolved = await resolveLocationAsync(record as LocationInput, locationStore, geocodingService);
    return { latitude: resolved.latitude, longitude: resolved.longitude, resolved };
  }

  const info = await aviationWeatherService.getStationInfo(station);
  if (info === null) {
    throw new InvalidLocationError(
      'AviationWeather',
      `Station "${station}" was not found at the Aviation Weather Center. Check the four-character ICAO identifier, for example KJFK or EGLL.`
    );
  }
  if (!isFiniteNumber(info.lat) || !isFiniteNumber(info.lon) || Math.abs(info.lat) > 90 || Math.abs(info.lon) > 180) {
    throw new InvalidLocationError(
      'AviationWeather',
      `Station "${station}" was found at the Aviation Weather Center, but its record has no usable position.`
    );
  }

  return { latitude: info.lat, longitude: info.lon, station, stationInfo: info };
}

// ---------------------------------------------------------------------------
// The TAF chain
// ---------------------------------------------------------------------------

/**
 * What the TAF chain found:
 * - `own`: the asked station's TAF;
 * - `nearest`: the nearest TAF airport, because a point was asked or the station has none;
 * - `none`: no TAF airport within `FAR_MAX_KM`;
 * - `failed`: a request failed. Never read as `none` (G115).
 */
export type TafOutcome =
  | { kind: 'own'; taf: TafForecast }
  | { kind: 'nearest'; pick: TafPick }
  | { kind: 'none' }
  | { kind: 'failed'; error: unknown };

function isCurrentTaf(taf: TafForecast, now: Date): boolean {
  return (
    typeof taf.rawTAF === 'string' &&
    taf.rawTAF.length > 0 &&
    isFiniteNumber(taf.validTimeTo) &&
    taf.validTimeTo * 1000 > now.getTime()
  );
}

/**
 * Walk `SEARCH_TIERS`, querying every box `tafSearchBox` returns for a tier (two slices near
 * +-180) and merging the rows by `icaoId` before picking. A failure of any slice is a failure of
 * the whole chain; it is thrown, never turned into "none".
 */
async function searchNearestTaf(
  aviationWeatherService: AviationWeatherService,
  latitude: number,
  longitude: number,
  now: Date
): Promise<TafPick | null> {
  for (const tier of SEARCH_TIERS) {
    const boxes = tafSearchBox(latitude, longitude, tier);
    const merged = new Map<string, TafForecast>();
    const anonymous: TafForecast[] = [];
    for (const box of boxes) {
      const rows = await aviationWeatherService.getTafsInBoundingBox(box);
      for (const row of rows) {
        if (typeof row.icaoId === 'string' && row.icaoId.length > 0) {
          if (!merged.has(row.icaoId)) merged.set(row.icaoId, row);
        } else {
          anonymous.push(row);
        }
      }
    }
    const pick = pickNearestTaf([...merged.values(), ...anonymous], latitude, longitude, now, tier);
    if (pick !== null) {
      return pick;
    }
  }
  return null;
}

/** Run the TAF chain for a reference point. Never throws: a failure is the `failed` outcome. */
export async function runTafChain(
  aviationWeatherService: AviationWeatherService,
  reference: AviationReference,
  now: Date
): Promise<TafOutcome> {
  try {
    if (reference.station !== undefined) {
      const siteType = reference.stationInfo?.siteType;
      const issuesNoTaf = Array.isArray(siteType) && !siteType.includes('TAF');
      if (!issuesNoTaf) {
        const taf = await aviationWeatherService.getTafByStation(reference.station);
        if (taf !== null && isCurrentTaf(taf, now)) {
          return { kind: 'own', taf };
        }
      }
    }

    const pick = await searchNearestTaf(aviationWeatherService, reference.latitude, reference.longitude, now);
    if (pick === null) {
      logger.info('No TAF airport within any search tier', {
        widestTierDegrees: SEARCH_TIERS[SEARCH_TIERS.length - 1]
      });
      return { kind: 'none' };
    }
    // The same code as `tafAirport` reads: a padded one must not make the station its own neighbour.
    if (reference.station !== undefined && singleLineText(pick.taf.icaoId) === reference.station) {
      return { kind: 'own', taf: pick.taf };
    }
    return { kind: 'nearest', pick };
  } catch (error) {
    logger.warn('TAF lookup failed', { error: describeErrorForLogging(error) });
    return { kind: 'failed', error };
  }
}

/** The ICAO of the chosen TAF airport, when one was chosen. */
export function tafAirport(outcome: TafOutcome): string | undefined {
  const taf = outcome.kind === 'own' ? outcome.taf : outcome.kind === 'nearest' ? outcome.pick.taf : undefined;
  return singleLineText(taf?.icaoId);
}

// ---------------------------------------------------------------------------
// TAF rendering
// ---------------------------------------------------------------------------

function changeLabel(group: TafGroup): string {
  let label: string;
  switch (group.change) {
    case 'initial':
      label = 'Initial';
      break;
    case 'FM':
      label = 'FM (from)';
      break;
    case 'TEMPO':
      label = 'TEMPO (temporary)';
      break;
    case 'BECMG': {
      const by = group.becomingMs !== undefined ? formatZulu(group.becomingMs) : undefined;
      label = by !== undefined ? `BECMG (becoming, by ${by})` : 'BECMG (becoming)';
      break;
    }
    case 'PROB':
      // One statement of the number (review claude-MINOR-1): `PROB40 (40% probability)`.
      return group.probability !== undefined ? `PROB${group.probability} (${group.probability}% probability)` : 'PROB';
    default:
      label = singleLineText(group.change) ?? 'change type not stated';
  }
  if (group.probability !== undefined) {
    label += `, ${group.probability}% probability`;
  }
  return label;
}

function windText(group: TafGroup): string | undefined {
  const speed = group.windSpeedKt;
  if (speed === undefined) {
    return undefined;
  }
  if (speed === 0 && (group.gustKt === undefined || group.gustKt === 0)) {
    return 'wind calm';
  }
  const gust = group.gustKt !== undefined && group.gustKt > 0 ? `, gusting ${group.gustKt} kt` : '';
  const direction = group.windDirection;
  if (direction === 'variable') {
    return `wind variable at ${speed} kt${gust}`;
  }
  if (direction === undefined) {
    return `wind ${speed} kt, direction not stated${gust}`;
  }
  return `wind ${String(Math.round(direction)).padStart(3, '0')}° at ${speed} kt${gust}`;
}

function visibilityText(group: TafGroup): string | undefined {
  const visibility = group.visibility;
  if (visibility === undefined) {
    return undefined;
  }
  const miles = Number(visibility.miles.toFixed(2));
  return visibility.qualifier === 'plus' ? `visibility more than ${miles} SM` : `visibility ${miles} SM`;
}

function ceilingText(group: TafGroup): string | undefined {
  if (group.ceilingFt !== undefined) {
    if (group.ceilingCover === 'VV') {
      return `vertical visibility ${formatHeightFt(group.ceilingFt)}`;
    }
    const notes = [flightLevelOf(group.ceilingFt), group.ceilingCover].filter(
      (note): note is string => note !== undefined
    );
    const suffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';
    const orLower = group.hasLayerWithoutHeight ? ', or lower: another layer has no height stated' : '';
    return `ceiling ${formatFeet(group.ceilingFt)}${suffix}${orLower}`;
  }
  if (group.hasLayerWithoutHeight) {
    return 'ceiling height not stated';
  }
  return group.cloudsStated ? 'no ceiling' : undefined;
}

/** `towering cumulus (SCT, 2,000 ft)`: storm clouds count at any cover, so they stand beside `no ceiling` too. */
function stormCloudText(group: TafGroup): string | undefined {
  const layers = (group.stormClouds ?? []).map(({ type, cover, baseFt }) => {
    const notes = [singleLineText(cover), baseFt === undefined ? 'height not stated' : formatFeet(baseFt)];
    return `${type === 'CB' ? 'cumulonimbus' : 'towering cumulus'} (${notes.filter(note => note !== undefined).join(', ')})`;
  });
  return layers.length > 0 ? layers.join(', ') : undefined;
}

function windShearText(group: TafGroup): string | undefined {
  const shear = group.windShear;
  if (shear === undefined) {
    return undefined;
  }
  const wind = shear.speedKt === undefined
    ? undefined
    : windText({ ...group, windSpeedKt: shear.speedKt, windDirection: shear.direction, gustKt: undefined });
  return `low-level wind shear at ${formatHeightFt(shear.heightFt)}${wind === undefined ? '' : ` (${wind})`}`;
}

function groupBullet(group: TafGroup): string {
  const window = formatZuluRange(group.fromMs, group.toMs) ?? 'time window not stated';
  const parts = [windText(group), windShearText(group), visibilityText(group), ceilingText(group), stormCloudText(group)];
  const weather = singleLineText(group.weather);
  if (weather !== undefined) {
    parts.push(`weather ${weather}`);
  }
  const stated = parts.filter((part): part is string => part !== undefined);
  const body = stated.length > 0 ? stated.join('; ') : 'no elements stated';
  return `- ${window}, ${changeLabel(group)}: ${body}`;
}

function airportTitle(taf: TafForecast, fallbackName: string | undefined): string {
  const icao = singleLineText(taf.icaoId) ?? 'unknown airport';
  const rawName = singleLineText(taf.name) ?? singleLineText(fallbackName);
  return rawName !== undefined ? `${rawName} (${icao})` : icao;
}

function nearestLine(pick: TafPick, reference: AviationReference): string {
  const icao = singleLineText(pick.taf.icaoId) ?? 'this airport';
  const from = reference.station !== undefined ? reference.station : 'this point';
  const lead =
    reference.station !== undefined
      ? `No current TAF is published for ${reference.station}. The nearest TAF airport is ${icao}, `
      : `Nearest TAF airport to this point: ${icao}, `;
  const nearLine =
    Math.round(pick.distanceKm / KM_PER_NM) < 1
      ? `less than 1 nm from ${from}`
      : `${formatNauticalMiles(pick.distanceKm)} ${pick.bearing} of ${from}`;
  let line = `${lead}${nearLine}.`;
  if (pick.far) {
    line += ` It is more than ${Math.round(NEAR_MAX_KM / KM_PER_NM)} nm (${NEAR_MAX_KM} km) away, so its forecast may not describe conditions at ${from}.`;
  }
  return `*${line}*`;
}

function renderTafBody(taf: TafForecast): string[] {
  const lines: string[] = [];
  const issuedMs = typeof taf.issueTime === 'string' ? Date.parse(taf.issueTime) : Number.NaN;
  const issued = formatZulu(issuedMs);
  if (issued !== undefined) {
    lines.push(`**Issued:** ${issued}`);
  }
  if (isFiniteNumber(taf.validTimeFrom) && isFiniteNumber(taf.validTimeTo)) {
    const valid = formatZuluRange(taf.validTimeFrom * 1000, taf.validTimeTo * 1000);
    if (valid !== undefined) {
      lines.push(`**Valid:** ${valid}`);
    }
  }
  if (lines.length > 0) {
    lines.push('');
  }
  lines.push(fenceRawText(typeof taf.rawTAF === 'string' ? taf.rawTAF : ''));

  const decoded = decodeTafGroups(taf);
  if (decoded.truncated) {
    logger.warn('TAF forecast groups exceed the decode cap', {
      groups: Array.isArray(taf.fcsts) ? taf.fcsts.length : 0,
      maxGroups: MAX_TAF_GROUPS,
      securityEvent: true
    });
  }
  if (decoded.groups.length > 0) {
    lines.push('', '**Decoded (aviation units):**', '');
    for (const group of decoded.groups) {
      lines.push(groupBullet(group));
    }
  }
  if (decoded.groups.length > 0 && decoded.isWeatherLeftOut) {
    lines.push('', '*The decoded lines may leave out a part of this forecast (weather, wind or cloud), because it could not be read with certainty. The raw TAF above is complete.*');
  }
  if (decoded.truncated) {
    lines.push('', `*Only the first ${MAX_TAF_GROUPS} forecast groups are decoded. The raw TAF above is complete.*`);
  }
  if (decoded.skipped > 0) {
    lines.push(
      '',
      `*${decoded.skipped} forecast group${decoded.skipped === 1 ? '' : 's'} without a usable time window ${decoded.skipped === 1 ? 'is' : 'are'} not decoded. The raw TAF above is complete.*`
    );
  }
  return lines;
}

/** The `## TAF` section for an outcome. */
export function renderTafSection(outcome: TafOutcome, reference: AviationReference): string {
  switch (outcome.kind) {
    case 'own': {
      const site = typeof reference.stationInfo?.site === 'string' ? reference.stationInfo.site : undefined;
      return [`## TAF — ${airportTitle(outcome.taf, site)}`, '', ...renderTafBody(outcome.taf)].join('\n');
    }
    case 'nearest':
      return [
        `## TAF — ${airportTitle(outcome.pick.taf, undefined)}`,
        '',
        nearestLine(outcome.pick, reference),
        '',
        ...renderTafBody(outcome.pick.taf)
      ].join('\n');
    case 'none': {
      const lead =
        reference.station !== undefined ? `No current TAF is published for ${reference.station}. ` : '';
      return ['## TAF', '', `${lead}${NO_TAF_NEAR_SENTENCE}`].join('\n');
    }
    case 'failed':
      return ['## TAF', '', `TAF could not be retrieved (${errorTextForCaller(outcome.error)}).`].join('\n');
  }
}

// ---------------------------------------------------------------------------
// METAR (garnish)
// ---------------------------------------------------------------------------

export type MetarOutcome =
  | { kind: 'found'; icao: string; metar: MetarObservation }
  | { kind: 'none'; icao: string }
  | { kind: 'failed'; icao: string };

/** The TAF airport's latest METAR. Garnish: never throws; a failure is one note. */
export async function fetchStationMetar(
  aviationWeatherService: AviationWeatherService,
  icao: string
): Promise<MetarOutcome> {
  try {
    const metar = await aviationWeatherService.getMetarByStation(icao);
    return metar === null ? { kind: 'none', icao } : { kind: 'found', icao, metar };
  } catch (error) {
    logger.warn('Station METAR lookup failed', { error: describeErrorForLogging(error) });
    return { kind: 'failed', icao };
  }
}

/** The raw report as it came, or `undefined` when it holds nothing but spaces and control characters. */
function rawReport({ rawOb }: MetarObservation): string | undefined {
  return typeof rawOb === 'string' && singleLineText(rawOb) !== undefined ? rawOb : undefined;
}

/** Whether the asked station's own METAR gets a section: a report, or a failed request. */
function hasMetarNews(outcome: MetarOutcome | undefined): boolean {
  return outcome?.kind === 'failed' || (outcome?.kind === 'found' && rawReport(outcome.metar) !== undefined);
}

/** From this age on the heading says how old the METAR is; an airfield that is closed sends none. A project limit. */
const METAR_AGE_FROM_MINUTES = 120;

/** ` (5.7 hours ago)` for a report from `METAR_AGE_FROM_MINUTES` on; '' for a younger one or an unreadable time. */
function oldMetarSuffix(metar: MetarObservation, now: Date): string {
  if (!isFiniteNumber(metar.obsTime)) return '';
  const minutes = Math.floor((now.getTime() - metar.obsTime * 1000) / 60_000);
  return minutes >= METAR_AGE_FROM_MINUTES ? ` (${formatObservationAge(minutes)})` : '';
}

/** The `## Latest METAR` section. */
export function renderMetarSection(outcome: MetarOutcome, now: Date): string {
  const heading = `## Latest METAR — ${outcome.icao}`;
  switch (outcome.kind) {
    case 'found': {
      const raw = rawReport(outcome.metar);
      return raw !== undefined
        ? [`${heading}${oldMetarSuffix(outcome.metar, now)}`, '', fenceRawText(raw)].join('\n')
        : [heading, '', `No current METAR for ${outcome.icao}.`].join('\n');
    }
    case 'none':
      return [heading, '', `No current METAR for ${outcome.icao}.`].join('\n');
    case 'failed':
      return [heading, '', `METAR for ${outcome.icao} could not be retrieved.`].join('\n');
  }
}

// ---------------------------------------------------------------------------
// Hazards (contract): SIGMETs and G-AIRMETs at the point
// ---------------------------------------------------------------------------

/** The most untestable advisories named one per line; the rest are counted (review codex-R1). */
export const MAX_UNTESTABLE_LINES = 10;
/** The same for those that start later. They have a list of their own, so they never take the place of a current one. */
export const MAX_LATER_UNTESTABLE_LINES = 5;

/** The closing sentence under a list of advisories that could not be tested (pinned whole). */
export const UNTESTABLE_CLOSING_SENTENCE =
  'These could not be tested against this point. This is not an all-clear for them.';

/** GD5: true for any point, so it is safe beside every empty G-AIRMET result. */
export const GAIRMET_DOMAIN_SENTENCE = 'G-AIRMETs cover the contiguous United States and its coastal waters only.';

/** GD5: only for a point outside `GAIRMET_DOMAIN_BOX`, a superset, so "outside" is certain (G53). */
export const GAIRMET_OUTSIDE_SENTENCE = `${GAIRMET_DOMAIN_SENTENCE} This point is outside that area, so this tool has no AIRMET information for it. This is not an all-clear. This tool reads no AIRMET product for Alaska, Hawaii or any other region.`;

/**
 * GD5, review claude-MAJOR-1: follows the none-line for a point inside `GAIRMET_DOMAIN_BOX`. The
 * box is a superset, so an in-box point may still be outside the area (Juneau, San Juan, Mexico
 * City); the none is conditional on coverage, never categorical.
 */
export const GAIRMET_IN_BOX_NONE_CAVEAT =
  'If this point is outside that area, this tool has no AIRMET information for it; that is not an all-clear.';

/** GD2 rule 0 (review R2). */
export const GAIRMET_CYCLE_CHANGE_SENTENCE =
  'The G-AIRMET feed is changing forecast cycles, so this part may be missing advisories. Areas not listed here may still apply. This is not an all-clear; ask again in a few minutes.';

/** GD2 rule 5, review claude-MINOR-5: an empty pull beside non-empty ones. */
export const GAIRMET_EMPTY_PULL_SENTENCE =
  'At least one of the three G-AIRMET forecast pulls returned no advisories while another did, so this part may be missing advisories. Areas not listed here may still apply. This is not an all-clear; ask again in a few minutes.';

/** GD2 rule 5, review claude-MAJOR-4: an item with no numeric forecast hour hides its cycle. */
export const GAIRMET_NO_FORECAST_HOUR_SENTENCE =
  'Some G-AIRMET advisories carry no forecast hour, so this tool cannot confirm that the feed is not changing forecast cycles. Areas not listed here may still apply. This is not an all-clear.';

/** Rule 7: an item whose valid time does not exist is in no snapshot, so its cycle is not known. */
export const GAIRMET_IMPOSSIBLE_TIME_SENTENCE =
  'Some G-AIRMET advisories have a valid time that does not exist, so this tool cannot confirm that the feed is not changing forecast cycles. Areas not listed here may still apply. This is not an all-clear.';

/**
 * The opening of an incomplete G-AIRMET answer read before the first snapshot when the next snapshot
 * itself is unavailable (its pull failed): no time is named here, the failed-hour line names it.
 */
export const GAIRMET_NO_SNAPSHOT_YET_SENTENCE = 'No G-AIRMET snapshot is valid yet.';

export const SIGMET_SOURCE_SENTENCE =
  'The feed holds international SIGMETs as received by the US Aviation Weather Center, and not every flight information region sends them.';

export const SIGMET_NO_CURRENT_SENTENCE =
  'The SIGMET feed returned no currently valid advisories. Treat this as unconfirmed, not as an all-clear.';

export const SIGMET_EMPTY_FEED_SENTENCE =
  'The SIGMET feed returned no advisories at all. Treat this as unconfirmed, not as an all-clear.';

export const SIGMET_OVERFLOW_SENTENCE =
  'The SIGMET feed returned more advisories than this server evaluates. None were evaluated. This is not an all-clear.';

export const GAIRMET_EMPTY_FEED_SENTENCE =
  'The G-AIRMET feed returned no advisories at all. Treat this as unconfirmed, not as an all-clear.';

export const GAIRMET_OVERFLOW_SENTENCE =
  'The G-AIRMET feed returned more advisories than this server evaluates. None were evaluated. This is not an all-clear.';

const GAIRMET_FORECAST_HOURS = [0, 3, 6] as const;

/** A feed pull: its rows, or the error it failed with. */
export type FeedOutcome<T> = { kind: 'ok'; rows: T[] } | { kind: 'failed'; error: unknown };

function settledFeed<T>(settled: PromiseSettledResult<T[]>): FeedOutcome<T> {
  return settled.status === 'fulfilled'
    ? { kind: 'ok', rows: settled.value }
    : { kind: 'failed', error: settled.reason };
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A hazard code verbatim, with its gloss beside it when one is known. */
function hazardLabel(code: unknown): string {
  const text = singleLineText(code);
  if (text === undefined) {
    return 'hazard not stated';
  }
  const gloss = hazardGloss(text);
  return gloss !== undefined ? `${text} (${gloss})` : text;
}

/** Named untestable advisories: at most `MAX_UNTESTABLE_LINES`, then `and <n> more`. */
function untestableLines(names: string[], laterNames: string[] = [], laterLimit = MAX_LATER_UNTESTABLE_LINES): string[] {
  const listed = (all: string[], limit: number, rest: string): string[] => [
    ...all.slice(0, limit).map(name => `- ${name}`),
    ...(all.length > limit ? [`- and ${all.length - limit} more${rest}`] : [])
  ];
  return [
    [...listed(names, MAX_UNTESTABLE_LINES, ''), ...listed(laterNames, laterLimit, ' that start later')].join('\n'),
    UNTESTABLE_CLOSING_SENTENCE
  ];
}

/** What is wrong with the end of one that starts later; '' when its area is what could not be tested. */
function laterEndText(item: UntestableSigmet): string {
  if (item.reason !== 'validity') return '';
  return item.hasUnreadableEnd === true ? ' and has no readable end' : ' and has no end after that';
}

function untestableSigmetName(item: UntestableSigmet): string {
  const series = singleLineText(item.seriesId);
  const fir = singleLineText(item.firName);
  const name = [
    // Upstream text never starts the line: "1. North" would open a list (G203).
    fir !== undefined ? `Region ${fir}` : 'FIR not stated',
    singleLineText(item.hazard) ?? 'hazard not stated',
    series !== undefined ? `series ${series}` : 'series not stated',
    ...(item.startsMs === undefined ? [] : [
      `not valid yet, starts ${formatZulu(item.startsMs, true) ?? 'at an unreadable time'}${laterEndText(item)}`
    ])
  ].join(', ');
  if (item.nearest === undefined) {
    return name;
  }
  // Review claude-MAJOR-2: a fact the reader can check, never a filter (design §3).
  const distance = Math.round(item.nearest.distanceNm);
  const where =
    distance < 1 ? `less than 1 nm ${item.nearest.bearing}` : `${distance.toLocaleString('en-US')} nm ${item.nearest.bearing}`;
  return `${name} (nearest stated point ${where} of this point)`;
}

function untestableGAirmetName(item: UntestableGAirmet): string {
  const product = singleLineText(item.product);
  return [
    product !== undefined ? `G-AIRMET ${product}` : 'G-AIRMET product not stated',
    singleLineText(item.hazard) ?? 'hazard not stated'
  ].join(', ');
}

/**
 * One log line per feed that left advisories untested. A size cap is a `securityEvent` warn; an
 * unreadable validity time is a warn; geometry alone is INFO, because the AWC decodes some
 * standing SIGMETs to a single position and a warn on every call carries no signal (review
 * claude-MAJOR-2).
 */
function logUntestable(feed: 'SIGMET' | 'G-AIRMET', untestable: ReadonlyArray<{ reason: UntestableReason }>): void {
  if (untestable.length === 0) {
    return;
  }
  const count = (reason: UntestableReason) => untestable.filter(item => item.reason === reason).length;
  const validity = count('validity');
  const bounds = count('bounds');
  const message = `${feed} advisories could not be tested against the point`;
  const fields = { validity, geometry: count('geometry'), bounds };
  if (bounds > 0) {
    logger.warn(message, { ...fields, securityEvent: true });
  } else if (validity > 0) {
    logger.warn(message, fields);
  } else {
    logger.info(message, fields);
  }
}

/** One SIGMET over the point. For one that is not valid yet the start is said first, so that the block is true alone. */
function sigmetMatchBlock(advisory: SigmetAdvisory, isUpcoming: boolean): string {
  const qualifier = singleLineText(advisory.qualifier);
  const title = `**${hazardLabel(advisory.hazard)}${qualifier !== undefined ? `, ${qualifier}` : ''}**`;
  const fir = singleLineText(advisory.firName);
  const office = singleLineText(advisory.icaoId);
  const series = singleLineText(advisory.seriesId);
  const where = [
    fir ?? 'FIR not stated',
    office !== undefined ? `issued by ${office}` : undefined,
    series !== undefined ? `series ${series}` : undefined
  ].filter((part): part is string => part !== undefined);

  const lines = [`${title} — ${where.join(', ')}`];
  if (isUpcoming && isFiniteNumber(advisory.validTimeFrom)) {
    lines.push(`**Not valid yet:** starts ${formatZulu(advisory.validTimeFrom * 1000, true) ?? 'at an unreadable time'}`);
  }
  const altitude = formatSigmetAltitude(advisory);
  if (altitude !== undefined) {
    lines.push(`**Altitude:** ${altitude}`);
  }
  const valid =
    isFiniteNumber(advisory.validTimeFrom) && isFiniteNumber(advisory.validTimeTo)
      ? formatZuluRange(advisory.validTimeFrom * 1000, advisory.validTimeTo * 1000, isUpcoming)
      : undefined;
  if (valid !== undefined) {
    lines.push(`**Valid:** ${valid}`);
  }
  const raw = typeof advisory.rawSigmet === 'string' && advisory.rawSigmet.length > 0 ? advisory.rawSigmet : undefined;
  if (raw !== undefined) {
    lines.push('', fenceRawText(raw));
  }
  return lines.join('\n');
}

/** The SIGMET part's body (contract): never a categorical "none" from a failed or untestable feed. */
export function renderSigmetPart(outcome: FeedOutcome<SigmetAdvisory>, latitude: number, longitude: number, now: Date, calledAt: Date = now): string {
  if (outcome.kind === 'failed') {
    return `SIGMETs could not be retrieved (${errorTextForCaller(outcome.error)}). This is not an all-clear.`;
  }

  const evaluation = evaluateSigmets(outcome.rows, latitude, longitude, now, calledAt);
  if (evaluation.status === 'empty-feed') {
    return SIGMET_EMPTY_FEED_SENTENCE;
  }
  if (evaluation.status === 'overflow') {
    logger.warn('SIGMET feed exceeds the evaluation cap; none evaluated', {
      items: outcome.rows.length,
      maxItems: MAX_HAZARD_ITEMS,
      securityEvent: true
    });
    return SIGMET_OVERFLOW_SENTENCE;
  }

  logUntestable('SIGMET', evaluation.untestable);
  const blocks: string[] = evaluation.matches.map(advisory => sigmetMatchBlock(advisory, false));
  const current = evaluation.untestable.filter(item => item.startsMs === undefined);
  // Those with an unreadable end go first, and up to the limit of the current ones: v1.144.0 named them among those.
  const badEnds = evaluation.untestable.filter(item => item.hasUnreadableEnd === true);
  const later = [
    ...badEnds,
    ...evaluation.untestable.filter(item => item.startsMs !== undefined && item.hasUnreadableEnd !== true)
  ];
  const laterLimit = Math.max(MAX_LATER_UNTESTABLE_LINES, Math.min(badEnds.length, MAX_UNTESTABLE_LINES));

  const upcoming = evaluation.upcoming ?? [];
  // With an issued SIGMET that starts later, "no SIGMET" is true only of now, so the sentence says so.
  const validNow = upcoming.length > 0 || later.length > 0
    ? ' that is valid now'
    : '';
  if (evaluation.matches.length === 0) {
    if (evaluation.currentCount === 0) {
      blocks.push(SIGMET_NO_CURRENT_SENTENCE);
    } else if (current.length > 0) {
      // Only geometry and bounds items were counted current; validity items and items not valid yet never were.
      const tested = evaluation.currentCount - current.filter(item => item.reason !== 'validity').length;
      blocks.push(
        `No SIGMET with a usable area${validNow} contains this point (${tested} of ${plural(evaluation.currentCount, 'current SIGMET', 'current SIGMETs')} tested).`
      );
    } else {
      blocks.push(
        `No SIGMET${validNow} contains this point. ${plural(evaluation.currentCount, 'SIGMET is', 'SIGMETs are')} current in the feed. ${SIGMET_SOURCE_SENTENCE}`
      );
    }
  }
  if (upcoming.length > 0) {
    blocks.push(
      `**Issued and not valid yet:** ${plural(upcoming.length, 'SIGMET', 'SIGMETs')} for an area that contains this point.`,
      ...upcoming.map(advisory => sigmetMatchBlock(advisory, true))
    );
  }
  if (evaluation.untestable.length > 0) {
    blocks.push(...untestableLines(current.map(untestableSigmetName), later.map(untestableSigmetName), laterLimit));
  }
  return blocks.join('\n\n');
}

function gairmetMatchBlock(match: GAirmetMatch): string {
  const advisory = match.advisory;
  const product = singleLineText(advisory.product);
  const details = [
    product !== undefined ? `G-AIRMET ${product}` : 'G-AIRMET',
    singleLineText(advisory.severity),
    advisory.status === 'AMD' ? 'amended' : undefined
  ].filter((part): part is string => part !== undefined);

  const lines = [`**${hazardLabel(advisory.hazard)}** — ${details.join(', ')}`];
  const altitude = formatGAirmetAltitude(advisory);
  if (altitude !== undefined) {
    lines.push(`**Altitude:** ${altitude}`);
  }
  const snapshot = formatZulu(match.snapshotMs);
  if (snapshot !== undefined) {
    lines.push(`**Snapshot valid:** ${snapshot}`);
  }
  const dueTo = singleLineText(advisory.due_to);
  if (dueTo !== undefined) {
    lines.push(`**Due to:** ${dueTo}`);
  }
  return lines.join('\n');
}

function snapshotText(ms: number | undefined): string {
  return (ms !== undefined ? formatZulu(ms) : undefined) ?? 'at an unreadable time';
}

function gairmetNotCurrentSentence(latestMs: number): string {
  return `The G-AIRMET feed is not current: its latest snapshot is valid ${snapshotText(latestMs)}. This is not an all-clear.`;
}

/**
 * One failed G-AIRMET forecast hour: never read as "none" (G4). With `snapshotMs` (the instant
 * `evaluateGAirmets` placed for it) the line names that snapshot time and keeps the offset, the
 * handle into the `fore` pull; without one, or when it is not a readable time, the offset alone.
 */
export function gairmetFailedHourLine(hour: number, error: unknown, snapshotMs?: number): string {
  const reason = errorTextForCaller(error);
  const zulu = snapshotMs !== undefined ? formatZulu(snapshotMs) : undefined;
  if (zulu !== undefined) {
    return `G-AIRMET snapshot valid ${zulu} (forecast hour +${hour}) could not be retrieved (${reason}). This is not an all-clear.`;
  }
  return `G-AIRMET forecast hour +${hour} could not be retrieved (${reason}). This is not an all-clear.`;
}

/**
 * The G-AIRMET part's body (contract). It fails as a whole only when all three pulls fail; a
 * failed hour otherwise gets its own line, and the hours that answered are still evaluated. A
 * failed hour's line names its snapshot time when the answered hours fix the cycle. An incomplete
 * answer that began before the first snapshot still opens with the no-snapshot-yet sentence (the
 * short one when the next snapshot itself is unavailable).
 */
export function renderGAirmetPart(
  pulls: ReadonlyArray<FeedOutcome<GAirmetAdvisory>>,
  latitude: number,
  longitude: number,
  now: Date
): string {
  const failed = pulls.find(pull => pull.kind === 'failed');
  if (failed !== undefined && failed.kind === 'failed' && pulls.every(pull => pull.kind === 'failed')) {
    return `G-AIRMETs could not be retrieved (${errorTextForCaller(failed.error)}). This is not an all-clear.`;
  }

  // Unflattened: the pull boundaries are evidence of a cycle change or a lost snapshot (claude-MAJOR-4).
  // A failed pull is marked, never read as an empty one (G4).
  const gairmetPulls: GAirmetPull[] = pulls.map((pull, index) =>
    pull.kind === 'ok' ? pull.rows : { failed: true, forecastHour: GAIRMET_FORECAST_HOURS[index] }
  );
  const outside = isOutsideGAirmetDomain(latitude, longitude);
  const coverage = outside ? GAIRMET_OUTSIDE_SENTENCE : GAIRMET_DOMAIN_SENTENCE;
  const evaluation = evaluateGAirmets(gairmetPulls, latitude, longitude, now);
  // The k-th failed pull reads the k-th placed instant: failedSnapshotMs is parallel to
  // failedHours, which is in pull order. The cycle is never derived here (G111).
  let failedIndex = 0;
  const failedHourLines = pulls.flatMap((pull, index) => {
    if (pull.kind !== 'failed') {
      return [];
    }
    const snapshotMs = evaluation.failedSnapshotMs?.[failedIndex];
    failedIndex += 1;
    return [gairmetFailedHourLine(GAIRMET_FORECAST_HOURS[index], pull.error, snapshotMs)];
  });

  logUntestable('G-AIRMET', evaluation.untestable);
  const untestable = evaluation.untestable.map(untestableGAirmetName);

  switch (evaluation.status) {
    case 'empty-feed':
      return [GAIRMET_EMPTY_FEED_SENTENCE, coverage].join('\n\n');
    case 'overflow':
      logger.warn('G-AIRMET feed exceeds the evaluation cap; none evaluated', {
        items: pulls.reduce((sum, pull) => sum + (pull.kind === 'ok' ? pull.rows.length : 0), 0),
        maxItems: MAX_HAZARD_ITEMS,
        securityEvent: true
      });
      return [GAIRMET_OVERFLOW_SENTENCE, ...failedHourLines, coverage].join('\n\n');
    case 'stale':
      return [
        evaluation.snapshotMs !== undefined
          ? gairmetNotCurrentSentence(evaluation.snapshotMs)
          : 'The G-AIRMET feed is not current: no snapshot has a usable valid time. This is not an all-clear.',
        // Items whose time cannot be read may be current, so they are named here too.
        ...(untestable.length > 0 ? untestableLines(untestable) : []),
        ...failedHourLines,
        coverage
      ].join('\n\n');
    default:
      break;
  }

  const blocks: string[] = [];

  if (evaluation.notCurrentLatestMs !== undefined) {
    blocks.push(gairmetNotCurrentSentence(evaluation.notCurrentLatestMs));
  }
  if (evaluation.status === 'next-snapshot' || evaluation.beforeFirstSnapshot === 'answered') {
    blocks.push(
      `No G-AIRMET snapshot is valid yet. The next one is valid ${snapshotText(evaluation.snapshotMs)}, and this part reads that one.`
    );
  } else if (evaluation.beforeFirstSnapshot === 'unavailable') {
    blocks.push(GAIRMET_NO_SNAPSHOT_YET_SENTENCE);
  }
  blocks.push(...evaluation.matches.map(gairmetMatchBlock));

  if (evaluation.status === 'cycle-change' || evaluation.status === 'incomplete') {
    if (untestable.length > 0) {
      blocks.push(...untestableLines(untestable));
    }
    if (evaluation.status === 'cycle-change') {
      blocks.push(GAIRMET_CYCLE_CHANGE_SENTENCE, ...failedHourLines);
    } else if (evaluation.incompleteReason === 'failed-pull') {
      // The failed-hour lines stand in place of the reason sentence.
      blocks.push(...failedHourLines);
    } else {
      blocks.push(
        evaluation.incompleteReason === 'empty-pull'
          ? GAIRMET_EMPTY_PULL_SENTENCE
          : evaluation.incompleteReason === 'impossible-time'
            ? GAIRMET_IMPOSSIBLE_TIME_SENTENCE
            : GAIRMET_NO_FORECAST_HOUR_SENTENCE
      );
    }
    if (evaluation.matches.length === 0) {
      blocks.push(coverage);
    }
    return blocks.join('\n\n');
  }

  if (evaluation.matches.length > 0) {
    if (untestable.length > 0) {
      blocks.push(...untestableLines(untestable));
    }
    return blocks.join('\n\n');
  }

  const snapshot = snapshotText(evaluation.snapshotMs);
  if (evaluation.areaCount === 0) {
    blocks.push(
      `The G-AIRMET feed returned no areas in the snapshot valid ${snapshot}. Treat this as unconfirmed, not as an all-clear.`
    );
    if (untestable.length > 0) {
      blocks.push(...untestableLines(untestable));
    }
    blocks.push(coverage);
  } else if (untestable.length > 0) {
    blocks.push('No G-AIRMET with a usable area contains this point.', ...untestableLines(untestable), coverage);
  } else if (outside) {
    blocks.push(GAIRMET_OUTSIDE_SENTENCE);
  } else {
    blocks.push(
      `No G-AIRMET contains this point in the snapshot valid ${snapshot} (${plural(evaluation.areaCount, 'area', 'areas')} in that snapshot). ${GAIRMET_DOMAIN_SENTENCE} ${GAIRMET_IN_BOX_NONE_CAVEAT}`
    );
  }
  return blocks.join('\n\n');
}

/** The `## Hazards at this point` section: SIGMETs, then G-AIRMETs. */
export function renderHazardsSection(
  sigmets: FeedOutcome<SigmetAdvisory>,
  gairmets: ReadonlyArray<FeedOutcome<GAirmetAdvisory>>,
  reference: AviationReference,
  now: Date,
  calledAt: Date = now
): string {
  return [
    '## Hazards at this point',
    '### SIGMETs',
    renderSigmetPart(sigmets, reference.latitude, reference.longitude, now, calledAt),
    '### G-AIRMETs',
    renderGAirmetPart(gairmets, reference.latitude, reference.longitude, now)
  ].join('\n\n');
}

// ---------------------------------------------------------------------------
// PIREPs (garnish)
// ---------------------------------------------------------------------------

export const PIREP_FAILURE_LINE = 'Pilot reports could not be retrieved.';

export const PIREP_NONE_SENTENCE = `None reported within ${Math.round(PIREP_RADIUS_KM / KM_PER_NM)} nm in the last ${PIREP_MAX_AGE_HOURS} hours. A PIREP is one aircraft's report, so none reported says nothing about conditions.`;

export const PIREP_CEILING_SENTENCE = `The pilot report feed returned its maximum of ${PIREP_UPSTREAM_ROW_CEILING} reports for this area, so older reports may be missing.`;

export type PirepOutcome = { kind: 'ok'; rows: PilotReport[]; atCeiling: boolean } | { kind: 'failed' };

/**
 * Pilot reports around the point: every slice of `pirepSearchBox` (two near +-180, codex-R2c),
 * merged before selection. A failure of any slice is a failure of the part. The upstream ceiling
 * is per request, so it is read per slice, not from the merged count.
 */
export async function fetchPireps(
  aviationWeatherService: AviationWeatherService,
  latitude: number,
  longitude: number
): Promise<PirepOutcome> {
  try {
    const boxes = pirepSearchBox(latitude, longitude);
    const slices = await Promise.all(
      boxes.map(box => aviationWeatherService.getPirepsInBoundingBox(box, PIREP_MAX_AGE_HOURS))
    );
    const seen = new Set<string>();
    const rows: PilotReport[] = [];
    for (const slice of slices) {
      for (const row of slice) {
        // A report on the shared +-180 edge can come back in both slices.
        const key = JSON.stringify([row.obsTime, row.lat, row.lon, row.rawOb]);
        if (!seen.has(key)) {
          seen.add(key);
          rows.push(row);
        }
      }
    }
    return {
      kind: 'ok',
      rows,
      atCeiling: slices.some(slice => slice.length >= PIREP_UPSTREAM_ROW_CEILING)
    };
  } catch (error) {
    logger.warn('Pilot report lookup failed', { error: describeErrorForLogging(error) });
    return { kind: 'failed' };
  }
}

function pirepBlock(report: ListedPirep): string {
  const facts = [
    Math.round(report.distanceNm) < 1 ? 'less than 1 nm from this point' : `${Math.round(report.distanceNm)} nm ${report.bearing}`,
    report.flightLevel !== undefined ? formatHeightFt(report.flightLevel * 100) : undefined,
    report.aircraft
  ].filter((part): part is string => part !== undefined);
  const hazards = [
    report.turbulence !== undefined ? `turbulence ${report.turbulence}` : undefined,
    report.icing !== undefined ? `icing ${report.icing}` : undefined,
    report.urgent ? '**URGENT**' : undefined
  ].filter((part): part is string => part !== undefined);
  const time = formatZulu(report.obsMs) ?? 'time not stated';
  const line = `- **${time}** — ${joinNames([facts.join(', '), ...hazards])}`;
  return report.raw.length > 0 ? `${line}\n\n${fenceRawText(report.raw)}` : line;
}

/** The `## Pilot reports (PIREPs)` section. Garnish: a failure is one line. */
export function renderPirepSection(outcome: PirepOutcome, reference: AviationReference, now: Date): string {
  const heading = '## Pilot reports (PIREPs)';
  if (outcome.kind === 'failed') {
    return [heading, PIREP_FAILURE_LINE].join('\n\n');
  }
  const selection = selectPireps(outcome.rows, reference.latitude, reference.longitude, now);
  const blocks = [heading];
  if (selection.listed.length === 0) {
    blocks.push(PIREP_NONE_SENTENCE);
  } else {
    blocks.push(...selection.listed.map(pirepBlock));
    if (selection.moreCount > 0) {
      blocks.push(`${selection.moreCount} more within range, not shown.`);
    }
  }
  if (selection.unusable > 0) {
    blocks.push(`${plural(selection.unusable, 'report', 'reports')} without a usable time or position left out.`);
  }
  if (outcome.atCeiling) {
    blocks.push(PIREP_CEILING_SENTENCE);
  }
  return blocks.join('\n\n');
}

// ---------------------------------------------------------------------------
// The handler
// ---------------------------------------------------------------------------

/** `# Aviation Weather — <site> (<ICAO>)` for a station, `# Aviation Weather` otherwise. */
export function renderAviationHeader(reference: AviationReference): string {
  if (reference.station === undefined) {
    return '# Aviation Weather';
  }
  const site = singleLineText(reference.stationInfo?.site);
  return site !== undefined
    ? `# Aviation Weather — ${site} (${reference.station})`
    : `# Aviation Weather — ${reference.station}`;
}

/**
 * The TAF chain, then the chosen airport's METAR, and before it the asked station's own when that has no TAF.
 * Without a report of its own the answer is as if it had not been asked for. Never rejects.
 */
async function tafAndMetar(
  aviationWeatherService: AviationWeatherService,
  reference: AviationReference,
  now: Date
): Promise<{ taf: TafOutcome; metars: MetarOutcome[] }> {
  const taf = await runTafChain(aviationWeatherService, reference, now);
  // The METAR lookup re-checks the identifier; a TAF row with an odd one gets no METAR section
  // rather than a misleading "could not be retrieved".
  const icao = tafAirport(taf);
  const hasIcao = icao !== undefined && /^[A-Z0-9]{4}$/.test(icao);
  // Only `nearest` and `none` say that the station has no TAF; a failed lookup does not. The station's record does not
  // decide: it can lack the list of what the station sends, and it is kept for a day.
  const station = taf.kind === 'nearest' || taf.kind === 'none' ? reference.station : undefined;
  const [own, chosen] = await Promise.all([
    station !== undefined ? fetchStationMetar(aviationWeatherService, station) : undefined,
    hasIcao ? fetchStationMetar(aviationWeatherService, icao) : undefined
  ]);
  const metars = [hasMetarNews(own) ? own : undefined, chosen];
  return { taf, metars: metars.filter((metar): metar is MetarOutcome => metar !== undefined) };
}

function logFeedFailure(feed: string, outcome: FeedOutcome<unknown>): void {
  if (outcome.kind === 'failed') {
    logger.warn(`${feed} feed could not be retrieved`, { error: describeErrorForLogging(outcome.error) });
  }
}

export async function handleGetAviationWeather(
  args: unknown,
  aviationWeatherService: AviationWeatherService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  now: () => Date = () => new Date()
): Promise<AviationHandlerResult> {
  const reference = await resolveAviationReference(args, aviationWeatherService, locationStore, geocodingService);
  const at = now();

  // Every source at once. The TAF chain and the PIREP fetch never reject; the hazard feeds are
  // contract sources whose rejection becomes a "could not be retrieved" line, never "none".
  const [tafSettled, pirepSettled, sigmetSettled, ...gairmetSettled] = await Promise.allSettled([
    tafAndMetar(aviationWeatherService, reference, at),
    fetchPireps(aviationWeatherService, reference.latitude, reference.longitude),
    (async () => aviationWeatherService.getSigmets())(),
    ...GAIRMET_FORECAST_HOURS.map(hour => (async () => aviationWeatherService.getGAirmets(hour))())
  ]);

  const tafResult: { taf: TafOutcome; metars: MetarOutcome[] } =
    tafSettled.status === 'fulfilled' ? tafSettled.value : { taf: { kind: 'failed', error: tafSettled.reason }, metars: [] };
  const { taf: tafOutcome, metars } = tafResult;
  const pirepOutcome: PirepOutcome = pirepSettled.status === 'fulfilled' ? pirepSettled.value : { kind: 'failed' };
  const sigmets = settledFeed(sigmetSettled);
  const gairmets = gairmetSettled.map(settledFeed);
  logFeedFailure('SIGMET', sigmets);
  gairmets.forEach(pull => logFeedFailure('G-AIRMET', pull));

  // The clock is read again after the last wait: an advisory can start or end while the requests run (G385).
  const settledAt = now();
  const sections = [
    renderAviationHeader(reference),
    renderHazardsSection(sigmets, gairmets, reference, settledAt, at),
    renderTafSection(tafOutcome, reference)
  ];
  sections.push(...metars.map(metar => renderMetarSection(metar, settledAt)));
  sections.push(renderPirepSection(pirepOutcome, reference, at), renderAviationFooter());

  const result: AviationHandlerResult = { content: [{ type: 'text', text: sections.join('\n\n') }] };

  // GD4: the reply is nothing but error lines only when every contract source and the PIREPs failed.
  // The G-AIRMET part counts as failed only when all three pulls failed: one or two failed hours
  // still leave the others evaluated.
  if (
    tafOutcome.kind === 'failed' &&
    sigmets.kind === 'failed' &&
    gairmets.every(pull => pull.kind === 'failed') &&
    pirepOutcome.kind === 'failed'
  ) {
    result.isError = true;
  }

  return reference.resolved !== undefined ? prependLocationLine(result, reference.resolved) : result;
}
