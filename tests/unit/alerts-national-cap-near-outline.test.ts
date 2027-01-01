/**
 * get_alerts for a national feed that is matched by drawn area: a warning drawn within 5 km of the
 * point is listed as beside it, and then there is no ✅ (plan-outline-margin-national).
 *
 * Every row runs raw documents through the real service on a mocked axios, with a planted clock.
 * The distances are written from 5 km and 111.195 km for a degree, not from the constant of the
 * source, and each limit is asked due north and due east of the edge.
 *
 * The three documents in `national-cap-near-outline/` are MetService's and BMKG's own. Each left out
 * a town that lies 1 to 2 km from its drawn area.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: { create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: vi.fn() } } })) }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';
import { withoutGravestWarnings } from '../helpers/gravestWarnings.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

type Code = 'nz' | 'mx' | 'ar' | 'th' | 'id' | 'sb';
type Detail = 'summary' | 'standard' | 'full';
interface Point {
  latitude: number;
  longitude: number;
}
type Ring = Array<[number, number]>;

const NOW = '2026-12-24T12:00:00Z';
const SENT = '2026-12-24T08:00:00+00:00';
const LATER = '2026-12-25T00:00:00+00:00';

/** In the South Island. */
const POINT: Point = { latitude: -43, longitude: 172 };
const MEXICO: Point = { latitude: 20, longitude: -100 };
const BUENOS_AIRES: Point = { latitude: -34.6, longitude: -58.38 };
const USHUAIA: Point = { latitude: -54.8, longitude: -68.3 };
const BANGKOK: Point = { latitude: 13.75, longitude: 100.5 };

const NOTE = '**Area note:** drawn beside your point, within 5 km, not over it\n';
const HEADING = '**Drawn beside your point:**\n\n';
const ONE_NEAR = '⚠️ **1 active warning drawn within 5 km of your location, not over it**\n\n';
const manyNear = (count: number): string =>
  `⚠️ **${count} active warnings drawn within 5 km of your location, none over it**\n\n`;
const ALSO_NEAR = '⚠️ *1 more warning is drawn within 5 km of this point, listed below.*\n\n';
const alsoNear = (count: number): string => `⚠️ *${count} more warnings are drawn within 5 km of this point, listed below.*\n\n`;
const NAMING = '**Also in force, naming Tierra del Fuego but not drawn over this point:**\n\n';
const HINT_FEED = '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n';
const HINT_LIST = '*Showing standard detail. Use detail="full" to list up to 25 warnings and to add any web link.*\n\n';

const DEGREE_KM = 111.195;
const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** A box whose top edge is `km` south of the point. */
function southOf({ latitude, longitude }: Point, km: number): Ring {
  const top = latitude - km / DEGREE_KM;
  return [
    [top, longitude - 0.5],
    [top, longitude + 0.5],
    [top - 1, longitude + 0.5],
    [top - 1, longitude - 0.5],
    [top, longitude - 0.5]
  ];
}

/** A box whose right-hand edge is `km` west of the point. */
function westOf({ latitude, longitude }: Point, km: number): Ring {
  const right = longitude - km / (DEGREE_KM * Math.cos(radians(latitude)));
  return [
    [latitude - 0.5, right],
    [latitude + 0.5, right],
    [latitude + 0.5, right - 1],
    [latitude - 0.5, right - 1],
    [latitude - 0.5, right]
  ];
}

const around = ({ latitude, longitude }: Point): Ring => southOf({ latitude: latitude + 0.5, longitude }, 0);

interface Doc {
  event: string;
  rings?: Ring[];
  /** A ring as text, for one that cannot be read. */
  extraPolygon?: string;
  severity?: string;
  sent?: string;
  expires?: string;
  description?: string;
  instruction?: string;
  area?: string;
}

