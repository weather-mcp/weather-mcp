/**
 * A Thai update ends the warning that it replaces, on the shipped TMD map entry: from XML through
 * the real NationalCapService behind the axios seam (G70), then through get_alerts and
 * get_weather_summary (G19) with reverseCountry stubbed to 'th' (G225).
 *
 * TMD's English document names the old warning without the `-en` of the English identifier, so the
 * two stood side by side until the old one expired. The feed's `referenceIdentifierSuffix` repairs
 * that. The control is the same feed with that one setting taken off.
 *
 * The update ends the old warning when it takes effect, not when it is sent. TMD sends the warning
 * for the next period early, and its area can be smaller. Until then the old warning stands, so no
 * place may read an all-clear because of the update.
 *
 * The fixtures are trimmed from five saved documents of July and December 2026: identifiers, sender,
 * times and references are as sent, and area names are as sent in December and cut in July. Each
 * province group has one ring, cut to a few of its live vertices. A ring that the real update leaves
 * out is left out here. The clock is a fixed instant (G67).
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

// CacheConfig reads this at import (G21). With the cache off the cached-read row would prove nothing.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-thailand-update-test';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          (mockGet(...args) as Promise<unknown>).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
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

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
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
import type { NationalCapFeed } from '../../src/types/cap.js';
import { usePlainFeeds } from '../helpers/plainNationalFeed.js';

/** 30 seconds after the update of 29 July was sent, and 30 before it takes effect at 06:00. */
const JULY_SENT = new Date('2026-07-29T05:59:30+07:00');
/** One minute later. The old warning would stay until 18:00 on the next day. */
const JULY_IN_EFFECT = new Date('2026-07-29T06:00:30+07:00');
/** Three minutes after the update of 12 December; it takes effect at 18:00, when the old one ends. */
const NOW_12 = new Date('2026-12-12T16:40:00+07:00');
/** Thirteen minutes after the update of 13 December; it takes effect at 06:00, when the old one ends. */
const NOW_13 = new Date('2026-12-13T05:40:00+07:00');

const INDEX_URL = 'https://www.tmd.go.th/en/api/xml/CAP';

const PATTANI = { latitude: 6.87, longitude: 101.25 };
const HAT_YAI = { latitude: 7.01, longitude: 100.47 };
const BANGKOK = { latitude: 13.7563, longitude: 100.5018 };
const PHUKET = { latitude: 7.95, longitude: 98.35 };

/** Holds Pattani and not Hat Yai. */
const RING_PATTANI =
  '6.582105,101.724139 6.591397,101.476185 6.653272,101.270615 6.697015,101.054846 ' +
  '6.772943,101.027875 6.927064,101.250217 6.582105,101.724139';
/** Holds Hat Yai and not Pattani. */
const RING_SONGKHLA =
  '7.269303,100.394846 6.625395,101.105162 6.517737,101.043514 6.42753,100.922257 ' +
  '6.316246,100.917497 6.490539,100.517916 7.269303,100.394846';

/** Holds Bangkok only. */
const RING_BANGKOK =
  '13.947725,100.91727 13.71677,100.71714 13.681186,100.557579 13.602312,100.456268 ' +
  '13.618631,100.378527 13.815135,100.513383 13.947725,100.91727';
/** Holds Phuket only. */
const RING_PHUKET =
  '8.194481,98.302881 8.083197,98.404193 7.957634,98.390821 7.834337,98.398753 ' +
  '7.797847,98.297895 7.9701,98.27727 8.194481,98.302881';

interface Doc {
  /** The identifier without `-en`, as the Thai document has it. */
  name: string;
  sent: string;
  msgType: string;
  /** The CAP `references` text; `undefined` leaves the element out. */
  references: string | undefined;
  effective: string;
  expires: string;
  areaDesc: string;
  rings: string[];
  /** `false` gives a document with no `info` block. */
  info: boolean;
}

const SIX_PROVINCES = 'Nakhon Sri Thammarat Songkhla Pattalung Pattani Yala Narathiwat';

