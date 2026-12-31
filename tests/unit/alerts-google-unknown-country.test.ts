/**
 * get_alerts and get_weather_summary: Google's covered-and-empty answer earns no all-clear when the
 * country of the point is not known (plan-alerts-unearned-all-clear T4, row 302; G10, G19, G45, G62).
 *
 * The unknown country has three routes into the Google renderer: a lookup that answers with no
 * country, a lookup that rejects, and the NOAA arm's fall-through after an NWS out-of-bounds refusal.
 * The "unchanged" rows are literals captured from the render before the change, so a known country
 * and every not-covered answer stay byte-identical. The note literal is asserted as text because the
 * handler's constant is module-private.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosInstance } from 'axios';
// axios's own unsafe subpath export, as tests/helpers/stubAdapter.ts uses it
import settle from 'axios/unsafe/core/settle.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering, nominatimFailing } from '../helpers/nominatimFakes.js';

const refusalBody: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-out-of-bounds-400.json', import.meta.url), 'utf8')
);

type Point = { latitude: number; longitude: number };
type Result = Awaited<ReturnType<typeof handleGetAlerts>>;

const BANGKOK: Point = { latitude: 13.75, longitude: 100.5 };
const SYDNEY: Point = { latitude: -33.87, longitude: 151.21 };
const TORONTO: Point = { latitude: 43.6532, longitude: -79.3832 };

const LOOKUP_FAILED_NOTE =
  '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*';
const NWS_REFUSED_GOOGLE_NOTE =
  '*Note: the National Weather Service answered that this point is outside its alert area, so the Google Weather API was asked instead.*';
const UNKNOWN_COUNTRY_NOTE =
  '*The country of this point is not known, so the national alert services this server reads directly were not checked. One of them may cover this point, so this is not an all-clear.*';
const UNKNOWN_HEADLINE = 'ℹ️ **No active alerts listed for this location via the Google Weather API.**';
const OLD_ALL_CLEAR =
  '✅ **No active weather alerts found for this location via the Google Weather API.**';

// Tails captured from the render before the change.
const COVERED_TAIL =
  '*Coverage note: Google aggregates official national alert feeds across ~45+ territories and matches them by provider polygon, so country and region coverage alignment may not be exact — warnings may not correspond to your exact point, and an empty result means no alerts were found rather than a guarantee that this location is covered.*\n\n---\n*Data source: official national weather services, aggregated by the Google Weather API. Alert text is shown in its source language, as issued. Source: Includes weather data from Google*\n';
const UNCOVERED_TAIL =
  '*Coverage note: Google aggregates official national alert feeds across ~45+ territories, and this location falls outside that aggregation. Alerts for this area may still be published directly by the responsible national weather service.*\n\n---\n*Data source: official national weather services, aggregated by the Google Weather API. Alert text is shown in its source language, as issued. Source: Includes weather data from Google*\n';
const NOT_COVERED_BODY =
  'ℹ️ **No alert coverage for this location.**\n\nThe Google Weather API does not cover this area, so **this is not an all-clear** — no check for active weather could be made here. A national or local weather service may still be issuing warnings.\n\n' +
  'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n\n';
const ALERT_BLOCK =
  '⚠️ **1 active alert found**\n\n' +
  'LINE_AFTER_COUNT' +
  '🟠 **Severe Thunderstorm Warning**\n\n---\n' +
  '**Severity:** Severe | **Urgency:** Immediate | **Certainty:** Likely\n' +
  '**Area:** Greater Bangkok\n' +
  '**Effective:** 2026-12-06 9:00 AM (+07:00)\n' +
  '**Expires:** 2026-12-06 3:00 PM (+07:00)\n\n' +
  '**Source:** Thai Meteorological Department (https://tmd.go.th)\n\n' +
  '*Showing standard detail. Use detail="full" for complete alert descriptions.*\n\n';

const ONE_ALERT: GoogleWeatherAlert = {
  alertId: 'a1',
  alertTitle: { text: 'Severe Thunderstorm Warning', languageCode: 'en' },
  eventType: 'SEVERE_THUNDERSTORM',
  areaName: 'Greater Bangkok',
  description: 'Damaging winds expected.',
  severity: 'SEVERE',
  urgency: 'IMMEDIATE',
  certainty: 'LIKELY',
  startTime: '2026-12-06T02:00:00Z',
  expirationTime: '2026-12-06T08:00:00Z',
  timezoneOffset: '25200s',
  dataSource: { publisher: 'TMD', name: 'Thai Meteorological Department', authorityUri: 'https://tmd.go.th' },
};

/** A publisher description carrying the all-clear mark, rendered verbatim at full detail. */
const CHECKMARK_ALERT: GoogleWeatherAlert = {
  ...ONE_ALERT,
  description: 'Damaging winds expected. ✅ Shelters open.',
};

