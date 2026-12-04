/**
 * Alert-handler shape hardening (row 195): one bad field degrades that field, never the answer.
 *
 * Design: `.devdocs/plan-alert-shape-hardening.md` §1-2. Implementation plan: task T1.
 *
 * - A whitespace-only saved `country_code` names no country, so the not-covered sentence
 *   reads "for this location." rather than "for .".
 * - A GeoMet `alert_type` that is not a string reads as absent: rank 4, the default emoji,
 *   no type suffix, counted under `Other`. The alert still renders (G4's spirit).
 * - A Google `safetyRecommendations` that is not an array reads as absent: no
 *   recommendations line, and the alert still renders (G197).
 *
 * Both paths are driven through their handler entry, and through `get_weather_summary`,
 * which calls the same handler with its own arguments (G19). Services are plain fakes at
 * the seams `tests/unit/alert-text-containment.test.ts` uses; the pattern is copied, not
 * imported.
 */

import { describe, it, expect, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { GeoMetAlertFeature } from '../../src/types/geomet.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const SYDNEY = { latitude: -33.87, longitude: 151.21 };

type Result = { content: Array<{ type: string; text: string }>; isError?: boolean };

const emptyStore = { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;

function noaaFake(): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: 'UTC' } }] })),
    getAlerts: vi.fn(async () => ({ updated: '2026-12-03T00:00:00Z', features: [] }))
  } as unknown as NOAAService;
}

function nominatimFake(country: string): NominatimService {
  return { reverseCountry: vi.fn(async () => country) } as unknown as NominatimService;
}

function nominatimFailing(): NominatimService {
  return {
    reverseCountry: vi.fn(async () => {
      throw new Error('lookup down');
    })
  } as unknown as NominatimService;
}

function geoMetFake(features: GeoMetAlertFeature[]): GeoMetService {
  return { getAlerts: vi.fn(async () => features) } as unknown as GeoMetService;
}

function googleFake(alerts: GoogleWeatherAlert[]): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => true),
    getPublicAlerts: vi.fn(async () => ({ alerts, covered: true }))
  } as unknown as GoogleWeatherService;
}

/** A store holding one saved location, `home`, at Sydney with the given country code. */
function savedStore(countryCode: string): LocationStore {
  const entry = { name: 'Sydney', latitude: SYDNEY.latitude, longitude: SYDNEY.longitude, country_code: countryCode };
  return {
    get: vi.fn((alias: string) => (alias === 'home' ? entry : undefined)),
    getAll: vi.fn(() => ({ home: entry }))
  } as unknown as LocationStore;
}

function textOf(result: Result): string {
  expect(result.isError).toBeUndefined();
  expect(result.content).toHaveLength(1);
  return result.content[0].text;
}

// ---------------------------------------------------------------------------
// 1 — notCoveredResult names no empty region
// ---------------------------------------------------------------------------

const NOT_COVERED_FALLBACK = 'Weather alerts are not yet available for this location.';

describe('not-covered sentence with a whitespace-only saved country code', () => {
  it.each([
    ['two spaces', '  '],
    ['a tab', '\t']
  ])('falls back to "this location" for %s', async (_label, code) => {
    const text = textOf(
      await handleGetAlerts({ location_name: 'home' }, noaaFake(), savedStore(code), emptyGeocoding)
    );
    expect(text).toContain(NOT_COVERED_FALLBACK);
    expect(text).not.toContain('not yet available for .');
  });

  it('names the country for a valid code (control)', async () => {
    const text = textOf(
      await handleGetAlerts({ location_name: 'home' }, noaaFake(), savedStore('AU'), emptyGeocoding)
    );
    expect(text).toContain('Weather alerts are not yet available for Australia.');
    expect(text).not.toContain(NOT_COVERED_FALLBACK);
  });
});

// ---------------------------------------------------------------------------
// 2a — GeoMet alert_type of the wrong JSON type
// ---------------------------------------------------------------------------

/**
 * The valid warning is the oldest, so recency alone would sort it last; it renders first
 * only because its type ranks it. The bad features are newest first in declaration order.
 */