const JULY_WRONG: Doc = {
  name: 'TMD20260729055748_2',
  sent: '2026-07-29T05:52:00+07:00',
  msgType: 'Alert',
  references: undefined,
  effective: '2026-07-29T05:57:00+07:00',
  expires: '2026-07-30T18:00:00+07:00',
  areaDesc: 'Bangkok Krabi Pang Nga Phuket Surat Thani Ranong Chumphon',
  rings: [RING_BANGKOK, RING_PHUKET],
  info: true
};
/** The correction: Phuket, Phang Nga and Ranong are taken out. */
const JULY_CORRECTED: Doc = {
  name: 'TMD20260729055941_2',
  sent: '2026-07-29T05:59:00+07:00',
  msgType: 'Update',
  references: 'TMD,TMD20260729055748_2,2026-07-29T05:52:00+07:00',
  effective: '2026-07-29T06:00:00+07:00',
  expires: '2026-07-30T18:00:00+07:00',
  areaDesc: 'Bangkok Krabi Surat Thani Chumphon',
  rings: [RING_BANGKOK],
  info: true
};
const DEC_12_MORNING: Doc = {
  name: 'TMD20261212061848_2',
  sent: '2026-12-12T06:15:00+07:00',
  msgType: 'Alert',
  references: undefined,
  effective: '2026-12-12T06:00:00+07:00',
  expires: '2026-12-12T18:00:00+07:00',
  areaDesc: SIX_PROVINCES,
  rings: [RING_SONGKHLA, RING_PATTANI],
  info: true
};
const DEC_12_EVENING: Doc = {
  name: 'TMD20261212163725_2',
  sent: '2026-12-12T16:37:00+07:00',
  msgType: 'Update',
  references: 'TMD,TMD20261212061848_2,2026-12-12T06:15:00+07:00',
  effective: '2026-12-12T18:00:00+07:00',
  expires: '2026-12-13T06:00:00+07:00',
  areaDesc: SIX_PROVINCES,
  rings: [RING_SONGKHLA, RING_PATTANI],
  info: true
};
const DEC_13_MORNING: Doc = {
  name: 'TMD20261213052735_2',
  sent: '2026-12-13T05:27:00+07:00',
  msgType: 'Update',
  references: 'TMD,TMD20261212163725_2,2026-12-12T16:37:00+07:00',
  effective: '2026-12-13T06:00:00+07:00',
  expires: '2026-12-13T18:00:00+07:00',
  areaDesc: 'Pattani Yala Narathiwat',
  rings: [RING_PATTANI],
  info: true
};

const OLD_EXPIRY_12 = '**Expires:** 2026-12-12 18:00 (+07:00)';
const NEW_EXPIRY_12 = '**Expires:** 2026-12-13 06:00 (+07:00)';
const NEW_EXPIRY_13 = '**Expires:** 2026-12-13 18:00 (+07:00)';
const BOTH_JULY = ['TMD20260729055941_2-en', 'TMD20260729055748_2-en'];
const BOTH_12 = ['TMD20261212163725_2-en', 'TMD20261212061848_2-en'];
const ONE_MATCHED = '⚠️ **1 active warning matched to your location**';
const TWO_MATCHED = '⚠️ **2 active warnings matched to your location**';
const ALL_CLEAR = '✅ **No active weather alerts for your location in Thailand.**';
const ONE_ELSEWHERE = '— 1 active warning elsewhere in Thailand, none covering this point.*';
const TWO_ELSEWHERE = '— 2 active warnings elsewhere in Thailand, none covering this point.*';

