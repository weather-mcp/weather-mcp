/**
 * A keyless FIRMS satellite whose 24-hour file is empty worldwide is left out and named
 * (firms-empty-file-freshness, T2).
 *
 * Every row enters `handleGetWildfireInfo` (G45) with the real `FIRMSService` behind a
 * file-wide axios mock (G70 / G167): the transport answers by satellite AND by file (the
 * point's regional cut or `Global`), so a renamed or missing probe method cannot hide behind
 * a fake cast. Lisbon reads the `Europe` cut; 0, -140 reads `Global` itself.
 * The clock is frozen (Date only) at NOW (G67); data rows are dated one hour before it, and
 * row 12's 36 hours before it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockCreate: vi.fn()
}));

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  mockCreate.mockImplementation(() => ({ get: mockGet }));
  return {
    default: {
      ...actual.default,
      create: mockCreate,
      isAxiosError: actual.default.isAxiosError
    }
  };
});

import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { FIRMSService } from '../../src/services/firms.js';
import { logger } from '../../src/utils/logger.js';
import type { NIFCService } from '../../src/services/nifc.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const LISBON = { latitude: 38.72, longitude: -9.14 };
const MID_PACIFIC = { latitude: 0, longitude: -140 };
const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const DAY = 86_400_000;
const TEST_KEY = 'empty-file-test-key-hyg';

const FRESH = new Date(NOW - 600_000).toUTCString();
const STALE_12 = new Date(NOW - 12 * DAY).toUTCString(); // 2026-12-09

const HEADER =
  'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight';
const HTML = '<!DOCTYPE html><html><body>Service Unavailable</body></html>';

const row = (lat: number, lon: number, sat: string, date = '2026-12-21', time = '1100'): string =>
  `${lat},${lon},330.0,0.4,0.4,${date},${time},${sat},nominal,2.0NRT,290.0,12.0,D`;
const csv = (rows: string[]): string => [HEADER, ...rows].join('\n') + '\n';
const EMPTY = csv([]);
/** A Global file with a detection far from every test point. */
const globalWithRow = (sat: string): string => csv([row(-15.8, -47.9, sat)]);

type Answer =
  | { body: string; lastModified?: string }
  | { status: number; body?: string };

interface SatPlan {
  region: Answer;
  global?: Answer;
}

interface Plan {
  n20: SatPlan;
  n21: SatPlan;
  /** Keyed Area API answer, both products. */
  area?: Answer;
  /** Keyed data_availability body; absent → the request fails. */
  availability?: string;
}

function axiosError(status: number, body = '') {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: body }
  });
}

function answer(a: Answer, withLastModified: boolean) {
  if ('status' in a) {
    throw axiosError(a.status, a.body);
  }
  return {
    data: a.body,
    status: 200,
    headers: withLastModified ? { 'last-modified': a.lastModified ?? FRESH } : {}
  };
}

const isRanged = (config: unknown): boolean =>
  (config as { headers?: Record<string, string> } | undefined)?.headers?.Range !== undefined;

function serve(plan: Plan): void {
  mockGet.mockImplementation(async (url: string, config?: unknown) => {
    if (url.includes('/api/data_availability/')) {
      if (plan.availability === undefined) throw new Error('availability unreachable');
      return { data: plan.availability, status: 200, headers: {} };
    }
    if (url.includes('/api/area/csv/')) {
      if (!plan.area) throw new Error('unexpected area request');
      return answer(plan.area, false);
    }
    const sat = url.includes('/noaa-20-viirs-c2/') ? plan.n20 : url.includes('/noaa-21-viirs-c2/') ? plan.n21 : undefined;
    if (!sat) throw new Error('unmapped URL in test transport');
    // A probe is a ranged GET of the Global file; a regional request (the Global
    // file itself for a point in no region) is not ranged.
    if (isRanged(config)) {
      if (!url.endsWith('_Global_24h.csv')) throw new Error('ranged request to a regional file');
      if (sat.global === undefined) throw new Error('unexpected probe');
      return answer(sat.global, false);
    }
    return answer(sat.region, true);
  });
}

