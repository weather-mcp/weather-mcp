/**
 * GeoMet render over an incomplete read (alert-feed-completeness T2).
 *
 * The ✅ all-clear is earned only by a complete, empty read. An empty list from a read that
 * stopped short renders the ℹ️ "not an all-clear" pair; a non-empty one renders its alerts with
 * one note, directly under the `⚠️ … found` line, at every `detail`. Copy is pinned whole
 * (G65); construct assertions run on the extracted block (G96); no-✅ assertions are anchored on
 * the whole ✅ line, never on the bare emoji (G62).
 *
 * Handler rows use fakes (`Object.assign([], { incomplete })`); end-to-end rows run the real
 * `GeoMetService` with axios mocked as in `geomet-paging.test.ts`. Offline: nothing opens a socket.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        // The marine read answers an empty collection before the path-keyed counter, so every
        // `mockGet` count below stays the alert read's own.
        get: (...args: unknown[]) =>
          (args[0] === '/collections/marineweather-realtime/items'
            ? Promise.resolve({ data: { type: 'FeatureCollection', features: [] }, status: 200 })
            : mockGet(...args)
          ).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        defaults: { headers: { common: {} as Record<string, string> } },
        interceptors: {
          response: {
            use: (_onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { GeoMetService } from '../../src/services/geomet.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type {
  GeoMetAlertFeature,
  GeoMetAlertList,
  GeoMetIncompleteRead
} from '../../src/types/geomet.js';
import { logger } from '../../src/utils/logger.js';

const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const PATH = '/collections/weather-alerts/items';

const ALL_CLEAR_LINE = '✅ **No active weather alerts for this area.**\n\n';
const INFO_LINE = 'ℹ️ **No active alerts were found in the part of the GeoMet feed that could be read.**\n\n';
const FOOTER =
  '---\n*Data source: Environment and Climate Change Canada (MSC GeoMet). Alert content shown unaltered.*\n';
const HEAD = '# Weather Alerts — Canada\n\n**Location:** 43.6532, -79.3832\n\n';
const FOUND_ONE = '⚠️ **1 active alert found**\n\n';

type Detail = 'summary' | 'standard' | 'full';
const DETAILS: Detail[] = ['summary', 'standard', 'full'];

function feature(id: string, overrides: Partial<GeoMetAlertFeature['properties']> = {}): GeoMetAlertFeature {
  return {
    type: 'Feature',
    id,
    properties: {
      alert_type: 'warning',
      alert_name_en: 'heat warning',
      status_en: 'active',
      expiration_datetime: '2099-01-01T00:00:00.000Z',
      feature_id: id,
      ...overrides
    }
  };
}

function incompleteList(features: GeoMetAlertFeature[], incomplete: GeoMetIncompleteRead): GeoMetAlertList {
  return Object.assign([...features], { incomplete });
}

function geoMetFake(list: GeoMetAlertFeature[] | GeoMetAlertList): GeoMetService {
  return {
    getAlerts: vi.fn(async () => list),
    getMarineZones: vi.fn(async () => [])
  } as unknown as GeoMetService;
}

function noaaFake(): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ updated: '2026-12-08T00:00:00Z', features: [] }))
  } as unknown as NOAAService;
}

function nominatimCa(): NominatimService {
  return { reverseCountry: vi.fn(async () => 'ca') } as unknown as NominatimService;
}

const emptyStore = {} as unknown as LocationStore;
const emptyGeocoding = {} as unknown as GeocodingService;

async function render(geomet: GeoMetService, detail?: Detail): Promise<string> {
  const args = detail === undefined ? { ...TORONTO } : { ...TORONTO, detail };
  const result = await handleGetAlerts(args, noaaFake(), emptyStore, emptyGeocoding, undefined, geomet, nominatimCa());
  return result.content[0].text ?? '';
}

/** The block that follows the `⚠️ … found` line: the note must be its first paragraph. */
function afterFoundLine(text: string): string {
  const at = text.indexOf(FOUND_ONE);
  expect(at).toBeGreaterThanOrEqual(0);
  return text.slice(at + FOUND_ONE.length);
}

/** The first paragraph after the note: the summary counts or the first alert. */
const NEXT_BY_DETAIL: Record<Detail, string> = {
  summary: '**By type:** Warning: 1\n',
  standard: '🔶 **heat warning** (warning)\n',
  full: '🔶 **heat warning** (warning)\n'
};

