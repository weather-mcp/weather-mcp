/**
 * get_alerts at Tierra del Fuego: a warning that names the place but draws another one is shown
 * (plan-alert-safety-leftovers D3). It gives a ⚠️ headline that is still no all-clear.
 *
 * The five documents in `smn-tierra-del-fuego/` are SMN's own of 2026-12-22, with one text. None
 * draws Tierra del Fuego. They run through the real service on a mocked axios (G70), with the clock
 * at 22:00 in Argentina on that day: SMN labels UTC as Argentine time, so their true end is 23:59
 * (G67). The other rows hand the handler made-up warnings.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: { create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: vi.fn() } } })) }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { joinEqualWarnings, warningNames } from '../../src/utils/unservedAlertPlaces.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';
import { withoutGravestWarnings } from '../helpers/gravestWarnings.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

interface Point {
  latitude: number;
  longitude: number;
}

const USHUAIA: Point = { latitude: -54.8, longitude: -68.3 };
const RIO_GALLEGOS: Point = { latitude: -51.62, longitude: -69.22 };
const BUENOS_AIRES: Point = { latitude: -34.6, longitude: -58.38 };
const NORONHA: Point = { latitude: -3.85, longitude: -32.42 };
const RECIFE: Point = { latitude: -8.05, longitude: -34.9 };

const HEAD = '# Weather Alerts — Argentina\n\n**Location:** -54.8000, -68.3000\n\n';
const ONE_NAMES =
  '⚠️ **1 active warning names Tierra del Fuego, but its drawn area does not cover this point. It may apply here. This is not an all-clear.**\n\n';
const twoOrMore = (count: number): string =>
  `⚠️ **${count} active warnings name Tierra del Fuego, but their drawn areas do not cover this point. They may apply here. This is not an all-clear.**\n\n`;
const JOINED = (warnings: number, entries: number): string =>
  `*${warnings} warnings with the same text are shown as ${entries}.*\n\n`;
const REASON =
  "SMN's warnings can name Tierra del Fuego in their text, but in an earlier check of this feed no warning area was drawn over it, so a warning for this place may be missing here.*\n\n";
const CORRECTED =
  "*SMN Argentina's feed labels UTC times as Argentine time. The times below are corrected to Argentine time.*\n\n";
const ALSO = '**Also in force, naming Tierra del Fuego but not drawn over this point:**\n\n';
const HINT_LIST = '*Showing standard detail. Use detail="full" to list up to 25 warnings and to add any web link.*\n\n';
const HINT_FEED = '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n';
const COUNTS_ONLY =
  '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n';
const SOURCE = '---\n*Data source: SMN Argentina (Servicio Meteorológico Nacional), via its public CAP feed (CC BY 4.0); ';
const FOOTER = `${SOURCE}alerts shown unmodified as issued, times as published.*\n`;
const FOOTER_CORRECTED = `${SOURCE}alert text shown unmodified as issued, times corrected as stated above.*\n`;

const noaa = {} as unknown as NOAAService;
const noStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const noGeocoding = {} as unknown as GeocodingService;

type Result = Awaited<ReturnType<typeof handleGetAlerts>>;

/** The start of a line that `withoutGravestWarnings` takes out. */
const gravestOf = (text: string): string[] => text.split('\n').filter(line => /^- (?:Extreme|Severe|…and)/.test(line));

async function ask(...question: Parameters<typeof askRaw>): Promise<string> {
  return withoutGravestWarnings(withoutHazardCounts(await askRaw(...question)));
}

async function askRaw(
  point: Point,
  national: NationalCapService,
  detail = 'standard',
  country = 'ar'
): Promise<string> {
  const result: Result = await handleGetAlerts(
    { ...point, detail },
    noaa,
    noStore,
    noGeocoding,
    undefined,
    undefined,
    nominatimAnswering(country),
    undefined,
    national
  );
  // A disclosure, never an error result (G45).
  expect('isError' in result).toBe(false);
  return result.content.map(block => block.text).join('');
}

// ---------------------------------------------------------------------------
// SMN's own documents
// ---------------------------------------------------------------------------

