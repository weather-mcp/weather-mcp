/**
 * Which shipped national CAP feeds count a warning whose `expires` is at or before its own `sent`
 * (`discloseImpossibleExpiry`): Thailand and the Solomon Islands do, Argentina and the Turks and
 * Caicos Islands do not. The service uses the shipped map with no override, so each row tests that
 * feed's own entry. `national-cap-impossible-expiry.test.ts` covers the mechanism.
 *
 * Drives the real `NationalCapService`, axios mocked at the service client's `get`, cache on, through
 * `get_alerts` and `get_weather_summary`. The clock is fake, so the cache ages with it. The country
 * lookup answers the lowercase code that Nominatim returns. The Google fake has a key, and every row
 * checks that it was not asked.
 *
 * The fixtures are trimmed by hand from documents that the publishers sent. Identifiers, message
 * types, times, texts and area names are as published. Each sender, contact and named forecaster is a
 * placeholder, the signatures are left out, and each area is one drawn ring with fewer vertices where
 * the real one is long. Times are literals.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi, type MockInstance } from 'vitest';

// CacheConfig reads this at import.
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
import { pointInAnyRingAcrossAntimeridian } from '../../src/utils/pointInPolygon.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { usePlainFeeds } from '../helpers/plainNationalFeed.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

type Code = 'th' | 'sb' | 'ar' | 'tc';
type Detail = 'summary' | 'standard' | 'full';

interface Point {
  latitude: number;
  longitude: number;
}

/** One CAP document. `area` is the raw element after `areaDesc`. */
interface Doc {
  id: string;
  sent: string;
  expires: string;
  msgType: string;
  references?: string;
  language: string;
  event: string;
  severity: string;
  certainty: string;
  /** The raw `effective` or `onset` element, where the document has one. */
  start?: string;
  senderName: string;
  headline: string;
  description: string;
  areaDesc: string;
  area: string;
}

const SENDER = 'forecaster@example.invalid';

const ringOf = (text: string): [number, number][] =>
  text.split(' ').map(pair => pair.split(',').map(Number) as [number, number]);
const polygon = (ring: string): string => `<polygon>${ring}</polygon>`;

// ---------------------------------------------------------------------------------------------------
// Thailand: an Update sent at 16:30 that had expired at 06:00 the same day, and the copy of 16:34.

/** Ko Samui, one of the 29 polygons of both messages, every vertex. */
const TH_RING =
  '9.590182,100.069605 9.587689,100.081391 9.57545,100.082978 9.567064,100.092044 9.510629,100.058046 ' +
  '9.467339,100.076632 9.468245,100.055553 9.45238,100.043088 9.448754,100.032208 9.421103,100.011357 ' +
  '9.424049,99.996398 9.407957,99.970107 9.420649,99.955601 9.417476,99.932936 9.428129,99.931803 ' +
  '9.428809,99.938603 9.452833,99.937923 9.491137,99.922511 9.490457,99.92999 9.502243,99.93407 ' +
  '9.531707,99.935656 9.560945,99.927044 9.570464,99.917978 9.585196,99.982799 9.569557,100.001838 ' +
  '9.570011,100.019516 9.560945,100.027449 9.557545,100.05374 9.578623,100.070965 9.590182,100.069605';

const TH_DEAD: Doc = {
  id: 'TMD20261211163109_2-en',
  sent: '2026-12-11T16:30:00+07:00',
  expires: '2026-12-11T06:00:00+07:00',
  msgType: 'Update',
  // The message it names has the identifier `TMD20261211050943_2-en`, and is not in these indexes.
  references: `${SENDER},TMD20261211050943_2,2026-12-11T06:00:00+07:00`,
  language: 'en-US',
  event: 'Heavy Rain',
  severity: 'Severe',
  certainty: 'Possible',
  start: '<effective>2026-12-11T18:00:00+07:00</effective>',
  senderName: 'TMD',
  headline: 'Heavy Rain Risk Area',
  description:
    'The northeast monsoon prevails over the Gulf and the South with isolated heavy rains in the lower South. ' +
    'People should beware of heavy rains.',
  areaDesc: 'Surat Thani Songkhla Pattani Yala Narathiwat',
  area: polygon(TH_RING)
};
const TH_CORRECT: Doc = {
  ...TH_DEAD,
  id: 'TMD20261211163446_2-en',
  sent: '2026-12-11T16:34:00+07:00',
  expires: '2026-12-12T06:00:00+07:00',
  msgType: 'Alert',
  references: undefined
};

