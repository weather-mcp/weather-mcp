/**
 * A CAP `parameter` or `polygon` that CDATA splits (plan-cap-split-values). The XML parser trims each piece
 * before it joins them, so `1; Gre <![CDATA[en]]>; Minor` read as green, which is no warning, and
 * `… 1 <![CDATA[0,10]]>` closed a ring that the publisher left open. Both take the published text now.
 * No publisher is known to do this. The six lifecycle fields are in `cap-parse-split-values.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { XMLParser } from 'fast-xml-parser';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { readLandslideDocument } from '../../src/services/landslideWarnings.js';
import { parseAwarenessColour, readOutline } from '../../src/services/meteoalarm.js';
import { flattenCapAlert, linkedPolygonUrl, parseCapDocument } from '../../src/utils/capParse.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { CapAlertInfo, NationalCapWarning } from '../../src/types/cap.js';
import { ID, landslideXml, landslideXmlAll } from '../helpers/landslideFixture.js';
import { capDocument, DOCUMENT_FOLDER, exchange, madeReplies, SAVED_AT } from '../helpers/meteoAlarmShortList.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const alertXml = (blocks: string): string =>
  '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>A</identifier><sender>met@example.org</sender>' +
  `<sent>2026-12-24T08:00:00Z</sent><status>Actual</status><msgType>Alert</msgType>${blocks}</alert>`;
const infoXml = (inner: string): string => `<info><language>en</language><event>Storm</event>${inner}</info>`;
const parameterXml = (value: string, name = 'awareness_level'): string =>
  `<parameter><valueName>${name}</valueName><value>${value}</value></parameter>`;
const areaXml = (inner: string): string => `<area><areaDesc>Zone</areaDesc>${inner}</area>`;
const polygonXml = (text: string): string => `<polygon>${text}</polygon>`;
/** CDATA in a field that is not under test, so that the document is read twice. */
const CDATA_ELSEWHERE = '<web><![CDATA[x]]></web>';

/** The first block, read with and without a place for what cannot be read; `keep` picks the first of these. */
function infoOf(inner: string, keep = false): CapAlertInfo {
  return parseCapDocument(alertXml(infoXml(inner)), undefined, keep).info?.[0] as CapAlertInfo;
}

function warningOf(inner: string, keep = false): NationalCapWarning {
  const doc = parseCapDocument(alertXml(infoXml(inner)), undefined, keep);
  return flattenCapAlert(doc, { preferLanguage: 'en', polygonSource: 'inline' }, 'id') as NationalCapWarning;
}

const level = (value: string | undefined): object => ({ valueName: 'awareness_level', value });

const RING_TEXT = '10,10 10,20 20,20 10,10';
const RING = [[10, 10], [10, 20], [20, 20], [10, 10]];
/** A good ring in two pieces: the first reading makes `10,2020,20` of it and loses it. */
const SPLIT_RING = '10,10 10,20 <![CDATA[20,20 10,10]]>';

