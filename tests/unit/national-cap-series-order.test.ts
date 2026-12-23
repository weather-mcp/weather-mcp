/**
 * Argentina's documents are read one of each series in turn (`interleaveSeries`), so SMN's limit of 180
 * documents in 10 minutes does not leave out one kind of warning as a whole. Only the reading order
 * changes: the counts, the shown order and a read that is not cut are as in index order.
 *
 * Every row drives `getWarnings` (G45). The service is built before the fake timers (G133), which move
 * `Date` and `performance` together (G271). Counts and the 180 are literals (G160). Document bodies are
 * made from the whole file name, so no two documents look like copies of one message.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';

const START = new Date('2026-12-21T18:00:00Z');
const MINUTE = 60_000;
const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const AR = NATIONAL_CAP_FEEDS.ar;
const IN_INDEX_ORDER: NationalCapFeed = { ...AR, interleaveSeries: undefined };

// ---------------------------------------------------------------- the index

const storm = (region: string, n: number): string =>
  `https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_20261221120000_Tormenta_${region}_alertas_alertas_${n}.xml`;
/** As SMN lists it: an `http:` link, which the service asks for over `https:`. */
const heat = (n: number): string => `http://www3.smn.gob.ar/feeds/CAP/oladecalor/${87000 + n}_cap_es.xml`;
const range = (n: number, link: (i: number) => string): string[] => Array.from({ length: n }, (_, i) => link(i));

const item = (link: string): string =>
  `<item><guid>${link}</guid><link>${link}</link><pubDate>Mon, 21 Dec 2026 12:00:00 GMT</pubDate></item>`;
const indexOf = (links: string[]): string => indexXml(links.map(item).join(''));
const indexXml = (items: string): string =>
  `<rss version="2.0"><channel><title>Ultimos Avisos</title><link>${INDEX_URL}</link>${items}</channel></rss>`;

/** The identifier of the document at a link: its file name. */
const idOf = (link: string): string => (link.split('/').pop() ?? '').replace('.xml', '');