describe('handleGeoMetAlerts — empty list over an incomplete read (fakes)', () => {
  it('matched known (3 of 2 read): the ℹ️ pair in place of the ✅, footer kept', async () => {
    const text = await render(geoMetFake(incompleteList([], { matched: 3, read: 2 })));

    expect(text).toBe(
      HEAD +
        INFO_LINE +
        '*GeoMet lists 3 alerts for this area and only 2 could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
        FOOTER
    );
    expect(text).not.toContain(ALL_CLEAR_LINE);
  });

  it('matched 1, read 0: the singular and the "none" form', async () => {
    const text = await render(geoMetFake(incompleteList([], { matched: 1, read: 0 })));

    expect(text).toBe(
      HEAD +
        INFO_LINE +
        '*GeoMet lists 1 alert for this area and none could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
        FOOTER
    );
    expect(text).not.toContain(ALL_CLEAR_LINE);
  });

  it('matched known, read 0, plural: "none"', async () => {
    const text = await render(geoMetFake(incompleteList([], { matched: 4, read: 0 })));

    expect(text).toBe(
      HEAD +
        INFO_LINE +
        '*GeoMet lists 4 alerts for this area and none could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
        FOOTER
    );
  });

  it('matched absent, read 5: the unknown-total form', async () => {
    const text = await render(geoMetFake(incompleteList([], { read: 5 })));

    expect(text).toBe(
      HEAD +
        INFO_LINE +
        '*GeoMet has more alerts for this area than the 5 that could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
        FOOTER
    );
    expect(text).not.toContain(ALL_CLEAR_LINE);
  });

  it('matched absent, read 0: the N === 0 form', async () => {
    const text = await render(geoMetFake(incompleteList([], { read: 0 })));

    expect(text).toBe(
      HEAD +
        INFO_LINE +
        '*GeoMet has alerts for this area that could not be read, so an alert in force may be among them — this is not an all-clear.*\n\n' +
        FOOTER
    );
    expect(text).not.toContain(ALL_CLEAR_LINE);
  });

  it.each(DETAILS)('the ℹ️ pair renders the same at detail=%s', async detail => {
    const text = await render(geoMetFake(incompleteList([], { matched: 3, read: 2 })), detail);

    expect(text).toBe(
      HEAD +
        INFO_LINE +
        '*GeoMet lists 3 alerts for this area and only 2 could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
        FOOTER
    );
  });

  it('control: an empty plain array (complete) keeps the ✅ byte for byte', async () => {
    const text = await render(geoMetFake([]));

    expect(text).toBe(HEAD + ALL_CLEAR_LINE + FOOTER);
    expect(text).not.toContain(INFO_LINE);
  });
});

describe('handleGeoMetAlerts — non-empty list over an incomplete read (fakes)', () => {
  const NOTE_WERE =
    '*Note: GeoMet lists 4 alerts for this area and only 2 could be read; 2 more were not read, so more alerts may be in force.*\n\n';
  const NOTE_WAS =
    '*Note: GeoMet lists 3 alerts for this area and only 2 could be read; 1 more was not read, so more alerts may be in force.*\n\n';
  const NOTE_UNKNOWN =
    '*Note: GeoMet has more alerts for this area than the 2 that could be read, so more alerts may be in force.*\n\n';

  it.each(DETAILS)('matched 4, read 2 at detail=%s: the found line, then the "were" note, then the alerts', async detail => {
    const text = await render(geoMetFake(incompleteList([feature('w1')], { matched: 4, read: 2 })), detail);

    expect(afterFoundLine(text).startsWith(NOTE_WERE + NEXT_BY_DETAIL[detail])).toBe(true);
    expect(text).not.toContain(ALL_CLEAR_LINE);
    expect(text).not.toContain(INFO_LINE);
    expect(text.endsWith(FOOTER)).toBe(true);
  });

  it.each(DETAILS)('matched 3, read 2 at detail=%s: the "was" form', async detail => {
    const text = await render(geoMetFake(incompleteList([feature('w1')], { matched: 3, read: 2 })), detail);

    expect(afterFoundLine(text).startsWith(NOTE_WAS + NEXT_BY_DETAIL[detail])).toBe(true);
  });

  it.each(DETAILS)('matched absent, read 2 at detail=%s: the unknown-total note', async detail => {
    const text = await render(geoMetFake(incompleteList([feature('w1')], { read: 2 })), detail);

    expect(afterFoundLine(text).startsWith(NOTE_UNKNOWN + NEXT_BY_DETAIL[detail])).toBe(true);
  });

  it.each(DETAILS)('control at detail=%s: a plain one-alert array carries no note', async detail => {
    const text = await render(geoMetFake([feature('w1')]), detail);

    expect(afterFoundLine(text).startsWith(NEXT_BY_DETAIL[detail])).toBe(true);
    expect(text).not.toContain('*Note: GeoMet');
  });
});

