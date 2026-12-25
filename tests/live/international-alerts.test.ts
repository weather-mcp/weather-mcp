/**
 * Integration tests for international alerts routing (T9,
 * docs/plans/international-alerts-plan.md) — MeteoAlarm (Europe) and MSC GeoMet
 * (Canada) driven end to end through the real `handleGetAlerts` handler.
 *
 * Block 1 is deterministic: rather than a module-level `vi.mock('axios')`
 * (which would also swallow Block 2's live calls — both `MeteoAlarmService`
 * and `GeoMetService` import the same `axios` module), each test creates a
 * real service instance and scopes a `vi.spyOn` to that one instance's
 * private axios `client.get`, mirroring the instance-scoped mocking
 * convention in `tests/live/metar.test.ts` (itself mirroring
 * `tests/live/almanac.test.ts`'s `AcisService` client.post spy and
 * `tests/live/global-rivers.test.ts`'s `makeRequestToFlood` spy).
 * Country routing is driven through a hand-built fake `NominatimService`
 * (`{ reverseCountry: async () => <code> }` cast to the real type) so the
 * real `resolveLocationAsync` / country-routing logic in
 * `src/handlers/alertsHandler.ts` runs unmodified against plain coordinates
 * — no real Nominatim network call is made anywhere in this file.
 * `NOAAService`/`LocationStore`/`GeocodingService` are passed as untouched
 * dummies: the coordinate-only resolution path never calls them, and the
 * `country_code` returned by the fake Nominatim always routes away from the
 * NOAA branch, so a bug that accidentally reached NOAA would surface as a
 * thrown error against the dummy rather than silently passing.
 *
 * Block 2 makes **live** network calls — a small MeteoAlarm country feed
 * (`gb`), MeteoAlarm's short list for the Netherlands with its documents, and a live MSC GeoMet bbox query (Toronto) — with no mocking
 * applied at all, so it is unaffected by Block 1's instance-scoped spies.
 * The `live` project's timeout governs, and the assertions are shape-only
 * (array-ness and element field types — never a specific warning, count, or
 * value). Each test catches only around the service call (GOTCHAS G9). It
 * skips (logs and passes) **only** when the error is one of the service's own
 * fixed transport messages, matched exactly by
 * `tests/helpers/liveAlertTransport.ts`. Everything else is rethrown and fails
 * the suite: a refused feed shape (`… returned an unexpected shape`), a 4xx
 * from a moved or refusing endpoint, an unclassified `request failed`, and any
 * assertion error. Every `expect` runs after the catch, and an empty upstream
 * is logged, so a green run with no per-item checks says so. A transport skip
 * is network flake: re-run before blaming a diff. A red is a finding.
 */

import { describe, it, expect, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { GeoMetService } from '../../src/services/geomet.js';
import { matchMarineZones } from '../../src/utils/ecccMarineZones.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type {
  MeteoAlarmCapAlert,
  MeteoAlarmCapInfo,
  MeteoAlarmFeedResponse,
  MeteoAlarmWarning,
  MeteoAlarmWarningList
} from '../../src/types/meteoalarm.js';
import type {
  GeoMetAlertFeature,
  GeoMetFeatureCollection,
  GeoMetMarineFeature
} from '../../src/types/geomet.js';
import { isGeoMetTransportFailure, isMeteoAlarmTransportFailure } from '../helpers/liveAlertTransport.js';
import { capDocumentSmokeVerdict } from '../helpers/liveCapDocumentOutcome.js';
import { skipUnverified } from '../helpers/liveSkip.js';

// Private members reached by name through the class, so a rename fails the typecheck.
type AlertFeedPrivate = { client: MeteoAlarmService['client'] | GeoMetService['client'] };

/** Never touched by the coordinate-only resolution path exercised in this file. */
const UNUSED = {} as never;

/** Far-future / long-past instants so fixtures never age out mid-run. */
const FUTURE = '2099-01-01T00:00:00+00:00';
const PAST = '2020-01-01T00:00:00+00:00';

