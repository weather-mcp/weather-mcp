import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import type { OpenMeteoFloodResponse } from '../../src/types/openmeteo.js';

// Private members reached by name through the class, so a rename fails the typecheck.
type OpenMeteoPrivate = {
  makeRequestToFlood: (...args: Parameters<OpenMeteoService['makeRequestToFlood']>) => Promise<unknown>;
};

/**
 * OpenMeteoService.getRiverDischarge() Tests
 *
 * Mirrors the mocking approach used in tests/unit/openmeteo-current.test.ts:
 * spy on the private `makeRequestToFlood` method so no live network calls
 * are made.
 */

function buildFloodResponse(
  overrides: Partial<OpenMeteoFloodResponse> = {}
): OpenMeteoFloodResponse {
  return {
    latitude: 35.125,
    longitude: -90.125,
    generationtime_ms: 0.1,
    utc_offset_seconds: -21600,
    timezone: 'America/Chicago',
    timezone_abbreviation: 'CDT',
    daily_units: {
      time: 'iso8601',
      river_discharge: 'm³/s',
      river_discharge_mean: 'm³/s',
      river_discharge_median: 'm³/s',
      river_discharge_max: 'm³/s',
      river_discharge_min: 'm³/s',
      river_discharge_p25: 'm³/s',
      river_discharge_p75: 'm³/s'
    },
    daily: {
      time: ['2026-07-12', '2026-07-13', '2026-07-14'],
      river_discharge: [11600, 11550, 11700],
      river_discharge_mean: [11500, 11500, 11500],
      river_discharge_median: [11500, 11500, 11500],
      river_discharge_max: [11800, 11800, 11800],
      river_discharge_min: [11200, 11200, 11200],
      river_discharge_p25: [11400, 11400, 11400],
      river_discharge_p75: [11650, 11650, 11650]
    },
    ...overrides
  };
}

function buildAllNullFloodResponse(): OpenMeteoFloodResponse {
  return {
    latitude: 0,
    longitude: -140,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'GMT',
    timezone_abbreviation: 'GMT',
    daily_units: {
      time: 'iso8601',
      river_discharge: 'm³/s'
    },
    daily: {
      time: ['2026-07-12', '2026-07-13', '2026-07-14'],
      river_discharge: [null, null, null],
      river_discharge_mean: [null, null, null],
      river_discharge_median: [null, null, null],
      river_discharge_max: [null, null, null],
      river_discharge_min: [null, null, null],
      river_discharge_p25: [null, null, null],
      river_discharge_p75: [null, null, null]
    }
  };
}

