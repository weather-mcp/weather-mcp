/**
 * Handler for get_aviation_weather — the reference point, the TAF and the TAF airport's METAR.
 *
 * The reference point is an ICAO `station` (resolved through the AWC's station info) or a
 * location (coordinates, a saved `location_name`, or a geocoded `city_name`), never both.
 *
 * The TAF is a contract source: a failed request renders a failure line and is never read as
 * "no TAF airport near" (G115). The METAR of the chosen airport is garnish: one note on failure.
 *
 * Every time is Zulu (`formatZulu`, `getUTC*` only, G162) and every quantity is in aviation
 * units whatever the server's unit setting: this handler never reads the unit preferences.
 * Upstream raw text renders verbatim inside a fence from `fenceRawText` (GD8), never through
 * `escapeMarkdown` (G116).
 */

import type { AviationWeatherService } from '../services/aviationWeather.js';
import type { LocationStore } from '../services/locationStore.js';
import type { GeocodingService } from '../services/geocoding.js';
import type { AwcStationInfo, MetarObservation, TafForecast } from '../types/aviationWeather.js';
import { InvalidLocationError, errorTextForCaller } from '../errors/ApiError.js';
import { resolveLocationAsync, prependLocationLine, type LocationInput } from '../utils/locationResolver.js';
import { validateStationId } from '../utils/validation.js';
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
import { describeErrorForLogging, logger } from '../utils/logger.js';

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

const LOCATION_FIELDS = ['latitude', 'longitude', 'location_name', 'city_name'] as const;

// ---------------------------------------------------------------------------
// Shared render helpers (T9 reuses these; there is no second fence rule)
// ---------------------------------------------------------------------------

/**
 * Upstream raw text inside a fenced code block, verbatim (GD8, review R6).
 *
 * The fence is `max(3, longest backtick run + 1)` backticks, so no run inside the text can close
 * it and a text with no backtick still gets a real three-backtick fence rather than an inline
 * span. Nothing inside is escaped or trimmed: CommonMark does not process escapes in code (G116).
 */
export function fenceRawText(text: string): string {
  let longestRun = 0;
  for (const run of text.match(/`+/g) ?? []) {
    longestRun = Math.max(longestRun, run.length);
  }
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `${fence}\n${text}\n${fence}`;
}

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
    if (reference.station !== undefined && pick.taf.icaoId === reference.station) {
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
  return typeof taf?.icaoId === 'string' && taf.icaoId.length > 0 ? taf.icaoId : undefined;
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
      label = group.probability !== undefined ? `PROB${group.probability}` : 'PROB';
      break;
    default:
      label = group.change;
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
    return `ceiling ${formatFeet(group.ceilingFt)}${suffix}`;
  }
  return group.cloudsStated ? 'no ceiling' : undefined;
}

function groupBullet(group: TafGroup): string {
  const window = formatZuluRange(group.fromMs, group.toMs) ?? 'time window not stated';
  const parts = [windText(group), visibilityText(group), ceilingText(group)];
  if (group.weather !== undefined) {
    parts.push(`weather ${group.weather}`);
  }
  const stated = parts.filter((part): part is string => part !== undefined);
  const body = stated.length > 0 ? stated.join('; ') : 'no elements stated';
  return `- ${window}, ${changeLabel(group)}: ${body}`;
}

function airportTitle(taf: TafForecast, fallbackName: string | undefined): string {
  const icao = typeof taf.icaoId === 'string' && taf.icaoId.length > 0 ? taf.icaoId : 'unknown airport';
  const rawName = typeof taf.name === 'string' && taf.name.trim().length > 0 ? taf.name.trim() : fallbackName;
  return rawName !== undefined ? `${rawName} (${icao})` : icao;
}

function nearestLine(pick: TafPick, reference: AviationReference): string {
  const icao = typeof pick.taf.icaoId === 'string' ? pick.taf.icaoId : 'this airport';
  const from = reference.station !== undefined ? reference.station : 'this point';
  const lead =
    reference.station !== undefined
      ? `No current TAF is published for ${reference.station}. The nearest TAF airport is ${icao}, `
      : `Nearest TAF airport to this point: ${icao}, `;
  let line = `${lead}${formatNauticalMiles(pick.distanceKm)} ${pick.bearing} of ${from}.`;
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

/** The `## Latest METAR` section. */
export function renderMetarSection(outcome: MetarOutcome): string {
  const heading = `## Latest METAR — ${outcome.icao}`;
  switch (outcome.kind) {
    case 'found': {
      const raw = typeof outcome.metar.rawOb === 'string' && outcome.metar.rawOb.length > 0 ? outcome.metar.rawOb : undefined;
      return raw !== undefined
        ? [heading, '', fenceRawText(raw)].join('\n')
        : [heading, '', `No current METAR for ${outcome.icao}.`].join('\n');
    }
    case 'none':
      return [heading, '', `No current METAR for ${outcome.icao}.`].join('\n');
    case 'failed':
      return [heading, '', `METAR for ${outcome.icao} could not be retrieved.`].join('\n');
  }
}

// ---------------------------------------------------------------------------
// The handler
// ---------------------------------------------------------------------------

/** `# Aviation Weather — <site> (<ICAO>)` for a station, `# Aviation Weather` otherwise. */
export function renderAviationHeader(reference: AviationReference): string {
  if (reference.station === undefined) {
    return '# Aviation Weather';
  }
  const site = reference.stationInfo?.site;
  return typeof site === 'string' && site.trim().length > 0
    ? `# Aviation Weather — ${site.trim()} (${reference.station})`
    : `# Aviation Weather — ${reference.station}`;
}

export async function handleGetAviationWeather(
  args: unknown,
  aviationWeatherService: AviationWeatherService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  now: () => Date = () => new Date()
): Promise<AviationHandlerResult> {
  const reference = await resolveAviationReference(args, aviationWeatherService, locationStore, geocodingService);
  const tafOutcome = await runTafChain(aviationWeatherService, reference, now());

  const sections = [renderAviationHeader(reference), renderTafSection(tafOutcome, reference)];

  // The METAR lookup re-checks the identifier; a TAF row with an odd one gets no METAR section
  // rather than a misleading "could not be retrieved".
  const icao = tafAirport(tafOutcome);
  if (icao !== undefined && /^[A-Z0-9]{4}$/.test(icao)) {
    sections.push(renderMetarSection(await fetchStationMetar(aviationWeatherService, icao)));
  }

  sections.push(renderAviationFooter());

  const result: AviationHandlerResult = { content: [{ type: 'text', text: sections.join('\n\n') }] };
  return reference.resolved !== undefined ? prependLocationLine(result, reference.resolved) : result;
}
