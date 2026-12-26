/**
 * The outlines of MeteoAlarm's Norwegian warnings (plan-norway-point-warnings D3): read for Norway only, from the
 * JSON feed and from the documents of the short list, and never called whole when a part of them is missing.
 * Real service, real axios, answers by path. The Norwegian entries are MeteoAlarm's own, recorded 2026-12-25.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeMeteoAlarmAreas } from '../../src/services/meteoalarm.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { parseCapDocument } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import { placeOf } from '../../src/utils/metAlertsMatch.js';
import { madeWarning } from '../helpers/meteoAlarmAnswer.js';
import { capDocument, documentFolder, exchange, madeReplies, type Exchange } from '../helpers/meteoAlarmShortList.js';

interface Entry {
  alert: { info: Array<Record<string, unknown>> } & Record<string, unknown>;
}
const recorded = JSON.parse(
  readFileSync(new URL('../fixtures/meteoalarm-norway.json', import.meta.url), 'utf8')
) as { inForce: Entry[]; aanaSira: Entry; flood: Entry };

const GOOD = '59,10 60,10 60,11 59,11 59,10';
const GOOD_RING = [[59, 10], [60, 10], [60, 11], [59, 11], [59, 10]];
const INSIDE = [59.5, 10.5] as const;
const OUTSIDE = [65, 14] as const;

beforeEach(() => {
  // One hour before the recorded warning for Aana-Sira ended; the others are in force until 26 December.
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: new Date('2026-12-25T00:00:00Z') });
  for (const level of ['info', 'warn'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const feedOf = (slug: string, ...warnings: unknown[]): Exchange =>
  exchange({ [`/api/v1/warnings/feeds-${slug}`]: JSON.stringify({ warnings }) });
const norwegian = (...warnings: unknown[]): Promise<MeteoAlarmWarning[]> => feedOf('norway', ...warnings).service.getWarnings('no');

/** The recorded entry with other areas in the block that is shown; the Norwegian block keeps its own. */
function withAreas(area: unknown): Entry {
  const [first, ...rest] = recorded.aanaSira.alert.info;
  return { alert: { ...recorded.aanaSira.alert, info: [first, ...rest.map(info => ({ ...info, area }))] } };
}
const outline = async (area: unknown): Promise<Pick<MeteoAlarmWarning, 'rings' | 'outlineComplete'>> => {
  const [warning] = await norwegian(withAreas(area));
  return { rings: warning.rings, outlineComplete: warning.outlineComplete };
};

