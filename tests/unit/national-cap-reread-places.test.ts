/**
 * India's linked area files that the damage check reads in another way than a plain reading does (`isReread`). The
 * check can move a warning between the groups of an answer. Such a warning is always printed, and it takes no place
 * of another one, so no warning loses its text by it. The real `NationalCapService` on an axios stub, for New Delhi.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  return {
    mockGet: vi.fn<(url: string, config?: { maxContentLength?: number }) => Promise<{ status: number; data: string }>>()
  };
});

vi.mock('axios', () => ({
  default: { create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: () => undefined } } })) }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { logger } from '../../src/utils/logger.js';

const BASE = 'https://sachet.ndma.gov.in/cap_public_website/';
const OVER = '<polygon>28,77 28,78 29,78 29,77 28,77</polygon>';
const NEAR = '<polygon>28.62,77 28.62,78 29,78 28.62,77</polygon>';
const FAR = '<polygon>10,70 10,71 11,71 10,70</polygon>';
const CIRCLE = '<circle>28.61,77.21 50</circle>';
const NESTED = `<area>${CIRCLE}</area>`;
const RECOVERED = '<polygon>28,77 <![CDATA[28,78 29,78]]> 29,77 28,77</polygon>';
/** Over New Delhi only when the parts are joined. */
const JOINED = '<polygon>2 <![CDATA[8,77 28,78 29,78 29,77 28,77]]></polygon>';

interface Item {
  severity: string;
  body: string;
  /** Its file is over 2 MB. */
  isLarge?: boolean;
  /** The message it is a copy of. */
  copyOf?: number;
  /** The same identifier and area file as that message, with a headline of its own. */
  sharesFileOf?: number;
}

const DAMAGED = 0;

function serve(items: Item[]): NationalCapService {
  mockGet.mockImplementation(async (url, config) => {
    if (url === NATIONAL_CAP_FEEDS.in.indexUrl) {
      const entries = items.map((_, index) => `<item><guid isPermaLink="false">a${index}</guid><link>${BASE}doc-${index}</link></item>`);
      return { status: 200, data: `<rss version="2.0"><channel><title>Test</title>${entries.join('')}</channel></rss>` };
    }
    const index = Number(url.slice(url.lastIndexOf('-') + 1));
    const { severity, body, isLarge, copyOf = index, sharesFileOf } = items[index];
    if (url.includes('/doc-')) {
      return {
        status: 200,
        data:
          `<alert><identifier>LP-${sharesFileOf ?? copyOf}</identifier><sender>Test-SDMA</sender><sent>2026-12-30T00:00:00+00:00</sent>` +
          '<status>Actual</status><msgType>Alert</msgType><info><language>en</language><event>Flood Warning</event>' +
          `<severity>${severity}</severity><expires>2099-01-01T00:00:00+00:00</expires><headline>Warning ${copyOf}.</headline>` +
          `<parameter><valueName>Polygon URL</valueName><value>${BASE}polygon-${sharesFileOf ?? index}</value></parameter>` +
          '<area><areaDesc>Test District</areaDesc></area></info></alert>'
      };
    }
    if (isLarge && (config?.maxContentLength ?? 0) <= 2_000_000) {
      throw Object.assign(new Error('maxContentLength size of 2000000 exceeded'), {
        isAxiosError: true, code: 'ERR_BAD_RESPONSE', config: {}
      });
    }
    return { status: 200, data: `<alert><identifier>p</identifier>${body}</alert>` };
  });
  return new NationalCapService({
    feeds: { in: NATIONAL_CAP_FEEDS.in }, now: () => new Date('2026-12-30T01:00:00Z'), backoffJitter: () => 0.5
  });
}

const none = {} as unknown;
const store = { get: () => undefined } as unknown as LocationStore;
const nominatim = { reverseCountry: async () => 'in' } as unknown as NominatimService;
const google = { isKeyAvailable: () => false } as unknown as GoogleWeatherService;

async function answer(tool: string, detail: string, service: NationalCapService): Promise<string> {
  const args = { latitude: 28.61, longitude: 77.21, detail };
  const result = tool === 'get_alerts'
    ? await handleGetAlerts(
        args, none as NOAAService, store, none as GeocodingService, none as MeteoAlarmService, none as GeoMetService,
        nominatim, google, service
      )
    : await handleGetWeatherSummary(
        { ...args, include: ['alerts'] }, none as NOAAService, none as OpenMeteoService, none as NCEIService, store,
        none as GeocodingService, none as MeteoAlarmService, none as GeoMetService, nominatim, google, service
      );
  return result.content[0].text;
}

