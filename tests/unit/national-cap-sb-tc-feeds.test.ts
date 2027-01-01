/**
 * The Solomon Islands and Turks and Caicos national CAP feeds, the shipped map entries, driven through
 * the real NationalCapService behind the axios seam, then through get_alerts and get_weather_summary.
 * `reverseCountry` is stubbed to the codes that Nominatim was measured to return ('sb', 'tc'), and the
 * Google fake is built with a key: neither country may ever reach it, which every row checks.
 *
 * The fixtures are trimmed by hand from live bodies: the `cap:` prefix, the `xml-stylesheet` lines, the
 * two `<atom:link>` elements ahead of the text `<link>`, the `<image>` block, the index `<author>`,
 * `eventCode`, `contact`, the offset stamps, the drawn areas (every vertex) and the `ds:Signature`
 * (placeholder text) are the live ones. The long texts are shortened. Every person is replaced by a
 * placeholder, in `<author>`, `sender`, `senderName` and `references`.
 *
 * Each clock sits inside the validity of that feed's active warning: `sb` is anchored to its `expires`
 * of 2026-12-13T07:00:00+11:00, and `tc` to its `expires` of 2026-12-06T00:00:00-05:00. Most rows pass
 * `detail: 'full'`, because the summary tool's default renders counts only.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { inspect } from 'node:util';

// CacheConfig reads this at import.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-sb-tc-test';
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
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { pointInAnyRingAcrossAntimeridian } from '../../src/utils/pointInPolygon.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

const BUCKET = 'https://cap-sources.s3.amazonaws.com';
const SENDER = 'forecaster@example.invalid';
const PERSON = 'Example Person';

interface Point {
  latitude: number;
  longitude: number;
}

type Detail = 'summary' | 'standard' | 'full';

/** One CAP document. `references` is the raw element text. */
interface Doc {
  id: string;
  sent: string;
  expires: string;
  msgType?: string;
  references?: string;
  event?: string;
  headline?: string;
  responseType?: string;
}

interface Feed {
  code: 'sb' | 'tc';
  now: Date;
  /** This publisher's folder in the shared bucket, and the folder of the other one. */
  folder: string;
  otherFolder: string;
  channelTitle: string;
  senderName: string;
  country: string;
  phrase: string;
  publisher: string;
  attribution: string;
  /** Live document fields that differ between the two publishers. */
  event: string;
  headline: string;
  severity: string;
  responseType: string;
  eventCode: string;
  onset: string;
  description: string;
  instruction: string;
  web: string;
  areaDesc: string;
  ring: string;
  active: Doc;
  /** Same day, earlier than `active`. */
  earlier: { id: string; sent: string };
  expired: string;
  inside: Point;
  outside: Point;
  vertex: Point;
}

const SB: Feed = {
  code: 'sb',
  now: new Date('2026-12-12T05:00:00Z'),
  folder: 'sb-met-en',
  otherFolder: 'tc-gov-en',
  channelTitle: 'Latest alerts from Meteorological Service',
  senderName: 'Solomon Islands Met Service',
  country: 'Solomon Islands',
  phrase: 'the Solomon Islands',
  publisher: 'Solomon Islands Meteorological Service',
  attribution: 'Solomon Islands Meteorological Service, via its public CAP feed (public domain)',
  event: 'Heavy Rain',
  headline: 'Heavy Rain Warning Number One: Orange Alert',
  severity: 'Severe',
  responseType: 'Execute',
  eventCode: 'OET-159',
  onset: '',
  description:
    'Heavy rain with thunderstorms are expected to affect Temotu, Makira, Rennell and Bellona and Malaita provinces.\n' +
    'Such localised heavy rain may lead to possible landslide and flash flooding.',
  instruction: 'People are therefore strongly advised to take safety measures to avoid danger and loss of lives.',
  web: '    <cap:web>https://www.facebook.com/groups/SIweather</cap:web>\n',
  areaDesc: 'Temotu, Makira, Malaita and Rennell and Bellona.',
  ring:
    '-7.580,160.796 -9.276,160.884 -10.055,161.060 -11.092,159.785 -13.112,160.356 -11.652,162.949 ' +
    '-11.222,165.542 -12.983,168.794 -12.340,172.441 -3.075,161.499 -6.796,161.060 -7.580,160.796',
  active: {
    id: 'urn:oid:2.49.0.1.90.0.2026.12.12.4.28.13',
    sent: '2026-12-12T15:28:13+11:00',
    expires: '2026-12-13T07:00:00+11:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.90.0.2026.12.12.0.28.49', sent: '2026-12-12T11:28:49+11:00' },
  expired: '2026-12-12T15:30:00+11:00',
  // Lata, the capital of Temotu Province.
  inside: { latitude: -10.725, longitude: 165.8 },
  // Auki, the capital of Malaita Province: the warning names Malaita and its drawn area leaves Auki out.
  outside: { latitude: -8.7676, longitude: 160.6969 },
  vertex: { latitude: -10.055, longitude: 161.06 }
};

