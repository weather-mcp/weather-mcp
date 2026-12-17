/**
 * NIFC feed envelope: a 200 whose body is not a fire-perimeter feature list is an
 * error, never an empty list, and is never cached (G4).
 *
 * The stub sits on the instance `client.get`, the seam the service really calls
 * (G70). A fresh service per test, so the cache cannot serve a hit.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NIFCService } from '../../src/services/nifc.js';
import { logger } from '../../src/utils/logger.js';
import { CacheConfig } from '../../src/config/cache.js';
import { readFileSync } from 'node:fs';

const MESSAGE = 'NIFC service returned an unexpected response.';

const BAD_BODIES: Array<[string, unknown]> = [
  ['ArcGIS error (live shape)', { error: { code: 400, message: 'Cannot perform query. Invalid query parameters.', details: [] } }],
  ['empty object', {}],
  ['JSON null', null],
  ['empty string', ''],
  ['HTML string', '<html>Maintenance</html>'],
  ['bare array', []],
  ['features null', { features: null }],
  ['features object', { features: {} }],
  ['features string', { features: 'x' }],
  ['null element', { features: [null] }],
  ['string element', { features: ['x'] }],
  ['one good, one bad element', { features: [{ attributes: {} }, null] }],
  ['list plus error', { features: [], error: { code: 500 } }],
];

function stubGet(service: NIFCService, body: unknown) {
  return vi
    .spyOn((service as unknown as { client: { get: (...a: unknown[]) => unknown } }).client, 'get')
    .mockResolvedValue({ data: body, status: 200 });
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;
let debug: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  info = vi.spyOn(logger, 'info').mockImplementation(() => {});
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  error = vi.spyOn(logger, 'error').mockImplementation(() => {});
  debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NIFC feed envelope', () => {
  it.each(BAD_BODIES)('%s → refused, logged without the body, never cached', async (_label, body) => {
    const service = new NIFCService();
    const get = stubGet(service, body);

    await expect(service.queryFirePerimeters(-117, 43, -116, 44)).rejects.toThrow(
      new RegExp(`^${MESSAGE.replace(/\./g, '\\.')}$`)
    );
    expect(get).toHaveBeenCalledTimes(1);

    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const meta = warn.mock.calls[0].find(
      (a: unknown) => typeof a === 'object' && a !== null
    ) as Record<string, unknown> | undefined;
    expect(meta).toMatchObject({ securityEvent: true, status: 200 });

    for (const spy of [info, warn, error, debug]) {
      for (const call of spy.mock.calls) {
        const text = JSON.stringify(call);
        expect(text).not.toContain('Invalid query parameters');
        expect(text).not.toContain('Maintenance');
      }
    }

    // Not cached: the next good answer is fetched, not the refusal replayed.
    get.mockResolvedValue({ data: { features: [] }, status: 200 });
    await expect(service.queryFirePerimeters(-117, 43, -116, 44)).resolves.toEqual({ features: [] });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('{ features: [] } resolves and the second call is a cache hit', async () => {
    const service = new NIFCService();
    const get = stubGet(service, { features: [] });
    await expect(service.queryFirePerimeters(-117, 43, -116, 44)).resolves.toEqual({ features: [] });
    await expect(service.queryFirePerimeters(-117, 43, -116, 44)).resolves.toEqual({ features: [] });
    expect(get).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('the live empty shape resolves', async () => {
    const service = new NIFCService();
    const body = { objectIdFieldName: 'OBJECTID', features: [] };
    stubGet(service, body);
    await expect(service.queryFirePerimeters(-117, 43, -116, 44)).resolves.toEqual(body);
  });

  it('one feature with attributes resolves with that feature', async () => {
    const service = new NIFCService();
    const feature = { attributes: { IncidentName: 'Test Fire' } };
    stubGet(service, { features: [feature] });
    const result = await service.queryFirePerimeters(-117, 43, -116, 44);
    expect(result.features).toEqual([feature]);
  });
});

describe('NIFC outline request URL', () => {
  it('is pinned as a full literal', async () => {
    const service = new NIFCService();
    const get = stubGet(service, { features: [] });
    await service.queryFirePerimeters(-117, 43, -116, 44);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0][0]).toBe(
      'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query'
      + '?f=json&geometry=-117%2C43%2C-116%2C44&geometryType=esriGeometryEnvelope&spatialRel=esriSpatialRelIntersects'
      + '&outFields=*&returnGeometry=true&returnCentroid=false&returnExceededLimitFeatures=false'
      + '&maxAllowableOffset=0.0001&where=1%3D1'
    );
  });
});

describe('NIFC incident-location layer', () => {
  const BOX: [number, number, number, number] = [-117, 43, -116, 44];

  it.each(BAD_BODIES)('%s → refused, logged without the body, never cached', async (_label, body) => {
    const service = new NIFCService();
    const get = stubGet(service, body);

    await expect(service.queryIncidentLocations(...BOX)).rejects.toThrow(
      new RegExp(`^${MESSAGE.replace(/\./g, '\\.')}$`)
    );
    expect(get).toHaveBeenCalledTimes(1);

    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const meta = warn.mock.calls[0].find(
      (a: unknown) => typeof a === 'object' && a !== null
    ) as Record<string, unknown> | undefined;
    expect(meta).toMatchObject({ securityEvent: true, status: 200, layer: 'incidents' });

    for (const spy of [info, warn, error, debug]) {
      for (const call of spy.mock.calls) {
        const text = JSON.stringify(call);
        expect(text).not.toContain('Invalid query parameters');
        expect(text).not.toContain('Maintenance');
      }
    }

    get.mockResolvedValue({ data: { features: [] }, status: 200 });
    await expect(service.queryIncidentLocations(...BOX)).resolves.toEqual({ features: [] });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('an empty list resolves and is cached', async () => {
    const service = new NIFCService();
    const get = stubGet(service, { features: [] });
    await expect(service.queryIncidentLocations(...BOX)).resolves.toEqual({ features: [] });
    await expect(service.queryIncidentLocations(...BOX)).resolves.toEqual({ features: [] });
    expect(get).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('the two methods on one box make two requests and never share an entry', async () => {
    const service = new NIFCService();
    const get = stubGet(service, { features: [] });
    await service.queryFirePerimeters(...BOX);
    await service.queryIncidentLocations(...BOX);
    expect(get).toHaveBeenCalledTimes(2);
    await service.queryFirePerimeters(...BOX);
    await service.queryIncidentLocations(...BOX);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('with the cache disabled, two calls make two requests', async () => {
    const saved = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = false;
    try {
      const service = new NIFCService();
      const get = stubGet(service, { features: [] });
      await service.queryIncidentLocations(...BOX);
      await service.queryIncidentLocations(...BOX);
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = saved;
    }
  });

  it('requests the point layer with the category clause, WGS84 and named fields only', async () => {
    const service = new NIFCService();
    const get = stubGet(service, { features: [] });
    await service.queryIncidentLocations(...BOX);
    const url = new URL(String(get.mock.calls[0][0]));
    expect(url.origin + url.pathname).toBe(
      'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Incident_Locations_Current/FeatureServer/0/query'
    );
    expect(url.searchParams.get('where')).toBe("IncidentTypeCategory IS NULL OR IncidentTypeCategory <> 'RX'");
    expect(url.searchParams.get('outSR')).toBe('4326');
    expect(url.searchParams.get('returnGeometry')).toBe('true');
    expect(url.searchParams.get('geometry')).toBe('-117,43,-116,44');
    expect(url.searchParams.get('outFields')).toBe(
      'IrwinID,IncidentName,IncidentTypeCategory,IncidentSize,PercentContained,FireDiscoveryDateTime,InitialLatitude,InitialLongitude'
    );
    expect(String(get.mock.calls[0][0])).not.toContain('outFields=*');
  });

  it('refuses a bad box before any request', async () => {
    const service = new NIFCService();
    const get = stubGet(service, { features: [] });
    await expect(service.queryIncidentLocations(-116, 43, -117, 44)).rejects.toThrow(/west longitude/);
    await expect(service.queryIncidentLocations(-117, 44, -116, 43)).rejects.toThrow(/south latitude/);
    expect(get).not.toHaveBeenCalled();
  });

  it('returns a captured live body unchanged, nulls included', async () => {
    const raw = readFileSync(new URL('../fixtures/nifc-incident-locations-humboldt.json', import.meta.url), 'utf8');
    const body = JSON.parse(raw) as { features: Array<{ attributes: Record<string, unknown>; geometry: { x: number; y: number } }> };
    const service = new NIFCService();
    stubGet(service, body);
    const result = await service.queryIncidentLocations(-124, 41, -123.5, 41.2);
    expect(result.features).toHaveLength(3);
    expect(result.features.some(f => f.attributes?.IncidentSize == null)).toBe(true);
    expect(result.features.some(f => f.attributes?.InitialLatitude == null)).toBe(true);
    expect(result.features[0].geometry?.x).toBeCloseTo(-123.6887, 3);
  });
});