const KO_SAMUI: Point = { latitude: 9.53, longitude: 100.0 };
const BANGKOK: Point = { latitude: 13.7563, longitude: 100.5018 };

// ---------------------------------------------------------------------------------------------------
// Solomon Islands: a warning that had expired 42 minutes before it was sent, and the copy that followed
// after 3 min 42 s.

const SB_DEAD: Doc = {
  id: 'urn:oid:2.49.0.1.90.0.2026.10.25.5.42.6',
  sent: '2026-10-25T16:42:06+11:00',
  expires: '2026-10-25T16:00:00+11:00',
  msgType: 'Alert',
  language: 'en',
  event: 'Strong Wind',
  severity: 'Severe',
  certainty: 'Likely',
  senderName: 'Solomon Islands Met Service',
  headline: 'Strong Wind Warning Number 35: Orange Alert',
  description:
    'Seas will be moderate to rough and moderate swells. Small boats are likely to capsize. ' +
    'Expect Poor visibility in showers and thunderstorm areas.',
  areaDesc: 'Eastern Regions.',
  area: polygon(
    '-10.7182,158.9648 -14.1792,159.9023 -11.982,164.7363 -12.8975,169.043 -11.4082,171.2988 ' +
      '-8.7548,166.4063 -9.9472,162.4438 -10.7182,158.9648'
  )
};
const SB_CORRECT: Doc = {
  ...SB_DEAD,
  id: 'urn:oid:2.49.0.1.90.0.2026.10.25.5.45.48',
  sent: '2026-10-25T16:45:48+11:00',
  expires: '2026-10-26T07:00:00+11:00'
};

const HONIARA: Point = { latitude: -9.4333, longitude: 159.95 };

// ---------------------------------------------------------------------------------------------------
// Argentina: a batch sent again at 03:26, with one period that had ended at 02:59:59, and another
// warning of the same batch that was in force.

/** Every eighth vertex of the published ring. */
const AR_RING =
  '-48.62,-67.02 -48.3,-66.58 -48,-66.08 -47.5,-65.88 -47.14,-66.5 -46.68,-67.48 -46.06,-67.62 -46.64,-67.26 ' +
  '-46.82,-67.04 -47.02,-66.68 -47.08,-65.94 -47.42,-65.74 -47.9,-65.82 -48,-65.92 -48.2,-66.16 -48.42,-66.48 ' +
  '-48.62,-66.92 -48.62,-67.02';

