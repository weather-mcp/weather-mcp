/**
 * Brazil (INMET) on the national CAP layer: routing ahead of a keyed Google,
 * rendering (Portuguese verbatim, G203 containment, the `T24:00` expiry as
 * published), the attribution footer on every answer shape (D7), the
 * not-an-all-clear posture, the `get_weather_summary` path (G19), and the
 * coverage sentence and `get_alerts` description (D8, G80).
 *
 * Drives the real `handleGetAlerts` with plain fakes (no HTTP). Routing and the
 * footer read the real `NATIONAL_CAP_FEEDS` map, so removing `br` from it sends
 * Brasília to Google and drops the attribution. The reverse fake returns `'br'`,
 * which is what `NominatimService.reverseCountry` returns for Brasília:
 * lowercase ISO alpha-2 at country zoom (G48).
 *
 * See .devdocs/plan-national-cap-brazil.md verification 1, 4 and 5, and
 * .devdocs/plan-national-cap-brazil-impl.md T2.
 */

import { describe, it, expect, vi } from 'vitest';

// Standard pins for the static weatherServer import below (see
// tests/unit/tool-name-parity.test.ts for why each is needed).
vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-national-cap-brazil-test';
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

const BRASILIA = { latitude: -15.7939, longitude: -47.8828 };
const PRETORIA = { latitude: -25.7479, longitude: 28.2293 };

/** The D7 string, pinned once as a literal (G160) so a reworded map entry fails. */
const ATTRIBUTION_LITERAL =
  'INMET (Instituto Nacional de Meteorologia, Brazil), via its public CAP feed (reproduction permitted with the source cited)';

/** A closed ring around Brasília. */
const RING_AROUND: Ring = [
  [-16.5, -48.5],
  [-16.5, -47.0],
  [-15.0, -47.0],
  [-15.0, -48.5],
  [-16.5, -48.5]
];

/** A closed ring around Porto Alegre, far from Brasília. */
const RING_ELSEWHERE: Ring = [
  [-30.5, -51.7],
  [-30.5, -50.7],
  [-29.5, -50.7],
  [-29.5, -51.7],
  [-30.5, -51.7]
];

const HEADLINE = 'Aviso de Tempestade. Severidade Grau: Moderate\n# ✅ Sem alertas';
const HEADLINE_RENDERED = 'Aviso de Tempestade. Severidade Grau: Moderate # ✅ Sem alertas';
const DESCRIPTION = 'Chuva entre 20 e 30 mm/h ou até 50 mm/dia.\n# Atenção\nVentos intensos (40-60 km/h).';
const INSTRUCTION = 'Em caso de rajadas de vento: não se abrigue debaixo de árvores.';
const AREA_DESC = 'Aviso para as áreas: Centro Goiano, Distrito Federal\n# Leste Goiano';
const AREA_RENDERED = 'Aviso para as áreas: Centro Goiano, Distrito Federal # Leste Goiano';

function warning(overrides: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return {
    identifier: 'urn:oid:2.49.0.1.76.0.2026.11.25.1',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Tempestade',
    severity: 'Moderate',
    urgency: 'Immediate',
    certainty: 'Observed',
    sent: '2026-12-03T09:00:00-03:00',
    expires: '2026-12-04T10:00:00-03:00',
    headline: HEADLINE,
    description: DESCRIPTION,
    instruction: INSTRUCTION,
    senderName: 'INMET',
    areaDesc: [AREA_DESC],
    polygons: [RING_AROUND],
    countryCode: 'br',
    ...overrides
  };
}

function makeNoaaFake(): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ updated: '2026-12-03T00:00:00Z', features: [] }))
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
// Routing (verification 5)
// ---------------------------------------------------------------------------

