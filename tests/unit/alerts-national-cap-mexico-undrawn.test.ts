/**
 * Mexico's national CAP answer when no drawn area covers the point (SMN-CONAGUA names whole
 * states and draws only parts of them): no ✅ while any warning is in force, and each warning
 * not drawn over the point is listed in one line. Plus the byte-identity controls for feeds
 * that do not set `listUndrawnWarnings`.
 *
 * See .devdocs/plan-mexico-warnings-elsewhere-impl.md, T2 (rev 2).
 */

import { describe, it, expect, vi } from 'vitest';

// Standard pins for the static weatherServer import below (see
// tests/unit/tool-name-parity.test.ts for why each is needed).
vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-national-cap-mexico-undrawn-test';
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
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

const MEXICO_CITY = { latitude: 19.4326, longitude: -99.1332 };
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


import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';

const SONORA_RING_WARNING = { polygons: [RING_SONORA] };
const HEADING = '**In force in Mexico, not drawn over this point:**\n';
const NO_DRAWN = 'ℹ️ **No drawn warning area covers your location in Mexico.**';
const STATES =
  "SMN-CONAGUA's warnings name whole states but draw only parts of them, so a warning below may still apply here: check the states it names.";
const MX_SCOPE_PREFIX = "*Checked against SMN-CONAGUA's public CAP feed — ";

