/**
 * A message of NVE that has no text (`readLandslideDocument`): the marking of a cancellation or a test counts all the
 * same, so its title alone never replaces MeteoAlarm's error. Any other one stays unread. Recorded documents with
 * parts taken out, for landslides and for floods, by the real services and `get_alerts` with MeteoAlarm failing.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn<(url: string) => Promise<{ status: number; data: string }>>() }));
vi.mock('axios', () => ({ default: { create: () => ({ get: mockGet }) } }));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LandslideWarningsService, readLandslideDocument } from '../../src/services/landslideWarnings.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { MeteoAlarmRequestError, type MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { logger } from '../../src/utils/logger.js';
import type { NveHazard } from '../../src/utils/landslideWarnings.js';
import { FLOOD_ID, HONEFOSS, floodXml } from '../helpers/floodFixture.js';
import { ID, landslideXml } from '../helpers/landslideFixture.js';

const RECORDED: Record<NveHazard, { id: string; xml: string; feed: string; quiet: string; now: string }> = {
  landslide: { id: ID.orange, xml: landslideXml('584701'), feed: landslideXml('feed-october'), quiet: landslideXml('feed-quiet'), now: '2025-10-24T12:00:00+02:00' },
  flood: { id: FLOOD_ID.red, xml: floodXml('525543'), feed: floodXml('feed-august'), quiet: floodXml('feed-quiet'), now: '2023-08-08T12:00:00+02:00' }
};
const HAZARDS: NveHazard[] = ['landslide', 'flood'];
const REFERENCES = '<references>nve@nve.no,2.49.0.1.578.1.1,2023-08-07T12:00:00+02:00</references>';

type Text = 'none' | 'empty block' | 'whole';
interface Marking { msgType?: string; status?: string; references?: string; text?: Text }
/** The recorded document with another marking and, when not said otherwise, no `info`. */
function marked(hazard: NveHazard, { msgType = 'Alert', status = 'Actual', references = '', text = 'none' }: Marking): string {
  const bare = RECORDED[hazard].xml
    .replace(/<references>.*?<\/references>/s, '')
    .replace(/<status>[^<]*<\/status>/, `<status>${status}</status>`)
    .replace(/<msgType>[^<]*<\/msgType>/, `<msgType>${msgType}</msgType>${references}`);
  if (!bare.includes(`<msgType>${msgType}</msgType>${references}`) || !bare.includes(`<status>${status}</status>`)) throw new Error('no marking');
  if (text === 'whole') return bare;
  const without = bare.replace(/<info>.*<\/info>/s, text === 'none' ? '' : '<info><language>en-GB</language></info>');
  if (without === bare) throw new Error('no info');
  return without;
}
const read = (hazard: NveHazard, marking: Marking): unknown => {
  const result = readLandslideDocument(marked(hazard, marking), { identifier: RECORDED[hazard].id, title: 'the title' });
  return typeof result === 'string' ? result : 'a warning';
};

/** The feed cut to the one item, its document as given, the other list of NVE quiet, and no weather list. */
async function answer(hazard: NveHazard, marking: Marking): Promise<string> {
  const { id, feed, now } = RECORDED[hazard];
  vi.setSystemTime(Date.parse(now));
  const one = feed.replace(/<item>.*?<\/item>/gs, item => (item.includes(`>${id}<`) ? item : ''));
  mockGet.mockImplementation(async url => {
    const asked: NveHazard = url.includes('/flood/') ? 'flood' : 'landslide';
    if (url.includes('/Cap/Feed/')) return { status: 200, data: asked === hazard ? one : RECORDED[asked].quiet };
    if (url.endsWith(id)) return { status: 200, data: marked(hazard, marking) };
    throw new Error('not asked for in this test');
  });
  const result = await handleGetAlerts(
    { ...HONEFOSS, detail: 'standard' },
    {} as unknown as NOAAService,
    { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    { getWarnings: async () => Promise.reject(new MeteoAlarmRequestError('MeteoAlarm is down', true, 'refused')) } as unknown as MeteoAlarmService,
    undefined, undefined, undefined, undefined, undefined, 'no', undefined,
    { getWarnings: async () => ({ entries: [], trimmed: false, updated: new Date().toISOString() }) },
    undefined,
    new LandslideWarningsService(),
    new LandslideWarningsService({ hazard: 'flood' })
  );
  expect(mockGet.mock.calls.some(([url]) => url.endsWith(id))).toBe(true);
  return result.content.map(({ text }) => text).join('');
}

beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(HAZARDS)('a %s message with no text', hazard => {
  it.each<[string, Marking]>([
    ['a cancellation that names what it cancels', { msgType: 'Cancel', references: REFERENCES }],
    ['the same with an empty block', { msgType: 'Cancel', references: REFERENCES, text: 'empty block' }],
    ['a test', { status: 'Test' }],
    ['a test with an empty block', { status: 'Test', text: 'empty block' }]
  ])('%s is no warning, and the error of MeteoAlarm stands', async (_name, marking) => {
    expect(read(hazard, marking)).toBe('notCounted');
    await expect(answer(hazard, marking)).rejects.toThrow('MeteoAlarm is down. This is not an all-clear.');
  });

  it.each<[string, Marking]>([
    ['an update', { msgType: 'Update', references: REFERENCES }],
    ['an alert', {}],
    ['an alert with an empty block', { text: 'empty block' }],
    ['a cancellation that names nothing', { msgType: 'Cancel' }],
    ['a cancellation with blank references', { msgType: 'Cancel', references: '<references> </references>' }],
    ['a cancellation that names nothing, with an empty block', { msgType: 'Cancel', text: 'empty block' }],
    ['a cancellation with an unreadable status', { msgType: 'Cancel', status: 'Gone', references: REFERENCES }]
  ])('%s is unread, and may apply', async (_name, marking) => {
    expect(read(hazard, marking)).toBe('unread');
    const text = await answer(hazard, marking);
    expect(text).toContain(`⚠️ **1 ${hazard} warning could not be read, so it may apply to your point. This is not an all-clear.**`);
    expect(text).not.toContain('✅');
  });

  it('with a text the marking counts as before, also without references', () => {
    expect(read(hazard, { msgType: 'Cancel', text: 'whole' })).toBe('notCounted');
    expect(read(hazard, { status: 'Test', text: 'whole' })).toBe('notCounted');
    expect(read(hazard, { msgType: 'Update', text: 'whole' })).toBe('a warning');
  });
});
