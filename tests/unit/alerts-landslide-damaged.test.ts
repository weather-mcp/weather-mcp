/**
 * Damaged documents of NVE never give a ✅ and never hide a warning (`readLandslideDocument`, G336): recorded documents,
 * damaged in a repeatable random way, go through the real service and `get_alerts`, and each answer is compared with
 * the one from the document before the damage.
 *
 * One language keeps the end that counts: it gets only damage that a reader can see. A block that is gone without a
 * trace, or that has another valid end, cannot be told from what NVE wrote, so only the other language gets those.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn<(url: string) => Promise<{ status: number; data: string }>>() }));
vi.mock('axios', () => ({ default: { create: () => ({ get: mockGet }) } }));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LandslideWarningsService } from '../../src/services/landslideWarnings.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { logger } from '../../src/utils/logger.js';
import { BERGEN, DOKKA, ID, landslideXml } from '../helpers/landslideFixture.js';
import { warningList } from '../helpers/meteoAlarmAnswer.js';

const END = '2025-10-25T06:59:00+02:00';
const LATER = '2025-10-25T12:00:00+02:00';
/** In force, and after the end that both languages have in the recorded documents. */
const TIMES = ['2025-10-24T16:00:00+02:00', '2025-10-25T08:00:00+02:00'].map(time => Date.parse(time));

interface Case { files: Record<string, string>; now: number; point: typeof DOKKA }

async function answer({ files, now, point }: Case): Promise<string> {
  vi.setSystemTime(now);
  mockGet.mockImplementation(async url => {
    const id = Object.keys(files).find(number => url.endsWith(`/Cap/Id/${number}`));
    return { status: 200, data: id === undefined ? landslideXml('feed-october') : files[id] };
  });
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
  expect(result).not.toHaveProperty('isError');
  return result.content.map(({ text }) => text).join('');
}

/** A repeatable source of numbers (mulberry32). */
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return below => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** Every end of the block, because an earlier damage may have doubled it, and one left over would be a hidden change. */
const endOf = (to: string) => (block: string): string => block.replace(/(?:<expires>[^<]*<\/expires>|<expires\/>)+/, to);
const LEVEL = /<parameter><valueName>awareness_level<\/valueName>.*?<\/parameter>/;
const extraLevel = (value: string, first: boolean) => (block: string): string => block.replace(LEVEL, level => {
  const extra = `<parameter><valueName>awareness_level</valueName><value>${value}</value></parameter>`;
  return first ? extra + level : level + extra;
});
type Damage = [name: string, edit: (block: string) => string];
const VISIBLE: Damage[] = [
  ['a text for the block', () => '<info>x</info>'],
  ['an empty block', () => '<info/>'],
  ['a block with an attribute only', () => '<info x="1"/>'],
  ['a language only', block => `${block.split('</language>')[0]}</language></info>`],
  ['no end', endOf('')],
  ['an empty end', endOf('<expires/>')],
  ['an end without a zone', endOf('<expires>2025-10-25T06:59:00</expires>')],
  ['an end that is no date', endOf('<expires>2025-02-30T06:59:00+01:00</expires>')],
  ['two ends', endOf(`<expires>${END}</expires><expires>${END}</expires>`)],
  ['a much later end', endOf('<expires>2025-10-27T06:59:00+01:00</expires>')],
  ['green first', extraLevel('1; Green; Minor', true)],
  ['green last', extraLevel('1; Green; Minor', false)],
  ['an unreadable level first', extraLevel('x', true)],
  ['no area', block => block.replace(/<area>.*<\/area>/, '')],
  ['a damaged outline', block => block.replaceAll(/<polygon>[^<]*/g, '<polygon>x')]
];
const HIDDEN: Damage[] = [
  ['nothing at all', () => ''],
  ['an earlier end', endOf('<expires>2025-10-24T06:59:00+02:00</expires>')]
];

const FILES = [['584701', ID.orange], ['584699', ID.yellow]] as const;
/** The words by which an answer can name each warning: the two headlines, one of them also the title in the feed. */
const NAMES = FILES.map(([file]) => [...landslideXml(file).matchAll(/<headline>([^<]*)/g)].map(([, text]) => text));
const names = (text: string, at: number): boolean => NAMES[at].some(name => text.includes(name));

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a damaged document of NVE', () => {
  it('is undamaged in the measure: warnings by day, a later end counts, and a ✅ when all have ended', async () => {
    const [orange, yellow] = FILES.map(([file]) => landslideXml(file));
    const files = { [ID.orange]: orange, [ID.yellow]: yellow };
    const day = await answer({ files, now: TIMES[0], point: DOKKA });
    expect([names(day, 0), names(day, 1), day.includes('✅')]).toEqual([true, true, false]);
    const morning = await answer({ files, now: TIMES[1], point: DOKKA });
    expect([names(morning, 0), names(morning, 1), morning.includes('✅')]).toEqual([false, false, true]);
    const later = await answer({ files: { ...files, [ID.orange]: orange.replace(END, LATER) }, now: TIMES[1], point: DOKKA });
    expect([names(later, 0), names(later, 1), later.includes('✅')]).toEqual([true, false, false]);
  });

  // Small enough to stay far below the limit of a test on a busy computer.
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('75 cases, seed %i: no ✅ that was not there, and no warning in force lost', async seed => {
    const pick = numbers(seed);
    let inForceAfterTheUsualEnd = 0;
    for (let round = 0; round < 75; round += 1) {
      const now = TIMES[pick(2)];
      const point = [DOKKA, BERGEN][pick(2)];
      const whole: Record<string, string> = {};
      const damaged: Record<string, string> = {};
      const story: string[] = [];
      for (const [file, id] of FILES) {
        const xml = landslideXml(file);
        const [head, ...rest] = xml.split('<info>');
        const tail = '</alert>';
        const blocks = rest.map(text => `<info>${text.replace(tail, '')}`);
        const keeper = pick(2);
        if (pick(2) === 0) {
          blocks[keeper] = blocks[keeper].replace(END, LATER);
        }
        whole[id] = head + blocks.join('') + tail;
        const changed = blocks.map((block, at) => {
          let text = block;
          for (let times = pick(3); times > 0; times -= 1) {
            const choice = at === keeper ? VISIBLE : [...VISIBLE, ...HIDDEN];
            const [name, edit] = choice[pick(choice.length)];
            story.push(`${file}/${at}: ${name}`);
            text = edit(text);
          }
          return text;
        });
        if (pick(2) === 0) {
          changed.reverse();
          story.push(`${file}: other order`);
        }
        damaged[id] = head + changed.join('') + tail;
      }

      const before = await answer({ files: whole, now, point });
      const after = await answer({ files: damaged, now, point });
      const what = `seed ${seed}, round ${round}, ${new Date(now).toISOString()}: ${story.join(', ')}`;
      if (!before.includes('✅')) {
        expect(after, what).not.toContain('✅');
        inForceAfterTheUsualEnd += now === TIMES[1] ? 1 : 0;
      }
      for (const at of NAMES.keys()) {
        if (names(before, at)) {
          expect(names(after, at), what).toBe(true);
        }
      }
      // The line above the result stays, for a warning over the point and for one that nobody could read.
      if (before.includes('⚠️ **NVE landslide warnings for your point')) {
        expect(after, what).toMatch(/⚠️ \*\*NVE landslide warnings (?:for your point|that could not be read and may apply to your point)/);
      }
      expect(after, what).not.toContain('Not counted');
    }
    expect(inForceAfterTheUsualEnd).toBeGreaterThan(10);
  });
});
