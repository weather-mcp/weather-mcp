/**
 * India's linked file of areas with a part that cannot be read (plan-small-faults-1229, D6): the warning is listed for
 * the country and never counts as elsewhere. The real `NationalCapService` on an axios stub, asked for New Delhi. No
 * recorded file has these forms.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn<(url: string) => Promise<{ status: number; data: string }>>() }));

vi.mock('axios', () => ({
  default: { create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: () => undefined } } })) }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import { parseCapDocument, parseLargeOutline, parsePolygonDocument } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';

const NOW = new Date('2026-08-23T00:00:00Z');
const BASE = 'https://sachet.ndma.gov.in/cap_public_website/';
const INDEX_URL = NATIONAL_CAP_FEEDS.in.indexUrl;
const POLYGON_URL = `${BASE}polygon`;

/** Far from New Delhi. */
const FAR = '<polygon>10,70 10,71 11,71 10,70</polygon>';
const OVER = '28,77 28,78 29,78 29,77 28,77';
const CIRCLE = '<circle>28.61,77.21 50</circle>';

const BODIES: Record<string, string> = {
  [INDEX_URL]:
    '<rss version="2.0"><channel><title>Test</title>' +
    `<item><guid isPermaLink="false">a</guid><link>${BASE}doc</link></item></channel></rss>`,
  [`${BASE}doc`]:
    '<alert><identifier>LP-1</identifier><sender>Test-SDMA</sender><sent>2026-08-23T00:00:00+00:00</sent>' +
    '<status>Actual</status><msgType>Alert</msgType><info><language>en</language><event>Flood Warning</event>' +
    '<severity>Moderate</severity><expires>2099-01-01T00:00:00+00:00</expires><headline>Test headline</headline>' +
    `<parameter><valueName>Polygon URL</valueName><value>${POLYGON_URL}</value></parameter>` +
    '<area><areaDesc>Test District</areaDesc></area></info></alert>'
};

function serve(linked: string, root = 'alert'): NationalCapService {
  const bodies: Record<string, string> = { ...BODIES, [POLYGON_URL]: `<${root}><identifier>p</identifier>${linked}</${root}>` };
  mockGet.mockImplementation(async url => {
    if (bodies[url] === undefined) throw new Error('unexpected URL');
    return { data: bodies[url], status: 200 };
  });
  return new NationalCapService({ feeds: { in: NATIONAL_CAP_FEEDS.in }, now: () => NOW, backoffJitter: () => 0.5 });
}

