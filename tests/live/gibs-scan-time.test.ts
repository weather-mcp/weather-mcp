/**
 * Live: the NASA GIBS scan time (`layer-time-actual`) on the satellite answers.
 *
 * *** THIS FILE MAKES LIVE NETWORK CALLS to NASA GIBS. Run it with
 * `--reporter=verbose --silent=false` (G175), or a skip reads as a pass. ***
 *
 * Block 1 calls the production `basemapService.getScanTime` (one HEAD) on the
 * frame URL `gibsService.getSatelliteImagery` builds for a GOES-East, a
 * GOES-West and a Himawari-9 point. A `null` skips only when the exact
 * `GIBS scan time unavailable` warn carries HTTP 429 or 5xx, or carries no
 * status and a timeout or connection code (G9's direct-axios vocabulary).
 * A missing or unreadable header, any other status or code, and any
 * unexpected error fail the test (plan-satellite-scan-time-impl rev 1, codex-R2).
 *
 * Block 2 (codex-R4) runs one fresh satellite composite through the handler
 * with caching off, behind a call-through spy on the basemap client's `get`
 * and `head`. It records the `layer-time-actual` header of every
 * satellite-layer tile GET (outline GETs excluded) and checks the credit
 * sentence against the summary rule: one time when all agree, the earliest
 * and latest when they differ, the stated "did not report" sentence when any
 * header is unusable. The single-frame `**Scan time:**` line is checked
 * against the HEAD it came from. Observations are printed with console.log.
 */

import { describe, it, expect, vi, afterEach, type MockInstance } from 'vitest';
import { basemapService } from '../../src/services/basemap.js';
import { gibsService } from '../../src/services/gibs.js';
import { handleGetWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import {
  GIBS_SCAN_TIME_HEADER,
  compositeScanTimeSentence,
  parseLayerTimeActual,
  summarizeScanTimes,
} from '../../src/utils/gibsScanTime.js';
import { isDirectAxiosTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ImageryContentBlock } from '../../src/types/imagery.js';

type BasemapPrivate = { client: (typeof basemapService)['client'] };
type TextBlock = Extract<ImageryContentBlock, { type: 'text' }>;

const UNUSED = {} as never;
const SCAN_TIME_WARN = 'GIBS scan time unavailable';
const COMPOSITE_WARN = 'Composite imagery unavailable, returning URL-based output';
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;

/** Timeout codes and connection-failure codes: the vocabulary of `isDirectAxiosTransportFailure` (G9). */
const TRANSPORT_CODES: ReadonlySet<string> = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ERR_CANCELED',
  'ENOTFOUND',
  'ECONNREFUSED',
  'ECONNRESET',
  'EAI_AGAIN',
  'EPIPE',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);

const ROWS = [
  ['GOES-East (Kansas)', 39, -98, 'GOES-East_ABI_GeoColor'],
  ['GOES-West (Honolulu)', 21.3069, -157.8583, 'GOES-West_ABI_GeoColor'],
  ['Himawari-9 (Tokyo)', 35.6762, 139.6503, 'Himawari_AHI_Band13_Clean_Infrared'],
] as const;

interface HeaderObservation {
  url: string;
  status?: number;
  header?: unknown;
  error?: unknown;
  receivedAt: number;
}

function client(): BasemapPrivate['client'] {
  return (basemapService as unknown as BasemapPrivate).client;
}

/** Call-through spy on the basemap client's `head`, recording each answer's scan-time header. */
function recordHeads(): HeaderObservation[] {
  const seen: HeaderObservation[] = [];
  const c = client();
  const original = c.head.bind(c);
  vi.spyOn(c, 'head').mockImplementation(async (...args: Parameters<typeof c.head>) => {
    const url = String(args[0]);
    try {
      const response = await original(...args);
      seen.push({
        url,
        status: response.status,
        header: (response.headers as Record<string, unknown>)[GIBS_SCAN_TIME_HEADER],
        receivedAt: Date.now(),
      });
      return response;
    } catch (error) {
      seen.push({ url, error, receivedAt: Date.now() });
      throw error;
    }
  });
  return seen;
}

