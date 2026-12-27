/**
 * The summary's first line looks a second time, at the list that its alerts section got
 * (plan-alert-safety-leftovers-2, D6). The banner makes one request with no retry; the section asks later
 * and with retries. With the cache off, or after a failed first try, a warning in the section alone gave a
 * summary with no banner.
 *
 * The real summary, banner module and alerts handler; the NOAA client is faked at `getAlerts`, which
 * tells the two calls apart by the fourth argument: `0` for the banner, none for the section.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import { InvalidLocationError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { formatCriticalAlertBanner, formatNwsTestNotice, isCriticalAlertBanner } from '../../src/utils/criticalAlert.js';
import { logger } from '../../src/utils/logger.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const alertsHandlerSpy = vi.hoisted(() => ({ clients: [] as unknown[] }));
vi.mock('../../src/handlers/alertsHandler.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../src/handlers/alertsHandler.js')>();
  return {
    ...original,
    handleGetAlerts: (...args: Parameters<typeof original.handleGetAlerts>) => {
      alertsHandlerSpy.clients.push(args[1]);
      return original.handleGetAlerts(...args);
    }
  };
});

const EL_PASO = { latitude: 31.7619, longitude: -106.485 };
const MONTERREY = { latitude: 25.6866, longitude: -100.3161 };

const TORNADO = {
  event: 'Tornado Warning',
  severity: 'Extreme',
  urgency: 'Immediate',
  certainty: 'Observed',
  response: 'Shelter',
  senderName: 'NWS El Paso TX',
  effective: '2026-09-03T14:45:00-04:00',
  expires: '2026-09-03T16:15:00-04:00'
};
const TSUNAMI_TEST = { ...TORNADO, event: 'Tsunami Warning', status: 'Test' };
const EXTREME_WIND = { ...TORNADO, event: 'Extreme Wind Warning' };

const BANNER = formatCriticalAlertBanner(TORNADO, 1, 'America/Denver');
const OTHER_BANNER = formatCriticalAlertBanner(EXTREME_WIND, 1, 'America/Denver');
const NOTICE = formatNwsTestNotice(TSUNAMI_TEST, 'Test', 0);
const HEADING = '# Weather Summary\n\n**Location:** ';

type Answer = Array<Record<string, unknown>> | Error;

const collection = (answer: Answer): Promise<unknown> =>
  answer instanceof Error
    ? Promise.reject(answer)
    : Promise.resolve({ type: 'FeatureCollection', features: answer.map(properties => ({ properties })) });

interface Options {
  /** What the banner's own read gets, and what the section's read gets. */
  first: Answer;
  section: Answer;
  include?: string[];
  flag: boolean | undefined;
  point?: { latitude: number; longitude: number };
  country?: string | null;
}

async function summary(options: Options) {
  const getAlerts = vi.fn((...args: unknown[]) => collection(args[3] === 0 ? options.first : options.section));
  const noaa = { getAlerts } as unknown as NOAAService;
  const getWarnings = vi.fn(async () => ({
    warnings: [],
    unavailableCount: 0,
    polygonUnavailableCount: 0,
    indexTrimmed: false
  }));
  const out = await handleGetWeatherSummary(
    { ...(options.point ?? EL_PASO), include: options.include ?? ['alerts'] },
    noaa,
    {} as never,
    {} as never,
    { get: () => undefined } as unknown as LocationStore,
    {} as never,
    undefined,
    undefined,
    nominatimAnswering(options.country === undefined ? 'us' : options.country),
    undefined,
    { getWarnings } as unknown as NationalCapService,
    undefined,
    options.flag,
    undefined
  );
  return { text: out.content[0].text, getAlerts, noaa };
}

const times = (text: string, part: string): number => text.split(part).length - 1;