const DOCUMENTS = [1, 2, 3, 4, 5].map(n =>
  readFileSync(new URL(`../fixtures/smn-tierra-del-fuego/${n}.xml`, import.meta.url), 'utf8')
);
const DESCRIPTION =
  'Sobre la zona cordillerana de la Patagonia, se prevén lluvias persistentes y de variada intensidad, con registros estimados entre 15 y 40 mm, pudiendo ser superados localmente. El sur de Santa Cruz y Tierra del Fuego serán afectadas por lluvias persistentes y tormentas, con valores de precipitación acumulada entre 10 y 25 mm.';
const INSTRUCTION =
  '1- Evitá salir. 2- No saques la basura. 3- Limpiá desagües y sumideros. 4- Alejate de zonas inundables. 5- Cortá el suministro eléctrico si ingresa agua.';
const SMN_BLOCK =
  '🟡 **Lluvias**\n\n---\n**Severity:** Moderate | **Urgency:** Immediate | **Certainty:** Likely\n' +
  '**Issued:** 2026-12-22 20:25 (-03:00)\n**Onset:** 2026-12-22 20:25 (-03:00)\n**Expires:** 2026-12-22 23:59 (-03:00)\n' +
  `\n**Description:**\n\`\`\`\n${DESCRIPTION}\n\`\`\`\n\n**Instructions:**\n\`\`\`\n${INSTRUCTION}\n\`\`\`\n`;
const SENDER = '\n**Sender:** Servicio Meteorologico Nacional (SMN) de Argentina\n\n';

/** The real service, whose feed lists `bodies`; `null` is a document that does not load. */
function smn(bodies: Array<string | null>): NationalCapService {
  const feed = NATIONAL_CAP_FEEDS.ar;
  const urls = bodies.map((_, i) => `https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_20261222232501_Lluvias_${i + 1}.xml`);
  const items = urls.map(
    url => `<item>\n<title>Aviso</title>\n<link>${url}</link>\n<guid>${url}</guid>\n<pubDate>Tue, 22 Dec 2026 23:30:00 GMT</pubDate>\n</item>\n`
  );
  const index =
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n<channel>\n<title>Avisos</title>\n` +
    `<link>${feed.indexUrl}</link>\n<description>Avisos</description>\n${items.join('')}</channel>\n</rss>`;
  mockGet.mockImplementation(async (url: string) => {
    const data = url === feed.indexUrl ? index : bodies[urls.indexOf(url)];
    if (typeof data !== 'string') {
      throw new Error('no such document');
    }
    return { data, status: 200 };
  });
  return new NationalCapService({ now: () => new Date('2026-12-23T01:00:00Z') });
}

beforeEach(() => {
  mockGet.mockReset();
});

describe("SMN's five documents of 2026-12-22", () => {
  it('Ushuaia: one entry, with the text that names the place, at standard', async () => {
    expect(await ask(USHUAIA, smn(DOCUMENTS))).toBe(
      HEAD +
        ONE_NAMES +
        JOINED(5, 1) +
        `*Checked against SMN Argentina's public CAP feed — 5 active warnings in Argentina, none drawn over this point. ${REASON}` +
        CORRECTED +
        SMN_BLOCK +
        SENDER +
        HINT_LIST +
        FOOTER_CORRECTED
    );
  });

  it('full adds the web link and has no hint', async () => {
    expect(await ask(USHUAIA, smn(DOCUMENTS), 'full')).toBe(
      HEAD +
        ONE_NAMES +
        JOINED(5, 1) +
        `*Checked against SMN Argentina's public CAP feed — 5 active warnings in Argentina, none drawn over this point. ${REASON}` +
        CORRECTED +
        SMN_BLOCK +
        '\n**More info:** https://www.smn.gob.ar/alertas\n' +
        SENDER +
        FOOTER_CORRECTED
    );
  });

  it('summary: counts, and no line about times that are not printed', async () => {
    expect(await ask(USHUAIA, smn(DOCUMENTS), 'summary')).toBe(
      HEAD +
        ONE_NAMES +
        JOINED(5, 1) +
        `*Checked against SMN Argentina's public CAP feed — 5 active warnings in Argentina, none drawn over this point. ${REASON}` +
        '**Naming Tierra del Fuego, not drawn over this point:** Moderate: 1\n\n' +
        COUNTS_ONLY +
        FOOTER
    );
  });

  it('another text in one of them: two entries', async () => {
    const other = [...DOCUMENTS];
    other[2] = other[2].replace('Evit&#xE1; salir', 'Qued&#xE1;te en casa');
    expect(other[2]).not.toBe(DOCUMENTS[2]);
    const text = await ask(USHUAIA, smn(other));
    expect(text).toContain(HEAD + twoOrMore(2) + JOINED(4, 1) + '*Checked');
    expect(text.match(/🟡 \*\*Lluvias\*\*/g)).toHaveLength(2);
    expect(text).toContain('Quedáte en casa');
  });

  it('a partial read keeps its own closing words', async () => {
    expect(await ask(USHUAIA, smn([DOCUMENTS[0], DOCUMENTS[1], null]))).toBe(
      HEAD +
        '⚠️ *1 alert in the SMN Argentina feed could not be loaded and is not shown — this is not an all-clear for those alerts.*\n\n' +
        ONE_NAMES +
        JOINED(2, 1) +
        "*Checked against SMN Argentina's public CAP feed — 2 active warnings in Argentina, none drawn over this point. " +
        `The 1 alert above could not be read, so this is not a full all-clear. ${REASON}` +
        CORRECTED +
        SMN_BLOCK +
        SENDER +
        HINT_LIST +
        FOOTER_CORRECTED
    );
  });

  it('Río Gallegos and Buenos Aires: as before', async () => {
    for (const [point, printed] of [
      [RIO_GALLEGOS, '-51.6200, -69.2200'],
      [BUENOS_AIRES, '-34.6000, -58.3800']
    ] as const) {
      expect(await ask(point, smn(DOCUMENTS))).toBe(
        `# Weather Alerts — Argentina\n\n**Location:** ${printed}\n\n` +
          '✅ **No active weather alerts for your location in Argentina.**\n\n' +
          "*Checked against SMN Argentina's public CAP feed — 5 active warnings elsewhere in Argentina, none covering this point.*\n\n" +
          FOOTER
      );
    }
  });

  it('get_weather_summary prints the same answer', async () => {
    const out = await handleGetWeatherSummary(
      { ...USHUAIA, include: ['alerts'] },
      noaa,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      noStore,
      noGeocoding,
      undefined,
      undefined,
      nominatimAnswering('ar'),
      undefined,
      smn(DOCUMENTS)
    );
    const text = out.content[0].text;
    expect(text).toContain(HEAD + ONE_NAMES);
    expect(text).not.toContain('✅');
  });
});

