/** NVE's landslide feed, its dates, and the warnings for a point (src/utils/landslideWarnings.ts), on recorded files. */

import { describe, it, expect } from 'vitest';
import {
  LANDSLIDE_FEED_LINK,
  LANDSLIDE_MAX_ITEMS,
  currentLandslides,
  groupLandslides,
  landslideDates,
  readLandslideFeed
} from '../../src/utils/landslideWarnings.js';
import type { LandslideWarning } from '../../src/types/landslide.js';
import { parseCapPolygon } from '../../src/utils/capParse.js';
import { BERGEN, BODO, DOKKA, ID, landslideXml, type LandslideFile } from '../helpers/landslideFixture.js';

const MAX = 512 * 1024;
const read = (xml: unknown): ReturnType<typeof readLandslideFeed> => readLandslideFeed(xml, MAX);
const at = (iso: string): number => Date.parse(iso);

/** The rings of the first language block of a recorded document. */
function rings(file: LandslideFile): Array<Array<[number, number]>> {
  const block = landslideXml(file).split('</info>')[0];
  return [...block.matchAll(/<polygon>([^<]*)<\/polygon>/g)].map(([, text]) => {
    const ring = parseCapPolygon(text);
    if (!ring) throw new Error(`a ring of ${file} is not readable`);
    return ring;
  });
}

const warning = (fields: Partial<LandslideWarning>): LandslideWarning => ({
  identifier: ID.orange, allExpires: [], norwegianOnly: false, rings: [], outlineComplete: true, ...fields
});
/** 61 to 62 N, 10 to 12 E. */
const SQUARE = [[61, 10], [61, 12], [62, 12], [62, 10], [61, 10]] as const;

describe('landslideDates', () => {
  it.each([
    ['by day', '2025-12-26T11:00:00Z', '2025-12-25', '2025-12-28'],
    ['at 03:00 in Norway, when a warning of yesterday is in force', '2025-12-26T02:00:00Z', '2025-12-25', '2025-12-28'],
    ['late in the evening UTC in winter, when it is the next day in Norway', '2025-12-25T23:30:00Z', '2025-12-25', '2025-12-28'],
    ['late in the evening UTC in summer', '2025-07-01T22:30:00Z', '2025-07-01', '2025-07-04'],
    // 24 hours before 00:30 on 31 March is 23:30 on the 29th, because the 30th had 23 hours.
    ['the night after the clock went forward', '2025-03-30T22:30:00Z', '2025-03-30', '2025-04-02'],
    // 48 hours after 23:30 on 25 October is 22:30 on the 27th, because the 26th had 25 hours.
    ['the night before the clock went back', '2025-10-25T21:30:00Z', '2025-10-24', '2025-10-27'],
    // 24 hours before 23:30 on the 26th is 00:30 on the 26th.
    ['the evening of the day on which the clock went back', '2025-10-26T22:30:00Z', '2025-10-25', '2025-10-28']
  ])('%s', (_, now, from, to) => {
    expect(landslideDates(at(now))).toEqual({ from, to });
  });
});

