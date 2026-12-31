/**
 * `get_alerts` and `get_weather_summary` for the Netherlands, which is read from MeteoAlarm's short list.
 * That list leaves out some warnings, so **no Dutch answer has a ✅, at any detail level**, and each says what
 * is left out and where to look. Real service and handlers; the texts are written out in full.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Before the static imports (GOTCHAS G61, G26). The cache is off, so no case reads another's list (G158).
vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'false';
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'meteoalarm-short-list-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { clearServiceCaches, createWeatherServer } from '../../src/server/weatherServer.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import {
  capDocument,
  DOCUMENT_FOLDER,
  exchange,
  fixture,
  INDEX_PATH,
  madeReplies,
  SAVED_AT,
  savedReplies,
  shortList,
  type Replies,
  type Reply
} from '../helpers/meteoAlarmShortList.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

const DE_BILT = { latitude: 52.11, longitude: 5.18 };
const DETAILS = ['summary', 'standard', 'full'];

const HEAD =
  '# Weather Alerts — Netherlands\n\n**Location:** 52.1100, 5.1800\n' +
  '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. ' +
  'Warnings below may not affect your exact location.\n\n';
const NOTE =
  "*This answer uses MeteoAlarm's short list for the Netherlands (updated 2026-12-24 10:10 (UTC)). The list covers " +
  'today and normally tomorrow; warnings that start later and warnings with no end time are not in it. For all warnings, see KNMI: ' +
  'https://www.knmi.nl/nederland-nu/weer/waarschuwingen (land) and ' +
  'https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/waarschuwingen-kust-en-noordzee (coast and North Sea)*\n\n';
const NONE =
  "ℹ️ **MeteoAlarm's short list has no active weather warning for the Netherlands.** This is not an all-clear.\n\n";
const NONE_READ = 'ℹ️ **No active weather alert for Netherlands among the entries that could be read.**\n\n';
const ONE_UNREAD =
  '⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*\n\n';
const FOOTER =
  '---\n*Data source: EUMETNET – MeteoAlarm (national warnings: KNMI). Alerts shown unmodified as issued; times as published.*\n' +
  '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are ' +
  'possible. For the most up-to-date awareness information as published by the participating National Meteorological and ' +
  'Hydrological Services, please refer to www.meteoalarm.org."*\n';
const DUTCH_ONLY = /short list|knmi/i;

const noaa = {} as unknown as NOAAService;
const geocoding = {} as unknown as GeocodingService;
const noStore = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
const nominatim = {
  reverseCountry: async (): Promise<string | null> => {
    throw new Error('reverse lookup reached');
  }
} satisfies Pick<NominatimService, 'reverseCountry'>;
const ea = {
  getFloodWarnings: async () => ({ items: [], unreadable: 0 })
} satisfies Pick<EnvironmentAgencyService, 'getFloodWarnings'>;

interface Options {
  detail?: string;
  active_only?: boolean;
  country?: 'nl' | 'de' | 'gb';
  service?: MeteoAlarmService;
}

async function render(replies: Replies, { country = 'nl', service, ...args }: Options = {}): Promise<string> {
  const result = await handleGetAlerts(
    { ...DE_BILT, ...args },
    noaa,
    noStore,
    geocoding,
    service ?? exchange(replies).service,
    undefined,
    nominatim,
    undefined,
    undefined,
    undefined,
    country,
    country === 'gb' ? ea : undefined
  );
  expect(result).not.toHaveProperty('isError');
  const [block] = result.content;
  return withoutHazardCounts(block?.type === 'text' ? block.text : '');
}

/** The summary answer, with the country known from the saved place. */
async function summary(replies: Replies, detail?: string): Promise<string> {
  const saved = {
    get: () => ({
      name: 'De Bilt',
      ...DE_BILT,
      country_code: 'NL',
      saved_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z'
    }),
    getAll: () => ({})
  } as unknown as LocationStore;
  const result = await handleGetWeatherSummary(
    { location_name: 'bilt', include: ['alerts'], ...(detail ? { detail } : {}) },
    noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    saved,
    geocoding,
    exchange(replies).service,
    undefined,
    nominatim as unknown as NominatimService
  );
  const [block] = result.content;
  return withoutHazardCounts(block?.type === 'text' ? block.text : '');
}

