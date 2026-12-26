/**
 * Indonesia with a warning area that CDATA splits: a ring that only the parser closed, or that only the
 * published text shows, never gives a ✅ to a place outside it (plan-cap-split-values, D1 as amended).
 * The real `NationalCapService` on an axios stub, under a shipped code (G225).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';

const DOCUMENT = 'https://www.bmkg.go.id/alerts/nowcast/en/a.xml';
const JAKARTA = { latitude: -6.2, longitude: 106.8 };
const INSIDE = { latitude: 3, longitude: 99 };

/** A ring in the north of Sumatra, far from Jakarta. */
const PLAIN = '<polygon>1,97 1,100 4,100 4,97 1,97</polygon>';
const CLOSED_BY_CDATA = '<polygon>1,97 1,100 4,100 4,97 1,9 <![CDATA[7]]></polygon>';
const SPLIT = '<polygon>1,97 1,100 <![CDATA[4,100 4,97 1,97]]></polygon>';

async function answer(point: typeof JAKARTA, area: string): Promise<string> {
  const bodies = new Map([
    [
      NATIONAL_CAP_FEEDS.id.indexUrl,
      '<rss version="2.0"><channel><title>BMKG</title><link>https://www.bmkg.go.id</link><description>d</description>' +
        `<item><title>Storm</title><link>${DOCUMENT}</link><guid>a</guid><pubDate>Thu, 24 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>`
    ],
    [
      DOCUMENT,
      '<alert><identifier>a</identifier><sender>s</sender><sent>2026-12-24T08:00:00Z</sent><status>Actual</status>' +
        '<msgType>Alert</msgType><info><language>en</language><event>Storm</event><severity>Severe</severity>' +
        `<expires>2026-12-24T18:00:00Z</expires><area><areaDesc>Sumatra</areaDesc>${area}</area></info></alert>`
    ]
  ]);
  mockGet.mockImplementation(async (url: string) => {
    if (!bodies.has(url)) throw new Error(`unexpected URL in test: ${url}`);
    return { data: bodies.get(url), status: 200 };
  });
  const result = await handleGetAlerts(
    point,
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    {} as unknown as MeteoAlarmService,
    undefined,
    { reverseCountry: async () => 'id' },
    undefined,
    new NationalCapService()
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a warning drawn far from Jakarta', () => {
  it('leaves the ✅ when its ring is whole as published', async () => {
    const text = await answer(JAKARTA, PLAIN);
    expect(text).toContain('✅ **No active weather alerts for your location in Indonesia.**');
    expect(text).toContain('1 active warning elsewhere');
  });

  it.each([
    ['a ring that only CDATA closes', CLOSED_BY_CDATA],
    ['a good ring in two pieces', SPLIT],
    ['a good ring in two pieces beside a circle', `${SPLIT}<circle>-6.2,106.8 50</circle>`],
    ['a good ring in two pieces beside a polygon with an attribute', `${SPLIT}<polygon x="1">-7,106 -7,108 -5,108 -7,106</polygon>`]
  ])('is listed at country level, with no ✅: %s', async (_name, area) => {
    const text = await answer(JAKARTA, area);
    expect(text).not.toContain('✅');
    expect(text).toContain('Country-level warnings');
    expect(text).toContain('Sumatra');
  });

  it('is matched inside a good ring in two pieces', async () => {
    const text = await answer(INSIDE, SPLIT);
    expect(text).not.toContain('Country-level warnings');
    expect(text).not.toContain('✅');
    expect(text).toContain('Sumatra');
  });
});