function xml(d: Doc): string {
  const references = d.references === undefined ? '' : `<references>${d.references}</references>`;
  const info = d.info
    ? `<info><language>en-US</language><category>Met</category><event>Heavy Rain</event>` +
      `<urgency>Expected</urgency><severity>Severe</severity><certainty>Possible</certainty>` +
      `<effective>${d.effective}</effective><expires>${d.expires}</expires><senderName>TMD</senderName>` +
      `<headline>Heavy Rain Risk Area</headline><description>The northeast monsoon prevails over the Gulf and ` +
      `the South with isolated heavy rains in the lower South.</description>` +
      `<instruction>People should beware of heavy rains.</instruction>` +
      `<web>https://www.tmd.go.th/en/forecast/daily</web><area><areaDesc>${d.areaDesc}</areaDesc>` +
      `${d.rings.map(ring => `<polygon>${ring}</polygon>`).join('')}</area></info>`
    : '';
  return (
    `\uFEFF<?xml version="1.0" encoding="utf-8"?>\r\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">` +
    `<identifier>${d.name}-en</identifier><sender>TMD</sender><sent>${d.sent}</sent><status>Actual</status>` +
    `<msgType>${d.msgType}</msgType><scope>Public</scope>${references}${info}</alert>`
  );
}

const urlOf = (d: Doc): string => `https://www.tmd.go.th/uploads/CAP/en/CAP${d.name}.xml`;

/** Index the documents in the order given and serve each at its own URL. */
function route(...docs: Doc[]): void {
  const items = docs
    .map(
      d =>
        `<item><title>Heavy Rain</title><link>${urlOf(d)}</link><description>Heavy rain.</description>` +
        `<guid isPermaLink="false">${d.name}-en</guid><pubDate>Sat, 12 Dec 2026 09:37:00 +0700</pubDate></item>`
    )
    .join('');
  const bodies = new Map(docs.map(d => [urlOf(d), xml(d)]));
  bodies.set(
    INDEX_URL,
    `<?xml version="1.0" encoding="utf-8"?>\n<rss xmlns:atom="http://www.w3.org/2005/Atom" version="2.0"><channel>` +
      `<atom:link rel="self" href="${INDEX_URL}" type="application/rss+xml" />` +
      `<title>Latest alerts from Thai Meteorological Department (TMD)</title><link>${INDEX_URL}</link>` +
      `<description>Latest alerts from Thai Meteorological Department (TMD)</description><language>en</language>` +
      `<copyright>public domain</copyright>${items}</channel></rss>`
  );
  mockGet.mockImplementation((url: string) => {
    const data = bodies.get(url);
    return data === undefined
      ? Promise.reject({ response: { status: 404 } })
      : Promise.resolve({ data, status: 200 });
  });
}

const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);

/** The shipped entry with the one setting taken off. */
function withoutSuffix(): NationalCapFeed {
  const feed = { ...NATIONAL_CAP_FEEDS.th };
  delete feed.referenceIdentifierSuffix;
  return feed;
}

/** A new service for each case, because it caches the list (G166). */
function service(now: Date | (() => Date), feed: NationalCapFeed = NATIONAL_CAP_FEEDS.th): NationalCapService {
  const clock = typeof now === 'function' ? now : (): Date => now;
  return new NationalCapService({ feeds: { th: feed }, now: clock, backoffJitter: () => 0.5 });
}

interface Point {
  latitude: number;
  longitude: number;
}

function stubs(): {
  noaa: NOAAService;
  store: LocationStore;
  geocoding: GeocodingService;
  meteoAlarm: MeteoAlarmService;
  geoMet: GeoMetService;
  nominatim: NominatimService;
  google: GoogleWeatherService;
} {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ features: [] }))
    } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: { reverseCountry: vi.fn(async () => 'th') } as unknown as NominatimService,
    google: { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService
  };
}

async function alertsText(cap: NationalCapService, point: Point): Promise<string> {
  const s = stubs();
  const out = await handleGetAlerts(
    { ...point, detail: 'full' }, s.noaa, s.store, s.geocoding, s.meteoAlarm, s.geoMet, s.nominatim, s.google, cap
  );
  return out.content[0].text;
}

/** `get_weather_summary` with the alerts section only, at its own default detail (counts, G19). */
async function summaryText(cap: NationalCapService, point: Point): Promise<string> {
  const s = stubs();
  const out = await handleGetWeatherSummary(
    { ...point, include: ['alerts'] },
    s.noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    s.store,
    s.geocoding,
    s.meteoAlarm,
    s.geoMet,
    s.nominatim,
    s.google,
    cap
  );
  return out.content[0].text;
}