function capDocument(doc: Doc, index: number): string {
  const sent = doc.sent ?? SENT;
  const polygons = (doc.rings ?? []).map(ring => ring.map(([lat, lon]) => `${lat.toFixed(7)},${lon.toFixed(7)}`).join(' '));
  if (doc.extraPolygon !== undefined) {
    polygons.push(doc.extraPolygon);
  }
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>near-${index}</identifier><sender>forecaster@example.invalid</sender><sent>${sent}</sent>` +
    '<status>Actual</status><msgType>Alert</msgType><scope>Public</scope>' +
    `<info><category>Met</category><event>${doc.event}</event>` +
    `<urgency>Expected</urgency><severity>${doc.severity ?? 'Severe'}</severity><certainty>Likely</certainty>` +
    `<expires>${doc.expires ?? LATER}</expires><description>${doc.description ?? 'Text.'}</description>` +
    (doc.instruction === undefined ? '' : `<instruction>${doc.instruction}</instruction>`) +
    `<area><areaDesc>${doc.area ?? `Zone ${doc.event}`}</areaDesc>` +
    `${polygons.map(ring => `<polygon>${ring}</polygon>`).join('')}</area></info></alert>`
  );
}

const DOCUMENT_BASE: Record<Code, string> = {
  nz: 'https://alerts.metservice.com/cap/alert?id=',
  mx: 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/',
  ar: 'https://ssl.smn.gob.ar/feeds/CAP/',
  th: 'https://www.tmd.go.th/uploads/CAP/en/',
  id: 'https://www.bmkg.go.id/alerts/nowcast/en/',
  sb: 'https://cap-sources.s3.amazonaws.com/sb-met-en/'
};

/** The real service on a feed that lists `documents`; `null` is a document that does not load. */
function serving(code: Code, documents: ReadonlyArray<Doc | string | null>, now = NOW): NationalCapService {
  const feed = NATIONAL_CAP_FEEDS[code];
  const bodies = new Map<string, string>();
  const members = documents.map((doc, i) => {
    const url = `${DOCUMENT_BASE[code]}near-${i}.xml`;
    if (doc !== null) {
      bodies.set(url, typeof doc === 'string' ? doc : capDocument(doc, i));
    }
    return feed.indexKind === 'atom'
      ? `<entry><id>${url}</id><updated>${now}</updated><title>t</title><link type="application/cap+xml" href="${url}"/></entry>`
      : `<item><title>t</title><link>${url}</link><guid>${url}</guid><pubDate>${new Date(now).toUTCString()}</pubDate></item>`;
  });
  bodies.set(
    feed.indexUrl,
    feed.indexKind === 'atom'
      ? `<feed xmlns="http://www.w3.org/2005/Atom"><title>t</title><id>${feed.indexUrl}</id><updated>${now}</updated>${members.join('')}</feed>`
      : `<rss version="2.0"><channel><title>t</title><link>${feed.indexUrl}</link><description>d</description>${members.join('')}</channel></rss>`
  );
  mockGet.mockImplementation(async (url: string) => {
    const data = bodies.get(url);
    if (data === undefined) {
      throw new Error('no such document');
    }
    return { data, status: 200 };
  });
  return new NationalCapService({
    // Without the spacing of one request a second, which would only slow the test.
    feeds: { [code]: { ...feed, requestsPerMinute: undefined } },
    now: () => new Date(now)
  });
}

const noaa = {} as unknown as NOAAService;
const noStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const noGeocoding = {} as unknown as GeocodingService;

async function ask(
  code: Code,
  point: Point,
  documents: ReadonlyArray<Doc | string | null>,
  detail: Detail = 'standard',
  now = NOW
): Promise<string> {
  const result = await handleGetAlerts(
    { ...point, detail },
    noaa,
    noStore,
    noGeocoding,
    undefined,
    undefined,
    nominatimAnswering(code),
    undefined,
    serving(code, documents, now)
  );
  // A disclosure, never an error result (G45).
  expect('isError' in result).toBe(false);
  return withoutGravestWarnings(withoutHazardCounts(result.content.map(block => block.text).join('')));
}

const head = (country: string, { latitude, longitude }: Point): string =>
  `# Weather Alerts — ${country}\n\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n\n`;
const NZ_HEAD = head('New Zealand', POINT);
const NZ_FOOTER =
  '---\n*Data source: MetService (Meteorological Service of New Zealand), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n';

const EMOJI: Record<string, string> = { Extreme: '🔴', Severe: '🟠', Moderate: '🟡' };

/** One block at `standard`, as the feeds here print it. */
function block(event: string, { note = '', severity = 'Severe' }: { note?: string; severity?: string } = {}): string {
  return (
    `${EMOJI[severity]} **${event}**\n\n---\n**Severity:** ${severity} | **Urgency:** Expected | **Certainty:** Likely\n` +
    `**Area:** Zone ${event}\n${note}**Issued:** 2026-12-24 08:00 (+00:00)\n**Expires:** 2026-12-25 00:00 (+00:00)\n\n`
  );
}

const times = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
const occurrences = (text: string, part: string): number => text.split(part).length - 1;

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the margin of 5 km', () => {
  it.each([
    ['0.3 km north of the edge', southOf(POINT, 0.3)],
    ['4.9 km north of the edge', southOf(POINT, 4.9)],
    ['0.3 km east of the edge', westOf(POINT, 0.3)],
    ['4.9 km east of the edge', westOf(POINT, 4.9)]
  ])('%s: listed with its note, no ✅', async (_where, ring) => {
    expect(await ask('nz', POINT, [{ event: 'Gale', rings: [ring] }])).toBe(
      NZ_HEAD + ONE_NEAR + HEADING + block('Gale', { note: NOTE }) + HINT_FEED + NZ_FOOTER
    );
  });

  it.each([
    ['north', southOf(POINT, 5.1)],
    ['east', westOf(POINT, 5.1)]
  ])('5.1 km %s of the edge: elsewhere, with the ✅', async (_where, ring) => {
    expect(await ask('nz', POINT, [{ event: 'Gale', rings: [ring] }])).toBe(
      NZ_HEAD +
        '✅ **No active weather alerts for your location in New Zealand.**\n\n' +
        "*Checked against MetService's public CAP feed — 1 active warning elsewhere in New Zealand, none covering this point.*\n\n" +
        NZ_FOOTER
    );
  });

  it('inside, 1 km from the edge: matched once, with no note', async () => {
    expect(await ask('nz', POINT, [{ event: 'Gale', rings: [southOf(POINT, -1)] }])).toBe(
      NZ_HEAD + '⚠️ **1 active warning matched to your location**\n\n' + block('Gale') + HINT_FEED + NZ_FOOTER
    );
  });

  it('an outline that lost a ring, 1 km away, stays at country level', async () => {
    const text = await ask('nz', POINT, [{ event: 'Gale', rings: [southOf(POINT, 1)], extraPolygon: '-43.0,x -44.0,y' }]);
    expect(text).toContain('**Country-level warnings**');
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed');
    expect(text).not.toContain('beside');
    expect(text).not.toContain('✅');
  });
});