/** Call-through spy on the basemap client's `get`, recording each tile answer's scan-time header. */
function recordGets(): HeaderObservation[] {
  const seen: HeaderObservation[] = [];
  const c = client();
  const original = c.get.bind(c);
  vi.spyOn(c, 'get').mockImplementation(async (...args: Parameters<typeof c.get>) => {
    const url = String(args[0]);
    try {
      const response = await original(...args);
      seen.push({
        url,
        status: response.status,
        header: (response.headers as Record<string, unknown>)[GIBS_SCAN_TIME_HEADER],
        receivedAt: Date.now(),
      });
      return response;
    } catch (error) {
      seen.push({ url, error, receivedAt: Date.now() });
      throw error;
    }
  });
  return seen;
}

/** The contexts of every `GIBS scan time unavailable` warn the spy saw. */
function scanTimeWarns(spy: MockInstance): Record<string, unknown>[] {
  return spy.mock.calls
    .filter(([message]) => message === SCAN_TIME_WARN)
    .map(([, context]) => (context ?? {}) as Record<string, unknown>);
}

/** True only when every scan-time warn is a classified transport failure: 429, 5xx, or no status and a transport code. */
function isClassifiedScanTimeFailure(warns: Record<string, unknown>[]): boolean {
  if (warns.length === 0) {
    return false;
  }
  return warns.every((context) => {
    const status = context.status;
    if (status !== undefined) {
      return typeof status === 'number' && (status === 429 || (status >= 500 && status <= 599));
    }
    return typeof context.code === 'string' && TRANSPORT_CODES.has(context.code);
  });
}

function describeObservation(o: HeaderObservation): string {
  if (o.error !== undefined) {
    const e = o.error as { code?: unknown; response?: { status?: unknown } };
    return `error status=${String(e.response?.status)} code=${String(e.code)}`;
  }
  return `status=${String(o.status)} ${GIBS_SCAN_TIME_HEADER}=${JSON.stringify(o.header)}`;
}

/** The layer and tile address of a GIBS tile URL, for the printed table. */
function tileAddress(url: string): string {
  const parts = url.split('/');
  return `${parts.slice(-3).join('/')}`;
}

describe('GIBS scan time — live HEAD on each satellite frame URL', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.for(ROWS)('%s: getScanTime reads a recent layer-time-actual', async ([label, latitude, longitude, layerName], ctx) => {
    const warnSpy = vi.spyOn(logger, 'warn');
    const infoSpy = vi.spyOn(logger, 'info');
    const heads = recordHeads();

    const frames = gibsService.getSatelliteImagery(latitude, longitude);
    expect(frames).toHaveLength(1);
    const url = frames[0].url;
    expect(url).toContain(`/${layerName}/`);

    const before = Date.now();
    const at = await basemapService.getScanTime(url);
    const after = Date.now();

    console.log(
      `\n=== Live GIBS scan time HEAD: ${label} === ${tileAddress(url)} -> ` +
        `${at === null ? 'null' : at.toISOString()} ` +
        `(${heads.map(describeObservation).join('; ') || 'no HEAD recorded'})` +
        (at === null ? '' : `, ${Math.floor((after - at.getTime()) / 60_000)} min old`)
    );

    if (at === null) {
      const warns = scanTimeWarns(warnSpy);
      if (isClassifiedScanTimeFailure(warns)) {
        skipUnverified(ctx, `GIBS scan time ${label}: transport failure (${JSON.stringify(warns)})`);
      }
      const infos = infoSpy.mock.calls.map(([message]) => message);
      throw new Error(
        `${label}: getScanTime returned null without a classified transport failure. ` +
          `Warns: ${JSON.stringify(warns)}. Infos: ${JSON.stringify(infos)}. ` +
          `HEAD: ${heads.map(describeObservation).join('; ')}`
      );
    }

    expect(heads).toHaveLength(1);
    expect(at.getTime()).toBeLessThanOrEqual(after + FUTURE_SKEW_MS);
    expect(at.getTime()).toBeGreaterThanOrEqual(before - SIX_HOURS_MS);
    expect(at.toISOString().replace('.000Z', 'Z')).toBe(heads[0].header);
  });
});

