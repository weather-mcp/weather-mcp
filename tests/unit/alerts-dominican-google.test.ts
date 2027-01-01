/**
 * The Dominican Republic with a Google key: INDOMET's feed and the Google Weather API are asked together, and
 * both are shown, INDOMET first. INDOMET is the real NationalCapService behind the axios seam and Google is a
 * fake, both behind the real handlers. The contract: neither list can hide or deny an alert of the other, no
 * answer has a ✅, and INDOMET's failure stays an error unless Google lists an alert.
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
    })),
    isAxiosError: () => false
  }
}));

import { NationalCapService } from '../../src/services/nationalCap.js';
import { GoogleWeatherKeyRejectedError, type GoogleWeatherService } from '../../src/services/googleWeather.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { criticalAlertBannerFromError } from '../../src/handlers/criticalAlertBanner.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

const FOLDER = 'https://cap-sources.s3.amazonaws.com/do-indomet-es';
const INDEX = `${FOLDER}/rss.xml`;
const DOC = `${FOLDER}/doc-0.xml`;
const NOW = new Date('2026-10-20T20:00:00Z');
const PLACE = { name: 'Santo Domingo', latitude: 18.47, longitude: -69.9, country_code: 'DO' };
/** Stands in a raw error; it must reach no answer and no log line. */
const PLANTED = 'planted-value-of-a-raw-error';

type Detail = 'summary' | 'standard' | 'full';
const DETAILS: Detail[] = ['summary', 'standard', 'full'];

// ---------------------------------------------------------------------------
// The texts, written out
// ---------------------------------------------------------------------------

const REASON =
  "INDOMET's list holds only its recent messages, 50 at most, almost all about floods and heavy rain, so a warning that is in force can be missing here (INDOMET's own site: https://indomet.gob.do).";
const INCOMPLETE = `⚠️ *${REASON} This is not a complete list.*\n\n`;
const HEAD = '# Weather Alerts — Dominican Republic\n\n**Location:** 18.4700, -69.9000\n\n';
const INDOMET_CREDIT =
  '---\n*Data source: INDOMET (Instituto Dominicano de Meteorología), via its public CAP feed (public domain); alerts shown unmodified as issued, times as published.*\n';
const INDOMET_EMPTY =
  "ℹ️ **No active warning found in INDOMET's feed. This is not an all-clear.**\n\n" +
  `*Checked against INDOMET's public CAP feed. ${REASON}*\n\n`;
const COUNTS_ONLY = '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n';
const DESCRIPTION = 'Los modelos numéricos de pronóstico indican acumulados de lluvia entre 30 y 70 milímetros.';
const WARNING =
  '**Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*\n\n' +
  '🟡 **Inundación urbana**\n\n---\n**Headline:** ALERTA POR INUNDACIONES REPENTINAS (Santo Domingo)\n' +
  '**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely\n**Area:** Santo Domingo\n' +
  '**Issued:** 2026-10-20 14:43 (-04:00)\n**Onset:** 2026-10-20 12:10 (-04:00)\n**Expires:** 2026-10-22 12:00 (-04:00)\n' +
  `\n**Description:**\n\`\`\`\n${DESCRIPTION}\n\`\`\`\n\n`;
const INDOMET_WARNING: Record<Detail, string> = {
  summary: `**Country-level (no usable geometry):** Moderate: 1\n\n**Areas named:** Santo Domingo\n\n${COUNTS_ONLY}`,
  standard: `${WARNING}*Showing standard detail. Use detail="full" to list up to 25 warnings and to add any web link.*\n\n`,
  full: WARNING
};

const SECTION = '\n## Google Weather API\n\n';
const GOOGLE_CREDIT =
  '---\n*Data source: official national weather services, aggregated by the Google Weather API. Alert text is shown in its source language, as issued. Source: Includes weather data from Google*\n';
const GOOGLE_TAIL =
  '*Coverage note: Google aggregates official national alert feeds across ~45+ territories and matches them by provider polygon, so country and region coverage alignment may not be exact — warnings may not correspond to your exact point, and an empty result means no alerts were found rather than a guarantee that this location is covered.*\n\n' +
  GOOGLE_CREDIT;