describe('readLandslideFeed', () => {
  it('reads the number and the title of each item', () => {
    expect(read(landslideXml('feed-october'))).toEqual({
      items: [
        { identifier: ID.yellow, title: 'Varsel om jord- og flomskredfare, gult nivå for deler av Østlandet 24.10.2025' },
        {
          identifier: ID.orange,
          title: 'Varsel om jord- og flomskredfare, oransje nivå for Sør-Aurdal, Etnedal, Nordre Land og Søndre land kommuner 24.10.2025'
        }
      ],
      overLimit: []
    });
    expect(read(landslideXml('feed-december'))?.items.map(({ identifier }) => identifier)).toEqual([ID.december]);
  });

  it('reads the recorded quiet feed as quiet', () => {
    expect(read(landslideXml('feed-quiet'))).toEqual({ items: [], overLimit: [] });
  });

  const QUIET = "<title>Jordskredvarsler for Norge</title>";
  const LINK = `<link>${LANDSLIDE_FEED_LINK}</link>`;
  const quietWith = (from: string, to: string): string => landslideXml('feed-quiet', [from, to]);
  it.each<[string, unknown]>([
    ['an empty body', ''],
    ['an object', {}],
    ['null', null],
    ['a list', []],
    ['a page', '<!DOCTYPE html><html></html>'],
    ['a page with no DOCTYPE', '<html><body/></html>'],
    ['a DOCTYPE', quietWith('<rss ', '<!DOCTYPE rss><rss ')],
    ['damaged XML', quietWith('</channel>', '')],
    ['another root', '<alert/>'],
    ['an empty channel', '<rss version="2.0"><channel/></rss>'],
    ['no link', quietWith(LINK, '')],
    ['the link of the flood service', quietWith('/landslide/', '/flood/')],
    ['two links', quietWith(LINK, LINK + LINK)],
    ['a second channel', quietWith('</rss>', '<channel/></rss>')],
    ['an unknown member of the channel', quietWith(LINK, `${LINK}<ttl>5</ttl>`)],
    ['an error beside the channel', quietWith('</rss>', '<error>maintenance</error></rss>')],
    ['an error in the channel', quietWith(QUIET, `${QUIET}<error/>`)],
    ['an error inside the description', quietWith('</description>', '<error>maintenance</error></description>')],
    ['a repeated title', quietWith(QUIET, QUIET + QUIET)],
    ['text beside the channel', quietWith('</rss>', 'maintenance</rss>')]
  ])('refuses %s', (_, body) => {
    expect(read(body)).toBeUndefined();
  });

  it('refuses an unknown member also beside items, and a body over the limit', () => {
    expect(read(landslideXml('feed-october', [LINK, `${LINK}<error>half</error>`]))).toBeUndefined();
    expect(readLandslideFeed(landslideXml('feed-october'), 2000)).toBeUndefined();
  });

  const guid = (text: string): string => `<guid isPermaLink="false">${text}</guid>`;
  it.each<[string, string]>([
    ['has no attribute', `<guid>${ID.yellow}</guid>`],
    ['has one', guid(ID.yellow)]
  ])('reads a guid that %s', (_, to) => {
    expect(read(landslideXml('feed-october', [guid(ID.yellow), to]))?.items[0].identifier).toBe(ID.yellow);
  });

  it.each<[string, string]>([
    ['is absent', ''],
    ['is empty', '<guid/>'],
    ['stands twice', guid(ID.yellow) + guid(ID.yellow)],
    ['is of another country', guid('2.49.0.1.276.1.251024151227.584699')],
    ['has a path behind it', guid(`${ID.yellow}/../../x`)],
    ['has a text before it', guid(`x${ID.yellow}`)]
  ])('keeps an item whose guid %s, by its title', (_, to) => {
    const feed = read(landslideXml('feed-october', [guid(ID.yellow), to]));
    expect(feed?.items).toHaveLength(2);
    expect(feed?.items[0]).toEqual({ title: 'Varsel om jord- og flomskredfare, gult nivå for deler av Østlandet 24.10.2025' });
  });

  it('keeps an empty item, and one with no title', () => {
    expect(read(landslideXml('feed-december', ['</channel>', '<item/></channel>']))?.items[1]).toEqual({});
    const title = 'Varsel om jord-, sørpe- og flomskredfare, gult nivå for deler av Nordland 25.12.2025';
    expect(read(landslideXml('feed-december', [`<title>${title}</title>`, '<title/>']))?.items).toEqual([{ identifier: ID.december }]);
  });

  it('takes a number that stands twice once', () => {
    const items = read(landslideXml('feed-october', [ID.yellow, ID.orange]))?.items;
    expect(items?.map(({ identifier }) => identifier)).toEqual([ID.orange]);
  });

  it('gives the items past the 40th with their titles', () => {
    const more = Array.from({ length: 39 }, (_, n) =>
      `<item>${guid(`2.49.0.1.578.1.251024151227.${n + 1}`)}<title>title ${n + 1}</title></item>`).join('');
    const feed = read(landslideXml('feed-october', ['</channel>', `${more}</channel>`]));
    expect(LANDSLIDE_MAX_ITEMS).toBe(40);
    expect(feed?.items).toHaveLength(40);
    expect(feed?.overLimit).toEqual([{ identifier: '2.49.0.1.578.1.251024151227.39', title: 'title 39' }]);
  });
});

