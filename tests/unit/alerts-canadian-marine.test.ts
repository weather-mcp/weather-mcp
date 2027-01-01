/**
 * Environment Canada marine warnings in get_alerts (plan-canadian-marine-warnings T5, rev 2 R1 and R4).
 *
 * The GeoMet arm (`ca`) reads the marine zones beside the alerts and renders its own section before
 * the footer; the ✅ speaks only for the public-alert feed (SCOPE), or goes on a failed marine read
 * (NO-CHECK). An unknown-country point inside the Canadian-waters box gets the section appended to
 * its NOAA, Google or not-covered answer, with the lines above it reworded so they do not contradict
 * it. Copy is pinned whole (G65). Handler rows use fakes; the not-cached row runs the real
 * `GeoMetService` over a mocked axios. Countries come from Nominatim fakes that answer as live does
 * (G48): `ca` at the Georgia point, nothing at the Beaufort points.
 */
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          (mockGet(...args) as Promise<unknown>).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        defaults: { headers: { common: {} as Record<string, string> } },
        interceptors: {
          response: {
            use: (_onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { GeoMetService } from '../../src/services/geomet.js';
import { NwsAlertsPointOutOfBoundsError, type NOAAService } from '../../src/services/noaa.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GeoMetAlertFeature, GeoMetMarineFeature } from '../../src/types/geomet.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { logger } from '../../src/utils/logger.js';

function fixture(name: string): GeoMetMarineFeature[] {
  const body = JSON.parse(
    readFileSync(new URL(`../fixtures/geomet-marine-${name}.json`, import.meta.url), 'utf8')
  ) as { features: GeoMetMarineFeature[] };
  return body.features;
}
function fixtureBody(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/geomet-marine-${name}.json`, import.meta.url), 'utf8'));
}

const GEORGIA = { latitude: 49.2, longitude: -123.7 };
const LAKE_ONTARIO = { latitude: 43.6, longitude: -77.5 };
const OTTAWA = { latitude: 45.4215, longitude: -75.6972 };
const BEAUFORT_NOAA = { latitude: 70.5, longitude: -135.0 };
const BEAUFORT_FAR = { latitude: 71.5, longitude: -135.0 };
const HARO = { latitude: 48.6, longitude: -123.0 };

// --- The copy, settled in the impl plan ---
const CA_HEAD = (lat: number, lon: number): string =>
  `# Weather Alerts — Canada\n\n**Location:** ${lat.toFixed(4)}, ${lon.toFixed(4)}\n\n`;
const ALL_CLEAR_LINE = '✅ **No active weather alerts for this area.**\n\n';
const SCOPE_LINE =
  "This covers Environment Canada's public weather alerts. Marine warnings are listed separately below.\n\n";
const NO_CHECK_LINE = "No active weather alerts were found in Environment Canada's public weather alerts.\n\n";
const GEOMET_FOOTER =
  '---\n*Data source: Environment and Climate Change Canada (MSC GeoMet). Alert content shown unaltered.*\n';
const MARINE_HEAD = '## Marine warnings — Environment Canada';
const MARINE_FAIL =
  '⚠️ Environment Canada marine warnings could not be read — if this point is on or near Canadian waters, this is not an all-clear.';
const MARINE_ATTR = '*Marine warnings: Environment and Climate Change Canada (MSC GeoMet), shown unaltered.*';
const NEAR_OUTLINE = "*Matched within 10 km of this zone's outline; the point is outside it.*";

const GEORGIA_SECTION =
  `${MARINE_HEAD}\n\n` +
  '### Strait of Georgia\n\n' +
  '- **Gale warning** — Strait of Georgia - north of Nanaimo\n' +
  '- **Gale warning** — Strait of Georgia - south of Nanaimo\n\n' +
  '*Environment Canada marine page for this zone updated 2026-12-17 11:12 PM UTC.*\n\n';

const NOAA_SERVED_EMPTY_LINES =
  '✅ **No active weather alerts for this location.**\n\n' +
  'The area is currently clear of weather warnings, watches, and advisories.\n\n';
const NOAA_REWORDED = 'The National Weather Service returned no alerts for this request.\n\n';
const NWS_REFUSAL_OLD =
  'The National Weather Service answered that this point is outside its alert area. ' +
  'No other official alert source was checked for this answer.\n\n' +
  '⚠️ **This is not an all-clear.** This answer cannot tell you whether alerts are in effect at this point.';
const NWS_REFUSAL_VARIANT =
  'The National Weather Service answered that this point is outside its alert area. This is not an all-clear.';
const GOOGLE_UNKNOWN_OLD =
  '*The country of this point is not known, so the national alert services this server reads directly were not checked. One of them may cover this point, so this is not an all-clear.*';
const GOOGLE_UNKNOWN_NEW = "*The country is unknown. Google's list may be incomplete. This is not an all-clear.*";
const GOOGLE_404_OLD =
  'ℹ️ **No alert coverage for this location.**\n\n' +
  'The Google Weather API does not cover this area, so **this is not an all-clear** — ' +
  'no check for active weather could be made here. A national or local weather service ' +
  'may still be issuing warnings.\n\n';
const WMO =
  'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n\n';
const GOOGLE_404_NEW = 'Google Weather does not cover this location. This is not an all-clear.\n\n';
const NOT_COVERED_OLD = 'Weather alerts are not yet available for this location.';
const NOT_COVERED_NEW = 'Public weather alerts are unavailable for this location.';

/** A one-ring square zone of half-side `half` degrees around a point, with the given events. */
function syntheticZone(
  name: string,
  at: { latitude: number; longitude: number },
  events: Array<{ name: string; status?: string }>,
  half = 0.05
): GeoMetMarineFeature {
  const { latitude: la, longitude: lo } = at;
  return {
    type: 'Feature',
    id: `syn-${name}`,
    geometry: {
      type: 'Polygon',
      coordinates: [[[lo - half, la - half], [lo + half, la - half], [lo + half, la + half], [lo - half, la + half], [lo - half, la - half]]]
    },
    properties: {
      area: { value: { en: name } },
      lastUpdated: '2026-12-17T10:00:00Z',
      warnings: {
        locations: [
          {
            name: { en: `${name} - all` },
            events: events.map((e) => ({
              name: { en: e.name },
              ...(e.status === undefined ? {} : { status: { en: e.status } })
            }))
          }
        ]
      }
    }
  } as unknown as GeoMetMarineFeature;
}

function synthSection(name: string, withAttribution: boolean): string {
  return (
    `${MARINE_HEAD}\n\n### ${name}\n\n- **Gale warning** — ${name} - all\n\n` +
    '*Environment Canada marine page for this zone updated 2026-12-17 10:00 AM UTC.*' +
    (withAttribution ? `\n\n${MARINE_ATTR}` : '')
  );
}

type AsyncMock = Mock<(...args: unknown[]) => Promise<unknown>>;

type MarineAnswer = GeoMetMarineFeature[] | 'reject' | 'never';

function geoMetFake(
  marine: MarineAnswer,
  alerts: GeoMetAlertFeature[] = []
): GeoMetService & { getAlerts: AsyncMock; getMarineZones: AsyncMock } {
  return {
    getAlerts: vi.fn(async () => alerts),
    getMarineZones: vi.fn(() =>
      marine === 'reject'
        ? Promise.reject(new Error('GeoMet marine request failed'))
        : marine === 'never'
          ? new Promise<never>(() => {})
          : Promise.resolve(marine)
    )
  } as unknown as GeoMetService & { getAlerts: AsyncMock; getMarineZones: AsyncMock };
}

function alertFeature(id: string): GeoMetAlertFeature {
  return {
    type: 'Feature',
    id,
    properties: {
      alert_type: 'warning',
      alert_name_en: 'wind warning',
      status_en: 'active',
      expiration_datetime: '2099-01-01T00:00:00.000Z',
      feature_id: id,
      feature_name_en: 'Metro Vancouver',
      province: 'BC'
    }
  } as GeoMetAlertFeature;
}

type NoaaMode = 'empty' | 'refuse' | 'fail';
function noaaFake(mode: NoaaMode): NOAAService & { getAlerts: AsyncMock } {
  return {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => {
      if (mode === 'refuse') throw new NwsAlertsPointOutOfBoundsError();
      if (mode === 'fail') throw new Error('NOAA down');
      return { updated: '2026-12-17T00:00:00Z', features: [] };
    })
  } as unknown as NOAAService & { getAlerts: AsyncMock };
}

function lookup(code: string | null | 'fail'): NominatimService {
  return {
    reverseCountry: vi.fn(async () => {
      if (code === 'fail') throw new Error('lookup down');
      return code;
    })
  } as unknown as NominatimService;
}

const GOOGLE_ALERT: GoogleWeatherAlert = {
  alertId: 'g1',
  alertTitle: { text: 'Storm warning' },
  eventType: 'STORM',
  severity: 'SEVERE'
} as GoogleWeatherAlert;

function googleFake(state: 'empty' | 'alerts' | 'notcovered', keyed = true): GoogleWeatherService & {
  getPublicAlerts: ReturnType<typeof vi.fn>;
} {
  return {
    isKeyAvailable: vi.fn(() => keyed),
    getPublicAlerts: vi.fn(async () => ({
      alerts: state === 'alerts' ? [GOOGLE_ALERT] : [],
      covered: state !== 'notcovered'
    }))
  } as unknown as GoogleWeatherService & { getPublicAlerts: ReturnType<typeof vi.fn> };
}

const store = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = {} as unknown as GeocodingService;

interface Call {
  point: { latitude: number; longitude: number };
  noaa?: NOAAService;
  geoMet?: GeoMetService;
  country: string | null | 'fail';
  google?: GoogleWeatherService;
  meteoAlarm?: MeteoAlarmService;
  detail?: 'summary' | 'standard' | 'full';
}

async function call(c: Call): Promise<{ text: string; result: Awaited<ReturnType<typeof handleGetAlerts>> }> {
  const args = c.detail ? { ...c.point, detail: c.detail } : { ...c.point };
  const result = await handleGetAlerts(
    args,
    c.noaa ?? noaaFake('empty'),
    store,
    geocoding,
    c.meteoAlarm,
    c.geoMet,
    lookup(c.country),
    c.google
  );
  return { text: result.content.map((b) => b.text).join(''), result };
}

beforeEach(() => {
  // The day of the recorded pages: an older page shows nothing about now.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T23:59:00Z') });
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
  vi.spyOn(logger, 'debug').mockImplementation(() => {});
  vi.spyOn(logger, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// The GeoMet arm (country ca)
// ---------------------------------------------------------------------------

describe('GeoMet arm: the marine section and the scoped ✅', () => {
  it('Strait of Georgia, no alert: SCOPE, then the section with both gale warnings, then the footer', async () => {
    const geoMet = geoMetFake(fixture('georgia'));
    const { text, result } = await call({ point: GEORGIA, geoMet, country: 'ca' });

    expect(text).toBe(
      CA_HEAD(49.2, -123.7) + ALL_CLEAR_LINE + SCOPE_LINE + GEORGIA_SECTION + GEOMET_FOOTER
    );
    expect('isError' in result).toBe(false);
    expect(geoMet.getMarineZones).toHaveBeenCalledWith(49.2, -123.7);
  });

  it('a Canadian land point with no zone within 10 km: byte-identical to before (HEAD + ✅ + footer)', async () => {
    const geoMet = geoMetFake(fixture('georgia'));
    const { text } = await call({ point: OTTAWA, geoMet, country: 'ca' });
    expect(text).toBe(CA_HEAD(OTTAWA.latitude, OTTAWA.longitude) + ALL_CLEAR_LINE + GEOMET_FOOTER);
  });

  it('Lake Ontario open water: matched near the outline, says so, and NONE (no ✅ for the zone)', async () => {
    const { text } = await call({ point: LAKE_ONTARIO, geoMet: geoMetFake(fixture('ontario')), country: 'ca' });
    expect(text).toBe(
      CA_HEAD(43.6, -77.5) +
        ALL_CLEAR_LINE +
        SCOPE_LINE +
        `${MARINE_HEAD}\n\n### Lake Ontario\n\n${NEAR_OUTLINE}\n\n` +
        "No marine warning is in effect for Lake Ontario on Environment Canada's marine page (updated 2026-12-17 11:30 PM UTC).\n\n" +
        GEOMET_FOOTER
    );
  });

  it('an ENDED event is neither printed nor counted; an unknown status word is printed verbatim', async () => {
    const zone = syntheticZone('Test Strait', GEORGIA, [
      { name: 'Gale warning', status: 'ENDED' },
      { name: 'Storm warning', status: 'Issued' },
      { name: 'Freezing spray warning' }
    ]);
    const { text } = await call({ point: GEORGIA, geoMet: geoMetFake([zone]), country: 'ca' });
    expect(text).toBe(
      CA_HEAD(49.2, -123.7) +
        ALL_CLEAR_LINE +
        SCOPE_LINE +
        `${MARINE_HEAD}\n\n### Test Strait\n\n` +
        '- **Storm warning** — Test Strait - all (status: Issued)\n' +
        '- **Freezing spray warning** — Test Strait - all (status not published)\n\n' +
        '*Environment Canada marine page for this zone updated 2026-12-17 10:00 AM UTC.*\n\n' +
        GEOMET_FOOTER
    );
    expect(text).not.toContain('Gale warning');
  });

  it('a zone whose only events ended reads NONE, never the warning name', async () => {
    const zone = syntheticZone('Test Strait', GEORGIA, [{ name: 'Gale warning', status: 'ended' }]);
    const { text } = await call({ point: GEORGIA, geoMet: geoMetFake([zone]), country: 'ca' });
    expect(text).toContain(
      "No marine warning is in effect for Test Strait on Environment Canada's marine page (updated 2026-12-17 10:00 AM UTC)."
    );
    expect(text).not.toContain('Gale warning');
  });

  it('marine read failed, alerts empty: NO-CHECK, FAIL, the footer; no ✅, no isError, no attribution', async () => {
    const { text, result } = await call({ point: GEORGIA, geoMet: geoMetFake('reject'), country: 'ca' });
    expect(text).toBe(
      CA_HEAD(49.2, -123.7) + NO_CHECK_LINE + `${MARINE_HEAD}\n\n${MARINE_FAIL}\n\n` + GEOMET_FOOTER
    );
    expect(text).not.toContain('✅');
    expect('isError' in result).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'Environment Canada marine warnings unavailable',
      expect.objectContaining({ service: 'GeoMet' })
    );
  });

  it('marine read failed with alerts present: the alerts unchanged, plus FAIL before the footer', async () => {
    const alerts = [alertFeature('a1')];
    const base = (await call({ point: GEORGIA, geoMet: geoMetFake([], alerts), country: 'ca' })).text;
    const { text } = await call({ point: GEORGIA, geoMet: geoMetFake('reject', alerts), country: 'ca' });
    expect(base).toContain('⚠️ **1 active alert found**');
    expect(text).toBe(base.replace(GEOMET_FOOTER, `${MARINE_HEAD}\n\n${MARINE_FAIL}\n\n${GEOMET_FOOTER}`));
  });

  it('the incomplete branch is unchanged and the section follows it', async () => {
    const list = Object.assign([] as GeoMetAlertFeature[], { incomplete: { matched: 3, read: 2 } });
    const fake = {
      getAlerts: vi.fn(async () => list),
      getMarineZones: vi.fn(async () => fixture('georgia'))
    } as unknown as GeoMetService;
    const { text } = await call({ point: GEORGIA, geoMet: fake, country: 'ca' });
    expect(text).toContain('ℹ️ **No active alerts were found in the part of the GeoMet feed that could be read.**');
    expect(text).not.toContain(ALL_CLEAR_LINE);
    expect(text).not.toContain(SCOPE_LINE);
    expect(text.endsWith(GEORGIA_SECTION + GEOMET_FOOTER)).toBe(true);
  });

  it('a failed GeoMet alert read still fails the call, whatever the marine read gave', async () => {
    for (const marine of [fixture('georgia'), 'reject', 'never'] as MarineAnswer[]) {
      const geoMet = geoMetFake(marine);
      geoMet.getAlerts.mockRejectedValueOnce(new Error('GeoMet alerts down'));
      await expect(call({ point: GEORGIA, geoMet, country: 'ca' })).rejects.toThrow('GeoMet alerts down');
    }
  });

  it('the marine request starts before the alert read settles', async () => {
    let release: (value: GeoMetAlertFeature[]) => void = () => {};
    const geoMet = geoMetFake(fixture('georgia'));
    let marineCalledAtAlertCall: number | undefined;
    geoMet.getAlerts.mockImplementationOnce(() => {
      marineCalledAtAlertCall = geoMet.getMarineZones.mock.calls.length;
      return new Promise<GeoMetAlertFeature[]>((resolve) => {
        release = resolve;
      });
    });
    const pending = call({ point: GEORGIA, geoMet, country: 'ca' });
    await vi.waitFor(() => expect(geoMet.getAlerts).toHaveBeenCalled());
    expect(marineCalledAtAlertCall).toBe(1);
    release([]);
    expect((await pending).text).toContain(GEORGIA_SECTION);
  });
});

// ---------------------------------------------------------------------------
// The real GeoMetService: a failed marine read is never cached.
// ---------------------------------------------------------------------------

describe('GeoMet arm through the real GeoMetService', () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it('a refused marine body: FAIL; the next call asks again and renders the warnings', async () => {
    let marineCalls = 0;
    mockGet.mockImplementation((path: unknown) => {
      if (path === '/collections/weather-alerts/items') {
        return Promise.resolve({ data: { type: 'FeatureCollection', features: [], numberMatched: 0 }, status: 200 });
      }
      if (path === '/collections/marineweather-realtime/items') {
        marineCalls++;
        return Promise.resolve(
          marineCalls === 1
            ? { data: { error: 'maintenance' }, status: 200 }
            : { data: fixtureBody('georgia'), status: 200 }
        );
      }
      return Promise.reject(new Error(`unexpected path ${String(path)}`));
    });
    const service = new GeoMetService();

    const first = await call({ point: GEORGIA, geoMet: service, country: 'ca' });
    const second = await call({ point: GEORGIA, geoMet: service, country: 'ca' });

    expect(first.text).toBe(
      CA_HEAD(49.2, -123.7) + NO_CHECK_LINE + `${MARINE_HEAD}\n\n${MARINE_FAIL}\n\n` + GEOMET_FOOTER
    );
    expect('isError' in first.result).toBe(false);
    expect(marineCalls).toBe(2);
    expect(second.text).toBe(
      CA_HEAD(49.2, -123.7) + ALL_CLEAR_LINE + SCOPE_LINE + GEORGIA_SECTION + GEOMET_FOOTER
    );
  });

  const damaged = (mutate: (body: Record<string, unknown>) => void): unknown => {
    const body = fixtureBody('georgia') as Record<string, unknown>;
    mutate(body);
    return body;
  };
  const firstGeometry = (body: Record<string, unknown>): Record<string, unknown> =>
    ((body.features as Record<string, unknown>[])[0] as { geometry: Record<string, unknown> }).geometry;

  it.each<[string, unknown]>([
    ['coordinates that are a string (B1)', damaged(b => { firstGeometry(b).coordinates = 'unavailable'; })],
    ['an outer ring with two valid vertices (B1)', damaged(b => {
      firstGeometry(b).type = 'Polygon';
      firstGeometry(b).coordinates = [[[-123.7, 49.2], [-123.6, 49.3]]];
    })],
    ['an error key beside an empty list (B2)', { type: 'FeatureCollection', error: 'maintenance', features: [] }],
    ['numberReturned above the rows (B2)', { type: 'FeatureCollection', numberReturned: 1, features: [] }]
  ])('%s: FAIL and no all-clear; the next call asks again and renders the warnings', async (_label, badBody) => {
    let marineCalls = 0;
    mockGet.mockImplementation((path: unknown) => {
      if (path === '/collections/weather-alerts/items') {
        return Promise.resolve({ data: { type: 'FeatureCollection', features: [], numberMatched: 0 }, status: 200 });
      }
      if (path === '/collections/marineweather-realtime/items') {
        marineCalls++;
        return Promise.resolve({ data: marineCalls === 1 ? badBody : fixtureBody('georgia'), status: 200 });
      }
      return Promise.reject(new Error(`unexpected path ${String(path)}`));
    });
    const service = new GeoMetService();

    const first = await call({ point: GEORGIA, geoMet: service, country: 'ca' });
    const second = await call({ point: GEORGIA, geoMet: service, country: 'ca' });

    expect(first.text).toBe(
      CA_HEAD(49.2, -123.7) + NO_CHECK_LINE + `${MARINE_HEAD}\n\n${MARINE_FAIL}\n\n` + GEOMET_FOOTER
    );
    expect(first.text).not.toContain('✅');
    expect('isError' in first.result).toBe(false);
    expect(marineCalls).toBe(2);
    expect(second.text).toBe(
      CA_HEAD(49.2, -123.7) + ALL_CLEAR_LINE + SCOPE_LINE + GEORGIA_SECTION + GEOMET_FOOTER
    );
  });
});

// ---------------------------------------------------------------------------
// Unknown-country arms (R1, R4)
// ---------------------------------------------------------------------------

const BEAUFORT_SECTION =
  `\n${MARINE_HEAD}\n\n` +
  '### Tuktoyaktuk\n\n' +
  "Environment Canada's marine page for Tuktoyaktuk (updated 2026-12-17 12:50 PM UTC) lists no marine warning, but that does not " +
  'show whether one applies now. The page says: Forecasts are unavailable until further request.\n\n' +
  '### Mackenzie\n\n' +
  "Environment Canada's marine page for Mackenzie (updated 2026-12-17 12:50 PM UTC) lists no marine warning, but that does not " +
  'show whether one applies now. The page says: Forecasts are unavailable until further request.\n\n' +
  `${MARINE_ATTR}\n`;

describe('70.50, -135.00 (Beaufort Sea, in the Alaska box): the NOAA arm with NWS out of bounds', () => {
  it('no country: the refusal variant, then the Tuktoyaktuk section; Google never asked even when keyed', async () => {
    const google = googleFake('empty');
    const noaa = noaaFake('refuse');
    const base = (await call({ point: BEAUFORT_NOAA, noaa: noaaFake('refuse'), country: null, google })).text;
    const { text, result } = await call({
      point: BEAUFORT_NOAA,
      noaa,
      geoMet: geoMetFake(fixture('beaufort')),
      country: null,
      google
    });

    expect(base).toContain(NWS_REFUSAL_OLD);
    expect(text).toBe(base.replace(NWS_REFUSAL_OLD, NWS_REFUSAL_VARIANT) + BEAUFORT_SECTION);
    expect(text).toBe(
      '# Weather Alerts\n\n**Location:** 70.5000, -135.0000\n\n' +
        `${NWS_REFUSAL_VARIANT}\n\n${WMO}---\n*Data source: NOAA National Weather Service*\n` +
        BEAUFORT_SECTION
    );
    expect(text).not.toContain('No other official alert source was checked');
    expect('isError' in result).toBe(false);
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(noaa.getAlerts).toHaveBeenCalledTimes(1);
  });

  it('a failed lookup and a key: NOAA refuses, Google answers, the section follows, and the note says the marine service was asked', async () => {
    const base = (
      await call({ point: BEAUFORT_NOAA, noaa: noaaFake('refuse'), country: 'fail', google: googleFake('empty') })
    ).text;
    const google = googleFake('empty');
    const { text } = await call({
      point: BEAUFORT_NOAA,
      noaa: noaaFake('refuse'),
      geoMet: geoMetFake(fixture('beaufort')),
      country: 'fail',
      google
    });

    expect(base).toContain(GOOGLE_UNKNOWN_OLD);
    expect(base).toContain('the Google Weather API was asked instead');
    expect(text).toBe(base.replace(GOOGLE_UNKNOWN_OLD, GOOGLE_UNKNOWN_NEW) + BEAUFORT_SECTION);
    expect(google.getPublicAlerts).toHaveBeenCalledTimes(1);
  });

  it('a failed marine read under the refusal: the variant, then FAIL with no attribution', async () => {
    const { text } = await call({
      point: BEAUFORT_NOAA,
      noaa: noaaFake('refuse'),
      geoMet: geoMetFake('reject'),
      country: null
    });
    expect(text).toBe(
      '# Weather Alerts\n\n**Location:** 70.5000, -135.0000\n\n' +
        `${NWS_REFUSAL_VARIANT}\n\n${WMO}---\n*Data source: NOAA National Weather Service*\n` +
        `\n${MARINE_HEAD}\n\n${MARINE_FAIL}\n`
    );
  });
});

describe('71.50, -135.00 (outside the US boxes), null lookup, synthetic enclosing zone', () => {
  const zone = syntheticZone('Synthetic Beaufort', BEAUFORT_FAR, [{ name: 'Gale warning', status: 'IN EFFECT' }], 0.5);
  const section = `\n${synthSection('Synthetic Beaufort', true)}\n`;

  it('keyless: the not-covered text reworded, then the section with MARINE-ATTR', async () => {
    const base = (await call({ point: BEAUFORT_FAR, country: null })).text;
    const { text, result } = await call({ point: BEAUFORT_FAR, geoMet: geoMetFake([zone]), country: null });
    expect(base).toContain(NOT_COVERED_OLD);
    expect(text).toBe(base.replace(NOT_COVERED_OLD, NOT_COVERED_NEW) + section);
    expect('isError' in result).toBe(false);
  });

  it('keyless with no zone matched: the not-covered answer byte for byte', async () => {
    const base = (await call({ point: BEAUFORT_FAR, country: null })).text;
    const geoMet = geoMetFake([]);
    const { text } = await call({ point: BEAUFORT_FAR, geoMet, country: null });
    expect(text).toBe(base);
    expect(geoMet.getMarineZones).toHaveBeenCalledTimes(1);
  });

  it('keyed, Google covered and empty: the Google answer with the new note, then the section', async () => {
    const base = (await call({ point: BEAUFORT_FAR, country: null, google: googleFake('empty') })).text;
    const { text } = await call({
      point: BEAUFORT_FAR,
      geoMet: geoMetFake([zone]),
      country: null,
      google: googleFake('empty')
    });
    expect(base).toContain(GOOGLE_UNKNOWN_OLD);
    expect(text).toBe(base.replace(GOOGLE_UNKNOWN_OLD, GOOGLE_UNKNOWN_NEW) + section);
  });

  it('keyed, Google with an alert: the note after the count line is the new one, even with no zone matched', async () => {
    const base = (await call({ point: BEAUFORT_FAR, country: null, google: googleFake('alerts') })).text;
    const { text } = await call({
      point: BEAUFORT_FAR,
      geoMet: geoMetFake([]),
      country: null,
      google: googleFake('alerts')
    });
    expect(base).toContain(GOOGLE_UNKNOWN_OLD);
    expect(text).toBe(base.replace(GOOGLE_UNKNOWN_OLD, GOOGLE_UNKNOWN_NEW));
  });

  it('keyed, Google 404: the reworded not-covered line, then the section', async () => {
    const base = (await call({ point: BEAUFORT_FAR, country: null, google: googleFake('notcovered') })).text;
    const { text } = await call({
      point: BEAUFORT_FAR,
      geoMet: geoMetFake([zone]),
      country: null,
      google: googleFake('notcovered')
    });
    expect(base).toContain(GOOGLE_404_OLD + WMO);
    expect(text).toBe(base.replace(GOOGLE_404_OLD, GOOGLE_404_NEW) + section);
  });

  it('keyed, Google 404 and no zone matched: the old 404 text stays', async () => {
    const base = (await call({ point: BEAUFORT_FAR, country: null, google: googleFake('notcovered') })).text;
    const { text } = await call({
      point: BEAUFORT_FAR,
      geoMet: geoMetFake([]),
      country: null,
      google: googleFake('notcovered')
    });
    expect(text).toBe(base);
  });

  it('a Google failure still fails the call, with a marine read that never settles', async () => {
    const google = googleFake('empty');
    google.getPublicAlerts.mockRejectedValueOnce(new Error('Google down'));
    await expect(
      call({ point: BEAUFORT_FAR, geoMet: geoMetFake('never'), country: null, google })
    ).rejects.toThrow('Google down');
  });
});

describe('48.60, -123.00 (US box north of 41°), failed lookup: the NOAA served answer', () => {
  const zone = syntheticZone('Haro Strait', HARO, [{ name: 'Gale warning', status: 'IN EFFECT' }]);

  it('a zone matches: the NWS empty lines reworded, then the section', async () => {
    const base = (await call({ point: HARO, noaa: noaaFake('empty'), country: 'fail' })).text;
    const { text } = await call({ point: HARO, noaa: noaaFake('empty'), geoMet: geoMetFake([zone]), country: 'fail' });
    expect(base).toContain(NOAA_SERVED_EMPTY_LINES);
    expect(text).toBe(base.replace(NOAA_SERVED_EMPTY_LINES, NOAA_REWORDED) + `\n${synthSection('Haro Strait', true)}\n`);
    expect(text).not.toContain('✅');
  });

  it('no zone matches: the NOAA answer byte for byte', async () => {
    const base = (await call({ point: HARO, noaa: noaaFake('empty'), country: 'fail' })).text;
    const geoMet = geoMetFake(fixture('georgia'));
    const { text } = await call({ point: HARO, noaa: noaaFake('empty'), geoMet, country: 'fail' });
    expect(text).toBe(base);
    expect(geoMet.getMarineZones).toHaveBeenCalledTimes(1);
  });

  it('the marine request starts before NOAA is awaited, and a NOAA failure is not held behind it', async () => {
    const geoMet = geoMetFake('never');
    const noaa = noaaFake('fail');
    let marineCallsAtNoaa: number | undefined;
    noaa.getAlerts.mockImplementationOnce(async () => {
      marineCallsAtNoaa = geoMet.getMarineZones.mock.calls.length;
      throw new Error('NOAA down');
    });
    await expect(call({ point: HARO, noaa, geoMet, country: 'fail' })).rejects.toThrow('NOAA down');
    expect(marineCallsAtNoaa).toBe(1);
  });
});

describe('no marine request', () => {
  it('a known us point: never asked', async () => {
    const geoMet = geoMetFake(fixture('georgia'));
    await call({ point: HARO, geoMet, country: 'us' });
    expect(geoMet.getMarineZones).not.toHaveBeenCalled();
  });

  it('a known fr point: never asked', async () => {
    const geoMet = geoMetFake(fixture('georgia'));
    const meteoAlarm = { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
    await call({ point: { latitude: 48.85, longitude: 2.35 }, geoMet, country: 'fr', meteoAlarm });
    expect(geoMet.getMarineZones).not.toHaveBeenCalled();
  });

  it('a known non-routed country inside the box (Google with a code): never asked', async () => {
    const geoMet = geoMetFake([syntheticZone('Z', BEAUFORT_FAR, [{ name: 'Gale warning', status: 'IN EFFECT' }], 0.5)]);
    const { text } = await call({ point: BEAUFORT_FAR, geoMet, country: 'gl', google: googleFake('empty') });
    expect(geoMet.getMarineZones).not.toHaveBeenCalled();
    expect(text).not.toContain(MARINE_HEAD);
  });

  it('an unknown-country point outside the box: never asked', async () => {
    const geoMet = geoMetFake([]);
    await call({ point: { latitude: 13.75, longitude: 100.5 }, geoMet, country: null });
    expect(geoMet.getMarineZones).not.toHaveBeenCalled();
  });

  it('geoMetService absent: the unknown-country answer is the old one', async () => {
    const { text } = await call({ point: BEAUFORT_FAR, country: null });
    expect(text).toContain(NOT_COVERED_OLD);
    expect(text).not.toContain(MARINE_HEAD);
  });
});

// ---------------------------------------------------------------------------
// G19: the summary reaches the section with no parameter of its own.
// ---------------------------------------------------------------------------

describe('get_weather_summary at the Georgia point', () => {
  it('the alerts section carries the marine heading and both gale warnings', async () => {
    const savedStore = {
      get: vi.fn((alias: string) =>
        alias === 'strait'
          ? {
              name: 'Strait of Georgia',
              latitude: GEORGIA.latitude,
              longitude: GEORGIA.longitude,
              country_code: 'CA',
              saved_at: '2026-01-01T00:00:00.000Z',
              updated_at: '2026-01-01T00:00:00.000Z'
            }
          : undefined
      ),
      getAll: vi.fn(() => ({}))
    } as unknown as LocationStore;
    const geoMet = geoMetFake(fixture('georgia'));

    const result = await handleGetWeatherSummary(
      { location_name: 'strait', include: ['alerts'] },
      noaaFake('empty'),
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      savedStore,
      { geocode: vi.fn(async () => []) } as unknown as GeocodingService,
      undefined,
      geoMet,
      { reverseCountry: vi.fn(async () => null) } as unknown as NominatimService
    );
    const text = result.content[0].text ?? '';

    expect(geoMet.getMarineZones).toHaveBeenCalledWith(GEORGIA.latitude, GEORGIA.longitude);
    expect(text).toContain(ALL_CLEAR_LINE + SCOPE_LINE + GEORGIA_SECTION);
  });
});