// ---------------------------------------------------------------------------
// Made-up warnings
// ---------------------------------------------------------------------------

function ringAround({ latitude, longitude }: Point): Array<[number, number]> {
  return [
    [latitude - 1, longitude - 1],
    [latitude - 1, longitude + 1],
    [latitude + 1, longitude + 1],
    [latitude + 1, longitude - 1],
    [latitude - 1, longitude - 1]
  ];
}

function warning(over: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return {
    identifier: 'W-1',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Viento',
    severity: 'Severe',
    sent: '2026-12-24T06:00:00-03:00',
    expires: '2026-12-25T06:00:00-03:00',
    description: 'Viento en Tierra del Fuego.',
    areaDesc: [],
    polygons: [ringAround(RIO_GALLEGOS)],
    countryCode: 'ar',
    ...over
  };
}

const overUshuaia = (count: number): NationalCapWarning[] =>
  Array.from({ length: count }, (_, i) =>
    warning({ identifier: `M-${i}`, event: `Encima ${i}`, description: 'Lluvia.', polygons: [ringAround(USHUAIA)] })
  );
const naming = (count: number): NationalCapWarning[] =>
  Array.from({ length: count }, (_, i) => warning({ identifier: `N-${i}`, event: `Nombrado ${i}` }));

function feedOf(warnings: NationalCapWarning[], over: Partial<NationalCapResult> = {}): NationalCapService {
  const result: NationalCapResult = {
    warnings,
    unavailableCount: 0,
    polygonUnavailableCount: 0,
    indexTrimmed: false,
    ...over
  };
  return { getWarnings: vi.fn(async () => result) } as unknown as NationalCapService;
}

