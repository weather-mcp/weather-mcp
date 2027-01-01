/**
 * The Botswana, Belize, Madagascar and Nigeria national CAP feeds, the shipped map entries, driven through
 * the real NationalCapService behind the axios seam, then through get_alerts and get_weather_summary.
 * `reverseCountry` is stubbed to the codes that Nominatim was measured to return, and the Google fake is
 * built with a key: none of the four may ever reach it, which every row checks.
 *
 * The fixtures are trimmed by hand from live bodies: the `cap:` prefix, the `xml-stylesheet` lines, the two
 * `<atom:link>` elements ahead of the text `<link>`, the `<image>` block, `eventCode`, the offset stamps and
 * the drawn areas (every vertex) are the live ones. The long texts are shortened. `sender`, `contact` and
 * the index `<author>` are placeholders. The index `<description>` is the headline here, so that a place
 * named in a warning's description occurs nowhere else in the fixture.
 *
 * Each clock sits inside the validity of that feed's active warning (G67), and Nigeria's early-expiry
 * message has its own clock.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { inspect } from 'node:util';

// CacheConfig reads this at import.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-bw-bz-mg-ng-test';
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
const CONTACT = 'placeholder contact';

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
  onset?: string;
  status?: string;
  msgType?: string;
  references?: string;
  headline?: string;
}

interface Feed {
  code: string;
  now: Date;
  /** This publisher's folder in the shared bucket. */
  folder: string;
  channelTitle: string;
  senderName: string;
  country: string;
  publisher: string;
  attribution: string;
  event: string;
  headline: string;
  urgency: string;
  certainty: string;
  responseType: string;
  eventCode: string;
  onset: string;
  description: string;
  /** Words of `description` that occur nowhere else in the fixture. */
  place: string;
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
}

const BW: Feed = {
  code: 'bw',
  now: new Date('2026-12-11T08:00:00Z'),
  folder: 'bw-met-en',
  channelTitle: 'Latest alerts from Department of Meteorological Services',
  senderName: 'Department Of Meteorological Services',
  country: 'Botswana',
  publisher: 'Botswana Department of Meteorological Services',
  attribution: 'Botswana Department of Meteorological Services, via its public CAP feed (public domain)',
  event: 'heat',
  headline: 'Extreme Temperatures Alert',
  urgency: 'Expected',
  certainty: 'Observed',
  responseType: 'Prepare',
  eventCode: 'OET-098',
  onset: '2026-12-10T15:00:00+02:00',
  description:
    'The Department of Meteorological Services wishes to warn members of the public of a significant increase in ' +
    'temperatures over Kgalagadi and Northern Central districts.\n' +
    'Very hot temperatures ranging from 36°C to 38°C are expected over those areas.',
  place: 'Kgalagadi',
  instruction: 'Drink plenty of water and other suitable fluids regularly to remain hydrated.',
  web: '',
  areaDesc: 'Most Districts.',
  ring:
    '-19.0413,24.9023 -20.2278,24.8657 -20.3103,23.9282 -20.9888,23.8916 -23.2279,25.2832 ' +
    '-23.2952,23.0127 -23.2817,19.9951 -24.8266,19.9841 -25.1055,20.4236 -25.4631,20.5664 ' +
    '-26.0864,20.907 -26.4411,20.6543 -26.6671,20.6104 -26.8829,20.6873 -26.8731,21.6431 ' +
    '-26.618,22.0276 -26.1061,22.6208 -25.2745,22.9944 -23.3086,23.0420 -23.2144,25.2393 ' +
    '-22.9314,25.4736 -21.0503,27.3999 -20.2072,27.2168 -20.0009,26.7334 -19.7460,26.3013 ' +
    '-18.9305,25.8398 -19.0413,24.9023',
  active: {
    id: 'urn:oid:2.49.0.1.72.0.2026.12.10.12.4.42',
    sent: '2026-12-10T14:04:42+02:00',
    expires: '2026-12-12T14:00:00+02:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.72.0.2026.12.10.11.34.28', sent: '2026-12-10T13:34:28+02:00' },
  expired: '2026-12-11T06:00:00+02:00',
  // Tsabong, the capital of Kgalagadi District.
  inside: { latitude: -26.02, longitude: 22.4 },
  // Gaborone, the capital: the area text says "Most Districts." and the drawing leaves it out.
  outside: { latitude: -24.6541, longitude: 25.9087 }
};

