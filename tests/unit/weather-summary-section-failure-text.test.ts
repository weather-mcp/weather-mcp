/**
 * A failed get_weather_summary section ends with the service's fixed text
 * (`ApiError.userMessage`), not the developer `message`; every other error still
 * goes through `errorTextForCaller`. Sub-handlers are mocked as in
 * weather-summary-handler.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const currentMock = vi.fn();

vi.mock('../../src/handlers/currentConditionsHandler.js', () => ({
  handleGetCurrentConditions: (...args: unknown[]) => currentMock(...args),
}));

import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import { ApiError, RateLimitError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { LocationStoreWriteError } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const PREFIX = '⚠️ Could not retrieve current data for this location: ';
const REMOTE_SENTENCE =
  "The server could not complete this request because of an internal error. The server's log has the details.";

async function summaryText(remote: boolean): Promise<string> {
  const result = await runWithCallerAudience(remote, () =>
    handleGetWeatherSummary(
      { latitude: 47.6062, longitude: -122.3321, include: ['current'] },
      {} as unknown as NOAAService,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    )
  );
  return result.content.map(b => (b.type === 'text' ? b.text : '')).join('\n');
}

describe.each([false, true])('summary section failure text (remote=%s)', remote => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows RateLimitError.userMessage, not the developer message', async () => {
    currentMock.mockRejectedValue(new RateLimitError('NOAA'));
    const text = await summaryText(remote);
    expect(text).toContain('## current (unavailable)');
    expect(text).toContain(`${PREFIX}Rate limit exceeded. Please retry in a few seconds.\n`);
    expect(text).not.toContain('Rate limit exceeded for NOAA');
    expect(text).not.toContain('NOAA API Error:');
    expect(text).not.toContain('For more information:');
  });

  it('shows ServiceUnavailableError.userMessage', async () => {
    currentMock.mockRejectedValue(new ServiceUnavailableError('NOAA'));
    const text = await summaryText(remote);
    expect(text).toContain(
      `${PREFIX}The NOAA weather service is temporarily unavailable. Please try again in a few minutes.`
    );
    expect(text).not.toContain('NOAA API is currently unavailable');
    expect(text).not.toContain('NOAA API Error:');
  });

  it('shows the userMessage of a plain ApiError', async () => {
    currentMock.mockRejectedValue(
      new ApiError('NOAA API request failed', 500, 'NOAA', 'Request failed before NOAA answered.')
    );
    const text = await summaryText(remote);
    expect(text).toContain(`${PREFIX}Request failed before NOAA answered.`);
    expect(text).not.toContain('NOAA API request failed');
    expect(text).not.toContain('For more information:');
  });

  it('keeps a plain Error text unchanged', async () => {
    currentMock.mockRejectedValue(new Error('zq-plain-fixed-5517'));
    const text = await summaryText(remote);
    expect(text).toContain(`${PREFIX}zq-plain-fixed-5517`);
  });

  it('keeps a runtime error through errorTextForCaller', async () => {
    currentMock.mockRejectedValue(new TypeError('zq-runtime-5517 /opt/app/x.js'));
    const text = await summaryText(remote);
    if (remote) {
      expect(text).toContain(`${PREFIX}${REMOTE_SENTENCE}`);
      expect(text).not.toContain('zq-runtime-5517');
    } else {
      expect(text).toContain(`${PREFIX}zq-runtime-5517 /opt/app/x.js`);
    }
  });

  it('keeps remoteMessage for remote callers and message for local ones', async () => {
    currentMock.mockRejectedValue(new LocationStoreWriteError('zq-write-5517', '/opt/app/locations.json'));
    const text = await summaryText(remote);
    if (remote) {
      expect(text).toContain(
        `${PREFIX}The server could not save to its saved locations file, so nothing was changed. `
      );
      expect(text).not.toContain('zq-write-5517');
    } else {
      expect(text).toContain(`${PREFIX}zq-write-5517`);
    }
  });

  it('byte identity: a section with no failure renders the whole report unchanged', async () => {
    currentMock.mockResolvedValue({ content: [{ type: 'text', text: '# Current Weather Conditions\nSunny' }] });
    const text = await summaryText(remote);
    // The whole report, byte for byte: a fragment match passes over a one-byte change (diff review codex-C1).
    expect(text).toBe(
      '# Weather Summary\n\n**Location:** 47.6062, -122.3321\n\n**Includes:** current\n\n---\n\n' +
        '# Current Weather Conditions\nSunny\n\n---\n\n' +
        '*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n'
    );
  });
});
