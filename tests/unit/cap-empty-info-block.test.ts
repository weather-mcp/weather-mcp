/**
 * An `info` block that says nothing besides its language is no message (plan-alert-safety-leftovers-2,
 * D2). As a plain record it printed an empty warning, and as an `Update` it ended the warning that it
 * names. Its record is never shown now. It stays in the list, so that a reference to its identifier is not
 * taken for another message (`cap-second-info-block.test.ts` holds those rows).
 * The pure test, a national feed through the real service and handler, Argentina, the language editions
 * and the Dutch documents.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { hasInfoContent } from '../../src/utils/capActiveFilter.js';
import { parseCapDocument } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { capDocument, DOCUMENT_FOLDER, exchange, INDEX_PATH, madeReplies } from '../helpers/meteoAlarmShortList.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const NOW = new Date('2026-12-24T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('hasInfoContent', () => {
  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['a text', 'Storm'],
    ['an empty object', {}],
    ['a language only', { language: 'en' }],
    ['null fields', { event: null, area: null, responseType: null, expires: null }],
    ['blank texts', { event: ' ', headline: '', description: '\n', instruction: '\t', severity: ' ' }],
    ['an unreadable expiry', { expires: '' }],
    ['fields that do not count', { urgency: 'Immediate', certainty: 'Likely', onset: '2026-12-24T12:00:00Z', senderName: 'Met' }],
    ['an empty response type', { responseType: ['', null] }],
    ['no area', { area: [] }],
    ['an area with nothing in it', { area: [{}, null, 'Zone'] }],
    ['an area of empty parts', { area: [{ areaDesc: '', geocode: [], polygon: [] }] }],
    ['a blank polygon', { area: [{ polygon: ['  '] }] }],
    ['a geocode with a scheme name only', { area: [{ geocode: [{ valueName: 'EMMA_ID', value: '' }] }] }],
    ['an empty geocode in the form of the parser', { area: [{ geocode: [''], polygon: [''] }] }]
  ])('no content: %s', (_name, info) => {
    expect(hasInfoContent(info)).toBe(false);
  });

  it.each<[string, unknown]>([
    ['an event', { event: 'Storm' }],
    ['a headline', { headline: 'Storm' }],
    ['a description', { description: 'Storm' }],
    ['an instruction', { instruction: 'Stay in' }],
    ['a severity', { severity: 'Severe' }],
    ['an expiry', { expires: 'soon' }],
    ['a response type', { responseType: ['AllClear'] }],
    ['an area name', { area: [{}, { areaDesc: 'Zone' }] }],
    ['a polygon list', { area: [{ polygon: ['0,0 0,1 1,1 0,0'] }] }],
    ['a polygon text', { area: [{ polygon: '0,0 0,1 1,1 0,0' }] }],
    ['only a geocode', { area: [{ geocode: [{ valueName: 'EMMA_ID', value: 'DE1' }] }] }],
    ['one geocode object', { area: [{ geocode: { value: 'DE1' } }] }],
    ['a geocode text', { area: [{ geocode: 'DE1' }] }]
  ])('content: %s', (_name, info) => {
    expect(hasInfoContent(info)).toBe(true);
  });

  it('an area with an empty geocode and an empty polygon in XML has no content', () => {
    const doc = parseCapDocument(
      '<alert><identifier>A</identifier><info><language>en</language><area><geocode/><polygon/></area></info></alert>'
    );
    expect(doc.info).toHaveLength(1);
    expect(hasInfoContent(doc.info?.[0])).toBe(false);
  });
});

describe('a national feed', () => {
  const SENT = '2026-12-24T08:00:00+00:00';
  const BASE = 'https://publicalert.pagasa.dost.gov.ph/output/';
  const FULL =
    '<info><language>en</language><event>Heavy Rain</event><severity>Severe</severity>' +
    '<expires>2026-12-25T00:00:00+00:00</expires><headline>Old headline</headline>' +
    '<area><areaDesc>Luzon</areaDesc></area></info>';

  function serviceWith(msgType: string, info: string): NationalCapService {
    const xml = (id: string, type: string, references: string, block: string): string =>
      `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${id}</identifier><sender>s@example.org</sender>` +
      `<sent>${SENT}</sent><status>Actual</status><msgType>${type}</msgType>${references}${block}</alert>`;
    const bodies: Record<string, string> = {
      [NATIONAL_CAP_FEEDS.ph.indexUrl]:
        `<feed xmlns="http://www.w3.org/2005/Atom"><id>f</id><title>PAGASA</title><updated>${SENT}</updated>` +
        ['old', 'new']
          .map(id => `<entry><id>${id}</id><updated>${SENT}</updated><link type="application/cap+xml" href="${BASE}${id}.xml"/></entry>`)
          .join('') +
        '</feed>',
      [`${BASE}old.xml`]: xml('old', 'Alert', '', FULL),
      [`${BASE}new.xml`]: xml('new', msgType, `<references>s@example.org,old,${SENT}</references>`, info)
    };
    const service = new NationalCapService();
    (service as unknown as { client: { get: unknown } }).client.get = async (url: string) => ({
      status: 200,
      data: bodies[url]
    });
    return service;
  }

  async function answer(service: NationalCapService): Promise<string> {
    const out = await handleGetAlerts(
      { latitude: 14.5995, longitude: 120.9842 },
      {} as NOAAService,
      { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
      {} as GeocodingService,
      {} as MeteoAlarmService,
      { getMarineZones: async () => [] } as unknown as GeoMetService,
      nominatimAnswering('ph'),
      { isKeyAvailable: () => false } as unknown as GoogleWeatherService,
      service
    );
    return out.content[0].text;
  }

  it('an Update with a language only leaves the old warning and is counted', async () => {
    const service = serviceWith('Update', '<info><language>en</language></info>');
    const result = await service.getWarnings('ph');
    expect(result.warnings.map(w => w.identifier)).toEqual(['old']);
    expect(result.unavailableCount).toBe(1);
    expect(result.documentOutcomes).toMatchObject({ loaded: 2, unusable: 0 });
    const text = await answer(service);
    expect(text).toContain('Old headline');
    expect(text).toContain('1 alert in the PAGASA-DOST feed could not be loaded');
    expect(text).not.toContain('✅');
  });

  it('a Cancel with a language only ends it', async () => {
    const result = await serviceWith('Cancel', '<info><language>en</language></info>').getWarnings('ph');
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(0);
  });
});

describe('Argentina and the language editions', () => {
  const SENT = '2026-12-24T11:50:00+00:00';
  const EMPTY = '<info><language>es</language></info>';
  const FULL =
    '<info><language>es</language><event>Tormenta</event><severity>Severe</severity>' +
    '<expires>2026-12-25T00:00:00+00:00</expires><headline>Tormenta</headline><area><areaDesc>Zona</areaDesc></area></info>';
  const document = (id: string, status: string, info: string, msgType = 'Alert', references = ''): string =>
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${id}</identifier><sender>s@example.org</sender>` +
    `<sent>${SENT}</sent><status>${status}</status><msgType>${msgType}</msgType>${references}${info}</alert>`;

  /** Each index with its documents; an index that is not named has no item. */
  function serviceFor(indexes: Array<[indexUrl: string, folder: string, documents: string[]]>): NationalCapService {
    const bodies = new Map<string, string>();
    for (const [indexUrl, folder, documents] of indexes) {
      const items = documents.map((xml, i) => {
        bodies.set(`${folder}${i}.xml`, xml);
        return `<item><title>t</title><guid>${folder}${i}</guid><link>${folder}${i}.xml</link><pubDate>Thu, 24 Dec 2026 11:50:00 GMT</pubDate></item>`;
      });
      bodies.set(indexUrl, `<rss version="2.0"><channel><title>Alerts</title><link>${folder}</link>${items.join('')}</channel></rss>`);
    }
    const service = new NationalCapService();
    (service as unknown as { client: { get: unknown } }).client.get = async (url: string) => ({
      status: 200,
      data: indexUrlIsText(url) ? bodies.get(url) : Buffer.from(bodies.get(url) ?? '')
    });
    return service;
  }
  const indexUrlIsText = (url: string): boolean => !url.startsWith('https://ssl.smn.gob.ar');

  const update = document('NEW', 'Actual', EMPTY, 'Update', `<references>s@example.org,OLD,${SENT}</references>`);
  const old = document('OLD', 'Actual', FULL);
  const test = document('TEST', 'Test', EMPTY);

  it('Argentina: an empty Update is counted and never listed, and an empty Test says nothing', async () => {
    const { indexUrl } = NATIONAL_CAP_FEEDS.ar;
    const folder = 'https://ssl.smn.gob.ar/feeds/CAP/avisocorto/';
    const result = await serviceFor([[indexUrl, folder, [old, update, test]]]).getWarnings('ar');
    expect(result.warnings.map(w => [w.identifier, w.event])).toEqual([['OLD', 'Tormenta']]);
    expect(result.unavailableCount).toBe(1);
  });

  it('Turks and Caicos: the same in one edition, and no edition lists an empty entry', async () => {
    const root = 'https://cap-sources.s3.amazonaws.com/tc-gov-';
    const result = await serviceFor([
      [`${root}en/rss.xml`, `${root}en/`, [test]],
      [`${root}ht/rss.xml`, `${root}ht/`, []],
      [`${root}es/rss.xml`, `${root}es/`, [old, update, test]]
    ]).getWarnings('tc');
    expect(result.warnings.map(w => [w.identifier, w.event])).toEqual([['OLD', 'Tormenta']]);
    expect(result.unavailableCount).toBe(1);
    expect(result).not.toHaveProperty('unreadLanguages');
  });
});

describe('the Dutch documents', () => {
  it('a document with a language only is one entry not read, and the document is not kept', async () => {
    const replies = madeReplies(['a', 'b']);
    replies[`${DOCUMENT_FOLDER}b`] = capDocument('b').replace(/<info>.*<\/info>/, '<info><language>en-GB</language></info>');
    const { service, paths, requests } = exchange(replies);
    const list = await service.getWarnings('nl');
    expect(list.map(w => w.identifier)).toEqual(['NL.a']);
    expect(list.unreadableCount).toBe(1);
    expect(list.documentOutcomes).toMatchObject({ loaded: 2, unusable: 0 });
    requests.length = 0;
    expect((await service.getWarnings('nl')).unreadableCount).toBe(1);
    expect(paths()).toEqual([]);
    // The list has ended in the cache; the document with content is still there.
    vi.setSystemTime(new Date(NOW.getTime() + 6 * 60_000));
    expect((await service.getWarnings('nl')).unreadableCount).toBe(1);
    expect(paths()).toEqual([INDEX_PATH, `${DOCUMENT_FOLDER}b`]);
  });
});
