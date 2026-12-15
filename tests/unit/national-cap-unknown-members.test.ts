/**
 * Row 344 at the service: an unrecognised structured envelope member of a checked index (a warning
 * list whose item tag is renamed) is counted unavailable, never read as an empty list.
 *
 * Driven through the real `NationalCapService` and the **shipped** feed map (G225, G48): `ar` (SMN
 * Argentina, strict RSS, the first `indexOptions` return path) and `mx` (SMN-CONAGUA, windowed Atom,
 * not strict, the second path). axios is mocked at the service client's `get` (G70). Each row builds
 * a new service, and the rows that must reach the parser assert one index request (G166).
 *
 * The clock is injected at 2026-12-11T12:00:00Z (G67). Active documents end at 2026-12-12T00:00:00Z;
 * the `mx` entry and envelope `updated` (2026-12-11T06:00:00Z) sit inside its 7-day index window.
 */

import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';

const START_MS = Date.parse('2026-12-11T12:00:00Z');
const ACTIVE = '2026-12-12T00:00:00+00:00';

/** Appears only in an unrecognised member's name and text; no logger argument may carry it (G123). */
const MARKER = 'Qz7MarkerXv';

const WARN_MESSAGE = 'National CAP index members not read';

type Country = 'ar' | 'mx';

const DOC_BASE: Record<Country, string> = {
  ar: 'https://ssl.smn.gob.ar/CAP/',
  mx: 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/'
};
const LANGUAGE: Record<Country, string> = { ar: 'es-AR', mx: 'es-MX' };

const docUrl = (country: Country, id: string): string => `${DOC_BASE[country]}${id}.xml`;

function capDoc(country: Country, id: string, expires: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>${country}@example.org</sender>` +
    '<sent>2026-12-11T06:00:00+00:00</sent><status>Actual</status><msgType>Alert</msgType>' +
    `<scope>Public</scope><info><language>${LANGUAGE[country]}</language><category>Met</category>` +
    '<event>Heavy Rain</event><urgency>Expected</urgency><severity>Moderate</severity>' +
    '<certainty>Likely</certainty><effective>2026-12-11T06:00:00+00:00</effective>' +
    `<expires>${expires}</expires>` +
    '<headline>Warning</headline><description>Text</description>' +
    '<area><areaDesc>Zone</areaDesc><polygon>-34.9,-58.7 -34.9,-58.1 -34.3,-58.1 -34.3,-58.7 -34.9,-58.7</polygon></area>' +
    '</info></alert>'
  );
}

/** One index member for `id`, under the element name `tag` (the feed's own name by default). */
function member(country: Country, id: string, tag?: string): string {
  const url = docUrl(country, id);
  if (country === 'mx') {
    const name = tag ?? 'entry';
    return (
      `<${name}><id>${id}</id><updated>2026-12-11T06:00:00+00:00</updated>` +
      `<link type="application/cap+xml" href="${url}"/></${name}>`
    );
  }
  const name = tag ?? 'item';
  return `<${name}><guid>${id}</guid><pubDate>Fri, 11 Dec 2026 06:00:00 +0000</pubDate><link>${url}</link></${name}>`;
}

/** Quiet envelopes: `ar` needs a title and an https link on its host; `mx` any one metadata field. */
const QUIET: Record<Country, string> = {
  ar: '<title>SMN CAP</title><link>https://ssl.smn.gob.ar/</link>',
  mx: '<updated>2026-12-11T06:00:00+00:00</updated>'
};

function indexBody(country: Country, members: string[]): string {
  if (country === 'mx') {
    return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${QUIET.mx}${members.join('')}</feed>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${QUIET.ar}${members.join('')}</channel></rss>`;
}

/** The renamed member for each feed: RSS's `<item>` as `<entry>`, Atom's `<entry>` as `<item>`. */
const RENAMED: Record<Country, string> = { ar: 'entry', mx: 'item' };

function serve(country: Country, index: string, docs: Record<string, string> = {}): void {
  mockGet.mockImplementation((url: string) => {
    if (url === NATIONAL_CAP_FEEDS[country].indexUrl) {
      return Promise.resolve({ data: index, status: 200 });
    }
    const body = docs[url];
    if (body !== undefined) {
      return Promise.resolve({ data: body, status: 200 });
    }
    return Promise.reject(new Error(`unexpected URL in test: ${url}`));
  });
}

function indexRequests(country: Country): number {
  return mockGet.mock.calls.filter(call => call[0] === NATIONAL_CAP_FEEDS[country].indexUrl).length;
}

let warnSpy: MockInstance<typeof logger.warn>;
let infoSpy: MockInstance<typeof logger.info>;
let errorSpy: MockInstance<typeof logger.error>;
let debugSpy: MockInstance<typeof logger.debug>;

function membersNotReadWarns(): unknown[][] {
  return warnSpy.mock.calls.filter(call => call[0] === WARN_MESSAGE);
}

function expectNoMarker(): void {
  for (const spy of [warnSpy, infoSpy, errorSpy, debugSpy]) {
    for (const call of spy.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(MARKER);
    }
  }
}