const block = (event: string, description = ''): string =>
  `🟠 **${event}**\n\n---\n**Severity:** Severe | **Urgency:** Unknown | **Certainty:** Unknown\n` +
  `**Issued:** 2026-12-24 06:00 (-03:00)\n**Expires:** 2026-12-25 06:00 (-03:00)\n${description}\n`;
const NAMED = '\n**Description:**\n```\nViento en Tierra del Fuego.\n```\n';

describe('nothing drawn over Ushuaia', () => {
  const CUT_NOTE =
    '*Note: the SMN Argentina feed listed more than 600 alerts; only the first 600 were checked.*\n\n';

  it('a cut index, with and without a naming warning', async () => {
    expect(await ask(USHUAIA, feedOf(naming(1), { indexTrimmed: true }))).toBe(
      HEAD +
        CUT_NOTE +
        ONE_NAMES +
        "*Checked against SMN Argentina's public CAP feed — 1 active warning in Argentina, none drawn over this point; alerts beyond the first 600 in the feed were not checked. " +
        REASON +
        block('Nombrado 0', NAMED) +
        HINT_LIST +
        FOOTER
    );

    const other = await ask(USHUAIA, feedOf([warning({ description: 'Viento.' })], { indexTrimmed: true }));
    expect(other).toContain('ℹ️ **No alert covering your location among those checked — this is not an all-clear.**\n\n');
    expect(other).not.toContain('Viento');
  });

  it('a partial read without a naming warning keeps its headline', async () => {
    const text = await ask(USHUAIA, feedOf([warning({ description: 'Viento.' })], { unavailableCount: 1 }));
    expect(text).toContain('ℹ️ **No alert covering your location among those that could be read.**\n\n');
    expect(text).toContain(`The 1 alert above could not be read, so this is not a full all-clear. ${REASON}`);
    expect(text).not.toContain('Viento');
  });

  it('two warnings, the most severe first; one that does not name the place is only counted', async () => {
    const list = [
      warning({ identifier: 'a', event: 'Viento', severity: 'Moderate' }),
      warning({ identifier: 'b', event: 'Nieve', severity: 'Extreme' }),
      warning({ identifier: 'c', event: 'Zonda', description: 'Mendoza.' })
    ];
    const text = await ask(USHUAIA, feedOf(list));
    expect(text).toContain(HEAD + twoOrMore(2));
    expect(text).toContain('3 active warnings in Argentina, none drawn over this point. ');
    expect(text.indexOf('🔴 **Nieve**')).toBeGreaterThan(0);
    expect(text.indexOf('🟡 **Viento**')).toBeGreaterThan(text.indexOf('🔴 **Nieve**'));
    expect(text).not.toContain('Zonda');
    expect(await ask(USHUAIA, feedOf(list), 'summary')).toContain(
      '**Naming Tierra del Fuego, not drawn over this point:** Extreme: 1 | Moderate: 1\n\n'
    );
  });

  it('12 warnings: 10 at standard and the rest counted, all at full', async () => {
    const standard = await ask(USHUAIA, feedOf(naming(12)));
    expect(standard).toContain(twoOrMore(12));
    expect(standard.match(/🟠 \*\*Nombrado/g)).toHaveLength(10);
    expect(standard).toContain('*…and 2 more warnings, mostly Severe. Use detail="full" to see more.*\n\n' + HINT_LIST);
    const full = await ask(USHUAIA, feedOf(naming(12)), 'full');
    expect(full.match(/🟠 \*\*Nombrado/g)).toHaveLength(12);
    expect(full).not.toContain('more warnings');
  });

  it('26 warnings: 25 at full and one counted; all counted at summary', async () => {
    const list = [...naming(25), warning({ identifier: 'last', event: 'Ultimo', severity: 'Minor' })];
    const full = await ask(USHUAIA, feedOf(list), 'full');
    expect(full.match(/🟠 \*\*Nombrado/g)).toHaveLength(25);
    expect(full).not.toContain('Ultimo');
    expect(full).toContain('*…and 1 more warning, mostly Minor.*\n\n');
    expect(await ask(USHUAIA, feedOf(list), 'summary')).toContain(
      '**Naming Tierra del Fuego, not drawn over this point:** Severe: 25 | Minor: 1\n\n'
    );
  });

  it('another listed place shows no such list: Fernando de Noronha', async () => {
    const drawn = warning({ countryCode: 'br', description: 'Fernando de Noronha.', polygons: [ringAround(RECIFE)] });
    const text = await ask(NORONHA, feedOf([drawn]), 'standard', 'br');
    expect(text).toContain('ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n');
    expect(text).not.toContain('Viento');
  });
});