const TC: Feed = {
  code: 'tc',
  now: new Date('2026-12-04T15:00:00Z'),
  folder: 'tc-gov-en',
  otherFolder: 'sb-met-en',
  channelTitle: 'Latest alerts from TCI Emergency Alerts',
  senderName: PERSON,
  country: 'Turks and Caicos Islands',
  phrase: 'the Turks and Caicos Islands',
  publisher: 'TCI Emergency Alerts service',
  attribution: 'TCI Emergency Alerts (Turks and Caicos Islands), via its public CAP feed (public domain)',
  event: 'high seas',
  headline: 'Small Craft Advisory for TCI [December 3, 2026]',
  severity: 'Moderate',
  responseType: 'Avoid',
  eventCode: 'OET-100',
  onset: '    <cap:onset>2026-12-04T00:00:00-05:00</cap:onset>\n',
  description:
    'A Small Craft Advisory will come into effect for Atlantic waters. * WHERE...Atlantic waters along northern ' +
    'and eastern coastlines * IMPACTS...Conditions will be hazardous to small craft.\n\n' +
    'INFO...Strong easterly breezes will generate swells causing hazardous marine conditions.',
  instruction: 'Remain near or in port until conditions improves, and implement safety measures.',
  web: '',
  areaDesc: 'Turks and Caicos Islands',
  ring:
    '21.95833,-72.54272 21.88189,-72.45483 21.83601,-72.38892 21.8666,-72.30652 21.82581,-72.21863 ' +
    '21.96342,-72.05383 21.96852,-71.9165 21.88189,-71.85059 21.8462,-71.70776 21.7646,-71.56494 ' +
    '21.71358,-71.43311 21.51952,-71.36169 21.45307,-71.22986 21.40705,-71.1145 21.37636,-70.99915 ' +
    '21.44284,-70.85083 21.8666,-71.18591 22.07037,-71.54297 22.19758,-72.00439 22.15688,-72.42188 ' +
    '21.95833,-72.54272',
  active: {
    id: 'urn:oid:2.49.0.1.796.0.2026.12.3.17.12.46',
    sent: '2026-12-03T12:12:46-05:00',
    expires: '2026-12-06T00:00:00-05:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.796.0.2026.12.3.17.2.46', sent: '2026-12-03T12:02:46-05:00' },
  expired: '2026-12-04T09:00:00-05:00',
  // Grand Turk.
  inside: { latitude: 21.4612, longitude: -71.1419 },
  // Providenciales, where most people live: the area is named "Turks and Caicos Islands" and leaves it out.
  outside: { latitude: 21.7738, longitude: -72.2703 },
  vertex: { latitude: 21.83601, longitude: -72.38892 }
};

const FEEDS: Array<[string, Feed]> = [
  ['sb', SB],
  ['tc', TC]
];

const SIGNATURE =
  '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">\n' +
  '  <ds:SignedInfo><ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"/>\n' +
  '    <ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>\n' +
  '  <ds:Reference><ds:DigestValue>placeholder-digest</ds:DigestValue></ds:Reference></ds:SignedInfo>' +
  '<ds:SignatureValue>placeholder-signature</ds:SignatureValue>\n' +
  '<ds:KeyInfo><ds:X509Data><ds:X509Certificate>placeholder-certificate</ds:X509Certificate></ds:X509Data></ds:KeyInfo>' +
  '</ds:Signature>';