const AR_ENDED_PERIOD: Doc = {
  id: 'urn:oid:2.49.0.1.32.0.2026.12.14.03.26.49.1',
  sent: '2026-12-14T03:26:49-03:00',
  expires: '2026-12-14T02:59:59-03:00',
  msgType: 'Update',
  references: `${SENDER},urn:oid:2.49.0.1.32.0.2026.12.13.23.42.16,2026-12-13T23:42:16-03:00`,
  language: 'es-AR',
  event: 'Lluvias',
  severity: 'Moderate',
  certainty: 'Likely',
  start: '<onset>2026-12-14T03:26:49-03:00</onset>',
  senderName: 'Servicio Meteorologico Nacional (SMN) de Argentina',
  headline: 'Lluvias',
  description:
    'El &#xE1;rea ser&#xE1; afectada por lluvias de variada intensidad. Se prev&#xE9;n valores de ' +
    'precipitaci&#xF3;n acumulada entre 10 y 20 mm, pudiendo ser superados de manera local.',
  areaDesc: '',
  area: polygon(AR_RING)
};
const AR_IN_FORCE: Doc = {
  ...AR_ENDED_PERIOD,
  id: 'urn:oid:2.49.0.1.32.0.2026.12.14.03.26.48.40',
  sent: '2026-12-14T03:26:48-03:00',
  expires: '2026-12-14T14:59:59-03:00',
  references: `${SENDER},urn:oid:2.49.0.1.32.0.2026.12.13.23.42.15,2026-12-13T23:42:15-03:00`,
  event: 'Tormentas',
  start: '<onset>2026-12-14T03:26:48-03:00</onset>',
  headline: 'Tormentas',
  description: 'El &#xE1;rea ser&#xE1; afectada por tormentas de variada intensidad, algunas fuertes.',
  area: polygon(
    '-25.84,-61.72 -27.78,-61.72 -27.78,-62.26 -27.82,-62.26 -27.82,-62.34 -27.8,-62.54 -27.72,-62.52 ' +
      '-27.2,-62.52 -26.96,-62.54 -26.62,-62.54 -26.46,-62.5 -26.26,-62.48 -25.88,-62.48 -25.66,-62.46 ' +
      '-25.66,-61.72 -25.84,-61.72'
  )
};

/** Inland from Caleta Olivia, inside the area of the ended period. */
const SANTA_CRUZ: Point = { latitude: -46.7, longitude: -67.3 };

// ---------------------------------------------------------------------------------------------------
// Turks and Caicos Islands: a test message sent with the status `Actual`.

const TC_TEST_MESSAGE: Doc = {
  id: 'urn:oid:2.49.0.1.796.0.2025.7.3.21.57.28',
  sent: '2025-07-03T16:57:28-05:00',
  expires: '2025-07-03T17:30:00-04:00',
  msgType: 'Alert',
  language: 'en',
  event: 'Test',
  severity: 'Minor',
  certainty: 'Possible',
  start: '<onset>2025-07-03T17:00:00-04:00</onset>',
  senderName: 'Example Person',
  headline: 'TEST...TEST',
  description: '* THIS IS A TEST MESSAGE...',
  areaDesc: 'Turks and Caicos Islands',
  area: '<circle>21.5042,-71.7902 99</circle>'
};

const PROVIDENCIALES: Point = { latitude: 21.7738, longitude: -72.2703 };

// ---------------------------------------------------------------------------------------------------

/** Each feed's live channel title and document folder. */
const CHANNELS: Record<Code, { title: string; folder: string }> = {
  th: {
    title: 'Latest alerts from Thai Meteorological Department (TMD)',
    folder: 'https://www.tmd.go.th/uploads/CAP/en/'
  },
  sb: {
    title: 'Latest alerts from Meteorological Service',
    folder: 'https://cap-sources.s3.amazonaws.com/sb-met-en/'
  },
  ar: {
    title: 'Ultimos Avisos publicados por el Servicio Meteorologico Nacional (SMN) de Argentina',
    folder: 'https://ssl.smn.gob.ar/feeds/CAP/'
  },
  tc: {
    title: 'Latest alerts from TCI Emergency Alerts',
    folder: 'https://cap-sources.s3.amazonaws.com/tc-gov-en/'
  }
};