describe('currentLandslides', () => {
  const END = '2025-12-26T06:59:00+01:00';
  const shown = (now: string, allExpires: LandslideWarning['allExpires']): number =>
    currentLandslides([warning({ allExpires })], at(now)).length;

  it('shows a warning until its own end, at 03:00 and not at 07:00', () => {
    expect(shown('2025-12-26T03:00:00+01:00', [END, END])).toBe(1);
    expect(shown('2025-12-26T06:58:59+01:00', [END, END])).toBe(1);
    expect(shown('2025-12-26T06:59:00+01:00', [END, END])).toBe(0);
    expect(shown('2025-12-26T07:00:00+01:00', [END, END])).toBe(0);
  });

  it.each<[string, LandslideWarning['allExpires']]>([
    ['one language ends later', [END, '2025-12-26T12:00:00+01:00']],
    ['one end is absent', [END, undefined]],
    ['one end is damaged', ['', END]],
    ['one end has no zone', ['2025-12-26T06:59:00', END]],
    ['one end is no date', [END, '2025-02-30T06:59:00+01:00']],
    ['no block has an end', []]
  ])('keeps it when %s', (_, allExpires) => {
    expect(shown('2025-12-26T07:00:00+01:00', allExpires)).toBe(1);
  });
});

describe('groupLandslides', () => {
  const place = (fields: Partial<LandslideWarning>, { latitude, longitude }: typeof DOKKA): string => {
    const groups = groupLandslides([warning(fields)], latitude, longitude, 5);
    const filled = Object.entries(groups).filter(([, list]) => (list as unknown[]).length > 0).map(([name]) => name);
    expect(filled).toHaveLength(1);
    return filled[0];
  };

  it('finds the town that a recorded warning is drawn over', () => {
    const orange = { rings: rings('584701') };
    const yellow = { rings: rings('584699') };
    expect([place(orange, DOKKA), place(yellow, DOKKA)]).toEqual(['over', 'elsewhere']);
    expect([place(orange, BERGEN), place(yellow, BERGEN)]).toEqual(['elsewhere', 'elsewhere']);
    expect([place({ rings: rings('584776') }, BODO), place({ rings: rings('585006') }, BODO)]).toEqual(['over', 'over']);
  });

  it('reads both rings of a warning', () => {
    const two = rings('584691');
    expect(two).toHaveLength(2);
    const inside = two.map(([[lat, lon]]) => ({ latitude: lat, longitude: lon }));
    expect(inside.map(point => place({ rings: two }, point))).toEqual(['over', 'over']);
    expect(place({ rings: two.slice(0, 1) }, inside[1])).not.toBe('over');
  });

  // One degree of latitude is 111.195 km here, so 4.9 km is 0.04407 degrees and 5.1 km is 0.04587.
  it('takes 4.9 km beside an outline as near, and 5.1 km as elsewhere', () => {
    expect(place({ rings: [SQUARE] }, { latitude: 60.95593, longitude: 11 })).toBe('near');
    expect(place({ rings: [SQUARE] }, { latitude: 60.95413, longitude: 11 })).toBe('elsewhere');
    expect(place({ rings: [SQUARE] }, { latitude: 61.5, longitude: 11 })).toBe('over');
  });

  // At 60 N a degree of longitude is half as long as one of latitude (G269): the points are 4.9 and 5.1 km east.
  it.each([[12.088133459238275, 'near'], [12.091730743288817, 'elsewhere']])('measures east of an outline too: %d is %s', (longitude, group) => {
    const ring = [[60, 10], [60, 12], [61, 12], [61, 10], [60, 10]] as const;
    expect(place({ rings: [ring] }, { latitude: 60, longitude })).toBe(group);
  });

  it('asks for a whole outline before the distance', () => {
    const beside = { latitude: 60.95593, longitude: 11 };
    expect(place({ rings: [SQUARE], outlineComplete: false }, beside)).toBe('uncertain');
    expect(place({ rings: [], outlineComplete: false }, beside)).toBe('uncertain');
    expect(place({ rings: [SQUARE], outlineComplete: false }, { latitude: 61.5, longitude: 11 })).toBe('over');
  });

  it('puts the highest level first in each group, and leaves the given list as it was', () => {
    const list = [
      warning({ identifier: 'y', colour: 'yellow', rings: [SQUARE] }),
      warning({ identifier: 'r', colour: 'red', rings: [SQUARE] }),
      warning({ identifier: 'o', colour: 'orange', rings: [SQUARE] })
    ];
    const ids = (group: LandslideWarning[]): string[] => group.map(({ identifier }) => identifier);
    expect(ids(groupLandslides(list, 61.5, 11, 5).over)).toEqual(['r', 'o', 'y']);
    expect(ids(groupLandslides(list, 50, 11, 5).elsewhere)).toEqual(['r', 'o', 'y']);
    expect(ids(list)).toEqual(['y', 'r', 'o']);
  });
});
