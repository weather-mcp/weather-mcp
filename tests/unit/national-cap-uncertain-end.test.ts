/**
 * Thailand, the Solomon Islands, Nigeria and Tanzania: a warning whose expiry names no certain moment
 * is listed and has a sentence of its own, and nobody in the country gets an all-clear. The sentence
 * about warnings that are not shown stays for those, and no warning is in both
 * (plan-cap-expiry-reading, D5 and D14 as amended).
 *
 * Drives the real `NationalCapService` on the shipped rows, axios mocked (G70), cache on (G21), clock
 * injected. `Date` reads each uncertain expiry as a moment before `SENT` and before the clock, so a
 * rule that reads it with `Date` ends or miscounts it (G272).
 *
 * The last block holds the note of a feed with `withholdAllClear` beside such an end, and beside an end
 * before the issue: the Solomon Islands, Costa Rica, Madagascar and Botswana.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// CacheConfig reads this at import (G21).
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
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
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { usePlainFeeds } from '../helpers/plainNationalFeed.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

type Code = 'th' | 'sb' | 'ng' | 'tz' | 'cr' | 'mg' | 'bw';
type Detail = 'summary' | 'standard' | 'full';
type Point = { latitude: number; longitude: number };

const SENDER = 'forecaster@example.invalid';
const SENT = '2026-12-24T08:00:00+00:00';
const START_MS = Date.parse('2026-12-24T12:00:00Z');
const MINUTE = 60_000;
const DAMAGED = 'Actu\uFFFDl';
const NO_ZONE = '2026-12-22T10:00:00';
/** `Date` reads 1 December. */
const NO_SUCH_DAY = '2026-11-31T10:00:00Z';
/** A certain moment before `SENT`: this one ends the warning, so only a count can disclose it. */
const BEFORE_SENT = '2026-12-24T06:00:00+00:00';
const LATER = '2026-12-25T00:00:00+00:00';

const INSIDE: Record<Code, Point> = {
  th: { latitude: 13.7563, longitude: 100.5018 },
  sb: { latitude: -9.43, longitude: 159.95 },
  ng: { latitude: 9.06, longitude: 7.5 },
  tz: { latitude: -6.8, longitude: 39.28 },
  cr: { latitude: 9.9281, longitude: -84.0907 },
  mg: { latitude: -18.8792, longitude: 47.5079 },
  bw: { latitude: -24.6282, longitude: 25.9231 }
};
/** Chiang Mai, outside the ring of every document here. */
const OUTSIDE: Point = { latitude: 18.79, longitude: 98.99 };

const PUBLISHER: Record<Code, string> = {
  th: 'TMD',
  sb: 'Solomon Islands Meteorological Service',
  ng: 'NiMet',
  tz: 'Tanzania Meteorological Authority',
  cr: 'IMN',
  mg: 'Météo Madagascar',
  bw: 'Botswana Department of Meteorological Services'
};
const DOC_BASE: Record<Code, string> = {
  th: 'https://www.tmd.go.th/uploads/CAP/en/',
  sb: 'https://cap-sources.s3.amazonaws.com/sb-met-en/',
  ng: 'https://cap-sources.s3.amazonaws.com/ng-nimet-en/',
  tz: 'https://cap-sources.s3.amazonaws.com/tz-tma-en/',
  cr: 'https://cap-sources.s3.amazonaws.com/cr-imn-es/',
  mg: 'https://cap-sources.s3.amazonaws.com/mg-meteo-en/',
  bw: 'https://cap-sources.s3.amazonaws.com/bw-met-en/'
};
const SWAHILI = 'https://cap-sources.s3.amazonaws.com/tz-tma-sw/';

const ONE_UNCERTAIN = (code: Code): string =>
  `⚠️ *The end time of 1 warning in the ${PUBLISHER[code]} feed is not certain, so the warning counts as still in force — this is not an all-clear.*`;
const TWO_UNCERTAIN = (code: Code): string =>
  `⚠️ *The end times of 2 warnings in the ${PUBLISHER[code]} feed are not certain, so the warnings count as still in force — this is not an all-clear.*`;
