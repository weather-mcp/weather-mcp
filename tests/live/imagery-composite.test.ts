/**
 * Integration tests for composited weather imagery (`composite: true` on
 * `get_weather_imagery`), per docs/plans/composited-imagery-implementation-plan.md
 * T6.
 *
 * *** THIS FILE MAKES LIVE NETWORK CALLS in its second `describe` block
 * (real RainViewer + real NASA GIBS fetches) and can flake independently of
 * any code change — see the "Gate caveat (standing)" note in
 * docs/plans/composited-imagery-implementation-plan.md and the project's "Flaky
 * live-network tests" memory. If the gate goes red only in this file's live
 * block, re-run once before suspecting the diff. This is now the **seventh**
 * live-network integration file — joining visualization-lightning.test.ts,
 * safety-hazards.test.ts, global-rivers.test.ts, almanac.test.ts,
 * error-recovery.test.ts, and metar.test.ts. ***
 *
 * Block 1 (mocked, deterministic) stubs only the HTTP layer — the three
 * axios call sites the composite pipeline touches: the bare `axios.get` the
 * handler's own `fetchRadarTile` uses for each radar overlay tile,
 * `rainViewerService`'s private axios client (the `/public/weather-maps.json`
 * feed), and `basemapService`'s private axios client (the GIBS tile
 * fetches) — via `vi.spyOn`, following the instance/method-scoped spy
 * convention in tests/live/metar.test.ts and
 * tests/live/global-rivers.test.ts rather than a module-level
 * `vi.mock('axios')`. A file-wide axios mock would also swallow the live
 * calls Block 2 needs to make, so this file scopes each spy to one
 * client/method instead, and restores all three (`afterEach`) before Block 2
 * runs. The result: the *real* `BasemapService` singleton, the *real*
 * `RainViewerService` singleton, and the real handler run fully end to end —
 * only the network is faked.
 *
 * Composites are now **centered on the requested coordinates** rather than
 * aligned to a whole map tile (`src/utils/composite.ts`), so a centered
 * window straddles the GIBS tile grid the common way: the mocked GIBS layer
 * fetches below serve a 2x2-3x3 grid per layer (not a fixed 4), and the
 * radar overlay fetch answers 1-4 distinct tile URLs of the same frame
 * (`buildRadarTileUrl`), not a single fetch of `frame.url`.
 *
 * Fixture PNG tiles are generated programmatically with pngjs (no binary
 * fixtures), matching the pattern in tests/unit/basemap.test.ts and
 * tests/unit/composite.test.ts. Block 1's two tests use different locations
 * (Miami vs. Seattle — different z/x/y tile addresses) so their GIBS tile
 * fetches never collide with `basemapService`'s own internal tile cache,
 * which is a module singleton and therefore persists across tests within
 * this file.
 *
 * Block 2 (live smoke) makes real calls to RainViewer and NASA GIBS: one
 * radar composite (Miami) and four satellite composites — a GOES-East point
 * (Kansas), a GOES-West point (Seattle), a Himawari-9 point (Tokyo, an infrared
 * image with the Himawari attachment block), and Cape Town, which no disk sees
 * and so answers with the no-coverage note (London is not used: the GOES-East
 * window there has imagery, probed 2026-12-05 with the handler's alpha test). Per G9 a thrown error skips
 * only on a classified RainViewer transport failure
 * (`isRainViewerTransportFailure`); anything else is rethrown. The handler
 * degrades a failed composite to text-only output with one `logger.warn`
 * carrying the fixed failure text, so a missing image block is a skip **only**
 * when a spy on that warn saw a text in `isCompositeTransportFailure`'s fixed
 * list (a 5xx or 429 from the tile host, or a named transport code). Any other
 * missing image — a 4xx such as a wrong matrix set, an oversize tile, an
 * over-cap encode, or no warn at all — fails the test
 * (plan-satellite-composite-impl codex-R3). A text-only degrade with a classified warn is
 * a skip with a note (`skipUnverified`), not a pass: the run reports it as skipped. Read the
 * result with `--reporter=verbose --silent=false` (G175) to see the notes.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance, type TestContext } from 'vitest';
import axios from 'axios';
import { PNG } from 'pngjs';
import { handleGetWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';
import { rainViewerService } from '../../src/services/rainviewer.js';
import { basemapService } from '../../src/services/basemap.js';
import { logger } from '../../src/utils/logger.js';
import { isRainViewerTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { RainViewerResponse, ImageryContentBlock } from '../../src/types/imagery.js';

// Private members reached by name through the class, so a rename fails the typecheck.
type RainViewerPrivate = { client: (typeof rainViewerService)['client'] };

/**
 * Dummy LocationStore/GeocodingService — never touched when latitude and
 * longitude are supplied directly, since `resolveLocationAsync`'s
 * coordinate branch short-circuits before either is used (mirrors the
 * `UNUSED` convention in tests/live/metar.test.ts and
 * tests/live/global-rivers.test.ts).
 */
