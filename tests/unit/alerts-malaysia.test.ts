/**
 * Malaysia in `get_alerts` and `get_weather_summary`: who is asked, what a failure is, and what several tries of one summary
 * show. The real handlers, with a planted reader or the real service over a stubbed transport (G249).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'basic';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-malaysia-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.API_TIMEOUT_MS = '30000';
});

/** How long each section before the alerts takes. */
const before = vi.hoisted(() => ({ ms: 0 }));
vi.mock('../../src/handlers/currentConditionsHandler.js', async importOriginal => ({
  ...(await importOriginal<object>()),
  handleGetCurrentConditions: async () => {
    await new Promise(resolve => setTimeout(resolve, before.ms));
    return { content: [{ type: 'text', text: '# piece of current' }] };
  }
}));
vi.mock('../../src/handlers/forecastHandler.js', async importOriginal => ({
  ...(await importOriginal<object>()),
  handleGetForecast: async () => {
    await new Promise(resolve => setTimeout(resolve, before.ms));
    return { content: [{ type: 'text', text: '# piece of forecast' }] };
  }
}));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { AxiosInstance } from 'axios';
import { AxiosError } from 'axios';
import { CacheConfig } from '../../src/config/cache.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleMalaysiaWarnings, type MalaysiaWarningsReader } from '../../src/handlers/malaysiaWarnings.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { MalaysiaWarningsError, MetMalaysiaWarningsService } from '../../src/services/metMalaysiaWarnings.js';
import { NationalCapService } from '../../src/services/nationalCap.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { alertNoteOf, nextChoice, type NotedAnswer } from '../../src/utils/unreadParts.js';
import { inMalaysia, malaysiaRow, noAdvisory, readList, recordedMalaysia } from '../helpers/malaysiaWarningsFixture.js';
import { COVERED_COUNTRIES_LINE, coverageOf } from '../helpers/coverageDoc.js';

const KUCHING = { latitude: 1.5533, longitude: 110.3592 };
const HEADING = '# Weather Alerts — Malaysia';
const NOT_COVERED = 'Weather alerts are not yet available for';
const FAILED =
  "MET Malaysia's warnings could not be read (timed out), so a warning may be in force. This is not an all-clear. Look here: https://www.met.gov.my";
const LIST = [malaysiaRow(), noAdvisory()];

const reader = (rows: unknown = LIST): { getWarnings: ReturnType<typeof vi.fn<MalaysiaWarningsReader['getWarnings']>> } =>
  ({ getWarnings: vi.fn<MalaysiaWarningsReader['getWarnings']>(async () => readList(rows)) });