function docXml(feed: Feed, d: Doc): string {
  const references = d.references === undefined ? '' : `  <cap:references>${d.references}</cap:references>\n`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<?xml-stylesheet type="text/xsl" href="${BUCKET}/${feed.folder}/alert-style.xsl" ?>\n` +
    '<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">\n' +
    `  <cap:identifier>${d.id}</cap:identifier>\n  <cap:sender>${SENDER}</cap:sender>\n` +
    `  <cap:sent>${d.sent}</cap:sent>\n  <cap:status>Actual</cap:status>\n` +
    `  <cap:msgType>${d.msgType ?? 'Alert'}</cap:msgType>\n  <cap:scope>Public</cap:scope>\n${references}` +
    `  <cap:info>\n    <cap:language>en</cap:language>\n    <cap:category>Met</cap:category>\n` +
    `    <cap:event>${d.event ?? feed.event}</cap:event>\n` +
    `    <cap:responseType>${d.responseType ?? feed.responseType}</cap:responseType>\n` +
    `    <cap:urgency>Expected</cap:urgency>\n    <cap:severity>${feed.severity}</cap:severity>\n` +
    `    <cap:certainty>Likely</cap:certainty>\n    <cap:eventCode>\n` +
    `      <cap:valueName>OET:v1.2</cap:valueName>\n      <cap:value>${feed.eventCode}</cap:value>\n    </cap:eventCode>\n` +
    `${feed.onset}    <cap:expires>${d.expires}</cap:expires>\n` +
    `    <cap:senderName>${feed.senderName}</cap:senderName>\n` +
    `    <cap:headline>${d.headline ?? feed.headline}</cap:headline>\n` +
    `    <cap:description>${feed.description}</cap:description>\n` +
    `    <cap:instruction>${feed.instruction}</cap:instruction>\n${feed.web}` +
    `    <cap:contact>placeholder contact</cap:contact>\n    <cap:area>\n` +
    `      <cap:areaDesc>${feed.areaDesc}</cap:areaDesc>\n      <cap:polygon>${feed.ring}</cap:polygon>\n` +
    `    </cap:area>\n  </cap:info>\n${SIGNATURE}</cap:alert>\n`
  );
}

/** The reference that names one message: its full `sender,identifier,sent` triple. */
function tripleOf(d: { id: string; sent: string }): string {
  return `${SENDER},${d.id},${d.sent}`;
}

const indexUrl = (feed: Feed): string => `${BUCKET}/${feed.folder}/rss.xml`;
/** The index URLs of the publisher's other language editions, which only `tc` has. */
const editionIndexes = (feed: Feed): string[] =>
  feed.code === 'tc' ? ['tc-gov-ht', 'tc-gov-es'].map(folder => `${BUCKET}/${folder}/rss.xml`) : [];
const channelTitle = (feed: Feed): string => `    <title>${feed.channelTitle}</title>\n    <link>`;

/** The live channel head. `link` is the text channel link; the `atom:link` and image links stay live. */
function channelHead(feed: Feed, link = indexUrl(feed)): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<?xml-stylesheet type="text/xsl" href="${BUCKET}/${feed.folder}/rss-style.xsl"?>\n` +
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n  <channel>\n' +
    '    <atom:link rel="hub" href="//alert-hub.appspot.com" />\n' +
    `    <atom:link rel="self" href="${indexUrl(feed)}" type="application/rss+xml" />\n` +
    `${channelTitle(feed)}${link}</link>\n` +
    `    <description>${feed.channelTitle}</description>\n    <language>en</language>\n` +
    '    <copyright>public domain</copyright>\n    <pubDate>Fri, 11 Dec 2026 19:24:04 +0000</pubDate>\n' +
    '    <lastBuildDate>Fri, 11 Dec 2026 19:24:04 +0000</lastBuildDate>\n' +
    '    <docs>http://blogs.law.harvard.edu/tech/rss</docs>\n    <image>\n' +
    `      <title>${feed.channelTitle}</title>\n` +
    `      <url>https://alert-hub.s3.amazonaws.com/images/${feed.folder}.png</url>\n` +
    `      <link>${indexUrl(feed)}</link>\n    </image>\n`
  );
}

function item(feed: Feed, guid: string, link: string): string {
  return (
    `    <item>\n      <title>${feed.headline}</title>\n      <link>${link}</link>\n` +
    `      <description>${feed.description}</description>\n` +
    `      <author>${SENDER} (${feed.senderName})</author>\n      <category>Met</category>\n` +
    `      <guid>${guid}</guid>\n      <pubDate>Thu, 03 Dec 2026 17:12:46 +0000</pubDate>\n    </item>\n`
  );
}

const channel = (head: string, items = ''): string => `${head}${items}  </channel>\n</rss>\n`;
const docUrl = (feed: Feed, n: number): string => `${BUCKET}/${feed.folder}/doc-${n}.xml`;

type Reply = string | { response: { status: number } } | { code: string; message: string };

/** The Creole and Spanish channels of `tc` with no items, each with its own link. */
const QUIET_EDITIONS: Record<string, Reply> = Object.fromEntries(
  editionIndexes(TC).map(url => [url, channel(channelHead(TC, url))])
);

/**
 * Serve exact URLs. A string is a 200 body; an object is an axios-style rejection; no route is a 404.
 * The other editions of `tc` are quiet unless `served` names them.
 */
function serve(served: Record<string, Reply>): void {
  const routes: Record<string, Reply> = { ...QUIET_EDITIONS, ...served };
  mockGet.mockImplementation((url: string) => {
    const reply = Object.hasOwn(routes, url) ? routes[url] : { response: { status: 404 } };
    return typeof reply === 'string' ? Promise.resolve({ data: reply, status: 200 }) : Promise.reject(reply);
  });
}

/** An index that lists these documents, newest first, each served from the publisher's own folder. */
function serveDocs(feed: Feed, docs: Doc[], head = channelHead(feed), others: Record<string, Reply> = {}): void {
  const routes: Record<string, Reply> = {
    ...others,
    [indexUrl(feed)]: channel(head, docs.map((d, n) => item(feed, d.id, docUrl(feed, n))).join(''))
  };
  docs.forEach((d, n) => {
    routes[docUrl(feed, n)] = docXml(feed, d);
  });
  serve(routes);
}

