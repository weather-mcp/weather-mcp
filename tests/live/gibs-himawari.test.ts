/**
 * Live checks of the Himawari-9 layer on NASA GIBS (himawari-satellite T5).
 *
 * *** THIS FILE MAKES LIVE NETWORK CALLS and can flake independently of any
 * code change. Read it with `--reporter=verbose --silent=false` (G175), or a
 * skip reads as a pass. ***
 *
 * Three checks, each against the real GIBS host with a test-only axios client
 * (the services under test build URLs only; they do not fetch the capabilities):
 *
 * 1. The WMTS capabilities document lists exactly one `Himawari_AHI_Band13_Clean_Infrared`
 *    layer (G3), whose `TileMatrixSetLink` is `GoogleMapsCompatible_Level6` and
 *    not Level7 (the matrix set `SATELLITE_LAYERS` names), and whose time
 *    `<Default>` is recent. A layer GIBS stopped updating still answers 200
 *    with well-formed tiles, so only the clock catches it (G72).
 * 2. The Tokyo z5 tile at the URL `buildTileUrl` makes is a 256×256 PNG with
 *    imagery (alpha > 0) around the tile point.
 * 3. The same layer's z5 tile at an off-disk point (Cape Town, which
 *    no disk sees; the URL is built from the Himawari layer, not the picker,
 *    which would pick GOES-East there) is fully
 *    transparent.
 *
 * Per G9, a case skips (logs and passes) only on a classified transport
 * failure: a 429, a 5xx, or a named socket/timeout code. Anything else —
 * a 4xx, an unexpected body, a failed assertion — is rethrown or fails. Every
 * `expect` sits after the try/catch and is guarded on the result being defined.
 *
 * The capabilities document is 6,471,662 bytes (measured 2026-12-05, T2), so
 * the client allows 16 MiB.
 */

import { describe, it, expect } from 'vitest';
import axios from 'axios';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { PNG } from 'pngjs';
import { gibsService, SATELLITE_LAYERS, SATELLITE_TILE_ZOOM } from '../../src/services/gibs.js';
import { latLonToGlobalPixel, hasImageryAround } from '../../src/utils/composite.js';

const CAPABILITIES_URL =
  'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/wmts.cgi?SERVICE=WMTS&request=GetCapabilities';
const CAPABILITIES_MAX_BYTES = 16 * 1024 * 1024;
const TILE_MAX_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 60_000;
/** The default time may lag by GIBS's ~40 minute processing delay plus publishing; 3 hours is a frozen layer. */
const MAX_DEFAULT_AGE_MS = 3 * 60 * 60 * 1000;

/** A default time slightly ahead of this machine's clock is skew; more is malformed. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

const HIMAWARI = SATELLITE_LAYERS['Himawari-9'];

// Tokyo, and Cape Town: off every disk (probed with the handler's alpha test, codex-R8).
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };
const CAPE_TOWN = { latitude: -33.9249, longitude: 18.4241 };

const TRANSPORT_CODES: ReadonlySet<string> = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
  'ERR_NETWORK',
]);

/** A transport failure: the host answered 429 or 5xx, or no answer came (G9). */
function isTransportFailure(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const status = error.response?.status;
  if (typeof status === 'number') return status === 429 || (status >= 500 && status <= 599);
  return typeof error.code === 'string' && TRANSPORT_CODES.has(error.code);
}

/** One GET with the test-only client; `undefined` after logging a classified transport failure, else rethrows. */
async function getOrSkip(label: string, url: string, responseType: 'text' | 'arraybuffer', maxBytes: number): Promise<string | Buffer | undefined> {
  try {
    const response = await axios.get(url, {
      responseType,
      timeout: REQUEST_TIMEOUT_MS,
      maxRedirects: 0,
      maxContentLength: maxBytes,
      maxBodyLength: maxBytes,
    });
    return responseType === 'text' ? String(response.data) : Buffer.from(response.data as ArrayBuffer);
  } catch (error) {
    if (isTransportFailure(error)) {
      console.warn(`\n=== Live ${label} skipped (transport failure) ===\n`, error instanceof Error ? error.message : String(error));
      return undefined;
    }
    throw error;
  }
}

/** The text of a parsed element that may be a plain string. */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What the capabilities document says about the Himawari layer. */
interface HimawariCapabilities {
  layerCount: number;
  matrixSets: string[];
  defaultTime: string | undefined;
}

/**
 * Parse the capabilities document (G3): well-formed by `XMLValidator`, then
 * exactly one non-`?` root key that is not an array. The `Layer` list is read
 * from `Contents`, and the layer is picked by its own `Identifier`.
 */