describe('OpenMeteoService.getRiverDischarge()', () => {
  let service: OpenMeteoService;

  beforeEach(() => {
    service = new OpenMeteoService();
    service.clearCache();
  });

  describe('Parameter Building', () => {
    it('should comma-join multiple latitude and longitude points', async () => {
      const spy = vi
        .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood')
        .mockResolvedValue([buildFloodResponse(), buildFloodResponse()]);

      await service.getRiverDischarge([35.075, 35.125], [-90.175, -90.125]);

      const params = spy.mock.calls[0][1] as Record<string, string | number>;
      expect(params.latitude).toBe('35.075,35.125');
      expect(params.longitude).toBe('-90.175,-90.125');
    });

    it('should set past_days to 31', async () => {
      const spy = vi
        .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood')
        .mockResolvedValue(buildFloodResponse());

      await service.getRiverDischarge([35.125], [-90.125]);

      const params = spy.mock.calls[0][1] as Record<string, string | number>;
      expect(params.past_days).toBe(31);
    });

    it('should include all seven river_discharge daily variables', async () => {
      const spy = vi
        .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood')
        .mockResolvedValue(buildFloodResponse());

      await service.getRiverDischarge([35.125], [-90.125]);

      const params = spy.mock.calls[0][1] as Record<string, string | number>;
      expect(params.daily).toBe(
        'river_discharge,river_discharge_mean,river_discharge_median,' +
        'river_discharge_max,river_discharge_min,river_discharge_p25,river_discharge_p75'
      );
    });

    it('should set timezone to auto', async () => {
      const spy = vi
        .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood')
        .mockResolvedValue(buildFloodResponse());

      await service.getRiverDischarge([35.125], [-90.125]);

      const params = spy.mock.calls[0][1] as Record<string, string | number>;
      expect(params.timezone).toBe('auto');
    });

    it('should default forecast_days to 7', async () => {
      const spy = vi
        .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood')
        .mockResolvedValue(buildFloodResponse());

      await service.getRiverDischarge([35.125], [-90.125]);

      const params = spy.mock.calls[0][1] as Record<string, string | number>;
      expect(params.forecast_days).toBe(7);
    });

    it('should pass through an explicit forecast_days value', async () => {
      const spy = vi
        .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood')
        .mockResolvedValue(buildFloodResponse());

      await service.getRiverDischarge([35.125], [-90.125], 30);

      const params = spy.mock.calls[0][1] as Record<string, string | number>;
      expect(params.forecast_days).toBe(30);
    });
  });

  describe('Validation', () => {
    it('should reject forecast_days of 0', async () => {
      await expect(
        service.getRiverDischarge([35.125], [-90.125], 0)
      ).rejects.toThrow(/forecast days must be between 1 and 210/i);
    });

    it('should reject forecast_days of 211', async () => {
      await expect(
        service.getRiverDischarge([35.125], [-90.125], 211)
      ).rejects.toThrow(/forecast days must be between 1 and 210/i);
    });

    it('should accept forecast_days of 1', async () => {
      vi.spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood').mockResolvedValue(buildFloodResponse());

      await expect(
        service.getRiverDischarge([35.125], [-90.125], 1)
      ).resolves.toBeDefined();
    });

    it('should accept forecast_days of 210', async () => {
      vi.spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood').mockResolvedValue(buildFloodResponse());

      await expect(
        service.getRiverDischarge([35.125], [-90.125], 210)
      ).resolves.toBeDefined();
    });

    it('should reject an invalid latitude', async () => {
      await expect(
        service.getRiverDischarge([91], [-90.125])
      ).rejects.toThrow(/Invalid latitude/i);
    });

    it('should reject an invalid longitude', async () => {
      await expect(
        service.getRiverDischarge([35.125], [181])
      ).rejects.toThrow(/Invalid longitude/i);
    });

    it('should reject mismatched array lengths', async () => {
      await expect(
        service.getRiverDischarge([35.125, 35.075], [-90.125])
      ).rejects.toThrow(/same length/i);
    });

    it('should reject empty coordinate arrays', async () => {
      await expect(
        service.getRiverDischarge([], [])
      ).rejects.toThrow(/at least one coordinate/i);
    });
  });

  describe('Response Normalization', () => {
    it('should normalize a bare object response (single coordinate) to a 1-element array', async () => {
      vi.spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood').mockResolvedValue(buildFloodResponse());

      const result = await service.getRiverDischarge([35.125], [-90.125]);

      expect(Array.isArray(result)).toBe(true);
      expect(result).toHaveLength(1);
      expect(result[0].latitude).toBe(35.125);
    });

    it('should pass through an array response (multi-point) unchanged in shape', async () => {
      const responses = [buildFloodResponse(), buildFloodResponse({ longitude: -90.075 })];
      vi.spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood').mockResolvedValue(responses);

      const result = await service.getRiverDischarge([35.125, 35.125], [-90.125, -90.075]);

      expect(result).toHaveLength(2);
      expect(result[1].longitude).toBe(-90.075);
    });

    it('should return an all-null series rather than throwing', async () => {
      vi.spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood').mockResolvedValue(buildAllNullFloodResponse());

      const result = await service.getRiverDischarge([0], [-140]);

      expect(result).toHaveLength(1);
      expect(result[0].daily?.river_discharge).toEqual([null, null, null]);
    });
  });

  describe('Cache Behavior', () => {
    // The fixture runs from 12 to 14 July; its clock is that of Chicago.
    const at = (iso: string): void => { vi.setSystemTime(new Date(iso)); };
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      at('2026-07-13T18:00:00Z');
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const ask = (): Promise<OpenMeteoFloodResponse[]> => service.getRiverDischarge([35.125], [-90.125]);
    const spyOnRequest = () => vi.spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood');
    const spyOnWrite = () => vi.spyOn((service as unknown as { cache: { set: (...args: unknown[]) => void } }).cache, 'set');

    it('uses a stored answer while one of its days is left, and asks again when none is', async () => {
      const spy = spyOnRequest().mockResolvedValue(buildFloodResponse());
      at('2026-07-15T04:50:00Z'); // 11:50 PM on 14 July
      await ask();
      at('2026-07-15T04:59:00Z');
      await ask();
      expect(spy).toHaveBeenCalledTimes(1);
      at('2026-07-15T05:01:00Z'); // 12:01 AM on 15 July, some minutes later
      await ask();
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it('uses a stored answer after midnight when a day is left', async () => {
      const spy = spyOnRequest().mockResolvedValue(buildFloodResponse());
      at('2026-07-14T04:50:00Z');
      await ask();
      at('2026-07-14T05:10:00Z');
      await ask();
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('does not store an answer that was on its way over local midnight', async () => {
      const spy = spyOnRequest().mockImplementation(async () => {
        at('2026-07-14T05:00:10Z');
        return buildFloodResponse();
      });
      at('2026-07-14T04:59:50Z');
      const write = spyOnWrite();
      await ask();
      expect(write).not.toHaveBeenCalled();
      await ask();
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['is null', null],
      ['is text', 'busy'],
      ['has no readable clock', { ...buildFloodResponse(), timezone: null, utc_offset_seconds: 1e16 }],
      ['has no place', { ...buildFloodResponse(), latitude: undefined }],
      ['has a longitude out of range', { ...buildFloodResponse(), longitude: 200 }],
      ['has a series that is no list', { ...buildFloodResponse(), daily: { ...buildFloodResponse().daily, river_discharge: 'bad' } }],
      ['has a day with two values', { ...buildFloodResponse(), daily: { time: ['2026-07-14', '2026-07-14'], river_discharge: [1, 2] } }],
      ['has text for a value', { ...buildFloodResponse(), daily: { ...buildFloodResponse().daily, river_discharge: [1, '2', 3] } }],
      ['has a series that is too short', { ...buildFloodResponse(), daily: { ...buildFloodResponse().daily, river_discharge: [1] } }],
    ])('gives an answer in which a cell %s, and does not store it', async (_name, damaged) => {
      const answer = [buildFloodResponse(), damaged];
      const write = spyOnWrite();
      const spy = spyOnRequest().mockResolvedValue(answer);
      const twice = (): Promise<OpenMeteoFloodResponse[]> => service.getRiverDischarge([35.125, 35.175], [-90.125, -90.125]);
      expect(await twice()).toEqual(answer);
      expect(write).not.toHaveBeenCalled(); // a second request alone does not prove it: the read refuses the entry too
      await twice();
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it.each([0, 1, 3])('an answer with %s cells for 2 points is a failed request, and the next call asks again', async count => {
      const good = [buildFloodResponse(), buildFloodResponse()];
      const spy = spyOnRequest().mockResolvedValueOnce(Array(count).fill(buildFloodResponse())).mockResolvedValue(good);
      const write = spyOnWrite();
      const askTwo = (): Promise<OpenMeteoFloodResponse[]> => service.getRiverDischarge([35.125, 35.175], [-90.125, -90.125]);
      await expect(askTwo()).rejects.toThrow(ServiceUnavailableError);
      expect(write).not.toHaveBeenCalled();
      expect(await askTwo()).toEqual(good);
      expect(write).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it('asks again when one of several cells has no day left', async () => {
      const ended = buildFloodResponse();
      ended.daily!.time = ['2026-07-10', '2026-07-11', '2026-07-12'];
      const spy = spyOnRequest().mockResolvedValue([buildFloodResponse(), ended]);
      await service.getRiverDischarge([35.125, 35.175], [-90.125, -90.125]);
      await service.getRiverDischarge([35.125, 35.175], [-90.125, -90.125]);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it('should cache the response and avoid a second network call on cache hit', async () => {
      const spy = vi
        .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood')
        .mockResolvedValue(buildFloodResponse());

      const first = await service.getRiverDischarge([35.125], [-90.125]);
      const second = await service.getRiverDischarge([35.125], [-90.125]);

      expect(spy).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
    });

    it('should keep entries for distinct forecast_days separate', async () => {
      const spy = vi
        .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToFlood')
        .mockResolvedValue(buildFloodResponse());

      await service.getRiverDischarge([35.125], [-90.125], 7);
      await service.getRiverDischarge([35.125], [-90.125], 30);

      expect(spy).toHaveBeenCalledTimes(2);
    });
  });
});