/** Every `- **Warning:** ` line of a page. */
function listLines(text: string): string[] {
  return text.split('\n').filter(line => line.startsWith('- **Warning:** '));
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

async function mx(warnings: NationalCapWarning[], opts: { unavailable?: number; trimmed?: boolean; detail?: string } = {}): Promise<string> {
  const national = makeNationalFake(result(warnings, opts.unavailable ?? 0, opts.trimmed ?? false));
  return callAlerts(
    opts.detail ? { ...MEXICO_CITY, detail: opts.detail } : MEXICO_CITY,
    { nominatim: nominatimAnswering('mx'), national }
  );
}

const undrawn = (overrides: Partial<NationalCapWarning> = {}): NationalCapWarning =>
  warning({ ...SONORA_RING_WARNING, ...overrides });

describe('Mexico undrawn warnings — no ✅, one line each', () => {
  it('1. no-match, untrimmed, nothing unavailable: ℹ️ headline, scope line, heading, list line, no ✅', async () => {
    // The fixture headline carries a ✅ (default `warning()`), so a ✅-free page proves the list never prints it.
    const text = await mx([undrawn({ areaDesc: ['SON'] })]);

    expect(text).not.toContain('✅');
    expect(text).toContain(`${NO_DRAWN}\n\n`);
    expect(text).toContain(`${MX_SCOPE_PREFIX}1 active warning in Mexico, none drawn over this point. `);
    expect(text).toContain(`\n${HEADING}- **Warning:** Lluvias intensas, Severe: SON\n`);
    expect(listLines(text)).toEqual(['- **Warning:** Lluvias intensas, Severe: SON']);
  });

  it('2. empty feed: ✅ and "no active warnings nationwide" unchanged, byte for byte', async () => {
    const text = await mx([]);
    expect(text).toBe(
      `# Weather Alerts — Mexico\n\n**Location:** 19.4326, -99.1332\n\n✅ **No active weather alerts for your location in Mexico.**\n\n${MX_SCOPE_PREFIX}no active warnings nationwide.*\n\n---\n${ATTRIBUTION}\n`
    );
  });

  it('3. each undrawn warning appears once, ordered Extreme, Severe, Moderate', async () => {
    const text = await mx([
      undrawn({ event: 'Evento Moderado', severity: 'Moderate', areaDesc: ['SON'] }),
      undrawn({ event: 'Evento Extremo', severity: 'Extreme', areaDesc: ['SIN'] }),
      undrawn({ event: 'Evento Severo', severity: 'Severe', areaDesc: ['CHIH'] })
    ]);

    expect(listLines(text)).toEqual([
      '- **Warning:** Evento Extremo, Extreme: SIN',
      '- **Warning:** Evento Severo, Severe: CHIH',
      '- **Warning:** Evento Moderado, Moderate: SON'
    ]);
    for (const event of ['Evento Extremo', 'Evento Severo', 'Evento Moderado']) {
      expect(count(text, event)).toBe(1);
    }
    expect(text).toContain('3 active warnings in Mexico, none drawn over this point');
  });

  it('4. event, severity and states are verbatim', async () => {
    const text = await mx([
      undrawn({ event: 'Aviso de Lluvias', severity: 'Severe', areaDesc: ['CHIS, OAX, TAB, VER'] }),
      undrawn({ event: 'Aviso de Viento', severity: 'Moderate', areaDesc: ['EDOMEX, MEX'] })
    ]);

    expect(text).toContain('\n- **Warning:** Aviso de Lluvias, Severe: CHIS, OAX, TAB, VER\n');
    expect(text).toContain('\n- **Warning:** Aviso de Viento, Moderate: EDOMEX, MEX\n');
  });

  it('5. hostile upstream text stays on one line and makes no heading', async () => {
    const text = await mx([undrawn({ event: 'Aviso\n# Heading', areaDesc: ['JAL\n## x'] })]);

    const lines = listLines(text);
    expect(lines).toEqual(['- **Warning:** Aviso # Heading, Severe: JAL ## x']);
    // No line that came from the list starts a Markdown heading of its own.
    expect(text).not.toMatch(/^#{1,6} (Heading|x)\b/m);
    expect(text.split('\n').filter(line => /^#/.test(line))).toEqual(['# Weather Alerts — Mexico']);
  });

  describe('6. a missing field is left out', () => {
    it.each([
      ['no event', { event: undefined, areaDesc: ['JAL'] }, '- **Warning:** Severe: JAL'],
      ['no areas', { event: 'Lluvias', areaDesc: [] }, '- **Warning:** Lluvias, Severe'],
      ['areas only', { event: undefined, severity: undefined, areaDesc: ['JAL'] }, '- **Warning:** JAL'],
      [
        'none of the three',
        { event: undefined, severity: undefined, areaDesc: [] },
        '- **Warning:** no event, severity or area published'
      ],
      ['an event that starts with #', { event: '# Aviso', areaDesc: ['JAL'] }, '- **Warning:** # Aviso, Severe: JAL']
    ] as Array<[string, Partial<NationalCapWarning>, string]>)('%s', async (_label, overrides, expected) => {
      const text = await mx([undrawn(overrides)]);

      expect(listLines(text)).toEqual([expected]);
      expect(text).toContain(`\n${expected}\n`);
      // The only line starting with `#` is the page title: an event never starts a line.
      expect(text.split('\n').filter(line => /^#/.test(line))).toEqual(['# Weather Alerts — Mexico']);
    });
  });

  describe('7. the list is bounded at 10 and the count is taken before the cut', () => {
    // Same severity, expiry rising with the number, but the input arrives in REVERSE order: the earliest
    // expiries come last, so only the expiry tiebreak (not the stable order given) keeps Evento 1..10.
    const twelve = (): NationalCapWarning[] =>
      Array.from({ length: 12 }, (_, index) =>
        undrawn({
          identifier: `MX-${index + 1}`,
          event: index === 10 ? 'Evento Once' : index === 11 ? 'Evento Doce' : `Evento ${index + 1}`,
          areaDesc: ['SON'],
          expires: `2026-12-04T${String(index + 1).padStart(2, '0')}:00:00-06:00`
        })
      ).reverse();
    const TEN_IN_ORDER = Array.from({ length: 10 }, (_, index) => `- **Warning:** Evento ${index + 1}, Severe: SON`);

    it.each(['summary', 'standard', 'full'])('at detail %s', async detail => {
      const text = await mx(twelve(), { detail });

      expect(listLines(text)).toEqual(TEN_IN_ORDER);
      // The disclosure is its own paragraph, never part of the last bullet.
      expect(text).toContain(
        '\n- **Warning:** Evento 10, Severe: SON\n\n*2 more warnings in force in Mexico not listed here.*\n'
      );
      expect(text).toContain('12 active warnings in Mexico, none drawn over this point');
      expect(text).not.toContain('Evento Once');
      expect(text).not.toContain('Evento Doce');
    });
  });

  it('8. trimmed no-match: headline unchanged, new scope line, list follows, no ✅', async () => {
    const text = await mx([undrawn()], { trimmed: true });

    expect(text).toContain('ℹ️ **No alert covering your location among those checked — this is not an all-clear.**\n\n');
    expect(text).toContain(
      `${MX_SCOPE_PREFIX}1 active warning in Mexico, none drawn over this point; alerts beyond the first 200 entries within the index window were not checked. ${STATES}*\n\n${HEADING}- **Warning:** Lluvias intensas, Severe: CHIH, SIN, SON\n`
    );
    expect(text).not.toContain('✅');
  });

  it('9. partial load: headline unchanged, scope line ends in the not-a-full-all-clear sentence, list follows, no ✅', async () => {
    const text = await mx([undrawn()], { unavailable: 2 });

    expect(text).toContain('ℹ️ **No alert covering your location among those that could be read.**\n\n');
    expect(text).toMatch(
      /\*Checked against SMN-CONAGUA's public CAP feed — 1 active warning in Mexico, none drawn over this point\. The 2 alerts above could not be read, so this is not a full all-clear\. SMN-CONAGUA's warnings name whole states but draw only parts of them, so a warning below may still apply here: check the states it names\.\*\n\n\*\*In force in Mexico, not drawn over this point:\*\*\n- \*\*Warning:\*\* Lluvias intensas, Severe: CHIH, SIN, SON\n/
    );
    expect(text).not.toContain('✅');
  });

  it.each([
    ['one unread', { unavailable: 1 }],
    ['a cut index', { trimmed: true }],
    ['both', { unavailable: 1, trimmed: true }]
  ])('9b. %s: the sentence on the states once, and before the list', async (_label, opts) => {
    const text = await mx([undrawn()], opts);
    expect(count(text, STATES)).toBe(1);
    expect(text.indexOf(HEADING)).toBeGreaterThan(text.indexOf(STATES));
  });

  it('9c. Guadalupe Island: the sentence on the states, and not the reason of the place as well', async () => {
    for (const [unavailable, trimmed] of [[0, false], [1, false], [0, true]] as const) {
      const national = makeNationalFake(result([undrawn()], unavailable, trimmed));
      const text = await callAlerts({ latitude: 29.03, longitude: -118.28 }, { nominatim: nominatimAnswering('mx'), national });
      expect(count(text, STATES)).toBe(1);
      expect(text).not.toContain('In an earlier check of this feed');
    }
  });

  it('9d. nothing in force and one unread: no sentence on a warning below', async () => {
    const text = await callAlerts(MEXICO_CITY, {
      nominatim: nominatimAnswering('mx'),
      national: makeNationalFake({
        ...result([], 1, false),
        documentOutcomes: { loaded: 1, unusable: 1, refused: 0, unreachable: 0, unsettled: 0 }
      })
    });
    expect(text).toContain(
      `ℹ️ **No alert in force among those that could be read.**\n\n*Checked against SMN-CONAGUA's public CAP feed. The 1 alert above could not be read, so this is not a full all-clear.*\n\n`
    );
    expect(text).not.toContain(STATES);
  });

  describe('matched branch', () => {
    const drawnHere = (overrides: Partial<NationalCapWarning> = {}): NationalCapWarning =>
      warning({ identifier: 'MX-HERE', event: 'Lluvia aquí', areaDesc: ['CDMX'], ...overrides });

    it('10. the matched warning renders in full above "Also in force in", the Sonora line below it', async () => {
      const text = await mx([drawnHere(), undrawn({ identifier: 'MX-SON', event: 'Lluvia Sonora', areaDesc: ['SON'] })]);

      const matchedAt = text.indexOf('🟠 **Lluvia aquí**');
      const headingAt = text.indexOf('**Also in force in Mexico, not drawn over this point:**\n');
      const lineAt = text.indexOf('- **Warning:** Lluvia Sonora, Severe: SON\n');
      expect(matchedAt).toBeGreaterThan(-1);
      expect(headingAt).toBeGreaterThan(matchedAt);
      expect(lineAt).toBeGreaterThan(headingAt);
      expect(listLines(text)).toEqual(['- **Warning:** Lluvia Sonora, Severe: SON']);
    });

    it('11. at detail "summary" the undrawn warnings are one counts row of their own, after a blank line, and no list line', async () => {
      const text = await mx(
        [
          drawnHere({ severity: 'Moderate' }),
          warning({ identifier: 'MX-LOST', severity: 'Minor', polygons: [], areaDesc: ['CDMX'] }),
          undrawn({ identifier: 'MX-S1', severity: 'Extreme', areaDesc: ['SON'] }),
          undrawn({ identifier: 'MX-S2', severity: 'Severe', areaDesc: ['SIN'] })
        ],
        { detail: 'summary' }
      );

      expect(text).toContain('**Matched to your location:** Moderate: 1\n');
      expect(text).toContain('**Country-level (no usable geometry):** Minor: 1\n');
      // A blank line first, so CommonMark does not join the row to the one above it.
      expect(text).toContain('\n\n**In force, not drawn over this point:** Extreme: 1 | Severe: 1\n');
      expect(text).not.toContain('**In force, not drawn over this point:** Moderate');
      expect(listLines(text)).toEqual([]);
    });

    it('11b. country-level only plus undrawn at "summary": the undrawn row is still there, with its own counts', async () => {
      const text = await mx(
        [
          warning({ identifier: 'MX-LOST', severity: 'Minor', polygons: [], areaDesc: ['CDMX'] }),
          undrawn({ identifier: 'MX-S1', severity: 'Extreme', areaDesc: ['SON'] }),
          undrawn({ identifier: 'MX-S2', severity: 'Moderate', areaDesc: ['SIN'] })
        ],
        { detail: 'summary' }
      );

      expect(text).not.toContain('**Matched to your location:**');
      expect(text).toContain('**Country-level (no usable geometry):** Minor: 1\n');
      expect(text).toContain('\n\n**In force, not drawn over this point:** Extreme: 1 | Moderate: 1\n');
      expect(listLines(text)).toEqual([]);
    });

    it.each(['standard', 'full'])(
      '10b. the matched warning renders the same with and without a distant one after it, at %s',
      async detail => {
        const here = (): NationalCapWarning =>
          drawnHere({
            areaDesc: ['ZONA-UNICA-AQUI'],
            instruction: 'INSTRUCCION-UNICA-AQUI',
            description: 'DESCRIPCION-UNICA-AQUI\nsegunda linea'
          });
        const alone = await mx([here()], { detail });
        const withDistant = await mx([here(), undrawn({ event: 'Lluvia Sonora', areaDesc: ['SON'] })], { detail });

        const start = withDistant.indexOf('🟠 **Lluvia aquí**');
        const end = withDistant.indexOf('**Also in force in Mexico, not drawn over this point:**\n');
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        const block = withDistant.slice(start, end);
        expect(block).toContain('ZONA-UNICA-AQUI');
        expect(block).toContain('INSTRUCCION-UNICA-AQUI');
        if (detail === 'full') {
          expect(block).toContain('DESCRIPCION-UNICA-AQUI');
          expect(block).toContain('segunda linea');
        }
        // The very same block, byte for byte, is what the page prints without the distant warning.
        expect(alone).toContain(block);
      }
    );

    it('12. 12 matched at standard: display cap and remainder note unchanged, the list follows the note', async () => {
      const matched = Array.from({ length: 12 }, (_, index) =>
        warning({ identifier: `MX-M${index}`, event: `Matched ${index}`, areaDesc: ['CDMX'] })
      );
      const text = await mx([...matched, undrawn({ event: 'Lluvia Sonora', areaDesc: ['SON'] })]);

      expect(count(text, '🟠 **Matched ')).toBe(10);
      const noteAt = text.indexOf('*…and 2 more warnings, mostly Severe. Use detail="full" to see more.*\n');
      const headingAt = text.indexOf('**Also in force in Mexico, not drawn over this point:**\n');
      expect(noteAt).toBeGreaterThan(-1);
      expect(headingAt).toBeGreaterThan(noteAt);
      // The undrawn line takes no share of the matched cap and is not folded into the remainder.
      expect(listLines(text)).toEqual(['- **Warning:** Lluvia Sonora, Severe: SON']);
    });
  });
});

describe('controls: a feed without listUndrawnWarnings renders as before', () => {
  const JAKARTA = { latitude: -6.2, longitude: 106.85 };
  const RING_FAR_ID: Array<[number, number]> = [
    [1, 120],
    [1, 121],
    [2, 121],
    [2, 120],
    [1, 120]
  ];

  it('13a. Indonesia: ✅ and "elsewhere in Indonesia, none covering this point", no undrawn text', async () => {
    const national = makeNationalFake(
      result([warning({ countryCode: 'id', polygons: [RING_FAR_ID], areaDesc: ['Sulawesi'] })], 0, false)
    );
    const text = await callAlerts(JAKARTA, { nominatim: nominatimAnswering('id'), national });

    expect(text).toContain('✅ **No active weather alerts for your location in Indonesia.**\n\n');
    expect(text).toContain(" — 1 active warning elsewhere in Indonesia, none covering this point.*\n\n---\n");
    expect(text).not.toContain('not drawn over this point');
    expect(listLines(text)).toEqual([]);
  });

  it('13b. India: a warning with no geometry renders in the country-level block, unchanged', async () => {
    const national = makeNationalFake(
      result([warning({ countryCode: 'in', polygons: [], areaDesc: ['Somewhere'] })], 0, false)
    );
    const text = await callAlerts(NEW_DELHI, { nominatim: nominatimAnswering('in'), national });

    expect(text).toContain(
      '**Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*\n\n'
    );
    expect(text).not.toContain('not drawn over this point');
    expect(listLines(text)).toEqual([]);
  });
});

describe('14. get_weather_summary, Mexican point outside every drawing', () => {
  it('carries the ℹ️ headline and the list line, and no ✅', async () => {
    const national = makeNationalFake(result([undrawn({ areaDesc: ['SON'] })], 0, false));
    const out = await handleGetWeatherSummary(
      { ...MEXICO_CITY, include: ['alerts'] },
      {} as unknown as NOAAService,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      emptyStore,
      emptyGeocoding,
      undefined,
      undefined,
      nominatimAnswering('mx'),
      makeGoogleFake(true),
      national
    );
    const text = out.content[0].text;

    expect(national.getWarnings).toHaveBeenCalledWith('mx');
    expect(text).toContain(NO_DRAWN);
    expect(text).toContain(`\n${HEADING}- **Warning:** Lluvias intensas, Severe: SON\n`);
    expect(text).not.toContain('✅');
  });
});