describe('GIBS scan time — live fresh composite credit against the tile GET headers', () => {
  const originalEnabled = CacheConfig.enabled;

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
  });

  it('GOES-East (Kansas) composite: the credit names the scan time of the satellite tiles it drew', async (ctx) => {
    // Caching off: every satellite tile is fetched now, so its header is the one the credit reads.
    (CacheConfig as { enabled: boolean }).enabled = false;
    const warnSpy = vi.spyOn(logger, 'warn');
    const heads = recordHeads();
    const gets = recordGets();
    const layerName = 'GOES-East_ABI_GeoColor';

    const result = await handleGetWeatherImagery(
      { latitude: 39, longitude: -98, type: 'satellite', composite: true },
      UNUSED as LocationStore,
      UNUSED as GeocodingService
    );
    const text = (result.content[0] as TextBlock).text;
    const satelliteGets = gets.filter((o) => o.url.includes(`/${layerName}/`));
    const outlineGets = gets.filter((o) => o.url.includes('/Reference_Features/'));

    console.log(`\n=== Live GIBS composite (Kansas): ${satelliteGets.length} satellite GETs, ${outlineGets.length} outline GETs (excluded) ===`);
    for (const o of satelliteGets) {
      console.log(`  GET ${tileAddress(o.url)}: ${describeObservation(o)}`);
    }
    for (const o of heads) {
      console.log(`  HEAD ${tileAddress(o.url)}: ${describeObservation(o)}`);
    }

    const imageBlock = result.content.find((block) => block.type === 'image');
    if (imageBlock === undefined) {
      const failures = satelliteGets.filter((o) => o.error !== undefined).map((o) => o.error);
      if (failures.length > 0 && failures.every(isDirectAxiosTransportFailure)) {
        skipUnverified(ctx, `GIBS Kansas composite: satellite tile transport failure (${failures.length} failed tile fetches)`);
      }
      const compositeWarns = warnSpy.mock.calls.filter(([m]) => m === COMPOSITE_WARN).map(([, c]) => c);
      throw new Error(
        `Kansas composite: no image block, and no classified satellite tile transport failure. ` +
          `Composite warns: ${JSON.stringify(compositeWarns)}. Text tail: ${JSON.stringify(text.slice(-300))}`
      );
    }

    // Caching was off, so the composite drew only tiles fetched in this call.
    expect(satelliteGets.length).toBeGreaterThan(0);
    expect(satelliteGets.every((o) => o.error === undefined)).toBe(true);

    const times = satelliteGets.map((o) => parseLayerTimeActual(o.header, o.receivedAt));
    const summary = summarizeScanTimes(times);
    const expected = compositeScanTimeSentence(summary);
    const distinct = [...new Set(satelliteGets.map((o) => String(o.header)))];
    console.log(`  GET scan times (distinct): ${distinct.join(', ')} -> summary ${summary.kind}`);
    console.log(`  expected credit sentence: ${expected}`);

    const creditLine = text.split('\n').find((line) => line.startsWith('*Satellite imagery: NOAA GOES-East ABI GeoColor.'));
    console.log(`  credit line: ${String(creditLine)}`);
    expect(creditLine).toBe(`*Satellite imagery: NOAA GOES-East ABI GeoColor. ${expected}*`);

    // The single-frame line comes from the one HEAD, which can name a different scan (backends disagree).
    const scanLine = text.split('\n').find((line) => line.startsWith('**Scan time:**'));
    console.log(`  single-frame line: ${String(scanLine)}`);
    expect(scanLine).toBeDefined();
    expect(heads).toHaveLength(1);
    const head = heads[0];
    const headTime = head.error === undefined ? parseLayerTimeActual(head.header, head.receivedAt) : null;
    if (headTime !== null) {
      expect(scanLine?.startsWith(`**Scan time:** ${headTime.toISOString()} (about `)).toBe(true);
    } else {
      const warns = scanTimeWarns(warnSpy);
      if (!isClassifiedScanTimeFailure(warns)) {
        throw new Error(
          `Kansas composite: the HEAD gave no scan time without a classified transport failure. ` +
            `Warns: ${JSON.stringify(warns)}. HEAD: ${describeObservation(head)}`
        );
      }
      expect(scanLine).toBe('**Scan time:** not reported by the tile service');
      console.warn('\n=== Live GIBS composite (Kansas): HEAD scan time not read (transport failure) ===');
    }
    expect(text).not.toContain('does not report');
    expect(text).not.toContain('**Timestamp:**');
  });
});