function docXml(d: Doc): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${d.id}</identifier><sender>${SENDER}</sender><sent>${d.sent}</sent>` +
    `<status>Actual</status><msgType>${d.msgType}</msgType><scope>Public</scope>` +
    (d.references === undefined ? '' : `<references>${d.references}</references>`) +
    `<info><language>${d.language}</language><category>Met</category><event>${d.event}</event>` +
    `<urgency>Expected</urgency><severity>${d.severity}</severity><certainty>${d.certainty}</certainty>` +
    `${d.start ?? ''}<expires>${d.expires}</expires><senderName>${d.senderName}</senderName>` +
    `<headline>${d.headline}</headline><description>${d.description}</description>` +
    '<contact>placeholder contact</contact>' +
    `<area><areaDesc>${d.areaDesc}</areaDesc>${d.area}</area></info></alert>`
  );
}

/**
 * Serve the feed's own index URL, listing `docs`, and the documents, plus a channel with no items for
 * each other language edition of the feed (`tc` only); any other URL is refused.
 */
function serve(code: Code, docs: Doc[]): void {
  const { title, folder } = CHANNELS[code];
  const { indexUrl } = NATIONAL_CAP_FEEDS[code];
  const bodies = new Map(docs.map((d, n) => [`${folder}doc-${n}.xml`, docXml(d)]));
  const items = docs.map(
    (d, n) =>
      `<item><title>${d.headline}</title><link>${folder}doc-${n}.xml</link><guid>${d.id}</guid>` +
      `<pubDate>${new Date(d.sent).toUTCString()}</pubDate></item>`
  );
  bodies.set(
    indexUrl,
    '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>' +
      `<title>${title}</title><link>${indexUrl}</link>${items.join('')}</channel></rss>`
  );
  for (const edition of NATIONAL_CAP_FEEDS[code].languageFeeds ?? []) {
    bodies.set(
      edition.indexUrl,
      '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>' +
        `<title>${title}</title><link>${edition.indexUrl}</link></channel></rss>`
    );
  }
  mockGet.mockImplementation((url: string) => {
    const data = bodies.get(url);
    return data === undefined
      ? Promise.reject(new Error(`unexpected URL in test: ${url}`))
      : Promise.resolve({ data, status: 200 });
  });
}

const indexRequests = (code: Code): number =>
  mockGet.mock.calls.filter(call => call[0] === NATIONAL_CAP_FEEDS[code].indexUrl).length;

/** The shipped map: no `feeds` option. */
const service = (): NationalCapService => new NationalCapService({ now: () => new Date() });

const getPublicAlerts = vi.fn(async () => ({ alerts: [], covered: true }));

type Caller = (cap: NationalCapService, code: Code, point: Point, detail?: Detail) => Promise<string>;

function deps(code: Code) {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ features: [] }))
    } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: nominatimAnswering(code),
    google: { isKeyAvailable: vi.fn(() => true), getPublicAlerts } as unknown as GoogleWeatherService
  };
}

const alertsText: Caller = async (cap, code, point, detail = 'full') => {
  const d = deps(code);
  const out = await handleGetAlerts(
    { ...point, detail }, d.noaa, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, cap
  );
  expect((out as { isError?: unknown }).isError).toBeUndefined();
  return out.content[0].text;
};

const summaryText: Caller = async (cap, code, point, detail = 'full') => {
  const d = deps(code);
  const out = await handleGetWeatherSummary(
    { ...point, include: ['alerts'], detail },
    d.noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    d.store,
    d.geocoding,
    d.meteoAlarm,
    d.geoMet,
    d.nominatim,
    d.google,
    cap
  );
  return out.content[0].text;
};

const CALLERS: Array<[string, Caller]> = [
  ['get_alerts', alertsText],
  ['get_weather_summary', summaryText]
];

const count = (text: string, needle: string): number => text.split(needle).length - 1;

const countLine = (publisher: string): string =>
  `⚠️ *1 alert in the ${publisher} feed could not be loaded and is not shown — this is not an all-clear for those alerts.*`;
const NONE_IN_FORCE = 'ℹ️ **No alert in force among those that could be read.**';
/** The Solomon Islands feed, whose empty answer speaks for the feed alone. */
const NONE_IN_FORCE_SB = "ℹ️ **No alert in force among those of Solomon Islands Meteorological Service's feed that could be read.**";
const QUIET_SB =
  "ℹ️ **No active warning found in Solomon Islands Meteorological Service's feed. This is not an all-clear.**\n\n" +
  "*Checked against Solomon Islands Meteorological Service's public CAP feed. The Solomon Islands Meteorological Service does not put every warning into this feed, so a warning can be missing here (its own site: https://met.gov.sb/).*";
const NONE_COVERING = 'ℹ️ **No alert covering your location among those that could be read.**';

/** The answer while the dead message counts and nothing else is in force. */
function expectCounted(text: string, publisher: string, dead: Doc): void {
  expect(text).toContain(countLine(publisher));
  expect(text).toContain(dead === SB_DEAD ? NONE_IN_FORCE_SB : NONE_IN_FORCE);
  expect(text).not.toContain('✅');
  expect(text).not.toContain(dead.headline);
  expect(text).not.toContain(dead.description);
}

/** The answer for a feed with no warning in force and nothing counted: the all-clear, but for the Solomon Islands. */
function expectQuiet(text: string, phrase: string, publisher: string, feeds = 'public CAP feed'): void {
  if (phrase === 'the Solomon Islands') {
    expect(text).toContain(QUIET_SB);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('nationwide');
  } else {
    expect(text).toContain(`✅ **No active weather alerts for your location in ${phrase}.**`);
    expect(text).toContain(`*Checked against ${publisher}'s ${feeds} — no active warnings nationwide.*`);
  }
  expect(text).not.toContain('could not be loaded');
}