describe('warnings that differ only in the headline or the area', () => {
  // Both name the place, and only one of the two texts says that Ushuaia is meant.
  const pair = (one: Partial<NationalCapWarning>, two: Partial<NationalCapWarning>): NationalCapWarning[] => [
    warning({ identifier: 'one', ...one }),
    warning({ identifier: 'two', ...two })
  ];
  const headlines = pair({ headline: 'Tierra del Fuego: Río Grande' }, { headline: 'Tierra del Fuego: Ushuaia' });
  const areas = pair({ areaDesc: ['TIERRA DEL FUEGO: RIO GRANDE'] }, { areaDesc: ['TIERRA DEL FUEGO: USHUAIA'] });

  describe.each(['standard', 'full'])('at %s', detail => {
    it.each([
      ['as listed', headlines],
      ['the other way round', [...headlines].reverse()]
    ])('two headlines are two entries, %s', async (_order, list) => {
      const text = await ask(USHUAIA, feedOf(list), detail);
      expect(text).toContain(twoOrMore(2) + '*Checked');
      expect(text).toContain('**Headline:** Tierra del Fuego: Río Grande\n');
      expect(text).toContain('**Headline:** Tierra del Fuego: Ushuaia\n');
      expect(text).not.toContain('with the same text');
    });

    it.each([
      ['as listed', areas, 'TIERRA DEL FUEGO: RIO GRANDE; TIERRA DEL FUEGO: USHUAIA'],
      ['the other way round', [...areas].reverse(), 'TIERRA DEL FUEGO: USHUAIA; TIERRA DEL FUEGO: RIO GRANDE']
    ])('two areas are one entry with both, %s', async (_order, list, printed) => {
      const text = await ask(USHUAIA, feedOf(list), detail);
      expect(text).toContain(ONE_NAMES + JOINED(2, 1) + '*Checked');
      expect(text).toContain(`**Area:** ${printed}\n`);
      expect(text.match(/🟠 \*\*Viento/g)).toHaveLength(1);
    });
  });

  it('beside a matched warning: the line under the heading, and both areas', async () => {
    const text = await ask(USHUAIA, feedOf([...overUshuaia(1), ...areas]));
    expect(text).toContain(`${block('Encima 0')}${ALSO}${JOINED(2, 1)}🟠 **Viento**\n`);
    expect(text).toContain('**Area:** TIERRA DEL FUEGO: RIO GRANDE; TIERRA DEL FUEGO: USHUAIA\n');
  });

  it('two groups and a single one: the line counts the joined ones only', async () => {
    const list = [
      ...areas,
      ...pair({ event: 'Nieve' }, { event: 'Nieve' }).map((one, i) => ({ ...one, identifier: `n${i}` })),
      warning({ identifier: 'z', event: 'Zonda' })
    ];
    expect(await ask(USHUAIA, feedOf(list))).toContain(
      twoOrMore(3) + JOINED(4, 2) + "*Checked against SMN Argentina's public CAP feed — 5 active warnings in Argentina"
    );
  });

  it('a cut index has the line too', async () => {
    expect(await ask(USHUAIA, feedOf(areas, { indexTrimmed: true }))).toContain(ONE_NAMES + JOINED(2, 1) + '*Checked');
  });

  it('summary beside a matched warning: the line under the naming counts', async () => {
    expect(await ask(USHUAIA, feedOf([...overUshuaia(1), ...areas]), 'summary')).toBe(
      HEAD +
        '⚠️ **1 active warning matched to your location**\n\n' +
        '**Matched to your location:** Severe: 1\n\n**Naming Tierra del Fuego, not drawn over this point:** Severe: 1\n\n' +
        JOINED(2, 1) +
        COUNTS_ONLY +
        FOOTER
    );
  });
});

