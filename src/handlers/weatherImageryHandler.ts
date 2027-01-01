/**
 * Handler for get_weather_imagery tool
 * Provides weather radar, satellite, and precipitation imagery
 */

import axios, { AxiosRequestConfig } from 'axios';
import {
  WeatherImageryParams,
  WeatherImageryResponse,
  ImageryType,
  ImageryFrame,
  ImageryContentBlock
} from '../types/imagery.js';
import { rainViewerService } from '../services/rainviewer.js';
import { gibsService, satelliteFor, isInSatelliteView, SATELLITE_LAYERS, SATELLITE_TILE_ZOOM, type GibsSatellite } from '../services/gibs.js';
import { basemapService, type OutlineDropCause } from '../services/basemap.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import { resolveLocationAsync, prependLocationLine } from '../utils/locationResolver.js';
import { validateLatitude, validateLongitude, validateDetail, DetailLevel, quoteCallerValueByKind } from '../utils/validation.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { ValidationError } from '../errors/ApiError.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { VERSION } from '../utils/version.js';
import { singleFrameScanTimeLine, compositeScanTimeSentence, compositeScanWarning, satelliteScanWarning, type ScanTimeSummary } from '../utils/gibsScanTime.js';
import {
  PNG,
  parseRadarTileUrl,
  buildRadarTileUrl,
  latLonToGlobalPixel,
  centeredWindowOrigin,
  planTileWindow,
  assembleTiles,
  cropTo,
  blendOnto,
  drawMarker,
  encodePng,
  hasImageryAround,
  hasVisibleChangeBeyondMarker,
  opaqueCanvas,
  MAX_COMPOSITE_BYTES,
  COMPOSITE_CACHE_MAX_ENTRIES,
  RADAR_TILE_MAX_BYTES
} from '../utils/composite.js';
import {
  RADAR_BLANK_SENTENCE,
  RADAR_COVERAGE,
  RADAR_GAPS_SENTENCE,
  newestRadarFrame,
  radarFrameAge,
  radarFrameClockTime,
  radarFrameTimeText,
  radarFrameWarning,
  type RadarClock
} from '../utils/radarFrame.js';
import { WEB_MERCATOR_MAX_LATITUDE } from '../utils/webMercator.js';
import { zoneNameFromCoords } from '../utils/timezone.js';
import { resolveUnitPreferences } from '../utils/unitPreferences.js';

/**
 * What a composite's outline layer (coastlines and borders) contributed:
 * - `drawn`: satellite — the layer visibly changed the finished picture past the marker's clear
 *   zone (`hasVisibleChangeBeyondMarker`); radar — the layer was fetched with lines in view;
 * - `none-in-view`: the layer was fetched and, otherwise, shows nothing (open ocean, or lines
 *   hidden under the marker or too faint to see); it makes no claim about the geography;
 * - `dropped`: the layer could not be retrieved and is left out.
 */
type OutlineState = 'drawn' | 'none-in-view' | 'dropped';

/** The outline states a cached composite can carry: a dropped one is never cached. */
type CachedOutlineState = Exclude<OutlineState, 'dropped'>;

/**
 * The sentence appended when the outline overlay shows no line in the finished picture (radar and
 * satellite alike). It denies outlines only: the base layer (land/water map, raw satellite pixels)
 * can still show a coastline of its own.
 */
const OUTLINES_NONE_IN_VIEW_SENTENCE = 'No coastline or border outlines show in this view.';

interface WeatherImageryArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  type?: ImageryType;
  animated?: boolean;
  composite?: boolean;
  detail?: DetailLevel;
}

/**
 * Encoded composites, keyed on (frame URL, tile address, marker pixel) — the
 * three things that fully determine the output image. Radar frames are
 * immutable once published under their timestamp, so a repeat call inside the
 * feed cycle is looking at the identical picture
 * (`CacheConfig.ttl.compositeImage`). Satellite composites share the cache
 * under a `satellite|…` key (it cannot collide with a radar key, which begins
 * with the frame's `https://` URL) at `CacheConfig.ttl.satelliteTiles`, because
 * the satellite WMTS `default` time is the latest scan and moves about every 10
 * minutes. The entry count is fixed, so the cache holds at most
 * `COMPOSITE_CACHE_BYTE_BUDGET` bytes whatever `CACHE_MAX_SIZE` is.
 *
 * Each entry stores the encoded PNG with its outline state, so a hit says what
 * the cached map shows: a map whose outline layer drew nothing in view, or
 * whose lines do not show past the marker, is re-served with that sentence,
 * never as "with coastlines". A map whose outline
 * layer was dropped is never stored, so the next call can get the full one.
 * A satellite entry also stores the scan time its tiles reported, so a hit
 * names the scan of the PNG it serves, never a later one (G7). Radar entries
 * carry no scan time.
 */
const compositeCache = new Cache<{ png: Buffer; outlines: CachedOutlineState; scanTime?: ScanTimeSummary }>(
  COMPOSITE_CACHE_MAX_ENTRIES
);

