/**
 * The numbers that a cancelled or green message of NVE says are over (`LandslideList.withdrawn`), for landslides and for
 * floods: recorded documents with another marking, by the real service. NVE writes `references` as pairs of number and
 * time, with no sender, unlike the triples of CAP.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn<(url: string) => Promise<{ status: number; data: string }>>() }));
vi.mock('axios', () => ({ default: { create: () => ({ get: mockGet }) } }));

import { CacheConfig } from '../../src/config/cache.js';
import { LandslideWarningsService } from '../../src/services/landslideWarnings.js';
import type { LandslideList } from '../../src/types/landslide.js';
import { logger } from '../../src/utils/logger.js';
import type { NveHazard } from '../../src/utils/landslideWarnings.js';
import { FLOOD_ID, floodXml } from '../helpers/floodFixture.js';
import { ID, landslideXml } from '../helpers/landslideFixture.js';

/** Each document names older ones in its recorded `references`. */
const RECORDED: Record<NveHazard, { id: string; xml: string; feed: string; now: string; old: string[] }> = {
  landslide: {
    id: ID.december, xml: landslideXml('584776'), feed: landslideXml('feed-december'), now: '2025-12-25T12:00:00+01:00',
    old: ['2.49.0.1.578.1.251224134923.584773', '2.49.0.1.578.1.251223131930.584768']
  },
  flood: {
    id: FLOOD_ID.orange, xml: floodXml('525537'), feed: floodXml('feed-august'), now: '2023-08-08T12:00:00+02:00', old: []
  }
};
RECORDED.flood.old = [...(/<references>([^<]*)/.exec(RECORDED.flood.xml)?.[1] ?? '').matchAll(/2\.49[\d.]+/g)].map(([number]) => number);

const [A, B] = ['2.49.0.1.578.1.261227080000.70011', '2.49.0.1.578.1.261227080000.70012'];
const marked = (xml: string, tag: string, value: string): string => {
  const changed = xml.replace(new RegExp(`<${tag}>[^<]*</${tag}>`), `<${tag}>${value}</${tag}>`);
  if (!changed.includes(`<${tag}>${value}</${tag}>`)) throw new Error(`no ${tag}`);
  return changed;
};
const cancelled = (xml: string): string => marked(xml, 'msgType', 'Cancel');
const green = (xml: string): string => xml.replace(/(<valueName>awareness_level<\/valueName>\s*<value>)[^<]*/g, '$11; Green; Minor');

const enabled = CacheConfig.enabled;
beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = enabled;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each<NveHazard>(['landslide', 'flood'])('%s', hazard => {
  const { id, xml, feed, now, old } = RECORDED[hazard];
  /** The service of a feed with the one item, whose document is `document`. */
  function serviceFor(document: string): LandslideWarningsService {
    vi.setSystemTime(Date.parse(now));
    const one = feed.replace(/<item>.*?<\/item>/gs, item => (item.includes(`>${id}<`) ? item : ''));
    mockGet.mockImplementation(async url => ({ status: 200, data: url.includes('/Cap/Feed/') ? one : document }));
    return new LandslideWarningsService({ hazard });
  }
  const read = (document: string): Promise<LandslideList> => serviceFor(document).getWarnings();

  it('a cancelled and an all-green message name the recorded numbers before them, and not the times', async () => {
    expect(old.length).toBeGreaterThan(1);
    for (const change of [cancelled, green]) {
      const list = await read(change(xml));
      expect(list.notCounted).toHaveLength(1);
      expect(list.withdrawn).toEqual(old);
    }
  });

  it('a cancellation with no text names them too', async () => {
    expect((await read(cancelled(xml).replace(/<info>.*<\/info>/s, ''))).withdrawn).toEqual(old);
  });

  it('the hold of a document keeps them', async () => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    const service = serviceFor(cancelled(xml));
    const first = await service.getWarnings();
    expect(await service.getWarnings()).toEqual(first);
    expect(first.withdrawn).toEqual(old);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each<[string, (document: string) => string]>([
    ['a live warning that replaces others', document => marked(document, 'msgType', 'Update')],
    ['a test', document => marked(document, 'status', 'Test')],
    ['a test of a cancellation', document => marked(cancelled(document), 'status', 'Test')],
    ['a green test', document => marked(green(document), 'status', 'Exercise')],
    ['a cancellation with references that hold no number', document => marked(cancelled(document), 'references', 'x y,2026-12-27T08:00:00+01:00 2.49.0.1.578.1.x')],
    ['a document that cannot be read', document => marked(cancelled(document), 'status', 'Gone')]
  ])('%s names none', async (_name, change) => {
    expect(await read(change(xml))).not.toHaveProperty('withdrawn');
  });

  it.each([`${A} ${B}`, `nve@nve.no,${A},2026-12-27T08:00:00+01:00 nve@nve.no,${B},2026-12-27T08:00:00+01:00`, `${A},2026-12-27T08:00:00+01:00 ? ${B} ${A}`])(
    'reads the numbers of %s',
    async references => {
      expect((await read(marked(cancelled(xml), 'references', references))).withdrawn).toEqual([A, B]);
    }
  );
});
