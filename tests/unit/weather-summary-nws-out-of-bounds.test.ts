/**
 * get_weather_summary and the critical-alert banner at a point NWS refuses as outside its alert
 * area (plan-nws-out-of-bounds-alerts T3, G19, G185).
 *
 * Runs the real `handleGetWeatherSummary`, the real banner module and the real `handleGetAlerts`
 * over a real NOAAService whose axios adapter answers by URL: `/points/…` 404 at Midway (as
 * measured live), `/alerts/active?point=…` the committed Midway 400. On a cold cache the banner's
 * request is the only alerts request; the section is served from the cached verdict.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosInstance } from 'axios';
// axios's own unsafe subpath export, as tests/helpers/stubAdapter.ts uses it
import settle from 'axios/unsafe/core/settle.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { resolveCriticalAlertBanner } from '../../src/handlers/criticalAlertBanner.js';
import { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { ResolvedLocation } from '../../src/utils/locationResolver.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';

const refusalBody: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-out-of-bounds-400.json', import.meta.url), 'utf8')
);

const MIDWAY = { latitude: 28.2072, longitude: -177.3735 };

const POINTS_404 = {
  status: 404,
  data: {
    type: 'https://api.weather.gov/problems/InvalidPoint',
    title: 'Data Unavailable For Requested Point',
    status: 404,
    detail: 'Unable to provide data for requested point 28.2072,-177.3735',
  },
};

const NOT_COVERED_SENTENCES =
  'The National Weather Service answered that this point is outside its alert area. ' +
  'No other official alert source was checked for this answer.\n\n' +
  '⚠️ **This is not an all-clear.** This answer cannot tell you whether alerts are in effect at this point.\n\n' +
  'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.';

const clientOf = (svc: NOAAService): AxiosInstance =>
  (svc as unknown as { client: AxiosInstance }).client;

function serveMidway(svc: NOAAService): string[] {
  const urls: string[] = [];
  clientOf(svc).defaults.adapter = (config) =>
    new Promise((resolve, reject) => {
      const url = config.url ?? '';
      urls.push(url);
      const answer = url.startsWith('/points/') ? POINTS_404 : { status: 400, data: refusalBody };
      settle(resolve, reject, {
        status: answer.status,
        statusText: '',
        headers: {},
        data: answer.data,
        config,
        request: {},
      });
    });
  return urls;
}

function callSummary(noaa: NOAAService, nominatim: Pick<NominatimService, 'reverseCountry'>) {
  return handleGetWeatherSummary(
    { ...MIDWAY, include: ['alerts'] },
    noaa,
    {} as never, // openMeteo — no section uses it
    {} as never, // ncei
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    {} as never, // geocoding — coordinate input never touches it
    undefined, // meteoAlarmService
    undefined, // geoMetService
    nominatim as unknown as NominatimService,
    undefined, // googleWeatherService
    undefined, // nationalCapService
    undefined, // jmaService
    true, // criticalAlertBanner
    undefined // metnoService
  );
}

let infoSpy: MockInstance<typeof logger.info>;
let warnSpy: MockInstance<typeof logger.warn>;
let errorSpy: MockInstance<typeof logger.error>;
const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
  vi.restoreAllMocks();
});

function expectNoSecurityEventLine(): void {
  for (const spy of [infoSpy, warnSpy, errorSpy] as MockInstance[]) {
    for (const call of spy.mock.calls) {
      expect(JSON.stringify(call[1] ?? {})).not.toContain('securityEvent');
    }
  }
}

describe('get_weather_summary at Midway (banner on, alerts only)', () => {
  it('renders the not-covered alerts section, one alerts request, no warn', async () => {
    const noaa = new NOAAService();
    const urls = serveMidway(noaa);
    const nominatim = { reverseCountry: vi.fn(async () => 'us') };

    const result = await callSummary(noaa, nominatim);
    const text = result.content[0]?.text ?? '';

    expect(text.startsWith('# Weather Summary')).toBe(true);
    expect(text).toContain(
      '# Weather Alerts\n\n**Location:** 28.2072, -177.3735\n\n' + NOT_COVERED_SENTENCES + '\n\n---\n'
    );
    expect(text).not.toContain('## alerts (unavailable)');
    expect(text).not.toContain('unavailable');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('No active weather alerts');
    expect(text).not.toContain('LIFE-THREATENING');
    expect('isError' in result).toBe(false);

    expect(urls.filter((u) => u.startsWith('/alerts/active?point='))).toEqual([
      '/alerts/active?point=28.2072,-177.3735',
    ]);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expectNoSecurityEventLine();
  });
});

describe('the critical-alert banner at Midway', () => {
  const midwayResolved: ResolvedLocation = {
    latitude: MIDWAY.latitude,
    longitude: MIDWAY.longitude,
    source: 'coordinates',
  } as ResolvedLocation;

  it('returns an empty banner with zero warns, fresh and cached', async () => {
    const noaa = new NOAAService();
    const urls = serveMidway(noaa);

    expect(await resolveCriticalAlertBanner(noaa, midwayResolved, 'Pacific/Midway')).toBe('');
    expect(await resolveCriticalAlertBanner(noaa, midwayResolved, 'Pacific/Midway')).toBe('');

    expect(urls.filter((u) => u.startsWith('/alerts/'))).toHaveLength(1);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expectNoSecurityEventLine();
  });
});