const ONE_NOT_SHOWN = (code: Code): string =>
  `⚠️ *1 alert in the ${PUBLISHER[code]} feed could not be loaded and is not shown — this is not an all-clear for those alerts.*`;

interface Doc {
  status?: string;
  expires?: string;
  msgType?: string;
  names?: string;
  responseType?: string;
}

function capDoc(id: string, doc: Doc): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>${SENDER}</sender><sent>${SENT}</sent>` +
    `<status>${doc.status ?? 'Actual'}</status><msgType>${doc.msgType ?? 'Alert'}</msgType><scope>Public</scope>` +
    (doc.names === undefined ? '' : `<references>${SENDER},${doc.names},${SENT}</references>`) +
    '<info><language>en</language><category>Met</category><event>Heavy Rain</event>' +
    (doc.responseType === undefined ? '' : `<responseType>${doc.responseType}</responseType>`) +
    '<urgency>Expected</urgency><severity>Severe</severity><certainty>Likely</certainty>' +
    `<expires>${doc.expires ?? LATER}</expires><headline>Headline ${id}</headline><description>Text</description>` +
    '<area><areaDesc>Zone</areaDesc><polygon>13.5,100.3 13.5,100.7 13.9,100.7 13.9,100.3 13.5,100.3</polygon></area>' +
    '</info></alert>'
  );
}

const bodies = new Map<string, string>();
let clock = START_MS;
let warnCalls: () => unknown[][];

function serveFolder(indexUrl: string, base: string, docs: Record<string, Doc | null>): void {
  const items = Object.keys(docs).map(
    id => `<item><guid>${id}</guid><pubDate>Thu, 24 Dec 2026 08:00:00 +0000</pubDate><link>${base}${id}.xml</link></item>`
  );
  bodies.set(
    indexUrl,
    `<rss version="2.0"><channel><title>Alerts</title><link>${indexUrl}</link>${items.join('')}</channel></rss>`
  );
  for (const [id, doc] of Object.entries(docs)) {
    bodies.set(`${base}${id}.xml`, doc === null ? '<html><body>maintenance</body></html>' : capDoc(id, doc));
  }
}

/** `null` is a document that cannot be loaded. Tanzania's Swahili edition is quiet unless it is given. */
function serve(code: Code, docs: Record<string, Doc | null>, swahili: Record<string, Doc | null> = {}): void {
  serveFolder(NATIONAL_CAP_FEEDS[code].indexUrl, DOC_BASE[code], docs);
  if (code === 'tz') serveFolder(`${SWAHILI}rss.xml`, SWAHILI, swahili);
}

function service(feeds?: Record<string, NationalCapFeed>): NationalCapService {
  return new NationalCapService({ ...(feeds ? { feeds } : {}), now: () => new Date(clock) });
}

const noaa = { getAlerts: async () => ({ features: [] }) } as unknown as NOAAService;
const store = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
const geocoding = {} as unknown as GeocodingService;
const meteoAlarm = {} as unknown as MeteoAlarmService;

async function alerts(
  cap: NationalCapService,
  code: Code,
  point: Point = INSIDE[code],
  detail?: Detail
): Promise<string> {
  const out = await handleGetAlerts(
    { ...point, ...(detail ? { detail } : {}) },
    noaa, store, geocoding, meteoAlarm, undefined, nominatimAnswering(code), undefined, cap
  );
  expect(out).not.toHaveProperty('isError');
  return out.content[0].text;
}

async function summary(cap: NationalCapService, code: Code, point: Point, detail?: Detail): Promise<string> {
  const out = await handleGetWeatherSummary(
    { ...point, include: ['alerts'], ...(detail ? { detail } : {}) },
    noaa, {} as unknown as OpenMeteoService, {} as unknown as NCEIService, store, geocoding, meteoAlarm,
    undefined, nominatimAnswering(code), undefined, cap
  );
  expect(out).not.toHaveProperty('isError');
  return out.content[0].text;
}

/** The contexts of the warns for `reason`. */
function warnsFor(reason: string): unknown[] {
  return warnCalls()
    .map(call => call[1] as Record<string, unknown> | undefined)
    .filter(context => context?.reason === reason);
}

// The rules below hold on any feed; what the shipped entry says itself is in `national-cap-thailand-feed.test.ts`.
usePlainFeeds('th');

beforeEach(() => {
  clock = START_MS;
  bodies.clear();
  mockGet.mockReset();
  mockGet.mockImplementation(async (url: string) => {
    const data = bodies.get(url);
    if (data === undefined) throw new Error(`unexpected URL in test: ${url}`);
    return { data, status: 200 };
  });
  const spy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  warnCalls = () => spy.mock.calls;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const CODES: Code[] = ['th', 'sb', 'ng', 'tz'];

describe.each(CODES)('a warning with an uncertain end, %s', code => {
  it.each([
    ['a time with no zone', NO_ZONE],
    ['a day that does not exist', NO_SUCH_DAY],
    ['a time with no zone that has not come', '2026-12-26T10:00:00'],
    ['text', 'soon']
  ])('%s: it is listed under its own sentence, and nothing is called not shown', async (_name, expires) => {
    serve(code, { a: { expires } });
    const text = await alerts(service(), code);
    const at = text.indexOf(ONE_UNCERTAIN(code));
    expect(at).toBeGreaterThan(-1);
    expect(text.indexOf('**Headline:** Headline a')).toBeGreaterThan(at);
    expect(text).not.toContain('could not be');
    expect(text).not.toContain('✅');
  });

  it('both faults in one document: not shown, and counted once', async () => {
    serve(code, { a: { status: DAMAGED, expires: NO_ZONE } });
    const text = await alerts(service(), code);
    expect(text).toContain(ONE_NOT_SHOWN(code));
    expect(text).not.toContain('not certain');
    expect(text).not.toContain('Headline a');
    expect(text).not.toContain('✅');
    expect(warnsFor('unreadable-status')).toEqual([
      { country: code, count: 1, reason: 'unreadable-status', securityEvent: true }
    ]);
    expect(warnsFor('impossible-expiry')).toEqual([]);
    expect(warnsFor('uncertain-expiry')).toEqual([]);
  });

  it('each fault in its own document: each is counted once, in its own sentence', async () => {
    serve(code, { a: { status: DAMAGED }, b: { expires: NO_ZONE } });
    const text = await alerts(service(), code);
    expect(text).toContain(ONE_NOT_SHOWN(code));
    expect(text).toContain(ONE_UNCERTAIN(code));
    expect(text).toContain('Headline b');
    expect(text).not.toContain('Headline a');
  });

  it('the summary says the same', async () => {
    serve(code, { a: { expires: NO_ZONE } });
    const text = await summary(service(), code, INSIDE[code]);
    expect(text).toContain(ONE_UNCERTAIN(code));
    expect(text).not.toContain('could not be loaded');
    expect(text).not.toContain('✅');
  });
});

describe('Thailand, a point outside the drawn area', () => {
  it('the whole answer: the sentence, no all-clear, and the reason', async () => {
    serve('th', { a: { expires: NO_ZONE } });
    const text = await alerts(service(), 'th', OUTSIDE);
    expect(text).toContain(
      `${ONE_UNCERTAIN('th')}\n\n` +
        'ℹ️ **No alert covering your location among those checked — this is not an all-clear.**\n\n' +
        "*Checked against TMD's public CAP feed — 1 active warning elsewhere in Thailand. " +
        'The end time of 1 warning is not certain, so this is not a full all-clear.*\n'
    );
    expect(text).not.toContain('could not be');
    expect(text).not.toContain('✅');
  });

  it('the summary and every detail level give no all-clear', async () => {
    serve('th', { a: { expires: NO_ZONE } });
    const cap = service();
    for (const text of [
      await summary(cap, 'th', OUTSIDE),
      await alerts(cap, 'th', OUTSIDE, 'summary'),
      await alerts(cap, 'th', OUTSIDE, 'full')
    ]) {
      expect(text).toContain(ONE_UNCERTAIN('th'));
      expect(text).not.toContain('✅');
    }
  });

  it('beside a document that did not load, one that is hidden and one in force: four documents, each once', async () => {
    serve('th', { a: { expires: NO_ZONE }, b: null, c: { expires: BEFORE_SENT }, d: {} });
    const cap = service();
    const result = await cap.getWarnings('th');
    expect(result.warnings.map(warning => warning.identifier)).toEqual(['a', 'd']);
    expect([result.unavailableCount, result.uncertainEndCount]).toEqual([2, 1]);
    const text = await alerts(cap, 'th', OUTSIDE);
    expect(text).toContain('⚠️ *2 alerts in the TMD feed could not be loaded and are not shown');
    expect(text).toContain(ONE_UNCERTAIN('th'));
    expect(text).toContain('ℹ️ **No alert covering your location among those that could be read.**');
    expect(text).toContain(
      '2 active warnings elsewhere in Thailand. The 2 alerts above could not be read and the end time of 1 warning is not certain, so this is not a full all-clear.*'
    );
  });

  it('two such warnings: the plural', async () => {
    serve('th', { a: { expires: NO_ZONE }, b: { expires: NO_SUCH_DAY } });
    const text = await alerts(service(), 'th', OUTSIDE);
    expect(text).toContain(TWO_UNCERTAIN('th'));
    expect(text).toContain('The end times of 2 warnings are not certain, so this is not a full all-clear.');
  });

  it('a cached read says the same with one request, and logs a count and no upstream text each time', async () => {
    serve('th', { a: { expires: 'Sentinel-7731' } });
    const cap = service();
    const first = await alerts(cap, 'th', OUTSIDE);
    clock = START_MS + 4 * MINUTE;
    expect(await alerts(cap, 'th', OUTSIDE)).toBe(first);
    expect(first).toContain(ONE_UNCERTAIN('th'));
    expect(mockGet.mock.calls.filter(call => call[0] === NATIONAL_CAP_FEEDS.th.indexUrl)).toHaveLength(1);
    const context = { country: 'th', count: 1, reason: 'uncertain-expiry', securityEvent: true };
    expect(warnCalls().map(call => call.slice(0, 2))).toEqual([
      ['National CAP warnings with an uncertain expiry listed as in force', context],
      ['National CAP warnings with an uncertain expiry listed as in force', context]
    ]);
    expect(first).not.toContain('Sentinel');
  });

  it('it holds for as long as the warning is listed, also more than 24 hours after sent', async () => {
    serve('th', { a: { expires: NO_ZONE } });
    clock = START_MS + 48 * 60 * MINUTE;
    const text = await alerts(service(), 'th', OUTSIDE);
    expect(text).toContain(ONE_UNCERTAIN('th'));
    expect(text).not.toContain('✅');
  });

  it.each<[string, Record<string, Doc>]>([
    ['a readable Cancel ends it', { a: { expires: NO_ZONE }, c: { msgType: 'Cancel', names: 'a' } }],
    ['it is an all-clear', { a: { expires: NO_ZONE, responseType: 'AllClear', names: 'x' } }],
    ['it is a test', { a: { expires: NO_ZONE, status: 'Test' } }],
    ['the end is certain', { a: {} }]
  ])('no sentence, and the ✅ stays, when %s', async (_name, docs) => {
    serve('th', docs);
    const text = await alerts(service(), 'th', OUTSIDE);
    expect(text).toContain('✅ **No active weather alerts for your location in Thailand.**');
    expect(text).not.toContain('not certain');
    expect(await service().getWarnings('th')).not.toHaveProperty('uncertainEndCount');
  });

  it('control: a feed without the setting keeps its answer', async () => {
    serve('th', { a: { expires: NO_ZONE } });
    const feed: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.th, discloseImpossibleExpiry: undefined };
    const text = await alerts(service({ th: feed }), 'th', OUTSIDE);
    expect(text).toContain('1 active warning elsewhere in Thailand, none covering this point');
    expect(text).not.toContain('not certain');
    expect(warnCalls()).toEqual([]);
  });
});

describe('Tanzania, two language editions', () => {
  it('adds the warnings of both', async () => {
    serve('tz', { a: { expires: NO_ZONE } }, { b: { expires: NO_SUCH_DAY } });
    const text = await alerts(service(), 'tz');
    expect(text).toContain(TWO_UNCERTAIN('tz'));
    expect(text).toContain('Headline a');
    expect(text).toContain('Headline b');
  });
});

const WITHHELD: Array<[Code, string]> = [
  ['sb', 'Solomon Islands'],
  ['cr', 'Costa Rica'],
  ['mg', 'Madagascar'],
  ['bw', 'Botswana']
];
const TOOLS = [['get_alerts', alerts], ['get_weather_summary', summary]] as const;
const DETAILS: Detail[] = ['summary', 'standard', 'full'];

describe.each(WITHHELD)('a feed that leaves warnings out, %s: the note stands beside a doubtful end', (code, country) => {
  const reason = NATIONAL_CAP_FEEDS[code].withholdAllClear ?? 'no reason is set';
  const top =
    `# Weather Alerts — ${country}\n\n` +
    `**Location:** ${INSIDE[code].latitude.toFixed(4)}, ${INSIDE[code].longitude.toFixed(4)}\n\n`;
  const noteAtTop = `${top}⚠️ *${reason} This is not a complete list.*\n\n`;
  const count = (text: string, part: string): number => text.split(part).length - 1;
  /** Of the four, only the Solomon Islands entry discloses a doubtful end. The other three run with the setting too, on a copy. */
  const disclosing = (): NationalCapService =>
    service({ [code]: { ...NATIONAL_CAP_FEEDS[code], discloseImpossibleExpiry: true } });

  describe.each(TOOLS)('%s', (_tool, call) => {
    it.each(DETAILS)('an end that cannot be read, disclosed, at detail %s', async detail => {
      serve(code, { a: { expires: 'soon' } });
      const text = await call(disclosing(), code, INSIDE[code], detail);
      expect(count(text, `${noteAtTop}${ONE_UNCERTAIN(code)}\n\n`)).toBe(1);
      expect(count(text, reason)).toBe(1);
      expect(text).toContain(detail === 'summary' ? 'Severe: 1' : '**Headline:** Headline a');
      expect(text).not.toContain('✅');
    });

    it.each(DETAILS)('an end before the issue, within 24 hours, disclosed, at detail %s', async detail => {
      serve(code, { a: { expires: BEFORE_SENT } });
      const text = await call(disclosing(), code, INSIDE[code], detail);
      expect(count(text, `${noteAtTop}${ONE_NOT_SHOWN(code)}\n\n`)).toBe(1);
      expect(count(text, reason)).toBe(1);
      expect(text).not.toContain('Headline a');
      expect(text).not.toContain('✅');
    });

    it.each(DETAILS)('the shipped entry, both ends, at detail %s', async detail => {
      const discloses = code === 'sb';
      serve(code, { a: { expires: 'soon' } });
      const unreadable = await call(service(), code, INSIDE[code], detail);
      expect(count(unreadable, noteAtTop)).toBe(1);
      expect(count(unreadable, reason)).toBe(1);
      expect(unreadable.includes(ONE_UNCERTAIN(code))).toBe(discloses);
      expect(unreadable).toContain(detail === 'summary' ? 'Severe: 1' : '**Headline:** Headline a');
      expect(unreadable).not.toContain('✅');

      serve(code, { a: { expires: BEFORE_SENT } });
      const early = await call(service(), code, INSIDE[code], detail);
      // Without the setting such a warning has ended, so the answer is the empty one, with the reason in its scope line.
      const quiet =
        `${top}ℹ️ **No active warning found in ${PUBLISHER[code]}'s feed. This is not an all-clear.**\n\n` +
        `*Checked against ${PUBLISHER[code]}'s public CAP feed. ${reason}*\n\n`;
      expect(count(early, discloses ? `${noteAtTop}${ONE_NOT_SHOWN(code)}\n\n` : quiet)).toBe(1);
      expect(count(early, reason)).toBe(1);
      expect(early).not.toContain('✅');
    });
  });
});