/** A fake NominatimService that resolves reverse-country lookups to a fixed code, with no network call. */
function fakeNominatim(countryCode: string): NominatimService {
  return { reverseCountry: async () => countryCode } as unknown as NominatimService;
}

/** Stub a fresh service instance's private axios `client.get` to resolve with a canned 200 body. */
function stubSuccess(service: MeteoAlarmService | GeoMetService, data: unknown, status = 200): void {
  const client = (service as unknown as AlertFeedPrivate).client;
  if (!(service instanceof GeoMetService)) {
    vi.spyOn(client, 'get').mockResolvedValue({ data, status });
    return;
  }
  // The marine read is a second GET on the GeoMet client: it gets an empty collection, never the alert body.
  vi.spyOn(client, 'get').mockImplementation(async (path: string) =>
    path === '/collections/marineweather-realtime/items'
      ? { data: { type: 'FeatureCollection', features: [] }, status: 200 }
      : { data, status }
  );
}

// ---------------------------------------------------------------------------
// MeteoAlarm fixture — trimmed, hand-built CAP shapes modeled on the plan
// doc's "Verified API contract" (MeteoAlarm section), not a raw feed capture.
// ---------------------------------------------------------------------------

function makeInfo(overrides: Partial<MeteoAlarmCapInfo> = {}): MeteoAlarmCapInfo {
  return {
    language: 'en',
    event: 'Weather warning',
    severity: 'Severe',
    urgency: 'Immediate',
    certainty: 'Likely',
    onset: '2026-08-13T09:00:00+02:00',
    expires: FUTURE,
    headline: 'Warning in effect',
    description: 'Trimmed description for tests.',
    instruction: 'Take precautions.',
    senderName: 'Deutscher Wetterdienst',
    area: [{ areaDesc: 'Bavaria' }],
    parameter: [{ valueName: 'awareness_level', value: '3; orange; Severe' }],
    ...overrides
  };
}

function makeAlert(overrides: Partial<MeteoAlarmCapAlert> = {}): MeteoAlarmCapAlert {
  return {
    identifier: 'DE-TEST-1',
    sender: 'https://www.dwd.de/',
    sent: '2026-08-13T09:20:02+02:00',
    status: 'Actual',
    msgType: 'Alert',
    scope: 'Public',
    info: [makeInfo()],
    ...overrides
  };
}

/**
 * The Germany feed fixture: a multi-language warning (de-DE + en), an
 * expired warning, and an Update+references chain (an Update superseding a
 * surviving original) — the three load-bearing behaviours from the plan's
 * "Verified API contract" section, in miniature.
 */
const GERMANY_FEED: MeteoAlarmFeedResponse = {
  warnings: [
    {
      uuid: 'uuid-multilang',
      alert: makeAlert({
        identifier: 'DE-MULTI-1',
        info: [
          makeInfo({ language: 'de-DE', event: 'Sturmwarnung', headline: 'Achtung Sturm' }),
          makeInfo({ language: 'en', event: 'Storm Warning', headline: 'Storm warning in effect' })
        ]
      })
    },
    {
      uuid: 'uuid-expired',
      alert: makeAlert({
        identifier: 'DE-EXPIRED-1',
        info: [makeInfo({ event: 'Expired Heat Warning', expires: PAST })]
      })
    },
    {
      uuid: 'uuid-original',
      alert: makeAlert({
        identifier: 'DE-ORIG-1',
        info: [makeInfo({ event: 'Original Flood Watch' })]
      })
    },
    {
      uuid: 'uuid-update',
      alert: makeAlert({
        identifier: 'DE-UPDATE-1',
        msgType: 'Update',
        references: 'https://www.dwd.de/,DE-ORIG-1,2026-08-13T09:20:02+02:00',
        info: [makeInfo({ event: 'Updated Flood Warning' })]
      })
    }
  ]
};

// ---------------------------------------------------------------------------
// GeoMet fixture — trimmed, hand-built feature-collection modeled on the
// plan doc's "MSC GeoMet (Canada)" verified field set.
// ---------------------------------------------------------------------------

const GEOMET_GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-79.5, 43.5], [-79.4, 43.5], [-79.4, 43.6], [-79.5, 43.6], [-79.5, 43.5]]]
};