/** Exactly these URLs were requested, in order, and beside them each other language index once. */
function expectRequested(feed: Feed, urls: string[]): void {
  const requested = mockGet.mock.calls.map(call => call[0] as string);
  const editions = editionIndexes(feed);
  expect(requested.filter(url => !editions.includes(url))).toEqual(urls);
  expect(requested.filter(url => editions.includes(url))).toEqual(editions);
}

/** The same reply for the index of every language edition. */
const everyIndex = (feed: Feed, reply: Reply): Record<string, Reply> =>
  Object.fromEntries([indexUrl(feed), ...editionIndexes(feed)].map(url => [url, reply]));

const getPublicAlerts = vi.fn(async () => ({ alerts: [], covered: true }));

type Caller = (feed: Feed, point: Point, detail?: Detail) => Promise<string>;

function deps(feed: Feed) {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ features: [] }))
    } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: { reverseCountry: vi.fn(async () => feed.code) } as unknown as NominatimService,
    google: { isKeyAvailable: vi.fn(() => true), getPublicAlerts } as unknown as GoogleWeatherService,
    cap: new NationalCapService({ now: () => feed.now, backoffJitter: () => 0.5 })
  };
}

const alertsText: Caller = async (feed, point, detail = 'full') => {
  const d = deps(feed);
  const out = await handleGetAlerts(
    { ...point, detail }, d.noaa, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
  return out.content[0].text;
};

const summaryText: Caller = async (feed, point, detail = 'full') => {
  const d = deps(feed);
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
    d.cap
  );
  return out.content[0].text;
};

const CALLERS: Array<[string, Caller]> = [
  ['get_alerts', alertsText],
  ['get_weather_summary', summaryText]
];

const count = (text: string, needle: string): number => text.split(needle).length - 1;

/** The description as an answer prints it: verbatim, inside its own fence. */
const fencedDescription = (feed: Feed): string => `\n**Description:**\n\`\`\`\n${feed.description}\n\`\`\`\n`;

const DESCRIPTION_SHOWN_CLOSING_LINE =
  '*Showing standard detail. Use detail="full" to list up to 25 warnings and to add any web link.*';
const DESCRIPTION_AT_FULL_CLOSING_LINE =
  '*Showing standard detail. Use detail="full" for complete warning descriptions.*';

/** The text without its coordinate lines (the summary prints two). */
function withoutLocation(text: string): string {
  return text.split('\n').filter(line => !line.startsWith('**Location:**')).join('\n');
}

const COUNTRY_LEVEL_LINE =
  '**Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*';

/** Why no answer for the Solomon Islands is an all-clear: the service leaves warnings out of its feed. */
const SB_REASON =
  'The Solomon Islands Meteorological Service does not put every warning into this feed, so a warning can be missing here (its own site: https://met.gov.sb/).';
const SB_NOTE = `⚠️ *${SB_REASON} This is not a complete list.*`;

const notLoaded = (feed: Feed): string =>
  `1 alert in the ${feed.publisher} feed could not be loaded and is not shown — this is not an all-clear for those alerts.`;

const TC_REASON =
  "TCI Emergency Alerts has ended a warning in this feed two days before its own text did (October 2026), so a warning can be missing here (the government's site: https://www.gov.tc/).";

/** The answer for a feed with no warning in force: never an all-clear for these two. */
function expectQuiet(feed: Feed, text: string): void {
  const [reason, feeds] = feed.code === 'sb'
    ? [SB_REASON, 'public CAP feed']
    : [TC_REASON, 'public CAP feeds in English, Haitian Creole and Spanish'];
  expect(text).toContain(
    `\n\nℹ️ **No active warning found in ${feed.publisher}'s feed. This is not an all-clear.**\n\n` +
      `*Checked against ${feed.publisher}'s ${feeds}. ${reason}*\n\n`
  );
  expect(count(text, reason)).toBe(1);
  expect(text).not.toContain('✅');
  expect(text).not.toContain('nationwide');
  expect(text).not.toContain(COUNTRY_LEVEL_LINE);
}

/** The failed-index answer: an error from get_alerts, the unavailable section in the summary. */
async function expectFailure(call: Caller, feed: Feed, sentence: string): Promise<void> {
  if (call === alertsText) {
    await expect(call(feed, feed.outside)).rejects.toThrow(sentence);
    return;
  }
  const text = await call(feed, feed.outside);
  expect(text).toContain('## alerts (unavailable)');
  expect(text).toContain(`Could not retrieve alerts data for this location: ${sentence}`);
  expect(text).not.toContain('✅');
}

const shapeSentence = (feed: Feed): string => `${feed.publisher} alert feed index has an unexpected shape`;