function geoMetFeatures(): GeoMetAlertFeature[] {
  const feature = (alertType: unknown, name: string, published: string): GeoMetAlertFeature => ({
    type: 'Feature',
    properties: {
      alert_type: alertType as string,
      alert_name_en: name,
      publication_datetime: published,
      alert_text_en: `Text of ${name}.`
    }
  });
  return [
    feature(7, 'Number type alert', '2026-12-03T05:00:00Z'),
    feature({}, 'Object type alert', '2026-12-03T04:00:00Z'),
    feature(null, 'Null type alert', '2026-12-03T03:00:00Z'),
    feature(['warning'], 'Array type alert', '2026-12-03T02:00:00Z'),
    feature('warning', 'Snowfall warning', '2026-12-03T01:00:00Z')
  ];
}

const BAD_GEOMET_NAMES = ['Number type alert', 'Object type alert', 'Null type alert', 'Array type alert'];

async function runGeoMet(detail: 'summary' | 'standard' | 'full'): Promise<string> {
  return textOf(
    await handleGetAlerts(
      { ...TORONTO, detail },
      noaaFake(),
      emptyStore,
      emptyGeocoding,
      undefined,
      geoMetFake(geoMetFeatures()),
      nominatimFake('ca')
    )
  );
}

describe('GeoMet alert_type that is not a string', () => {
  for (const detail of ['standard', 'full'] as const) {
    it(`renders every alert, unranked and unlabelled, at detail "${detail}"`, async () => {
      const text = await runGeoMet(detail);
      const lines = text.split('\n');

      expect(text).toContain('**5 active alerts found**');
      const warningIndex = lines.indexOf('🔶 **Snowfall warning** (warning)');
      expect(warningIndex).toBeGreaterThan(-1);

      for (const name of BAD_GEOMET_NAMES) {
        const index = lines.indexOf(`⚪ **${name}**`);
        expect(index, name).toBeGreaterThan(warningIndex);
        expect(text).toContain(`Text of ${name}.`);
      }
      // Newest first among the equally ranked bad ones.
      const badOrder = BAD_GEOMET_NAMES.map(name => lines.indexOf(`⚪ **${name}**`));
      expect([...badOrder].sort((a, b) => a - b)).toEqual(badOrder);

      expect(text).not.toContain('(7)');
      expect(text).not.toContain('[object Object]');
    });
  }

  it('counts the bad ones under Other at detail "summary"', async () => {
    const text = await runGeoMet('summary');
    expect(text).toContain('**By type:** Warning: 1 | Other: 4\n');
  });
});

// ---------------------------------------------------------------------------
// 2a' — GeoMet alert_type naming an Object.prototype member (diff review C2, G117)
// ---------------------------------------------------------------------------

/**
 * Ten newer alerts whose type names an inherited member, then one older valid warning. An
 * inherited rank would sort the warning past the standard cap of ten; an own-key lookup ranks
 * the ten at 4 and the warning first.
 */
function inheritedTypeFeatures(alertType: string): GeoMetAlertFeature[] {
  const features: GeoMetAlertFeature[] = [];
  for (let i = 0; i < 10; i++) {
    features.push({
      type: 'Feature',
      properties: {
        alert_type: alertType,
        alert_name_en: `Unknown type ${i}`,
        publication_datetime: `2026-12-03T${String(12 + i).padStart(2, '0')}:00:00Z`,
        alert_text_en: `Text of unknown type ${i}.`
      }
    });
  }
  features.push({
    type: 'Feature',
    properties: {
      alert_type: 'warning',
      alert_name_en: 'Snowfall warning',
      publication_datetime: '2026-12-03T01:00:00Z',
      alert_text_en: 'Text of Snowfall warning.'
    }
  });
  return features;
}

describe('GeoMet alert_type naming an inherited object member', () => {
  for (const alertType of ['constructor', '__proto__']) {
    it(`"${alertType}" ranks as unknown, so the older warning renders first at detail "standard"`, async () => {
      const text = textOf(
        await handleGetAlerts(
          { ...TORONTO, detail: 'standard' },
          noaaFake(),
          emptyStore,
          emptyGeocoding,
          undefined,
          geoMetFake(inheritedTypeFeatures(alertType)),
          nominatimFake('ca')
        )
      );
      const lines = text.split('\n');
      expect(text).toContain('**11 active alerts found**');
      const warningIndex = lines.indexOf('🔶 **Snowfall warning** (warning)');
      expect(warningIndex).toBeGreaterThan(-1);
      const firstUnknown = lines.findIndex((l) => l.includes('**Unknown type '));
      expect(firstUnknown).toBeGreaterThan(warningIndex);
    });
  }
});