describe('beside a warning that covers Ushuaia', () => {
  const PAIS = warning({ identifier: 'p', event: 'Pais', description: 'x', polygons: [] });

  it('summary: country-level and naming counts are two paragraphs', async () => {
    expect(await ask(USHUAIA, feedOf([PAIS, ...naming(2)]), 'summary')).toBe(
      HEAD +
        '**Country-level (no usable geometry):** Severe: 1\n\n**Naming Tierra del Fuego, not drawn over this point:** Severe: 2\n\n' +
        COUNTS_ONLY +
        FOOTER
    );
  });

  it.each([
    ['standard', 8],
    ['full', 23]
  ])('%s: %i matched and one country-level leave room for one of two naming ones', async (detail, count) => {
    const text = await ask(USHUAIA, feedOf([...overUshuaia(count), PAIS, ...naming(2)]), detail);
    expect(text.match(/🟠 \*\*Encima/g)).toHaveLength(count);
    expect(text.match(/🟠 \*\*Pais/g)).toHaveLength(1);
    expect(text.match(/🟠 \*\*Nombrado/g)).toHaveLength(1);
    expect(text).toContain('*…and 1 more warning, mostly Severe.');
  });

  it('a matched one: its block as before, then the naming one', async () => {
    expect(await ask(USHUAIA, feedOf([...naming(1), ...overUshuaia(1)]))).toBe(
      HEAD +
        '⚠️ **1 active warning matched to your location**\n\n' +
        block('Encima 0') +
        ALSO +
        block('Nombrado 0', NAMED) +
        HINT_FEED +
        FOOTER
    );
  });

  it('a country-level one: the same', async () => {
    const text = await ask(USHUAIA, feedOf([...naming(1), warning({ identifier: 'p', event: 'Pais', description: 'x', polygons: [] })]));
    expect(text).toContain('**Country-level warnings**');
    expect(text).toContain(block('Pais') + ALSO + block('Nombrado 0', NAMED) + HINT_FEED + FOOTER);
  });

  it('summary: only the matched one has a line with its times, and a named one never has', async () => {
    const ONE = ['- Severe: Encima 0 — **Expires:** 2026-12-25 06:00 (-03:00)'];
    expect(gravestOf(await askRaw(USHUAIA, feedOf([...naming(2), ...overUshuaia(1)]), 'summary'))).toEqual(ONE);
    const namedOnly = await askRaw(USHUAIA, feedOf(naming(2)), 'summary');
    expect(namedOnly).toContain('Severe: 2');
    expect(gravestOf(namedOnly)).toEqual([]);
  });

  it('summary: one more counts line', async () => {
    expect(await ask(USHUAIA, feedOf([...naming(2), ...overUshuaia(1)]), 'summary')).toBe(
      HEAD +
        '⚠️ **1 active warning matched to your location**\n\n' +
        '**Matched to your location:** Severe: 1\n\n**Naming Tierra del Fuego, not drawn over this point:** Severe: 2\n\n' +
        COUNTS_ONLY +
        FOOTER
    );
  });

  it('the display limit is shared: 8 matched and 5 naming show 2 of the naming ones', async () => {
    const text = await ask(USHUAIA, feedOf([...overUshuaia(8), ...naming(5)]));
    expect(text.match(/🟠 \*\*Encima/g)).toHaveLength(8);
    expect(text.match(/🟠 \*\*Nombrado/g)).toHaveLength(2);
    expect(text).toContain('*…and 3 more warnings, mostly Severe. Use detail="full" to see more.*\n\n' + HINT_FEED);
  });

  it.each([
    [1, '*1 further warning naming Tierra del Fuego, not drawn over this point, is counted in the remainder below.*\n\n*…and 2 more warnings'],
    [2, '*2 further warnings naming Tierra del Fuego, not drawn over this point, are counted in the remainder below.*\n\n*…and 3 more warnings']
  ])('11 matched and %i naming: no room, so one line says it', async (count, line) => {
    const text = await ask(USHUAIA, feedOf([...overUshuaia(11), ...naming(count)]));
    expect(text).toContain(line);
    expect(text).not.toContain(ALSO);
    expect(text).not.toContain('Nombrado');
  });

  it('the line about corrected times counts the naming blocks too', async () => {
    const corrected = naming(1).map(one => ({ ...one, issued: '2026-12-24T03:00:00-03:00' }));
    const text = await ask(USHUAIA, feedOf([...overUshuaia(1), ...corrected]));
    expect(text).toContain(
      "*SMN Argentina's feed labels UTC times as Argentine time. The times of 1 of the 2 warnings below are corrected to Argentine time; the others are shown as published.*\n\n🟠 **Encima 0**"
    );
    expect(text.endsWith(FOOTER_CORRECTED)).toBe(true);
  });
});

