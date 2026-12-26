/**
 * How many index entries a national CAP feed reads (plan argentina-refused-reads, T1).
 *
 * SMN Argentina lists far more than 200 warnings on a stormy day (288 entries on 2026-12-21), and an
 * entry past the limit is never read. So its feed sets a limit of 600. Every other feed keeps 200.
 * The rows drive the shipped feed map through the service and through `handleGetAlerts`; every limit
 * is written as a literal, never as the exported constant (G160).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS, indexItemLimit } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const NOW = new Date('2026-12-21T18:00:00Z');
const BUENOS_AIRES = { latitude: -34.6037, longitude: -58.3816 };
const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const DOC_PREFIX = 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_';

const docUrl = (i: number): string => `${DOC_PREFIX}${i}.xml`;

/** An SMN-shaped index of `count` entries. */
function smnIndex(count: number): string {
  const items = Array.from(
    { length: count },
    (_, i) =>
      `<item><title>Tormenta</title><link>${docUrl(i)}</link><guid>${docUrl(i)}</guid>` +
      `<pubDate>Mon, 21 Dec 2026 12:00:00 GMT</pubDate></item>`
  ).join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Ultimos Avisos</title>` +
    `<link>${INDEX_URL}</link>${items}</channel></rss>`
  );
}

/** One warning far from Buenos Aires; `inForce: false` is one that ended before `NOW`. */
function smnDoc(i: number, inForce: boolean): string {
  const expires = inForce ? '2026-12-22T23:59:59-03:00' : '2026-12-21T09:00:00-03:00';
  return (
    `<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>AR-${i}</identifier>` +
    `<sender>smn@smn.gob.ar</sender><sent>2026-12-21T06:00:00-03:00</sent><status>Actual</status>` +
    `<msgType>Alert</msgType><scope>Public</scope><info><language>es-AR</language><category>Met</category>` +
    `<event>Tormenta</event><urgency>Future</urgency><severity>Moderate</severity><certainty>Likely</certainty>` +
    `<expires>${expires}</expires><headline>Tormenta ${i}</headline>` +
    `<area><areaDesc></areaDesc><polygon>-45,-70 -45,-69 -46,-69 -46,-70 -45,-70</polygon></area></info></alert>`
  );
}

/** Serve an index of `count` entries. Every document has ended, except the first `inForce`. */
function serveArgentina(count: number, inForce = 0): void {
  mockGet.mockImplementation((url: string) => {
    if (url === INDEX_URL) return Promise.resolve({ data: smnIndex(count), status: 200 });
    const i = Number(url.slice(DOC_PREFIX.length, -'.xml'.length));
    return Promise.resolve({ data: smnDoc(i, i < inForce), status: 200 });
  });
}

function documentsRequested(): Set<string> {
  return new Set(mockGet.mock.calls.map(call => call[0] as string).filter(url => url !== INDEX_URL));
}

function service(): NationalCapService {
  return new NationalCapService({ now: () => NOW, backoffJitter: () => 0.5 });
}

async function alertsAtBuenosAires(): Promise<string> {
  const unused = {} as never;
  const out = await handleGetAlerts(
    BUENOS_AIRES,
    unused as NOAAService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService,
    unused,
    unused,
    nominatimAnswering('ar'),
    unused,
    service()
  );
  return out.content[0].text;
}

let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mockGet.mockReset();
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function trimWarns(): number {
  return (warnSpy.mock.calls as unknown as Array<[string]>).filter(
    call => call[0] === 'National CAP index trimmed to the item cap'
  ).length;
}

describe('Argentina reads up to 600 index entries', () => {
  it.each([288, 600])('%i entries: every document is requested and nothing is trimmed', async count => {
    serveArgentina(count);
    const result = await service().getWarnings('ar');

    expect(documentsRequested().size).toBe(count);
    expect(result.indexTrimmed).toBe(false);
    expect(result.unavailableCount).toBe(0);
    expect(trimWarns()).toBe(0);
  });

  it('601 entries: the first 600 documents are requested, and one warn records the trim', async () => {
    serveArgentina(601);
    const result = await service().getWarnings('ar');

    expect(documentsRequested().size).toBe(600);
    expect(documentsRequested().has(docUrl(599))).toBe(true);
    expect(documentsRequested().has(docUrl(600))).toBe(false);
    expect(result.indexTrimmed).toBe(true);
    expect(trimWarns()).toBe(1);
  });

  it('288 entries with none in force give the ✅ and no trim note', async () => {
    serveArgentina(288);
    const text = await alertsAtBuenosAires();

    expect(text).not.toContain('*Note: the SMN Argentina feed listed more than');
    expect(text).toContain('✅ **No active weather alerts for your location in Argentina.**');
    expect(text).toContain("*Checked against SMN Argentina's public CAP feed — no active warnings nationwide.*");
  });

  const TRIM_NOTE = '*Note: the SMN Argentina feed listed more than 600 alerts; only the first 600 were checked.*\n\n';
  const NOT_ALL_CLEAR = 'ℹ️ **No alert covering your location among those checked — this is not an all-clear.**\n\n';

  it('601 entries with none in force: the note and the sentence say 600, with no ✅', async () => {
    serveArgentina(601);
    const text = await alertsAtBuenosAires();

    expect(text).toContain(
      TRIM_NOTE +
        NOT_ALL_CLEAR +
        "*Checked against SMN Argentina's public CAP feed — no active warnings among the first 600 alerts; the rest of the feed was not checked.*\n\n"
    );
    expect(text).not.toContain('✅');
  });

  it('601 entries with one warning elsewhere: the note and the sentence say 600, with no ✅', async () => {
    serveArgentina(601, 1);
    const text = await alertsAtBuenosAires();

    expect(text).toContain(
      TRIM_NOTE +
        NOT_ALL_CLEAR +
        "*Checked against SMN Argentina's public CAP feed — 1 active warning elsewhere in Argentina; alerts beyond the first 600 in the feed were not checked.*\n\n"
    );
    expect(text).not.toContain('✅');
  });
});

describe('every other feed reads 200 index entries', () => {
  const OTHERS = Object.keys(NATIONAL_CAP_FEEDS).filter(code => code !== 'ar');

  it('the loop below covers all 26 other feeds', () => {
    expect(OTHERS).toHaveLength(26);
  });

  /** 201 entries in the feed's own format, stamped inside every index window. */
  function plainIndex(kind: 'rss' | 'atom'): string {
    const members = Array.from({ length: 201 }, (_, i) =>
      kind === 'rss'
        ? `<item><guid>e-${i}</guid><link>https://example.invalid/${i}</link><pubDate>Mon, 21 Dec 2026 12:00:00 GMT</pubDate></item>`
        : `<entry><id>e-${i}</id><updated>2026-12-21T12:00:00Z</updated><link href="https://example.invalid/${i}"/></entry>`
    ).join('');
    return kind === 'rss'
      ? `<rss version="2.0"><channel><title>Feed</title>${members}</channel></rss>`
      : `<feed xmlns="http://www.w3.org/2005/Atom"><id>f</id><title>Feed</title><updated>2026-12-21T12:00:00Z</updated>${members}</feed>`;
  }

  it.each(OTHERS)('%s trims 201 entries to 200', async code => {
    mockGet.mockResolvedValue({ data: plainIndex(NATIONAL_CAP_FEEDS[code].indexKind), status: 200 });
    // `getIndex` reads no document, so Indonesia's limiter is not met.
    const { entries, trimmed, dropped } = await service().getIndex(code);

    expect(entries).toHaveLength(200);
    // An entry past the cap is trimmed, never counted as dropped too.
    expect(dropped).toBe(0);
    expect(trimmed).toBe(true);
  });
});

describe('indexItemLimit', () => {
  it.each([undefined, 0, -1, 1.5, NaN])('a maxIndexItems of %s gives 200', value => {
    const feed: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, maxIndexItems: value };
    expect(indexItemLimit(feed)).toBe(200);
  });

  it('gives 200 for an unknown feed and 600 for Argentina', () => {
    expect(indexItemLimit(undefined)).toBe(200);
    expect(indexItemLimit(NATIONAL_CAP_FEEDS.ar)).toBe(600);
  });
});