const urls = (): string[] => mockGet.mock.calls.map(c => String(c[0]));
/** Ranged probe requests (the only requests that send a Range header). */
const probes = (): string[] => mockGet.mock.calls.filter(c => isRanged(c[1])).map(c => String(c[0]));
const flatFileRequests = (): string[] => urls().filter(u => u.includes('/data/active_fire/'));
const probesOf = (dir: string): number => probes().filter(u => u.includes(`/${dir}/`)).length;

async function run(service: FIRMSService, point = LISBON) {
  return handleGetWildfireInfo(
    { ...point, source: 'firms' },
    { queryFirePerimeters: vi.fn() } as unknown as NIFCService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    service
  );
}

const keyless = (): FIRMSService => new FIRMSService({ mapKey: '' });

const NO_DATA = "no detections anywhere in NASA's 24-hour file";
const NOTE_N20_NO_DATA = `*Note: not every satellite is included — NOAA-20: ${NO_DATA}.*\n`;
const ERROR_BOTH_NO_DATA =
  'Error details: NASA FIRMS satellite feeds are not currently updating ' +
  `(NOAA-20: ${NO_DATA}; NOAA-21: ${NO_DATA}).\n`;
const KEY_REJECTED_NOTE = '*Note: FIRMS_MAP_KEY was rejected; showing keyless 24-hour data.*\n';
const NO_DETECTIONS = '**No satellite fire detections in the last 24 h within 100 km.**\n';
const CAVEAT =
  '*Note: absence of detections is not an all-clear — cloud cover can hide fires from satellites, ' +
  'and small or new fires may evade detection.*\n';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  mockGet.mockReset();
  mockCreate.mockClear();
});

