/**
 * A national CAP warning whose `status` cannot be read is not shown and counts as not loaded, on
 * every feed, for as long as it would be in force (plan-cap-expiry-reading, D2, D4, D5, D8).
 *
 * Drives the real `NationalCapService` through `get_alerts` and `get_weather_summary`, axios mocked at
 * the service client's `get`, cache on (G21), clock injected and shared with `Date`. Feeds sit under
 * shipped codes, because the handler routes by them (G225). The two D8 lines are written out whole.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi, type MockInstance } from 'vitest';

// CacheConfig reads this at import (G21).
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';
import { usePlainFeeds } from '../helpers/plainNationalFeed.js';

type Code = 'ph' | 'th' | 'tc';

const DAMAGED = 'Actu\uFFFDl';
const SENDER = 'forecaster@example.invalid';
const SENT = '2026-12-24T08:00:00+00:00';
const START_MS = Date.parse('2026-12-24T12:00:00Z');
const MINUTE = 60_000;
/** Four minutes after the start, so inside one 5-minute list TTL. */
const SOON = '2026-12-24T12:04:00+00:00';
const LATER = '2026-12-25T00:00:00+00:00';
const ENDED = '2026-12-24T11:00:00+00:00';
/** Before `SENT`: impossible. */
const BEFORE_SENT = '2026-12-24T06:00:00+00:00';

const POINT: Record<Code, { latitude: number; longitude: number }> = {
  ph: { latitude: 14.5995, longitude: 120.9842 },
  th: { latitude: 13.7563, longitude: 100.5018 },
  tc: { latitude: 21.7738, longitude: -72.2703 }
};
const DOC_BASE: Record<Code, string> = {
  ph: 'https://publicalert.pagasa.dost.gov.ph/output/',
  th: 'https://www.tmd.go.th/uploads/CAP/en/',
  tc: 'https://cap-sources.s3.amazonaws.com/tc-gov-en/'
};

const COUNT_1 =
  '⚠️ *1 alert in the PAGASA-DOST feed could not be loaded and is not shown — this is not an all-clear for those alerts.*';
const NONE_IN_FORCE = 'ℹ️ **No alert in force among those that could be read.**';
const ALL_CLEAR = '✅ **No active weather alerts for your location in the Philippines.**';

interface Doc {
  status?: string;
  msgType?: string;
  expires?: string;
  names?: string;
  responseType?: string;
}