describe('a split awareness level', () => {
  it.each([
    ['a space before the CDATA', '1; Gre <![CDATA[en]]>; Minor'],
    ['a space after the CDATA', '<![CDATA[1; Gre]]> en; Minor'],
    ['also with outer space inside the CDATA', '<![CDATA[ 1; Gre]]> en; Minor']
  ])('is no green: %s', (_name, value) => {
    const { parameter } = infoOf(parameterXml(value));
    expect(parameter).toEqual([level('1; Gre en; Minor')]);
    expect(parseAwarenessColour(parameter?.[0].value)).toBeUndefined();
  });

  it.each([
    ['plain', '1; green; Minor'],
    ['whole in CDATA', '<![CDATA[1; green; Minor]]>'],
    ['whole in CDATA, with space around it', '\n  <![CDATA[1; green; Minor]]> \n'],
    ['split with no space', '1; gr<![CDATA[een; Minor]]>'],
    ['split at a space that both readings keep apart', '1; green; <![CDATA[Minor]]>']
  ])('is still green: %s', (_name, value) => {
    const { parameter } = infoOf(CDATA_ELSEWHERE + parameterXml(value));
    expect(parameter).toEqual([level('1; green; Minor')]);
    expect(parseAwarenessColour(parameter?.[0].value)).toBe('green');
  });

  it.each([
    ['alone', (text: string) => `<![CDATA[ ${text} ]]>`],
    ['with a line break around the CDATA', (text: string) => `\n<![CDATA[ ${text} ]]>\n`]
  ])('keeps space that stands inside the CDATA at the ends, as before, %s', (_name, padded) => {
    expect(infoOf(parameterXml(padded('1; green; Minor'), padded('awareness_level'))).parameter).toEqual([
      { valueName: ' awareness_level ', value: ' 1; green; Minor ' }
    ]);
  });

  it('gives a split name as published, after an entry of the joined name that nobody can read', () => {
    expect(infoOf(parameterXml('1; green; Minor', 'awareness_ <![CDATA[level]]>')).parameter).toEqual([
      level(''),
      { valueName: 'awareness_ level', value: '1; green; Minor' }
    ]);
  });

  const LINKS = ['https://a.example/1', 'https://a.example/2'];
  const SPLIT_LINK = parameterXml(LINKS[0], 'Polygon <![CDATA[URL]]>');
  it('leaves every other split name joined, so a link that was not read takes the place of none', () => {
    const both = infoOf(SPLIT_LINK + parameterXml(LINKS[1], 'Polygon URL'));
    expect(both.parameter?.map(({ valueName }) => valueName)).toEqual(['PolygonURL', 'Polygon URL']);
    expect(linkedPolygonUrl(both)).toBe(LINKS[1]);
    expect(linkedPolygonUrl(infoOf(SPLIT_LINK))).toBeUndefined();
  });

  it('is found in the second block and the second parameter, each after an empty one', () => {
    const blocks = '<info/>' + infoXml(`<parameter/>${parameterXml('2; yellow; x')}${parameterXml('1; Gre <![CDATA[en]]>; Minor')}`);
    expect(parseCapDocument(alertXml(blocks)).info?.map(({ parameter }) => parameter)).toEqual([
      [level('2; yellow; x'), level('1; Gre en; Minor')]
    ]);
  });

  it.each([
    ['an attribute on the parameter', `<parameter x="1"><valueName>awareness_level</valueName><value>1; Gre <![CDATA[en]]></value></parameter>`, [level('1; Gre en')]],
    ['an attribute on the value', `<parameter><valueName>awareness_level</valueName><value x="1">1; Gre <![CDATA[en]]></value></parameter>`, [level(undefined)]],
    ['an attribute on the name', `<parameter><valueName x="1">awareness_ <![CDATA[level]]></valueName><value>v</value></parameter>`, [{ value: 'v' }]],
    ['a child in the value', `<parameter><valueName>awareness_level</valueName><value>1; <b/> <![CDATA[green]]></value></parameter>`, [level(undefined)]],
    ['a processing instruction in the value', parameterXml('1; Gre <?p x?>en; Minor'), [level(undefined)]],
    ['a repeated value', `<parameter><valueName>awareness_level</valueName><value>a <![CDATA[b]]></value><value>c</value></parameter>`, [level(undefined)]],
    ['a parameter that is only text', '<parameter>a <![CDATA[b]]></parameter>', []]
  ])('%s', (_name, xml, expected) => {
    expect(infoOf(xml).parameter).toEqual(expected);
  });
});