describe('the JSON feed', () => {
  it('the recorded warning for Aana-Sira has one outline', async () => {
    const [warning] = await norwegian(recorded.aanaSira);
    expect(warning.areaDesc).toEqual(['Aana-Sira - Obrestad']);
    expect(warning.outlineComplete).toBe(true);
    expect(warning.rings).toHaveLength(1);
    const [lat, lon] = warning.rings?.[0][0] ?? [];
    expect(lat).toBeGreaterThan(58);
    expect(lon).toBeLessThan(7);
  });

  it('the same body for Sweden has no new field, and is otherwise equal', async () => {
    const swedish = await feedOf('sweden', recorded.aanaSira).service.getWarnings('se');
    const [{ rings, outlineComplete, ...rest }] = await norwegian(recorded.aanaSira);
    expect([rings?.length, outlineComplete]).toEqual([1, true]);
    expect(Object.keys(swedish[0])).not.toContain('rings');
    expect(Object.keys(swedish[0])).not.toContain('outlineComplete');
    expect(swedish[0]).toStrictEqual(rest);
  });

  it('all nine recorded warnings in force can be read whole', async () => {
    vi.setSystemTime(new Date('2026-12-25T23:56:00Z'));
    const warnings = await norwegian(...recorded.inForce);
    expect(warnings.map(({ outlineComplete }) => outlineComplete)).toEqual(Array.from({ length: 9 }, () => true));
    expect(warnings.map(({ rings }) => rings?.length)).toEqual([1, 1, 3, 1, 2, 1, 1, 3, 2]);
  });

  it.each<[string, unknown, unknown[], boolean]>([
    ['a plain text', [{ areaDesc: 'A', polygon: GOOD }], [GOOD_RING], true],
    ['a list', [{ areaDesc: 'A', polygon: [GOOD, GOOD] }], [GOOD_RING, GOOD_RING], true],
    ['two areas', [{ areaDesc: 'A', polygon: GOOD }, { areaDesc: 'B', polygon: [GOOD] }], [GOOD_RING, GOOD_RING], true],
    ['no polygon', [{ areaDesc: 'A' }], [], false],
    ['a null polygon', [{ areaDesc: 'A', polygon: null }], [], false],
    ['an empty list of polygons', [{ areaDesc: 'A', polygon: [] }], [], false],
    ['an area with an empty list beside a good one', [{ polygon: GOOD }, { polygon: [] }], [GOOD_RING], false],
    ['no area', [], [], false],
    ['no list of areas', undefined, [], false],
    ['one that is not closed', [{ polygon: '59,10 60,10 60,11 59,11' }], [], false],
    ['one good and one bad', [{ polygon: [GOOD, 'x'] }], [GOOD_RING], false],
    ['one good and one that is no text', [{ polygon: [GOOD, { '#text': GOOD }] }], [GOOD_RING], false],
    ['one good area and one without an outline', [{ polygon: GOOD }, { areaDesc: 'B' }], [GOOD_RING], false],
    ['one good area and a null one', [{ areaDesc: 'A', polygon: GOOD }, null], [GOOD_RING], false],
    ['one that encloses no area', [{ polygon: '59,10 60,10 61,10 59,10' }], [[[59, 10], [60, 10], [61, 10], [59, 10]]], false]
  ])('%s', async (_name, area, rings, outlineComplete) => {
    expect(await outline(area)).toEqual({ rings, outlineComplete });
  });

  it('a null area, or a list of another kind, does not fail another country either', async () => {
    for (const [area, areaDesc] of [[[null, { areaDesc: 'A' }], ['A']], ['text', []]]) {
      const [warning] = await feedOf('sweden', withAreas(area)).service.getWarnings('se');
      expect(warning.areaDesc).toEqual(areaDesc);
    }
  });

  it('more than 256 outlines: never whole, so never elsewhere', async () => {
    const many = (count: number): object[] => [{ polygon: Array.from({ length: count }, () => GOOD) }];
    expect((await outline(many(256))).outlineComplete).toBe(true);
    const over = await outline(many(257));
    expect(over.rings).toHaveLength(256);
    expect(over.outlineComplete).toBe(false);
    expect(placeOf(over, ...OUTSIDE)).toBe('uncertain');
  });

  it('more than 256 outlines are logged once for a feed, with no place and no text; 256 are not', async () => {
    const many = (count: number): Entry => withAreas([{ areaDesc: 'A', polygon: Array.from({ length: count }, () => GOOD) }]);
    await norwegian(many(256));
    expect(logger.warn).not.toHaveBeenCalled();
    await norwegian(many(257), many(300));
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      ['MeteoAlarm warnings with more outlines than the limit', { service: 'MeteoAlarm', count: 2, maxRings: 256, securityEvent: true }]
    ]);
  });

  it.each<[string, unknown]>([['a text', '65,14 50'], ['a list', ['65,14 50']], ['an unknown form', { x: 1 }]])(
    'a circle as %s beside a polygon is not read, so only a point in the polygon is certain',
    async (_name, circle) => {
      const read = await outline([{ areaDesc: 'A', polygon: GOOD, circle }]);
      expect(read).toEqual({ rings: [GOOD_RING], outlineComplete: false });
      expect([placeOf(read, ...INSIDE), placeOf(read, ...OUTSIDE)]).toEqual(['over', 'uncertain']);
    }
  );

  it.each([[[]], [null]])('circle %j is no circle', async circle => {
    expect(await outline([{ areaDesc: 'A', polygon: GOOD, circle }])).toEqual({ rings: [GOOD_RING], outlineComplete: true });
  });
});