// ---------------------------------------------------------------------------
// End to end through the real GeoMetService (axios mocked; Canada routed by the reverse lookup).
// ---------------------------------------------------------------------------

/** Serve one body per offset; key 0 answers only a request with no offset key. */
function servePages(pages: Record<number, unknown>): void {
  mockGet.mockImplementation((path: unknown, config: { params?: Record<string, unknown> } | undefined) => {
    if (path !== PATH) return Promise.reject(new Error(`unexpected path ${String(path)}`));
    const params = config?.params ?? {};
    const offset = Object.hasOwn(params, 'offset') ? params.offset : 0;
    if (typeof offset !== 'number' || !Object.hasOwn(pages, offset)) {
      return Promise.reject(new Error(`no page at offset ${String(offset)}`));
    }
    return Promise.resolve({ data: pages[offset], status: 200 });
  });
}

describe('get_alerts through the real GeoMetService', () => {
  beforeEach(() => {
    mockGet.mockReset();
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a partial read of only ended alerts: the ℹ️ pair, on the first fetch and on the cache hit', async () => {
    servePages({
      0: {
        features: [feature('e1', { status_en: 'ended' }), feature('e2', { status_en: 'expired' })],
        numberMatched: 5
      },
      2: { features: [], numberMatched: 5 }
    });
    const service = new GeoMetService();
    const expected =
      HEAD +
      INFO_LINE +
      '*GeoMet lists 5 alerts for this area and only 2 could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
      FOOTER;

    const first = await render(service);
    const callsAfterFirst = mockGet.mock.calls.length;
    const hit = await render(service);

    expect(callsAfterFirst).toBe(2);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(first).toBe(expected);
    expect(hit).toBe(expected);
    expect(hit).not.toContain(ALL_CLEAR_LINE);
  });

  it('a partial read holding one active warning: the warning and the note, first fetch and hit', async () => {
    servePages({
      0: { features: [feature('w1'), feature('e1', { status_en: 'ended' })], numberMatched: 5 },
      2: { features: [], numberMatched: 5 }
    });
    const service = new GeoMetService();
    const note =
      '*Note: GeoMet lists 5 alerts for this area and only 2 could be read; 3 more were not read, so more alerts may be in force.*\n\n';

    const first = await render(service, 'standard');
    const hit = await render(service, 'standard');

    expect(mockGet).toHaveBeenCalledTimes(2);
    for (const text of [first, hit]) {
      expect(afterFoundLine(text).startsWith(note + NEXT_BY_DETAIL.standard)).toBe(true);
      expect(text).not.toContain(ALL_CLEAR_LINE);
    }
    expect(hit).toBe(first);
  });

  it('a complete zero-match collection: the existing ✅, exactly', async () => {
    servePages({ 0: { type: 'FeatureCollection', features: [], numberMatched: 0 } });

    const text = await render(new GeoMetService());

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(text).toBe(HEAD + ALL_CLEAR_LINE + FOOTER);
  });
});

// ---------------------------------------------------------------------------
// G19: the summary reaches GeoMet only through handleGetAlerts; one lock row.
// ---------------------------------------------------------------------------