const GOOGLE_EMPTY =
  'ℹ️ **No active alerts listed for this location via the Google Weather API.**\n\n' +
  "*Google's own coverage page lists no weather alerts for the Dominican Republic, so an empty list here is not an all-clear. The national weather service is INDOMET (https://indomet.gob.do).*\n\n" +
  GOOGLE_TAIL;
const STORM_BLOCK = '🟠 **Tropical Storm Warning**\n\n---\n**Severity:** Severe | **Urgency:** Immediate | **Certainty:** Likely\n**Area:** La Altagracia\n\n';
const STORM_BODY: Record<Detail, string> = {
  summary:
    '⚠️ **1 active alert found**\n\n**By severity:** Severe: 1\n\n' +
    '*Counts only at detail="summary". Use detail="standard" or detail="full" for the alerts themselves.*\n\n' + GOOGLE_TAIL,
  standard: `⚠️ **1 active alert found**\n\n${STORM_BLOCK}*Showing standard detail. Use detail="full" for complete alert descriptions.*\n\n${GOOGLE_TAIL}`,
  full: `⚠️ **1 active alert found**\n\n${STORM_BLOCK}${GOOGLE_TAIL}`
};
const ONE_BELOW = "⚠️ *The Google Weather API lists 1 alert for this location. It is below INDOMET's answer.*\n\n";
const ONE_BELOW_TOO =
  "⚠️ *The Google Weather API lists 1 alert for this location too. It is below INDOMET's answer, and the same warning can be in both.*\n\n";
const NOT_COVERED = '*The Google Weather API does not cover this location.*\n';
const NOT_CHECKED = '*The Google Weather API could not be checked. This is not an all-clear.*\n';
const ONLY_GOOGLE =
  "⚠️ *INDOMET's warning list could not be read, so only Google's alerts are shown. This is not a complete list.*\n\n";
const ERROR_NOTE = 'This is not an all-clear. Check INDOMET at https://indomet.gob.do.\n\n';

const STORM: GoogleWeatherAlert = {
  alertId: 'a1',
  alertTitle: { text: 'Tropical Storm Warning', languageCode: 'en' },
  areaName: 'La Altagracia',
  severity: 'SEVERE',
  urgency: 'IMMEDIATE',
  certainty: 'LIKELY'
};

// ---------------------------------------------------------------------------
// The two sources
// ---------------------------------------------------------------------------

const xml = (body: string): string => `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
const index = (links: string[]): string =>
  xml(
    `<rss version="2.0"><channel><title>Últimas alertas</title><link>${INDEX}</link>` +
      links.map(link => `<item><title>t</title><link>${link}</link><guid>${link}</guid></item>`).join('') + '</channel></rss>'
  );
const FLOOD = xml(
  '<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2"><cap:identifier>urn:oid:2.49.0.1.214.0.2026.10.20.18.43.0</cap:identifier>' +
    '<cap:sender>office@example.invalid</cap:sender><cap:sent>2026-10-20T14:43:00-04:00</cap:sent><cap:status>Actual</cap:status>' +
    '<cap:msgType>Alert</cap:msgType><cap:scope>Public</cap:scope><cap:info><cap:language>es</cap:language><cap:category>Met</cap:category>' +
    '<cap:event>Inundación urbana</cap:event><cap:urgency>Expected</cap:urgency><cap:severity>Moderate</cap:severity>' +
    '<cap:certainty>Likely</cap:certainty><cap:onset>2026-10-20T12:10:00-04:00</cap:onset><cap:expires>2026-10-22T12:00:00-04:00</cap:expires>' +
    '<cap:headline>ALERTA POR INUNDACIONES REPENTINAS (Santo Domingo)</cap:headline>' +
    `<cap:description>${DESCRIPTION}</cap:description><cap:area><cap:areaDesc>Santo Domingo</cap:areaDesc></cap:area></cap:info></cap:alert>`
);

/** What the bucket answers: a text, or an error to reject with. No route is a 404. */
let replies: Map<string, string | { response?: { status: number }; code?: string; message?: string }>;

const indomet = {
  empty: () => void replies.set(INDEX, index([])),
  warning: () => {
    replies.set(INDEX, index([DOC]));
    replies.set(DOC, FLOOD);
  },
  refused: () => void replies.set(INDEX, { response: { status: 403 }, message: PLANTED }),
  malformed: () => void replies.set(INDEX, xml(`<rss version="2.0"><channel><error>${PLANTED}</error></channel></rss>`)),
  timedOut: () => void replies.set(INDEX, { code: 'ECONNABORTED', message: `timeout ${PLANTED}` })
};

type GoogleAnswer = { alerts: GoogleWeatherAlert[]; covered: boolean };
const getPublicAlerts = vi.fn<(latitude: number, longitude: number) => Promise<GoogleAnswer>>();
let keyAvailable = true;
const google = { isKeyAvailable: () => keyAvailable, getPublicAlerts } as unknown as GoogleWeatherService;
const lists = (alerts: GoogleWeatherAlert[], covered = true) => async (): Promise<GoogleAnswer> => ({ alerts, covered });
const fails = (error: Error) => async (): Promise<GoogleAnswer> => {
  throw error;
};
const RAW = new Error(`request to https://weather.example.invalid/?k=${PLANTED} failed`);

