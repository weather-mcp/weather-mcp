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
