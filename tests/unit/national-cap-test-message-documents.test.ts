/**
 * Messages marked as a test, from the CAP document to the answer of both tools. Whatever is not known for certain about
 * one (its drawing, a further text, its end, what it does to another test) leaves it named, so it never vanishes under a ✅,
 * and it is not counted among the alerts that could not be loaded, unless it has no text or no identifier.
 *
 * New Zealand, where warnings are matched by their drawing, seen from Wellington; and Qatar, one feed for each language.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));
vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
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
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { usePlainFeeds } from '../helpers/plainNationalFeed.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const NOON = Date.parse('2026-09-18T12:00:00Z');
const IN_FORCE = '2026-09-18T12:05:00Z';
const ENDED = '2026-09-18T11:59:00Z';
const LATER = '2026-09-18T18:00:00Z';
const SENT = '2026-09-18T11:00:00Z';

const FAR = '<polygon>-43.8,171.2 -43.8,171.3 -44,171.3 -44,171.2 -43.8,171.2</polygon>';
const HERE = '<polygon>-41,174 -41,175 -42,175 -42,174 -41,174</polygon>';
const CIRCLE_HERE = '<circle>-41.2866,174.7756 10</circle>';

const block = (headline: string, shapes: string, { expires = IN_FORCE, language = 'en', more = '' } = {}): string =>
  `<info><language>${language}</language><event>Wind</event>${more}<headline>${headline}</headline>` +
  `<severity>Severe</severity><expires>${expires}</expires><area><areaDesc>Coast</areaDesc>${shapes}</area></info>`;
/** A test that cancels message 0. */
const cancelAt = (sent: string): Message => ({ blocks: '', msgType: 'Cancel', names: 0, sent });
const EMPTY_BLOCK = '<info><language>en</language></info>';
const ALL_CLEAR = '<responseType>AllClear</responseType>';

interface Message { id?: string; blocks: string; status?: string; msgType?: string; names?: number; bare?: string; sent?: string }
const documentOf = ({ id: ownId, blocks, status = 'Test', msgType = 'Alert', names, bare, sent = SENT }: Message, id: number): string =>
  `<alert><identifier>${ownId ?? id}</identifier><sender>met</sender><sent>${sent}</sent><status>${status}</status>` +
  `<msgType>${msgType}</msgType>${names === undefined ? '' : `<references>met,${names},${SENT}</references>`}${bare === undefined ? '' : `<references>${bare}</references>`}${blocks}</alert>`;
const indexOf = (home: string, links: string[]): string =>
  `<rss version="2.0"><channel><title>x</title><link>${home}</link>` +
  `${links.map((link, n) => `<item><guid>${n}</guid><title>Wind</title><link>${link}</link></item>`).join('')}</channel></rss>`;

let clock = NOON;
let bodies = new Map<string, () => Promise<string> | string>();
const serve = (...messages: Message[]): void => {
  const links = messages.map((_, n) => `https://alerts.metservice.com/cap/${n}`);
  bodies.set(NATIONAL_CAP_FEEDS.nz.indexUrl, () => indexOf('https://www.metservice.com', links));
  messages.forEach((message, n) => bodies.set(links[n], () => documentOf(message, n)));
};

beforeEach(() => {
  clock = NOON;
  bodies = new Map();
  mockGet.mockReset();
  mockGet.mockImplementation(async (url: string) => {
    const body = bodies.get(url);
    if (!body) throw Object.assign(new Error('x'), { response: { status: 404 } });
    return { data: await body(), status: 200 };
  });
  for (const method of ['info', 'warn', 'error'] as const) vi.spyOn(logger, method).mockImplementation(() => undefined);
});

const newService = (): NationalCapService => new NationalCapService({ now: () => new Date(clock) });
const PLACES = { nz: { latitude: -41.2866, longitude: 174.7756 }, qa: { latitude: 25.28, longitude: 51.53 } };

async function answers(code: 'nz' | 'qa', cap: () => NationalCapService = newService): Promise<string[]> {
  const noaa = {} as NOAAService;
  const store = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
  const geocoding = {} as GeocodingService;
  const meteoAlarm = {} as MeteoAlarmService;
  const geoMet = {} as GeoMetService;
  const google = { isKeyAvailable: () => false } as unknown as GoogleWeatherService;
  const texts: string[] = [];
  for (const detail of ['summary', 'standard', 'full'] as const) {
    const args = { ...PLACES[code], detail };
    const direct = await handleGetAlerts(
      args, noaa, store, geocoding, meteoAlarm, geoMet, nominatimAnswering(code), google, cap()
    );
    const summary = await handleGetWeatherSummary(
      { ...args, include: ['alerts'] }, noaa, {} as OpenMeteoService, {} as NCEIService,
      store, geocoding, meteoAlarm, geoMet, nominatimAnswering(code), google, cap()
    );
    texts.push(direct.content[0].text, summary.content[0].text);
  }
  return texts;
}