function readHimawariCapabilities(xml: string): HimawariCapabilities {
  const validation = XMLValidator.validate(xml);
  if (validation !== true) throw new Error('Capabilities document is not well-formed XML');

  const parser = new XMLParser({
    removeNSPrefix: true,
    ignoreAttributes: true,
    parseTagValue: false,
    trimValues: true,
    isArray: (name: string) => name === 'Layer' || name === 'TileMatrixSetLink' || name === 'Dimension',
  });
  const parsed: unknown = parser.parse(xml);
  if (!isPlainObject(parsed)) throw new Error('Capabilities document did not parse to an object');
  const roots = Object.keys(parsed).filter((key) => !key.startsWith('?'));
  if (roots.length !== 1 || Array.isArray(parsed[roots[0]])) {
    throw new Error(`Capabilities document does not have exactly one root (${roots.join(',')})`);
  }
  if (roots[0] !== 'Capabilities') {
    throw new Error(`Capabilities document root is ${roots[0]}, not Capabilities`);
  }
  const root = parsed[roots[0]];
  const contents = isPlainObject(root) ? root['Contents'] : undefined;
  const layers = isPlainObject(contents) && Array.isArray(contents['Layer']) ? (contents['Layer'] as unknown[]) : [];
  if (layers.length === 0) throw new Error('Capabilities document lists no layers');

  const matches = layers.filter((layer) => isPlainObject(layer) && textOf(layer['Identifier']) === HIMAWARI.name);
  const layer = matches[0];
  if (matches.length !== 1 || !isPlainObject(layer)) {
    return { layerCount: matches.length, matrixSets: [], defaultTime: undefined };
  }

  const links = Array.isArray(layer['TileMatrixSetLink']) ? (layer['TileMatrixSetLink'] as unknown[]) : [];
  const matrixSets = links
    .map((link) => (isPlainObject(link) ? textOf(link['TileMatrixSet']) : undefined))
    .filter((id): id is string => id !== undefined);

  const dimensions = Array.isArray(layer['Dimension']) ? (layer['Dimension'] as unknown[]) : [];
  const timeDimension = dimensions.find((dimension) => isPlainObject(dimension) && textOf(dimension['Identifier']) === 'Time');
  const defaultTime = isPlainObject(timeDimension) ? textOf(timeDimension['Default']) : undefined;

  return { layerCount: matches.length, matrixSets, defaultTime };
}

/**
 * The Himawari z5 tile URL for a point, built from the Himawari layer directly
 * (never the satellite picker, which sends an off-disk point to GOES-East),
 * and the point's pixel inside the tile.
 */
function himawariTileAt(latitude: number, longitude: number): { url: string; px: number; py: number } {
  const url = gibsService.buildTileUrl(HIMAWARI, latitude, longitude, SATELLITE_TILE_ZOOM);
  expect(url).toContain(`${HIMAWARI.name}/default/GoogleMapsCompatible_Level6/${SATELLITE_TILE_ZOOM}/`);
  const { gx, gy } = latLonToGlobalPixel(latitude, longitude, SATELLITE_TILE_ZOOM);
  return { url, px: Math.floor(gx) % 256, py: Math.floor(gy) % 256 };
}

describe('GIBS Himawari-9 layer — live', () => {
  it('lists one Himawari layer on Level6 only, with a default time within 3 hours', async () => {
    const xml = await getOrSkip('Himawari capabilities', CAPABILITIES_URL, 'text', CAPABILITIES_MAX_BYTES);
    if (xml === undefined) return;

    const caps = readHimawariCapabilities(String(xml));
    expect(caps.layerCount).toBe(1);
    expect(caps.matrixSets).toEqual([HIMAWARI.matrixSet]);
    expect(caps.matrixSets).not.toContain('GoogleMapsCompatible_Level7');
    expect(caps.defaultTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

    const ageMs = Date.now() - Date.parse(String(caps.defaultTime));
    expect(Number.isFinite(ageMs)).toBe(true);
    expect(ageMs).toBeGreaterThanOrEqual(-MAX_CLOCK_SKEW_MS);
    expect(ageMs).toBeLessThan(MAX_DEFAULT_AGE_MS);
    console.log(`\n=== Live Himawari capabilities === default time ${caps.defaultTime}, age ${Math.round(ageMs / 60000)} min, matrix sets ${caps.matrixSets.join(',')}`);
  });

  it('serves a 256×256 PNG with imagery around Tokyo at z5', async () => {
    const { url, px, py } = himawariTileAt(TOKYO.latitude, TOKYO.longitude);
    expect(url).toContain(`${HIMAWARI.name}/default/${HIMAWARI.matrixSet}/${SATELLITE_TILE_ZOOM}/`);

    const body = await getOrSkip('Himawari Tokyo tile', url, 'arraybuffer', TILE_MAX_BYTES);
    if (body === undefined) return;

    const png = PNG.sync.read(Buffer.from(body as Buffer));
    expect(png.width).toBe(256);
    expect(png.height).toBe(256);
    expect(hasImageryAround(png, px, py)).toBe(true);
    console.log(`\n=== Live Himawari Tokyo z5 tile === ${(body as Buffer).length} bytes, pixel (${px},${py}) has imagery`);
  });

  it('serves a fully transparent z5 tile at an off-disk point (Cape Town)', async () => {
    const { url } = himawariTileAt(CAPE_TOWN.latitude, CAPE_TOWN.longitude);
    const body = await getOrSkip('Himawari off-disk tile', url, 'arraybuffer', TILE_MAX_BYTES);
    if (body === undefined) return;

    const png = PNG.sync.read(Buffer.from(body as Buffer));
    expect(png.width).toBe(256);
    expect(png.height).toBe(256);
    let opaque = 0;
    for (let i = 3; i < png.data.length; i += 4) {
      if (png.data[i] > 0) opaque++;
    }
    expect(opaque).toBe(0);
    console.log(`\n=== Live Himawari off-disk z5 tile (Cape Town) === ${(body as Buffer).length} bytes, 0 pixels with alpha`);
  });
});
