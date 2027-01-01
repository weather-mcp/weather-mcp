/**
 * A national CAP message that is marked `AllClear` and names no earlier message is not shown and counts
 * as not loaded, on every feed, for as long as it would be in force (plan-first-allclear-warning, D2 to D5).
 * One that names an earlier message is a true end: not shown, not counted.
 *
 * The first group calls `countFirstAllClears` on records. The others drive the real `NationalCapService`
 * through `get_alerts` and `get_weather_summary`, axios mocked at the service client's `get`, cache on
 * (G21), clock injected and shared with `Date`. Feeds sit under shipped codes, because the handler
 * routes by them (G225). The times are those of a cold wave warning that Eswatini sent on 2026-08-09,
 * moved to the test's day.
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
import { countFirstAllClears, flattenCapAlert, parseCapDocument } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapWarning } from '../../src/types/cap.js';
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

type Code = 'ph' | 'th' | 'tz' | 'cm' | 'eg';

const DAMAGED = 'Actu\uFFFDl';
const SENDER = 'forecaster@example.invalid';
const SENT = '2026-12-24T11:00:00+00:00';
const START_MS = Date.parse('2026-12-24T12:00:00Z');
const MINUTE = 60_000;
/** 19 and 81 hours after `SENT`, as in the Eswatini message. */
const ONSET = '2026-12-25T06:00:00+00:00';
const EXPIRES = '2026-12-27T20:00:00+00:00';
/** Four minutes after the start, so inside one 5-minute list TTL. */
const SOON = '2026-12-24T12:04:00+00:00';
const ENDED = '2026-12-24T11:30:00+00:00';
/** Before `SENT`: impossible. */
const BEFORE_SENT = '2026-12-24T06:00:00+00:00';
/** No zone, so it names no certain moment. */
const NO_ZONE = '2026-12-27T20:00:00';

const POINT: Record<Code, { latitude: number; longitude: number }> = {
  ph: { latitude: 14.5995, longitude: 120.9842 },
  th: { latitude: 13.7563, longitude: 100.5018 },
  tz: { latitude: -6.7924, longitude: 39.2083 },
  cm: { latitude: 3.848, longitude: 11.5021 },
  eg: { latitude: 30.0444, longitude: 31.2357 }
};
/** The folder of an edition's documents. The first is the feed itself, the second its other language. */
const FOLDERS: Record<Code, string[]> = {
  ph: ['https://publicalert.pagasa.dost.gov.ph/output/'],
  th: ['https://www.tmd.go.th/uploads/CAP/en/'],
  tz: ['https://cap-sources.s3.amazonaws.com/tz-tma-en/', 'https://cap-sources.s3.amazonaws.com/tz-tma-sw/'],
  cm: ['https://cap-sources.s3.amazonaws.com/cm-meteo-fr/', 'https://cap-sources.s3.amazonaws.com/cm-meteo-en/'],
  eg: ['https://cap-sources.s3.amazonaws.com/eg-ema-en/', 'https://cap-sources.s3.amazonaws.com/eg-ema-ar/']
};
const PUBLISHER: Record<Code, string> = {
  ph: 'PAGASA-DOST',
  th: 'TMD',
  tz: 'Tanzania Meteorological Authority',
  cm: 'Cameroon National Meteorology Department',
  eg: 'Egyptian Meteorological Authority'
};

const count1 = (code: Code): string =>
  `⚠️ *1 alert in the ${PUBLISHER[code]} feed could not be loaded and is not shown — this is not an all-clear for those alerts.*`;
const NONE_IN_FORCE = 'ℹ️ **No alert in force among those that could be read.**';
const ALL_CLEAR: Record<'ph' | 'th', string> = {
  ph: '✅ **No active weather alerts for your location in the Philippines.**',
  th: '✅ **No active weather alerts for your location in Thailand.**'
};
const WARN = 'National CAP messages marked AllClear that name no earlier message not shown';

interface Doc {
  status?: string;
  msgType?: string;
  sent?: string;
  expires?: string;
  /** The identifier of the message that this one names. */
  names?: string;
  responseType?: string;
  /** Puts an `info` block with no content first. */
  emptyFirst?: boolean;
  /** Adds a second text in the same language. */
  further?: boolean;
}

/** A first message marked `AllClear`. */
const FIRST: Doc = { responseType: 'AllClear' };