describe.each([true, false])('a split polygon, with a place kept for what cannot be read: %s', keep => {
  it.each([
    ['closed only by the first reading, in the last number', '10,10 10,20 20,20 1 <![CDATA[0,10]]>', '10,10 10,20 20,20 1 0,10'],
    ['closed only by the first reading, after the comma', '1,1 1,2 2,2 1, <![CDATA[1]]>', '1,1 1,2 2,2 1, 1']
  ])('%s', (_name, text, published) => {
    expect(infoOf(areaXml(polygonXml(text)), keep).area?.[0].polygon).toEqual([published]);
    expect(warningOf(areaXml(polygonXml(text)), keep)).toMatchObject({ polygons: [], polygonUnavailable: true, ringsDropped: 1 });
  });

  it.each([
    ['good as published', SPLIT_RING],
    ['with outer space inside the CDATA', '<![CDATA[ 10,10 10,20]]> 20,20 10,10']
  ])('%s: a ring that proves a match, and never a miss', (_name, text) => {
    const { area } = infoOf(areaXml(polygonXml(text)), keep);
    expect(area?.[0].polygon).toEqual([RING_TEXT, '']);
    expect(readOutline(area ?? [])).toEqual({ rings: [RING], complete: false });
    expect(warningOf(areaXml(polygonXml(text)), keep)).toMatchObject({ polygons: [RING], polygonUnavailable: true, ringsDropped: 1 });
  });

  it.each([
    ['plain', RING_TEXT],
    ['whole in CDATA', `<![CDATA[${RING_TEXT}]]>`],
    ['whole in CDATA, with a line break around it', `\n<![CDATA[${RING_TEXT}]]>\n`],
    ['whole in CDATA, with space inside it', `<![CDATA[ ${RING_TEXT} ]]>`],
    ['split with no space', '10,10 10,20 20,2<![CDATA[0 10,10]]>'],
    ['split with a space on both sides', '10,10 10,20 <![CDATA[ 20,20 10,10]]>'],
    ['split with a line break and a space', '10,10 10,20\n<![CDATA[ 20,20 10,10]]>'],
    ['split with a space inside the CDATA and two after it', '<![CDATA[10,10 10,20 ]]>  20,20 10,10']
  ])('is a whole outline as before: %s', (_name, text) => {
    const warning = warningOf(CDATA_ELSEWHERE + areaXml(polygonXml(text)), keep);
    expect(warning.polygons).toEqual([RING]);
    expect(warning).not.toHaveProperty('polygonUnavailable');
    expect(warning).not.toHaveProperty('ringsDropped');
  });

  // What stands beside the ring leaves no trace on the national path, so the recovered ring must carry the doubt.
  const unreadable = '<polygon x="1">1,1 1,2 2,2 1,1</polygon>';
  const circle = '<circle>30,30 5</circle>';
  it.each([
    ['a polygon with an attribute', areaXml(polygonXml(SPLIT_RING) + unreadable)],
    ['a circle', areaXml(polygonXml(SPLIT_RING) + circle)],
    ['a polygon with an attribute, in a second area', areaXml(polygonXml(SPLIT_RING)) + areaXml(unreadable)],
    ['a circle, in a second area', areaXml(polygonXml(SPLIT_RING)) + areaXml(circle)]
  ])('a recovered ring beside %s', (_name, areas) => {
    expect(warningOf(areas, keep)).toMatchObject({ polygons: [RING], polygonUnavailable: true });
  });

  it('a recovered ring above the default point limit, on a feed with a higher one', () => {
    const points = Array.from({ length: 10_001 }, (_, i) => `10,${i / 1000}`).join(' ');
    const inner = areaXml(polygonXml(`10,0 <![CDATA[${points}]]> 10,0`));
    const doc = parseCapDocument(alertXml(infoXml(inner)), undefined, keep);
    const warning = flattenCapAlert(doc, { preferLanguage: 'en', polygonSource: 'inline', maxPointsPerRing: 50_000 }, 'mx');
    expect(warning?.polygons.map(ring => ring.length)).toEqual([10_003]);
    expect(warning?.polygonUnavailable).toBe(true);
  });
});

describe('a split polygon among others', () => {
  it('is found in the second area and polygon, after an empty area and an empty polygon', () => {
    const inner = `<area/>${areaXml('')}${areaXml(`<polygon/>${polygonXml('1,1 1,2 2,2 1,1')}${polygonXml(SPLIT_RING)}`)}`;
    const texts = ['', '1,1 1,2 2,2 1,1', RING_TEXT, ''];
    expect(infoOf(inner, true).area?.map(({ polygon }) => polygon)).toEqual([[], [], texts]);
    expect(infoOf(inner).area?.map(({ polygon }) => polygon)).toEqual([[], texts]);
  });

  it.each([
    ['an attribute on the polygon', areaXml(`<polygon x="1">${SPLIT_RING}</polygon>`), [''], []],
    ['a child in the polygon', areaXml(`<polygon>${SPLIT_RING}<b/></polygon>`), [''], []],
    ['a processing instruction in the polygon', areaXml(polygonXml('10,10 10,20 <?p x?>20,20 10,10')), [''], []],
    ['an attribute on the area', `<area x="1">${polygonXml(SPLIT_RING)}</area>`, [RING_TEXT, ''], [RING_TEXT, '']],
    ['an area that is only text', '<area>a <![CDATA[b]]></area>', [], undefined]
  ])('%s', (_name, xml, kept, dropped) => {
    expect(infoOf(xml, true).area?.[0].polygon).toEqual(kept);
    expect(infoOf(xml).area?.[0]?.polygon).toEqual(dropped);
  });

  it('leaves the event, the name of the area and the geocode as they were', () => {
    const block = infoXml(
      parameterXml('1; Gre <![CDATA[en]]>; Minor') +
        '<area><areaDesc>North <![CDATA[Zone]]></areaDesc><geocode><valueName>EMMA</valueName><value>A <![CDATA[1]]></value></geocode></area>'
    ).replace('<event>Storm</event>', '<event>Heavy <![CDATA[rain]]></event>');
    const info = parseCapDocument(alertXml(block)).info?.[0] as CapAlertInfo;
    expect(info.event).toBe('Heavyrain');
    expect(info.area).toEqual([{ areaDesc: 'NorthZone', polygon: [], geocode: [{ valueName: 'EMMA', value: 'A1' }] }]);
    expect(info.parameter).toEqual([level('1; Gre en; Minor')]);
  });

  it('leaves out nothing and adds nothing where there is no parameter and no area', () => {
    expect(infoOf(CDATA_ELSEWHERE)).toMatchObject({ web: 'x', parameter: [], area: [] });
  });
});