/** Descriptive User-Agent for overlay tile fetches, matching the basemap service. */
const COMPOSITE_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;

/**
 * Appended when compositing was requested but couldn't be produced. The tool
 * call itself never fails because the composite failed — the imagery the
 * caller asked for still arrives as URLs (garnish precedent, see
 * docs/plans/composited-imagery-implementation-plan.md "Findings").
 */
const COMPOSITE_UNAVAILABLE_NOTE =
  '\n*Composite map unavailable for this request — the tile URLs and interactive-map link above still apply.*\n';

/**
 * Appended when a satellite composite was requested for a point the picked
 * satellite's disk does not see (GOES-East, GOES-West or Himawari-9). Not a
 * failure (no warn) and no weather claim: the raw satellite window is
 * transparent around the marker. It names the regions of all three disks, so
 * it reads the same whichever satellite was tried.
 */
const SATELLITE_NO_COVERAGE_NOTE =
  '\n*No geostationary satellite coverage at this location; the composite needs a point in the Americas, the eastern Pacific, East Asia, Australia or the western Pacific.*\n';

/** In place of the link to a tile that can only be blank. */
const SATELLITE_OUT_OF_VIEW =
  'No satellite that this tool uses can see this place: it is beyond the edge of the Earth in their pictures. They cover the Americas, the eastern Pacific, East Asia, Australia and the western Pacific. This says nothing about the weather here.';

/** Where the marker stands: beyond the map projection it is at the map's edge, not at the place. */
function markerPlaceText(latitude: number): string {
  return Math.abs(latitude) > WEB_MERCATOR_MAX_LATITUDE
    ? 'a marker at the edge of the map (the map ends at 85.05° latitude, so the requested location is not on it)'
    : 'a marker at the requested location';
}

/** The GIBS attribution every composite carries (radar and satellite). */
const GIBS_ATTRIBUTION =
  "*Imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).*";

/** Edge length of a composited map, in pixels. */
const COMPOSITE_SIZE = 512;

/** RainViewer's native radar tile size — the frame URLs embed `/512/`. */
const RADAR_TILE_PIXELS = 512;

/** The only host a radar tile may be fetched from. */
const RADAR_TILE_HOST = 'tilecache.rainviewer.com';

/**
 * Request config for every radar tile fetch: no redirects, a capped body, and
 * one wall-clock deadline over the whole request. Exported so the transport
 * test can prove this exact object against a real server.
 */
export const RADAR_TILE_REQUEST_CONFIG: AxiosRequestConfig = {
  responseType: 'arraybuffer',
  timeout: CacheConfig.apiTimeoutMs,
  headers: { 'User-Agent': COMPOSITE_USER_AGENT },
  maxRedirects: 0,
  maxContentLength: RADAR_TILE_MAX_BYTES,
  adapter: withRequestDeadline()
};

/**
 * True only for an https URL on exactly the RainViewer tile host, with no
 * userinfo and no explicit port. The path grammar is checked at ingestion
 * (`RainViewerService.getRadarData`); this is the second layer.
 */
function isAllowedRadarTileUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.hostname === RADAR_TILE_HOST &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.port === ''
  );
}

/** Fixed text for a failed radar tile fetch (garnish: plain Error, no caught message, no URL). */
function radarTileFailureText(error: unknown): string {
  const e = error as { code?: unknown; message?: unknown; response?: { status?: unknown } } | null;
  const code = e?.code;
  const message = e?.message;
  if (code === 'ERR_BAD_RESPONSE' && typeof message === 'string' && /maxContentLength/.test(message)) {
    return 'RainViewer radar tile too large';
  }
  const status = e?.response?.status;
  if (typeof status === 'number' && status >= 300 && status <= 399) {
    return `RainViewer radar tile returned status ${status}`;
  }
  if (typeof status === 'number') {
    return `RainViewer radar tile returned status ${status}`;
  }
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(code)) {
    return `RainViewer radar tile fetch failed: ${code}`;
  }
  return 'RainViewer radar tile fetch failed';
}

/** Fetch a single RainViewer overlay tile as a raw buffer. */
async function fetchRadarTile(url: string): Promise<Buffer> {
  if (!isAllowedRadarTileUrl(url)) {
    logger.warn('Radar tile URL refused', { reason: 'origin', securityEvent: true });
    throw new Error('Radar tile URL is outside the RainViewer tile host');
  }
  try {
    const response = await axios.get<ArrayBuffer>(url, RADAR_TILE_REQUEST_CONFIG);
    return Buffer.from(response.data);
  } catch (error) {
    // Fixed text only: the tile address and the caught message never leave this catch.
    throw new Error(radarTileFailureText(error));
  }
}

/**
 * Fetch and assemble the radar tiles covering a window, cropped to it.
 *
 * A centered window rarely lines up with RainViewer's tile grid, so this
 * gathers the 1-4 tiles of the *same frame* that overlap it (via
 * `buildRadarTileUrl`, which only swaps the tile address) and cuts the window
 * out of the assembly.
 */
