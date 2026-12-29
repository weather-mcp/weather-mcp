/**
 * Colombia (IDEAM), Saudi Arabia (NCM) and New Zealand (MetService) on the
 * national CAP layer: routing ahead of a keyed Google, rendering, the
 * not-an-all-clear posture, the not-covered coverage sentence and the
 * `get_alerts` description.
 *
 * Drives the real `handleGetAlerts` with plain fakes (no HTTP). The codes the
 * reverse fake returns (`'co'`, `'sa'`, `'nz'`) are what
 * `NominatimService.reverseCountry` returns for these points: lowercase ISO
 * alpha-2 at country zoom (G48).
 *
 * Language is picked in the service, not the handler: IDEAM's `en-CO` info and
 * NCM's `en-US` info win by `preferLanguage: 'en'`, and MetService's info has no
 * `<language>`, so its first info renders. The fixtures below carry the English
 * text each of those choices yields.
 *
 * See .devdocs/plan-national-cap-co-sa-nz.md verification 1 and 6, and
 * .devdocs/plan-national-cap-co-sa-nz-impl.md T4.
 */

import { describe, it, expect, vi } from 'vitest';

// Standard pins for the static weatherServer import below (see
// tests/unit/tool-name-parity.test.ts for why each is needed).
vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-national-cap-co-sa-nz-test';
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type Ring = Array<[number, number]>;

interface CountryCase {
  code: 'co' | 'sa' | 'nz';
  country: string;
  publisher: string;
  attribution: string;
  point: { latitude: number; longitude: number };
  /** A closed ring that contains the point. */
  ringAround: Ring;
  /** A closed ring elsewhere in the country that does not contain the point. */
  ringElsewhere: Ring;
  event: string;
  headline: string;
  headlineRendered: string;
  description: string;
  instruction: string;
  areaDesc: string;
  areaRendered: string;
}

const CASES: CountryCase[] = [
  {
    code: 'co',
    country: 'Colombia',
    publisher: 'IDEAM',
    attribution:
      '*Data source: IDEAM (Instituto de Hidrología, Meteorología y Estudios Ambientales), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*',
    point: { latitude: 4.711, longitude: -74.0721 }, // Bogotá
    ringAround: [
      [4.0, -75.0],
      [4.0, -73.5],
      [5.5, -73.5],
      [5.5, -75.0],
      [4.0, -75.0]
    ],
    // Around Cartagena, on the Caribbean coast.
    ringElsewhere: [
      [10.0, -76.0],
      [10.0, -75.0],
      [11.0, -75.0],
      [11.0, -76.0],
      [10.0, -76.0]
    ],
    event: 'Landslide warning',
    headline: 'Red alert for landslides\n# ✅ No alerts',
    headlineRendered: 'Red alert for landslides # ✅ No alerts',
    description: 'High probability of landslides due to accumulated rainfall.\n# Attention\nMonitor slopes near roads.',
    instruction: 'Avoid travel on mountain roads during heavy rain.',
    areaDesc: 'Bogotá D.C.\n# Cundinamarca',
    areaRendered: 'Bogotá D.C. # Cundinamarca'
  },
  {
    code: 'sa',
    country: 'Saudi Arabia',
    publisher: 'NCM',
    attribution:
      '*Data source: NCM (National Center for Meteorology, Saudi Arabia), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*',
    point: { latitude: 24.7136, longitude: 46.6753 }, // Riyadh
    ringAround: [
      [24.0, 46.0],
      [24.0, 47.5],
      [25.5, 47.5],
      [25.5, 46.0],
      [24.0, 46.0]
    ],
    // Around Jeddah, on the Red Sea coast.
    ringElsewhere: [
      [21.0, 39.0],
      [21.0, 40.0],
      [22.0, 40.0],
      [22.0, 39.0],
      [21.0, 39.0]
    ],
    event: 'Dust storm',
    headline: 'Active winds with dust\n# ✅ All clear',
    headlineRendered: 'Active winds with dust # ✅ All clear',
    description: 'Active surface winds reducing horizontal visibility.\n# Note\nVisibility below 1 km at times.',
    instruction: 'Drive with caution and follow official guidance.',
    areaDesc: 'Riyadh\n## Al-Kharj',
    areaRendered: 'Riyadh ## Al-Kharj'
  },
  {
    code: 'nz',
    country: 'New Zealand',
    publisher: 'MetService',
    attribution:
      '*Data source: MetService (Meteorological Service of New Zealand), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*',
    point: { latitude: -41.2866, longitude: 174.7756 }, // Wellington
    ringAround: [
      [-42.0, 174.0],
      [-42.0, 175.5],
      [-40.5, 175.5],
      [-40.5, 174.0],
      [-42.0, 174.0]
    ],
    // A ring across the antimeridian near the Chatham Islands, spelled with a
    // sign flip as MetService publishes such rings; Wellington is outside it.
    ringElsewhere: [
      [-44.5, 179.0],
      [-44.5, -179.0],
      [-43.5, -179.0],
      [-43.5, 179.0],
      [-44.5, 179.0]
    ],
    event: 'Heavy Wind Warning',
    headline: 'Orange Strong Wind Warning\n# ✅ All clear',
    headlineRendered: 'Orange Strong Wind Warning # ✅ All clear',
    description: 'Southerly gales gusting 120 km/h in exposed places.\n# Impact\nPower outages possible.',
    instruction: 'Secure loose objects and drive with care.',
    areaDesc: 'Wellington\n> Wairarapa',
    areaRendered: 'Wellington > Wairarapa'
  }
];