function buildFeature(overrides: Partial<GeoMetAlertFeature['properties']> = {}): GeoMetAlertFeature {
  return {
    type: 'Feature',
    id: 'test-feature-1',
    geometry: GEOMET_GEOMETRY,
    properties: {
      alert_code: 'WA',
      alert_type: 'warning',
      alert_name_en: 'Heat Warning',
      alert_short_name_en: 'Heat',
      alert_text_en: 'A heat warning is in effect for the Greater Toronto Area.',
      feature_name_en: 'City of Toronto',
      province: 'ON',
      status_en: 'active',
      risk_colour_en: 'Orange',
      confidence_en: 'High',
      publication_datetime: '2026-08-13T09:00:00.000Z',
      validity_datetime: '2026-08-13T09:00:00.000Z',
      event_end_datetime: '2026-08-14T03:00:00.000Z',
      expiration_datetime: FUTURE,
      feature_id: 'active-1',
      ...overrides
    }
  };
}

function geoMetCollection(features: GeoMetAlertFeature[], numberMatched?: number): GeoMetFeatureCollection {
  return {
    type: 'FeatureCollection',
    features,
    numberMatched: numberMatched ?? features.length
  };
}

// ---------------------------------------------------------------------------
// Block 1 — mocked, deterministic
// ---------------------------------------------------------------------------

describe('International alerts routing (mocked, deterministic)', () => {
  describe('MeteoAlarm (Europe)', () => {
    it('renders the English variant, omits expired/superseded warnings, and carries attribution + coverage note', async () => {
      const meteoAlarmService = new MeteoAlarmService();
      stubSuccess(meteoAlarmService, GERMANY_FEED);

      const result = await handleGetAlerts(
        { latitude: 48.1351, longitude: 11.582 }, // Munich
        UNUSED as NOAAService,
        UNUSED as LocationStore,
        UNUSED as GeocodingService,
        meteoAlarmService,
        undefined,
        fakeNominatim('de')
      );

      expect(result.content).toHaveLength(1);
      expect(result.content[0].type).toBe('text');
      const text = result.content[0].text as string;

      // Header + coverage note (country-level European matching).
      expect(text).toContain('# Weather Alerts — Germany');
      expect(text).toContain('**Coverage note:** European alerts are matched at country level');

      // English variant selected; the German variant of the same warning is discarded.
      expect(text).toContain('Storm Warning');
      expect(text).not.toContain('Sturmwarnung');

      // Expired warning dropped entirely.
      expect(text).not.toContain('Expired Heat Warning');

      // Supersession: the original is dropped, the Update survives.
      expect(text).not.toContain('Original Flood Watch');
      expect(text).toContain('Updated Flood Warning');

      // Only the two surviving warnings are counted.
      expect(text).toContain('2 active warnings for Germany');

      // Attribution footer (MeteoAlarm licence terms: EUMETNET + national service).
      expect(text).toContain('EUMETNET – MeteoAlarm');
      expect(text).toContain('Deutscher Wetterdienst');
    });
  });

  describe('MSC GeoMet (Canada)', () => {
    it('filters an ended feature and renders the ECCC attribution footer', async () => {
      const geoMetService = new GeoMetService();
      const active = buildFeature();
      const ended = buildFeature({
        alert_type: 'warning',
        alert_name_en: 'Rainfall Warning',
        status_en: 'ended',
        feature_id: 'ended-1'
      });
      stubSuccess(geoMetService, geoMetCollection([active, ended]));

      const result = await handleGetAlerts(
        { latitude: 43.6532, longitude: -79.3832 }, // Toronto
        UNUSED as NOAAService,
        UNUSED as LocationStore,
        UNUSED as GeocodingService,
        undefined,
        geoMetService,
        fakeNominatim('ca')
      );

      expect(result.content).toHaveLength(1);
      const text = result.content[0].text as string;

      expect(text).toContain('# Weather Alerts — Canada');
      expect(text).toContain('Heat Warning');
      expect(text).toContain('City of Toronto');
      expect(text).not.toContain('Rainfall Warning');

      expect(text).toContain('Environment and Climate Change Canada (MSC GeoMet)');
    });

    it('renders the clean "No active weather alerts" message for a numberMatched: 0 body', async () => {
      const geoMetService = new GeoMetService();
      stubSuccess(geoMetService, geoMetCollection([], 0));

      const result = await handleGetAlerts(
        { latitude: 45.4215, longitude: -75.6972 }, // Ottawa
        UNUSED as NOAAService,
        UNUSED as LocationStore,
        UNUSED as GeocodingService,
        undefined,
        geoMetService,
        fakeNominatim('ca')
      );

      const text = result.content[0].text as string;
      expect(text).toContain('No active weather alerts for this area.');
      expect(text).toContain('Environment and Climate Change Canada (MSC GeoMet)');
    });
  });
});