describe('Solomon Islands and Turks and Caicos national CAP feeds (the shipped map entries)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockGet.mockReset();
    getPublicAlerts.mockClear();
    for (const method of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, method).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    // Read before the restore, so that no reset can empty the record first.
    const googleCalls = getPublicAlerts.mock.calls.length;
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(googleCalls, 'Google must never be asked for these countries').toBe(0);
  });

  describe('map shape', () => {
    it('sb carries these values and sets no other option', () => {
      expect(NATIONAL_CAP_FEEDS.sb).toStrictEqual({
        name: 'Solomon Islands',
        indexUrl: 'https://cap-sources.s3.amazonaws.com/sb-met-en/rss.xml',
        indexKind: 'rss',
        polygonSource: 'none',
        preferLanguage: 'en',
        publisher: 'Solomon Islands Meteorological Service',
        attribution: 'Solomon Islands Meteorological Service, via its public CAP feed (public domain)',
        allowedHosts: ['cap-sources.s3.amazonaws.com'],
        allowedPathPrefixes: ['/sb-met-en/'],
        strictIndexShape: true,
        checkQuietLinkPath: true,
        discloseImpossibleExpiry: true,
        withholdAllClear: SB_REASON,
        scopeEmptyAnswerToFeed: true
      });
    });

    it('tc carries these values and sets no other option', () => {
      expect(NATIONAL_CAP_FEEDS.tc).toStrictEqual({
        name: 'Turks and Caicos Islands',
        indexUrl: 'https://cap-sources.s3.amazonaws.com/tc-gov-en/rss.xml',
        indexKind: 'rss',
        polygonSource: 'none',
        preferLanguage: 'en',
        publisher: 'TCI Emergency Alerts service',
        attribution: 'TCI Emergency Alerts (Turks and Caicos Islands), via its public CAP feed (public domain)',
        allowedHosts: ['cap-sources.s3.amazonaws.com'],
        allowedPathPrefixes: ['/tc-gov-en/'],
        languageName: 'English',
        languageFeeds: [
          {
            language: 'ht',
            languageName: 'Haitian Creole',
            indexUrl: 'https://cap-sources.s3.amazonaws.com/tc-gov-ht/rss.xml',
            allowedPathPrefixes: ['/tc-gov-ht/']
          },
          {
            language: 'es',
            languageName: 'Spanish',
            indexUrl: 'https://cap-sources.s3.amazonaws.com/tc-gov-es/rss.xml',
            allowedPathPrefixes: ['/tc-gov-es/']
          }
        ],
        matchTranslations: true,
        strictIndexShape: true,
        checkQuietLinkPath: true,
        omitSenderName: true,
        descriptionAtStandard: true,
        withholdAllClear: TC_REASON,
        scopeEmptyAnswerToFeed: true
      });
    });

    it('only ph, dz and the fifteen later feeds of the shared bucket also read no geometry, and each other setting of these feeds is on only for the codes named here', () => {
      const laterInBucket = ['bw', 'bz', 'mg', 'ng', 'cr', 'ec', 'pa', 'py', 'ly', 'qa', 'bh', 'tz', 'cm', 'eg', 'do'];
      for (const [code, feed] of Object.entries(NATIONAL_CAP_FEEDS)) {
        expect(feed.omitSenderName, code).toBe(['tc', 'bh'].includes(code) ? true : undefined);
        expect(feed.matchTranslations, code).toBe(['tc', 'bh'].includes(code) ? true : undefined);
        if (!['tc', 'qa', 'bh', 'tz', 'cm', 'eg'].includes(code)) expect([feed.languageFeeds, feed.languageName], code).toEqual([undefined, undefined]);
        if (laterInBucket.includes(code)) continue;
        // The area text of Turks and Caicos names the whole territory, and the description names the part.
        expect(feed.descriptionAtStandard, code).toBe(code === 'tc' ? true : undefined);
        // Thailand and the Solomon Islands have sent new warnings that expired before they were sent. Algeria has not, and has the setting all the same.
        expect(feed.discloseImpossibleExpiry, code).toBe(['sb', 'th', 'dz'].includes(code) ? true : undefined);
        if (code === 'sb' || code === 'tc') continue;
        if (code !== 'ph' && code !== 'dz') expect(feed.polygonSource, code).not.toBe('none');
        expect(feed.checkQuietLinkPath, code).toBeUndefined();
      }
    });
  });

  describe.each(CALLERS)('the description at each detail level, through %s', (_name, call) => {
    it('tc prints it once at standard, with the closing line that does not point to "full" for it', async () => {
      vi.setSystemTime(TC.now);
      serveDocs(TC, [TC.active]);
      const text = await call(TC, TC.outside, 'standard');

      expect(count(text, fencedDescription(TC))).toBe(1);
      expect(count(text, '**Description:**')).toBe(1);
      expect(count(text, DESCRIPTION_SHOWN_CLOSING_LINE)).toBe(1);
      expect(text).not.toContain(DESCRIPTION_AT_FULL_CLOSING_LINE);
      expect(text).not.toContain('**Sender:**');
    });

    it('tc prints it once at full, and not at summary', async () => {
      vi.setSystemTime(TC.now);
      serveDocs(TC, [TC.active]);
      const full = await call(TC, TC.outside, 'full');
      expect(count(full, fencedDescription(TC))).toBe(1);
      expect(count(full, '**Description:**')).toBe(1);

      const summary = await call(TC, TC.outside, 'summary');
      expect(summary).toContain(`**Country-level (no usable geometry):** ${TC.severity}: 1`);
      expect(summary).not.toContain('**Description:**');
      expect(summary).not.toContain(TC.description);
    });

    it('control: sb at standard has no description and keeps the other closing line', async () => {
      vi.setSystemTime(SB.now);
      serveDocs(SB, [SB.active]);
      const text = await call(SB, SB.outside, 'standard');

      expect(text).toContain(`**Headline:** ${SB.headline}`);
      expect(text).not.toContain('**Description:**');
      expect(text).not.toContain(SB.description);
      expect(count(text, DESCRIPTION_AT_FULL_CLOSING_LINE)).toBe(1);
      expect(text).not.toContain(DESCRIPTION_SHOWN_CLOSING_LINE);
    });
  });

  it.each(CALLERS)('tc: a warning in force stands under the note that the list is not complete, through %s', async (_name, call) => {
    vi.setSystemTime(TC.now);
    serveDocs(TC, [TC.active]);
    for (const detail of ['summary', 'standard', 'full'] as const) {
      const text = await call(TC, TC.outside, detail);
      expect(count(text, `\n\n⚠️ *${TC_REASON} This is not a complete list.*\n\n`)).toBe(1);
      expect(text).toContain(detail === 'summary' ? `${TC.severity}: 1` : `**${TC.event}**`);
      expect(text).not.toContain('✅');
    }
  });

  describe.each(CALLERS)('sb leaves warnings out of its feed, so no answer is whole, through %s', (_name, call) => {
    const header = `\n**Location:** ${SB.outside.latitude.toFixed(4)}, ${SB.outside.longitude.toFixed(4)}\n\n${SB_NOTE}\n\n`;
    const details: Detail[] = ['summary', 'standard', 'full'];

    beforeEach(() => {
      vi.setSystemTime(SB.now);
    });

    it.each(details)('with every warning expired: no all-clear, the reason once, at %s', async detail => {
      serveDocs(SB, [{ ...SB.active, expires: SB.expired }]);
      expectQuiet(SB, await call(SB, SB.outside, detail));
    });

    it.each(details)('a warning in force stays, and the note says that the list is not complete, at %s', async detail => {
      serveDocs(SB, [SB.active]);
      const text = await call(SB, SB.outside, detail);
      expect(text).toContain(header);
      expect(count(text, SB_REASON)).toBe(1);
      expect(text).not.toContain('✅');
      expect(text).toContain(
        detail === 'summary' ? `**Country-level (no usable geometry):** ${SB.severity}: 1` : `**Headline:** ${SB.headline}`
      );
    });

    it.each(details)('beside an expired warning, a document that could not be read, at %s', async detail => {
      serve({
        [indexUrl(SB)]: channel(
          channelHead(SB),
          item(SB, SB.active.id, docUrl(SB, 0)) + item(SB, SB.earlier.id, docUrl(SB, 1))
        ),
        [docUrl(SB, 0)]: docXml(SB, { ...SB.active, expires: SB.expired })
      });
      const text = await call(SB, SB.outside, detail);
      expect(text).toContain(header);
      expect(text).toContain(notLoaded(SB));
      expect(text).toContain(
        "ℹ️ **No alert in force among those of Solomon Islands Meteorological Service's feed that could be read.**"
      );
      expect(text).not.toContain('✅');
      expect(text).not.toContain('nationwide');
    });

    it('a list cut at its limit: what was read is not called nationwide', async () => {
      const docs = Array.from({ length: 201 }, (_, n) => ({ ...SB.active, id: `${SB.active.id}.${n}`, expires: SB.expired }));
      serveDocs(SB, docs);
      const text = await call(SB, SB.outside);
      expect(text).toContain(header);
      expect(text).toContain('no active warnings among the first 200 alerts; the rest of the feed was not checked.');
      expect(text).not.toContain('✅');
      expect(text).not.toContain('nationwide');
    });
  });

  describe.each(FEEDS)('%s', (_code, feed) => {
    beforeEach(() => {
      vi.setSystemTime(feed.now);
    });

    it('the three sample points really are inside, outside and on a vertex of the drawn area', () => {
      const ring = feed.ring.split(' ').map(pair => pair.split(',').map(Number) as [number, number]);
      const inRing = (p: Point): boolean => pointInAnyRingAcrossAntimeridian(p.latitude, p.longitude, [ring]);
      expect(inRing(feed.inside)).toBe(true);
      expect(inRing(feed.outside)).toBe(false);
      expect(ring).toContainEqual([feed.vertex.latitude, feed.vertex.longitude]);
    });

    describe.each(CALLERS)('through %s', (_name, call) => {
      it('lists an active warning at country level, the same inside, outside and on the edge of its area', async () => {
        serveDocs(feed, [feed.active]);
        const outside = await call(feed, feed.outside);

        expect(outside).toContain(`Weather Alerts — ${feed.country}`);
        expect(outside).toContain(COUNTRY_LEVEL_LINE);
        expect(outside).toContain(`**${feed.event}**`);
        expect(outside).toContain(`**Headline:** ${feed.headline}`);
        expect(outside).toContain(`**Area:** ${feed.areaDesc}`);
        expect(outside).toContain(feed.description);
        expect(count(outside, feed.attribution)).toBe(1);
        expect(outside).not.toContain('matched to your location');
        expect(outside).not.toContain('could not be loaded or parsed');
        expect(outside).not.toContain('✅');

        expect(withoutLocation(await call(feed, feed.inside))).toBe(withoutLocation(outside));
        expect(withoutLocation(await call(feed, feed.vertex))).toBe(withoutLocation(outside));
      });

      const target: Doc = { ...feed.earlier, expires: feed.active.expires, headline: 'Earlier message' };

      it.each<[string, Doc[]]>([
        [
          'a Cancel and its target',
          [{ ...feed.active, msgType: 'Cancel', references: tripleOf(target) }, target]
        ],
        [
          'an AllClear update and its target',
          [{ ...feed.active, msgType: 'Update', responseType: 'AllClear', references: tripleOf(target) }, target]
        ],
        ['an expired warning', [{ ...feed.active, expires: feed.expired }]]
      ])('does not show %s, and reads the rest as quiet', async (_label, docs) => {
        serveDocs(feed, docs);
        const text = await call(feed, feed.inside);

        expectQuiet(feed, text);
        expect(text).not.toContain('could not be loaded');
        // Every document was read, so the answer comes from the lifecycle rules.
        expectRequested(feed, [indexUrl(feed), ...docs.map((_, n) => docUrl(feed, n))]);
      });

      it('shows the new half of an Update pair and not the old one', async () => {
        serveDocs(feed, [
          { ...feed.active, msgType: 'Update', references: tripleOf(target), headline: 'Later message' },
          target
        ]);
        const text = await call(feed, feed.outside);

        expect(text).toContain('**Headline:** Later message');
        expect(text).not.toContain('Earlier message');
        expect(count(text, '**Headline:**')).toBe(1);
      });

      it('shows an Update whose original is not in the index', async () => {
        serveDocs(feed, [{ ...feed.active, msgType: 'Update', references: tripleOf(target) }]);
        const text = await call(feed, feed.outside);

        expect(text).toContain(COUNTRY_LEVEL_LINE);
        expect(text).toContain(`**Headline:** ${feed.headline}`);
        expect(text).not.toContain('✅');
      });

      it('shows a test message that was sent as a real one', async () => {
        serveDocs(feed, [{ ...feed.active, event: 'Test', headline: 'TEST...TEST...TEST' }]);
        const text = await call(feed, feed.outside);

        expect(text).toContain('**Test**');
        expect(text).toContain('**Headline:** TEST...TEST...TEST');
        expect(text).not.toContain('✅');
      });

      it('reads the live channel with no items as quiet, requesting only the index', async () => {
        serve({ [indexUrl(feed)]: channel(channelHead(feed)) });
        expectQuiet(feed, await call(feed, feed.outside));
        expectRequested(feed, [indexUrl(feed)]);
      });

      const siblingLink = `${BUCKET}/${feed.otherFolder}/rss.xml`;

      it.each<[string, Reply, string]>([
        [
          'an error element in the channel',
          channel(`${channelHead(feed)}    <error>Service unavailable</error>\n`),
          shapeSentence(feed)
        ],
        [
          // The image keeps its title, which must not stand in for the channel's own.
          'a channel with no items and no title',
          channel(channelHead(feed).replace(channelTitle(feed), '    <link>')),
          shapeSentence(feed)
        ],
        [
          "a channel with no items whose link names the other publisher's folder",
          channel(channelHead(feed, siblingLink)),
          shapeSentence(feed)
        ],
        [
          'an HTML page',
          '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking</body></html>',
          shapeSentence(feed)
        ],
        [
          'a bucket error body at 200',
          '<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>',
          shapeSentence(feed)
        ],
        ['a 403', { response: { status: 403 } }, `${feed.publisher} alert feed returned status 403`],
        [
          'a timeout',
          { code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' },
          `${feed.publisher} alert feed request timed out`
        ]
      ])('never gives an all-clear for %s', async (_label, reply, sentence) => {
        serve(everyIndex(feed, reply));
        await expectFailure(call, feed, sentence);
        expectRequested(feed, [indexUrl(feed)]);
      });

      it("never gives an all-clear when the only warning has expired and the channel link names the other publisher's folder", async () => {
        serveDocs(feed, [{ ...feed.active, expires: feed.expired }], channelHead(feed, siblingLink), everyIndex(feed, channel(channelHead(feed, siblingLink))));
        await expectFailure(call, feed, shapeSentence(feed));
        expectRequested(feed, [indexUrl(feed), docUrl(feed, 0)]);
      });

      it('counts a document that does not parse, and gives no all-clear', async () => {
        serve({
          [indexUrl(feed)]: channel(channelHead(feed), item(feed, feed.active.id, docUrl(feed, 0))),
          [docUrl(feed, 0)]: docXml(feed, feed.active).replace('</cap:info>', '')
        });
        const text = await call(feed, feed.outside);

        expect(text).toContain(notLoaded(feed));
        expect(text).toContain(`The ${feed.publisher} alert list could not be loaded for your location.`);
        expect(text).not.toContain('✅');
      });

      it.each([
        ["the other publisher's folder", `${BUCKET}/${feed.otherFolder}/x.xml`],
        [
          "the other publisher's folder through encoded dot segments",
          `${BUCKET}/${feed.folder}/%2e%2e/${feed.otherFolder}/x.xml`
        ]
      ])('never requests a link to %s, counts it and discloses it', async (_label, link) => {
        // The link would answer with a warning in force, so a fetch would show in the text as well.
        serve({
          [indexUrl(feed)]: channel(channelHead(feed), item(feed, feed.active.id, link)),
          [link]: docXml(feed, feed.active)
        });
        const text = await call(feed, feed.outside);

        expectRequested(feed, [indexUrl(feed)]);
        expect(text).toContain(notLoaded(feed));
        expect(text).not.toContain(`**${feed.event}**`);
        expect(text).not.toContain('✅');
      });

      // Synthetic: neither feed was seen to send an escaped slash.
      const escapedLink = `${BUCKET}/${feed.folder}/..%2f${feed.otherFolder}/doc-9.xml`;

      it('shows the good warning beside a link with an escaped slash, which it counts and never requests', async () => {
        // Two messages with two GUIDs: a second link under one GUID is dropped before the link check.
        serve({
          [indexUrl(feed)]: channel(
            channelHead(feed),
            item(feed, feed.active.id, docUrl(feed, 0)) + item(feed, target.id, escapedLink)
          ),
          [docUrl(feed, 0)]: docXml(feed, feed.active),
          [escapedLink]: docXml(feed, target)
        });
        const text = await call(feed, feed.outside);

        expectRequested(feed, [indexUrl(feed), docUrl(feed, 0)]);
        expect(text).toContain(`**Headline:** ${feed.headline}`);
        expect(text).not.toContain('Earlier message');
        expect(text).toContain(notLoaded(feed));
        expect(text).not.toContain('✅');
      });

      it('gives no all-clear when the only link has an escaped slash', async () => {
        // The link would answer with an expired warning, so a fetch would read as quiet.
        serve({
          [indexUrl(feed)]: channel(channelHead(feed), item(feed, feed.active.id, escapedLink)),
          [escapedLink]: docXml(feed, { ...feed.active, expires: feed.expired })
        });
        const text = await call(feed, feed.outside);

        expectRequested(feed, [indexUrl(feed)]);
        expect(text).toContain(notLoaded(feed));
        expect(text).not.toContain('✅');
      });

      describe.each<Detail>(['summary', 'standard', 'full'])('at detail %s', detail => {
        const loadedMarker =
          detail === 'summary'
            ? `**Country-level (no usable geometry):** ${feed.severity}: 1`
            : `**Headline:** ${feed.headline}`;

        it.each<[string, Reply, string]>([
          ['loaded', docXml(feed, feed.active), loadedMarker],
          ['unparseable', docXml(feed, feed.active).replace('</cap:info>', ''), notLoaded(feed)],
          ['refused', { response: { status: 403 } }, notLoaded(feed)]
        ])('puts no person in the text or in a log, with the document %s', async (_label, reply, marker) => {
          serve({
            [indexUrl(feed)]: channel(channelHead(feed), item(feed, feed.active.id, docUrl(feed, 0))),
            [docUrl(feed, 0)]: reply
          });
          const text = await call(feed, feed.outside, detail);
          const logged = inspect(
            (['debug', 'info', 'warn', 'error'] as const).map(method => vi.mocked(logger[method]).mock.calls),
            { depth: null, maxStringLength: null, maxArrayLength: null }
          );

          expect(text).toContain(marker);
          for (const placeholder of [SENDER, PERSON]) {
            expect(text).not.toContain(placeholder);
            expect(logged).not.toContain(placeholder);
          }
          // An office name is kept: only a feed that names an individual leaves the line out. The
          // counts at `summary` never print it.
          const showsOffice = feed.code === 'sb' && marker === loadedMarker && detail !== 'summary';
          expect(count(text, '**Sender:** Solomon Islands Met Service')).toBe(showsOffice ? 1 : 0);
          expect(count(text, '**Sender:**')).toBe(showsOffice ? 1 : 0);
        });
      });
    });
  });
});
