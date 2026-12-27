/**
 * National warnings matched by their drawn areas: a part of the outline that cannot be read makes the outline partial,
 * so the warning is listed for the country and never counts as elsewhere (plan-small-faults-1229, D1 to D5; G378).
 * The real `NationalCapService` on an axios stub, under shipped codes (G225), a new service for each answer (G166).
 * No publisher is known to send any of these forms.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NationalCapResult } from '../../src/types/cap.js';
import { parseCapPolygon } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import { hasNoArea } from '../../src/utils/metAlertsMatch.js';

const JAKARTA = { latitude: -6.2, longitude: 106.8 };
const USHUAIA = { latitude: -54.8, longitude: -68.3 };

type Country = 'id' | 'ph' | 'ar';
const DOCUMENT: Record<Country, string> = {
  id: 'https://www.bmkg.go.id/alerts/nowcast/en/a.xml',
  ph: 'https://src.panahon.gov.ph/cap-tool/output/a.cap',
  ar: 'https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_20261222232501_Lluvias_1.xml'
};

/** In the north of Sumatra, far from Jakarta. */
const FAR = '<polygon>1,97 1,100 4,100 4,97 1,97</polygon>';
const OVER = '-7,106 -7,108 -5,108 -5,106 -7,106';
const OVER_JAKARTA = `<polygon>${OVER}</polygon>`;
const ATTRIBUTED = `<polygon x="1">${OVER}</polygon>`;
const CIRCLE = '<circle>-6.2,106.8 50</circle>';
/** There and back on one line, as in 11 of 104 recorded Indonesian documents. */
const SLIVER = '3.1,98.1 3.2,98.2 3.1,98.1 3.1,98.1';

const area = (content: string, name = 'Sumatra'): string => `<area><areaDesc>${name}</areaDesc>${content}</area>`;
const info = (areas: string): string =>
  '<info><language>en</language><event>Storm</event><severity>Severe</severity>' +
  `<expires>2026-12-24T18:00:00Z</expires>${areas}</info>`;
const alert = (...infos: string[]): string =>
  '<alert><identifier>a</identifier><sender>s</sender><sent>2026-12-24T08:00:00Z</sent><status>Actual</status>' +
  `<msgType>Alert</msgType>${infos.join('')}</alert>`;

/** The real service of a shipped feed that lists one document. */
function serve(country: Country, document: string): NationalCapService {
  const { indexUrl, indexKind } = NATIONAL_CAP_FEEDS[country];
  const index =
    indexKind === 'atom'
      ? '<feed xmlns="http://www.w3.org/2005/Atom"><id>f</id><title>T</title><updated>2026-12-24T08:00:00Z</updated>' +
        `<entry><id>a</id><title>Storm</title><updated>2026-12-24T08:00:00Z</updated><link href="${DOCUMENT[country]}"/></entry></feed>`
      : `<rss version="2.0"><channel><title>T</title><link>${indexUrl}</link><description>d</description>` +
        `<item><title>Storm</title><link>${DOCUMENT[country]}</link><guid>a</guid><pubDate>Thu, 24 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>`;
  const bodies = new Map([[indexUrl, index], [DOCUMENT[country], document]]);
  mockGet.mockImplementation(async (url: string) => {
    if (!bodies.has(url)) throw new Error(`unexpected URL in test: ${url}`);
    return { data: bodies.get(url), status: 200 };
  });
  // Without the feed's own limit of requests a minute, which would only make the test wait.
  return new NationalCapService({ feeds: { [country]: { ...NATIONAL_CAP_FEEDS[country], requestsPerMinute: undefined } } });
}

const read = (country: Country, document: string): Promise<NationalCapResult> => serve(country, document).getWarnings(country);

async function ask(country: Country, point: typeof JAKARTA, document: string, detail = 'standard'): Promise<string> {
  const result = await handleGetAlerts(
    { ...point, detail },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    {} as unknown as MeteoAlarmService,
    undefined,
    { reverseCountry: async () => country },
    undefined,
    serve(country, document)
  );
  // A disclosure, never an error result (G45).
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}
const jakarta = (areas: string, detail?: string): Promise<string> => ask('id', JAKARTA, alert(info(areas)), detail);