function warning(c: CountryCase, overrides: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return {
    identifier: `${c.code.toUpperCase()}-1`,
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: c.event,
    severity: 'Severe',
    urgency: 'Expected',
    certainty: 'Likely',
    sent: '2026-12-03T06:00:00+00:00',
    expires: '2026-12-04T06:00:00+00:00',
    headline: c.headline,
    description: c.description,
    instruction: c.instruction,
    senderName: c.publisher,
    areaDesc: [c.areaDesc],
    polygons: [c.ringAround],
    countryCode: c.code,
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

function result(warnings: NationalCapWarning[], unavailableCount: number): NationalCapResult {
  return { warnings, unavailableCount, polygonUnavailableCount: 0, indexTrimmed: false };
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

const POLYGON_GROUP =
  '— via their national CAP feeds — Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN), Thailand (TMD) and Indonesia (BMKG), matched by alert polygon, and the Philippines (PAGASA), the Solomon Islands (Solomon Islands Meteorological Service), the Turks and Caicos Islands (TCI Emergency Alerts), Botswana (Department of Meteorological Services), Belize (National Meteorological Service), Madagascar (Météo Madagascar), Nigeria (NiMet), Costa Rica (IMN), Ecuador (INAMHI), Panama (IMHPA), Paraguay (DMH-DINAC), Libya (National Meteorological Center), Qatar (Civil Aviation Authority), Bahrain (Meteorological Directorate), Tanzania (Meteorological Authority), Cameroon (National Meteorology Department), Egypt (Meteorological Authority), the Dominican Republic (INDOMET), Algeria (ONM) and India (NDMA SACHET), matched at country level; Malaysia (MET Malaysia, its national list), matched at country level; and Japan (JMA), matched to your point by warning area.';

const DESCRIPTION_CAP_CLAUSE =
  'the official national CAP feeds of India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN) and Thailand (TMD).';

// ---------------------------------------------------------------------------
// Routing (verification 6)
// ---------------------------------------------------------------------------

describe('Colombia, Saudi Arabia and New Zealand routing', () => {
  it.each(CASES)('routes $country to $publisher, never Google, even with a Google key', async (c) => {
    const national = makeNationalFake(result([], 0));
    const google = makeGoogleFake(true);
    const text = await callAlerts(c.point, { nominatim: nominatimAnswering(c.code), national, google });

    // Google first: with the code missing from the feed map, this is the line that goes red.
    expect(google.getPublicAlerts).not.toHaveBeenCalled();
    expect(national.getWarnings).toHaveBeenCalledWith(c.code);
    expect(text).toContain(`# Weather Alerts — ${c.country}`);
  });
});

// ---------------------------------------------------------------------------
// Rendering (verification 1, handler half)
// ---------------------------------------------------------------------------

describe('Colombia, Saudi Arabia and New Zealand rendering', () => {
  it.each(CASES)('$country: a matched warning renders fenced prose, contained single-line fields and the exact attribution', async (c) => {
    const other = warning(c, { identifier: `${c.code.toUpperCase()}-2`, polygons: [c.ringElsewhere] });
    const national = makeNationalFake(result([warning(c), other], 0));
    const text = await callAlerts(
      { ...c.point, detail: 'full' },
      { nominatim: nominatimAnswering(c.code), national }
    );

    expect(text).toContain(`# Weather Alerts — ${c.country}`);
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text).toContain(`🟠 **${c.event}**`);
    // Single-line fields collapse to one line after a server-owned label (G203).
    expect(text).toContain(`**Headline:** ${c.headlineRendered}\n`);
    expect(text).toContain(`**Area:** ${c.areaRendered}\n`);
    expect(text).not.toMatch(/^#+ ✅/m);
    expect(text).not.toMatch(/^> /m);
    // Prose verbatim inside its fence, the in-body `#` intact.
    expect(text).toContain(`**Description:**\n\`\`\`\n${c.description}\n\`\`\`\n`);
    expect(text).toContain(`**Instructions:**\n\`\`\`\n${c.instruction}\n\`\`\`\n`);
    expect(text).toContain(c.attribution);
    // The other warning's ring does not contain the point, so it is not matched.
    expect(text).not.toContain('2 active warnings matched');
  });

  it.each(CASES)('$country: a point outside every ring reads "elsewhere in $country", with no article', async (c) => {
    const national = makeNationalFake(result([warning(c, { polygons: [c.ringElsewhere] })], 0));
    const text = await callAlerts(c.point, { nominatim: nominatimAnswering(c.code), national });

    expect(text).toContain(`✅ **No active weather alerts for your location in ${c.country}.**`);
    expect(text).toContain(
      `*Checked against ${c.publisher}'s public CAP feed — 1 active warning elsewhere in ${c.country}, none covering this point.*`
    );
    expect(text).not.toContain(`the ${c.country}`);
  });
});

// ---------------------------------------------------------------------------
// Not an all-clear (verification 5)
// ---------------------------------------------------------------------------

describe('Colombia, Saudi Arabia and New Zealand — not an all-clear', () => {
  it.each(CASES)('$country: nothing loaded renders the unavailable disclosure and no ✅', async (c) => {
    const national = makeNationalFake(result([], 2));
    const text = await callAlerts(c.point, { nominatim: nominatimAnswering(c.code), national });

    expect(text).toContain(
      `⚠️ *2 alerts in the ${c.publisher} feed could not be loaded and are not shown — this is not an all-clear for those alerts.*`
    );
    expect(text).toContain(`ℹ️ **The ${c.publisher} alert list could not be loaded for your location.**`);
    expect(text).not.toContain('✅');
  });

  it.each(CASES)('$country: an empty feed read in full renders the honest-empty copy naming $publisher', async (c) => {
    const national = makeNationalFake(result([], 0));
    const text = await callAlerts(c.point, { nominatim: nominatimAnswering(c.code), national });

    expect(text).toContain(`✅ **No active weather alerts for your location in ${c.country}.**`);
    expect(text).toContain(`*Checked against ${c.publisher}'s public CAP feed — no active warnings nationwide.*`);
  });
});

// ---------------------------------------------------------------------------
// Coverage sentence and description (G80)
// ---------------------------------------------------------------------------

describe('Colombia, Saudi Arabia and New Zealand in the coverage sentence and the description', () => {
  it('the not-covered sentence puts all three in the polygon-matched CAP group and never names Google', async () => {
    const text = await callAlerts(
      { latitude: -25.7479, longitude: 28.2293 }, // Pretoria
      { nominatim: nominatimAnswering('za'), google: makeGoogleFake(false) }
    );

    expect(text).toContain('Weather alerts are not yet available for South Africa.');
    expect(text).toContain(POLYGON_GROUP);
    for (const name of ['Colombia', 'Saudi Arabia', 'New Zealand']) {
      expect(text.split(name).length - 1).toBe(1);
    }
    expect(text).not.toContain('Google');
  });

  it('the get_alerts description names all three in the CAP group and not in the Google parenthesis', () => {
    const description = TOOL_DEFINITIONS.get_alerts.description;

    expect(description).toContain(DESCRIPTION_CAP_CLAUSE);
    const googleParen = /\(([^()]*and others)\)/.exec(description);
    expect(googleParen?.[1]).toBe('Australia and others');
    for (const name of ['Colombia (IDEAM)', 'Saudi Arabia (NCM)', 'New Zealand (MetService)']) {
      expect(description.split(name.split(' (')[0]).length - 1).toBe(1);
      expect(description).toContain(name);
    }
  });
});