async function fetchRadarWindow(
  frameUrl: string,
  z: number,
  gx0: number,
  gy0: number,
  size: number
): Promise<PNG> {
  const window = planTileWindow(gx0, gy0, size, RADAR_TILE_PIXELS, z);
  const addresses = window.tileYs.flatMap((ty) => window.tileXs.map((tx) => [tx, ty] as const));

  const buffers = await Promise.all(
    addresses.map(([tx, ty]) => fetchRadarTile(buildRadarTileUrl(frameUrl, z, tx, ty)))
  );

  const assembled = assembleTiles(
    buffers,
    window.tileXs.length,
    window.tileYs.length,
    RADAR_TILE_PIXELS
  );

  return cropTo(assembled, window.offsetX, window.offsetY, size, size);
}

/**
 * Composite one radar frame onto the GIBS base map and mark the requested
 * location, returning the PNG as base64.
 *
 * The window is centered on the coordinates rather than aligned to the
 * frame's tile, so the marker lands in the middle of the map (except near a
 * pole, where the window is clamped to the edge of the projection).
 *
 * The base map's outline layer is best-effort: when GIBS cannot serve it, the
 * composite is still returned (`outlines: 'dropped'`) but is not cached. The drop
 * is logged here, once, only after every fetch has resolved and the encode has
 * passed its cap, so the log never says a map was rendered when it was not.
 *
 * Throws on any failure (unparseable URL, fetch, decode, over-cap encode) —
 * the caller degrades to text-only output.
 */
async function renderComposite(
  frame: ImageryFrame,
  latitude: number,
  longitude: number
): Promise<{ base64: string; zoom: number; outlines: OutlineState }> {
  const tile = parseRadarTileUrl(frame.url);
  if (!tile) {
    throw new Error('Radar frame URL does not carry a parseable /512/{z}/{x}/{y}/ tile address');
  }

  const { z } = tile;
  const { gx, gy } = latLonToGlobalPixel(latitude, longitude, z);
  const { gx0, gy0 } = centeredWindowOrigin(gx, gy, COMPOSITE_SIZE, z);
  // Normally dead center. Clamped because a point at the very edge of the
  // Mercator projection (|lat| >= 85.05112878) projects exactly onto the world
  // boundary, which lands one pixel past the clamped window — drawing there
  // would silently clip the whole marker away.
  const clampToImage = (value: number): number =>
    Math.min(COMPOSITE_SIZE - 1, Math.max(0, Math.round(value)));
  const markerX = clampToImage(gx - gx0);
  const markerY = clampToImage(gy - gy0);

  const cacheKey = `${frame.url}|${z}|${gx0},${gy0}`;
  if (CacheConfig.enabled) {
    const cached = compositeCache.get(cacheKey);
    if (cached) {
      return { base64: cached.png.toString('base64'), zoom: z, outlines: cached.outlines };
    }
  }

  const [composited, overlay] = await Promise.all([
    basemapService.getBaseWindow(z, gx0, gy0, COMPOSITE_SIZE),
    fetchRadarWindow(frame.url, z, gx0, gy0, COMPOSITE_SIZE)
  ]);

  // A bare PNG (no tag) reads as "outlines drawn".
  const outlines: OutlineState =
    composited.outlinesDropped === true
      ? 'dropped'
      : composited.outlinesNotInView === true
        ? 'none-in-view'
        : 'drawn';

  blendOnto(composited, overlay);
  drawMarker(composited, markerX, markerY);

  const encoded = encodePng(composited);
  if (encoded.length > MAX_COMPOSITE_BYTES) {
    throw new Error(
      `Composite of ${encoded.length} bytes exceeds the ${MAX_COMPOSITE_BYTES}-byte cap`
    );
  }

  if (outlines === 'dropped') {
    logger.warn('GIBS outline layer unavailable; base map rendered without it', {
      service: 'GIBS',
      ...outlineDropFields(composited.outlineDropCause),
    });
  }

  // A composite without its outlines is not cached, so the next call can get the full one.
  if (CacheConfig.enabled && outlines !== 'dropped') {
    compositeCache.set(cacheKey, { png: encoded, outlines }, CacheConfig.ttl.compositeImage);
  }

  return { base64: encoded.toString('base64'), zoom: z, outlines };
}

/** The clock of the radar times. The tool has no unit parameter, so the 12-hour or 24-hour form is the server's setting. */
function radarClock(latitude: number, longitude: number): RadarClock {
  return { timezone: zoneNameFromCoords(latitude, longitude), timeFormat: resolveUnitPreferences(undefined).timeFormat };
}