let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-03T15:00:00-04:00') });
  vi.spyOn(CacheConfig, 'enabled', 'get').mockReturnValue(false);
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  alertsHandlerSpy.clients.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the first text of the summary after two looks', () => {
  const outage = (): Error => new ServiceUnavailableError('NOAA', 'down');

  it.each<[name: string, first: Answer, section: Answer, start: string]>([
    ['an empty list, then a tornado warning', [], [TORNADO], BANNER],
    ['a failure, then a tornado warning', outage(), [TORNADO], BANNER],
    ['a failure, then a test', outage(), [TSUNAMI_TEST], NOTICE],
    ['a test, then a real one', [TSUNAMI_TEST], [TORNADO], BANNER],
    ['a test, then an empty list', [TSUNAMI_TEST], [], NOTICE],
    ['a banner, then an empty list', [TORNADO], [], BANNER],
    ['a banner, then a test', [TORNADO], [TSUNAMI_TEST], BANNER],
    ['a banner, then another warning', [TORNADO], [EXTREME_WIND], BANNER],
    ['a banner, then a failure', [TORNADO], outage(), BANNER],
    ['an empty list, then a failure', [], outage(), ''],
    ['two empty lists', [], [], ''],
    ['an empty list, then a warning below the gate', [], [{ ...TORNADO, severity: 'Moderate' }], '']
  ])('%s', async (_name, first, section, start) => {
    const { text, getAlerts } = await summary({ first, section, flag: true });
    expect(text.slice(0, start.length + HEADING.length)).toBe(start + HEADING);
    expect(times(text, 'LIFE-THREATENING')).toBe(start === BANNER ? 1 : 0);
    expect(times(text, 'If you mention this message')).toBe(start === NOTICE ? 1 : 0);
    expect(times(text, '# Weather Summary\n')).toBe(1);
    // No third request.
    expect(getAlerts.mock.calls.map(call => call[3])).toEqual([0, undefined]);
  });

  const DISAGREE =
    '*The banner above and this list were read a moment apart and do not agree. Do not take this as an all-clear: ask again.*\n\n';
  const ALL_CLEAR = '✅ **No active weather alerts for this location.**\n\n';

  it('a banner above an empty list: one line, directly above the ✅, and nothing else changes', async () => {
    const { text } = await summary({ first: [TORNADO], section: [], flag: true });
    const agreed = await summary({ first: [], section: [], flag: true });
    expect(times(text, DISAGREE)).toBe(1);
    expect(text).toContain(DISAGREE + ALL_CLEAR);
    expect(text).toBe(BANNER + agreed.text.replace(ALL_CLEAR, DISAGREE + ALL_CLEAR));
  });

  it.each<[name: string, first: Answer, section: Answer]>([
    ['two empty lists', [], []],
    ['a test, then an empty list', [TSUNAMI_TEST], []],
    ['a failure, then an empty list', outage(), []],
    ['a banner, then the same warning', [TORNADO], [TORNADO]],
    ['a banner, then a test', [TORNADO], [TSUNAMI_TEST]],
    ['a banner, then a failure', [TORNADO], outage()],
    ['an empty list, then a warning', [], [TORNADO]]
  ])('no such line: %s', async (_name, first, section) => {
    const { text } = await summary({ first, section, flag: true });
    expect(text).not.toContain('do not agree');
  });

  it('the two banners of this file are not equal, so a row can tell them apart', () => {
    expect(OTHER_BANNER).not.toBe(BANNER);
    expect([BANNER, OTHER_BANNER, NOTICE, ''].map(isCriticalAlertBanner)).toEqual([true, true, false, false]);
  });

  it('a failed section prints as before, and the first look warns once', async () => {
    const { text } = await summary({ first: outage(), section: outage(), flag: true });
    expect(text.startsWith(HEADING)).toBe(true);
    expect(text).toContain('## alerts (unavailable)');
    const bannerWarns = warn.mock.calls.filter(call => call[0].startsWith('Critical-alert banner lookup failed'));
    expect(bannerWarns).toHaveLength(1);
  });

  it('a point that NWS refuses on both reads has no banner', async () => {
    const refused = (): Error => new InvalidLocationError('NOAA', 'out of bounds');
    const { text, getAlerts } = await summary({ first: refused(), section: refused(), flag: true, country: null });
    expect(text.startsWith(HEADING)).toBe(true);
    expect(getAlerts).toHaveBeenCalledTimes(2);
  });

  it('a section routed to Mexico keeps no list, so there is no second look', async () => {
    const { text, getAlerts } = await summary({ first: [TORNADO], section: [TORNADO], flag: true, point: MONTERREY, country: 'mx' });
    expect(text.startsWith(HEADING)).toBe(true);
    expect(text).toContain('Weather Alerts — Mexico');
    expect(getAlerts).not.toHaveBeenCalled();
  });
});

describe('the NOAA client of the alerts section', () => {
  it('has its own getAlerts only with the banner on; the answer of the section does not change', async () => {
    const on = await summary({ first: [], section: [TORNADO], flag: true });
    const off = await summary({ first: [], section: [TORNADO], flag: false });
    const unset = await summary({ first: [], section: [TORNADO], flag: undefined });
    const clients = alertsHandlerSpy.clients as NOAAService[];
    expect(clients).toHaveLength(3);
    expect(clients[0].getAlerts).not.toBe(on.noaa.getAlerts);
    expect(clients[1].getAlerts).toBe(off.noaa.getAlerts);
    expect(clients[2].getAlerts).toBe(unset.noaa.getAlerts);
    expect(off.text.startsWith(HEADING)).toBe(true);
    expect(on.text).toBe(BANNER + off.text);
    expect(unset.text).toBe(off.text);
  });

  it('passes every argument on with the same count, and an answer or an error as it came', async () => {
    const { noaa } = await summary({ first: [], section: [], flag: true });
    const standIn = alertsHandlerSpy.clients[0] as NOAAService;
    const answer = { type: 'FeatureCollection', features: [] } as never;
    const fake = vi.mocked(noaa.getAlerts);
    fake.mockReset();
    fake.mockResolvedValueOnce(answer);
    expect(await standIn.getAlerts(1, 2, true)).toBe(answer);
    fake.mockResolvedValueOnce(answer);
    await standIn.getAlerts(1, 2, true, 3);
    expect(fake.mock.calls).toEqual([[1, 2, true], [1, 2, true, 3]]);
    const failure = new Error('same object');
    fake.mockRejectedValueOnce(failure);
    await expect(standIn.getAlerts(1, 2)).rejects.toBe(failure);
  });
});
