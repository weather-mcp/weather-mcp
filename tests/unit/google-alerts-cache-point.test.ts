/**
 * Two points never share a Google alerts answer (plan-meteoalarm-overseas, diff review codex-B1).
 *
 * Google matches alerts to the point by polygon, and the request carries the exact point. The two points
 * here lie on either side of the Saint-Martin / Sint Maarten border and both round to 18.05, -63.08, so a
 * cache key rounded to 2 decimal places would give one the answer of the other. The real service runs
 * through the real handler; only the transport is a fake.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AxiosInstance } from 'axios';
// axios's own unsafe subpath export, as tests/helpers/stubAdapter.ts uses it
import settle from 'axios/unsafe/core/settle.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimFrom } from '../helpers/nominatimFakes.js';

const QUIET = { latitude: 18.053, longitude: -63.084 };
const WARNED = { latitude: 18.046, longitude: -63.084 };

const EMPTY_LINE = 'ℹ️ **No active alerts listed for this location via the Google Weather API.**';
const FOUND_LINE = '⚠️ **1 active alert found**';

/** The real service; the transport has one warning at `WARNED` and none elsewhere. */
function makeService(): { google: GoogleWeatherService; asked: number[] } {
  const google = new GoogleWeatherService({ apiKey: 'cache-point-test-key' });
  const asked: number[] = [];
  (google as unknown as { client: AxiosInstance }).client.defaults.adapter = (config) =>
    new Promise((resolve, reject) => {
      const latitude = (config.params as Record<string, number>)['location.latitude'];
      asked.push(latitude);
      const weatherAlerts =
        latitude === WARNED.latitude
          ? [{ alertId: 'w1', alertTitle: { text: 'Hurricane Warning' }, severity: 'EXTREME' }]
          : [];
      settle(resolve, reject, {
        status: 200, statusText: '', headers: {}, data: { weatherAlerts }, config, request: {},
      });
    });
  return { google, asked };
}

async function textAt(point: typeof QUIET, google: GoogleWeatherService): Promise<string> {
  const result = await handleGetAlerts(
    { ...point },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as GeocodingService,
    undefined, // meteoAlarm
    undefined, // geoMet
    nominatimFrom(async (latitude) => (latitude === QUIET.latitude ? 'fr' : 'nl')),
    google
  );
  return result.content[0]?.text ?? '';
}

const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
  vi.restoreAllMocks();
});

describe('two points in one 0.01° cell', () => {
  it('both round to the same 2 dp point', () => {
    for (const point of [QUIET, WARNED]) {
      expect(`${point.latitude.toFixed(2)},${point.longitude.toFixed(2)}`).toBe('18.05,-63.08');
    }
  });

  it.each([
    ['the quiet point first', [QUIET, WARNED]],
    ['the warned point first', [WARNED, QUIET]],
  ])('%s: each gets its own answer, and an identical repeat asks nothing new', async (_order, points) => {
    const { google, asked } = makeService();
    const texts = new Map<number, string>();
    for (const point of points) {
      texts.set(point.latitude, await textAt(point, google));
    }

    expect(texts.get(QUIET.latitude)).toContain('# Weather Alerts — Saint-Martin and Saint-Barthélemy\n');
    expect(texts.get(QUIET.latitude)).toContain(EMPTY_LINE);
    expect(texts.get(QUIET.latitude)).not.toContain('Hurricane Warning');
    expect(texts.get(WARNED.latitude)).toContain('# Weather Alerts — Sint Maarten\n');
    expect(texts.get(WARNED.latitude)).toContain(FOUND_LINE);
    expect(texts.get(WARNED.latitude)).toContain('Hurricane Warning');
    expect(asked).toEqual(points.map((point) => point.latitude));

    for (const point of points) {
      expect(await textAt(point, google)).toBe(texts.get(point.latitude));
    }
    expect(asked).toHaveLength(2);
  });

  it('points that differ only in longitude are asked apart', async () => {
    const { google, asked } = makeService();
    await google.getPublicAlerts(18.053, -63.084);
    await google.getPublicAlerts(18.053, -63.0841);
    expect(asked).toHaveLength(2);
  });
});
