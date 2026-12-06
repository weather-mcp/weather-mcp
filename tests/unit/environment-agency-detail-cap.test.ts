/**
 * The station-detail request (the typical-range garnish) runs on its own cap,
 * `EA_STATION_DETAIL_TIMEOUT_MS`; the contract requests keep the client default.
 * No network: every request is served from `mockGet`.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({
  mockGet: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args)
    }))
  }
}));

import {
  EnvironmentAgencyService,
  EA_STATION_DETAIL_TIMEOUT_MS
} from '../../src/services/environmentAgency.js';

function lastConfig(): Record<string, unknown> {
  const calls = mockGet.mock.calls;
  return calls[calls.length - 1][1] as Record<string, unknown>;
}

describe('EA station-detail cap', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockGet.mockResolvedValue({ data: { items: [] }, status: 200 });
  });

  it('a. the cap is 30 seconds', () => {
    expect(EA_STATION_DETAIL_TIMEOUT_MS).toBe(30_000);
  });

  it('b. the detail request carries the cap and the full view', async () => {
    const service = new EnvironmentAgencyService();
    await service.getStationDetail('L2402');
    const config = lastConfig();
    expect(config.timeout).toBe(30_000);
    expect(config.params).toEqual({ _view: 'full' });
  });

  it('b2. a longer configured timeout is cut to the cap', async () => {
    const service = new EnvironmentAgencyService({ timeout: 60_000 });
    await service.getStationDetail('L2402');
    expect(lastConfig().timeout).toBe(30_000);
  });

  it('c. a shorter configured timeout is kept (the cap never lengthens)', async () => {
    const service = new EnvironmentAgencyService({ timeout: 8_000 });
    await service.getStationDetail('L2402');
    expect(lastConfig().timeout).toBe(8_000);
  });

  it('d. the contract requests set no per-request timeout', async () => {
    const service = new EnvironmentAgencyService();
    await service.getStationsNear(53.96, -1.08, 25);
    expect(lastConfig()).not.toHaveProperty('timeout');
    await service.getLatestLevelReadings();
    expect(lastConfig()).not.toHaveProperty('timeout');
    await service.getFloodWarnings(53.96, -1.08).catch(() => undefined);
    expect(lastConfig()).not.toHaveProperty('timeout');
    expect(mockGet).toHaveBeenCalledTimes(3);
  });
});