type GoogleState = 'empty' | 'alerts' | 'alerts-checkmark' | 'notcovered';

function makeGoogle(state: GoogleState): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => true),
    getPublicAlerts: vi.fn(async () => ({
      alerts: state === 'alerts' ? [ONE_ALERT] : state === 'alerts-checkmark' ? [CHECKMARK_ALERT] : [],
      covered: state !== 'notcovered',
    })),
  } as unknown as GoogleWeatherService;
}

/** A stub adapter that answers NWS /points 404 and every alerts request with the out-of-bounds 400. */
function refusingNoaa(): NOAAService {
  const noaa = new NOAAService();
  (noaa as unknown as { client: AxiosInstance }).client.defaults.adapter = (config) =>
    new Promise((resolve, reject) => {
      const isPoints = (config.url ?? '').startsWith('/points/');
      settle(resolve, reject, {
        status: isPoints ? 404 : 400,
        statusText: '',
        headers: {},
        data: isPoints ? {} : refusalBody,
        config,
        request: {},
      });
    });
  return noaa;
}

const noNoaa = {} as unknown as NOAAService;
const locationStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = {} as GeocodingService;

type Route = 'null-country' | 'failed-lookup' | 'fall-through' | 'au';

function routeOf(route: Route): { noaa: NOAAService; point: Point; lookup: NominatimService } {
  switch (route) {
    case 'null-country':
      return { noaa: noNoaa, point: BANGKOK, lookup: nominatimAnswering(null) };
    case 'failed-lookup':
      return { noaa: noNoaa, point: BANGKOK, lookup: nominatimFailing() };
    case 'fall-through':
      return { noaa: refusingNoaa(), point: TORONTO, lookup: nominatimFailing() };
    case 'au':
      return { noaa: noNoaa, point: SYDNEY, lookup: nominatimAnswering('au') };
  }
}

async function callAlerts(route: Route, state: GoogleState, args: Record<string, unknown> = {}): Promise<Result> {
  const { noaa, point, lookup } = routeOf(route);
  return handleGetAlerts(
    { ...point, ...args },
    noaa,
    locationStore,
    geocoding,
    undefined, // meteoAlarm
    undefined, // geoMet
    lookup,
    makeGoogle(state),
    undefined, // nationalCap
    undefined, // jma
    undefined // knownCountryCode
  );
}

const textOf = (r: { content: Array<{ text?: string }> }): string => r.content[0]?.text ?? '';
const lines = (text: string): string[] => text.split('\n');

/** The header block every unknown-country render opens with, per route. */
function head(route: Route): string {
  const point = routeOf(route).point;
  const title = route === 'au' ? '# Weather Alerts — Australia' : '# Weather Alerts';
  const location = `**Location:** ${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)}`;
  const notes =
    route === 'failed-lookup'
      ? `${LOOKUP_FAILED_NOTE}\n\n`
      : route === 'fall-through'
        ? `${LOOKUP_FAILED_NOTE}\n\n${NWS_REFUSED_GOOGLE_NOTE}\n\n`
        : '';
  return `${title}\n\n${location}\n\n${notes}`;
}

const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
  vi.restoreAllMocks();
});

const UNKNOWN_ROUTES: Route[] = ['null-country', 'failed-lookup', 'fall-through'];

