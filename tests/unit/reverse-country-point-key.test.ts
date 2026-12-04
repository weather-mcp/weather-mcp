import { describe, it, expect, beforeEach, vi } from 'vitest';

// Contract: the country stored under a reverse-country key is the answer for that key's own
// point, whoever asked first. The key, the single-flight key and the request are one 4 dp point.
const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          mockGet(...args).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        interceptors: {
          response: {
            use: (_ok: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { NominatimService } from '../../src/services/nominatim.js';

interface Point {
  lat: number;
  lon: number;
}

// Measured 2026-12-04, Nominatim /reverse?format=jsonv2&zoom=3: one 2 dp cell (51.44, 4.93),
// two countries, so the old 2 dp key gave the second point the first point's answer.
const BAARLE_BE: Point = { lat: 51.4380, lon: 4.9280 };
const BAARLE_NL: Point = { lat: 51.4390, lon: 4.9310 };

// SYNTHETIC pair, not a live border: it tests key granularity only. Both points are
// 51.442, 4.926 at 3 dp and 51.44, 4.93 at 2 dp, and they differ at 4 dp.
const SYNTH_BE: Point = { lat: 51.4417, lon: 4.9256 };
const SYNTH_NL: Point = { lat: 51.4421, lon: 4.9259 };

// SYNTHETIC answers. One axis varies, the other is held: a key that drops either axis merges each pair.
const LAT_ONLY: Point = { lat: 51.4390, lon: 4.9280 };
const LON_ONLY: Point = { lat: 51.4380, lon: 4.9310 };

/** Answers by the request's own params, so a test proves which point was sent. */
const ANSWERS: Array<{ at: Point; code: string }> = [
  { at: BAARLE_BE, code: 'be' },
  { at: BAARLE_NL, code: 'nl' },
  { at: SYNTH_BE, code: 'be' },
  { at: SYNTH_NL, code: 'nl' },
  { at: { lat: 48.1372, lon: 11.5755 }, code: 'de' },
  { at: LAT_ONLY, code: 'nl' },
  { at: LON_ONLY, code: 'nl' },
  { at: { lat: 0, lon: 10 }, code: 'gq' }
];

function sentParams(call: number): { lat: number; lon: number } {
  const config = mockGet.mock.calls[call]?.[1] as { params: { lat: number; lon: number } };
  return config.params;
}

function makeService(): NominatimService {
  const svc = new NominatimService();
  vi.spyOn(svc as unknown as { enforceRateLimit: () => Promise<void> }, 'enforceRateLimit')
    .mockResolvedValue();
  return svc;
}

describe('NominatimService.reverseCountry answers for the point asked', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockGet.mockImplementation((_url: string, config: { params: { lat: number; lon: number } }) => {
      const { lat, lon } = config.params;
      const hit = ANSWERS.find((a) => a.at.lat === lat && a.at.lon === lon);
      return Promise.resolve({
        data: hit ? { address: { country_code: hit.code } } : { error: 'Unable to geocode' },
        status: 200
      });
    });
  });

  it('answers BE then NL for two points in one 2 dp cell', async () => {
    const svc = makeService();
    expect(await svc.reverseCountry(BAARLE_BE.lat, BAARLE_BE.lon)).toBe('be');
    expect(await svc.reverseCountry(BAARLE_NL.lat, BAARLE_NL.lon)).toBe('nl');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('answers NL then BE for the same two points', async () => {
    const svc = makeService();
    expect(await svc.reverseCountry(BAARLE_NL.lat, BAARLE_NL.lon)).toBe('nl');
    expect(await svc.reverseCountry(BAARLE_BE.lat, BAARLE_BE.lon)).toBe('be');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('sends the 4 dp point, never the raw input (Munich)', async () => {
    const svc = makeService();
    await svc.reverseCountry(48.13719999, 11.57550001);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(sentParams(0).lat).toBe(48.1372);
    expect(sentParams(0).lon).toBe(11.5755);
  });

  it('sends the 4 dp point, never the raw input (Baarle, 6 dp)', async () => {
    const svc = makeService();
    await svc.reverseCountry(51.441712, 4.925649);
    expect(sentParams(0).lat).toBe(51.4417);
    expect(sentParams(0).lon).toBe(4.9256);
  });

  it('makes two requests and gets two answers for points equal at 3 dp', async () => {
    const svc = makeService();
    expect(await svc.reverseCountry(SYNTH_BE.lat, SYNTH_BE.lon)).toBe('be');
    expect(await svc.reverseCountry(SYNTH_NL.lat, SYNTH_NL.lon)).toBe('nl');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('joins concurrent calls for one 4 dp point into one request', async () => {
    const svc = makeService();
    const results = await Promise.all([
      svc.reverseCountry(48.1372, 11.5755),
      svc.reverseCountry(48.13719999, 11.57550001),
      svc.reverseCountry(48.1372, 11.5755)
    ]);
    expect(results).toEqual(['de', 'de', 'de']);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('keeps concurrent calls for two different 4 dp points apart', async () => {
    const svc = makeService();
    const results = await Promise.all([
      svc.reverseCountry(BAARLE_BE.lat, BAARLE_BE.lon),
      svc.reverseCountry(BAARLE_NL.lat, BAARLE_NL.lon)
    ]);
    expect(results).toEqual(['be', 'nl']);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  for (const [label, other] of [['latitude', LAT_ONLY], ['longitude', LON_ONLY]] as const) {
    it(`keys on the ${label}: two points that differ only there get two answers, in either order`, async () => {
      const first = makeService();
      expect(await first.reverseCountry(BAARLE_BE.lat, BAARLE_BE.lon)).toBe('be');
      expect(await first.reverseCountry(other.lat, other.lon)).toBe('nl');
      const second = makeService();
      expect(await second.reverseCountry(other.lat, other.lon)).toBe('nl');
      expect(await second.reverseCountry(BAARLE_BE.lat, BAARLE_BE.lon)).toBe('be');
      const third = makeService();
      expect(
        await Promise.all([
          third.reverseCountry(BAARLE_BE.lat, BAARLE_BE.lon),
          third.reverseCountry(other.lat, other.lon)
        ])
      ).toEqual(['be', 'nl']);
      expect(mockGet).toHaveBeenCalledTimes(6);
    });
  }

  it('folds signed zero: one request, sent as +0', async () => {
    const svc = makeService();
    await svc.reverseCountry(-0.00001, 10);
    await svc.reverseCountry(0.00001, 10);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(Object.is(sentParams(0).lat, 0)).toBe(true);
  });
});