const printed = (text: string): number[] =>
  [...text.matchAll(/\*\*Headline:\*\* Warning (\d+)\./g)].map(match => Number(match[1])).sort((a, b) => a - b);
const upTo = (count: number): number[] => Array.from({ length: count + 1 }, (_, index) => index);
const beside = (damaged: Item, other: Item, count: number): Item[] => [damaged, ...Array.from({ length: count }, () => other)];

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const MOVES: Array<[string, Item, Item]> = [
  ['near to country level', { severity: 'Extreme', body: NEAR + NESTED }, { severity: 'Severe', body: OVER }],
  ['elsewhere to country level', { severity: 'Extreme', body: FAR + NESTED }, { severity: 'Severe', body: CIRCLE }],
  ['country level to matched', { severity: 'Moderate', body: RECOVERED }, { severity: 'Extreme', body: CIRCLE }],
  ['matched to country level', { severity: 'Minor', body: JOINED }, { severity: 'Extreme', body: CIRCLE }],
  ['matched to country level, beside matches', { severity: 'Extreme', body: JOINED }, { severity: 'Severe', body: OVER }],
  ['matched to country level, a large file', { severity: 'Minor', body: JOINED, isLarge: true }, { severity: 'Extreme', body: OVER }],
  ['country level, a large file', { severity: 'Extreme', body: FAR + NESTED, isLarge: true }, { severity: 'Severe', body: CIRCLE }]
];

describe.each(['get_alerts', 'get_weather_summary'])('%s', tool => {
  describe.each([['standard', 10], ['full', 25]])('at %s detail, with as many others as the limit', (detail, limit) => {
    it.each(MOVES)('%s: prints it and every other one', async (_, damaged, other) => {
      const text = await answer(tool, detail, serve(beside(damaged, other, limit)));
      expect(printed(text)).toEqual(upTo(limit));
      expect(text).not.toContain('✅');
    });
  });
});

it('keeps the limit for the others', async () => {
  const text = await answer('get_alerts', 'standard', serve(beside(MOVES[0][1], MOVES[0][2], 12)));
  expect(printed(text)).toEqual(upTo(10));
  expect(text).toContain('2 more warnings');
});

it.each([
  ['a circle beside the ring', FAR + CIRCLE],
  ['a text that is no ring', '<polygon>x</polygon>']
])('gives no place of its own to a file that was read so before: %s', async (_, body) => {
  const text = await answer('get_alerts', 'standard', serve(beside({ severity: 'Minor', body }, { severity: 'Severe', body: OVER }, 10)));
  expect(printed(text)).not.toContain(DAMAGED);
});

it.each([['usual', false], ['large', true]])('is so from the cache too, and for a %s file', async (_, isLarge) => {
  const service = serve(beside({ severity: 'Minor', body: JOINED, isLarge }, { severity: 'Extreme', body: OVER }, 10));
  await service.getWarnings('in');
  const requests = mockGet.mock.calls.length;
  // Only the list is dropped, so the refresh takes the documents and the files from their caches (G7).
  (service as unknown as { cache: { clear(): void } }).cache.clear();
  expect(printed(await answer('get_alerts', 'standard', service))).toEqual(upTo(10));
  expect(mockGet.mock.calls.slice(requests).filter(([url]) => url.includes('/polygon-'))).toHaveLength(0);
});

it.each([
  ['the first copy, usual', 0, false], ['the second copy, usual', 1, false],
  ['the first copy, large', 0, true], ['the second copy, large', 1, true]
])('keeps the mark when two copies are joined: %s', async (_, damagedAt, isLarge) => {
  const copies: Item[] = [NEAR, NEAR].map((ring, index) => ({
    severity: 'Extreme', body: index === damagedAt ? ring + NESTED : ring, isLarge, copyOf: DAMAGED
  }));
  const others = Array.from({ length: 10 }, (_, index) => ({ severity: 'Severe', body: OVER, copyOf: index + 1 }));
  expect(printed(await answer('get_alerts', 'standard', serve([...copies, ...others])))).toEqual(upTo(10));
});

it('marks each of two messages that share one area file', async () => {
  const shared: Item = { severity: 'Extreme', body: NEAR + NESTED };
  const others = Array.from({ length: 10 }, () => ({ severity: 'Severe', body: OVER }));
  const text = await answer('get_alerts', 'standard', serve([shared, { ...shared, sharesFileOf: DAMAGED }, ...others]));
  expect(printed(text)).toEqual(upTo(11));
});
