/**
 * Diff review codex-B1: an issue rollover replayed through the real `CpcOutlookService` and the
 * real `resolveCpcOutlookSection`, with a stub transport.
 *
 * Before the fix each layer was cached alone. A call just before CPC's daily issue that lost
 * one layer cached the other three, among them an empty answer (which carries no issue date).
 * The retry after the rollover fetched only the lost layer, so the render printed the old
 * empty as "equal chances" beside a category from the new issue, under the new "Issued" date.
 * Now the four layers of a point are cached as one entry, written only when all four parse,
 * so the retry fetches all four and the render comes from one pull.
 *
 * Clock (G67): the first call is 2026-12-05 19:59 UTC, the second two minutes later. The
 * captured 39N 95W answers were issued 2026-12-04; the "new issue" answers are the same
 * features moved on one day (issued 2026-12-05, windows Dec 11-15 and Dec 13-19).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import { resolveCpcOutlookSection } from '../../src/handlers/cpcOutlookSection.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';

const KANSAS_CITY = { latitude: 39.1, longitude: -94.58 };
const BEFORE = Date.UTC(2026, 11, 5, 19, 59);
const AFTER = Date.UTC(2026, 11, 5, 20, 1);
const DAY = 86_400_000;

const BASE = '/vector/rest/services/outlooks';
const LAYER_FIXTURE: Record<string, string> = {
  [`${BASE}/cpc_6_10_day_outlk/MapServer/0/query`]: '6-10-temperature-39N95W',
  [`${BASE}/cpc_6_10_day_outlk/MapServer/1/query`]: '6-10-precipitation-39N95W',
  [`${BASE}/cpc_8_14_day_outlk/MapServer/0/query`]: '8-14-temperature-39N95W',
  [`${BASE}/cpc_8_14_day_outlk/MapServer/1/query`]: '8-14-precipitation-39N95W'
};

interface Attributes {
  fcst_date: number;
  start_date: number;
  end_date: number;
  prob: number;
  cat: string;
}

function captured(url: string): { features: { attributes: Attributes }[] } {
  const name = LAYER_FIXTURE[url];
  if (name === undefined) throw new Error(`unexpected path ${url}`);
  const file = new URL(`../fixtures/cpc-outlook/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(file, 'utf8')) as { features: { attributes: Attributes }[] };
}

/** The captured answer moved on one day: the next issue. */
function nextIssue(url: string): unknown {
  const a = captured(url).features[0].attributes;
  return {
    features: [
      {
        attributes: {
          ...a,
          fcst_date: a.fcst_date + DAY,
          start_date: a.start_date + DAY,
          end_date: a.end_date + DAY
        }
      }
    ]
  };
}

type Phase = 'before' | 'after';

function replayService(phase: () => Phase, sent: string[]): CpcOutlookService {
  const adapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
    const url = config.url ?? '';
    sent.push(url);
    let data: unknown;
    if (phase() === 'before') {
      if (url === `${BASE}/cpc_6_10_day_outlk/MapServer/0/query`) {
        throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      }
      data = url === `${BASE}/cpc_6_10_day_outlk/MapServer/1/query` ? { features: [] } : captured(url);
    } else {
      data = nextIssue(url);
    }
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
  const service = new CpcOutlookService();
  (service as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;
  return service;
}

describe('CPC outlook issue rollover (codex-B1)', () => {
  const savedEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BEFORE);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a retry after the rollover fetches all four layers and renders one issue, never the old empty', async () => {
    let phase: Phase = 'before';
    const sent: string[] = [];
    const service = replayService(() => phase, sent);

    const first = await resolveCpcOutlookSection(service, KANSAS_CITY.latitude, KANSAS_CITY.longitude, 'us', BEFORE);
    expect(first).toBe(
      '\n## NOAA 6-10 and 8-14 Day Outlooks (CPC)\n' +
        '- **6-10 day:** temperature not available · precipitation equal chances\n' +
        '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal\n' +
        '*Issued Dec 4. Probabilities of the most likely category against the 1991-2020 normal; "equal chances" means no tilt.*\n'
    );
    expect(sent).toHaveLength(4);

    phase = 'after';
    vi.setSystemTime(AFTER);
    sent.length = 0;
    const second = await resolveCpcOutlookSection(service, KANSAS_CITY.latitude, KANSAS_CITY.longitude, 'us', AFTER);
    expect(sent).toEqual([
      `${BASE}/cpc_6_10_day_outlk/MapServer/0/query`,
      `${BASE}/cpc_6_10_day_outlk/MapServer/1/query`,
      `${BASE}/cpc_8_14_day_outlk/MapServer/0/query`,
      `${BASE}/cpc_8_14_day_outlk/MapServer/1/query`
    ]);
    expect(second).toBe(
      '\n## NOAA 6-10 and 8-14 Day Outlooks (CPC)\n' +
        '- **Dec 11-15 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal\n' +
        '- **Dec 13-19 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal\n' +
        '*Issued Dec 5. Probabilities of the most likely category against the 1991-2020 normal; "equal chances" means no tilt.*\n'
    );

    // Control: the complete pull is cached as one entry, so a third call sends nothing.
    sent.length = 0;
    const third = await resolveCpcOutlookSection(service, KANSAS_CITY.latitude, KANSAS_CITY.longitude, 'us', AFTER);
    expect(sent).toEqual([]);
    expect(third).toBe(second);
  });
});