// ---------------------------------------------------------------------------
// Block 2 — live smoke test (tolerant of network flake)
// ---------------------------------------------------------------------------

describe('International alerts — live smoke test (tolerant of network flake)', () => {
  it('fetches a real MeteoAlarm country feed (United Kingdom)', async (ctx) => {
    const meteoAlarmService = new MeteoAlarmService();

    let warnings: MeteoAlarmWarning[] | undefined;
    try {
      warnings = await meteoAlarmService.getWarnings('gb');
    } catch (error) {
      // Skip only on MeteoAlarm's own fixed transport messages (G9); rethrow
      // everything else, a refused feed shape included.
      if (isMeteoAlarmTransportFailure(error)) {
        skipUnverified(
          ctx,
          `MeteoAlarm feed: transport failure (${error instanceof Error ? error.message : String(error)})`
        );
      }
      throw error;
    }
    if (warnings === undefined) {
      throw new Error('MeteoAlarm getWarnings resolved to undefined');
    }

    expect(Array.isArray(warnings)).toBe(true);
    console.log('\n=== Live MeteoAlarm smoke test: gb feed ===');
    console.log(`${warnings.length} warning(s) returned`);
    if (warnings.length === 0) {
      console.log('Empty upstream: no active warnings, so the per-warning field checks did not run.');
    }
    for (const warning of warnings) {
      expect(typeof warning.identifier).toBe('string');
      expect(warning.identifier.length).toBeGreaterThan(0);
      expect(Array.isArray(warning.areaDesc)).toBe(true);
    }
  });

  it('reads the Dutch short list and its documents', async (ctx) => {
    const service = new MeteoAlarmService();
    let list: MeteoAlarmWarningList | undefined;
    // Before the call: the service judges the list's age on arrival, and the documents take time after it
    const askedAt = Date.now();
    try {
      list = await service.getWarnings('nl');
    } catch (error) {
      if (isMeteoAlarmTransportFailure(error)) {
        skipUnverified(ctx, `MeteoAlarm list (nl): transport failure (${error instanceof Error ? error.message : String(error)})`);
      }
      throw error;
    }

    console.log('\n=== Live MeteoAlarm smoke test: nl short list ===');
    const unread = list.unreadableCount ?? 0;
    const outcomeText = `${JSON.stringify(list.documentOutcomes)}, unread=${unread}, updated=${list.listUpdated}`;
    console.log(`${list.length} warning(s) in force; ${outcomeText}`);

    const age = askedAt - Date.parse(list.listUpdated ?? '');
    expect(age).toBeLessThan(3 * 3_600_000);

    // One bad document is the publisher's and is already counted in the answer (G33); none loaded is ours.
    const verdict = capDocumentSmokeVerdict(list.documentOutcomes, unread);
    if (verdict === 'transport') {
      skipUnverified(ctx, `MeteoAlarm list (nl): no document loaded (${outcomeText})`);
    }
    expect(verdict, outcomeText).toBe('pass');

    if (list.length === 0) {
      console.log('Empty upstream: no active warnings, so the per-warning field checks did not run.');
    }
    for (const warning of list) {
      expect(warning.identifier.length).toBeGreaterThan(0);
      expect(Array.isArray(warning.areaDesc)).toBe(true);
    }
  });

  it('fetches real MSC GeoMet alerts for a bbox with known coverage (Toronto)', async (ctx) => {
    const geoMetService = new GeoMetService();

    let alerts: GeoMetAlertFeature[] | undefined;
    try {
      alerts = await geoMetService.getAlerts(43.6532, -79.3832);
    } catch (error) {
      // Skip only on GeoMet's own fixed transport messages (G9); rethrow
      // everything else, a refused collection shape and a 4xx included.
      if (isGeoMetTransportFailure(error)) {
        skipUnverified(
          ctx,
          `GeoMet feed: transport failure (${error instanceof Error ? error.message : String(error)})`
        );
      }
      throw error;
    }
    if (alerts === undefined) {
      throw new Error('GeoMet getAlerts resolved to undefined');
    }

    expect(Array.isArray(alerts)).toBe(true);
    console.log('\n=== Live GeoMet smoke test: Toronto bbox ===');
    console.log(`${alerts.length} alert(s) returned`);
    if (alerts.length === 0) {
      console.log('Empty upstream: no active alerts, so the per-alert field checks did not run.');
    }
    for (const alert of alerts) {
      expect(alert.type).toBe('Feature');
      expect(typeof alert.properties).toBe('object');
    }
  });

  it('fetches real Environment Canada marine zones for a point in the Strait of Georgia', async (ctx) => {
    const geoMetService = new GeoMetService();

    let zones: GeoMetMarineFeature[] | undefined;
    try {
      zones = await geoMetService.getMarineZones(49.2, -123.7);
    } catch (error) {
      // Skip only on GeoMet's own fixed transport messages (G9); rethrow
      // everything else, a refused collection shape and an incomplete page included.
      if (isGeoMetTransportFailure(error)) {
        skipUnverified(
          ctx,
          `GeoMet marine collection: transport failure (${error instanceof Error ? error.message : String(error)})`
        );
      }
      throw error;
    }
    if (zones === undefined) {
      throw new Error('GeoMet getMarineZones resolved to undefined');
    }

    // The Strait of Georgia zone always exists, so an empty list is a finding, not a quiet sea.
    expect(zones.length).toBeGreaterThan(0);
    console.log('\n=== Live GeoMet marine smoke test: Strait of Georgia (49.20, -123.70) ===');
    let eventCount = 0;
    for (const zone of zones) {
      const properties = zone.properties as {
        lastUpdated?: unknown;
        area?: { value?: { en?: unknown } };
        warnings?: { locations?: unknown };
      };
      // The zone name the section prints (I7): properties.area.value.en.
      expect(typeof properties.area?.value?.en).toBe('string');
      expect(['Polygon', 'MultiPolygon']).toContain(zone.geometry?.type);
      expect(typeof properties.lastUpdated).toBe('string');
      expect(Number.isFinite(Date.parse(properties.lastUpdated as string))).toBe(true);
      // The outline the matcher reads (a damaged one is a refusal, so a renamed field would surface here).
      expect(Array.isArray((zone.geometry as { coordinates?: unknown } | null | undefined)?.coordinates)).toBe(true);
      const locations = properties.warnings?.locations;
      expect(Array.isArray(locations)).toBe(true);
      for (const location of locations as Array<{ name?: { en?: unknown }; events?: unknown }>) {
        expect(Array.isArray(location.events)).toBe(true);
        expect(typeof location.name?.en).toBe('string');
        for (const event of location.events as Array<{ name?: { en?: unknown }; status?: { en?: unknown } }>) {
          eventCount += 1;
          expect(typeof event.name?.en).toBe('string');
          expect(typeof event.status?.en).toBe('string');
        }
      }
      console.log(
        `${String(properties.area?.value?.en)}: ${(locations as unknown[]).length} part(s), updated ${String(properties.lastUpdated)}`
      );
    }
    // The real matcher places the point in the Strait of Georgia zone.
    expect(matchMarineZones(49.2, -123.7, zones).map(zone => zone.name)).toContain('Strait of Georgia');
    if (eventCount === 0) {
      console.log('Empty upstream: no warning events listed, so the per-event field checks did not run.');
    } else {
      console.log(`${eventCount} event(s) checked`);
    }
  });
});
