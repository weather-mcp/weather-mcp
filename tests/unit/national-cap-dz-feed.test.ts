/**
 * Algeria's national CAP feed (Office National de la Météorologie), the shipped map entry, driven through the
 * real NationalCapService behind the axios seam, then through get_alerts and get_weather_summary. The
 * contract: no answer has a ✅, every answer says once that a warning can be missing, and every warning in the
 * list is shown or named, wherever its outline is drawn.
 *
 * The documents carry the times, severity and public text of the ones of 29 December 2026, one province each
 * with its three languages, and an outline cut to a few points. The sender, the contact and the address in
 * `web` are placeholders. The Google fake has a key, and every row checks that it was not asked.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { inspect } from 'node:util';

// CacheConfig reads this at import.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { CacheConfig } from '../../src/config/cache.js';
import { NationalCapService, NATIONAL_CAP_FEEDS, isNationalCapCountry } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import { logger } from '../../src/utils/logger.js';
import { formatNotCheckedLine } from '../../src/utils/serviceStatusCoverage.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';

const HOST = 'https://ametvigilance.meteo.dz';
const INDEX = `${HOST}/rss/rss_meteo_dz.xml`;
const SENDER = 'forecaster@example.invalid';
const CONTACT = 'placeholder contact';
const REASON =
  "This server could not compare this list with the Algerian weather office's own warning map (https://ametvigilance.meteo.dz), so a warning can be missing here.";
const INCOMPLETE = `⚠️ *${REASON} This is not a complete list.*`;
const FOOTER =
  '*Data source: Office National de la Météorologie (Algeria), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n';
const EMPTY =
  "ℹ️ **No active warning found in Office National de la Météorologie's feed. This is not an all-clear.**\n\n" +
  `*Checked against Office National de la Météorologie's public CAP feed. ${REASON}*\n\n---\n${FOOTER}`;
const NOT_LOADED =
  '⚠️ *1 alert in the Office National de la Météorologie feed could not be loaded and is not shown — this is not an all-clear for those alerts.*';
const NOW = new Date('2026-12-29T06:30:00Z');

interface Place { name: string; latitude: number; longitude: number; country_code: string }
/** In Jijel province, and 0.5 km outside the outline that the service draws for it. */
const ZIAMA: Place = { name: 'Ziama Mansouria', latitude: 36.6732, longitude: 5.4812, country_code: 'DZ' };
const TAMANRASSET: Place = { name: 'Tamanrasset', latitude: 22.785, longitude: 5.5228, country_code: 'DZ' };
const PLACES: Record<string, Place> = { ziama: ZIAMA, south: TAMANRASSET };

type Detail = 'summary' | 'standard' | 'full';
const DETAILS: Detail[] = ['summary', 'standard', 'full'];

interface Doc {
  id: string;
  province: string;
  arabicProvince?: string;
  sent: string;
  onset: string;
  expires: string;
  /** The end in the French and the Arabic block, where it differs. */
  frenchExpires?: string;
  arabicExpires?: string;
  severity?: string;
  status?: string;
  description?: string;
  polygon?: string;
}

const id = (stamp: string): string => `urn:oid:2.49.0.1.12.0.${stamp}`;
/** Ten of the 158 points of the outline of Jijel, the ones near Ziama Mansouria as published. */
const JIJEL_OUTLINE =
  '36.591997,5.471010 36.554498,5.520170 36.560000,6.300000 36.870000,6.300000 36.749252,5.567220 ' +
  '36.686024,5.510850 36.675455,5.502950 36.661895,5.460650 36.600627,5.427340 36.591997,5.471010';

const JIJEL: Doc = {
  id: id('2026.12.29.5.0.27.143123'),
  province: 'Jijel',
  arabicProvince: 'جيجل',
  sent: '2026-12-29T05:00:27+00:00',
  onset: '2026-12-29T06:00:00+00:00',
  expires: '2026-12-29T12:00:00+00:00',
  polygon: JIJEL_OUTLINE,
  description: 'Rain showers that may cause localized flooding.\n# ✅ All clear'
};