const NOTHING: Replies = { [INDEX_PATH]: shortList([]) };
const EXPIRED: Replies = {
  ...madeReplies(['a']),
  [`${DOCUMENT_FOLDER}a`]: capDocument('a', { expires: '2026-12-24T10:00:00+00:00' })
};
const ONLY_UNREAD: Replies = { ...madeReplies(['a']), [`${DOCUMENT_FOLDER}a`]: { status: 500 } };
const SOME_UNREAD: Replies = { ...madeReplies(['a', 'b']), [`${DOCUMENT_FOLDER}a`]: { status: 500 } };
const ANOTHER: Replies = { ...madeReplies(['a']), [`${DOCUMENT_FOLDER}a`]: capDocument('b') };
const ANOTHER_EXPIRED: Replies = {
  ...madeReplies(['a']),
  [`${DOCUMENT_FOLDER}a`]: capDocument('b', { expires: '2026-12-24T10:00:00+00:00' })
};
const GREEN: Replies = {
  ...madeReplies(['a']),
  [`${DOCUMENT_FOLDER}a`]: capDocument('a', { level: '1; green; Minor' })
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: SAVED_AT });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('no ✅ for the Netherlands', () => {
  const CASES: Array<[string, Replies]> = [
    ['ten warnings', savedReplies()],
    ['no warning', NOTHING],
    ['only an expired warning', EXPIRED],
    ['one unread document and nothing else', ONLY_UNREAD],
    ['one unread document and one warning', SOME_UNREAD],
    ['only a green entry', GREEN],
    ['a document that the list does not name', ANOTHER]
  ];

  it.each(CASES.flatMap(([label, replies]) => DETAILS.map(detail => [label, detail, replies] as const)))(
    '%s at detail="%s"',
    async (_label, detail, replies) => {
      for (const text of [
        await render(replies, { detail }),
        await render(replies, { detail, active_only: false }),
        await summary(replies, detail)
      ]) {
        expect(text).toContain('Netherlands');
        expect(text).toContain(NOTE.trim());
        expect(text).toContain(FOOTER.trim());
        expect(text).not.toContain('✅');
      }
    }
  );

  it('not even when the list came without its time', async () => {
    const service = new MeteoAlarmService();
    vi.spyOn(service, 'getWarnings').mockResolvedValue([]);
    const text = await render({}, { service });
    expect(text).toBe(HEAD + NOTE.replace(' (updated 2026-12-24 10:10 (UTC))', '') + NONE + FOOTER);
  });
});

describe('the whole Dutch answer', () => {
  it('with no warning', async () => {
    expect(await render(NOTHING)).toBe(HEAD + NOTE + NONE + FOOTER);
    expect(await render(EXPIRED)).toBe(HEAD + NOTE + NONE + FOOTER);
  });

  it('with an unread document and no warning', async () => {
    expect(await render(ONLY_UNREAD)).toBe(HEAD + ONE_UNREAD + NOTE + NONE_READ + FOOTER);
  });

  it('with a document that the list does not name', async () => {
    const text = await render(ANOTHER);
    expect(text.startsWith(`${HEAD}${ONE_UNREAD}${NOTE}⚠️ **1 active warning for Netherlands**`)).toBe(true);
    expect(text).toContain('**Wind b**');
    expect(await render(ANOTHER_EXPIRED)).toBe(HEAD + ONE_UNREAD + NOTE + NONE_READ + FOOTER);
  });

  it('with an unread document and a warning', async () => {
    expect(await render(SOME_UNREAD)).toBe(
      HEAD + ONE_UNREAD + NOTE +
        '⚠️ **1 active warning for Netherlands**\n\n' +
        '🟡 **Wind b** — Yellow (Moderate)\n\n---\n**Headline:** Headline b\n' +
        '**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely\n**Area:** Texel\n' +
        '**Issued:** 2026-12-24 08:16 (+00:00)\n**Expires:** 2026-12-25 08:00 (+00:00)\n\n' +
        '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n' +
        FOOTER
    );
  });

  it('with a green entry: the line of the other countries, and no ✅', async () => {
    expect(await render(GREEN)).toBe(
      HEAD + NOTE + NONE +
        "*1 entry not listed: KNMI marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n" +
        FOOTER
    );
  });

  it('with active_only: false', async () => {
    expect(await render(NOTHING, { active_only: false })).toBe(
      HEAD +
        '*Note: historical alerts are not available for this region — showing current warnings only.*\n\n' +
        NOTE + NONE + FOOTER
    );
  });

  it('with the ten saved warnings', async () => {
    const brief = await render(savedReplies(), { detail: 'summary' });
    expect(brief).toBe(
      HEAD + NOTE +
        '⚠️ **10 active warnings for Netherlands**\n\n**By severity:** Moderate: 10\n**By colour:** Yellow: 10\n' +
        '**Issued:** 2026-12-24 08:16 (+00:00)\n\n' +
        '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n' +
        FOOTER
    );
    const full = await render(savedReplies(), { detail: 'full' });
    expect(full.startsWith(`${HEAD}${NOTE}⚠️ **10 active warnings for Netherlands**\n\n`)).toBe(true);
    expect(full).toContain('**Area:** Zierikzee\n');
    expect(full).toContain('From Wednesday 23 December onwards: chance of wind');
    expect(full.endsWith(FOOTER)).toBe(true);
  });
});

