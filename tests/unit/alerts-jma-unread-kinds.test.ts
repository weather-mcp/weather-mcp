/**
 * `get_alerts` for Japan: an area whose warning entries could not all be read
 * (`JmaWarningArea.unreadKinds`) never earns the ✅ (T4, decision 11).
 *
 * Driven through `handleGetAlerts` (and once through `handleGetWeatherSummary`,
 * G19) with the real committed class10 geometry. The fake-service rows mirror
 * tests/unit/alerts-jma.test.ts; the end-to-end rows run the real parser and
 * the real `JmaService` over a mocked axios, as tests/unit/jma-service.test.ts.
 *
 * Each rendered block is pinned whole (G233, G65): the text between the
 * location line and the attribution footer is extracted first (G96), and a
 * withheld ✅ is asserted on the full ✅ line, never on the emoji (G62).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args)
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { JmaService, JMA_INDEX_URL } from '../../src/services/jma.js';
import type { JmaWarningsResult } from '../../src/services/jma.js';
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
import type { JmaWarningArea, JmaWarningDocument, JmaWarningKind } from '../../src/types/jma.js';
import { logger } from '../../src/utils/logger.js';

const TOKYO = { latitude: 35.6895, longitude: 139.6917 };
const TOKYO_CODE = '130010';
const TOKYO_OFFICE = '130000';
const OTHER_CODE = '130040';
const LABEL = '東京地方 (Tokyo Region)';
const OFFICE = '気象庁';
const ISSUED = '2026-09-03T13:28:00+09:00';
/** The stamp as published, and the same moment on the clock of Japan. */
const ISSUED_SHOWN = `${ISSUED} (Sep 3, 2026, 1:28 PM GMT+9)`;

// ---------------------------------------------------------------------------
// Expected copy, pinned whole
// ---------------------------------------------------------------------------

const NOTE_ONE = `*Note: 1 warning entry for ${LABEL} in this bulletin could not be read and is not shown.*\n\n`;
const NOTE_TWO = `*Note: 2 warning entries for ${LABEL} in this bulletin could not be read and are not shown.*\n\n`;

function state5(office: string): string {
  return (
    `ℹ️ **No warnings are in force for ${LABEL} in the bulletin that could be read.**\n\n` +
    `*The bulletin from ${office} at ${ISSUED_SHOWN} carries nothing for this area, but the caveat above means it may not be the current picture, so this could not be confirmed — this is not an all-clear.*\n\n`
  );
}

const CLEAR_LINE = `✅ **No active weather warnings for ${LABEL}.**`;

function clearQuiet(office: string): string {
  return (
    `${CLEAR_LINE}\n\n` +
    `*Checked against the current bulletin from ${office} at ${ISSUED_SHOWN} — no warnings in force in any area of that bulletin.*\n\n`
  );
}

const CLEAR_HEDGED =
  `${CLEAR_LINE}\n\n` +
  `*Checked against the current bulletin from ${OFFICE} at ${ISSUED_SHOWN} — none for this area, and none in the other areas that could be read; some warning entries elsewhere in that bulletin could not be read.*\n\n`;

/** The runtime chooses the space before AM and PM. */
const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

/** The text between the JMA header's location line and the attribution footer; throws when the shape is not there (G96). */
function block(text: string): string {
  const match = /# Weather Alerts — Japan\n\n\*\*Location:\*\* [^\n]*\n\n([\s\S]*?)---\n\*出典/.exec(text);
  if (!match) {
    throw new Error(`no JMA block in:\n${text}`);
  }
  return plain(match[1]);
}

// ---------------------------------------------------------------------------
// Fakes (shape of tests/unit/alerts-jma.test.ts)
// ---------------------------------------------------------------------------

function makeNoaaFake(): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ updated: '2026-09-03T00:00:00Z', features: [] }))
  } as unknown as NOAAService;
}