/** Lines describing an attached composite, including the required attributions. */
function compositeAttachmentLines(
  frame: ImageryFrame,
  zoom: number,
  animated: boolean,
  outlines: OutlineState,
  { latitude, longitude }: { latitude: number; longitude: number },
  now: Date
): string {
  const outlineNote =
    outlines === 'drawn'
      ? ''
      : outlines === 'none-in-view'
        ? ` ${OUTLINES_NONE_IN_VIEW_SENTENCE}`
        : ' Coastlines and borders are left out: the outline layer could not be retrieved.';
  const lines = [
    '',
    `**Composited map attached:** radar frame ${radarFrameTimeText(frame.timestamp, now, radarClock(latitude, longitude))} at zoom ${zoom}, rendered over a NASA GIBS base map with ${markerPlaceText(latitude)}.${outlineNote}`,
    '',
    `*${RADAR_BLANK_SENTENCE}*`
  ];

  const warning = radarFrameWarning(frame.timestamp, now);
  if (warning !== undefined) {
    lines.push('', warning);
  }

  if (animated) {
    lines.push(
      '*The animation frames above stay URL-based — only the latest frame is composited.*'
    );
  }

  lines.push('');
  lines.push('*Radar imagery © RainViewer.*');
  lines.push(GIBS_ATTRIBUTION);

  return lines.join('\n');
}

/**
 * The log fields of an outline drop: the layer and the status or code, read from the cause the
 * service returned. Empty when there is no cause, so a window tagged by the flag alone still logs
 * `{ service }`. No `basemap.js` value is read here.
 */
function outlineDropFields(
  cause: OutlineDropCause | undefined
): { layer: string; status: number } | { layer: string; code: string } | Record<string, never> {
  if (cause === undefined) {
    return {};
  }
  return 'status' in cause ? { layer: cause.layer, status: cause.status } : { layer: cause.layer, code: cause.code };
}

/**
 * Clamp a marker coordinate into the composite, as `renderComposite` does: a
 * point at the edge of the Mercator projection lands one pixel past the
 * clamped window, and drawing there would clip the whole marker away.
 */
function clampMarkerToImage(value: number): number {
  return Math.min(COMPOSITE_SIZE - 1, Math.max(0, Math.round(value)));
}

type SatelliteCompositeResult =
  | { kind: 'image'; base64: string; satellite: GibsSatellite; outlines: OutlineState; scanTime: ScanTimeSummary }
  | { kind: 'no-coverage' };

/**
 * Composite the latest satellite scan (GOES GeoColor, or Himawari-9 clean
 * infrared) with its outline layer (coastlines and borders) and mark the requested location,
 * returning the PNG as base64 — or `no-coverage` when the raw satellite
 * window carries no imagery around the marker (off-disk is
 * transparent; opaque black is a real night reading, so only alpha counts).
 *
 * Same window origin and marker clamp as `renderComposite`, at composite zoom
 * `SATELLITE_TILE_ZOOM - 1` (tile zoom `SATELLITE_TILE_ZOOM`, the frame URL's
 * zoom). Layers: opaque black canvas, raw satellite, coastlines/borders, marker;
 * off-disk pixels inside a covered window render black. A no-coverage outcome
 * is not cached here (its tiles are tiny and cached per tile).
 *
 * Coverage is tested first: an off-disk point gets `no-coverage` whatever the
 * outline layer did. On a covered point, an outline failure that is not an
 * upstream failure (`outlineError`) is thrown; an upstream one renders without
 * outlines and is logged once, after the encode passes its cap.
 *
 * Throws on any failure (fetch, decode, over-cap encode) — the caller degrades
 * to text-only output.
 */