const BZ: Feed = {
  code: 'bz',
  now: new Date('2026-05-30T14:00:00Z'),
  folder: 'bz-nms-en',
  channelTitle: 'Latest alerts from National Meteorological Service of Belize',
  senderName: 'NMS Belize',
  country: 'Belize',
  publisher: 'National Meteorological Service of Belize',
  attribution: 'National Meteorological Service of Belize, via its public CAP feed (public domain)',
  // The live message has one text for both fields, so the render prints no headline line.
  event: 'EXCESSIVE RAINFALL WATCH',
  headline: 'EXCESSIVE RAINFALL WATCH',
  urgency: 'Expected',
  certainty: 'Likely',
  responseType: 'Monitor',
  eventCode: 'OET-159',
  onset: '2026-05-30T06:40:00-06:00',
  description: 'Heavy rainfall will likely continue over the northern Belize and Corozal districts this morning.',
  place: 'Corozal',
  instruction: 'Residents should monitor the weather situation and contact the Hydrology Unit or NEMO.',
  web: '',
  areaDesc: 'Northern areas',
  ring:
    '18.52823,-88.47565 18.20500,-88.64502 18.00311,-88.63037 17.75915,-88.50586 17.65449,-88.33008 ' +
    '17.70334,-88.23944 17.70421,-88.19366 17.75217,-88.18726 17.84458,-87.99133 18.00660,-87.88696 ' +
    '18.38233,-87.75879 18.47961,-88.09662 18.52823,-88.33832 18.52823,-88.47565',
  active: {
    id: 'urn:oid:2.49.0.1.84.0.2026.5.30.12.42.44',
    sent: '2026-05-30T06:42:44-06:00',
    expires: '2026-05-30T11:00:00-06:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.84.0.2026.5.30.12.32.44', sent: '2026-05-30T06:32:44-06:00' },
  expired: '2026-05-30T07:30:00-06:00',
  // Corozal Town.
  inside: { latitude: 18.3937, longitude: -88.3885 },
  // Belize City, in the Belize District that the warning names. The drawing leaves it out.
  outside: { latitude: 17.4995, longitude: -88.1976 }
};

const MG: Feed = {
  code: 'mg',
  now: new Date('2026-12-16T10:00:00Z'),
  folder: 'mg-meteo-en',
  channelTitle: 'Latest alerts from Météo Madagascar',
  senderName: 'Météo Madagascar',
  country: 'Madagascar',
  publisher: 'Météo Madagascar',
  attribution: 'Météo Madagascar, via its public CAP feed (public domain)',
  event: 'Heavy Rainfall',
  headline: 'Heavy Rainfall',
  urgency: 'Immediate',
  certainty: 'Observed',
  responseType: 'Prepare',
  eventCode: 'OET-159',
  onset: '2026-12-16T12:00:00+03:00',
  // The live message: the description and the drawing say the south, and the area text says the north.
  description:
    'Heavy rainfall is expected over the extreme southern part of the island, with accumulated rainfall amounts ' +
    'estimated at 50 to 60 mm over a 24-hour period.\n' +
    'These rainfall conditions may lead to waterlogging and flash floods.',
  place: 'extreme southern part',
  instruction: 'Road users are urged to exercise caution and avoid crossing flooded roads and waterways.',
  web: 'http://www.meteomadagascar.mg/vigilance',
  areaDesc: 'Northern part of the island',
  ring:
    '-25.3540,44.9176 -25.3986,44.9451 -25.4631,45.0110 -25.5127,45.0659 -25.5870,45.1044 ' +
    '-25.5821,45.3516 -25.5672,45.5988 -25.4631,45.7635 -25.3887,45.8844 -25.3093,45.9998 ' +
    '-25.2348,46.2360 -25.1751,46.3843 -25.1254,46.4832 -24.9263,46.5381 -24.7668,46.5051 ' +
    '-24.5571,46.5161 -24.4371,46.4832 -24.2620,46.2689 -24.2219,46.0712 -24.2269,45.9064 ' +
    '-24.3071,45.7800 -24.4572,45.6152 -24.5671,45.4449 -24.7219,45.2802 -24.8316,45.1648 ' +
    '-24.9761,45.0934 -25.1154,45.0604 -25.2944,44.9835 -25.3540,44.9176',
  active: {
    id: 'urn:oid:2.49.0.1.450.0.2026.12.15.13.34.57',
    sent: '2026-12-15T16:34:57+03:00',
    expires: '2026-12-17T06:00:00+03:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.450.0.2026.12.15.13.32.6', sent: '2026-12-15T16:32:06+03:00' },
  expired: '2026-12-16T09:00:00+03:00',
  // Ambovombe, in the far south.
  inside: { latitude: -25.17, longitude: 46.08 },
  // Antsiranana, in the far north, which is where the area text points.
  outside: { latitude: -12.28, longitude: 49.29 }
};