const named = (count: number, ...headlines: string[]): string =>
  `⚠️ *${count} message${count > 1 ? 's' : ''} in the MetService feed ${count > 1 ? 'are' : 'is'} marked as a test, ` +
  `so ${count > 1 ? 'they are' : 'it is'} not listed as ${count > 1 ? 'warnings' : 'a warning'}` +
  `${headlines.length > 0 ? `: ${headlines.map(headline => `"${headline}"`).join(', ')}` : ''}. Some services`;

async function expectNamed(line: string): Promise<void> {
  for (const text of await answers('nz')) {
    expect(text).toContain(line);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('could not be loaded');
  }
}

describe('a test that could be for this point is named, never lost and never counted as not loaded', () => {
  it.each<[string, Message[], string]>([
    ['a part of its drawing is a circle, and a real warning with the rest of it is in force elsewhere',
      [{ blocks: block('Wind', FAR + CIRCLE_HERE) }, { blocks: block('Wind', FAR), status: 'Actual' }], named(1, 'Wind')],
    ['a second text is drawn here', [{ blocks: block('Wind', FAR) + block('Flood', HERE) }], named(1, 'Wind')],
    ['the first text has ended and the second has not: the name of the second',
      [{ blocks: block('Wind', FAR, { expires: ENDED }) + block('Flood', HERE) }], named(1, 'Flood')],
    ['the end of the second text names no certain moment',
      [{ blocks: block('Wind', FAR, { expires: ENDED }) + block('Flood', HERE, { expires: 'soon' }) }], named(1, 'Flood')],
    ['a translation ends later', [{ blocks: block('Wind', HERE, { expires: ENDED }) + block('Hau', HERE, { language: 'mi' }) }], named(1, 'Hau')],
    ['a translation is drawn here', [{ blocks: block('Wind', FAR) + block('Hau', HERE, { language: 'mi' }) }], named(1, 'Wind')],
    ['an empty text was passed over and the other one has ended',
      [{ blocks: EMPTY_BLOCK + block('Hau', FAR, { language: 'mi', expires: ENDED }) }], named(1)],
    ['an update with no content does not end it',
      [{ blocks: block('Flood', HERE) }, { blocks: EMPTY_BLOCK, msgType: 'Update', names: 0, sent: '2026-09-18T11:03:00Z' }], named(2, 'Flood')],
    ['an empty text stands after one that has ended', [{ blocks: block('Wind', HERE, { expires: ENDED }) + EMPTY_BLOCK }], named(1)],
    ['an empty text stands before one that has ended', [{ blocks: EMPTY_BLOCK + block('Wind', HERE, { expires: ENDED }) }], named(1)],
    ['an <info/> stands after one that has ended', [{ blocks: `${block('Wind', HERE, { expires: ENDED })}<info/>` }], named(1)],
    ['an <info/> stands before one that is drawn elsewhere', [{ blocks: `<info/>${block('Wind', FAR)}` }], named(1, 'Wind')],
    ['a later cancelling test names an identifier that two different tests have',
      [{ id: 'a', blocks: block('Wind', HERE) }, { id: 'a', blocks: block('Flood', HERE), sent: '2026-09-18T11:01:00Z' },
        { blocks: '', msgType: 'Cancel', bare: 'a', sent: '2026-09-18T11:30:00Z' }], named(2, 'Wind', 'Flood')],
    ['a real warning repeats its first text only',
      [{ blocks: block('Wind', FAR) + block('Hau', HERE, { language: 'mi' }) }, { blocks: block('Wind', FAR), status: 'Actual' }], named(1, 'Wind')],
    ['a cancelling test was sent before it', [{ blocks: block('Wind', HERE) }, cancelAt('2026-09-18T10:00:00Z')], named(1, 'Wind')],
    ['a cancelling test was sent at the same moment', [{ blocks: block('Wind', HERE) }, cancelAt(SENT)], named(1, 'Wind')],
    ['a cancelling test has no readable time of issue', [{ blocks: block('Wind', HERE) }, cancelAt('garbage')], named(1, 'Wind')],
    ['a real message that cancels it was sent before it', [{ blocks: block('Wind', HERE) }, { ...cancelAt('2026-09-18T10:00:00Z'), status: 'Actual' }], named(1, 'Wind')],
    ['an update that is drawn elsewhere has no readable time of issue',
      [{ blocks: block('Wind', HERE) }, { blocks: block('Gale', FAR), msgType: 'Update', names: 0, sent: 'garbage' }], named(1, 'Wind')],
    ['it is an all-clear for a message that was sent after it',
      [{ blocks: block('Wind', HERE, { more: ALL_CLEAR }), msgType: 'Update', names: 7, sent: '2026-09-18T10:00:00Z' }], named(1, 'Wind')],
    ['an update with text ends it (control)',
      [{ blocks: block('Flood', HERE) }, { blocks: block('Gale', HERE), msgType: 'Update', names: 0, sent: '2026-09-18T11:03:00Z' }], named(1, 'Gale')],
    ['its end is not after its time of issue', [{ blocks: block('Wind', HERE, { expires: '2026-09-18T10:00:00Z' }) }], named(1, 'Wind')],
    ['it is marked as an all-clear and names no earlier message', [{ blocks: block('Wind', HERE, { more: ALL_CLEAR }) }], named(1, 'Wind')]
  ])('%s', async (_label, messages, line) => {
    serve(...messages);
    await expectNamed(line);
  });

  it('a test with no text at all counts as not loaded, as any such message, and ends no other test', async () => {
    serve({ blocks: block('Flood', HERE) }, { blocks: '', msgType: 'Update', names: 0, sent: '2026-09-18T11:03:00Z' });
    for (const text of await answers('nz')) {
      expect(text).toContain(named(1, 'Flood'));
      expect(text).toContain('1 alert in the MetService feed could not be loaded');
      expect(text).not.toContain('✅');
    }
  });

  it('two copies of one test, and the second has one more empty text: it is named', async () => {
    const wind = block('Wind', FAR);
    serve({ id: 'a', blocks: wind }, { id: 'a', blocks: `${wind}<info/>` });
    for (const text of await answers('nz')) {
      expect(text).toContain('feed is marked as a test');
      expect(text).not.toContain('✅');
    }
  });

  it('a real warning in force repeats it: the warning is listed and no line stands; with another text or drawing both are there', async () => {
    const real = { blocks: block('Wind', HERE), status: 'Actual' };
    for (const [blocks, isNamed] of [
      [block('Wind', HERE), false], [block('Gale', HERE), true], [block('Wind', HERE + FAR), true]
    ] as const) {
      serve({ blocks }, real);
      const result = await newService().getWarnings('nz');
      expect([result.warnings.length, result.testMessages?.length ?? 0]).toEqual([1, isNamed ? 1 : 0]);
      for (const text of await answers('nz')) {
        expect(text.includes('is marked as a test')).toBe(isNamed);
      }
    }
  });
});

