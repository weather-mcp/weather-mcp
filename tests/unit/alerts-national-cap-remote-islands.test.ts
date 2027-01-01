/**
 * get_alerts at remote places that the country's own alert source is not seen to serve
 * (plan-cap-remote-islands T2): the source is still read and its warnings are still listed, but an
 * answer with nothing for the point gives no ✅. National CAP feeds and Environment Canada.
 *
 * Whole answers are compared (G96) and every expected text is a literal, never built from
 * src/utils/unservedAlertPlaces.ts. Countries come from a Nominatim fake that answers as OSM does:
 * the parent country's code (G48, G207).
 */

import { describe, it, expect, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import type { GeoMetAlertFeature, GeoMetAlertList, GeoMetMarineFeature } from '../../src/types/geomet.js';
import { nominatimAnswering, nominatimWithMock } from '../helpers/nominatimFakes.js';

// ---------------------------------------------------------------------------
// Points
// ---------------------------------------------------------------------------

interface Point {
  latitude: number;
  longitude: number;
}

const NORONHA: Point = { latitude: -3.85, longitude: -32.42 };
const RAOUL: Point = { latitude: -29.27, longitude: -177.92 };
const SOCORRO: Point = { latitude: 18.79, longitude: -110.97 };
const COCO: Point = { latitude: 5.53, longitude: -87.06 };
const USHUAIA: Point = { latitude: -54.8, longitude: -68.3 };
const ALERT: Point = { latitude: 82.5, longitude: -62.35 };
const SABLE: Point = { latitude: 43.93, longitude: -59.91 };

const RECIFE: Point = { latitude: -8.05, longitude: -34.9 };
const ROCAS: Point = { latitude: -3.86, longitude: -33.8 };
const RIO_GRANDE: Point = { latitude: -53.79, longitude: -67.7 };
const CHATHAM: Point = { latitude: -43.95, longitude: -176.55 };
const GALAPAGOS: Point = { latitude: -0.74, longitude: -90.31 };
const SAN_ANDRES: Point = { latitude: 12.58, longitude: -81.7 };
const BOGOTA: Point = { latitude: 4.71, longitude: -74.07 };
const RIO_GALLEGOS: Point = { latitude: -51.62, longitude: -69.22 };
const TORONTO: Point = { latitude: 43.65, longitude: -79.38 };
const HALIFAX: Point = { latitude: 44.65, longitude: -63.57 };

// ---------------------------------------------------------------------------
// Fixed copy
// ---------------------------------------------------------------------------

const BR_FOOTER =
  '---\n*Data source: INMET (Instituto Nacional de Meteorologia, Brazil), via its public CAP feed (reproduction permitted with the source cited); alerts shown unmodified as issued, times as published.*\n';
const NZ_FOOTER =
  '---\n*Data source: MetService (Meteorological Service of New Zealand), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n';
const MX_FOOTER =
  '---\n*Data source: SMN (Servicio Meteorológico Nacional, CONAGUA), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n';
const CR_FOOTER =
  '---\n*Data source: IMN (Instituto Meteorológico Nacional, Costa Rica), via its public CAP feed (public domain); alerts shown unmodified as issued, times as published.*\n';
const AR_FOOTER =
  '---\n*Data source: SMN Argentina (Servicio Meteorológico Nacional), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n';
const EC_FOOTER =
  '---\n*Data source: INAMHI (Instituto Nacional de Meteorología e Hidrología, Ecuador), via its public CAP feed (public domain); alerts shown unmodified as issued, times as published.*\n';
const CO_FOOTER =
  '---\n*Data source: IDEAM (Instituto de Hidrología, Meteorología y Estudios Ambientales), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n';
const CA_FOOTER =
  '---\n*Data source: Environment and Climate Change Canada (MSC GeoMet). Alert content shown unaltered.*\n';

const NORONHA_HEAD = '# Weather Alerts — Brazil\n\n**Location:** -3.8500, -32.4200\n\n';
const USHUAIA_HEAD = '# Weather Alerts — Argentina\n\n**Location:** -54.8000, -68.3000\n\n';
/** Why no answer for Costa Rica is an all-clear, and the note with it under the header. */
const CR_REASON =
  "IMN does not put every warning into this feed, or puts it there hours later, so a warning can be missing here (IMN's own list: https://www.imn.ac.cr/web/imn/avisos-meteorologicos).";
const CR_NOTE = `⚠️ *${CR_REASON} This is not a complete list.*\n\n`;
const COCO_HEAD = '# Weather Alerts — Costa Rica\n\n**Location:** 5.5300, -87.0600\n\n';
const SOCORRO_HEAD = '# Weather Alerts — Mexico\n\n**Location:** 18.7900, -110.9700\n\n';

const NORONHA_LINE =
  'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n';
const NORONHA_REASON =
  'In an earlier check of this feed, no warning area was drawn over Fernando de Noronha and the Rocas Atoll, so a warning for this place may be missing here.*\n\n';
const USHUAIA_REASON =
  "SMN's warnings can name Tierra del Fuego in their text, but in an earlier check of this feed no warning area was drawn over it, so a warning for this place may be missing here.*\n\n";
const SAN_ANDRES_REASON =
  "IDEAM's sea warnings cover San Andrés and Providencia, but in an earlier check of this feed no land warning named this place, so a warning for this place may be missing here.*\n\n";
const NORONHA_QUIET =
  NORONHA_HEAD +
  NORONHA_LINE +
  "*Checked against INMET's public CAP feed — no active warnings nationwide. " +
  NORONHA_REASON +
  BR_FOOTER;

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

/** A closed square ring of half-side one degree around a point. */
function ringAround({ latitude, longitude }: Point): Array<[number, number]> {
  return [
    [latitude - 1, longitude - 1],
    [latitude - 1, longitude + 1],
    [latitude + 1, longitude + 1],
    [latitude + 1, longitude - 1],
    [latitude - 1, longitude - 1]
  ];
}

function warning(countryCode: string, polygons: Array<Array<[number, number]>>, identifier = 'W-1'): NationalCapWarning {
  return {
    identifier,
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Strong wind',
    severity: 'Severe',
    sent: '2026-12-24T06:00:00-03:00',
    expires: '2026-12-25T06:00:00-03:00',
    description: 'Gusts of 90 km/h.',
    areaDesc: ['Test area'],
    polygons,
    countryCode
  };
}

function elsewhere(countryCode: string, ringPoint: Point, count: number): NationalCapWarning[] {
  return Array.from({ length: count }, (_, i) => warning(countryCode, [ringAround(ringPoint)], `W-${i}`));
}

type NationalFake = NationalCapService & { getWarnings: ReturnType<typeof vi.fn> };

function nationalFake(warnings: NationalCapWarning[], over: Partial<NationalCapResult> = {}): NationalFake {
  const result: NationalCapResult = {
    warnings,
    unavailableCount: 0,
    polygonUnavailableCount: 0,
    indexTrimmed: false,
    ...over
  };
  return { getWarnings: vi.fn(async () => result) } as unknown as NationalFake;
}

const noaa = {} as unknown as NOAAService;
const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = {} as unknown as GeocodingService;

type Result = Awaited<ReturnType<typeof handleGetAlerts>>;

async function askCap(
  point: Point,
  country: string,
  national: NationalCapService,
  args: Record<string, unknown> = {}
): Promise<Result> {
  return handleGetAlerts(
    { ...point, ...args },
    noaa,
    emptyStore,
    geocoding,
    undefined,
    undefined,
    nominatimAnswering(country),
    undefined,
    national
  );
}

const textOf = (result: Result): string => result.content.map(block => block.text).join('');

/** The feed was read once, for this country, and the answer is a disclosure, not an error. */
function expectOneRead(result: Result, national: NationalFake, country: string): void {
  expect(national.getWarnings.mock.calls).toEqual([[country]]);
  expect('isError' in result).toBe(false);
}

// ---------------------------------------------------------------------------
// National CAP feeds
// ---------------------------------------------------------------------------

describe('national CAP: a remote place on a quiet feed gets no ✅', () => {
  const rows: Array<[string, string, Point, string]> = [
    ['Fernando de Noronha', 'br', NORONHA, NORONHA_QUIET],
    [
      'Raoul Island',
      'nz',
      RAOUL,
      '# Weather Alerts — New Zealand\n\n**Location:** -29.2700, -177.9200\n\n' +
        'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against MetService's public CAP feed — no active warnings nationwide. " +
        'In an earlier check of this feed, no warning area was drawn over the Kermadec Islands, so a warning for this place may be missing here.*\n\n' +
        NZ_FOOTER
    ],
    [
      'Socorro',
      'mx',
      SOCORRO,
      SOCORRO_HEAD +
        'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against SMN-CONAGUA's public CAP feed — no active warnings nationwide. " +
        'In an earlier check of this feed, no warning area was drawn over the Revillagigedo Islands, so a warning for this place may be missing here.*\n\n' +
        MX_FOOTER
    ],
    [
      'Isla del Coco',
      'cr',
      COCO,
      COCO_HEAD +
        'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against IMN's public CAP feed. " +
        'In an earlier check of this feed, no warning named Isla del Coco, so a warning for this place may be missing here. ' +
        `${CR_REASON}*\n\n` +
        CR_FOOTER
    ],
    [
      'Ushuaia',
      'ar',
      USHUAIA,
      USHUAIA_HEAD +
        'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against SMN Argentina's public CAP feed — no active warnings nationwide. " +
        "SMN's warnings can name Tierra del Fuego in their text, but in an earlier check of this feed no warning area was drawn over it, so a warning for this place may be missing here.*\n\n" +
        AR_FOOTER
    ],
    [
      'San Andrés',
      'co',
      SAN_ANDRES,
      '# Weather Alerts — Colombia\n\n**Location:** 12.5800, -81.7000\n\n' +
        'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against IDEAM's public CAP feed — no active warnings nationwide. " +
        "IDEAM's sea warnings cover San Andrés and Providencia, but in an earlier check of this feed no land warning named this place, so a warning for this place may be missing here.*\n\n" +
        CO_FOOTER
    ]
  ];

  it.each(rows)('%s', async (_place, country, point, expected) => {
    const national = nationalFake([]);
    const result = await askCap(point, country, national);

    expect(textOf(result)).toBe(expected);
    expect(textOf(result)).not.toContain('✅');
    expect('isError' in result).toBe(false);
    // The feed is still read, once.
    expect(national.getWarnings.mock.calls).toEqual([[country]]);
  });
});

describe('national CAP: a remote place with warnings elsewhere in the country', () => {
  it('Fernando de Noronha, 12 warnings and one warning', async () => {
    const twelveFeed = nationalFake(elsewhere('br', RECIFE, 12));
    const twelve = await askCap(NORONHA, 'br', twelveFeed);
    expectOneRead(twelve, twelveFeed, 'br');
    expect(textOf(twelve)).toBe(
      NORONHA_HEAD +
        NORONHA_LINE +
        "*Checked against INMET's public CAP feed — 12 active warnings in Brazil, none drawn over this point. " +
        NORONHA_REASON +
        BR_FOOTER
    );

    const oneFeed = nationalFake(elsewhere('br', RECIFE, 1));
    const one = await askCap(NORONHA, 'br', oneFeed);
    expectOneRead(one, oneFeed, 'br');
    expect(textOf(one)).toBe(
      NORONHA_HEAD +
        NORONHA_LINE +
        "*Checked against INMET's public CAP feed — 1 active warning in Brazil, none drawn over this point. " +
        NORONHA_REASON +
        BR_FOOTER
    );
  });

  it('Raoul Island', async () => {
    const national = nationalFake(elsewhere('nz', CHATHAM, 2));
    const result = await askCap(RAOUL, 'nz', national);
    expectOneRead(result, national, 'nz');
    expect(textOf(result)).toBe(
      '# Weather Alerts — New Zealand\n\n**Location:** -29.2700, -177.9200\n\n' +
        'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against MetService's public CAP feed — 2 active warnings in New Zealand, none drawn over this point. " +
        'In an earlier check of this feed, no warning area was drawn over the Kermadec Islands, so a warning for this place may be missing here.*\n\n' +
        NZ_FOOTER
    );
  });

  it('Ushuaia', async () => {
    const national = nationalFake(elsewhere('ar', RIO_GALLEGOS, 3));
    const result = await askCap(USHUAIA, 'ar', national);
    expectOneRead(result, national, 'ar');
    expect(textOf(result)).toBe(
      USHUAIA_HEAD +
        'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against SMN Argentina's public CAP feed — 3 active warnings in Argentina, none drawn over this point. " +
        "SMN's warnings can name Tierra del Fuego in their text, but in an earlier check of this feed no warning area was drawn over it, so a warning for this place may be missing here.*\n\n" +
        AR_FOOTER
    );
  });

  it('the text is the same at every detail level', async () => {
    for (const detail of ['summary', 'standard', 'full']) {
      expect(textOf(await askCap(NORONHA, 'br', nationalFake([]), { detail })), detail).toBe(NORONHA_QUIET);
    }
  });
});

const WARNING_BLOCK =
  '🟠 **Strong wind**\n\n---\n**Severity:** Severe | **Urgency:** Unknown | **Certainty:** Unknown\n**Area:** Test area\n' +
  '**Issued:** 2026-12-24 06:00 (-03:00)\n**Expires:** 2026-12-25 06:00 (-03:00)\n\n';
const STANDARD_HINT = '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n';
const COUNTRY_LEVEL_HEAD =
  '**Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*\n\n';

describe('national CAP: a warning that the feed holds is still listed', () => {
  it('Fernando de Noronha and Ushuaia, inside a drawn area: matched to the point', async () => {
    expect(textOf(await askCap(NORONHA, 'br', nationalFake([warning('br', [ringAround(NORONHA)])])))).toBe(
      NORONHA_HEAD + '⚠️ **1 active warning matched to your location**\n\n' + WARNING_BLOCK + STANDARD_HINT + BR_FOOTER
    );
    expect(textOf(await askCap(USHUAIA, 'ar', nationalFake([warning('ar', [ringAround(USHUAIA)])])))).toBe(
      USHUAIA_HEAD + '⚠️ **1 active warning matched to your location**\n\n' + WARNING_BLOCK + STANDARD_HINT + AR_FOOTER
    );
  });

  it('Fernando de Noronha, a warning without an area: the country-level block', async () => {
    expect(textOf(await askCap(NORONHA, 'br', nationalFake([warning('br', [])])))).toBe(
      NORONHA_HEAD + COUNTRY_LEVEL_HEAD + WARNING_BLOCK + STANDARD_HINT + BR_FOOTER
    );
  });

  it('Isla del Coco, any warning in the country: the country-level block', async () => {
    expect(textOf(await askCap(COCO, 'cr', nationalFake([warning('cr', [])])))).toBe(
      COCO_HEAD +
        CR_NOTE +
        COUNTRY_LEVEL_HEAD +
        WARNING_BLOCK +
        '**Description:**\n```\nGusts of 90 km/h.\n```\n\n' +
        '*Showing standard detail. Use detail="full" to list up to 25 warnings and to add any web link.*\n\n' +
        CR_FOOTER
    );
  });

  it('Socorro, a warning drawn elsewhere: the Mexican list, as before', async () => {
    expect(textOf(await askCap(SOCORRO, 'mx', nationalFake(elsewhere('mx', { latitude: 28, longitude: -110 }, 1))))).toBe(
      SOCORRO_HEAD +
        'ℹ️ **No drawn warning area covers your location in Mexico.**\n\n' +
        "*Checked against SMN-CONAGUA's public CAP feed — 1 active warning in Mexico, none drawn over this point. SMN-CONAGUA's warnings name whole states but draw only parts of them, so a warning below may still apply here: check the states it names.*\n\n" +
        '**In force in Mexico, not drawn over this point:**\n- **Warning:** Strong wind, Severe: Test area\n\n' +
        MX_FOOTER
    );
  });
});

describe('national CAP: the answers that had no ✅ at Fernando de Noronha give the reason, but not where nothing loaded', () => {
  const UNREAD_LINE =
    '⚠️ *1 alert in the INMET feed could not be loaded and is not shown — this is not an all-clear for those alerts.*\n\n';

  it('one unread document and nothing else loaded', async () => {
    expect(textOf(await askCap(NORONHA, 'br', nationalFake([], { unavailableCount: 1 })))).toBe(
      NORONHA_HEAD +
        UNREAD_LINE +
        'ℹ️ **The INMET alert list could not be loaded for your location.**\n\n' +
        BR_FOOTER
    );
  });

  it('one unread document beside a loaded one', async () => {
    expect(textOf(await askCap(NORONHA, 'br', nationalFake(elsewhere('br', RECIFE, 1), { unavailableCount: 1 })))).toBe(
      NORONHA_HEAD +
        UNREAD_LINE +
        'ℹ️ **No alert covering your location among those that could be read.**\n\n' +
        "*Checked against INMET's public CAP feed — 1 active warning in Brazil, none drawn over this point. The 1 alert above could not be read, so this is not a full all-clear. " +
        NORONHA_REASON +
        BR_FOOTER
    );
  });

  it('a trimmed index', async () => {
    expect(textOf(await askCap(NORONHA, 'br', nationalFake([], { indexTrimmed: true })))).toBe(
      NORONHA_HEAD +
        '*Note: the INMET feed listed more than 200 alerts within the index window; only the first 200 entries within the index window were checked.*\n\n' +
        'ℹ️ **No alert covering your location among those checked — this is not an all-clear.**\n\n' +
        "*Checked against INMET's public CAP feed — no active warnings among the first 200 entries within the index window; the rest of the window was not checked. " +
        NORONHA_REASON +
        BR_FOOTER
    );
  });
});

describe('national CAP: a listed place on a partial read and on a cut index', () => {
  const UNREAD_CLOSING = ' The 1 alert above could not be read, so this is not a full all-clear.';
  const PLACES: Array<[string, string, Point, Point, string, string]> = [
    ['Fernando de Noronha', 'br', NORONHA, RECIFE, 'Brazil', NORONHA_REASON],
    [
      'Raoul Island',
      'nz',
      RAOUL,
      CHATHAM,
      'New Zealand',
      'In an earlier check of this feed, no warning area was drawn over the Kermadec Islands, so a warning for this place may be missing here.*\n\n'
    ],
    ['Ushuaia', 'ar', USHUAIA, RIO_GALLEGOS, 'Argentina', USHUAIA_REASON],
    ['San Andrés', 'co', SAN_ANDRES, BOGOTA, 'Colombia', SAN_ANDRES_REASON]
  ];

  it.each(PLACES)('%s: never "elsewhere", and no ✅', async (_place, code, point, ringPoint, country, reason) => {
    for (const [count, words] of [
      [1, '1 active warning'],
      [2, '2 active warnings']
    ] as const) {
      const partial = textOf(await askCap(point, code, nationalFake(elsewhere(code, ringPoint, count), { unavailableCount: 1 })));
      expect(partial).toContain('ℹ️ **No alert covering your location among those that could be read.**\n\n');
      expect(partial).toContain(` — ${words} in ${country}, none drawn over this point.${UNREAD_CLOSING} ${reason}`);

      const cut = textOf(await askCap(point, code, nationalFake(elsewhere(code, ringPoint, count), { indexTrimmed: true })));
      expect(cut).toContain('ℹ️ **No alert covering your location among those checked — this is not an all-clear.**\n\n');
      expect(cut).toMatch(
        new RegExp(` — ${words} in ${country}, none drawn over this point; alerts beyond the first \\d+ [a-z ]+ were not checked\\. `)
      );
      expect(cut).toContain(` were not checked. ${reason}`);

      for (const text of [partial, cut]) {
        expect(text).not.toContain('elsewhere');
        expect(text).not.toContain('✅');
      }
    }
  });

  it('Recife keeps "elsewhere" in both', async () => {
    const partial = textOf(await askCap(RECIFE, 'br', nationalFake(elsewhere('br', NORONHA, 2), { unavailableCount: 1 })));
    expect(partial).toContain(` — 2 active warnings elsewhere in Brazil.${UNREAD_CLOSING}*\n\n`);
    const cut = textOf(await askCap(RECIFE, 'br', nationalFake(elsewhere('br', NORONHA, 1), { indexTrimmed: true })));
    expect(cut).toContain(
      ' — 1 active warning elsewhere in Brazil; alerts beyond the first 200 entries within the index window were not checked.*\n\n'
    );
  });

  // Some documents loaded, or the answer would say that the whole list did not.
  const oneOfTwo = (warnings: NationalCapWarning[] = [], over: Partial<NationalCapResult> = {}): NationalFake =>
    nationalFake(warnings, {
      unavailableCount: 1,
      documentOutcomes: { loaded: 1, unusable: 1, refused: 0, unreachable: 0, unsettled: 0 },
      ...over
    });
  const NONE_IN_FORCE = 'ℹ️ **No alert in force among those that could be read.**\n\n';

  it.each<[string, string, Point, string, string]>([
    [
      'Trindade',
      'br',
      { latitude: -20.51, longitude: -29.32 },
      'INMET',
      'In an earlier check of this feed, no warning area was drawn over Trindade and Martim Vaz, so a warning for this place may be missing here.*\n\n'
    ],
    [
      'Isla del Coco',
      'cr',
      COCO,
      'IMN',
      'In an earlier check of this feed, no warning named Isla del Coco, so a warning for this place may be missing here.*\n\n'
    ],
    ['San Andrés', 'co', SAN_ANDRES, 'IDEAM', SAN_ANDRES_REASON]
  ])('%s, nothing in force and one unread document: the reason ends the line', async (_place, code, point, publisher, reason) => {
    const text = textOf(await askCap(point, code, oneOfTwo()));
    // IMN leaves warnings out of its feed, so there the sentence speaks for the feed alone, under the note.
    const headline = code === 'cr' ? "ℹ️ **No alert in force among those of IMN's feed that could be read.**\n\n" : NONE_IN_FORCE;
    expect(text.includes(CR_NOTE)).toBe(code === 'cr');
    expect(text).toContain(
      `${headline}*Checked against ${publisher}'s public CAP feed.${UNREAD_CLOSING} ${reason}---\n`
    );
    expect(text).not.toContain('✅');
  });

  it('São Paulo, the same: no reason', async () => {
    const text = textOf(await askCap({ latitude: -23.55, longitude: -46.63 }, 'br', oneOfTwo()));
    expect(text).toContain(`${NONE_IN_FORCE}*Checked against INMET's public CAP feed.${UNREAD_CLOSING}*\n\n---\n`);
  });

  it('Fernando de Noronha, one unread document and a cut index: both are named, then the reason once', async () => {
    const text = textOf(await askCap(NORONHA, 'br', oneOfTwo(elsewhere('br', RECIFE, 1), { indexTrimmed: true })));
    expect(text).toContain(
      ' — 1 active warning in Brazil, none drawn over this point. The 1 alert above could not be read and alerts beyond the first 200 entries within the index window were not checked, so this is not a full all-clear. ' +
        NORONHA_REASON +
        '---\n'
    );
    expect(text.split('In an earlier check')).toHaveLength(2);
  });

  it('Ushuaia, a cut index of a feed with no window, and nothing in force', async () => {
    const text = textOf(await askCap(USHUAIA, 'ar', nationalFake([], { indexTrimmed: true })));
    expect(text).toMatch(/ — no active warnings among the first \d+ alerts; the rest of the feed was not checked\. SMN's/);
    expect(text).toContain(`the rest of the feed was not checked. ${USHUAIA_REASON}`);
  });

  it('Fernando de Noronha, a warning drawn over it beside an unread document: listed, and no reason', async () => {
    const text = textOf(await askCap(NORONHA, 'br', oneOfTwo([warning('br', [ringAround(NORONHA)])])));
    expect(text).toContain('⚠️ **1 active warning matched to your location**\n\n');
    expect(text).not.toContain('In an earlier check');
  });
});

describe('a listed place with two points: a warning over one of them only', () => {
  // Half-side 0.5 degrees, so that the ring over Rocas leaves Noronha out, 1.4 degrees away.
  const smallRing = ({ latitude, longitude }: Point): Array<[number, number]> => [
    [latitude - 0.5, longitude - 0.5],
    [latitude - 0.5, longitude + 0.5],
    [latitude + 0.5, longitude + 0.5],
    [latitude + 0.5, longitude - 0.5],
    [latitude - 0.5, longitude - 0.5]
  ];
  const overRocas = (): NationalFake => nationalFake([warning('br', [smallRing(ROCAS)])]);
  const NORONHA_BODY =
    NORONHA_LINE +
    "*Checked against INMET's public CAP feed — 1 active warning in Brazil, none drawn over this point. " +
    NORONHA_REASON;

  it('a ring over Rocas: Noronha speaks for its own point, and Rocas lists the warning', async () => {
    expect(textOf(await askCap(NORONHA, 'br', overRocas()))).toBe(NORONHA_HEAD + NORONHA_BODY + BR_FOOTER);
    expect(textOf(await askCap(ROCAS, 'br', overRocas()))).toBe(
      '# Weather Alerts — Brazil\n\n**Location:** -3.8600, -33.8000\n\n' +
        '⚠️ **1 active warning matched to your location**\n\n' +
        WARNING_BLOCK +
        STANDARD_HINT +
        BR_FOOTER
    );
  });

  it('the same through get_weather_summary', async () => {
    const summary = async (point: Point): Promise<string> => {
      const out = await handleGetWeatherSummary(
        { ...point, include: ['alerts'] },
        noaa,
        {} as unknown as OpenMeteoService,
        {} as unknown as NCEIService,
        emptyStore,
        geocoding,
        undefined,
        undefined,
        nominatimAnswering('br'),
        undefined,
        overRocas()
      );
      return out.content[0].text;
    };
    const noronha = await summary(NORONHA);
    expect(noronha).toContain(NORONHA_BODY);
    expect(noronha).not.toContain('✅');
    expect(await summary(ROCAS)).toContain(
      '⚠️ **1 active warning matched to your location**\n\n**Matched to your location:** Severe: 1\n'
    );
  });

  it('a ring over Río Grande: Ushuaia speaks for its own point', async () => {
    const feed = nationalFake([warning('ar', [smallRing(RIO_GRANDE)])]);
    expect(textOf(await askCap(USHUAIA, 'ar', feed))).toBe(
      USHUAIA_HEAD +
        'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against SMN Argentina's public CAP feed — 1 active warning in Argentina, none drawn over this point. " +
        "SMN's warnings can name Tierra del Fuego in their text, but in an earlier check of this feed no warning area was drawn over it, so a warning for this place may be missing here.*\n\n" +
        AR_FOOTER
    );
    expect(textOf(await askCap(RIO_GRANDE, 'ar', feed))).toContain('⚠️ **1 active warning matched to your location**');
  });
});

describe('the place follows the coordinates, by every way in', () => {
  it.each(['BR', 'br '])('a saved place with the country code "%s" needs no lookup', async country_code => {
    const store = {
      get: vi.fn(() => ({
        name: 'Fernando de Noronha',
        ...NORONHA,
        country_code,
        saved_at: '2026-12-24T00:00:00.000Z',
        updated_at: '2026-12-24T00:00:00.000Z'
      }))
    } as unknown as LocationStore;
    const { service, reverseCountry } = nominatimWithMock(async () => null);
    const national = nationalFake([]);
    const result = await handleGetAlerts(
      { location_name: 'island' },
      noaa,
      store,
      geocoding,
      undefined,
      undefined,
      service,
      undefined,
      national
    );

    expect(textOf(result).endsWith(NORONHA_QUIET)).toBe(true);
    expect(textOf(result)).not.toContain('✅');
    expect(reverseCountry).not.toHaveBeenCalled();
    expect(national.getWarnings.mock.calls).toEqual([['br']]);
  });

  it('get_weather_summary prints the same answer', async () => {
    const out = await handleGetWeatherSummary(
      { ...NORONHA, include: ['alerts'] },
      noaa,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      emptyStore,
      geocoding,
      undefined,
      undefined,
      nominatimAnswering('br'),
      undefined,
      nationalFake([])
    );
    const text = out.content[0].text;
    expect(text).toContain(
      NORONHA_LINE + "*Checked against INMET's public CAP feed — no active warnings nationwide. " + NORONHA_REASON
    );
    expect(text).not.toContain('✅');
  });
});

describe('national CAP: every other place keeps its ✅ on a quiet feed', () => {
  const rows: Array<[string, string, Point, string]> = [
    [
      'Recife',
      'br',
      RECIFE,
      '# Weather Alerts — Brazil\n\n**Location:** -8.0500, -34.9000\n\n' +
        '✅ **No active weather alerts for your location in Brazil.**\n\n' +
        "*Checked against INMET's public CAP feed — no active warnings nationwide.*\n\n" +
        BR_FOOTER
    ],
    [
      'the Chatham Islands',
      'nz',
      CHATHAM,
      '# Weather Alerts — New Zealand\n\n**Location:** -43.9500, -176.5500\n\n' +
        '✅ **No active weather alerts for your location in New Zealand.**\n\n' +
        "*Checked against MetService's public CAP feed — no active warnings nationwide.*\n\n" +
        NZ_FOOTER
    ],
    [
      'Galápagos',
      'ec',
      GALAPAGOS,
      '# Weather Alerts — Ecuador\n\n**Location:** -0.7400, -90.3100\n\n' +
        '✅ **No active weather alerts for your location in Ecuador.**\n\n' +
        "*Checked against INAMHI's public CAP feed — no active warnings nationwide.*\n\n" +
        EC_FOOTER
    ],
    [
      'Bogotá',
      'co',
      BOGOTA,
      '# Weather Alerts — Colombia\n\n**Location:** 4.7100, -74.0700\n\n' +
        '✅ **No active weather alerts for your location in Colombia.**\n\n' +
        "*Checked against IDEAM's public CAP feed — no active warnings nationwide.*\n\n" +
        CO_FOOTER
    ],
    [
      'Río Gallegos',
      'ar',
      RIO_GALLEGOS,
      '# Weather Alerts — Argentina\n\n**Location:** -51.6200, -69.2200\n\n' +
        '✅ **No active weather alerts for your location in Argentina.**\n\n' +
        "*Checked against SMN Argentina's public CAP feed — no active warnings nationwide.*\n\n" +
        AR_FOOTER
    ]
  ];

  it.each(rows)('%s', async (_place, country, point, expected) => {
    expect(textOf(await askCap(point, country, nationalFake([])))).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// Environment Canada
// ---------------------------------------------------------------------------

/** A marine zone drawn around the point, with one gale warning in force. */
function zoneAround({ latitude, longitude }: Point): GeoMetMarineFeature {
  const ring = ringAround({ latitude, longitude }).map(([lat, lon]) => [lon, lat]);
  return {
    type: 'Feature',
    id: 'zone-1',
    geometry: { type: 'Polygon', coordinates: [ring] },
    properties: {
      area: { value: { en: 'Test Bank' } },
      lastUpdated: '2026-12-24T10:00:00Z',
      warnings: {
        locations: [
          {
            name: { en: 'Test Bank - all' },
            events: [{ name: { en: 'Gale warning' }, status: { en: 'IN EFFECT' } }]
          }
        ]
      }
    }
  } as unknown as GeoMetMarineFeature;
}

const CANADIAN_ALERT = {
  type: 'Feature',
  id: 'a1',
  properties: {
    alert_type: 'warning',
    alert_name_en: 'wind warning',
    status_en: 'active',
    expiration_datetime: '2099-01-01T00:00:00.000Z',
    feature_id: 'a1',
    feature_name_en: 'Test zone',
    province: 'NS'
  }
} as GeoMetAlertFeature;

type GeoMetFake = GeoMetService & {
  getAlerts: ReturnType<typeof vi.fn>;
  getMarineZones: ReturnType<typeof vi.fn>;
};

function geoMetFake(alerts: GeoMetAlertList, zones: GeoMetMarineFeature[] | 'fail' = []): GeoMetFake {
  return {
    getAlerts: vi.fn(async () => alerts),
    getMarineZones: vi.fn(async () => {
      if (zones === 'fail') {
        throw new Error('marine read down');
      }
      return zones;
    })
  } as unknown as GeoMetFake;
}

async function askCanada(point: Point, geoMet: GeoMetService): Promise<Result> {
  return handleGetAlerts({ ...point }, noaa, emptyStore, geocoding, undefined, geoMet, nominatimAnswering('ca'));
}

const MARINE_SECTION =
  '## Marine warnings — Environment Canada\n\n### Test Bank\n\n- **Gale warning** — Test Bank - all\n\n' +
  '*Environment Canada marine page for this zone updated 2026-12-24 10:00 AM UTC.*\n\n';

describe('Environment Canada: a place without a public forecast zone', () => {
  const places: Array<[string, Point, string, string]> = [
    [
      'Alert',
      ALERT,
      '# Weather Alerts — Canada\n\n**Location:** 82.5000, -62.3500\n\n',
      'ℹ️ **No active public weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against Environment Canada's public weather alerts. Environment Canada has no public forecast zone for Alert, so a warning for this place may be missing here.*\n\n"
    ],
    [
      'Sable Island',
      SABLE,
      '# Weather Alerts — Canada\n\n**Location:** 43.9300, -59.9100\n\n',
      'ℹ️ **No active public weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against Environment Canada's public weather alerts. Environment Canada has no public forecast zone for Sable Island, so a warning for this place may be missing here.*\n\n"
    ]
  ];

  describe.each(places)('%s', (_place, point, head, notAllClear) => {
    it('no alert and no marine zone: not an all-clear, and both reads are made', async () => {
      const geoMet = geoMetFake([]);
      const result = await askCanada(point, geoMet);
      expect(textOf(result)).toBe(head + notAllClear + CA_FOOTER);
      expect('isError' in result).toBe(false);
      expect(geoMet.getAlerts.mock.calls).toEqual([[point.latitude, point.longitude]]);
      expect(geoMet.getMarineZones.mock.calls).toEqual([[point.latitude, point.longitude]]);
    });

    it('a matched marine zone: one more line, then the section', async () => {
      expect(textOf(await askCanada(point, geoMetFake([], [zoneAround(point)])))).toBe(
        head + notAllClear + 'Marine warnings are listed separately below.\n\n' + MARINE_SECTION + CA_FOOTER
      );
    });

    it('a failed marine read: the text as before', async () => {
      expect(textOf(await askCanada(point, geoMetFake([], 'fail')))).toBe(
        head +
          "No active weather alerts were found in Environment Canada's public weather alerts.\n\n" +
          '## Marine warnings — Environment Canada\n\n' +
          '⚠️ Environment Canada marine warnings could not be read — if this point is on or near Canadian waters, this is not an all-clear.\n\n' +
          CA_FOOTER
      );
    });

    it('an incomplete read: the text as before', async () => {
      expect(textOf(await askCanada(point, geoMetFake(Object.assign([], { incomplete: { matched: 3, read: 2 } }))))).toBe(
        head +
          'ℹ️ **No active alerts were found in the part of the GeoMet feed that could be read.**\n\n' +
          '*GeoMet lists 3 alerts for this area and only 2 could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
          CA_FOOTER
      );
    });

    it('one alert in the list: shown as before', async () => {
      expect(textOf(await askCanada(point, geoMetFake([CANADIAN_ALERT])))).toBe(
        head +
          '⚠️ **1 active alert found**\n\n🔶 **wind warning** (warning)\n\n---\n**Area:** Test zone, NS\n\n' +
          CA_FOOTER
      );
    });
  });

  it('Toronto and Halifax keep the ✅', async () => {
    expect(textOf(await askCanada(TORONTO, geoMetFake([])))).toBe(
      '# Weather Alerts — Canada\n\n**Location:** 43.6500, -79.3800\n\n✅ **No active weather alerts for this area.**\n\n' + CA_FOOTER
    );
    expect(textOf(await askCanada(HALIFAX, geoMetFake([], [zoneAround(HALIFAX)])))).toBe(
      '# Weather Alerts — Canada\n\n**Location:** 44.6500, -63.5700\n\n✅ **No active weather alerts for this area.**\n\n' +
        "This covers Environment Canada's public weather alerts. Marine warnings are listed separately below.\n\n" +
        MARINE_SECTION +
        CA_FOOTER
    );
  });
});
