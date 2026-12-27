/**
 * NVE's list with one warning in it twice (plan-small-faults-1229, D7): the second copy only gives its title to a first
 * one that has none to show. Recorded October feed, with planted copies. NVE is not known to send this.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn<(url: string) => Promise<{ status: number; data: string }>>() }));
vi.mock('axios', () => ({ default: { create: () => ({ get: mockGet }) } }));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LandslideWarningsService } from '../../src/services/landslideWarnings.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { MeteoAlarmRequestError, type MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { LANDSLIDE_MAX_ITEMS, readLandslideFeed } from '../../src/utils/landslideWarnings.js';
import { logger } from '../../src/utils/logger.js';
import { readMetAlerts } from '../../src/utils/metAlertsMatch.js';
import { DOKKA, ID, landslideXml } from '../helpers/landslideFixture.js';

const TITLE = 'Varsel om jord- og flomskredfare, gult nivå for deler av Østlandet 24.10.2025';
const FEED = landslideXml('feed-october');
const [YELLOW, ORANGE] = FEED.match(/<item>.*?<\/item>/gs)!;
const NO_TITLE = '';
/** A character of no width, so a title is there and nothing of it can be shown. */
const INVISIBLE = '<title>&#x200B;</title>';
/** NVE's own item for 584699, with another title. */
const copy = (title: string): string => YELLOW.replace(`<title>${TITLE}</title>`, title);
const numbered = (n: number): string => `<item><guid>2.49.0.1.578.1.251024151227.${n}</guid><title>title ${n}</title></item>`;
const feedOf = (...items: string[]): string => FEED.replace(/<item>.*<\/item>/s, () => items.join(''));

describe('readLandslideFeed', () => {
  const read = (...items: string[]): NonNullable<ReturnType<typeof readLandslideFeed>> => readLandslideFeed(feedOf(...items), 512 * 1024)!;

  it('has the planted parts in the recorded feed', () => {
    expect(copy(NO_TITLE)).not.toBe(YELLOW);
    expect(feedOf(YELLOW, ORANGE)).toBe(FEED);
  });

  it.each([
    ['none', NO_TITLE],
    ['an empty one', '<title/>'],
    ['an invisible one', INVISIBLE]
  ])('gives the title of the second copy to a first one with %s, in the first place', (_, title) => {
    const { items } = read(copy(title), ORANGE, YELLOW);
    expect(items.map(({ identifier }) => identifier)).toEqual([ID.yellow, ID.orange]);
    expect(items[0].title).toBe(TITLE);
  });

  it('keeps the first title when both have one', () => {
    expect(read(YELLOW, copy('<title>Another</title>')).items).toEqual([{ identifier: ID.yellow, title: TITLE }]);
    expect(read(YELLOW, copy(INVISIBLE)).items).toEqual([{ identifier: ID.yellow, title: TITLE }]);
  });

  it('makes no title when neither has one', () => {
    const { items } = read(copy(NO_TITLE), copy(NO_TITLE));
    expect(items).toHaveLength(1);
    expect(Object.keys(items[0])).toEqual(['identifier']);
  });

  it('takes the title of the third copy when it is the first', () => {
    expect(read(copy(NO_TITLE), copy(NO_TITLE), YELLOW, copy('<title>Another</title>')).items).toEqual([{ identifier: ID.yellow, title: TITLE }]);
  });

  it('keeps each item with no number', () => {
    const items = ['<item><title>one</title></item>', '<item><title>one</title></item>'];
    expect(read(...items).items).toEqual([{ title: 'one' }, { title: 'one' }]);
  });

  it('gives the title before the cut at the limit', () => {
    const others = Array.from({ length: LANDSLIDE_MAX_ITEMS - 1 }, (_, n) => numbered(n + 1));
    const { items, overLimit } = read(copy(NO_TITLE), ...others, YELLOW, numbered(LANDSLIDE_MAX_ITEMS));
    expect(items).toHaveLength(LANDSLIDE_MAX_ITEMS);
    expect(items[0]).toEqual({ identifier: ID.yellow, title: TITLE });
    expect(overLimit.map(({ title }) => title)).toEqual([`title ${LANDSLIDE_MAX_ITEMS}`]);
  });
});

describe('get_alerts in Norway when MeteoAlarm failed and the document cannot be read', () => {
  const failure = new MeteoAlarmRequestError('MeteoAlarm API server error (status 503)', true, 'refused');

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2025-10-24T16:00:00+02:00') });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** The feed has 584699 only, because any other title would make the answer by itself. */
  async function ask(...items: string[]): Promise<string> {
    mockGet.mockImplementation(async url => {
      if (url.includes('/Cap/Id/')) {
        throw Object.assign(new Error('Request failed with status code 500'), { isAxiosError: true, response: { status: 500 } });
      }
      return { status: 200, data: feedOf(...items) };
    });
    const result = await handleGetAlerts(
      { ...DOKKA, detail: 'standard' },
      {} as unknown as NOAAService,
      { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
      {} as unknown as GeocodingService,
      { getWarnings: async () => Promise.reject(failure) } as unknown as MeteoAlarmService,
      undefined, undefined, undefined, undefined, undefined, 'no', undefined,
      { getWarnings: async () => readMetAlerts({ lastChange: '2025-10-24T13:55:00+00:00', features: [] })! },
      undefined,
      new LandslideWarningsService(),
      { getWarnings: async () => ({ warnings: [], unread: [], notCounted: [], trimmed: false }) }
    );
    expect(result).not.toHaveProperty('isError');
    return result.content.map(({ text }) => text).join('');
  }

  it.each([['no title', NO_TITLE], ['an invisible title', INVISIBLE]])('names the warning when its first copy has %s', async (_, title) => {
    const text = await ask(copy(title), YELLOW);
    expect(text).toContain(TITLE);
    expect(text).not.toMatch(/landslide warning number 584699/i);
    expect(text).not.toContain('✅');
  });

  it('is the error of before when no copy has a title (control)', async () => {
    await expect(ask(copy(NO_TITLE), copy(NO_TITLE))).rejects.toThrow('MeteoAlarm API server error (status 503). This is not an all-clear.');
  });
});