let warnSpy: MockInstance<typeof logger.warn>;

/** The context of every impossible-expiry warn so far. */
function impossibleWarns(): unknown[] {
  return warnSpy.mock.calls
    .filter(call => JSON.stringify(call).includes('impossible-expiry'))
    .map(call => call[1]);
}

// The rules below hold on any feed; what the shipped entry says itself is in `national-cap-thailand-feed.test.ts`.
usePlainFeeds('th');

beforeEach(() => {
  vi.useFakeTimers();
  mockGet.mockReset();
  getPublicAlerts.mockClear();
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  // Read before the restore, so that no reset can empty the record first.
  const googleCalls = getPublicAlerts.mock.calls.length;
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(googleCalls, 'Google must never be asked for these countries').toBe(0);
});

describe('the sample points', () => {
  it('are inside and outside the drawn areas as their names say', () => {
    const inside = (p: Point, ring: string): boolean =>
      pointInAnyRingAcrossAntimeridian(p.latitude, p.longitude, [ringOf(ring)]);
    expect(inside(KO_SAMUI, TH_RING)).toBe(true);
    expect(inside(BANGKOK, TH_RING)).toBe(false);
    expect(inside(SANTA_CRUZ, AR_RING)).toBe(true);
  });
});

interface CountedCase {
  code: Code;
  publisher: string;
  phrase: string;
  dead: Doc;
  points: Array<[string, Point]>;
  /** Two minutes after `sent`. */
  soon: string;
  /** One minute before and one minute after 24 hours from `sent`: both inside one 5-minute list TTL. */
  beforeLimit: string;
  afterLimit: string;
}

const COUNTED: Array<[string, CountedCase]> = [
  [
    'th',
    {
      code: 'th',
      publisher: 'TMD',
      phrase: 'Thailand',
      dead: TH_DEAD,
      points: [
        ['inside its area', KO_SAMUI],
        ['in Bangkok, outside its area', BANGKOK]
      ],
      soon: '2026-12-11T16:32:00+07:00',
      beforeLimit: '2026-12-12T16:29:00+07:00',
      afterLimit: '2026-12-12T16:31:00+07:00'
    }
  ],
  [
    'sb',
    {
      code: 'sb',
      publisher: 'Solomon Islands Meteorological Service',
      phrase: 'the Solomon Islands',
      dead: SB_DEAD,
      points: [['in Honiara', HONIARA]],
      soon: '2026-10-25T16:44:00+11:00',
      beforeLimit: '2026-10-26T16:41:06+11:00',
      afterLimit: '2026-10-26T16:43:06+11:00'
    }
  ]
];