describe('warningNames', () => {
  const NAME = 'Tierra del Fuego';
  const quiet = { event: 'Viento', description: 'Viento.' };

  it.each<[string, Partial<NationalCapWarning>]>([
    ['the event', { event: 'Viento en Tierra del Fuego' }],
    ['the headline', { headline: 'Tierra del Fuego: viento' }],
    ['the description', { description: '(Tierra del Fuego)' }],
    ['the instruction', { instruction: 'No viajes a Tierra del Fuego.' }],
    ['one of two areas', { areaDesc: ['Santa Cruz', 'TIERRA DEL FUEGO'] }],
    ['accents and case', { description: 'en TIÉRRA DEL FÜEGO' }],
    ['a line break and double spaces', { description: 'en Tierra  del\r\n   Fuego hoy' }]
  ])('in %s', (_where, over) => {
    expect(warningNames(warning({ ...quiet, ...over }), NAME)).toBe(true);
  });

  it.each(['Tierra del Fuegoland', 'xTierra del Fuego', 'Tierra del Fuego2', 'Tierra del', 'tierradelfuego'])(
    'not in "%s"',
    description => {
      expect(warningNames(warning({ ...quiet, description }), NAME)).toBe(false);
    }
  );

  it('a letter with an accent beside the name is a letter', () => {
    expect(warningNames(warning({ ...quiet, description: 'Tierra del Fuegoé' }), NAME)).toBe(false);
  });

  it('a mark in the name is no pattern', () => {
    expect(warningNames(warning({ ...quiet, description: 'Isla X' }), 'Isla .')).toBe(false);
    expect(warningNames(warning({ ...quiet, description: 'Isla (Norte) hoy' }), 'Isla (Norte)')).toBe(true);
  });
});

describe('joinEqualWarnings', () => {
  const first = warning({ identifier: 'first', onset: '2026-12-24T09:00:00-03:00', instruction: 'x' });

  it('the first of equal ones stays, whatever its id and send time, with the areas of all', () => {
    const second = { ...first, identifier: 'second', areaDesc: ['Otra'], sent: '2026-12-24T07:00:00-03:00' };
    expect(joinEqualWarnings([first, second])).toEqual([{ warning: { ...first, areaDesc: ['Otra'] }, count: 2 }]);
    // The cached warning is not written.
    expect(first.areaDesc).toEqual([]);
  });

  it.each<[string, Partial<NationalCapWarning>]>([
    ['event', { event: 'Nieve' }],
    ['headline', { headline: 'Nieve' }],
    ['severity', { severity: 'Minor' }],
    ['onset', { onset: '2026-12-24T10:00:00-03:00' }],
    ['expires', { expires: '2026-12-26T06:00:00-03:00' }],
    ['description', { description: 'Tierra del Fuego.' }],
    ['instruction', { instruction: 'y' }],
    ['an absent instruction', { instruction: undefined }]
  ])('another %s: two entries', (_field, over) => {
    expect(joinEqualWarnings([first, { ...first, ...over }])).toHaveLength(2);
  });

  it('two absent fields are equal', () => {
    const bare = { ...first, instruction: undefined };
    expect(joinEqualWarnings([bare, { ...bare, identifier: 'second' }])).toEqual([{ warning: bare, count: 2 }]);
  });

  it('each area text once, in the order of the list', () => {
    const list = [['A', 'B'], ['B'], ['C', 'A']].map((areaDesc, i) => ({ ...first, identifier: `${i}`, areaDesc }));
    expect(joinEqualWarnings(list).map(entry => [entry.warning.areaDesc, entry.count])).toEqual([[['A', 'B', 'C'], 3]]);
  });
});