describe('a ring across the 180° line', () => {
  /** Its west and east edges are at 179° and −179°, its top edge at 43° south. */
  const across: Ring = [
    [-43, 179],
    [-43, -179],
    [-44, -179],
    [-44, 179],
    [-43, 179]
  ];
  // On the latitude of the top edge: with raw longitudes that edge runs through this point.
  const far: Point = { latitude: -43, longitude: 119 };

  it('a point on the latitude of its edge, 60° away: elsewhere, with the ✅', async () => {
    const text = await ask('nz', far, [{ event: 'Gale', rings: [across] }]);
    expect(text).toContain('✅');
    expect(text).not.toContain('beside');
  });

  it('a second ring that does not cross, 1 km from the point, still counts', async () => {
    const text = await ask('nz', far, [{ event: 'Gale', rings: [across, southOf(far, 1)] }]);
    expect(text).toContain(ONE_NEAR + HEADING);
    expect(text).not.toContain('✅');
  });

  /** Degrees of longitude for `km` at 43.5° south. */
  const east = (km: number): number => km / (DEGREE_KM * Math.cos(radians(43.5)));
  const box = (west: number, right: number): Ring => [[-43, west], [-43, right], [-44, right], [-44, west], [-43, west]];

  // Each place is beside the ring by the kilometres given; the ring crosses the line, or stands on its other side.
  const beside = (km: number): Array<[string, Point, Ring]> => [
    ['north of the edge, west of the line', { latitude: -43 + km / DEGREE_KM, longitude: 179.5 }, across],
    ['north of the edge, east of the line', { latitude: -43 + km / DEGREE_KM, longitude: -179.5 }, across],
    ['west of it', { latitude: -43.5, longitude: 179 - east(km) }, across],
    ['east of it', { latitude: -43.5, longitude: -179 + east(km) }, across],
    ['on the west side, the ring begins at -180', { latitude: -43.5, longitude: 180 - east(km) }, box(-180, -179)],
    ['on the east side, the ring ends at 180', { latitude: -43.5, longitude: -180 + east(km) }, box(179, 180)],
    ['1 km from the line, the ring on the other side', { latitude: -43.5, longitude: 180 - east(1) }, box(-180 + east(km - 1), -179)]
  ];

  it.each(beside(4.9))('4.9 km, %s: listed beside the point, no ✅', async (_where, point, ring) => {
    const text = await ask('nz', point, [{ event: 'Gale', rings: [ring] }]);
    expect(text).toContain(ONE_NEAR + HEADING + block('Gale', { note: NOTE }));
    expect(text).not.toContain('✅');
  });

  it.each(beside(5.1))('5.1 km, %s: elsewhere, with the ✅ as before', async (_where, point, ring) => {
    const text = await ask('nz', point, [{ event: 'Gale', rings: [ring] }]);
    expect(text).toContain('✅');
    expect(text).not.toContain('beside');
  });

  it('a point inside, near the edge, is still over the point', async () => {
    const text = await ask('nz', { latitude: -43.01, longitude: -179.99 }, [{ event: 'Gale', rings: [across] }]);
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text).not.toContain('beside');
  });

  it.each([180, -180])('a ring that ends on +180, asked at %s', async longitude => {
    const ring: Ring = [
      [-43, 179],
      [-43, 180],
      [-44, 180],
      [-44, 179],
      [-43, 179]
    ];
    const text = await ask('nz', { latitude: -42.99, longitude }, [{ event: 'Gale', rings: [ring] }]);
    expect(text).toContain(ONE_NEAR + HEADING);
    expect(text).toContain(NOTE);
  });
});