describe.each(COUNTED)('%s counts a warning that expired before it was sent', (_code, c) => {
  describe.each(CALLERS)('through %s', (_name, call) => {
    it.each(c.points)('alone in the feed, %s: the count line and no all-clear at every detail', async (_place, point) => {
      vi.setSystemTime(new Date(c.soon));
      serve(c.code, [c.dead]);
      for (const detail of ['summary', 'standard', 'full'] as const) {
        expectCounted(await call(service(), c.code, point, detail), c.publisher, c.dead);
      }
    });

    it.each(c.points)('from the cache, %s: the count ends 24 hours after sent', async (_place, point) => {
      serve(c.code, [c.dead]);
      const cap = service();

      vi.setSystemTime(new Date(c.beforeLimit));
      expectCounted(await call(cap, c.code, point), c.publisher, c.dead);

      // The read before filled the cache. A cached list must keep the count while it runs.
      vi.setSystemTime(new Date(Date.parse(c.beforeLimit) + 30_000));
      const warm = await call(cap, c.code, point);
      expect(indexRequests(c.code)).toBe(1);
      expectCounted(warm, c.publisher, c.dead);

      vi.setSystemTime(new Date(c.afterLimit));
      expectQuiet(await call(cap, c.code, point), c.phrase, c.publisher);
      expect(indexRequests(c.code)).toBe(1);
    });

    it('from a fresh read after 24 hours: the quiet answer', async () => {
      vi.setSystemTime(new Date(c.afterLimit));
      serve(c.code, [c.dead]);
      expectQuiet(await call(service(), c.code, c.points[0][1]), c.phrase, c.publisher);
    });
  });

  it('the service counts it on a fresh read inside 24 hours, and not after', async () => {
    serve(c.code, [c.dead]);

    vi.setSystemTime(new Date(c.beforeLimit));
    const before = await service().getWarnings(c.code);
    expect(before.warnings).toEqual([]);
    expect(before.unavailableCount).toBe(1);
    expect(before.documentOutcomes?.loaded).toBe(1);
    expect(impossibleWarns()).toEqual([
      { country: c.code, count: 1, reason: 'impossible-expiry', securityEvent: true }
    ]);

    warnSpy.mockClear();
    vi.setSystemTime(new Date(c.afterLimit));
    const after = await service().getWarnings(c.code);
    expect(after.warnings).toEqual([]);
    expect(after.unavailableCount).toBe(0);
    expect(after.documentOutcomes?.loaded).toBe(1);
    expect(impossibleWarns()).toEqual([]);
  });
});

