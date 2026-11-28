/**
 * GIBS base-tile failures carry fixed error text: the layer name (a constant)
 * and, at most, a constant-shaped axios code. The tile address, the URL and
 * the caught message never reach the thrown Error.
 *
 * Real axios, no module mock; the service's client `get` is spied, so no
 * socket is opened. Each row gets a fresh BasemapService (fresh tile cache).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { PNG } from 'pngjs';
import { BasemapService } from '../../src/services/basemap.js';

type Client = { get: (...a: unknown[]) => Promise<unknown>; defaults: Record<string, unknown> };

function solidTile(size: number, rgba: [number, number, number, number]): Buffer {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return PNG.sync.write(png);
}

const VALID_TILE = solidTile(256, [40, 90, 180, 255]);
const BASE = 'OSM_Land_Water_Map';
const FEATURES = 'Reference_Features_15m';

const FORBIDDEN: Array<string | RegExp> = [
  'maxContentLength',
  'Request failed',
  'timeout of',
  'zqloc7731',
  'https://',
  'gibs',
  /\d+\/\d+\/\d+/
];

/** Reject with `failure` for URLs naming `failing`; answer a valid tile otherwise. */
async function capture(failing: string, failure: unknown): Promise<Error> {
  const svc = new BasemapService();
  vi.spyOn((svc as unknown as { client: Client }).client, 'get').mockImplementation(
    async (...args: unknown[]) => {
      const url = args[0] as string;
      if (url.includes(failing)) throw failure;
      return { data: VALID_TILE, status: 200 };
    }
  );
  try {
    await svc.getBaseWindow(6, 0, 0, 512);
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected getBaseWindow to reject');
}

function expectFixed(error: Error, message: string): void {
  expect(error.constructor.name).toBe('Error');
  expect(error.message).toBe(message);
  for (const f of FORBIDDEN) {
    if (typeof f === 'string') expect(error.message).not.toContain(f);
    else expect(error.message).not.toMatch(f);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BasemapService tile failure text', () => {
  it('maps an oversize answer to the too-large text', async () => {
    const err = await capture(BASE, {
      code: 'ERR_BAD_RESPONSE',
      message: 'maxContentLength size of 262145 exceeded'
    });
    expectFixed(err, `GIBS basemap tile too large (${BASE})`);
  });

  it('keeps a 5xx with ERR_BAD_RESPONSE as a status, not too large', async () => {
    const err = await capture(BASE, {
      code: 'ERR_BAD_RESPONSE',
      message: 'Request failed with status code 503',
      response: { status: 503 }
    });
    expectFixed(err, `GIBS basemap tile returned status 503 (${BASE})`);
  });

  it('needs the ERR_BAD_RESPONSE code as well as the maxContentLength text', async () => {
    const err = await capture(BASE, { message: 'maxContentLength size of 262145 exceeded' });
    expectFixed(err, `GIBS basemap tile fetch failed (${BASE})`);
  });

  it.each([301, 302, 307, 308])('maps a %i to the status text', async (status) => {
    const err = await capture(BASE, {
      message: 'Request failed',
      response: { status, headers: { location: 'https://zqloc7731.example/x' } }
    });
    expectFixed(err, `GIBS basemap tile returned status ${status} (${BASE})`);
  });

  it('decides a 3xx without reading response.data or response.headers', async () => {
    let reads = 0;
    const response = {
      status: 302,
      get data(): unknown {
        reads += 1;
        return 'zqloc7731';
      },
      get headers(): unknown {
        reads += 1;
        return { location: 'https://zqloc7731.example/x' };
      }
    };
    const err = await capture(BASE, { message: 'x', response });
    expectFixed(err, `GIBS basemap tile returned status 302 (${BASE})`);
    expect(reads).toBe(0);
  });

  it('appends a constant-shaped code when there is no response', async () => {
    const err = await capture(BASE, {
      code: 'ECONNABORTED',
      message: 'timeout of 30000ms exceeded'
    });
    expectFixed(err, `GIBS basemap tile fetch failed (${BASE}): ECONNABORTED`);
  });

  it('drops a code that is not a constant', async () => {
    const err = await capture(BASE, { code: 'zq lower 7731 text', message: 'x' });
    expectFixed(err, `GIBS basemap tile fetch failed (${BASE})`);
  });

  it('names the features layer when it is the one that fails', async () => {
    const err = await capture(FEATURES, {
      code: 'ERR_BAD_RESPONSE',
      message: 'Request failed with status code 503',
      response: { status: 503 }
    });
    expectFixed(err, `GIBS basemap tile returned status 503 (${FEATURES})`);
  });

  it('keeps a plain Error as a plain Error with fixed text', async () => {
    const err = await capture(BASE, new Error('boom zqloc7731'));
    expectFixed(err, `GIBS basemap tile fetch failed (${BASE})`);
  });
});