async function renderSatelliteComposite(
  latitude: number,
  longitude: number
): Promise<SatelliteCompositeResult> {
  if (!isInSatelliteView(latitude, longitude)) {
    return { kind: 'no-coverage' };
  }
  const z = SATELLITE_TILE_ZOOM - 1;
  const satellite = satelliteFor(longitude);
  const layer = SATELLITE_LAYERS[satellite];
  const { gx, gy } = latLonToGlobalPixel(latitude, longitude, z);
  const { gx0, gy0 } = centeredWindowOrigin(gx, gy, COMPOSITE_SIZE, z);
  const markerX = clampMarkerToImage(gx - gx0);
  const markerY = clampMarkerToImage(gy - gy0);

  const cacheKey = `satellite|${layer.name}|${z}|${gx0},${gy0}`;
  if (CacheConfig.enabled) {
    const cached = compositeCache.get(cacheKey);
    if (cached) {
      return {
        kind: 'image',
        base64: cached.png.toString('base64'),
        satellite,
        outlines: cached.outlines,
        scanTime: cached.scanTime ?? { kind: 'none' },
      };
    }
  }

  const window = await basemapService.getSatelliteWindow(layer, z, gx0, gy0, COMPOSITE_SIZE);
  if (!hasImageryAround(window.satellite, markerX, markerY)) {
    return { kind: 'no-coverage' };
  }
  if (window.outlineError !== undefined) {
    throw window.outlineError;
  }

  const composited = opaqueCanvas(COMPOSITE_SIZE);
  blendOnto(composited, window.satellite);
  // `features` is null only on an upstream drop (`outlineDropCause`). A tagged window draws nothing
  // (the tag is a strict superset test); otherwise the pixels decide: the outlines are claimed only
  // when the blend visibly changed the picture past the marker's clear zone.
  let outlines: OutlineState;
  if (window.features === null) {
    outlines = 'dropped';
  } else if (window.outlinesNotInView === true) {
    blendOnto(composited, window.features);
    outlines = 'none-in-view';
  } else {
    const beforeOutlines = cropTo(composited, 0, 0, COMPOSITE_SIZE, COMPOSITE_SIZE);
    blendOnto(composited, window.features);
    outlines = hasVisibleChangeBeyondMarker(beforeOutlines, composited, markerX, markerY)
      ? 'drawn'
      : 'none-in-view';
  }
  drawMarker(composited, markerX, markerY);

  const encoded = encodePng(composited);
  if (encoded.length > MAX_COMPOSITE_BYTES) {
    throw new Error(
      `Composite of ${encoded.length} bytes exceeds the ${MAX_COMPOSITE_BYTES}-byte cap`
    );
  }

  if (outlines === 'dropped') {
    logger.warn('Satellite coastline overlay unavailable; composite rendered without it', {
      service: 'GIBS',
      ...outlineDropFields(window.outlineDropCause),
    });
  }

  // The scan time of the tiles in this PNG, stored with it so a hit names the same scan (G7).
  const scanTime: ScanTimeSummary = window.scanTime ?? { kind: 'none' };

  // A composite without its outlines is not cached, so the next call can get the full one.
  if (CacheConfig.enabled && outlines !== 'dropped') {
    compositeCache.set(cacheKey, { png: encoded, outlines, scanTime }, CacheConfig.ttl.satelliteTiles);
  }

  return { kind: 'image', base64: encoded.toString('base64'), satellite, outlines, scanTime };
}

/** A satellite composite's outcome, settled into a value so it can wait beside the scan-time HEAD. */
type SatelliteCompositeOutcome =
  | { ok: true; rendered: SatelliteCompositeResult }
  | { ok: false; error: unknown };

/** Lines describing an attached satellite composite, including the required attributions. */
function satelliteAttachmentLines(
  satellite: GibsSatellite,
  outlineState: OutlineState,
  scanTime: ScanTimeSummary,
  latitude: number,
  generatedAt: Date
): string {
  const warning = compositeScanWarning(scanTime, generatedAt);
  const himawari = satellite === 'Himawari-9';
  const marker = markerPlaceText(latitude);
  const outlines =
    outlineState === 'drawn'
      ? `with coastlines and borders and ${marker}.`
      : outlineState === 'none-in-view'
        ? `with ${marker}. ${OUTLINES_NONE_IN_VIEW_SENTENCE}`
        : `with ${marker}. Coastlines and borders are left out: the outline layer could not be retrieved.`;
  return [
    '',
    ...(warning === undefined ? [] : [warning, '']),
    himawari
      ? `**Composited map attached:** latest available Himawari-9 clean infrared (Band 13) scan at zoom ${SATELLITE_TILE_ZOOM}, ${outlines}`
      : `**Composited map attached:** latest available ${satellite} GeoColor scan at zoom ${SATELLITE_TILE_ZOOM}, ${outlines}`,
    '',
    himawari
      ? `*Satellite imagery: Himawari-9 (Japan Meteorological Agency) via NASA GIBS, AHI clean infrared (Band 13). It shows cloud-top temperature: grey where warmer than about −20 °C (colder is brighter), with a colour scale for the coldest, tallest cloud tops; it is not true colour. ${compositeScanTimeSentence(scanTime)}*`
      : `*Satellite imagery: NOAA ${satellite} ABI GeoColor. ${compositeScanTimeSentence(scanTime)}*`,
    GIBS_ATTRIBUTION
  ].join('\n');
}

/**
 * Tool entry point: resolve the location (coordinates, saved name, or geocoded
 * city), fetch imagery, and format it. Markdown image embeds are opt-in via
 * detail="full"; the default surfaces direct URLs and metadata (lighter for
 * text-only agents).
 *
 * With `composite: true` the result additionally carries an MCP image content
 * block — the radar overlay rendered onto a base map, or the latest satellite
 * scan (GOES GeoColor or Himawari-9 infrared), with coastlines and borders drawn
 * where they show (see the composite helpers above). A satellite point outside every disk gets a no-coverage note and no image. Requests
 * without `composite` are unaffected: one text block, no image.
 */
