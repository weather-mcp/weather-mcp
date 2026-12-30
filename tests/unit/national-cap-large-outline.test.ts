/**
 * A linked polygon file over the 2 MB limit (India). It is asked for once more with the larger limit of the
 * feed, and its drawing can only place the warning over a point: a warning that it draws elsewhere stays listed.
 *
 * The real `NationalCapService` runs behind a stubbed `axios` (G70) that refuses a body over the limit of the
 * request, as the transport does. Every instant is a literal.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, created } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  /** What the service sets for every request of its client. */
  const defaults: { maxContentLength?: number } = {};
  return { mockGet: vi.fn(), created: defaults };
});

/** Called when a large file has been read. */
const onRead = vi.hoisted(() => vi.fn());
vi.mock('../../src/utils/capParse.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/utils/capParse.js')>();
  return {
    ...real,
    parseLargeOutline: (...args: Parameters<typeof real.parseLargeOutline>) => {
      const read = real.parseLargeOutline(...args);
      onRead();
      return read;
    }
  };
});
vi.mock('axios', () => ({
  default: {
    create: vi.fn((defaults: typeof created) => {
      Object.assign(created, { maxContentLength: undefined }, defaults);
      return { get: mockGet, interceptors: { response: { use: () => undefined } } };
    })
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { mergeCapCopies } from '../../src/utils/capActiveFilter.js';
import { parseLargeOutline as readLargeOutline } from '../../src/utils/capParse.js';
import { joinLargeOutlines, largeOutlineCovers, type LargeOutline } from '../../src/utils/largeOutline.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import type { NationalCapFeed, NationalCapWarning } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

const BASE = 'https://sachet.ndma.gov.in/cap_public_website/';
const LUCKNOW = [26.85, 80.95] as const;
const MUMBAI = [19.08, 72.88] as const;
const AROUND_LUCKNOW = '26.5,80.5 26.5,81.5 27.5,81.5 27.5,80.5 26.5,80.5';
const AROUND_PATNA = '25.0,84.5 25.0,85.5 26.0,85.5 26.0,84.5 25.0,84.5';
const OPEN_RING = '12,72 12,73 13,73 13,72';
// The limits as numbers of their own, so that a changed constant in the code fails here.
const USUAL_LIMIT = 2_000_000;
const LARGE = 2_000_001;
const LIMIT = 12_000_000;
const MOST_DRAWINGS = 24;

const parseLargeOutline = (xml: string, maxBytes: number): LargeOutline | undefined => readLargeOutline(xml, maxBytes).outline;

interface Item {
  id: string;
  severity?: string;
  rings: string[];
  /** Size of the polygon file. */
  bytes?: number;
  /** The message identifier and the polygon file, when they are not its own. */
  message?: string;
  file?: string;
  /** The index gives no date, so the document is kept for the short time only. */
  undated?: boolean;
  /** Its identifier in the index, when that is not `id`. */
  guid?: string;
  /** A drawing file alone, with no entry in the index. */
  isUnlisted?: boolean;
  /** Its document is refused at the first try. */
  failsOnce?: boolean;
  /** Its document is refused at every try. */
  isDown?: boolean;
}

const polygonFile = (rings: string[], extra = ''): string =>
  `<alert><identifier>p</identifier>${rings.map(ring => `<polygon>${ring}</polygon>`).join('')}${extra}</alert>`;

const documentOf = ({ id, severity = 'Severe', message = id, file = id }: Item): string =>
  `<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">` +
  `<cap:identifier>LO-${message}</cap:identifier><cap:sender>Test-SDMA</cap:sender>` +
  `<cap:sent>2026-12-30T00:00:00+00:00</cap:sent><cap:status>Actual</cap:status>` +
  `<cap:msgType>Alert</cap:msgType><cap:scope>Public</cap:scope>` +
  `<cap:info><cap:language>en</cap:language><cap:event>Dense Fog</cap:event>` +
  `<cap:urgency>Expected</cap:urgency><cap:severity>${severity}</cap:severity>` +
  `<cap:certainty>Possible</cap:certainty><cap:expires>2099-01-01T00:00:00+00:00</cap:expires>` +
  `<cap:headline>Fog ${id}</cap:headline>` +
  `<cap:parameter><cap:valueName>Polygon URL</cap:valueName><cap:value>${BASE}polygon-${file}</cap:value></cap:parameter>` +
  `<cap:area><cap:areaDesc>District ${id}</cap:areaDesc></cap:area></cap:info></cap:alert>`;

/** The polygon requests in order: the id and the limit that the request carried. */
let asked: Array<[string, number | undefined]>;
/** The time limit of each request for a large file, in order. */
let timeouts: Array<number | undefined>;
/** Called at a request with the usual limit. */
let onUsual: ((id: string) => void) | undefined;
/** Called before a large file is answered. */
let onLarge: ((id: string) => Promise<void> | void) | undefined;

function serve(items: Item[]): void {
  const refused = new Set<string>();
  const index =
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Test</title>` +
    items
      .filter(({ isUnlisted }) => !isUnlisted)
      .map(({ id, guid = id, undated }) => `<item><guid isPermaLink="false">${guid}</guid><link>${BASE}doc-${id}</link>${undated ? '' : '<pubDate>Wed, 30 Dec 2026 00:00:00 GMT</pubDate>'}</item>`)
      .join('') +
    `</channel></rss>`;
  mockGet.mockImplementation(async (url: string, config: { maxContentLength?: number; timeout?: number } = {}) => {
    if (url === NATIONAL_CAP_FEEDS.in.indexUrl) {
      return { data: index, status: 200 };
    }
    const item = items.find(({ id }) => url.endsWith(`-${id}`));
    if (!item) {
      throw new Error('unexpected URL');
    }
    if (url.includes('/doc-')) {
      if (item.isDown || (item.failsOnce && !refused.has(item.id))) {
        refused.add(item.id);
        throw Object.assign(new Error('not found'), { isAxiosError: true, response: { status: 404 } });
      }
      return { data: documentOf(item), status: 200 };
    }
    asked.push([item.id, config.maxContentLength]);
    const limit = config.maxContentLength ?? created.maxContentLength ?? Infinity;
    if (limit === LIMIT) {
      timeouts.push(config.timeout);
    } else {
      onUsual?.(item.id);
    }
    if ((item.bytes ?? 0) > limit) {
      throw Object.assign(new Error(`maxContentLength size of ${limit} exceeded`), {
        isAxiosError: true,
        code: 'ERR_BAD_RESPONSE'
      });
    }
    if ((item.bytes ?? 0) > USUAL_LIMIT) {
      // Two that start together are both on their way before the first answer is there.
      await new Promise(resolve => setImmediate(resolve));
      await onLarge?.(item.id);
    }
    return { data: polygonFile(item.rings), status: 200 };
  });
}

let clock: Date;

const service = (feed: NationalCapFeed = NATIONAL_CAP_FEEDS.in): NationalCapService =>
  new NationalCapService({ feeds: { in: feed }, now: () => clock, backoffJitter: () => 0.5 });

async function alerts(
  [latitude, longitude]: readonly [number, number],
  from: NationalCapService = service(),
  detail = 'standard'
): Promise<string> {
  const unused = {};
  const out = await handleGetAlerts(
    { latitude, longitude, detail },
    unused as NOAAService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    unused as GeocodingService,
    unused as MeteoAlarmService,
    unused as GeoMetService,
    { reverseCountry: vi.fn(async () => 'in') } as unknown as NominatimService,
    { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
    from
  );
  return out.content[0].text;
}

/** The alerts in a summary. Every other source fails, a moment later, so that the alerts can be asked again. */
async function summaryOf(from: NationalCapService, onLookup?: () => void): Promise<string> {
  const down = new Proxy({}, {
    get: (_, name) => name === 'then' ? undefined : async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
      throw new Error('down');
    }
  });
  const answer = await handleGetWeatherSummary(
    { latitude: LUCKNOW[0], longitude: LUCKNOW[1], include: ['current', 'alerts'], detail: 'standard' },
    down as never, down as never, down as never,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    {} as GeocodingService, {} as MeteoAlarmService, {} as GeoMetService,
    { reverseCountry: vi.fn(async () => { onLookup?.(); return 'in'; }) } as unknown as NominatimService,
    { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
    from
  );
  return answer.content[0].text;
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mockGet.mockReset();
  asked = [];
  timeouts = [];
  onUsual = undefined;
  onLarge = undefined;
  onRead.mockReset();
  clock = new Date('2026-12-30T01:00:00Z');
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('get_alerts in India with a drawing over the 2 MB limit', () => {
  it('matches the warning to a point inside the drawing', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW, AROUND_LUCKNOW], bytes: LARGE }]);
    const text = await alerts(LUCKNOW);
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text).toContain('**Headline:** Fog a');
    expect(text).not.toContain('Country-level warnings');
    expect(asked).toEqual([['a', undefined], ['a', LIMIT]]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the warning listed for a point outside the drawing, with no all-clear', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE }]);
    const text = await alerts(MUMBAI);
    expect(text).toContain('**Headline:** Fog a');
    expect(text).toContain(
      '*1 alert has a very large area drawing that does not cover your point. It is still listed here, because this server uses such drawings only to find warnings over a point.*'
    );
    expect(text).toContain(
      '*matched at country level (no usable area geometry for these alerts, or a very large drawing that does not cover your point) — they may not affect your exact location:*'
    );
    expect(text).not.toContain('could not be loaded or parsed');
    expect(text).not.toContain('✅');
  });

  it('counts it at country level at summary detail', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE }]);
    const from = service();
    expect(await alerts(MUMBAI, from, 'summary')).toContain(
      '**Country-level (no usable geometry, or a very large area drawing that does not cover your point):** Severe: 1'
    );
    expect(await alerts(LUCKNOW, from, 'summary')).toContain('**Matched to your location:** Severe: 1');
  });

  it('says that a drawing which was read only in part could not be parsed, and still matches by it', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW, OPEN_RING], bytes: LARGE }]);
    const from = service();
    const outside = await alerts(MUMBAI, from);
    expect(outside).toContain('*Area geometry for 1 alert could not be loaded or parsed,');
    expect(outside).not.toContain('does not cover your point');
    expect(await alerts(LUCKNOW, from)).toContain('1 active warning matched to your location');
  });

  it('counts each kind on its own, also when the matched warnings use the whole display limit', async () => {
    const matched = Array.from({ length: 10 }, (_, index) => ({ id: `m${index}`, rings: [AROUND_LUCKNOW] }));
    serve([
      ...matched,
      { id: 'large', rings: [AROUND_PATNA], bytes: LARGE },
      { id: 'over', rings: [AROUND_PATNA], bytes: LIMIT + 1 }
    ]);
    const text = await alerts(LUCKNOW);
    expect(text).toContain('*1 further alert had no usable area geometry and is counted in the remainder below');
    expect(text).toContain('*1 further alert has a very large area drawing that does not cover your point and is counted in the remainder below.*');
  });

  it('treats a file over the larger limit as before, and logs it once', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LIMIT + 1 }]);
    const text = await alerts(LUCKNOW);
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed,');
    expect(text).toContain('**Headline:** Fog a');
    expect(warn.mock.calls.filter((call: unknown[]) => call[0] === 'National CAP polygon document unavailable')).toHaveLength(1);
  });

  it('reads a file of exactly 12,000,000 bytes, and one of 2,000,000 at the first request', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LIMIT }, { id: 'b', rings: [AROUND_LUCKNOW], bytes: USUAL_LIMIT }]);
    expect(await alerts(LUCKNOW)).toContain('2 active warnings matched to your location');
    expect(asked).toEqual([['a', undefined], ['b', undefined], ['a', LIMIT]]);
    expect(created.maxContentLength).toBe(2_000_000);
  });

  it('treats a large file with no usable ring as before', async () => {
    serve([{ id: 'a', rings: [OPEN_RING], bytes: LARGE }]);
    const text = await alerts(LUCKNOW);
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed,');
    expect(text).not.toContain('does not cover your point');
  });

  it('is not asked for again on a feed with no larger limit', async () => {
    const feed: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.in, maxLargeOutlineBytes: undefined };
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE }]);
    const text = await alerts(LUCKNOW, service(feed));
    expect(asked).toEqual([['a', undefined]]);
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed,');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('the second look at large drawings', () => {
  it('comes after every usual drawing, the most severe warning first, two at once', async () => {
    let running = 0;
    let most = 0;
    onLarge = async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise(resolve => setTimeout(resolve, 5));
      running -= 1;
    };
    serve([
      { id: 'minor', severity: 'Minor', rings: [AROUND_PATNA], bytes: LARGE },
      { id: 'moderate', severity: 'Moderate', rings: [AROUND_PATNA], bytes: LARGE },
      { id: 'extreme', severity: 'Extreme', rings: [AROUND_PATNA], bytes: LARGE },
      ...Array.from({ length: 8 }, (_, index) => ({ id: `small${index}`, rings: [AROUND_PATNA] }))
    ]);
    await service().getWarnings('in');
    expect(asked).toHaveLength(14);
    expect(asked.slice(0, 11).every(([, limit]) => limit === undefined)).toBe(true);
    expect(asked.slice(11)).toEqual([['extreme', LIMIT], ['moderate', LIMIT], ['minor', LIMIT]]);
    expect(most).toBe(2);
  });

  /** The monotonic clock stands still, but for what a test adds to it. */
  function stopClock(): { ms: number } {
    const at = { ms: 1_000 };
    vi.spyOn(performance, 'now').mockImplementation(() => at.ms);
    return at;
  }

  it.each([
    [11_999, 5, 5],
    [12_000, 4, 2],
    [12_001, 4, 2],
    [40_001, 4, 2]
  ])('uses no answer that is there %i ms after the start, and starts no request then', async (after, started, matched) => {
    const at = stopClock();
    const begin = at.ms;
    let answers = 0;
    onLarge = () => {
      answers += 1;
      // Two in time, then two that a busy event loop delivers late.
      at.ms = begin + (answers <= 2 ? 3_000 : after);
    };
    const items = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, rings: [AROUND_LUCKNOW], bytes: LARGE }));
    serve(items);
    const from = service();
    const text = await alerts(LUCKNOW, from);
    expect(asked.filter(([, limit]) => limit === LIMIT)).toHaveLength(started);
    // Each request may last for what is left of the 12 seconds.
    expect(timeouts).toEqual([10_000, 10_000, 9_000, 9_000, 1].slice(0, started));
    // A late answer is not even read.
    expect(onRead).toHaveBeenCalledTimes(matched);
    expect(text).toContain(`⚠️ **${matched} active warnings matched to your location**`);
    for (const { id } of items) {
      expect(text).toContain(`**Headline:** Fog ${id}`);
    }
    // The list, the five documents and the drawings in time.
    expect(from.getCacheStats().size).toBe(6 + matched);
  });

  it('reads the clock just before the request, after the wait for the feed', async () => {
    const at = stopClock();
    const begin = at.ms;
    onLarge = id => {
      at.ms = Math.max(at.ms, begin + (id === 'a' ? 9_000 : 9_500));
    };
    serve(['a', 'b', 'c', 'd'].map(id => ({ id, rings: [AROUND_LUCKNOW], bytes: LARGE })));
    const from = service();
    const { limiters } = from as unknown as { limiters: Map<string, { acquire(): Promise<void> }> };
    // The wait of the last one ends after the 12 seconds.
    const waits = [0, 0, 0, 3_000];
    let isLargePass = false;
    onUsual = id => {
      isLargePass = id === 'd';
      if (isLargePass) {
        const limiter = limiters.get('in');
        if (limiter) {
          vi.spyOn(limiter, 'acquire').mockImplementation(async () => {
            at.ms += waits.shift() ?? 0;
          });
        }
      }
    };
    const text = await alerts(LUCKNOW, from);
    expect(timeouts).toEqual([10_000, 10_000, 3_000]);
    expect(text).toContain('**Headline:** Fog d');
    expect(text).toContain('Area geometry for');
  });

  it('uses no drawing that took too long to read', async () => {
    const at = stopClock();
    onRead.mockImplementation(() => {
      at.ms += 12_000;
    });
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE }]);
    const text = await alerts(LUCKNOW);
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed,');
    expect(text).toContain('**Headline:** Fog a');
  });

  it('takes the place in the order from the most severe copy that the file stands for', async () => {
    const at = stopClock();
    onLarge = () => {
      at.ms = 13_000;
    };
    serve([
      { id: 'a', severity: 'Minor', rings: [AROUND_LUCKNOW], bytes: LARGE, message: 'one', file: 'a' },
      { id: 'b', severity: 'Extreme', rings: [AROUND_LUCKNOW], bytes: LARGE, message: 'one', file: 'a' },
      { id: 'c', severity: 'Moderate', rings: [AROUND_LUCKNOW], bytes: LARGE },
      { id: 'd', severity: 'Severe', rings: [AROUND_LUCKNOW], bytes: LARGE }
    ]);
    await service().getWarnings('in');
    expect(asked.filter(([, limit]) => limit === LIMIT).map(([id]) => id)).toEqual(['a', 'd']);
  });

  it('reads a drawing once and keeps it for the next refresh', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE }]);
    const from = service();
    await alerts(LUCKNOW, from);
    expect(from.getCacheStats().size).toBe(3);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
    clock = new Date('2026-12-30T01:06:00Z');
    expect(await alerts(LUCKNOW, from)).toContain('1 active warning matched to your location');
    expect(mockGet.mock.calls.filter(([url]) => url === NATIONAL_CAP_FEEDS.in.indexUrl)).toHaveLength(2);
    expect(asked).toHaveLength(2);
    from.clearCache();
    expect(from.getCacheStats().size).toBe(0);
  });

  it('gives a second copy of the message the same drawing', async () => {
    const drawn = { rings: [AROUND_LUCKNOW], bytes: LARGE, message: 'one', file: 'a' };
    serve([{ id: 'a', ...drawn }, { id: 'b', ...drawn }]);
    const text = await alerts(LUCKNOW);
    expect(asked).toEqual([['a', undefined], ['a', LIMIT]]);
    expect(text).toContain('⚠️ **2 active warnings matched to your location**');
  });

  it('does not use a kept drawing for a changed link', async () => {
    const document = { id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE };
    serve([document]);
    const from = service();
    await alerts(LUCKNOW, from);
    // The document leaves its cache after 24 hours by the clock of the cache; the drawing is made to stay.
    const { documentCache } = from as unknown as { documentCache: { clear(): void } };
    documentCache.clear();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
    clock = new Date('2026-12-30T01:06:00Z');
    serve([{ ...document, file: 'z' }, { id: 'z', rings: [AROUND_PATNA], bytes: LARGE }]);
    expect(await alerts(LUCKNOW, from)).not.toContain('matched to your location');
    expect(asked.filter(([id]) => id === 'z').length).toBeGreaterThan(0);
  });

  it.each([[false], [true]])('asks again when the link changes back to a drawing of the other size (usual size first: %s)', async usualFirst => {
    const sizes = usualFirst ? [undefined, LARGE, undefined] : [LARGE, undefined, LARGE];
    const from = service();
    const start = Date.now();
    const now = vi.spyOn(Date, 'now');
    const texts: string[] = [];
    // The link goes from x to y and back; the area behind x has changed in between.
    const steps = [['x', AROUND_PATNA], ['y', AROUND_LUCKNOW], ['x', AROUND_LUCKNOW]] as const;
    for (const [step, [file, ring]] of steps.entries()) {
      now.mockReturnValue(start + step * 6 * 60_000);
      clock = new Date(Date.UTC(2026, 11, 30, 1, step * 6));
      (from as unknown as { documentCache: Cache<unknown> }).documentCache.delete(
        Cache.generateKey('nationalcap', 'doc', 'in', JSON.stringify(['a', 'Wed, 30 Dec 2026 00:00:00 GMT']))
      );
      asked = [];
      serve([{ id: 'a', file, rings: [] }, { id: file, rings: [ring], bytes: sizes[step], isUnlisted: true }]);
      texts.push(await alerts(LUCKNOW, from));
    }
    expect(texts[0]).not.toContain('matched to your location');
    expect(texts[1]).toContain('1 active warning matched to your location');
    expect(texts[2]).toContain('1 active warning matched to your location');
    expect(asked[0]).toEqual(['x', undefined]);
  });

  it.each([
    ['get_alerts', undefined], ['get_alerts', LARGE], ['get_weather_summary', undefined], ['get_weather_summary', LARGE]
  ])('forgets a drawing when the link changes, also when the new one cannot be read (%s, first size %s)', async (tool, bytes) => {
    const from = service();
    const start = Date.now();
    const now = vi.spyOn(Date, 'now');
    const texts: string[] = [];
    const steps: Array<[string, string, number | undefined]> = [
      ['x', AROUND_PATNA, bytes], ['y', AROUND_PATNA, LIMIT + 1], ['x', AROUND_LUCKNOW, LARGE]
    ];
    for (const [step, [file, ring, size]] of steps.entries()) {
      now.mockReturnValue(start + step * 6 * 60_000);
      clock = new Date(Date.UTC(2026, 11, 30, 1, step * 6));
      // The index names another document each time, so that it is read.
      serve([{ id: `a${step}`, guid: 'a', file, rings: [] }, { id: file, rings: [ring], bytes: size, isUnlisted: true }]);
      texts.push(tool === 'get_alerts' ? await alerts(LUCKNOW, from) : await summaryOf(from));
    }
    expect(texts[0].includes('✅')).toBe(bytes === undefined);
    expect(texts[1]).toContain('**Headline:** Fog a1');
    expect(texts[2]).toContain('1 active warning matched to your location');
    expect(texts[2]).toContain('**Headline:** Fog a2');
  });

  it('starts no second read of a drawing while a listed document is missing, and uses the kept ones', async () => {
    const from = service();
    const kept = { id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE };
    serve([kept]);
    await alerts(LUCKNOW, from);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
    clock = new Date('2026-12-30T01:06:00Z');
    asked = [];
    serve([kept, { ...kept, id: 'b', severity: 'Extreme' }, { id: 'c', rings: [], isDown: true }]);
    const text = await alerts(LUCKNOW, from);
    expect(asked).toEqual([['b', undefined]]);
    expect(text).toContain('1 active warning matched to your location');
    expect(text).toContain('Area geometry for 1 alert could not be loaded');
    expect(text).toContain('**Headline:** Fog b');
  });

  it.each([[1], [12]])('holds no more than 24 drawings when %i new ones come in the same millisecond', async count => {
    const from = service();
    const start = Date.now();
    const now = vi.spyOn(Date, 'now');
    const listed = (severity: string, prefix: string, length: number): Item[] =>
      Array.from({ length }, (_, index) => ({ id: `${prefix}${index}x`, severity, rings: [AROUND_LUCKNOW], bytes: LARGE }));
    const old = listed('Severe', 'm', MOST_DRAWINGS);
    now.mockReturnValue(start);
    serve(old);
    await from.getWarnings('in');
    now.mockReturnValue(start + 6 * 60_000);
    clock = new Date('2026-12-30T01:06:00Z');
    serve([...old, ...listed('Extreme', 'n', count)]);
    await from.getWarnings('in');
    const { cache, largeOutlines } = from as unknown as {
      cache: Cache<{ entries: Array<{ warning?: NationalCapWarning }> }>;
      largeOutlines: { cache: Map<string, { value: { body: LargeOutline } }>; getStats(): { maxSize: number } };
    };
    const inList = (cache.get(Cache.generateKey('nationalcap', 'list', 'in'))?.entries ?? []).flatMap(({ warning }) => warning?.largeOutline ?? []);
    const inCache = [...largeOutlines.cache.values()].map(({ value }) => value.body);
    expect(new Set(inList).size).toBe(MOST_DRAWINGS);
    expect(new Set([...inList, ...inCache]).size).toBe(MOST_DRAWINGS);
    expect(largeOutlines.getStats().maxSize).toBe(MOST_DRAWINGS);
  });

  it('keeps a drawing as long as its document, and for copies as long as the shortest of them', async () => {
    const set = vi.spyOn(Cache.prototype, 'set');
    const lifetimes = async (items: Item[]): Promise<unknown[]> => {
      set.mockClear();
      serve(items);
      await service().getWarnings('in');
      return set.mock.calls.filter(([key]) => String(key).startsWith('nationalcap:poly')).map(([, , ttl]) => ttl);
    };
    const drawn = { rings: [AROUND_LUCKNOW], bytes: LARGE, message: 'one', file: 'a' };
    expect(await lifetimes([{ id: 'a', ...drawn }])).toEqual([86_400_000]);
    expect(await lifetimes([{ id: 'a', ...drawn, undated: true }])).toEqual([300_000]);
    expect(await lifetimes([{ id: 'a', ...drawn }, { id: 'b', ...drawn, undated: true }])).toEqual([300_000]);
  });

  it('reads and holds at most 24 drawings, those of the most severe warnings, also in the kept list', async () => {
    const more = MOST_DRAWINGS + 3;
    const items = Array.from({ length: more }, (_, index) => ({
      id: `n${index}x`, severity: index < 3 ? 'Minor' : 'Severe', rings: [AROUND_LUCKNOW], bytes: LARGE
    }));
    serve(items);
    const from = service();
    const drawn = async (): Promise<string[]> =>
      (await from.getWarnings('in')).warnings.filter(({ largeOutline }) => largeOutline).map(({ severity }) => severity ?? '');
    expect(await drawn()).toEqual(Array.from({ length: MOST_DRAWINGS }, () => 'Severe'));
    // The kept list, read again, and all that it holds.
    expect(await drawn()).toHaveLength(MOST_DRAWINGS);
    const { cache } = from as unknown as { cache: Cache<{ entries?: Array<{ warning?: NationalCapWarning }> }> };
    const entries = cache.get(Cache.generateKey('nationalcap', 'list', 'in'))?.entries ?? [];
    expect(entries).toHaveLength(more);
    expect(new Set(entries.flatMap(({ warning }) => warning?.largeOutline ?? [])).size).toBe(MOST_DRAWINGS);
    // The list, one document for each warning, and the drawings.
    expect(from.getCacheStats().size).toBe(1 + more + MOST_DRAWINGS);
    expect(warn.mock.calls).toEqual([[
      'National CAP large drawings over the limit for one refresh',
      { country: 'in', count: 3, reason: 'large-outlines-trimmed', securityEvent: true }
    ]]);
    // The next refresh asks for the three again at the usual size, and for no large one.
    asked = [];
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
    clock = new Date('2026-12-30T01:06:00Z');
    expect(await drawn()).toHaveLength(MOST_DRAWINGS);
    expect(asked).toEqual([['n0x', undefined], ['n1x', undefined], ['n2x', undefined]]);
  });

  it('logs a drawing that was cut once for each file, with no coordinate', async () => {
    const rings = Array.from({ length: 257 }, (_, index) => `1,${index / 10} 1,79 2,79 1,${index / 10}`);
    const from = service();
    const cuts = (): unknown[][] => warn.mock.calls.filter((call: unknown[]) => (call[1] as { securityEvent?: boolean }).securityEvent);
    serve([{ id: 'a', rings, bytes: LARGE }]);
    await alerts(LUCKNOW, from);
    await alerts(MUMBAI, from);
    expect(cuts()).toEqual([
      ['National CAP geometry exceeded the ring cap', { country: 'in', reason: 'rings-trimmed', securityEvent: true }]
    ]);
    warn.mockClear();
    serve([{ id: 'a', rings: [AROUND_LUCKNOW, OPEN_RING], bytes: LARGE }]);
    await alerts(LUCKNOW);
    expect(cuts()).toEqual([
      ['National CAP geometry partly unparseable', { country: 'in', reason: 'rings-dropped', securityEvent: true }]
    ]);
    warn.mockClear();
    serve([{ id: 'a', rings: rings.slice(0, 256), bytes: LARGE }]);
    await alerts(LUCKNOW);
    expect(cuts()).toEqual([]);
  });
});

describe('no warning leaves an answer because a large drawing was read', () => {
  const headlines = (text: string): string[] => [...text.matchAll(/^\*\*Headline:\*\* (.*)$/gm)].map(([, headline]) => headline);
  /** India as before large drawings were read. */
  const before: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.in, maxLargeOutlineBytes: undefined };

  it.each([['standard', 9, 11], ['full', 24, 26]])('shows the Extreme one that a new match would push out, at %s', async (detail, usual, blocks) => {
    serve([
      ...Array.from({ length: usual }, (_, index) => ({ id: `m${index}`, rings: [AROUND_LUCKNOW] })),
      { id: 'old', severity: 'Extreme', rings: [AROUND_LUCKNOW], bytes: LIMIT + 1 },
      { id: 'new', severity: 'Minor', rings: [AROUND_LUCKNOW], bytes: LARGE }
    ]);
    const text = await alerts(LUCKNOW, service(), detail);
    expect(headlines(text)).toHaveLength(blocks);
    expect(headlines(text)).toContain('Fog old');
    expect(headlines(text)).toContain('Fog new');
    expect(text).not.toMatch(/more warning/);
  });

  it('shows it in a summary that asks a second time too', async () => {
    const items: Item[] = [
      ...Array.from({ length: 9 }, (_, index) => ({ id: `m${index}`, rings: [AROUND_LUCKNOW], failsOnce: index === 0 })),
      { id: 'old', severity: 'Extreme', rings: [AROUND_LUCKNOW], bytes: LIMIT + 1 },
      { id: 'new', severity: 'Minor', rings: [AROUND_LUCKNOW], bytes: LARGE }
    ];
    const summary = async (feed?: NationalCapFeed): Promise<string[]> => {
      serve(items);
      const text = await summaryOf(service(feed));
      expect(mockGet.mock.calls.filter(([url]) => String(url).endsWith('doc-m0'))).toHaveLength(2);
      mockGet.mockClear();
      return headlines(text);
    };
    const old = await summary(before);
    expect(old).toHaveLength(10);
    const now = await summary();
    expect(now).toHaveLength(11);
    expect(now).toEqual(expect.arrayContaining([...old, 'Fog old', 'Fog new']));
  });

  it.each([[42_000, 2], [50_000, 2], [50_001, 1]])('leaves a summary its second try as before, with the first one over at %i ms', async (endsAt, tries) => {
    const at = { ms: 0 };
    vi.spyOn(performance, 'now').mockImplementation(() => at.ms);
    const run = async (feed?: NationalCapFeed): Promise<{ shown: string[]; reads: number }> => {
      at.ms = 0;
      mockGet.mockClear();
      serve([
        { id: 'old', severity: 'Extreme', rings: [AROUND_LUCKNOW], failsOnce: true },
        { id: 'new', rings: [AROUND_LUCKNOW], bytes: LARGE }
      ]);
      onUsual = () => {
        at.ms = Math.max(at.ms, endsAt);
      };
      // A drawing would take the time that the second try needs.
      onLarge = () => {
        at.ms += 9_000;
      };
      const text = await runWithToolBudget(55_000, () => summaryOf(service(feed), () => { at.ms = 15_000; }), { now: () => at.ms });
      return { shown: headlines(text), reads: mockGet.mock.calls.filter(([url]) => String(url).endsWith('doc-old')).length };
    };
    const old = await run(before);
    expect(old.reads).toBe(tries);
    expect(old.shown).toEqual(tries === 2 ? ['Fog old', 'Fog new'] : ['Fog new']);
    const now = await run();
    expect(now.reads).toBe(tries);
    expect([...now.shown].sort()).toEqual([...old.shown].sort());
  });

  it.each([['standard', 11, 11], ['full', 26, 26]])('shows it also when the others alone are over the limit, at %s', async (detail, usual, blocks) => {
    serve([
      ...Array.from({ length: usual }, (_, index) => ({ id: `m${index}`, rings: [AROUND_LUCKNOW] })),
      { id: 'new', severity: 'Minor', rings: [AROUND_LUCKNOW], bytes: LARGE }
    ]);
    const text = await alerts(LUCKNOW, service(), detail);
    expect(headlines(text)).toHaveLength(blocks);
    expect(headlines(text)).toContain('Fog new');
    expect(text).toContain('…and 1 more warning, mostly Severe.');
  });

  it('prints every warning of before, over random lists', async () => {
    // A fixed sequence, so that every run tests the same lists.
    let state = 20_261_230;
    const next = (below: number): number => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
      return Math.floor((state / 0x80000000) * below);
    };
    let promoted = 0;
    let cut = 0;
    for (let round = 0; round < 60; round += 1) {
      const items = Array.from({ length: next(45) }, (_, index): Item => ({
        id: `r${index}x`,
        severity: ['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown'][next(5)],
        rings: [[AROUND_LUCKNOW], [AROUND_PATNA], [AROUND_LUCKNOW, OPEN_RING]][next(3)],
        bytes: [undefined, undefined, LARGE, LIMIT + 1][next(4)]
      }));
      const detail = next(2) === 0 ? 'standard' : 'full';
      serve(items);
      const old = await alerts(LUCKNOW, service(before), detail);
      const from = service();
      const now = await alerts(LUCKNOW, from, detail);
      expect(headlines(now)).toEqual(expect.arrayContaining(headlines(old)));
      // Each one that was read and holds the point is printed, whatever stands before it.
      const read = (await from.getWarnings('in')).warnings.filter(({ largeOutline }) => largeOutline && largeOutlineCovers(largeOutline, ...LUCKNOW));
      expect(headlines(now)).toEqual(expect.arrayContaining(read.map(({ headline }) => headline)));
      const remainder = Number(/…and (\d+) more warning/.exec(now)?.[1] ?? 0);
      expect(headlines(now).length + remainder).toBe(items.length - items.filter(item => item.bytes === undefined && item.rings[0] === AROUND_PATNA).length);
      promoted += headlines(now).length > headlines(old).length ? 1 : 0;
      cut += remainder > 0 ? 1 : 0;
    }
    // The lists reach both the limits and the matches that this is about.
    expect(promoted).toBeGreaterThan(10);
    expect(cut).toBeGreaterThan(10);
  });
});

describe('the small form of a large drawing', () => {
  const circle = (count: number): string => {
    const points = Array.from({ length: count - 1 }, (_, index) => {
      const angle = (2 * Math.PI * index) / (count - 1);
      return `${(20 + Math.sin(angle)).toFixed(6)},${(78 + Math.cos(angle)).toFixed(6)}`;
    });
    return [...points, points[0]].join(' ');
  };

  it('keeps a repeated ring once', () => {
    const outline = parseLargeOutline(polygonFile([AROUND_LUCKNOW, AROUND_PATNA, AROUND_LUCKNOW]), LIMIT);
    expect(outline?.rings).toHaveLength(2);
    expect(outline?.isComplete).toBe(true);
  });

  it('reads a ring over the usual 10,000 points', () => {
    const outline = parseLargeOutline(polygonFile([circle(11_291)]), LIMIT);
    expect(outline?.isComplete).toBe(true);
    expect(outline && largeOutlineCovers(outline, 20.5, 78.5)).toBe(true);
    expect(outline && largeOutlineCovers(outline, 20.8, 78.8)).toBe(false);
  });

  it('counts a point on the edge and a corner as covered', () => {
    const outline = parseLargeOutline(polygonFile([AROUND_LUCKNOW]), LIMIT);
    expect(outline && largeOutlineCovers(outline, 27.5, 81.0)).toBe(true);
    expect(outline && largeOutlineCovers(outline, 26.5, 80.5)).toBe(true);
    expect(outline && largeOutlineCovers(outline, 27.500001, 81.0)).toBe(false);
  });

  it('keeps the numbers as published, also with more than six decimals', () => {
    const outline = parseLargeOutline(polygonFile([AROUND_LUCKNOW.replaceAll('27.5', '27.5000004').replaceAll('81.5', '81.50000004')]), LIMIT);
    const covers = (latitude: number, longitude: number): boolean | undefined => outline && largeOutlineCovers(outline, latitude, longitude);
    expect(covers(27.5000004, 81)).toBe(true);
    expect(covers(27.5000002, 81)).toBe(true);
    expect(covers(27.5000005, 81)).toBe(false);
    expect(covers(27, 81.50000004)).toBe(true);
    expect(covers(27, 81.50000005)).toBe(false);
  });

  it.each([
    ['a ring that is not closed', polygonFile([AROUND_LUCKNOW, OPEN_RING])],
    ['a circle', polygonFile([AROUND_LUCKNOW], '<circle>20,78 10</circle>')],
    ['a ring over the point limit', polygonFile([AROUND_LUCKNOW, circle(100_001)])]
  ])('is not complete with %s', (_name, xml) => {
    const outline = parseLargeOutline(xml, LIMIT);
    expect(outline?.rings).toHaveLength(1);
    expect(outline?.isComplete).toBe(false);
  });

  it('reads a ring of exactly 100,000 points', () => {
    expect(parseLargeOutline(polygonFile([circle(100_000)]), LIMIT)).toMatchObject({ isComplete: true, rings: { length: 1 } });
  });

  it('keeps exactly 750,000 points and 256 rings, and says when it cut', () => {
    // Short points, so that the text of 750,000 of them is quick to read. The first one makes each ring another text.
    const ringOf = (index: number, count: number): string => `${index},70 ${'1,71 '.repeat(count - 2)}${index},70`;
    const full = [...Array.from({ length: 7 }, (_, index) => ringOf(index, 100_000)), ringOf(8, 50_000)];
    const points = (outline?: LargeOutline): number => outline?.rings.reduce((sum, ring) => sum + ring.points.length / 2, 0) ?? 0;
    const exact = readLargeOutline(polygonFile(full), 100_000_000);
    expect([points(exact.outline), exact.outline?.isComplete, exact.isTrimmed]).toEqual([750_000, true, false]);
    // One point more than there is room for.
    const oneOver = readLargeOutline(polygonFile([...full.slice(0, 7), ringOf(8, 50_001)]), 100_000_000);
    expect([points(oneOver.outline), oneOver.isTrimmed]).toEqual([700_000, true]);
    const over = readLargeOutline(polygonFile([...full, AROUND_LUCKNOW]), 100_000_000);
    expect([points(over.outline), over.outline?.isComplete, over.isTrimmed]).toEqual([750_000, false, true]);

    const many = Array.from({ length: 257 }, (_, index) => `1,${index / 10} 1,79 2,79 1,${index / 10}`);
    const whole = readLargeOutline(polygonFile(many.slice(0, 256)), LIMIT);
    expect([whole.outline?.rings.length, whole.outline?.isComplete, whole.isTrimmed]).toEqual([256, true, false]);
    const cut = readLargeOutline(polygonFile(many), LIMIT);
    expect([cut.outline?.rings.length, cut.outline?.isComplete, cut.isTrimmed]).toEqual([256, false, true]);
  });

  it('refuses a body over its limit and one that is no such file', () => {
    expect(() => parseLargeOutline(polygonFile([AROUND_LUCKNOW]), 20)).toThrow('CAP document too large');
    expect(() => parseLargeOutline('<html></html>', LIMIT)).toThrow('unexpected shape');
  });

  it('joins the drawings of two copies, complete only when both are', () => {
    const first = parseLargeOutline(polygonFile([AROUND_LUCKNOW]), LIMIT);
    const second = parseLargeOutline(polygonFile([AROUND_PATNA]), LIMIT);
    expect(joinLargeOutlines(first, first)).toBe(first);
    expect(joinLargeOutlines(first, second)).toMatchObject({ isComplete: true, rings: { length: 2 } });
    expect(joinLargeOutlines(undefined, second)).toMatchObject({ isComplete: false, rings: { length: 1 } });

    const copy = (largeOutline: typeof first, linkedPolygonUrl: string): NationalCapWarning =>
      ({ areaDesc: [], polygons: [], references: [], polygonUnavailable: true, linkedPolygonUrl, largeOutline }) as unknown as NationalCapWarning;
    const merged = mergeCapCopies(copy(undefined, 'u1'), copy(second, 'u2'));
    expect(merged.largeOutline?.rings).toHaveLength(1);
    expect(merged.largeOutline?.isComplete).toBe(false);
    expect(merged.polygonUnavailable).toBe(true);
  });
});
