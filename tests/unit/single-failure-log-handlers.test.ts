/**
 * One log line per upstream failure on the three degrading elements (plan-single-failure-log T3).
 *
 * A failure the service already logged arrives marked (`markLogged`, `src/utils/loggedFailure.ts`);
 * the element then skips its own warn. An unmarked failure keeps today's single warn, with today's
 * metadata. In every case the rendered return is byte-identical: only the log line moves.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveCriticalAlertBanner } from '../../src/handlers/criticalAlertBanner.js';
import { resolveSpcOutlookLines } from '../../src/handlers/spcOutlookLine.js';
import {
  resolveForecastDiscussion,
  DISCUSSION_OFFICE_UNAVAILABLE_LINE,
} from '../../src/handlers/forecastDiscussion.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { parseSpcCategoricalOutlook } from '../../src/utils/spcOutlook.js';
import {
  InvalidLocationError,
  RateLimitError,
  ServiceUnavailableError,
} from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { SpcService } from '../../src/services/spc.js';
import type { ResolvedLocation } from '../../src/utils/locationResolver.js';
import type { UnitPreferences } from '../../src/config/units.js';

const DENVER: ResolvedLocation = { latitude: 39.74, longitude: -104.99, source: 'coordinates', country_code: 'US' };

const BANNER_WARN = 'Critical-alert banner lookup failed; omitting the banner';
const SPC_WARN = 'SPC outlook lookup failed; omitting the line';
const DISCUSSION_WARN = 'Forecast discussion lookup failed; rendering a note';

function marked<T extends Error>(error: T): T {
  markLogged(error);
  return error;
}

function quietOutlook(): unknown {
  const body: unknown = JSON.parse(
    readFileSync(fileURLToPath(new URL('../fixtures/spc-day1-20260201-1300-cat.json', import.meta.url)), 'utf8')
  );
  return parseSpcCategoricalOutlook(body);
}

const PREFS = { timeFormat: '12h' } as unknown as UnitPreferences;
const POINTS = { properties: { cwa: 'BOU', timeZone: 'America/Denver' } };

describe('single failure log: the degrading elements skip a failure the service logged', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function warnsNamed(message: string): unknown[][] {
    return warnSpy.mock.calls.filter((call) => call[0] === message);
  }

  describe('critical-alert banner', () => {
    function bannerWith(error: Error): Promise<string> {
      const noaa = { getAlerts: vi.fn().mockRejectedValue(error) } as unknown as NOAAService;
      return resolveCriticalAlertBanner(noaa, DENVER, 'America/Denver');
    }

    it('a marked InvalidLocationError omits the banner with no warn here', async () => {
      const markedText = await bannerWith(marked(new InvalidLocationError('NOAA', 'out of bounds')));
      expect(warnsNamed(BANNER_WARN)).toHaveLength(0);

      const unmarkedText = await bannerWith(new InvalidLocationError('NOAA', 'out of bounds'));
      expect(warnsNamed(BANNER_WARN)).toHaveLength(1);
      expect(markedText).toBe('');
      expect(markedText).toBe(unmarkedText);
    });

    it('an unmarked ServiceUnavailableError keeps its one securityEvent warn', async () => {
      const text = await bannerWith(new ServiceUnavailableError('NOAA'));
      expect(text).toBe('');
      const warns = warnsNamed(BANNER_WARN);
      expect(warns).toHaveLength(1);
      expect(warns[0][1]).toMatchObject({ service: 'NOAA', securityEvent: true, errorType: 'ServiceUnavailableError' });
    });
  });

  describe('SPC outlook line', () => {
    function spcWith(day1: () => Promise<unknown>, day2: () => Promise<unknown>): Promise<string> {
      const spc = {
        getDayOutlook: vi.fn((day: number) => {
          if (day === 1) return day1();
          if (day === 2) return day2();
          return Promise.resolve(quietOutlook());
        }),
      } as unknown as SpcService;
      const now = Date.UTC(2026, 1, 1, 14, 0);
      return resolveSpcOutlookLines(spc, 39.74, -104.99, 'America/Denver', '12h', now, now + 3 * 86400000);
    }

    it('a marked day-1 failure and an unmarked day-2 failure log exactly one warn, for day 2', async () => {
      const text = await spcWith(
        () => Promise.reject(marked(new Error('SPC outlook is not available'))),
        () => Promise.reject(new Error('SPC outlook is not available'))
      );
      expect(text).toBe('');
      const warns = warnsNamed(SPC_WARN);
      expect(warns).toHaveLength(1);
      expect(warns[0][1]).toMatchObject({ service: 'SPC', day: 2, securityEvent: true });
    });

    it('renders the same text whether a failed day was marked or not', async () => {
      const markedText = await spcWith(
        () => Promise.reject(marked(new Error('SPC outlook is not available'))),
        () => Promise.resolve(quietOutlook())
      );
      expect(warnsNamed(SPC_WARN)).toHaveLength(0);
      const unmarkedText = await spcWith(
        () => Promise.reject(new Error('SPC outlook is not available')),
        () => Promise.resolve(quietOutlook())
      );
      expect(warnsNamed(SPC_WARN)).toHaveLength(1);
      expect(markedText).toBe(unmarkedText);
    });
  });

  describe('forecast discussion', () => {
    function discussionWith(
      points: () => Promise<unknown>,
      afd: () => Promise<unknown>,
      hwo: () => Promise<unknown>
    ): Promise<string> {
      const noaa = {
        getPointData: vi.fn(points),
        getLatestTextProduct: vi.fn((type: 'AFD' | 'HWO') => (type === 'AFD' ? afd() : hwo())),
      } as unknown as NOAAService;
      return resolveForecastDiscussion(noaa, DENVER, 39.74, -104.99, PREFS);
    }

    it('a marked AFD failure and an unmarked HWO failure log one lookup warn, for the HWO', async () => {
      const text = await discussionWith(
        () => Promise.resolve(POINTS),
        () => Promise.reject(marked(new RateLimitError('NOAA'))),
        () => Promise.reject(new ServiceUnavailableError('NOAA'))
      );
      const warns = warnsNamed(DISCUSSION_WARN);
      expect(warns).toHaveLength(1);
      expect(warns[0][1]).toMatchObject({ product: 'HWO' });
      expect(text).toContain('could not be retrieved');
    });

    it('renders both product notes identically whether the failures were marked or not', async () => {
      const markedText = await discussionWith(
        () => Promise.resolve(POINTS),
        () => Promise.reject(marked(new RateLimitError('NOAA'))),
        () => Promise.reject(marked(new RateLimitError('NOAA')))
      );
      expect(warnsNamed(DISCUSSION_WARN)).toHaveLength(0);
      const unmarkedText = await discussionWith(
        () => Promise.resolve(POINTS),
        () => Promise.reject(new RateLimitError('NOAA')),
        () => Promise.reject(new RateLimitError('NOAA'))
      );
      expect(warnsNamed(DISCUSSION_WARN)).toHaveLength(2);
      expect(markedText).toBe(unmarkedText);
    });

    it('a marked /points failure renders the office-unavailable note with no lookup warn', async () => {
      const markedText = await discussionWith(
        () => Promise.reject(marked(new InvalidLocationError('NOAA', 'out of bounds'))),
        () => Promise.resolve(undefined),
        () => Promise.resolve(undefined)
      );
      expect(warnsNamed(DISCUSSION_WARN)).toHaveLength(0);
      expect(markedText).toContain(DISCUSSION_OFFICE_UNAVAILABLE_LINE);

      const unmarkedText = await discussionWith(
        () => Promise.reject(new InvalidLocationError('NOAA', 'out of bounds')),
        () => Promise.resolve(undefined),
        () => Promise.resolve(undefined)
      );
      const warns = warnsNamed(DISCUSSION_WARN);
      expect(warns).toHaveLength(1);
      expect(warns[0][1]).toMatchObject({ product: 'office', securityEvent: false });
      expect(markedText).toBe(unmarkedText);
    });

    it('an unusable office still logs its one warn (there is no error to mark)', async () => {
      const text = await discussionWith(
        () => Promise.resolve({ properties: { cwa: 'not an office', timeZone: 'America/Denver' } }),
        () => Promise.resolve(undefined),
        () => Promise.resolve(undefined)
      );
      const warns = warnsNamed(DISCUSSION_WARN);
      expect(warns).toHaveLength(1);
      expect(warns[0][1]).toMatchObject({ product: 'office', errorType: 'UnusableOffice' });
      expect(text).toContain(DISCUSSION_OFFICE_UNAVAILABLE_LINE);
    });
  });
});