// ---------------------------------------------------------------------------
// The callers
// ---------------------------------------------------------------------------

interface Ask {
  country?: string;
  activeOnly?: boolean;
  cap?: Pick<NationalCapService, 'getWarnings'>;
  byName?: boolean;
}

const store = { get: (alias: string) => (alias === 'casa' ? PLACE : undefined), getAll: () => ({}) } as unknown as LocationStore;
const place = (options: Ask) => (options.byName ? { location_name: 'casa' } : { latitude: 18.47, longitude: -69.9 });
const capOf = (options: Ask): NationalCapService =>
  (options.cap ?? new NationalCapService({ now: () => new Date(), backoffJitter: () => 0.5 })) as NationalCapService;

async function getAlerts(detail: Detail, options: Ask = {}): Promise<string> {
  const result = await handleGetAlerts(
    { ...place(options), detail, ...(options.activeOnly === undefined ? {} : { active_only: options.activeOnly }) },
    {} as unknown as NOAAService, store, {} as unknown as GeocodingService, undefined, undefined,
    nominatimAnswering(options.country ?? 'do'), google, capOf(options)
  );
  expect(result).not.toHaveProperty('isError');
  expect(result.content).toHaveLength(1);
  return withoutHazardCounts(result.content[0].text);
}

async function getSummary(detail: Detail | undefined): Promise<string> {
  const result = await handleGetWeatherSummary(
    { latitude: 18.47, longitude: -69.9, include: ['alerts'], ...(detail === undefined ? {} : { detail }) },
    {} as unknown as NOAAService, {} as unknown as OpenMeteoService, {} as unknown as NCEIService, store,
    {} as unknown as GeocodingService, undefined, undefined, nominatimAnswering('do'), google, capOf({})
  );
  return withoutHazardCounts(result.content[0].text);
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;
const logged: Array<{ level: string; args: unknown[] }> = [];
const nationalLogs = (): unknown[] => logged.filter(entry => entry.level === 'warn' && String(entry.args[0]).startsWith('National CAP'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  replies = new Map();
  logged.length = 0;
  keyAvailable = true;
  getPublicAlerts.mockReset();
  mockGet.mockReset();
  mockGet.mockImplementation((url: string) => {
    const reply = replies.get(url) ?? { response: { status: 404 } };
    return typeof reply === 'string' ? Promise.resolve({ data: reply, status: 200 }) : Promise.reject(reply);
  });
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => void logged.push({ level, args }));
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(inspect(logged, { depth: 8 })).not.toContain(PLANTED);
});