function docXml(link: string, identifier = idOf(link)): string {
  return (
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${identifier}</identifier><sender>smn@smn.gob.ar</sender>` +
    `<sent>2026-12-21T06:00:00-03:00</sent><status>Actual</status><msgType>Alert</msgType><scope>Public</scope>` +
    `<info><language>es-AR</language><event>Aviso</event><urgency>Future</urgency><severity>Moderate</severity>` +
    `<certainty>Likely</certainty><expires>2099-01-01T00:00:00-03:00</expires><headline>${identifier}</headline>` +
    `<area><areaDesc>Zona</areaDesc><polygon>-45,-70 -45,-69 -46,-69 -46,-70 -45,-70</polygon></area></info></alert>`
  );
}

// ------------------------------------------------------------- the upstream

let index = '';
/** Documents answered before SMN refuses. */
let allowance = Infinity;
/** Links whose request never ends. */
let silent: ReadonlySet<string> = new Set();
/** A message that a link shares with another one. */
let shared: Record<string, string> = {};
/** Every document request, in order, as the link of the index. */
let asked: string[] = [];

const refusal = (): unknown => ({
  message: 'Request failed with status code 429',
  response: {
    status: 429,
    statusText: 'Too Many Requests',
    data: '',
    headers: {},
    request: { protocol: 'https:', socket: { encrypted: true } }
  }
});

function upstream(url: string): Promise<unknown> {
  if (url === INDEX_URL) return Promise.resolve({ data: index, status: 200 });
  const link = url.replace('https://www3.', 'http://www3.');
  asked.push(link);
  if (silent.has(link)) return new Promise(() => undefined);
  if (allowance <= 0) return Promise.reject(refusal());
  allowance -= 1;
  return Promise.resolve({ data: docXml(link, shared[link]), status: 200 });
}

function serviceFor(feed: NationalCapFeed = AR): NationalCapService {
  vi.useRealTimers();
  const service = new NationalCapService({ feeds: { ar: feed }, now: () => new Date(), backoffJitter: () => 0.5 });
  vi.useFakeTimers();
  vi.setSystemTime(START);
  return service;
}

/** The counts of a result, with the sum rule of `documentOutcomes` checked on the way. */
function counts(result: NationalCapResult): Record<string, number | undefined> {
  const o = result.documentOutcomes;
  if (!o) throw new Error('documentOutcomes missing');
  expect(o.unusable + o.refused + o.unreachable + o.unsettled).toBe(result.unavailableCount);
  return { loaded: o.loaded, unsettled: o.unsettled, unavailable: result.unavailableCount, limited: result.limitedCount };
}

const ids = (result: NationalCapResult): string[] => result.warnings.map(w => w.identifier);
const howMany = (result: NationalCapResult, part: string): number => ids(result).filter(id => id.includes(part)).length;

beforeEach(() => {
  index = '';
  allowance = Infinity;
  silent = new Set();
  shared = {};
  asked = [];
  mockGet.mockReset();
  mockGet.mockImplementation(upstream);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a list longer than the publisher allows', () => {
  const LINKS = [
    ...range(99, n => storm('Patagonia', n)),
    ...range(99, n => storm('Llanura', n)),
    ...range(22, heat)
  ];
  const CUT = { loaded: 180, unsettled: 0, unavailable: 40, limited: 40 };

  beforeEach(() => {
    index = indexOf(LINKS);
    allowance = 180;
  });

  it('reads every heat warning and the same share of each storm series', async () => {
    const result = await serviceFor().getWarnings('ar');
    expect([howMany(result, '_cap_es'), howMany(result, 'Patagonia'), howMany(result, 'Llanura')]).toEqual([22, 79, 79]);
    expect(counts(result)).toEqual(CUT);
    // Shown in the order of the index, not in the order they were read.
    const shown = new Set(ids(result));
    expect(ids(result)).toEqual(LINKS.map(idOf).filter(id => shown.has(id)));
  });

  it('in index order: no heat warning, and the same counts', async () => {
    const result = await serviceFor(IN_INDEX_ORDER).getWarnings('ar');
    expect([howMany(result, '_cap_es'), howMany(result, 'Patagonia'), howMany(result, 'Llanura')]).toEqual([0, 99, 81]);
    expect(counts(result)).toEqual(CUT);
  });

  it('a question after the pause reads exactly the 40 that are missing', async () => {
    const service = serviceFor();
    const first = new Set(ids(await service.getWarnings('ar')));
    asked = [];
    allowance = 180;
    await vi.advanceTimersByTimeAsync(12 * MINUTE);

    const second = await service.getWarnings('ar');
    expect(asked).toHaveLength(40);
    expect(asked.map(idOf).sort()).toEqual(LINKS.map(idOf).filter(id => !first.has(id)).sort());
    expect(ids(second)).toEqual(LINKS.map(idOf));
    expect(counts(second)).toEqual({ loaded: 220, unsettled: 0, unavailable: 0, limited: undefined });
  });
});

describe('a list that is read whole', () => {
  const MIXED = [
    storm('Patagonia', 1), storm('Patagonia', 2), storm('Patagonia', 3), storm('Patagonia', 4), storm('Patagonia', 5),
    storm('Llanura', 1), storm('Llanura', 2), storm('Llanura', 3), storm('Llanura', 4),
    heat(1), heat(2), heat(3)
  ];

  it('the shipped feed asks for one document of each series in turn, and no kind goes first', async () => {
    index = indexOf(MIXED);
    await serviceFor().getWarnings('ar');
    expect(asked).toEqual([0, 5, 9, 1, 6, 10, 2, 7, 11, 3, 8, 4].map(i => MIXED[i]));
  });

  it('the short notices do not go first either', async () => {
    const notice = (n: number): string => `https://ssl.smn.gob.ar/feeds/CAP/avisocortoplazo/2026_12_21_${n}_cap_es.xml`;
    const links = [storm('Patagonia', 1), storm('Patagonia', 2), notice(1), notice(2), heat(1), heat(2)];
    index = indexOf(links);
    await serviceFor().getWarnings('ar');
    expect(asked).toEqual([0, 2, 4, 1, 3, 5].map(i => links[i]));
  });

  it('a feed without the setting asks in index order', async () => {
    index = indexOf(MIXED);
    await serviceFor(IN_INDEX_ORDER).getWarnings('ar');
    expect(asked).toEqual(MIXED);
  });

  it('gives the same result in both orders, also when one message is listed at two links', async () => {
    index = indexOf(MIXED);
    shared = { [MIXED[4]]: 'ONE-MESSAGE', [MIXED[5]]: 'ONE-MESSAGE' };
    const inTurn = await serviceFor().getWarnings('ar');
    const inOrder = await serviceFor(IN_INDEX_ORDER).getWarnings('ar');
    expect(ids(inTurn)).toHaveLength(11);
    expect(inTurn).toEqual(inOrder);
  });

  it('counts positions after a repeated entry and an entry with no link are left out', async () => {
    const [a, b, c, d] = [storm('Patagonia', 1), storm('Patagonia', 2), storm('Llanura', 1), heat(1)];
    index = indexXml(`${item(a)}${item(a)}<item><title>x</title></item>${item(b)}${item(c)}${item(d)}`);
    const result = await serviceFor().getWarnings('ar');
    expect(asked).toEqual([a, c, d, b]);
    expect(ids(result)).toEqual([a, b, c, d].map(idOf));
    expect(result.documentOutcomes?.loaded).toBe(4);
  });
});

describe('a read that does not finish', () => {
  const LINKS = [...range(9, n => storm('Patagonia', n)), ...range(8, n => storm('Llanura', n)), ...range(3, heat)];
  const HANGING = [LINKS[1], LINKS[18]];
  const LOADED = LINKS.filter(link => !HANGING.includes(link)).map(idOf);

  beforeEach(() => {
    index = indexOf(LINKS);
    silent = new Set(HANGING);
  });

  it('a caller whose budget ends gets every loaded warning, and the two open ones are counted', async () => {
    const service = serviceFor();
    const result = runWithToolBudget(10_000, () => service.getWarnings('ar'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ids(await result)).toEqual(LOADED);
    expect(counts(await result)).toEqual({ loaded: 18, unsettled: 2, unavailable: 2, limited: undefined });
  });

  it('so does the 40 s deadline of the refresh', async () => {
    const result = serviceFor().getWarnings('ar');
    await vi.advanceTimersByTimeAsync(40_000);
    expect(ids(await result)).toEqual(LOADED);
    expect(counts(await result)).toEqual({ loaded: 18, unsettled: 2, unavailable: 2, limited: undefined });
  });
});

it('only Argentina reads in this order', () => {
  const set = Object.entries(NATIONAL_CAP_FEEDS).filter(([, feed]) => feed.interleaveSeries !== undefined);
  expect(set.map(([code]) => code)).toEqual(['ar']);
});
