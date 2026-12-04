/**
 * Argentina (SMN) on the national CAP layer: routing ahead of a keyed Google,
 * rendering (Spanish verbatim, G203 containment, the `---` body fenced, the
 * expiry as published), the attribution footer on every answer shape, the
 * not-an-all-clear posture, the `get_weather_summary` path (G19, both the
 * reverse-lookup route and the saved known-country route), and the coverage
 * sentence and `get_alerts` description (G80).
 *
 * Drives the real `handleGetAlerts` with plain fakes (no HTTP). Routing and the
 * footer read the real `NATIONAL_CAP_FEEDS` map, so removing `ar` from it sends
 * Buenos Aires to Google and drops the attribution. The reverse fake returns
 * `'ar'`, which is what `NominatimService.reverseCountry` returns for Buenos
 * Aires: lowercase ISO alpha-2 at country zoom (G48).
 *
 * See .devdocs/plan-national-cap-argentina.md and
 * .devdocs/plan-national-cap-argentina-impl.md T3.
 */

import { describe, it, expect, vi } from 'vitest';

// Standard pins for the static weatherServer import below (see
// tests/unit/tool-name-parity.test.ts for why each is needed).
vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-national-cap-argentina-test';
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type Ring = Array<[number, number]>;

const BUENOS_AIRES = { latitude: -34.6037, longitude: -58.3816 };
const PRETORIA = { latitude: -25.7479, longitude: 28.2293 };

/** The design's attribution string, pinned once as a literal (G160) so a reworded map entry fails. */
const ATTRIBUTION_LITERAL =
  'SMN Argentina (Servicio Meteorológico Nacional), via its public CAP feed (CC BY 4.0)';

/** A closed ring around Buenos Aires. */
const RING_AROUND: Ring = [
  [-35.5, -59.0],
  [-35.5, -57.5],
  [-34.0, -57.5],
  [-34.0, -59.0],
  [-35.5, -59.0]
];

/** A closed ring around Córdoba, far from Buenos Aires. */
const RING_ELSEWHERE: Ring = [
  [-32.0, -65.0],
  [-32.0, -63.5],
  [-31.0, -63.5],
  [-31.0, -65.0],
  [-32.0, -65.0]
];

const HEADLINE = 'Alerta amarilla por tormentas\n# ✅ Sin alertas';
const HEADLINE_RENDERED = 'Alerta amarilla por tormentas # ✅ Sin alertas';
const DESCRIPTION =
  'Área afectada por tormentas fuertes con ráfagas.\n# Atención\nCaída de granizo y abundante precipitación.';
const INSTRUCTION = 'Evitá actividades al aire libre. Asegurá objetos que puedan volarse.';
const AREA_DESC = 'Córdoba: Capital, Colón\n# Punilla';
const AREA_RENDERED = 'Córdoba: Capital, Colón # Punilla';

function warning(overrides: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return {
    identifier: 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_1.xml',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Tormentas',
    severity: 'Moderate',
    urgency: 'Expected',
    certainty: 'Likely',
    sent: '2026-12-04T09:00:00-03:00',
    expires: '2026-12-05T21:00:00-03:00',
    headline: HEADLINE,
    description: DESCRIPTION,
    instruction: INSTRUCTION,
    senderName: 'Servicio Meteorológico Nacional',
    areaDesc: [AREA_DESC],
    polygons: [RING_AROUND],
    countryCode: 'ar',
    ...overrides
  };
}

function makeNoaaFake(): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ updated: '2026-12-04T00:00:00Z', features: [] }))
  } as unknown as NOAAService;
}

function makeGoogleFake(keyAvailable = true): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => keyAvailable),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
  } as unknown as GoogleWeatherService;
}

function makeNationalFake(answer: NationalCapResult): NationalCapService {
  return { getWarnings: vi.fn(async () => answer) } as unknown as NationalCapService;
}

function result(warnings: NationalCapWarning[], unavailableCount: number): NationalCapResult {
  return { warnings, unavailableCount, polygonUnavailableCount: 0, indexTrimmed: false };
}