describe('beside the other blocks', () => {
  const matched = times(10, i => ({ event: `Over ${i}`, rings: [around(POINT)] }));
  const country = times(5, i => ({ event: `Country ${i}` }));
  const near = (count: number): Doc[] => times(count, i => ({ event: `Near ${i}`, rings: [southOf(POINT, 1)] }));
  const nearBlocks = (count: number): string => times(count, i => block(`Near ${i}`, { note: NOTE })).join('');

  it('takes no place from the matched and the country-level warnings', async () => {
    const without = await ask('nz', POINT, [...matched, ...country]);
    expect(without).toContain('*…and 5 more warnings, mostly Severe. Use detail="full" to see more.*\n\n' + HINT_FEED);
    expect(await ask('nz', POINT, [...near(3), ...matched, ...country])).toBe(
      without
        .replace('matched to your location**\n\n', `matched to your location**\n\n${alsoNear(3)}`)
        .replace(HINT_FEED, HEADING + nearBlocks(3) + HINT_FEED)
    );
  });

  it('twelve: ten blocks and a note of their own, all twelve at full', async () => {
    expect(await ask('nz', POINT, near(12))).toBe(
      NZ_HEAD +
        manyNear(12) +
        HEADING +
        nearBlocks(10) +
        '*…and 2 more warnings, mostly Severe. Use detail="full" to see more.*\n\n' +
        HINT_FEED +
        NZ_FOOTER
    );
    const full = await ask('nz', POINT, near(12), 'full');
    expect(occurrences(full, NOTE)).toBe(12);
    expect(full).not.toContain('more warning');
  });

  it('twenty-six: 25 blocks at full and a note on the last, all counted at summary', async () => {
    const full = await ask('nz', POINT, near(26), 'full');
    expect(full).toContain(manyNear(26));
    expect(occurrences(full, NOTE)).toBe(25);
    expect(full).toContain('*…and 1 more warning, mostly Severe.*\n\n---\n');
    expect(await ask('nz', POINT, near(26), 'summary')).toContain('**Drawn within 5 km, not over your point:** Severe: 26\n');
  });

  it('beside a matched warning, a line under the headline names it; summary has the count already', async () => {
    const list = [...near(1), ...matched.slice(0, 1)];
    expect(await ask('nz', POINT, list)).toBe(
      NZ_HEAD +
        '⚠️ **1 active warning matched to your location**\n\n' +
        ALSO_NEAR +
        block('Over 0') +
        HEADING +
        nearBlocks(1) +
        HINT_FEED +
        NZ_FOOTER
    );
    expect(await ask('nz', POINT, list, 'full')).toContain(ALSO_NEAR);
    expect(await ask('nz', POINT, list, 'summary')).toBe(
      NZ_HEAD +
        '⚠️ **1 active warning matched to your location**\n\n' +
        '**Matched to your location:** Severe: 1\n\n**Drawn within 5 km, not over your point:** Severe: 1\n' +
        '\n*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n' +
        NZ_FOOTER
    );
  });

  it('the most severe first', async () => {
    const text = await ask('nz', POINT, [
      { event: 'Rain', severity: 'Moderate', rings: [southOf(POINT, 1)] },
      { event: 'Gale', severity: 'Extreme', rings: [southOf(POINT, 2)] }
    ]);
    expect(text).toContain(
      HEADING + block('Gale', { note: NOTE, severity: 'Extreme' }) + block('Rain', { note: NOTE, severity: 'Moderate' })
    );
  });

  it('with a country-level warning and none matched, a line at the top names it', async () => {
    expect(await ask('nz', POINT, [...near(1), ...country.slice(0, 1)])).toBe(
      NZ_HEAD +
        ALSO_NEAR +
        '**Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*\n\n' +
        block('Country 0') +
        HEADING +
        nearBlocks(1) +
        HINT_FEED +
        NZ_FOOTER
    );
  });

  it('summary counts every one of them', async () => {
    expect(await ask('nz', POINT, near(12), 'summary')).toBe(
      NZ_HEAD +
        manyNear(12) +
        '**Drawn within 5 km, not over your point:** Severe: 12\n' +
        '\n*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n' +
        NZ_FOOTER
    );
    expect(await ask('nz', POINT, [...near(2), ...matched, ...country], 'summary')).toContain(
      '**Matched to your location:** Severe: 10\n**Country-level (no usable geometry):** Severe: 5\n' +
        '\n**Drawn within 5 km, not over your point:** Severe: 2\n\n*Counts only'
    );
  });

  it('get_weather_summary shows it and has no ✅', async () => {
    const out = await handleGetWeatherSummary(
      { ...POINT, include: ['alerts'] },
      noaa,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      noStore,
      noGeocoding,
      undefined,
      undefined,
      nominatimAnswering('nz'),
      undefined,
      serving('nz', near(1))
    );
    expect(out.content[0].text).toContain(ONE_NEAR + '**Drawn within 5 km, not over your point:** Severe: 1\n');
    expect(out.content[0].text).not.toContain('✅');
  });

  it('get_weather_summary at standard has the block with its heading and note', async () => {
    const out = await handleGetWeatherSummary(
      { ...POINT, include: ['alerts'], detail: 'standard' },
      noaa,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      noStore,
      noGeocoding,
      undefined,
      undefined,
      nominatimAnswering('nz'),
      undefined,
      serving('nz', near(1))
    );
    expect(out.content[0].text).toContain(ONE_NEAR + HEADING + '🟠 **');
    expect(out.content[0].text).toContain(NOTE);
    expect(out.content[0].text).not.toContain('✅');
  });

  it('a feed whose areas are not read answers as before', async () => {
    const honiara: Point = { latitude: -9.43, longitude: 159.95 };
    const text = await ask('sb', honiara, [{ event: 'Gale', rings: [southOf(honiara, 1)] }]);
    expect(text).toContain('**Country-level warnings**');
    expect(text).not.toContain('beside');
  });
});