const NG: Feed = {
  code: 'ng',
  now: new Date('2026-12-16T20:00:00Z'),
  folder: 'ng-nimet-en',
  channelTitle: 'Latest alerts from Nigerian Meteorological Agency',
  senderName: 'NiMet, Nigeria',
  country: 'Nigeria',
  publisher: 'NiMet',
  attribution: 'NiMet (Nigerian Meteorological Agency), via its public CAP feed (public domain)',
  event: 'THICK DUST HAZE',
  headline: 'THICK DUST HAZE OVER PARTS OF NIGERIA',
  urgency: 'Expected',
  certainty: 'Observed',
  responseType: 'Prepare',
  eventCode: 'OET-066',
  onset: '2026-12-16T11:15:00+01:00',
  description:
    'Thick Dust Haze with horizontal visibility of less than or equal to 1000m is expected to affect parts of ' +
    'Sokoto, Yobe, Bauchi, Jigawa, Gombe, Adamawa, Kano, Kaduna, Katsina and Borno states.',
  place: 'Adamawa',
  instruction: 'People with Asthmatic health condition and other respiratory issues should be cautious.',
  web: 'http://www.nimet.gov.ng',
  areaDesc: 'Some states in Nigeria will be affected.',
  ring:
    '12.7240,4.2355 11.8981,4.1204 11.4062,4.8403 10.5310,5.2107 10.4816,7.1191 10.7285,9.3290 ' +
    '10.1193,12.6772 10.8107,13.9662 11.6809,15.1549 13.6409,15.0712 13.1034,12.5265 13.9620,9.8103 ' +
    '13.7507,6.9141 13.7507,4.6373 12.7240,4.2355',
  active: {
    id: 'urn:oid:2.49.0.1.566.0.2026.12.16.13.50.28',
    sent: '2026-12-16T14:50:28+01:00',
    expires: '2026-12-17T09:00:00+01:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.566.0.2026.12.16.13.40.28', sent: '2026-12-16T14:40:28+01:00' },
  expired: '2026-12-16T18:00:00+01:00',
  // Kano.
  inside: { latitude: 12.0022, longitude: 8.592 },
  // Yola, the capital of Adamawa State: the warning names Adamawa and its drawn area leaves Yola out.
  outside: { latitude: 9.2035, longitude: 12.4954 }
};

const FEEDS: Array<[string, Feed]> = [
  ['bw', BW],
  ['bz', BZ],
  ['mg', MG],
  ['ng', NG]
];

/**
 * The live Nigerian message of 2026-06-25: sent in the afternoon with the onset and the expiry of the
 * warning of the evening before.
 */
const EARLY_EXPIRY: Doc = {
  id: 'urn:oid:2.49.0.1.566.0.2026.6.25.16.5.53',
  sent: '2026-06-25T17:05:53+01:00',
  onset: '2026-06-24T20:10:00+01:00',
  expires: '2026-06-25T06:00:00+01:00',
  headline: 'THUNDERSTORMS OVER PARTS OF NIGERIA'
};
/** 54 minutes, and 24 h 1 min 7 s, after that message was sent. */
const EARLY_INSIDE_LIMIT = new Date('2026-06-25T17:00:00Z');
const EARLY_AFTER_LIMIT = new Date('2026-06-26T16:07:00Z');

/** A sibling publisher in the same bucket. */
const OTHER_FOLDER = 'sb-met-en';

