/**
 * `get_alerts` says when Argentina's missing warnings can be read (plan argentina-refused-reads, T3).
 *
 * SMN Argentina allows 180 documents in 10 minutes. When some warnings were not read for that reason
 * (`limitedCount`), one sentence after the `could not be loaded` line says so and when to ask again.
 * The sentence is a literal here and is found as a paragraph of its own (G62, G96, G233). Most rows
 * use a fake service; the last block runs the real one over the shipped feed with axios mocked.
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

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { CacheConfig } from '../../src/config/cache.js';
import { NationalCapService } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const BUENOS_AIRES = { latitude: -34.6037, longitude: -58.3816 };

const SENTENCE =
  '*SMN Argentina limits how many warnings can be read in a short time. Ask again in about 15 minutes to read the rest.*';
const FIRST_HALF = '*SMN Argentina limits how many warnings can be read in a short time.*';
const notLoaded = (n: number, publisher = 'SMN Argentina'): string =>
  `⚠️ *${n} alerts in the ${publisher} feed could not be loaded and are not shown — this is not an all-clear for those alerts.*`;

const RING_AROUND: Array<[number, number]> = [
  [-35.5, -59.0],
  [-35.5, -57.5],
  [-34.0, -57.5],
  [-34.0, -59.0],
  [-35.5, -59.0]
];
const RING_ELSEWHERE: Array<[number, number]> = [
  [-32.0, -65.0],
  [-32.0, -63.5],
  [-31.0, -63.5],
  [-31.0, -65.0],
  [-32.0, -65.0]
];

function warning(ring: Array<[number, number]>): NationalCapWarning {
  return {
    identifier: 'AR-1',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Tormenta',
    severity: 'Moderate',
    urgency: 'Expected',
    certainty: 'Likely',
    sent: '2026-12-21T09:00:00-03:00',
    expires: '2099-01-01T00:00:00-03:00',
    headline: 'Tormenta',
    areaDesc: ['Zona'],
    polygons: [ring],
    countryCode: 'ar'
  };
}

/** A partial answer: 5 not read, 4 of them because of the limit unless `limitedCount` says otherwise. */
function partial(warnings: NationalCapWarning[], loaded: number, limitedCount: number | undefined = 4): NationalCapResult {
  return {
    warnings,
    unavailableCount: 5,
    polygonUnavailableCount: 0,
    indexTrimmed: false,
    documentOutcomes: { loaded, unusable: 0, refused: 0, unreachable: 5, unsettled: 0 },
    limitedCount
  };
}

/** The same answer when no limit was the cause: the field is absent, not `undefined`. */
function notLimited(warnings: NationalCapWarning[], loaded: number): NationalCapResult {
  const answer = partial(warnings, loaded);
  delete answer.limitedCount;
  return answer;
}

const unused = {} as never;
const store = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;
const fake = (answer: NationalCapResult): NationalCapService =>
  ({ getWarnings: vi.fn(async () => answer) }) as unknown as NationalCapService;

async function alerts(national: NationalCapService, detail = 'standard', country = 'ar'): Promise<string> {
  const out = await handleGetAlerts(
    { ...BUENOS_AIRES, detail },
    unused as NOAAService,
    store,
    geocoding,
    unused,
    unused,
    nominatimAnswering(country),
    unused,
    national
  );
  return out.content[0].text;
}

const paragraphs = (text: string): string[] => text.split('\n\n');

/** The paragraph that follows the `could not be loaded` line. */
function afterNotLoaded(text: string, line: string): string {
  const at = paragraphs(text).indexOf(line);
  expect(at).toBeGreaterThan(0);
  return paragraphs(text)[at + 1];
}

const SHAPES: Array<{ name: string; warnings: NationalCapWarning[]; loaded: number }> = [
  { name: 'nothing loaded', warnings: [], loaded: 0 },
  { name: 'loaded and none in force', warnings: [], loaded: 3 },
  { name: 'elsewhere only', warnings: [warning(RING_ELSEWHERE)], loaded: 3 },
  { name: 'matched', warnings: [warning(RING_AROUND)], loaded: 3 }
];
const DETAILS = ['summary', 'standard', 'full'];