const LOST = '*Area geometry for 1 alert could not be loaded or parsed, so it is treated as country-level rather than matched to your point.*';
const V1_119_0 =
  '# Weather Alerts — Indonesia\n\n**Location:** -6.2000, 106.8000\n\n' +
  '**Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*\n\n' +
  '🟠 **Storm**\n\n---\n**Severity:** Severe | **Urgency:** Unknown | **Certainty:** Unknown\n**Area:** Sumatra\n' +
  '**Issued:** 2026-12-24 08:00 (UTC)\n**Expires:** 2026-12-24 18:00 (UTC)\n\n' +
  '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n' +
  '---\n*Data source: Sumber: BMKG — Badan Meteorologi, Klimatologi, dan Geofisika, BMKG Weather Alerts, https://www.bmkg.go.id/alerts/nowcast/en, ' +
  'accessed 2026-12-24 (UTC); alerts shown unmodified as issued, times as published.*\n';
const COUNTRY_LEVEL = '**Country-level warnings**';

beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a warning drawn far from Jakarta', () => {
  it('leaves the ✅ when its outline is whole (control)', async () => {
    const text = await jakarta(area(FAR));
    expect(text).toContain('✅ **No active weather alerts for your location in Indonesia.**');
    expect(text).toContain('1 active warning elsewhere');
  });

  it.each<[string, string, number | undefined]>([
    ['a circle over Jakarta in the same area', area(FAR + CIRCLE), undefined],
    ['a circle over Jakarta in a second area', area(FAR) + area(CIRCLE, 'Java'), undefined],
    ['a polygon with an attribute over Jakarta', area(FAR + ATTRIBUTED), 1],
    ['a second area with a name and no polygon', area(FAR) + area('', 'Java'), undefined],
    ['an empty area', `${area(FAR)}<area/>`, undefined],
    ['an empty circle', area(`${FAR}<circle/>`), undefined]
  ])('is listed at country level, with no ✅, when it also has %s', async (_name, areas, ringsDropped) => {
    const text = await jakarta(areas);
    expect(text).not.toContain('✅');
    expect(text).toContain(LOST);
    expect(text).toContain(COUNTRY_LEVEL);
    expect(text).toContain('Sumatra');

    const { warnings, polygonUnavailableCount, unavailableCount } = await read('id', alert(info(areas)));
    expect(warnings).toHaveLength(1);
    // The good ring stays, so a point inside it still matches.
    expect(warnings[0].polygons).toHaveLength(1);
    // It counts polygons only (D2).
    expect(warnings[0].ringsDropped).toBe(ringsDropped);
    expect([polygonUnavailableCount, unavailableCount]).toEqual([1, 0]);
  });

  it('has no ✅ at the detail of the summary either', async () => {
    const text = await jakarta(area(FAR + CIRCLE), 'summary');
    expect(text).not.toContain('✅');
    expect(text).toContain('Severe: 1');
  });

  it('keeps the ✅ with a ring that encloses no area, because BMKG publishes such slivers', async () => {
    const ring = parseCapPolygon(SLIVER);
    expect(ring !== null && hasNoArea(ring)).toBe(true);
    // 11 of the 104 recorded Indonesian documents have one beside good rings (D5). Partial, they would be listed for all of Indonesia.
    const text = await jakarta(area(`${FAR}<polygon>${SLIVER}</polygon>`));
    expect(text).toContain('✅');
    expect(text).toContain('1 active warning elsewhere');
  });

  it('counts as not loaded when a second English text differs in a circle only', async () => {
    const document = alert(info(area(FAR)), info(area(FAR + CIRCLE)));
    expect((await read('id', document)).unavailableCount).toBe(1);
    expect(await ask('id', JAKARTA, document)).not.toContain('✅');
  });

  it.each([
    ['a circle', `<area>${CIRCLE}</area>`, 1],
    ['a polygon with an attribute', `<area>${ATTRIBUTED}</area>`, 1],
    ['an empty area', '<area/>', 0]
  ])('and a second English text that holds only %s', async (_name, areas, count) => {
    const document = alert(info(area(FAR)), `<info><language>en</language>${areas}</info>`);
    expect((await read('id', document)).unavailableCount).toBe(count);
    expect((await ask('id', JAKARTA, document)).includes('✅')).toBe(count === 0);
  });
});