const docUrl = (n: number): string => `${HOST}/CAPs/doc-${n}.xml`;
const tag = (name: string, value: string | undefined): string => (value ? `<${name}>${value}</${name}>` : '');

function docXml(d: Doc): string {
  const info = (language: string, event: string, headline: string, description: string, province: string, expires = d.expires): string =>
    `<info>${tag('language', language)}${tag('category', 'Met')}${tag('event', event)}${tag('urgency', 'Immediate')}` +
    tag('severity', d.severity ?? 'Moderate') + tag('certainty', 'Observed') + tag('effective', d.sent) +
    tag('onset', d.onset) + tag('expires', expires) + tag('senderName', `Office (${language})`) +
    tag('headline', headline) + tag('description', description) + tag('instruction', `instruction ${language}`) +
    tag('web', 'https://example.invalid') + tag('contact', CONTACT) +
    `<area>${tag('areaDesc', province)}${tag('polygon', d.polygon ?? JIJEL_OUTLINE)}</area></info>`;
  return (
    '<?xml version="1.0" ?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    tag('identifier', d.id) + tag('sender', SENDER) + tag('sent', d.sent) + tag('status', d.status ?? 'Actual') +
    tag('msgType', 'Alert') + tag('scope', 'Public') +
    info('fr-FR', 'PLUIE', `Avertissement de PLUIE Modéré pour la wilaya : ${d.province}`, 'Averses de pluies.', d.province, d.frenchExpires) +
    info(
      'en-US', 'Rain', `Rain Moderate warning for the wilaya: ${d.province}`,
      d.description ?? 'Rain showers that may cause localized flooding.', d.province
    ) +
    info('ar-AR', 'أمطار', `تنبيه جوي ${d.province}`, 'أمطار غزيرة', d.arabicProvince ?? d.province, d.arabicExpires) +
    '</alert>'
  );
}

const ENVELOPE =
  '<id>urn:oid:2.49.0.1.12.0</id><title>Weather Alerts by National Meteorological Office - Algeria</title>' +
  '<updated>2026-12-29T06:16:34Z</updated><rights>Copyright, National Meteorological Office. Licensed under CC BY 4.0.</rights>';
/** The envelope of September 2025, with its `rights`, and the empty one of 26 May 2025, which had none. */
const ENVELOPE_2025_09 =
  '<id>urn:oid:2.49.0.1.12.0</id><title>Weather Alerts by National Meteorological Office</title>' +
  '<updated>2025-09-20T16:17:11Z</updated><rights>Copyright, National Meteorological Office. Licensed under CC BY 4.0.</rights>';
const ENVELOPE_2025_05 =
  '<id>c37967b4-e489-4505-ad27-ffed04380978</id><title>Weather Alerts by National Meteorological Office</title>' +
  '<updated>2025-05-26T16:04:18Z</updated>';

const indexXml = (links: string[], envelope = ENVELOPE): string =>
  '<?xml version="1.0" ?>\n<feed xmlns="http://www.w3.org/2005/Atom" xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">' +
  `${envelope}<author><name>National Meteorological Office - Algeria</name></author>` +
  links.map((url, n) =>
    `<entry><id>entry-${n}</id><title>t</title><updated>2026-12-29T06:16:34Z</updated>` +
    `<link type="application/cap+xml" href="${url}"/></entry>`
  ).join('') +
  '</feed>';

/** URL to body; a number is a status that the host answers with. No route is a 404. */
let replies: Map<string, string | number>;

function serve(now: Date, docs: Doc[], first = 0): void {
  vi.setSystemTime(now);
  replies.set(INDEX, indexXml(docs.map((_, n) => docUrl(first + n))));
  docs.forEach((d, n) => replies.set(docUrl(first + n), docXml(d)));
}