describe('get_weather_summary at a Canadian point', () => {
  it('an incomplete empty read: the alerts section carries the ℹ️ pair and no ✅', async () => {
    const store = {
      get: vi.fn((alias: string) => (alias === 'place'
        ? {
            name: 'Toronto, ON',
            latitude: TORONTO.latitude,
            longitude: TORONTO.longitude,
            country_code: 'CA',
            saved_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z'
          }
        : undefined)),
      getAll: vi.fn(() => ({}))
    } as unknown as LocationStore;
    const geomet = geoMetFake(incompleteList([], { matched: 3, read: 2 }));

    const result = await handleGetWeatherSummary(
      { location_name: 'place', include: ['alerts'] },
      noaaFake(), {} as unknown as OpenMeteoService, {} as unknown as NCEIService,
      store, { geocode: vi.fn(async () => []) } as unknown as GeocodingService,
      undefined, geomet, { reverseCountry: vi.fn(async () => null) } as unknown as NominatimService
    );
    const text = result.content[0].text ?? '';

    const start = text.indexOf('# Weather Alerts — Canada\n\n');
    const end = text.lastIndexOf('\n\n---\n\n*Composite summary.');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const section = text.slice(start, end);

    expect(geomet.getAlerts).toHaveBeenCalledWith(TORONTO.latitude, TORONTO.longitude);
    expect(section).toContain(
      INFO_LINE +
        '*GeoMet lists 3 alerts for this area and only 2 could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n'
    );
    expect(section).not.toContain(ALL_CLEAR_LINE);
  });
});

// ---------------------------------------------------------------------------
// codex-C1 (diff review): a repeated row on a later page never earns the ✅ and never renders twice.
// ---------------------------------------------------------------------------

describe('get_alerts over overlapping GeoMet pages (real GeoMetService)', () => {
  beforeEach(() => {
    mockGet.mockReset();
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[A ended],[A ended],[]: no ✅ — the ℹ️ pair names 2 listed and 1 read; first fetch and hit', async () => {
    servePages({
      0: { features: [feature('A', { status_en: 'ended' })], numberMatched: 2, links: [{ rel: 'next' }] },
      1: { features: [feature('A', { status_en: 'ended' })], numberMatched: 2 },
      2: { features: [], numberMatched: 2 }
    });
    const service = new GeoMetService();
    const expected =
      HEAD +
      INFO_LINE +
      '*GeoMet lists 2 alerts for this area and only 1 could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
      FOOTER;

    const first = await render(service, 'standard');
    const hit = await render(service, 'standard');

    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(first).toBe(expected);
    expect(hit).toBe(expected);
  });

  it('[A],[A],[B ended] with A active: A renders once, no note, no ✅; first fetch and hit', async () => {
    servePages({
      0: { features: [feature('A')], numberMatched: 2, links: [{ rel: 'next' }] },
      1: { features: [feature('A')], numberMatched: 2 },
      2: { features: [feature('B', { status_en: 'ended' })], numberMatched: 2 }
    });
    const service = new GeoMetService();

    const first = await render(service, 'standard');
    const hit = await render(service, 'standard');

    expect(mockGet).toHaveBeenCalledTimes(3);
    for (const text of [first, hit]) {
      expect(afterFoundLine(text).startsWith(NEXT_BY_DETAIL.standard)).toBe(true);
      expect(text.split('🔶 **heat warning** (warning)\n')).toHaveLength(2);
      expect(text).not.toContain('*Note: GeoMet');
      expect(text).not.toContain(ALL_CLEAR_LINE);
    }
    expect(hit).toBe(first);
  });
});

// ---------------------------------------------------------------------------
// geomet-alert-envelope T2: a page that counts more rows than it holds, and a body with an error.
// A new service per body (G166); literals, not imported constants (G160).
// ---------------------------------------------------------------------------