const geoMetFake = { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService;
const meteoAlarmFake = { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
const nationalFake = {
  getWarnings: vi.fn(async () => ({ warnings: [], unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false }))
} as unknown as NationalCapService;
const googleNoKey = {
  isKeyAvailable: vi.fn(() => false),
  getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
} as unknown as GoogleWeatherService;
const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;

function nominatimJp(): NominatimService {
  return { reverseCountry: vi.fn(async () => 'jp') } as unknown as NominatimService;
}

function makeJmaFake(document: JmaWarningDocument): JmaService {
  return {
    getWarnings: vi.fn(async (officeCode: string) => ({
      officeCode,
      document,
      indexStale: false,
      indexClockUnknown: false,
      indexTrimmed: false,
      indexUnparsedEntries: 0
    } satisfies JmaWarningsResult))
  } as unknown as JmaService;
}

function kindFixture(overrides: Partial<JmaWarningKind> = {}): JmaWarningKind {
  return { name: '大雨警報', status: '継続', ...overrides };
}

function areaFixture(code: string, overrides: Partial<JmaWarningArea> = {}): JmaWarningArea {
  return { code, name: 'テスト地方', kinds: [], ...overrides };
}

function documentOf(areas: JmaWarningArea[]): JmaWarningDocument {
  return { publishingOffice: OFFICE, reportDateTime: ISSUED, areas };
}

async function callAlerts(jma: JmaService, args: Record<string, unknown> = {}): Promise<string> {
  const result = await handleGetAlerts(
    { ...TOKYO, ...args },
    makeNoaaFake(),
    emptyStore,
    emptyGeocoding,
    meteoAlarmFake,
    geoMetFake,
    nominatimJp(),
    googleNoKey,
    nationalFake,
    jma
  );
  return plain(result.content[0].text);
}

const QUIET_MARKER: JmaWarningKind = { status: '発表警報・注意報はなし' };

// ---------------------------------------------------------------------------
// The matched area
// ---------------------------------------------------------------------------

describe('JMA unread kinds — the matched area', () => {
  it('an empty area with one unread entry: the note, then state 5 exactly, no ✅', async () => {
    const jma = makeJmaFake(documentOf([areaFixture(TOKYO_CODE, { kinds: [], unreadKinds: 1 })]));
    const out = block(await callAlerts(jma));

    expect(out).toBe(NOTE_ONE + state5(OFFICE));
    expect(out).not.toContain(CLEAR_LINE);
  });

  it('a quiet-marker area with unread entries is still unconfirmed', async () => {
    const jma = makeJmaFake(documentOf([areaFixture(TOKYO_CODE, { kinds: [{ ...QUIET_MARKER }], unreadKinds: 2 })]));
    const out = block(await callAlerts(jma));

    expect(out).toBe(NOTE_TWO + state5(OFFICE));
  });

  it.each(['summary', 'standard', 'full'] as const)(
    'one active kind + two unread: the note sits above the ⚠️ line at detail="%s"',
    async detail => {
      const jma = makeJmaFake(
        documentOf([areaFixture(TOKYO_CODE, { kinds: [kindFixture()], unreadKinds: 2 })])
      );
      const out = block(await callAlerts(jma, { detail }));

      expect(out.startsWith(NOTE_TWO + `⚠️ **1 active warning for ${LABEL}**\n\n*Issued by ${OFFICE} at ${ISSUED_SHOWN}.*\n\n`)).toBe(true);
      expect(out).not.toContain(CLEAR_LINE);
      if (detail === 'summary') {
        expect(out).toContain('- **Warning:** 1\n');
      } else {
        expect(out).toMatch(/^### 大雨警報/m);
      }
    }
  );

  it.each([
    ['unreadKinds: 0', { unreadKinds: 0 }],
    ['unreadKinds absent', {}]
  ] as const)('a quiet-marker area with %s keeps the existing ✅ lines exactly', async (_name, extra) => {
    const jma = makeJmaFake(documentOf([areaFixture(TOKYO_CODE, { kinds: [{ ...QUIET_MARKER }], ...extra })]));
    const out = block(await callAlerts(jma));

    expect(out).toBe(clearQuiet(OFFICE));
  });
});

// ---------------------------------------------------------------------------
// Another area of the same bulletin
// ---------------------------------------------------------------------------

describe('JMA unread kinds — another area', () => {
  it('unread entries elsewhere keep the ✅ but hedge the bulletin-wide sentence', async () => {
    const jma = makeJmaFake(
      documentOf([areaFixture(TOKYO_CODE, { kinds: [] }), areaFixture(OTHER_CODE, { kinds: [], unreadKinds: 5 })])
    );
    const out = block(await callAlerts(jma));

    expect(out).toBe(CLEAR_HEDGED);
    expect(out).not.toContain('no warnings in force in any area of that bulletin');
  });

  it('unread entries elsewhere do not move the elsewhere count, and qualify it as the count that could be read', async () => {
    const jma = makeJmaFake(
      documentOf([
        areaFixture(TOKYO_CODE, { kinds: [] }),
        areaFixture(OTHER_CODE, { kinds: [kindFixture()], unreadKinds: 5 })
      ])
    );
    const out = block(await callAlerts(jma));

    expect(out).toBe(
      `${CLEAR_LINE}\n\n` +
        `*Checked against the current bulletin from ${OFFICE} at ${ISSUED_SHOWN} — 1 warning in force in the other areas that could be read, none for this one; some warning entries elsewhere in that bulletin could not be read.*\n\n`
    );
  });

  it('two readable warnings elsewhere with unread entries: the plural, qualified', async () => {
    const jma = makeJmaFake(
      documentOf([
        areaFixture(TOKYO_CODE, { kinds: [] }),
        areaFixture(OTHER_CODE, { kinds: [kindFixture(), kindFixture({ name: '洪水警報' })], unreadKinds: 1 })
      ])
    );
    const out = block(await callAlerts(jma));

    expect(out).toBe(
      `${CLEAR_LINE}\n\n` +
        `*Checked against the current bulletin from ${OFFICE} at ${ISSUED_SHOWN} — 2 warnings in force in the other areas that could be read, none for this one; some warning entries elsewhere in that bulletin could not be read.*\n\n`
    );
  });

  it('a warning here and readable warnings elsewhere with unread entries: the further-warnings line is qualified', async () => {
    const jma = makeJmaFake(
      documentOf([
        areaFixture(TOKYO_CODE, { kinds: [kindFixture()] }),
        areaFixture(OTHER_CODE, { kinds: [kindFixture()], unreadKinds: 2 })
      ])
    );
    const out = block(await callAlerts(jma));

    expect(out).toContain(
      '*1 further warning in force in the other areas of the same bulletin that could be read, not covering this location; some warning entries elsewhere in that bulletin could not be read.*\n\n'
    );
    expect(out).not.toContain('*1 further warning in force in other areas of the same bulletin, not covering this location.*');
  });

  it('control: readable warnings elsewhere and nothing unread keep the unqualified sentence', async () => {
    const jma = makeJmaFake(
      documentOf([areaFixture(TOKYO_CODE, { kinds: [] }), areaFixture(OTHER_CODE, { kinds: [kindFixture()] })])
    );
    const out = block(await callAlerts(jma));

    expect(out).toBe(
      `${CLEAR_LINE}\n\n` +
        `*Checked against the current bulletin from ${OFFICE} at ${ISSUED_SHOWN} — 1 warning in force in other areas of that bulletin, none for this one.*\n\n`
    );
  });
});

// ---------------------------------------------------------------------------
// End to end: the real parser and JmaService over a mocked axios
// ---------------------------------------------------------------------------

describe('JMA unread kinds — end to end through JmaService', () => {
  const HREF = `https://www.data.jma.go.jp/developer/xml/data/20260903042854_0_VPWW53_${TOKYO_OFFICE}.xml`;
  const INDEX = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title><updated>2026-09-03T13:29:22+09:00</updated><entry><title>x</title><id>${HREF}</id><updated>2026-09-03T04:28:53Z</updated><link type="application/xml" href="${HREF}"/></entry></feed>`;
  const E2E_OFFICE = 'テスト気象台';

  function kindXml(name: string, status = '発表'): string {
    return `<Kind><Name>${name}</Name><Code>03</Code><Status>${status}</Status></Kind>`;
  }

  function doc(kinds: string[]): string {
    return `<Report xmlns="http://xml.kishou.go.jp/jmaxml1/">
<Control><Title>t</Title><PublishingOffice>${E2E_OFFICE}</PublishingOffice></Control>
<Head xmlns="http://xml.kishou.go.jp/jmaxml1/informationBasis1/"><Title>T</Title><ReportDateTime>${ISSUED}</ReportDateTime><InfoType>発表</InfoType></Head>
<Body><Warning type="気象警報・注意報（一次細分区域等）"><Item>${kinds.join('')}<Area><Name>東京地方</Name><Code>${TOKYO_CODE}</Code></Area></Item></Warning></Body>
</Report>`;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function serve(body: string): JmaService {
    mockGet.mockImplementation((url: string) => {
      if (url === JMA_INDEX_URL) return Promise.resolve({ data: INDEX, status: 200, headers: {} });
      if (url === HREF) return Promise.resolve({ data: body, status: 200, headers: {} });
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });
    return new JmaService({ now: () => Date.parse('2026-09-03T05:00:00Z') });
  }

  it('a text-only Kind in the matched area: the note and state 5, no ✅', async () => {
    const out = block(await callAlerts(serve(doc(['<Kind>大雨</Kind>']))));

    expect(out).toBe(NOTE_ONE + state5(E2E_OFFICE));
    expect(out).not.toContain(CLEAR_LINE);
  });

  it('an attribute-plus-text Kind in the matched area: the note and state 5, no ✅', async () => {
    const out = block(await callAlerts(serve(doc(['<Kind xml:lang="ja">大雨</Kind>']))));

    expect(out).toBe(NOTE_ONE + state5(E2E_OFFICE));
    expect(out).not.toContain(CLEAR_LINE);
  });

  it('an active kind past the 100 cap: the note, then the count line for the 100 readable, no ✅', async () => {
    const out = block(await callAlerts(serve(doc(Array.from({ length: 101 }, () => kindXml('大雨警報'))))));

    expect(
      out.startsWith(NOTE_ONE + `⚠️ **100 active warnings for ${LABEL}**\n\n*Issued by ${E2E_OFFICE} at ${ISSUED_SHOWN}.*\n\n`)
    ).toBe(true);
    expect(out).not.toContain(CLEAR_LINE);
  });

  it('the genuine quiet marker: the existing ✅ lines exactly', async () => {
    const out = block(await callAlerts(serve(doc(['<Kind><Status>発表警報・注意報はなし</Status></Kind>']))));

    expect(out).toBe(clearQuiet(E2E_OFFICE));
  });
});

// ---------------------------------------------------------------------------
// G19: the summary's alerts section is a second render site
// ---------------------------------------------------------------------------

describe('the time of the bulletin', () => {
  const quiet = (reportDateTime: string): JmaService =>
    makeJmaFake({ publishingOffice: OFFICE, reportDateTime, areas: [areaFixture(TOKYO_CODE, { kinds: [{ ...QUIET_MARKER }] })] });
  const summaryText = async (jma: JmaService, time_format: string): Promise<string> =>
    plain((await handleGetWeatherSummary(
      { ...TOKYO, include: ['alerts'], time_format }, {} as unknown as NOAAService, {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService, emptyStore, emptyGeocoding, undefined, undefined, nominatimJp(), googleNoKey, undefined, jma
    )).content[0].text);

  it('stands beside the stamp on the clock of Japan, in the clock form of the call', async () => {
    expect(await summaryText(quiet(ISSUED), '12h')).toContain(` at ${ISSUED} (Sep 3, 2026, 1:28 PM GMT+9) — `);
    expect(await summaryText(quiet(ISSUED), '24h')).toContain(` at ${ISSUED} (Sep 3, 2026, 13:28 GMT+9) — `);
  });

  it.each(['2026-09-03T13:28:00', 'soon', '2026-02-30T13:28:00+09:00'])('%s names no certain moment, and stands alone', async stamp => {
    expect(await callAlerts(quiet(stamp))).toContain(` at ${stamp} — `);
  });
});

describe('JMA unread kinds — get_weather_summary', () => {
  it('an empty matched area with an unread entry renders no ✅ in the summary\'s alerts section', async () => {
    const jma = makeJmaFake(documentOf([areaFixture(TOKYO_CODE, { kinds: [], unreadKinds: 1 })]));
    const result = await handleGetWeatherSummary(
      { ...TOKYO, include: ['alerts'] },
      {} as unknown as NOAAService,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      emptyStore,
      emptyGeocoding,
      undefined,
      undefined,
      nominatimJp(),
      googleNoKey,
      undefined,
      jma
    );
    const text = result.content[0].text;

    expect(jma.getWarnings).toHaveBeenCalledWith(TOKYO_OFFICE);
    expect(block(text)).toBe(NOTE_ONE + state5(OFFICE));
    expect(text).not.toContain(CLEAR_LINE);
  });
});
