/**
 * The radar base map keeps the base layer when the outline layer
 * (Reference_Features_15m) fails upstream: a 5xx, a timeout or a connection
 * failure drops the whole overlay, and the result is tagged `outlinesDropped`.
 * Any other failure still rejects. Literal statuses and codes throughout (G160).
 *
 * Real axios, no module mock; the service's client `get` is spied (the seam
 * fetchTile calls, G70). Each row gets a fresh BasemapService.
 */
import { describe, it, expect, vi, afterEach, type MockInstance } from 'vitest';
import { PNG } from 'pngjs';
import { BasemapService } from '../../src/services/basemap.js';
import { logger } from '../../src/utils/logger.js';

type Client = { get: (...a: unknown[]) => Promise<unknown> };

function solidTile(rgba: [number, number, number, number]): Buffer {
  const png = new PNG({ width: 256, height: 256 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

const BLUE: [number, number, number, number] = [40, 90, 180, 255];
const GREEN: [number, number, number, number] = [0, 200, 0, 255];
const BASE_TILE = solidTile(BLUE);
const GREEN_TILE = solidTile(GREEN);
const BASE = 'OSM_Land_Water_Map';
const FEATURES = 'Reference_Features_15m';

// Window gx0=8704, gy0=13824, size 512 at z=6 -> a 2x2 grid of tile-zoom-7 tiles.
// Tile URLs end /{y}/{x}.png. TL = 54/34, TR = 54/35, BR = 55/35.
const TL = '/54/34.png';
const TR = '/54/35.png';
const BR = '/55/35.png';

function pixel(png: PNG, x: number, y: number): number[] {
  const i = (y * png.width + x) * 4;
  return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
}

type Responder = (url: string) => unknown | Promise<unknown>;

/** Base tiles are blue; features tiles are green unless `responder` says otherwise (it returns undefined to fall through). */
function makeService(responder: Responder = () => undefined): { svc: BasemapService; get: ReturnType<typeof vi.fn> } {
  const svc = new BasemapService();
  const get = vi.fn(async (...args: unknown[]) => {
    const url = args[0] as string;
    const custom = await responder(url);
    if (custom instanceof Error || (custom !== null && typeof custom === 'object' && 'fail' in (custom as object))) {
      throw (custom as { fail?: unknown }).fail ?? custom;
    }
    if (custom !== undefined) return custom;
    return { data: url.includes(FEATURES) ? GREEN_TILE : BASE_TILE, status: 200 };
  });
  vi.spyOn((svc as unknown as { client: Client }).client, 'get').mockImplementation(get);
  return { svc, get };
}

const fail = (reason: unknown): { fail: unknown } => ({ fail: reason });
const featuresAt = (suffix: string, url: string): boolean => url.includes(FEATURES) && url.endsWith(suffix);
const statusErr = (status: number) => ({
  message: `Request failed with status code ${status}`,
  response: { status }
});

const run = (svc: BasemapService) => svc.getBaseWindow(6, 8704, 13824, 512);

let warn: MockInstance<typeof logger.warn>;
function spyWarn(): void {
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('upstream outline failures drop the whole overlay', () => {
  it.each([500, 502, 503, 599])('a features tile answering %i resolves, dropped, base visible everywhere', async (status) => {
    spyWarn();
    const { svc } = makeService((url) => (featuresAt(TL, url) ? fail(statusErr(status)) : undefined));
    const result = await run(svc);

    expect(result.width).toBe(512);
    expect(result.height).toBe(512);
    expect(result.outlinesDropped).toBe(true);
    // Failed tile's quadrant, and a successful (green) features tile's quadrant: both base blue.
    expect(pixel(result, 10, 10)).toEqual(BLUE);
    expect(pixel(result, 400, 10)).toEqual(BLUE);
    expect(pixel(result, 10, 400)).toEqual(BLUE);
    expect(pixel(result, 400, 400)).toEqual(BLUE);
  });

  it.each(['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND'])('a features tile failing %s with no response resolves, dropped', async (code) => {
    spyWarn();
    const { svc } = makeService((url) => (featuresAt(TR, url) ? fail({ code, message: 'x' }) : undefined));
    const result = await run(svc);
    expect(result.outlinesDropped).toBe(true);
    expect(pixel(result, 10, 10)).toEqual(BLUE);
  });
});

describe('every other outline failure rejects', () => {
  const fixed = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

  it.each([
    [499, statusErr(499), `GIBS basemap tile returned status 499 (${FEATURES})`],
    [600, statusErr(600), `GIBS basemap tile returned status 600 (${FEATURES})`],
    [403, statusErr(403), `GIBS basemap tile returned status 403 (${FEATURES})`],
    [302, { message: 'x', response: { status: 302 } }, `GIBS basemap tile returned status 302 (${FEATURES})`],
    ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 262145 exceeded' }, `GIBS basemap tile too large (${FEATURES})`],
    ['ERR_CANCELED', { code: 'ERR_CANCELED', message: 'canceled' }, `GIBS basemap tile fetch failed (${FEATURES}): ERR_CANCELED`],
    ['code-less', new Error('boom'), `GIBS basemap tile fetch failed (${FEATURES})`]
  ])('%s rejects with the fixed text and no drop warn', async (_name, failure, message) => {
    spyWarn();
    const { svc } = makeService((url) => (featuresAt(TL, url) ? fail(failure) : undefined));
    await expect(run(svc)).rejects.toThrow(fixed(message));
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('mixed failures', () => {
  it.each([
    ['400 first, then 503', true],
    ['503 first, then 400', false]
  ])('a 503 beside a 400 rejects with the 400 text (%s)', async (_name, fourHundredFirst) => {
    spyWarn();
    // Deferred answers so the settle order is controlled, whatever the address order.
    let rejectTl!: (e: unknown) => void;
    let rejectTr!: (e: unknown) => void;
    const tl = new Promise<never>((_, rej) => { rejectTl = rej; });
    const tr = new Promise<never>((_, rej) => { rejectTr = rej; });
    const { svc, get } = makeService((url) => {
      if (featuresAt(TL, url)) return tl;
      if (featuresAt(TR, url)) return tr;
      return undefined;
    });
    const pending = run(svc).then(() => new Error('resolved'), (e: unknown) => e as Error);
    await vi.waitFor(() => {
      expect(get.mock.calls.filter((c) => String(c[0]).includes(FEATURES)).length).toBe(4);
    });
    // TL (address order first) carries the 503; TR the 400.
    if (fourHundredFirst) {
      rejectTr(statusErr(400));
      await Promise.resolve();
      rejectTl(statusErr(503));
    } else {
      rejectTl(statusErr(503));
      await Promise.resolve();
      rejectTr(statusErr(400));
    }
    const error = await pending;
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(`GIBS basemap tile returned status 400 (${FEATURES})`);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a 503 plus a 400 where the 400 sits earlier in address order also rejects with the 400 text', async () => {
    spyWarn();
    const { svc } = makeService((url) => {
      if (featuresAt(TL, url)) return fail(statusErr(400));
      if (featuresAt(BR, url)) return fail(statusErr(503));
      return undefined;
    });
    await expect(run(svc)).rejects.toThrow(`GIBS basemap tile returned status 400 (${FEATURES})`);
  });
});

describe('the full and 404 paths carry no flag', () => {
  it('all tiles 200: no outlinesDropped key, outlines drawn, no warn', async () => {
    spyWarn();
    const { svc } = makeService();
    const result = await run(svc);
    expect('outlinesDropped' in result).toBe(false);
    expect(pixel(result, 10, 10)).toEqual(GREEN);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a features 404 renders a blank tile: no outlinesDropped key, no warn', async () => {
    spyWarn();
    const { svc } = makeService((url) => (featuresAt(TL, url) ? fail({ ...statusErr(404), isAxiosError: true }) : undefined));
    const result = await run(svc);
    expect('outlinesDropped' in result).toBe(false);
    expect(pixel(result, 10, 10)).toEqual(BLUE);
    expect(pixel(result, 400, 10)).toEqual(GREEN);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the drop warning', () => {
  const urlish = [/https:\/\//, /gibs\.earthdata/, /\d+\/\d+\/\d+/];

  it('warns exactly once with a status when all four features tiles answer 503', async () => {
    spyWarn();
    const { svc } = makeService((url) => (url.includes(FEATURES) ? fail(statusErr(503)) : undefined));
    const result = await run(svc);
    expect(result.outlinesDropped).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ service: 'GIBS', layer: FEATURES, status: 503 });
    const dump = JSON.stringify(warn.mock.calls[0]);
    for (const re of urlish) expect(dump).not.toMatch(re);
  });

  it('warns with a code and no status key on a timeout', async () => {
    spyWarn();
    const { svc } = makeService((url) => (featuresAt(TL, url) ? fail({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' }) : undefined));
    await run(svc);
    expect(warn).toHaveBeenCalledTimes(1);
    const fields = warn.mock.calls[0][1];
    expect(fields).toEqual({ service: 'GIBS', layer: FEATURES, code: 'ECONNABORTED' });
    expect(fields !== undefined && 'status' in fields).toBe(false);
  });

  it('a body that breaks after HTTP 200 headers drops the outlines as a transport failure', async () => {
    spyWarn();
    const { svc } = makeService((url) =>
      featuresAt(TL, url) ? fail({ code: 'ERR_BAD_RESPONSE', message: 'stream has been aborted', response: { status: 200 } }) : undefined
    );
    const result = await run(svc);
    expect(result.outlinesDropped).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ service: 'GIBS', layer: FEATURES, code: 'ERR_BODY_ABORTED' });
    const dump = JSON.stringify(warn.mock.calls[0]);
    for (const re of urlish) expect(dump).not.toMatch(re);
  });
});

describe('caching', () => {
  it('does not cache a failed outline tile; siblings are served from the tile cache', async () => {
    spyWarn();
    let tlCalls = 0;
    const { svc, get } = makeService((url) => {
      if (featuresAt(TL, url)) {
        tlCalls += 1;
        return fail(statusErr(503));
      }
      return undefined;
    });
    await run(svc);
    const afterFirst = get.mock.calls.length;
    expect(afterFirst).toBe(8);
    await run(svc);
    expect(tlCalls).toBe(2);
    expect(get.mock.calls.length).toBe(afterFirst + 1);
  });
});

describe('the base layer stays required', () => {
  it('base 503 with healthy features rejects naming the base layer', async () => {
    spyWarn();
    const { svc } = makeService((url) => (url.includes(BASE) && url.endsWith(TL) ? fail(statusErr(503)) : undefined));
    await expect(run(svc)).rejects.toThrow(`GIBS basemap tile returned status 503 (${BASE})`);
    expect(warn).not.toHaveBeenCalled();
  });

  it('base 503 plus outline 503 rejects naming the base layer, with no drop warn (R4)', async () => {
    spyWarn();
    const { svc } = makeService((url) => {
      if (url.includes(BASE) && url.endsWith(TL)) return fail(statusErr(503));
      if (featuresAt(TR, url)) return fail(statusErr(503));
      return undefined;
    });
    await expect(run(svc)).rejects.toThrow(`GIBS basemap tile returned status 503 (${BASE})`);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('a corrupt fulfilled outline tile still rejects (R1)', () => {
  it('a 503 plus a valid-IHDR truncated tile rejects at decode, with no drop warn', async () => {
    spyWarn();
    const { svc } = makeService((url) => {
      if (featuresAt(TL, url)) return fail(statusErr(503));
      if (featuresAt(TR, url)) return { data: GREEN_TILE.subarray(0, 33), status: 200 };
      return undefined;
    });
    await expect(run(svc)).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });
});
