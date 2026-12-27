/**
 * India's linked file of areas with a part that cannot be read (plan-small-faults-1229, D6): the warning is listed for
 * the country and never counts as elsewhere. The real `NationalCapService` on an axios stub, asked for New Delhi. No
 * recorded file has these forms, and the server cannot reach the address of these files today.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn<(url: string) => Promise<{ status: number; data: string }>>() }));

vi.mock('axios', () => ({
  default: { create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: () => undefined } } })) }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import { parsePolygonDocument } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';

const NOW = new Date('2026-08-23T00:00:00Z');
const BASE = 'https://sachet.ndma.gov.in/cap_public_website/';
const INDEX_URL = NATIONAL_CAP_FEEDS.in.indexUrl;
const POLYGON_URL = `${BASE}polygon`;

/** Far from New Delhi. */
const FAR = '<polygon>10,70 10,71 11,71 10,70</polygon>';
const OVER = '28,77 28,78 29,78 29,77 28,77';
const CIRCLE = '<circle>28.61,77.21 50</circle>';

const BODIES: Record<string, string> = {
  [INDEX_URL]:
    '<rss version="2.0"><channel><title>Test</title>' +
    `<item><guid isPermaLink="false">a</guid><link>${BASE}doc</link></item></channel></rss>`,
  [`${BASE}doc`]:
    '<alert><identifier>LP-1</identifier><sender>Test-SDMA</sender><sent>2026-08-23T00:00:00+00:00</sent>' +
    '<status>Actual</status><msgType>Alert</msgType><info><language>en</language><event>Flood Warning</event>' +
    '<severity>Moderate</severity><expires>2099-01-01T00:00:00+00:00</expires><headline>Test headline</headline>' +
    `<parameter><valueName>Polygon URL</valueName><value>${POLYGON_URL}</value></parameter>` +
    '<area><areaDesc>Test District</areaDesc></area></info></alert>'
};

function serve(linked: string): NationalCapService {
  const bodies: Record<string, string> = { ...BODIES, [POLYGON_URL]: `<alert><identifier>p</identifier>${linked}</alert>` };
  mockGet.mockImplementation(async url => {
    if (bodies[url] === undefined) throw new Error('unexpected URL');
    return { data: bodies[url], status: 200 };
  });
  return new NationalCapService({ feeds: { in: NATIONAL_CAP_FEEDS.in }, now: () => NOW, backoffJitter: () => 0.5 });
}

async function newDelhi(linked: string): Promise<string> {
  const result = await handleGetAlerts(
    { latitude: 28.61, longitude: 77.21 },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    {} as unknown as MeteoAlarmService,
    undefined,
    { reverseCountry: async () => 'in' },
    undefined,
    serve(linked)
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

const facts = ({ polygons, polygonUnavailable, ringsDropped }: NationalCapWarning): unknown[] =>
  [polygons.length, polygonUnavailable, ringsDropped];

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('leaves the ✅ when the one ring is far away (control)', async () => {
  const text = await newDelhi(FAR);
  expect(text).toContain('✅');
  expect(text).toContain('1 active warning elsewhere in India');
});

describe('beside a ring far away', () => {
  it.each([
    ['a polygon with an attribute', `${FAR}<polygon x="1">${OVER}</polygon>`],
    ['a circle', FAR + CIRCLE],
    ['an empty circle', `${FAR}<circle/>`]
  ])('%s: listed at country level, with no ✅', async (_, linked) => {
    const text = await newDelhi(linked);
    expect(text).not.toContain('✅');
    expect(text).toContain('**Country-level warnings**');
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed');
    expect(text).toContain('Test headline');
    const { warnings } = await serve(linked).getWarnings('in');
    expect(warnings.map(facts)).toEqual([[1, true, 1]]);
  });

  it('is partial again when the file is read from the document cache', async () => {
    const service = serve(FAR + CIRCLE);
    await service.getWarnings('in');
    // Only the list is dropped, so the refresh takes the file from its cache (G7).
    (service as unknown as { cache: { clear(): void } }).cache.clear();
    const { warnings } = await service.getWarnings('in');

    const urls = mockGet.mock.calls.map(([url]) => url);
    expect(urls.filter(url => url === INDEX_URL)).toHaveLength(2);
    expect(urls.filter(url => url === POLYGON_URL)).toHaveLength(1);
    expect(warnings.map(facts)).toEqual([[1, true, 1]]);
  });
});

it('a ring over New Delhi matches, with a circle elsewhere', async () => {
  const text = await newDelhi(`<polygon>${OVER}</polygon><circle>10,70 5</circle>`);
  expect(text).toContain('Test headline');
  expect(text).not.toContain('Country-level warnings');
  expect(text).not.toContain('✅');
});

it('a file with only a circle is read as in v1.119.0', () => {
  expect(parsePolygonDocument(`<alert>${CIRCLE}</alert>`)).toEqual({ rings: [], trimmed: false, failed: 0 });
});