describe('INDOMET was read', () => {
  const rows: Array<[string, 'empty' | 'warning', () => Promise<GoogleAnswer>, (detail: Detail) => string]> = [
    ['a warning, and an alert at Google', 'warning', lists([STORM]),
      d => HEAD + INCOMPLETE + ONE_BELOW_TOO + INDOMET_WARNING[d] + INDOMET_CREDIT + SECTION + STORM_BODY[d]],
    ['no warning, and an alert at Google', 'empty', lists([STORM]),
      d => HEAD + ONE_BELOW + INDOMET_EMPTY + INDOMET_CREDIT + SECTION + STORM_BODY[d]],
    ['a warning, and Google lists none', 'warning', lists([]),
      d => HEAD + INCOMPLETE + INDOMET_WARNING[d] + INDOMET_CREDIT + SECTION + GOOGLE_EMPTY],
    ['no warning, and Google lists none', 'empty', lists([]),
      () => HEAD + INDOMET_EMPTY + INDOMET_CREDIT + SECTION + GOOGLE_EMPTY],
    ['a warning, and Google does not cover the place', 'warning', lists([], false),
      d => HEAD + INCOMPLETE + INDOMET_WARNING[d] + INDOMET_CREDIT + SECTION + NOT_COVERED],
    ['a warning, and Google fails', 'warning', fails(RAW),
      d => HEAD + INCOMPLETE + INDOMET_WARNING[d] + INDOMET_CREDIT + SECTION + NOT_CHECKED],
    ['no warning, and Google fails', 'empty', fails(RAW),
      () => HEAD + INDOMET_EMPTY + INDOMET_CREDIT + SECTION + NOT_CHECKED],
    ['a warning, and Google rejects the key', 'warning', fails(new GoogleWeatherKeyRejectedError()),
      d => HEAD + INCOMPLETE + INDOMET_WARNING[d] + INDOMET_CREDIT + SECTION +
        '*Google Weather API key was rejected by the service. Check that the Weather API is enabled on the Google Cloud project for GOOGLE_WEATHER_API_KEY, and that the key is unrestricted or restricted to the Weather API — a key restricted to the Pollen API will not work here. This is not an all-clear.*\n']
  ];

  it.each(rows)('%s: the whole answer at each level, with one Google question', async (_label, feed, answer, expected) => {
    for (const detail of DETAILS) {
      indomet[feed]();
      getPublicAlerts.mockReset().mockImplementation(answer);
      const text = await getAlerts(detail);
      expect(text).toBe(expected(detail));
      expect(text).not.toContain('✅');
      expect(count(text, REASON)).toBe(1);
      expect(getPublicAlerts.mock.calls).toEqual([[18.47, -69.9]]);
      // A failure of Google is the service's to log.
      expect(nationalLogs()).toEqual([]);
    }
  });

  it.each(rows)('%s: the weather summary has the same section at its default level', async (_label, feed, answer, expected) => {
    indomet[feed]();
    getPublicAlerts.mockImplementation(answer);
    const text = await getSummary(undefined);
    expect(text).toContain(expected('summary').trim());
    expect(text).not.toContain('✅');
    expect(getPublicAlerts).toHaveBeenCalledTimes(1);
  });

  it("INDOMET's empty list does not deny Google's alert, through both tools", async () => {
    indomet.empty();
    getPublicAlerts.mockImplementation(lists([STORM]));
    for (const text of [await getAlerts('standard'), await getSummary('standard')]) {
      expect(text).not.toMatch(/nationwide|for this point|No active weather alert/);
      expect(text).toContain('**Tropical Storm Warning**');
      expect(text.indexOf(ONE_BELOW)).toBeLessThan(text.indexOf('No active warning found in INDOMET'));
    }
  });

  it('two alerts at Google read in the plural', async () => {
    getPublicAlerts.mockImplementation(lists([STORM, { ...STORM, alertId: 'a2' }]));
    indomet.empty();
    expect(await getAlerts('summary')).toContain(
      "⚠️ *The Google Weather API lists 2 alerts for this location. They are below INDOMET's answer.*\n\n"
    );
    indomet.warning();
    expect(await getAlerts('summary')).toContain(
      "⚠️ *The Google Weather API lists 2 alerts for this location too. They are below INDOMET's answer, and the same warning can be in both.*\n\n"
    );
  });

  it('a document of INDOMET that was not read is counted, and the headline speaks for its feed alone', async () => {
    replies.set(INDEX, index([DOC, `${FOLDER}/doc-1.xml`]));
    replies.set(DOC, FLOOD.replace('<cap:status>Actual', '<cap:status>Test'));
    getPublicAlerts.mockImplementation(lists([STORM]));
    const text = await getAlerts('standard');
    expect(text).toContain("ℹ️ **No alert in force among those of INDOMET's feed that could be read.**");
    expect(text).toContain(ONE_BELOW);
    expect(text).toContain(SECTION + STORM_BODY.standard);
  });

  it('active_only: false prints its note once, and a saved place its line once', async () => {
    indomet.warning();
    getPublicAlerts.mockImplementation(lists([STORM]));
    const text = await getAlerts('standard', { activeOnly: false, byName: true });
    expect(count(text, 'historical alerts are not available')).toBe(1);
    expect(text).toContain(`${ONE_BELOW_TOO}*Note: historical alerts`);
    expect(text.startsWith(`**Location:** casa (18.4700, -69.9000)\n\n${HEAD}`)).toBe(true);
    expect(count(text, '**Location:**')).toBe(2);
    expect(count(text, '# Weather Alerts — Dominican Republic')).toBe(1);
    expect(count(text, 'Source: Includes weather data from Google*')).toBe(1);
  });
});