function newService(): NationalCapService {
  return new NationalCapService({ now: () => new Date(START_MS) });
}

beforeEach(() => {
  mockGet.mockReset();
  warnSpy = vi.spyOn(logger, 'warn');
  infoSpy = vi.spyOn(logger, 'info');
  errorSpy = vi.spyOn(logger, 'error');
  debugSpy = vi.spyOn(logger, 'debug');
});

afterEach(() => {
  vi.restoreAllMocks();
});

for (const country of ['ar', 'mx'] as const) {
  describe(`${country}: a quiet envelope whose only member is renamed`, () => {
    it('returns no warnings, counts one unavailable and warns once under unknown-envelope-member', async () => {
      serve(country, indexBody(country, [member(country, 'x-1', RENAMED[country])]));

      const result = await newService().getWarnings(country);

      expect(indexRequests(country)).toBe(1);
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(1);
      expect(result.documentOutcomes?.loaded).toBe(0);
      expect(membersNotReadWarns()).toEqual([
        [WARN_MESSAGE, { country, count: 1, reason: 'unknown-envelope-member', securityEvent: true }]
      ]);
    });

    it('never puts the member name or its text into any logger argument', async () => {
      const tag = `${RENAMED[country]}${MARKER}`;
      serve(country, indexBody(country, [member(country, `${MARKER}-id`, tag)]));

      const result = await newService().getWarnings(country);

      expect(indexRequests(country)).toBe(1);
      expect(result.unavailableCount).toBe(1);
      expect(membersNotReadWarns()).toHaveLength(1);
      expectNoMarker();
    });

    it('getIndex never puts the member name or its text into any logger argument', async () => {
      const tag = `${RENAMED[country]}${MARKER}`;
      serve(country, indexBody(country, [member(country, `${MARKER}-id`, tag)]));

      await newService().getIndex(country);

      expect(indexRequests(country)).toBe(1);
      expectNoMarker();
    });

    it('getIndex reports the member in dropped, with no entries and no warn', async () => {
      serve(country, indexBody(country, [member(country, 'x-1', RENAMED[country])]));

      const result = await newService().getIndex(country);

      expect(indexRequests(country)).toBe(1);
      expect(result.entries).toEqual([]);
      expect(result.dropped).toBe(1);
      expect(membersNotReadWarns()).toEqual([]);
      // Unfiltered: getIndex logs nothing, under any message and at any level.
      expect(warnSpy).not.toHaveBeenCalled();
      expect(infoSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('a real warning beside a renamed member is still returned, with one unavailable', async () => {
      serve(
        country,
        indexBody(country, [member(country, 'x-1'), member(country, 'x-2', RENAMED[country])]),
        { [docUrl(country, 'x-1')]: capDoc(country, 'x-1', ACTIVE) }
      );

      const result = await newService().getWarnings(country);

      expect(result.warnings.map(w => w.identifier)).toEqual(['x-1']);
      expect(result.unavailableCount).toBe(1);
      expect(result.documentOutcomes?.loaded).toBe(1);
      expect(membersNotReadWarns()).toEqual([
        [WARN_MESSAGE, { country, count: 1, reason: 'unknown-envelope-member', securityEvent: true }]
      ]);
    });

    it('control: a quiet member-less envelope is the honest empty list, with no warn', async () => {
      serve(country, indexBody(country, []));

      const result = await newService().getWarnings(country);

      expect(indexRequests(country)).toBe(1);
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
      expect(membersNotReadWarns()).toEqual([]);
    });

    it('control: getIndex on the same feed with its own member name drops nothing', async () => {
      serve(country, indexBody(country, [member(country, 'x-1')]));

      const result = await newService().getIndex(country);

      expect(result.entries).toHaveLength(1);
      expect(result.dropped).toBe(0);
    });
  });
}

// One `<item/>` (non-element), two `<entry>` (unknown), and one `<item>` with no link (dropped by normalisation).
const MIXED_AR = ['<item/>', member('ar', 'x-1', 'entry'), member('ar', 'x-2', 'entry'), '<item><guid>nolink</guid></item>'];

describe('ar: a non-element member and renamed members in one body', () => {
  it('logs two warns with their own counts, and unavailableCount is the sum', async () => {
    // One `<item/>` (a non-element member) and two `<entry>` elements (unrecognised members).
    serve('ar', indexBody('ar', MIXED_AR));

    const result = await newService().getWarnings('ar');

    expect(indexRequests('ar')).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(4);
    expect(membersNotReadWarns()).toEqual([
      [WARN_MESSAGE, { country: 'ar', count: 1, reason: 'non-element-member', securityEvent: true }],
      [WARN_MESSAGE, { country: 'ar', count: 2, reason: 'unknown-envelope-member', securityEvent: true }]
    ]);
  });

  it('getIndex counts both kinds in dropped', async () => {
    serve('ar', indexBody('ar', MIXED_AR));

    const result = await newService().getIndex('ar');

    expect(result.entries).toEqual([]);
    expect(result.dropped).toBe(4);
  });
});
