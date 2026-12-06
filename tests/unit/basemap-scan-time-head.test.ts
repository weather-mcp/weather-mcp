/**
 * Unit tests for BasemapService.getScanTime (src/services/basemap.ts): one HEAD on a
 * satellite frame's tile URL, never rejecting, one log line per failure with no URL.
 * `head` is stubbed on the service's own client (G70).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { BasemapService, GIBS_SCAN_TIME_TIMEOUT_MS } from '../../src/services/basemap.js';
import { logger } from '../../src/utils/logger.js';

const URL_OK =
  'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_GeoColor/default/GoogleMapsCompatible_Level7/5/12/7.png';

let service: BasemapService;
let head: MockInstance;
let warn: MockInstance<typeof logger.warn>;
let info: MockInstance<typeof logger.info>;

beforeEach(() => {
  service = new BasemapService();
  const client = (service as unknown as { client: { head: (...a: unknown[]) => unknown } }).client;
  head = vi.fn();
  client.head = head as unknown as (...a: unknown[]) => unknown;
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function recent(): string {
  return new Date(Date.now() - 10 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

describe('BasemapService.getScanTime', () => {
  it('returns the header time with one HEAD and the 5 s cap', async () => {
    const iso = recent();
    head.mockResolvedValue({ headers: { 'layer-time-actual': iso } });
    const t = await service.getScanTime(URL_OK);
    expect(t).toBeInstanceOf(Date);
    expect(t?.getTime()).toBe(Date.parse(iso));
    expect(head).toHaveBeenCalledTimes(1);
    expect(head).toHaveBeenCalledWith(URL_OK, { timeout: 5000 });
    expect(GIBS_SCAN_TIME_TIMEOUT_MS).toBe(5000);
  });

  it.each([
    ['absent header', { headers: {} }],
    ['no headers object', {}],
    ['empty header', { headers: { 'layer-time-actual': '' } }],
  ])('%s gives null with no warn and no info', async (_n, response) => {
    head.mockResolvedValue(response);
    expect(await service.getScanTime(URL_OK)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('future time gives null with one info and no warn', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    head.mockResolvedValue({ headers: { 'layer-time-actual': future } });
    expect(await service.getScanTime(URL_OK)).toBeNull();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith('GIBS scan time unreadable', { service: 'GIBS' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('an unreadable header gives null with one info and no warn', async () => {
    head.mockResolvedValue({ headers: { 'layer-time-actual': 'not a time' } });
    expect(await service.getScanTime(URL_OK)).toBeNull();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith('GIBS scan time unreadable', { service: 'GIBS' });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['503', { isAxiosError: true, message: 'x', response: { status: 503 } }, { service: 'GIBS', status: 503 }],
    ['302', { isAxiosError: true, message: 'x', response: { status: 302 } }, { service: 'GIBS', status: 302 }],
    ['ECONNABORTED', { isAxiosError: true, code: 'ECONNABORTED', message: 'x' }, { service: 'GIBS', code: 'ECONNABORTED' }],
    ['ECONNREFUSED', { isAxiosError: true, code: 'ECONNREFUSED', message: 'x' }, { service: 'GIBS', code: 'ECONNREFUSED' }],
    ['lowercase code', { isAxiosError: true, code: 'econnaborted', message: 'x' }, { service: 'GIBS' }],
    ['URL-bearing code', { isAxiosError: true, code: 'https://gibs.earthdata.nasa.gov/5/12/7.png', message: 'x' }, { service: 'GIBS' }],
    ['NaN status', { isAxiosError: true, message: 'x', response: { status: Number.NaN } }, { service: 'GIBS' }],
    ['TypeError', new TypeError('boom https://gibs.earthdata.nasa.gov/5/12/7.png'), { service: 'GIBS' }],
  ])('%s gives null, one warn, no retry, no URL', async (_n, err, fields) => {
    head.mockRejectedValue(err);
    expect(await service.getScanTime(URL_OK)).toBeNull();
    expect(head).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('GIBS scan time unavailable', fields);
    const text = JSON.stringify(warn.mock.calls);
    expect(text).not.toMatch(/https:\/\//);
    expect(text).not.toMatch(/gibs\.earthdata/);
    expect(text).not.toMatch(/\d+\/\d+\/\d+/);
  });

  it('a non-GIBS URL gives null with no request', async () => {
    expect(await service.getScanTime('https://example.com/wmts/epsg3857/best/x.png')).toBeNull();
    expect(head).not.toHaveBeenCalled();
  });
});