describe('a warning with no polygon that can be read', () => {
  it.each([
    ['a circle', area(CIRCLE)],
    ['a name', area('')]
  ])('has the answer of v1.119.0 with only %s', async (_name, areas) => {
    expect(await jakarta(areas)).toBe(V1_119_0);
  });

  it('is listed with the line on geometry when its polygon has an attribute', async () => {
    const text = await jakarta(area(ATTRIBUTED));
    expect(text).not.toContain('✅');
    expect(text).toContain(LOST);
    expect(text).toContain(COUNTRY_LEVEL);
  });
});

it('a ring over Jakarta matches, with a circle elsewhere', async () => {
  const text = await jakarta(area(`${OVER_JAKARTA}<circle>3,98 5</circle>`));
  expect(text).not.toContain('✅');
  expect(text).toContain('Storm');
  expect(text).not.toContain('Country-level warnings');
  expect(text).not.toContain('Area geometry');
});

it('a feed that is not matched by outline has the record of before', async () => {
  expect(NATIONAL_CAP_FEEDS.ph.polygonSource).toBe('none');
  const { warnings, unavailableCount } = await read('ph', alert(info(area(FAR + ATTRIBUTED)), info(area(FAR + ATTRIBUTED + CIRCLE))));
  expect(warnings).toHaveLength(1);
  expect(warnings[0].polygons).toEqual([]);
  expect(warnings[0].polygonUnavailable).toBeUndefined();
  expect(warnings[0].ringsDropped).toBeUndefined();
  expect(warnings[0].otherBlocks).toBeUndefined();
  expect(unavailableCount).toBe(0);
});

describe('Ushuaia, with an SMN warning that names Tierra del Fuego and draws another place', () => {
  const RECORDED = readFileSync(new URL('../fixtures/smn-tierra-del-fuego/1.xml', import.meta.url), 'utf8');
  const PLACE = 'El sur de Santa Cruz y Tierra del Fuego';

  it.each([
    ['a circle', '</polygon><circle>-43,-72 5</circle>'],
    ['a polygon that is no ring', '</polygon><polygon>x</polygon>']
  ])('keeps the description that names the place when the outline also has %s', async (_name, end) => {
    vi.setSystemTime(new Date('2026-12-23T01:00:00Z'));
    const text = await ask('ar', USHUAIA, RECORDED.replace('</polygon>', end));
    expect(text).not.toContain('✅');
    expect(text).toContain(LOST);
    expect(text).toContain(COUNTRY_LEVEL);
    expect(text.split(PLACE)).toHaveLength(2);
  });

  it.each([
    ['a circle, and no word of Tierra del Fuego', (xml: string) =>
      xml.replaceAll('Tierra del Fuego', 'Chubut').replace('</polygon>', '</polygon><circle>-43,-72 5</circle>')],
    ['no polygon at all', (xml: string) => xml.replace(/<polygon>[^<]*<\/polygon>/g, '')]
  ])('gives the description only at full with %s', async (_name, change) => {
    vi.setSystemTime(new Date('2026-12-23T01:00:00Z'));
    const document = change(RECORDED);
    const part = 'El sur de Santa Cruz y';
    const standard = await ask('ar', USHUAIA, document);
    expect(standard).toContain(COUNTRY_LEVEL);
    expect(standard).not.toContain(part);
    expect(await ask('ar', USHUAIA, document, 'full')).toContain(part);
  });

  it('does not add the description where no place is named', async () => {
    vi.setSystemTime(new Date('2026-12-23T01:00:00Z'));
    const text = await ask('ar', { latitude: -34.6, longitude: -58.38 }, RECORDED.replace('</polygon>', '</polygon><circle>-43,-72 5</circle>'));
    expect(text).toContain(COUNTRY_LEVEL);
    expect(text).not.toContain(PLACE);
  });
});