function capDoc(id: string, doc: Doc): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>${SENDER}</sender><sent>${SENT}</sent>` +
    `<status>${doc.status ?? 'Actual'}</status><msgType>${doc.msgType ?? 'Alert'}</msgType><scope>Public</scope>` +
    (doc.names === undefined ? '' : `<references>${SENDER},${doc.names},${SENT}</references>`) +
    '<info><language>en</language><category>Met</category><event>Heavy Rain</event>' +
    (doc.responseType === undefined ? '' : `<responseType>${doc.responseType}</responseType>`) +
    '<urgency>Expected</urgency><severity>Severe</severity><certainty>Likely</certainty>' +
    `<expires>${doc.expires ?? LATER}</expires><headline>Headline ${id}</headline><description>Text</description>` +
    '<area><areaDesc>Zone</areaDesc><polygon>13.5,100.3 13.5,100.7 13.9,100.7 13.9,100.3 13.5,100.3</polygon></area>' +
    '</info></alert>'
  );
}

const bodies = new Map<string, string>();
let clock = START_MS;
let warnSpy: MockInstance<typeof logger.warn>;
let logSpies: Array<{ mock: { calls: unknown[][] } }>;

const QUIET_ATOM = '<id>urn:feed</id><title>PAGASA</title><updated>2026-12-24T08:00:00+00:00</updated>';
/** No title: not quiet for a strict Atom feed. */
const UNQUIET_ATOM = '<id>urn:feed</id><updated>2026-12-24T08:00:00+00:00</updated>';

function serve(code: Code, docs: Record<string, Doc>, atomMeta = QUIET_ATOM): void {
  const ids = Object.keys(docs);
  const url = (id: string): string => `${DOC_BASE[code]}${id}.xml`;
  const link = NATIONAL_CAP_FEEDS[code].indexUrl;
  const index = code === 'ph'
    ? `<feed xmlns="http://www.w3.org/2005/Atom">${atomMeta}${ids
        .map(id => `<entry><id>${id}</id><updated>${SENT}</updated><link type="application/cap+xml" href="${url(id)}"/></entry>`)
        .join('')}</feed>`
    : `<rss version="2.0"><channel><title>Alerts</title><link>${link}</link>${ids
        .map(id => `<item><guid>${id}</guid><pubDate>Thu, 24 Dec 2026 08:00:00 +0000</pubDate><link>${url(id)}</link></item>`)
        .join('')}</channel></rss>`;
  bodies.set(link, index);
  for (const [id, doc] of Object.entries(docs)) {
    bodies.set(url(id), capDoc(id, doc));
  }
}

const reads = (url: string): number => mockGet.mock.calls.filter(call => call[0] === url).length;

function service(feeds?: Record<string, NationalCapFeed>): NationalCapService {
  return new NationalCapService({ ...(feeds ? { feeds } : {}), now: () => new Date(clock) });
}

const google = {
  isKeyAvailable: vi.fn(() => true),
  getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
};

async function alerts(cap: NationalCapService, code: Code = 'ph'): Promise<string> {
  vi.setSystemTime(clock);
  const out = await handleGetAlerts(
    { ...POINT[code] },
    { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService,
    { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatimAnswering(code),
    google as unknown as GoogleWeatherService,
    cap
  );
  expect(google.getPublicAlerts).not.toHaveBeenCalled();
  expect(out).not.toHaveProperty('isError');
  return out.content[0].text;
}

async function summary(cap: NationalCapService): Promise<string> {
  vi.setSystemTime(clock);
  const out = await handleGetWeatherSummary(
    { ...POINT.ph, include: ['alerts'] },
    { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService,
    { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatimAnswering('ph'),
    google as unknown as GoogleWeatherService,
    cap
  );
  expect(out).not.toHaveProperty('isError');
  return out.content[0].text;
}

/** The context of every warn that carries `reason`. */
function warnsFor(reason: string): unknown[] {
  return warnSpy.mock.calls
    .map(call => call[1] as Record<string, unknown> | undefined)
    .filter(context => context?.reason === reason);
}

function expectOnlyCounted(text: string): void {
  const at = text.indexOf(COUNT_1);
  expect(at).toBeGreaterThan(-1);
  expect(text.indexOf(NONE_IN_FORCE)).toBeGreaterThan(at);
  expect(text).not.toContain('✅');
  expect(text).not.toContain('Ask again');
  expect(text).not.toContain('Headline');
}

usePlainFeeds('ph', 'tc');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  clock = START_MS;
  bodies.clear();
  mockGet.mockReset();
  google.getPublicAlerts.mockClear();
  mockGet.mockImplementation(async (url: string) => {
    const data = bodies.get(url);
    if (data === undefined) throw new Error(`unexpected URL in test: ${url}`);
    return { data, status: 200 };
  });
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  logSpies = [
    warnSpy,
    vi.spyOn(logger, 'info').mockImplementation(() => undefined),
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined),
    vi.spyOn(logger, 'error').mockImplementation(() => undefined)
  ];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a national warning whose status cannot be read', () => {
  it.each([DAMAGED, 'actual', '', '&#32;'])('alone, status "%s": the count, and no all-clear', async status => {
    serve('ph', { a: { status } });
    expectOnlyCounted(await alerts(service()));
  });

  it('the summary says the same', async () => {
    serve('ph', { a: { status: DAMAGED } });
    const text = await summary(service());
    expect(text).toContain(COUNT_1);
    expect(text).toContain(NONE_IN_FORCE);
    expect(text).not.toContain('✅');
  });

  it('the service counts it, keeps the document loaded and warns under a fixed reason', async () => {
    serve('ph', { a: { status: DAMAGED } });
    const result = await service().getWarnings('ph');
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(1);
    expect(result.documentOutcomes).toEqual({ loaded: 1, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 });
    expect(warnSpy.mock.calls.map(call => call.slice(0, 2))).toEqual([
      [
        'National CAP warnings with an unreadable status not shown',
        { country: 'ph', count: 1, reason: 'unreadable-status', securityEvent: true }
      ]
    ]);
  });

  it('beside a warning in force: that one prints, and the count', async () => {
    serve('ph', { a: { status: DAMAGED }, b: {} });
    const text = await alerts(service());
    expect(text).toContain(COUNT_1);
    expect(text).toContain('**Headline:** Headline b');
    expect(text).not.toContain('Headline a');
    expect(text).not.toContain('✅');
  });

  it.each<[string, Record<string, Doc>]>([
    ['an all-clear', { a: { status: DAMAGED, responseType: 'AllClear', names: 'x' } }],
    ['an ended warning', { a: { status: DAMAGED, expires: ENDED } }],
    ['a Cancel', { a: { status: DAMAGED, msgType: 'Cancel', names: 'x' } }],
    ['a warning that a readable Cancel ends', { a: { status: DAMAGED }, c: { msgType: 'Cancel', names: 'a' } }],
    ['a readable test that has ended', { a: { status: 'Test', expires: ENDED } }]
  ])('%s leaves the ✅', async (_name, docs) => {
    serve('ph', docs);
    const text = await alerts(service());
    expect(text).toContain(ALL_CLEAR);
    expect(text).not.toContain('could not be loaded');
  });

  it('an unreadable Cancel does not end the warning that it names', async () => {
    serve('ph', { a: {}, c: { status: DAMAGED, msgType: 'Cancel', names: 'a' } });
    expect(await alerts(service())).toContain('**Headline:** Headline a');
  });

  it('the count follows the clock on a cached list', async () => {
    serve('ph', { a: { status: DAMAGED, expires: SOON } });
    const cap = service();
    expectOnlyCounted(await alerts(cap));
    clock = START_MS + 3 * MINUTE;
    expectOnlyCounted(await alerts(cap));
    clock = START_MS + 4 * MINUTE;
    expect(await alerts(cap)).toContain(ALL_CLEAR);
    expect(reads(NATIONAL_CAP_FEEDS.ph.indexUrl)).toBe(1);
    expect(warnsFor('unreadable-status')).toHaveLength(2);
  });

  it('its document is read again at the next refresh, a good one is not, and a corrected one prints', async () => {
    const docs: Record<string, Doc> = { a: { status: DAMAGED }, b: {}, c: { status: DAMAGED, msgType: 'Cancel', names: 'b' } };
    serve('ph', docs);
    const cap = service();
    await alerts(cap);
    clock = START_MS + 6 * MINUTE;
    serve('ph', { ...docs, a: {} });
    const text = await alerts(cap);
    expect(reads(`${DOC_BASE.ph}a.xml`)).toBe(2);
    expect(reads(`${DOC_BASE.ph}b.xml`)).toBe(1);
    expect(reads(`${DOC_BASE.ph}c.xml`)).toBe(2);
    expect(text).toContain('**Headline:** Headline a');
    expect(text).not.toContain('could not be loaded');
  });

  it('in one language edition: the count, and no edition is named as unread', async () => {
    const quiet = (path: string): string =>
      `<rss version="2.0"><channel><title>Alerts</title><link>https://cap-sources.s3.amazonaws.com${path}</link></channel></rss>`;
    serve('tc', {});
    bodies.set('https://cap-sources.s3.amazonaws.com/tc-gov-es/rss.xml', quiet('/tc-gov-es/rss.xml'));
    const creoleDoc = 'https://cap-sources.s3.amazonaws.com/tc-gov-ht/a.xml';
    bodies.set(
      'https://cap-sources.s3.amazonaws.com/tc-gov-ht/rss.xml',
      quiet('/tc-gov-ht/rss.xml').replace(
        '</channel>',
        `<item><guid>a</guid><pubDate>Thu, 24 Dec 2026 08:00:00 +0000</pubDate><link>${creoleDoc}</link></item></channel>`
      )
    );
    bodies.set(creoleDoc, capDoc('a', { status: DAMAGED }));
    const text = await alerts(service(), 'tc');
    expect(text).toContain(
      '⚠️ *1 alert in the TCI Emergency Alerts service feed could not be loaded and is not shown — this is not an all-clear for those alerts.*'
    );
    expect(text).toContain(NONE_IN_FORCE);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('could not be read. A warning sent only in');
  });

  it('Thailand, one warning with both faults: a count of 1', async () => {
    serve('th', { a: { status: DAMAGED, expires: BEFORE_SENT } });
    const text = await alerts(service(), 'th');
    expect(text).toContain('⚠️ *1 alert in the TMD feed could not be loaded and is not shown');
    expect(text).not.toContain('✅');
    expect(warnsFor('unreadable-status')).toEqual([]);
    expect(warnsFor('impossible-expiry')).toHaveLength(1);
  });

  it('Thailand, one warning with each fault: a count of 2 and one warn for each reason', async () => {
    serve('th', { a: { status: DAMAGED }, b: { expires: BEFORE_SENT } });
    const text = await alerts(service(), 'th');
    expect(text).toContain('⚠️ *2 alerts in the TMD feed could not be loaded and are not shown');
    expect(warnsFor('unreadable-status')).toEqual([
      { country: 'th', count: 1, reason: 'unreadable-status', securityEvent: true }
    ]);
    expect(warnsFor('impossible-expiry')).toEqual([
      { country: 'th', count: 1, reason: 'impossible-expiry', securityEvent: true }
    ]);
  });

  describe('under an index envelope that is not quiet', () => {
    // The shipped feed does not report the envelope, so this copy of it is strict.
    const strict = { ph: { ...NATIONAL_CAP_FEEDS.ph, strictIndexShape: true } };

    it('gives the count, no error, and the list is cached', async () => {
      serve('ph', { a: { status: DAMAGED } }, UNQUIET_ATOM);
      const cap = service(strict);
      expectOnlyCounted(await alerts(cap));
      expectOnlyCounted(await alerts(cap));
      expect(reads(NATIONAL_CAP_FEEDS.ph.indexUrl)).toBe(1);
    });

    it('control: with only a readable test it is still refused', async () => {
      serve('ph', { a: { status: 'Test' } }, UNQUIET_ATOM);
      await expect(service(strict).getWarnings('ph')).rejects.toThrow(
        'PAGASA-DOST alert feed index has an unexpected shape'
      );
    });
  });

  it('the status text is in no answer and no log line (G123)', async () => {
    serve('ph', { a: { status: 'Sentinel-7731' } });
    const cap = service();
    const text = (await alerts(cap)) + (await alerts(cap));
    expect(text).toContain(COUNT_1);
    expect(text).not.toContain('Sentinel');
    expect(warnSpy).toHaveBeenCalled();
    expect(JSON.stringify(logSpies.map(spy => spy.mock.calls))).not.toContain('Sentinel');
  });
});