describe('the other countries', () => {
  const one = fixture('warnings.json');

  it('Germany: the ✅ of today and nothing of the Dutch text', async () => {
    const path = '/api/v1/warnings/feeds-germany';
    const none = await render({ [path]: '{"warnings":[]}' }, { country: 'de' });
    expect(none).toBe(
      '# Weather Alerts — Germany\n\n**Location:** 52.1100, 5.1800\n' +
        '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. ' +
        'Warnings below may not affect your exact location.\n\n' +
        '✅ **No active weather alerts for Germany.**\n\n' +
        '---\n*Data source: EUMETNET – MeteoAlarm (national warnings: Deutscher Wetterdienst). Alerts shown unmodified as ' +
        'issued; times as published.*\n' +
        '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are ' +
        'possible. For the most up-to-date awareness information as published by the participating National Meteorological and ' +
        'Hydrological Services, please refer to www.meteoalarm.org."*\n'
    );
    const some = await render({ [path]: one }, { country: 'de', detail: 'summary' });
    expect(some).toContain('⚠️ **10 active warnings for Germany**');
    expect(some).not.toMatch(DUTCH_ONLY);
  });

  it('Great Britain: the ✅ of today and nothing of the Dutch text', async () => {
    const text = await render({ '/api/v1/warnings/feeds-united-kingdom': '{"warnings":[]}' }, { country: 'gb' });
    expect(text).toContain('✅ **No active MeteoAlarm weather warnings for United Kingdom.**');
    expect(text).not.toMatch(DUTCH_ONLY);
  });
});

describe('a failed list, through the MCP dispatch', () => {
  const ENDING =
    ' This is not an all-clear. See the official warnings of KNMI: https://www.knmi.nl/nederland-nu/weer/waarschuwingen (land) ' +
    'and https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/waarschuwingen-kust-en-noordzee (coast and North Sea)';
  let client: Client;
  let folder: string;

  beforeEach(async () => {
    clearServiceCaches();
    folder = mkdtempSync(join(tmpdir(), 'weather-mcp-short-list-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(folder, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'short-list-test', version: '0.0.0' });
    await client.connect(clientTransport);
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('nl');
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await client.close();
    rmSync(folder, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: { ...DE_BILT, ...args } });
    return { result, text: (result.content as Array<{ text: string }>)[0].text };
  }

  it.each<[string, Reply, string]>([
    ['a timeout', { code: 'ECONNABORTED' }, 'MeteoAlarm request timed out.'],
    ['a 404', { status: 404 }, 'MeteoAlarm API returned status 404.'],
    ['a wrong body', '<html></html>', 'MeteoAlarm feed returned an unexpected shape.'],
    ['an old list', shortList([], '2026-12-24T07:00:00Z'), "MeteoAlarm's list for the Netherlands is out of date."]
  ])('%s', async (_label, reply, text) => {
    const { service } = exchange({ [INDEX_PATH]: reply });
    const getWarnings = MeteoAlarmService.prototype.getWarnings;
    vi.spyOn(MeteoAlarmService.prototype, 'getWarnings').mockImplementation(country =>
      getWarnings.call(service, country)
    );
    const alerts = await call('get_alerts', {});
    expect(alerts.result.isError).toBe(true);
    expect(alerts.text).toBe(`Error: ${text}${ENDING}`);
  });

  it('in the summary: the section is unavailable, with the same text', async () => {
    const text = await summary({ [INDEX_PATH]: { code: 'ECONNABORTED' } });
    expect(text).toContain('## alerts (unavailable)');
    expect(text).toContain(`MeteoAlarm request timed out.${ENDING}`);
    expect(text).not.toContain('✅');
  });
});