function docXml(feed: Feed, d: Doc): string {
  const references = d.references === undefined ? '' : `  <cap:references>${d.references}</cap:references>\n`;
  const web = feed.web === '' ? '' : `    <cap:web>${feed.web}</cap:web>\n`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<?xml-stylesheet type="text/xsl" href="${BUCKET}/${feed.folder}/alert-style.xsl" ?>\n` +
    '<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">\n' +
    `  <cap:identifier>${d.id}</cap:identifier>\n  <cap:sender>${SENDER}</cap:sender>\n` +
    `  <cap:sent>${d.sent}</cap:sent>\n  <cap:status>${d.status ?? 'Actual'}</cap:status>\n` +
    `  <cap:msgType>${d.msgType ?? 'Alert'}</cap:msgType>\n  <cap:scope>Public</cap:scope>\n${references}` +
    `  <cap:info>\n    <cap:language>en</cap:language>\n    <cap:category>Met</cap:category>\n` +
    `    <cap:event>${feed.event}</cap:event>\n    <cap:responseType>${feed.responseType}</cap:responseType>\n` +
    `    <cap:urgency>${feed.urgency}</cap:urgency>\n    <cap:severity>Moderate</cap:severity>\n` +
    `    <cap:certainty>${feed.certainty}</cap:certainty>\n    <cap:eventCode>\n` +
    `      <cap:valueName>OET:v1.2</cap:valueName>\n      <cap:value>${feed.eventCode}</cap:value>\n    </cap:eventCode>\n` +
    `    <cap:onset>${d.onset ?? feed.onset}</cap:onset>\n    <cap:expires>${d.expires}</cap:expires>\n` +
    `    <cap:senderName>${feed.senderName}</cap:senderName>\n` +
    `    <cap:headline>${d.headline ?? feed.headline}</cap:headline>\n` +
    `    <cap:description>${feed.description}</cap:description>\n` +
    `    <cap:instruction>${feed.instruction}</cap:instruction>\n${web}` +
    `    <cap:contact>${CONTACT}</cap:contact>\n    <cap:area>\n` +
    `      <cap:areaDesc>${feed.areaDesc}</cap:areaDesc>\n      <cap:polygon>${feed.ring}</cap:polygon>\n` +
    '    </cap:area>\n  </cap:info>\n</cap:alert>\n'
  );
}

/** The reference that names one message: its full `sender,identifier,sent` triple. */
function tripleOf(d: { id: string; sent: string }): string {
  return `${SENDER},${d.id},${d.sent}`;
}

const indexUrl = (feed: Feed): string => `${BUCKET}/${feed.folder}/rss.xml`;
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
    '    <copyright>public domain</copyright>\n    <pubDate>Wed, 16 Dec 2026 13:50:35 +0000</pubDate>\n' +
    '    <lastBuildDate>Wed, 16 Dec 2026 13:50:35 +0000</lastBuildDate>\n' +
    '    <docs>http://blogs.law.harvard.edu/tech/rss</docs>\n    <image>\n' +
    `      <title>${feed.channelTitle}</title>\n` +
    `      <url>https://alert-hub.s3.amazonaws.com/images/${feed.folder}.png</url>\n` +
    `      <link>${indexUrl(feed)}</link>\n    </image>\n`
  );
}

function item(feed: Feed, guid: string, link: string): string {
  return (
    `    <item>\n      <title>${feed.headline}</title>\n      <link>${link}</link>\n` +
    `      <description>${feed.headline}</description>\n` +
    `      <author>${SENDER} (${feed.senderName})</author>\n      <category>Met</category>\n` +
    `      <guid>${guid}</guid>\n      <pubDate>Wed, 16 Dec 2026 13:50:28 +0000</pubDate>\n    </item>\n`
  );
}

const channel = (head: string, items = ''): string => `${head}${items}  </channel>\n</rss>\n`;
const docUrl = (feed: Feed, n: number): string => `${BUCKET}/${feed.folder}/doc-${n}.xml`;

type Reply = string | { response: { status: number } } | { code: string; message: string };

/** Serve exact URLs. A string is a 200 body; an object is an axios-style rejection; no route is a 404. */
function serve(routes: Record<string, Reply>): void {
  mockGet.mockImplementation((url: string) => {
    const reply = Object.hasOwn(routes, url) ? routes[url] : { response: { status: 404 } };
    return typeof reply === 'string' ? Promise.resolve({ data: reply, status: 200 }) : Promise.reject(reply);
  });
}

/** An index that lists these documents, newest first, each served from the publisher's own folder. */
function serveDocs(feed: Feed, docs: Doc[], head = channelHead(feed)): void {
  const routes: Record<string, Reply> = {
    [indexUrl(feed)]: channel(head, docs.map((d, n) => item(feed, d.id, docUrl(feed, n))).join(''))
  };
  docs.forEach((d, n) => {
    routes[docUrl(feed, n)] = docXml(feed, d);
  });
  serve(routes);
}

