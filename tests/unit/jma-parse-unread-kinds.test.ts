import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args)
    }))
  }
}));

import { parseJmaWarningDocument, JMA_MAX_KINDS_PER_AREA } from '../../src/utils/jmaParse.js';
import { JmaService, JMA_INDEX_URL } from '../../src/services/jma.js';
import { logger } from '../../src/utils/logger.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';

// Inline XML in the shape of the helpers in jma-parse.test.ts.
function kindXml(name: string, status = '発表'): string {
  return `<Kind><Name>${name}</Name><Code>03</Code><Status>${status}</Status></Kind>`;
}

function itemXml(areaName: string, areaCode: string, kinds: string[]): string {
  return `<Item>${kinds.join('')}<Area><Name>${areaName}</Name><Code>${areaCode}</Code></Area></Item>`;
}

function doc(items: string[]): string {
  return `<Report xmlns="http://xml.kishou.go.jp/jmaxml1/">
<Control><Title>t</Title><PublishingOffice>テスト</PublishingOffice></Control>
<Head xmlns="http://xml.kishou.go.jp/jmaxml1/informationBasis1/"><Title>T</Title><ReportDateTime>2026-09-03T13:28:00+09:00</ReportDateTime><InfoType>発表</InfoType></Head>
<Body><Warning type="気象警報・注意報（一次細分区域等）">${items.join('')}</Warning></Body>
</Report>`;
}

function oneArea(kinds: string[]) {
  return parseJmaWarningDocument(doc([itemXml('嶺北', '180010', kinds)])).areas[0];
}

describe('JMA unreadKinds (parser)', () => {
  it('counts a text-only Kind beside a real kind', () => {
    const area = oneArea(['<Kind>大雨</Kind>', kindXml('大雨警報')]);
    expect(area.kinds).toHaveLength(1);
    expect(area.unreadKinds).toBe(1);
  });

  it('counts the entry past the cap: 101 real kinds', () => {
    const area = oneArea(Array.from({ length: 101 }, () => kindXml('大雨警報')));
    expect(JMA_MAX_KINDS_PER_AREA).toBe(100);
    expect(area.kinds).toHaveLength(100);
    expect(area.unreadKinds).toBe(1);
  });

  it('sets no key at exactly 100 real kinds', () => {
    const area = oneArea(Array.from({ length: 100 }, () => kindXml('大雨警報')));
    expect(area.kinds).toHaveLength(100);
    expect('unreadKinds' in area).toBe(false);
  });

  it('adds non-objects and the overflow: 2 text-only + 101 real', () => {
    const area = oneArea(['<Kind>a</Kind>', '<Kind>b</Kind>', ...Array.from({ length: 101 }, () => kindXml('大雨警報'))]);
    expect(area.kinds).toHaveLength(100);
    expect(area.unreadKinds).toBe(3);
  });

  it('counts an empty <Kind/>', () => {
    const area = oneArea(['<Kind/>', kindXml('大雨警報')]);
    expect(area.kinds).toHaveLength(1);
    expect(area.unreadKinds).toBe(1);
  });

  it('parses an attribute-only Kind and does not count it', () => {
    const area = oneArea(['<Kind xml:lang="ja"/>']);
    expect(area.kinds).toEqual([{}]);
    expect('unreadKinds' in area).toBe(false);
  });

  it('counts and drops an attribute-plus-text Kind', () => {
    const area = oneArea(['<Kind xml:lang="ja">大雨</Kind>', kindXml('大雨警報')]);
    expect(area.kinds).toHaveLength(1);
    expect(area.kinds[0].name).toBe('大雨警報');
    expect(area.unreadKinds).toBe(1);
  });

  it('keeps an attributed Kind that carries a name', () => {
    const area = oneArea(['<Kind xml:lang="ja"><Name>大雨警報</Name></Kind>']);
    expect(area.kinds).toEqual([{ name: '大雨警報' }]);
    expect('unreadKinds' in area).toBe(false);
  });

  it('sets no key for an area with no Kind at all', () => {
    const area = oneArea([]);
    expect(area.kinds).toEqual([]);
    expect('unreadKinds' in area).toBe(false);
  });

  it('parses the genuine quiet marker kind with no key', () => {
    const area = oneArea(['<Kind><Status>発表警報・注意報はなし</Status></Kind>']);
    expect(area.kinds).toHaveLength(1);
    expect(area.kinds[0].status).toBe('発表警報・注意報はなし');
    expect('unreadKinds' in area).toBe(false);
  });

  it('counts per area', () => {
    const parsed = parseJmaWarningDocument(
      doc([itemXml('A', '111111', ['<Kind>x</Kind>']), itemXml('B', '222222', [kindXml('大雨警報')])])
    );
    expect(parsed.areas[0].unreadKinds).toBe(1);
    expect('unreadKinds' in parsed.areas[1]).toBe(false);
  });
});