describe('only a warning beside the point, and the feed not read in full', () => {
  const near: Doc = { event: 'Gale', rings: [southOf(POINT, 1)] };

  it('one document not read', async () => {
    expect(await ask('nz', POINT, [near, null])).toBe(
      NZ_HEAD +
        '⚠️ *1 alert in the MetService feed could not be loaded and is not shown — this is not an all-clear for those alerts.*\n\n' +
        ONE_NEAR +
        HEADING +
        block('Gale', { note: NOTE }) +
        HINT_FEED +
        NZ_FOOTER
    );
  });

  it('a cut list', async () => {
    const ended: Doc = { event: 'Ended', rings: [around(POINT)], expires: '2026-12-24T09:00:00+00:00' };
    expect(await ask('nz', POINT, [near, ...times(200, () => ended)])).toBe(
      NZ_HEAD +
        '*Note: the MetService feed listed more than 200 alerts; only the first 200 were checked.*\n\n' +
        ONE_NEAR +
        HEADING +
        block('Gale', { note: NOTE }) +
        HINT_FEED +
        NZ_FOOTER
    );
  });

  it('a warning elsewhere whose end is not certain', async () => {
    const text = await ask('th', BANGKOK, [
      { event: 'Gale', rings: [southOf(BANGKOK, 1)] },
      // No zone, so the text names no certain moment.
      { event: 'Rain', rings: [southOf(BANGKOK, 300)], expires: '2026-12-22T10:00:00' }
    ]);
    expect(text).toContain(
      '⚠️ *The end time of 1 warning in the TMD feed is not certain, so the warning counts as still in force — this is not an all-clear.*\n\n' +
        ONE_NEAR +
        HEADING +
        '🟠 **Gale**'
    );
    expect(text).not.toContain('ℹ️');
    expect(text).not.toContain('✅');
  });
});