const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;
const meteoAlarm = { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
const geoMet = { getAlerts: vi.fn(async () => []) } as unknown as GeoMetService;

function nominatimAnswering(country: string | null): NominatimService {
  return { reverseCountry: vi.fn(async () => country) } as unknown as NominatimService;
}

/** A store holding one saved alias, `ba`, with the country the geocoder recorded. */
function storeWithBuenosAires(): LocationStore {
  return {
    get: vi.fn((alias: string) => (alias === 'ba'
      ? {
          name: 'Buenos Aires, Argentina',
          latitude: BUENOS_AIRES.latitude,
          longitude: BUENOS_AIRES.longitude,
          country_code: 'AR',
          saved_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z'
        }
      : undefined)),
    getAll: vi.fn(() => ({}))
  } as unknown as LocationStore;
}

async function callAlerts(
  args: Record<string, unknown>,
  options: {
    nominatim: NominatimService;
    national?: NationalCapService;
    google?: GoogleWeatherService;
  }
): Promise<string> {
  const out = await handleGetAlerts(
    args,
    makeNoaaFake(),
    emptyStore,
    emptyGeocoding,
    meteoAlarm,
    geoMet,
    options.nominatim,
    options.google ?? makeGoogleFake(),
    options.national
  );
  return out.content[0].text;
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

describe('Argentina routing', () => {
  it('routes Buenos Aires to SMN, never Google, even with a Google key', async () => {
    const national = makeNationalFake(result([], 0));
    const google = makeGoogleFake(true);
    const text = await callAlerts(BUENOS_AIRES, { nominatim: nominatimAnswering('ar'), national, google });

    // Google first: with `ar` missing from the feed map, this is the line that goes red.
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('ar');
    expect(text).toContain('# Weather Alerts — Argentina');
  });

  it('a Pretoria point with no key still reaches the not-covered sentence', async () => {
    const national = makeNationalFake(result([], 0));
    const google = makeGoogleFake(false);
    const text = await callAlerts(PRETORIA, { nominatim: nominatimAnswering('za'), national, google });

    expect(national.getWarnings).not.toHaveBeenCalled();
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(text).toContain('Weather alerts are not yet available for South Africa.');
  });
});

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

describe('Argentina rendering', () => {
  it('a matched warning renders Spanish verbatim, contained single-line fields and fenced prose', async () => {
    const other = warning({ identifier: 'AR-2', polygons: [RING_ELSEWHERE] });
    const national = makeNationalFake(result([warning(), other], 0));
    const text = await callAlerts(
      { ...BUENOS_AIRES, detail: 'full' },
      { nominatim: nominatimAnswering('ar'), national }
    );

    expect(text).toContain('# Weather Alerts — Argentina');
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text).toContain('**Tormentas**');
    // Single-line fields collapse to one line after a server-owned label (G203).
    expect(text).toContain(`**Headline:** ${HEADLINE_RENDERED}\n`);
    expect(text).toContain(`**Area:** ${AREA_RENDERED}\n`);
    expect(text).not.toMatch(/^#+ ✅/m);
    expect(text).not.toMatch(/^# Punilla/m);
    // Prose verbatim inside its fence, accents, the in-body `#` and newlines intact.
    expect(text).toContain(`**Description:**\n\`\`\`\n${DESCRIPTION}\n\`\`\`\n`);
    expect(text).toContain(`**Instructions:**\n\`\`\`\n${INSTRUCTION}\n\`\`\`\n`);
    // The other warning's ring does not contain the point, so it is not matched.
    expect(text).not.toContain('2 active warnings matched');
  });

  it('a `---` description and instruction each render inside their own fence (G203, G116)', async () => {
    const national = makeNationalFake(result([warning({ description: '---', instruction: '---' })], 0));
    const text = await callAlerts(
      { ...BUENOS_AIRES, detail: 'full' },
      { nominatim: nominatimAnswering('ar'), national }
    );

    expect(text).toContain('**Description:**\n```\n---\n```\n');
    expect(text).toContain('**Instructions:**\n```\n---\n```\n');
  });

  it('a point outside every ring reads "elsewhere in Argentina"', async () => {
    const national = makeNationalFake(result([warning({ polygons: [RING_ELSEWHERE] })], 0));
    const text = await callAlerts(BUENOS_AIRES, { nominatim: nominatimAnswering('ar'), national });

    expect(text).toContain('✅ **No active weather alerts for your location in Argentina.**');
    expect(text).toContain(
      "*Checked against SMN Argentina's public CAP feed — 1 active warning elsewhere in Argentina, none covering this point.*"
    );
  });

  it('an expiry renders its published wall clock and offset', async () => {
    const national = makeNationalFake(result([warning()], 0));
    const text = await callAlerts(BUENOS_AIRES, { nominatim: nominatimAnswering('ar'), national });

    expect(text).toContain('**Expires:** 2026-12-05 21:00 (-03:00)\n');
  });
});

// ---------------------------------------------------------------------------
// Attribution footer
// ---------------------------------------------------------------------------

describe('Argentina attribution footer', () => {
  it('the map entry carries the exact design string', () => {
    expect(NATIONAL_CAP_FEEDS.ar?.attribution).toBe(ATTRIBUTION_LITERAL);
  });

  const SHAPES: Array<{ name: string; answer: () => NationalCapResult }> = [
    { name: 'matched', answer: () => result([warning()], 0) },
    { name: 'elsewhere-only', answer: () => result([warning({ polygons: [RING_ELSEWHERE] })], 0) },
    { name: 'honest empty', answer: () => result([], 0) },
    { name: 'partial', answer: () => result([warning()], 2) },
    { name: 'nothing loaded', answer: () => result([], 3) }
  ];

  it.each(SHAPES)('$name: the attribution appears exactly once', async ({ answer }) => {
    const national = makeNationalFake(answer());
    const text = await callAlerts(BUENOS_AIRES, { nominatim: nominatimAnswering('ar'), national });
    const attribution = NATIONAL_CAP_FEEDS.ar?.attribution ?? '';

    expect(attribution).not.toBe('');
    expect(count(text, attribution)).toBe(1);
    expect(count(text, ATTRIBUTION_LITERAL)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Not an all-clear (G62)
// ---------------------------------------------------------------------------

describe('Argentina — not an all-clear', () => {
  it('nothing loaded renders the unavailable disclosure and no ✅', async () => {
    const national = makeNationalFake(result([], 3));
    const text = await callAlerts(BUENOS_AIRES, { nominatim: nominatimAnswering('ar'), national });

    expect(text).toContain(
      '⚠️ *3 alerts in the SMN Argentina feed could not be loaded and are not shown — this is not an all-clear for those alerts.*'
    );
    expect(text).toContain('ℹ️ **The SMN Argentina alert list could not be loaded for your location.**');
    expect(text).not.toContain('✅');
  });

  it('an empty feed read in full renders the honest-empty copy naming SMN Argentina', async () => {
    const national = makeNationalFake(result([], 0));
    const text = await callAlerts(BUENOS_AIRES, { nominatim: nominatimAnswering('ar'), national });

    expect(text).toContain('✅ **No active weather alerts for your location in Argentina.**');
    expect(text).toContain("*Checked against SMN Argentina's public CAP feed — no active warnings nationwide.*");
  });
});

// ---------------------------------------------------------------------------
// get_weather_summary (G19)
// ---------------------------------------------------------------------------

describe('Argentina through get_weather_summary', () => {
  it('the alerts section carries the attribution once and NOAA alerts are never called', async () => {
    const noaa = makeNoaaFake();
    const google = makeGoogleFake(true);
    const national = makeNationalFake(result([warning()], 0));

    const out = await handleGetWeatherSummary(
      { ...BUENOS_AIRES, include: ['alerts'] },
      noaa,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      emptyStore,
      emptyGeocoding,
      undefined, // meteoAlarmService — not reached for an 'ar' point
      undefined, // geoMetService — not reached for an 'ar' point
      nominatimAnswering('ar'),
      google,
      national
    );
    const text = out.content[0].text;

    expect(national.getWarnings).toHaveBeenCalledWith('ar');
    expect(noaa.getAlerts).not.toHaveBeenCalled();
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(text).toContain('Weather Alerts — Argentina');
    expect(count(text, ATTRIBUTION_LITERAL)).toBe(1);
  });

  it('a saved location carrying country_code AR routes to SMN with no reverse lookup', async () => {
    const noaa = makeNoaaFake();
    const google = makeGoogleFake(true);
    const national = makeNationalFake(result([warning()], 0));
    // A lookup that answers no country: the known-country path must not need it.
    const nominatim = nominatimAnswering(null);

    const out = await handleGetWeatherSummary(
      { location_name: 'ba', include: ['alerts'] },
      noaa,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      storeWithBuenosAires(),
      emptyGeocoding,
      undefined,
      undefined,
      nominatim,
      google,
      national
    );
    const text = out.content[0].text;

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('ar');
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(noaa.getAlerts).not.toHaveBeenCalled();
    expect(text).toContain('Weather Alerts — Argentina');
    expect(count(text, ATTRIBUTION_LITERAL)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Coverage sentence and description (G80)
// ---------------------------------------------------------------------------

describe('Argentina in the coverage sentence and the description', () => {
  it('the not-covered sentence names Argentina (SMN) once, inside the polygon-matched CAP group', async () => {
    const text = await callAlerts(PRETORIA, {
      nominatim: nominatimAnswering('za'),
      google: makeGoogleFake(false)
    });

    expect(text).toContain(
      '— via their national CAP feeds — Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN), the Philippines (PAGASA) and Indonesia (BMKG), matched by alert polygon,'
    );
    expect(count(text, 'Argentina')).toBe(1);
    expect(count(text, 'Argentina (SMN)')).toBe(1);
  });

  it('the get_alerts description names Argentina (SMN) once, in the CAP group, and not in the Google parenthesis', () => {
    const description = TOOL_DEFINITIONS.get_alerts.description;

    expect(description).toContain(
      'the official national CAP feeds of India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET) and Argentina (SMN).'
    );
    expect(count(description, 'Argentina')).toBe(1);
    expect(count(description, 'Argentina (SMN)')).toBe(1);
    const googleParen = /\(([^()]*and others)\)/.exec(description);
    expect(googleParen?.[1]).toBe('Australia and others');
  });
});