describe('an alert of Google whose offset is no text', () => {
  const odd = (timezoneOffset: unknown): GoogleWeatherAlert =>
    ({ ...STORM, startTime: '2026-10-20T16:00:00Z', timezoneOffset }) as GoogleWeatherAlert;

  it.each<[string, unknown]>([['a number', -14400], ['an object', {}], ['true', true]])('%s: both alerts stay, and the time is the published one', async (_label, offset) => {
    indomet.warning();
    getPublicAlerts.mockImplementation(lists([odd(offset)]));
    for (const text of [await getAlerts('standard'), await getAlerts('full'), await getSummary('standard')]) {
      expect(text).toContain(WARNING.trim());
      expect(text).toContain('**Tropical Storm Warning**');
      expect(text).toContain('**Effective:** 2026-10-20 16:00 (UTC)\n');
    }
  });

  it('INDOMET fails: the answer is the alert of Google, not an error', async () => {
    indomet.refused();
    getPublicAlerts.mockImplementation(lists([odd(-14400)]));
    const text = await getAlerts('standard');
    expect(text.startsWith(HEAD + ONLY_GOOGLE)).toBe(true);
    expect(text).toContain('**Tropical Storm Warning**');
  });
});

describe('INDOMET could not be read', () => {
  const failures: Array<[string, 'refused' | 'malformed' | 'timedOut', string]> = [
    ['a refusal', 'refused', 'INDOMET alert feed returned status 403'],
    ['a malformed index', 'malformed', 'INDOMET alert feed index has an unexpected shape'],
    ['a timeout', 'timedOut', 'INDOMET alert feed request timed out']
  ];

  it.each(failures)("%s, and an alert at Google: Google's answer, with what is missing above the count", async (_label, failure) => {
    for (const detail of DETAILS) {
      indomet[failure]();
      logged.length = 0;
      getPublicAlerts.mockReset().mockImplementation(lists([STORM]));
      expect(await getAlerts(detail)).toBe(HEAD + ONLY_GOOGLE + STORM_BODY[detail]);
      expect(getPublicAlerts).toHaveBeenCalledTimes(1);
      // One line in total, whichever layer wrote it.
      expect(nationalLogs()).toHaveLength(1);
    }
    const text = await getSummary(undefined);
    expect(text).toContain((HEAD + ONLY_GOOGLE + STORM_BODY.summary).trim());
    expect(text).not.toContain('(unavailable)');
  });

  it('an index of another publisher with nothing in force is refused, and logged once too', async () => {
    replies.set(INDEX, index([DOC]).replace(`<link>${INDEX}</link>`, '<link>https://example.invalid/</link>'));
    replies.set(DOC, FLOOD.replace('<cap:status>Actual', '<cap:status>Test'));
    getPublicAlerts.mockImplementation(lists([STORM]));
    expect(await getAlerts('standard')).toBe(HEAD + ONLY_GOOGLE + STORM_BODY.standard);
    expect(nationalLogs()).toHaveLength(1);
  });

  it('active_only: false keeps its note, once', async () => {
    indomet.refused();
    getPublicAlerts.mockImplementation(lists([STORM]));
    const text = await getAlerts('standard', { activeOnly: false });
    expect(text).toBe(
      `${HEAD}*Note: historical alerts are not available for this region — showing current alerts only.*\n\n${ONLY_GOOGLE}${STORM_BODY.standard}`
    );
  });

  const others: Array<[string, () => Promise<GoogleAnswer>]> = [
    ['Google lists none', lists([])],
    ['Google does not cover the place', lists([], false)],
    ['Google fails', fails(RAW)],
    ['Google rejects the key', fails(new GoogleWeatherKeyRejectedError())]
  ];
  describe.each(failures)('%s', (_label, failure, message) => {
    it.each(others)("and %s: INDOMET's error, with the caution and the address", async (_other, answer) => {
      indomet[failure]();
      getPublicAlerts.mockImplementation(answer);
      const error = await getAlerts('standard').then(() => undefined, (thrown: unknown) => thrown);
      expect((error as Error).message).toBe(message);
      // The dispatch prints this above the message.
      expect(criticalAlertBannerFromError(error)).toBe(ERROR_NOTE);
      expect(getPublicAlerts).toHaveBeenCalledTimes(1);

      const summary = await getSummary(undefined);
      expect(summary).toContain(
        `## alerts (unavailable)\n\n${ERROR_NOTE}⚠️ Could not retrieve alerts data for this location: ${message}\n\n`
      );
      expect(summary).not.toContain('✅');
      expect(summary).not.toContain('No active');
    });
  });
});