const google = () => ({ isKeyAvailable: vi.fn(() => true), getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true })) });
const down = async (): Promise<never> => Promise.reject(new MalaysiaWarningsError('timed out'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'], now: inMalaysia('2026-12-29T17:00:00') });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  before.ms = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Asked {
  args?: Record<string, unknown>;
  /** The code on the saved place, or on the place that the geocoder finds. */
  code?: string;
  country?: string | null;
  service?: MalaysiaWarningsReader;
  googleService?: ReturnType<typeof google>;
}

async function ask({ args = KUCHING, code, country = 'my', service, googleService }: Asked): Promise<string> {
  const place = { name: 'Kuching', ...KUCHING, country_code: code, saved_at: 'x', updated_at: 'x' };
  const result = await handleGetAlerts(
    args,
    { getAlerts: async () => Promise.reject(new Error('NOAA asked')) } as unknown as NOAAService,
    { get: (alias: string) => (alias === 'home' ? place : undefined), getAll: () => ({ home: place }) } as unknown as LocationStore,
    { geocode: async () => [{ ...place, source: 'x' }] } as unknown as GeocodingService,
    undefined, undefined,
    { reverseCountry: async () => country },
    googleService as unknown as GoogleWeatherService | undefined,
    new NationalCapService({ feeds: {} }),
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    service
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

describe('get_alerts asks MET Malaysia', () => {
  it.each<[string, Asked]>([
    ['by the reverse lookup', {}],
    ['for a saved place', { args: { location_name: 'home' }, code: 'MY', country: null }],
    ['for a code with spaces', { args: { location_name: 'home' }, code: ' MY ', country: null }]
  ])('%s, and never Google', async (_name, asked) => {
    const service = reader();
    const googleService = google();
    const text = await ask({ ...asked, service, googleService });
    expect(text).toContain(HEADING);
    expect(text).toContain('⚠️ **1 warning in force in Malaysia**');
    expect(text).not.toContain('✅');
    expect(service.getWarnings.mock.calls).toEqual([[]]);
    expect(googleService.isKeyAvailable).not.toHaveBeenCalled();
    expect(googleService.getPublicAlerts).not.toHaveBeenCalled();
  });

  it.each(['sg', 'bn', null])('not for %s', async country => {
    const service = reader();
    const text = await ask({ country, service });
    expect(text).toContain(NOT_COVERED);
    expect(text).not.toContain(HEADING);
    expect(service.getWarnings).not.toHaveBeenCalled();
  });

  it.each(['th', 'id'])('not for %s, which has a feed of its own', async country => {
    const service = reader();
    await expect(ask({ country, service })).rejects.toThrow(`No national CAP feed for country code "${country}"`);
    expect(service.getWarnings).not.toHaveBeenCalled();
  });

  it('not without the service: the old answer', async () => {
    expect(await ask({})).toContain(`${NOT_COVERED} Malaysia.`);
  });

  it('and its failure is the failure of the call', async () => {
    await expect(ask({ service: { getWarnings: down } })).rejects.toThrow(FAILED);
  });

  it('stands on the coverage page that the answer links to, with the mechanism of its own', async () => {
    expect(await ask({ country: 'sg' })).toContain(COVERED_COUNTRIES_LINE);
    expect(coverageOf('Malaysia')).toBe('MET Malaysia, its national list — for the whole country');
  });
});

// ---------------------------------------------------------------------------
// The summary
// ---------------------------------------------------------------------------

interface SummaryRun {
  service: MalaysiaWarningsReader;
  include?: string[];
  reverseCountry?: () => Promise<string | null>;
}

async function summary({ service, include = ['current', 'alerts'], reverseCountry = async () => 'my' }: SummaryRun): Promise<string> {
  const run = runWithToolBudget(55_000, () =>
    handleGetWeatherSummary(
      { ...KUCHING, include },
      {} as NOAAService, {} as OpenMeteoService, {} as NCEIService,
      { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
      {} as GeocodingService,
      undefined, undefined, { reverseCountry } as unknown as NominatimService,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      service
    )
  );
  let text: string | undefined;
  void run.then(result => (text = result.content[0].text));
  for (let step = 0; step < 600 && text === undefined; step++) await vi.advanceTimersByTimeAsync(100);
  if (text === undefined) throw new Error('the summary did not end');
  return text;
}

describe('get_weather_summary', () => {
  it('has the warnings, at summary detail, and asks once', async () => {
    const service = reader(recordedMalaysia('2026-12-29T08:40Z'));
    const text = await summary({ service });
    expect(text).toContain(HEADING);
    expect(text).toContain('- ⚠️ **THUNDERSTORMS WARNING**. Issued: 2026-12-29 16:00 (+08:00)');
    expect(text).not.toMatch(/✅|```/);
    expect(service.getWarnings).toHaveBeenCalledTimes(1);
  });

  it('asks again after a failure, and shows the warning', async () => {
    before.ms = 2_000;
    const service = reader();
    service.getWarnings.mockImplementationOnce(down);
    const text = await summary({ service });
    expect(text).toContain('⚠️ **1 warning in force in Malaysia**');
    expect(text).not.toContain('(unavailable)');
    expect(service.getWarnings).toHaveBeenCalledTimes(2);
  });

  it('says that a list that never came is no all-clear, and the other sections stand', async () => {
    const text = await summary({ service: { getWarnings: down } });
    expect(text).toContain(`## alerts (unavailable)\n\n⚠️ Could not retrieve alerts data for this location: ${FAILED}`);
    expect(text).toContain('# piece of current');
    expect(text).not.toContain('✅');
  });

  it('does not ask again after a list in doubt, because the same list would come back', async () => {
    before.ms = 2_000;
    const service = reader([malaysiaRow(), null]);
    expect(await summary({ service })).toContain('could not be read');
    expect(service.getWarnings).toHaveBeenCalledTimes(1);
  });

  it('after a failed lookup of the country, shows the Malaysian answer of the second try', async () => {
    const reverseCountry = vi.fn(async () => 'my').mockRejectedValueOnce(new Error('down'));
    const text = await summary({ service: reader(), reverseCountry });
    expect(text).toContain('⚠️ **1 warning in force in Malaysia**');
    expect(text).not.toContain(NOT_COVERED);
  });

  it('after a failed lookup, and a list that then cannot be read, keeps the first answer: a caution, not an all-clear', async () => {
    const reverseCountry = vi.fn(async () => 'my').mockRejectedValueOnce(new Error('down'));
    const service = { getWarnings: vi.fn(down) };
    const text = await summary({ service, reverseCountry });
    expect(service.getWarnings).toHaveBeenCalledTimes(1);
    expect(text).toContain('No public weather warnings were checked here. **This is not an all-clear.** The country of this point could not be looked up.');
    expect(text).not.toContain('✅');
  });

  /** The real service, whose transport does `reply` at each request. */
  function overTransport(reply: (nth: number) => unknown): { service: MetMalaysiaWarningsService; requests: () => number } {
    let requests = 0;
    const service = new MetMalaysiaWarningsService();
    (service as unknown as { client: AxiosInstance }).client.defaults.adapter = withRequestDeadline(async config => {
      const data = await reply(++requests);
      if (data === undefined) throw new AxiosError('x', 'ECONNREFUSED', config);
      return { data, status: 200, statusText: '', headers: {}, config };
    });
    return { service, requests: () => requests };
  }

  it.each<[string, () => unknown, string]>([
    ['hangs', () => new Promise(() => undefined), 'timed out'],
    ['refuses', () => undefined, 'could not connect']
  ])('asks three times when the source %s, and then says so', async (_name, reply, reason) => {
    before.ms = 25_000;
    const { service, requests } = overTransport(reply);
    const text = await summary({ service, include: ['current', 'forecast', 'alerts'] });
    expect(text).toContain(`Could not retrieve alerts data for this location: ${FAILED.replace('timed out', reason)}`);
    expect(requests()).toBe(3);
    // The next call, within the same minute, makes none
    expect(await summary({ service, include: ['alerts'] })).toContain(FAILED.replace('timed out', reason));
    expect(requests()).toBe(3);
  });

  it.each([true, false])('of a source that comes back shows the warning (cache: %s)', async cache => {
    const saved = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = cache;
    try {
      before.ms = 5_000;
      const { service, requests } = overTransport(nth => (nth === 1 ? undefined : LIST));
      expect(await summary({ service })).toContain('⚠️ **1 warning in force in Malaysia**');
      expect(await summary({ service, include: ['alerts'] })).toContain('⚠️ **1 warning in force in Malaysia**');
      expect(requests()).toBe(2);
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = saved;
    }
  });
});

/** The summary asks no second time after an answer for Malaysia, so these go to the choice itself, with real notes. */
describe('the choice between two answers', () => {
  const answerOf = async (rows: unknown): Promise<NotedAnswer & { result: object }> => {
    const result = await handleMalaysiaWarnings({ ...KUCHING, source: 'coordinates' }, reader(rows), true, 'summary');
    return { result, note: alertNoteOf(result), lookupFailed: false };
  };
  const after = <T extends NotedAnswer>(first: T, last: T): T =>
    nextChoice({ asBefore: first, shown: first, isFinal: false }, last, Date.now()).shown;

  it('keeps the warning when the later try fails', async () => {
    const first: NotedAnswer = await answerOf(LIST);
    const failed = { error: new MalaysiaWarningsError('timed out'), lookupFailed: false };
    expect(after(first, failed)).toBe(first);
  });

  it('shows the new bulletin in place of the one it replaced', async () => {
    const [first, last] = [await answerOf(LIST), await answerOf([malaysiaRow({ issued: '2026-12-29T16:55:00' }), noAdvisory()])];
    expect(after(first, last)).toBe(last);
  });

  it('lets a warning go once it has ended', async () => {
    const first = await answerOf(LIST);
    vi.setSystemTime(inMalaysia('2026-12-29T21:00:00'));
    const last = await answerOf(LIST);
    expect(after(first, last)).toBe(last);
    expect(last.note?.parts[0].shown).toEqual([]);
  });
});

describe('the dispatch', () => {
  it('passes the service to both tools', async () => {
    vi.useRealTimers();
    const getWarnings = vi.spyOn(MetMalaysiaWarningsService.prototype, 'getWarnings').mockImplementation(async () => readList(LIST));
    const directory = mkdtempSync(join(tmpdir(), 'alerts-malaysia-'));
    const file = join(directory, 'locations.json');
    writeFileSync(file, JSON.stringify({ home: { name: 'Kuching', ...KUCHING, country_code: 'my', saved_at: 'x', updated_at: 'x' } }));
    const server = createWeatherServer({ locationStore: new LocationStore(file) });
    const client = new Client({ name: 'test', version: '1' });
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    try {
      await Promise.all([server.connect(theirs), client.connect(ours)]);
      for (const [name, args] of [['get_alerts', {}], ['get_weather_summary', { include: ['alerts'] }]] as const) {
        const result = await client.callTool({ name, arguments: { location_name: 'home', ...args } });
        expect(JSON.stringify(result.content)).toContain(HEADING);
      }
      expect(getWarnings).toHaveBeenCalledTimes(2);
    } finally {
      await client.close();
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