describe('a test changes nothing for the real warnings', () => {
  it('one with no text is no target, so the reference of a real Cancel stays clear', async () => {
    serve(
      { blocks: block('Wind', HERE), status: 'Actual' },
      { id: '0', blocks: '', sent: '2026-09-18T11:02:00Z' },
      { blocks: '', status: 'Actual', msgType: 'Cancel', bare: '0', sent: '2026-09-18T11:04:00Z' }
    );
    const result = await newService().getWarnings('nz');
    expect([result.warnings.length, result.unavailableCount]).toEqual([0, 1]);
  });

  it('one with no text is asked for again, and the warning that stands there then is shown', async () => {
    serve({ blocks: '' });
    let reads = 0;
    bodies.set('https://alerts.metservice.com/cap/0', () =>
      documentOf(++reads === 1 ? { blocks: '' } : { blocks: block('Storm', HERE), status: 'Actual' }, 0));
    const answer = await runWithToolBudget(60_000, () => handleGetWeatherSummary(
      { ...PLACES.nz, include: ['air_quality', 'alerts'] }, {} as NOAAService,
      { getAirQuality: () => Promise.reject(new Error('offline')) } as unknown as OpenMeteoService, {} as NCEIService,
      { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore, {} as GeocodingService, {} as MeteoAlarmService,
      {} as GeoMetService, nominatimAnswering('nz'), { isKeyAvailable: () => false } as unknown as GoogleWeatherService, newService()
    ));
    expect(reads).toBe(2);
    expect(answer.content[0].text).toContain('1 active warning matched to your location');
  });
});

describe('a test that is known in full and is not for this point leaves the ✅', () => {
  it.each<[string, Message[]]>([
    ['drawn elsewhere', [{ blocks: block('Wind', FAR) }]],
    ['with a translation of the same end and drawing', [{ blocks: block('Wind', FAR) + block('Hau', FAR, { language: 'mi' }) }]],
    ['its further text has ended', [{ blocks: block('Wind', FAR) + block('Flood', HERE, { expires: ENDED }) }]],
    ['all its texts have ended', [{ blocks: block('Wind', HERE, { expires: ENDED }) + block('Flood', HERE, { expires: ENDED }) }]],
    ['its end was not after its time of issue, a day later', [{ blocks: block('Wind', HERE, { expires: '2026-09-17T10:00:00Z' }), sent: '2026-09-17T11:00:00Z' }]],
    ['a real warning elsewhere repeats it in full', [{ blocks: block('Wind', FAR) }, { blocks: block('Wind', FAR), status: 'Actual' }]],
    ['a cancelling test ends it, with a further text in force',
      [{ blocks: block('Wind', HERE) + block('Flood', HERE) }, { blocks: '', msgType: 'Cancel', names: 0, sent: '2026-09-18T11:03:00Z' }]],
    ['it is an all-clear that names an earlier message', [{ blocks: block('Wind', HERE, { more: ALL_CLEAR }), msgType: 'Update', names: 7, sent: '2026-09-18T11:30:00Z' }]]
  ])('%s', async (_label, messages) => {
    serve(...messages);
    for (const text of await answers('nz')) {
      expect(text).toContain('✅ **No active weather alerts for your location in New Zealand.**');
      expect(text).not.toContain('marked as');
      expect(text).not.toContain('could not be loaded');
    }
  });
});

describe('two language feeds that are not read at the same moment', () => {
  usePlainFeeds('qa');
  const feed = NATIONAL_CAP_FEEDS.qa;
  const arabic = feed.languageFeeds?.[0].indexUrl ?? '';
  const beforeEnd = Date.parse('2026-09-18T12:00:59.999Z');
  const end = '2026-09-18T12:01:00Z';
  const afterEnd = Date.parse('2026-09-18T12:01:00.001Z');

  /** The Arabic index comes late, and the clock is then past `end`. */
  const serveBoth = (english: Message[], arabicMessages: Message[]): void => {
    clock = beforeEnd;
    for (const [index, messages] of [[feed.indexUrl, english], [arabic, arabicMessages]] as const) {
      const links = messages.map((_, n) => index.replace('rss.xml', `doc${n}`));
      bodies.set(index, async () => {
        if (index === arabic) {
          await new Promise(resolve => setTimeout(resolve, 20));
          clock = afterEnd;
        }
        return indexOf(index, links);
      });
      messages.forEach((message, n) => bodies.set(links[n], () => documentOf(message, n)));
    }
  };
  const headlines = async (cap: NationalCapService): Promise<unknown[]> =>
    ((await cap.getWarnings('qa')).testMessages ?? []).map(({ headline }) => headline);

  it('a test that ended meanwhile is not named, as in the next answer', async () => {
    serveBoth([{ blocks: block('Wind', '', { expires: end }) }], [{ blocks: block('Waves', '', { expires: LATER }) }]);
    const cap = newService();
    expect(await headlines(cap)).toEqual(['Waves']);
    expect(await headlines(cap)).toEqual(['Waves']);
  });

  it('a test that a real warning repeated is named when that warning has ended meanwhile', async () => {
    serveBoth(
      [{ blocks: block('Wind', '', { expires: LATER }) }, { blocks: block('Wind', '', { expires: end }), status: 'Actual' }],
      []
    );
    const cap = newService();
    expect(await headlines(cap)).toEqual(['Wind']);
    expect(await headlines(cap)).toEqual(['Wind']);
  });

  it('a feed that was not read is named, and the test of the other one too', async () => {
    serveBoth([{ blocks: block('Wind', '', { expires: LATER }) }], []);
    bodies.set(arabic, () => '<html></html>');
    for (const text of await answers('qa')) {
      expect(text).toContain('"Wind"');
      expect(text).toContain('The Arabic edition of the');
      expect(text).not.toContain('✅');
    }
  });
});