export async function handleGetWeatherImagery(
  args: unknown,
  locationStore: LocationStore,
  geocodingService: GeocodingService
): Promise<{ content: ImageryContentBlock[] }> {
  const typedArgs = (args ?? {}) as WeatherImageryArgs;
  const resolved = await resolveLocationAsync(typedArgs, locationStore, geocodingService);
  const detail = validateDetail(typedArgs.detail);

  const result = await getWeatherImagery({
    latitude: resolved.latitude,
    longitude: resolved.longitude,
    type: (typedArgs.type ?? 'precipitation') as ImageryType,
    animated: typedArgs.animated,
    composite: typedArgs.composite
  });

  // Satellite: the composite and the frame's scan-time HEAD start together, so neither waits on
  // the other inside the one tool budget (G200). The composite's outcome is settled into a value
  // at once, so an early rejection is never unhandled while the HEAD is awaited.
  let satelliteComposite: Promise<SatelliteCompositeOutcome> | undefined;
  let answer = result;
  if (result.type === 'satellite') {
    if (typedArgs.composite === true) {
      satelliteComposite = renderSatelliteComposite(resolved.latitude, resolved.longitude).then(
        (rendered): SatelliteCompositeOutcome => ({ ok: true, rendered }),
        (error: unknown): SatelliteCompositeOutcome => ({ ok: false, error })
      );
    }
    const [frame, ...rest] = result.frames;
    if (frame !== undefined) {
      const scanTime = await basemapService.getScanTime(frame.url).catch(() => null);
      answer = { ...result, frames: [{ ...frame, scanTime }, ...rest] };
    }
    // The link and the map are of different scans; both ages are read from one clock after the last wait (G385).
    await satelliteComposite;
    answer = { ...answer, generatedAt: new Date() };
  }

  // The map is made before the text, so that the age in both is read from the clock after the last wait (G385).
  const radarFrame = typedArgs.composite === true ? result.newestFrame : undefined;
  let radarMap: Awaited<ReturnType<typeof renderComposite>> | undefined;
  if (radarFrame !== undefined) {
    try {
      radarMap = await renderComposite(radarFrame, resolved.latitude, resolved.longitude);
    } catch (error) {
      logger.warn('Composite imagery unavailable, returning URL-based output', {
        error: error instanceof Error ? error.message : String(error)
      });
    }
    answer = { ...result, generatedAt: new Date() };
  }

  let formatted = formatWeatherImageryResponse(answer, detail);
  const content: ImageryContentBlock[] = [];

  if (typedArgs.composite === true) {
    if (satelliteComposite !== undefined) {
      const outcome = await satelliteComposite;
      if (outcome.ok) {
        const rendered = outcome.rendered;
        if (rendered.kind === 'no-coverage') {
          // Out of view, the text says so already.
          formatted += answer.noFrameReason === undefined ? SATELLITE_NO_COVERAGE_NOTE : '';
        } else {
          formatted += satelliteAttachmentLines(rendered.satellite, rendered.outlines, rendered.scanTime, resolved.latitude, answer.generatedAt);
          content.push({ type: 'image', data: rendered.base64, mimeType: 'image/png' });
        }
      } else {
        const error = outcome.error;
        logger.warn('Composite imagery unavailable, returning URL-based output', {
          error: error instanceof Error ? error.message : String(error)
        });
        formatted += COMPOSITE_UNAVAILABLE_NOTE;
      }
    } else if (radarFrame !== undefined && radarMap !== undefined) {
      const { base64, zoom, outlines } = radarMap;
      formatted += compositeAttachmentLines(radarFrame, zoom, result.animated, outlines, resolved, answer.generatedAt);
      content.push({ type: 'image', data: base64, mimeType: 'image/png' });
    } else {
      formatted += COMPOSITE_UNAVAILABLE_NOTE;
    }
  }

  content.unshift({ type: 'text', text: formatted });

  return prependLocationLine({ content }, resolved);
}

/**
 * Validate imagery request parameters
 */
function validateImageryParams(params: WeatherImageryParams): void {
  // Validate coordinates
  validateLatitude(params.latitude);
  validateLongitude(params.longitude);

  // Validate imagery type
  const validTypes: ImageryType[] = ['radar', 'satellite', 'precipitation'];
  if (!validTypes.includes(params.type)) {
    // The value arrives as JSON: render it by kind, never stringify an object (G204), and
    // bound and single-line a string through the shared echo.
    const shown = quoteCallerValueByKind(params.type);
    throw new ValidationError(
      `Invalid imagery type: ${shown}. Must be one of: ${validTypes.join(', ')}`,
      'type',
      params.type
    );
  }

  // Validate boolean parameters
  if (params.animated !== undefined && typeof params.animated !== 'boolean') {
    throw new ValidationError('animated parameter must be a boolean', 'animated', params.animated);
  }

  if (params.composite !== undefined && typeof params.composite !== 'boolean') {
    throw new ValidationError('composite parameter must be a boolean', 'composite', params.composite);
  }
}

/**
 * Get weather imagery based on type
 */