describe('the two requests', () => {
  /** A promise that the test settles. */
  function parked<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }
  type National = Awaited<ReturnType<NationalCapService['getWarnings']>>;
  const QUIET = { warnings: [], unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false } as unknown as National;
  const turn = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

  it('both have started before either answers', async () => {
    const national = parked<National>();
    const theirs = parked<GoogleAnswer>();
    const getWarnings = vi.fn(() => national.promise);
    getPublicAlerts.mockImplementation(() => theirs.promise);
    const answer = getAlerts('standard', { cap: { getWarnings } });
    await turn();
    expect([getWarnings.mock.calls.length, getPublicAlerts.mock.calls.length]).toEqual([1, 1]);
    theirs.resolve({ alerts: [STORM], covered: true });
    national.resolve(QUIET);
    expect(await answer).toBe(HEAD + ONE_BELOW + INDOMET_EMPTY + INDOMET_CREDIT + SECTION + STORM_BODY.standard);
  });

  it('one that fails while the other is open is no unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      for (const first of ['google', 'indomet']) {
        const national = parked<National>();
        const theirs = parked<GoogleAnswer>();
        getPublicAlerts.mockImplementation(() => theirs.promise);
        const answer = getAlerts('standard', { cap: { getWarnings: () => national.promise } });
        await turn();
        if (first === 'google') theirs.reject(RAW);
        else national.reject(new Error('INDOMET alert feed request timed out'));
        await turn();
        await turn();
        if (first === 'google') national.resolve(QUIET);
        else theirs.resolve({ alerts: [STORM], covered: true });
        expect(await answer).toBe(
          first === 'google'
            ? HEAD + INDOMET_EMPTY + INDOMET_CREDIT + SECTION + NOT_CHECKED
            : HEAD + ONLY_GOOGLE + STORM_BODY.standard
        );
      }
      await turn();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('Google is asked only where all three conditions hold', () => {
  it("no key: INDOMET's answer alone", async () => {
    keyAvailable = false;
    indomet.warning();
    expect(await getAlerts('standard')).toBe(HEAD + INCOMPLETE + INDOMET_WARNING.standard + INDOMET_CREDIT);
    expect(getPublicAlerts).not.toHaveBeenCalled();
  });

  it("no key, and INDOMET fails: the error of any national feed, with no line above it", async () => {
    keyAvailable = false;
    indomet.refused();
    const error = await getAlerts('standard').then(() => undefined, (thrown: unknown) => thrown);
    expect((error as Error).message).toBe('INDOMET alert feed returned status 403');
    expect(criticalAlertBannerFromError(error)).toBe('');
    expect(getPublicAlerts).not.toHaveBeenCalled();
  });

  it('another country with a feed of its own: Mexico, with a key', async () => {
    const getWarnings = vi.fn(async () => ({ warnings: [], unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false }));
    const text = await getAlerts('standard', { country: 'mx', cap: { getWarnings } as unknown as NationalCapService });
    expect(text).toContain('# Weather Alerts — Mexico');
    expect(text).not.toContain('Google');
    expect(getPublicAlerts).not.toHaveBeenCalled();
  });
});
