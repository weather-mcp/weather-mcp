/**
 * SMN Argentina writes UTC clock times with the label `-03:00`. The shipped `ar` feed sets
 * `utcStampedAs`, so the service corrects each document that proves the fault, once, before it is
 * cached. A document that proves nothing keeps its published times: after a repair at SMN a
 * correction would end a live warning three hours early, which is a false all-clear.
 *
 * Drives the shipped feed entry through the mocked axios seam (G70), and the real `handleGetAlerts`
 * where a row is about the answer.
 *
 * See .devdocs/plan-argentina-warning-times-impl.md T3.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: mockGet,
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapFeed, NationalCapWarning } from '../../src/types/cap.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

/** In Misiones, inside the ring that every document here draws. */
const POINT = { latitude: -26.4, longitude: -54.2 };
const RING = '-27,-55 -27,-53.5 -25.5,-53.5 -25.5,-55 -27,-55';

const LINE =
  "*SMN Argentina's feed labels UTC times as Argentine time. The times below are corrected to Argentine time.*";
const ALL_CLEAR = '✅ **No active weather alerts for your location in Argentina.**';

/** One index item and its document. */
interface Listed {
  url: string;
  pubDate: string;
  body: string;
}

interface DocTimes {
  sent: string;
  expires: string;
  identifier?: string;
  /** The last part of the document's URL. */
  file?: string;
}

const SSL = 'https://ssl.smn.gob.ar/feeds/CAP/';

/** A short notice: no `onset`, and the index sends an empty `pubDate`. */
function notice({ sent, expires, identifier = 'urn:oid:notice', file = '2026_12_22_1301' }: DocTimes): Listed {
  return {
    url: `${SSL}avisocortoplazo/${file}_cap_es.xml`,
    pubDate: '',
    body:
      `<?xml version = "1.0" encoding = "UTF-8"?>\n<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">\n` +
      `<cap:identifier>${identifier}</cap:identifier><cap:sender>smn@smn.gov.ar</cap:sender><cap:sent>${sent}</cap:sent>` +
      `<cap:status>Actual</cap:status><cap:msgType>Alert</cap:msgType><cap:scope>Public</cap:scope><cap:info>` +
      `<cap:category>Met</cap:category><cap:event>TORMENTAS FUERTES</cap:event><cap:urgency>Immediate</cap:urgency>` +
      `<cap:severity>Severe</cap:severity><cap:certainty>Observed</cap:certainty><cap:expires>${expires}</cap:expires>` +
      `<cap:headline>AVISO NARANJA POR TORMENTAS FUERTES</cap:headline>` +
      `<cap:area><cap:areaDesc>MISIONES: IGUAZU. </cap:areaDesc><cap:polygon>${RING}</cap:polygon>\n</cap:area>\n` +
      `</cap:info>\n</cap:alert>`
  };
}

interface AreaDoc extends DocTimes {
  onset: string;
  event?: string;
  references?: string;
}

/** An area warning: `onset`, an empty `areaDesc`, and an end at the end of one of SMN's periods. */
function area(d: AreaDoc): Listed {
  const refs = d.references === undefined ? '' : `<references>${d.references}</references>`;
  return {
    url: `${SSL}xml_generados/${d.file ?? 'CAP_20261222121304_Tormenta_Llanura_alertas_alertas_65'}.xml`,
    pubDate: 'Tue, 22 Dec 2026 13:00:03 GMT',
    body:
      `<?xml version="1.0"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">` +
      `<identifier>${d.identifier ?? 'urn:oid:area'}</identifier><sender>smn@smn.gob.ar</sender><sent>${d.sent}</sent>` +
      `<status>Actual</status><msgType>${d.references === undefined ? 'Alert' : 'Update'}</msgType><scope>Public</scope>${refs}` +
      `<info><language>es-AR</language><category>Met</category><event>${d.event ?? 'Tormentas'}</event>` +
      `<urgency>Future</urgency><severity>Moderate</severity><certainty>Likely</certainty>` +
      `<onset>${d.onset}</onset><expires>${d.expires}</expires><headline>${d.event ?? 'Tormentas'}</headline>` +
      `<area><areaDesc></areaDesc><polygon>${RING}</polygon></area></info></alert>`
  };
}

