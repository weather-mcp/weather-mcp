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
import { keptDocuments, NATIONAL_CAP_FEEDS, NationalCapService, withKeptDocuments } from '../../src/services/nationalCap.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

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
  /** Its file is not answered before this settles. */
  heldBy?: Promise<void>;
  /** Its link names the file of that message. */
  linksTo?: number;
  /** The index has it no more. */
  isGone?: boolean;
  /** Its document is not answered before this settles. */
  docHeldBy?: Promise<void>;
  /** Its document does not answer. */
  isDown?: boolean;
}

const DAMAGED = 0;

function serve(items: Item[]): NationalCapService {
  mockGet.mockImplementation(async (url, config) => {
    if (url === NATIONAL_CAP_FEEDS.in.indexUrl) {
      const entries = items.map(({ isGone }, index) => isGone ? '' :
        `<item><guid isPermaLink="false">a${index}</guid><link>${BASE}doc-${index}</link>` +
        '<pubDate>Wed, 30 Dec 2026 00:00:00 GMT</pubDate></item>');
      return { status: 200, data: `<rss version="2.0"><channel><title>Test</title>${entries.join('')}</channel></rss>` };
    }
    const index = Number(url.slice(url.lastIndexOf('-') + 1));
    const { severity, body, isLarge, copyOf = index, sharesFileOf, linksTo = sharesFileOf ?? index, heldBy } = items[index];
    if (url.includes('/doc-')) {
      await items[index].docHeldBy;
      if (items[index].isDown) {
        throw new Error('no answer');
      }
      return {
        status: 200,
        data:
          `<alert><identifier>LP-${sharesFileOf ?? copyOf}</identifier><sender>Test-SDMA</sender><sent>2026-12-30T00:00:00+00:00</sent>` +
          '<status>Actual</status><msgType>Alert</msgType><info><language>en</language><event>Flood Warning</event>' +
          `<severity>${severity}</severity><expires>2099-01-01T00:00:00+00:00</expires><headline>Warning ${copyOf}.</headline>` +
          `<parameter><valueName>Polygon URL</valueName><value>${BASE}polygon-${linksTo}</value></parameter>` +
          '<area><areaDesc>Test District</areaDesc></area></info></alert>'
      };
    }
    if (isLarge && (config?.maxContentLength ?? 0) <= 2_000_000) {
      throw Object.assign(new Error('maxContentLength size of 2000000 exceeded'), {
        isAxiosError: true, code: 'ERR_BAD_RESPONSE', config: {}
      });
    }
    await heldBy;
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

it.each([['usual', JOINED, false], ['large', FAR + NESTED, true]])('is so from the cache too, and for a %s file', async (_, body, isLarge) => {
  const service = serve(beside({ severity: 'Minor', body, isLarge }, { severity: 'Extreme', body: OVER }, 10));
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

describe.each(['get_alerts', 'get_weather_summary'])('%s, for a caller that leaves before the last area file is read', tool => {
  const damaged: Item = { severity: 'Moderate', body: FAR + NESTED };
  const match: Item = { severity: 'Extreme', body: OVER };

  /** The answer 400 ms before the end of the caller's budget, while the file of `held` is on its way. */
  async function early(service: NationalCapService, detail = 'standard'): Promise<string> {
    let time = 0;
    return runWithToolBudget(55_000, async () => {
      time = 54_600;
      return answer(tool, detail, service);
    }, { now: () => time });
  }

  /**
   * Two messages with one area file, ten matches that fill the limit, and a file that `heldBy` keeps back. The large
   * files are read after all usual ones, so beside a large file that is not in the cache the last one is large too.
   */
  function list(shared: Item, heldBy: Promise<void>, isLarge = shared.isLarge): Item[] {
    return [...beside(shared, { ...shared, sharesFileOf: DAMAGED }, 1), ...Array.from({ length: 10 }, () => match),
      { severity: 'Minor', body: FAR, heldBy, isLarge }];
  }

  it.each([
    ['a usual file', damaged, false], ['a large file', { ...damaged, isLarge: true }, false],
    ['a usual file from the cache', damaged, true], ['a large file from the cache', { ...damaged, isLarge: true }, true]
  ])('prints both messages that share %s', async (_, shared, isCached) => {
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    let service = serve(list(shared, held));
    if (isCached) {
      // The last file fails here, and a failure is not kept, so the next refresh asks for it again.
      const failing = Promise.reject(new Error('no answer'));
      failing.catch(() => undefined);
      service = serve(list(shared, failing, false));
      await service.getWarnings('in');
      (service as unknown as { cache: { clear(): void } }).cache.clear();
      serve(list(shared, held, false));
    }
    const requests = mockGet.mock.calls.length;
    const before = await early(service);
    const asked = mockGet.mock.calls.slice(requests).map(([url]) => url);
    expect(asked).toContain(`${BASE}polygon-12`);
    expect(asked.includes(`${BASE}polygon-0`)).toBe(!isCached);
    release();
    const after = await answer(tool, 'standard', service);
    expect(printed(before)).toEqual(upTo(11));
    expect(printed(after)).toEqual(upTo(11));
  });

  it.each([
    ['standard', 10, 'a usual file', false], ['full', 25, 'a usual file', false],
    ['standard', 10, 'a large file', true], ['full', 25, 'a large file', true]
  ])('prints, at %s detail with %i matches, the known messages of %s while another document is on its way', async (detail, limit, _, isLarge) => {
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const items: Item[] = beside({ ...damaged, severity: 'Minor', isLarge }, match, limit);
    const service = serve(items);
    expect(printed(await answer(tool, detail, service))).toEqual(upTo(limit));

    // Of the two new ones, the first shares the damaged file and the second is slow.
    items.push({ ...items[DAMAGED], sharesFileOf: DAMAGED }, { severity: 'Minor', body: FAR, docHeldBy: held });
    (service as unknown as { cache: { clear(): void } }).cache.clear();
    const requests = mockGet.mock.calls.length;
    const before = await early(service, detail);
    expect(mockGet.mock.calls.slice(requests).map(([url]) => url)).toEqual([
      NATIONAL_CAP_FEEDS.in.indexUrl, `${BASE}doc-${limit + 1}`, `${BASE}doc-${limit + 2}`
    ]);
    release();
    const after = await answer(tool, detail, service);
    expect(printed(before)).toEqual(upTo(limit + 1));
    expect(printed(after)).toEqual(upTo(limit + 1));
  });

  it('leaves no drawing over the limit of 24 in the list, also for the second message of a file', async () => {
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const last: Item = { severity: 'Minor', body: FAR, isLarge: true };
    const kept = [...beside(last, { ...last, severity: 'Severe' }, 23), { ...last, sharesFileOf: DAMAGED }];
    const service = serve(kept);
    await service.getWarnings('in');
    (service as unknown as { cache: { clear(): void } }).cache.clear();
    serve([...kept, { ...last, severity: 'Extreme' }, { severity: 'Minor', body: FAR, heldBy: held }]);
    await early(service);
    release();
    const { warnings } = await service.getWarnings('in');
    expect(new Set(warnings.flatMap(warning => warning.largeOutline ?? [])).size).toBe(24);
    expect(warnings.filter(warning => warning.headline === 'Warning 0.' || warning.headline === 'Warning 24.')
      .map(warning => warning.largeOutline)).toEqual([undefined, undefined]);
  });

  it('still lists the second message of a file that was read as before', async () => {
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => { release = resolve; });
    const service = serve([{ severity: 'Severe', body: FAR }, { severity: 'Severe', body: FAR, sharesFileOf: 0 },
      { severity: 'Minor', body: FAR, heldBy: held }]);
    const before = await early(service);
    release();
    expect(printed(before)).toEqual([1, 2]);
    expect(printed(await answer(tool, 'standard', service))).toEqual([]);
  });
});

describe.each(['get_alerts', 'get_weather_summary'])('%s, on large drawings elsewhere', tool => {
  const LARGE_FAR: Item = { severity: 'Severe', body: FAR, isLarge: true };
  const LISTED = '*1 alert has a very large area drawing that does not cover your point. It is still listed here,';
  const COUNTED = '*1 further alert has a very large area drawing that does not cover your point and is counted in the remainder below.*';

  it.each([['standard', 10], ['full', 25]])('says at %s detail that one it does not print is only counted', async (detail, limit) => {
    const matches = Array.from({ length: limit }, () => ({ severity: 'Extreme', body: OVER }));
    const free: Item = { severity: 'Minor', body: FAR + NESTED };
    const text = await answer(tool, detail, serve([...matches, LARGE_FAR, free]));
    expect(printed(text)).toEqual([...upTo(limit - 1), limit + 1]);
    expect(text).toContain(COUNTED);
    expect(text).not.toContain('still listed here');
    expect(text).toContain('*matched at country level (no usable area geometry for these alerts)');
    expect(text).toContain('1 more warning, mostly Severe.');

    const tied = await answer(tool, detail, serve([...matches, LARGE_FAR, { severity: 'Moderate', body: CIRCLE }, free]));
    expect(printed(tied)).toEqual([...upTo(limit - 1), limit + 2]);
    expect(tied).toContain('2 more warnings, mostly Severe.');
  });

  it.each([['standard', 10], ['full', 25]])('says each apart at %s detail when it prints only one of two', async (detail, limit) => {
    const matches = Array.from({ length: limit - 1 }, () => ({ severity: 'Extreme', body: OVER }));
    const text = await answer(tool, detail, serve([...matches, LARGE_FAR, { ...LARGE_FAR, severity: 'Minor' }]));
    expect(printed(text)).toEqual(upTo(limit - 1));
    expect(text).toContain(LISTED);
    expect(text).toContain(COUNTED);
    expect(text).toContain('1 more warning, mostly Minor.');
  });
});

describe.each(['get_alerts', 'get_weather_summary'])('%s, on the mark of a large file at a later refresh', tool => {
  const MINUTE = 60_000;
  const start = Date.now();
  const at = (minutes: number): void => { vi.spyOn(Date, 'now').mockReturnValue(start + minutes * MINUTE); };
  const asked = (index: number): number => mockGet.mock.calls.filter(([url]) => url.endsWith(`/polygon-${index}`)).length;
  const drawings = async (service: NationalCapService): Promise<number> =>
    new Set((await service.getWarnings('in')).warnings.flatMap(warning => warning.largeOutline ?? [])).size;
  const match: Item = { severity: 'Extreme', body: OVER };
  const large = (severity: string, body: string): Item => ({ severity, body, isLarge: true });
  /** Beside other shapes only, so the file has no ring that can be used. */
  const NO_RING = `<area>${OVER}</area>`;

  it('stays when the limit of 24 drawings takes the drawing away, for each message of the file', async () => {
    const damaged = large('Minor', FAR + NESTED);
    const items = [...beside(damaged, large('Severe', FAR), 23), { ...damaged, sharesFileOf: DAMAGED }];
    at(0);
    const service = serve(items);
    expect(printed(await answer(tool, 'standard', service))).toEqual([...upTo(10), 24]);
    items.push(large('Extreme', FAR));
    for (const minutes of [6, 12]) {
      at(minutes);
      // The new one takes one of the ten places. The two marked ones take none.
      expect(printed(await answer(tool, 'standard', service))).toEqual([...upTo(9), 24, 25]);
      expect(await drawings(service)).toBe(24);
    }
    // At the limit it is asked for at the usual size again, as in v1.144.0, and not at the larger one.
    expect(asked(DAMAGED)).toBe(3);
  });

  it('takes no place in the limit of 24 drawings from a warning without it', async () => {
    const items = [large('Extreme', RECOVERED), ...Array.from({ length: 24 }, () => large('Severe', FAR))];
    items[24].body = OVER;
    at(0);
    const service = serve(items);
    // The file of the last one is over the limit, so its drawing is not known and ten others stand before it.
    expect(printed(await answer(tool, 'standard', service))).toEqual(upTo(10));
    at(6);
    const text = await answer(tool, 'standard', service);
    expect(text).toContain('1 active warning matched to your location');
    expect(printed(text)).toEqual([...upTo(10), 24]);
    expect(await drawings(service)).toBe(24);
  });

  it('stays while a file with no usable ring is asked for again, and the repaired file matches', async () => {
    const items = beside(large('Minor', NO_RING), match, 10);
    at(0);
    const service = serve(items);
    expect(printed(await answer(tool, 'standard', service))).toEqual(upTo(10));
    expect(asked(DAMAGED)).toBe(2);

    at(6);
    items[DAMAGED].heldBy = Promise.reject(new Error('no answer'));
    items[DAMAGED].heldBy.catch(() => undefined);
    const failed = await answer(tool, 'standard', service);
    expect(printed(failed)).toEqual(upTo(10));
    expect(failed).toContain('**Country-level warnings**');
    expect(asked(DAMAGED)).toBe(4);

    at(12);
    items[DAMAGED].heldBy = undefined;
    items[DAMAGED].body = OVER;
    const repaired = await answer(tool, 'standard', service);
    expect(repaired).toContain('11 active warnings matched to your location');
    expect(asked(DAMAGED)).toBe(6);

    // A drawing that can be used is not asked for again.
    at(18);
    expect(await answer(tool, 'standard', service)).toContain('11 active warnings matched to your location');
    expect(asked(DAMAGED)).toBe(6);
  });

  it('stays when the file is repaired, so the new drawing never costs the headline', async () => {
    const items = beside(large('Minor', NO_RING), match, 10);
    items.push({ ...items[DAMAGED], sharesFileOf: DAMAGED });
    at(0);
    const service = serve(items);
    expect(printed(await answer(tool, 'standard', service))).toEqual(upTo(11));
    items[DAMAGED].body = FAR;
    for (const minutes of [6, 12]) {
      at(minutes);
      const text = await answer(tool, 'standard', service);
      expect(printed(text)).toEqual(upTo(11));
      expect(text).toContain('*2 alerts have a very large area drawing that does not cover your point.');
    }
  });

  /** The large file comes back sound and under 2 MB, with that ring. v1.144.0 goes on with the drawing that it has. */
  async function repairedTo(body: string, others: Item[], detail = 'standard'): Promise<string> {
    const items = [large('Minor', NO_RING), ...others];
    at(0);
    const service = serve(items);
    await answer(tool, detail, service);
    items[DAMAGED] = { severity: 'Minor', body };
    at(6);
    return answer(tool, detail, service);
  }

  it('keeps the warning at country level when the repaired file is small and far away', async () => {
    const alone = await repairedTo(FAR, []);
    expect(printed(alone)).toEqual([DAMAGED]);
    expect(alone).not.toContain('✅');
    expect(alone).toContain('*1 alert has an area drawing that does not cover your point. It is still listed here, because its area file was damaged when this server read it.*');
    expect(alone).toContain('*matched at country level (the area drawings do not cover your point)');
    expect(alone).not.toMatch(/could not be loaded|no usable area geometry/);

    expect(printed(await repairedTo(FAR, Array.from({ length: 10 }, () => match)))).toEqual(upTo(10));

    const beside = await repairedTo(FAR, [{ severity: 'Minor', body: CIRCLE }, { severity: 'Minor', body: FAR }]);
    expect(printed(beside)).toEqual([DAMAGED, 1]);
    expect(beside).toContain('*Area geometry for 1 alert could not be loaded or parsed, so it is treated');
    expect(beside).toContain('(no usable area geometry for these alerts, or a drawing from a file that was damaged)');

    const counts = await repairedTo(FAR, [], 'summary');
    expect(counts).not.toContain('✅');
    expect(counts).toContain('**Country-level (no usable geometry, or a drawing that does not cover your point and is very large or was damaged):** Minor: 1');
  });

  it.each([['near', NEAR, NEAR], ['matched', OVER, OVER]])('prints it where its rings put it: %s, past the limit of that block', async (_, body, other) => {
    const text = await repairedTo(body, Array.from({ length: 11 }, () => ({ severity: 'Severe', body: other })));
    expect(printed(text)).toEqual(upTo(10));
    expect(text).toContain('1 more warning, mostly Severe.');
    expect(text).not.toContain('was damaged');
  });

  it.each([['usual', false], ['large', true]])('stays past a day, when the %s file does not answer then', async (_, isLarge) => {
    const items = beside({ severity: 'Minor', body: FAR + NESTED, isLarge }, match, 10);
    const service = serve(items);
    for (const minutes of [0, 23 * 60]) {
      at(minutes);
      expect(printed(await answer(tool, 'standard', service))).toEqual(upTo(10));
    }
    at(24 * 60 + 5);
    items[DAMAGED].heldBy = Promise.reject(new Error('no answer'));
    items[DAMAGED].heldBy.catch(() => undefined);
    expect(printed(await answer(tool, 'standard', service))).toEqual(upTo(10));
  });

  it('is of one link, and goes with the other caches', async () => {
    const items = beside(large('Minor', FAR + NESTED), match, 10);
    const service = serve(items);
    for (const minutes of [0, 23 * 60]) {
      at(minutes);
      expect(printed(await answer(tool, 'standard', service))).toEqual(upTo(10));
    }
    at(24 * 60 + 5);
    items.push({ ...large('Minor', FAR), isGone: true });
    items[DAMAGED].linksTo = 11;
    expect(printed(await answer(tool, 'standard', service))).toEqual(upTo(10).slice(1));

    service.clearCache();
    items[DAMAGED].linksTo = DAMAGED;
    items[DAMAGED].body = FAR;
    expect(printed(await answer(tool, 'standard', service))).toEqual(upTo(10).slice(1));
  });

  it.each([['the first one leaves', true], ['a new one comes before it in', false]])(
    'stays when another message of the same file is asked for, because %s the list', async (_, isLeaving) => {
      const items: Item[] = [large('Minor', NO_RING), { ...large('Minor', NO_RING), sharesFileOf: DAMAGED },
        ...Array.from({ length: 10 }, () => match)];
      items[DAMAGED].isGone = !isLeaving;
      at(0);
      const service = serve(items);
      expect(printed(await answer(tool, 'standard', service))).toEqual(isLeaving ? upTo(11) : upTo(11).slice(1));
      items[DAMAGED].isGone = isLeaving;
      // The file does not answer now.
      items[DAMAGED].heldBy = items[1].heldBy = Promise.reject(new Error('no answer'));
      items[DAMAGED].heldBy.catch(() => undefined);
      at(6);
      expect(printed(await answer(tool, 'standard', service))).toEqual(isLeaving ? upTo(11).slice(1) : upTo(11));
    }
  );
});

it('stays on a document that the summary keeps from its first try', async () => {
  const items: Item[] = [{ severity: 'Minor', body: `<area>${OVER}</area>`, isLarge: true }, { severity: 'Extreme', body: OVER }];
  const documents = keptDocuments();
  const service = serve(items);
  withKeptDocuments(await service.getWarnings('in'), documents);
  service.clearCache();
  items[DAMAGED].isDown = true;
  const second = withKeptDocuments(await service.getWarnings('in'), documents);
  expect(second.warnings.map(({ headline }) => headline)).toEqual(['Warning 1.']);
  const { read } = second.withKept?.() ?? {};
  expect(read?.warnings.map(({ headline, isReread }) => [headline, isReread])).toEqual([['Warning 0.', true], ['Warning 1.', undefined]]);
});

describe.each(['get_alerts', 'get_weather_summary'])('%s, on a shape whose prefix has U+FEFF at its end', tool => {
  const HIDDEN = `<area>${OVER.replaceAll('polygon', 'a\uFEFF:polygon')}</area>`;

  it.each([['usual', false], ['large', true]])('gives no ✅ and does not call the %s drawing whole', async (_, isLarge) => {
    for (const detail of ['standard', 'full', 'summary']) {
      const text = await answer(tool, detail, serve([{ severity: 'Extreme', body: FAR + HIDDEN, isLarge }]));
      expect(text).not.toContain('✅');
      expect(text).not.toContain('does not cover your point');
      expect(text).toContain('Country-level');
      expect(printed(text)).toEqual(detail === 'summary' ? [] : [DAMAGED]);
    }
  });
});