describe('beside the correct copy that followed', () => {
  describe.each(CALLERS)('through %s', (_name, call) => {
    it('th, inside the area: that copy is the one matched warning, below the count line', async () => {
      vi.setSystemTime(new Date('2026-12-11T16:40:00+07:00'));
      serve('th', [TH_CORRECT, TH_DEAD]);
      const text = await call(service(), 'th', KO_SAMUI);

      expect(text).toContain('⚠️ **1 active warning matched to your location**');
      expect(count(text, countLine('TMD'))).toBe(1);
      // The two messages have the same headline, so the count shows that only one is listed.
      expect(count(text, '**Headline:** Heavy Rain Risk Area')).toBe(1);
      expect(text.indexOf('**Headline:** Heavy Rain Risk Area')).toBeGreaterThan(text.indexOf(countLine('TMD')));
      expect(text).not.toContain('✅');
    });

    it('th, in Bangkok: the count line, the warning elsewhere, and no all-clear', async () => {
      vi.setSystemTime(new Date('2026-12-11T16:40:00+07:00'));
      serve('th', [TH_CORRECT, TH_DEAD]);
      const text = await call(service(), 'th', BANGKOK);

      expect(text).toContain(countLine('TMD'));
      expect(text).toContain(NONE_COVERING);
      expect(text).toContain("*Checked against TMD's public CAP feed — 1 active warning elsewhere in Thailand. ");
      expect(text).not.toContain('Heavy Rain Risk Area');
      expect(text).not.toContain('✅');
    });

    it('sb: that copy is listed once, below the count line', async () => {
      vi.setSystemTime(new Date('2026-10-25T16:50:00+11:00'));
      serve('sb', [SB_CORRECT, SB_DEAD]);
      const text = await call(service(), 'sb', HONIARA);
      const line = countLine('Solomon Islands Meteorological Service');
      const headline = `**Headline:** ${SB_CORRECT.headline}`;

      expect(count(text, line)).toBe(1);
      expect(count(text, headline)).toBe(1);
      expect(text.indexOf(headline)).toBeGreaterThan(text.indexOf(line));
      expect(text).not.toContain('✅');
    });
  });

  it.each<[Code, Doc, Doc, string]>([
    ['th', TH_CORRECT, TH_DEAD, '2026-12-11T16:40:00+07:00'],
    ['sb', SB_CORRECT, SB_DEAD, '2026-10-25T16:50:00+11:00']
  ])('%s: the listed warning is the correct copy, not the dead message', async (code, correct, dead, at) => {
    vi.setSystemTime(new Date(at));
    serve(code, [correct, dead]);
    const result = await service().getWarnings(code);

    expect(result.warnings.map(warning => warning.identifier)).toEqual([correct.id]);
    expect(result.unavailableCount).toBe(1);
  });
});

describe('ar does not count an ended period that was sent again', () => {
  describe.each(CALLERS)('through %s', (_name, call) => {
    it('alone in the feed, inside its area: the all-clear', async () => {
      vi.setSystemTime(new Date('2026-12-14T03:40:00-03:00'));
      serve('ar', [AR_ENDED_PERIOD]);
      expectQuiet(await call(service(), 'ar', SANTA_CRUZ), 'Argentina', 'SMN Argentina');
    });

    it('with a warning in force elsewhere: the all-clear, and that warning counted', async () => {
      vi.setSystemTime(new Date('2026-12-14T03:40:00-03:00'));
      serve('ar', [AR_ENDED_PERIOD, AR_IN_FORCE]);
      const text = await call(service(), 'ar', SANTA_CRUZ);

      expect(text).toContain('✅ **No active weather alerts for your location in Argentina.**');
      expect(text).toContain(
        "*Checked against SMN Argentina's public CAP feed — 1 active warning elsewhere in Argentina, none covering this point.*"
      );
      expect(text).not.toContain('could not be loaded');
    });
  });
});

describe('tc does not count its test message', () => {
  usePlainFeeds('tc');

  it.each(CALLERS)('through %s: the all-clear', async (_name, call) => {
    vi.setSystemTime(new Date('2025-07-03T18:10:00-04:00'));
    serve('tc', [TC_TEST_MESSAGE]);
    expectQuiet(
      await call(service(), 'tc', PROVIDENCIALES),
      'the Turks and Caicos Islands',
      'TCI Emergency Alerts service',
      'public CAP feeds in English, Haitian Creole and Spanish'
    );
  });
});

describe('ar and tc read their early-expiry documents', () => {
  it.each<[Code, Doc, string]>([
    ['ar', AR_ENDED_PERIOD, '2026-12-14T03:40:00-03:00'],
    ['tc', TC_TEST_MESSAGE, '2025-07-03T18:10:00-04:00']
  ])('%s: the document loads, is only expired, and logs no warn', async (code, doc, at) => {
    vi.setSystemTime(new Date(at));
    serve(code, [doc]);
    const result = await service().getWarnings(code);

    expect(result.documentOutcomes?.loaded).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(0);
    expect(impossibleWarns()).toEqual([]);
  });
});