async function identifiers(now: Date, feed?: NationalCapFeed): Promise<string[]> {
  const { warnings, unavailableCount } = await service(now, feed).getWarnings('th');
  expect(unavailableCount).toBe(0);
  return warnings.map(w => w.identifier);
}

// The rules below hold on any feed; what the shipped entry says itself is in `national-cap-thailand-feed.test.ts`.
usePlainFeeds('th');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_12);
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the setting', () => {
  it('is the literal -en on th, and no other feed has it', () => {
    const set = Object.entries(NATIONAL_CAP_FEEDS)
      .filter(([, feed]) => 'referenceIdentifierSuffix' in feed)
      .map(([key, feed]) => [key, feed.referenceIdentifierSuffix]);
    expect(set).toEqual([['th', '-en']]);
  });
});

describe('29 July: a correction that takes effect one minute after it is sent', () => {
  beforeEach(() => {
    vi.setSystemTime(JULY_IN_EFFECT);
    route(JULY_CORRECTED, JULY_WRONG);
  });

  it('the service returns the corrected warning only; without the setting, both', async () => {
    expect(await identifiers(JULY_IN_EFFECT)).toEqual(['TMD20260729055941_2-en']);
    expect(await identifiers(JULY_IN_EFFECT, withoutSuffix())).toEqual(BOTH_JULY);
  });

  it('until it takes effect, both are in force', async () => {
    vi.setSystemTime(JULY_SENT);
    expect(await identifiers(JULY_SENT)).toEqual(BOTH_JULY);
    const text = await alertsText(service(JULY_SENT), PHUKET);
    expect(text).toContain(ONE_MATCHED);
    expect(text).not.toContain('✅');
  });

  it('get_alerts in both areas: one warning', async () => {
    const text = await alertsText(service(JULY_IN_EFFECT), BANGKOK);
    expect(text).toContain(ONE_MATCHED);
    expect(text).not.toContain('Phuket');

    const control = await alertsText(service(JULY_IN_EFFECT, withoutSuffix()), BANGKOK);
    expect(control).toContain(TWO_MATCHED);
    expect(control).toContain('Phuket');
  });

  // TMD took Phuket out with this correction. On that day a "Very Heavy Rain" warning still covered it;
  // that document is not served here, so the point has none.
  it('get_alerts in the old area only: the all-clear, with one warning elsewhere', async () => {
    const text = await alertsText(service(JULY_IN_EFFECT), PHUKET);
    expect(text).toContain(ALL_CLEAR);
    expect(text).toContain(ONE_ELSEWHERE);

    const control = await alertsText(service(JULY_IN_EFFECT, withoutSuffix()), PHUKET);
    expect(control).toContain(ONE_MATCHED);
    expect(control).not.toContain('✅');
  });

  it('get_alerts in neither area: one warning elsewhere', async () => {
    expect(await alertsText(service(JULY_IN_EFFECT), HAT_YAI)).toContain(ONE_ELSEWHERE);
    expect(await alertsText(service(JULY_IN_EFFECT, withoutSuffix()), HAT_YAI)).toContain(TWO_ELSEWHERE);
  });

  it('get_weather_summary counts one', async () => {
    expect(await summaryText(service(JULY_IN_EFFECT), BANGKOK)).toContain(ONE_MATCHED);
    expect(await summaryText(service(JULY_IN_EFFECT, withoutSuffix()), BANGKOK)).toContain(TWO_MATCHED);
  });

  it('a cached list changes at that time, with no new request', async () => {
    let now = JULY_SENT;
    vi.setSystemTime(now);
    const cap = service(() => now);
    expect(await alertsText(cap, BANGKOK)).toContain(TWO_MATCHED);
    expect(requested().sort()).toEqual([INDEX_URL, urlOf(JULY_CORRECTED), urlOf(JULY_WRONG)].sort());

    // A warm read on each side of the start time (G6).
    now = new Date('2026-07-29T05:59:45+07:00');
    vi.setSystemTime(now);
    expect(await alertsText(cap, BANGKOK)).toContain(TWO_MATCHED);
    expect(requested()).toHaveLength(3);

    now = JULY_IN_EFFECT;
    vi.setSystemTime(now);
    expect(await alertsText(cap, BANGKOK)).toContain(ONE_MATCHED);
    expect(requested()).toHaveLength(3);
  });
});