describe('Mexico, whose other warnings are listed by a line each', () => {
  const near = (count: number): Doc[] => times(count, i => ({ event: `Cerca ${i}`, rings: [southOf(MEXICO, 1)] }));
  const elsewhere: Doc = { event: 'Lejos', rings: [southOf(MEXICO, 300)] };
  const LIST = '**Also in force in Mexico, not drawn over this point:**\n';

  it('one near and one elsewhere: a block for the first, a line for the second only', async () => {
    const text = await ask('mx', MEXICO, [...near(1), elsewhere]);
    expect(text).toContain(ONE_NEAR + HEADING + '🟠 **Cerca 0**');
    const [blocks, lines] = text.split(LIST);
    expect(blocks).not.toContain('Lejos');
    expect(lines).toContain('Lejos');
    expect(lines).not.toContain('Cerca');
  });

  it('one near and nothing else: no list', async () => {
    expect(await ask('mx', MEXICO, near(1))).not.toContain('not drawn over this point');
  });

  it('twelve near: ten blocks, and a line for each of the other two', async () => {
    const text = await ask('mx', MEXICO, near(12));
    expect(text).toContain(manyNear(12));
    const [blocks, lines] = text.split(LIST);
    expect(occurrences(blocks, NOTE)).toBe(10);
    expect(blocks).not.toContain('more warning');
    expect(occurrences(lines, 'Cerca')).toBeGreaterThanOrEqual(2);
    expect(lines).toContain('Cerca 10');
    expect(lines).toContain('Cerca 11');
    expect(lines).not.toContain('Cerca 9');
  });

  it('summary: twelve near and one elsewhere', async () => {
    expect(await ask('mx', MEXICO, [...near(12), elsewhere], 'summary')).toContain(
      manyNear(12) +
        '\n**In force, not drawn over this point:** Severe: 1\n\n**Drawn within 5 km, not over your point:** Severe: 12\n\n*Counts only'
    );
  });
});