describe('get_wildfire_info keyless: a satellite whose file is empty worldwide', () => {
  it('1: NOAA-20 regional and Global header-only, NOAA-21 with rows → NOAA-20 left out and named', async () => {
    serve({
      n20: { region: { body: EMPTY }, global: { body: EMPTY } },
      n21: { region: { body: csv([row(LISBON.latitude, LISBON.longitude, 'N21')]) } }
    });
    const result = await run(keyless());
    const text = result.content[0].text;

    expect(Object.keys(result)).toEqual(['content']);
    expect(text).toContain('**Satellites:** NOAA-21 (VIIRS)\n');
    expect(text).toContain(NOTE_N20_NO_DATA);
    expect(text).toContain('🔥 **1 satellite fire detection in the last 24 h, ');
    expect(text).toContain('**Satellite:** NOAA-21 (VIIRS)\n');
    expect(probesOf('noaa-20-viirs-c2')).toBe(1);
    expect(probesOf('noaa-21-viirs-c2')).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(
      'FIRMS product file holds no detections worldwide',
      { product: 'VIIRS_NOAA20_NRT', path: 'keyless' }
    );
  });

  it('2: as 1, but NOAA-21 regional header-only and its Global has a row → the honest empty, NOAA-20 named', async () => {
    serve({
      n20: { region: { body: EMPTY }, global: { body: EMPTY } },
      n21: { region: { body: EMPTY }, global: { body: globalWithRow('N21') } }
    });
    const result = await run(keyless());
    const text = result.content[0].text;

    expect(Object.keys(result)).toEqual(['content']);
    expect(text).toContain('**Satellites:** NOAA-21 (VIIRS)\n');
    expect(text).toContain(NOTE_N20_NO_DATA);
    expect(text).toContain(NO_DETECTIONS);
    expect(text).toContain(CAVEAT);
  });

  it('3: both regional files header-only, both Global with rows → a quiet region, both named, no note', async () => {
    serve({
      n20: { region: { body: EMPTY }, global: { body: globalWithRow('N20') } },
      n21: { region: { body: EMPTY }, global: { body: globalWithRow('N21') } }
    });
    const result = await run(keyless());
    const text = result.content[0].text;

    expect(Object.keys(result)).toEqual(['content']);
    expect(text).toContain('**Satellites:** NOAA-20, NOAA-21 (VIIRS)\n');
    expect(text).not.toContain('*Note: not every satellite');
    expect(text).toContain(NO_DETECTIONS);
    expect(flatFileRequests()).toHaveLength(4);
    expect(probes()).toHaveLength(2);
  });

  it('4: a point in no region, NOAA-20 Global header-only → left out and named with no second request', async () => {
    serve({
      n20: { region: { body: EMPTY } },
      n21: { region: { body: globalWithRow('N21') } }
    });
    const result = await run(keyless(), MID_PACIFIC);
    const text = result.content[0].text;

    expect(Object.keys(result)).toEqual(['content']);
    expect(text).toContain('**Satellites:** NOAA-21 (VIIRS)\n');
    expect(text).toContain(NOTE_N20_NO_DATA);
    expect(flatFileRequests()).toHaveLength(2);
    expect(flatFileRequests().every(u => u.endsWith('_Global_24h.csv'))).toBe(true);
    expect(probes()).toHaveLength(0);
  });

  describe('5: the NOAA-20 probe fails → NOAA-20 contributes (fail open), and is probed again next call', () => {
    const cases: Array<[string, Answer]> = [
      ['503', { status: 503 }],
      ['HTML 200', { body: HTML }]
    ];
    for (const [label, global] of cases) {
      it(label, async () => {
        serve({
          n20: { region: { body: EMPTY }, global },
          n21: { region: { body: csv([row(LISBON.latitude, LISBON.longitude, 'N21')]) } }
        });
        const service = keyless();
        const first = await run(service);
        const text = first.content[0].text;

        expect(Object.keys(first)).toEqual(['content']);
        expect(text).toContain('**Satellites:** NOAA-20, NOAA-21 (VIIRS)\n');
        expect(text).not.toContain('*Note: not every satellite');
        expect(probesOf('noaa-20-viirs-c2')).toBe(1);

        await run(service);
        expect(probesOf('noaa-20-viirs-c2')).toBe(2);
      });
    }
  });

  it('6: both empty everywhere → isError with the not-updating error naming both, no no-detections text', async () => {
    serve({
      n20: { region: { body: EMPTY }, global: { body: EMPTY } },
      n21: { region: { body: EMPTY }, global: { body: EMPTY } }
    });
    const result = await run(keyless());
    const text = result.content[0].text;

    expect(result.isError).toBe(true);
    expect(text).toContain('❌ **Error retrieving wildfire data**\n');
    expect(text).toContain(ERROR_BOTH_NO_DATA);
    expect(text).not.toContain('No satellite fire detections');
    expect(text).not.toContain('**Satellites:**');
  });

  it('7: NOAA-20 empty everywhere, NOAA-21 12 days stale → the error names NOAA-21 with its date, then NOAA-20', async () => {
    serve({
      n20: { region: { body: EMPTY }, global: { body: EMPTY } },
      n21: { region: { body: csv([row(LISBON.latitude, LISBON.longitude, 'N21')]), lastModified: STALE_12 } }
    });
    const result = await run(keyless());
    const text = result.content[0].text;

    expect(result.isError).toBe(true);
    expect(text).toContain(
      'Error details: NASA FIRMS satellite feeds are not currently updating ' +
      `(NOAA-21: last data 2026-12-09; NOAA-20: ${NO_DATA}).\n`
    );
    expect(probesOf('noaa-21-viirs-c2')).toBe(0);
  });

  it("8: NOAA-20 empty everywhere, NOAA-21 regional 503 → the error block carries NOAA-21's fixed text", async () => {
    serve({
      n20: { region: { body: EMPTY }, global: { body: EMPTY } },
      n21: { region: { status: 503 } }
    });
    const result = await run(keyless());
    const text = result.content[0].text;

    expect(result.isError).toBe(true);
    expect(text).toContain('Error details: FIRMS service is temporarily unavailable. Please try again later.\n');
    expect(text).not.toContain('No satellite fire detections');
  });

  it('9: NOAA-20 12 days stale and header-only → the dated note, and no probe', async () => {
    serve({
      n20: { region: { body: EMPTY, lastModified: STALE_12 }, global: { body: EMPTY } },
      n21: { region: { body: csv([row(LISBON.latitude, LISBON.longitude, 'N21')]) } }
    });
    const result = await run(keyless());
    const text = result.content[0].text;

    expect(Object.keys(result)).toEqual(['content']);
    expect(text).toContain('**Satellites:** NOAA-21 (VIIRS)\n');
    expect(text).toContain('*Note: not every satellite is included — NOAA-20: no new data since 2026-12-09 (UTC).*\n');
    expect(probes()).toHaveLength(0);
  });

  it('10: key rejected, keyless as row 1 → the not-every-satellite note, then the key-rejected note', async () => {
    serve({
      area: { status: 400, body: 'Invalid MAP_KEY.' },
      n20: { region: { body: EMPTY }, global: { body: EMPTY } },
      n21: { region: { body: csv([row(LISBON.latitude, LISBON.longitude, 'N21')]) } }
    });
    const result = await run(new FIRMSService({ mapKey: TEST_KEY }));
    const text = result.content[0].text;

    expect(Object.keys(result)).toEqual(['content']);
    expect(text).toContain('**Satellites:** NOAA-21 (VIIRS)\n');
    expect(text).toContain(NOTE_N20_NO_DATA);
    expect(text).toContain(KEY_REJECTED_NOTE);
    expect(text.indexOf(NOTE_N20_NO_DATA)).toBeLessThan(text.indexOf(KEY_REJECTED_NOTE));
    expect(text).not.toContain(TEST_KEY);
  });

  it('11: keyed, the Area API answers zero rows and both max_date are current → no flat-file request, both contribute', async () => {
    serve({
      availability: 'data_id,min_date,max_date\nVIIRS_NOAA20_NRT,2023-01-01,2026-12-21\nVIIRS_NOAA21_NRT,2024-01-17,2026-12-21\n',
      area: { body: EMPTY },
      n20: { region: { body: EMPTY }, global: { body: EMPTY } },
      n21: { region: { body: EMPTY }, global: { body: EMPTY } }
    });
    const result = await run(new FIRMSService({ mapKey: TEST_KEY }));
    const text = result.content[0].text;

    expect(Object.keys(result)).toEqual(['content']);
    expect(text).toContain('**Satellites:** NOAA-20, NOAA-21 (VIIRS)\n');
    expect(text).not.toContain('*Note: not every satellite');
    expect(flatFileRequests()).toHaveLength(0);
  });

  it('12: NOAA-20 file with rows all 36 h old → contributes, and no probe (any row counts, G168)', async () => {
    serve({
      n20: { region: { body: csv([row(LISBON.latitude, LISBON.longitude, 'N20', '2026-12-20', '0000')]) }, global: { body: EMPTY } },
      n21: { region: { body: csv([row(LISBON.latitude, LISBON.longitude, 'N21')]) } }
    });
    const result = await run(keyless());
    const text = result.content[0].text;

    expect(Object.keys(result)).toEqual(['content']);
    expect(text).toContain('**Satellites:** NOAA-20, NOAA-21 (VIIRS)\n');
    expect(text).not.toContain('*Note: not every satellite');
    expect(text).toContain('**Satellite:** NOAA-21 (VIIRS)\n');
    expect(probes()).toHaveLength(0);
  });
});