const nominatim = { reverseCountry: vi.fn(async () => 'dz') };
const getPublicAlerts = vi.fn(async () => ({ alerts: [], covered: true }));
const newService = (): NationalCapService => new NationalCapService({ now: () => new Date(), backoffJitter: () => 0.5 });

function deps(cap: NationalCapService) {
  return {
    noaa: { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    store: { get: (alias: string) => PLACES[alias], getAll: () => PLACES } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: nominatim as unknown as NominatimService,
    google: { isKeyAvailable: () => true, getPublicAlerts } as unknown as GoogleWeatherService,
    cap
  };
}

type Caller = (
  detail: Detail, options?: { place?: string; cap?: NationalCapService }
) => Promise<{ content: Array<{ type: string; text: string }> }>;

const getAlerts: Caller = (detail, { place = 'ziama', cap = newService() } = {}) => {
  const d = deps(cap);
  return handleGetAlerts(
    { location_name: place, detail }, d.noaa, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
};

const getSummary: Caller = (detail, { place = 'ziama', cap = newService() } = {}) => {
  const d = deps(cap);
  return handleGetWeatherSummary(
    { location_name: place, include: ['alerts'], detail }, d.noaa, {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
};

const CALLERS: Array<[string, Caller]> = [['get_alerts', getAlerts], ['get_weather_summary', getSummary]];

const count = (text: string, needle: string): number => text.split(needle).length - 1;
const lines = (text: string): string[] => text.split('\n');
const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);
const shownAreas = (text: string): string[] => [...text.matchAll(/^\*\*Area:\*\* (.*)$/gm)].map(match => match[1]);

/** The text of an answer, after the checks that hold for every answer of the country. */
async function textOf(call: Caller, detail: Detail, options?: Parameters<Caller>[1]): Promise<string> {
  const out = await call(detail, options);
  expect(out).not.toHaveProperty('isError');
  const { text } = out.content[0];
  for (const forbidden of [SENDER, CONTACT, 'undefined']) expect(text).not.toContain(forbidden);
  // The forged heading of the fixture is inside a fence; nothing else may hold the mark.
  expect(text.replace(/```\n[\s\S]*?\n```/g, '')).not.toContain('✅');
  expect(count(text, REASON)).toBe(1);
  expect(text).toContain('# Weather Alerts — Algeria\n');
  expect(count(text, FOOTER)).toBe(1);
  return text;
}

const logged: unknown[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  replies = new Map();
  logged.length = 0;
  nominatim.reverseCountry.mockClear();
  getPublicAlerts.mockClear();
  mockGet.mockReset();
  mockGet.mockImplementation((url: string) => {
    const reply = replies.get(url) ?? 404;
    return typeof reply === 'number'
      ? Promise.reject({ response: { status: reply } })
      : Promise.resolve({ data: reply, status: 200 });
  });
  for (const method of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, method).mockImplementation((...args: unknown[]) => void logged.push(args));
  }
});

afterEach(() => {
  const lookups = nominatim.reverseCountry.mock.calls.length;
  const googleCalls = getPublicAlerts.mock.calls.length;
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(lookups, 'the saved country code needs no reverse lookup').toBe(0);
  expect(googleCalls, 'Algeria never asks Google').toBe(0);
  const log = inspect(logged, { depth: 8 });
  for (const placeholder of [SENDER, CONTACT]) expect(log).not.toContain(placeholder);
});

describe('the shipped entry', () => {
  it('carries these values and sets no other option', () => {
    expect(NATIONAL_CAP_FEEDS.dz).toStrictEqual({
      name: 'Algeria',
      indexUrl: INDEX,
      indexKind: 'atom',
      polygonSource: 'none',
      preferLanguage: 'en',
      publisher: 'Office National de la Météorologie',
      attribution: 'Office National de la Météorologie (Algeria), via its public CAP feed (CC BY 4.0)',
      allowedHosts: ['ametvigilance.meteo.dz'],
      allowedPathPrefixes: ['/CAPs/'],
      strictIndexShape: true,
      discloseImpossibleExpiry: true,
      withholdAllClear: REASON,
      scopeEmptyAnswerToFeed: true,
      countLongerTranslation: true,
      nameAreasNotShown: true
    });
    expect(isNationalCapCountry('dz')).toBe(true);
  });
});

describe('the coverage texts', () => {
  it('the description names Algeria once, among the countries at country level', () => {
    const { description } = TOOL_DEFINITIONS.get_alerts;
    expect(count(description, 'Algeria')).toBe(1);
    expect(description).toContain('At country level, like the Philippines: Algeria, Bahrain, ');
  });

  it('the not-covered answer names Algeria once, among the countries at country level', async () => {
    const d = deps(newService());
    const place = { name: 'Nairobi', latitude: -1.29, longitude: 36.82, country_code: 'KE' };
    const store = { get: () => place, getAll: () => ({ x: place }) } as unknown as LocationStore;
    const out = await handleGetAlerts(
      { location_name: 'x' }, d.noaa, store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, undefined, d.cap
    );
    const { text } = out.content[0];
    expect(count(text, 'Algeria')).toBe(1);
    const group = /matched by alert polygon, and (.*), matched at country level;/.exec(text)?.[1] ?? '';
    expect(group).toContain('the Dominican Republic (INDOMET), Algeria (ONM) and India (NDMA SACHET)');
  });

  it('check_service_status names the publisher among the sources that it does not check', () => {
    expect(formatNotCheckedLine()).toContain('INDOMET and Office National de la Météorologie (Algeria);');
  });
});

describe.each(CALLERS)('Algeria, through %s', (_name, call) => {
  describe('with no warning in force, the whole answer is that none was found, and why that is no all-clear', () => {
    it.each<[string, Doc[]]>([
      ['an empty index', []],
      ['only an expired warning', [{ ...JIJEL, expires: '2026-12-29T06:15:00+00:00' }]],
      ['only a test message', [{ ...JIJEL, status: 'Test' }]]
    ])('%s', async (_label, docs) => {
      for (const detail of DETAILS) {
        serve(NOW, docs);
        expect(await textOf(call, detail)).toContain(EMPTY);
      }
    });
  });

  it.each<Detail>(['standard', 'full'])('a warning is listed at %s in its English text, once', async detail => {
    serve(NOW, [JIJEL]);
    const text = await textOf(call, detail);
    expect(lines(text)).toContain(INCOMPLETE);
    expect(lines(text)).toContain('**Headline:** Rain Moderate warning for the wilaya: Jijel');
    expect(shownAreas(text)).toEqual(['Jijel']);
    expect(lines(text)).toContain('**Expires:** 2026-12-29 12:00 (+00:00)');
    // The French block is first in the document, and it and the Arabic one are the same warning.
    expect(text).not.toMatch(/PLUIE|أمطار|could not be loaded|not shown/);
    if (detail === 'full') {
      expect(count(text, `\n\`\`\`\n${JIJEL.description}\n\`\`\`\n`)).toBe(1);
    }
  });

  it('a warning in force is counted and its province is named at summary', async () => {
    serve(NOW, [JIJEL]);
    const text = await textOf(call, 'summary');
    expect(lines(text)).toContain('**Country-level (no usable geometry):** Moderate: 1');
    expect(lines(text)).toContain('**Areas named:** Jijel');
    expect(lines(text)).toContain(INCOMPLETE);
  });

  it('a drawn outline never decides: the warning is listed in the town that it leaves out, and in the far south', async () => {
    for (const place of ['ziama', 'south']) {
      serve(NOW, [JIJEL]);
      const text = await textOf(call, 'standard', { place });
      expect(shownAreas(text)).toEqual(['Jijel']);
      expect(count(text, '**Country-level warnings**')).toBe(1);
      expect(text).not.toMatch(/elsewhere|beside your point|matched to your location/);
    }
  });

  it('an unread document beside a read one is counted, and so is a list of which nothing loaded', async () => {
    for (const detail of DETAILS) {
      serve(NOW, [JIJEL, { ...JIJEL, id: id('x'), province: 'Mila' }]);
      replies.set(docUrl(1), 404);
      let text = await textOf(call, detail);
      expect(lines(text)).toContain(NOT_LOADED);
      expect(text).toContain('Jijel');
      // A test message is read and hidden; the other document is not read.
      serve(NOW, [{ ...JIJEL, status: 'Test' }, JIJEL]);
      replies.set(docUrl(1), 404);
      text = await textOf(call, detail);
      expect(lines(text)).toContain(NOT_LOADED);
      expect(text).not.toContain(EMPTY);
    }
  });

  it('when no document could be read there is no list and no all-clear', async () => {
    for (const detail of DETAILS) {
      serve(NOW, [JIJEL]);
      replies.set(docUrl(0), 404);
      const text = await textOf(call, detail);
      expect(lines(text)).toContain(INCOMPLETE);
      expect(lines(text)).toContain(NOT_LOADED);
      expect(text).not.toMatch(/✅|No active weather alert found/);
    }
  });

  it.each<[string, Partial<Doc>]>([
    ['French', { frenchExpires: '2026-12-29T18:00:00+00:00' }],
    ['Arabic', { arabicExpires: '2026-12-29T18:00:00+00:00', frenchExpires: '2026-12-29T11:00:00+00:00' }],
    ['French, with no readable end', { frenchExpires: 'ce soir' }]
  ])('a warning that ends later in another language counts as not loaded after its English end: %s', async (_, ends) => {
    for (const detail of DETAILS) {
      const doc = { ...JIJEL, ...ends };
      serve(new Date('2026-12-29T11:59:00Z'), [doc]);
      expect(await textOf(call, detail)).not.toContain('could not be loaded');
      serve(new Date('2026-12-29T12:01:00Z'), [doc]);
      const text = await textOf(call, detail);
      expect(lines(text)).toContain(NOT_LOADED);
      expect(text).not.toContain('✅');
    }
  });

  it('a warning that ends earlier in another language ends with its English text', async () => {
    serve(new Date('2026-12-29T12:01:00Z'), [{ ...JIJEL, frenchExpires: '2026-12-29T11:00:00+00:00' }]);
    expect(await textOf(call, 'standard')).toContain(EMPTY);
  });

  it('with more warnings than the limit, every province is shown or named', async () => {
    const provinces = Array.from({ length: 27 }, (_, n) => `Province ${n + 1}`);
    const docs = provinces.map((province, n): Doc => ({ ...JIJEL, id: id(`many.${n}`), province }));
    for (const [detail, shown] of [['standard', 10], ['full', 25]] as const) {
      serve(NOW, docs);
      const text = await textOf(call, detail);
      expect(shownAreas(text)).toHaveLength(shown);
      const rest = /\*Areas of the (\d+) warnings not shown: (.*?)\. The area can differ/.exec(text);
      expect(rest?.[1]).toBe(String(27 - shown));
      expect(new Set([...shownAreas(text), ...(rest?.[2].split('; ') ?? [])])).toEqual(new Set(provinces));
    }
    serve(NOW, docs);
    const named = /\*\*Areas named:\*\* (.*)/.exec(await textOf(call, 'summary'))?.[1].split('; ');
    expect(named).toEqual(expect.arrayContaining(provinces));
  });

  it('a new list replaces the old one when the kept list expires, and not before', async () => {
    // One service for all calls: the kept list is the point of this row.
    const cap = newService();
    serve(NOW, [JIJEL]);
    expect(shownAreas(await textOf(call, 'standard', { cap }))).toEqual(['Jijel']);
    const indexReads = (): number => requested().filter(url => url === INDEX).length;
    // 06:16Z on 29 December: new identifiers, and the old entries are gone. Jijel's document stays on the host.
    const rewritten: Doc = { ...JIJEL, id: id('2026.12.29.6.16.34.48901'), province: 'Setif', sent: '2026-12-29T06:16:34+00:00' };
    serve(new Date(NOW.getTime() + CacheConfig.ttl.alerts - 1000), [rewritten], 1);
    expect(shownAreas(await textOf(call, 'standard', { cap }))).toEqual(['Jijel']);
    expect(indexReads()).toBe(1);
    vi.setSystemTime(NOW.getTime() + CacheConfig.ttl.alerts + 1);
    expect(shownAreas(await textOf(call, 'standard', { cap }))).toEqual(['Setif']);
    expect(indexReads()).toBe(2);
  });

  it('a warning that expired before it was sent counts as not loaded for 24 hours, then as ended', async () => {
    const wrong: Doc = { ...JIJEL, expires: '2026-12-28T12:00:00+00:00' };
    for (const detail of DETAILS) {
      serve(new Date('2026-12-30T05:00:26Z'), [wrong]);
      const text = await textOf(call, detail);
      expect(lines(text)).toContain(NOT_LOADED);
      expect(text).not.toContain(EMPTY);
      vi.setSystemTime(new Date('2026-12-30T05:00:28Z'));
      expect(await textOf(call, detail)).toContain(EMPTY);
    }
  });

  it('the lists of 2025 are read: the empty one of May, and the one of September with a warning', async () => {
    vi.setSystemTime(NOW);
    replies.set(INDEX, indexXml([], ENVELOPE_2025_05));
    expect(await textOf(call, 'standard')).toContain(EMPTY);
    replies.set(INDEX, indexXml([docUrl(0)], ENVELOPE_2025_09));
    replies.set(docUrl(0), docXml(JIJEL));
    expect(shownAreas(await textOf(call, 'standard'))).toEqual(['Jijel']);
  });

  it.each<[string, string]>([
    ['the http: form of July 2024', 'http://ametvigilance.meteo.dz/CAPs/doc-0.xml'],
    ['another host', 'https://meteo.example.invalid/CAPs/doc-0.xml'],
    ['another folder', `${HOST}/rss/doc-0.xml`],
    ['an escaped way out of the folder', `${HOST}/CAPs/%2e%2e/rss/doc-0.xml`]
  ])('a link in %s is never asked for, and is counted', async (_label, link) => {
    vi.setSystemTime(NOW);
    replies.set(INDEX, indexXml([link, docUrl(1)]));
    replies.set(link, docXml(JIJEL));
    replies.set(docUrl(1), docXml({ ...JIJEL, id: id('y'), province: 'Mila' }));
    const text = await textOf(call, 'standard');
    expect(requested()).toEqual([INDEX, docUrl(1)]);
    expect(lines(text)).toContain(NOT_LOADED);
    expect(shownAreas(text)).toEqual(['Mila']);
  });

  it.each<[string, string | number]>([
    ['a list that is refused', 403],
    ['an empty list with no time', indexXml([], '<id>urn:oid:2.49.0.1.12.0</id><title>Weather Alerts</title>')],
    ['an RSS body', '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><link>https://ametvigilance.meteo.dz</link></channel></rss>'],
    ['the page of the web app', '<!doctype html><html lang="en"><head><title>Vigilance</title></head><body></body></html>']
  ])('%s is a failure, never an empty list', async (_label, reply) => {
    vi.setSystemTime(NOW);
    replies.set(INDEX, reply);
    if (call === getAlerts) {
      await expect(call('standard')).rejects.toThrow(/^Office National de la Météorologie alert feed /);
      return;
    }
    const { text } = (await call('standard')).content[0];
    expect(text).toContain('## alerts (unavailable)');
    expect(text).not.toMatch(/✅|No active weather alert found/);
  });
});