describe('copies of one message', () => {
  const FAR = '65,14 66,14 66,15 65,14';
  const FAR_RING = [[65, 14], [66, 14], [66, 15], [65, 14]];

  it('keep the outlines of both', async () => {
    const warnings = await norwegian(withAreas([{ areaDesc: 'A', polygon: GOOD }]), withAreas([{ areaDesc: 'B', polygon: FAR }]));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ areaDesc: ['A', 'B'], rings: [GOOD_RING, FAR_RING], outlineComplete: true });
  });

  it.each([[[{ areaDesc: 'B' }]], [[{ areaDesc: 'B', polygon: 'x' }]]])('are whole only when both are: %j', async area => {
    const good = withAreas([{ areaDesc: 'A', polygon: GOOD }]);
    for (const order of [[good, withAreas(area)], [withAreas(area), good]]) {
      expect(await norwegian(...order)).toMatchObject([{ rings: [GOOD_RING], outlineComplete: false }]);
    }
  });

  it('together have at most 256 outlines, and are then not whole', () => {
    const half = madeWarning({ rings: Array.from({ length: 200 }, () => [[59, 10]] as const), outlineComplete: true });
    const merged = mergeMeteoAlarmAreas(half, half);
    expect([merged.rings?.length, merged.outlineComplete]).toEqual([256, false]);
  });

  it('of a country whose outlines are not read get no new field', () => {
    expect(Object.keys(mergeMeteoAlarmAreas(madeWarning(), madeWarning()))).toEqual(Object.keys(madeWarning()));
  });
});

describe('the short list', () => {
  const NORWAY = { slug: 'norway', code: 'NO' };
  const area = (polygons: string): string => `<area><areaDesc>Hvaler</areaDesc>${polygons}</area>`;

  /** The warning as it comes from the short list, after a full feed that timed out. */
  async function fromShortList(areas: string): Promise<MeteoAlarmWarning> {
    const replies = madeReplies(['one'], '2026-12-24T23:55:00Z', NORWAY);
    replies['/api/v1/warnings/feeds-norway'] = { code: 'ECONNABORTED' };
    replies[`${documentFolder(NORWAY)}one`] = capDocument('one').replace(/<area>.*<\/area>/, () => areas);
    const list = await exchange(replies).service.getWarnings('no');
    expect(list.listUpdated).toBe('2026-12-24T23:55:00Z');
    expect(list).toHaveLength(1);
    return list[0];
  }

  it('is matched too', async () => {
    const warning = await fromShortList(area(`<polygon>${GOOD}</polygon>`));
    expect(warning).toMatchObject({ areaDesc: ['Hvaler'], rings: [GOOD_RING], outlineComplete: true });
    expect([placeOf(warning, ...INSIDE), placeOf(warning, ...OUTSIDE)]).toEqual(['over', 'elsewhere']);
  });

  it.each([
    ['a second polygon with a child', area(`<polygon>${GOOD}</polygon><polygon><x>${GOOD}</x></polygon>`)],
    ['a second polygon with an attribute', area(`<polygon>${GOOD}</polygon><polygon a="1">${GOOD}</polygon>`)],
    ['an empty second polygon', area(`<polygon>${GOOD}</polygon><polygon/>`)],
    ['a circle beside the polygon', area(`<polygon>${GOOD}</polygon><circle>65,14 50</circle>`)],
    ['two circles in a second area', `${area(`<polygon>${GOOD}</polygon>`)}${area(`<circle>65,14 50</circle><circle>66,14 5</circle>`)}`],
    ['an empty second area', `${area(`<polygon>${GOOD}</polygon>`)}<area/>`],
    ['a second area with no polygon', `${area(`<polygon>${GOOD}</polygon>`)}<area><areaDesc>B</areaDesc></area>`]
  ])('%s: over the point inside the good one, and uncertain outside it', async (_name, areas) => {
    const warning = await fromShortList(areas);
    expect(warning).toMatchObject({ rings: [GOOD_RING], outlineComplete: false });
    expect([placeOf(warning, ...INSIDE), placeOf(warning, ...OUTSIDE)]).toEqual(['over', 'uncertain']);
  });

  it('every other reader of a CAP document still leaves out what it cannot read', () => {
    const document = capDocument('one').replace(
      /<area>.*<\/area>/,
      `${area(`<polygon>${GOOD}</polygon><polygon><x/></polygon><circle>65,14 50</circle>`)}<area/>`
    );
    expect(parseCapDocument(document).info?.[0].area).toEqual([{ areaDesc: 'Hvaler', polygon: [GOOD], geocode: undefined }]);
    expect(parseCapDocument(document, undefined, true).info?.[0].area).toEqual([
      { areaDesc: 'Hvaler', polygon: [GOOD, ''], geocode: undefined, circle: '65,14 50' },
      { polygon: [] }
    ]);
  });
});
