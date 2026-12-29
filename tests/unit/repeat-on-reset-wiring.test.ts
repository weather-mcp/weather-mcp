/**
 * Which clients let the deadline seam repeat a request on a new connection, and which are rationed
 * (`repeatOnReset: false`; plan-reused-connection-reset, D5). The clients are real, so that axios's own
 * merge is under test. Nothing is sent.
 */
import type { AxiosInstance, AxiosRequestConfig } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { GeocodingService } from '../../src/services/geocoding.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { MetMalaysiaWarningsService } from '../../src/services/metMalaysiaWarnings.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

interface WithClient {
  client: AxiosInstance;
}

const fieldOf = (client: AxiosInstance): unknown =>
  'repeatOnReset' in client.defaults ? client.defaults.repeatOnReset : 'absent';

describe('clients', () => {
  it('Nominatim is rationed', () => {
    expect(fieldOf((new NominatimService() as unknown as WithClient).client)).toBe(false);
  });

  it("MET Malaysia's warnings are rationed", () => {
    expect(fieldOf((new MetMalaysiaWarningsService() as unknown as WithClient).client)).toBe(false);
  });

  it('two of the three geocoders are rationed', () => {
    const service = new GeocodingService() as unknown as Record<'census' | 'nominatim' | 'openmeteo', WithClient>;
    expect({
      census: fieldOf(service.census.client),
      nominatim: fieldOf(service.nominatim.client),
      openmeteo: fieldOf(service.openmeteo.client)
    }).toEqual({ census: false, nominatim: false, openmeteo: 'absent' });
  });

  it('of the Open-Meteo clients only the archive is rationed', () => {
    const service = new OpenMeteoService() as unknown as Record<string, AxiosInstance>;
    const names = Object.keys(service).filter(name => /^client$|Client$/.test(name));
    expect(Object.fromEntries(names.map(name => [name, fieldOf(service[name])]))).toEqual({
      client: false,
      forecastClient: 'absent',
      airQualityClient: 'absent',
      marineClient: 'absent',
      floodClient: 'absent',
      ensembleClient: 'absent',
      seasonalClient: 'absent'
    });
  });
});

describe('national CAP requests', () => {
  const INDEX_PATH = '/CAP/AR.php';
  const DOCUMENT = 'https://ssl.smn.gob.ar/feeds/CAP/oladecalor/87148_cap_es.xml';
  const INDEX =
    `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>t</title>` +
    `<link>https://ssl.smn.gob.ar${INDEX_PATH}</link><item><title>Aviso</title><link>${DOCUMENT}</link>` +
    `<guid>${DOCUMENT}</guid><pubDate>Wed, 23 Dec 2026 21:43:00 GMT</pubDate></item></channel></rss>`;

  /** The configs of the requests that `ask` makes; each is answered with the index above. */
  async function configsOf(
    ask: (service: NationalCapService) => Promise<unknown>,
    feeds?: Record<string, NationalCapFeed>
  ): Promise<Array<[string, AxiosRequestConfig]>> {
    const service = new NationalCapService({ feeds, now: () => new Date('2026-12-24T04:00:00Z') });
    const get = vi.fn<(url: string, config: AxiosRequestConfig) => Promise<{ data: string }>>();
    get.mockResolvedValue({ data: INDEX });
    (service as unknown as { client: { get: typeof get } }).client = { get };
    // Many feeds refuse this index; only the request matters.
    await ask(service).catch(() => undefined);
    expect(get).toHaveBeenCalled();
    return get.mock.calls;
  }

  it('only Argentina and Indonesia are rationed, and the key is absent for every other feed', async () => {
    const countries = Object.keys(NATIONAL_CAP_FEEDS);
    expect(countries.length).toBeGreaterThan(20);
    const withKey: string[] = [];
    for (const country of countries) {
      for (const [, config] of await configsOf(service => service.getIndex(country))) {
        if (!('repeatOnReset' in config)) continue;
        expect(config.repeatOnReset).toBe(false);
        withKey.push(country);
      }
    }
    expect(withKey.sort()).toEqual(['ar', 'id']);
  });

  it("Argentina's document request is rationed too", async () => {
    const calls = await configsOf(service => service.getWarnings('ar'));
    expect(calls.map(([url, config]) => [new URL(url).pathname, config.repeatOnReset])).toEqual([
      [INDEX_PATH, false],
      [new URL(DOCUMENT).pathname, false]
    ]);
  });

  it.each<[string, Partial<NationalCapFeed>, boolean]>([
    ['a request rate alone', { requestsPerMinute: 30 }, true],
    ['a pause alone', { documentRefusalPauseMinutes: 5 }, true],
    ['a rate of 0, which limits nothing', { requestsPerMinute: 0 }, false],
    ['neither', {}, false]
  ])('%s', async (_name, limits, rationed) => {
    const [[, config]] = await configsOf(service => service.getIndex('in'), {
      in: { ...NATIONAL_CAP_FEEDS.in, ...limits }
    });
    expect('repeatOnReset' in config).toBe(rationed);
  });
});