describe('Argentina', () => {
  it('corrected times: the line above the block and the corrected footer', async () => {
    const text = await ask('ar', BUENOS_AIRES, [
      // Sent "in the future" by its own label: the proof that SMN stamped UTC as Argentine time.
      { event: 'Viento', rings: [southOf(BUENOS_AIRES, 1)], sent: '2026-12-24T11:50:00-03:00', expires: '2026-12-24T20:00:00-03:00' }
    ]);
    expect(text).toContain(
      ONE_NEAR +
        "*SMN Argentina's feed labels UTC times as Argentine time. The times below are corrected to Argentine time.*\n\n" +
        HEADING
    );
    expect(text).toContain('**Expires:** 2026-12-24 17:00 (-03:00)\n');
    expect(text).toContain('times corrected as stated above.*\n');
  });

  const names = (over: Partial<Doc> = {}): Doc => ({
    event: 'Viento',
    rings: [southOf(USHUAIA, 1)],
    description: 'Viento en Tierra del Fuego.',
    ...over
  });
  const DESCRIPTION = '\n**Description:**\n```\nViento en Tierra del Fuego.\n```\n';

  it('at Tierra del Fuego, one that names the place: once, beside the point, with its description', async () => {
    const text = await ask('ar', USHUAIA, [names()]);
    expect(text).toContain(ONE_NEAR + HEADING + '🟠 **Viento**');
    expect(text).toContain(`(+00:00)\n${DESCRIPTION}\n${HINT_LIST}`);
    expect(occurrences(text, '**Viento**')).toBe(1);
    expect(text).not.toContain(NAMING);
  });

  it('one that does not name it has no description, and the hint offers it', async () => {
    const text = await ask('ar', USHUAIA, [names(), names({ event: 'Lluvia', description: 'Lluvia.' })]);
    expect(occurrences(text, '**Description:**')).toBe(1);
    expect(text).toContain(HINT_FEED);
  });

  it('one that names it and is over the limit goes to the naming block, in full', async () => {
    const list = [
      ...times(10, i => names({ event: `Cerca ${i}`, description: 'Lluvia.' })),
      names({ severity: 'Moderate', instruction: 'No salgas.' })
    ];
    const text = await ask('ar', USHUAIA, list);
    const [upper, lower] = text.split(HEADING);
    expect(upper).toContain(`${manyNear(11)}${NAMING}🟡 **Viento**`);
    expect(upper).toContain(DESCRIPTION);
    expect(upper).toContain('\n**Instructions:**\n```\nNo salgas.\n```\n');
    expect(occurrences(lower, NOTE)).toBe(10);
    expect(lower).not.toContain('Viento');
    expect(text).not.toContain('more warning');
  });

  it.each([
    ['standard', 10],
    ['full', 25]
  ] as const)('at %s, one over the limit keeps its place in the feed before equal ones that are far away', async (detail, limit) => {
    const text = await ask(
      'ar',
      USHUAIA,
      [
        ...times(limit, i => names({ event: `Cerca ${i}`, description: 'Lluvia.' })),
        names({ event: 'Limite', instruction: 'No salgas.' }),
        ...times(limit, i => names({ event: `Lejos ${i}`, rings: [southOf(USHUAIA, 300)] }))
      ],
      detail
    );
    const [upper, lower] = text.split(HEADING);
    expect(upper).toContain(`${NAMING}🟠 **Limite**`);
    expect(upper).toContain('\n**Instructions:**\n```\nNo salgas.\n```\n');
    // The last of the far ones had no block before the margin either.
    expect(occurrences(upper, '🟠 **Lejos')).toBe(limit - 1);
    expect(upper).toContain('*…and 1 more warning, mostly Severe.');
    expect(occurrences(lower, NOTE)).toBe(limit);
  });

  it('and it does not take the block of an equal one that stands before it in the feed', async () => {
    const text = await ask('ar', USHUAIA, [
      ...times(10, i => names({ event: `Lejos ${i}`, rings: [southOf(USHUAIA, 300)] })),
      ...times(10, i => names({ event: `Cerca ${i}`, description: 'Lluvia.' })),
      names({ event: 'Limite' })
    ]);
    expect(occurrences(text, '🟠 **Lejos')).toBe(10);
    expect(text).not.toContain('Limite');
    expect(text).toContain('*…and 1 more warning, mostly Severe.');
  });

  it('a partly readable outline over the point has no description at standard, and the hint offers it', async () => {
    const text = await ask('ar', USHUAIA, [names({ rings: [around(USHUAIA)], extraPolygon: '-54.0,x -55.0,y' })]);
    expect(text).toContain('⚠️ **1 active warning matched to your location**\n\n🟠 **Viento**');
    expect(text).not.toContain('**Description:**');
    expect(text).toContain(HINT_FEED);
  });

  it('one over the limit that does not name it is counted under the near block', async () => {
    const text = await ask('ar', USHUAIA, times(11, i => names({ event: `Cerca ${i}`, description: 'Lluvia.' })));
    expect(text).not.toContain(NAMING);
    expect(text.split(HEADING)[1]).toContain('*…and 1 more warning, mostly Severe.');
  });

  it('twelve copies of one text with an area each: every area is in the answer', async () => {
    const text = await ask('ar', USHUAIA, times(12, i => names({ area: `ZONA ${String.fromCharCode(65 + i)}` })));
    const [upper, lower] = text.split(HEADING);
    expect(upper).toContain(`${NAMING}*2 warnings with the same text are shown as 1.*\n\n`);
    expect(upper).toContain('**Area:** ZONA K; ZONA L\n');
    expect(occurrences(lower, NOTE)).toBe(10);
    for (const letter of 'ABCDEFGHIJ') {
      expect(lower).toContain(`**Area:** ZONA ${letter}\n`);
    }
  });

  it('summary: the near ones are not counted as naming ones too', async () => {
    const text = await ask('ar', USHUAIA, times(12, () => names()), 'summary');
    expect(text).toContain('**Drawn within 5 km, not over your point:** Severe: 12\n');
    expect(text).not.toContain('Naming Tierra del Fuego');
  });
});

describe('recorded warnings that left out a town beside their area', () => {
  const recorded = (name: string): string =>
    readFileSync(new URL(`../fixtures/national-cap-near-outline/${name}.xml`, import.meta.url), 'utf8');

  it.each([
    ['Wellington', 'nz', 'nz-wellington', { latitude: -41.2866, longitude: 174.7756 }, '2026-04-19T00:00:00Z', 'Thunderstorm'],
    ['Nelson', 'nz', 'nz-nelson', { latitude: -41.2706, longitude: 173.284 }, '2026-05-07T12:00:00Z', 'rain'],
    ['Medan', 'id', 'id-medan', { latitude: 3.5952, longitude: 98.6722 }, '2026-12-14T05:00:00Z', 'Thunderstorm']
  ] as const)('%s', async (_town, code, file, point, now, event) => {
    const text = await ask(code, point, [recorded(file)], 'standard', now);
    expect(text).toContain(ONE_NEAR + HEADING);
    expect(text).toContain(`**${event}**`);
    expect(text).toContain(NOTE);
    expect(text).not.toContain('✅');
  });
});
