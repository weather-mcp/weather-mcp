import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NOAAService } from '../../src/services/noaa.js';
import { logger } from '../../src/utils/logger.js';
import { pickUsableObservation } from '../../src/utils/observationCore.js';

type NoaaPrivate = {
  makeRequest: (...args: Parameters<NOAAService['makeRequest']>) => Promise<unknown>;
  cache: NOAAService['cache'];
};

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 25, 18);
const START = new Date(NOW - 20 * DAY);
const END = new Date(NOW - 10 * DAY);
const STATION = 'KZZZ';
const WARN = 'NOAA observation list has unusable members; not cached';

type Call = (service: NOAAService) => Promise<unknown>;
const recent: Call = (s) => s.getObservations(STATION, undefined, undefined, 3);
const ranged: Call = (s) => s.getObservations(STATION, START, END, 3);

const goodMember = (hour: number) => ({
  properties: {
    timestamp: `2026-11-25T${String(hour).padStart(2, '0')}:00:00Z`,
    temperature: { value: 10, unitCode: 'wmoUnit:degC' }
  }
});

describe('NOAAService.getObservations list members', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup() {
    const service = new NOAAService();
    service.clearCache();
    const setSpy = vi.spyOn((service as unknown as NoaaPrivate).cache, 'set');
    const requestSpy = vi.spyOn(service as unknown as NoaaPrivate, 'makeRequest');
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    return { service, setSpy, requestSpy, warnSpy };
  }

  const branches: Array<[string, Call, boolean]> = [
    ['no-range', recent, false],
    ['closed range', ranged, true]
  ];

  describe.each(branches)('%s', (_name, call, isRanged) => {
    it.each([
      ['a null member', [null]],
      ['an empty member', [{}]],
      ['properties: null', [{ properties: null }]],
      ['an unparseable timestamp', [{ properties: { timestamp: 'x' } }]],
      ['a numeric timestamp', [{ properties: { timestamp: 5 } }]],
      ['an ISO-shaped timestamp that does not parse', [{ properties: { timestamp: '2026-12-09T29:00:00Z' } }]],
      ['one row among good ones on a day that does not exist', [goodMember(17), { properties: { timestamp: '2026-11-31T18:20:00Z' } }, goodMember(16)]]
    ])('returns a list with %s unchanged, does not cache it, and warns', async (_label, features) => {
      const { service, setSpy, requestSpy, warnSpy } = setup();
      const body = { features };
      requestSpy.mockResolvedValue(body);

      expect(await call(service)).toBe(body);
      expect(setSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toBe(WARN);
      expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NOAA', ranged: isRanged, unusable: 1 });

      expect(await call(service)).toBe(body);
      expect(requestSpy).toHaveBeenCalledTimes(2);
      expect(setSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(warnSpy.mock.calls[1][0]).toBe(WARN);
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(STATION);
    });

    it('counts every unusable member of a mixed list', async () => {
      const { service, setSpy, requestSpy, warnSpy } = setup();
      const body = { features: [goodMember(17), null, { properties: {} }, goodMember(16)] };
      requestSpy.mockResolvedValue(body);

      expect(await call(service)).toBe(body);
      expect(setSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toBe(WARN);
      expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NOAA', ranged: isRanged, unusable: 2 });
      await call(service);
      expect(requestSpy).toHaveBeenCalledTimes(2);
    });

    it('caches a list of good members and serves it from cache, with no warn', async () => {
      const { service, setSpy, requestSpy, warnSpy } = setup();
      const body = { features: [goodMember(17), goodMember(16)] };
      requestSpy.mockResolvedValue(body);

      expect(await call(service)).toBe(body);
      expect(await call(service)).toBe(body);
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(requestSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  it('returns a current-conditions list with a null member unchanged, and the pick is the same', async () => {
    const { service, setSpy, requestSpy } = setup();
    const good = goodMember(17);
    const body = { features: [null, good] };
    requestSpy.mockResolvedValue(body);

    const result = (await recent(service)) as { features: unknown };
    expect(result).toBe(body);
    expect(pickUsableObservation(result.features)).toBe(good);
    expect(setSpy).not.toHaveBeenCalled();
  });
});