// ---------------------------------------------------------------------------
// 2b — Google safetyRecommendations of the wrong JSON type
// ---------------------------------------------------------------------------

function googleAlert(safetyRecommendations: unknown): GoogleWeatherAlert {
  return {
    alertTitle: 'Severe heat warning',
    eventType: 'HEAT',
    description: 'Temperatures above 40 degrees are expected.',
    severity: 'SEVERE',
    safetyRecommendations: safetyRecommendations as GoogleWeatherAlert['safetyRecommendations']
  };
}

async function runGoogle(safetyRecommendations: unknown): Promise<string> {
  return textOf(
    await handleGetAlerts(
      { ...SYDNEY, detail: 'full' },
      noaaFake(),
      emptyStore,
      emptyGeocoding,
      undefined,
      undefined,
      nominatimFake('au'),
      googleFake([googleAlert(safetyRecommendations)])
    )
  );
}

describe('Google safetyRecommendations that is not an array', () => {
  it.each([
    ['a string', 'Stay indoors'],
    ['an object', { directive: 'x' }],
    ['a number', 42]
  ])('renders the alert without a recommendations line for %s', async (_label, value) => {
    const text = await runGoogle(value);
    expect(text).toContain('**Severe heat warning**');
    expect(text).toContain('Temperatures above 40 degrees are expected.');
    expect(text).not.toContain('**Safety recommendations:**');
  });

  it('renders the recommendations line for a valid array (control)', async () => {
    const text = await runGoogle([{ directive: 'Stay indoors', subtext: 'Keep cool.' }]);
    expect(text).toContain('**Safety recommendations:**\n- **Recommendation:** Stay indoors Keep cool.\n');
  });
});

// ---------------------------------------------------------------------------
// get_weather_summary's alerts section (G19: same handler, the summary's own arguments)
// ---------------------------------------------------------------------------

async function runSummary(
  args: Record<string, unknown>,
  store: LocationStore,
  geoMetService: GeoMetService | undefined,
  nominatimService: NominatimService
): Promise<string> {
  return textOf(
    await handleGetWeatherSummary(
      { ...args, include: ['alerts'] },
      noaaFake(),
      {} as never,
      {} as never,
      store,
      emptyGeocoding,
      undefined,
      geoMetService,
      nominatimService
    )
  );
}

describe("get_weather_summary's alerts section", () => {
  it('renders a GeoMet answer with a numeric alert_type at its default detail', async () => {
    const text = await runSummary({ ...TORONTO }, emptyStore, geoMetFake(geoMetFeatures()), nominatimFake('ca'));
    expect(text).not.toContain('(unavailable)');
    expect(text).toContain('# Weather Alerts — Canada');
    expect(text).toContain('**By type:** Warning: 1 | Other: 4\n');
  });

  it('renders a GeoMet answer with a numeric alert_type at detail "standard"', async () => {
    const text = await runSummary(
      { ...TORONTO, detail: 'standard' },
      emptyStore,
      geoMetFake(geoMetFeatures()),
      nominatimFake('ca')
    );
    expect(text).not.toContain('(unavailable)');
    expect(text).toContain('⚪ **Number type alert**\n');
  });

  // The summary forwards bare coordinates and passes the saved code as the known
  // country, read in step 1 as get_alerts reads it. A blank code counts as absent
  // there (codex-B1), so the reverse lookup runs, fails here, and the box fallback
  // finds no coverage at this point.
  it('names no empty region for a whitespace-only saved country code', async () => {
    const text = await runSummary({ location_name: 'home' }, savedStore('  '), undefined, nominatimFailing());
    expect(text).not.toContain('(unavailable)');
    expect(text).toContain(NOT_COVERED_FALLBACK);
    expect(text).not.toContain('not yet available for .');
  });

  it('names the country for a valid saved code (control)', async () => {
    const text = await runSummary({ location_name: 'home' }, savedStore('AU'), undefined, nominatimFailing());
    expect(text).toContain('Weather alerts are not yet available for Australia.');
  });
});
