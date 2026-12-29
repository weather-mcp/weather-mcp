/**
 * Mexico on the national CAP layer (SMN-CONAGUA): routing, rendering, the
 * not-an-all-clear posture, the not-covered coverage sentence, the `get_alerts`
 * description, a known MX inside the US box (R2, D3: read as a known country,
 * never through the reverse lookup), and the trim copy of a windowed feed (R6).
 *
 * Drives the real `handleGetAlerts` with plain fakes (no HTTP). The `'mx'` the
 * reverse fake returns is the value `NominatimService.reverseCountry` returns
 * for a Mexican point (lowercase ISO alpha-2 at country zoom; G48).
 *
 * See .devdocs/plan-national-cap-mexico.md §3 and verification 5-6, and
 * .devdocs/plan-national-cap-mexico-impl.md T4 (rev 2: R2, R6).
 */

import { describe, it, expect, vi } from 'vitest';

// Standard pins for the static weatherServer import below (see
// tests/unit/tool-name-parity.test.ts for why each is needed).
vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-national-cap-mexico-test';
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import { isInUS } from '../../src/utils/geography.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { nominatimAnswering, nominatimFailing as failingNominatim } from '../helpers/nominatimFakes.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const MEXICO_CITY = { latitude: 19.4326, longitude: -99.1332 };
/** Inside the `isInUS` box (asserted below), so a known country must win over the box. */
const MONTERREY = { latitude: 25.6866, longitude: -100.3161 };
const NEW_DELHI = { latitude: 28.61, longitude: 77.21 };

/** A ring around Mexico City, closed as CAP requires. */
const RING_AROUND_MEXICO_CITY: Array<[number, number]> = [
  [19.0, -100.0],
  [19.0, -98.5],
  [20.0, -98.5],
  [20.0, -100.0],
  [19.0, -100.0]
];

/** A ring in Sonora, far from every fixture point. */
const RING_SONORA: Array<[number, number]> = [
  [28.0, -111.5],
  [28.0, -110.5],
  [29.0, -110.5],
  [29.0, -111.5],
  [28.0, -111.5]
];

const ATTRIBUTION =
  '*Data source: SMN (Servicio Meteorológico Nacional, CONAGUA), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*';

const SPANISH_DESCRIPTION =
  'Se prevén lluvias intensas con acumulados de 75 a 150 mm.\n# Atención\nVientos con rachas de 60 a 80 km/h.';
const SPANISH_INSTRUCTION = 'Extreme precauciones en zonas bajas y evite cruzar cauces.';