export async function getWeatherImagery(params: WeatherImageryParams): Promise<WeatherImageryResponse> {
  // Validate parameters
  validateImageryParams(params);

  const { latitude, longitude, type, animated = false } = params;

  // Redact coordinates for logging to protect user privacy
  const redacted = redactCoordinatesForLogging(latitude, longitude);
  logger.info('Weather imagery requested', {
    latitude: redacted.lat,
    longitude: redacted.lon,
    type,
    animated
  });

  // Precipitation/radar via RainViewer (partial coverage); satellite via NASA GIBS (GOES or Himawari-9).
  switch (type) {
    case 'precipitation':
    case 'radar': {
      const frames = await rainViewerService.getPrecipitationRadar(latitude, longitude, animated);

      return {
        type,
        location: { latitude, longitude },
        coverage: RADAR_COVERAGE,
        resolution: animated ? `${frames.length} frames` : 'Latest snapshot',
        source: 'RainViewer',
        animated,
        frames,
        newestFrame: newestRadarFrame(frames, new Date()),
        generatedAt: new Date(),
        disclaimer: `${RADAR_GAPS_SENTENCE} For official forecasts, consult local meteorological services.`
      };
    }

    case 'satellite': {
      // NOAA GOES-East/West ABI GeoColor (Western Hemisphere) or JMA Himawari-9
      // AHI clean infrared (East Asia, Australia, western Pacific) via NASA GIBS.
      // Satellite returns the latest snapshot only (no animation — GIBS sub-daily
      // timestamps are irregular; use type="radar" for animated loops).
      if (!isInSatelliteView(latitude, longitude)) {
        return {
          type,
          location: { latitude, longitude },
          coverage: 'None for this place',
          source: 'NASA GIBS (GOES-East, GOES-West, Himawari-9)',
          animated: false,
          frames: [],
          noFrameReason: SATELLITE_OUT_OF_VIEW,
          generatedAt: new Date()
        };
      }

      const frames = gibsService.getSatelliteImagery(latitude, longitude);

      if (satelliteFor(longitude) === 'Himawari-9') {
        return {
          type,
          location: { latitude, longitude },
          coverage: 'East Asia, Australia and the western Pacific',
          resolution: 'Latest snapshot',
          source: 'NASA GIBS (JMA Himawari-9 AHI clean infrared, Band 13)',
          animated: false,
          frames,
          generatedAt: new Date(),
          disclaimer: 'Satellite imagery from NASA GIBS using JMA Himawari-9 AHI clean infrared (Band 13). It shows cloud-top temperature: grey where warmer than about −20 °C (colder is brighter), with a colour scale for the coldest, tallest cloud tops; it is not true colour. Coverage is East Asia, Australia and the western Pacific; locations outside the Himawari disk may appear blank. Shows the latest snapshot only (animation not available for satellite). Imagery is not live: the scan time printed with each image shows its age when the tile service reports it.'
        };
      }

      return {
        type,
        location: { latitude, longitude },
        coverage: 'Western Hemisphere (Americas / eastern Pacific)',
        resolution: 'Latest snapshot',
        source: 'NASA GIBS (NOAA GOES GeoColor)',
        animated: false,
        frames,
        generatedAt: new Date(),
        disclaimer: 'Satellite imagery from NASA GIBS using NOAA GOES-East/West ABI GeoColor. Coverage is the Western Hemisphere; locations outside GOES range may appear blank. Shows the latest snapshot only (animation not available for satellite). Imagery is not live: the scan time printed with each image shows its age when the tile service reports it.'
      };
    }

    default: {
      throw new ValidationError(`Unsupported imagery type: ${type}`, 'type', type);
    }
  }
}

/**
 * Render a single imagery frame line.
 * At detail="full" the image is embedded as Markdown so rich clients render it;
 * otherwise the direct URL is shown as text (cheaper, and usable by text-only
 * agents that would otherwise carry an un-renderable image tag).
 */
function formatFrameLine(
  frame: { url: string; description?: string; timestamp: Date },
  detail: DetailLevel,
  clock: RadarClock
): string {
  if (detail === 'full') {
    // The service writes the frame time in UTC; the picture has the same clock as the line above it.
    const { timestamp } = frame;
    const text = Number.isFinite(timestamp.getTime())
      ? frame.description?.replace(timestamp.toISOString(), () => radarFrameClockTime(timestamp, clock))
      : frame.description;
    return `![${text || 'Weather imagery'}](${frame.url})`;
  }
  return `**Image URL:** ${frame.url}`;
}

/** A frame time for a heading; an unreadable one is named, because `toISOString` throws on it. */
function frameTimeOrUnknown(at: Date, clock: RadarClock): string {
  return Number.isFinite(at.getTime()) ? radarFrameClockTime(at, clock) : 'time not readable';
}

/**
 * Format weather imagery response for display
 * @param response - Imagery result to render
 * @param detail - Verbosity; "full" embeds Markdown images, otherwise URLs are text
 */