describe('the sentence of a limited feed', () => {
  it.each(SHAPES.flatMap(shape => DETAILS.map(detail => ({ ...shape, detail }))))(
    '$name at $detail: once, right after the not-loaded line, and no ✅',
    async ({ warnings, loaded, detail }) => {
      const text = await alerts(fake(partial(warnings, loaded)), detail);

      expect(afterNotLoaded(text, notLoaded(5))).toBe(SENTENCE);
      expect(paragraphs(text).filter(p => p.includes('limits how many warnings'))).toHaveLength(1);
      expect(text).not.toContain('✅');
    }
  );

  it.each(SHAPES)('$name, not loaded for another reason: no sentence, and nothing else changes', async ({ warnings, loaded }) => {
    const text = await alerts(fake(notLimited(warnings, loaded)));

    expect(paragraphs(text)).toContain(notLoaded(5));
    expect(text).not.toContain('limits how many warnings');
    expect(text).toBe((await alerts(fake(partial(warnings, loaded)))).replace(`${SENTENCE}\n\n`, ''));
  });

  it.each([
    ['in', 'NDMA SACHET'],
    ['mx', 'SMN-CONAGUA'],
    ['tc', 'TCI Emergency Alerts service']
  ])('%s with alerts that were not loaded: no sentence', async (country, publisher) => {
    const text = await alerts(fake(notLimited([], 3)), 'standard', country);

    expect(paragraphs(text)).toContain(notLoaded(5, publisher));
    expect(text).not.toContain('limits how many warnings');
  });

  it('names the publisher of the feed it speaks about', async () => {
    const text = await alerts(fake(partial([], 3)), 'standard', 'in');

    expect(afterNotLoaded(text, notLoaded(5, 'NDMA SACHET'))).toBe(
      '*NDMA SACHET limits how many warnings can be read in a short time. Ask again in about 15 minutes to read the rest.*'
    );
  });

  it('with the cache off, does not say to ask again: each question would start from the first warning', async () => {
    const config = CacheConfig as unknown as { enabled: boolean };
    const wasEnabled = config.enabled;
    config.enabled = false;
    try {
      const text = await alerts(fake(partial([], 3)));
      expect(afterNotLoaded(text, notLoaded(5))).toBe(FIRST_HALF);
      expect(text).not.toContain('Ask again');
    } finally {
      config.enabled = wasEnabled;
    }
  });

  it('get_weather_summary prints it once', async () => {
    const out = await handleGetWeatherSummary(
      { ...BUENOS_AIRES, include: ['alerts'] },
      unused as NOAAService,
      unused as OpenMeteoService,
      unused as NCEIService,
      store,
      geocoding,
      undefined,
      undefined,
      nominatimAnswering('ar'),
      unused,
      fake(partial([warning(RING_ELSEWHERE)], 3))
    );
    expect(paragraphs(out.content[0].text).filter(p => p === SENTENCE)).toHaveLength(1);
  });
});

describe('a busy day with the real service and the shipped feed', () => {
  const INDEX_URL = 'https://ssl.smn.gob.ar/CAP/AR.php';
  const START = new Date('2026-12-21T18:00:00Z');
  const MINUTE = 60_000;
  const docUrl = (i: number): string => `https://ssl.smn.gob.ar/feeds/CAP/xml_generados/CAP_${i}.xml`;

  beforeEach(() => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function docXml(i: number): string {
    return (
      `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>AR-${i}</identifier><sender>smn@smn.gob.ar</sender>` +
      `<sent>2026-12-21T06:00:00-03:00</sent><status>Actual</status><msgType>Alert</msgType><scope>Public</scope>` +
      `<info><language>es-AR</language><event>Tormenta</event><severity>Moderate</severity>` +
      `<expires>2026-12-23T00:00:00-03:00</expires><headline>Tormenta ${i}</headline>` +
      `<area><areaDesc>Zona ${i}</areaDesc><polygon>-45,-70 -45,-69 -46,-69 -46,-70 -45,-70</polygon></area></info></alert>`
    );
  }

  /** SMN as measured: 180 documents, then 429 until 10 minutes have passed with no document request. */
  function serveSmn(count: number): Set<string> {
    const items = Array.from(
      { length: count },
      (_, i) => `<item><guid>${docUrl(i)}</guid><link>${docUrl(i)}</link></item>`
    ).join('');
    const index = `<rss version="2.0"><channel><title>Avisos</title><link>${INDEX_URL}</link>${items}</channel></rss>`;
    const loaded = new Set<string>();
    let answered = 0;
    let lastRequest = -Infinity;
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => {
      if (url === INDEX_URL) return { data: index, status: 200 };
      if (Date.now() - lastRequest >= 10 * MINUTE) answered = 0;
      lastRequest = Date.now();
      if (answered >= 180) throw { response: { status: 429 } };
      answered += 1;
      loaded.add(url);
      return { data: docXml(Number(/(\d+)\.xml$/.exec(url)?.[1])), status: 200 };
    });
    return loaded;
  }

  it('reads 180 of 288 and says when to ask again; 15 minutes later the list is complete', async () => {
    const loaded = serveSmn(288);
    const service = new NationalCapService({ now: () => new Date(), backoffJitter: () => 0.5 });
    vi.useFakeTimers();
    vi.setSystemTime(START);

    const first = await alerts(service);
    expect(loaded.size).toBe(180);
    expect(first).toContain('108 alerts in the SMN Argentina feed could not be loaded');
    expect(afterNotLoaded(first, notLoaded(108))).toBe(SENTENCE);
    expect(first).toContain('180 active warnings elsewhere in Argentina');
    expect(first).not.toContain('✅');

    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    const second = await alerts(service);
    expect(loaded.size).toBe(288);
    expect(second).not.toContain('could not be loaded');
    expect(second).not.toContain('limits how many warnings');
    expect(second).toContain('✅ **No active weather alerts for your location in Argentina.**');
    expect(second).toContain('288 active warnings elsewhere in Argentina, none covering this point.');
  });
});