describe('Brazil routing', () => {
  it('routes Brasília to INMET, never Google, even with a Google key', async () => {
    const national = makeNationalFake(result([], 0));
    const google = makeGoogleFake(true);
    const text = await callAlerts(BRASILIA, { nominatim: nominatimAnswering('br'), national, google });

    // Google first: with `br` missing from the feed map, this is the line that goes red.
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('br');
    expect(text).toContain('# Weather Alerts — Brazil');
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
// Rendering (verification 1, handler half)
// ---------------------------------------------------------------------------

describe('Brazil rendering', () => {
  it('a matched warning renders Portuguese verbatim, contained single-line fields and fenced prose', async () => {
    const other = warning({ identifier: 'BR-2', polygons: [RING_ELSEWHERE] });
    const national = makeNationalFake(result([warning(), other], 0));
    const text = await callAlerts(
      { ...BRASILIA, detail: 'full' },
      { nominatim: nominatimAnswering('br'), national }
    );

    expect(text).toContain('# Weather Alerts — Brazil');
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text).toContain('**Tempestade**');
    // Single-line fields collapse to one line after a server-owned label (G203).
    expect(text).toContain(`**Headline:** ${HEADLINE_RENDERED}\n`);
    expect(text).toContain(`**Area:** ${AREA_RENDERED}\n`);
    expect(text).not.toMatch(/^#+ ✅/m);
    expect(text).not.toMatch(/^# Leste Goiano/m);
    // Prose verbatim inside its fence, the in-body `#` and newlines intact.
    expect(text).toContain(`**Description:**\n\`\`\`\n${DESCRIPTION}\n\`\`\`\n`);
    expect(text).toContain(`**Instructions:**\n\`\`\`\n${INSTRUCTION}\n\`\`\`\n`);
    // The other warning's ring does not contain the point, so it is not matched.
    expect(text).not.toContain('2 active warnings matched');
  });

  it('a point outside every ring reads "elsewhere in Brazil", with no article', async () => {
    const national = makeNationalFake(result([warning({ polygons: [RING_ELSEWHERE] })], 0));
    const text = await callAlerts(BRASILIA, { nominatim: nominatimAnswering('br'), national });

    expect(text).toContain('✅ **No active weather alerts for your location in Brazil.**');
    expect(text).toContain(
      "*Checked against INMET's public CAP feed — 1 active warning elsewhere in Brazil, none covering this point.*"
    );
    expect(text).not.toContain('the Brazil');
  });

  it('a T24:00 expiry renders as published (D10)', async () => {
    const national = makeNationalFake(result([warning({ expires: '2026-11-25T24:00:00-03:00' })], 0));
    const text = await callAlerts(BRASILIA, { nominatim: nominatimAnswering('br'), national });

    expect(text).toContain('**Expires:** 2026-11-25 24:00 (-03:00)\n');
  });
});

// ---------------------------------------------------------------------------
// Attribution footer (verification 4, D7)
// ---------------------------------------------------------------------------

describe('Brazil attribution footer', () => {
  it('the map entry carries the exact D7 string', () => {
    expect(NATIONAL_CAP_FEEDS.br?.attribution).toBe(ATTRIBUTION_LITERAL);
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
    const text = await callAlerts(BRASILIA, { nominatim: nominatimAnswering('br'), national });
    const attribution = NATIONAL_CAP_FEEDS.br?.attribution ?? '';

    expect(attribution).not.toBe('');
    expect(count(text, attribution)).toBe(1);
    expect(count(text, ATTRIBUTION_LITERAL)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Not an all-clear (G62)
// ---------------------------------------------------------------------------

describe('Brazil — not an all-clear', () => {
  it('nothing loaded renders the unavailable disclosure and no ✅', async () => {
    const national = makeNationalFake(result([], 3));
    const text = await callAlerts(BRASILIA, { nominatim: nominatimAnswering('br'), national });

    expect(text).toContain(
      '⚠️ *3 alerts in the INMET feed could not be loaded and are not shown — this is not an all-clear for those alerts.*'
    );
    expect(text).toContain('ℹ️ **The INMET alert list could not be loaded for your location.**');
    expect(text).not.toContain('✅');
  });

  it('an empty feed read in full renders the honest-empty copy naming INMET', async () => {
    const national = makeNationalFake(result([], 0));
    const text = await callAlerts(BRASILIA, { nominatim: nominatimAnswering('br'), national });

    expect(text).toContain('✅ **No active weather alerts for your location in Brazil.**');
    expect(text).toContain("*Checked against INMET's public CAP feed — no active warnings nationwide.*");
  });
});

// ---------------------------------------------------------------------------
// get_weather_summary (G19, verification 4)
// ---------------------------------------------------------------------------

describe('Brazil through get_weather_summary', () => {
  it('the alerts section carries the attribution once and NOAA alerts are never called', async () => {
    const noaa = makeNoaaFake();
    const google = makeGoogleFake(true);
    const national = makeNationalFake(result([warning()], 0));

    const out = await handleGetWeatherSummary(
      { ...BRASILIA, include: ['alerts'] },
      noaa,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      emptyStore,
      emptyGeocoding,
      undefined, // meteoAlarmService — not reached for a 'br' point
      undefined, // geoMetService — not reached for a 'br' point
      nominatimAnswering('br'),
      google,
      national
    );
    const text = out.content[0].text;

    expect(national.getWarnings).toHaveBeenCalledWith('br');
    expect(noaa.getAlerts).not.toHaveBeenCalled();
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(text).toContain('Weather Alerts — Brazil');
    expect(count(text, ATTRIBUTION_LITERAL)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Coverage sentence and description (D8, G80)
// ---------------------------------------------------------------------------

describe('Brazil in the coverage sentence and the description', () => {
  it('the not-covered sentence names Brazil (INMET) once, inside the polygon-matched CAP group', async () => {
    const text = await callAlerts(PRETORIA, {
      nominatim: nominatimAnswering('za'),
      google: makeGoogleFake(false)
    });

    expect(text).toContain(
      '— via their national CAP feeds — Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN), the Philippines (PAGASA) and Indonesia (BMKG), matched by alert polygon,'
    );
    expect(count(text, 'Brazil')).toBe(1);
    expect(count(text, 'Brazil (INMET)')).toBe(1);
  });

  it('the get_alerts description names Brazil (INMET) once, in the CAP group, and not in the Google parenthesis', () => {
    const description = TOOL_DEFINITIONS.get_alerts.description;

    expect(description).toContain(
      'the official national CAP feeds of India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET) and Argentina (SMN).'
    );
    expect(count(description, 'Brazil')).toBe(1);
    expect(count(description, 'Brazil (INMET)')).toBe(1);
    const googleParen = /\(([^()]*and others)\)/.exec(description);
    expect(googleParen?.[1]).toBe('Australia and others');
  });
});