async function newDelhi(linked: string, root?: string): Promise<string> {
  const result = await handleGetAlerts(
    { latitude: 28.61, longitude: 77.21 },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    {} as unknown as MeteoAlarmService,
    undefined,
    { reverseCountry: async () => 'in' },
    undefined,
    serve(linked, root)
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

const facts = ({ polygons, polygonUnavailable, ringsDropped }: NationalCapWarning): unknown[] =>
  [polygons.length, polygonUnavailable, ringsDropped];

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

it('leaves the ✅ when the one ring is far away (control)', async () => {
  const text = await newDelhi(FAR);
  expect(text).toContain('✅');
  expect(text).toContain('1 active warning elsewhere in India');
});

describe('beside a ring far away', () => {
  it.each([
    ['a polygon with an attribute', `${FAR}<polygon x="1">${OVER}</polygon>`],
    ['a circle', FAR + CIRCLE],
    ['an empty circle', `${FAR}<circle/>`],
    ['a circle inside another element', `${FAR}<area>${CIRCLE}</area>`],
    ['a polygon inside another element', `${FAR}<area><polygon>${OVER}</polygon></area>`],
    ['a polygon with a capital letter', `${FAR}<Polygon>${OVER}</Polygon>`],
    ['a polygon with a prefix inside another element', `${FAR}<area xmlns:c="u"><c:polygon>${OVER}</c:polygon></area>`],
    ['a polygon in a comment', `${FAR}<!-- <polygon>${OVER}</polygon> -->`]
  ])('%s: listed at country level, with no ✅', async (_, linked) => {
    const text = await newDelhi(linked);
    expect(text).not.toContain('✅');
    expect(text).toContain('**Country-level warnings**');
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed');
    expect(text).toContain('Test headline');
    const { warnings } = await serve(linked).getWarnings('in');
    expect(warnings.map(facts)).toEqual([[1, true, 1]]);
  });

  it('is partial again when the file is read from the document cache', async () => {
    const service = serve(FAR + CIRCLE);
    await service.getWarnings('in');
    // Only the list is dropped, so the refresh takes the file from its cache (G7).
    (service as unknown as { cache: { clear(): void } }).cache.clear();
    const { warnings } = await service.getWarnings('in');

    const urls = mockGet.mock.calls.map(([url]) => url);
    expect(urls.filter(url => url === INDEX_URL)).toHaveLength(2);
    expect(urls.filter(url => url === POLYGON_URL)).toHaveLength(1);
    expect(warnings.map(facts)).toEqual([[1, true, 1]]);
  });
});

it('a ring over New Delhi matches, with a circle elsewhere', async () => {
  const text = await newDelhi(`<polygon>${OVER}</polygon><circle>10,70 5</circle>`);
  expect(text).toContain('Test headline');
  expect(text).not.toContain('Country-level warnings');
  expect(text).not.toContain('✅');
});

it('a file with only a circle is read as in v1.119.0', () => {
  expect(parsePolygonDocument(`<alert>${CIRCLE}</alert>`)).toEqual({ rings: [], trimmed: false, failed: 0 });
});

/**
 * The XML parser trims each piece of a text before it joins them, so `1 ` and `0,70` give `10,70`. Each text below
 * is no ring as it was published, and the joined one is a closed ring far from New Delhi.
 */
const SPLIT_RINGS: Array<[string, string]> = [
  ['a first number split by CDATA', '1 <![CDATA[0,70 10,71 11,71 10,70]]>'],
  ['a last number split by CDATA', '10,70 10,71 11,71 10,7 <![CDATA[0]]>'],
  ['a last number split by a processing instruction', '10,70 10,71 11,71 10,7 <?x y?>0'],
  ['a last number with the space inside CDATA', '10,70 10,71 11,71 10,<![CDATA[7]]> <![CDATA[0]]>']
];

describe('a ring that is closed only when its pieces are joined', () => {
  it.each(SPLIT_RINGS)('%s: listed at country level, with no ✅', async (_, ring) => {
    const text = await newDelhi(`<polygon>${ring}</polygon>`);
    expect(text).not.toContain('✅');
    expect(text).toContain('**Country-level warnings**');
    expect(text).toContain('Test headline');
  });

  it.each(SPLIT_RINGS)('%s, beside a good ring: counted as failed by both readers', (_, ring) => {
    const xml = `<alert>${FAR}<polygon>${ring}</polygon></alert>`;
    expect(parsePolygonDocument(xml)).toMatchObject({ rings: [expect.anything()], failed: 1 });
    const { outline } = parseLargeOutline(xml, 1000);
    expect(outline).toMatchObject({ rings: [expect.anything()], isComplete: false });
  });

  it('does not put the warning over a point that only the joined text covers', async () => {
    const text = await newDelhi('<polygon>2 <![CDATA[8,77 28,78 29,78 29,77 28,77]]></polygon>');
    expect(text).toContain('**Country-level warnings**');
    expect(text).not.toContain('✅');
  });
});

describe('a ring that is whole only with its spaces', () => {
  const PAIRS = '28,77 <![CDATA[28,78 29,78]]> 29,77 28,77';

  it('matches a point inside it', async () => {
    const text = await newDelhi(`<polygon>${PAIRS}</polygon>`);
    expect(text).toContain('Test headline');
    expect(text).not.toContain('Country-level warnings');
  });

  it('never leaves a point out, in both readers', () => {
    const xml = `<alert><polygon>${PAIRS}</polygon></alert>`;
    expect(parsePolygonDocument(xml)).toMatchObject({ rings: [expect.anything()], failed: 1 });
    expect(parseLargeOutline(xml, 1000).outline).toMatchObject({ rings: [expect.anything()], isComplete: false });
  });
});

it.each([
  ['one CDATA section around the ring', '<polygon><![CDATA[10,70 10,71 11,71 10,70]]></polygon>'],
  ['a number in two pieces with no space', '<polygon>10,70 10,71 11,71 10,7<![CDATA[0]]></polygon>'],
  ['a stylesheet line above the root', FAR, '<?xml-stylesheet href="a.xsl"?>'],
  ['prefixed polygons', FAR.replace(/polygon/g, 'c:polygon').replace('<c:polygon', '<c:polygon xmlns:c="u"')],
  ['another element with no shape', `${FAR}<sent>2026-08-23T00:00:00+00:00</sent>`]
])('%s: the drawing is still whole', (_, body, head = '') => {
  const xml = `${head}<alert><identifier>p</identifier>${body}</alert>`;
  const ring = [[10, 70], [10, 71], [11, 71], [10, 70]];
  expect(parsePolygonDocument(xml)).toEqual({ rings: [ring], trimmed: false, failed: 0 });
  expect(parseLargeOutline(xml, 1000).outline?.isComplete).toBe(true);
});

it.each(['<circle>1,1 5</circle>', `<area>${FAR}</area>`, `<Polygon>${OVER}</Polygon>`])(
  'a large drawing with %s beside a ring is not whole',
  extra => {
    expect(parseLargeOutline(`<alert>${FAR}${extra}</alert>`, 1000).outline).toMatchObject({ isComplete: false });
  }
);

/** The XML parser takes a name off at its first colon, and its validator lets all of these names through. */
describe('a shape with a damaged prefix', () => {
  it.each([
    ['a circle with an empty prefix', FAR + CIRCLE.replaceAll('circle', ':circle')],
    ['a polygon with an empty prefix beside a circle', FAR.replaceAll('polygon', ':polygon') + CIRCLE],
    ['a polygon with two prefixes', `${FAR}<a:b:polygon>${OVER}</a:b:polygon>`],
    ['a circle with two colons', FAR + CIRCLE.replaceAll('circle', 'a::circle')],
    ['a circle with a part after its name', FAR + CIRCLE.replaceAll('circle', 'circle:a')],
    ['a polygon with U+FEFF in its prefix', `${FAR}<area><a\uFEFF:polygon>${OVER}</a\uFEFF:polygon></area>`],
    ['a polygon with U+FEFF and a letter after its name', `${FAR}<area><polygon\uFEFFx>${OVER}</polygon\uFEFFx></area>`],
    ['a polygon with U+FEFF inside its name', `${FAR}<area><poly\uFEFFgon>${OVER}</poly\uFEFFgon></area>`],
    ['a circle with U+FEFF in its name', `${FAR}<area>${CIRCLE.replaceAll('circle', '\uFEFFcircle')}</area>`],
    ['such a circle inside another element', `${FAR}<area>${CIRCLE.replaceAll('circle', ':circle')}</area>`]
  ])('%s: no ✅, and not whole in both readers', async (_, linked) => {
    const text = await newDelhi(linked);
    expect(text).not.toContain('✅');
    expect(text).toContain('Test headline');
    const xml = `<alert>${linked}</alert>`;
    expect(parsePolygonDocument(xml)).toMatchObject({ rings: [expect.anything()], failed: 1 });
    expect(parseLargeOutline(xml, 1000).outline?.isComplete).toBe(false);
  });

  // Each character that the installed parser lets through there. It cuts a name at some that its validator takes as a part.
  it.each([
    ['at the end of a prefix', 'a', ':polygon'], ['at the start of a name', '', 'polygon'], ['at the end of a name', 'polygon', '']
  ])('counts a shape with any character up to U+FFFF %s', (_, before, after) => {
    const missed: string[] = [];
    let accepted = 0;
    for (let code = 0x80; code <= 0xffff; code++) {
      const name = before + String.fromCharCode(code) + after;
      let failed: number;
      try {
        ({ failed } = parsePolygonDocument(`<alert>${FAR}<b><${name}>${OVER}</${name}></b></alert>`));
      } catch {
        continue;
      }
      accepted += 1;
      if (failed === 0) {
        missed.push(code.toString(16));
      }
    }
    expect(accepted).toBeGreaterThan(50_000);
    expect(missed).toEqual([]);
  });

  it('counts no shape in a longer name', () => {
    expect(parsePolygonDocument(`<alert>${FAR}<polygons>1</polygons><a:circleCount>2</a:circleCount></alert>`).failed).toBe(0);
  });

  it('a polygon with an empty prefix alone is whole', () => {
    expect(parsePolygonDocument(`<alert>${FAR.replaceAll('polygon', ':polygon')}</alert>`).failed).toBe(0);
  });
});

it.each([
  ['', 1], [CIRCLE, 2], [CIRCLE.repeat(2), 2], [`<area>${CIRCLE}</area>`, 2], [`<area>${CIRCLE.repeat(2)}</area>`, 2]
])('a recovered ring and "%s": %i failed', (circles, failed) => {
  const xml = `<alert><polygon>10,70 <![CDATA[10,71]]> 11,71 10,70</polygon>${circles}</alert>`;
  expect(parsePolygonDocument(xml).failed).toBe(failed);
});

/** The parser reads each of these as a root. An `alert` tag after the split text is not the start of the file. */
describe.each([':alert', 'cap:alert', 'alert'])('a split number under the root <%s>', root => {
  it.each([
    ['nothing', ''], ['a tag in a comment', '<!-- <alert> -->'], ['a tag of its own', '<alert/>']
  ])('with %s after it: no ✅, and no ring in both readers', async (_, after) => {
    const linked = `<polygon>1 <![CDATA[0,70 10,71 11,71 10,70]]></polygon>${after}`;
    const text = await newDelhi(linked, root);
    expect(text).not.toContain('✅');
    expect(text).toContain('Test headline');
    const xml = `<${root}>${linked}</${root}>`;
    expect(parsePolygonDocument(xml).failed).toBe(1);
    // No ring is left, so this counts as a failed read.
    expect(parseLargeOutline(xml, 1000)).toEqual({ isTrimmed: false, isReread: true });
  });
});

it('starts the search for a split before the root only in an area file, and reads a warning document as before', () => {
  const file = (inside: string): string => `<:alert>${inside}<!-- <alert> --></:alert>`;
  // As in v1.144.0: another reading of the status would take this warning out of the answer.
  expect(parseCapDocument(file('<status>Act <![CDATA[ual]]></status><info><headline>Fog</headline></info>'))).toMatchObject({
    status: 'Actual', info: [{ headline: 'Fog' }]
  });
  expect(parsePolygonDocument(file('<polygon>1 <![CDATA[0,70 10,71 11,71 10,70]]></polygon>')).failed).toBe(1);
});