const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);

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

const CLOSING_LINE =
  '*Showing standard detail. Use detail="full" to list up to 25 warnings and to add any web link.*';
const OTHER_FEEDS_CLOSING_LINE = '*Showing standard detail. Use detail="full" for complete warning descriptions.*';

/** The text without its coordinate lines (the summary prints two). */
function withoutLocation(text: string): string {
  return text.split('\n').filter(line => !line.startsWith('**Location:**')).join('\n');
}

const COUNTRY_LEVEL_LINE =
  '**Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*';

const notLoaded = (feed: Feed): string =>
  `1 alert in the ${feed.publisher} feed could not be loaded and is not shown — this is not an all-clear for those alerts.`;

/** Why no answer of a feed is an all-clear: a warning of the service can be missing from it. */
const WITHHELD: Record<string, string> = {
  bz: 'The National Meteorological Service of Belize often renews a warning in this feed only after the earlier one has ended, so a warning can be missing here (its own site: https://nms.gov.bz/).',
  bw: 'The Botswana Department of Meteorological Services has left warnings out of this feed before (floods of February 2025), so a warning can be missing here (its own site: https://www.meteo.gov.bw).',
  mg: 'Météo Madagascar has a separate alert system for cyclones, and this feed held no message when cyclone Gezani struck in February 2026, so a warning can be missing here (its own page: https://www.meteomadagascar.mg/vigilance/).'
};