function infoBlock(id: string, doc: Doc, responseType: string | undefined): string {
  return (
    '<info><language>en</language><category>Met</category><event>Cold Wave</event>' +
    (responseType === undefined ? '' : `<responseType>${responseType}</responseType>`) +
    '<urgency>Future</urgency><severity>Moderate</severity><certainty>Likely</certainty>' +
    `<onset>${ONSET}</onset><expires>${doc.expires ?? EXPIRES}</expires>` +
    `<headline>Headline ${id}</headline><description>Description ${id}</description>` +
    '<area><areaDesc>Zone</areaDesc><polygon>13.5,100.3 13.5,100.7 13.9,100.7 13.9,100.3 13.5,100.3</polygon></area></info>'
  );
}

function capDoc(id: string, doc: Doc): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>${SENDER}</sender><sent>${doc.sent ?? SENT}</sent>` +
    `<status>${doc.status ?? 'Actual'}</status><msgType>${doc.msgType ?? 'Alert'}</msgType><scope>Public</scope>` +
    (doc.names === undefined ? '' : `<references>${SENDER},${doc.names},${SENT}</references>`) +
    (doc.emptyFirst === true ? '<info><language>en</language></info>' : '') +
    infoBlock(id, doc, doc.responseType) +
    (doc.further === true ? infoBlock(`${id}-further`, doc, undefined) : '') +
    '</alert>'
  );
}

const bodies = new Map<string, string>();
let clock = START_MS;
let warnSpy: MockInstance<typeof logger.warn>;
let logSpies: Array<{ mock: { calls: unknown[][] } }>;

const QUIET_ATOM = '<id>urn:feed</id><title>PAGASA</title><updated>2026-12-24T11:00:00+00:00</updated>';
/** No title: not quiet for a strict Atom feed. */
const UNQUIET_ATOM = '<id>urn:feed</id><updated>2026-12-24T11:00:00+00:00</updated>';

/** Serves one index for each edition of a feed. An edition with no documents is a quiet one. */
function serve(code: Code, docs: Record<string, Doc>, other: Record<string, Doc> = {}, atomMeta = QUIET_ATOM): void {
  const feed = NATIONAL_CAP_FEEDS[code];
  const indexes = [feed.indexUrl, ...(feed.languageFeeds ?? []).map(edition => edition.indexUrl)];
  expect(indexes).toHaveLength(FOLDERS[code].length);
  indexes.forEach((link, edition) => {
    const listed = edition === 0 ? docs : other;
    const url = (id: string): string => `${FOLDERS[code][edition]}${id}.xml`;
    const ids = Object.keys(listed);
    bodies.set(
      link,
      code === 'ph'
        ? `<feed xmlns="http://www.w3.org/2005/Atom">${atomMeta}${ids
            .map(id => `<entry><id>${id}</id><updated>${SENT}</updated><link type="application/cap+xml" href="${url(id)}"/></entry>`)
            .join('')}</feed>`
        : `<rss version="2.0"><channel><title>Alerts</title><link>${link}</link>${ids
            .map(id => `<item><guid>${id}</guid><pubDate>Thu, 24 Dec 2026 11:00:00 +0000</pubDate><link>${url(id)}</link></item>`)
            .join('')}</channel></rss>`
    );
    for (const [id, doc] of Object.entries(listed)) {
      bodies.set(url(id), capDoc(id, doc));
    }
  });
}

const reads = (url: string): number => mockGet.mock.calls.filter(call => call[0] === url).length;

function service(feeds?: Record<string, NationalCapFeed>): NationalCapService {
  return new NationalCapService({ ...(feeds ? { feeds } : {}), now: () => new Date(clock) });
}

const google = {
  isKeyAvailable: vi.fn(() => true),
  getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
};

const noaa = { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService;
const store = { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore;
const geocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;
const meteoAlarm = { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
const geoMet = {
  getAlerts: vi.fn(async () => []),
  getMarineZones: vi.fn(async () => [])
} as unknown as GeoMetService;

async function alerts(cap: NationalCapService, code: Code = 'ph', detail?: 'summary' | 'full'): Promise<string> {
  vi.setSystemTime(clock);
  const out = await handleGetAlerts(
    { ...POINT[code], ...(detail ? { detail } : {}) },
    noaa,
    store,
    geocoding,
    meteoAlarm,
    geoMet,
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
    noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    store,
    geocoding,
    meteoAlarm,
    geoMet,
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

/** The answer has the count line and nothing of the message, and is no all-clear. */
function expectOnlyCounted(text: string, code: Code = 'ph'): void {
  const at = text.indexOf(count1(code));
  expect(at).toBeGreaterThan(-1);
  expect(text.indexOf(NONE_IN_FORCE)).toBeGreaterThan(at);
  expect(text).not.toContain('✅');
  expect(text).not.toContain('Headline');
  expect(text).not.toContain('Description');
}

usePlainFeeds('ph', 'tz', 'th');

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

describe('countFirstAllClears', () => {
  const records = (docs: Record<string, Doc>): NationalCapWarning[] =>
    Object.entries(docs).map(([id, doc]) => {
      const record = flattenCapAlert(parseCapDocument(capDoc(id, doc)), NATIONAL_CAP_FEEDS.ph, 'ph');
      if (record === undefined) throw new Error('the fixture gives no record');
      return record;
    });

  it.each<[string, Record<string, Doc>, number]>([
    ['an Alert with no reference', { a: FIRST }, 1],
    ['an Update with no reference', { a: { ...FIRST, msgType: 'Update' } }, 1],
    ['two of them', { a: FIRST, b: FIRST }, 2],
    ['an Alert that names a message not in the list', { a: { ...FIRST, names: 'x' } }, 0],
    ['an Update that names a message not in the list', { a: { ...FIRST, msgType: 'Update', names: 'x' } }, 0],
    ['an Update that names a message in the list', { a: {}, b: { ...FIRST, msgType: 'Update', names: 'a' } }, 0],
    ['a warning with another response type', { a: { responseType: 'Prepare' } }, 0],
    ['a warning with no response type', { a: {} }, 0],
    ['one that has ended', { a: { ...FIRST, expires: ENDED } }, 0],
    ['a Test', { a: { ...FIRST, status: 'Test' } }, 0],
    ['a Cancel', { a: { ...FIRST, msgType: 'Cancel' } }, 0],
    ['one that a later Cancel ends', { a: FIRST, b: { msgType: 'Cancel', names: 'a' } }, 0],
    ['one that a later Update replaces', { a: FIRST, b: { msgType: 'Update', names: 'a' } }, 0],
    ['one with an unreadable status', { a: { ...FIRST, status: DAMAGED } }, 1],
    ['one after a passed-over empty text', { a: { ...FIRST, emptyFirst: true } }, 0],
    ['one with a further text', { a: { ...FIRST, further: true } }, 1],
    ['one with an uncertain expiry', { a: { ...FIRST, expires: NO_ZONE } }, 1],
    ['one that expires before it was sent', { a: { ...FIRST, expires: BEFORE_SENT } }, 0]
  ])('%s', (_name, docs, expected) => {
    expect(countFirstAllClears(records(docs), new Date(START_MS))).toBe(expected);
  });
});

describe('a first national message marked AllClear', () => {
  it.each(['Alert', 'Update'])('an %s with no reference: the count, no text and no all-clear', async msgType => {
    serve('ph', { a: { ...FIRST, msgType } });
    const cap = service();
    expectOnlyCounted(await alerts(cap));
    expectOnlyCounted(await alerts(cap, 'ph', 'summary'));
    expectOnlyCounted(await alerts(cap, 'ph', 'full'));
  });

  it('the summary says the same', async () => {
    serve('ph', { a: FIRST });
    expectOnlyCounted(await summary(service()));
  });

  it.each(['Alert', 'Update'])('an %s that names a message that is not listed is an end: ✅', async msgType => {
    serve('ph', { a: { ...FIRST, msgType, names: 'x' } });
    const text = await alerts(service());
    expect(text).toContain(ALL_CLEAR.ph);
    expect(text).not.toContain('could not be loaded');
  });

  it("PAGASA's Final beside the advisory that it ends: ✅, and the advisory is not listed", async () => {
    serve('ph', { a: {}, b: { ...FIRST, msgType: 'Update', names: 'a' } });
    const text = await alerts(service());
    expect(text).toContain(ALL_CLEAR.ph);
    expect(text).not.toContain('Headline');
    expect(text).not.toContain('could not be loaded');
  });

  it.each<[string, Record<string, Doc>]>([
    ['one that has ended', { a: { ...FIRST, expires: ENDED } }],
    ['a Test that names an earlier message', { a: { ...FIRST, status: 'Test', names: 'x', sent: '2026-12-24T11:45:00+00:00' } }],
    ['a Cancel', { a: { ...FIRST, msgType: 'Cancel' } }],
    ['one that a later Cancel ends', { a: FIRST, b: { msgType: 'Cancel', names: 'a' } }]
  ])('%s leaves the ✅', async (_name, docs) => {
    serve('ph', docs);
    const text = await alerts(service());
    expect(text).toContain(ALL_CLEAR.ph);
    expect(text).not.toContain('could not be loaded');
  });

  it('a Test that names no earlier message is not counted but named, with no ✅', async () => {
    serve('ph', { a: { ...FIRST, status: 'Test' } });
    const text = await alerts(service());
    expect(text).toContain('feed is marked as a test');
    expect(text).not.toContain('could not be loaded');
    expect(text).not.toContain('✅');
  });

  it('one that a later Update replaces: that Update alone, and no count', async () => {
    serve('ph', { a: FIRST, b: { msgType: 'Update', names: 'a' } });
    const text = await alerts(service());
    expect(text).toContain('**Headline:** Headline b');
    expect(text).not.toContain('Headline a');
    expect(text).not.toContain('could not be loaded');
  });

  it.each<[string, string, number]>([
    ['different texts: the Cancel does not say which one it means, so both count', 'Headline other', 2],
    ['equal texts: the Cancel ends both copies', 'Headline a', 0]
  ])('two with one identity and %s', async (_name, secondHeadline, count) => {
    serve('ph', { a: FIRST, b: FIRST, c: { msgType: 'Cancel', names: 'a' } });
    // The second document has the identifier, sender and time of the first.
    bodies.set(`${FOLDERS.ph[0]}b.xml`, capDoc('a', FIRST).replace('Headline a', secondHeadline));
    const text = await alerts(service());
    expect(mockGet).toHaveBeenCalledTimes(4);
    expect(text).not.toContain('Headline');
    if (count === 0) {
      expect(text).toContain(ALL_CLEAR.ph);
      expect(text).not.toContain('could not be loaded');
    } else {
      expect(text).toContain(`⚠️ *${count} alerts in the PAGASA-DOST feed could not be loaded and are not shown`);
      expect(text).toContain(NONE_IN_FORCE);
      expect(text).not.toContain('✅');
    }
  });

  it('beside a warning in force: that one prints, and the count', async () => {
    serve('ph', { a: FIRST, b: {} });
    const text = await alerts(service());
    expect(text).toContain(count1('ph'));
    expect(text).toContain('**Headline:** Headline b');
    expect(text).not.toContain('Headline a');
    expect(text).not.toContain('✅');
  });

  it('the count follows the clock on a cached list', async () => {
    serve('ph', { a: { ...FIRST, expires: SOON } });
    const cap = service();
    expectOnlyCounted(await alerts(cap));
    clock = START_MS + 3 * MINUTE;
    expectOnlyCounted(await alerts(cap));
    clock = START_MS + 4 * MINUTE;
    const after = await alerts(cap);
    expect(after).toContain(ALL_CLEAR.ph);
    expect(after).not.toContain('could not be loaded');
    expect(reads(NATIONAL_CAP_FEEDS.ph.indexUrl)).toBe(1);
    expect(warnsFor('first-all-clear')).toHaveLength(2);
  });

  it('with an unreadable status as well: one count', async () => {
    serve('ph', { a: { ...FIRST, status: DAMAGED } });
    expectOnlyCounted(await alerts(service()));
    expect(warnsFor('first-all-clear')).toHaveLength(1);
    expect(warnsFor('unreadable-status')).toEqual([]);
  });

  it('after a passed-over empty text: one count', async () => {
    serve('ph', { a: { ...FIRST, emptyFirst: true } });
    expectOnlyCounted(await alerts(service()));
    expect(warnsFor('other-info-block')).toHaveLength(1);
    expect(warnsFor('first-all-clear')).toEqual([]);
  });

  it('with a further text in force: two texts are not shown, so a count of 2', async () => {
    serve('ph', { a: { ...FIRST, further: true } });
    const text = await alerts(service());
    expect(text).toContain('⚠️ *2 alerts in the PAGASA-DOST feed could not be loaded and are not shown');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('Headline');
  });

  it('Thailand, with an uncertain expiry: counted once, and no sentence about its end', async () => {
    serve('th', { a: { ...FIRST, expires: NO_ZONE } });
    const text = await alerts(service(), 'th');
    expectOnlyCounted(text, 'th');
    expect(text).not.toContain('not certain');
    expect(warnsFor('uncertain-expiry')).toEqual([]);
  });

  it('Thailand, with an expiry before it was sent: not counted, as before (D5)', async () => {
    serve('th', { a: { ...FIRST, expires: BEFORE_SENT } });
    const text = await alerts(service(), 'th');
    expect(text).toContain(ALL_CLEAR.th);
    expect(text).not.toContain('could not be loaded');
  });

  it('Tanzania, in the Swahili edition only: the count, and no edition is named as unread', async () => {
    serve('tz', {}, { a: FIRST });
    const text = await alerts(service(), 'tz');
    expectOnlyCounted(text, 'tz');
    expect(text).not.toContain('could not be read. A warning sent only in');
  });

  // These two never have a ✅. The reason stands in the note above, and the count is added below it.
  it.each<['cm' | 'eg']>([['cm'], ['eg']])('%s: the reason once, then the count', async code => {
    const reason = NATIONAL_CAP_FEEDS[code].withholdAllClear ?? 'no reason set';
    for (const [main, other] of [[{ a: FIRST }, {}], [{}, { a: FIRST }]] as Array<[Record<string, Doc>, Record<string, Doc>]>) {
      serve(code, main, other);
      const text = await alerts(service(), code);
      expectOnlyCounted(text, code);
      expect(text.split(reason)).toHaveLength(2);
      expect(text.indexOf(reason)).toBeLessThan(text.indexOf(count1(code)));
      expect(text).toContain('This is not a complete list.');
    }
  });

  describe('under an index envelope that is not quiet', () => {
    // The shipped feed does not report the envelope, so this copy of it is strict.
    const strict = { ph: { ...NATIONAL_CAP_FEEDS.ph, strictIndexShape: true } };

    it('gives the count and no error while it is in force, then the shape error, then a new read', async () => {
      serve('ph', { a: { ...FIRST, expires: SOON } }, {}, UNQUIET_ATOM);
      const cap = service(strict);
      expectOnlyCounted(await alerts(cap));
      expectOnlyCounted(await alerts(cap));
      expect(reads(NATIONAL_CAP_FEEDS.ph.indexUrl)).toBe(1);
      clock = START_MS + 4 * MINUTE;
      await expect(cap.getWarnings('ph')).rejects.toThrow('PAGASA-DOST alert feed index has an unexpected shape');
      // The list was kept while the message counted, and it is dropped with the refusal.
      expect(reads(NATIONAL_CAP_FEEDS.ph.indexUrl)).toBe(1);
      serve('ph', { b: {} });
      expect(await alerts(cap)).toContain('**Headline:** Headline b');
      expect(reads(NATIONAL_CAP_FEEDS.ph.indexUrl)).toBe(2);
    });
  });

  it('the service keeps the document loaded, and warns with the number and no upstream text', async () => {
    serve('ph', { 'urn:marker-7731': FIRST });
    const result = await service().getWarnings('ph');
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(1);
    expect(result.documentOutcomes).toEqual({ loaded: 1, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 });
    expect(warnSpy.mock.calls).toEqual([
      [WARN, { country: 'ph', count: 1, reason: 'first-all-clear', securityEvent: true }]
    ]);
    const logged = JSON.stringify(logSpies.map(spy => spy.mock.calls));
    expect(logged).not.toContain('Headline');
    expect(logged).not.toContain('marker-7731');
  });

  it('the warn has the number of first messages, not 1 and not the whole total', async () => {
    serve('ph', { a: FIRST, b: FIRST, c: {} });
    bodies.set(`${FOLDERS.ph[0]}c.xml`, 'not a CAP document');
    const result = await service().getWarnings('ph');
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(3);
    expect(result.documentOutcomes).toEqual({ loaded: 2, unusable: 1, refused: 0, unreachable: 0, unsettled: 0 });
    expect(warnsFor('first-all-clear')).toEqual([
      { country: 'ph', count: 2, reason: 'first-all-clear', securityEvent: true }
    ]);
  });
});