describe('get_alerts and the summary over a reply that holds fewer rows than it counts (real GeoMetService)', () => {
  const NONE_LINE =
    '*GeoMet lists 3 alerts for this area and none could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n';
  const SHORT_NOTE =
    '*Note: GeoMet lists 3 alerts for this area and only 1 could be read; 2 more were not read, so more alerts may be in force.*\n\n';
  const ROW1_EXPECTED = HEAD + INFO_LINE + NONE_LINE + FOOTER;

  beforeEach(() => {
    mockGet.mockReset();
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('no rows, numberReturned 3: the ℹ️ pair, first fetch and hit, one request, no ✅', async () => {
    servePages({ 0: { features: [], numberReturned: 3 } });
    const service = new GeoMetService();

    const first = await render(service);
    const hit = await render(service);

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(first).toBe(ROW1_EXPECTED);
    expect(hit).toBe(ROW1_EXPECTED);
    expect(first).not.toContain(ALL_CLEAR_LINE);
    expect(hit).not.toContain(ALL_CLEAR_LINE);
  });

  it('one row, numberReturned 3, then an empty page: the alert and the note under the found line; first fetch and hit', async () => {
    servePages({
      0: { features: [feature('w1')], numberReturned: 3 },
      1: { features: [], numberReturned: 0 }
    });
    const service = new GeoMetService();

    const first = await render(service, 'standard');
    const hit = await render(service, 'standard');

    expect(mockGet).toHaveBeenCalledTimes(2);
    for (const text of [first, hit]) {
      expect(afterFoundLine(text).startsWith(SHORT_NOTE + NEXT_BY_DETAIL.standard)).toBe(true);
      expect(text).not.toContain(ALL_CLEAR_LINE);
      expect(text.endsWith(FOOTER)).toBe(true);
    }
    expect(hit).toBe(first);
  });

  it('the missing rows arrive on page 1: all three alerts, no note, no ✅', async () => {
    servePages({
      0: { features: [feature('w1', { alert_name_en: 'wind warning' })], numberReturned: 3, numberMatched: 3 },
      1: {
        features: [feature('w2', { alert_name_en: 'fog advisory' }), feature('w3', { alert_name_en: 'snowfall warning' })],
        numberReturned: 2,
        numberMatched: 3
      }
    });

    const text = await render(new GeoMetService(), 'standard');

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(text).toContain('⚠️ **3 active alerts found**\n\n');
    for (const name of ['wind warning', 'fog advisory', 'snowfall warning']) {
      expect(text.split(`**${name}** (warning)`)).toHaveLength(2);
    }
    expect(text).not.toContain('*Note: GeoMet');
    expect(text).not.toContain(INFO_LINE);
    expect(text).not.toContain(ALL_CLEAR_LINE);
  });

  it.each(['first fetch', 'cache hit'])('get_weather_summary alerts section over the no-rows body, %s', async which => {
    servePages({ 0: { features: [], numberReturned: 3 } });
    const service = new GeoMetService();
    const store = {
      get: vi.fn((alias: string) => (alias === 'place'
        ? {
            name: 'Toronto, ON',
            latitude: TORONTO.latitude,
            longitude: TORONTO.longitude,
            country_code: 'CA',
            saved_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z'
          }
        : undefined)),
      getAll: vi.fn(() => ({}))
    } as unknown as LocationStore;
    const run = async (): Promise<string> => {
      const result = await handleGetWeatherSummary(
        { location_name: 'place', include: ['alerts'] },
        noaaFake(), {} as unknown as OpenMeteoService, {} as unknown as NCEIService,
        store, { geocode: vi.fn(async () => []) } as unknown as GeocodingService,
        undefined, service, { reverseCountry: vi.fn(async () => null) } as unknown as NominatimService
      );
      return result.content[0].text ?? '';
    };

    let text = await run();
    if (which === 'cache hit') {
      text = await run();
    }

    const start = text.indexOf('# Weather Alerts — Canada\n\n');
    const end = text.lastIndexOf('\n\n---\n\n*Composite summary.');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const section = text.slice(start, end);

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(section).toContain(INFO_LINE + NONE_LINE);
    expect(section).not.toContain(ALL_CLEAR_LINE);
  });

  it('a lost row that later rows cover up, the rest ended: the ℹ️ pair and no ✅, first fetch and hit', async () => {
    const ended = (id: string): GeoMetAlertFeature => feature(id, { status_en: 'ended' });
    servePages({
      0: { features: [ended('a'), ended('c')], numberReturned: 3 },
      2: { features: [ended('c'), ended('d')], numberReturned: 2 }
    });
    const service = new GeoMetService();
    for (const text of [await render(service), await render(service)]) {
      expect(text).toBe(
        HEAD + INFO_LINE +
        '*GeoMet has more alerts for this area than the 3 that could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
        FOOTER
      );
    }
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('an error key beside no rows: the call rejects with the shape text and never renders a ✅', async () => {
    servePages({ 0: { features: [], error: 'down' } });
    const service = new GeoMetService();
    const args = { ...TORONTO };
    let thrown: unknown;
    try {
      await handleGetAlerts(args, noaaFake(), emptyStore, emptyGeocoding, undefined, service, nominatimCa());
    } catch (error) {
      thrown = error;
    }

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('GeoMet API returned an unexpected shape');
  });
});