describe.each(UNKNOWN_ROUTES)('unknown country via %s', (route) => {
  it('covered and empty: no all-clear, the headline and the note, no isError', async () => {
    const result = await callAlerts(route, 'empty');
    const text = textOf(result);

    expect(text).toBe(`${head(route)}${UNKNOWN_HEADLINE}\n\n${UNKNOWN_COUNTRY_NOTE}\n\n${COVERED_TAIL}`);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('No active weather alerts');
    expect(text).not.toContain('No other official alert source was checked');
    expect(lines(text)).toContain(UNKNOWN_HEADLINE);
    expect(lines(text)).toContain(UNKNOWN_COUNTRY_NOTE);
    expect('isError' in result).toBe(false);
  });

  it.each(['summary', 'standard', 'full'] as const)(
    'alerts found at detail %s: the note directly follows the count line',
    async (detail) => {
      const result = await callAlerts(route, 'alerts', { detail });
      const all = lines(textOf(result));

      const countAt = all.indexOf('⚠️ **1 active alert found**');
      expect(countAt).toBeGreaterThan(-1);
      expect(all[countAt + 1]).toBe('');
      expect(all[countAt + 2]).toBe(UNKNOWN_COUNTRY_NOTE);
      expect(all[countAt + 3]).toBe('');
      expect(all.filter((l) => l === UNKNOWN_COUNTRY_NOTE)).toHaveLength(1);
      // The all-clear headline, not the bare mark: publisher text may carry ✅ (diff-review codex-M2, G62).
      expect(all).not.toContain(OLD_ALL_CLEAR);
      expect(textOf(result)).not.toContain('No other official alert source was checked');
      expect('isError' in result).toBe(false);
    }
  );

  it('alerts found at full detail, description carrying ✅: rendered as published, note present, no all-clear headline', async () => {
    const result = await callAlerts(route, 'alerts-checkmark', { detail: 'full' });
    const text = textOf(result);
    const all = lines(text);

    expect(text).toContain('Damaging winds expected. ✅ Shelters open.');
    expect(all.filter((l) => l === UNKNOWN_COUNTRY_NOTE)).toHaveLength(1);
    expect(all).not.toContain(OLD_ALL_CLEAR);
    expect('isError' in result).toBe(false);
  });

  it('alerts found at standard detail: whole text equals the render with the note inserted', async () => {
    const result = await callAlerts(route, 'alerts');
    expect(textOf(result)).toBe(
      head(route) + ALERT_BLOCK.replace('LINE_AFTER_COUNT', `${UNKNOWN_COUNTRY_NOTE}\n\n`) + COVERED_TAIL
    );
  });

  it('not covered: the text is the pre-change literal, no isError', async () => {
    const result = await callAlerts(route, 'notcovered');
    expect(textOf(result)).toBe(`${head(route)}${NOT_COVERED_BODY}${UNCOVERED_TAIL}`);
    expect(textOf(result)).not.toContain(UNKNOWN_COUNTRY_NOTE);
    expect('isError' in result).toBe(false);
  });
});

describe('known country au: the render is the pre-change literal (G10)', () => {
  it('covered and empty keeps the all-clear line', async () => {
    const result = await callAlerts('au', 'empty');
    expect(textOf(result)).toBe(`${head('au')}${OLD_ALL_CLEAR}\n\n${COVERED_TAIL}`);
    expect(textOf(result)).not.toContain(UNKNOWN_COUNTRY_NOTE);
    expect('isError' in result).toBe(false);
  });

  it('alerts found carries no note', async () => {
    const result = await callAlerts('au', 'alerts');
    expect(textOf(result)).toBe(head('au') + ALERT_BLOCK.replace('LINE_AFTER_COUNT', '') + COVERED_TAIL);
    expect('isError' in result).toBe(false);
  });

  it('not covered', async () => {
    const result = await callAlerts('au', 'notcovered');
    expect(textOf(result)).toBe(`${head('au')}${NOT_COVERED_BODY}${UNCOVERED_TAIL}`);
    expect('isError' in result).toBe(false);
  });
});

describe('get_weather_summary alerts section (G19)', () => {
  /** The text between the header block and the composite footer, as the sibling summary test reads it. */
  function alertsSection(summary: string): string {
    const headMark = '**Includes:** alerts\n\n---\n\n';
    const foot = '\n\n---\n\n*Composite summary.';
    const start = summary.indexOf(headMark);
    const end = summary.lastIndexOf(foot);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return summary.slice(start + headMark.length, end);
  }

  async function summaryFor(route: Route, state: GoogleState): Promise<string> {
    const { noaa, point, lookup } = routeOf(route);
    const result = await handleGetWeatherSummary(
      { ...point, include: ['alerts'] },
      noaa,
      {} as never, // openMeteo — no section uses it
      {} as never, // ncei
      locationStore,
      geocoding,
      undefined, // meteoAlarmService
      undefined, // geoMetService
      lookup,
      makeGoogle(state),
      undefined, // nationalCapService
      undefined, // jmaService
      true, // criticalAlertBanner, as weatherServer.ts passes it
      undefined // metnoService
    );
    return textOf(result);
  }

  it.each(UNKNOWN_ROUTES)('%s, covered and empty: the section carries the headline and note, no all-clear', async (route) => {
    const section = alertsSection(await summaryFor(route, 'empty'));
    const all = lines(section);

    expect(all).toContain(UNKNOWN_HEADLINE);
    expect(all).toContain(UNKNOWN_COUNTRY_NOTE);
    expect(section).not.toContain('✅');
    // The stand-alone render at the same detail is the same text.
    const alone = textOf(await callAlerts(route, 'empty', { detail: 'summary' })).trim();
    expect(section).toBe(alone);
  });

  it('au, covered and empty: the section keeps the all-clear line', async () => {
    const section = alertsSection(await summaryFor('au', 'empty'));
    expect(lines(section)).toContain(OLD_ALL_CLEAR);
    expect(section).not.toContain(UNKNOWN_COUNTRY_NOTE);
  });
});
