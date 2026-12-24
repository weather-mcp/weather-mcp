/**
 * Argentina: a place name that SMN sends with a Latin-1 byte is readable.
 *
 * A heat warning declares UTF-8 and holds the `Ñ` of `AÑatuya` as the single byte `0xD1`. The feed sets
 * `repairLatin1Bytes`, so the service asks for the bytes and decodes them itself (`latin1Repair.ts`).
 *
 * The axios stub answers as axios does: the bytes when the request asks for them, else the text of a
 * plain UTF-8 decode. `tests/integration/national-cap-bytes.test.ts` proves the same with a real server.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

const NOW = new Date('2026-12-24T04:00:00Z');
const PUB_DATE = 'Wed, 23 Dec 2026 21:43:00 GMT';

const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
const HEAT_URL = 'https://ssl.smn.gob.ar/feeds/CAP/oladecalor/87148_cap_es.xml';

/** Añatuya, inside `RING`. */
const POINT = { latitude: -28.46, longitude: -62.83 };
const RING = '-28,-63 -28,-62 -29,-62 -29,-63 -28,-63';

/** Argentina as it was, without the setting. */
const AR_UNREPAIRED: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.ar, repairLatin1Bytes: false };

/** Bytes from text (as UTF-8) and byte numbers. */
function bytes(...parts: Array<number | string>): Buffer {
  return Buffer.concat(parts.map(part => (typeof part === 'number' ? Buffer.of(part) : Buffer.from(part, 'utf8'))));
}

/** One heat warning in SMN's `cap:` form. The area name is given in bytes. */
function heatDoc(areaName: Buffer, instruction = ' --- ', ring = bytes(RING)): Buffer {
  return bytes(
    `<?xml version = "1.0" encoding = "UTF-8"?>\n<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">` +
      `<cap:identifier>urn:oid:2.49.0.1.32.0.2026.12.23.21.43.00</cap:identifier><cap:sender>smn@smn.gob.ar</cap:sender>` +
      `<cap:sent>2026-12-23T21:43:00-03:00</cap:sent><cap:status>Actual</cap:status><cap:msgType>Alert</cap:msgType>` +
      `<cap:scope>Public</cap:scope><cap:info><cap:category>Met</cap:category>` +
      `<cap:event>TEMPERATURAS EXTREMAS CALOR - ALERTA NARANJA</cap:event><cap:urgency>Immediate</cap:urgency>` +
      `<cap:severity>Severe</cap:severity><cap:certainty>Observed</cap:certainty>` +
      `<cap:expires>2026-12-24T21:43:00-03:00</cap:expires>` +
      `<cap:senderName>SERVICIO METEOROLOGICO NACIONAL - ARGENTINA</cap:senderName>` +
      `<cap:headline>ALERTA NARANJA POR TEMPERATURAS EXTREMAS CALOR</cap:headline>` +
      `<cap:description> --- </cap:description><cap:instruction>${instruction}</cap:instruction>` +
      `<cap:area><cap:areaDesc>`,
    ...areaName,
    '</cap:areaDesc><cap:polygon>',
    ...ring,
    '</cap:polygon></cap:area></cap:info></cap:alert>'
  );
}

function rssIndex(indexUrl: string, links: string[]): Buffer {
  const items = links
    .map(link => `<item><title>Aviso</title><guid>${link}</guid><link>${link}</link><pubDate>${PUB_DATE}</pubDate></item>`)
    .join('');
  return bytes(`<rss version="2.0"><channel><title>Avisos</title><link>${indexUrl}</link>${items}</channel></rss>`);
}

interface RequestConfig {
  responseType?: string;
}

/** Serve bytes by URL, as axios does: a `Buffer` for `arraybuffer`, else text. */
function serve(bodies: Record<string, Buffer>): void {
  mockGet.mockImplementation(async (url: string, config: RequestConfig) => {
    const body = bodies[url];
    if (body === undefined) throw new Error(`unexpected url: ${url}`);
    return { data: config.responseType === 'arraybuffer' ? body : body.toString('utf8'), status: 200 };
  });
}

function requests(): Array<{ url: string; config: RequestConfig }> {
  return mockGet.mock.calls.map(call => ({ url: call[0] as string, config: call[1] as RequestConfig }));
}

function serviceFor(feeds: Record<string, NationalCapFeed> = NATIONAL_CAP_FEEDS): NationalCapService {
  return new NationalCapService({ feeds, now: () => NOW, backoffJitter: () => 0.5 });
}