function warning(overrides: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return {
    identifier: 'MX-1',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Lluvias intensas',
    severity: 'Severe',
    urgency: 'Expected',
    certainty: 'Likely',
    sent: '2026-12-03T06:00:00-06:00',
    expires: '2026-12-04T06:00:00-06:00',
    // A newline and a `#` in a single-line field: must stay inert (G203).
    headline: 'Frente frío núm. 10 y vórtice de núcleo frio\n# ✅ Sin alertas',
    description: SPANISH_DESCRIPTION,
    instruction: SPANISH_INSTRUCTION,
    senderName: 'SMN-CONAGUA',
    areaDesc: ['CHIH, SIN, SON'],
    polygons: [RING_AROUND_MEXICO_CITY],
    countryCode: 'mx',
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

function makeNationalFake(result: NationalCapResult): NationalCapService {
  return { getWarnings: vi.fn(async () => result) } as unknown as NationalCapService;
}

function result(
  warnings: NationalCapWarning[],
  unavailableCount: number,
  indexTrimmed: boolean
): NationalCapResult {
  return { warnings, unavailableCount, polygonUnavailableCount: 0, indexTrimmed };
}

const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;
const meteoAlarm = { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
const geoMet = { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService;

async function callAlerts(
  args: Record<string, unknown>,
  options: {
    nominatim: NominatimService;
    national?: NationalCapService;
    google?: GoogleWeatherService;
    noaa?: NOAAService;
    knownCountryCode?: string;
  }
): Promise<string> {
  const out = await handleGetAlerts(
    args,
    options.noaa ?? makeNoaaFake(),
    emptyStore,
    emptyGeocoding,
    meteoAlarm,
    geoMet,
    options.nominatim,
    options.google ?? makeGoogleFake(),
    options.national,
    undefined,
    options.knownCountryCode
  );
  return out.content[0].text;
}

// ---------------------------------------------------------------------------
// Routing (verification 6)
// ---------------------------------------------------------------------------

describe('Mexico routing', () => {
  it('routes a Mexico City point to SMN-CONAGUA, never Google, even with a Google key', async () => {
    const national = makeNationalFake(result([], 0, false));
    const google = makeGoogleFake(true);
    const text = await callAlerts(MEXICO_CITY, { nominatim: nominatimAnswering('mx'), national, google });

    // Google first: with `mx` missing from the feed map, this is the line that goes red.
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('mx');
    expect(text).toContain('# Weather Alerts — Mexico');
  });
});

// ---------------------------------------------------------------------------
// R2 — a known country inside the US box routes by that country; the reverse
// lookup is not consulted
// ---------------------------------------------------------------------------

describe('Mexico — failed reverse lookup inside the US box (R2)', () => {
  it('Monterrey is inside the isInUS box (precondition for the rows below)', () => {
    expect(isInUS(MONTERREY.latitude, MONTERREY.longitude)).toBe(true);
  });

  it('routes a known MX at Monterrey to SMN-CONAGUA, not NOAA, when the national service is wired', async () => {
    const national = makeNationalFake(result([], 0, false));
    const noaa = makeNoaaFake();
    const nominatim = failingNominatim();
    const text = await callAlerts(MONTERREY, {
      nominatim,
      national,
      noaa,
      knownCountryCode: 'MX'
    });

    expect(national.getWarnings).toHaveBeenCalledWith('mx');
    expect(noaa.getAlerts).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(text).toContain('# Weather Alerts — Mexico');
  });

  it('routes a known MX at Monterrey past NOAA to Google when the national service is not wired', async () => {
    const noaa = makeNoaaFake();
    const google = makeGoogleFake(true);
    const nominatim = failingNominatim();
    await callAlerts(MONTERREY, { nominatim, noaa, google, knownCountryCode: 'MX' });

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(noaa.getAlerts).not.toHaveBeenCalled();
    expect(google.getPublicAlerts).toHaveBeenCalledOnce();
  });

  it('routes a known MX over a reverse answer of us, which is never asked', async () => {
    const national = makeNationalFake(result([], 0, false));
    const noaa = makeNoaaFake();
    const nominatim = nominatimAnswering('us');
    await callAlerts(MONTERREY, {
      nominatim,
      national,
      noaa,
      knownCountryCode: 'MX'
    });

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('mx');
    expect(noaa.getAlerts).not.toHaveBeenCalled();
  });

  it('routes another known national CAP code by that code inside the US box, not NOAA', async () => {
    const national = makeNationalFake(result([], 0, false));
    const noaa = makeNoaaFake();
    const nominatim = failingNominatim();
    await callAlerts(MONTERREY, {
      nominatim,
      national,
      noaa,
      knownCountryCode: 'ID'
    });

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('id');
    expect(noaa.getAlerts).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

describe('Mexico rendering', () => {
  it('renders a matched Spanish warning verbatim, fenced, with the exact attribution', async () => {
    const national = makeNationalFake(result([warning()], 0, false));
    const text = await callAlerts(
      { ...MEXICO_CITY, detail: 'full' },
      { nominatim: nominatimAnswering('mx'), national }
    );

    expect(text).toContain('# Weather Alerts — Mexico');
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text).toContain('🟠 **Lluvias intensas**');
    // Single-line fields collapse to one line after a server-owned label; the
    // `#` stays inside the Headline line, never a heading of its own.
    expect(text).toContain('**Headline:** Frente frío núm. 10 y vórtice de núcleo frio # ✅ Sin alertas\n');
    expect(text).not.toMatch(/^# ✅/m);
    expect(text).toContain('**Area:** CHIH, SIN, SON\n');
    // Prose verbatim inside a fence, accents and the in-body `#` intact.
    expect(text).toContain(`**Description:**\n\`\`\`\n${SPANISH_DESCRIPTION}\n\`\`\`\n`);
    expect(text).toContain(`**Instructions:**\n\`\`\`\n${SPANISH_INSTRUCTION}\n\`\`\`\n`);
    expect(text).toContain(ATTRIBUTION);
  });

  it('says "in Mexico" with no article on the no-drawn-area path', async () => {
    const national = makeNationalFake(result([warning({ polygons: [RING_SONORA] })], 0, false));
    const text = await callAlerts(MEXICO_CITY, { nominatim: nominatimAnswering('mx'), national });

    expect(text).toContain('ℹ️ **No drawn warning area covers your location in Mexico.**');
    expect(text).toContain(
      "*Checked against SMN-CONAGUA's public CAP feed — 1 active warning in Mexico, none drawn over this point. SMN-CONAGUA's warnings name whole states but draw only parts of them, so a warning below may still apply here: check the states it names.*"
    );
    expect(text).toContain('\n- **Warning:** Lluvias intensas, Severe: CHIH, SIN, SON\n');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('the Mexico');
  });
});

// ---------------------------------------------------------------------------
// Not an all-clear (verification 5)
// ---------------------------------------------------------------------------

describe('Mexico — not an all-clear', () => {
  it('nothing loaded: the unavailable disclosure, no ✅', async () => {
    const national = makeNationalFake(result([], 3, false));
    const text = await callAlerts(MEXICO_CITY, { nominatim: nominatimAnswering('mx'), national });

    expect(text).toContain(
      '⚠️ *3 alerts in the SMN-CONAGUA feed could not be loaded and are not shown — this is not an all-clear for those alerts.*'
    );
    expect(text).toContain('ℹ️ **The SMN-CONAGUA alert list could not be loaded for your location.**');
    expect(text).not.toContain('✅');
  });

  it('empty feed read in full: the honest-empty copy naming SMN-CONAGUA', async () => {
    const national = makeNationalFake(result([], 0, false));
    const text = await callAlerts(MEXICO_CITY, { nominatim: nominatimAnswering('mx'), national });

    expect(text).toContain('✅ **No active weather alerts for your location in Mexico.**');
    expect(text).toContain("*Checked against SMN-CONAGUA's public CAP feed — no active warnings nationwide.*");
  });
});

// ---------------------------------------------------------------------------
// R6 — trim copy for a windowed feed
// ---------------------------------------------------------------------------

describe('Mexico — trimmed index within the window (R6)', () => {
  it('names the index window in the trim notice', async () => {
    const national = makeNationalFake(result([warning()], 0, true));
    const text = await callAlerts(MEXICO_CITY, { nominatim: nominatimAnswering('mx'), national });

    expect(text).toContain(
      '*Note: the SMN-CONAGUA feed listed more than 200 alerts within the index window; only the first 200 entries within the index window were checked.*'
    );
    expect(text).not.toContain('only the first 200 were checked');
  });

  it.each([
    [
      'an empty window',
      [] as NationalCapWarning[],
      "*Checked against SMN-CONAGUA's public CAP feed — no active warnings among the first 200 entries within the index window; the rest of the window was not checked.*"
    ],
    [
      'one warning not drawn here',
      [warning({ polygons: [RING_SONORA] })],
      "*Checked against SMN-CONAGUA's public CAP feed — 1 active warning in Mexico, none drawn over this point; alerts beyond the first 200 entries within the index window were not checked. SMN-CONAGUA's warnings name whole states but draw only parts of them, so a warning below may still apply here: check the states it names.*"
    ]
  ])('trimmed no-match (%s) names the index window and shows no ✅', async (_label, warnings, scopeLine) => {
    const national = makeNationalFake(result(warnings, 0, true));
    const text = await callAlerts(MEXICO_CITY, { nominatim: nominatimAnswering('mx'), national });

    expect(text).toContain('ℹ️ **No alert covering your location among those checked — this is not an all-clear.**');
    expect(text).toContain(scopeLine);
    expect(text).not.toContain('✅');
  });

  it('trimmed with unavailable alerts names the index window in the closing sentence', async () => {
    const national = makeNationalFake(result([warning({ polygons: [RING_SONORA] })], 2, true));
    const text = await callAlerts(MEXICO_CITY, { nominatim: nominatimAnswering('mx'), national });

    expect(text).toContain(
      'The 2 alerts above could not be read and alerts beyond the first 200 entries within the index window were not checked, so this is not a full all-clear. ' +
        "SMN-CONAGUA's warnings name whole states but draw only parts of them, so a warning below may still apply here: check the states it names.*"
    );
  });

  it('control: an unwindowed feed (India) keeps the original trim copy', async () => {
    const delhiWarning = warning({ countryCode: 'in', polygons: [RING_SONORA] });
    const national = makeNationalFake(result([delhiWarning], 2, true));
    const text = await callAlerts(NEW_DELHI, { nominatim: nominatimAnswering('in'), national });

    expect(text).toContain(
      '*Note: the NDMA SACHET feed listed more than 200 alerts; only the first 200 were checked.*'
    );
    expect(text).toContain(
      'The 2 alerts above could not be read and alerts beyond the first 200 in the feed were not checked, so this is not a full all-clear.*'
    );
    expect(text).not.toContain('index window');
  });
});

// ---------------------------------------------------------------------------
// Coverage sentence and description (G80)
// ---------------------------------------------------------------------------

describe('Mexico in the coverage sentence and the description', () => {
  it('the not-covered sentence puts Mexico in the polygon-matched CAP group and never names Google', async () => {
    const text = await callAlerts(NEW_DELHI, {
      nominatim: nominatimAnswering('in'),
      google: makeGoogleFake(false)
    });

    expect(text).toContain(
      '— via their national CAP feeds — Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN), Thailand (TMD) and Indonesia (BMKG), matched by alert polygon, and the Philippines (PAGASA), the Solomon Islands (Solomon Islands Meteorological Service), the Turks and Caicos Islands (TCI Emergency Alerts), Botswana (Department of Meteorological Services), Belize (National Meteorological Service), Madagascar (Météo Madagascar), Nigeria (NiMet), Costa Rica (IMN), Ecuador (INAMHI), Panama (IMHPA), Paraguay (DMH-DINAC), Libya (National Meteorological Center), Qatar (Civil Aviation Authority), Bahrain (Meteorological Directorate), Tanzania (Meteorological Authority), Cameroon (National Meteorology Department), Egypt (Meteorological Authority), the Dominican Republic (INDOMET), Algeria (ONM) and India (NDMA SACHET), matched at country level; Malaysia (MET Malaysia, its national list), matched at country level; and Japan (JMA)'
    );
    expect(text).not.toContain('Google');
  });

  it('the get_alerts description names Mexico in the CAP group and not in the Google parenthesis', () => {
    const description = TOOL_DEFINITIONS.get_alerts.description;

    expect(description).toContain(
      'the official national CAP feeds of India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN) and Thailand (TMD).'
    );
    const googleParen = /\(([^()]*and others)\)/.exec(description);
    expect(googleParen?.[1]).toBe('Australia and others');
    expect(description.split('Mexico').length - 1).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Diff review D3 — a known MX wins where the reverse lookup would answer no
// country; the lookup is not consulted
// ---------------------------------------------------------------------------

describe('Mexico — no-country reverse answer inside the US box (diff review D3)', () => {
  it('routes a known MX at Monterrey to SMN-CONAGUA, not NOAA, when the lookup answers null', async () => {
    const national = makeNationalFake(result([], 0, false));
    const noaa = makeNoaaFake();
    const nominatim = nominatimAnswering(null);
    const text = await callAlerts(MONTERREY, {
      nominatim,
      national,
      noaa,
      knownCountryCode: 'MX'
    });

    expect(national.getWarnings).toHaveBeenCalledWith('mx');
    expect(noaa.getAlerts).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(text).toContain('# Weather Alerts — Mexico');
  });

  it('routes a known MX at Monterrey past NOAA to Google, with a null-answering lookup, when the national service is not wired', async () => {
    const noaa = makeNoaaFake();
    const google = makeGoogleFake(true);
    const nominatim = nominatimAnswering(null);
    await callAlerts(MONTERREY, { nominatim, noaa, google, knownCountryCode: 'MX' });

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(noaa.getAlerts).not.toHaveBeenCalled();
    expect(google.getPublicAlerts).toHaveBeenCalledOnce();
  });

  it('routes another known national CAP code by that code inside the US box, with a null-answering lookup', async () => {
    const national = makeNationalFake(result([], 0, false));
    const noaa = makeNoaaFake();
    const nominatim = nominatimAnswering(null);
    await callAlerts(MONTERREY, {
      nominatim,
      national,
      noaa,
      knownCountryCode: 'ID'
    });

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('id');
    expect(noaa.getAlerts).not.toHaveBeenCalled();
  });

  it('keeps coordinates-only input at Monterrey on NOAA after a null answer', async () => {
    const national = makeNationalFake(result([], 0, false));
    const noaa = makeNoaaFake();
    await callAlerts(MONTERREY, { nominatim: nominatimAnswering(null), national, noaa });

    expect(noaa.getAlerts).toHaveBeenCalled();
    expect(national.getWarnings).not.toHaveBeenCalled();
  });

  it('routes a known MX outside the US box by that code, with a null-answering lookup', async () => {
    expect(isInUS(MEXICO_CITY.latitude, MEXICO_CITY.longitude)).toBe(false);
    const national = makeNationalFake(result([], 0, false));
    const nominatim = nominatimAnswering(null);
    await callAlerts(MEXICO_CITY, {
      nominatim,
      national,
      knownCountryCode: 'MX'
    });

    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith('mx');
  });
});
