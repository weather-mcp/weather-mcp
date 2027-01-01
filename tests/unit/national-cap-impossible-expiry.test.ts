/**
 * A feed with `discloseImpossibleExpiry`: a warning whose `expires` is at or before its own `sent`
 * is never hidden under an all-clear. It counts unavailable for 24 hours after `sent`, and the count
 * is made on each read, because it depends on the clock (G6, G7).
 *
 * Drives the real `NationalCapService`, axios mocked at the service client's `get` (G70), cache on
 * (G21), clock injected. The feed is the shipped `nz` row with the setting added: `handleGetAlerts`
 * routes to national CAP only for a shipped code (G225). The Google fake has a key, so a
 * fall-through would show. Times are literals (G160); references are full triples (G239).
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
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const SHIPPED: NationalCapFeed = NATIONAL_CAP_FEEDS.nz;
const WITH_SETTING: NationalCapFeed = { ...SHIPPED, discloseImpossibleExpiry: true };

const SENDER = 'forecaster@example.invalid';
const SENT = '2026-12-15T12:00:00+00:00';
/** Before `SENT`: the dates of an earlier warning. */
const EARLY_EXPIRES = '2026-12-14T18:00:00+00:00';
const IN_FORCE = '2026-12-18T00:00:00+00:00';

/** Two hours after `SENT`. */
const START_MS = Date.parse('2026-12-15T14:00:00Z');
/** 23 h 58 min, 23 h 59 min and 24 h 1 min after `SENT`: all inside one 5-minute list TTL. */
const BEFORE_LIMIT = Date.parse('2026-12-16T11:58:00Z');
const STILL_BEFORE_LIMIT = Date.parse('2026-12-16T11:59:00Z');
const AFTER_LIMIT = Date.parse('2026-12-16T12:01:00Z');

/** Inside `RING`. */
const POINT = { latitude: -41.29, longitude: 174.78 };
const RING = '-41.5,174.5 -41.5,175.0 -41.0,175.0 -41.0,174.5 -41.5,174.5';

const docUrl = (id: string): string => `https://alerts.metservice.com/cap/alert?id=${id}`;

interface DocFields {
  expires: string;
  sent?: string;
  status?: string;
  msgType?: string;
  references?: string;
  responseType?: string;
  headline?: string;
}

function capDoc(id: string, fields: DocFields): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>${SENDER}</sender><sent>${fields.sent ?? SENT}</sent>` +
    `<status>${fields.status ?? 'Actual'}</status><msgType>${fields.msgType ?? 'Alert'}</msgType>` +
    '<scope>Public</scope>' +
    (fields.references === undefined ? '' : `<references>${fields.references}</references>`) +
    '<info><language>en</language><category>Met</category><event>Heavy Rain</event>' +
    (fields.responseType === undefined ? '' : `<responseType>${fields.responseType}</responseType>`) +
    '<urgency>Expected</urgency><severity>Moderate</severity><certainty>Likely</certainty>' +
    `<expires>${fields.expires}</expires><headline>${fields.headline ?? 'Early expiry headline'}</headline>` +
    '<description>Text</description>' +
    `<area><areaDesc>Zone</areaDesc><polygon>${RING}</polygon></area></info></alert>`
  );
}

/** The document under test. */
const EARLY = capDoc('early-1', { expires: EARLY_EXPIRES });

const QUIET = '<title>CAP alerts</title><link>https://www.metservice.com/</link>';
const NO_TITLE = '<link>https://www.metservice.com/</link>';

/** Serve an index that lists `docs` under `meta`, and the documents; any other URL is a test error. */
function serve(docs: Record<string, string>, meta: string = QUIET): void {
  const items = Object.keys(docs).map(
    id => `<item><guid>${id}</guid><pubDate>Tue, 15 Dec 2026 12:00:00 +0000</pubDate><link>${docUrl(id)}</link></item>`
  );
  const index = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${meta}${items.join('')}</channel></rss>`;
  const bodies = new Map(Object.entries(docs).map(([id, body]) => [docUrl(id), body]));
  bodies.set(SHIPPED.indexUrl, index);
  mockGet.mockImplementation((url: string) => {
    const data = bodies.get(url);
    return data === undefined
      ? Promise.reject(new Error(`unexpected URL in test: ${url}`))
      : Promise.resolve({ data, status: 200 });
  });
}

function indexRequests(): number {
  return mockGet.mock.calls.filter(call => call[0] === SHIPPED.indexUrl).length;
}

let clock = START_MS;
let warnSpy: MockInstance<typeof logger.warn>;

function service(feed: NationalCapFeed): NationalCapService {
  return new NationalCapService({ feeds: { nz: feed }, now: () => new Date(clock) });
}