async function answer(
  detail: 'standard' | 'full',
  feed: NationalCapFeed = NATIONAL_CAP_FEEDS.ar,
  point = POINT
): Promise<string> {
  const out = await handleGetAlerts(
    { ...point, detail },
    { getStations: vi.fn(async () => ({ features: [] })), getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService,
    { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    { reverseCountry: vi.fn(async () => 'ar') } as unknown as NominatimService,
    { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
    serviceFor({ ar: feed })
  );
  return out.content[0].text;
}

async function summary(feed: NationalCapFeed = NATIONAL_CAP_FEEDS.ar): Promise<string> {
  const out = await handleGetWeatherSummary(
    { ...POINT, include: ['alerts'], detail: 'standard' },
    { getStations: vi.fn(async () => ({ features: [] })), getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService,
    { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    { reverseCountry: vi.fn(async () => 'ar') } as unknown as NominatimService,
    { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
    serviceFor({ ar: feed })
  );
  return out.content[0].text;
}

const ANATUYA = bytes('A', 0xd1, 'atuya');

describe('national CAP: Latin-1 bytes in an Argentine document', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['standard', 'full'] as const)('prints a readable place name at %s detail', async detail => {
    serve({ [INDEX_URL]: rssIndex(INDEX_URL, [HEAT_URL]), [HEAT_URL]: heatDoc(ANATUYA) });

    const text = await answer(detail);
    expect(text.split('\n').map(line => line.trimEnd())).toContain('**Area:** A\u00D1atuya');
    expect(text).not.toContain('\uFFFD');

    // The control: the same bytes, read without the setting.
    const before = await answer(detail, AR_UNREPAIRED);
    expect(before.split('\n').map(line => line.trimEnd())).toContain('**Area:** A\uFFFDatuya');
    expect(before.replaceAll('\uFFFD', '\u00D1')).toBe(text);
  });

  it('keeps a correct accent in a document that also has a broken byte', async () => {
    serve({
      [INDEX_URL]: rssIndex(INDEX_URL, [HEAT_URL]),
      [HEAT_URL]: heatDoc(ANATUYA, 'Evit\u00E1 el sol.')
    });
    const text = await answer('full');
    expect(text).toContain('A\u00D1atuya');
    expect(text).toContain('Evit\u00E1 el sol.');
    expect(text).not.toContain('\uFFFD');
  });

  it('asks for bytes for every Argentine request, the index included', async () => {
    serve({ [INDEX_URL]: rssIndex(INDEX_URL, [HEAT_URL]), [HEAT_URL]: heatDoc(ANATUYA) });
    await serviceFor().getWarnings('ar');
    expect(requests().map(({ url, config }) => [url, config.responseType])).toEqual([
      [INDEX_URL, 'arraybuffer'],
      [HEAT_URL, 'arraybuffer']
    ]);
  });

  it('repairs the index too', async () => {
    const index = rssIndex(INDEX_URL, [HEAT_URL]).toString('utf8').split('</item>');
    serve({ [INDEX_URL]: bytes(`${index[0]}<author>Mar\u00EDa Mu`, 0xd1, `oz</author></item>${index[1]}`) });

    const authors = async (feed: NationalCapFeed): Promise<Array<string | undefined>> =>
      (await serviceFor({ ar: feed }).getIndex('ar')).entries.map(entry => entry.author);
    expect(await authors(NATIONAL_CAP_FEEDS.ar)).toEqual(['Mar\u00EDa Mu\u00D1oz']);
    expect(await authors(AR_UNREPAIRED)).toEqual(['Mar\u00EDa Mu\uFFFDoz']);
  });

  it('adds no key to the requests of other feeds', async () => {
    const inDoc = 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=1';
    const mxDoc = 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/1.xml';
    const mxIndex = bytes(
      `<feed xmlns="http://www.w3.org/2005/Atom"><id>x</id><title>SMN</title><updated>2026-12-24T03:00:00Z</updated>` +
        `<entry><id>1</id><title>Aviso</title><updated>2026-12-24T03:00:00Z</updated><link href="${mxDoc}"/></entry></feed>`
    );
    serve({
      [NATIONAL_CAP_FEEDS.in.indexUrl]: rssIndex(NATIONAL_CAP_FEEDS.in.indexUrl, [inDoc]),
      [inDoc]: heatDoc(bytes('Zone')),
      [NATIONAL_CAP_FEEDS.mx.indexUrl]: mxIndex,
      [mxDoc]: heatDoc(bytes('Zona'))
    });
    const service = serviceFor();
    expect((await service.getWarnings('in')).warnings).toHaveLength(1);
    expect((await service.getWarnings('mx')).warnings).toHaveLength(1);

    expect(requests().map(({ url }) => url)).toEqual([
      NATIONAL_CAP_FEEDS.in.indexUrl,
      inDoc,
      NATIONAL_CAP_FEEDS.mx.indexUrl,
      mxDoc
    ]);
    for (const { config } of requests()) expect(config).not.toHaveProperty('responseType');
  });

  it('is set for Argentina only', () => {
    const set = Object.entries(NATIONAL_CAP_FEEDS).filter(([, feed]) => feed.repairLatin1Bytes !== undefined);
    expect(set.map(([code, feed]) => [code, feed.repairLatin1Bytes])).toEqual([['ar', true]]);
  });

  it('reads a body that is already text as it is', async () => {
    const bodies: Record<string, Buffer> = {
      [INDEX_URL]: rssIndex(INDEX_URL, [HEAT_URL]),
      [HEAT_URL]: heatDoc(bytes('A\u00D1atuya'))
    };
    mockGet.mockImplementation(async (url: string) => ({ data: bodies[url].toString('utf8'), status: 200 }));
    const { warnings, unavailableCount } = await serviceFor().getWarnings('ar');
    expect(warnings.flatMap(warning => warning.areaDesc)).toEqual(['A\u00D1atuya']);
    expect(unavailableCount).toBe(0);
  });

  it('refuses an empty index, and never reads it as no warnings', async () => {
    serve({ [INDEX_URL]: Buffer.alloc(0) });
    await expect(serviceFor().getWarnings('ar')).rejects.toThrow(
      'SMN Argentina alert feed index has an unexpected shape'
    );
  });

  describe('a stray 0xA0 is never white space for the CAP parsers', () => {
    const CANCEL_URL = 'https://ssl.smn.gob.ar/feeds/CAP/oladecalor/87149_cap_es.xml';
    const HEAT_ID = 'urn:oid:2.49.0.1.32.0.2026.12.23.21.43.00';

    it('does not let a broken reference cancel an unrelated warning', async () => {
      // One reference, to a message whose identifier starts with that of the heat warning. Cut in two at
      // the broken byte, its first part would name the heat warning itself.
      const cancel = bytes(
        `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>cancel-1</identifier><sender>smn@smn.gob.ar</sender>` +
          `<sent>2026-12-23T22:00:00-03:00</sent><status>Actual</status><msgType>Cancel</msgType><scope>Public</scope>` +
          `<references>otro@smn.gob.ar,${HEAT_ID}`,
        0xa0,
        `B,2026-12-23T18:00:00-03:00</references></alert>`
      );
      serve({
        [INDEX_URL]: rssIndex(INDEX_URL, [HEAT_URL, CANCEL_URL]),
        [HEAT_URL]: heatDoc(bytes('Ceres')),
        [CANCEL_URL]: cancel
      });

      const alerts = await answer('full');
      const inSummary = await summary();
      for (const text of [alerts, inSummary]) {
        expect(text).toContain('1 active warning matched to your location');
        expect(text).toContain('**Area:** Ceres');
        expect(text).not.toContain('\u2705');
      }
      expect(alerts).toBe(await answer('full', AR_UNREPAIRED));
      expect(inSummary).toBe(await summary(AR_UNREPAIRED));
    });

    it('does not turn a broken outline into a readable one', async () => {
      // Far from the outline: with the byte read as a space, the warning would not be shown here.
      const away = { latitude: -34.6, longitude: -58.4 };
      const ring = bytes('-28,-63 -28,-62', 0xa0, '-29,-62 -29,-63 -28,-63');
      serve({ [INDEX_URL]: rssIndex(INDEX_URL, [HEAT_URL]), [HEAT_URL]: heatDoc(bytes('Ceres'), undefined, ring) });

      const text = await answer('full', NATIONAL_CAP_FEEDS.ar, away);
      expect(text).toContain('**Area:** Ceres');
      expect(text).toContain('Area geometry for 1 alert could not be loaded or parsed');
      expect(text).not.toContain('\u2705');
      expect(text).toBe(await answer('full', AR_UNREPAIRED, away));
    });
  });
});