/** The answer for a feed with no warning in force: the all-clear, but for a feed in `WITHHELD`. */
function expectQuiet(feed: Feed, text: string): void {
  const reason = WITHHELD[feed.code];
  if (reason !== undefined) {
    expect(text).toContain(
      `\n\nℹ️ **No active warning found in ${feed.publisher}'s feed. This is not an all-clear.**\n\n` +
        `*Checked against ${feed.publisher}'s public CAP feed. ${reason}*\n\n`
    );
    expect(count(text, reason)).toBe(1);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('nationwide');
    expect(text).not.toContain(COUNTRY_LEVEL_LINE);
    return;
  }
  expect(text).toContain(`✅ **No active weather alerts for your location in ${feed.country}.**`);
  expect(text).toContain(`Checked against ${feed.publisher}'s public CAP feed — no active warnings nationwide.`);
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

describe('Botswana, Belize, Madagascar and Nigeria national CAP feeds (the shipped map entries)', () => {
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
    it.each<[string, string, string, string, string]>([
      [
        'bw',
        'Botswana',
        'bw-met-en',
        'Botswana Department of Meteorological Services',
        'Botswana Department of Meteorological Services, via its public CAP feed (public domain)'
      ],
      [
        'bz',
        'Belize',
        'bz-nms-en',
        'National Meteorological Service of Belize',
        'National Meteorological Service of Belize, via its public CAP feed (public domain)'
      ],
      [
        'mg',
        'Madagascar',
        'mg-meteo-en',
        'Météo Madagascar',
        'Météo Madagascar, via its public CAP feed (public domain)'
      ],
      [
        'ng',
        'Nigeria',
        'ng-nimet-en',
        'NiMet',
        'NiMet (Nigerian Meteorological Agency), via its public CAP feed (public domain)'
      ]
    ])('%s carries these values and sets no other option', (code, name, folder, publisher, attribution) => {
      expect(NATIONAL_CAP_FEEDS[code]).toStrictEqual({
        name,
        indexUrl: `https://cap-sources.s3.amazonaws.com/${folder}/rss.xml`,
        indexKind: 'rss',
        polygonSource: 'none',
        preferLanguage: 'en',
        publisher,
        attribution,
        allowedHosts: ['cap-sources.s3.amazonaws.com'],
        allowedPathPrefixes: [`/${folder}/`],
        strictIndexShape: true,
        checkQuietLinkPath: true,
        descriptionAtStandard: true,
        // Of these four, only Nigeria has sent warnings that expired before they were sent.
        ...(code === 'ng' ? { discloseImpossibleExpiry: true } : {}),
        ...(WITHHELD[code] === undefined ? {} : { withholdAllClear: WITHHELD[code], scopeEmptyAnswerToFeed: true })
      });
    });

    it('every feed has its own publisher name', () => {
      const publishers = Object.values(NATIONAL_CAP_FEEDS).map(feed => feed.publisher);
      expect(new Set(publishers).size).toBe(publishers.length);
    });
  });

  describe.each(FEEDS)('%s', (_code, feed) => {
    beforeEach(() => {
      vi.setSystemTime(feed.now);
    });

    it('the two sample points really are inside and outside the drawn area', () => {
      const ring = feed.ring.split(' ').map(pair => pair.split(',').map(Number) as [number, number]);
      const inRing = (p: Point): boolean => pointInAnyRingAcrossAntimeridian(p.latitude, p.longitude, [ring]);
      expect(inRing(feed.inside)).toBe(true);
      expect(inRing(feed.outside)).toBe(false);
    });

    it('the fixture names the place in the description of the document and nowhere else', () => {
      expect(count(docXml(feed, feed.active), feed.place)).toBe(1);
      expect(count(channel(channelHead(feed), item(feed, feed.active.id, docUrl(feed, 0))), feed.place)).toBe(0);
    });

    describe.each(CALLERS)('through %s', (_name, call) => {
      it('lists an active warning at country level, the same inside and outside its area', async () => {
        serveDocs(feed, [feed.active]);
        const outside = await call(feed, feed.outside);

        expect(outside).toContain(`Weather Alerts — ${feed.country}`);
        expect(outside).toContain(COUNTRY_LEVEL_LINE);
        expect(outside).toContain(`**${feed.event}**`);
        expect(outside).toContain(`**Area:** ${feed.areaDesc}`);
        expect(outside).toContain(`**Sender:** ${feed.senderName}`);
        expect(count(outside, feed.attribution)).toBe(1);
        expect(outside).not.toContain('matched to your location');
        expect(outside).not.toContain('could not be loaded');
        expect(outside).not.toContain('✅');

        expect(withoutLocation(await call(feed, feed.inside))).toBe(withoutLocation(outside));
      });

      const target: Doc = { ...feed.earlier, expires: feed.active.expires, headline: 'Earlier message' };

      it.each<[string, Doc[]]>([
        [
          'a Cancel and its target',
          [{ ...feed.active, msgType: 'Cancel', references: tripleOf(target) }, target]
        ],
        ['an expired warning', [{ ...feed.active, expires: feed.expired }]],
        ['an expired Test message', [{ ...feed.active, status: 'Test', expires: feed.expired }]]
      ])('does not show %s, and reads the rest as quiet', async (_label, docs) => {
        serveDocs(feed, docs);
        const text = await call(feed, feed.inside);

        expectQuiet(feed, text);
        expect(text).not.toContain('not listed as a warning');
        expect(text).not.toContain('could not be loaded');
        // Every document was read, so the answer comes from the lifecycle rules.
        expect(requested()).toEqual([indexUrl(feed), ...docs.map((_, n) => docUrl(feed, n))]);
      });

      it('a Test message alone is no warning: one line names it, and there is no all-clear', async () => {
        serveDocs(feed, [{ ...feed.active, status: 'Test' }]);
        const text = await call(feed, feed.inside);

        expect(text).toContain(`⚠️ *1 message in the ${feed.publisher} feed is marked as a test, so it is not listed as a warning`);
        expect(text).not.toContain('✅');
        expect(text).not.toContain(COUNTRY_LEVEL_LINE);
        expect(text).not.toContain('**Severity:**');
      });

      it('shows the new half of an Update pair and not the old one', async () => {
        serveDocs(feed, [
          { ...feed.active, msgType: 'Update', references: tripleOf(target), headline: 'Later message' },
          target
        ]);
        const text = await call(feed, feed.outside);

        expect(text).toContain('**Headline:** Later message');
        expect(text).not.toContain('Earlier message');
        expect(count(text, '**Issued:**')).toBe(1);
      });

      it('reads the live channel with no items as quiet, requesting only the index', async () => {
        serve({ [indexUrl(feed)]: channel(channelHead(feed)) });
        expectQuiet(feed, await call(feed, feed.outside));
        expect(requested()).toEqual([indexUrl(feed)]);
      });

      it.each<[string, Reply, string]>([
        ['a 403', { response: { status: 403 } }, `${feed.publisher} alert feed returned status 403`],
        [
          'a timeout',
          { code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' },
          `${feed.publisher} alert feed request timed out`
        ],
        [
          'an HTML page',
          '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking</body></html>',
          shapeSentence(feed)
        ],
        [
          // The image and the `atom:link` elements keep theirs, which must not stand in for the channel's own.
          'a channel with no items and no link',
          channel(channelHead(feed).replace(`    <link>${indexUrl(feed)}</link>\n    <description>`, '    <description>')),
          shapeSentence(feed)
        ],
        [
          "a channel with no items whose link names another publisher's folder",
          channel(channelHead(feed, `${BUCKET}/${OTHER_FOLDER}/rss.xml`)),
          shapeSentence(feed)
        ]
      ])('never gives an all-clear for %s', async (_label, reply, sentence) => {
        serve({ [indexUrl(feed)]: reply });
        await expectFailure(call, feed, sentence);
        expect(requested()).toEqual([indexUrl(feed)]);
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
        ["another publisher's folder", `${BUCKET}/${OTHER_FOLDER}/x.xml`],
        [
          "another publisher's folder through encoded dot segments",
          `${BUCKET}/${feed.folder}/%2e%2e/${OTHER_FOLDER}/x.xml`
        ]
      ])('never requests a link to %s, counts it and discloses it', async (_label, link) => {
        // The link would answer with a warning in force, so a fetch would show in the text as well.
        serve({
          [indexUrl(feed)]: channel(channelHead(feed), item(feed, feed.active.id, link)),
          [link]: docXml(feed, feed.active)
        });
        const text = await call(feed, feed.outside);

        expect(requested()).toEqual([indexUrl(feed)]);
        expect(text).toContain(notLoaded(feed));
        expect(text).not.toContain(`**${feed.event}**`);
        expect(text).not.toContain('✅');
      });

      it('prints the description at standard as well as at full, and never at summary', async () => {
        serveDocs(feed, [feed.active]);

        const standard = await call(feed, feed.outside, 'standard');
        expect(count(standard, fencedDescription(feed))).toBe(1);
        expect(count(standard, feed.place)).toBe(1);
        expect(count(standard, CLOSING_LINE)).toBe(1);
        expect(standard).not.toContain('complete warning descriptions');
        // The closing line promises a web link at full, so none is printed here.
        expect(standard).not.toContain('**More info:**');

        const full = await call(feed, feed.outside, 'full');
        expect(count(full, fencedDescription(feed))).toBe(1);
        expect(count(full, feed.place)).toBe(1);
        expect(full).not.toContain('Showing standard detail');
        expect(count(full, '**More info:**')).toBe(feed.web === '' ? 0 : 1);

        const summary = await call(feed, feed.outside, 'summary');
        expect(summary).toContain('**Country-level (no usable geometry):** Moderate: 1');
        expect(summary).not.toContain(feed.place);
        expect(summary).not.toContain('**Description:**');
      });

      it('control: the same document through sb at standard has no description and keeps the old closing line', async () => {
        const asSb: Feed = {
          ...feed,
          code: 'sb',
          folder: 'sb-met-en',
          country: 'Solomon Islands',
          publisher: 'Solomon Islands Meteorological Service'
        };
        serveDocs(asSb, [feed.active]);
        const text = await call(asSb, feed.outside, 'standard');

        expect(text).toContain('Weather Alerts — Solomon Islands');
        expect(text).toContain(`**${feed.event}**`);
        expect(text).not.toContain('**Description:**');
        expect(text).not.toContain(feed.place);
        expect(count(text, OTHER_FEEDS_CLOSING_LINE)).toBe(1);
        expect(text).not.toContain(CLOSING_LINE);
      });

      describe.each<Detail>(['summary', 'standard', 'full'])('at detail %s', detail => {
        const loadedMarker =
          detail === 'summary' ? '**Country-level (no usable geometry):** Moderate: 1' : `**${feed.event}**`;

        it.each<[string, Reply, string]>([
          ['loaded', docXml(feed, feed.active), loadedMarker],
          ['unparseable', docXml(feed, feed.active).replace('</cap:info>', ''), notLoaded(feed)],
          ['refused', { response: { status: 403 } }, notLoaded(feed)]
        ])('puts no sender or contact in the text or in a log, with the document %s', async (_label, reply, marker) => {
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
          for (const placeholder of [SENDER, CONTACT]) {
            expect(text).not.toContain(placeholder);
            expect(logged).not.toContain(placeholder);
          }
        });
      });
    });
  });

  describe.each(FEEDS.filter(([, feed]) => WITHHELD[feed.code] !== undefined))('%s can lack a warning in its feed, so no answer is whole', (_code, feed) => {
    const reason = WITHHELD[feed.code];
    const header =
      `\n**Location:** ${feed.outside.latitude.toFixed(4)}, ${feed.outside.longitude.toFixed(4)}\n\n` +
      `⚠️ *${reason} This is not a complete list.*\n\n`;

    beforeEach(() => {
      vi.setSystemTime(feed.now);
    });

    describe.each(CALLERS)('through %s', (_name, call) => {
      it.each<Detail>(['summary', 'standard', 'full'])('at detail %s', async detail => {
        serveDocs(feed, [{ ...feed.active, expires: feed.expired }]);
        expectQuiet(feed, await call(feed, feed.outside, detail));

        // A warning in force stays, under the note.
        serveDocs(feed, [feed.active]);
        const listed = await call(feed, feed.outside, detail);
        expect(listed).toContain(header);
        expect(count(listed, reason)).toBe(1);
        expect(listed).toContain(detail === 'summary' ? '**Country-level (no usable geometry):** Moderate: 1' : `**${feed.event}**`);
        expect(listed).not.toContain('✅');

        // One document expired, and one could not be read.
        serve({
          [indexUrl(feed)]: channel(
            channelHead(feed),
            item(feed, feed.active.id, docUrl(feed, 0)) + item(feed, feed.earlier.id, docUrl(feed, 1))
          ),
          [docUrl(feed, 0)]: docXml(feed, { ...feed.active, expires: feed.expired })
        });
        const unread = await call(feed, feed.outside, detail);
        expect(unread).toContain(header);
        expect(unread).toContain(notLoaded(feed));
        expect(unread).toContain(`ℹ️ **No alert in force among those of ${feed.publisher}'s feed that could be read.**`);
        expect(unread).not.toContain('✅');
        expect(unread).not.toContain('nationwide');
      });
    });
  });

  describe.each(CALLERS)('a new warning that expired before it was sent, through %s', (_name, call) => {
    const early: Feed = { ...NG, now: EARLY_INSIDE_LIMIT };

    it('ng: gives no all-clear, and says that one alert could not be loaded', async () => {
      vi.setSystemTime(early.now);
      serveDocs(early, [EARLY_EXPIRY]);
      const text = await call(early, early.outside);

      expect(text).toContain(notLoaded(early));
      expect(text).toContain('**No alert in force among those that could be read.**');
      expect(text).not.toContain('✅');
      expect(requested()).toEqual([indexUrl(early), docUrl(early, 0)]);
    });

    it('ng: lists the correct message beside it, under the same line', async () => {
      vi.setSystemTime(early.now);
      const correct: Doc = {
        id: 'urn:oid:2.49.0.1.566.0.2026.6.25.16.28.0',
        sent: '2026-06-25T17:28:00+01:00',
        onset: '2026-06-25T17:30:00+01:00',
        expires: '2026-06-26T06:00:00+01:00',
        headline: 'Correct message'
      };
      serveDocs(early, [correct, EARLY_EXPIRY]);
      const text = await call(early, early.outside);

      expect(text).toContain('**Headline:** Correct message');
      expect(text).not.toContain('THUNDERSTORMS OVER PARTS OF NIGERIA');
      expect(text).toContain(notLoaded(early));
      expect(text).not.toContain('✅');
    });

    it('ng: is only an expired warning after 24 hours', async () => {
      const later: Feed = { ...NG, now: EARLY_AFTER_LIMIT };
      vi.setSystemTime(later.now);
      serveDocs(later, [EARLY_EXPIRY]);
      const text = await call(later, later.outside);

      expectQuiet(later, text);
      expect(text).not.toContain('could not be loaded');
    });

    it('control: bw, which does not set the option, reads the same message as expired', async () => {
      const throughBw: Feed = { ...BW, now: EARLY_INSIDE_LIMIT };
      vi.setSystemTime(throughBw.now);
      serveDocs(throughBw, [EARLY_EXPIRY]);
      const text = await call(throughBw, throughBw.outside);

      expectQuiet(throughBw, text);
      expect(text).not.toContain('could not be loaded');
      expect(requested()).toEqual([indexUrl(throughBw), docUrl(throughBw, 0)]);
    });
  });
});