export function formatWeatherImageryResponse(
  response: WeatherImageryResponse,
  detail: DetailLevel = 'standard'
): string {
  const lines: string[] = [];

  lines.push('# Weather Imagery');
  lines.push('');
  lines.push(`**Location:** ${response.location.latitude.toFixed(4)}, ${response.location.longitude.toFixed(4)}`);
  lines.push(`**Type:** ${response.type.charAt(0).toUpperCase() + response.type.slice(1)}`);
  lines.push(`**Coverage:** ${response.coverage}`);

  if (response.resolution) {
    lines.push(`**Resolution:** ${response.resolution}`);
  }

  lines.push(`**Source:** ${response.source}`);
  lines.push(`**Animated:** ${response.animated ? 'Yes' : 'No'}`);
  lines.push('');

  const radar = response.type !== 'satellite';
  const clock = radarClock(response.location.latitude, response.location.longitude);
  const newest = radar ? response.newestFrame ?? response.frames[0] : undefined;
  const newestWarning = newest && radarFrameWarning(newest.timestamp, response.generatedAt);

  // Display frames
  if (response.animated && response.frames.length > 1) {
    lines.push(`## 🎬 Animation Frames (${response.frames.length} frames)`);
    lines.push('');
    if (newest !== undefined) {
      lines.push(`**Newest frame:** ${radarFrameTimeText(newest.timestamp, response.generatedAt, clock)}`);
      lines.push('');
      if (newestWarning !== undefined) {
        lines.push(newestWarning);
        lines.push('');
      }
    }

    // detail="full" lists every frame; summary/standard show first, middle,
    // and last for brevity (all frames when there are 5 or fewer either way).
    const showAllFrames = detail === 'full' || response.frames.length <= 5;
    const indicesToShow = showAllFrames
      ? response.frames.map((_, index) => index)
      : [0, Math.floor(response.frames.length / 2), response.frames.length - 1];

    indicesToShow.forEach((index) => {
      const frame = response.frames[index];
      const frameNumber = index + 1;
      lines.push(`### Frame ${frameNumber} - ${frameTimeOrUnknown(frame.timestamp, clock)}${frame.forecast ? ' (forecast)' : ''}`);
      lines.push(formatFrameLine(frame, detail, clock));
      lines.push('');
    });

    if (!showAllFrames) {
      lines.push(`*Showing 3 of ${response.frames.length} frames for brevity — use detail="full" for all frames*`);
      lines.push('');
    }
  } else if (response.frames.length > 0) {
    const frame = response.frames[0];
    const warning = radar ? newestWarning : satelliteScanWarning(frame.scanTime, response.generatedAt);
    const recent = radar ? radarFrameAge(frame.timestamp, response.generatedAt).kind === 'recent' : warning === undefined;
    lines.push(recent ? '## 📸 Current Imagery' : radar ? '## 📸 Latest Radar Frame Received' : '## 📸 Latest Satellite Picture Received');
    lines.push('');
    if (warning !== undefined) {
      lines.push(warning);
      lines.push('');
    }
    // A satellite frame's timestamp is the request time, not the image's: print the scan time
    // the tile service reported for this answer instead (or say it was not reported).
    lines.push(
      response.type === 'satellite'
        ? singleFrameScanTimeLine(frame.scanTime, response.generatedAt)
        : `**Timestamp:** ${radarFrameTimeText(frame.timestamp, response.generatedAt, clock)}`
    );
    lines.push(formatFrameLine(frame, detail, clock));
    lines.push('');
  } else {
    lines.push('## ⚠️ No Imagery Available');
    lines.push('');
    lines.push(response.noFrameReason ?? 'No imagery data is currently available for this location and time.');
    lines.push('');
  }

  // Interactive-map link: a raw tile is a transparent overlay with no base map,
  // so point at a first-party browser viewer that layers it properly (URL
  // formats verified live 2026-08-13: RainViewer's own embed pages use
  // map.html?loc=lat,lon,zoom; NASA Worldview docs use v=minLon,minLat,maxLon,maxLat).
  const { latitude, longitude } = response.location;
  if (response.type === 'radar' || response.type === 'precipitation') {
    lines.push(`**Interactive map:** https://www.rainviewer.com/map.html?loc=${latitude.toFixed(4)},${longitude.toFixed(4)},7`);
    lines.push(`*Opens live animated radar over a base map in the browser — the frame URLs above are transparent overlay tiles and expire within about two hours. ${RADAR_BLANK_SENTENCE}*`);
    lines.push('');
  } else if (response.type === 'satellite') {
    const south = Math.max(latitude - 5, -90).toFixed(2);
    const north = Math.min(latitude + 5, 90).toFixed(2);
    lines.push(`**Interactive map:** https://worldview.earthdata.nasa.gov/?v=${(longitude - 7).toFixed(2)},${south},${(longitude + 7).toFixed(2)},${north}`);
    lines.push('*Opens NASA Worldview centered on this area — pan, zoom, and layer satellite imagery in the browser.*');
    lines.push('');
  }

  // Add disclaimer if present
  if (response.disclaimer) {
    lines.push('---');
    lines.push('');
    lines.push(`⚠️ **DISCLAIMER:** ${response.disclaimer}`);
    lines.push('');
  }

  lines.push('---');
  lines.push(`*Generated: ${response.generatedAt.toISOString()}*`);
  lines.push(`*Data source: ${response.source}*`);

  return lines.join('\n');
}