it('a document with a parameter and a polygon and no CDATA is parsed once', () => {
  const parse = vi.spyOn(XMLParser.prototype, 'parse');
  infoOf(parameterXml('1; green; Minor') + areaXml(polygonXml(RING_TEXT)));
  expect(parse).toHaveBeenCalledTimes(1);
  infoOf(parameterXml('1; Gre <![CDATA[en]]>; Minor'));
  expect(parse).toHaveBeenCalledTimes(3);
});

const GREEN = '1; green; Minor';
const ORANGE = '3; Orange; Severe';
const SPLIT_GREEN = '1; Gre <![CDATA[en]]>; Minor';
// The line breaks make the two readings differ, although only in outer space.
const PADDED = '\n<![CDATA[ awareness_level ]]>\n';
const SPLIT_NAME = 'awareness_ <![CDATA[level]]>';

/** Two parameters of one block. Each pair is a warning with the published text, or was one before. */
const PAIRS: Array<[name: string, parameters: string]> = [
  ['a padded green name, then orange', parameterXml(GREEN, PADDED) + parameterXml(ORANGE)],
  ['orange, then a padded green name', parameterXml(ORANGE) + parameterXml(GREEN, PADDED)],
  ['orange under a split name, then green', parameterXml(ORANGE, SPLIT_NAME) + parameterXml(GREEN)],
  ['green under a split name', parameterXml(GREEN, SPLIT_NAME)],
  ['orange in two pieces, then green', parameterXml('3; Ora <![CDATA[nge]]>; Severe') + parameterXml(GREEN)]
];

describe('the answer for the Netherlands', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(SAVED_AT);
  });

  async function answer(parameters: string, event?: string): Promise<string> {
    const plain = parameterXml('2; yellow; Moderate');
    const document = capDocument('a', { event });
    expect(document).toContain(plain);
    const replies = { ...madeReplies(['a']), [`${DOCUMENT_FOLDER}a`]: document.replace(plain, () => parameters) };
    const result = await handleGetAlerts(
      { latitude: 52.11, longitude: 5.18 },
      {} as unknown as NOAAService,
      { get: () => undefined } as unknown as LocationStore,
      {} as unknown as GeocodingService,
      exchange(replies).service,
      undefined,
      nominatimAnswering('nl')
    );
    expect(result).not.toHaveProperty('isError');
    return result.content[0].text;
  }

  it('does not list a level that is green as published', async () => {
    const text = await answer(parameterXml(GREEN));
    expect(text).toContain('1 entry not listed');
    expect(text).not.toContain('Wind a');
  });

  it('names the hazard from a split awareness_type before a real one', async () => {
    const types = parameterXml('1; Wind', 'awareness <![CDATA[_type]]>') + parameterXml('3; Rain', 'awareness_type');
    const text = await answer(parameterXml(ORANGE) + types, 'no text');
    expect(text).toContain('**Wind warning** — Orange');
  });

  it.each([['a split green', parameterXml(SPLIT_GREEN)], ...PAIRS])('lists the warning: %s', async (_name, parameters) => {
    const text = await answer(parameters);
    expect(text).toContain('⚠️ **1 active warning for Netherlands**');
    expect(text).toContain('Wind a');
    expect(text).not.toContain('not listed');
  });
});

describe('a landslide warning of NVE', () => {
  const read = (parameters: string): unknown =>
    readLandslideDocument(
      landslideXmlAll('584701', ORANGE, 'LEVEL').replaceAll(/<parameter>\s*<valueName>awareness_level<\/valueName>\s*<value>LEVEL<\/value>\s*<\/parameter>/g, () => parameters),
      { identifier: ID.orange, title: 't' }
    );

  it('keeps the consequences under a split name before a real one', () => {
    // In place of the document's own, which stands before the level.
    const xml = landslideXmlAll('584701', '<valueName>consequences</valueName>', '<valueName>conse <![CDATA[quences]]></valueName>');
    const real = parameterXml('Other', 'consequences');
    const published = readLandslideDocument(landslideXml('584701'), { identifier: ID.orange, title: 't' });
    const split = readLandslideDocument(xml.replaceAll('<area>', () => `${real}<area>`), { identifier: ID.orange, title: 't' });
    expect(published).toHaveProperty('consequences', expect.stringMatching(/\w/));
    expect(split).toEqual(published);
  });

  it('is not counted when its level is green as published', () => {
    expect(read(parameterXml(GREEN))).toBe('notCounted');
  });

  it.each([['a split green', parameterXml(SPLIT_GREEN)], ...PAIRS])('is a warning: %s', (_name, parameters) => {
    expect(read(parameters)).toMatchObject({ identifier: ID.orange, severity: 'Severe' });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});
