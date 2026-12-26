/**
 * A document of NVE with one language only (`readLandslideDocument`): the text that is gone can have ended later, so
 * the warning stays until it leaves NVE's list, and the block says why. Only the end is unknown then: the level and the
 * outline stay. Recorded documents, the real service, and `get_alerts` with an empty list of MeteoAlarm.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn<(url: string) => Promise<{ status: number; data: string }>>() }));
vi.mock('axios', () => ({ default: { create: () => ({ get: mockGet }) } }));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LandslideWarningsService, readLandslideDocument } from '../../src/services/landslideWarnings.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LandslideWarning } from '../../src/types/landslide.js';
import { currentLandslides } from '../../src/utils/landslideWarnings.js';
import { logger } from '../../src/utils/logger.js';
import { floodXml, type FloodFile } from '../helpers/floodFixture.js';
import { BERGEN, DOKKA, ID, landslideXml, type LandslideFile } from '../helpers/landslideFixture.js';
import { warningList } from '../helpers/meteoAlarmAnswer.js';

const AFTER_THE_END = Date.parse('2025-10-25T08:00:00+02:00');

function read(xml: string): LandslideWarning {
  const identifier = /<identifier>([^<]*)/.exec(xml)?.[1] ?? '';
  const result = readLandslideDocument(xml, { identifier, title: 'the title' });
  if (typeof result === 'string') throw new Error(`the document is ${result}`);
  return result;
}
/** The document with the blocks that `keep` accepts. */
function withBlocks(xml: string, keep: (block: string) => boolean): string {
  let left = 0;
  const cut = xml.replace(/<info>.*?<\/info>/gs, block => {
    if (!keep(block)) return '';
    left += 1;
    return block;
  });
  if (left !== 1) throw new Error(`${left} blocks are left`);
  return cut;
}
const english = (block: string): boolean => block.includes('<language>en');
const orange = landslideXml('584701');
const ENGLISH_ONLY = withBlocks(orange, english);
const NORWEGIAN_ONLY = withBlocks(orange, block => !english(block));
const NO_LANGUAGE = ENGLISH_ONLY.replace(/<language>[^<]*<\/language>/, '');

async function answer(xml: string, now: number, point = DOKKA): Promise<string> {
  vi.setSystemTime(now);
  mockGet.mockImplementation(async url => ({
    status: 200,
    data: url.includes('/Cap/Feed/') ? landslideXml('feed-october') : url.endsWith(ID.orange) ? xml : landslideXml('584699')
  }));
  const result = await handleGetAlerts(
    { ...point, detail: 'standard' },
    {} as unknown as NOAAService,
    { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    { getWarnings: async () => warningList([]) } as unknown as MeteoAlarmService,
    undefined, undefined, undefined, undefined, undefined, 'no', undefined,
    { getWarnings: async () => ({ entries: [], trimmed: false, updated: new Date().toISOString() }) },
    undefined,
    new LandslideWarningsService()
  );
  return result.content.map(({ text }) => text).join('');
}

beforeEach(() => {
  vi.useFakeTimers({ now: AFTER_THE_END });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('one language is missing', () => {
  it.each([
    ['the Norwegian one', ENGLISH_ONLY, 'Norwegian'],
    ['the English one', NORWEGIAN_ONLY, 'English'],
    ['one, and the other does not say which it is', NO_LANGUAGE, 'English']
  ])('%s: still listed after the end that is left, with the reason, and no ✅', async (_name, xml, missing) => {
    const warning = read(xml);
    expect(warning).toMatchObject({ allExpires: ['2025-10-25T06:59:00+02:00', undefined], otherExpires: {}, outlineComplete: true, colour: 'orange' });
    expect(currentLandslides([warning], AFTER_THE_END)).toEqual([warning]);

    const text = await answer(xml, AFTER_THE_END);
    expect(text).toContain('⚠️ **NVE landslide warnings for your point: 1** (Orange: 1).');
    expect(text).toContain(`**Expires:** 2025-10-25 06:59 (+02:00)\n**Expires (${missing} text):** not clear, so this warning is still listed\n`);
    expect(text).not.toContain('✅');
  });

  it('with both, the same hour has a ✅ and no such line', async () => {
    const text = await answer(orange, AFTER_THE_END);
    expect(text).toContain('✅');
    expect(text).not.toContain('still listed');
  });

  it('it is not put at a point that it is not drawn over', async () => {
    const text = await answer(ENGLISH_ONLY, AFTER_THE_END, BERGEN);
    expect(text).toContain('**Elsewhere in Norway: 1** (Orange: 1)');
    expect(text).not.toContain('may apply');
    expect(text).not.toContain('✅');
  });

  it('two blocks in one language are not two languages', () => {
    const twice = ENGLISH_ONLY.replace(/<info>.*<\/info>/s, block => block + block);
    expect(read(twice)).toMatchObject({ allExpires: ['2025-10-25T06:59:00+02:00', '2025-10-25T06:59:00+02:00', undefined], otherExpires: {} });
  });

  it.each([
    ['absent', ''],
    ['empty', '<language> </language>'],
    ['repeated', '<language>en-GB</language><language>en-GB</language>']
  ])('the English text twice, the second with its language %s: still listed after the end, with no ✅', async (_name, tag) => {
    const twice = ENGLISH_ONLY.replace(/<info>.*<\/info>/s, block => block + block.replace(/<language>[^<]*<\/language>/, tag));
    expect(twice.match(/<info>/g)).toHaveLength(2);
    expect(read(twice)).toMatchObject({ allExpires: ['2025-10-25T06:59:00+02:00', '2025-10-25T06:59:00+02:00', undefined], otherExpires: {}, colour: 'orange' });

    const text = await answer(twice, AFTER_THE_END);
    expect(text).toContain('⚠️ **NVE landslide warnings for your point: 1** (Orange: 1).');
    expect(text).toContain('**Expires (Norwegian text):** not clear, so this warning is still listed\n');
    expect(text).not.toContain('✅');
  });

  it.each(['nb', 'nn-NO', 'NO'])('a second text in %s is the other language', tag => {
    const xml = orange.replace('<language>no</language>', `<language>${tag}</language>`);
    expect(xml === orange).toBe(false);
    expect(read(xml).allExpires).toHaveLength(2);
    expect(read(xml).otherExpires).toBeUndefined();
  });

  it('the one that is left has no end either: the end of the missing one is still named', () => {
    const noEnd = ENGLISH_ONLY.replace(/<expires>[^<]*<\/expires>/, '');
    expect(read(noEnd).allExpires).toEqual([undefined, undefined]);
    expect(read(noEnd).otherExpires).toEqual({});
  });

  it('a flood warning is kept in the same way', () => {
    for (const keep of [english, (block: string) => !english(block)]) {
      expect(read(withBlocks(floodXml('525543'), keep))).toMatchObject({
        allExpires: ['2023-08-09T06:59:00+02:00', undefined], otherExpires: {}, outlineComplete: true, colour: 'red'
      });
    }
  });
});

it('all recorded documents have both languages, so nothing changes for them', () => {
  const landslides: LandslideFile[] = ['584691', '584699', '584701', '584776', '585006'];
  const floods: FloodFile[] = ['525543', '525537', '525535'];
  for (const xml of [...landslides.map(file => landslideXml(file)), ...floods.map(file => floodXml(file))]) {
    const { allExpires, otherExpires, expires } = read(xml);
    expect(allExpires).toEqual([expires, expires]);
    expect(otherExpires).toBeUndefined();
  }
});