describe('JMA unreadKinds (service warn)', () => {
  const HREF = 'https://www.data.jma.go.jp/developer/xml/data/20260903042854_0_VPWW53_180000.xml';
  const INDEX = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title><updated>2026-09-03T13:29:22+09:00</updated><entry><title>x</title><id>${HREF}</id><updated>2026-09-03T04:28:53Z</updated><link type="application/xml" href="${HREF}"/></entry></feed>`;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    mockGet.mockReset();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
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

  const unreadWarns = () => warnSpy.mock.calls.filter((c: unknown[]) => c[0] === 'JMA warning document has unreadable kinds');

  it('warns once with counts only, and not again on a cache hit', async () => {
    const service = serve(doc([itemXml('嶺北', '180010', ['<Kind>x</Kind>', kindXml('大雨警報')])]));
    const first = await service.getWarnings('180000');
    expect(first.document?.areas[0].unreadKinds).toBe(1);
    expect(unreadWarns()).toHaveLength(1);
    expect(unreadWarns()[0]).toEqual([
      'JMA warning document has unreadable kinds',
      { service: 'JMA', areas: 1, unreadKinds: 1, securityEvent: true }
    ]);
    await service.getWarnings('180000');
    expect(unreadWarns()).toHaveLength(1);
  });

  it('never warns for a clean document', async () => {
    const service = serve(doc([itemXml('嶺北', '180010', [kindXml('大雨警報')])]));
    await service.getWarnings('180000');
    expect(unreadWarns()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// codex-C2 (diff review): a Kind with a status that issues or continues a warning but no readable
// name or code is unread — counted, not kept — so the handler's name-or-code active test cannot
// drop it silently. Lifted (解除) and the status-only quiet marker stay parsed and uncounted.
// ---------------------------------------------------------------------------

describe('JMA unreadKinds (parser) — status with no readable identity', () => {
  it('counts a nested <Name><Text> with <Status>発表</Status>', () => {
    const area = oneArea(['<Kind><Name><Text>大雨</Text></Name><Status>発表</Status></Kind>']);
    expect(area.kinds).toEqual([]);
    expect(area.unreadKinds).toBe(1);
  });

  it('counts it beside a readable kind, which is kept', () => {
    const area = oneArea(['<Kind><Name><Text>大雨</Text></Name><Status>発表</Status></Kind>', kindXml('洪水警報')]);
    expect(area.kinds.map(k => k.name)).toEqual(['洪水警報']);
    expect(area.unreadKinds).toBe(1);
  });

  it.each(['発表', '継続', '警報から注意報'])('counts a status-only Kind with status %s', status => {
    const area = oneArea([`<Kind><Status>${status}</Status></Kind>`]);
    expect(area.kinds).toEqual([]);
    expect(area.unreadKinds).toBe(1);
  });

  it('keeps a status-only 解除 (lifted) and does not count it', () => {
    const area = oneArea(['<Kind><Status>解除</Status></Kind>']);
    expect(area.kinds).toEqual([{ status: '解除' }]);
    expect('unreadKinds' in area).toBe(false);
  });

  it('keeps a code-only issued Kind (a code identifies the hazard)', () => {
    const area = oneArea(['<Kind><Code>03</Code><Status>発表</Status></Kind>']);
    expect(area.kinds).toEqual([{ code: '03', status: '発表' }]);
    expect('unreadKinds' in area).toBe(false);
  });
});

describe('JMA unreadKinds — a nested-name issued Kind through get_alerts', () => {
  const HREF = 'https://www.data.jma.go.jp/developer/xml/data/20260903042854_0_VPWW53_130000.xml';
  const INDEX = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title><updated>2026-09-03T13:29:22+09:00</updated><entry><title>x</title><id>${HREF}</id><updated>2026-09-03T04:28:53Z</updated><link type="application/xml" href="${HREF}"/></entry></feed>`;
  const LABEL = '東京地方 (Tokyo Region)';
  const ISSUED = '2026-09-03T13:28:00+09:00';
  const CLEAR_LINE = `✅ **No active weather warnings for ${LABEL}.**`;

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

  it('the note and the unconfirmed pair, no ✅', async () => {
    const body = doc([itemXml('東京地方', '130010', ['<Kind><Name><Text>大雨警報</Text></Name><Status>発表</Status></Kind>'])]);
    mockGet.mockImplementation((url: string) => {
      if (url === JMA_INDEX_URL) return Promise.resolve({ data: INDEX, status: 200, headers: {} });
      if (url === HREF) return Promise.resolve({ data: body, status: 200, headers: {} });
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });
    const jma = new JmaService({ now: () => Date.parse('2026-09-03T05:00:00Z') });

    const result = await handleGetAlerts(
      { latitude: 35.6895, longitude: 139.6917 },
      { getStations: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
      { get: vi.fn(() => undefined) } as unknown as LocationStore,
      { search: vi.fn(async () => []) } as unknown as GeocodingService,
      { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
      { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
      { reverseCountry: vi.fn(async () => 'jp') } as unknown as NominatimService,
      { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
      { getWarnings: vi.fn() } as unknown as NationalCapService,
      jma
    );
    const text = result.content[0].text;
    const match = /# Weather Alerts — Japan\n\n\*\*Location:\*\* [^\n]*\n\n([\s\S]*?)---\n\*出典/.exec(text);
    if (!match) throw new Error(`no JMA block in:\n${text}`);

    // The runtime chooses the space before PM.
    expect(match[1].replace(/[\u202F\u00A0]/g, ' ')).toBe(
      `*Note: 1 warning entry for ${LABEL} in this bulletin could not be read and is not shown.*\n\n` +
        `ℹ️ **No warnings are in force for ${LABEL} in the bulletin that could be read.**\n\n` +
        `*The bulletin from テスト at ${ISSUED} (Sep 3, 2026, 1:28 PM GMT+9) carries nothing for this area, but the caveat above means it may not be the current picture, so this could not be confirmed — this is not an all-clear.*\n\n`
    );
    expect(text).not.toContain(CLEAR_LINE);
    expect(Object.hasOwn(result, 'isError')).toBe(false);
  });
});