/** SMN's notice of 13:01 UTC on 22 December, as published, and the same notice after a repair. */
const NOTICE = notice({ sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-22T15:01:00-03:00' });
const NOTICE_REPAIRED = notice({ sent: '2026-12-22T10:01:00-03:00', expires: '2026-12-22T12:01:00-03:00' });

const indexReads = (): string[] => requested().filter(url => !url.endsWith('.xml'));
const documentReads = (): string[] => requested().filter(url => url.endsWith('.xml'));
function requested(): string[] {
  return mockGet.mock.calls.map(call => call[0] as string);
}

/** Answer the feed's index with `listed`, and each document at its own URL. */
function serve(feed: NationalCapFeed, listed: Listed[]): void {
  const items = listed.map(
    ({ url, pubDate }) =>
      `<item>\n<title>Aviso</title>\n<link>${url}</link>\n<guid>${url}</guid>\n<pubDate>${pubDate}</pubDate>\n</item>\n`
  );
  const index =
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">\n<channel>\n<title>Avisos</title>\n` +
    `<link>${feed.indexUrl}</link>\n<description>Avisos</description>\n${items.join('')}</channel>\n</rss>`;
  const bodies = new Map(listed.map(({ url, body }) => [url, body]));
  mockGet.mockImplementation((url: string) => {
    const data = url === feed.indexUrl ? index : bodies.get(url);
    return data === undefined
      ? Promise.reject(new Error('unexpected URL'))
      : Promise.resolve({ data, status: 200 });
  });
}

/**
 * A new service with its default clock, so the correction, the lifecycle filter and both cache ages
 * move with the fake system time (G67). It is built on real timers, so the cache's cleanup interval
 * is not a fake one (G133).
 */
function openService(country = 'ar', feed: NationalCapFeed = NATIONAL_CAP_FEEDS[country]): NationalCapService {
  vi.useRealTimers();
  const service = new NationalCapService({ feeds: { [country]: feed } });
  vi.useFakeTimers();
  return service;
}

/** The warnings of a cold read at one instant. */
async function readAt(at: string, listed: Listed[], feed?: NationalCapFeed): Promise<NationalCapWarning[]> {
  serve(NATIONAL_CAP_FEEDS.ar, listed);
  const service = openService('ar', feed);
  vi.setSystemTime(new Date(at));
  const result = await service.getWarnings('ar');
  expect(result.unavailableCount).toBe(0);
  return result.warnings;
}

/** The lines of a `get_alerts` answer at the fake clock's time. */
async function answerLines(service: NationalCapService, country = 'ar'): Promise<string[]> {
  const out = await handleGetAlerts(
    { ...POINT, detail: 'standard' },
    { getStations: vi.fn(), getAlerts: vi.fn() } as unknown as NOAAService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService,
    { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatimAnswering(country),
    { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
    service
  );
  return out.content[0].text.split('\n');
}

/** The lines of a cold `get_alerts` answer at one instant. */
async function answerAt(at: string, listed: Listed[], feed?: NationalCapFeed): Promise<string[]> {
  serve(NATIONAL_CAP_FEEDS.ar, listed);
  const service = openService('ar', feed);
  vi.setSystemTime(new Date(at));
  return answerLines(service);
}

const AS_PUBLISHED: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, utcStampedAs: undefined };

describe("Argentina's warning times", () => {
  beforeEach(() => {
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('a short notice ends at its true end', () => {
    it('is in the answer one minute before, with its corrected times', async () => {
      const lines = await answerAt('2026-12-22T15:00:00Z', [NOTICE]);

      expect(lines).toContain('**Issued:** 2026-12-22 10:01 (-03:00)');
      expect(lines).toContain('**Expires:** 2026-12-22 12:01 (-03:00)');
      expect(lines.filter(line => line === LINE)).toHaveLength(1);
      expect(lines).not.toContain(ALL_CLEAR);
    });

    it('is gone at that minute, and the answer is the all-clear', async () => {
      const lines = await answerAt('2026-12-22T15:01:00Z', [NOTICE]);

      expect(lines).toContain(ALL_CLEAR);
      expect(lines.join('\n')).not.toContain('TORMENTAS FUERTES');
      expect(lines).not.toContain(LINE);
    });

    it('ends for a reader who already has it in the cache', async () => {
      serve(NATIONAL_CAP_FEEDS.ar, [NOTICE]);
      const service = openService();
      vi.setSystemTime(new Date('2026-12-22T15:00:00Z'));
      expect(await answerLines(service)).toContain('**Expires:** 2026-12-22 12:01 (-03:00)');
      vi.setSystemTime(new Date('2026-12-22T15:01:00Z'));
      expect(await answerLines(service)).toContain(ALL_CLEAR);
      // Both answers came from one read of the feed.
      expect(requested()).toHaveLength(2);
    });

    it('control: without the setting it is still shown at that minute, three hours late', async () => {
      const lines = await answerAt('2026-12-22T15:01:00Z', [NOTICE], AS_PUBLISHED);

      expect(lines).toContain('**Expires:** 2026-12-22 15:01 (-03:00)');
      expect(lines).not.toContain(ALL_CLEAR);
      expect(lines).not.toContain(LINE);
    });
  });

  describe('after a repair at SMN nothing is corrected', () => {
    it('a notice in true local time keeps its times and stays until its end', async () => {
      const before = await answerAt('2026-12-22T15:00:00Z', [NOTICE_REPAIRED]);
      expect(before).toContain('**Issued:** 2026-12-22 10:01 (-03:00)');
      expect(before).toContain('**Expires:** 2026-12-22 12:01 (-03:00)');
      expect(before).not.toContain(LINE);

      const after = await answerAt('2026-12-22T15:01:00Z', [NOTICE_REPAIRED]);
      expect(after).toContain(ALL_CLEAR);
    });

    it('a notice in true local time is not corrected when it is read at once', async () => {
      const [warning] = await readAt('2026-12-22T13:01:05Z', [NOTICE_REPAIRED]);

      expect(warning.expires).toBe('2026-12-22T12:01:00-03:00');
      expect('issued' in warning).toBe(false);
    });

    it('an area warning in true local time keeps its end', async () => {
      const repaired = area({
        sent: '2026-12-22T09:12:48-03:00',
        onset: '2026-12-22T09:12:48-03:00',
        expires: '2026-12-22T11:59:59-03:00'
      });
      const [warning] = await readAt('2026-12-22T14:59:58Z', [repaired]);

      expect(warning.sent).toBe('2026-12-22T09:12:48-03:00');
      expect(warning.onset).toBe('2026-12-22T09:12:48-03:00');
      expect(warning.expires).toBe('2026-12-22T11:59:59-03:00');
      expect('issued' in warning).toBe(false);
    });
  });

  describe('a repair that reaches one field first hides no live warning', () => {
    it('a notice with a true end and a mislabelled send time stays until that end', async () => {
      const mixed = notice({ sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-22T12:01:00-03:00' });
      const during = await answerAt('2026-12-22T13:22:33Z', [mixed]);
      expect(during).toContain('**Expires:** 2026-12-22 12:01 (-03:00)');
      expect(during).not.toContain(ALL_CLEAR);
      expect(during).not.toContain(LINE);

      expect(await answerAt('2026-12-22T15:01:00Z', [mixed])).toContain(ALL_CLEAR);
    });

    it('an area warning in true local time with an old pubDate stays until its end', async () => {
      const repaired = {
        ...area({
          sent: '2026-12-22T09:12:48-03:00',
          onset: '2026-12-22T09:12:48-03:00',
          expires: '2026-12-22T11:59:59-03:00'
        }),
        pubDate: 'Tue, 22 Dec 2026 11:40:00 GMT'
      };
      const during = await answerAt('2026-12-22T13:22:33Z', [repaired]);
      expect(during).toContain('**Expires:** 2026-12-22 11:59 (-03:00)');
      expect(during).not.toContain(LINE);

      expect(await answerAt('2026-12-22T14:59:59Z', [repaired])).toContain(ALL_CLEAR);
    });
  });

  it('one proven document does not correct the others in the feed', async () => {
    const proven = notice({ sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-22T17:01:00-03:00' });
    const unproven = notice({
      sent: '2026-12-22T10:05:00-03:00',
      expires: '2026-12-22T12:05:00-03:00',
      identifier: 'urn:oid:other',
      file: '2026_12_22_1005'
    });
    for (const listed of [[proven, unproven], [unproven, proven]]) {
      const warnings = await readAt('2026-12-22T13:22:33Z', listed);
      const ends = warnings.map(w => [w.issued, w.expires]);
      expect(ends).toHaveLength(2);
      expect(ends).toContainEqual(['2026-12-22T10:01:00-03:00', '2026-12-22T14:01:00-03:00']);
      expect(ends).toContainEqual([undefined, '2026-12-22T12:05:00-03:00']);
    }
  });

  it('an area warning is corrected at any time, by the end of its period', async () => {
    const published = area({
      sent: '2026-12-22T12:12:48-03:00',
      onset: '2026-12-23T21:00:00-03:00',
      expires: '2026-12-24T14:59:59-03:00'
    });
    // A day later `sent` is in the past however it is read, so the time of the read proves nothing.
    const [warning] = await readAt('2026-12-23T13:22:33Z', [{ ...published, pubDate: '' }]);

    expect(warning.sent).toBe('2026-12-22T12:12:48-03:00');
    expect(warning.issued).toBe('2026-12-22T09:12:48-03:00');
    expect(warning.onset).toBe('2026-12-23T18:00:00-03:00');
    expect(warning.expires).toBe('2026-12-24T11:59:59-03:00');
  });

  it("the index entry's pubDate reaches the proof", async () => {
    // A heat warning read a day late: no `onset`, so only its `pubDate` can prove the fault.
    const heat = notice({ sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-24T13:01:00-03:00' });
    const at = '2026-12-23T13:22:33Z';
    const [proven] = await readAt(at, [{ ...heat, pubDate: 'Tue, 22 Dec 2026 13:36:00 GMT' }]);
    expect(proven.expires).toBe('2026-12-24T10:01:00-03:00');

    const [unproven] = await readAt(at, [heat]);
    expect(unproven.expires).toBe('2026-12-24T13:01:00-03:00');
  });

  describe('the limit for a notice that is first read late', () => {
    // `pubDate` is empty and there is no `onset`, so only the time of the read can prove the fault.
    it('2 hours 29 minutes after its true issue it is corrected', async () => {
      const long = notice({ sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-22T17:01:00-03:00' });
      const [warning] = await readAt('2026-12-22T15:30:00Z', [long]);

      expect(warning.issued).toBe('2026-12-22T10:01:00-03:00');
      expect(warning.expires).toBe('2026-12-22T14:01:00-03:00');
    });

    it('2 hours 31 minutes after it, it is shown with its published times', async () => {
      const [warning] = await readAt('2026-12-22T15:32:00Z', [NOTICE]);

      expect(warning.expires).toBe('2026-12-22T15:01:00-03:00');
      expect('issued' in warning).toBe(false);
    });

    it('the time that counts is when the document arrived, not when the read began', async () => {
      serve(NATIONAL_CAP_FEEDS.ar, [NOTICE]);
      const answer = mockGet.getMockImplementation() as (url: string) => Promise<unknown>;
      mockGet.mockImplementation((url: string) => {
        if (url === NOTICE.url) vi.setSystemTime(new Date('2026-12-22T15:32:00Z'));
        return answer(url);
      });
      const service = openService();
      vi.setSystemTime(new Date('2026-12-22T15:30:00Z'));
      const { warnings } = await service.getWarnings('ar');

      expect(warnings).toHaveLength(1);
      expect('issued' in warnings[0]).toBe(false);
    });
  });

  it('a cached document keeps its correction when the read time no longer proves it', async () => {
    const heat = notice({ sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-23T13:01:00-03:00' });
    serve(NATIONAL_CAP_FEEDS.ar, [heat]);
    const service = openService();
    vi.setSystemTime(new Date('2026-12-22T13:22:00Z'));
    const first = await service.getWarnings('ar');
    vi.setSystemTime(new Date('2026-12-22T16:22:00Z'));
    const second = await service.getWarnings('ar');

    expect(indexReads()).toHaveLength(2);
    expect(documentReads()).toEqual([heat.url]);
    for (const { warnings } of [first, second]) {
      expect(warnings.map(w => [w.issued, w.expires])).toEqual([
        ['2026-12-22T10:01:00-03:00', '2026-12-23T10:01:00-03:00']
      ]);
    }
  });

  describe('identity', () => {
    const old = area({
      identifier: 'urn:oid:old',
      file: 'old',
      event: 'Lluvias',
      sent: '2026-12-22T09:01:00-03:00',
      onset: '2026-12-22T15:00:00-03:00',
      expires: '2026-12-23T14:59:59-03:00'
    });
    const updateNaming = (sent: string): Listed =>
      area({
        identifier: 'urn:oid:new',
        file: 'new',
        event: 'Tormentas',
        sent: '2026-12-22T12:12:48-03:00',
        onset: '2026-12-22T15:00:00-03:00',
        expires: '2026-12-23T14:59:59-03:00',
        references: `smn@smn.gob.ar,urn:oid:old,${sent}`
      });
    const eventsWith = async (update: Listed): Promise<Array<string | undefined>> => {
      const warnings = await readAt('2026-12-22T13:22:33Z', [old, update]);
      expect(warnings.every(w => w.issued !== undefined)).toBe(true);
      return warnings.map(w => w.event).sort();
    };

    it('an Update that names the published send time still ends the old warning (G239)', async () => {
      expect(await eventsWith(updateNaming('2026-12-22T09:01:00-03:00'))).toEqual(['Tormentas']);
    });

    it('control: the corrected send time names no message, so it ends nothing', async () => {
      expect(await eventsWith(updateNaming('2026-12-22T06:01:00-03:00'))).toEqual(['Lluvias', 'Tormentas']);
    });

    it('one warning listed at two URLs is one entry, corrected', async () => {
      const times = { sent: '2026-12-22T13:01:00-03:00', expires: '2026-12-22T15:01:00-03:00' };
      const warnings = await readAt('2026-12-22T13:22:33Z', [
        notice({ ...times, file: 'a' }),
        notice({ ...times, file: 'b' })
      ]);

      expect(documentReads()).toHaveLength(2);
      expect(warnings.map(w => w.expires)).toEqual(['2026-12-22T12:01:00-03:00']);
    });
  });

  describe('the other feeds', () => {
    it('ar is the only feed with the setting, and no feed has it beside discloseImpossibleExpiry', () => {
      const feeds = Object.entries(NATIONAL_CAP_FEEDS);
      expect(feeds).toHaveLength(28);
      // A second feed needs its own words in the handler's line about corrected times.
      expect(feeds.filter(([, feed]) => feed.utcStampedAs !== undefined).map(([key]) => key)).toEqual(['ar']);
      expect(NATIONAL_CAP_FEEDS.ar.utcStampedAs).toBe('-03:00');
      // That rule compares `expires` with `sent`, which stays as published on a corrected warning.
      expect(
        feeds.filter(([, feed]) => feed.utcStampedAs !== undefined && feed.discloseImpossibleExpiry === true)
      ).toEqual([]);
    });

    // Brazil's label is the same, but only its issue time is in UTC (`sentUtcStampedAs`). This document would meet
    // the second and the third proof of Argentina's rule, which would end it three hours early.
    const brazilian: Listed = {
      ...area({
        sent: '2026-12-22T13:01:00-03:00',
        onset: '2026-12-22T15:00:00-03:00',
        expires: '2026-12-23T14:59:59-03:00'
      }),
      url: 'https://apiprevmet3.inmet.gov.br/avisos/rss/56582.xml'
    };
    const brazilLines = async (feed: NationalCapFeed): Promise<string[]> => {
      serve(NATIONAL_CAP_FEEDS.br, [brazilian]);
      const service = openService('br', feed);
      vi.setSystemTime(new Date('2026-12-22T13:22:33Z'));
      return answerLines(service, 'br');
    };

    it('a Brazilian document that would meet a proof keeps its start and end: only its issue time is corrected', async () => {
      const lines = await brazilLines(NATIONAL_CAP_FEEDS.br);

      expect(lines).toContain('**Issued:** 2026-12-22 10:01 (-03:00)');
      expect(lines).toContain('**Onset:** 2026-12-22 15:00 (-03:00)');
      expect(lines).toContain('**Expires:** 2026-12-23 14:59 (-03:00)');
      expect(lines.join('\n')).not.toContain('labels UTC times');
      expect(lines.filter(line => line.startsWith('*Data source:'))).toEqual([
        `*Data source: ${NATIONAL_CAP_FEEDS.br.attribution}; alert text shown unmodified as issued, issue times corrected as stated above.*`
      ]);
    });

    it('control: only the setting keeps it so', async () => {
      const lines = await brazilLines({ ...NATIONAL_CAP_FEEDS.br, utcStampedAs: '-03:00' });
      expect(lines).toContain('**Issued:** 2026-12-22 10:01 (-03:00)');
      expect(lines).toContain('**Expires:** 2026-12-23 11:59 (-03:00)');
    });
  });
});