async function alerts(cap: NationalCapService, point = POINT): Promise<{ text: string; isError: unknown }> {
  const google = {
    isKeyAvailable: vi.fn(() => true),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
  };
  const out = await handleGetAlerts(
    { ...point },
    { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService,
    { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatimAnswering('nz'),
    google as unknown as GoogleWeatherService,
    cap
  );
  expect(google.getPublicAlerts).not.toHaveBeenCalled();
  return { text: out.content[0].text, isError: (out as { isError?: unknown }).isError };
}

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected a rejection');
}

/** The context of every impossible-expiry warn so far. */
function impossibleWarns(): unknown[] {
  return warnSpy.mock.calls
    .filter(call => JSON.stringify(call).includes('impossible-expiry'))
    .map(call => call[1]);
}

const COUNT_LINE =
  '⚠️ *1 alert in the MetService feed could not be loaded and is not shown — this is not an all-clear for those alerts.*';
const UNCERTAIN_LINE =
  '⚠️ *The end time of 1 warning in the MetService feed is not certain, so the warning counts as still in force — this is not an all-clear.*';
const NONE_IN_FORCE = 'ℹ️ **No alert in force among those that could be read.**';
const ALL_CLEAR = '✅ **No active weather alerts for your location in New Zealand.**';
const SHAPE_ERROR = 'MetService alert feed index has an unexpected shape';

beforeEach(() => {
  clock = START_MS;
  mockGet.mockReset();
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a warning whose expiry is impossible', () => {
  it('alone in the feed: the count line and no all-clear, and not an error result', async () => {
    serve({ 'early-1': EARLY });
    const { text, isError } = await alerts(service(WITH_SETTING));

    expect(text).toContain(COUNT_LINE);
    expect(text).toContain(NONE_IN_FORCE);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('Early expiry headline');
    expect(isError).toBeUndefined();
  });

  it('the service counts it unavailable while its document outcome stays loaded', async () => {
    serve({ 'early-1': EARLY });
    const result = await service(WITH_SETTING).getWarnings('nz');

    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(1);
    expect(result.documentOutcomes).toEqual({ loaded: 1, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 });
  });

  it('adds to the alerts that could not be read', async () => {
    serve({ 'early-1': EARLY, 'broken-1': '<html><body>maintenance</body></html>' });
    const result = await service(WITH_SETTING).getWarnings('nz');

    expect(result.unavailableCount).toBe(2);
    expect(impossibleWarns()).toEqual([
      { country: 'nz', count: 1, reason: 'impossible-expiry', securityEvent: true }
    ]);
  });

  it('logs one warn with the count and no upstream text', async () => {
    serve({ 'early-1': EARLY, 'early-2': capDoc('early-2', { expires: EARLY_EXPIRES }) });
    await service(WITH_SETTING).getWarnings('nz');

    expect(impossibleWarns()).toEqual([
      { country: 'nz', count: 2, reason: 'impossible-expiry', securityEvent: true }
    ]);
    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).not.toContain('early-');
    expect(logged).not.toContain(SENDER);
    expect(logged).not.toContain('headline');
  });

  it('from the cache, the count ends 24 hours after sent', async () => {
    serve({ 'early-1': EARLY });
    const cap = service(WITH_SETTING);

    clock = BEFORE_LIMIT;
    const first = await alerts(cap);
    expect(first.text).toContain(COUNT_LINE);
    expect(first.text).not.toContain('✅');

    clock = AFTER_LIMIT;
    const second = await alerts(cap);
    expect(second.text).toContain(ALL_CLEAR);
    expect(second.text).not.toContain('could not be loaded');
    expect((await cap.getWarnings('nz')).unavailableCount).toBe(0);
    expect(indexRequests()).toBe(1);
    expect(impossibleWarns()).toHaveLength(1);
  });

  it('beside the correct message: that message is listed, below the count line', async () => {
    serve({
      'early-1': EARLY,
      'correct-1': capDoc('correct-1', {
        sent: '2026-12-15T12:07:00+00:00',
        expires: IN_FORCE,
        headline: 'Correct headline'
      })
    });
    const { text } = await alerts(service(WITH_SETTING));

    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text.indexOf(COUNT_LINE)).toBeGreaterThan(-1);
    expect(text.indexOf('**Headline:** Correct headline')).toBeGreaterThan(text.indexOf(COUNT_LINE));
    expect(text).not.toContain('Early expiry headline');
    expect(text).not.toContain('✅');
  });
});