describe('12 December: the warning for the next period, sent 83 minutes early', () => {
  beforeEach(() => route(DEC_12_EVENING, DEC_12_MORNING));

  it('both are in force until the old one ends, as without the setting', async () => {
    expect(await identifiers(NOW_12)).toEqual(BOTH_12);
    const text = await alertsText(service(NOW_12), PATTANI);
    expect(text).toContain(TWO_MATCHED);
    expect(text).toContain(OLD_EXPIRY_12);
    expect(text).toContain(NEW_EXPIRY_12);
    expect(text).toBe(await alertsText(service(NOW_12, withoutSuffix()), PATTANI));
  });

  it('from 18:00 only the new one is', async () => {
    const at18 = new Date('2026-12-12T18:00:00+07:00');
    vi.setSystemTime(at18);
    expect(await identifiers(at18)).toEqual(['TMD20261212163725_2-en']);
  });
});

describe('13 December: the next period covers less, and is sent 33 minutes early', () => {
  beforeEach(() => {
    vi.setSystemTime(NOW_13);
    route(DEC_13_MORNING, DEC_12_EVENING);
  });

  it('a place in the old area only keeps the old warning, and has no all-clear', async () => {
    const text = await alertsText(service(NOW_13), HAT_YAI);
    expect(text).toContain(ONE_MATCHED);
    expect(text).toContain(NEW_EXPIRY_12);
    expect(text).not.toContain('✅');
    expect(await summaryText(service(NOW_13), HAT_YAI)).toContain(ONE_MATCHED);
  });

  it('it has the all-clear from 06:00, when the old warning ends', async () => {
    const at6 = new Date('2026-12-13T06:00:00+07:00');
    vi.setSystemTime(at6);
    const text = await alertsText(service(at6), HAT_YAI);
    expect(text).toContain(ALL_CLEAR);
    expect(text).toContain(ONE_ELSEWHERE);
  });

  it('a place in both areas has both', async () => {
    const text = await alertsText(service(NOW_13), PATTANI);
    expect(text).toContain(TWO_MATCHED);
    expect(text).toContain(NEW_EXPIRY_13);
    expect(text).toContain(NEW_EXPIRY_12);
  });
});

// No TMD cancellation was seen. These are the update of 12 December with another
// msgType. Its `effective` is 18:00, and a Cancel does not wait for it.
describe.each([
  ['with an info block', true],
  ['with no info block', false]
])('a Cancel %s that names the warning without -en', (_label, info) => {
  const cancel: Doc = { ...DEC_12_EVENING, msgType: 'Cancel', info };

  it('ends it, and the answer has the all-clear', async () => {
    route(cancel, DEC_12_MORNING);
    expect(await identifiers(NOW_12)).toEqual([]);
    const text = await alertsText(service(NOW_12), PATTANI);
    expect(text).toContain(ALL_CLEAR);
    expect(text).toContain('no active warnings nationwide');
  });

  it('ends nothing when the send time is another one', async () => {
    route({ ...cancel, references: 'TMD,TMD20261212061848_2,2026-12-12T06:16:00+07:00' }, DEC_12_MORNING);
    expect(await identifiers(NOW_12)).toEqual(['TMD20261212061848_2-en']);
    const text = await alertsText(service(NOW_12), PATTANI);
    expect(text).toContain(ONE_MATCHED);
    expect(text).toContain(OLD_EXPIRY_12);
    expect(text).not.toContain('✅');
  });
});