const UNUSED = {} as never;

type TextBlock = Extract<ImageryContentBlock, { type: 'text' }>;
type ImageBlock = Extract<ImageryContentBlock, { type: 'image' }>;

/** Build a solid-color size×size RGBA PNG buffer — same generator shape used across the composite test suites. */
function makeSolidTileBuffer(size: number, rgba: [number, number, number, number]): Buffer {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

/** Opaque land/water base tile fill — the 256px children `assembleTiles` stitches for `BASE_LAYER`. */
const BASE_TILE = makeSolidTileBuffer(256, [40, 90, 180, 255]);
/** Semi-transparent features/outline tile fill — alpha must survive `assembleTiles` + `blendOnto` (see composite.ts). */
const FEATURES_TILE = makeSolidTileBuffer(256, [20, 20, 20, 120]);
/** Radar overlay tile fill — every covering tile of the centered window gets this fixture, regardless of its x/y address. */
const RADAR_TILE = makeSolidTileBuffer(512, [0, 200, 255, 160]);

/** A single-frame RainViewer feed timestamped a few minutes ago, so it is always the "latest observed frame" (see latestObservedFrame in the handler). */
function buildRainViewerFeed(): RainViewerResponse {
  const time = Math.floor(Date.now() / 1000) - 300; // 5 minutes ago
  return {
    version: '2.0',
    generated: time,
    host: 'https://tilecache.rainviewer.com',
    radar: {
      past: [{ time, path: '/v2/radar/1700000000' }]
    }
  };
}

/** Stub the RainViewer feed fetch on the real singleton's private axios client. */
function stubRainViewerFeed(): void {
  vi.spyOn((rainViewerService as unknown as RainViewerPrivate).client, 'get').mockResolvedValue({
    data: buildRainViewerFeed(),
    status: 200
  });
}

/**
 * Stub the GIBS tile fetches on the real `basemapService` singleton's
 * private axios client — routes each request to the base or features fixture
 * by layer name in the URL. `getBaseWindow` fetches a 2x2-3x3 grid per layer
 * depending on how the centered window straddles the tile grid, so this
 * responds to any tile address for a layer, not a fixed count. When
 * `failUrlSubstring` is given, any request whose URL contains it rejects
 * with an axios-shaped 400 `InvalidParameterValue` error (the real failure
 * mode documented in the plan's Findings for a wrong tile matrix set), so
 * `Promise.all` in `getBaseWindow` rejects and the whole composite degrades.
 */
function stubBasemapTiles(failUrlSubstring?: string): void {
  vi.spyOn((basemapService as unknown as { client: Client }).client, 'get').mockImplementation(async (...args: unknown[]) => {
    const url = args[0] as string;

    if (failUrlSubstring && url.includes(failUrlSubstring)) {
      const error = Object.assign(new Error('Request failed with status code 400'), {
        isAxiosError: true,
        response: { status: 400, data: 'InvalidParameterValue' }
      });
      throw error;
    }

    if (url.includes('OSM_Land_Water_Map')) {
      return { data: BASE_TILE, status: 200 };
    }
    if (url.includes('Reference_Features')) {
      return { data: FEATURES_TILE, status: 200 };
    }
    throw new Error(`Unexpected GIBS tile URL in test stub: ${url}`);
  });
}

/** Stub the radar overlay tile fetches — the handler's own bare `axios.get` calls in `fetchRadarTile`, one per covering tile of the centered window. */
function stubRadarTileFetch(): void {
  vi.spyOn(axios, 'get').mockResolvedValue({ data: RADAR_TILE, status: 200 });
}

// Miami — the plan's own live fixture (zoom-6 radar tile 6/17/27).
const MIAMI_LAT = 25.7617;
const MIAMI_LON = -80.1918;

// Seattle — deliberately a different zoom-6 tile (6/10/22) than Miami's, so
// this test's GIBS fetches can never be served from basemapService's own
// tile cache left over from the Miami test above.
const SEATTLE_LAT = 47.6062;
const SEATTLE_LON = -122.3321;

// Denver — a third, distinct zoom-6 tile, so the multi-tile straddle test
// below (which also composites successfully, unlike the Seattle failure
// test) never hits basemapService's singleton tile cache left over from the
// Miami success test.
const DENVER_LAT = 39.7392;
const DENVER_LON = -104.9903;

/** Private axios client, typed only as far as the spy needs (same shape as tests/unit/imagery-fetch-bounds.test.ts). */
type Client = { get: (...a: unknown[]) => Promise<unknown> };

describe('Composited weather imagery — mocked end-to-end (deterministic)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces a full [text, image] composite: real BasemapService + real handler, decodes to a 512×512 PNG', async () => {
    stubRainViewerFeed();
    stubBasemapTiles();
    stubRadarTileFetch();

    const result = await handleGetWeatherImagery(
      { latitude: MIAMI_LAT, longitude: MIAMI_LON, type: 'precipitation', composite: true },
      UNUSED as LocationStore,
      UNUSED as GeocodingService
    );

    expect(result.content).toHaveLength(2);
    expect(result.content[0].type).toBe('text');
    expect(result.content[1].type).toBe('image');

    const imageBlock = result.content[1] as ImageBlock;
    expect(imageBlock.mimeType).toBe('image/png');
    expect(typeof imageBlock.data).toBe('string');
    expect(imageBlock.data.length).toBeGreaterThan(0);

    const decoded = PNG.sync.read(Buffer.from(imageBlock.data, 'base64'));
    expect(decoded.width).toBe(512);
    expect(decoded.height).toBe(512);

    // Headline centering assertion: with a fully opaque radar tile fill
    // (alpha 160, blended over the base) the marker's near-black core still
    // reads clearly dead center of the composite — not wherever the point
    // happened to fall inside a tile.
    const centerPixel = (x: number, y: number): [number, number, number] => {
      const i = (y * decoded.width + x) * 4;
      return [decoded.data[i], decoded.data[i + 1], decoded.data[i + 2]];
    };
    const [cr, cg, cb] = centerPixel(256, 256);
    expect(cr).toBeLessThan(30);
    expect(cg).toBeLessThan(30);
    expect(cb).toBeLessThan(30);

    // The radar overlay is fetched as however many tiles cover the centered
    // window (1-4), not a single fetch of the exact frame URL.
    expect(vi.mocked(axios.get).mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(vi.mocked(axios.get).mock.calls.length).toBeLessThanOrEqual(4);
    for (const [url] of vi.mocked(axios.get).mock.calls) {
      expect(url as string).toMatch(/\/512\/\d+\/\d+\/\d+\//);
    }

    const text = (result.content[0] as TextBlock).text;
    expect(text).toContain('**Composited map attached:**');
    expect(text).toContain('© RainViewer');
    expect(text).toContain("NASA's Global Imagery Browse Services (GIBS)");
    expect(text).not.toContain('composite unavailable');
  });

  it('degrades to text-only with the "composite unavailable" note when one GIBS tile returns HTTP 400 InvalidParameterValue, without throwing', async () => {
    stubRainViewerFeed();
    stubBasemapTiles('OSM_Land_Water_Map'); // fail every base-layer child tile
    stubRadarTileFetch();

    const result = await handleGetWeatherImagery(
      { latitude: SEATTLE_LAT, longitude: SEATTLE_LON, type: 'precipitation', composite: true },
      UNUSED as LocationStore,
      UNUSED as GeocodingService
    );

    // The call itself never fails because compositing failed — it returns
    // the normal single-text-block output with a degradation note instead.
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe('text');

    const text = (result.content[0] as TextBlock).text;
    expect(text).toContain('# Weather Imagery');
    expect(text).toContain('Composite map unavailable for this request');
    expect(text).not.toContain('**Composited map attached:**');
  });

  // The full layer and matrix-set path, so the retired `Reference_Features_15m` (Level13) cannot match.
  const FEATURES_PATH = '/Reference_Features/default/GoogleMapsCompatible_Level9/';

  it('a centered window straddling the GIBS tile grid fetches a multi-tile 2x2-3x3 grid per layer, assembled and cropped correctly', async () => {
    stubRainViewerFeed();
    stubRadarTileFetch();

    const basemapCalls: string[] = [];
    vi.spyOn((basemapService as unknown as { client: Client }).client, 'get').mockImplementation(async (...args: unknown[]) => {
      const url = args[0] as string;
      basemapCalls.push(url);
      if (url.includes('OSM_Land_Water_Map')) return { data: BASE_TILE, status: 200 };
      if (url.includes(FEATURES_PATH)) return { data: FEATURES_TILE, status: 200 };
      throw new Error(`Unexpected GIBS tile URL in test stub: ${url}`);
    });

    const result = await handleGetWeatherImagery(
      { latitude: DENVER_LAT, longitude: DENVER_LON, type: 'precipitation', composite: true },
      UNUSED as LocationStore,
      UNUSED as GeocodingService
    );

    expect(result.content).toHaveLength(2);
    const imageBlock = result.content[1] as ImageBlock;
    const decoded = PNG.sync.read(Buffer.from(imageBlock.data, 'base64'));
    expect(decoded.width).toBe(512);
    expect(decoded.height).toBe(512);

    // Each layer is fetched as a 2x2-3x3 grid (4-9 tiles), not a fixed 4 —
    // the whole point of centering rather than tile-aligning.
    const baseTileFetches = basemapCalls.filter((u) => u.includes('OSM_Land_Water_Map'));
    const featuresTileFetches = basemapCalls.filter((u) => u.includes(FEATURES_PATH));
    expect(baseTileFetches.length).toBeGreaterThanOrEqual(4);
    expect(baseTileFetches.length).toBeLessThanOrEqual(9);
    expect(featuresTileFetches.length).toBe(baseTileFetches.length);
  });
});

/** The warn the handler logs, once, when a composite degrades to text-only output. */
const COMPOSITE_WARN = 'Composite imagery unavailable, returning URL-based output';

/** Every tile layer a composite fetches; a failure text names one of them. */
const GIBS_LAYERS = [
  'OSM_Land_Water_Map',
  'Reference_Features',
  'GOES-East_ABI_GeoColor',
  'GOES-West_ABI_GeoColor',
  'Himawari_AHI_Band13_Clean_Infrared',
] as const;

/** Transport codes the tile fetches report (axios timeouts and socket-level failures). */
const TRANSPORT_CODES = [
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
] as const;

/**
 * The fixed composite-failure texts a live composite may skip on, matched by
 * exact equality (G9): the tile host answered 5xx or 429, or the request never
 * got an answer. Built from `tileFailureText` (src/services/basemap.ts) and
 * `radarTileFailureText` (src/handlers/weatherImageryHandler.ts).
 */
const COMPOSITE_TRANSPORT_TEXTS: ReadonlySet<string> = new Set([
  ...GIBS_LAYERS.flatMap((layer) => [
    `GIBS basemap tile returned status 429 (${layer})`,
    // `tileFailureText` words any numeric status this way, including a 200 whose body is not the tile.
    `GIBS basemap tile returned status 200 (${layer})`,
    ...TRANSPORT_CODES.map((code) => `GIBS basemap tile fetch failed (${layer}): ${code}`),
  ]),
  'RainViewer radar tile returned status 429',
  ...TRANSPORT_CODES.map((code) => `RainViewer radar tile fetch failed: ${code}`),
]);
const GIBS_SERVER_ERROR = new RegExp(`^GIBS basemap tile returned status 5\\d\\d \\((${GIBS_LAYERS.join('|')})\\)$`);
const RAINVIEWER_TILE_SERVER_ERROR = /^RainViewer radar tile returned status 5\d\d$/;

function isCompositeTransportFailure(text: string): boolean {
  return (
    COMPOSITE_TRANSPORT_TEXTS.has(text) ||
    GIBS_SERVER_ERROR.test(text) ||
    RAINVIEWER_TILE_SERVER_ERROR.test(text)
  );
}

/** The failure texts of every composite-degraded warn the spy saw. */
function compositeFailureTexts(spy: MockInstance): string[] {
  return spy.mock.calls
    .filter(([message]) => message === COMPOSITE_WARN)
    .map(([, context]) => String((context as { error?: unknown } | undefined)?.error));
}

/**
 * A response with no image block: report the test skipped (with a note) only when the
 * handler warned with a classified transport text; otherwise fail red with what it saw.
 */
function skipOnClassifiedCompositeFailure(ctx: TestContext, label: string, spy: MockInstance, text: string | undefined): never {
  const failures = compositeFailureTexts(spy);
  if (failures.length > 0 && failures.every(isCompositeTransportFailure)) {
    skipUnverified(ctx, `${label}: composite transport failure (${failures.join('; ')})`);
  }
  throw new Error(
    `${label}: no image block, and the composite failure was not a classified transport failure. ` +
      `Composite warns: ${JSON.stringify(failures)}. Text tail: ${JSON.stringify(text?.slice(-300))}`
  );
}

describe('Composited weather imagery — live smoke test (tolerant of network flake)', () => {
  let warnSpy: MockInstance;

  beforeEach(() => {
    warnSpy = vi.spyOn(logger, 'warn');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('composites a real RainViewer frame over real GIBS tiles and decodes a 512×512 PNG', async (ctx) => {
    let result: Awaited<ReturnType<typeof handleGetWeatherImagery>> | undefined;

    try {
      result = await handleGetWeatherImagery(
        { latitude: MIAMI_LAT, longitude: MIAMI_LON, type: 'precipitation', composite: true },
        UNUSED as LocationStore,
        UNUSED as GeocodingService
      );
    } catch (error) {
      // Skip only on a classified RainViewer transport failure (G9); anything
      // else is rethrown, matching tests/live/global-rivers.test.ts.
      if (isRainViewerTransportFailure(error)) {
        skipUnverified(
          ctx,
          `RainViewer radar composite: transport failure (${error instanceof Error ? error.message : String(error)})`
        );
      }
      throw error;
    }

    const imageBlock = result.content.find((block) => block.type === 'image') as
      | ImageBlock
      | undefined;

    if (!imageBlock) {
      // The handler degrades to text-only on any composite failure. Skip (with a note)
      // only when its warn carried a classified transport text; anything else is red.
      skipOnClassifiedCompositeFailure(
        ctx,
        'radar composite smoke test',
        warnSpy,
        (result.content[0] as TextBlock | undefined)?.text
      );
    }

    // A real image block was returned — from here on, a structural problem
    // (wrong dimensions, an undecodable PNG) is a genuine bug, not flake, and
    // is allowed to fail the test.
    expect(imageBlock.mimeType).toBe('image/png');
    const decoded = PNG.sync.read(Buffer.from(imageBlock.data, 'base64'));
    expect(decoded.width).toBe(512);
    expect(decoded.height).toBe(512);

    console.log('\n=== Live composite smoke test: Miami ===');
    console.log(`base64 image bytes: ${imageBlock.data.length}`);
  });

  it.for([
    ['Kansas (GOES-East)', 39, -98, 'GOES-East'],
    ['Seattle (GOES-West)', 47.6062, -122.3321, 'GOES-West'],
  ] as const)('satellite composite at %s: a 512×512 PNG from the named satellite', async ([label, latitude, longitude, satellite], ctx) => {
    // Satellite output makes no RainViewer call, so nothing here is a classified
    // throw: any thrown error fails the test.
    const result = await handleGetWeatherImagery(
      { latitude, longitude, type: 'satellite', composite: true },
      UNUSED as LocationStore,
      UNUSED as GeocodingService
    );
    const text = (result.content[0] as TextBlock).text;
    const imageBlock = result.content.find((block) => block.type === 'image') as ImageBlock | undefined;

    if (!imageBlock) {
      skipOnClassifiedCompositeFailure(ctx, `satellite composite (${label})`, warnSpy, text);
    }

    // An image block means the coverage test found alpha > 0 data in the raw
    // GeoColor window around the marker; the output itself is opaque.
    expect(result.content).toHaveLength(2);
    expect(imageBlock.mimeType).toBe('image/png');
    const decoded = PNG.sync.read(Buffer.from(imageBlock.data, 'base64'));
    expect(decoded.width).toBe(512);
    expect(decoded.height).toBe(512);
    expect(decoded.data[(256 * 512 + 256) * 4 + 3]).toBe(255);
    expect(text).toContain(
      `**Composited map attached:** latest available ${satellite} GeoColor scan at zoom 5,`
    );
    expect(warnSpy.mock.calls.filter(([m]) => m === COMPOSITE_WARN)).toHaveLength(0);

    const bytes = Buffer.from(imageBlock.data, 'base64').length;
    console.log(`\n=== Live satellite composite: ${label} === encoded PNG bytes: ${bytes}`);
  });

  it('satellite composite at Tokyo (Himawari-9): a 512×512 PNG with the Himawari attachment block', async (ctx) => {
    const result = await handleGetWeatherImagery(
      { latitude: 35.7, longitude: 139.7, type: 'satellite', composite: true },
      UNUSED as LocationStore,
      UNUSED as GeocodingService
    );
    const text = (result.content[0] as TextBlock).text;
    const imageBlock = result.content.find((block) => block.type === 'image') as ImageBlock | undefined;

    if (!imageBlock) {
      skipOnClassifiedCompositeFailure(ctx, 'satellite composite (Tokyo)', warnSpy, text);
    }

    expect(result.content).toHaveLength(2);
    expect(imageBlock.mimeType).toBe('image/png');
    const decoded = PNG.sync.read(Buffer.from(imageBlock.data, 'base64'));
    expect(decoded.width).toBe(512);
    expect(decoded.height).toBe(512);
    expect(decoded.data[(256 * 512 + 256) * 4 + 3]).toBe(255);
    expect(text).toContain(
      '**Composited map attached:** latest available Himawari-9 clean infrared (Band 13) scan at zoom 5,'
    );
    expect(text).toContain('Himawari-9 (Japan Meteorological Agency) via NASA GIBS');
    expect(text).toContain('it is not true colour');
    expect(text).not.toContain('GeoColor scan');
    expect(warnSpy.mock.calls.filter(([m]) => m === COMPOSITE_WARN)).toHaveLength(0);

    const bytes = Buffer.from(imageBlock.data, 'base64').length;
    console.log(`\n=== Live satellite composite: Tokyo (Himawari-9) === encoded PNG bytes: ${bytes}`);
  });

  it('satellite composite at Cape Town (off every disk): the no-coverage note and no image', async (ctx) => {
    const result = await handleGetWeatherImagery(
      { latitude: -33.9249, longitude: 18.4241, type: 'satellite', composite: true },
      UNUSED as LocationStore,
      UNUSED as GeocodingService
    );
    const text = (result.content[0] as TextBlock).text;

    expect(result.content.find((block) => block.type === 'image')).toBeUndefined();

    if (!text.endsWith(
      '\n*No geostationary satellite coverage at this location; the composite needs a point in the Americas, the eastern Pacific, East Asia, Australia or the western Pacific.*\n'
    )) {
      skipOnClassifiedCompositeFailure(ctx, 'satellite composite (Cape Town)', warnSpy, text);
    }

    expect(result.content).toHaveLength(1);
    expect(warnSpy.mock.calls.filter(([m]) => m === COMPOSITE_WARN)).toHaveLength(0);
    console.log('\n=== Live satellite composite: Cape Town === no-coverage note');
  });
});
