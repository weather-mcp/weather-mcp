/**
 * A Thai update ends the warning that it replaces, on the shipped TMD map entry: from XML through
 * the real NationalCapService behind the axios seam (G70), then through get_alerts and
 * get_weather_summary (G19) with reverseCountry stubbed to 'th' (G225).
 *
 * TMD's English document names the old warning without the `-en` of the English identifier, so the
 * two stood side by side until the old one expired. The feed's `referenceIdentifierSuffix` repairs
 * that. The control is the same feed with that one setting taken off.
 *
 * The fixtures are trimmed from the three saved documents of 12 and 13 December 2026: identifiers,
 * sender, times, references, texts and area names are as sent. Each province group has one ring, cut
 * to a few of its live vertices. The document of 13 December leaves the Songkhla ring out, as the
 * real one does. The clock is one fixed instant per pair (G67).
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

/** Three minutes after the update of 12 December; the old warning ends at 18:00. */
const NOW_12 = new Date('2026-12-12T16:40:00+07:00');
/** Thirteen minutes after the update of 13 December; the old warning ends at 06:00. */
const NOW_13 = new Date('2026-12-13T05:40:00+07:00');

const INDEX_URL = 'https://www.tmd.go.th/en/api/xml/CAP';

const PATTANI = { latitude: 6.87, longitude: 101.25 };
const HAT_YAI = { latitude: 7.01, longitude: 100.47 };
const BANGKOK = { latitude: 13.7563, longitude: 100.5018 };

/** Holds Pattani and not Hat Yai. */
const RING_PATTANI =
  '6.582105,101.724139 6.591397,101.476185 6.653272,101.270615 6.697015,101.054846 ' +
  '6.772943,101.027875 6.927064,101.250217 6.582105,101.724139';
/** Holds Hat Yai and not Pattani. */
const RING_SONGKHLA =
  '7.269303,100.394846 6.625395,101.105162 6.517737,101.043514 6.42753,100.922257 ' +
  '6.316246,100.917497 6.490539,100.517916 7.269303,100.394846';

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
function service(now: Date, feed: NationalCapFeed = NATIONAL_CAP_FEEDS.th): NationalCapService {
  return new NationalCapService({ feeds: { th: feed }, now: () => now, backoffJitter: () => 0.5 });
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

describe('12 December: the evening update replaces the morning warning, with the same area', () => {
  beforeEach(() => route(DEC_12_EVENING, DEC_12_MORNING));

  it('the service returns the new warning only; without the setting, both', async () => {
    expect(await identifiers(NOW_12)).toEqual(['TMD20261212163725_2-en']);
    expect(await identifiers(NOW_12, withoutSuffix())).toEqual(['TMD20261212163725_2-en', 'TMD20261212061848_2-en']);
  });

  it('get_alerts in the area: one warning, with the new expiry', async () => {
    const text = await alertsText(service(NOW_12), PATTANI);
    expect(text).toContain(ONE_MATCHED);
    expect(text).toContain(NEW_EXPIRY_12);
    expect(text).not.toContain(OLD_EXPIRY_12);

    const control = await alertsText(service(NOW_12, withoutSuffix()), PATTANI);
    expect(control).toContain(TWO_MATCHED);
    expect(control).toContain(NEW_EXPIRY_12);
    expect(control).toContain(OLD_EXPIRY_12);
  });

  it('get_alerts outside the area: one warning elsewhere', async () => {
    const text = await alertsText(service(NOW_12), BANGKOK);
    expect(text).toContain(ALL_CLEAR);
    expect(text).toContain(ONE_ELSEWHERE);
    expect(await alertsText(service(NOW_12, withoutSuffix()), BANGKOK)).toContain(TWO_ELSEWHERE);
  });

  it('get_weather_summary counts one', async () => {
    expect(await summaryText(service(NOW_12), PATTANI)).toContain(ONE_MATCHED);
    expect(await summaryText(service(NOW_12, withoutSuffix()), PATTANI)).toContain(TWO_MATCHED);
  });

  it('a second call at the same instant is served from the cache with the same answer', async () => {
    const cap = service(NOW_12);
    const first = await alertsText(cap, PATTANI);
    expect(requested().sort()).toEqual([INDEX_URL, urlOf(DEC_12_EVENING), urlOf(DEC_12_MORNING)].sort());
    expect(await alertsText(cap, PATTANI)).toBe(first);
    expect(first).toContain(ONE_MATCHED);
    expect(requested()).toHaveLength(3);
  });
});

describe('13 December: the morning update covers less than the warning it replaces', () => {
  beforeEach(() => {
    vi.setSystemTime(NOW_13);
    route(DEC_13_MORNING, DEC_12_EVENING);
  });

  // TMD ended the warning for Songkhla with this update, so the all-clear there is the publisher's.
  it('a place in the old area only has the all-clear, with one warning elsewhere', async () => {
    const text = await alertsText(service(NOW_13), HAT_YAI);
    expect(text).toContain(ALL_CLEAR);
    expect(text).toContain(ONE_ELSEWHERE);

    const control = await alertsText(service(NOW_13, withoutSuffix()), HAT_YAI);
    expect(control).toContain(ONE_MATCHED);
    expect(control).toContain(NEW_EXPIRY_12);
    expect(control).not.toContain('✅');
  });

  it('a place in the new area has the new warning only', async () => {
    const text = await alertsText(service(NOW_13), PATTANI);
    expect(text).toContain(ONE_MATCHED);
    expect(text).toContain(NEW_EXPIRY_13);
    expect(text).not.toContain(NEW_EXPIRY_12);
    expect(await alertsText(service(NOW_13, withoutSuffix()), PATTANI)).toContain(TWO_MATCHED);
  });
});

// No TMD cancellation was seen. These are the update of 12 December with another msgType.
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