describe('a message that would not be in force anyway is not counted', () => {
  it.each<[string, Record<string, string>]>([
    [
      'a Cancel names it',
      {
        'early-1': EARLY,
        'cancel-1': capDoc('cancel-1', {
          sent: '2026-12-15T13:00:00+00:00',
          expires: IN_FORCE,
          msgType: 'Cancel',
          references: `${SENDER},early-1,${SENT}`
        })
      }
    ],
    ['it is an all-clear', { 'early-1': capDoc('early-1', { expires: EARLY_EXPIRES, responseType: 'AllClear' }) }]
  ])('%s', async (_name, docs) => {
    serve(docs);
    const { text } = await alerts(service(WITH_SETTING));

    expect(text).toContain(ALL_CLEAR);
    expect(text).not.toContain('could not be loaded');
    expect(impossibleWarns()).toEqual([]);
  });
});

it.each([['with', true], ['without', false]])('a Test is not counted but named for those 24 hours, %s the setting', async (_label, isSet) => {
  serve({ 'early-1': capDoc('early-1', { expires: EARLY_EXPIRES, status: 'Test' }) });
  const cap = service(isSet ? WITH_SETTING : { ...WITH_SETTING, discloseImpossibleExpiry: undefined });
  const { text } = await alerts(cap);
  expect(text).toContain('feed is marked as a test');
  expect(text).not.toContain('could not be loaded');
  expect(text).not.toContain('✅');
  expect(impossibleWarns()).toEqual([]);
});

describe('under an index envelope that is not quiet', () => {
  it('the disclosed answer inside 24 hours, then the refusal, then the index is read again', async () => {
    serve({ 'early-1': EARLY }, NO_TITLE);
    const cap = service(WITH_SETTING);

    clock = BEFORE_LIMIT;
    const first = await alerts(cap);
    expect(first.text).toContain(COUNT_LINE);
    expect(first.text).toContain(NONE_IN_FORCE);

    // The answer was cached and stays cached: this read does not evict it.
    clock = STILL_BEFORE_LIMIT;
    expect((await cap.getWarnings('nz')).unavailableCount).toBe(1);
    expect((await cap.getWarnings('nz')).unavailableCount).toBe(1);
    expect(indexRequests()).toBe(1);

    clock = AFTER_LIMIT;
    expect(await rejection(alerts(cap))).toBe(SHAPE_ERROR);
    expect(indexRequests()).toBe(1);

    expect(await rejection(alerts(cap))).toBe(SHAPE_ERROR);
    expect(indexRequests()).toBe(2);
  });
});

// 30 February: `Date` reads 2 March, which is before the `sent` of 3 March. The warning is listed,
// because its expiry names no certain moment, and a sentence of its own takes the all-clear away.
describe('a warning whose expiry is no certain moment', () => {
  const doc = capDoc('early-1', { sent: '2026-03-03T09:00:00+00:00', expires: '2026-02-30T10:00:00+00:00' });
  beforeEach(() => {
    clock = Date.parse('2026-03-03T12:00:00Z');
  });

  it('elsewhere in the country: the line that names it, the uncertain end and no all-clear', async () => {
    serve({ 'early-1': doc });
    const { text } = await alerts(service(WITH_SETTING), { latitude: -36.85, longitude: 174.76 });
    expect(text).toContain('1 active warning elsewhere in New Zealand');
    expect(text).toContain(UNCERTAIN_LINE);
    expect(text).not.toContain('could not be loaded');
    expect(text).not.toContain('✅');
    expect(impossibleWarns()).toEqual([]);
  });

  it('at the place: the warning is listed, with no all-clear', async () => {
    serve({ 'early-1': doc });
    const { text } = await alerts(service(WITH_SETTING));
    expect(text).toContain('Early expiry headline');
    expect(text).toContain(UNCERTAIN_LINE);
    expect(text).not.toContain('could not be loaded');
    expect(text).not.toContain('✅');
  });
});

describe('control: the same bodies with the setting absent', () => {
  it('the shipped row does not set it', () => {
    expect(SHIPPED.discloseImpossibleExpiry).toBeUndefined();
  });

  it('the early-expiry document is only expired: the all-clear, no count, no warn', async () => {
    serve({ 'early-1': EARLY });
    const cap = service(SHIPPED);
    const { text } = await alerts(cap);

    expect(text).toContain(ALL_CLEAR);
    expect(text).not.toContain('could not be loaded');
    expect((await cap.getWarnings('nz')).unavailableCount).toBe(0);
    expect(impossibleWarns()).toEqual([]);
  });

  it('under an envelope that is not quiet, the empty view is refused', async () => {
    serve({ 'early-1': EARLY }, NO_TITLE);
    expect(await rejection(service(SHIPPED).getWarnings('nz'))).toBe(SHAPE_ERROR);
  });
});
